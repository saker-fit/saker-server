import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { ValidatedActorCardReview } from '../src/actor-card-review.js';
import {
  createFederationActorDocument,
  createFederationDiscoveryFetch,
  createFederationWebFingerDocument,
  FederationDiscoveryError,
  fetchFederationActorDocument,
  fetchFederationWebFingerDocument,
  type FederationActorExpectation,
  type FederationDiscoveryPolicy,
} from '../src/federation-discovery.js';
import { FederationSignatureError } from '../src/federation-http-signatures.js';
import {
  fetchRemoteFederationObject,
  maximumRemoteFederationObjectBytes,
} from '../src/federation-inbound.js';
import {
  FederationPublicFetchError,
  type FederationPublicFetch,
  type FederationPublicFetchResult,
} from '../src/federation-public-fetch.js';

const pair = generateKeyPairSync('ed25519');
const actorUuid = '11111111-2222-4333-8444-555555555555';
const instanceId = '33333333-2222-4333-8444-555555555555';
const canonicalOrigin = 'https://alice.example.org';
const actorId = `${canonicalOrigin}/federation/actors/${actorUuid}`;
const expected: FederationActorExpectation = {
  actorId,
  canonicalOrigin,
  instanceId,
  handle: 'alice',
  inbox: `${actorId}/inbox`,
};
const fixtureOrigins: [string, string] = [
  'http://127.0.0.1:57001',
  'http://127.0.0.1:57002',
];
const fixturePolicy: FederationDiscoveryPolicy = {
  localPeerOrigins: fixtureOrigins,
};

function actorBytes(origin = canonicalOrigin): Buffer {
  const review = ValidatedActorCardReview.parse(
    Buffer.from(
      JSON.stringify({
        actor_card_version: 1,
        handle: 'alice',
        display_name: 'Alice chosen name',
        biography: 'Chosen plain text',
        avatar: null,
      }),
    ),
  );
  return Buffer.from(
    JSON.stringify(
      createFederationActorDocument(
        {
          canonicalOrigin: origin,
          actorUuid,
          instanceId,
          review,
          publicKey: pair.publicKey,
        },
        origin.startsWith('http:') ? fixturePolicy : {},
      ),
    ),
  );
}

/** A fetch double that records what was asked and answers per URL. */
function fetchDouble(
  answers: Record<string, { url?: string; body: Buffer; mediaType?: string }>,
): FederationPublicFetch & {
  calls: { url: string; accept: readonly string[] }[];
} {
  const calls: { url: string; accept: readonly string[] }[] = [];
  return {
    calls,
    get(url, accept): Promise<FederationPublicFetchResult> {
      calls.push({ url, accept });
      const answer = answers[url];
      if (answer === undefined)
        return Promise.reject(new FederationPublicFetchError('status_refused'));
      return Promise.resolve({
        url: answer.url ?? url,
        requestedUrl: url,
        redirects:
          answer.url === undefined || answer.url === url ? [] : [answer.url],
        addresses: ['93.184.216.34'],
        status: 200,
        mediaType: answer.mediaType ?? 'application/activity+json',
        body: answer.body,
        sha256: createHash('sha256').update(answer.body).digest('hex'),
      });
    },
  };
}

void test('actor documents are fetched at the actor id with the activity media types and parsed strictly', async () => {
  const bytes = actorBytes();
  const fetcher = fetchDouble({ [actorId]: { body: bytes } });
  const fetched = await fetchFederationActorDocument(fetcher, expected);
  assert.deepEqual(fetcher.calls, [
    {
      url: actorId,
      accept: ['application/activity+json', 'application/ld+json'],
    },
  ]);
  assert.equal(fetched.actor.actorId, actorId);
  assert.equal(fetched.actor.keyId, `${actorId}#main-key`);
  assert.equal(
    fetched.discoverySha256,
    createHash('sha256').update(bytes).digest('hex'),
  );
  assert.equal(fetched.bytes, bytes);
});

void test('an actor document served after a redirect, or an altered one, is refused', async () => {
  const drifted = fetchDouble({
    [actorId]: { url: `${canonicalOrigin}/elsewhere`, body: actorBytes() },
  });
  await assert.rejects(
    fetchFederationActorDocument(drifted, expected),
    FederationDiscoveryError,
  );
  const altered = JSON.parse(actorBytes().toString()) as Record<
    string,
    unknown
  >;
  altered.inbox = `${canonicalOrigin}/federation/actors/${actorUuid}/other-inbox`;
  const tampered = fetchDouble({
    [actorId]: { body: Buffer.from(JSON.stringify(altered)) },
  });
  await assert.rejects(
    fetchFederationActorDocument(tampered, expected),
    FederationDiscoveryError,
  );
  const refusedTransport = fetchDouble({});
  await assert.rejects(
    fetchFederationActorDocument(refusedTransport, expected),
    FederationPublicFetchError,
  );
});

void test('WebFinger is resolved at the expected origin with the acct subject and never admits anything else', async () => {
  const subject = 'acct:alice@alice.example.org';
  const url = `${canonicalOrigin}/.well-known/webfinger?resource=${encodeURIComponent(subject)}`;
  const canonical = createFederationWebFingerDocument(expected);
  const fetcher = fetchDouble({
    [url]: {
      body: Buffer.from(JSON.stringify(canonical)),
      mediaType: 'application/jrd+json',
    },
  });
  const resolved = await fetchFederationWebFingerDocument(fetcher, expected);
  assert.equal(resolved.subject, subject);
  assert.equal(resolved.links[0].href, actorId);
  assert.deepEqual(fetcher.calls[0]?.accept, [
    'application/jrd+json',
    'application/json',
  ]);
  const foreign = fetchDouble({
    [url]: {
      body: Buffer.from(
        JSON.stringify({
          ...canonical,
          links: [
            {
              ...canonical.links[0],
              href: 'https://evil.example.org/federation/actors/' + actorUuid,
            },
          ],
        }),
      ),
      mediaType: 'application/jrd+json',
    },
  });
  await assert.rejects(
    fetchFederationWebFingerDocument(foreign, expected),
    FederationDiscoveryError,
  );
});

void test('the fixture policy maps onto the loopback allowance and nothing else', async () => {
  const fetcher = createFederationDiscoveryFetch(fixturePolicy, {
    lookup: () =>
      Promise.reject(new Error('dns must not be used for fixtures')),
    connect: ({ url, address }) => {
      assert.equal(address, '127.0.0.1');
      assert.equal(url.origin, fixtureOrigins[0]);
      return Promise.resolve({
        status: 200,
        headers: { 'content-type': 'application/activity+json' },
        body: actorBytes(fixtureOrigins[0]),
      });
    },
  });
  const fixtureActor = `${fixtureOrigins[0]}/federation/actors/${actorUuid}`;
  const fetched = await fetchFederationActorDocument(
    fetcher,
    {
      ...expected,
      actorId: fixtureActor,
      canonicalOrigin: fixtureOrigins[0],
      inbox: `${fixtureActor}/inbox`,
    },
    fixturePolicy,
  );
  assert.equal(fetched.actor.actorId, fixtureActor);
  // Without the policy the same loopback origin is not an admissible target.
  const plain = createFederationDiscoveryFetch(
    {},
    { lookup: () => Promise.resolve(['127.0.0.1']) },
  );
  await assert.rejects(
    plain.get(fixtureActor, ['application/activity+json']),
    (error: unknown) =>
      error instanceof FederationPublicFetchError &&
      error.code === 'scheme_refused',
  );
});

void test('remote objects must be served at their URI, attributed to the referencing actor on the same origin, and be a Note or Tombstone', async () => {
  const remoteActor =
    'https://bob.example.org/federation/actors/aaaaaaaa-2222-4333-8444-555555555555';
  const objectUri =
    'https://bob.example.org/federation/objects/bbbbbbbb-2222-4333-8444-555555555555';
  const note = {
    id: objectUri,
    type: 'Note',
    attributedTo: remoteActor,
    content: 'hello',
  };
  const fetcher = fetchDouble({
    [objectUri]: { body: Buffer.from(JSON.stringify(note)) },
  });
  const fetched = await fetchRemoteFederationObject(fetcher, objectUri, {
    remoteActor,
  });
  assert.equal(fetched.type, 'Note');
  assert.equal(fetched.object.content, 'hello');
  assert.equal(
    fetched.sha256,
    createHash('sha256').update(fetched.bytes).digest('hex'),
  );
  assert.deepEqual(fetcher.calls[0]?.accept, [
    'application/activity+json',
    'application/ld+json',
  ]);

  const refusals: [string, string, Buffer][] = [
    ['drifted redirect', objectUri, Buffer.from(JSON.stringify(note))],
    [
      'other attribution',
      objectUri,
      Buffer.from(
        JSON.stringify({
          ...note,
          attributedTo:
            'https://bob.example.org/federation/actors/cccccccc-2222-4333-8444-555555555555',
        }),
      ),
    ],
    [
      'other id',
      objectUri,
      Buffer.from(JSON.stringify({ ...note, id: objectUri + '0' })),
    ],
    [
      'wrong type',
      objectUri,
      Buffer.from(JSON.stringify({ ...note, type: 'Person' })),
    ],
    ['array body', objectUri, Buffer.from('[]')],
    ['empty body', objectUri, Buffer.alloc(0)],
    [
      'oversize body',
      objectUri,
      Buffer.from(
        JSON.stringify({
          ...note,
          content: 'x'.repeat(maximumRemoteFederationObjectBytes),
        }),
      ),
    ],
  ];
  for (const [label, url, body] of refusals) {
    const double = fetchDouble({
      [url]:
        label === 'drifted redirect' ? { url: `${url}/moved`, body } : { body },
    });
    await assert.rejects(
      fetchRemoteFederationObject(double, url, { remoteActor }),
      FederationSignatureError,
      label,
    );
  }
  // Identity mismatches never reach the transport.
  const untouched = fetchDouble({});
  for (const [uri, actor] of [
    [
      'https://bob.example.org/federation/objects/bbbbbbbb-2222-4333-8444-555555555555',
      'https://carol.example.org/federation/actors/aaaaaaaa-2222-4333-8444-555555555555',
    ],
    [
      'http://bob.example.org/federation/objects/bbbbbbbb-2222-4333-8444-555555555555',
      'http://bob.example.org/federation/actors/aaaaaaaa-2222-4333-8444-555555555555',
    ],
    ['https://bob.example.org/federation/objects/not-a-uuid', remoteActor],
    [
      'https://bob.example.org/federation/objects/bbbbbbbb-2222-4333-8444-555555555555?x=1',
      remoteActor,
    ],
    [
      'https://bob.example.org/federation/actors/bbbbbbbb-2222-4333-8444-555555555555',
      remoteActor,
    ],
  ])
    await assert.rejects(
      fetchRemoteFederationObject(untouched, uri ?? '', {
        remoteActor: actor ?? '',
      }),
      FederationSignatureError,
      uri,
    );
  assert.equal(untouched.calls.length, 0);
  // Fixture objects are admitted only through the synthetic policy.
  const fixtureObject = `${fixtureOrigins[1]}/federation/objects/bbbbbbbb-2222-4333-8444-555555555555`;
  const fixtureActor = `${fixtureOrigins[1]}/federation/actors/aaaaaaaa-2222-4333-8444-555555555555`;
  const fixtureNote = Buffer.from(
    JSON.stringify({
      id: fixtureObject,
      type: 'Tombstone',
      attributedTo: fixtureActor,
    }),
  );
  await assert.rejects(
    fetchRemoteFederationObject(
      fetchDouble({ [fixtureObject]: { body: fixtureNote } }),
      fixtureObject,
      { remoteActor: fixtureActor },
    ),
    FederationSignatureError,
  );
  const admitted = await fetchRemoteFederationObject(
    fetchDouble({ [fixtureObject]: { body: fixtureNote } }),
    fixtureObject,
    {
      remoteActor: fixtureActor,
      syntheticPolicy: { origins: fixtureOrigins },
    },
  );
  assert.equal(admitted.type, 'Tombstone');
});
