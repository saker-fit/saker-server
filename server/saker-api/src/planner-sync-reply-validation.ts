import { isDeepStrictEqual } from 'node:util';
import type {
  SyncCommand,
  SyncOperationReply,
  WorkoutSyncRecord,
} from './protocol.js';
import {
  assertPlannerCanonicalRecord,
  isPlannerEntity,
} from './planner-sync-validation.js';
import { readPlannerEffects } from './planner-sync-command-validation.js';
import { assertWorkoutCanonicalRecord } from './workout-sync-reply-validation.js';
import { isOffsetTimestamp } from './validation.js';

/** The response must account for every declared effect before any local ACK.
 * A conflict may cover a subset; absence is explicit and carries no fake head.
 */
export function assertPlannerOperationReply(
  command: SyncCommand,
  result: SyncOperationReply,
): void {
  const expected = readPlannerEffects(command);
  const byId = new Map(
    expected.map((e) => [`${e.entity_type}:${e.entity_id}`, e]),
  );
  if (result.operation_status === 'rejected') return;
  const seen = new Set<string>();
  if (result.operation_status === 'conflict') {
    requireValue(
      result.conflict === undefined && result.effect_conflicts.length > 0,
    );
    for (const conflict of result.effect_conflicts) {
      const key = `${conflict.entity_type}:${conflict.entity_id}`;
      const effect = byId.get(key);
      requireValue(
        effect !== undefined &&
          !seen.has(key) &&
          conflict.base_version === effect.base_version,
      );
      seen.add(key);
      if (conflict.server_version === null) {
        requireValue(conflict.code === 'entity_not_found');
      } else {
        requireValue(isOffsetTimestamp(conflict.server_changed_at));
        if (conflict.server_change_type === 'delete') {
          requireValue(
            conflict.code === 'entity_deleted' &&
              Object.keys(conflict.server_record).length === 0,
          );
        } else {
          requireValue(
            conflict.code === 'stale_base_version' &&
              (isPlannerEntity(conflict.entity_type) ||
                conflict.entity_type === 'workout'),
          );
          assertCanonical(
            conflict.entity_type,
            conflict.entity_id,
            conflict.server_version,
            conflict.server_record,
          );
        }
      }
    }
    return;
  }
  requireValue(result.effects?.length === expected.length);
  const cursors = new Map<string, number>();
  let primaryFound = false;
  for (const change of result.effects) {
    const key = `${change.entity_type}:${change.entity_id}`;
    const effect = byId.get(key);
    requireValue(
      effect !== undefined &&
        !seen.has(key) &&
        change.change_type === effect.change_type &&
        change.version === effect.base_version + 1,
    );
    const domain = change.entity_type === 'workout' ? 'workout' : 'planner';
    requireValue(
      change.cursor > (cursors.get(domain) ?? 0) &&
        isOffsetTimestamp(change.changed_at),
    );
    seen.add(key);
    cursors.set(domain, change.cursor);
    if (change.change_type === 'upsert') {
      requireValue(
        isPlannerEntity(change.entity_type) || change.entity_type === 'workout',
      );
      assertCanonical(
        change.entity_type,
        change.entity_id,
        change.version,
        change.record,
      );
    }
    if (
      change.entity_type === command.entity_type &&
      change.entity_id === command.entity_id
    ) {
      primaryFound = true;
      requireValue(
        result.server_version === change.version &&
          isDeepStrictEqual(
            result.server_record,
            change.change_type === 'upsert' ? change.record : {},
          ),
      );
    }
  }
  requireValue(primaryFound);
}
function requireValue(condition: boolean): asserts condition {
  if (!condition) throw new RangeError('Invalid planner compound reply.');
}

function assertCanonical(
  type: string,
  id: string,
  version: number,
  record: unknown,
): void {
  if (type === 'workout') {
    requireValue(
      record !== null &&
        typeof record === 'object' &&
        'server_version' in record &&
        record.server_version === version,
    );
    assertWorkoutCanonicalRecord(type, id, record as WorkoutSyncRecord);
  } else {
    requireValue(isPlannerEntity(type));
    assertPlannerCanonicalRecord(type, id, version, record);
  }
}
