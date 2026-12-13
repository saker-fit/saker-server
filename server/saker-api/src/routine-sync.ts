import { ApiError } from './errors.js';
import type { SyncCommand } from './protocol.js';
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
type Kind =
  'text' | 'integer' | 'number' | 'boolean' | 'uuid' | 'time' | 'object';
const header = {
  id: 'uuid',
  name: 'text',
  folder: 'text',
  sort_order: 'integer',
  private_instructions: 'text',
} as const;
const exercise = {
  id: 'uuid',
  exercise_name: 'text',
  equipment: 'text',
  exercise_id: 'uuid',
  user_exercise_id: 'uuid',
  local_custom_exercise_id: 'uuid',
  order: 'integer',
  rest_timer_seconds: 'integer',
  warmup_rest_timer_seconds: 'integer',
  target_sets: 'integer',
  target_reps: 'integer',
  notes: 'text',
} as const;
const set = {
  id: 'uuid',
  set_number: 'integer',
  target_reps: 'integer',
  target_weight_kg: 'number',
  target_rpe: 'number',
  set_type: 'text',
  target_reps_max: 'integer',
} as const;
/** Private prescription only; server ownership and reference checks are separate. */
export function validateRoutineCommand(
  command: SyncCommand,
  isTimestamp: (value: unknown) => boolean,
): void {
  if (
    command.payload_version !== 1 ||
    command.entity_type !== 'routine' ||
    !['create_routine', 'update_routine', 'delete_routine'].includes(
      command.command,
    )
  )
    fail();
  const payload = object(command.payload);
  if (payload.id !== command.entity_id) fail();
  if (command.command === 'delete_routine') {
    fields(payload, { id: 'uuid' }, ['id'], isTimestamp);
    return;
  }
  fields(
    payload,
    header,
    ['id', 'name', 'sort_order'],
    isTimestamp,
    'exercises',
  );
  const identities = new Set<string>([command.entity_id]);
  let count = 0;
  for (const child of children(payload.exercises, 200)) {
    fields(
      child,
      exercise,
      [
        'id',
        'exercise_name',
        'equipment',
        'order',
        'rest_timer_seconds',
        'warmup_rest_timer_seconds',
        'target_sets',
        'target_reps',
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
    count += sets.length;
    if (count > 2000) fail();
    for (const entry of sets) {
      fields(
        entry,
        set,
        ['id', 'set_number', 'target_reps', 'target_weight_kg'],
        isTimestamp,
      );
      identity(entry, identities);
      if (Number(entry.set_number) < 1) fail();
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
function fail(): never {
  throw new ApiError(
    400,
    'invalid_batch',
    'permanent_request',
    'The routine aggregate command is malformed.',
  );
}
