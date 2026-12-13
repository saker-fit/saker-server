import { ApiError } from './errors.js';
import type { SyncCommand, SyncDomain, SyncEntityType } from './protocol.js';

/** §2.4 private-domain entities. Each lives in its own sync domain so older
 * clients pulling `weight` never receive an entity type they cannot parse.
 * Entity ids stay UUIDs (weight goal: v7; preference: v5 derived from the
 * key, which travels in the payload). */
export const privateDomainEntityTypes = [
  'weight_goal',
  'private_preference',
] as const;
export type PrivateDomainEntityType = (typeof privateDomainEntityTypes)[number];
export const privateDomainByEntity: Readonly<
  Record<PrivateDomainEntityType, SyncDomain>
> = Object.freeze({
  weight_goal: 'weight_goals',
  private_preference: 'private_preferences',
});
export const privateDomainCapabilities = Object.freeze([
  'local_weight_goal_sync_v1',
  'local_private_preference_sync_v1',
  'local_planner_restore_v1',
]);
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const preferenceKeyPattern = /^[a-z0-9_.-]{1,64}$/;
const weightGoalFields = [
  'target_weight_kg',
  'start_weight_kg',
  'start_date',
  'target_date',
  'weekly_rate_kg',
  'active',
  'weigh_in_weekday',
  'mode',
] as const;
const preferenceFields = ['key', 'value', 'updated_at'] as const;
const commands: Readonly<Record<string, PrivateDomainEntityType>> =
  Object.freeze({
    upsert_weight_goal: 'weight_goal',
    delete_weight_goal: 'weight_goal',
    upsert_private_preference: 'private_preference',
  });

export function isPrivateDomainEntity(
  entityType: SyncEntityType,
): entityType is PrivateDomainEntityType {
  return (privateDomainEntityTypes as readonly string[]).includes(entityType);
}
function invalid(message: string): ApiError {
  return new ApiError(400, 'invalid_batch', 'permanent_request', message);
}
function closed(
  payload: unknown,
  keys: readonly string[],
): Readonly<Record<string, unknown>> | undefined {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload))
    return undefined;
  const value = payload as Readonly<Record<string, unknown>>;
  if (
    Object.keys(value).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(value, key))
  )
    return undefined;
  return value;
}
function calendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const [year, month, day] = value.split('-').map(Number);
  if (year === undefined || month === undefined || day === undefined)
    return false;
  const date = new Date(Date.UTC(2000, month - 1, day));
  date.setUTCFullYear(year);
  return (
    year >= 1 &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}
function kilograms(value: unknown, allowNull: boolean): boolean {
  if (value === null) return allowNull;
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= 1000
  );
}
/** Weight goal payload v1 field rules shared by push and pulled records. */
function weightGoalValid(value: Readonly<Record<string, unknown>>): boolean {
  const weekday = value.weigh_in_weekday;
  const rate = value.weekly_rate_kg;
  return (
    kilograms(value.target_weight_kg, false) &&
    kilograms(value.start_weight_kg, true) &&
    calendarDate(value.start_date) &&
    (value.target_date === null ||
      (calendarDate(value.target_date) &&
        value.target_date >= value.start_date)) &&
    (rate === null ||
      (typeof rate === 'number' &&
        Number.isFinite(rate) &&
        Math.abs(rate) <= 50)) &&
    typeof value.active === 'boolean' &&
    (weekday === null ||
      (typeof weekday === 'number' &&
        Number.isInteger(weekday) &&
        weekday >= 1 &&
        weekday <= 7)) &&
    (value.mode === 'static' || value.mode === 'adaptive')
  );
}
function preferenceValid(
  value: Readonly<Record<string, unknown>>,
  isOffsetTimestamp: (value: unknown) => value is string,
): boolean {
  return (
    typeof value.key === 'string' &&
    preferenceKeyPattern.test(value.key) &&
    Object.hasOwn(value, 'value') &&
    value.value !== undefined &&
    isOffsetTimestamp(value.updated_at)
  );
}

/** `upsert_weight_goal`, `delete_weight_goal` (payload `{}`) and
 * `upsert_private_preference` (a cleared preference is `value: null`). */
export function validatePrivateDomainCommand(
  command: SyncCommand,
  isOffsetTimestamp: (value: unknown) => value is string,
): void {
  if (!isOffsetTimestamp(command.created_at))
    throw invalid(
      'command.created_at must be a valid ISO-8601 timestamp with offset.',
    );
  if (command.payload_version !== 1)
    throw invalid('Private domain payload_version must be exactly 1.');
  if (commands[command.command] !== command.entity_type)
    throw invalid(
      `Command ${command.command} is not valid for ${command.entity_type}.`,
    );
  if (!uuidPattern.test(command.entity_id))
    throw invalid(`entity_id is not valid for ${command.entity_type}.`);
  if (command.command === 'delete_weight_goal') {
    if (closed(command.payload, []) === undefined)
      throw invalid(`The payload for ${command.command} is malformed.`);
    return;
  }
  if (command.entity_type === 'weight_goal') {
    const payload = closed(command.payload, weightGoalFields);
    if (payload === undefined || !weightGoalValid(payload))
      throw invalid(`The payload for ${command.command} is malformed.`);
    return;
  }
  const payload = closed(command.payload, preferenceFields);
  if (payload === undefined || !preferenceValid(payload, isOffsetTimestamp))
    throw invalid(`The payload for ${command.command} is malformed.`);
}

/** Pulled record = payload v1 plus exactly the declared server fields; never
 * any owner/user field. Weight goals add `id, entity_id, sync_id,
 * server_version, created_at, updated_at`; preferences add `id, entity_id,
 * server_version, created_at`. */
export function isPrivateDomainRecord(
  entityType: PrivateDomainEntityType,
  entityId: string,
  version: number,
  record: Readonly<Record<string, unknown>>,
  isOffsetTimestamp: (value: unknown) => value is string,
): boolean {
  const weight = entityType === 'weight_goal';
  const value = closed(
    record,
    weight
      ? [
          ...weightGoalFields,
          'id',
          'entity_id',
          'sync_id',
          'server_version',
          'created_at',
          'updated_at',
        ]
      : [
          ...preferenceFields,
          'id',
          'entity_id',
          'server_version',
          'created_at',
        ],
  );
  if (
    value?.entity_id !== entityId ||
    value.server_version !== version ||
    !isOffsetTimestamp(value.created_at) ||
    !(
      (typeof value.id === 'string' && uuidPattern.test(value.id)) ||
      (typeof value.id === 'number' &&
        Number.isSafeInteger(value.id) &&
        value.id > 0)
    )
  )
    return false;
  return weight
    ? value.sync_id === entityId &&
        isOffsetTimestamp(value.updated_at) &&
        weightGoalValid(value)
    : preferenceValid(value, isOffsetTimestamp);
}
