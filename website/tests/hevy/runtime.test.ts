import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { auditHevyMappings } from '../../lib/hevy/audit.ts';
import {
  buildHevyImportExercisePayload,
  buildHevyImportSetPayload,
  classifyHevyExerciseTitle,
  createHevyCatalogModel,
  verifyHevyCatalogCompatibility,
} from '../../lib/hevy/runtime.ts';
import { HEVY_EXERCISE_RESOLUTION_MAP } from '../../builder/hevyExerciseMap.ts';
import type { ExerciseCandidate, HevyExerciseMeta } from '../../lib/hevy/types.ts';

const CURATED_EXPECTATIONS: Array<[string, string]> = [
  ['Air Bike', 'c7b6a639-544d-4053-ac35-05750db69f6b'],
  ['Cycling', '9998ef74-b682-4527-a0b0-23f6885225a2'],
  ['Farmers Walk', '9d04b17b-1c43-4724-9840-a2b432b4abe3'],
  ['Goblet Squat', '3eccf672-37b7-4015-aa9b-492f9c449e27'],
  ['Incline Chest Press (Machine)', '464b4144-6af6-4d4f-b25c-638aaa6d2cf1'],
  ['Running', 'c2ebe7e4-91bb-4352-9622-9c91306f50dd'],
  ['Single Leg Hip Thrust', '541131b0-34a7-50a9-b83e-763d18fa516f'],
  ['Single Leg Standing Calf Raise', 'dd4f8d39-a084-5ad5-a89b-2b60079a1378'],
  ['Sumo Deadlift', 'b4b1951a-908e-4df0-b5f4-1e0ec599c1a5'],
];

function readJsonFixture<T>(relativePath: string): T {
  return JSON.parse(
    fs.readFileSync(new URL(`./fixtures/${relativePath}`, import.meta.url), 'utf8'),
  ) as T;
}

const SYNTHETIC_AMBIGUOUS_TITLE = 'Synthetic Ambiguous Title';

async function createSyntheticAmbiguousModel() {
  return createHevyCatalogModel([
    {
      id: 'synthetic-a',
      canonical_name: 'Synthetic Movement A',
      variation: 'Base',
      equipment: 'Bodyweight',
      search_aliases: [SYNTHETIC_AMBIGUOUS_TITLE],
      movement_pattern: 'Isolation',
    },
    {
      id: 'synthetic-b',
      canonical_name: 'Synthetic Movement B',
      variation: 'Base',
      equipment: 'Bodyweight',
      search_aliases: [SYNTHETIC_AMBIGUOUS_TITLE],
      movement_pattern: 'Isolation',
    },
  ]);
}

test('runtime catalog compatibility check passes against the committed fixture catalog', async () => {
  const catalog = readJsonFixture<ExerciseCandidate[]>('catalogExercises.json');
  const model = await createHevyCatalogModel(catalog);
  const compatibility = verifyHevyCatalogCompatibility(model);

  assert.equal(compatibility.ok, true);
  assert.equal(compatibility.catalogChanged, false);
  assert.deepEqual(compatibility.missingSentinelIds, []);
});

test('added catalog exercises do not stop an import or change mapped titles', async () => {
  const catalog = readJsonFixture<ExerciseCandidate[]>('catalogExercises.json');
  const model = await createHevyCatalogModel([
    ...catalog,
    {
      id: '5b421ac6-c948-5d61-8576-83664f3e60b8',
      canonical_name: 'Nordic Curl',
      variation: null,
      equipment: 'Bodyweight',
      search_aliases: [],
      movement_pattern: null,
    },
  ]);
  const compatibility = verifyHevyCatalogCompatibility(model);

  assert.equal(compatibility.ok, true);
  assert.equal(compatibility.catalogChanged, true);
  for (const [title, exerciseId] of Object.entries(HEVY_EXERCISE_RESOLUTION_MAP)) {
    assert.equal(classifyHevyExerciseTitle(title, model).exerciseId, exerciseId, title);
  }
});

test('a mapped exercise missing from the live catalog is never imported to its old id', async () => {
  const catalog = readJsonFixture<ExerciseCandidate[]>('catalogExercises.json');
  const removedId = HEVY_EXERCISE_RESOLUTION_MAP['Goblet Squat'];
  const model = await createHevyCatalogModel(catalog.filter((row) => row.id !== removedId));

  assert.equal(verifyHevyCatalogCompatibility(model).ok, true);
  const payload = buildHevyImportExercisePayload({
    title: 'Goblet Squat', orderIndex: 0, notes: '', sets: [], meta: undefined, model,
  });
  assert.notEqual(payload.exercise_id, removedId);
  if (payload.resolution_status !== 'resolved') {
    assert.equal(payload.unresolved_custom?.canonical_name, 'Goblet Squat');
  }
});

test('an empty exercise catalog stops the import', async () => {
  assert.equal(verifyHevyCatalogCompatibility(await createHevyCatalogModel([])).ok, false);
});

test('strict runtime resolution resolves the committed catalog baseline and still detects ambiguity', async () => {
  const catalog = readJsonFixture<ExerciseCandidate[]>('catalogExercises.json');
  const hevyTemplates = readJsonFixture<Array<{ title: string; meta: HevyExerciseMeta }>>(
    'hevyExercises.json',
  );
  const snapshot = readJsonFixture<{ generatedAt: string; catalogSha256: string }>(
    'hevyAuditSnapshot.json',
  );

  const audit = auditHevyMappings({
    templates: hevyTemplates,
    catalogExercises: catalog,
    currentResolutionMap: HEVY_EXERCISE_RESOLUTION_MAP,
    catalogSha256: snapshot.catalogSha256,
    generatedAt: snapshot.generatedAt,
  });
  const model = await createHevyCatalogModel(catalog);
  const syntheticAmbiguousModel = await createSyntheticAmbiguousModel();

  const uniqueTitle = audit.reviewRows.find((row) => row.bucket === 'unique_direct_match')?.title;

  assert.ok(uniqueTitle, 'Expected at least one unique proof match in the fixture baseline.');

  const uniqueResolution = classifyHevyExerciseTitle(uniqueTitle!, model);
  const ambiguousResolution = classifyHevyExerciseTitle(
    SYNTHETIC_AMBIGUOUS_TITLE,
    syntheticAmbiguousModel,
  );

  assert.equal(uniqueResolution.status, 'resolved');
  assert.ok(uniqueResolution.exerciseId);
  assert.equal(ambiguousResolution.status, 'ambiguous');
  assert.equal(ambiguousResolution.exerciseId, null);
});

test('strict import payloads never create customs for unique proof matches', async () => {
  const catalog = readJsonFixture<ExerciseCandidate[]>('catalogExercises.json');
  const hevyTemplates = readJsonFixture<Array<{ title: string; meta: HevyExerciseMeta }>>(
    'hevyExercises.json',
  );
  const snapshot = readJsonFixture<{ generatedAt: string; catalogSha256: string }>(
    'hevyAuditSnapshot.json',
  );

  const audit = auditHevyMappings({
    templates: hevyTemplates,
    catalogExercises: catalog,
    currentResolutionMap: HEVY_EXERCISE_RESOLUTION_MAP,
    catalogSha256: snapshot.catalogSha256,
    generatedAt: snapshot.generatedAt,
  });
  const model = await createHevyCatalogModel(catalog);
  const syntheticAmbiguousModel = await createSyntheticAmbiguousModel();

  const uniqueTitle = audit.reviewRows.find((row) => row.bucket === 'unique_direct_match')?.title;
  const uniqueMeta = hevyTemplates.find((template) => template.title === uniqueTitle)?.meta;
  const setPayload = [
    buildHevyImportSetPayload({
      setNumber: 1,
      reps: 10,
      weightKg: 45,
      enteredWeight: 100,
      enteredUnit: 'lb',
      durationSeconds: null,
      distanceValue: null,
      distanceUnit: null,
      rpe: 8,
      notes: '',
      setType: 'normal',
    }),
  ];

  const uniqueExercisePayload = buildHevyImportExercisePayload({
    title: uniqueTitle!,
    orderIndex: 0,
    notes: '',
    meta: uniqueMeta,
    model,
    sets: setPayload,
  });
  const ambiguousExercisePayload = buildHevyImportExercisePayload({
    title: SYNTHETIC_AMBIGUOUS_TITLE,
    orderIndex: 1,
    notes: '',
    meta: {
      type: 'reps_only',
      primaryMuscleGroup: 'shoulders',
      equipment: 'none',
      secondaryMuscleGroups: [],
    },
    model: syntheticAmbiguousModel,
    sets: setPayload,
  });

  assert.equal(uniqueExercisePayload.resolution_status, 'resolved');
  assert.ok(uniqueExercisePayload.exercise_id);
  assert.equal(uniqueExercisePayload.unresolved_custom, undefined);

  assert.equal(ambiguousExercisePayload.resolution_status, 'ambiguous');
  assert.equal(ambiguousExercisePayload.exercise_id, undefined);
  assert.ok(ambiguousExercisePayload.unresolved_custom);
  assert.ok(ambiguousExercisePayload.unresolved_custom?.equipment);
});

test('curated Hevy disambiguations resolve to the user-approved catalog rows', async () => {
  const catalog = readJsonFixture<ExerciseCandidate[]>('catalogExercises.json');
  const model = await createHevyCatalogModel(catalog);

  for (const [title, expectedId] of CURATED_EXPECTATIONS) {
    const resolution = classifyHevyExerciseTitle(title, model);
    assert.equal(resolution.status, 'resolved', `Expected curated resolution for ${title}`);
    assert.equal(resolution.exerciseId, expectedId, `Unexpected exercise id for ${title}`);
  }
});

test('Hevy set payload preserves original entered units and unsupported metrics in notes', () => {
  const setPayload = buildHevyImportSetPayload({
    setNumber: 1,
    reps: null,
    weightKg: 45.36,
    enteredWeight: 100,
    enteredUnit: 'lb',
    durationSeconds: 1800,
    distanceValue: 2.25,
    distanceUnit: 'mi',
    rpe: null,
    notes: 'steady pace',
    setType: 'normal',
  });

  assert.equal(setPayload.entered_weight, 100);
  assert.equal(setPayload.entered_unit, 'lb');
  assert.equal(setPayload.weight_kg, 45.36);
  assert.match(setPayload.notes, /steady pace/);
  assert.match(setPayload.notes, /Hevy import metrics: duration 1800s; distance 2\.25 mi/);
});
