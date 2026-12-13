import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { createPostgrestFederationStore } from '../src/postgrest-federation-store.js';
import { signFederationRequest } from '../src/federation-http-signatures.js';
import { verifyFederationRelationshipDelivery } from '../src/federation-inbound.js';
import { parseFederationRelationshipActivity } from '../src/federation-activities.js';

const actorUuid = '11111111-1111-4111-8111-111111111111';
const origin = 'http://127.0.0.1:57991';
const actor = `${origin}/federation/actors/${actorUuid}`;
const pair = generateKeyPairSync('ed25519');
const keySha = createHash('sha256')
  .update(pair.publicKey.export({ type: 'spki', format: 'der' }))
  .digest('hex');
const executor = `e30.${Buffer.from(JSON.stringify({ role: 'saker_federation_executor' })).toString('base64url')}.synthetic`;
const principal = {
  subject: '22222222-2222-4222-8222-222222222222',
  sessionId: '33333333-3333-4333-8333-333333333333',
  accessToken: 'owner-must-not-be-forwarded',
};
const keyRow = {
  federation_version: 1,
  actor_uri: actor,
  key_id: `${actor}#main-key`,
  public_key_pem: pair.publicKey.export({ type: 'spki', format: 'pem' }),
  key_sha256: keySha,
  key_epoch: 1,
};
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
void test('positive command recovery sends exact original text with verified home owner and session only', async () => {
  const calls: { url: string; body: unknown; headers: Headers }[] = [];
  const store = createPostgrestFederationStore({
    restUrl: `${origin}/rest/v1`,
    publishableKey: 'synthetic-publishable',
    executorToken: executor,
    fetch: (url, init) => {
      calls.push({
        url: String(url),
        body: JSON.parse(init.body as string) as unknown,
        headers: new Headers(init.headers),
      });
      return Promise.resolve(json({ state: 'unresolved' }));
    },
  });
  assert(typeof store.resolveCommand === 'function');
  const command =
    ' { "request_id": "44444444-4444-7444-8444-444444444444", "expected_epoch": 1 }\n';
  await store.resolveCommand(
    principal,
    'disable',
    '44444444-4444-7444-8444-444444444444',
    Buffer.from(command),
  );
  assert.deepEqual(calls[0]?.body, {
    p_owner: principal.subject,
    p_session: principal.sessionId,
    p_kind: 'disable',
    p_request: '44444444-4444-7444-8444-444444444444',
    p_command: command,
  });
  assert.equal(
    calls[0].url,
    `${origin}/rest/v1/rpc/saker_federation_resolve_command`,
  );
  assert.equal(calls[0].headers.get('authorization'), `Bearer ${executor}`);
  assert(!JSON.stringify(calls).includes(principal.accessToken));
  assert.throws(() =>
    store.resolveCommand?.(
      { ...principal, sessionId: 'wrong' },
      'disable',
      '44444444-4444-7444-8444-444444444444',
      Buffer.from(command),
    ),
  );
  assert.throws(() =>
    store.resolveCommand?.(
      principal,
      'disable',
      '44444444-4444-7444-8444-444444444444',
      Buffer.from([0xc0, 0x80]),
    ),
  );
  assert.equal(calls.length, 1);
});

void test('home RPC captures verified principal and uses dedicated executor, never user token', async () => {
  const calls: { url: string; body: unknown; headers: Headers }[] = [];
  const store = createPostgrestFederationStore({
    restUrl: `${origin}/rest/v1`,
    publishableKey: 'synthetic-publishable',
    executorToken: executor,
    fetch: (url, init) => {
      calls.push({
        url: String(url),
        body: JSON.parse(init.body as string) as unknown,
        headers: new Headers(init.headers),
      });
      return Promise.resolve(json({ ack: true }));
    },
  });
  await store.currentConsent(principal);
  await store.consent(principal, {
    requestId: '44444444-4444-7444-8444-444444444444',
    expectedEpoch: 3,
    enabled: false,
    cardRevision: 2,
  });
  assert.deepEqual(calls[0]?.body, {
    p_owner: principal.subject,
    p_session: principal.sessionId,
  });
  assert.equal(calls[1]?.headers.get('authorization'), `Bearer ${executor}`);
  assert(!JSON.stringify(calls).includes(principal.accessToken));
  assert(
    calls.every((c) =>
      c.url.startsWith(`${origin}/rest/v1/rpc/saker_federation_`),
    ),
  );
  assert.throws(() =>
    store.currentConsent({ ...principal, sessionId: 'wrong' }),
  );
  assert.equal(calls.length, 2);
  assert(typeof store.disable === 'function');
  assert(typeof store.revocationStatus === 'function');
  await store.disable(principal, '44444444-4444-7444-8444-444444444444', 3);
  await store.revocationStatus(
    principal,
    '44444444-4444-7444-8444-444444444444',
  );
  assert.deepEqual(calls[2]?.body, {
    p_owner: principal.subject,
    p_session: principal.sessionId,
    p_request: '44444444-4444-7444-8444-444444444444',
    p_expected_epoch: 3,
  });
  assert.deepEqual(calls[3]?.body, {
    p_owner: principal.subject,
    p_session: principal.sessionId,
    p_request: '44444444-4444-7444-8444-444444444444',
  });
  assert(typeof store.peerCards === 'function');
  assert(typeof store.relationships === 'function');
  await store.peerCards(principal, 20, actor);
  await store.relationships(principal, 'incoming', 5, null);
  assert.equal(
    calls[4]?.url,
    `${origin}/rest/v1/rpc/saker_federation_peer_cards`,
  );
  assert.deepEqual(calls[4].body, {
    p_owner: principal.subject,
    p_session: principal.sessionId,
    p_limit: 20,
    p_before: actor,
  });
  assert.equal(
    calls[5]?.url,
    `${origin}/rest/v1/rpc/saker_federation_relationships`,
  );
  assert.deepEqual(calls[5].body, {
    p_owner: principal.subject,
    p_session: principal.sessionId,
    p_direction: 'incoming',
    p_limit: 5,
    p_before: null,
  });
  assert.equal(calls[5].headers.get('authorization'), `Bearer ${executor}`);
  assert(!JSON.stringify(calls).includes(principal.accessToken));
});

void test('peer key must match exact actor, canonical public key and actual fingerprint; missing peer is unavailable', async () => {
  let response: unknown = keyRow,
    status = 200;
  const store = createPostgrestFederationStore({
    restUrl: `${origin}/rest/v1`,
    publishableKey: 'synthetic',
    executorToken: executor,
    fetch: () => Promise.resolve(json(response, status)),
  });
  assert.equal((await store.peer(actor))?.keySha256, keySha);
  for (const changed of [
    { ...keyRow, key_sha256: '0'.repeat(64) },
    { ...keyRow, actor_uri: actor + '/other' },
    { ...keyRow, key_id: actor + '#other' },
    { ...keyRow, key_epoch: 0 },
    {
      ...keyRow,
      public_key_pem: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    },
  ]) {
    response = changed;
    await assert.rejects(store.peer(actor));
  }
  response = { code: 'P0002', message: 'private-database-detail' };
  status = 404;
  assert.equal(await store.peer(actor), undefined);
});

void test('receive passes verified nonce, times and actual DER fingerprint with exact body; mutation fails before RPC', async () => {
  const receiverOrigin = 'http://127.0.0.1:57992';
  const recipient = `${receiverOrigin}/federation/actors/${principal.subject}`;
  const rawBody = Buffer.from(
    JSON.stringify({
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${origin}/federation/activities/44444444-4444-4444-8444-444444444444`,
      type: 'Follow',
      actor,
      object: recipient,
      to: [recipient],
    }),
  );
  const now = Math.floor(Date.now() / 1000),
    policy = { origins: [origin, receiverOrigin] };
  const request = {
    method: 'POST',
    targetUri: `${recipient}/inbox`,
    authority: new URL(receiverOrigin).host,
    headers: [['content-type', 'application/activity+json'] as const],
    rawBody,
  };
  const signature = signFederationRequest(
    request,
    {
      keyId: `${actor}#main-key`,
      privateKey: pair.privateKey,
      created: now,
      expires: now + 300,
      nonce: 'synthetic-nonce-0001',
    },
    now,
    policy,
  );
  const delivery = verifyFederationRelationshipDelivery(
    { ...request, headers: [...request.headers, ...signature] },
    {
      actorId: actor,
      expectedActorId: actor,
      keyOwner: actor,
      keyId: `${actor}#main-key`,
      publicKey: pair.publicKey,
    },
    recipient,
    now,
    policy,
  );
  const bodies: unknown[] = [];
  const store = createPostgrestFederationStore({
    restUrl: `${receiverOrigin}/rest/v1`,
    publishableKey: 'synthetic',
    executorToken: executor,
    fetch: (_url, init) => {
      bodies.push(JSON.parse(init.body as string) as unknown);
      return Promise.resolve(json({ ack: true }));
    },
  });
  await store.receive(principal.subject, { delivery, rawBody, keyEpoch: 7 });
  assert.deepEqual(bodies[0], {
    p_recipient: principal.subject,
    p_verified_actor: actor,
    p_key_id: `${actor}#main-key`,
    p_key_sha256: keySha,
    p_key_epoch: 7,
    p_nonce: 'synthetic-nonce-0001',
    p_created: now,
    p_expires: now + 300,
    p_body: rawBody.toString('utf8'),
  });
  const substituted = Buffer.from(
    rawBody.toString('utf8').replace('/activities/4444', '/activities/5555'),
  );
  const substitutedCommand = parseFederationRelationshipActivity(substituted, {
    verifiedActor: actor,
    recipientActor: recipient,
    localPeerOrigins: [origin, receiverOrigin],
  });
  assert.throws(() =>
    store.receive(principal.subject, {
      delivery: { ...delivery, command: substitutedCommand },
      rawBody: substituted,
      keyEpoch: 7,
    }),
  );
  rawBody.fill(32);
  assert.throws(() =>
    store.receive(principal.subject, { delivery, rawBody, keyEpoch: 7 }),
  );
  assert.equal(bodies.length, 1);
});

void test('discovery parses separately reviewed card and rejects mismatched lookup without private hydration', async () => {
  const review = {
    actor_card_version: 1,
    handle: 'alice',
    display_name: 'Alice',
    biography: 'Chosen',
    avatar: null,
  };
  const row = {
    ...keyRow,
    actor_id: actorUuid,
    canonical_origin: origin,
    instance_id: '44444444-4444-4444-8444-444444444444',
    review_json: JSON.stringify(review),
    published_avatar: null,
  };
  let response: unknown = row;
  const store = createPostgrestFederationStore({
    restUrl: `${origin}/rest/v1`,
    publishableKey: 'synthetic',
    executorToken: executor,
    fetch: () => Promise.resolve(json(response)),
  });
  assert.equal(
    (await store.discovery({ handle: 'alice' }))?.review.value.display_name,
    'Alice',
  );
  await assert.rejects(store.discovery({ handle: 'someone_else' }));
  response = {
    ...row,
    review_json: JSON.stringify({ ...review, email: 'private-canary' }),
  };
  await assert.rejects(store.discovery({ actorUuid }));
  response = null;
  assert.equal(await store.discovery({ actorUuid }), undefined);
});

void test('§2.2 owner, operator and service methods map 1:1 to RPC names and parameters', async () => {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  let reply: unknown = { ok: true };
  const store = createPostgrestFederationStore({
    restUrl: `${origin}/rest/v1`,
    publishableKey: 'synthetic-publishable',
    executorToken: executor,
    fetch: (url, init) => {
      calls.push({
        url: String(url),
        body: JSON.parse(init.body as string) as Record<string, unknown>,
      });
      return Promise.resolve(json(reply));
    },
  });
  const owner = { p_owner: principal.subject, p_session: principal.sessionId };
  const operator = {
    p_operator: principal.subject,
    p_session: principal.sessionId,
  };
  const request = '44444444-4444-7444-8444-444444444444';
  const post = '55555555-5555-4555-8555-555555555555';
  const objectUri = `${origin}/federation/objects/${post}`;
  const text = '{"exact":true}\n';
  const body = Buffer.from(text);
  const issuerUri = 'https://i.example/r';
  const cases: [
    string,
    () => Promise<unknown> | undefined,
    Record<string, unknown>,
  ][] = [
    [
      'saker_federation_publish',
      () =>
        store.publish?.(principal, {
          requestId: request,
          postId: post,
          rawBody: body,
        }),
      { ...owner, p_request: request, p_post: post, p_body: text },
    ],
    [
      'saker_federation_withdraw',
      () =>
        store.withdraw?.(principal, {
          requestId: request,
          postId: post,
          rawBody: body,
        }),
      { ...owner, p_request: request, p_post: post, p_body: text },
    ],
    [
      'saker_federation_interact',
      () => store.interact?.(principal, request, body),
      { ...owner, p_request: request, p_body: text },
    ],
    [
      'saker_federation_block',
      () =>
        store.block?.(principal, { requestId: request, actor, blocked: true }),
      { ...owner, p_request: request, p_actor: actor, p_blocked: true },
    ],
    [
      'saker_federation_rotate_key',
      () =>
        store.rotateKey?.(principal, {
          requestId: request,
          keyId: `${actor}#main-key`,
          keySha256: keySha,
          publicKeyPem: 'pem',
        }),
      {
        ...owner,
        p_request: request,
        p_key_id: `${actor}#main-key`,
        p_key_sha256: keySha,
        p_public_key_pem: 'pem',
      },
    ],
    [
      'saker_federation_erase',
      () => store.erase?.(principal, request),
      { ...owner, p_request: request },
    ],
    [
      'saker_federation_feed',
      () => store.feed?.(principal, 20, null),
      { ...owner, p_limit: 20, p_before: null },
    ],
    [
      'saker_federation_object',
      () => store.object?.(principal, objectUri),
      { ...owner, p_object_uri: objectUri },
    ],
    [
      'saker_federation_notifications',
      () => store.notifications?.(principal, 5, 'c'),
      { ...owner, p_limit: 5, p_before: 'c' },
    ],
    [
      'saker_federation_mark_notifications',
      () => store.markNotifications?.(principal, request, null),
      { ...owner, p_request: request, p_before: null },
    ],
    [
      'saker_federation_publication_status',
      () => store.publicationStatus?.(principal, post),
      { ...owner, p_post: post },
    ],
    [
      'saker_federation_publication_source',
      () => store.publicationSource?.(principal, post),
      { ...owner, p_post: post },
    ],
    ['saker_federation_blocks', () => store.blocks?.(principal), owner],
    [
      'saker_federation_collection',
      () => store.collection?.(actorUuid, 'outbox', 20, null),
      { p_actor: actorUuid, p_kind: 'outbox', p_limit: 20, p_before: null },
    ],
    [
      'saker_federation_public_object',
      () => store.publicObject?.(post),
      { p_post: post },
    ],
    [
      'saker_federation_defederate',
      () =>
        store.defederate?.(principal, {
          requestId: request,
          origin,
          enabled: true,
        }),
      { ...operator, p_request: request, p_origin: origin, p_enabled: true },
    ],
    [
      'saker_federation_trust_issuer',
      () =>
        store.trustIssuer?.(principal, {
          requestId: request,
          issuerUri,
          keyId: `${issuerUri}#key-1`,
          publicKeyPem: 'pem',
          enabled: false,
        }),
      {
        ...operator,
        p_request: request,
        p_issuer_uri: issuerUri,
        p_key_id: `${issuerUri}#key-1`,
        p_public_key_pem: 'pem',
        p_enabled: false,
      },
    ],
    [
      'saker_federation_remote_reports',
      () => store.remoteReports?.(principal, 10, null),
      { ...operator, p_limit: 10, p_before: null },
    ],
    [
      'saker_federation_refresh_peer',
      () =>
        store.refreshPeer?.({
          actor,
          keyId: `${actor}#main-key`,
          keySha256: keySha,
          publicKeyPem: 'pem',
          keyEpoch: 2,
          inboxUri: `${actor}/inbox`,
          discoverySha256: keySha,
        }),
      {
        p_actor: actor,
        p_key_id: `${actor}#main-key`,
        p_key_sha256: keySha,
        p_public_key_pem: 'pem',
        p_key_epoch: 2,
        p_inbox_uri: `${actor}/inbox`,
        p_discovery_sha256: keySha,
      },
    ],
    [
      'saker_federation_mark_issuer_verified',
      () => store.markIssuerVerified?.(objectUri, `${issuerUri}#key-1`, true),
      {
        p_object_uri: objectUri,
        p_key_id: `${issuerUri}#key-1`,
        p_verified: true,
      },
    ],
  ];
  for (const [name, call, expected] of cases) {
    calls.length = 0;
    await call();
    assert.equal(calls[0]?.url, `${origin}/rest/v1/rpc/${name}`, name);
    assert.deepEqual(calls[0].body, expected, name);
    assert(!JSON.stringify(calls).includes(principal.accessToken));
  }
  // Pinned issuer lookup validates canonical Ed25519 material.
  const issuer = generateKeyPairSync('ed25519');
  const issuerPem = issuer.publicKey.export({ type: 'spki', format: 'pem' });
  const issuerSha = createHash('sha256')
    .update(issuer.publicKey.export({ type: 'spki', format: 'der' }))
    .digest('hex');
  const issuerRow = {
    federation_version: 1,
    issuer_uri: issuerUri,
    key_id: `${issuerUri}#key-1`,
    public_key_pem: issuerPem,
    key_sha256: issuerSha,
    enabled: true,
  };
  reply = issuerRow;
  const pinned = await store.issuer?.(`${issuerUri}#key-1`);
  assert.equal(pinned?.enabled, true);
  assert.equal(pinned.keySha256, issuerSha);
  assert.deepEqual(calls.at(-1)?.body, { p_key_id: `${issuerUri}#key-1` });
  reply = null;
  assert.equal(await store.issuer?.(`${issuerUri}#key-1`), undefined);
  reply = { ...issuerRow, key_sha256: 'b'.repeat(64) };
  await assert.rejects(async () => store.issuer?.(`${issuerUri}#key-1`));
  reply = { ...issuerRow, key_id: `${issuerUri}#key-2` };
  await assert.rejects(async () => store.issuer?.(`${issuerUri}#key-1`));
});

void test('peer exposes bounded retired-key history and accepts the rotated #main-key epoch', async () => {
  const retired = generateKeyPairSync('ed25519');
  const history = {
    key_id: `${actor}#main-key`,
    public_key_pem: retired.publicKey.export({ type: 'spki', format: 'pem' }),
    key_sha256: createHash('sha256')
      .update(retired.publicKey.export({ type: 'spki', format: 'der' }))
      .digest('hex'),
    key_epoch: 1,
    retired_at: '2026-10-30T12:00:00.123456+00:00',
  };
  let row: Record<string, unknown> = {
    ...keyRow,
    key_epoch: 2,
    previous_keys: [history],
  };
  const store = createPostgrestFederationStore({
    restUrl: `${origin}/rest/v1`,
    publishableKey: 'synthetic-publishable',
    executorToken: executor,
    fetch: () => Promise.resolve(json(row)),
  });
  const peer = await store.peer(actor);
  assert.equal(peer?.keyEpoch, 2);
  assert.equal(peer.keyId, `${actor}#main-key`);
  const previous = peer.previousKeys?.[0];
  assert.equal(peer.previousKeys?.length, 1);
  assert.equal(previous?.keyEpoch, 1);
  assert.equal(
    previous.retiredAt,
    Math.floor(Date.parse('2026-10-30T12:00:00.123Z') / 1000),
  );
  for (const delta of [
    { key_id: `${actor}#other` },
    { previous_keys: [{ ...history, key_epoch: 2 }] },
    { previous_keys: [{ ...history, retired_at: 'x' }] },
    { previous_keys: [history, history, history, history] },
    { previous_keys: 'x' },
  ]) {
    row = { ...keyRow, key_epoch: 2, previous_keys: [history], ...delta };
    await assert.rejects(store.peer(actor));
  }
});
