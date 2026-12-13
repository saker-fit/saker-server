import { isOffsetTimestamp } from './validation.js';
import {
  plannerRecordFields,
  plannerSyncEntityTypes,
  type PlannerSyncEntityType,
} from './planner-sync-fields.js';

type JsonObject = Record<string, unknown>;

export function isPlannerEntity(value: string): value is PlannerSyncEntityType {
  return (plannerSyncEntityTypes as readonly string[]).includes(value);
}

/** Complete planner evidence, including nullable provenance and ordered children.
 * These are read models; mobile commands never submit arbitrary plan headers.
 */
export function assertPlannerCanonicalRecord(
  type: PlannerSyncEntityType,
  id: string,
  version: number,
  value: unknown,
): void {
  const record = object(value);
  fields(record, {
    sync_id: 'uuid',
    server_version: 'positive',
    payload_version: 'positive',
    entity_type: 'string',
    data: 'object',
  });
  requireValue(
    uuid(id) &&
      Number.isSafeInteger(version) &&
      version > 0 &&
      record.sync_id === id &&
      record.server_version === version &&
      record.payload_version === 1 &&
      record.entity_type === type,
  );
  finiteJson(record);
  const data = object(record.data);
  fields(data, rules(type));
  requireValue(data.id === id);
  if (type === 'training_program') {
    if (Array.isArray(data.phase_schedule)) data.phase_schedule.forEach(object);
  } else if (type === 'planned_workout' || type === 'planned_recovery') {
    requireValue(
      data.day_of_week === null ||
        (Number(data.day_of_week) >= 0 && Number(data.day_of_week) <= 6),
    );
    if (type === 'planned_workout') {
      requireValue(
        (data.source_template_id === null) ===
          (data.source_template_version_id === null),
      );
      requireValue(data.superseded_at === null || data.is_current === false);
      const linked =
        data.completed_workout_id !== null ||
        data.completed_health_activity_id !== null;
      requireValue(
        !(
          data.completed_workout_id !== null &&
          data.completed_health_activity_id !== null
        ),
      );
      requireValue(
        !linked || (data.is_completed === true && data.is_skipped === false),
      );
      const ids = new Set<string>([id]);
      const legacyIds = new Map<string, Set<number>>();
      const children = (
        kind: string,
        input: unknown,
        parentKey: string,
        parentId: unknown,
      ): void => {
        requireValue(Array.isArray(input));
        for (const item of input) {
          const child = object(item);
          fields(child, rules(kind));
          const stable = child.id as string;
          const legacy = child.legacy_id as number;
          const seenLegacy = legacyIds.get(kind) ?? new Set<number>();
          requireValue(
            child[parentKey] === parentId &&
              !ids.has(stable) &&
              !seenLegacy.has(legacy),
          );
          ids.add(stable);
          seenLegacy.add(legacy);
          legacyIds.set(kind, seenLegacy);
          if (kind === 'planned_exercise') {
            requireValue(
              (child.exercise_id === null) !==
                (child.user_exercise_id === null),
            );
            children(
              'planned_set',
              child.planned_workout_sets,
              'planned_workout_exercise_id',
              stable,
            );
          }
          if (kind === 'planned_set') {
            requireValue(
              child.target_duration_seconds === null ||
                Number(child.target_duration_seconds) >= 0,
            );
          }
        }
      };
      children(
        'planned_step',
        data.planned_workout_steps,
        'planned_workout_id',
        id,
      );
      children(
        'planned_exercise',
        data.planned_workout_exercises,
        'planned_workout_id',
        id,
      );
    }
  } else {
    requireValue(data.legacy_id === id && Number(data.duration_seconds) > 0);
    requireValue(
      [
        'stretch',
        'foam_roll',
        'sauna',
        'cold_plunge',
        'massage',
        'yoga',
      ].includes(data.recovery_type as string),
    );
    requireValue(
      [
        'timer_planned',
        'timer_manual',
        'manual_planned',
        'manual_unscheduled',
      ].includes(data.source as string),
    );
    requireValue(
      timestampMicros(data.ended_at as string) >
        timestampMicros(data.started_at as string),
    );
  }
}

function rules(type: string): Readonly<Record<string, string>> {
  const value = plannerRecordFields[type];
  requireValue(value !== undefined);
  return value;
}
function object(value: unknown): JsonObject {
  requireValue(
    value !== null && typeof value === 'object' && !Array.isArray(value),
  );
  return value as JsonObject;
}
function uuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      value,
    )
  );
}
export const isPlannerUuid = uuid;
export const assertPlannerFields = fields;
const laterOptionalFields = new Set(['target_reps_max']);
function fields(
  value: JsonObject,
  shape: Readonly<Record<string, string>>,
): void {
  // Fields added after payload version 1 may be absent (rep range top is sent only when set).
  const expected = Object.keys(shape).filter(
    (key) => !laterOptionalFields.has(key) || Object.hasOwn(value, key),
  );
  requireValue(
    Object.keys(value).length === expected.length &&
      expected.every((key) => Object.hasOwn(value, key)),
  );
  for (const [key, item] of Object.entries(value)) {
    let rule = shape[key];
    requireValue(rule !== undefined);
    if (rule.endsWith('?')) {
      if (item === null) continue;
      rule = rule.slice(0, -1);
    }
    let valid: boolean;
    switch (rule) {
      case 'string':
        valid = typeof item === 'string';
        break;
      case 'uuid':
        valid = uuid(item);
        break;
      case 'integer':
      case 'positive':
      case 'base':
        valid =
          typeof item === 'number' &&
          Number.isSafeInteger(item) &&
          (rule !== 'positive' || item > 0) &&
          (rule !== 'base' || (item >= 0 && item < Number.MAX_SAFE_INTEGER));
        break;
      case 'number':
        valid = typeof item === 'number' && Number.isFinite(item);
        break;
      case 'boolean':
        valid = typeof item === 'boolean';
        break;
      case 'timestamp':
        valid = isOffsetTimestamp(item);
        break;
      case 'date':
        valid =
          typeof item === 'string' &&
          /^\d{4}-\d{2}-\d{2}$/u.test(item) &&
          isOffsetTimestamp(item + 'T00:00:00Z');
        break;
      case 'object':
        valid =
          item !== null && typeof item === 'object' && !Array.isArray(item);
        break;
      case 'array':
        valid = Array.isArray(item);
        break;
      case 'json':
        valid = true;
        break; // finiteJson validated the whole document.
      default:
        valid = false;
    }
    requireValue(valid);
  }
}
function finiteJson(value: unknown, depth = 0): void {
  requireValue(depth <= 64);
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return;
  if (typeof value === 'number') {
    requireValue(Number.isFinite(value));
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) finiteJson(item, depth + 1);
    return;
  }
  for (const item of Object.values(object(value))) finiteJson(item, depth + 1);
}
function timestampMicros(value: string): bigint {
  const fraction = /\.(\d+)(?:[zZ]|[+-]\d{2}:\d{2})$/u.exec(value)?.[1] ?? '';
  return (
    BigInt(Date.parse(value)) * 1000n +
    BigInt(fraction.padEnd(6, '0').slice(3, 6))
  );
}
export function hasPositivePlannerInterval(
  start: unknown,
  end: unknown,
): boolean {
  return (
    typeof start === 'string' &&
    typeof end === 'string' &&
    isOffsetTimestamp(start) &&
    isOffsetTimestamp(end) &&
    timestampMicros(end) > timestampMicros(start)
  );
}
function requireValue(condition: boolean): asserts condition {
  if (!condition) throw new RangeError('Invalid canonical planner record.');
}
