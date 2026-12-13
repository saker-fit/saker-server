import { ApiError } from './errors.js';
import type { SyncCommand } from './protocol.js';

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const plannerEntityTypes = [
  'training_program',
  'planned_workout',
  'planned_recovery',
  'recovery_session',
] as const;
export function isPlannerEntity(value: string): boolean {
  return (plannerEntityTypes as readonly string[]).includes(value);
}
const plannerTypes = new Set<string>([...plannerEntityTypes, 'workout']);
type ObjectValue = Record<string, unknown>;

/** Closed mutation intent plus all conditional effects. Canonical private records
 * remain server-owned; a schedule edit cannot replace builder provenance. */
export function validatePlannerCommand(
  command: SyncCommand,
  timestamp: (value: unknown) => boolean,
): void {
  if (
    command.payload_version !== 1 ||
    !plannerTypes.has(command.entity_type) ||
    command.entity_type === 'workout'
  )
    fail();
  const payload = object(command.payload);
  exact(payload, ['intent', 'effects']);
  const intent = object(payload.intent);
  if (
    !Array.isArray(payload.effects) ||
    payload.effects.length < 1 ||
    payload.effects.length > 200
  )
    fail();
  const effects = payload.effects.map(object);
  const seen = new Set<string>();
  for (const effect of effects) {
    exact(effect, ['entity_type', 'entity_id', 'base_version']);
    if (
      typeof effect.entity_type !== 'string' ||
      !plannerTypes.has(effect.entity_type)
    )
      fail();
    identity(effect.entity_id);
    version(effect.base_version);
    const key = effect.entity_type + ':' + effect.entity_id;
    if (seen.has(key)) fail();
    seen.add(key);
  }
  const first = effects[0];
  if (first === undefined) fail();
  if (
    first.entity_type !== command.entity_type ||
    first.entity_id !== command.entity_id ||
    first.base_version !== command.base_version
  )
    fail();
  const requireEffect = (type: string, id: unknown) => {
    identity(id);
    if (!seen.has(type + ':' + id)) fail();
  };
  const requireOnly = (types: readonly string[]) => {
    if (effects.some((e) => !types.includes(e.entity_type as string))) fail();
  };
  const plan = () => requireEffect('planned_workout', intent.plan_id);
  switch (command.command) {
    case 'move_planned_workouts': {
      exact(intent, ['ids', 'target_date']);
      date(intent.target_date);
      const ids = identities(intent.ids);
      if (ids.length !== effects.length) fail();
      for (const id of ids) requireEffect('planned_workout', id);
      break;
    }
    case 'swap_planned_workouts':
      exact(intent, ['a_id', 'b_id', 'permanent', 'a_date', 'b_date']);
      requireOnly(['planned_workout']);
      if (
        effects.length !== 2 ||
        intent.a_id === intent.b_id ||
        typeof intent.permanent !== 'boolean'
      )
        fail();
      requireEffect('planned_workout', intent.a_id);
      requireEffect('planned_workout', intent.b_id);
      if (intent.permanent) {
        if (intent.a_date !== null || intent.b_date !== null) fail();
      } else {
        date(intent.a_date);
        date(intent.b_date);
      }
      break;
    case 'set_planned_workout_skipped':
      exact(intent, ['plan_id', 'skipped']);
      plan();
      requireOnly(['planned_workout', 'workout']);
      if (typeof intent.skipped !== 'boolean') fail();
      break;
    case 'complete_planned_workout':
      exact(intent, [
        'plan_id',
        'requested_id',
        'workout_id',
        'health_activity_id',
      ]);
      plan();
      identity(intent.requested_id);
      requireOnly(['planned_workout', 'workout']);
      if (intent.workout_id !== null)
        requireEffect('workout', intent.workout_id);
      if (intent.health_activity_id !== null) {
        // Only a binding-qualified imported health alias can be sent here. The
        // SQL operation separately proves the activity belongs to auth.uid().
        positiveInteger(intent.health_activity_id);
        if (intent.workout_id !== null) fail();
      }
      break;
    case 'clear_planned_workout_completion':
      exact(intent, ['plan_id']);
      plan();
      requireOnly(['planned_workout', 'workout']);
      break;
    case 'delete_planned_workouts':
      exact(intent, ['ids']);
      requireOnly(['planned_workout', 'workout']);
      for (const id of identities(intent.ids))
        requireEffect('planned_workout', id);
      break;
    case 'set_planned_recovery_completed':
      exact(intent, ['plan_id', 'completed']);
      requireEffect('planned_recovery', intent.plan_id);
      if (effects.length !== 1 || typeof intent.completed !== 'boolean') fail();
      break;
    case 'log_recovery_session':
      exact(intent, [
        'session_id',
        'request_id',
        'recovery_type',
        'started_at',
        'ended_at',
        'source',
        'plan_id',
        'notes',
        'temperature_celsius',
      ]);
      identity(intent.session_id);
      identity(intent.request_id);
      if (
        ![
          'stretch',
          'foam_roll',
          'sauna',
          'cold_plunge',
          'massage',
          'yoga',
        ].includes(intent.recovery_type as string)
      )
        fail();
      if (
        ![
          'timer_planned',
          'timer_manual',
          'manual_planned',
          'manual_unscheduled',
        ].includes(intent.source as string)
      )
        fail();
      requireOnly(['recovery_session', 'planned_recovery']);
      if (intent.plan_id !== null)
        requireEffect('planned_recovery', intent.plan_id);
      if (
        intent.plan_id === null ||
        effects.some((e) => e.entity_type === 'recovery_session')
      )
        requireEffect('recovery_session', intent.session_id);
      recoveryInterval(intent, timestamp);
      break;
    case 'update_recovery_session':
      exact(intent, [
        'session_id',
        'started_at',
        'ended_at',
        'notes',
        'temperature_celsius',
      ]);
      requireEffect('recovery_session', intent.session_id);
      requireOnly(['recovery_session', 'planned_recovery']);
      recoveryInterval(intent, timestamp);
      break;
    case 'delete_recovery_session':
      exact(intent, ['session_id']);
      requireEffect('recovery_session', intent.session_id);
      requireOnly(['recovery_session', 'planned_recovery']);
      break;
    case 'restore_training_program':
      restore(command, effects, 'training_program', intent.program_id);
      exact(intent, [
        'program_id',
        'name',
        'description',
        'is_active',
        'start_date',
        'current_phase',
        'phase_schedule',
      ]);
      label(intent.name);
      textOrNull(intent.description);
      flag(intent.is_active);
      dateOrNull(intent.start_date);
      textOrNull(intent.current_phase);
      if (
        intent.phase_schedule !== null &&
        !Array.isArray(intent.phase_schedule)
      )
        fail();
      break;
    case 'restore_planned_recovery':
      restore(command, effects, 'planned_recovery', intent.plan_id);
      exact(intent, [
        'plan_id',
        'program_id',
        'scheduled_date',
        'day_of_week',
        'sort_order',
        'recovery_type',
        'duration_minutes',
        'notes',
        'is_completed',
      ]);
      identityOrNull(intent.program_id);
      dateOrNull(intent.scheduled_date);
      integerOrNull(intent.day_of_week);
      integerOrNull(intent.sort_order);
      label(intent.recovery_type);
      integerOrNull(intent.duration_minutes);
      textOrNull(intent.notes);
      flag(intent.is_completed);
      break;
    case 'restore_planned_workout':
      restore(command, effects, 'planned_workout', intent.plan_id);
      exact(intent, [
        'plan_id',
        'program_id',
        'name',
        'workout_type',
        'scheduled_date',
        'day_of_week',
        'sort_order',
        'duration_minutes',
        'notes',
        'target_distance_m',
        'target_pace_sec_per_km',
        'target_hr_zone',
        'is_completed',
        'is_skipped',
        'is_current',
        'steps',
        'exercises',
      ]);
      identityOrNull(intent.program_id);
      label(intent.name);
      label(intent.workout_type);
      dateOrNull(intent.scheduled_date);
      for (const value of [
        intent.day_of_week,
        intent.sort_order,
        intent.duration_minutes,
        intent.target_hr_zone,
      ])
        integerOrNull(value);
      textOrNull(intent.notes);
      numberOrNull(intent.target_distance_m);
      numberOrNull(intent.target_pace_sec_per_km);
      flag(intent.is_completed);
      flag(intent.is_skipped);
      flag(intent.is_current);
      restoredSteps(intent.steps);
      restoredExercises(intent.exercises);
      break;
    default:
      fail();
  }
}
/** Create-only: one new identity at base version zero. PostgreSQL rechecks every
 * field; these checks keep a malformed import from reaching it. */
function restore(
  command: SyncCommand,
  effects: readonly ObjectValue[],
  type: string,
  id: unknown,
): void {
  identity(id);
  if (
    effects.length !== 1 ||
    command.entity_type !== type ||
    command.entity_id !== id ||
    command.base_version !== 0
  )
    fail();
}
function label(value: unknown): void {
  if (typeof value !== 'string' || value.length < 1 || value.length > 512)
    fail();
}
function textOrNull(value: unknown): void {
  if (value !== null && (typeof value !== 'string' || value.length > 16384))
    fail();
}
function flag(value: unknown): void {
  if (typeof value !== 'boolean') fail();
}
function identityOrNull(value: unknown): void {
  if (value !== null) identity(value);
}
function dateOrNull(value: unknown): void {
  if (value !== null) date(value);
}
function integerOrNull(value: unknown): void {
  if (value !== null && !Number.isSafeInteger(value)) fail();
}
function numberOrNull(value: unknown): void {
  if (value !== null && (typeof value !== 'number' || !Number.isFinite(value)))
    fail();
}
function restoredSteps(value: unknown): void {
  if (!Array.isArray(value) || value.length > 200) fail();
  for (const raw of value) {
    const step = object(raw);
    exact(step, [
      'step_order',
      'step_type',
      'duration_type',
      'duration_value',
      'target_type',
      'target_value',
      'target_low',
      'target_high',
      'repeat_count',
      'repeat_group',
      'description',
      'notes',
      'distance_unit',
    ]);
    integerOrNull(step.step_order);
    label(step.step_type);
    label(step.duration_type);
    label(step.target_type);
    for (const number of [
      step.duration_value,
      step.target_value,
      step.target_low,
      step.target_high,
    ])
      numberOrNull(number);
    integerOrNull(step.repeat_count);
    integerOrNull(step.repeat_group);
    textOrNull(step.description);
    textOrNull(step.notes);
    textOrNull(step.distance_unit);
  }
}
function restoredExercises(value: unknown): void {
  if (!Array.isArray(value) || value.length > 200) fail();
  for (const raw of value) {
    const exercise = object(raw);
    exact(exercise, [
      'exercise_id',
      'user_exercise_id',
      'exercise_name',
      'order_index',
      'rest_timer_seconds',
      'warmup_rest_timer_seconds',
      'target_sets',
      'target_reps',
      'notes',
      'sets',
    ]);
    identityOrNull(exercise.exercise_id);
    identityOrNull(exercise.user_exercise_id);
    label(exercise.exercise_name);
    for (const number of [
      exercise.order_index,
      exercise.rest_timer_seconds,
      exercise.warmup_rest_timer_seconds,
      exercise.target_sets,
      exercise.target_reps,
    ])
      integerOrNull(number);
    textOrNull(exercise.notes);
    if (!Array.isArray(exercise.sets) || exercise.sets.length > 200) fail();
    for (const rawSet of exercise.sets) {
      const set = object(rawSet);
      // target_reps_max (top of a rep range) is sent only when the set has one.
      exact(set, [
        'set_number',
        'target_reps',
        'target_weight_kg',
        'target_rpe',
        'set_type',
        'target_duration_seconds',
        ...(Object.hasOwn(set, 'target_reps_max') ? ['target_reps_max'] : []),
      ]);
      if (Object.hasOwn(set, 'target_reps_max'))
        integerOrNull(set.target_reps_max);
      integerOrNull(set.set_number);
      integerOrNull(set.target_reps);
      numberOrNull(set.target_weight_kg);
      numberOrNull(set.target_rpe);
      textOrNull(set.set_type);
      integerOrNull(set.target_duration_seconds);
    }
  }
}
function recoveryInterval(
  value: ObjectValue,
  timestamp: (value: unknown) => boolean,
): void {
  if (
    !timestamp(value.started_at) ||
    !timestamp(value.ended_at) ||
    instantMicros(value.ended_at as string) <=
      instantMicros(value.started_at as string)
  )
    fail();
  if (
    value.notes !== null &&
    (typeof value.notes !== 'string' || value.notes.length > 16384)
  )
    fail();
  if (
    value.temperature_celsius !== null &&
    (typeof value.temperature_celsius !== 'number' ||
      !Number.isFinite(value.temperature_celsius))
  )
    fail();
}
function instantMicros(value: string): bigint {
  const fraction = /\.(\d+)/.exec(value)?.[1] ?? '';
  if (fraction.length > 6) fail();
  return (
    BigInt(Date.parse(value.replace(/\.\d+/, ''))) * 1000n +
    BigInt(fraction.padEnd(6, '0'))
  );
}
function date(value: unknown): void {
  if (
    typeof value !== 'string' ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) ||
    value.startsWith('0000')
  )
    fail();
  const parsed = new Date(value + 'T00:00:00Z');
  if (
    Number.isNaN(parsed.valueOf()) ||
    parsed.toISOString().slice(0, 10) !== value
  )
    fail();
}
function version(value: unknown): void {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    fail();
}
function positiveInteger(value: unknown): void {
  version(value);
  if (value === 0) fail();
}
function identity(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !uuid.test(value)) fail();
}
function identities(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 200)
    return fail();
  for (const id of value) identity(id);
  if (new Set(value).size !== value.length) fail();
  return value as string[];
}
function exact(value: ObjectValue, keys: readonly string[]): void {
  if (
    Object.keys(value).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(value, key))
  )
    fail();
}
function object(value: unknown): ObjectValue {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return fail();
  return value as ObjectValue;
}
function fail(): never {
  throw new ApiError(
    400,
    'invalid_batch',
    'permanent_request',
    'The planner compound command is malformed.',
  );
}
