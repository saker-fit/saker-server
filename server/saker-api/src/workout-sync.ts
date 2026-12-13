import { ApiError } from './errors.js';
import type { SyncCommand } from './protocol.js';

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
type Kind =
  'text' | 'integer' | 'number' | 'boolean' | 'uuid' | 'time' | 'object';
const header = {
  id: 'uuid',
  name: 'text',
  workout_date: 'text',
  duration_seconds: 'integer',
  notes: 'text',
  logged_at: 'time',
  average_hr: 'integer',
  max_hr: 'integer',
  completion_status: 'text',
  metrics_sync_state: 'text',
  hr_sample_count: 'integer',
  hr_source: 'text',
  hr_source_id: 'text',
  hr_source_name: 'text',
  hr_source_metadata: 'object',
  hr_last_reconcile_at: 'time',
  planned_workout_id: 'integer',
  local_planned_workout_id: 'uuid',
} as const;
const exercise = {
  id: 'uuid',
  exercise_name: 'text',
  exercise_id: 'uuid',
  user_exercise_id: 'uuid',
  local_custom_exercise_id: 'uuid',
  exercise_key: 'text',
  equipment: 'text',
  variation: 'text',
  position: 'text',
  grip: 'text',
  notes: 'text',
  equipment_brand_id: 'integer',
} as const;
const set = {
  id: 'uuid',
  set_number: 'integer',
  reps: 'integer',
  weight_kg: 'number',
  entered_weight: 'number',
  entered_unit: 'text',
  rpe: 'number',
  is_completed: 'boolean',
  notes: 'text',
  set_type: 'text',
  logged_at: 'time',
  time_seconds: 'integer',
  distance_meters: 'number',
  calories: 'number',
  equipment_instance_id: 'uuid',
  equipment_model_id: 'uuid',
  entry_mode: 'text',
  entered_value_kg: 'number',
  added_total_resistance_kg: 'number',
  effective_total_resistance_kg: 'number',
  base_resistance_snapshot_kg: 'number',
  calculator_version: 'integer',
  equipment_snapshot: 'object',
  calculation_snapshot: 'object',
} as const;

/** One private aggregate command. Ownership and reference authorization remain
 * database-derived; neither nested objects nor display labels grant access. */
export function validateWorkoutCommand(
  command: SyncCommand,
  isTimestamp: (value: unknown) => boolean,
): void {
  if (command.payload_version !== 1) fail();
  if (
    command.entity_type !== 'workout' ||
    !['create_workout', 'update_workout', 'delete_workout'].includes(
      command.command,
    )
  )
    fail();
  const payload = object(command.payload);
  if (payload.id !== command.entity_id) fail();
  if (command.command === 'delete_workout') {
    fields(payload, { id: 'uuid' }, ['id'], isTimestamp);
    return;
  }
  fields(
    payload,
    header,
    [
      'id',
      'name',
      'workout_date',
      'duration_seconds',
      'notes',
      'logged_at',
      'completion_status',
      'metrics_sync_state',
      'hr_sample_count',
    ],
    isTimestamp,
    'exercises',
  );
  const day = payload.workout_date;
  if (
    typeof day !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    !Number.isFinite(Date.parse(day)) ||
    new Date(day).toISOString().slice(0, 10) !== day
  )
    fail();
  oneOf(payload.completion_status, [
    'active',
    'completed_pending_metrics',
    'finalized',
  ]);
  oneOf(payload.metrics_sync_state, [
    'pending',
    'partial',
    'complete',
    'unavailable',
    'disabled',
  ]);
  const identities = new Set<string>([command.entity_id]);
  const exercises = children(payload.exercises, 200);
  let setCount = 0;
  for (const child of exercises) {
    fields(
      child,
      exercise,
      [
        'id',
        'exercise_name',
        'equipment',
        'variation',
        'position',
        'grip',
        'notes',
      ],
      isTimestamp,
      'sets',
    );
    identity(child, identities);
    if (
      child.exercise_id != null &&
      (child.user_exercise_id != null || child.local_custom_exercise_id != null)
    )
      fail();
    // Both custom references must name the same canonical definition.
    if (
      child.user_exercise_id != null &&
      child.local_custom_exercise_id != null &&
      child.user_exercise_id !== child.local_custom_exercise_id
    )
      fail();
    const sets = children(child.sets, 1000);
    setCount += sets.length;
    if (setCount > 2000) fail();
    for (const entry of sets) {
      fields(
        entry,
        set,
        [
          'id',
          'set_number',
          'reps',
          'weight_kg',
          'entered_weight',
          'entered_unit',
          'is_completed',
          'notes',
          'calculator_version',
        ],
        isTimestamp,
      );
      identity(entry, identities);
      if (Number(entry.set_number) < 1 || Number(entry.calculator_version) < 1)
        fail();
      oneOf(entry.entered_unit, ['kg', 'lb']);
      if (entry.entry_mode != null)
        oneOf(entry.entry_mode, [
          'total_effective',
          'added_total',
          'added_per_side',
          'stack_value',
        ]);
    }
  }
}
function fields(
  value: Record<string, unknown>,
  specification: Readonly<Record<string, Kind>>,
  required: readonly string[],
  isTimestamp: (value: unknown) => boolean,
  nested?: string,
): void {
  if (required.some((key) => value[key] === undefined || value[key] === null))
    fail();
  for (const [key, item] of Object.entries(value)) {
    if (key === nested) continue;
    const kind = specification[key];
    if (kind === undefined) fail();
    if (item === null && !required.includes(key)) continue;
    switch (kind) {
      case 'text':
        if (typeof item !== 'string' || item.length > 16384) fail();
        break;
      case 'integer':
        if (
          typeof item !== 'number' ||
          !Number.isSafeInteger(item) ||
          item < 0 ||
          item > 2147483647
        )
          fail();
        break;
      case 'number':
        if (typeof item !== 'number' || !Number.isFinite(item) || item < 0)
          fail();
        break;
      case 'boolean':
        if (typeof item !== 'boolean') fail();
        break;
      case 'uuid':
        if (typeof item !== 'string' || !uuid.test(item)) fail();
        break;
      case 'time':
        if (!isTimestamp(item)) fail();
        break;
      case 'object':
        object(item);
        break;
    }
  }
}
function identity(value: Record<string, unknown>, seen: Set<string>): void {
  const id = value.id as string;
  if (seen.has(id)) fail();
  seen.add(id);
}
function children(value: unknown, maximum: number): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length > maximum) return fail();
  return value.map(object);
}
function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return fail();
  return value as Record<string, unknown>;
}
function oneOf(value: unknown, options: readonly string[]): void {
  if (typeof value !== 'string' || !options.includes(value)) fail();
}
function fail(): never {
  throw new ApiError(
    400,
    'invalid_batch',
    'permanent_request',
    'The workout aggregate command is malformed.',
  );
}
