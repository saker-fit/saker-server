import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import Fastify from 'fastify';
import { authenticationRequired } from '../src/errors.js';
import { FederationDeliveryWorker } from '../src/federation-delivery-worker.js';
import { signFederationRequest } from '../src/federation-http-signatures.js';
import { createFederationPublicFetch } from '../src/federation-public-fetch.js';
import { createFederationPublicTransport } from '../src/federation-public-transport.js';
import { registerFederationRoutes } from '../src/federation-routes.js';
import type { FederationStore } from '../src/federation-store.js';
import type { AuthenticatedPrincipal } from '../src/protocol.js';

const home = 'https://home.example.org';
const peer = 'https://peer.example.org';
const actorUuid = '11111111-2222-4333-8444-555555555555';
const peerUuid = '22222222-2222-4333-8444-555555555555';
const instanceId = '66666666-2222-4333-8444-555555555555';
const requestId = '0199a172-0000-7000-8000-000000000401';
const actor = `${home}/federation/actors/${actorUuid}`;
const sender = `${peer}/federation/actors/${peerUuid}`;
const pair = generateKeyPairSync('ed25519');
const now = 1_800_000_000;
const owner: AuthenticatedPrincipal = {
  subject: '44444444-2222-4333-8444-555555555555',
  accessToken: 'local-token',
  sessionId: '55555555-2222-4333-8444-555555555555',
};

const keyDigest = createHash('sha256')
  .update(pair.publicKey.export({ type: 'spki', format: 'der' }))
  .digest('hex');
function peerKey() {
  return {
    actorId: sender,
    keyId: `${sender}#main-key`,
    keyOwner: sender,
    publicKey: pair.publicKey,
    keySha256: keyDigest,
    keyEpoch: 1,
  };
}
async function publicApp(store: Partial<FederationStore>) {
  const app = Fastify({ logger: false });
  registerFederationRoutes(
    app,
    store as FederationStore,
    {
      async verifyBearerToken(token) {
        await Promise.resolve();
        if (token !== 'local-token') throw authenticationRequired();
        return owner;
      },
    },
    {
      canonicalOrigin: home,
      instanceId,
      origins: [],
      nowSeconds: () => now,
    },
  );
  await app.ready();
  return app;
}
function follow(from = sender, to = actor) {
  return Buffer.from(
    JSON.stringify({
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${new URL(from).origin}/federation/activities/${requestId}`,
      type: 'Follow',
      actor: from,
      object: to,
      to: [to],
    }),
  );
}
function signed(body: Buffer, privateKey = pair.privateKey) {
  const target = `${actor}/inbox`;
  const headers = [
    ['content-type', 'application/activity+json'],
    ['host', 'home.example.org'],
  ] as const;
  const fields = signFederationRequest(
    {
      method: 'POST',
      targetUri: target,
      authority: 'home.example.org',
      headers,
      rawBody: body,
    },
    {
      keyId: `${sender}#main-key`,
      privateKey,
      created: now,
      expires: now + 300,
      nonce: 'fresh-request-nonce-0001',
    },
    now,
  );
  return {
    method: 'POST' as const,
    url: new URL(target).pathname,
    payload: body,
    headers: Object.fromEntries([...headers, ...fields]),
  };
}

void test('a signed activity from an admitted HTTPS peer is received', async () => {
  const received: string[] = [];
  const app = await publicApp({
    peer: () => Promise.resolve(peerKey()),
    receive(recipient, input) {
      received.push(recipient);
      return Promise.resolve({
        federation_version: 1,
        actor_id: recipient,
        activity_id: input.delivery.command.activity.id,
        body_sha256: input.delivery.command.sha256,
        follow_id: input.delivery.command.activity.id,
        state: 'pending',
        revision: 1,
        effect: 'request',
      });
    },
  });
  try {
    const reply = await app.inject(signed(follow()));
    assert.equal(reply.statusCode, 202, reply.body);
    assert.deepEqual(received, [actorUuid]);
  } finally {
    await app.close();
  }
});

void test('public mode refuses loopback and plain HTTP senders before any lookup', async () => {
  let lookups = 0;
  const app = await publicApp({
    peer() {
      lookups++;
      return Promise.resolve(peerKey());
    },
    receive: () => Promise.reject(new Error('unreachable')),
  });
  try {
    for (const from of [
      `http://127.0.0.1:57002/federation/actors/${peerUuid}`,
      `http://peer.example.org/federation/actors/${peerUuid}`,
      `https://peer.example.org:8443/federation/actors/${peerUuid}`,
    ]) {
      const reply = await app.inject({
        method: 'POST',
        url: `/federation/actors/${actorUuid}/inbox`,
        headers: {
          host: 'home.example.org',
          'content-type': 'application/activity+json',
        },
        payload: follow(from),
      });
      assert.equal(reply.statusCode, 400, from);
    }
    assert.equal(lookups, 0);
  } finally {
    await app.close();
  }
});

void test('a failed signature refuses and asks for rediscovery once per request', async () => {
  const asked: string[] = [];
  const other = generateKeyPairSync('ed25519');
  const app = await publicApp({
    peer: () => Promise.resolve(peerKey()),
    requestRediscovery(id) {
      asked.push(id);
      return Promise.resolve();
    },
    receive: () => Promise.reject(new Error('unreachable')),
  });
  try {
    const reply = await app.inject(signed(follow(), other.privateKey));
    assert.equal(reply.statusCode, 401);
    assert.deepEqual(asked, [sender]);
  } finally {
    await app.close();
  }
});

void test('a rediscovery request that fails never changes the refusal', async () => {
  const other = generateKeyPairSync('ed25519');
  const app = await publicApp({
    peer: () => Promise.resolve(peerKey()),
    requestRediscovery: () => Promise.reject(new Error('down')),
    receive: () => Promise.reject(new Error('unreachable')),
  });
  try {
    const reply = await app.inject(signed(follow(), other.privateKey));
    assert.equal(reply.statusCode, 401);
  } finally {
    await app.close();
  }
});

void test('owners queue a discovery and read back only its bounded state', async () => {
  const pending = {
    federation_version: 1,
    request_id: requestId,
    state: 'pending',
    refusal: null,
    actor_uri: null,
  };
  let status: unknown = pending;
  const queued: unknown[][] = [];
  const app = await publicApp({
    requestDiscovery(principal, id, origin, handle) {
      queued.push([principal.subject, id, origin, handle]);
      return Promise.resolve(pending);
    },
    discoveryStatus: () => Promise.resolve(status),
  });
  const headers = {
    host: 'home.example.org',
    authorization: 'Bearer local-token',
    'content-type': 'application/json',
  };
  const body = { request_id: requestId, origin: peer, handle: 'shared_name' };
  try {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/federation/discoveries',
      headers,
      payload: body,
    });
    assert.equal(created.statusCode, 202, created.body);
    assert.deepEqual(queued, [[owner.subject, requestId, peer, 'shared_name']]);
    for (const payload of [
      { ...body, handle: 'Not A Handle' },
      { ...body, extra: true },
      { ...body, request_id: 'nope' },
    ]) {
      const refused = await app.inject({
        method: 'POST',
        url: '/api/v1/federation/discoveries',
        headers,
        payload,
      });
      assert.equal(refused.statusCode, 400);
    }
    const anonymous = await app.inject({
      method: 'GET',
      url: `/api/v1/federation/discoveries/${requestId}`,
      headers: { host: 'home.example.org' },
    });
    assert.equal(anonymous.statusCode, 401);
    const read = () =>
      app.inject({
        method: 'GET',
        url: `/api/v1/federation/discoveries/${requestId}`,
        headers,
      });
    status = { ...pending, state: 'admitted', actor_uri: sender };
    assert.equal((await read()).json<{ state: string }>().state, 'admitted');
    status = { ...pending, state: 'refused', refusal: 'address_refused' };
    assert.equal(
      (await read()).json<{ refusal: string }>().refusal,
      'address_refused',
    );
    for (const bad of [
      { ...pending, state: 'admitted' },
      { ...pending, state: 'admitted', actor_uri: 'http://127.0.0.1/x' },
      { ...pending, state: 'refused' },
      { ...pending, state: 'elsewhere' },
      { ...pending, private: 'PRIVATE' },
    ]) {
      status = bad;
      const reply = await read();
      assert.equal(reply.statusCode, 503);
      assert(!reply.body.includes('PRIVATE'));
    }
  } finally {
    await app.close();
  }
});

void test('a public mode home must itself be HTTPS', () => {
  assert.throws(() => {
    registerFederationRoutes(
      Fastify({ logger: false }),
      {} as FederationStore,
      { verifyBearerToken: () => Promise.reject(new Error('unused')) },
      {
        canonicalOrigin: 'http://home.example.org',
        instanceId,
        origins: [],
      },
    );
  });
});

void test('a public worker delivers exact signed bytes a public home accepts', async () => {
  const seenBodies: Buffer[] = [];
  const app = await publicApp({
    peer: () => Promise.resolve(peerKey()),
    receive(recipient, input) {
      seenBodies.push(input.rawBody);
      return Promise.resolve({
        federation_version: 1,
        actor_id: recipient,
        activity_id: input.delivery.command.activity.id,
        body_sha256: input.delivery.command.sha256,
        follow_id: input.delivery.command.activity.id,
        state: 'pending',
        revision: 1,
        effect: 'request',
      });
    },
  });
  const body = follow();
  const inbox = `${actor}/inbox`;
  const fetcher = createFederationPublicFetch({
    lookup: () => Promise.resolve(['93.184.216.34']),
    async connect(connection) {
      const reply = await app.inject({
        method: 'POST',
        url: connection.url.pathname,
        headers: connection.headers,
        ...(connection.body === undefined ? {} : { payload: connection.body }),
      });
      return {
        status: reply.statusCode,
        headers: Object.fromEntries(
          Object.entries(reply.headers).map(([name, value]) => [
            name,
            String(value),
          ]),
        ),
        body: reply.rawPayload,
      };
    },
  });
  const finished: string[] = [];
  const sha = createHash('sha256').update(body).digest('hex');
  const workerId = '0199a172-0000-7000-8000-000000000001',
    jobId = '0199a172-0000-7000-8000-000000000002',
    leaseId = '0199a172-0000-7000-8000-000000000003',
    permitId = '0199a172-0000-7000-8000-000000000004';
  const clock = now;
  const worker = new FederationDeliveryWorker({
    workerId,
    origins: [],
    store: {
      claim: () =>
        Promise.resolve([
          {
            workerId,
            jobId,
            leaseId,
            leaseExpiresAt: clock + 60,
            actorUri: sender,
            recipientActor: actor,
            inbox,
            activityId: (JSON.parse(body.toString()) as { id: string }).id,
            body,
            bodySha256: sha,
            keyId: `${sender}#main-key`,
            keyEpoch: 1,
            keySha256: keyDigest,
            peerKeyEpoch: 1,
          },
        ]),
      permit: () =>
        Promise.resolve({
          cancelRequested: false,
          terminalOutcome: null,
          workerId,
          jobId,
          leaseId,
          permitId,
          bodySha256: sha,
          issuedAt: clock,
          expiresAt: clock + 30,
          keyEpoch: 1,
          peerKeyEpoch: 1,
        }),
      resolvePermit: () => Promise.resolve(undefined),
      cancellations: () => Promise.resolve([]),
      finish(_w, _j, _l, _p, outcome) {
        finished.push(outcome);
        return Promise.resolve();
      },
    },
    resolveKey: () =>
      Promise.resolve({
        actorUri: sender,
        keyOwner: sender,
        keyId: `${sender}#main-key`,
        keyEpoch: 1,
        privateKey: pair.privateKey,
      }),
    prepareTransport: createFederationPublicTransport(fetcher),
    nowSeconds: () => now,
    nonce: () => 'fresh-request-nonce-0002',
    cancellationPollMilliseconds: 1,
  });
  try {
    await worker.runBatch();
    assert.deepEqual(finished, ['delivered']);
    assert.deepEqual(seenBodies, [body]);
  } finally {
    await worker.stop();
    await app.close();
  }
});

void test('the worker accepts no origin but its two fixtures or public mode', () => {
  const options = {
    workerId: '0199a172-0000-7000-8000-000000000001',
    store: {} as never,
    resolveKey: () => Promise.reject(new Error('unused')),
    prepareTransport: () => Promise.reject(new Error('unused')),
    nowSeconds: () => now,
    nonce: () => 'n',
  };
  // Public mode has no list at all.
  new FederationDeliveryWorker({ ...options, origins: [] });
  for (const origins of [
    ['https://one.example.org'],
    ['https://one.example.org', 'https://two.example.org'],
    ['http://127.0.0.1:57001', 'http://127.0.0.1:80'],
  ])
    assert.throws(
      () => new FederationDeliveryWorker({ ...options, origins }),
      origins.join(),
    );
});

void test('owners cannot choose a key that public mode could never sign with', async () => {
  const app = await publicApp({
    rotateKey: () => Promise.reject(new Error('unreachable')),
  });
  try {
    const reply = await app.inject({
      method: 'POST',
      url: '/api/v1/federation/keys/rotate',
      headers: {
        host: 'home.example.org',
        authorization: 'Bearer local-token',
        'content-type': 'application/json',
      },
      payload: {
        request_id: requestId,
        key_id: `${actor}#key-2`,
        public_key_pem: 'pem',
      },
    });
    assert.equal(reply.statusCode, 404);
  } finally {
    await app.close();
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
const post = '77777777-2222-4333-8444-555555555555';
const available = {
  state: 'available',
  audience: 'public',
  sha256: pngSha,
  image_base64: png.toString('base64'),
};
function signedRead(privateKey = pair.privateKey) {
  const target = `${home}/federation/media/${post}/0`;
  const headers = [
    ['content-type', 'application/octet-stream'],
    ['host', 'home.example.org'],
  ] as const;
  const fields = signFederationRequest(
    {
      method: 'GET',
      targetUri: target,
      authority: 'home.example.org',
      headers,
      rawBody: new Uint8Array(0),
    },
    {
      keyId: `${sender}#main-key`,
      privateKey,
      created: now,
      expires: now + 300,
      nonce: 'fresh-request-nonce-0003',
    },
    now,
  );
  return {
    method: 'GET' as const,
    url: `/federation/media/${post}/0`,
    headers: {
      ...Object.fromEntries([...headers, ...fields]),
      'saker-federation-actor': sender,
    },
  };
}

void test('a public image is served as checked PNG bytes to anyone', async () => {
  const readers: (string | null)[] = [];
  const app = await publicApp({
    mediaSource(_post, _slot, reader) {
      readers.push(reader);
      return Promise.resolve(available);
    },
  });
  try {
    const reply = await app.inject({
      url: `/federation/media/${post}/0`,
      headers: { host: 'home.example.org' },
    });
    assert.equal(reply.statusCode, 200, reply.body);
    assert.equal(reply.headers['content-type'], 'image/png');
    assert.equal(reply.headers['cache-control'], 'no-store');
    assert.deepEqual(reply.rawPayload, png);
    assert.deepEqual(readers, [null]);
  } finally {
    await app.close();
  }
});

void test('the home answers each state an image can be in', async () => {
  let state: unknown = { state: 'gone' };
  const app = await publicApp({
    mediaSource: () => Promise.resolve(state),
  });
  const read = () =>
    app.inject({
      url: `/federation/media/${post}/0`,
      headers: { host: 'home.example.org' },
    });
  try {
    assert.equal((await read()).statusCode, 410);
    state = { state: 'signature_required' };
    assert.equal((await read()).statusCode, 401);
    state = { state: 'refused' };
    assert.equal((await read()).statusCode, 403);
    state = { ...available, sha256: 'a'.repeat(64) };
    assert.equal((await read()).statusCode, 503);
    state = { ...available, image_base64: 'bm90IGFuIGltYWdl' };
    assert.equal((await read()).statusCode, 503);
    for (const url of [
      `/federation/media/${post}/10`,
      `/federation/media/${post}/x`,
      '/federation/media/not-a-post/0',
      `/federation/media/${post}/0?size=2`,
    ])
      assert.equal(
        (await app.inject({ url, headers: { host: 'home.example.org' } }))
          .statusCode,
        404,
        url,
      );
  } finally {
    await app.close();
  }
});

void test('a followers-only read needs a signature from the admitted peer', async () => {
  const readers: (string | null)[] = [];
  const app = await publicApp({
    peer: () => Promise.resolve(peerKey()),
    mediaSource(_post, _slot, reader) {
      readers.push(reader);
      return Promise.resolve(available);
    },
  });
  try {
    const good = await app.inject(signedRead());
    assert.equal(good.statusCode, 200, good.body);
    assert.deepEqual(readers, [sender]);
    const other = generateKeyPairSync('ed25519');
    const forged = await app.inject(signedRead(other.privateKey));
    assert.equal(forged.statusCode, 401);
    const own = signedRead();
    own.headers['saker-federation-actor'] = actor;
    assert.equal((await app.inject(own)).statusCode, 401);
    assert.deepEqual(readers, [sender], 'a refused signature read nothing');
  } finally {
    await app.close();
  }
});

void test('an owner reads a cached remote image only through the store', async () => {
  const objectUri = `${peer}/federation/objects/${post}`;
  const asked: unknown[][] = [];
  let state: unknown = {
    state: 'available',
    sha256: pngSha,
    image_base64: png.toString('base64'),
  };
  const app = await publicApp({
    remoteMedia(principal, uri, slot) {
      asked.push([principal.subject, uri, slot]);
      return Promise.resolve(state);
    },
  });
  const headers = {
    host: 'home.example.org',
    authorization: 'Bearer local-token',
  };
  const url = `/api/v1/federation/media?object=${encodeURIComponent(objectUri)}&slot=0`;
  try {
    const reply = await app.inject({ url, headers });
    assert.equal(reply.statusCode, 200, reply.body);
    assert.equal(reply.json<{ sha256: string }>().sha256, pngSha);
    assert.deepEqual(asked, [[owner.subject, objectUri, 0]]);
    state = { state: 'pending' };
    assert.equal(
      (await app.inject({ url, headers })).json<{ state: string }>().state,
      'pending',
    );
    assert.equal(
      (
        await app.inject({
          url,
          headers: { host: 'home.example.org' },
        })
      ).statusCode,
      401,
    );
    for (const bad of [
      '/api/v1/federation/media',
      `/api/v1/federation/media?object=${encodeURIComponent(`${home}/federation/objects/${post}`)}&slot=0`,
      `/api/v1/federation/media?object=${encodeURIComponent(objectUri)}&slot=11`,
      `${url}&extra=1`,
    ])
      assert.equal(
        (await app.inject({ url: bad, headers })).statusCode,
        400,
        bad,
      );
  } finally {
    await app.close();
  }
});
