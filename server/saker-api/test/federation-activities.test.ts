import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  federationContext,
  FederationActivityError,
  maximumRelationshipActivityBytes,
  parseFederationRelationshipActivity,
  reduceFederationRelationship,
  type FederationFollow,
  type FederationRelationshipState,
  type RelationshipValidationContext,
} from '../src/federation-activities.js';
const a = 'https://a.example/actors/alice';
const b = 'https://b.example/actors/bob';
const c = 'https://c.example/actors/charlie';
const original = (): FederationFollow => ({
  '@context': federationContext,
  id: 'https://a.example/activities/follow-1',
  type: 'Follow',
  actor: a,
  object: b,
  to: [b],
});
function decision(type: 'Accept' | 'Reject' | 'Undo', id = type.toLowerCase()) {
  const undo = type === 'Undo';
  return {
    '@context': federationContext,
    id: `${undo ? 'https://a.example' : 'https://b.example'}/activities/${id}`,
    type,
    actor: undo ? a : b,
    object: original(),
    to: [undo ? b : a],
  };
}
function parse(
  value: unknown,
  context: RelationshipValidationContext = {
    verifiedActor: a,
    recipientActor: b,
  },
) {
  return parseFederationRelationshipActivity(
    Buffer.from(JSON.stringify(value)),
    context,
  );
}
const control = (type: 'Accept' | 'Reject' | 'Undo', id?: string) =>
  parse(decision(type, id), {
    verifiedActor: type === 'Undo' ? a : b,
    recipientActor: type === 'Undo' ? b : a,
  });
const denied = (job: () => unknown, code = 'invalid_relationship_activity') =>
  assert.throws(
    job,
    (error) => error instanceof FederationActivityError && error.code === code,
  );
void test('validated commands detach and freeze exact allowlisted relationship fields and original bytes digest', () => {
  const value = original(),
    bytes = Buffer.from(JSON.stringify(value, null, 2));
  const result = parseFederationRelationshipActivity(bytes, {
    verifiedActor: a,
    recipientActor: b,
  });
  assert.deepEqual(result.activity, value);
  assert.equal(result.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(result.recipientActor, b);
  assert(Object.isFrozen(result));
  assert(Object.isFrozen(result.activity));
  assert(Object.isFrozen(result.activity.to));
  Reflect.set(value.to, '0', a);
  assert.equal(result.activity.to[0], b);
  const accepted = control('Accept');
  assert(Object.isFrozen(accepted.activity.object));
});
void test('Follow, explicit Accept and original-actor Undo produce pending, accepted and retained revoked transitions', () => {
  const pending = reduceFederationRelationship(null, parse(original()));
  assert.equal(pending.state.status, 'pending');
  assert.equal(pending.effect, 'request');
  const accepted = reduceFederationRelationship(
    pending.state,
    control('Accept'),
  );
  assert.equal(accepted.state.status, 'accepted');
  assert.equal(accepted.effect, 'accept');
  const revoked = reduceFederationRelationship(accepted.state, control('Undo'));
  assert.equal(revoked.state.status, 'revoked');
  assert.equal(revoked.effect, 'revoke');
  assert.deepEqual(revoked.receipt, {
    recipientActor: b,
    actor: a,
    activityId: 'https://a.example/activities/undo',
    sha256: control('Undo').sha256,
  });
  assert(Object.isFrozen(revoked));
  assert(Object.isFrozen(revoked.state));
  assert(Object.isFrozen(revoked.receipt));
});
void test('Reject is terminal for this original operation; repeated and stale decisions have no effects', () => {
  const pending = reduceFederationRelationship(null, parse(original())).state;
  const rejected = reduceFederationRelationship(pending, control('Reject'));
  assert.equal(rejected.state.status, 'rejected');
  assert.equal(rejected.effect, 'reject');
  for (const command of [
    control('Reject'),
    control('Accept'),
    parse(original()),
  ]) {
    const next = reduceFederationRelationship(rejected.state, command);
    assert.equal(next.state.status, 'rejected');
    assert.equal(next.effect, 'none');
  }
});
void test('revoked tombstones prevent resurrection by delayed Follow or Accept, including Undo before Follow', () => {
  for (const before of [
    null,
    reduceFederationRelationship(null, parse(original())).state,
  ]) {
    const revoked = reduceFederationRelationship(before, control('Undo'));
    assert.equal(revoked.state.status, 'revoked');
    for (const command of [
      parse(original()),
      control('Accept'),
      control('Reject'),
      control('Undo'),
    ]) {
      const next = reduceFederationRelationship(revoked.state, command);
      assert.equal(next.state.status, 'revoked');
      assert.equal(next.effect, 'none');
    }
  }
});
void test('repeated pending Follow and accepted Accept are effect-idempotent without reissuing notifications', () => {
  const first = reduceFederationRelationship(null, parse(original()));
  assert.equal(
    reduceFederationRelationship(first.state, parse(original())).effect,
    'none',
  );
  const accepted = reduceFederationRelationship(first.state, control('Accept'));
  assert.equal(
    reduceFederationRelationship(accepted.state, control('Accept')).effect,
    'none',
  );
  assert.equal(
    reduceFederationRelationship(accepted.state, control('Reject')).state
      .status,
    'accepted',
  );
});
void test('unsolicited Accept/Reject cannot create a relationship and changed original references conflict', () => {
  for (const type of ['Accept', 'Reject'] as const)
    denied(
      () => reduceFederationRelationship(null, control(type)),
      'relationship_conflict',
    );
  const before = reduceFederationRelationship(null, parse(original())).state;
  for (const patch of [
    { id: 'https://a.example/activities/follow-2' },
    { actor: c },
    { object: c },
    { to: [a] },
  ]) {
    const state = {
      ...before,
      follow: { ...before.follow, ...patch },
    } as FederationRelationshipState;
    denied(
      () => reduceFederationRelationship(state, control('Undo')),
      'relationship_conflict',
    );
  }
  const next = parse({
    ...original(),
    id: 'https://a.example/activities/new-follow',
  });
  denied(
    () => reduceFederationRelationship(before, next),
    'relationship_conflict',
  );
  assert.equal(reduceFederationRelationship(null, next).effect, 'request');
});
void test('body actor must equal transport-verified actor, and every envelope has exactly its intended recipient', () => {
  for (const context of [
    { verifiedActor: c, recipientActor: b },
    { verifiedActor: a, recipientActor: c },
  ])
    denied(() => parse(original(), context));
  for (const to of [[], [a], [b, c], b, null])
    denied(() => parse({ ...original(), to }));
});
void test('third-party decisions and Undo by a target cannot change the original relationship', () => {
  for (const type of ['Accept', 'Reject', 'Undo'] as const) {
    denied(() =>
      parse(
        {
          ...decision(type),
          actor: c,
          id: 'https://c.example/activities/forged',
        },
        { verifiedActor: c, recipientActor: type === 'Undo' ? b : a },
      ),
    );
  }
  denied(() =>
    parse(
      {
        ...decision('Undo'),
        actor: b,
        id: 'https://b.example/activities/undo',
      },
      { verifiedActor: b, recipientActor: b },
    ),
  );
  denied(() =>
    parse(
      {
        ...decision('Accept'),
        actor: a,
        id: 'https://a.example/activities/accept',
      },
      { verifiedActor: a, recipientActor: a },
    ),
  );
});
void test('fixed context, exact type, complete embedded original and unknown/private fields fail closed', () => {
  const bad: unknown[] = [
    null,
    [],
    1,
    'Follow',
    {},
    ...[
      null,
      [],
      {},
      [federationContext],
      'https://attacker.example/context',
    ].map((context) => ({ ...original(), '@context': context })),
    ...['Create', 'follow', 'Announce', ['Follow'], null].map((type) => ({
      ...original(),
      type,
    })),
    ...[
      'email',
      'weight',
      'private_history',
      'bto',
      'bcc',
      'cc',
      'published',
      'signature',
      '__proto__',
    ].map((key) => ({ ...original(), [key]: 'PRIVATE' })),
    { ...original(), object: { id: b } },
    { ...original(), object: a },
  ];
  for (const value of bad) denied(() => parse(value));
  for (const object of [
    original().id,
    { ...original(), private_notes: 'PRIVATE' },
    { ...original(), type: 'Like' },
    { ...original(), to: [a] },
  ]) {
    denied(() =>
      parse(
        { ...decision('Accept'), object },
        { verifiedActor: b, recipientActor: a },
      ),
    );
  }
});
void test('activity IDs are canonical actor-origin-qualified identities and cannot alias actors or original operations', () => {
  const urls = [
    '',
    'alice',
    'urn:uuid:123',
    'http://a.example/activities/1',
    'https://u:p@a.example/activities/1',
    'https://a.example/activities/1#x',
    'https://a.example/activities/1?q=x',
    'https://A.example/activities/1',
    'https://a.example:443/activities/1',
    'https://a.example./activities/1',
    'https://a.example/../activities/1',
    'https://a.example/',
    'https://a.example/activities/\n1',
    'https://b.example/activities/1',
    a,
    b,
  ];
  for (const id of urls) denied(() => parse({ ...original(), id }));
  denied(() => parse({ ...decision('Undo'), id: original().id }));
});
void test('HTTP loopback requires an explicit bounded exact-origin test allowance', () => {
  const actor = 'http://127.0.0.1:58001/actors/a',
    target = 'http://127.0.0.1:58002/actors/b';
  const value = {
    ...original(),
    actor,
    object: target,
    to: [target],
    id: 'http://127.0.0.1:58001/activities/1',
  };
  const context = { verifiedActor: actor, recipientActor: target };
  denied(() => parse(value, context));
  const localPeerOrigins = ['http://127.0.0.1:58001', 'http://127.0.0.1:58002'];
  assert.equal(
    parse(value, { ...context, localPeerOrigins }).activity.actor,
    actor,
  );
  for (const allow of [
    ['http://localhost:58001'],
    ['http://127.0.0.1:58001/'],
    [...localPeerOrigins, 'http://127.0.0.1:58003'],
    ['http://127.0.0.1:58001', 'http://127.0.0.1:58001'],
  ])
    denied(() => parse(value, { ...context, localPeerOrigins: allow }));
});
void test('malformed UTF-8, duplicate keys, BOM, deeply nested bodies and size overflow never become commands', () => {
  const raw = JSON.stringify(original());
  const bad = [
    Buffer.alloc(0),
    Buffer.from([255]),
    Buffer.from('\ufeff' + raw),
    Buffer.alloc(maximumRelationshipActivityBytes + 1, 32),
    Buffer.from(
      raw.replace('"type":"Follow"', '"type":"Reject","type":"Follow"'),
    ),
    Buffer.from(
      raw.replace(
        '"object":"' + b + '"',
        '"object":"PRIVATE","object":"' + b + '"',
      ),
    ),
    Buffer.from(
      raw.replace(
        '"object":"' + b + '"',
        '"object":' + '['.repeat(40) + '0' + ']'.repeat(40),
      ),
    ),
    Buffer.from('{"type":'),
  ];
  for (const bytes of bad)
    denied(() =>
      parseFederationRelationshipActivity(bytes, {
        verifiedActor: a,
        recipientActor: b,
      }),
    );
});
void test('a forged or cloned command cannot bypass the parser; whitespace changes retain a distinct receipt digest', () => {
  const command = parse(original());
  denied(() => reduceFederationRelationship(null, { ...command }));
  denied(() =>
    reduceFederationRelationship(null, {
      activity: original(),
      sha256: 'a'.repeat(64),
      recipientActor: b,
    }),
  );
  const spaced = parseFederationRelationshipActivity(
    Buffer.from(JSON.stringify(original(), null, 2)),
    { verifiedActor: a, recipientActor: b },
  );
  assert.notEqual(command.sha256, spaced.sha256);
  assert.deepEqual(command.activity, spaced.activity);
});
