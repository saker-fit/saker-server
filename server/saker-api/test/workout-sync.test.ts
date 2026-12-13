import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateWorkoutCommand } from '../src/workout-sync.js';
import { isOffsetTimestamp } from '../src/validation.js';
import type { SyncCommand } from '../src/protocol.js';
const id = (n: number) =>
  `0198b7f6-4d2a-7a8b-8c9d-${String(n).padStart(12, '0')}`;
function command(): SyncCommand {
  return {
    operation_id: id(1),
    device_id: id(2),
    entity_type: 'workout',
    entity_id: id(3),
    command: 'create_workout',
    base_version: 0,
    payload_version: 1,
    created_at: '2026-10-26T12:00:00Z',
    payload: {
      id: id(3),
      name: 'Private workout',
      workout_date: '2026-10-26',
      duration_seconds: 120,
      notes: 'Private notes',
      logged_at: '2026-10-26T12:00:00Z',
      completion_status: 'finalized',
      metrics_sync_state: 'unavailable',
      hr_sample_count: 0,
      exercises: [
        {
          id: id(4),
          exercise_id: id(7),
          exercise_name: 'Press',
          equipment: 'Barbell',
          variation: '',
          position: '',
          grip: '',
          notes: '',
          sets: [
            {
              id: id(5),
              set_number: 1,
              reps: 8,
              weight_kg: 40,
              entered_weight: 40,
              entered_unit: 'kg',
              is_completed: true,
              notes: '',
              calculator_version: 1,
              equipment_snapshot: { display_name: 'Historical bar' },
              calculation_snapshot: { effective: 40 },
            },
          ],
        },
      ],
    },
  };
}
void test('accepts an atomic workout preserving sets, SI input and calibration', () => {
  const c = command();
  const before = JSON.stringify(c);
  validateWorkoutCommand(c, isOffsetTimestamp);
  assert.equal(JSON.stringify(c), before);
});
void test('refuses duplicate identities across header, exercises and sets', () => {
  const c = command();
  const ex = (c.payload.exercises as Record<string, unknown>[])[0];
  assert.ok(ex);
  ex.id = c.entity_id;
  assert.throws(() => validateWorkoutCommand(c, isOffsetTimestamp));
});
void test('refuses impossible civil dates, timestamps and unsupported payload versions', () => {
  for (const payload of [
    { ...command().payload, workout_date: '2026-02-30' },
    { ...command().payload, logged_at: '2026-02-30T12:00:00Z' },
  ])
    assert.throws(() =>
      validateWorkoutCommand({ ...command(), payload }, isOffsetTimestamp),
    );
  assert.throws(() =>
    validateWorkoutCommand(
      { ...command(), payload_version: 2 },
      isOffsetTimestamp,
    ),
  );
});
void test('refuses ownership, arbitrary fields and wrong aggregate identity', () => {
  for (const payload of [
    { ...command().payload, user_id: id(8) },
    { ...command().payload, unknown: true },
    { ...command().payload, id: id(9) },
  ])
    assert.throws(() =>
      validateWorkoutCommand({ ...command(), payload }, isOffsetTimestamp),
    );
});
void test('delete carries only its original stable identity', () => {
  validateWorkoutCommand(
    {
      ...command(),
      command: 'delete_workout',
      base_version: 2,
      payload: { id: id(3) },
    },
    isOffsetTimestamp,
  );
  assert.throws(() =>
    validateWorkoutCommand(
      { ...command(), command: 'delete_workout' },
      isOffsetTimestamp,
    ),
  );
});
