import { isNutritionEntity } from './nutrition-sync.js';
import { isHealthEntity } from './health-sync.js';
import { isPlannerEntity } from './planner-sync.js';
import {
  isPrivateDomainEntity,
  isPrivateDomainRecord,
  privateDomainByEntity,
} from './private-domain-sync.js';
import type {
  DeviceRegistrationResponse,
  SyncConflictReply,
  SyncCommand,
  SyncDomain,
  SyncEntityType,
  SyncOperationReply,
  SyncPullReply,
  SyncPullRequest,
  SyncPushReply,
  SyncRecord,
  SyncSnapshotReply,
  SyncSnapshotRequest,
} from './protocol.js';
import { isOffsetTimestamp, type ValidatedSyncPush } from './validation.js';

const maximumResyncLifetimeMilliseconds = 15 * 60 * 1000;

export function assertDeviceRegistrationReply(
  requestedDeviceId: string,
  expectedMinimumClientVersion: number,
  reply: DeviceRegistrationResponse,
): void {
  requireCondition(reply.device_id === requestedDeviceId);
  requireCondition(reply.protocol_version === 1);
  requireCondition(
    reply.minimum_client_version === expectedMinimumClientVersion,
  );
  requireTimestamp(reply.registered_at);
  requireTimestamp(reply.last_seen_at);
  requireTimestamp(reply.server_time);
  requireCondition(
    Date.parse(reply.registered_at) <= Date.parse(reply.last_seen_at),
  );
  requireCondition(
    Date.parse(reply.last_seen_at) <= Date.parse(reply.server_time),
  );
}

export function assertSyncPushReply(
  request: ValidatedSyncPush,
  reply: SyncPushReply,
): void {
  requireCondition(reply.request_id === request.envelope.request_id);
  requireTimestamp(reply.server_time);
  if (reply.request_status === 'rejected') {
    return;
  }

  const commands = request.envelope.commands;
  requireCondition(reply.operation_results.length === commands.length);
  const operationIds = new Set<string>();
  for (const [index, result] of reply.operation_results.entries()) {
    const command = commands[index];
    requireCondition(command !== undefined);
    requireCondition(result.operation_id === command.operation_id);
    requireCondition(!operationIds.has(result.operation_id));
    operationIds.add(result.operation_id);
    if (isHealthEntity(command.entity_type)) assertHealthReply(command, result);
    else {
      assertOperationReply(command, result);
      assertPlannerEffects(command, result);
    }
  }
}

export function assertSyncPullReply(
  request: SyncPullRequest,
  reply: SyncPullReply,
): void {
  requireCondition(reply.domain === request.domain);
  requireTimestamp(reply.server_time);
  if (reply.pull_status === 'full_resync_required') {
    requireCondition(reply.snapshot_cursor >= request.after_cursor);
    requireOpaqueToken(reply.resync_token);
    requireTimestamp(reply.expires_at);
    const lifetimeMilliseconds =
      Date.parse(reply.expires_at) - Date.parse(reply.server_time);
    requireCondition(lifetimeMilliseconds > 0);
    requireCondition(lifetimeMilliseconds <= maximumResyncLifetimeMilliseconds);
    return;
  }

  requireCondition(reply.from_cursor === request.after_cursor);
  requireCondition(reply.next_cursor >= reply.from_cursor);
  requireCondition(!reply.has_more || reply.next_cursor > reply.from_cursor);
  requireCondition(reply.changes.length <= request.limit);
  let previousCursor = reply.from_cursor;
  for (const change of reply.changes) {
    requireCondition(change.cursor > previousCursor);
    requireCondition(change.cursor <= reply.next_cursor);
    previousCursor = change.cursor;
    requireEntityDomain(reply.domain, change.entity_type);
    requireTimestamp(change.changed_at);
    requireCondition(change.version > 0);
    if (change.change_type === 'upsert') {
      requireCanonicalRecord(
        change.entity_type,
        change.entity_id,
        change.version,
        change.record,
      );
    }
  }
}

export function assertSyncSnapshotReply(
  request: SyncSnapshotRequest,
  reply: SyncSnapshotReply,
): void {
  requireCondition(reply.domain === request.domain);
  requireCondition(reply.snapshot_cursor === request.snapshot_cursor);
  requireTimestamp(reply.server_time);
  requireCondition(reply.records.length <= request.limit);
  if (reply.has_more) {
    requireOpaqueToken(reply.next_page_token);
    requireCondition(
      request.page_token === undefined ||
        reply.next_page_token !== request.page_token,
    );
  }

  const entities = new Set<string>();
  for (const record of reply.records) {
    requireEntityDomain(reply.domain, record.entity_type);
    requireTimestamp(record.changed_at);
    requireCondition(record.version > 0);
    const entityKey = `${record.entity_type}\u0000${record.entity_id}`;
    requireCondition(!entities.has(entityKey));
    entities.add(entityKey);
    requireCanonicalRecord(
      record.entity_type,
      record.entity_id,
      record.version,
      record.record,
    );
  }
}

function assertOperationReply(
  command: SyncCommand,
  result: SyncOperationReply,
): void {
  // Compound `effects` / `effect_conflicts` receipts belong to the retained
  // canonical P9 modules; the private sync implementation reports secondary
  // changes only through `operation_effects`.
  requireCondition(!('effects' in result) && !('effect_conflicts' in result));
  switch (result.operation_status) {
    case 'applied':
    case 'duplicate':
      requireCondition(result.server_version > 0);
      if (primaryIsTombstone(command)) {
        requireCondition(Object.keys(result.server_record).length === 0);
      } else {
        requireCanonicalRecord(
          command.entity_type,
          command.entity_id,
          result.server_version,
          result.server_record as SyncRecord,
        );
      }
      return;
    case 'conflict':
      assertConflictReply(command, result.conflict);
      return;
    case 'rejected':
      return;
  }
}

function primaryIsTombstone(command: SyncCommand): boolean {
  if (command.command.startsWith('delete_')) return true;
  if (!isNutritionEntity(command.entity_type)) return false;
  const intent = command.payload.intent as Record<string, unknown>;
  return (
    command.command === 'clear_tdee_day_decision' ||
    (command.command === 'set_library_favorite' &&
      intent.is_favorite === false) ||
    (command.command === 'replace_health_food_logs' &&
      Array.isArray(intent.deleted) &&
      intent.deleted.includes(command.entity_id))
  );
}

function assertConflictReply(
  command: SyncCommand,
  conflict: SyncConflictReply,
): void {
  requireCondition(conflict.entity_type === command.entity_type);
  requireCondition(conflict.entity_id === command.entity_id);
  requireCondition(conflict.base_version === command.base_version);
  requireCondition(conflict.server_version > 0);
  requireTimestamp(conflict.server_changed_at);
  if (conflict.server_change_type === 'delete') {
    requireCondition(Object.keys(conflict.server_record).length === 0);
  } else {
    requireCanonicalRecord(
      conflict.entity_type,
      conflict.entity_id,
      conflict.server_version,
      conflict.server_record as SyncRecord,
    );
  }
}

function requireCanonicalRecord(
  entityType: SyncEntityType,
  entityId: string,
  version: number,
  record: SyncRecord,
): void {
  if (isPrivateDomainEntity(entityType)) {
    requireCondition(
      isPrivateDomainRecord(
        entityType,
        entityId,
        version,
        record as unknown as Readonly<Record<string, unknown>>,
        isOffsetTimestamp,
      ),
    );
    return;
  }
  requireCondition(record.sync_id === entityId);
  requireCondition(record.server_version === version);
  if (isHealthEntity(entityType)) {
    requireCondition('snapshot' in record && 'legacy_id' in record);
    requireCondition(
      typeof record.legacy_id === 'number' &&
        Number.isSafeInteger(record.legacy_id) &&
        record.legacy_id > 0 &&
        record.snapshot.id === record.legacy_id &&
        record.snapshot.sync_id === entityId,
    );
    requireCondition(typeof record.snapshot.user_id === 'string');
    if (entityType === 'health_activity') {
      requireCondition(isOffsetTimestamp(record.snapshot.start_time));
      requireCondition(Array.isArray(record.snapshot.aliases));
    } else requireCondition(typeof record.snapshot.summary_date === 'string');
    return;
  }
  if (isNutritionEntity(entityType)) {
    requireCondition(
      'snapshot' in record && 'legacy_id' in record && 'references' in record,
    );
    const references: unknown = record.references;
    requireCondition(
      references !== null &&
        typeof references === 'object' &&
        !Array.isArray(references),
    );
    if (entityType === 'nutrition_preferences') {
      requireCondition(record.snapshot.user_id === record.legacy_id);
    } else if (entityType === 'fasting_session') {
      requireCondition(
        record.legacy_id === entityId && record.snapshot.id === entityId,
      );
    } else {
      requireCondition(
        typeof record.legacy_id === 'number' &&
          Number.isSafeInteger(record.legacy_id) &&
          record.legacy_id > 0 &&
          record.snapshot.id === record.legacy_id,
      );
    }
    requireCondition(isOffsetTimestamp(record.snapshot.created_at));
    return;
  }
  if (isPlannerEntity(entityType)) {
    requireCondition('snapshot' in record && 'legacy_id' in record);
    requireCondition(record.snapshot.id === record.legacy_id);
    if (entityType === 'recovery_session')
      requireCondition(record.legacy_id === entityId);
    else
      requireCondition(
        typeof record.legacy_id === 'number' &&
          Number.isSafeInteger(record.legacy_id) &&
          record.legacy_id > 0 &&
          record.snapshot.sync_id === entityId,
      );
    requireCondition(
      isOffsetTimestamp(record.snapshot.created_at) &&
        isOffsetTimestamp(record.snapshot.updated_at),
    );
    return;
  }
  if (entityType === 'custom_exercise') {
    requireCondition('snapshot' in record && 'legacy_id' in record);
    requireCondition(
      record.legacy_id === entityId && record.snapshot.id === entityId,
    );
    requireCondition(typeof record.snapshot.canonical_name === 'string');
    requireCondition(Array.isArray(record.snapshot.logged_metrics));
    requireCondition(!('user_id' in record.snapshot));
    return;
  }
  if (entityType === 'workout' || entityType === 'routine') {
    requireCondition('snapshot' in record && 'legacy_id' in record);
    requireCondition(
      typeof record.legacy_id === 'number' &&
        Number.isSafeInteger(record.legacy_id) &&
        record.legacy_id > 0,
    );
    requireCondition(record.snapshot.id === entityId);
    if (entityType === 'workout')
      requireCondition(isOffsetTimestamp(record.snapshot.logged_at));
    else requireCondition(typeof record.snapshot.name === 'string');
    requireCondition(Array.isArray(record.snapshot.exercises));
    return;
  }
  requireCondition('logged_at' in record);
  requireTimestamp(record.logged_at);
  if (entityType === 'weight_entry') {
    requireCondition('weight_kg' in record && 'log_source' in record);
    requireCondition(!('amount_ml' in record));
  } else {
    requireCondition('amount_ml' in record);
    requireCondition(!('weight_kg' in record) && !('log_source' in record));
  }
}

function requireEntityDomain(
  domain: SyncDomain,
  entityType: SyncEntityType,
): void {
  requireCondition(
    (domain === 'weight' && entityType === 'weight_entry') ||
      (domain === 'water' && entityType === 'water_entry') ||
      (domain === 'workouts' && entityType === 'workout') ||
      (domain === 'custom_exercises' && entityType === 'custom_exercise') ||
      (domain === 'routines' && entityType === 'routine') ||
      (domain === 'planner' &&
        (isPlannerEntity(entityType) || entityType === 'workout')) ||
      (domain === 'nutrition' && isNutritionEntity(entityType)) ||
      (domain === 'health' && isHealthEntity(entityType)) ||
      (isPrivateDomainEntity(entityType) &&
        privateDomainByEntity[entityType] === domain),
  );
}

function requireTimestamp(value: string): void {
  requireCondition(isOffsetTimestamp(value));
}

function requireOpaqueToken(value: string): void {
  requireCondition(value.length >= 1 && value.length <= 4096);
  requireCondition(!/\s/u.test(value));
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    requireCondition(codeUnit > 0x1f && codeUnit !== 0x7f);
  }
}

function requireCondition(condition: boolean): asserts condition {
  if (!condition) throw new RangeError('Invalid Saker sync reply.');
}

/** A provider alias may converge to a pre-existing canonical health identity.
 * One explicit effect carries that identity; the operation ID and original
 * conditional intent remain immutable. No other domain admits this redirect. */
function assertHealthReply(
  command: SyncCommand,
  result: SyncOperationReply,
): void {
  const effects = result.operation_effects ?? [];
  if (result.operation_status === 'rejected') {
    requireCondition(effects.length === 0);
    return;
  }
  requireCondition(effects.length === 1);
  const effect = effects[0];
  requireCondition(effect !== undefined);
  requireCondition(
    effect.entity_type === command.entity_type && effect.version > 0,
  );
  requireTimestamp(effect.changed_at);
  if (effect.change_type === 'upsert')
    requireCanonicalRecord(
      effect.entity_type,
      effect.entity_id,
      effect.version,
      effect.record as SyncRecord,
    );
  else requireCondition(Object.keys(effect.record ?? {}).length === 0);
  if (result.operation_status === 'conflict') {
    const c = result.conflict;
    requireCondition(c !== undefined);
    requireCondition(
      c.entity_id === command.entity_id &&
        c.entity_type === command.entity_type &&
        c.base_version === command.base_version &&
        c.server_version === effect.version &&
        c.server_change_type === effect.change_type &&
        c.server_changed_at === effect.changed_at,
    );
    requireCondition(
      JSON.stringify(c.server_record) === JSON.stringify(effect.record ?? {}),
    );
  } else {
    requireCondition(result.server_version === effect.version);
    requireCondition(
      JSON.stringify(result.server_record) ===
        JSON.stringify(effect.record ?? {}),
    );
    if (command.command.startsWith('delete_'))
      requireCondition(effect.change_type === 'delete');
    else requireCondition(effect.change_type === 'upsert');
  }
}

function assertPlannerEffects(
  command: SyncCommand,
  result: SyncOperationReply,
): void {
  const effects = result.operation_effects ?? [];
  if (
    !isPlannerEntity(command.entity_type) &&
    !isNutritionEntity(command.entity_type)
  ) {
    requireCondition(effects.length === 0);
    return;
  }
  const success =
    result.operation_status === 'applied' ||
    result.operation_status === 'duplicate';
  const requested = command.payload.effects as {
    entity_type: string;
    entity_id: string;
    base_version: number;
  }[];
  if (success) requireCondition(effects.length === requested.length);
  requireCondition(effects.length <= 400);
  const seen = new Set<string>();
  for (const effect of effects) {
    requireCondition(
      isNutritionEntity(command.entity_type)
        ? isNutritionEntity(effect.entity_type)
        : isPlannerEntity(effect.entity_type) ||
            effect.entity_type === 'workout',
    );
    const key = effect.entity_type + ':' + effect.entity_id;
    requireCondition(!seen.has(key));
    seen.add(key);
    requireCondition(effect.version > 0);
    requireTimestamp(effect.changed_at);
    if (effect.change_type === 'upsert')
      requireCanonicalRecord(
        effect.entity_type,
        effect.entity_id,
        effect.version,
        effect.record as SyncRecord,
      );
    else requireCondition(Object.keys(effect.record ?? {}).length === 0);
    if (success) {
      const expected = requested.find(
        (r) =>
          r.entity_type === effect.entity_type &&
          r.entity_id === effect.entity_id,
      );
      requireCondition(
        expected !== undefined && effect.version === expected.base_version + 1,
      );
    }
  }
  if (success) {
    const primary = effects.find(
      (e) =>
        e.entity_type === command.entity_type &&
        e.entity_id === command.entity_id,
    );
    requireCondition(primary?.version === result.server_version);
    requireCondition(
      JSON.stringify(primary.record ?? {}) ===
        JSON.stringify(result.server_record),
    );
  }
}
