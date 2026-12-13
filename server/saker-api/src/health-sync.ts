import { ApiError } from './errors.js';
import type { SyncCommand } from './protocol.js';

export const healthEntityTypes = ['health_activity', 'health_summary'] as const;
export const maximumHealthCommandBytes = 8 * 1024 * 1024;
export const maximumHealthRequestBytes = maximumHealthCommandBytes + 65536;
export function isHealthEntity(value: string): boolean {
  return (healthEntityTypes as readonly string[]).includes(value);
}

const metrics = [
  'steps',
  'resting_hr',
  'sleep_seconds',
  'hrv_rmssd',
  'active_calories',
  'total_calories',
] as const;
const activityFields = [
  'external_id',
  'stored_external_id',
  'legacy_external_id',
  'activity_type',
  'name',
  'start_time',
  'duration_seconds',
  'distance_m',
  'calories',
  'avg_hr',
  'max_hr',
  'source',
  'fit_file_hash',
  'summary_json',
  'hr_zone_data_json',
  'logged_at',
  'aliases',
] as const;
type ObjectValue = Record<string, unknown>;

/** A normalized private observation, never a native cursor, permission grant,
 * raw heart-rate page, account selector or publication instruction. Adjunct JSON
 * is an opaque private column value and cannot supply command authority. */
export function validateHealthCommand(
  command: SyncCommand,
  timestamp: (value: unknown) => boolean,
): void {
  if (
    !isHealthEntity(command.entity_type) ||
    command.payload_version !== 1 ||
    ![`save_${command.entity_type}`, `delete_${command.entity_type}`].includes(
      command.command,
    )
  )
    fail();
  const p = object(command.payload);
  exact(
    p,
    command.entity_type === 'health_summary'
      ? ['snapshot', 'observed_fields']
      : ['snapshot'],
  );
  const row = object(p.snapshot);
  if (command.entity_type === 'health_summary') {
    exact(row, ['summary_date', ...metrics, 'source']);
    day(row.summary_date);
    text(row.source, 512);
    for (const key of metrics) number(row[key], key !== 'hrv_rmssd');
    if (
      !Array.isArray(p.observed_fields) ||
      p.observed_fields.length < 1 ||
      p.observed_fields.length > metrics.length ||
      new Set(p.observed_fields).size !== p.observed_fields.length ||
      p.observed_fields.some(
        (v) => !(metrics as readonly unknown[]).includes(v),
      )
    )
      fail();
    return;
  }
  exact(row, activityFields);
  for (const key of [
    'external_id',
    'legacy_external_id',
    'source',
    'activity_type',
  ])
    text(row[key], 512);
  text(row.name, 16384, true);
  nullableText(row.stored_external_id, 512);
  nullableText(row.fit_file_hash, 512);
  if (
    !timestamp(row.start_time) ||
    (row.logged_at !== null && !timestamp(row.logged_at))
  )
    fail();
  number(row.duration_seconds, true);
  number(row.distance_m, false);
  number(row.calories, true);
  for (const key of ['avg_hr', 'max_hr'])
    if (row[key] !== null) {
      number(row[key], true);
      if ((row[key] as number) <= 0) fail();
    }
  for (const key of ['summary_json', 'hr_zone_data_json']) adjunct(row[key]);
  if (
    !Array.isArray(row.aliases) ||
    row.aliases.length < 1 ||
    row.aliases.length > 4096
  )
    fail();
  const seen = new Set<string>();
  for (const value of row.aliases) {
    const alias = object(value);
    exact(alias, ['alias', 'kind']);
    text(alias.alias, 512);
    if (
      !['external', 'legacy'].includes(alias.kind as string) ||
      seen.has(alias.alias as string)
    )
      fail();
    seen.add(alias.alias as string);
  }
  if (!seen.has(row.external_id as string)) fail();
}

function object(value: unknown): ObjectValue {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    fail();
  return value as ObjectValue;
}
function exact(value: ObjectValue, keys: readonly string[]): void {
  if (
    Object.keys(value).length !== keys.length ||
    keys.some((k) => !(k in value))
  )
    fail();
}
function number(value: unknown, integer: boolean): void {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > (integer ? 2147483647 : Number.MAX_SAFE_INTEGER) ||
    (integer && !Number.isInteger(value))
  )
    fail();
}
function text(value: unknown, limit: number, empty = false): void {
  if (
    typeof value !== 'string' ||
    value.length > limit ||
    (!empty && value.trim().length === 0) ||
    value.includes('\u0000')
  )
    fail();
}
function nullableText(value: unknown, limit: number): void {
  if (value !== null) text(value, limit);
}
function day(value: unknown): void {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail();
  const parsed = new Date(value + 'T00:00:00Z');
  if (
    !Number.isFinite(parsed.valueOf()) ||
    parsed.toISOString().slice(0, 10) !== value
  )
    fail();
}
function adjunct(value: unknown): void {
  if (value === null) return;
  text(value, 1048576);
  try {
    object(JSON.parse(value as string) as unknown);
  } catch {
    fail();
  }
}
function fail(): never {
  throw new ApiError(
    400,
    'invalid_health_command',
    'permanent_request',
    'The normalized private health command is invalid.',
  );
}
