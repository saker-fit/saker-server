import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SignJWT, generateKeyPair, exportJWK } from 'jose';
import { buildApp } from '../src/app.js';
import { SupabaseAuthVerifier } from '../src/auth.js';
import type { SakerApiConfig } from '../src/config.js';
import type { ConnectStore } from '../src/connect-store.js';
import { UnavailableSyncStore } from '../src/store.js';

// Supabase Auth's OAuth 2.1 server issues ordinary project session JWTs plus a
// `client_id` claim. Connect AI deliberately does not use it (see
// docs/architecture/CONNECT_AI_SAKER_SIGN_IN.md). If it were ever switched on,
// such a token must not gain first-party access, manage AI grants, or stand in
// for the website's delegation assertion on any semantic route.
const owner = '11111111-2222-4333-8444-555555555555';
const session = '66666666-2222-4333-8444-555555555555';
const connection = '7d2b6c1e-4f0a-4c1b-9d3e-2a5f8b9c0d1e';
const issuer = 'https://project.supabase.co/auth/v1';
const config: SakerApiConfig = {
  apiBaseUri: new URL('https://saker.test/api/v1'),
  canonicalOrigin: new URL('https://saker.test'),
  authIssuer: new URL(issuer),
  authAudience: 'authenticated',
  host: '127.0.0.1',
  port: 3000,
  instanceId: '99999999-8888-4777-8666-555555555555',
  minimumClientVersion: 1,
  supabasePublishableKey: 'sb_publishable_test',
  syncCanarySubjects: [owner],
  trustedProxyAddresses: false,
  semanticReadsEnabled: true,
  plannerWritesEnabled: true,
  changesEnabled: true,
};
const pair = await generateKeyPair('ES256');
const jwk = await exportJWK(pair.publicKey);
const verifier = new SupabaseAuthVerifier(config, {
  fetch: () =>
    Promise.resolve(
      Response.json({ keys: [{ ...jwk, kid: 'test', alg: 'ES256' }] }),
    ),
});
// The claim set shown in Supabase's OAuth token-security guide.
const sessionClaims = {
  role: 'authenticated',
  is_anonymous: false,
  user_id: owner,
  email: 'athlete@example.test',
  aal: 'aal1',
  amr: [{ method: 'password', timestamp: 1 }],
  session_id: session,
};
const sign = (claims: Record<string, unknown>) =>
  new SignJWT({ ...sessionClaims, ...claims })
    .setProtectedHeader({ alg: 'ES256', kid: 'test' })
    .setSubject(owner)
    .setIssuer(issuer)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(pair.privateKey);

async function fixture() {
  const reached: string[] = [];
  const connectStore: ConnectStore = {
    call: (_p, action) => {
      reached.push('call:' + action);
      return Promise.resolve({});
    },
    connections: (_p, action) => {
      reached.push('connections:' + action);
      return Promise.resolve({ items: [] });
    },
    change: (_p, action) => {
      reached.push('change:' + action);
      return Promise.resolve({});
    },
  };
  const app = await buildApp({
    config,
    authVerifier: verifier,
    store: new UnavailableSyncStore(),
    connectStore,
    semanticStore: {
      read: () => {
        reached.push('semantic:read');
        return Promise.resolve({ items: [], has_more: false });
      },
    },
  });
  return { app, reached };
}
const window = 'from=2026-09-01T00:00:00Z&to=2026-10-01T00:00:00Z';
const routes: {
  method: 'GET' | 'POST' | 'DELETE';
  url: string;
  payload?: object;
}[] = [
  { method: 'GET', url: '/api/v1/me' },
  { method: 'GET', url: '/api/v1/weight?' + window },
  { method: 'GET', url: '/api/v1/ai/connections' },
  {
    method: 'POST',
    url: '/api/v1/ai/connections',
    payload: { permissions: ['profile:read'] },
  },
  { method: 'DELETE', url: '/api/v1/ai/connections/' + connection },
  { method: 'GET', url: '/api/v1/planner/workouts/' + connection },
  {
    method: 'POST',
    url: '/api/v1/planner/changes/apply',
    payload: { preview_id: connection },
  },
  {
    method: 'POST',
    url: '/api/v1/changes/preview',
    payload: {
      request_id: '0199e000-0000-7000-8000-000000000201',
      changes: [
        {
          domain: 'weight',
          command: 'create_weight_entry',
          expected_version: 0,
          payload: { weight_kg: 80, logged_at: '2026-11-06T07:00:00Z' },
        },
      ],
    },
  },
  {
    method: 'POST',
    url: '/api/v1/changes/apply',
    payload: { preview_id: connection },
  },
  {
    method: 'GET',
    url: '/api/v1/sync/pull?device_id=01994561-1223-7444-8555-000000000001&domain=weight&protocol_version=1&client_version=1&after_cursor=0&limit=50',
  },
];

void test('a Supabase OAuth client token is refused on first-party, grant-management and semantic routes', async (t) => {
  const { app, reached } = await fixture();
  t.after(() => app.close());
  for (const claims of [
    { client_id: '0b6c6a2e-1f3d-4c5b-8a7e-9d0c1b2a3f4e' },
    // Scope-looking claims never widen it: OIDC scope, metadata and self-asserted Saker scopes.
    { client_id: 'chatgpt', scope: 'openid email profile' },
    {
      client_id: 'chatgpt',
      user_metadata: { saker_scopes: ['planner:write'] },
    },
    {
      client_id: 'chatgpt',
      saker_scopes: [
        'profile:read',
        'weight:read',
        'planner:read',
        'planner:write',
        'weight:write',
      ],
    },
  ]) {
    const authorization = 'Bearer ' + (await sign(claims));
    for (const route of routes) {
      const response = await app.inject({
        method: route.method,
        url: route.url,
        headers: { authorization },
        ...(route.payload ? { payload: route.payload } : {}),
      });
      assert.ok(
        response.statusCode === 401 || response.statusCode === 403,
        route.method +
          ' ' +
          route.url +
          ' with ' +
          JSON.stringify(claims) +
          ' returned ' +
          String(response.statusCode),
      );
    }
  }
  assert.deepEqual(reached, [], 'no OAuth client token reached a store');
});

void test('the same session without client_id is first-party, so the refusal comes from the client claim', async (t) => {
  const { app, reached } = await fixture();
  t.after(() => app.close());
  const response = await app.inject({
    url: '/api/v1/ai/connections',
    headers: { authorization: 'Bearer ' + (await sign({})) },
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(reached, ['connections:list']);
});
