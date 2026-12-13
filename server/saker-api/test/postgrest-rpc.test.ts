import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { ApiError } from '../src/errors.js';
import {
  PostgrestRpcClient,
  type PostgrestFetch,
} from '../src/postgrest-rpc.js';

const restUrl = 'https://example.supabase.co/rest/v1';
const publishableKey = 'sb_publishable_test';

void describe('PostgrestRpcClient', () => {
  void test('sends an authenticated RPC with caller-scoped headers and bounded request options', async () => {
    let capturedUrl: string | undefined;
    let capturedInit: RequestInit | undefined;
    const client = clientWithFetch((input, init) => {
      capturedUrl = input.toString();
      capturedInit = init;
      return Promise.resolve(jsonResponse({ accepted: true }));
    });

    const result = await client.callAuthenticated<{ accepted: boolean }>(
      'saker_sync_push',
      'caller-jwt',
      { p_request: { request_id: 'request-1' } },
    );

    assert.deepEqual(result, { accepted: true });
    assert.equal(
      capturedUrl,
      'https://example.supabase.co/rest/v1/rpc/saker_sync_push',
    );
    assert.ok(capturedInit !== undefined);
    assert.equal(capturedInit.method, 'POST');
    assert.equal(capturedInit.redirect, 'error');
    assert.ok(capturedInit.signal instanceof AbortSignal);
    assert.equal(capturedInit.signal.aborted, false);
    assert.deepEqual(parseRequestBody(capturedInit.body), {
      p_request: { request_id: 'request-1' },
    });
    const headers = new Headers(capturedInit.headers);
    assert.equal(headers.get('accept'), 'application/json');
    assert.equal(headers.get('content-type'), 'application/json');
    assert.equal(headers.get('apikey'), publishableKey);
    assert.equal(headers.get('authorization'), 'Bearer caller-jwt');
  });

  void test('uses an explicitly anonymous request for the readiness contract probe', async () => {
    let capturedHeaders: Headers | undefined;
    const client = clientWithFetch((_input, init) => {
      capturedHeaders = new Headers(init.headers);
      return Promise.resolve(jsonResponse(1));
    });

    assert.equal(
      await client.callAnonymous('saker_sync_contract_version', {}),
      1,
    );
    assert.ok(capturedHeaders !== undefined);
    assert.equal(capturedHeaders.get('apikey'), publishableKey);
    assert.equal(capturedHeaders.has('authorization'), false);
  });

  void test('keeps simultaneous caller tokens isolated even when replies complete out of order', async () => {
    const pending: {
      readonly authorization: string | null;
      readonly body: unknown;
      readonly resolve: (response: Response) => void;
    }[] = [];
    const client = clientWithFetch(
      (_input, init) =>
        new Promise<Response>((resolve) => {
          pending.push({
            authorization: new Headers(init.headers).get('authorization'),
            body: parseRequestBody(init.body),
            resolve,
          });
        }),
    );

    const first = client.callAuthenticated<{ caller: string }>(
      'saker_sync_push',
      'token-one',
      { p_request: { request_id: 'one' } },
    );
    const second = client.callAuthenticated<{ caller: string }>(
      'saker_sync_push',
      'token-two',
      { p_request: { request_id: 'two' } },
    );

    assert.equal(pending.length, 2);
    const pendingOne = pending[0];
    const pendingTwo = pending[1];
    assert.ok(pendingOne !== undefined);
    assert.ok(pendingTwo !== undefined);
    assert.equal(pendingOne.authorization, 'Bearer token-one');
    assert.equal(pendingTwo.authorization, 'Bearer token-two');
    assert.deepEqual(pendingOne.body, {
      p_request: { request_id: 'one' },
    });
    assert.deepEqual(pendingTwo.body, {
      p_request: { request_id: 'two' },
    });
    pendingTwo.resolve(jsonResponse({ caller: 'two' }));
    pendingOne.resolve(jsonResponse({ caller: 'one' }));

    assert.deepEqual(await Promise.all([first, second]), [
      { caller: 'one' },
      { caller: 'two' },
    ]);
  });

  void test('maps machine error codes without leaking database errors, tokens, or request bodies', async () => {
    const secret = 'database detail that must never escape';
    const token = 'private-caller-token';
    const requestValue = 'private-request-value';
    const client = clientWithFetch(() =>
      Promise.resolve(
        jsonResponse(
          {
            code: '42501',
            details: secret,
            message: secret,
          },
          { status: 403 },
        ),
      ),
    );

    const error = await rejectedApiError(
      client.callAuthenticated('saker_sync_push', token, {
        p_request: { value: requestValue },
      }),
    );

    assert.equal(error.statusCode, 403);
    assert.equal(error.code, 'sync_store_forbidden');
    const visible = `${error.name} ${error.code} ${error.message}`;
    assert.equal(visible.includes(secret), false);
    assert.equal(visible.includes(token), false);
    assert.equal(visible.includes(requestValue), false);
  });

  void test('classifies authentication, permanent, rate-limit, and retryable failures without retrying', async (context) => {
    const cases: readonly {
      readonly name: string;
      readonly response: Response;
      readonly status: number;
      readonly code: string;
      readonly retryAfterSeconds?: number;
    }[] = [
      {
        name: 'expired PostgREST JWT',
        response: jsonResponse({ code: 'PGRST303' }, { status: 400 }),
        status: 401,
        code: 'sync_store_authentication_failed',
      },
      {
        name: 'PostgreSQL insufficient privilege after downstream authentication rejection',
        response: jsonResponse({ code: '42501' }, { status: 401 }),
        status: 401,
        code: 'sync_store_authentication_failed',
      },
      {
        name: 'invalid RPC argument',
        response: jsonResponse({ code: '22023' }, { status: 500 }),
        status: 400,
        code: 'sync_store_request_rejected',
      },
      {
        name: 'PostgREST fixed-request adapter error',
        response: jsonResponse({ code: 'PGRST100' }, { status: 500 }),
        status: 500,
        code: 'sync_store_unexpected_response',
      },
      {
        name: 'HTTP bad request without the reviewed validation SQLSTATE',
        response: jsonResponse({ code: 'domain-invalid' }, { status: 400 }),
        status: 500,
        code: 'sync_store_unexpected_response',
      },
      {
        name: 'exhausted server cursor invariant',
        response: jsonResponse({ code: '22003' }, { status: 400 }),
        status: 500,
        code: 'sync_store_unexpected_response',
      },
      {
        name: 'escaped canonical identity uniqueness invariant',
        response: jsonResponse({ code: '23505' }, { status: 409 }),
        status: 500,
        code: 'sync_store_unexpected_response',
      },
      {
        name: 'unrecognized downstream client status from a fixed RPC',
        response: jsonResponse({ code: 'unknown' }, { status: 422 }),
        status: 500,
        code: 'sync_store_unexpected_response',
      },
      {
        name: 'rate limit',
        response: jsonResponse(
          { code: 'rate-limit' },
          { headers: { 'retry-after': '17' }, status: 429 },
        ),
        status: 429,
        code: 'sync_store_rate_limited',
        retryAfterSeconds: 17,
      },
      {
        name: 'undefined contract function',
        response: jsonResponse({ code: '42883' }, { status: 404 }),
        status: 503,
        code: 'sync_store_unavailable',
      },
      ...['40001', '40P01', '55P03', '57014'].map((code) => ({
        name: 'rolled-back concurrent transaction ' + code,
        response: jsonResponse({ code }, { status: 500 }),
        status: 503,
        code: 'sync_store_unavailable',
      })),
      {
        name: 'PostgREST stale schema cache',
        response: jsonResponse({ code: 'PGRST202' }, { status: 404 }),
        status: 503,
        code: 'sync_store_unavailable',
      },
      {
        name: 'PostgREST invalid path deployment mismatch',
        response: jsonResponse({ code: 'PGRST125' }, { status: 404 }),
        status: 503,
        code: 'sync_store_unavailable',
      },
      {
        name: 'PostgREST schema mode deployment mismatch',
        response: jsonResponse({ code: 'PGRST126' }, { status: 404 }),
        status: 503,
        code: 'sync_store_unavailable',
      },
      {
        name: 'PostgREST invalid response headers',
        response: jsonResponse({ code: 'PGRST111' }, { status: 500 }),
        status: 500,
        code: 'sync_store_unexpected_response',
      },
      {
        name: 'PostgREST invalid response status',
        response: jsonResponse({ code: 'PGRST112' }, { status: 500 }),
        status: 500,
        code: 'sync_store_unexpected_response',
      },
      {
        name: 'PostgREST invalid raised JSON',
        response: jsonResponse({ code: 'PGRST121' }, { status: 500 }),
        status: 500,
        code: 'sync_store_unexpected_response',
      },
      {
        name: 'PostgREST connection failure',
        response: jsonResponse({ code: 'PGRST001' }, { status: 500 }),
        status: 503,
        code: 'sync_store_unavailable',
      },
      {
        name: 'database connection failure',
        response: jsonResponse({ code: '08006' }, { status: 500 }),
        status: 503,
        code: 'sync_store_unavailable',
      },
      {
        name: 'database resource exhaustion',
        response: jsonResponse({ code: '53300' }, { status: 500 }),
        status: 503,
        code: 'sync_store_unavailable',
      },
    ];

    for (const item of cases) {
      await context.test(item.name, async () => {
        let calls = 0;
        const client = clientWithFetch(() => {
          calls += 1;
          return Promise.resolve(item.response);
        });

        const error = await rejectedApiError(
          client.callAuthenticated('saker_sync_pull', 'token', {}),
        );

        assert.equal(error.statusCode, item.status);
        assert.equal(error.code, item.code);
        assert.equal(error.options.retryAfterSeconds, item.retryAfterSeconds);
        assert.equal(calls, 1);
      });
    }
  });

  void test('maps network and timeout failures to one retryable outage without retrying', async () => {
    let networkCalls = 0;
    const networkClient = clientWithFetch(() => {
      networkCalls += 1;
      return Promise.reject(new Error('network details must stay private'));
    });
    const networkError = await rejectedApiError(
      networkClient.callAuthenticated('saker_sync_pull', 'token', {}),
    );
    assert.equal(networkError.statusCode, 503);
    assert.equal(networkError.code, 'sync_store_unavailable');
    assert.equal(networkCalls, 1);

    let timeoutCalls = 0;
    const timeoutClient = clientWithFetch(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          timeoutCalls += 1;
          init.signal?.addEventListener('abort', () => {
            reject(new DOMException('timed out', 'AbortError'));
          });
        }),
      { timeoutMilliseconds: 5 },
    );
    const timeoutError = await rejectedApiError(
      timeoutClient.callAuthenticated('saker_sync_pull', 'token', {}),
    );
    assert.equal(timeoutError.statusCode, 503);
    assert.equal(timeoutError.code, 'sync_store_unavailable');
    assert.equal(timeoutCalls, 1);

    const bodyTimeoutClient = clientWithFetch(
      (_input, init) => {
        assert.ok(init.signal instanceof AbortSignal);
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            init.signal?.addEventListener('abort', () => {
              controller.error(new Error('body timeout details'));
            });
          },
        });
        return Promise.resolve(
          new Response(body, {
            headers: { 'content-type': 'application/json' },
          }),
        );
      },
      { timeoutMilliseconds: 5 },
    );
    const bodyTimeoutError = await rejectedApiError(
      bodyTimeoutClient.callAuthenticated('saker_sync_pull', 'token', {}),
    );
    assert.equal(bodyTimeoutError.statusCode, 503);
    assert.equal(bodyTimeoutError.code, 'sync_store_unavailable');
  });

  void test('requires a bounded numeric Retry-After before exposing a rate-limit response', async (context) => {
    const invalidValues: readonly (string | undefined)[] = [
      undefined,
      '',
      '0',
      '3601',
      'not-a-delay',
      'Wed, 26 Aug 2026 08:00:00 GMT',
    ];

    for (const retryAfter of invalidValues) {
      await context.test(retryAfter ?? 'missing', async () => {
        const headers = new Headers();
        if (retryAfter !== undefined) headers.set('retry-after', retryAfter);
        const client = clientWithFetch(() =>
          Promise.resolve(
            jsonResponse({ code: 'rate-limit' }, { headers, status: 429 }),
          ),
        );

        const error = await rejectedApiError(
          client.callAuthenticated('saker_sync_pull', 'token', {}),
        );
        assert.equal(error.statusCode, 503);
        assert.equal(error.code, 'sync_store_unavailable');
        assert.equal(error.failureKind, 'retryable_transport');
        assert.equal(error.options.retryAfterSeconds, undefined);
      });
    }
  });

  void test('rejects oversized, non-JSON, and malformed successful responses', async (context) => {
    const cases: readonly {
      readonly name: string;
      readonly response: Response;
      readonly maximumResponseBytes?: number;
    }[] = [
      {
        name: 'declared oversized response',
        response: jsonResponse(
          { ok: true },
          {
            headers: { 'content-length': '100' },
          },
        ),
        maximumResponseBytes: 10,
      },
      {
        name: 'streamed oversized response',
        response: jsonResponse('1234567890'),
        maximumResponseBytes: 5,
      },
      {
        name: 'non-JSON success',
        response: new Response('ok', {
          headers: { 'content-type': 'text/plain' },
        }),
      },
      {
        name: 'malformed JSON success',
        response: new Response('{', {
          headers: { 'content-type': 'application/json' },
        }),
      },
    ];

    for (const item of cases) {
      await context.test(item.name, async () => {
        const client = clientWithFetch(() => Promise.resolve(item.response), {
          ...(item.maximumResponseBytes === undefined
            ? {}
            : { maximumResponseBytes: item.maximumResponseBytes }),
        });
        const error = await rejectedApiError(
          client.callAuthenticated('saker_sync_pull', 'token', {}),
        );
        assert.equal(error.statusCode, 500);
        assert.equal(error.code, 'invalid_sync_store_response');
      });
    }
  });

  void test('rejects unsafe constructor and caller inputs before fetch', async () => {
    assert.throws(
      () =>
        new PostgrestRpcClient({
          fetch: () => Promise.resolve(jsonResponse(1)),
          publishableKey: 'key\r\ninjected: true',
          restUrl,
        }),
      TypeError,
    );

    let calls = 0;
    const client = clientWithFetch(() => {
      calls += 1;
      return Promise.resolve(jsonResponse(1));
    });
    const error = thrownApiError(() =>
      client.callAuthenticated('saker_sync_push', 'token\ninvalid', {}),
    );
    assert.equal(error.statusCode, 401);
    assert.equal(calls, 0);
    await assert.rejects(client.callAnonymous('../unsafe', {}), ApiError);
    assert.equal(calls, 0);
  });
});

function clientWithFetch(
  fetchImplementation: PostgrestFetch,
  overrides: {
    readonly maximumResponseBytes?: number;
    readonly timeoutMilliseconds?: number;
  } = {},
): PostgrestRpcClient {
  return new PostgrestRpcClient({
    fetch: fetchImplementation,
    publishableKey,
    restUrl,
    ...(overrides.maximumResponseBytes === undefined
      ? {}
      : { maximumResponseBytes: overrides.maximumResponseBytes }),
    ...(overrides.timeoutMilliseconds === undefined
      ? {}
      : { timeoutMilliseconds: overrides.timeoutMilliseconds }),
  });
}

function jsonResponse(value: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  if (!headers.has('content-type')) {
    headers.set('content-type', 'application/json; charset=utf-8');
  }
  return new Response(JSON.stringify(value), { ...init, headers });
}

function parseRequestBody(body: RequestInit['body']): unknown {
  if (typeof body !== 'string') assert.fail('Expected a string request body.');
  return JSON.parse(body) as unknown;
}

function thrownApiError(action: () => unknown): ApiError {
  try {
    action();
  } catch (error) {
    assert.ok(error instanceof ApiError);
    return error;
  }
  assert.fail('Expected an ApiError to be thrown.');
}

async function rejectedApiError(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ApiError);
    return error;
  }
  assert.fail('Expected an ApiError rejection.');
}
