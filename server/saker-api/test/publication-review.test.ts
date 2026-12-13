import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import { ApiError } from '../src/errors.js';
import { parseWorkoutPublicationReview } from '../src/publication-review.js';

const envelope = () => ({
  publication_version: 1,
  caption: 'Chosen caption',
  audience: 'private',
  projection: {
    schema_version: 1,
    kind: 'workout_summary',
    metrics_version: 'external-load-volume-v1',
    evidence_class: 'self_claimed',
  },
  media: [],
});
function parse(value: unknown) {
  return parseWorkoutPublicationReview(Buffer.from(JSON.stringify(value)));
}
function rejected(value: unknown) {
  assert.throws(
    () => parse(value),
    (error: unknown) =>
      error instanceof ApiError &&
      error.code === 'invalid_publication_review' &&
      !error.message.includes('PRIVATE'),
  );
}
void test('strict review preserves exact UTF8 bytes/hash and freezes detached public data', () => {
  const input = Buffer.from(JSON.stringify(envelope(), null, 2));
  const expected = input.toString('utf8');
  const result = parseWorkoutPublicationReview(input);
  input.fill(0);
  assert.equal(result.reviewJson, expected);
  assert.equal(
    result.sha256,
    createHash('sha256').update(expected).digest('hex'),
  );
  assert(Object.isFrozen(result.review));
  assert(Object.isFrozen(result.review.projection));
  assert(Object.isFrozen(result.review.media));
  assert.deepEqual(Object.keys(result.review.projection), [
    'schema_version',
    'kind',
    'metrics_version',
    'evidence_class',
  ]);
});
for (const key of [
  'workout_id',
  'user_id',
  'account_id',
  'owner',
  'notes',
  'hr_zone_data',
  'body_mass_kg',
  'gps',
  'metadata',
  'source',
  'snapshot',
  'verified',
]) {
  void test(`private/authority ${key} is rejected at each structured boundary`, () => {
    rejected({ ...envelope(), [key]: 'PRIVATE' });
    rejected({
      ...envelope(),
      projection: { ...envelope().projection, [key]: 'PRIVATE' },
    });
    rejected({
      ...envelope(),
      media: [
        {
          mime_type: 'image/png',
          width: 1,
          height: 1,
          byte_length: 100,
          sha256: 'a'.repeat(64),
          [key]: 'PRIVATE',
        },
      ],
    });
  });
}
void test('optional versioned SI projection accepts only bounded actual Gregorian local dates', () => {
  const projection = {
    ...envelope().projection,
    title: 'Reviewed',
    local_date: '0001-01-01',
    sport: 'strength',
    working_set_count: 8,
    duration_seconds: 1800,
    external_load_volume_kg: 640,
  };
  assert.equal(
    parse({ ...envelope(), projection }).review.projection.local_date,
    '0001-01-01',
  );
  for (const local_date of [
    '0000-01-01',
    '2026-02-29',
    '2026-02-31',
    '2026-10-13T00:00:00Z',
    '2026-13-01',
  ]) {
    rejected({ ...envelope(), projection: { ...projection, local_date } });
  }
  assert.equal(
    parse({
      ...envelope(),
      projection: { ...projection, local_date: '2028-02-29' },
    }).review.projection.local_date,
    '2028-02-29',
  );
});
void test('unsupported versions, verified status, nulls and numeric coercions fail closed', () => {
  for (const change of [
    { schema_version: '1' },
    { schema_version: 2 },
    { evidence_class: 'verified' },
    { evidence_class: 'device_correlated' },
    { metrics_version: 'old' },
    { title: null },
    { duration_seconds: '3' },
    { duration_seconds: 1.5 },
    { duration_seconds: 604801 },
    { working_set_count: -1 },
    { external_load_volume_kg: 1e13 },
    { external_load_volume_kg: 'NaN' },
  ]) {
    rejected({
      ...envelope(),
      projection: { ...envelope().projection, ...change },
    });
  }
  rejected({ ...envelope(), audience: 'remote' });
  rejected({ ...envelope(), publication_version: 2 });
});
void test('public catalog and remapped authored references exclude private IDs and URL aliases', () => {
  const catalog = {
    kind: 'catalog',
    namespace: 'https://a.example/catalog/exercises',
    key: 'squat',
  };
  const authored = {
    kind: 'authored',
    reference: '11111111-2222-4333-8444-555555555555',
    label: 'Chosen label',
  };
  const withRefs = (exercise_references: unknown) => ({
    ...envelope(),
    projection: { ...envelope().projection, exercise_references },
  });
  parse(withRefs([catalog, authored]));
  for (const namespace of [
    'http://a.example/catalog/exercises',
    'https://a.example:443/catalog/exercises',
    'https://token@a.example/catalog/exercises',
    'https://a.example/catalog/%65xercises',
    'https://a.example/storage/v1/private',
    'https://a.example/catalog/exercises?token=PRIVATE',
  ]) {
    rejected(withRefs([{ ...catalog, namespace }]));
  }
  rejected(withRefs([{ ...authored, user_exercise_id: 'PRIVATE' }]));
  rejected(withRefs([{ ...authored, reference: 'private-row' }]));
  rejected(withRefs(Array.from({ length: 101 }, () => catalog)));
});
void test('media manifest has bounded PNG dimensions/bytes and exact digest, never private URLs', () => {
  const media = {
    mime_type: 'image/png',
    width: 1200,
    height: 600,
    byte_length: 500,
    sha256: 'a'.repeat(64),
  };
  parse({ ...envelope(), media: [media] });
  for (const change of [
    { mime_type: 'image/jpeg' },
    { width: 1201 },
    { width: 0 },
    { height: '600' },
    { byte_length: 8388609 },
    { sha256: 'A'.repeat(64) },
    { url: 'https://private.example/PRIVATE' },
  ]) {
    rejected({ ...envelope(), media: [{ ...media, ...change }] });
  }
  rejected({ ...envelope(), media: Array.from({ length: 11 }, () => media) });
});
void test('caption Unicode/controls, byte limits and malformed UTF8/JSON are sanitized', () => {
  parse({ ...envelope(), caption: 'Chosen\ncaption\tline' });
  for (const caption of [
    'x'.repeat(5001),
    'PRIVATE\0',
    String.fromCharCode(0xd800),
  ])
    rejected({ ...envelope(), caption });
  for (const bytes of [
    Buffer.alloc(0),
    Buffer.alloc(262145),
    Buffer.from([255]),
    Buffer.from('{PRIVATE'),
    Buffer.concat([
      Buffer.from([239, 187, 191]),
      Buffer.from(JSON.stringify(envelope())),
    ]),
  ]) {
    assert.throws(() => parseWorkoutPublicationReview(bytes), ApiError);
  }
});

void test('duplicate members cannot conceal private bytes at any depth or through escaped names', () => {
  const valid = JSON.stringify(envelope());
  const projection = JSON.stringify(envelope().projection);
  const manifest =
    '"mime_type":"image/png","width":1,"height":1,"byte_length":100,"sha256":"' +
    'a'.repeat(64) +
    '"';
  for (const raw of [
    valid.replace(
      '"projection":',
      '"projection":{"notes":"PRIVATE"},"projection":',
    ),
    valid.replace(
      '"projection":',
      '"projec\\u0074ion":{"notes":"PRIVATE"},"projection":',
    ),
    valid.replace('"caption":', '"caption":"PRIVATE","caption":'),
    valid.replace(
      projection,
      projection.replace('"kind":', '"kind":{"notes":"PRIVATE"},"kind":'),
    ),
    valid.replace(
      projection,
      projection.slice(0, -1) +
        ',"exercise_references":[{"kind":"authored","reference":"11111111-2222-4333-8444-555555555555","label":{"notes":"PRIVATE"},"label":"Chosen"}]}',
    ),
    valid.replace(
      '"media":[]',
      '"media":[{"sha256":{"notes":"PRIVATE"},' + manifest + '}]',
    ),
  ]) {
    assert.throws(
      () => parseWorkoutPublicationReview(Buffer.from(raw)),
      (error: unknown) =>
        error instanceof ApiError &&
        error.code === 'invalid_publication_review' &&
        !error.message.includes('PRIVATE'),
    );
  }
});

void test('JSON-looking strings and repeated keys in separate objects remain valid', () => {
  const ref = {
    kind: 'catalog',
    namespace: 'https://a.example/catalog/exercises',
    key: 'squat',
  };
  const result = parse({
    ...envelope(),
    caption: 'Text {"caption":"one","caption":"two"} \\ "quoted"',
    projection: { ...envelope().projection, exercise_references: [ref, ref] },
  });
  assert.equal(
    result.review.caption,
    'Text {"caption":"one","caption":"two"} \\ "quoted"',
  );
});

function routineEnvelope() {
  return {
    ...envelope(),
    projection: {
      schema_version: 1,
      kind: 'routine_template',
      template_version: 1,
      title: 'Chosen template',
      instructions: 'Chosen instructions\nSecond line',
      exercises: [
        {
          definition: {
            kind: 'authored',
            reference: '0199a171-0000-7000-8000-000000000001',
            label: 'Chosen definition',
          },
          rest_seconds: 90,
          warmup_rest_seconds: 60,
          instructions: 'Chosen cue',
          sets: [
            {
              target_reps: 8,
              target_weight_kg: 40.25,
              target_rpe: 7.5,
              set_type: 'W',
            },
          ],
        },
      ],
    },
  };
}
void test('routine template accepts exact selected portable prescriptions and freezes nested values', () => {
  const value = routineEnvelope();
  const result = parse(value);
  assert.deepEqual(result.review.projection, value.projection);
  assert(Object.isFrozen(result.review.projection.exercises));
  assert.equal(result.review.projection.kind, 'routine_template');
  assert.equal(
    parse({
      ...envelope(),
      projection: {
        schema_version: 1,
        kind: 'routine_template',
        template_version: 1,
        exercises: [],
      },
    }).review.projection.kind,
    'routine_template',
  );
});
void test('routine template rejects private and performed fields at every boundary', () => {
  for (const key of [
    'id',
    'local_id',
    'user_id',
    'binding_id',
    'folder',
    'notes',
    'completed_at',
    'is_completed',
    'weight_kg',
    'reps',
    'hr',
    'gps',
    'verified',
  ]) {
    const value = routineEnvelope(),
      row = value.projection.exercises[0];
    assert(row);
    rejected({
      ...value,
      projection: { ...value.projection, [key]: 'PRIVATE' },
    });
    rejected({
      ...value,
      projection: {
        ...value.projection,
        exercises: [{ ...row, [key]: 'PRIVATE' }],
      },
    });
    rejected({
      ...value,
      projection: {
        ...value.projection,
        exercises: [
          { ...row, definition: { ...row.definition, [key]: 'PRIVATE' } },
        ],
      },
    });
    rejected({
      ...value,
      projection: {
        ...value.projection,
        exercises: [{ ...row, sets: [{ ...row.sets[0], [key]: 'PRIVATE' }] }],
      },
    });
  }
});
void test('routine template rejects incompatible versions, coercion, nulls and expanded bounds', () => {
  const value = routineEnvelope(),
    row = value.projection.exercises[0];
  assert(row);
  for (const change of [
    { schema_version: 2 },
    { template_version: '1' },
    { template_version: 2 },
    { title: null },
    { instructions: '' },
    { exercises: null },
  ]) {
    rejected({ ...value, projection: { ...value.projection, ...change } });
  }
  for (const change of [
    { target_reps: 1.5 },
    { target_reps: -1 },
    { target_reps: 10001 },
    { target_weight_kg: '40' },
    { target_weight_kg: -1 },
    { target_weight_kg: 10001 },
    { target_rpe: 11 },
    { target_rpe: null },
    { set_type: 'completed' },
    {},
  ]) {
    rejected({
      ...value,
      projection: {
        ...value.projection,
        exercises: [{ ...row, sets: [change] }],
      },
    });
  }
  rejected({
    ...value,
    projection: {
      ...value.projection,
      exercises: Array.from({ length: 101 }, () => row),
    },
  });
  rejected({
    ...value,
    projection: {
      ...value.projection,
      exercises: Array.from({ length: 4 }, () => ({
        ...row,
        sets: Array.from({ length: 100 }, () => ({ target_reps: 1 })),
      })),
    },
  });
  rejected({
    ...value,
    projection: {
      ...value.projection,
      exercises: [
        row,
        {
          ...row,
          definition: { ...row.definition, label: 'Changed definition' },
        },
      ],
    },
  });
});

void test('activity review accepts chosen SI fields and rejects private streams and false evidence', () => {
  const projection = {
    schema_version: 1,
    kind: 'activity_summary',
    metrics_version: 'activity-elapsed-distance-v1',
    evidence_class: 'self_claimed',
    title: 'Chosen ride',
    sport: 'cycling',
    local_date: '2028-02-29',
    duration_seconds: 3600,
    distance_meters: 12345.75,
  };
  const result = parse({ ...envelope(), projection });
  assert.deepEqual(result.review.projection, projection);
  for (const change of [
    { health_activity_id: 'PRIVATE' },
    { start_time: 'PRIVATE' },
    { hr_zone_data: [] },
    { gps: [] },
    { route: [] },
    { calories: 1 },
    { working_set_count: 1 },
    { exercise_references: [] },
    { evidence_class: 'verified' },
    { metrics_version: 'external-load-volume-v1' },
    { local_date: '2026-02-29' },
    { duration_seconds: 1.5 },
    { duration_seconds: 604801 },
    { distance_meters: -1 },
    { distance_meters: 100000001 },
    { distance_meters: '12' },
    { distance_meters: null },
    { title: null },
  ])
    rejected({ ...envelope(), projection: { ...projection, ...change } });
});
