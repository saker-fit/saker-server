import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateCustomExerciseCommand } from '../src/custom-exercise-sync.js';
import type { SyncCommand } from '../src/protocol.js';
const id = '0198b7f6-4d2a-7a8b-8c9d-000000000003';
function command(): SyncCommand {
  return {
    operation_id: '0198b7f6-4d2a-7a8b-8c9d-000000000001',
    device_id: '0198b7f6-4d2a-7a8b-8c9d-000000000002',
    entity_type: 'custom_exercise',
    entity_id: id,
    command: 'create_custom_exercise',
    base_version: 0,
    payload_version: 1,
    created_at: '2026-10-26T12:00:00Z',
    payload: {
      id,
      slug: 'private-press',
      canonical_name: 'Private Press',
      equipment: 'Barbell',
      primary_muscle: 'Chest',
      secondary_muscles: ['Triceps'],
      movement_pattern: 'Horizontal Push',
      plane_of_motion: 'Sagittal',
      laterality: 'Bilateral',
      logged_metrics: ['weight', 'reps'],
      variation: null,
      position: null,
      grip: null,
    },
  };
}
void test('accepts complete private definition without rewriting caller input', () => {
  const c = command();
  const before = JSON.stringify(c);
  validateCustomExerciseCommand(c);
  assert.equal(JSON.stringify(c), before);
});
void test('refuses ownership, source metadata, unknown choices and malformed arrays', () => {
  for (const patch of [
    { user_id: id },
    { source: 'spoofed' },
    { logged_metrics: [] },
    { logged_metrics: ['unknown'] },
    { secondary_muscles: ['Chest'] },
    { equipment: 'unrecognized' },
    { slug: 'Bad Slug' },
    { canonical_name: '   ' },
    { id: '0198b7f6-4d2a-7a8b-8c9d-000000000009' },
    { grip: 7 },
    { secondary_muscles: 'Triceps' },
  ])
    assert.throws(() =>
      validateCustomExerciseCommand({
        ...command(),
        payload: { ...command().payload, ...patch },
      }),
    );
});
void test('delete accepts only stable identity', () => {
  validateCustomExerciseCommand({
    ...command(),
    command: 'delete_custom_exercise',
    payload: { id },
  });
  assert.throws(() =>
    validateCustomExerciseCommand({
      ...command(),
      command: 'delete_custom_exercise',
    }),
  );
});
