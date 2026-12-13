import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  createFederationActorDocument,
  createFederationWebFingerDocument,
  discoverFederationActor,
  FederationDiscoveryError,
} from '../src/federation-discovery.js';
import {
  createFederationPublicFetch,
  FederationPublicFetchError,
  type FederationFetchConnection,
  type FederationFetchResponse,
  type FederationPublicFetch,
} from '../src/federation-public-fetch.js';
import { ValidatedActorCardReview } from '../src/actor-card-review.js';
import { createFederationPublicTransport } from '../src/federation-public-transport.js';
import {
  deriveFederationActorKey,
  federationPublicKeyFacts,
  FederationRuntime,
  type FederationMediaClaim,
  type FederationRuntimeStore,
  type FederationVerifiedPeer,
} from '../src/federation-runtime.js';
import {
  publicFederationEnabledValue,
  publicFederationSettings,
} from '../src/federation-runtime-entry.js';
import type { LoadedSakerApiConfig } from '../src/config.js';

const origin = 'https://peer.example.org';
const actorUuid = '11111111-1111-4111-8111-111111111111';
const actorId = `${origin}/federation/actors/${actorUuid}`;
const instanceId = '22222222-2222-4222-8222-222222222222';
const home = 'https://home.example.org';

function peerDocument(
  overrides: { instanceId?: string; handle?: string } = {},
) {
  const { publicKey } = generateKeyPairSync('ed25519');
  return createFederationActorDocument({
    actorUuid,
    canonicalOrigin: origin,
    instanceId: overrides.instanceId ?? instanceId,
    publicKey,
    review: ValidatedActorCardReview.parse(
      Buffer.from(
        JSON.stringify({
          actor_card_version: 1,
          handle: overrides.handle ?? 'shared_name',
          display_name: 'Chosen name',
          biography: '',
          avatar: null,
        }),
      ),
    ),
  });
}
function fetcherFor(routes: Readonly<Record<string, unknown>>) {
  const seen: string[] = [];
  const fetcher: FederationPublicFetch = {
    get(url) {
      seen.push(url);
      const body = routes[url];
      if (body === undefined)
        return Promise.reject(new FederationPublicFetchError('status_refused'));
      const bytes = Buffer.from(JSON.stringify(body));
      return Promise.resolve({
        url,
        requestedUrl: url,
        redirects: [],
        addresses: ['93.184.216.34'],
        status: 200,
        mediaType: 'application/activity+json',
        body: bytes,
        sha256: 'a'.repeat(64),
      });
    },
  };
  return { fetcher, seen };
}
const fingerUrl = (handle: string) =>
  `${origin}/.well-known/webfinger?resource=acct%3A${handle}%40peer.example.org`;
function finger(handle = 'shared_name') {
  return createFederationWebFingerDocument({
    actorId,
    canonicalOrigin: origin,
    instanceId,
    handle,
    inbox: `${actorId}/inbox`,
  });
}

function memoryStore(overrides: Partial<FederationRuntimeStore> = {}) {
  const log = {
    finished: [] as (readonly [
      string,
      string | null,
      FederationVerifiedPeer | null,
    ])[],
    provisioned: [] as (readonly [string, string, string, string])[],
    refreshed: [] as FederationVerifiedPeer[],
  };
  const store: FederationRuntimeStore = {
    bind: () => Promise.resolve(),
    keysNeeded: () => Promise.resolve([]),
    operatorKeys: () => Promise.resolve([]),
    operatorRotateKey: () => Promise.resolve(),
    provisionKey(actor, keyId, keySha256, pem) {
      log.provisioned.push([actor, keyId, keySha256, pem]);
      return Promise.resolve();
    },
    discoveryClaim: () => Promise.resolve([]),
    discoveryFinish(id, refusal, peer) {
      log.finished.push([id, refusal, peer]);
      return Promise.resolve();
    },
    rediscoveryClaim: () => Promise.resolve([]),
    mediaClaim: () => Promise.resolve([]),
    mediaStore: () => Promise.resolve(),
    mediaFailed: () => Promise.resolve(),
    rediscoveryFinish(peer) {
      log.refreshed.push(peer);
      return Promise.resolve();
    },
    ...overrides,
  };
  return { store, log };
}

void test('first contact pins the instance the document itself names', async () => {
  const { fetcher } = fetcherFor({
    [fingerUrl('shared_name')]: finger(),
    [actorId]: peerDocument(),
  });
  const found = await discoverFederationActor(fetcher, {
    origin,
    handle: 'shared_name',
  });
  assert.equal(found.actor.actorId, actorId);
  assert.equal(found.actor.instanceId, instanceId);
});

void test('a name that points at another origin never fetches there', async () => {
  const foreign = 'https://other.example.org';
  const wrong = {
    subject: 'acct:shared_name@peer.example.org',
    links: [
      {
        rel: 'self',
        type: 'application/activity+json',
        href: `${foreign}/federation/actors/${actorUuid}`,
      },
    ],
  };
  const { fetcher, seen } = fetcherFor({ [fingerUrl('shared_name')]: wrong });
  await assert.rejects(
    discoverFederationActor(fetcher, { origin, handle: 'shared_name' }),
    FederationDiscoveryError,
  );
  assert.deepEqual(seen, [fingerUrl('shared_name')]);
});

void test('a document answering for a different handle is refused', async () => {
  const { fetcher } = fetcherFor({
    [fingerUrl('shared_name')]: finger(),
    [actorId]: peerDocument({ handle: 'someone_else' }),
  });
  await assert.rejects(
    discoverFederationActor(fetcher, { origin, handle: 'shared_name' }),
    FederationDiscoveryError,
  );
});

void test('a queued discovery admits what was verified and refuses by code', async () => {
  const { fetcher } = fetcherFor({
    [fingerUrl('shared_name')]: finger(),
    [actorId]: peerDocument(),
  });
  const { store, log } = memoryStore({
    discoveryClaim: () =>
      Promise.resolve([
        { discoveryId: 'good', origin, handle: 'shared_name' },
        { discoveryId: 'gone', origin, handle: 'not_here' },
      ]),
  });
  const runtime = new FederationRuntime({
    store,
    fetcher,
    canonicalOrigin: home,
  });
  assert.equal(await runtime.discoverQueued(), 2);
  const good = log.finished.at(0),
    gone = log.finished.at(1);
  assert(good !== undefined && gone !== undefined);
  assert.equal(good[1], null);
  assert.equal(good[2]?.actor_uri, actorId);
  assert.equal(good[2].inbox, `${actorId}/inbox`);
  assert.equal(good[2].origin, origin);
  assert.deepEqual(gone.slice(1), ['status_refused', null]);
});

void test('rediscovery refuses a changed instance and keeps the pinned key', async () => {
  const { fetcher } = fetcherFor({
    [actorId]: peerDocument({
      instanceId: '33333333-3333-4333-8333-333333333333',
    }),
  });
  const { store, log } = memoryStore({
    rediscoveryClaim: () =>
      Promise.resolve([
        { actorUri: actorId, origin, instanceId, handle: 'shared_name' },
      ]),
  });
  const runtime = new FederationRuntime({
    store,
    fetcher,
    canonicalOrigin: home,
  });
  assert.equal(await runtime.rediscover(), 0);
  assert.deepEqual(log.refreshed, []);
});

void test('rediscovery survives an unreachable peer and refreshes the next', async () => {
  const { fetcher } = fetcherFor({ [actorId]: peerDocument() });
  const down = `${origin}/federation/actors/44444444-4444-4444-8444-444444444444`;
  const { store, log } = memoryStore({
    rediscoveryClaim: () =>
      Promise.resolve([
        { actorUri: down, origin, instanceId, handle: 'other_name' },
        { actorUri: actorId, origin, instanceId, handle: 'shared_name' },
      ]),
  });
  const runtime = new FederationRuntime({
    store,
    fetcher,
    canonicalOrigin: home,
  });
  assert.equal(await runtime.rediscover(), 1);
  assert.equal(log.refreshed.at(0)?.actor_uri, actorId);
});

void test('actor keys derive from the seed: stable, per actor and per epoch', () => {
  const seed = randomBytes(32);
  const fact = (actor: string, epoch: number) =>
    federationPublicKeyFacts(deriveFederationActorKey(seed, actor, epoch))
      .keySha256;
  assert.equal(fact(actorUuid, 1), fact(actorUuid, 1));
  assert.notEqual(fact(actorUuid, 1), fact(actorUuid, 2));
  assert.notEqual(fact(actorUuid, 1), fact(instanceId, 1));
  assert.notEqual(
    fact(actorUuid, 1),
    federationPublicKeyFacts(
      deriveFederationActorKey(randomBytes(32), actorUuid, 1),
    ).keySha256,
  );
  assert.throws(() => deriveFederationActorKey(randomBytes(31), actorUuid, 1));
});

void test('a replaced seed moves each actor whose key it did not produce, once', async () => {
  const oldSeed = randomBytes(32),
    newSeed = randomBytes(32);
  const other = '22222222-2222-4222-8222-222222222222';
  const stored = new Map(
    [actorUuid, other].map((actorId, index) => [
      actorId,
      {
        actorId,
        keyEpoch: 1,
        keySha256: federationPublicKeyFacts(
          deriveFederationActorKey(index === 0 ? oldSeed : newSeed, actorId, 1),
        ).keySha256,
      },
    ]),
  );
  const moved: (readonly [string, number, string])[] = [];
  const { store } = memoryStore({
    operatorKeys(after) {
      return Promise.resolve(
        [...stored.values()].filter(
          (row) => after === null || row.actorId > after,
        ),
      );
    },
    operatorRotateKey(actorId, expectedEpoch, keySha256) {
      moved.push([actorId, expectedEpoch, keySha256]);
      stored.set(actorId, { actorId, keyEpoch: expectedEpoch + 1, keySha256 });
      return Promise.resolve();
    },
  });
  const runtime = new FederationRuntime({
    store,
    fetcher: fetcherFor({}).fetcher,
    canonicalOrigin: home,
    seed: newSeed,
  });
  assert.deepEqual(await runtime.rotateKeys(), { rotated: 1, unchanged: 1 });
  assert.deepEqual(moved, [
    [
      actorUuid,
      1,
      federationPublicKeyFacts(deriveFederationActorKey(newSeed, actorUuid, 2))
        .keySha256,
    ],
  ]);
  // Run again, as after an interruption: nothing is left to move.
  assert.deepEqual(await runtime.rotateKeys(), { rotated: 0, unchanged: 2 });
  assert.equal(moved.length, 1);
  await assert.rejects(
    new FederationRuntime({
      store,
      fetcher: fetcherFor({}).fetcher,
      canonicalOrigin: home,
    }).rotateKeys(),
    /federation_key_seed_required/,
  );
});

void test('keys provision only where a seed is held, and only public facts leave', async () => {
  const seed = randomBytes(32);
  const { store, log } = memoryStore({
    keysNeeded: () => Promise.resolve([actorUuid]),
  });
  const { fetcher } = fetcherFor({});
  assert.equal(
    await new FederationRuntime({
      store,
      fetcher,
      canonicalOrigin: home,
    }).provisionKeys(),
    0,
  );
  assert.equal(
    await new FederationRuntime({
      store,
      fetcher,
      canonicalOrigin: home,
      seed,
    }).provisionKeys(),
    1,
  );
  const row = log.provisioned.at(0);
  assert(row !== undefined);
  assert.equal(row[1], `${home}/federation/actors/${actorUuid}#main-key`);
  assert.match(row[3], /^-----BEGIN PUBLIC KEY-----/);
  assert.equal(
    row[2],
    federationPublicKeyFacts(deriveFederationActorKey(seed, actorUuid, 1))
      .keySha256,
  );
});

function connections(
  respond: (c: FederationFetchConnection) => FederationFetchResponse,
) {
  const seen: FederationFetchConnection[] = [];
  const fetcher = createFederationPublicFetch({
    lookup: () => Promise.resolve(['93.184.216.34']),
    connect(connection) {
      seen.push(connection);
      return Promise.resolve(respond(connection));
    },
  });
  return { fetcher, seen };
}
const signal = () => new AbortController().signal;

void test('delivery sends the exact bytes to the checked address', async () => {
  const { fetcher, seen } = connections(() => ({
    status: 202,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from('{}'),
  }));
  const reply = await fetcher.post(
    `${actorId}/inbox`,
    { 'content-type': 'application/activity+json', signature: 'sig1=:x:' },
    Buffer.from('frozen'),
    signal(),
  );
  assert.equal(reply.status, 202);
  assert.equal(seen.at(0)?.method, 'POST');
  assert.equal(seen.at(0)?.address, '93.184.216.34');
  assert.deepEqual(seen.at(0)?.body, Buffer.from('frozen'));
  assert.equal(seen.at(0)?.headers.host, 'peer.example.org');
  assert.equal(seen.at(0)?.headers['content-length'], '6');
});

void test('delivery refuses private addresses, http, redirects and foreign ports', async () => {
  const send = (url: string, lookup = ['93.184.216.34'], status = 202) =>
    createFederationPublicFetch({
      lookup: () => Promise.resolve(lookup),
      connect: () =>
        Promise.resolve({
          status,
          headers: { location: 'https://elsewhere.example.org/x' },
          body: Buffer.alloc(0),
        }),
    }).post(url, {}, Buffer.from('x'), signal());
  const inbox = `${actorId}/inbox`;
  const refused = async (promise: Promise<unknown>, code: string) =>
    assert.rejects(promise, (error: FederationPublicFetchError) => {
      assert.equal(error.code, code);
      return true;
    });
  await refused(send(inbox, ['10.0.0.8']), 'address_refused');
  await refused(send(inbox, ['169.254.169.254']), 'address_refused');
  await refused(send(inbox, ['93.184.216.34', '127.0.0.1']), 'address_refused');
  await refused(send(inbox.replace('https:', 'http:')), 'scheme_refused');
  await refused(
    send(inbox.replace('peer.example.org', 'peer.example.org:8443')),
    'port_refused',
  );
  await refused(send(inbox, undefined, 302), 'redirect_refused');
});

void test('a prepared transport sends once and only to its own target', async () => {
  const { fetcher, seen } = connections(() => ({
    status: 202,
    headers: {},
    body: Buffer.alloc(0),
  }));
  const prepare = createFederationPublicTransport(fetcher);
  const inbox = `${actorId}/inbox`;
  const prepared = await prepare(inbox, signal());
  await prepared.reattest(signal());
  const request = {
    target: inbox,
    method: 'POST' as const,
    headers: {},
    body: Buffer.from('x'),
  };
  await assert.rejects(
    prepared.send({ ...request, target: `${inbox}x` }, signal()),
  );
  assert.equal(seen.length, 0);
  await prepared.send(request, signal());
  await assert.rejects(prepared.send(request, signal()));
  assert.equal(seen.length, 1);
  await prepared.close();
});

function config(canonical: string): LoadedSakerApiConfig {
  return {
    canonicalOrigin: new URL(canonical),
    instanceId,
    supabasePublishableKey: 'key',
    syncStore: {
      kind: 'supabase_postgrest',
      restUrl: new URL(`${canonical}/rest/v1`),
    },
  } as unknown as LoadedSakerApiConfig;
}
const complete = {
  SAKER_PUBLIC_FEDERATION: publicFederationEnabledValue,
  SAKER_FEDERATION_EXECUTOR_TOKEN: 'executor',
  SAKER_FEDERATION_DISPATCH_TOKEN: 'dispatch',
  SAKER_FEDERATION_KEY_SEED_FILE: '/run/secrets/seed',
};

void test('public federation is off unless the operator asks exactly', () => {
  for (const value of [undefined, '', 'off'])
    assert.equal(
      publicFederationSettings(config(home), {
        SAKER_PUBLIC_FEDERATION: value,
      }),
      undefined,
    );
  assert.equal(publicFederationSettings(config(home), {}), undefined);
  // A typo refuses to start rather than guess which the operator meant.
  for (const value of ['on', 'true', '1', 'enabled', 'ENABLED-V1'])
    assert.throws(() =>
      publicFederationSettings(config(home), {
        ...complete,
        SAKER_PUBLIC_FEDERATION: value,
      }),
    );
});

void test('public federation refuses anything but a complete HTTPS home', () => {
  assert.equal(
    publicFederationSettings(config(home), complete)?.canonicalOrigin,
    home,
  );
  for (const canonical of [
    'http://home.example.org',
    'https://home.example.org:8443',
    'http://127.0.0.1:58000',
  ])
    assert.throws(() => publicFederationSettings(config(canonical), complete));
  for (const name of Object.keys(complete).slice(1)) {
    const missing = { ...complete } as Record<string, string | undefined>;
    Reflect.deleteProperty(missing, name);
    assert.throws(() => publicFederationSettings(config(home), missing));
  }
});

const png = Buffer.from(
  (
    JSON.parse(
      readFileSync(
        new URL('./fixtures/publication-client-media.json', import.meta.url),
        'utf8',
      ),
    ) as { base64: string }
  ).base64,
  'base64',
);
const pngSha = createHash('sha256').update(png).digest('hex');
const mediaUrl = `${origin}/federation/media/${actorUuid}/0`;
function mediaFetcherFor(
  respond: (
    url: string,
    headers: Readonly<Record<string, string>> | undefined,
  ) => Buffer,
) {
  const seen: (Readonly<Record<string, string>> | undefined)[] = [];
  const fetcher: FederationPublicFetch = {
    get(url, _accept, headers) {
      seen.push(headers);
      try {
        const body = respond(url, headers);
        return Promise.resolve({
          url,
          requestedUrl: url,
          redirects: [],
          addresses: ['93.184.216.34'],
          status: 200,
          mediaType: 'image/png',
          body,
          sha256: createHash('sha256').update(body).digest('hex'),
        });
      } catch (error) {
        return Promise.reject(
          error instanceof Error ? error : new Error('unexpected'),
        );
      }
    },
  };
  return { fetcher, seen };
}
function mediaStoreFor(claim: Partial<FederationMediaClaim> = {}) {
  const stored: string[] = [];
  const failed: boolean[] = [];
  const { store } = memoryStore({
    mediaClaim: () =>
      Promise.resolve([
        {
          objectUri: `${origin}/federation/objects/${actorUuid}`,
          slot: 0,
          url: mediaUrl,
          sha256: pngSha,
          byteLength: png.byteLength,
          audience: 'public',
          readerActor: null,
          readerKeyId: null,
          readerKeyEpoch: null,
          ...claim,
        },
      ]),
    mediaStore(_object, _slot, sha) {
      stored.push(sha);
      return Promise.resolve();
    },
    mediaFailed(_object, _slot, gone) {
      failed.push(gone);
      return Promise.resolve();
    },
  });
  return { store, stored, failed };
}
void test('a public image is stored only if it is the reviewed bytes', async () => {
  const good = mediaStoreFor();
  const { fetcher, seen } = mediaFetcherFor(() => png);
  const runtime = new FederationRuntime({
    store: good.store,
    fetcher,
    mediaFetcher: fetcher,
    canonicalOrigin: home,
  });
  assert.equal(await runtime.fetchMedia(), 1);
  assert.deepEqual(good.stored, [pngSha]);
  assert.deepEqual(seen, [{}]);

  const swapped = mediaStoreFor({ sha256: 'a'.repeat(64) });
  await new FederationRuntime({
    store: swapped.store,
    fetcher,
    mediaFetcher: fetcher,
    canonicalOrigin: home,
  }).fetchMedia();
  assert.deepEqual(swapped.stored, []);
  assert.deepEqual(swapped.failed, [false]);

  // Not an image at all, whatever its digest claims.
  const garbage = Buffer.from('not an image');
  const fake = mediaStoreFor({
    sha256: createHash('sha256').update(garbage).digest('hex'),
    byteLength: garbage.byteLength,
  });
  await new FederationRuntime({
    store: fake.store,
    fetcher: mediaFetcherFor(() => garbage).fetcher,
    mediaFetcher: mediaFetcherFor(() => garbage).fetcher,
    canonicalOrigin: home,
  }).fetchMedia();
  assert.deepEqual(fake.stored, []);
});
void test('only a home saying gone drops a cached copy', async () => {
  for (const [code, gone] of [
    ['gone', true],
    ['timeout', false],
    ['status_refused', false],
  ] as const) {
    const { store, failed } = mediaStoreFor();
    const { fetcher } = mediaFetcherFor(() => {
      throw new FederationPublicFetchError(code);
    });
    await new FederationRuntime({
      store,
      fetcher,
      mediaFetcher: fetcher,
      canonicalOrigin: home,
    }).fetchMedia();
    assert.deepEqual(failed, [gone], code);
  }
});
void test('a followers-only image is requested with a signature as the follower', async () => {
  const reader = '77777777-7777-4777-8777-777777777777';
  const { store, stored } = mediaStoreFor({
    audience: 'followers',
    readerActor: reader,
    readerKeyId: `${home}/federation/actors/${reader}#main-key`,
    readerKeyEpoch: 1,
  });
  const { fetcher, seen } = mediaFetcherFor(() => png);
  await new FederationRuntime({
    store,
    fetcher,
    mediaFetcher: fetcher,
    canonicalOrigin: home,
    seed: randomBytes(32),
  }).fetchMedia();
  assert.deepEqual(stored, [pngSha]);
  const headers = seen.at(0);
  assert(headers !== undefined);
  assert.equal(
    headers['saker-federation-actor'],
    `${home}/federation/actors/${reader}`,
  );
  assert.match(headers.signature ?? '', /^sig1=:/);
  assert.equal(headers['content-type'], 'application/octet-stream');
});
void test('a followers-only image with no local follower is not fetched', async () => {
  const { store, stored, failed } = mediaStoreFor({ audience: 'followers' });
  const { fetcher, seen } = mediaFetcherFor(() => png);
  await new FederationRuntime({
    store,
    fetcher,
    mediaFetcher: fetcher,
    canonicalOrigin: home,
  }).fetchMedia();
  assert.deepEqual(seen, []);
  assert.deepEqual(stored, []);
  assert.deepEqual(failed, [false]);
});
