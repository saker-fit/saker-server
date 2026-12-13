import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig, type LoadedSakerApiConfig } from '../src/config.js';
import { createLocalPublicationStore } from '../src/local-publication-runtime.js';
import { publicationCapabilities } from '../src/publication-capabilities.js';

const config = loadConfig({
  SAKER_API_BASE_URI: 'http://127.0.0.1:57999/api/v1',
  SAKER_AUTH_ISSUER: 'http://127.0.0.1:57999/auth/v1',
  SAKER_CANONICAL_ORIGIN: 'http://127.0.0.1:57999',
  SAKER_INSTANCE_ID: '99999999-8888-4777-8666-555555555555',
  SAKER_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic',
  SAKER_TRUST_PROXY_CIDRS: 'none',
  SAKER_SYNC_STORE: 'supabase_postgrest',
  SAKER_SUPABASE_REST_URL: 'http://127.0.0.1:57999/rest/v1',
});
const token = [
  'e30',
  Buffer.from(JSON.stringify({ role: 'saker_publication_executor' })).toString(
    'base64url',
  ),
  'synthetic',
].join('.');
const enabled = {
  SAKER_LOCAL_PUBLICATION_RUNTIME: 'disposable-synthetic-v1',
  SAKER_LOCAL_PUBLICATION_EXECUTOR_TOKEN: token,
};
let calls = 0;
const noNetwork = () => {
  calls++;
  return Promise.reject(new Error('Unexpected network'));
};
void test('ordinary entry stays dark; explicit owned local composition exposes complete availability without I/O', () => {
  assert.equal(createLocalPublicationStore(config, {}, noNetwork), undefined);
  const store = createLocalPublicationStore(config, enabled, noNetwork);
  assert(store !== undefined);
  assert.deepEqual(publicationCapabilities(store), [
    'publication_graph_v1',
    'publication_graph_v2',
    'activity_publications_v1',
    'publication_edits_v1',
  ]);
  assert.equal(calls, 0);
});
void test('incomplete, unsupported and ambient credentials fail before fetch, without reflecting secrets', () => {
  for (const environment of [
    { SAKER_LOCAL_PUBLICATION_EXECUTOR_TOKEN: token },
    {
      SAKER_LOCAL_PUBLICATION_RUNTIME: enabled.SAKER_LOCAL_PUBLICATION_RUNTIME,
    },
    { ...enabled, SAKER_LOCAL_PUBLICATION_RUNTIME: 'production' },
    { ...enabled, SAKER_LOCAL_PUBLICATION_EXECUTOR_TOKEN: 'secret-canary' },
  ]) {
    assert.throws(
      () => createLocalPublicationStore(config, environment, noNetwork),
      (error) =>
        error instanceof Error &&
        !error.message.includes('secret-canary') &&
        !error.message.includes(token),
    );
  }
  assert.equal(calls, 0);
});
void test('local runtime refuses remote, delegated, low-port, canary and proxy targets before network admission', () => {
  const cases: Partial<LoadedSakerApiConfig>[] = [
    { canonicalOrigin: new URL('https://a.example.test') },
    { canonicalOrigin: new URL('http://127.0.0.1:54322') },
    { apiBaseUri: new URL('http://127.0.0.1:57998/api/v1') },
    { apiBaseUri: new URL('http://127.0.0.1:57999/alternate') },
    { authIssuer: new URL('http://127.0.0.1:57998/auth/v1') },
    { syncStore: { kind: 'unavailable' } },
    {
      syncStore: {
        kind: 'supabase_postgrest',
        restUrl: new URL('http://127.0.0.1:57998/rest/v1/'),
      },
    },
    { syncCanarySubjects: ['11111111-2222-4333-8444-555555555555'] },
    { trustedProxyAddresses: ['127.0.0.1'] },
  ];
  for (const change of cases)
    assert.throws(
      () =>
        createLocalPublicationStore(
          { ...config, ...change },
          enabled,
          noNetwork,
        ),
      /local_publication_configuration_rejected/,
    );
  assert.equal(calls, 0);
});
