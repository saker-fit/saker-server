import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../src/app.js';
import {
  buildSyntheticFederationApp,
  syntheticFederationStoreMethods,
  type BuildSyntheticFederationAppOptions,
} from '../src/synthetic-federation-app.js';
import { ValidatedActorCardReview } from '../src/actor-card-review.js';
import {
  authenticationRequired,
  dependencyUnavailable,
} from '../src/errors.js';
import type { SakerApiConfig } from '../src/config.js';
import type { ActorCardStore } from '../src/actor-card-store.js';
import type {
  PublicationStore,
  PublicationReceipt,
} from '../src/publication-store.js';
import type { FederationStore } from '../src/federation-store.js';
import type { AuthenticatedPrincipal } from '../src/protocol.js';
import type { SyncStore } from '../src/store.js';

const origin = 'http://127.0.0.1:57991',
  peer = 'http://127.0.0.1:57992';
const owner = '11111111-2222-4333-8444-555555555555';
const actorUuid = '22222222-2222-4333-8444-555555555555';
const postUuid = '33333333-2222-4333-8444-555555555555';
const instanceId = '44444444-2222-4333-8444-555555555555';
const sessionId = '55555555-2222-4333-8444-555555555555';
const deviceId = '0198b7f6-4d2a-7a8b-8c9d-001122334455';
const operationId = '0198b7f6-4d2a-7a8b-8c9d-001122334401';
const date = '2026-10-29T00:00:00.000Z';
const pair = generateKeyPairSync('ed25519');
const review = ValidatedActorCardReview.parse(
  Buffer.from(
    JSON.stringify({
      actor_card_version: 1,
      handle: 'chosen_actor',
      display_name: 'Chosen name',
      biography: 'Chosen biography',
      avatar: null,
    }),
  ),
);
function config(): SakerApiConfig {
  return {
    canonicalOrigin: new URL(origin),
    apiBaseUri: new URL(origin + '/api/v1'),
    authIssuer: new URL(origin + '/auth/v1'),
    authAudience: 'authenticated',
    supabasePublishableKey: 'sb_publishable_owned_synthetic',
    host: '127.0.0.1',
    port: 3000,
    instanceId,
    syncCanarySubjects: [],
    trustedProxyAddresses: false,
    minimumClientVersion: 1,
    syncStore: {
      kind: 'supabase_postgrest',
      restUrl: new URL(origin + '/rest/v1'),
    },
  };
}
function fixture() {
  const calls: {
    sync: AuthenticatedPrincipal[];
    publication: AuthenticatedPrincipal[];
    card: AuthenticatedPrincipal[];
  } = {
    sync: [],
    publication: [],
    card: [],
  };
  const fail = () => Promise.reject(dependencyUnavailable());
  const cards: ActorCardStore = {
    currentActorCard: (principal) => {
      calls.card.push(principal);
      return Promise.resolve({
        actor_card_version: 1,
        actor_id: null,
        revision: 0,
        state: 'absent',
        operation_id: null,
        updated_at: null,
      });
    },
    prepareActorCard: fail,
    commitActorCard: fail,
    actorCardStatus: fail,
    putActorCardImage: fail,
    withdrawActorCard: fail,
    readActorCard: fail,
    readActorCardAsset: fail,
  };
  const receipt: PublicationReceipt = {
    publication_version: 1,
    operation_id: operationId,
    review_sha256: 'a'.repeat(64),
    actor_id: actorUuid,
    post_id: postUuid,
    visibility: 'private',
    state: 'prepared',
    media: [],
  };
  const publications: PublicationStore & { cards: ActorCardStore } = {
    cards,
    prepare: fail,
    putImage: fail,
    commit: fail,
    status: (principal) => {
      calls.publication.push(principal);
      return Promise.resolve(receipt);
    },
  };
  const store: SyncStore = {
    isReady: () => Promise.resolve(true),
    registerDevice: (principal, id) => {
      calls.sync.push(principal);
      return Promise.resolve({
        device_id: id,
        device_status: 'active',
        protocol_version: 1,
        minimum_client_version: 1,
        registered_at: date,
        last_seen_at: date,
        server_time: date,
      });
    },
    push: fail,
    pull: fail,
    snapshot: fail,
  };
  const federationStore: FederationStore = {
    currentConsent: () =>
      Promise.resolve({
        federation_version: 1,
        actor_id: actorUuid,
        actor_uri: `${origin}/federation/actors/${actorUuid}`,
        enabled: true,
        card_revision: 1,
        consent_epoch: 1,
      }),
    consent: fail,
    send: fail,
    peer: () => Promise.resolve(undefined),
    receive: fail,
    discovery: () =>
      Promise.resolve({
        canonicalOrigin: origin,
        actorUuid,
        instanceId,
        review,
        publicKey: pair.publicKey,
      }),
    publish: fail,
    withdraw: fail,
    interact: fail,
    block: fail,
    rotateKey: fail,
    erase: fail,
    eraseStatus: fail,
    feed: fail,
    object: fail,
    notifications: fail,
    markNotifications: fail,
    publicationStatus: fail,
    publicationSource: fail,
    blocks: fail,
    collection: fail,
    publicObject: fail,
    defederate: fail,
    trustIssuer: fail,
    remoteReports: fail,
    refreshPeer: fail,
    issuer: fail,
    markIssuerVerified: fail,
  };
  const options: BuildSyntheticFederationAppOptions = {
    config: config(),
    authVerifier: {
      verifyBearerToken: (token) =>
        token === 'owner-token'
          ? Promise.resolve({ subject: owner, sessionId, accessToken: token })
          : Promise.reject(authenticationRequired()),
    },
    store,
    publicationStore: publications,
    federationStore,
    peerOrigins: [origin, peer],
    now: () => new Date(date),
    logger: false,
  };
  return { options, calls };
}
const headers = {
  host: '127.0.0.1:57991',
  authorization: 'Bearer owner-token',
};

void test('synthetic factory retains actual health/discovery/private/publication/card routes and adds federation before listening', async (t) => {
  const { options, calls } = fixture();
  const app = await buildSyntheticFederationApp(options);
  t.after(() => app.close());
  // Factory returns a composable app; it has not listened or forced ready.
  app.get('/runner-after-factory', () => ({ composed: true }));
  for (const url of [
    '/healthz',
    '/readyz',
    '/.well-known/saker',
    '/api/v1/instance',
  ]) {
    const result = await app.inject({ url });
    assert.equal(result.statusCode, 200, result.body);
    assert.ok(!result.body.includes('federation_v1'));
  }
  assert.deepEqual((await app.inject('/runner-after-factory')).json(), {
    composed: true,
  });
  const device = await app.inject({
    method: 'PUT',
    url: `/api/v1/devices/${deviceId}`,
    headers,
    payload: {
      protocol_version: 1,
      client_version: 1,
      platform: 'android',
      app_version: 'synthetic',
      app_build: 1,
    },
  });
  assert.equal(device.statusCode, 200, device.body);
  const publication = await app.inject({
    url: `/api/v1/publications/${operationId}`,
    headers,
  });
  assert.equal(publication.statusCode, 200, publication.body);
  const card = await app.inject({ url: '/api/v1/actor-card', headers });
  assert.equal(card.statusCode, 200, card.body);
  for (const list of [calls.sync, calls.publication, calls.card]) {
    assert.equal(list.length, 1);
    const principal = list[0];
    assert.ok(principal);
    assert.equal(principal.subject, owner);
    assert.equal(principal.accessToken, 'owner-token');
  }
  const discovery = await app.inject({
    url: `/federation/actors/${actorUuid}`,
    headers,
  });
  assert.equal(discovery.statusCode, 200, discovery.body);
  const consent = await app.inject({
    url: '/api/v1/federation/consent',
    headers,
  });
  assert.equal(consent.statusCode, 200, consent.body);
});

void test('ordinary buildApp stays dark even with injected publication store and synthetic configuration', async (t) => {
  const { options, calls } = fixture();
  const app = await buildApp(options);
  t.after(() => app.close());
  for (const url of [
    `/federation/actors/${actorUuid}`,
    '/api/v1/federation/consent',
    '/.well-known/webfinger?resource=acct:chosen_actor@127.0.0.1:57991',
  ]) {
    assert.equal((await app.inject({ url, headers })).statusCode, 404);
  }
  const device = await app.inject({
    method: 'PUT',
    url: `/api/v1/devices/${deviceId}`,
    headers,
    payload: {
      protocol_version: 1,
      client_version: 1,
      platform: 'android',
      app_version: 'synthetic',
      app_build: 1,
    },
  });
  assert.equal(device.statusCode, 503);
  assert.equal(calls.sync.length, 0);
});

void test('synthetic composition preserves owner/session authentication rather than granting identity', async (t) => {
  const { options, calls } = fixture();
  const app = await buildSyntheticFederationApp(options);
  t.after(() => app.close());
  for (const url of [
    '/api/v1/actor-card',
    `/api/v1/publications/${operationId}`,
    '/api/v1/federation/consent',
  ]) {
    const response = await app.inject({
      url,
      headers: { host: '127.0.0.1:57991' },
    });
    assert.equal(response.statusCode, 401, response.body);
  }
  assert.equal(calls.publication.length, 0);
  assert.equal(calls.card.length, 0);
});

void test('strict pair, loopback gateway/home paths, listener, proxy and canary validation fail before app allocation', async () => {
  const baseline = fixture().options;
  const configChanges: Partial<SakerApiConfig>[] = [
    { canonicalOrigin: new URL('https://public.example') },
    { canonicalOrigin: new URL(origin + '/path') },
    { canonicalOrigin: new URL(origin + '?query=1') },
    { canonicalOrigin: new URL('http://127.0.0.1:57000') },
    { canonicalOrigin: new URL('http://localhost:57991') },
    { host: '0.0.0.0' },
    { port: 80 },
    { port: 3000.1 },
    { apiBaseUri: new URL(peer + '/api/v1') },
    { authIssuer: new URL(peer + '/auth/v1') },
    { authIssuer: new URL(origin + '/auth/v1?token=private') },
    { syncStore: { kind: 'unavailable' } },
    {
      syncStore: {
        kind: 'supabase_postgrest',
        restUrl: new URL(peer + '/rest/v1'),
      },
    },
    { syncCanarySubjects: [owner] },
    { trustedProxyAddresses: ['127.0.0.1'] },
  ];
  for (const change of configChanges)
    await assert.rejects(
      buildSyntheticFederationApp({
        ...baseline,
        config: { ...baseline.config, ...change },
      }),
      /synthetic_federation_configuration_rejected/,
    );
  for (const pair of [
    [origin, origin],
    [origin, 'http://127.0.0.1:60000'],
    [origin, 'http://127.0.0.1:56999'],
    [origin, 'https://public.example'],
    [origin, 'http://localhost:57992'],
    [peer, 'http://127.0.0.1:57993'],
    [origin],
    [origin, peer, 'http://127.0.0.1:57993'],
  ]) {
    await assert.rejects(
      buildSyntheticFederationApp({
        ...baseline,
        peerOrigins: pair as unknown as readonly [string, string],
      }),
      /synthetic_federation_configuration_rejected/,
    );
  }
});

void test('requires explicit complete publication cards and collaborators', async () => {
  const baseline = fixture().options;
  for (const publicationStore of [
    undefined,
    {},
    { ...baseline.publicationStore, cards: undefined },
    {
      ...baseline.publicationStore,
      cards: { currentActorCard: () => Promise.resolve(undefined) },
    },
  ]) {
    await assert.rejects(
      buildSyntheticFederationApp({
        ...baseline,
        publicationStore,
      } as unknown as BuildSyntheticFederationAppOptions),
      /synthetic_federation_configuration_rejected/,
    );
  }
  const withoutRest = { ...baseline.config };
  Reflect.deleteProperty(withoutRest, 'syncStore');
  await assert.rejects(
    buildSyntheticFederationApp({ ...baseline, config: withoutRest }),
    /synthetic_federation_configuration_rejected/,
  );
  await assert.rejects(
    buildSyntheticFederationApp({
      ...baseline,
      federationStore: {},
    } as unknown as BuildSyntheticFederationAppOptions),
    /synthetic_federation_configuration_rejected/,
  );
  // Every §2.2 RPC mapping is required; omitting any one fails composition.
  for (const name of syntheticFederationStoreMethods) {
    const partial: Record<string, unknown> = { ...baseline.federationStore };
    Reflect.deleteProperty(partial, name);
    await assert.rejects(
      buildSyntheticFederationApp({
        ...baseline,
        federationStore: partial,
      } as unknown as BuildSyntheticFederationAppOptions),
      /synthetic_federation_configuration_rejected/,
      name,
    );
  }
});

void test('caller URL and peer-array mutations cannot rebind the app home after admission', async (t) => {
  const { options } = fixture();
  const app = await buildSyntheticFederationApp(options);
  t.after(() => app.close());
  options.config.canonicalOrigin.port = '57993';
  options.config.apiBaseUri.port = '57993';
  options.config.authIssuer.port = '57993';
  if (options.config.syncStore?.kind === 'supabase_postgrest')
    options.config.syncStore.restUrl.port = '57993';
  const peerOrigins = options.peerOrigins as [string, string];
  peerOrigins[0] = peer;
  const discovery = await app.inject('/.well-known/saker');
  assert.equal(discovery.statusCode, 200, discovery.body);
  assert.ok(discovery.body.includes(origin));
  assert.ok(!discovery.body.includes('57993'));
  const federation = await app.inject({
    url: `/federation/actors/${actorUuid}`,
    headers,
  });
  assert.equal(federation.statusCode, 200, federation.body);
  const device = await app.inject({
    method: 'PUT',
    url: `/api/v1/devices/${deviceId}`,
    headers,
    payload: {
      protocol_version: 1,
      client_version: 1,
      platform: 'android',
      app_version: 'synthetic',
      app_build: 1,
    },
  });
  assert.equal(device.statusCode, 200, device.body);
});
