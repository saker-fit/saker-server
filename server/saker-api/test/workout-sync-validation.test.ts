import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import { ApiError } from '../src/errors.js';
import { isOffsetTimestamp } from '../src/validation.js';
import {
  validateWorkoutCommandStructure,
  workoutSyncEntityTypes,
  type WorkoutSyncEntityType,
} from '../src/workout-sync-validation.js';

// Exported from the current P7 typed codecs; equipment placeholders replaced
// with valid UUIDs. Repeated catalog IDs and equal set numbers are intentional.
const examples = JSON.parse(
  readFileSync(
    new URL('./fixtures/p7-workout-command-examples.json', import.meta.url),
    'utf8',
  ),
) as Record<WorkoutSyncEntityType, Record<string, unknown>>;
const clone = (type: WorkoutSyncEntityType): Record<string, unknown> =>
  structuredClone(examples[type]);
function check(
  type: WorkoutSyncEntityType,
  payload: unknown,
  command = 'create_' + type,
): void {
  validateWorkoutCommandStructure({
    entityType: type,
    entityId: examples[type].id as string,
    command,
    payloadVersion: 1,
    payload,
    isOffsetTimestamp,
  });
}
function invalid(operation: () => void): void {
  assert.throws(
    operation,
    (error: unknown) =>
      error instanceof ApiError && error.code === 'invalid_batch',
  );
}
function child(
  payload: Record<string, unknown>,
  index: number,
): Record<string, unknown> {
  const result = (payload.exercises as Record<string, unknown>[])[index];
  assert.ok(result);
  return result;
}
function set(
  payload: Record<string, unknown>,
  exerciseIndex = 0,
): Record<string, unknown> {
  const result = (
    child(payload, exerciseIndex).sets as Record<string, unknown>[]
  )[0];
  assert.ok(result);
  return result;
}

void describe('P8 whole-aggregate command contract', () => {
  for (const type of workoutSyncEntityTypes) {
    void test(type + ' preserves the actual P7 command shape', () => {
      const payload = clone(type);
      const before = structuredClone(payload);
      check(type, payload);
      check(type, payload, 'update_' + type);
      check(type, { id: payload.id }, 'delete_' + type);
      assert.deepEqual(payload, before);
    });
    void test(
      type + ' rejects ownership, server fields, and inconsistent identity',
      () => {
        for (const field of [
          'user_id',
          'data_space_id',
          'is_shared',
          'server_version',
          'created_at',
        ]) {
          invalid(() => check(type, { ...clone(type), [field]: 'untrusted' }));
        }
        invalid(() =>
          check(type, {
            ...clone(type),
            id: '01994561-1223-7444-8555-000000000099',
          }),
        );
        invalid(() =>
          check(
            type,
            { id: examples[type].id, notes: 'hidden write' },
            'delete_' + type,
          ),
        );
        invalid(() => check(type, clone(type), 'create_weight_entry'));
      },
    );
  }
  void test('rejects malformed or duplicate child identity while preserving array order', () => {
    for (const type of ['workout', 'routine'] as const) {
      const bad = clone(type);
      child(bad, 1).id = child(bad, 0).id;
      invalid(() => check(type, bad));
      const moved = clone(type);
      set(moved, 1).id = set(moved, 0).id;
      invalid(() => check(type, moved));
      const missing = clone(type);
      delete child(missing, 0).sets;
      invalid(() => check(type, missing));
    }
  });
  void test('rejects impossible dates and offset-free historical timestamps', () => {
    invalid(() =>
      check('workout', { ...clone('workout'), workout_date: '2026-02-29' }),
    );
    invalid(() =>
      check('workout', {
        ...clone('workout'),
        logged_at: '2026-09-13T00:01:02',
      }),
    );
    const bad = clone('workout');
    set(bad).logged_at = '2026-04-31T00:00:00Z';
    invalid(() => check('workout', bad));
  });
  void test('rejects invalid equipment UUIDs and global/custom reference ambiguity', () => {
    const bad = clone('workout');
    set(bad).equipment_instance_id = 'not-a-uuid';
    invalid(() => check('workout', bad));
    const ambiguous = clone('workout');
    child(ambiguous, 0).local_custom_exercise_id = examples.custom_exercise.id;
    invalid(() => check('workout', ambiguous));
  });
  void test('rejects non-finite, lossy, and structurally invalid set values', () => {
    for (const [field, value] of [
      ['reps', 2.5],
      ['weight_kg', Number.NaN],
      ['is_completed', 1],
      ['equipment_snapshot', []],
      ['calculator_version', Number.MAX_SAFE_INTEGER + 1],
    ] as const) {
      const bad = clone('workout');
      set(bad)[field] = value;
      invalid(() => check('workout', bad));
    }
  });
  void test('requires explicit editable custom definition fields', () => {
    const missing = clone('custom_exercise');
    delete missing.logged_metrics;
    invalid(() => check('custom_exercise', missing));
    invalid(() =>
      check('custom_exercise', {
        ...clone('custom_exercise'),
        secondary_muscles: [42],
      }),
    );
  });
  void test('rejects unsupported payload versions', () => {
    invalid(() =>
      validateWorkoutCommandStructure({
        entityType: 'workout',
        entityId: examples.workout.id as string,
        command: 'create_workout',
        payloadVersion: 2,
        payload: clone('workout'),
        isOffsetTimestamp,
      }),
    );
  });
});
