import { workoutDetailDecoder } from '../client/src/contracts.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SignJWT, generateKeyPair, exportJWK } from 'jose';
import { buildApp } from '../src/app.js';
import { SupabaseAuthVerifier } from '../src/auth.js';
import type { SakerApiConfig } from '../src/config.js';
import { UnavailableSyncStore } from '../src/store.js';
import { PostgrestSemanticStore, type SemanticRead } from '../src/semantic.js';
import { externalAuthorization } from '../src/permissions.js';
import { ApiError } from '../src/errors.js';
import {
  SakerClient,
  SakerClientError,
  SakerApiError,
} from '../client/src/index.js';

const owner = '11111111-2222-4333-8444-555555555555';
const other = '11111111-2222-4333-8444-555555555556';
const instanceId = '99999999-8888-4777-8666-555555555555';
const entityId = '01994561-1223-7444-8555-000000000001';
const issuer = 'https://project.supabase.co/auth/v1';
const window = { from: '2026-09-01T00:00:00Z', to: '2026-10-01T00:00:00Z' };
const query = new URLSearchParams(window).toString();
const config: SakerApiConfig = {
  apiBaseUri: new URL('https://saker.test/api/v1'),
  canonicalOrigin: new URL('https://saker.test'),
  authIssuer: new URL(issuer),
  authAudience: 'authenticated',
  host: '127.0.0.1',
  port: 3000,
  instanceId,
  minimumClientVersion: 1,
  supabasePublishableKey: 'sb_publishable_test',
  syncCanarySubjects: [owner],
  trustedProxyAddresses: false,
  semanticReadsEnabled: true,
};
const pair = await generateKeyPair('ES256');
const jwk = await exportJWK(pair.publicKey);
const verifier = new SupabaseAuthVerifier(config, {
  fetch: () =>
    Promise.resolve(
      Response.json({ keys: [{ ...jwk, kid: 'test', alg: 'ES256' }] }),
    ),
});
async function token(claims: Record<string, unknown> = {}) {
  return new SignJWT({ role: 'authenticated', is_anonymous: false, ...claims })
    .setProtectedHeader({ alg: 'ES256', kid: 'test' })
    .setSubject(typeof claims.sub === 'string' ? claims.sub : owner)
    .setIssuer(typeof claims.iss === 'string' ? claims.iss : issuer)
    .setAudience(typeof claims.aud === 'string' ? claims.aud : 'authenticated')
    .setExpirationTime(typeof claims.exp === 'number' ? claims.exp : '5m')
    .sign(pair.privateKey);
}
async function fixture(overrides: Partial<SakerApiConfig> = {}) {
  const calls: { subject: string; read: SemanticRead }[] = [];
  const app = await buildApp({
    config: { ...config, ...overrides },
    authVerifier: verifier,
    store: new UnavailableSyncStore(),
    semanticStore: {
      read(principal, read) {
        calls.push({ subject: principal.subject, read });
        if (read.id !== null) return Promise.resolve({ item: null });
        if (read.resource === 'nutrition')
          return Promise.resolve({
            ...window,
            entry_count: 2,
            energy_kcal: 500,
            protein_g: 20,
            carbs_g: 50,
            fat_g: 10,
          });
        if (
          read.resource !== 'weight' ||
          principal.subject !== owner ||
          read.after !== null
        )
          return Promise.resolve({ items: [], has_more: false });
        return Promise.resolve({
          items: [
            {
              id: entityId,
              weight_kg: 80,
              logged_at: window.from,
              source: 'manual',
              server_version: 7,
              user_id: owner,
            },
          ],
          has_more: true,
          next_after: entityId,
        });
      },
    },
  });
  return { app, calls };
}
void test('semantic authentication rejects invalid identities before reading private data', async (t) => {
  const { app, calls } = await fixture();
  t.after(() => app.close());
  for (const authorization of [
    undefined,
    'Basic abc',
    'Bearer two tokens',
    'Bearer garbage',
    'Bearer ' + (await token({ exp: 1 })),
    'Bearer ' + (await token({ iss: 'https://wrong.test' })),
    'Bearer ' + (await token({ aud: 'wrong' })),
    'Bearer ' + (await token({ is_anonymous: true })),
    'Bearer ' + (await token({ role: 'service_role' })),
  ]) {
    const response = await app.inject({
      url: '/api/v1/weight?' + query,
      headers: authorization === undefined ? {} : { authorization },
    });
    assert.equal(response.statusCode, 401);
    assert.equal(calls.length, 0);
  }
});
void test('primary OAuth tokens cannot substitute for independent website delegation', async (t) => {
  const { app, calls } = await fixture();
  t.after(() => app.close());
  for (const claims of [
    { client_id: 'external' },
    { client_id: 'external', scope: 'weight:read' },
    { client_id: 'external', user_metadata: { saker_scopes: ['weight:read'] } },
    { client_id: 'external', saker_scopes: ['weight:write'] },
  ]) {
    const response = await app.inject({
      url: '/api/v1/weight?' + query,
      headers: { authorization: 'Bearer ' + (await token(claims)) },
    });
    assert.equal(response.statusCode, 403);
  }
  assert.equal(calls.length, 0);
  const bearer = await token({
    client_id: 'external',
    saker_scopes: ['weight:read'],
  });
  const allowed = await app.inject({
    url: '/api/v1/weight?' + query,
    headers: { authorization: 'Bearer ' + bearer },
  });
  assert.equal(allowed.statusCode, 403);
  assert.equal(calls.length, 0);
  const me = await app.inject({
    url: '/api/v1/me',
    headers: { authorization: 'Bearer ' + bearer },
  });
  assert.equal(me.statusCode, 403);
  const sync = await app.inject({
    url:
      '/api/v1/sync/pull?device_id=' +
      entityId +
      '&domain=weight&protocol_version=1&client_version=1&after_cursor=0&limit=50',
    headers: { authorization: 'Bearer ' + bearer },
  });
  assert.equal(sync.statusCode, 403);
  for (const claims of [
    { client_id: null },
    { client_id: '' },
    { client_id: 32 },
    { saker_scopes: ['weight:read'] },
    { client_id: 'external', saker_scopes: 'weight:read' },
  ])
    assert.throws(() => externalAuthorization(claims), ApiError);
});
void test('bounded ranges, unknown ownership fields, duplicate and oversized parameters are rejected', async (t) => {
  const { app, calls } = await fixture();
  t.after(() => app.close());
  const authorization = 'Bearer ' + (await token());
  for (const suffix of [
    '',
    '?from=2026-02-30T00:00:00Z&to=2026-03-10T00:00:00Z',
    '?from=2026-09-02T00:00:00Z&to=2026-09-01T00:00:00Z',
    '?from=2026-01-01T00:00:00Z&to=2026-10-01T00:00:00Z',
    '?' + query + '&limit=101',
    '?' + query + '&limit=0',
    '?' + query + '&limit=1.5',
    '?' + query + '&limit=1&limit=2',
    '?' + query + '&user_id=' + other,
    '?' + query + '&from=x',
    '?' + query + '&page_token=' + 'a'.repeat(513),
  ]) {
    const response = await app.inject({
      url: '/api/v1/weight' + suffix,
      headers: { authorization },
    });
    assert.equal(response.statusCode, 400, suffix);
  }
  assert.equal(calls.length, 0);
});
void test('pages bind caller, instance, endpoint and range, hide metadata, and use no-store', async (t) => {
  const { app, calls } = await fixture();
  t.after(() => app.close());
  const authorization = 'Bearer ' + (await token());
  const first = await app.inject({
    url: '/api/v1/weight?' + query,
    headers: { authorization },
  });
  const body = first.json<{
    items: Record<string, unknown>[];
    next_page_token: string;
  }>();
  assert.equal(first.headers['cache-control'], 'no-store');
  assert.equal(body.items[0]?.user_id, undefined);
  assert.equal(body.items[0]?.server_version, undefined);
  const page = '&page_token=' + body.next_page_token;
  const second = await app.inject({
    url: '/api/v1/weight?' + query + page,
    headers: { authorization },
  });
  assert.deepEqual(second.json(), { items: [], has_more: false });
  assert.equal(calls[1]?.read.after, entityId);
  for (const url of [
    '/api/v1/workouts?' + query + page,
    '/api/v1/weight?' + query.replace('09-01', '09-02') + page,
  ])
    assert.equal(
      (await app.inject({ url, headers: { authorization } })).statusCode,
      400,
    );
  assert.equal(
    (
      await app.inject({
        url: '/api/v1/weight?' + query + page,
        headers: { authorization: 'Bearer ' + (await token({ sub: other })) },
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (
      await app.inject({
        url: '/api/v1/workouts/' + entityId,
        headers: { authorization },
      })
    ).statusCode,
    404,
  );
  assert.equal(
    (await app.inject({ url: '/api/v2/me', headers: { authorization } }))
      .statusCode,
    404,
  );
});
void test('client discovers, verifies instance, injects bearer and decodes every semantic read', async (t) => {
  const { app } = await fixture();
  t.after(() => app.close());
  let tokens = 0;
  const bearer = await token();
  const client = new SakerClient({
    origin: 'https://saker.test',
    expectedInstanceId: instanceId,
    expectedAuthIssuer: issuer,
    accessToken: () => {
      tokens++;
      return bearer;
    },
    fetch: async (input, init) => {
      const url = new URL(
        input instanceof Request ? input.url : input.toString(),
      );
      assert.equal(init?.redirect, 'error');
      const headers = Object.fromEntries(new Headers(init.headers));
      if (
        url.pathname.includes('instance') ||
        url.pathname.includes('.well-known')
      )
        assert.equal(headers.authorization, undefined);
      const response = await app.inject({
        url: url.pathname + url.search,
        headers,
      });
      return new Response(response.body, {
        status: response.statusCode,
        headers: response.headers as Record<string, string>,
      });
    },
  });
  const discovery = await client.discover();
  discovery.capabilities.length = 0;
  assert.equal(client.supports('weight_read_v1'), true);
  assert.equal(tokens, 0);
  assert.equal((await client.me()).id, owner);
  const page = await client.weight(window);
  assert.equal(page.items[0]?.weight_kg, 80);
  assert.equal(
    (await client.weight({ ...window, page_token: page.next_page_token ?? '' }))
      .has_more,
    false,
  );
  assert.equal((await client.nutritionSummary(window)).energy_kcal, 500);
  assert.deepEqual((await client.workouts(window)).items, []);
  assert.deepEqual(
    (await client.planner({ from: '2026-09-01', to: '2026-10-01' })).items,
    [],
  );
  assert.deepEqual((await client.recovery(window)).items, []);
  await assert.rejects(
    client.workout(entityId),
    (error: unknown) =>
      error instanceof SakerApiError &&
      error.status === 404 &&
      error.code === 'not_found',
  );
});
void test('disabled semantic capability remains unavailable and does not change old discovery', async (t) => {
  const { app, calls } = await fixture({ semanticReadsEnabled: false });
  t.after(() => app.close());
  const discovery = (await app.inject({ url: '/.well-known/saker' })).json<{
    capabilities: string[];
  }>();
  assert.equal(discovery.capabilities.includes('weight_read_v1'), false);
  assert.equal(discovery.capabilities.includes('sync_water_v1'), true);
  assert.equal(
    (
      await app.inject({
        url: '/api/v1/weight?' + query,
        headers: { authorization: 'Bearer ' + (await token()) },
      })
    ).statusCode,
    503,
  );
  assert.equal(calls.length, 0);
});
void test('semantic PostgREST adapter forwards only validated bearer and bounded query, never an owner', async () => {
  let captured: unknown;
  const store = new PostgrestSemanticStore({
    callAnonymous: () => Promise.reject(new Error('unexpected')),
    callAuthenticated: <T>(
      name: string,
      bearer: string,
      body: Readonly<Record<string, unknown>>,
    ) => {
      captured = { name, bearer, body };
      return Promise.resolve({ items: [], has_more: false } as T);
    },
  });
  await store.read(
    { subject: owner, accessToken: 'private-token' },
    { resource: 'weight', ...window, after: null, limit: 50, id: null },
  );
  assert.deepEqual(captured, {
    name: 'saker_api_read',
    bearer: 'private-token',
    body: {
      p_resource: 'weight',
      p_from: window.from,
      p_to: window.to,
      p_after: null,
      p_limit: 50,
      p_id: null,
    },
  });
});
void test('client refuses untrusted discovery, changed instance/version, missing capabilities and redirects before any bearer', async () => {
  const baseline = {
    discovery_version: 1,
    instance_id: instanceId,
    canonical_origin: 'https://saker.test',
    api_base_uri: 'https://saker.test/api/v1',
    auth_issuer: issuer,
    supported_api_versions: [1],
    capabilities: ['profile_read_v1'],
    minimum_client_version: 1,
  };
  for (const patch of [
    { instance_id: other },
    { auth_issuer: 'https://evil.test' },
    { supported_api_versions: [2] },
    { discovery_version: 2 },
    { api_base_uri: 'https://evil.test/api/v1' },
    { capabilities: [] },
  ]) {
    let tokens = 0;
    const client = new SakerClient({
      origin: 'https://saker.test',
      expectedInstanceId: instanceId,
      expectedAuthIssuer: issuer,
      accessToken: () => {
        tokens++;
        return 'secret';
      },
      fetch: () => Promise.resolve(Response.json({ ...baseline, ...patch })),
    });
    await assert.rejects(client.me(), SakerClientError);
    assert.equal(tokens, 0);
  }
  let reads = 0;
  const changed = new SakerClient({
    origin: 'https://saker.test',
    expectedInstanceId: instanceId,
    expectedAuthIssuer: issuer,
    accessToken: () => {
      throw new Error('never');
    },
    fetch: () =>
      Promise.resolve(
        Response.json({
          ...baseline,
          ...(++reads === 2 ? { instance_id: other } : {}),
        }),
      ),
  });
  await assert.rejects(changed.me(), SakerClientError);
});
void test('client bounds stalled transport, cancellation, response size and malformed error decoding', async () => {
  const common = {
    origin: 'https://saker.test',
    expectedInstanceId: instanceId,
    expectedAuthIssuer: issuer,
    accessToken: () => 'secret',
  };
  const stalled = new SakerClient({
    ...common,
    timeoutMilliseconds: 10,
    fetch: () =>
      new Promise(() => {
        /* Deliberately stalled transport. */
      }),
  });
  await assert.rejects(
    stalled.discover(),
    (e: unknown) => e instanceof SakerClientError && e.code === 'timeout',
  );
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    stalled.discover({ signal: controller.signal }),
    (e: unknown) => e instanceof SakerClientError && e.code === 'aborted',
  );
  const large = new SakerClient({
    ...common,
    maximumResponseBytes: 10,
    fetch: () => Promise.resolve(Response.json({ data: 'a'.repeat(100) })),
  });
  await assert.rejects(
    large.discover(),
    (e: unknown) =>
      e instanceof SakerClientError && e.code === 'response_too_large',
  );
  for (const body of [
    {
      error: {
        code: 'rate_limited',
        failure_kind: 'rate_limited',
        request_id: 'request-1',
        retry_after_seconds: 60,
      },
    },
    { error: { message: 'private database dump' } },
  ]) {
    const client = new SakerClient({
      ...common,
      fetch: () => Promise.resolve(Response.json(body, { status: 429 })),
    });
    await assert.rejects(client.discover(), (e: unknown) =>
      body.error.code === undefined
        ? e instanceof SakerClientError && e.code === 'invalid_error_response'
        : e instanceof SakerApiError && e.retryAfterSeconds === 60,
    );
  }
});

void test('malformed storage responses and errors never expose credentials or private payloads', async (t) => {
  const marker = 'private-fixture-note';
  const app = await buildApp({
    config,
    authVerifier: verifier,
    store: new UnavailableSyncStore(),
    semanticStore: {
      read: () =>
        Promise.resolve({
          items: [{ id: entityId, weight_kg: marker }],
          has_more: false,
        }),
    },
  });
  t.after(() => app.close());
  const bearer = await token();
  const response = await app.inject({
    url: '/api/v1/weight?' + query,
    headers: { authorization: 'Bearer ' + bearer },
  });
  assert.equal(response.statusCode, 500);
  assert.equal(
    response.json<{ error: { code: string } }>().error.code,
    'invalid_semantic_store_response',
  );
  assert.equal(response.body.includes(marker), false);
  assert.equal(response.body.includes(bearer), false);
});
void test('client rejects invalid date bounds before token acquisition or transport', async () => {
  const client = new SakerClient({
    origin: 'https://saker.test',
    expectedInstanceId: instanceId,
    expectedAuthIssuer: issuer,
    accessToken: () => {
      throw new Error('must not acquire');
    },
    fetch: () => Promise.reject(new Error('must not fetch')),
  });
  for (const range of [
    { from: '2026-02-30T00:00:00Z', to: '2026-03-02T00:00:00Z' },
    { from: window.to, to: window.from },
    { from: '2026-01-01T00:00:00Z', to: window.to },
  ])
    await assert.rejects(
      client.weight(range),
      (e: unknown) =>
        e instanceof SakerClientError && e.code === 'invalid_query',
    );
});

void test('workout detail preserves legacy nullable set types and optional metrics', () => {
  const detail = workoutDetailDecoder({
    id: entityId,
    name: 'Legacy workout',
    logged_at: window.from,
    workout_date: null,
    duration_seconds: 0,
    completion_status: 'completed',
    notes: '',
    exercises: [
      {
        id: entityId,
        name: 'Legacy exercise',
        equipment: '',
        sets: [
          {
            id: entityId,
            set_number: 1,
            set_type: null,
            reps: 0,
            weight_kg: 0,
            effective_resistance_kg: null,
            duration_seconds: null,
            distance_m: null,
            rpe: null,
            completed: false,
          },
        ],
      },
    ],
  });
  assert.equal(detail.exercises[0]?.sets[0]?.set_type, null);
});
