import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LoadedSakerApiConfig } from '../src/config.js';
import { buildSyntheticFederationRuntime } from '../src/synthetic-federation-runtime.js';

const origin = 'http://127.0.0.1:57991';
const peer = 'http://127.0.0.1:57992';
const token = (role: string) =>
  `e30.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.synthetic`;
function config(): LoadedSakerApiConfig {
  return {
    host: '127.0.0.1',
    port: 3000,
    instanceId: '44444444-2222-4333-8444-555555555555',
    canonicalOrigin: new URL(origin),
    apiBaseUri: new URL(origin + '/api/v1'),
    authIssuer: new URL(origin + '/auth/v1'),
    authAudience: 'authenticated',
    supabasePublishableKey: 'synthetic-publishable',
    syncCanarySubjects: [],
    trustedProxyAddresses: false,
    minimumClientVersion: 1,
    syncStore: {
      kind: 'supabase_postgrest',
      restUrl: new URL(origin + '/rest/v1'),
    },
  };
}
const options = {
  peerOrigins: [origin, peer] as const,
  publicationExecutorToken: token('saker_publication_executor'),
  federationExecutorToken: token('saker_federation_executor'),
};

void test('synthetic runtime wires actual home executor, preserves auth and snapshots home URLs', async () => {
  const calls: { url: string; headers: Headers }[] = [];
  const original = config();
  const app = await buildSyntheticFederationRuntime(original, {
    ...options,
    fetch: (url, init) => {
      calls.push({
        url: url instanceof Request ? url.url : url.toString(),
        headers: new Headers(init?.headers),
      });
      return Promise.resolve(
        new Response('null', {
          headers: { 'content-type': 'application/json' },
        }),
      );
    },
  });
  try {
    original.canonicalOrigin.port = '57993';
    original.authIssuer.port = '57993';
    if (original.syncStore.kind === 'supabase_postgrest')
      original.syncStore.restUrl.port = '57993';
    assert.equal((await app.inject('/healthz')).statusCode, 200);
    assert.equal(
      (
        await app.inject({
          url: '/api/v1/federation/consent',
          headers: { host: '127.0.0.1:57991' },
        })
      ).statusCode,
      401,
    );
    assert.equal(calls.length, 0);
    const response = await app.inject({
      url: '/.well-known/webfinger?resource=acct:chosen_actor@127.0.0.1:57991',
      headers: { host: '127.0.0.1:57991' },
    });
    assert.equal(response.statusCode, 404);
    assert.equal(calls.length, 1);
    const call = calls[0];
    assert.ok(call);
    assert.equal(call.url, origin + '/rest/v1/rpc/saker_federation_discovery');
    assert.equal(
      call.headers.get('authorization'),
      'Bearer ' + options.federationExecutorToken,
    );
  } finally {
    await app.close();
  }
});

void test('runtime rejects split homes, ambient roles and non-paired gateways without network', async () => {
  const fetch = () => {
    throw new Error('unexpected_network');
  };
  for (const override of [
    { federationExecutorToken: token('service_role') },
    { publicationExecutorToken: token('authenticated') },
    { peerOrigins: [origin, origin] as const },
    { peerOrigins: [origin, 'https://example.invalid'] as const },
  ])
    await assert.rejects(
      buildSyntheticFederationRuntime(config(), {
        ...options,
        ...override,
        fetch,
      }),
    );
  for (const changed of [
    { ...config(), host: '0.0.0.0' },
    { ...config(), authIssuer: new URL(peer + '/auth/v1') },
  ])
    await assert.rejects(
      buildSyntheticFederationRuntime(changed, { ...options, fetch }),
    );
});
