import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateRoutineCommand } from '../src/routine-sync.js';
import { isOffsetTimestamp } from '../src/validation.js';
import type { SyncCommand } from '../src/protocol.js';
const id = '0198b7f6-4d2a-7a8b-8c9d-000000000003';
function command(): SyncCommand {
  return {
    operation_id: '0198b7f6-4d2a-7a8b-8c9d-000000000001',
    device_id: '0198b7f6-4d2a-7a8b-8c9d-000000000002',
    entity_type: 'routine',
    entity_id: id,
    command: 'create_routine',
    base_version: 0,
    payload_version: 1,
    created_at: '2026-10-26T12:00:00Z',
    payload: {
      id,
      name: 'Private prescription',
      folder: 'Strength',
      sort_order: 2,
      private_instructions: 'Owner instructions',
      exercises: [
        {
          id: '0198b7f6-4d2a-7a8b-8c9d-000000000004',
          exercise_id: '0198b7f6-4d2a-7a8b-8c9d-000000000005',
          exercise_name: 'Press',
          equipment: 'Barbell',
          order: 0,
          rest_timer_seconds: 90,
          warmup_rest_timer_seconds: 60,
          target_sets: 3,
          target_reps: 8,
          notes: 'Private note',
          sets: [
            {
              id: '0198b7f6-4d2a-7a8b-8c9d-000000000006',
              set_number: 1,
              target_reps: 8,
              target_weight_kg: 40,
              target_rpe: 8,
              set_type: 'W',
            },
          ],
        },
      ],
    },
  };
}
void test('complete private prescription and explicit instruction clearing preserve caller bytes', () => {
  for (const c of [
    command(),
    {
      ...command(),
      payload: { ...command().payload, private_instructions: null },
    },
  ]) {
    const original = structuredClone(c);
    validateRoutineCommand(c, isOffsetTimestamp);
    assert.deepEqual(c, original);
  }
  const old = command();
  const payload = { ...old.payload };
  delete payload.private_instructions;
  validateRoutineCommand({ ...old, payload }, isOffsetTimestamp);
});
void test('routine domain cannot set ownership, sharing or imported template authority', () => {
  for (const patch of [
    { user_id: id },
    { is_shared: true },
    { local_template_origin: { id } },
    { id: '0198b7f6-4d2a-7a8b-8c9d-000000000009' },
    { sort_order: -1 },
  ])
    assert.throws(() =>
      validateRoutineCommand(
        { ...command(), payload: { ...command().payload, ...patch } },
        isOffsetTimestamp,
      ),
    );
});
void test('aggregate refuses reused child identities and mixed catalog references', () => {
  const c = command();
  const ex = (c.payload.exercises as Record<string, unknown>[])[0];
  assert(ex);
  for (const patch of [
    { id },
    { user_exercise_id: id },
    {
      sets: [
        { id: ex.id, set_number: 1, target_reps: 8, target_weight_kg: 40 },
      ],
    },
  ])
    assert.throws(() =>
      validateRoutineCommand(
        { ...c, payload: { ...c.payload, exercises: [{ ...ex, ...patch }] } },
        isOffsetTimestamp,
      ),
    );
});
void test('delete carries only its stable routine identity', () => {
  validateRoutineCommand(
    { ...command(), command: 'delete_routine', payload: { id } },
    isOffsetTimestamp,
  );
  assert.throws(() =>
    validateRoutineCommand(
      { ...command(), command: 'delete_routine' },
      isOffsetTimestamp,
    ),
  );
});
