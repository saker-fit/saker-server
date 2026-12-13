import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  buildFederationPublicationActivity,
  buildFederationPublicationWithdrawal,
  canonicalFederationInstant,
  federationPublicAudience,
  maximumFederationPublicationBytes,
  parseFederationPublicationActivity,
  uuidV7Milliseconds,
  validateFederationPublicationAuthorization,
  FederationPublicationError,
  type FederationPublicationAuthorization,
  type ValidatedFederationPublicationCommand,
} from '../src/federation-publication-activities.js';
import { parseWorkoutPublicationReview } from '../src/publication-review.js';

const a = 'https://a.example.test',
  b = 'https://b.example.test';
const actor = `${a}/federation/actors/11111111-1111-4111-8111-111111111111`;
const recipient = `${b}/federation/actors/22222222-2222-4222-8222-222222222222`;
const instance = '33333333-3333-4333-8333-333333333333';
const postId = '44444444-4444-4444-8444-444444444444';
const objectId = `${a}/federation/objects/${postId}`;
const requestId = '0199a172-0000-7000-8000-000000000401';
const activityId = `${a}/federation/activities/${requestId}`;
const followers = `${actor}/followers`;
const context = {
  verifiedActor: actor,
  recipientActor: recipient,
  expectedInstanceId: instance,
};
const projection = (): Record<string, unknown> => ({
  schema_version: 1,
  kind: 'workout_summary',
  metrics_version: 'external-load-volume-v1',
  evidence_class: 'self_claimed',
  title: 'Chosen strength',
  local_date: '2026-10-28',
  sport: 'strength',
  duration_seconds: 1800,
  working_set_count: 8,
  external_load_volume_kg: 640,
});
const catalog = (key: string) => ({
  kind: 'catalog',
  namespace: 'https://catalog.example.test/catalog/exercises',
  key,
});
const projections: Record<string, () => Record<string, unknown>> = {
  workout_summary: projection,
  activity_summary: () => ({
    schema_version: 1,
    kind: 'activity_summary',
    metrics_version: 'activity-elapsed-distance-v1',
    evidence_class: 'self_claimed',
    local_date: '2026-10-28',
    sport: 'running',
    duration_seconds: 1500,
    distance_meters: 5000,
  }),
  routine_template: () => ({
    schema_version: 1,
    kind: 'routine_template',
    template_version: 1,
    title: 'Push day',
    exercises: [
      {
        definition: catalog('barbell-bench-press@1'),
        sets: [{ target_reps: 5, target_weight_kg: 80 }],
      },
      {
        definition: {
          kind: 'authored',
          reference: '55555555-5555-4555-8555-555555555555',
          label: 'Band pull-apart',
        },
      },
    ],
  }),
  comparison_summary: () => ({
    schema_version: 1,
    kind: 'comparison_summary',
    metrics_version: 1,
    evidence_class: 'self_claimed',
    taxonomy_version: 1,
    window: { start: '2026-10-01', end: '2026-10-28' },
    algorithm_version: 1,
    metrics: [
      {
        exercise: catalog('barbell-back-squat@1'),
        metric: 'best_1rm_kg',
        value: 140,
        unit: 'kg',
      },
      {
        exercise: catalog('barbell-back-squat@1'),
        metric: 'sessions',
        value: 6,
        unit: 'count',
      },
    ],
  }),
  passport_result: () => ({
    schema_version: 1,
    kind: 'passport_result',
    metrics_version: 1,
    evidence_class: 'self_claimed',
    event: {
      issuer: 'https://issuer.example.test/races',
      event_id: 'https://issuer.example.test/races/events/city-10k-2026',
      name: 'City 10K',
      date: '2026-10-25',
    },
    result: { metric: 'time_s', value: 2580 },
    issuer_attestation: null,
  }),
};
const localDates: Record<string, string> = {
  workout_summary: '2026-10-28',
  activity_summary: '2026-10-28',
  routine_template: '2026-10-28',
  comparison_summary: '2026-10-28',
  passport_result: '2026-10-25',
};
const create = (
  kind = 'workout_summary',
  to: readonly string[] = [federationPublicAudience],
) => ({
  '@context': [
    'https://www.w3.org/ns/activitystreams',
    { saker: 'https://saker.fit/ns/publication/v1#' },
  ],
  id: activityId,
  type: 'Create',
  actor,
  to,
  object: {
    id: objectId,
    type: 'Note',
    attributedTo: actor,
    to,
    published: '2026-10-28T18:00:00Z',
    content: 'My reviewed caption',
    'saker:publication': {
      schema_version: 1,
      kind,
      revision: 1,
      instance_id: instance,
      projection: (projections[kind] ?? projection)(),
      local_date: localDates[kind] ?? '2026-10-28',
      metrics_version: 1,
    },
  },
});
const update = (revision = 2) => {
  const base = create();
  return {
    ...base,
    id: `${a}/federation/activities/0199a172-0000-7000-8000-000000000403`,
    type: 'Update',
    object: {
      ...base.object,
      updated: '2026-10-28T19:00:00Z',
      'saker:publication': { ...base.object['saker:publication'], revision },
    },
  };
};
const remove = () => ({
  ...create(),
  id: `${a}/federation/activities/0199a172-0000-7000-8000-000000000402`,
  type: 'Delete',
  object: {
    id: objectId,
    type: 'Tombstone',
    formerType: 'Note',
    attributedTo: actor,
    to: [federationPublicAudience],
    deleted: '2026-10-28T18:01:00.001Z',
    'saker:publication': {
      schema_version: 1,
      kind: 'workout_summary',
      revision: 2,
      instance_id: instance,
    },
  },
});
type Activity = ReturnType<typeof create>;
const withMetadata = (
  delta: Record<string, unknown>,
  base: Activity = create(),
) => ({
  ...base,
  object: {
    ...base.object,
    'saker:publication': { ...base.object['saker:publication'], ...delta },
  },
});
const withProjection = (delta: Record<string, unknown>) =>
  withMetadata({ projection: { ...projection(), ...delta } });
const parse = (value: unknown) =>
  parseFederationPublicationActivity(
    Buffer.from(JSON.stringify(value)),
    context,
  );
const rejected = (value: unknown) =>
  assert.throws(
    () => parse(value),
    (error) =>
      error instanceof FederationPublicationError &&
      error.code === 'invalid_publication_activity' &&
      !error.message.includes('PRIVATE'),
  );
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
function authorization(
  command: ValidatedFederationPublicationCommand,
  audience = 'public',
): FederationPublicationAuthorization {
  const binding = {
    actorUri: actor,
    objectUri: objectId,
    activityId: command.activity.id,
    instanceId: instance,
    revision: command.objectRevision,
    consentRevision: 7,
    bodySha256: command.sha256,
  };
  if (command.activity.type === 'Delete')
    return { ...binding, kind: 'withdrawal', originalRevision: 1 };
  const reviewJson = JSON.stringify(
    {
      publication_version: 1,
      caption: create().object.content,
      audience,
      projection: projection(),
      media: [],
    },
    null,
    2,
  );
  return {
    ...binding,
    kind: 'publication',
    enabled: true,
    reviewJson,
    reviewSha256: sha(reviewJson),
  };
}

void test('public Create preserves exact immutable bytes and versioned chosen projection', () => {
  const bytes = Buffer.from(JSON.stringify(create(), null, 2) + '\n'),
    text = bytes.toString();
  const command = parseFederationPublicationActivity(bytes, context);
  bytes.fill(0);
  assert.equal(command.bodyText, text);
  assert.equal(command.sha256, sha(text));
  assert.equal(command.objectId, objectId);
  assert.equal(command.objectRevision, 1);
  assert.equal(command.instanceId, instance);
  assert.equal(command.kind, 'workout_summary');
  assert.equal(command.audience, 'public');
  assert(Object.isFrozen(command));
  assert(Object.isFrozen(command.activity.object));
  assert(Object.isFrozen(command.activity.object['saker:publication']));
  assert(Object.isFrozen(command.activity['@context'][1]));
  assert.deepEqual(command.activity, create());
  validateFederationPublicationAuthorization(command, authorization(command));
});

void test('every reviewed kind is admissible with its projection, local_date and metrics_version', () => {
  for (const kind of Object.keys(projections)) {
    const command = parse(create(kind));
    assert.equal(command.kind, kind);
    assert.equal(command.activity.type, 'Create');
  }
  // Wire kind must be the projection kind; unknown kinds never coerce.
  rejected(withMetadata({ kind: 'activity_summary' }));
  rejected(withMetadata({ kind: 'private_history' }));
  rejected(withMetadata({ metrics_version: 2 }));
  rejected(withMetadata({ metrics_version: '1' }));
  rejected(withMetadata({ local_date: '2026-10-29' }));
  rejected(withMetadata({ local_date: '2026-02-30' }));
  rejected(withMetadata({ projection: null }));
  rejected(withMetadata({ projection: [] }));
  // Without a projection local_date any real calendar date is the wire date.
  const routine = create('routine_template');
  assert.doesNotThrow(() =>
    parse(withMetadata({ local_date: '2026-11-01' }, routine)),
  );
});

void test('comparison and passport projections are closed and bounded', () => {
  const comparison = create('comparison_summary');
  const metric = (delta: Record<string, unknown>) =>
    withMetadata(
      {
        projection: {
          ...projections.comparison_summary?.(),
          metrics: [
            {
              exercise: catalog('barbell-back-squat@1'),
              metric: 'volume_kg',
              value: 1000,
              unit: 'kg',
              ...delta,
            },
          ],
        },
      },
      comparison,
    );
  assert.doesNotThrow(() => parse(metric({})));
  for (const delta of [
    { unit: 'count' },
    { metric: 'sessions', value: 1.5, unit: 'count' },
    { metric: 'body_weight_kg' },
    { value: -1 },
    { exercise: { kind: 'authored', reference: postId, label: 'x' } },
    { notes: 'PRIVATE' },
  ])
    rejected(metric(delta));
  const comparisonProjection = projections.comparison_summary?.() ?? {};
  for (const delta of [
    { evidence_class: 'issuer_verified' },
    { window: { start: '2026-10-29', end: '2026-10-28' } },
    { metrics: [] },
    {
      metrics: Array.from({ length: 51 }, () => ({
        exercise: catalog('barbell-back-squat@1'),
        metric: 'sessions',
        value: 1,
        unit: 'count',
      })),
    },
    { taxonomy_version: 2 },
    { user_id: 'PRIVATE' },
  ])
    rejected(
      withMetadata(
        { projection: { ...comparisonProjection, ...delta } },
        comparison,
      ),
    );
  const passport = create('passport_result');
  const passportProjection = projections.passport_result?.() ?? {};
  const event = passportProjection.event as Record<string, unknown>;
  const withPassport = (delta: Record<string, unknown>) =>
    withMetadata({ projection: { ...passportProjection, ...delta } }, passport);
  for (const evidence of [
    'self_claimed',
    'device_correlated',
    'issuer_verified',
  ])
    assert.doesNotThrow(() =>
      parse(withPassport({ evidence_class: evidence })),
    );
  assert.doesNotThrow(() =>
    parse(
      withPassport({
        issuer_attestation: {
          key_id: 'https://issuer.example.test/races#key-1',
          signature: 'A'.repeat(86),
        },
      }),
    ),
  );
  for (const delta of [
    { evidence_class: 'verified' },
    { result: { metric: 'heart_rate', value: 1 } },
    { result: { metric: 'time_s', value: -1 } },
    { event: { ...event, issuer: 'http://issuer.example.test/races' } },
    { event: { ...event, event_id: 'https://evil.example.test/events/x' } },
    { event: { ...event, name: 'x'.repeat(201) } },
    { event: { ...event, date: '2026-13-01' } },
    {
      issuer_attestation: {
        key_id: 'https://evil.example.test/races#key-1',
        signature: 'A'.repeat(86),
      },
    },
    {
      issuer_attestation: {
        key_id: 'https://issuer.example.test/races#key-1',
        signature: 'A'.repeat(85),
      },
    },
    { issuer_attestation: { key_id: 'x', signature: 'y', extra: 1 } },
  ])
    rejected(withPassport(delta));
});

void test('audience is exactly Public or the actor followers collection, with optional followers cc', () => {
  const followersOnly = parse(create('workout_summary', [followers]));
  assert.equal(followersOnly.audience, 'followers');
  assert.doesNotThrow(() => parse({ ...create(), cc: [followers] }));
  rejected({ ...create('workout_summary', [followers]), cc: [followers] });
  rejected({ ...create(), cc: [recipient] });
  rejected({ ...create(), cc: [followers, recipient] });
  rejected({ ...create(), cc: 'PRIVATE' });
  rejected(create('workout_summary', [`${recipient}/followers`]));
  rejected(create('workout_summary', [recipient]));
  rejected(create('workout_summary', [federationPublicAudience, followers]));
  rejected(create('workout_summary', []));
  rejected({
    ...create(),
    object: { ...create().object, to: [followers] },
  });
});

void test('identical public bytes have separate recipient contexts, never expanded follower identities', () => {
  const bytes = Buffer.from(JSON.stringify(create()));
  const first = parseFederationPublicationActivity(bytes, context);
  const other = `${b}/federation/actors/55555555-5555-4555-8555-555555555555`;
  const second = parseFederationPublicationActivity(bytes, {
    ...context,
    recipientActor: other,
  });
  assert.equal(first.sha256, second.sha256);
  assert.notEqual(first.recipientActor, second.recipientActor);
  assert(!first.bodyText.includes(recipient));
  assert(!second.bodyText.includes(other));
  // The home server validates its own outbound bytes without a recipient.
  const outbound = parseFederationPublicationActivity(bytes, {
    verifiedActor: actor,
  });
  assert.equal(outbound.recipientActor, null);
});

void test('closed envelope, Note and metadata reject unknown/private/media fields rather than strip', () => {
  for (const field of [
    'user_id',
    'workout_id',
    'activity_id',
    'notes',
    'hr_zone_data',
    'body_mass_kg',
    'gps',
    'metadata',
    'source',
    'snapshot',
    'verified',
    'media',

    'url',
    'bto',
    'bcc',
    'inReplyTo',
  ]) {
    rejected({ ...create(), [field]: 'PRIVATE' });
    rejected({
      ...create(),
      object: { ...create().object, [field]: 'PRIVATE' },
    });
    rejected(withMetadata({ [field]: 'PRIVATE' }));
    rejected(withProjection({ [field]: 'PRIVATE' }));
  }
  for (const key of [
    'schema_version',
    'kind',
    'revision',
    'instance_id',
    'projection',
    'local_date',
    'metrics_version',
  ]) {
    const value = create();
    const metadata: Record<string, unknown> = {
      ...value.object['saker:publication'],
    };
    Reflect.deleteProperty(metadata, key);
    rejected({
      ...value,
      object: { ...value.object, 'saker:publication': metadata },
    });
  }
  for (const key of ['@context', 'id', 'type', 'actor', 'to', 'object']) {
    const value: Record<string, unknown> = { ...create() };
    Reflect.deleteProperty(value, key);
    rejected(value);
  }
  for (const key of [
    'id',
    'type',
    'attributedTo',
    'to',
    'published',
    'content',
    'saker:publication',
  ]) {
    const object: Record<string, unknown> = { ...create().object };
    Reflect.deleteProperty(object, key);
    rejected({ ...create(), object });
  }
  rejected({ ...create(), type: 'Update' });
  rejected({ ...create(), type: 'Announce' });
  rejected({
    ...create(),
    '@context': [
      'https://evil.test/context',
      { saker: 'https://saker.fit/ns/publication/v1#' },
    ],
  });
  rejected({
    ...create(),
    '@context': [
      'https://www.w3.org/ns/activitystreams',
      { saker: 'https://saker.fit/ns/publication/v1#', private: 'PRIVATE' },
    ],
  });
  rejected({
    ...create(),
    '@context': 'https://www.w3.org/ns/activitystreams',
  });
});

void test('projection review rejects unsafe metrics or expanded evidence', () => {
  for (const delta of [
    { metrics_version: 'unknown' },
    { evidence_class: 'verified' },
    { evidence_class: 'device_correlated' },
    { duration_seconds: -1 },
    { working_set_count: 1.5 },
    { external_load_volume_kg: 1e13 },
    { title: 'PRIVATE\u007f' },
    {
      exercise_references: [
        {
          kind: 'authored',
          reference: '55555555-5555-4555-8555-555555555555',
          label: 'Chosen',
          workout_id: 'PRIVATE',
        },
      ],
    },
  ])
    rejected(withProjection(delta));
  rejected({
    ...create(),
    object: { ...create().object, content: 'x'.repeat(5001) },
  });
});

void test('revision rules: Create is 1, Update is >= 2 with updated, Delete is >= 2', () => {
  for (const revision of [0, -1, 1.5, 2, Number.MAX_SAFE_INTEGER + 1])
    rejected(withMetadata({ revision }));
  const updated = parse(update());
  assert.equal(updated.activity.type, 'Update');
  assert.equal(updated.objectRevision, 2);
  assert.equal(parse(update(7)).objectRevision, 7);
  rejected(update(1));
  rejected(update(0));
  const withoutUpdated: Record<string, unknown> = { ...update().object };
  Reflect.deleteProperty(withoutUpdated, 'updated');
  rejected({ ...update(), object: withoutUpdated });
  rejected({
    ...create(),
    object: { ...create().object, updated: '2026-10-28T19:00:00Z' },
  });
  rejected({
    ...update(),
    object: { ...update().object, updated: '2026-10-28T17:59:59Z' },
  });
  assert.doesNotThrow(() =>
    parse({
      ...update(),
      object: { ...update().object, updated: '2026-10-28T18:00:00.001Z' },
    }),
  );
  const tombstone = remove();
  for (const revision of [0, 1, 1.5])
    rejected({
      ...tombstone,
      object: {
        ...tombstone.object,
        'saker:publication': {
          ...tombstone.object['saker:publication'],
          revision,
        },
      },
    });
});

void test('signer, established instance and qualified opaque namespaces cannot be substituted', () => {
  rejected({ ...create(), actor: recipient });
  rejected({ ...create(), id: activityId.replace(a, b) });
  rejected({
    ...create(),
    object: { ...create().object, id: objectId.replace(a, b) },
  });
  rejected({
    ...create(),
    object: { ...create().object, attributedTo: recipient },
  });
  for (const value of [
    objectId + '?private=1',
    objectId + '#x',
    objectId + '/',
    objectId.replace('/objects/', '/actors/'),
    objectId.replace('https://', 'http://'),
    objectId.replace('https://', 'https://private@'),
    objectId.replace('/objects/', '/objects/../objects/'),
    objectId.replace('44444444', '%34444444'),
  ])
    rejected({ ...create(), object: { ...create().object, id: value } });
  rejected(
    withMetadata({ instance_id: '55555555-5555-4555-8555-555555555555' }),
  );
  rejected(withMetadata({ instance_id: 'PRIVATE' }));
  // Without a pinned instance any valid UUID passes; the store re-checks it.
  assert.equal(
    parseFederationPublicationActivity(
      Buffer.from(
        JSON.stringify(
          withMetadata({ instance_id: '55555555-5555-4555-8555-555555555555' }),
        ),
      ),
      { verifiedActor: actor, recipientActor: recipient },
    ).instanceId,
    '55555555-5555-4555-8555-555555555555',
  );
  assert.throws(() =>
    parseFederationPublicationActivity(Buffer.from(JSON.stringify(create())), {
      ...context,
      recipientActor: actor,
    }),
  );
});

void test('HTTP references require exact distinct reserved owned-pair origins', () => {
  const origins = ['http://127.0.0.1:57001', 'http://127.0.0.1:57002'];
  const bytes = Buffer.from(
    JSON.stringify(create())
      .replaceAll(a, origins[0] ?? '')
      .replaceAll(b, origins[1] ?? ''),
  );
  const local = {
    verifiedActor: actor.replace(a, origins[0] ?? ''),
    recipientActor: recipient.replace(b, origins[1] ?? ''),
    expectedInstanceId: instance,
  };
  assert.doesNotThrow(() =>
    parseFederationPublicationActivity(bytes, {
      ...local,
      localPeerOrigins: origins,
    }),
  );
  for (const peers of [
    [],
    [origins[0] ?? ''],
    [origins[0] ?? '', origins[0] ?? ''],
    ['http://127.0.0.1:56000', origins[1] ?? ''],
    ['http://localhost:57001', origins[1] ?? ''],
  ])
    assert.throws(() =>
      parseFederationPublicationActivity(bytes, {
        ...local,
        localPeerOrigins: peers,
      }),
    );
});

void test('timestamps are canonical UTC', () => {
  for (const published of [
    '2026-02-30T18:00:00Z',
    '2026-10-28T18:00:00+00:00',
    '2026-10-28T18:00:00.1Z',
    '0000-01-01T00:00:00Z',
    '2026-10-28T24:00:00Z',
    '2026-10-28T18:00:60Z',
  ])
    rejected({ ...create(), object: { ...create().object, published } });
});

void test('duplicate JSON, malformed UTF8, BOM and oversized bodies never enter exact storage', () => {
  const text = JSON.stringify(create());
  for (const bytes of [
    Buffer.alloc(0),
    Buffer.from([0xc0, 0x80]),
    Buffer.concat([Buffer.from([239, 187, 191]), Buffer.from(text)]),
    Buffer.from(text.replace('"content":', '"content":"PRIVATE","content":')),
    Buffer.from(text.replace('"revision":1', '"revision":9,"revision":1')),
    Buffer.from(text + ' '.repeat(maximumFederationPublicationBytes)),
  ])
    assert.throws(() => parseFederationPublicationActivity(bytes, context));
  const padded =
    text +
    ' '.repeat(maximumFederationPublicationBytes - Buffer.byteLength(text));
  assert.equal(
    parseFederationPublicationActivity(Buffer.from(padded), context).bodyText,
    padded,
  );
});

void test('Delete exposes only qualified minimal tombstone and ordering inputs, without content or media', () => {
  const command = parse(remove());
  assert.equal(command.activity.type, 'Delete');
  assert.equal(command.objectRevision, 2);
  assert.equal(command.objectId, objectId);
  assert.equal(command.instanceId, instance);
  validateFederationPublicationAuthorization(command, authorization(command));
  for (const delta of [
    { content: 'PRIVATE' },
    { attachment: [] },
    { published: '2026-10-28T18:00:00Z' },
    { formerType: 'Image' },
    { deleted: 'not-a-date' },
    { to: [followers] },
  ])
    rejected({ ...remove(), object: { ...remove().object, ...delta } });
  for (const delta of [
    { title: 'PRIVATE' },
    { metrics_version: 1 },
    { projection: projection() },
    { review_sha256: 'a'.repeat(64) },
    { consent_revision: 1 },
  ])
    rejected({
      ...remove(),
      object: {
        ...remove().object,
        'saker:publication': {
          ...remove().object['saker:publication'],
          ...delta,
        },
      },
    });
});

void test('server builders emit exact deterministic Create/Update/Delete bytes from the committed review', () => {
  const review = parseWorkoutPublicationReview(
    Buffer.from(
      JSON.stringify({
        publication_version: 1,
        caption: 'Reviewed',
        audience: 'followers',
        projection: projections.routine_template?.(),
        media: [],
      }),
    ),
  ).review;
  const input = {
    actor,
    canonicalOrigin: a,
    instanceId: instance,
    postId,
    requestId,
    review,
    audience: 'followers' as const,
    revision: 1,
    published: '2026-10-28T18:00:00Z',
  };
  const first = JSON.stringify(
    buildFederationPublicationActivity(input),
    null,
    2,
  );
  assert.equal(
    first,
    JSON.stringify(buildFederationPublicationActivity(input), null, 2),
  );
  const created = parseFederationPublicationActivity(Buffer.from(first), {
    verifiedActor: actor,
    expectedInstanceId: instance,
  });
  assert.equal(created.activity.type, 'Create');
  assert.equal(created.audience, 'followers');
  assert.equal(created.kind, 'routine_template');
  const metadata = (
    created.activity.object as unknown as {
      'saker:publication': Record<string, unknown>;
    }
  )['saker:publication'];
  assert.deepEqual(metadata.projection, review.projection);
  assert.equal(metadata.local_date, '2026-10-28');
  assert.ok(!('updated' in created.activity.object));
  // Update instants come from the request UUIDv7, never the wall clock.
  const updateRequest = '01a1871a-2500-7000-8000-000000000001';
  const updated = parseFederationPublicationActivity(
    Buffer.from(
      JSON.stringify(
        buildFederationPublicationActivity({
          ...input,
          requestId: updateRequest,
          revision: 3,
        }),
        null,
        2,
      ),
    ),
    { verifiedActor: actor, expectedInstanceId: instance },
  );
  assert.equal(updated.activity.type, 'Update');
  assert.equal(updated.objectRevision, 3);
  assert.equal(
    (updated.activity.object as { updated?: string }).updated,
    canonicalFederationInstant(uuidV7Milliseconds(updateRequest)),
  );
  const withdrawal = parseFederationPublicationActivity(
    Buffer.from(
      JSON.stringify(
        buildFederationPublicationWithdrawal({
          actor,
          canonicalOrigin: a,
          instanceId: instance,
          postId,
          requestId: updateRequest,
          kind: 'routine_template',
          audience: 'followers',
          revision: 4,
        }),
        null,
        2,
      ),
    ),
    { verifiedActor: actor, expectedInstanceId: instance },
  );
  assert.equal(withdrawal.activity.type, 'Delete');
  assert.equal(withdrawal.objectRevision, 4);
  assert.throws(() =>
    buildFederationPublicationWithdrawal({
      actor,
      canonicalOrigin: a,
      instanceId: instance,
      postId,
      requestId,
      kind: 'routine_template',
      audience: 'followers',
      revision: 1,
    }),
  );
  assert.throws(() => uuidV7Milliseconds(postId));
});

void test('actor consent or forged parsed handles cannot replace explicit exact-publication approval', () => {
  const command = parse(create()),
    approval = authorization(command);
  assert.throws(() =>
    validateFederationPublicationAuthorization(command, {
      enabled: true,
    } as FederationPublicationAuthorization),
  );
  assert.throws(() =>
    validateFederationPublicationAuthorization({ ...command }, approval),
  );
  for (const delta of [
    { actorUri: recipient },
    { objectUri: objectId.replace(a, b) },
    { activityId: activityId + 'x' },
    { instanceId: '55555555-5555-4555-8555-555555555555' },
    { revision: 2 },
    { consentRevision: 0 },
    { bodySha256: 'a'.repeat(64) },
    { enabled: false },
    { reviewSha256: 'b'.repeat(64) },
  ])
    assert.throws(() =>
      validateFederationPublicationAuthorization(command, {
        ...approval,
        ...delta,
      }),
    );
  const differentlySerialized = parseFederationPublicationActivity(
    Buffer.from(JSON.stringify(create(), null, 2)),
    context,
  );
  assert.throws(() =>
    validateFederationPublicationAuthorization(differentlySerialized, approval),
  );
});

void test('approval binds reviewed text/projection/audience and rejects media rather than dropping it', () => {
  const command = parse(create()),
    approval = authorization(command);
  for (const delta of [
    { caption: 'Changed caption' },
    { audience: 'followers' },
    { audience: 'private' },
    { projection: { ...projection(), duration_seconds: 1 } },
    {
      media: [
        {
          mime_type: 'image/png',
          width: 1,
          height: 1,
          byte_length: 1,
          sha256: 'a'.repeat(64),
        },
      ],
    },
  ]) {
    const reviewJson = JSON.stringify({
      publication_version: 1,
      caption: create().object.content,
      audience: 'public',
      projection: projection(),
      media: [],
      ...delta,
    });
    assert.throws(() =>
      validateFederationPublicationAuthorization(command, {
        ...approval,
        reviewJson,
        reviewSha256: sha(reviewJson),
      } as FederationPublicationAuthorization),
    );
  }
  // A Public or followers review may authorize a followers-only wire audience.
  const followersOnly = parse(create('workout_summary', [followers]));
  validateFederationPublicationAuthorization(
    followersOnly,
    authorization(followersOnly, 'followers'),
  );
  validateFederationPublicationAuthorization(
    followersOnly,
    authorization(followersOnly, 'public'),
  );
});

const attachedImage = (slot = 0) => ({
  type: 'Image',
  mediaType: 'image/png',
  url: `${a}/federation/media/${postId}/${String(slot)}`,
  'saker:sha256': 'a'.repeat(64),
  width: 2,
  height: 1,
  'saker:byteLength': 100,
});
const withImages = (attachment: unknown, kind = 'workout_summary') => {
  const activity = create(kind);
  return { ...activity, object: { ...activity.object, attachment } };
};
void test('an attachment is one image of this object at its own slot', () => {
  const command = parse(withImages([attachedImage(0), attachedImage(1)]));
  assert.equal(
    (command.activity.object as unknown as { attachment: unknown[] }).attachment
      .length,
    2,
  );
  for (const bad of [
    [],
    'not-a-list',
    [attachedImage(1)],
    [{ ...attachedImage(), url: `${b}/federation/media/${postId}/0` }],
    [
      {
        ...attachedImage(),
        url: `${a}/federation/media/55555555-5555-4555-8555-555555555555/0`,
      },
    ],
    [{ ...attachedImage(), url: 'http://169.254.169.254/latest' }],
    [{ ...attachedImage(), type: 'Video' }],
    [{ ...attachedImage(), mediaType: 'image/svg+xml' }],
    [{ ...attachedImage(), 'saker:sha256': 'not-a-digest' }],
    [{ ...attachedImage(), width: 0 }],
    [{ ...attachedImage(), width: 5000 }],
    [{ ...attachedImage(), 'saker:byteLength': 8388609 }],
    [{ ...attachedImage(), name: 'extra' }],
    Array.from({ length: 11 }, (_, slot) => attachedImage(slot)),
  ])
    rejected(withImages(bad));
});
void test('a Passport result never carries an image', () => {
  rejected(withImages([attachedImage()], 'passport_result'));
});
void test('the wire images must be exactly the reviewed manifest, in order', () => {
  const manifest = (digest: string) => ({
    mime_type: 'image/png',
    width: 2,
    height: 1,
    byte_length: 100,
    sha256: digest,
  });
  const review = (media: unknown[]) => {
    const reviewJson = JSON.stringify({
      publication_version: 1,
      caption: create().object.content,
      audience: 'public',
      projection: projection(),
      media,
    });
    return { reviewJson, reviewSha256: sha(reviewJson) };
  };
  const first = 'a'.repeat(64),
    second = 'b'.repeat(64);
  const command = parse(
    withImages([
      attachedImage(0),
      { ...attachedImage(1), 'saker:sha256': second },
    ]),
  );
  const approval = authorization(command);
  validateFederationPublicationAuthorization(command, {
    ...approval,
    ...review([manifest(first), manifest(second)]),
  });
  for (const media of [
    [],
    [manifest(first)],
    [manifest(second), manifest(first)],
    [manifest(first), manifest('c'.repeat(64))],
  ])
    assert.throws(() =>
      validateFederationPublicationAuthorization(command, {
        ...approval,
        ...review(media),
      }),
    );
});

void test('the builder emits the reviewed manifest and omits an empty one', () => {
  const build = (media: unknown[]) =>
    buildFederationPublicationActivity({
      actor,
      canonicalOrigin: a,
      instanceId: instance,
      postId,
      requestId,
      audience: 'public',
      revision: 1,
      published: '2026-10-28T18:00:00Z',
      review: parseWorkoutPublicationReview(
        Buffer.from(
          JSON.stringify({
            publication_version: 1,
            caption: 'Chosen',
            audience: 'public',
            projection: projection(),
            media,
          }),
        ),
      ).review,
    });
  assert.equal(Object.hasOwn(build([]).object, 'attachment'), false);
  const digest = 'd'.repeat(64);
  const built = build([
    {
      mime_type: 'image/png',
      width: 2,
      height: 1,
      byte_length: 100,
      sha256: digest,
    },
  ]);
  assert.deepEqual(
    (built.object as unknown as { attachment: unknown }).attachment,
    [{ ...attachedImage(0), 'saker:sha256': digest }],
  );
});

void test('withdrawal has independent authority bound to prior revision, even when disclosure is disabled', () => {
  const command = parse(remove()),
    approval = authorization(command);
  validateFederationPublicationAuthorization(command, approval);
  for (const delta of [
    { originalRevision: 0 },
    { originalRevision: 2 },
    { originalRevision: 3 },
    { kind: 'publication' },
    { consentRevision: 0 },
  ])
    assert.throws(() =>
      validateFederationPublicationAuthorization(command, {
        ...approval,
        ...delta,
      } as FederationPublicationAuthorization),
    );
  assert.throws(() =>
    validateFederationPublicationAuthorization(parse(create()), {
      ...authorization(parse(create())),
      kind: 'withdrawal',
      originalRevision: 1,
    }),
  );
});

void test('catalog references accept the plain or <id>@<version> key and nothing else', () => {
  const routine = (key: string) =>
    withMetadata(
      {
        projection: {
          ...projections.routine_template?.(),
          exercises: [{ definition: catalog(key) }],
        },
      },
      create('routine_template'),
    );
  for (const key of ['barbell-back-squat@1', 'squat@12', 'legacy.key_v2'])
    assert.doesNotThrow(() => parse(routine(key)));
  for (const key of [
    'squat@0',
    'squat@',
    '@1',
    'squat@1@2',
    'squat@v1',
    'squat@01',
    'squat 1',
    'squat/1',
  ])
    rejected(routine(key));
});
