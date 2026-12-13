import { ApiError } from './errors.js';

export const workoutSyncEntityTypes = [
  'workout',
  'routine',
  'custom_exercise',
] as const;
export type WorkoutSyncEntityType = (typeof workoutSyncEntityTypes)[number];

type Rule = (value: unknown) => boolean;
type Fields = Readonly<Record<string, Rule>>;
const text: Rule = (value) => typeof value === 'string';
const number: Rule = (value) =>
  typeof value === 'number' && Number.isFinite(value);
const integer: Rule = (value) => number(value) && Number.isSafeInteger(value);
const boolean: Rule = (value) => typeof value === 'boolean';
const uuid: Rule = (value) =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
    value,
  );
const object: Rule = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const nullable =
  (rule: Rule): Rule =>
  (value) =>
    value === null || rule(value);
const strings: Rule = (value) => Array.isArray(value) && value.every(text);

const exerciseReferences: Fields = {
  exercise_id: nullable(uuid),
  user_exercise_id: nullable(uuid),
  local_custom_exercise_id: nullable(uuid),
};
const definitionFields: Fields = {
  id: uuid,
  slug: text,
  canonical_name: text,
  variation: nullable(text),
  position: nullable(text),
  grip: nullable(text),
  equipment: text,
  logged_metrics: strings,
  primary_muscle: text,
  secondary_muscles: strings,
  movement_pattern: text,
  plane_of_motion: text,
  laterality: text,
};

/**
 * Strict whole-aggregate command structure for the P7 durable payloads.
 * Field values and referenced-row authorization are also checked transactionally
 * by PostgreSQL. This accepts no ownership, sharing, or server provenance fields.
 * The envelope's bounded JSON/ownership walk runs before storage admission.
 */
export function validateWorkoutCommandStructure(options: {
  readonly entityType: WorkoutSyncEntityType;
  readonly entityId: string;
  readonly command: string;
  readonly payloadVersion: number;
  readonly payload: unknown;
  readonly isOffsetTimestamp: (value: unknown) => boolean;
}): void {
  const {
    entityType,
    entityId,
    command,
    payloadVersion,
    payload,
    isOffsetTimestamp,
  } = options;
  if (payloadVersion !== 1) invalid('Unsupported workout payload version.');
  if (
    !['create_', 'update_', 'delete_'].some(
      (prefix) => command === prefix + entityType,
    )
  ) {
    invalid('The command does not match its workout aggregate type.');
  }
  const root = asObject(payload, 'payload');
  if (root.id !== entityId || !uuid(entityId))
    invalid('The aggregate identity does not match the command.');
  if (command === 'delete_' + entityType) {
    fields(root, { id: uuid }, ['id'], 'payload');
    return;
  }
  if (entityType === 'custom_exercise') {
    fields(root, definitionFields, Object.keys(definitionFields), 'payload');
    return;
  }
  const timestamp: Rule = isOffsetTimestamp;
  const date: Rule = (value) =>
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/u.test(value) &&
    isOffsetTimestamp(value + 'T00:00:00Z');
  const workoutFields: Fields = {
    id: uuid,
    name: text,
    workout_date: date,
    logged_at: timestamp,
    planned_workout_id: nullable(integer),
    duration_seconds: integer,
    average_hr: nullable(integer),
    max_hr: nullable(integer),
    completion_status: text,
    metrics_sync_state: text,
    hr_sample_count: integer,
    hr_source: nullable(text),
    hr_source_id: nullable(text),
    hr_source_name: nullable(text),
    hr_source_metadata: nullable(object),
    hr_last_reconcile_at: nullable(timestamp),
    notes: text,
    exercises: Array.isArray,
  };
  const routineFields: Fields = {
    id: uuid,
    name: text,
    folder: nullable(text),
    sort_order: integer,
    exercises: Array.isArray,
  };
  fields(
    root,
    entityType === 'workout' ? workoutFields : routineFields,
    entityType === 'workout'
      ? [
          'id',
          'name',
          'workout_date',
          'logged_at',
          'duration_seconds',
          'completion_status',
          'metrics_sync_state',
          'hr_sample_count',
          'notes',
          'exercises',
        ]
      : ['id', 'name', 'folder', 'sort_order', 'exercises'],
    'payload',
  );

  const identities = new Set([entityId]);
  for (const [index, value] of (root.exercises as unknown[]).entries()) {
    const path = 'payload.exercises[' + String(index) + ']';
    const exercise = asObject(value, path);
    const shared: Fields = {
      id: uuid,
      ...exerciseReferences,
      exercise_name: text,
      equipment: text,
      notes: text,
      sets: Array.isArray,
    };
    const allowed: Fields =
      entityType === 'workout'
        ? {
            ...shared,
            exercise_key: nullable(text),
            variation: text,
            position: text,
            grip: text,
            equipment_brand_id: nullable(integer),
          }
        : {
            ...shared,
            order: integer,
            rest_timer_seconds: integer,
            warmup_rest_timer_seconds: integer,
            target_sets: integer,
            target_reps: integer,
          };
    fields(
      exercise,
      allowed,
      entityType === 'workout'
        ? [
            'id',
            'exercise_name',
            'equipment',
            'variation',
            'position',
            'grip',
            'notes',
            'sets',
          ]
        : [
            'id',
            'exercise_name',
            'equipment',
            'order',
            'rest_timer_seconds',
            'warmup_rest_timer_seconds',
            'target_sets',
            'target_reps',
            'notes',
            'sets',
          ],
      path,
    );
    uniqueIdentity(exercise.id as string, identities);
    if (
      exercise.exercise_id != null &&
      (exercise.user_exercise_id != null ||
        exercise.local_custom_exercise_id != null)
    ) {
      invalid(
        'An exercise cannot refer to both global and custom definitions.',
      );
    }
    if (
      exercise.user_exercise_id != null &&
      exercise.local_custom_exercise_id != null &&
      exercise.user_exercise_id !== exercise.local_custom_exercise_id
    ) {
      invalid(
        'Custom exercise references must use the same canonical identity.',
      );
    }
    for (const [setIndex, setValue] of (exercise.sets as unknown[]).entries()) {
      const setPath = path + '.sets[' + String(setIndex) + ']';
      const set = asObject(setValue, setPath);
      const setFields: Fields =
        entityType === 'workout'
          ? {
              id: uuid,
              set_number: integer,
              reps: integer,
              weight_kg: number,
              entered_weight: number,
              entered_unit: text,
              rpe: nullable(number),
              is_completed: boolean,
              notes: text,
              set_type: nullable(text),
              logged_at: nullable(timestamp),
              time_seconds: nullable(integer),
              distance_meters: nullable(number),
              calories: nullable(number),
              equipment_instance_id: nullable(uuid),
              equipment_model_id: nullable(uuid),
              entry_mode: nullable(text),
              entered_value_kg: nullable(number),
              added_total_resistance_kg: nullable(number),
              effective_total_resistance_kg: nullable(number),
              base_resistance_snapshot_kg: nullable(number),
              calculator_version: integer,
              equipment_snapshot: nullable(object),
              calculation_snapshot: nullable(object),
            }
          : {
              id: uuid,
              set_number: integer,
              target_reps: integer,
              target_weight_kg: number,
              target_rpe: nullable(number),
              set_type: nullable(text),
              target_reps_max: nullable(integer),
            };
      fields(
        set,
        setFields,
        entityType === 'workout'
          ? [
              'id',
              'set_number',
              'reps',
              'weight_kg',
              'entered_weight',
              'entered_unit',
              'is_completed',
              'notes',
            ]
          : ['id', 'set_number', 'target_reps', 'target_weight_kg'],
        setPath,
      );
      uniqueIdentity(set.id as string, identities);
    }
  }
}

function uniqueIdentity(id: string, identities: Set<string>): void {
  if (identities.has(id))
    invalid('Aggregate child identities must be distinct.');
  identities.add(id);
}
function asObject(value: unknown, path: string): Record<string, unknown> {
  if (!object(value)) invalid(path + ' must be an object.');
  return value as Record<string, unknown>;
}
function fields(
  value: Record<string, unknown>,
  allowed: Fields,
  required: readonly string[],
  path: string,
): void {
  for (const key of required) {
    if (!Object.hasOwn(value, key)) invalid(path + '.' + key + ' is required.');
  }
  for (const [key, item] of Object.entries(value)) {
    if (!Object.hasOwn(allowed, key) || !allowed[key]?.(item)) {
      invalid(path + '.' + key + ' is not a supported structural value.');
    }
  }
}
function invalid(message: string): never {
  throw new ApiError(400, 'invalid_batch', 'permanent_request', message);
}
