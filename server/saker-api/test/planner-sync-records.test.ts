import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  plannerSyncEntityTypes,
  type PlannerSyncEntityType,
} from '../src/planner-sync-fields.js';
import { assertPlannerCanonicalRecord } from '../src/planner-sync-validation.js';

type JsonObject = Record<string, unknown>;
const fixtures = JSON.parse(
  readFileSync(
    new URL(
      '../../../test/fixtures/planner_sync_records.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Record<PlannerSyncEntityType, JsonObject>;
const fixture = (type: PlannerSyncEntityType) =>
  structuredClone(fixtures[type]);
const validate = (type: PlannerSyncEntityType, value: JsonObject) =>
  assertPlannerCanonicalRecord(type, value.sync_id as string, 2, value);
const data = (value: JsonObject) => value.data as JsonObject;

for (const type of plannerSyncEntityTypes) {
  void test('complete shared Flutter fixture: ' + type, () => {
    const value = fixture(type);
    const before = structuredClone(value);
    validate(type, value);
    assert.deepEqual(value, before);
  });
}
void test('partial nullable fields, ownership injection and invalid lifecycle fail', () => {
  const cases: ((value: JsonObject) => void)[] = [
    (v) => {
      Reflect.deleteProperty(data(v), 'notes');
    },
    (v) => {
      data(v).user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    },
    (v) => {
      v.server_version = 3;
    },
    (v) => {
      data(v).scheduled_date = '2026-02-30';
    },
    (v) => {
      data(v).day_of_week = 7;
    },
    (v) => {
      data(v).created_at = '2026-03-08T01:30:00';
    },
    (v) => {
      data(v).source_template_id = v.sync_id;
    },
    (v) => {
      data(v).superseded_at = '2026-03-08T01:30:00Z';
    },
    (v) => {
      data(v).completed_workout_id = v.sync_id;
    },
  ];
  for (const mutate of cases) {
    const value = fixture('planned_workout');
    mutate(value);
    assert.throws(() => validate('planned_workout', value), RangeError);
  }
});
void test('children retain duplicate positions but reject duplicate identities or foreign parents', () => {
  for (const mode of [0, 1, 2, 3]) {
    const value = fixture('planned_workout');
    const root = data(value);
    const steps = root.planned_workout_steps as JsonObject[];
    const exercises = root.planned_workout_exercises as JsonObject[];
    const sets = exercises[0]?.planned_workout_sets as JsonObject[];
    const first = steps[0];
    const last = steps[1];
    const firstSet = sets[0];
    const lastSet = sets[1];
    assert.ok(first && last && firstSet && lastSet);
    switch (mode) {
      case 0:
        first.planned_workout_id = last.id;
        break;
      case 1:
        first.id = firstSet.id;
        break;
      case 2:
        firstSet.legacy_id = lastSet.legacy_id;
        break;
      case 3:
        firstSet.planned_workout_exercise_id = root.id;
        break;
    }
    assert.throws(() => validate('planned_workout', value), RangeError);
  }
});
void test('recovery compares microseconds and keeps native UUID provenance', () => {
  const value = fixture('recovery_session');
  const root = data(value);
  root.started_at = '2026-03-08T01:30:00.123456-05:00';
  root.ended_at = '2026-03-08T06:30:00.123457Z';
  root.duration_seconds = 1;
  validate('recovery_session', value);
  root.ended_at = root.started_at;
  assert.throws(() => validate('recovery_session', value), RangeError);
  root.ended_at = '2026-03-08T06:30:00.123457Z';
  root.legacy_id = fixtures.planned_workout.sync_id;
  assert.throws(() => validate('recovery_session', value), RangeError);
});
void test('arbitrary retained JSON must remain finite and bounded', () => {
  for (const bad of [Number.NaN, Infinity, undefined]) {
    const value = fixture('planned_workout');
    (data(value).session_snapshot as JsonObject).bad = bad;
    assert.throws(() => validate('planned_workout', value), RangeError);
  }
});
