import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { PostgrestFetch } from '../src/postgrest-rpc.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import {
  createConfiguredSyncStore,
  createSessionCheck,
} from '../src/runtime-store.js';
import { UnavailableSyncStore } from '../src/store.js';

void describe('createConfiguredSyncStore', () => {
  void test('keeps the default unavailable configuration fail-closed without touching the network', async () => {
    let fetchCalls = 0;
    const store = createConfiguredSyncStore(
      {
        supabasePublishableKey: 'sb_publishable_unused',
        syncStore: { kind: 'unavailable' },
      },
      () => {
        fetchCalls += 1;
        return Promise.reject(new Error('must not be called'));
      },
    );

    assert.equal(await store.isReady(), false);
    assert.equal(fetchCalls, 0);
  });

  void test('enables only the explicitly configured caller-scoped PostgREST store', async () => {
    let capturedUrl: string | undefined;
    let capturedHeaders: Headers | undefined;
    const fetchImplementation: PostgrestFetch = (input, init) => {
      capturedUrl = input.toString();
      capturedHeaders = new Headers(init.headers);
      return Promise.resolve(
        new Response('4', {
          headers: { 'content-type': 'application/json' },
        }),
      );
    };
    const store = createConfiguredSyncStore(
      {
        supabasePublishableKey: 'sb_publishable_runtime',
        syncStore: {
          kind: 'supabase_postgrest',
          restUrl: new URL('https://example.supabase.co/rest/v1/'),
        },
      },
      fetchImplementation,
    );

    assert.equal(await store.isReady(), true);
    assert.equal(
      capturedUrl,
      'https://example.supabase.co/rest/v1/rpc/saker_sync_contract_version',
    );
    assert.ok(capturedHeaders !== undefined);
    assert.equal(capturedHeaders.get('apikey'), 'sb_publishable_runtime');
    assert.equal(capturedHeaders.has('authorization'), false);
  });
});

void test('a signed-out session is refused even while the sync store is off', async () => {
  const config = loadConfig({
    SAKER_API_BASE_URI: 'https://api.saker.test/api/v1',
    SAKER_AUTH_ISSUER: 'https://example.supabase.co/auth/v1',
    SAKER_CANONICAL_ORIGIN: 'https://saker.test',
    SAKER_INSTANCE_ID: '99999999-8888-4777-8666-555555555555',
    SAKER_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_runtime',
    SAKER_SYNC_STORE: 'unavailable',
    SAKER_TRUST_PROXY_CIDRS: 'none',
  });
  const asked: [string, string | null][] = [];
  let answer = 'true';
  const app = await buildApp({
    config,
    store: new UnavailableSyncStore(),
    authVerifier: {
      verifyBearerToken: () =>
        Promise.resolve({
          subject: '11111111-2222-4333-8444-555555555555',
          accessToken: 'session-token',
        }),
    },
    weather: {
      providers: [],
      weatherKitHourlyBudget: 1,
      openWeatherHourlyBudget: 1,
    },
    sessionCheck: createSessionCheck(config, (input, init) => {
      asked.push([
        input.toString(),
        new Headers(init.headers).get('authorization'),
      ]);
      return answer === ''
        ? Promise.reject(new Error('unreachable'))
        : Promise.resolve(
            new Response(answer, {
              headers: { 'content-type': 'application/json' },
            }),
          );
    }),
  });
  const status = async () =>
    (
      await app.inject({
        url: '/api/v1/weather',
        headers: { authorization: 'Bearer session-token' },
      })
    ).statusCode;
  // A live session gets past the check (and then lacks a place to ask about).
  assert.equal(await status(), 400);
  assert.deepEqual(asked, [
    [
      'https://example.supabase.co/rest/v1/rpc/saker_account_access_allowed',
      'Bearer session-token',
    ],
  ]);
  answer = 'false';
  assert.equal(await status(), 401);
  answer = '';
  assert.equal(await status(), 503);
  await app.close();
});
