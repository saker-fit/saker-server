import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validatePlannerCommand } from '../src/planner-sync.js';
import { isOffsetTimestamp } from '../src/validation.js';
import type { SyncCommand } from '../src/protocol.js';
const plan = '0198b7f6-4d2a-7a8b-8c9d-000000000003';
const workout = '0198b7f6-4d2a-7a8b-8c9d-000000000004';
function command(): SyncCommand {
  return {
    operation_id: '0198b7f6-4d2a-7a8b-8c9d-000000000001',
    device_id: '0198b7f6-4d2a-7a8b-8c9d-000000000002',
    entity_type: 'planned_workout',
    entity_id: plan,
    command: 'complete_planned_workout',
    base_version: 3,
    payload_version: 1,
    created_at: '2026-10-28T12:00:00Z',
    payload: {
      intent: {
        plan_id: plan,
        requested_id: plan,
        workout_id: workout,
        health_activity_id: null,
      },
      effects: [
        { entity_type: 'planned_workout', entity_id: plan, base_version: 3 },
        { entity_type: 'workout', entity_id: workout, base_version: 7 },
      ],
    },
  };
}
void test('planner completion carries both conditional identities without replacing private records', () => {
  const value = command();
  const before = structuredClone(value);
  validatePlannerCommand(value, isOffsetTimestamp);
  assert.deepEqual(value, before);
  for (const payload of [
    {
      ...value.payload,
      effects: (value.payload.effects as unknown[]).slice(0, 1),
    },
    {
      ...value.payload,
      intent: {
        ...(value.payload.intent as object),
        session_snapshot: { forged: true },
      },
    },
    {
      ...value.payload,
      effects: [
        ...(value.payload.effects as unknown[]),
        ...(value.payload.effects as unknown[]),
      ],
    },
    {
      ...value.payload,
      effects: [
        { entity_type: 'planned_workout', entity_id: plan, base_version: 4 },
        (value.payload.effects as unknown[])[1],
      ],
    },
  ])
    assert.throws(() =>
      validatePlannerCommand({ ...value, payload }, isOffsetTimestamp),
    );
});
void test('planner rejects a conflicting activity kind and foreign authority fields', () => {
  const value = command();
  for (const patch of [
    { health_activity_id: 12 },
    { user_id: plan },
    { workout_id: 'not-qualified' },
    { requested_id: null },
  ])
    assert.throws(() =>
      validatePlannerCommand(
        {
          ...value,
          payload: {
            ...value.payload,
            intent: { ...(value.payload.intent as object), ...patch },
          },
        },
        isOffsetTimestamp,
      ),
    );
});
void test('schedule civil dates reject rollover and preserve recurring swap dates', () => {
  const value: SyncCommand = {
    ...command(),
    command: 'swap_planned_workouts',
    payload: {
      intent: {
        a_id: plan,
        b_id: workout,
        permanent: false,
        a_date: '2026-03-08',
        b_date: '2026-03-09',
      },
      effects: [
        { entity_type: 'planned_workout', entity_id: plan, base_version: 3 },
        { entity_type: 'planned_workout', entity_id: workout, base_version: 7 },
      ],
    },
  };
  validatePlannerCommand(value, isOffsetTimestamp);
  assert.throws(() =>
    validatePlannerCommand(
      {
        ...value,
        payload: {
          ...value.payload,
          intent: { ...(value.payload.intent as object), a_date: '2026-02-30' },
        },
      },
      isOffsetTimestamp,
    ),
  );
});
void test('recovery accepts exact microsecond intervals and rejects reversed instants across offsets', () => {
  const value: SyncCommand = {
    ...command(),
    entity_type: 'recovery_session',
    entity_id: workout,
    base_version: 0,
    command: 'log_recovery_session',
    payload: {
      intent: {
        session_id: workout,
        request_id: plan,
        recovery_type: 'stretch',
        started_at: '2026-10-28T12:00:00.000001Z',
        ended_at: '2026-10-28T12:00:00.000002Z',
        source: 'manual_unscheduled',
        plan_id: null,
        notes: null,
        temperature_celsius: null,
      },
      effects: [
        {
          entity_type: 'recovery_session',
          entity_id: workout,
          base_version: 0,
        },
      ],
    },
  };
  validatePlannerCommand(value, isOffsetTimestamp);
  assert.throws(() =>
    validatePlannerCommand(
      {
        ...value,
        payload: {
          ...value.payload,
          intent: {
            ...(value.payload.intent as object),
            ended_at: '2026-10-28T12:00:00.000002+01:00',
          },
        },
      },
      isOffsetTimestamp,
    ),
  );
});

const restoreProgram = '0198b7f6-4d2a-7a8b-8c9d-000000000010';
function restoreCommand(intent: Record<string, unknown>): SyncCommand {
  return {
    operation_id: '0198b7f6-4d2a-7a8b-8c9d-000000000001',
    device_id: '0198b7f6-4d2a-7a8b-8c9d-000000000002',
    entity_type: 'training_program',
    entity_id: restoreProgram,
    command: 'restore_training_program',
    base_version: 0,
    payload_version: 1,
    created_at: '2026-10-28T12:00:00Z',
    payload: {
      intent,
      effects: [
        {
          entity_type: 'training_program',
          entity_id: restoreProgram,
          base_version: 0,
        },
      ],
    },
  };
}
const programIntent = {
  program_id: restoreProgram,
  name: 'Block',
  description: null,
  is_active: true,
  start_date: '2026-05-04',
  current_phase: null,
  phase_schedule: [],
};
void test('restore commands create one exact new identity', () => {
  validatePlannerCommand(restoreCommand(programIntent), isOffsetTimestamp);
  for (const bad of [
    { ...restoreCommand(programIntent), base_version: 1 },
    restoreCommand({ ...programIntent, user_id: plan }),
    restoreCommand({ ...programIntent, program_id: plan }),
    restoreCommand({ ...programIntent, name: '' }),
    restoreCommand({ ...programIntent, start_date: 'soon' }),
    restoreCommand({ ...programIntent, phase_schedule: {} }),
  ])
    assert.throws(() => {
      validatePlannerCommand(bad, isOffsetTimestamp);
    });
  const extra = restoreCommand(programIntent);
  (extra.payload as { effects: unknown[] }).effects.push({
    entity_type: 'workout',
    entity_id: workout,
    base_version: 1,
  });
  assert.throws(() => {
    validatePlannerCommand(extra, isOffsetTimestamp);
  });
});
void test('a restored plan refuses an unknown child field', () => {
  const intent = {
    plan_id: plan,
    program_id: null,
    name: 'Day',
    workout_type: 'lifting',
    scheduled_date: null,
    day_of_week: null,
    sort_order: 0,
    duration_minutes: null,
    notes: null,
    target_distance_m: null,
    target_pace_sec_per_km: null,
    target_hr_zone: null,
    is_completed: false,
    is_skipped: false,
    is_current: true,
    steps: [],
    exercises: [
      {
        exercise_id: null,
        user_exercise_id: workout,
        exercise_name: 'Squat',
        order_index: 0,
        rest_timer_seconds: null,
        warmup_rest_timer_seconds: null,
        target_sets: 3,
        target_reps: 5,
        notes: null,
        sets: [
          {
            set_number: 1,
            target_reps: 5,
            target_weight_kg: 100,
            target_rpe: null,
            set_type: null,
            target_duration_seconds: null,
          },
        ],
      },
    ],
  };
  const build = (value: Record<string, unknown>): SyncCommand => ({
    ...restoreCommand(value),
    entity_type: 'planned_workout',
    entity_id: plan,
    command: 'restore_planned_workout',
    payload: {
      intent: value,
      effects: [
        { entity_type: 'planned_workout', entity_id: plan, base_version: 0 },
      ],
    },
  });
  validatePlannerCommand(build(intent), isOffsetTimestamp);
  assert.throws(() => {
    validatePlannerCommand(
      build({
        ...intent,
        exercises: [{ ...intent.exercises[0], owner_id: plan }],
      }),
      isOffsetTimestamp,
    );
  });
});

void test('a restored plan keeps a rep range top and still refuses a bad one', () => {
  const set = {
    set_number: 1,
    target_reps: 8,
    target_weight_kg: 60,
    target_rpe: null,
    set_type: null,
    target_duration_seconds: null,
  };
  const intent = (sets: unknown[]) => ({
    plan_id: plan,
    program_id: null,
    name: 'Day',
    workout_type: 'lifting',
    scheduled_date: null,
    day_of_week: null,
    sort_order: 0,
    duration_minutes: null,
    notes: null,
    target_distance_m: null,
    target_pace_sec_per_km: null,
    target_hr_zone: null,
    is_completed: false,
    is_skipped: false,
    is_current: true,
    steps: [],
    exercises: [
      {
        exercise_id: null,
        user_exercise_id: workout,
        exercise_name: 'Bench',
        order_index: 0,
        rest_timer_seconds: null,
        warmup_rest_timer_seconds: null,
        target_sets: 1,
        target_reps: 8,
        notes: null,
        sets,
      },
    ],
  });
  const build = (value: Record<string, unknown>): SyncCommand => ({
    ...restoreCommand(value),
    entity_type: 'planned_workout',
    entity_id: plan,
    command: 'restore_planned_workout',
    payload: {
      intent: value,
      effects: [
        { entity_type: 'planned_workout', entity_id: plan, base_version: 0 },
      ],
    },
  });
  validatePlannerCommand(build(intent([set])), isOffsetTimestamp);
  validatePlannerCommand(
    build(intent([{ ...set, target_reps_max: 12 }])),
    isOffsetTimestamp,
  );
  assert.throws(() =>
    validatePlannerCommand(
      build(intent([{ ...set, target_reps_max: 'twelve' }])),
      isOffsetTimestamp,
    ),
  );
});
