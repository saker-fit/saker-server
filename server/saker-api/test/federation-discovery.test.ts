import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { ValidatedActorCardReview } from '../src/actor-card-review.js';
import {
  createFederationActorDocument,
  createFederationWebFingerDocument,
  FederationDiscoveryError,
  maximumFederationDiscoveryBytes,
  parseFederationActorDocument,
  parseFederationWebFingerDocument,
  type FederationActorExpectation,
  type FederationActorSource,
  type FederationDiscoveryPolicy,
} from '../src/federation-discovery.js';
import {
  signFederationRequest,
  verifyFederationRequest,
} from '../src/federation-http-signatures.js';

const pair = generateKeyPairSync('ed25519');
const actorUuid = '11111111-2222-4333-8444-555555555555';
const assetId = '22222222-2222-4333-8444-555555555555';
const instanceId = '33333333-2222-4333-8444-555555555555';
const canonicalOrigin = 'https://alice.example';
const actorId = `${canonicalOrigin}/federation/actors/${actorUuid}`;
const expected: FederationActorExpectation = {
  actorId,
  canonicalOrigin,
  instanceId,
  handle: 'alice',
  inbox: `${actorId}/inbox`,
};
const policy: FederationDiscoveryPolicy = {
  localPeerOrigins: ['http://127.0.0.1:57001', 'http://127.0.0.1:57002'],
};
function card(avatar: unknown = null): ValidatedActorCardReview {
  return ValidatedActorCardReview.parse(
    Buffer.from(
      JSON.stringify({
        actor_card_version: 1,
        handle: 'alice',
        display_name: 'Alice chosen name',
        biography: 'Chosen plain text\nSecond line',
        avatar,
      }),
    ),
  );
}
function source(): FederationActorSource {
  return {
    canonicalOrigin,
    actorUuid,
    instanceId,
    review: card(),
    publicKey: pair.publicKey,
  };
}
function document(): Record<string, unknown> {
  return JSON.parse(
    JSON.stringify(createFederationActorDocument(source())),
  ) as Record<string, unknown>;
}
function bytes(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value));
}
function parse(value: unknown) {
  return parseFederationActorDocument(bytes(value), expected);
}
function fails(value: unknown): void {
  assert.throws(() => parse(value), FederationDiscoveryError);
}

void test('generates only chosen public actor card, canonical endpoints, owner and immutable instance', () => {
  const result = createFederationActorDocument(source());
  assert.deepEqual(Object.keys(result), [
    '@context',
    'id',
    'type',
    'preferredUsername',
    'name',
    'summary',
    'inbox',
    'outbox',
    'publicKey',
    'saker:instanceId',
    'icon',
    'saker:keyEpoch',
    'saker:previousKeys',
  ]);
  assert.equal(result['saker:keyEpoch'], 1);
  assert.deepEqual(result['saker:previousKeys'], []);
  assert.equal(result.id, actorId);
  assert.equal(result.inbox, `${actorId}/inbox`);
  assert.equal(result.outbox, `${actorId}/outbox`);
  assert.equal(result['saker:instanceId'], instanceId);
  assert.equal(result.preferredUsername, 'alice');
  assert.equal(result.name, 'Alice chosen name');
  assert.equal(result.summary, 'Chosen plain text\nSecond line');
  assert.equal(result.icon, null);
  assert.equal(result.publicKey.id, `${actorId}#main-key`);
  assert.equal(result.publicKey.owner, actorId);
  assert.equal(
    result.publicKey.publicKeyPem,
    pair.publicKey.export({ format: 'pem', type: 'spki' }),
  );
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.publicKey));
  assert.ok(
    Object.isFrozen(result['@context']) &&
      Object.isFrozen(result['@context'][2]),
  );
});

void test('parsed actor exports a signature-compatible KeyObject and stable SPKI DER fingerprint', () => {
  const parsed = parse(document());
  assert.equal(parsed.actorId, actorId);
  assert.equal(parsed.keyOwner, actorId);
  assert.equal(parsed.keyId, `${actorId}#main-key`);
  assert.equal(parsed.publicKey.asymmetricKeyType, 'ed25519');
  assert.equal(
    parsed.keySha256,
    createHash('sha256')
      .update(pair.publicKey.export({ type: 'spki', format: 'der' }))
      .digest('hex'),
  );
  assert.match(parsed.keySha256, /^[a-f0-9]{64}$/);
  assert.ok(Object.isFrozen(parsed) && Object.isFrozen(parsed.document));
  const now = 1_800_000_000;
  const request = {
    method: 'POST',
    targetUri: 'https://bob.example/inbox',
    authority: 'bob.example',
    rawBody: bytes({ actor: actorId }),
    headers: [['content-type', 'application/activity+json'] as const],
  };
  const headers = signFederationRequest(
    request,
    {
      keyId: parsed.keyId,
      privateKey: pair.privateKey,
      created: now,
      expires: now + 300,
      nonce: 'discovered-key-nonce-0001',
    },
    now,
  );
  assert.equal(
    verifyFederationRequest(
      { ...request, headers: [...request.headers, ...headers] },
      {
        expectedActorId: actorId,
        actorId: parsed.actorId,
        keyOwner: parsed.keyOwner,
        keyId: parsed.keyId,
        publicKey: parsed.publicKey,
      },
      now,
    ).actorId,
    actorId,
  );
});

void test('published avatar uses a separate matching manifest and canonical actor-scoped reference', () => {
  const sha256 = 'a'.repeat(64);
  const review = card({
    mime_type: 'image/png',
    width: 100,
    height: 100,
    byte_length: 200,
    sha256,
  });
  const publishedAvatar = { revision: 4, assetId, sha256 };
  const result = createFederationActorDocument({
    ...source(),
    review,
    publishedAvatar,
  });
  assert.deepEqual(result.icon, {
    type: 'Image',
    mediaType: 'image/png',
    url: `${actorId}/card/4/avatar/${assetId}`,
  });
  assert.deepEqual(parse(result).document.icon, result.icon);
  assert.ok(Object.isFrozen(result.icon));
  for (const avatar of [
    undefined,
    { ...publishedAvatar, revision: 0 },
    { ...publishedAvatar, revision: 1_000_001 },
    { ...publishedAvatar, revision: 0.5 },
    { ...publishedAvatar, assetId: actorUuid },
    { ...publishedAvatar, assetId: '../private' },
    { ...publishedAvatar, sha256: 'b'.repeat(64) },
  ]) {
    const input =
      avatar === undefined
        ? { ...source(), review }
        : { ...source(), review, publishedAvatar: avatar };
    assert.throws(
      () => createFederationActorDocument(input),
      FederationDiscoveryError,
    );
  }
  assert.throws(
    () => createFederationActorDocument({ ...source(), publishedAvatar }),
    FederationDiscoveryError,
  );
});

for (const [field, replacement] of [
  ['id', actorId.replace('alice.example', 'evil.example')],
  ['id', `${actorId}/alias`],
  ['type', 'Service'],
  ['preferredUsername', 'bob'],
  ['inbox', `${actorId}/shared-inbox`],
  ['inbox', 'https://evil.example/inbox'],
  ['outbox', `${actorId}/elsewhere`],
  ['saker:instanceId', '44444444-2222-4333-8444-555555555555'],
  ['saker:instanceId', actorUuid.toUpperCase()],
  ['@context', 'https://evil.example/context'],
  ['@context', ['https://www.w3.org/ns/activitystreams']],
  ['name', 'x'.repeat(81)],
  ['summary', 'x'.repeat(501)],
  ['summary', 'unsafe\u202etext'],
] as const) {
  void test(`rejects changed actor field ${field}: ${String(replacement).slice(0, 45)}`, () =>
    fails({ ...document(), [field]: replacement }));
}
for (const field of [
  'email',
  'account_id',
  'date_of_birth',
  'health',
  'private_profile',
  'alsoKnownAs',
  'endpoints',
  'followers',
  'following',
  'url',
  '__proto__',
]) {
  void test(`rejects unknown or private actor property ${field}`, () =>
    fails({ ...document(), [field]: 'PRIVATE' }));
}

void test('requires all exact fields and refuses arrays/scalars', () => {
  for (const key of Object.keys(document())) {
    const value = Object.fromEntries(
      Object.entries(document()).filter(([field]) => field !== key),
    );
    fails(value);
  }
  for (const value of [null, [], 'actor', 1, true]) fails(value);
});

void test('binds supplied exact actor/origin/instance/inbox/handle independently of body assertions', () => {
  for (const change of [
    { actorId: `${canonicalOrigin}/federation/actors/${assetId}` },
    { canonicalOrigin: 'https://evil.example' },
    { instanceId: assetId },
    { inbox: 'https://evil.example/inbox' },
    { handle: 'bob' },
    { actorId: `${canonicalOrigin}/federation/actors/alice` },
  ])
    assert.throws(
      () =>
        parseFederationActorDocument(bytes(document()), {
          ...expected,
          ...change,
        }),
      FederationDiscoveryError,
    );
});

void test('key ID and owner must match actor; PEM must be exactly canonical public Ed25519 SPKI', () => {
  const key = document().publicKey as Record<string, unknown>;
  const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  for (const publicKey of [
    { ...key, owner: `${canonicalOrigin}/federation/actors/${assetId}` },
    { ...key, id: `${actorId}#other-key` },
    { ...key, id: 'https://evil.example/key' },
    { ...key, privateKeyPem: 'PRIVATE' },
    { ...key, publicKeyJwk: { kty: 'OKP', crv: 'Ed25519', x: 'bogus' } },
    {
      ...key,
      publicKeyPem: pair.privateKey
        .export({ format: 'pem', type: 'pkcs8' })
        .toString(),
    },
    {
      ...key,
      publicKeyPem: ec.publicKey
        .export({ format: 'pem', type: 'spki' })
        .toString(),
    },
    { ...key, publicKeyPem: `${String(key.publicKeyPem)}\n` },
    { ...key, publicKeyPem: String(key.publicKeyPem).replaceAll('\n', '\r\n') },
    {
      ...key,
      publicKeyPem:
        '-----BEGIN PUBLIC KEY-----\nbogus\n-----END PUBLIC KEY-----\n',
    },
    { ...key, publicKeyPem: String(key.publicKeyPem).repeat(100) },
    { ...key, publicKeyPem: null },
  ])
    fails({ ...document(), publicKey });
});

void test('avatar cannot escape its actor, refer to private storage or carry unknown fields', () => {
  for (const icon of [
    {
      type: 'Image',
      mediaType: 'image/png',
      url: `${actorId}/card/1/avatar/${assetId}?token=private`,
    },
    {
      type: 'Image',
      mediaType: 'image/png',
      url: 'https://storage.example/private/object',
    },
    {
      type: 'Image',
      mediaType: 'image/jpeg',
      url: `${actorId}/card/1/avatar/${assetId}`,
    },
    {
      type: 'Image',
      mediaType: 'image/png',
      url: `${actorId}/card/01/avatar/${assetId}`,
    },
    {
      type: 'Image',
      mediaType: 'image/png',
      url: `${actorId}/card/1/avatar/${assetId}`,
      private_id: 'PRIVATE',
    },
    'https://storage.example/private/object',
    [],
  ])
    fails({ ...document(), icon });
});

void test('rejects duplicate JSON members, escaped duplicates, BOM, invalid UTF8 and oversize input', () => {
  const raw = JSON.stringify(document());
  const key = document().publicKey as Record<string, unknown>;
  const malformed = [
    Buffer.from(
      raw.replace('"type":"Person"', '"type":"Service","type":"Person"'),
    ),
    Buffer.from(
      raw.replace('"type":"Person"', '"\\u0074ype":"Service","type":"Person"'),
    ),
    Buffer.from(
      raw.replace(
        `"owner":"${actorId}"`,
        `"owner":"https://evil.example","owner":"${actorId}"`,
      ),
    ),
    Buffer.from(
      raw.replace(
        '"saker:instanceId":',
        '"saker:instanceId":"private","saker:instanceId":',
      ),
    ),
    Buffer.concat([Buffer.from([239, 187, 191]), Buffer.from(raw)]),
    Buffer.from([255]),
    Buffer.alloc(0),
    Buffer.from(`{"id":"${'x'.repeat(maximumFederationDiscoveryBytes)}"}`),
    Buffer.from('{"a":'.repeat(1000) + 'null' + '}'.repeat(1000)),
    bytes({ ...document(), publicKey: [key] }),
  ];
  for (const input of malformed)
    assert.throws(
      () => parseFederationActorDocument(input, expected),
      FederationDiscoveryError,
    );
});

void test('generator rejects accidental private source fields and nonpublic/non-Ed25519 keys', () => {
  const withPrivate = { ...source(), account_id: 'PRIVATE', email: 'PRIVATE' };
  assert.throws(
    () => createFederationActorDocument(withPrivate),
    FederationDiscoveryError,
  );
  for (const publicKey of [
    pair.privateKey,
    generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey,
  ]) {
    assert.throws(
      () => createFederationActorDocument({ ...source(), publicKey }),
      FederationDiscoveryError,
    );
  }
  for (const actorUuid of [
    'alice',
    '00000000-0000-0000-0000-000000000000',
    'AAAAAAAA-2222-4333-8444-555555555555',
  ]) {
    assert.throws(
      () => createFederationActorDocument({ ...source(), actorUuid }),
      FederationDiscoveryError,
    );
  }
});

void test('normal HTTPS canonical origins reject credentials, aliases, fragments and nonstandard ports', () => {
  for (const canonicalOrigin of [
    'http://alice.example',
    'https://alice.example/',
    'https://ALICE.example',
    'https://alice.example:443',
    'https://alice.example:444',
    'https://alice.example/path',
    'https://user:pass@alice.example',
    'https://alice.example#fragment',
    'https://alice.example?query=1',
    'https://alice.example.',
  ]) {
    assert.throws(
      () => createFederationActorDocument({ ...source(), canonicalOrigin }),
      FederationDiscoveryError,
    );
  }
});

void test('local synthetic HTTP exception requires injected exact two distinct loopback origins', () => {
  for (const canonicalOrigin of policy.localPeerOrigins ?? []) {
    const input = { ...source(), canonicalOrigin };
    assert.throws(
      () => createFederationActorDocument(input),
      FederationDiscoveryError,
    );
    const result = createFederationActorDocument(input, policy);
    const localExpected = {
      ...expected,
      actorId: result.id,
      canonicalOrigin,
      inbox: result.inbox,
    };
    assert.equal(
      parseFederationActorDocument(bytes(result), localExpected, policy)
        .actorId,
      result.id,
    );
    const finger = createFederationWebFingerDocument(localExpected, policy);
    assert.equal(finger.subject, `acct:alice@${new URL(canonicalOrigin).host}`);
    assert.deepEqual(
      parseFederationWebFingerDocument(bytes(finger), localExpected, policy),
      finger,
    );
  }
  for (const localPeerOrigins of [
    [],
    ['http://127.0.0.1:57001'],
    ['http://127.0.0.1:57001', 'http://127.0.0.1:57001'],
    ['http://localhost:57001', 'http://127.0.0.1:57002'],
    ['https://alice.example', 'http://127.0.0.1:57002'],
    ['http://0.0.0.0:57001', 'http://127.0.0.1:57002'],
    ['http://127.0.0.1', 'http://127.0.0.1:57002'],
    ['http://127.0.0.1:57001/path', 'http://127.0.0.1:57002'],
  ]) {
    const invalidPolicy = {
      localPeerOrigins,
    } as unknown as FederationDiscoveryPolicy;
    assert.throws(
      () => createFederationActorDocument(source(), invalidPolicy),
      FederationDiscoveryError,
    );
  }
  assert.throws(
    () =>
      createFederationActorDocument(
        { ...source(), canonicalOrigin: 'http://127.0.0.1:57003' },
        policy,
      ),
    FederationDiscoveryError,
  );
});

void test('WebFinger emits exact qualified acct subject and one actor self link', () => {
  const value = createFederationWebFingerDocument(expected);
  assert.deepEqual(value, {
    subject: 'acct:alice@alice.example',
    links: [{ rel: 'self', type: 'application/activity+json', href: actorId }],
  });
  assert.ok(
    Object.isFrozen(value) &&
      Object.isFrozen(value.links) &&
      Object.isFrozen(value.links[0]),
  );
  assert.deepEqual(
    parseFederationWebFingerDocument(bytes(value), expected),
    value,
  );
});

void test('WebFinger rejects wrong qualification, alias links, private and ambiguous JRDs', () => {
  const valid = createFederationWebFingerDocument(expected);
  for (const subject of [
    'acct:alice@evil.example',
    'acct:bob@alice.example',
    '@alice@alice.example',
    'acct:Alice@alice.example',
    'acct:alice@alice.example:443',
  ]) {
    assert.throws(
      () =>
        parseFederationWebFingerDocument(
          bytes({ ...valid, subject }),
          expected,
        ),
      FederationDiscoveryError,
    );
  }
  for (const value of [
    { ...valid, aliases: [actorId] },
    { ...valid, properties: { email: 'PRIVATE' } },
    { ...valid, links: [...valid.links, ...valid.links] },
    { ...valid, links: [] },
    { ...valid, links: [{ ...valid.links[0], href: `${actorId}/alias` }] },
    { ...valid, links: [{ ...valid.links[0], rel: 'profile-page' }] },
    { ...valid, links: [{ ...valid.links[0], type: 'text/html' }] },
    { ...valid, links: [{ ...valid.links[0], titles: { en: 'PRIVATE' } }] },
  ])
    assert.throws(
      () => parseFederationWebFingerDocument(bytes(value), expected),
      FederationDiscoveryError,
    );
  const duplicated = JSON.stringify(valid).replace(
    '"subject":',
    '"subject":"acct:evil@evil.example","subject":',
  );
  assert.throws(
    () => parseFederationWebFingerDocument(Buffer.from(duplicated), expected),
    FederationDiscoveryError,
  );
  assert.throws(
    () =>
      parseFederationWebFingerDocument(
        Buffer.alloc(maximumFederationDiscoveryBytes + 1),
        expected,
      ),
    FederationDiscoveryError,
  );
});

void test('discovery byte limit is inclusive and counts complete original UTF8 bytes', () => {
  const raw = Buffer.from(JSON.stringify(document()));
  const padded = Buffer.concat([
    raw,
    Buffer.alloc(maximumFederationDiscoveryBytes - raw.length, 32),
  ]);
  assert.equal(parseFederationActorDocument(padded, expected).actorId, actorId);
  assert.throws(
    () =>
      parseFederationActorDocument(
        Buffer.concat([padded, Buffer.from(' ')]),
        expected,
      ),
    FederationDiscoveryError,
  );
  const finger = Buffer.from(
    JSON.stringify(createFederationWebFingerDocument(expected)),
  );
  const paddedFinger = Buffer.concat([
    finger,
    Buffer.alloc(maximumFederationDiscoveryBytes - finger.length, 32),
  ]);
  assert.equal(
    parseFederationWebFingerDocument(paddedFinger, expected).subject,
    'acct:alice@alice.example',
  );
  assert.throws(
    () =>
      parseFederationWebFingerDocument(
        Buffer.concat([paddedFinger, Buffer.from(' ')]),
        expected,
      ),
    FederationDiscoveryError,
  );
});

void test('synthetic policy refuses ports outside the reserved fixture range', () => {
  for (const port of [56999, 60000]) {
    const invalidPolicy: FederationDiscoveryPolicy = {
      localPeerOrigins: [
        `http://127.0.0.1:${String(port)}`,
        'http://127.0.0.1:57002',
      ],
    };
    assert.throws(
      () => createFederationActorDocument(source(), invalidPolicy),
      FederationDiscoveryError,
    );
  }
});

void test('rotation: current key, epoch and bounded retired keys round-trip through builder and parser', () => {
  const retired = generateKeyPairSync('ed25519');
  const older = generateKeyPairSync('ed25519');
  const rotated: FederationActorSource = {
    ...source(),
    keyId: `${actorId}#key-3`,
    keyEpoch: 3,
    previousKeys: [
      {
        keyId: `${actorId}#key-2`,
        publicKey: retired.publicKey,
        keyEpoch: 2,
        retiredAt: '2026-10-30T12:00:00Z',
      },
      {
        keyId: `${actorId}#main-key`,
        publicKey: older.publicKey,
        keyEpoch: 1,
        retiredAt: '2026-10-29T12:00:00Z',
      },
    ],
  };
  const document = createFederationActorDocument(rotated);
  assert.equal(document.publicKey.id, `${actorId}#key-3`);
  assert.equal(document['saker:keyEpoch'], 3);
  assert.deepEqual(
    document['saker:previousKeys'].map((key) => [
      key.id,
      key.owner,
      key.keyEpoch,
      key.retiredAt,
    ]),
    [
      [`${actorId}#key-2`, actorId, 2, '2026-10-30T12:00:00Z'],
      [`${actorId}#main-key`, actorId, 1, '2026-10-29T12:00:00Z'],
    ],
  );
  const parsed = parse(JSON.parse(JSON.stringify(document)));
  assert.equal(parsed.keyId, `${actorId}#key-3`);
  assert.equal(parsed.keyEpoch, 3);
  assert.equal(parsed.previousKeys.length, 2);
  assert.equal(parsed.previousKeys[0]?.keyId, `${actorId}#key-2`);
  assert.equal(
    parsed.previousKeys[0].keySha256,
    createHash('sha256')
      .update(retired.publicKey.export({ type: 'spki', format: 'der' }))
      .digest('hex'),
  );
  assert.equal(
    parsed.previousKeys[0].retiredAt,
    Date.parse('2026-10-30T12:00:00Z') / 1000,
  );
  assert.deepEqual(parsed.document, JSON.parse(JSON.stringify(document)));
  // A retired key still verifies a signature that names its own key id.
  const now = Date.parse('2026-10-30T13:00:00Z') / 1000;
  const request = {
    method: 'POST',
    targetUri: 'https://bob.example/inbox',
    authority: 'bob.example',
    rawBody: bytes({ actor: actorId }),
    headers: [['content-type', 'application/activity+json'] as const],
  };
  const fields = signFederationRequest(
    request,
    {
      keyId: `${actorId}#key-2`,
      privateKey: retired.privateKey,
      created: now,
      expires: now + 60,
      nonce: 'rotation-nonce-000001',
    },
    now,
  );
  const signedRequest = {
    ...request,
    headers: [...request.headers, ...fields],
  };
  const previous = parsed.previousKeys[0];
  assert.ok(previous);
  assert.equal(
    verifyFederationRequest(
      signedRequest,
      {
        expectedActorId: actorId,
        actorId,
        keyOwner: actorId,
        keyId: previous.keyId,
        publicKey: previous.publicKey,
      },
      now,
    ).keyId,
    `${actorId}#key-2`,
  );
  assert.throws(() =>
    verifyFederationRequest(
      signedRequest,
      {
        expectedActorId: actorId,
        actorId,
        keyOwner: actorId,
        keyId: parsed.keyId,
        publicKey: parsed.publicKey,
      },
      now,
    ),
  );
});

void test('rotation: legacy epoch-1 documents remain admissible; partial or rotated-without-epoch fail', () => {
  const legacy = document();
  Reflect.deleteProperty(legacy, 'saker:keyEpoch');
  Reflect.deleteProperty(legacy, 'saker:previousKeys');
  const parsed = parse(legacy);
  assert.equal(parsed.keyEpoch, 1);
  assert.deepEqual(parsed.previousKeys, []);
  assert.equal(parsed.document['saker:keyEpoch'], 1);
  fails({ ...legacy, 'saker:keyEpoch': 1 });
  fails({ ...legacy, 'saker:previousKeys': [] });
  fails({
    ...legacy,
    publicKey: {
      ...(legacy.publicKey as Record<string, unknown>),
      id: `${actorId}#key-2`,
    },
  });
});

void test('rotation: retired-key history is closed, ordered, distinct and bounded', () => {
  const keys = [1, 2, 3, 4].map(() => generateKeyPairSync('ed25519'));
  const pem = (index: number) =>
    keys[index]?.publicKey.export({ type: 'spki', format: 'pem' });
  const entry = (index: number, epoch: number, extra = {}) => ({
    id: `${actorId}#key-${String(epoch)}`,
    owner: actorId,
    publicKeyPem: pem(index),
    keyEpoch: epoch,
    retiredAt: '2026-10-30T12:00:00Z',
    ...extra,
  });
  const base = {
    ...document(),
    publicKey: {
      id: `${actorId}#key-9`,
      owner: actorId,
      publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }),
    },
    'saker:keyEpoch': 9,
  };
  assert.equal(
    parse({ ...base, 'saker:previousKeys': [entry(0, 8), entry(1, 7)] })
      .previousKeys.length,
    2,
  );
  for (const previous of [
    [entry(0, 8), entry(1, 7), entry(2, 6), entry(3, 5)],
    [entry(0, 7), entry(1, 8)],
    [entry(0, 9)],
    [entry(0, 10)],
    [entry(0, 8), entry(0, 7)],
    [entry(0, 8, { id: `${actorId}#key-9` })],
    [entry(0, 8, { owner: `${actorId}x` })],
    [entry(0, 8, { id: 'https://evil.example/federation/actors/x#key-8' })],
    [entry(0, 8, { retiredAt: '2026-10-30T12:00:00.000Z' })],
    [entry(0, 8, { retiredAt: '2026-10-30T12:00:00+00:00' })],
    [entry(0, 8, { private: 'PRIVATE' })],
    [
      entry(0, 8, {
        publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }),
      }),
    ],
    'not-a-list',
  ])
    fails({ ...base, 'saker:previousKeys': previous });
  fails({ ...base, 'saker:keyEpoch': 0, 'saker:previousKeys': [] });
  fails({ ...base, 'saker:keyEpoch': 1.5, 'saker:previousKeys': [] });
  assert.throws(
    () =>
      createFederationActorDocument({
        ...source(),
        keyEpoch: 2,
        previousKeys: [
          {
            keyId: `${actorId}#main-key`,
            publicKey: pair.publicKey,
            keyEpoch: 1,
            retiredAt: '2026-10-30T12:00:00Z',
          },
        ],
      }),
    FederationDiscoveryError,
  );
});

void test('rotation: default rotation keeps <actor>#main-key and the epoch distinguishes keys', () => {
  const retired = generateKeyPairSync('ed25519');
  const document = createFederationActorDocument({
    ...source(),
    keyEpoch: 2,
    previousKeys: [
      {
        keyId: `${actorId}#main-key`,
        publicKey: retired.publicKey,
        keyEpoch: 1,
        retiredAt: '2026-10-30T12:00:00Z',
      },
    ],
  });
  assert.equal(document.publicKey.id, `${actorId}#main-key`);
  assert.equal(document['saker:keyEpoch'], 2);
  const parsed = parse(JSON.parse(JSON.stringify(document)));
  assert.equal(parsed.keyId, `${actorId}#main-key`);
  assert.equal(parsed.keyEpoch, 2);
  assert.equal(parsed.previousKeys[0]?.keyId, `${actorId}#main-key`);
  assert.equal(parsed.previousKeys[0].keyEpoch, 1);
  assert.notEqual(parsed.previousKeys[0].keySha256, parsed.keySha256);
});
