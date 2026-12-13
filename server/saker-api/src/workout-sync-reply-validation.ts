import type { SyncRecord } from './protocol.js';
import { isOffsetTimestamp } from './validation.js';
import {
  validateWorkoutCommandStructure,
  type WorkoutSyncEntityType,
} from './workout-sync-validation.js';

/** Validate canonical-only metadata before validating the editable aggregate.
 * Legacy IDs are evidence for binding/import, never authority supplied on push.
 */
export function assertWorkoutCanonicalRecord(
  type: WorkoutSyncEntityType,
  id: string,
  record: SyncRecord,
): void {
  const fields = record as unknown as Record<string, unknown>;
  requireValue(fields.payload_version === 1 && fields.entity_type === type);
  requireValue(record.sync_id === id);
  requireValue(
    fields.data !== null &&
      typeof fields.data === 'object' &&
      !Array.isArray(fields.data),
  );
  const data = structuredClone(fields.data) as Record<string, unknown>;
  requireValue(data.id === id);
  timestamp(data, 'created_at');
  if (type === 'custom_exercise') {
    for (const key of ['source', 'normalized_title']) nullableString(data, key);
    timestamp(data, 'archived_at', true);
    requireValue(
      Array.isArray(data.performance_tags) &&
        data.performance_tags.every((v) => typeof v === 'string'),
    );
    delete data.performance_tags;
  } else {
    legacyId(data);
    if (type === 'routine') {
      timestamp(data, 'updated_at');
      requireValue(typeof data.is_shared === 'boolean');
      delete data.is_shared;
    } else {
      requireValue(typeof data.external_source === 'string');
      delete data.external_source;
      nullableString(data, 'external_id');
      nullableString(data, 'external_fingerprint');
      // The old schema allowed no local-date label. Preserve that fact on the
      // wire; a replica infers presentation in its own timezone once at import.
      if (data.workout_date === null) {
        requireValue(isOffsetTimestamp(data.logged_at));
        data.workout_date = data.logged_at.substring(0, 10);
      }
    }
    requireValue(Array.isArray(data.exercises));
    for (const item of data.exercises) {
      requireValue(
        item !== null && typeof item === 'object' && !Array.isArray(item),
      );
      const exercise = item as Record<string, unknown>;
      legacyId(exercise);
      requireValue(Array.isArray(exercise.sets));
      for (const value of exercise.sets) {
        requireValue(
          value !== null && typeof value === 'object' && !Array.isArray(value),
        );
        legacyId(value as Record<string, unknown>);
      }
    }
  }
  try {
    validateWorkoutCommandStructure({
      entityType: type,
      entityId: id,
      command: 'update_' + type,
      payloadVersion: 1,
      payload: data,
      isOffsetTimestamp,
    });
  } catch {
    throw new RangeError('Invalid canonical workout aggregate.');
  }
}

function legacyId(node: Record<string, unknown>): void {
  requireValue(
    typeof node.legacy_id === 'number' &&
      Number.isSafeInteger(node.legacy_id) &&
      node.legacy_id > 0,
  );
  delete node.legacy_id;
}
function nullableString(node: Record<string, unknown>, key: string): void {
  requireValue(node[key] === null || typeof node[key] === 'string');
  Reflect.deleteProperty(node, key);
}
function timestamp(
  node: Record<string, unknown>,
  key: string,
  nullable = false,
): void {
  requireValue(
    (nullable && node[key] === null) || isOffsetTimestamp(node[key]),
  );
  Reflect.deleteProperty(node, key);
}
function requireValue(value: boolean): asserts value {
  if (!value) throw new RangeError('Invalid canonical workout aggregate.');
}
