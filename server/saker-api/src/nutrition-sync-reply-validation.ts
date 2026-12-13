import { isDeepStrictEqual } from 'node:util';
import type { SyncCommand, SyncOperationReply } from './protocol.js';
import {
  assertNutritionCanonicalRecord,
  isNutritionEntity,
  readNutritionEffects,
} from './nutrition-sync-validation.js';
import { isOffsetTimestamp } from './validation.js';

/** The response must account for every declared effect before any local ACK.
 * A conflict may cover a subset; absence is explicit and carries no fake head.
 */
export function assertNutritionOperationReply(
  command: SyncCommand,
  result: SyncOperationReply,
): void {
  const expected = readNutritionEffects(command);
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
              isNutritionEntity(conflict.entity_type),
          );
          assertNutritionCanonicalRecord(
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
  let cursor = 0;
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
    requireValue(
      change.cursor > cursor && isOffsetTimestamp(change.changed_at),
    );
    seen.add(key);
    cursor = change.cursor;
    if (change.change_type === 'upsert') {
      requireValue(isNutritionEntity(change.entity_type));
      assertNutritionCanonicalRecord(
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
  if (!condition) throw new RangeError('Invalid nutrition compound reply.');
}
