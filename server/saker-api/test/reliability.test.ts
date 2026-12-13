import assert from 'node:assert/strict';
import test from 'node:test';
import { buildApp } from '../src/app.js';
import type { SakerApiConfig } from '../src/config.js';
import { authenticationRequired } from '../src/errors.js';
import { UnavailableSyncStore } from '../src/store.js';
import { planSetDecoder, validatePlanRequest } from '../client/src/planner.js';

const id = '0199d000-0000-7000-8000-000000000001';
const config: SakerApiConfig = {
  apiBaseUri: new URL('https://api.saker.test/api/v1'),
  canonicalOrigin: new URL('https://saker.test'),
  authIssuer: new URL('https://project.supabase.co/auth/v1'),
  authAudience: 'authenticated',
  host: '127.0.0.1',
  port: 3000,
  instanceId: id,
  minimumClientVersion: 1,
  supabasePublishableKey: 'sb_publishable_test',
  syncCanarySubjects: [],
  trustedProxyAddresses: false,
  semanticReadsEnabled: true,
  plannerWritesEnabled: true,
};

void test('proxy-shared accounts have independent quotas and anonymous traffic cannot consume them', async (t) => {
  const app = await buildApp({
    config,
    store: new UnavailableSyncStore(),
    authVerifier: {
      verifyBearerToken: (token) => {
        if (!['owner', 'other'].includes(token))
          return Promise.reject(authenticationRequired());
        return Promise.resolve({
          subject:
            token === 'owner' ? id : '0199d000-0000-7000-8000-000000000002',
          accessToken: token,
        });
      },
    },
    semanticStore: {
      read: () => Promise.resolve({ items: [], has_more: false }),
    },
  });
  t.after(() => app.close());
  const request = (token?: string) =>
    app.inject({
      method: 'GET',
      url: '/api/v1/me',
      remoteAddress: '10.0.0.10',
      headers: token ? { authorization: 'Bearer ' + token } : {},
    });
  for (let n = 0; n < 125; n++) assert.equal((await request()).statusCode, 401);
  for (let n = 0; n < 120; n++)
    assert.equal((await request('owner')).statusCode, 200);
  assert.equal((await request('owner')).statusCode, 429);
  assert.equal((await request('other')).statusCode, 200);
});

void test('readiness requires the ongoing restricted semantic dependency when delegation is enabled', async (t) => {
  let ready = false;
  const sync = new UnavailableSyncStore();
  sync.isReady = () => Promise.resolve(true);
  const app = await buildApp({
    config: {
      ...config,
      delegation: {
        issuer: 'https://saker.test/mcp',
        audience: 'https://api.saker.test/api/v1',
        jwksUrl: new URL('https://saker.test/keys'),
      },
    },
    authVerifier: {
      verifyBearerToken: () =>
        Promise.resolve({ subject: id, accessToken: 'token' }),
    },
    store: sync,
    connectStore: {
      isReady: () => Promise.resolve(ready),
      call: () => Promise.resolve({}),
      connections: () => Promise.resolve({}),
    },
  });
  t.after(() => app.close());
  assert.equal((await app.inject('/healthz')).statusCode, 200);
  assert.equal((await app.inject('/readyz')).statusCode, 503);
  ready = true;
  assert.equal((await app.inject('/readyz')).statusCode, 200);
});

void test('additive effort reads tolerate old responses and new requests explicitly select or clear one target', () => {
  const set = {
    id,
    set_number: 1,
    target_reps: 8,
    target_weight_kg: 25,
    target_rpe: null,
    set_type: null,
    target_duration_seconds: null,
  };
  assert.equal(planSetDecoder(set).target_rir, null);
  const exercise = {
    id,
    catalog_exercise_id: id,
    custom_exercise_id: null,
    name: 'Press',
    rest_seconds: 90,
    warmup_rest_seconds: 60,
    notes: null,
    sets: [set],
  };
  const request = (effort: object) => ({
    request_id: id,
    actions: [
      {
        action: 'replace_exercises',
        id,
        expected_version: 1,
        exercises: [{ ...exercise, sets: [{ ...set, ...effort }] }],
      },
    ],
  });
  for (const effort of [
    {},
    { target_rpe: 8, target_rir: null },
    { target_rpe: null, target_rir: 2 },
    { target_rpe: null, target_rir: null },
  ])
    assert.doesNotThrow(() => validatePlanRequest('preview', request(effort)));
  for (const effort of [
    { target_rpe: 8, target_rir: 2 },
    { target_rir: -1 },
    { target_rir: 11 },
    { target_rpe: Infinity },
    { target_rir: '2' },
  ])
    assert.throws(() => validatePlanRequest('preview', request(effort)));
});
