import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import {
  buildFederationComment,
  buildFederationCommentDelete,
  buildFederationFlag,
  buildFederationLike,
  buildFederationUndoLike,
  FederationInteractionError,
  maximumFederationInteractionBytes,
  parseFederationInteractionActivity,
} from '../src/federation-content-activities.js';
import {
  federationContentEffects,
  isFederationContentReceipt,
  parseFederationActivity,
} from '../src/federation-activities.js';
import {
  canonicalAttestationJson,
  passportAttestationKeyId,
  passportAttestationPayload,
  verifyPassportAttestation,
} from '../src/federation-issuer-attestation.js';

const local = 'http://127.0.0.1:57001',
  remote = 'http://127.0.0.1:57002';
const origins = [local, remote];
const actor = `${local}/federation/actors/11111111-1111-4111-8111-111111111111`;
const author = `${remote}/federation/actors/22222222-2222-4222-8222-222222222222`;
const objectUri = `${remote}/federation/objects/33333333-3333-4333-8333-333333333333`;
const requestId = '0199a172-0000-7000-8000-000000000401';
const likeRequest = '0199a172-0000-7000-8000-000000000400';
const context = {
  verifiedActor: actor,
  recipientActor: author,
  localPeerOrigins: origins,
};
const base = {
  actor,
  canonicalOrigin: local,
  requestId,
  recipientActor: author,
  objectUri,
};
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2));
const parse = (value: unknown, override = {}) =>
  parseFederationInteractionActivity(bytes(value), {
    ...context,
    ...override,
  });
const rejected = (value: unknown, override = {}) =>
  assert.throws(
    () => parse(value, override),
    (error) =>
      error instanceof FederationInteractionError &&
      !error.message.includes('PRIVATE'),
  );
const like = () => buildFederationLike(base);
const undo = () =>
  buildFederationUndoLike({ ...base, likeRequestId: likeRequest });
const comment = () => buildFederationComment({ ...base, content: 'Nice lift' });
const commentDelete = () =>
  buildFederationCommentDelete({
    ...base,
    commentUri: `${local}/federation/comments/${likeRequest}`,
  });
const flag = () =>
  buildFederationFlag({
    ...base,
    reportedUri: objectUri,
    content: '',
    reason: 'spam',
  });
const actorDelete = () => ({
  '@context': like()['@context'],
  id: `${local}/federation/activities/${requestId}`,
  type: 'Delete',
  actor,
  object: actor,
  to: ['https://www.w3.org/ns/activitystreams#Public'],
});

void test('every interaction kind parses with exact bytes, kind, digest and target object', () => {
  const cases = [
    [like(), 'like', objectUri],
    [undo(), 'undo_like', objectUri],
    [comment(), 'comment', objectUri],
    [commentDelete(), 'delete_comment', objectUri],
    [flag(), 'flag', objectUri],
    [actorDelete(), 'actor_delete', null],
  ] as const;
  for (const [value, kind, object] of cases) {
    const body = bytes(value);
    const command = parseFederationInteractionActivity(body, context);
    assert.equal(command.kind, kind);
    assert.equal(command.objectUri, object);
    assert.equal(command.bodyText, body.toString());
    assert.equal(
      command.sha256,
      createHash('sha256').update(body).digest('hex'),
    );
    assert.equal(command.recipientActor, author);
    assert(Object.isFrozen(command.activity));
    const dispatched = parseFederationActivity(body, context);
    assert.equal(dispatched.kind, 'interaction');
    assert.equal(dispatched.command.sha256, command.sha256);
  }
  const reportedComment = buildFederationFlag({
    ...base,
    reportedUri: `${remote}/federation/comments/${requestId}`,
    content: 'Abusive reply',
    reason: 'harassment',
  });
  assert.equal(parse(reportedComment).objectUri, null);
});

void test('builders are deterministic and derive instants from the request UUIDv7', () => {
  assert.equal(
    JSON.stringify(comment(), null, 2),
    JSON.stringify(comment(), null, 2),
  );
  assert.equal(comment().object.published, '2025-10-01T20:23:46Z');
  assert.equal(commentDelete().object.deleted, '2025-10-01T20:23:46Z');
  assert.deepEqual(
    undo().object,
    buildFederationLike({ ...base, requestId: likeRequest }),
  );
  assert.throws(() =>
    buildFederationUndoLike({ ...base, likeRequestId: requestId }),
  );
});

void test('each interaction rejects missing and extra keys at every level', () => {
  for (const value of [
    like(),
    undo(),
    comment(),
    commentDelete(),
    actorDelete(),
  ]) {
    for (const key of Object.keys(value)) {
      const copy: Record<string, unknown> = { ...value };
      Reflect.deleteProperty(copy, key);
      rejected(copy);
    }
    rejected({ ...value, cc: [`${actor}/followers`] });
    rejected({ ...value, private_note: 'PRIVATE' });
  }
  for (const key of Object.keys(flag())) {
    const copy: Record<string, unknown> = { ...flag() };
    Reflect.deleteProperty(copy, key);
    rejected(copy);
  }
  rejected({ ...flag(), extra: 'PRIVATE' });
  for (const nested of [comment(), commentDelete()]) {
    for (const key of Object.keys(nested.object)) {
      const object: Record<string, unknown> = { ...nested.object };
      Reflect.deleteProperty(object, key);
      rejected({ ...nested, object });
    }
    rejected({ ...nested, object: { ...nested.object, url: 'PRIVATE' } });
  }
  rejected({ ...undo(), object: { ...like(), extra: 1 } });
  rejected({
    ...comment(),
    object: { ...comment().object, 'saker:comment': { schema_version: 2 } },
  });
  rejected({
    ...comment(),
    object: {
      ...comment().object,
      'saker:comment': { schema_version: 1, private: 'PRIVATE' },
    },
  });
  rejected({
    ...flag(),
    'saker:report': { schema_version: 1, reason: 'bored' },
  });
  rejected({
    ...flag(),
    'saker:report': { schema_version: 1, reason: 'spam', extra: 1 },
  });
});

void test('signer, recipient, target origin and addressed audience cannot be substituted', () => {
  rejected(like(), { verifiedActor: author, recipientActor: actor });
  rejected(like(), { recipientActor: actor });
  rejected({ ...like(), actor: author });
  rejected({
    ...like(),
    to: [`${remote}/federation/actors/44444444-4444-4444-8444-444444444444`],
  });
  rejected({ ...like(), to: [author, author] });
  rejected({ ...like(), to: ['https://www.w3.org/ns/activitystreams#Public'] });
  rejected({ ...like(), object: objectUri.replace(remote, local) });
  rejected({ ...like(), object: `${remote}/federation/comments/${requestId}` });
  rejected({ ...like(), id: `${remote}/federation/activities/${requestId}` });
  rejected({ ...like(), '@context': 'https://www.w3.org/ns/activitystreams' });
  rejected({ ...undo(), object: { ...like(), actor: author } });
  rejected({ ...undo(), object: { ...like(), id: undo().id } });
  rejected({ ...undo(), object: objectUri });
  rejected({
    ...comment(),
    object: { ...comment().object, attributedTo: author },
  });
  rejected({
    ...comment(),
    object: {
      ...comment().object,
      id: `${remote}/federation/comments/${requestId}`,
    },
  });
  rejected({
    ...comment(),
    object: { ...comment().object, to: [`${actor}/followers`] },
  });
  rejected({
    ...comment(),
    object: {
      ...comment().object,
      inReplyTo: objectUri.replace(remote, local),
    },
  });
  rejected({
    ...commentDelete(),
    object: {
      ...commentDelete().object,
      id: `${remote}/federation/comments/${requestId}`,
    },
  });
  rejected({ ...actorDelete(), object: author });
  rejected({ ...actorDelete(), to: [author] });
  rejected({ ...flag(), object: objectUri });
  rejected({ ...flag(), object: [objectUri, objectUri] });
  rejected({ ...flag(), to: [actor] });
  rejected(like(), { localPeerOrigins: [] });
  rejected(like(), { localPeerOrigins: [local, 'http://127.0.0.1:56000'] });
});

void test('plain text bounds: comments 1..2000, reports 0..1000, no control characters', () => {
  assert.doesNotThrow(() =>
    parse(buildFederationComment({ ...base, content: 'x'.repeat(2000) })),
  );
  for (const content of [
    '',
    '   ',
    'x'.repeat(2001),
    'bad\u0000text',
    'bad\u007f',
  ])
    rejected(buildFederationComment({ ...base, content }));
  assert.doesNotThrow(() =>
    parse({ ...flag(), content: 'line one\nline two' }),
  );
  rejected({ ...flag(), content: 'x'.repeat(1001) });
  rejected({ ...flag(), content: 5 });
  for (const published of ['2025-10-04T09:56:47+00:00', 'yesterday'])
    rejected({ ...comment(), object: { ...comment().object, published } });
});

void test('size cap, duplicate keys, BOM and malformed UTF-8 fail before effects', () => {
  const text = JSON.stringify(comment());
  const padded =
    text +
    ' '.repeat(maximumFederationInteractionBytes - Buffer.byteLength(text));
  assert.doesNotThrow(() =>
    parseFederationInteractionActivity(Buffer.from(padded), context),
  );
  for (const body of [
    Buffer.from(padded + ' '),
    Buffer.alloc(0),
    Buffer.from([0xc0, 0x80]),
    Buffer.concat([Buffer.from([239, 187, 191]), Buffer.from(text)]),
    Buffer.from(
      text.replace('"type":"Create"', '"type":"Like","type":"Create"'),
    ),
  ])
    assert.throws(
      () => parseFederationInteractionActivity(body, context),
      FederationInteractionError,
    );
});

void test('dispatcher keeps relationship, publication and interaction profiles separate', () => {
  const follow = {
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: `${local}/federation/activities/${requestId}`,
    type: 'Follow',
    actor,
    object: author,
    to: [author],
  };
  assert.equal(
    parseFederationActivity(bytes(follow), context).kind,
    'relationship',
  );
  // The relationship envelope is never widened to the content context.
  assert.throws(() =>
    parseFederationActivity(
      bytes({ ...follow, '@context': like()['@context'] }),
      context,
    ),
  );
  for (const value of [
    { ...like(), type: 'Announce' },
    { ...like(), '@context': 7 },
    [],
    'Like',
  ])
    assert.throws(() => parseFederationActivity(bytes(value), context));
  assert.throws(() =>
    parseFederationActivity(Buffer.alloc(256 * 1024 + 1, 32), context),
  );
});

void test('content receipts admit only the truthful effect for this exact activity', () => {
  const parsed = parseFederationActivity(bytes(like()), context);
  const receipt = {
    federation_version: 1,
    actor_id: '22222222-2222-4222-8222-222222222222',
    activity_id: like().id,
    body_sha256: parsed.command.sha256,
    kind: 'content',
    effect: 'liked',
  };
  assert.deepEqual(federationContentEffects(parsed), ['liked', 'none']);
  assert.ok(isFederationContentReceipt(receipt, parsed, receipt.actor_id));
  assert.ok(
    isFederationContentReceipt(
      { ...receipt, effect: 'none' },
      parsed,
      receipt.actor_id,
    ),
  );
  for (const delta of [
    { effect: 'deleted' },
    { effect: 'erased' },
    { kind: 'relationship' },
    { federation_version: 2 },
    { actor_id: '44444444-4444-4444-8444-444444444444' },
    { body_sha256: 'a'.repeat(64) },
    { activity_id: undo().id + 'x' },
    { extra: 'PRIVATE' },
  ])
    assert.ok(
      !isFederationContentReceipt(
        { ...receipt, ...delta },
        parsed,
        receipt.actor_id,
      ),
    );
  assert.deepEqual(
    federationContentEffects(
      parseFederationActivity(bytes(actorDelete()), context),
    ),
    ['actor_deleted', 'none'],
  );
});

void test('passport attestation verifies only an enabled pinned issuer over sorted canonical JSON', () => {
  const issuerKeys = generateKeyPairSync('ed25519');
  const issuerUri = 'https://issuer.example.test/races';
  const event = {
    name: 'City 10K',
    issuer: issuerUri,
    event_id: `${issuerUri}/events/city-10k`,
    date: '2026-10-25',
  };
  const result = { value: 2580, metric: 'time_s' };
  assert.equal(
    canonicalAttestationJson({ actor, event, result }),
    JSON.stringify({
      actor,
      event: {
        date: '2026-10-25',
        event_id: `${issuerUri}/events/city-10k`,
        issuer: issuerUri,
        name: 'City 10K',
      },
      result: { metric: 'time_s', value: 2580 },
    }),
  );
  const signature = sign(
    null,
    passportAttestationPayload(actor, event, result),
    issuerKeys.privateKey,
  ).toString('base64url');
  const projection = {
    schema_version: 1,
    kind: 'passport_result',
    metrics_version: 1,
    evidence_class: 'issuer_verified',
    event,
    result,
    issuer_attestation: { key_id: `${issuerUri}#key-1`, signature },
  };
  const issuer = {
    issuerUri,
    keyId: `${issuerUri}#key-1`,
    publicKey: issuerKeys.publicKey,
    enabled: true,
  };
  assert.equal(passportAttestationKeyId(projection), `${issuerUri}#key-1`);
  assert.ok(verifyPassportAttestation({ actor, projection }, issuer));
  // Wrong actor, disabled/foreign issuer, forged or altered payload all fail.
  assert.ok(!verifyPassportAttestation({ actor: author, projection }, issuer));
  assert.ok(
    !verifyPassportAttestation(
      { actor, projection },
      { ...issuer, enabled: false },
    ),
  );
  assert.ok(
    !verifyPassportAttestation(
      { actor, projection },
      { ...issuer, publicKey: generateKeyPairSync('ed25519').publicKey },
    ),
  );
  assert.ok(
    !verifyPassportAttestation(
      { actor, projection },
      { ...issuer, issuerUri: 'https://evil.example.test/races' },
    ),
  );
  assert.ok(
    !verifyPassportAttestation(
      {
        actor,
        projection: { ...projection, result: { ...result, value: 2000 } },
      },
      issuer,
    ),
  );
  assert.ok(
    !verifyPassportAttestation(
      {
        actor,
        projection: {
          ...projection,
          issuer_attestation: {
            key_id: `${issuerUri}#key-1`,
            signature: 'A'.repeat(86),
          },
        },
      },
      issuer,
    ),
  );
  assert.ok(
    !verifyPassportAttestation(
      { actor, projection: { ...projection, issuer_attestation: null } },
      issuer,
    ),
  );
  assert.equal(
    passportAttestationKeyId({ ...projection, issuer_attestation: null }),
    undefined,
  );
});
