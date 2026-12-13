import assert from 'node:assert/strict';
import test from 'node:test';
import { buildApp } from '../src/app.js';
import { discoveryDocument, type SakerApiConfig } from '../src/config.js';
import {
  connectDatabaseError,
  SemanticConnectStore,
  type ConnectStore,
} from '../src/connect-store.js';
import { authenticationRequired } from '../src/errors.js';
import type { AuthenticatedPrincipal } from '../src/protocol.js';
import { UnavailableSyncStore } from '../src/store.js';
import {
  changeResultDecoder,
  validateChangeRequest,
} from '../client/src/changes.js';
import {
  SakerApiError,
  SakerClient,
  SakerClientError,
} from '../client/src/index.js';

interface Failure {
  error: { code: string; index?: number };
}
const instanceId = '0199e000-0000-7000-8000-000000000001';
const previewId = '0199e000-0000-7000-8000-0000000000f1';
const entityId = '0199e000-0000-7000-8000-0000000000a1';
const config: SakerApiConfig = {
  apiBaseUri: new URL('https://api.saker.test/api/v1'),
  canonicalOrigin: new URL('https://saker.test'),
  authIssuer: new URL('https://project.supabase.co/auth/v1'),
  authAudience: 'authenticated',
  host: '127.0.0.1',
  port: 3000,
  instanceId,
  minimumClientVersion: 1,
  supabasePublishableKey: 'sb_publishable_test',
  syncCanarySubjects: [],
  trustedProxyAddresses: false,
  changesEnabled: true,
};
const previewBody = {
  request_id: '0199e000-0000-7000-8000-000000000201',
  summary: 'Log today.',
  changes: [
    {
      domain: 'weight',
      command: 'create_weight_entry',
      expected_version: 0,
      payload: { weight_kg: 81.2, logged_at: '2026-11-06T07:00:00Z' },
    },
    {
      domain: 'water',
      command: 'update_water_entry',
      entity_id: entityId,
      expected_version: 3,
      payload: { amount_ml: 500 },
    },
  ],
};
const effect = {
  domain: 'weight',
  entity_type: 'weight_entry',
  id: entityId,
  version: 1,
  deleted: false,
};
const preview = {
  status: 'preview',
  preview_id: previewId,
  expires_at: '2026-11-06T12:15:00+00:00',
  summary: 'Log today.',
  changes: [
    {
      index: 0,
      domain: 'weight',
      command: 'create_weight_entry',
      entity_type: 'weight_entry',
      entity_id: entityId,
      expected_version: 0,
      before: null,
      after: { sync_id: entityId, weight_kg: 81.2, server_version: 1 },
      effects: [effect],
    },
  ],
};
const applied = {
  status: 'applied',
  preview_id: previewId,
  duplicate: false,
  effects: [effect],
};

async function fixture(
  result: (action: string, body: unknown) => unknown,
  overrides: Partial<SakerApiConfig> = {},
) {
  const calls: { action: string; body: unknown; delegated: boolean }[] = [];
  const connectStore: ConnectStore = {
    call: () => Promise.resolve({}),
    connections: () => Promise.resolve({}),
    change: (p, action, body) => {
      calls.push({ action, body, delegated: p.delegation !== undefined });
      return Promise.resolve().then(() => result(action, body));
    },
  };
  const app = await buildApp({
    config: { ...config, ...overrides },
    store: new UnavailableSyncStore(),
    authVerifier: {
      verifyBearerToken: (token) => {
        if (token === 'owner')
          return Promise.resolve({ subject: instanceId, accessToken: token });
        if (token === 'agent')
          return Promise.resolve({
            subject: instanceId,
            accessToken: token,
            delegation: {
              issuer: 'https://saker.test/mcp',
              audience: 'https://api.saker.test/api/v1',
              clientId: 'saker_website',
              approvedPreviewId: previewId,
            },
          });
        if (token === 'third')
          return Promise.resolve({
            subject: instanceId,
            accessToken: token,
            external: { clientId: 'other_app', scopes: ['weight:write'] },
          });
        return Promise.reject(authenticationRequired());
      },
    },
    connectStore,
  });
  const send = (
    method: 'GET' | 'POST',
    url: string,
    payload?: unknown,
    token = 'owner',
  ) =>
    app.inject({
      method,
      url,
      headers: { authorization: 'Bearer ' + token },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
  return { app, calls, send };
}

void test('discovery advertises changes_v1 only when changes are enabled', () => {
  assert.ok(discoveryDocument(config).capabilities.includes('changes_v1'));
  assert.ok(
    !discoveryDocument({
      ...config,
      changesEnabled: false,
    }).capabilities.includes('changes_v1'),
  );
});

void test('disabled changes are unavailable without reaching storage', async (t) => {
  const { app, calls, send } = await fixture(() => preview, {
    changesEnabled: false,
  });
  t.after(() => app.close());
  const response = await send('POST', '/api/v1/changes/preview', previewBody);
  assert.equal(response.statusCode, 503);
  assert.equal(response.json<Failure>().error.code, 'capability_unavailable');
  assert.equal(calls.length, 0);
});

void test('preview, apply and status reach the store and return decoded results', async (t) => {
  const { app, calls, send } = await fixture((action) =>
    action === 'preview'
      ? preview
      : action === 'apply'
        ? applied
        : { ...preview, status: 'pending' },
  );
  t.after(() => app.close());
  const reviewed = await send('POST', '/api/v1/changes/preview', previewBody);
  assert.equal(reviewed.statusCode, 200);
  assert.equal(reviewed.headers['cache-control'], 'no-store');
  assert.deepEqual(reviewed.json(), preview);
  const done = await send('POST', '/api/v1/changes/apply', {
    preview_id: previewId,
  });
  assert.deepEqual(done.json(), applied);
  const status = await send('GET', '/api/v1/changes/' + previewId);
  assert.equal(status.json<{ status: string }>().status, 'pending');
  assert.deepEqual(
    calls.map((c) => [c.action, c.body, c.delegated]),
    [
      ['preview', previewBody, false],
      ['apply', { preview_id: previewId }, false],
      ['status', { preview_id: previewId }, false],
    ],
  );
  const delegated = await send(
    'POST',
    '/api/v1/changes/apply',
    { preview_id: previewId },
    'agent',
  );
  assert.equal(delegated.statusCode, 200);
  assert.equal(calls.at(-1)?.delegated, true);
});

void test('malformed requests and third-party tokens never reach storage', async (t) => {
  const { app, calls, send } = await fixture(() => preview);
  t.after(() => app.close());
  const change = previewBody.changes[1];
  for (const body of [
    { ...previewBody, changes: [] },
    { ...previewBody, changes: Array.from({ length: 9 }, () => change) },
    { ...previewBody, changes: [change, change] },
    { ...previewBody, changes: [{ ...change, domain: 'social' }] },
    { ...previewBody, changes: [{ ...change, command: 'Drop Table' }] },
    { ...previewBody, changes: [{ ...change, entity_id: undefined }] },
    { ...previewBody, changes: [{ ...change, owner: instanceId }] },
    { ...previewBody, summary: 'x'.repeat(281) },
    { ...previewBody, request_id: 'not-a-uuid' },
    { ...previewBody, extra: true },
  ])
    assert.equal(
      (await send('POST', '/api/v1/changes/preview', body)).statusCode,
      400,
      JSON.stringify(body).slice(0, 80),
    );
  assert.equal(
    (
      await send('POST', '/api/v1/changes/apply', {
        preview_id: previewId,
        x: 1,
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (await send('GET', '/api/v1/changes/not-a-uuid')).statusCode,
    400,
  );
  assert.equal(
    (await send('GET', '/api/v1/changes/' + previewId + '?x=1')).statusCode,
    400,
  );
  assert.equal(
    (await send('POST', '/api/v1/changes/preview', previewBody, 'third'))
      .statusCode,
    403,
  );
  assert.equal(calls.length, 0);
});

void test('refusals map to 409 change_conflict and 422 with the failing index', async (t) => {
  let next: unknown = { status: 'conflict', code: 'change_conflict', index: 1 };
  const { app, send } = await fixture(() => next);
  t.after(() => app.close());
  let response = await send('POST', '/api/v1/changes/apply', {
    preview_id: previewId,
  });
  assert.equal(response.statusCode, 409);
  assert.equal(response.json<Failure>().error.code, 'change_conflict');
  assert.equal(response.json<Failure>().error.index, 1);
  next = { status: 'rejected', code: 'invalid_weight_kg', index: 0 };
  response = await send('POST', '/api/v1/changes/preview', previewBody);
  assert.equal(response.statusCode, 422);
  assert.equal(response.json<Failure>().error.code, 'invalid_weight_kg');
  assert.equal(response.json<Failure>().error.index, 0);
  next = { status: 'conflict', code: 'change_conflict', index: null };
  response = await send('POST', '/api/v1/changes/apply', {
    preview_id: previewId,
  });
  assert.equal(response.statusCode, 409);
  assert.equal(Object.hasOwn(response.json<Failure>().error, 'index'), false);
  next = { status: 'preview', preview_id: previewId };
  response = await send('POST', '/api/v1/changes/preview', previewBody);
  assert.equal(response.statusCode, 500);
});

void test('database errors use the Connect mapping', async (t) => {
  const failures: Record<string, [number, string]> = {
    '42501': [403, 'insufficient_scope'],
    PA404: [404, 'not_found'],
    PA409: [409, 'request_id_reused'],
    PA410: [410, 'preview_expired'],
    PA422: [422, 'domain_unavailable'],
    PA429: [429, 'preview_limit'],
    '22023': [400, 'invalid_request'],
    '08006': [503, 'semantic_dependency_unavailable'],
  };
  let code = '42501';
  const { app, send } = await fixture(() => {
    throw connectDatabaseError({ code });
  });
  t.after(() => app.close());
  for (const [sqlstate, [status, apiCode]] of Object.entries(failures)) {
    code = sqlstate;
    const response = await send('POST', '/api/v1/changes/apply', {
      preview_id: previewId,
    });
    assert.equal(response.statusCode, status, sqlstate);
    assert.equal(response.json<Failure>().error.code, apiCode, sqlstate);
  }
});

void test('first-party changes use saker_api_change; delegated ones use approval-bound semantic actions', async () => {
  const rpcCalls: unknown[] = [];
  const executed: unknown[] = [];
  const store = new SemanticConnectStore(
    { read: () => Promise.resolve({}) },
    {
      callAuthenticated: <T>(name: string, token: string, body: unknown) => {
        rpcCalls.push([name, token, body]);
        return Promise.resolve(applied as T);
      },
      callAnonymous: () => Promise.reject(new Error('unused')),
    },
    {
      execute: (_p, action, body) => {
        executed.push([action, body]);
        return Promise.resolve(applied);
      },
    },
  );
  const owner: AuthenticatedPrincipal = {
    subject: instanceId,
    accessToken: 'owner',
  };
  await store.change(owner, 'preview', previewBody);
  await store.change(
    {
      ...owner,
      delegation: {
        issuer: 'https://saker.test/mcp',
        audience: 'https://api.saker.test/api/v1',
        clientId: 'saker_website',
        approvedPreviewId: previewId,
      },
    },
    'apply',
    { preview_id: previewId },
  );
  assert.deepEqual(rpcCalls, [
    ['saker_api_change', 'owner', { p_action: 'preview', p_body: previewBody }],
  ]);
  assert.deepEqual(executed, [['change_apply', { preview_id: previewId }]]);
});

void test('client contract validates requests and decodes every result shape', () => {
  assert.doesNotThrow(() => validateChangeRequest('preview', previewBody));
  assert.throws(() =>
    validateChangeRequest('preview', {
      ...previewBody,
      changes: [{ ...previewBody.changes[1], expected_version: -1 }],
    }),
  );
  assert.throws(() =>
    validateChangeRequest('remove', { preview_id: previewId }),
  );
  assert.equal(changeResultDecoder(preview).status, 'preview');
  assert.equal(
    changeResultDecoder({ ...preview, status: 'pending' }).status,
    'pending',
  );
  assert.deepEqual(changeResultDecoder({ ...applied, duplicate: true }), {
    ...applied,
    duplicate: true,
  });
  assert.deepEqual(
    changeResultDecoder({
      status: 'expired',
      preview_id: previewId,
      expires_at: '2026-11-06T12:15:00+00:00',
    }).status,
    'expired',
  );
  // Gapped or reordered changes are an incomplete review.
  assert.throws(() =>
    changeResultDecoder({
      ...preview,
      changes: [{ ...preview.changes[0], index: 1 }],
    }),
  );
  assert.throws(() =>
    changeResultDecoder({
      ...applied,
      effects: [{ ...effect, domain: 'social' }],
    }),
  );
});

void test('client sends changes after discovering changes_v1 and surfaces the conflict index', async () => {
  const discovery = {
    discovery_version: 1,
    instance_id: instanceId,
    canonical_origin: 'https://saker.test',
    api_base_uri: 'https://saker.test/api/v1',
    auth_issuer: 'https://project.supabase.co/auth/v1',
    supported_api_versions: [1],
    capabilities: ['changes_v1'],
    minimum_client_version: 1,
  };
  const requests: string[] = [];
  const client = new SakerClient({
    origin: 'https://saker.test',
    expectedInstanceId: instanceId,
    expectedAuthIssuer: 'https://project.supabase.co/auth/v1',
    accessToken: () => 'secret',
    fetch: (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      requests.push((init?.method ?? 'GET') + ' ' + url.pathname);
      if (['/.well-known/saker', '/api/v1/instance'].includes(url.pathname))
        return Promise.resolve(Response.json(discovery));
      if (url.pathname === '/api/v1/changes/preview')
        return Promise.resolve(Response.json(preview));
      if (url.pathname === '/api/v1/changes/' + previewId)
        return Promise.resolve(
          Response.json({ ...preview, status: 'pending' }),
        );
      return Promise.resolve(
        Response.json(
          {
            error: {
              code: 'change_conflict',
              failure_kind: 'permanent_request',
              request_id: 'req-1',
              index: 1,
            },
          },
          { status: 409 },
        ),
      );
    },
  });
  assert.equal(
    (await client.previewChanges(previewBody as never)).status,
    'preview',
  );
  assert.equal((await client.changeStatus(previewId)).status, 'pending');
  await assert.rejects(
    client.applyChanges({ preview_id: previewId }),
    (error: unknown) =>
      error instanceof SakerApiError &&
      error.status === 409 &&
      error.code === 'change_conflict' &&
      error.index === 1,
  );
  await assert.rejects(
    client.previewChanges({ ...previewBody, changes: [] }),
    SakerClientError,
  );
  assert.ok(requests.includes('POST /api/v1/changes/preview'));
  assert.ok(requests.includes('GET /api/v1/changes/' + previewId));
  assert.ok(requests.includes('POST /api/v1/changes/apply'));
});
