import {
  isHealthEntity,
  maximumHealthCommandBytes,
  maximumHealthRequestBytes,
  validateHealthCommand,
} from './health-sync.js';
import {
  isNutritionEntity,
  validateNutritionCommand,
} from './nutrition-sync.js';
import { isPlannerEntity, validatePlannerCommand } from './planner-sync.js';
import { validateRoutineCommand } from './routine-sync.js';
import { validateCustomExerciseCommand } from './custom-exercise-sync.js';
import { validateWorkoutCommand } from './workout-sync.js';
import {
  isPrivateDomainEntity,
  validatePrivateDomainCommand,
} from './private-domain-sync.js';
import type { SakerApiConfig } from './config.js';
import { ApiError, requestTooLarge } from './errors.js';
import {
  maximumCommandPayloadBytes,
  maximumRequestBytes,
  maximumPushOperations,
  retentionDays,
  syncProtocolVersion,
  type SyncCommand,
  type SyncCommandEnvelope,
} from './protocol.js';

const offsetTimestampPattern =
  /^(\d{4})-(\d{2})-(\d{2})[tT](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?([zZ]|([+-])(\d{2}):(\d{2}))$/;
const maximumCommandFutureSkewMilliseconds = 5 * 60 * 1000;
const receiptRetentionMilliseconds = retentionDays * 24 * 60 * 60 * 1000;
const maximumPayloadTraversalNodes = 10_000;

export type CommandAgeClassification =
  'within_retention' | 'too_far_in_future' | 'outside_receipt_retention';

export interface ValidatedSyncPush {
  readonly envelope: SyncCommandEnvelope;
  readonly commandAgeByOperationId: Readonly<
    Record<string, CommandAgeClassification>
  >;
}

type PayloadValueKind = 'integer' | 'number' | 'string' | 'timestamp';

interface CommandPayloadSpecification {
  readonly entityType: SyncCommand['entity_type'];
  readonly fields: Readonly<Record<string, PayloadValueKind>>;
}

const commandPayloadSpecifications: Readonly<
  Record<string, CommandPayloadSpecification>
> = Object.freeze({
  create_weight_entry: Object.freeze({
    entityType: 'weight_entry',
    fields: Object.freeze({
      weight_kg: 'number',
      logged_at: 'timestamp',
      log_source: 'string',
    }),
  }),
  update_weight_entry: Object.freeze({
    entityType: 'weight_entry',
    fields: Object.freeze({
      weight_kg: 'number',
      logged_at: 'timestamp',
      log_source: 'string',
    }),
  }),
  delete_weight_entry: Object.freeze({
    entityType: 'weight_entry',
    fields: Object.freeze({ deleted_at: 'timestamp' }),
  }),
  create_water_entry: Object.freeze({
    entityType: 'water_entry',
    fields: Object.freeze({ amount_ml: 'integer', logged_at: 'timestamp' }),
  }),
  update_water_entry: Object.freeze({
    entityType: 'water_entry',
    fields: Object.freeze({ amount_ml: 'integer' }),
  }),
  delete_water_entry: Object.freeze({
    entityType: 'water_entry',
    fields: Object.freeze({ deleted_at: 'timestamp' }),
  }),
});

const ownershipFields = new Set([
  'owner_id',
  'ownerId',
  'user_id',
  'userId',
  'account_id',
  'accountId',
  'profile_id',
  'profileId',
  'local_profile_id',
  'localProfileId',
  'data_space_id',
  'dataSpaceId',
  'remote_user_id',
  'remoteUserId',
]);

export function requireCompatibleClient(
  protocolVersion: number,
  clientVersion: number,
  config: SakerApiConfig,
): void {
  if (protocolVersion !== syncProtocolVersion) {
    throw new ApiError(
      426,
      'protocol_version_unsupported',
      'client_upgrade_required',
      'This synchronization protocol version is not supported.',
      { minimumClientVersion: config.minimumClientVersion },
    );
  }
  if (clientVersion < config.minimumClientVersion) {
    throw new ApiError(
      426,
      'client_upgrade_required',
      'client_upgrade_required',
      'This Saker client must be upgraded before synchronization.',
      { minimumClientVersion: config.minimumClientVersion },
    );
  }
}

export function validatePushEnvelope(
  envelope: SyncCommandEnvelope,
  config: SakerApiConfig,
  now: Date = new Date(),
): ValidatedSyncPush {
  requireCompatibleClient(
    envelope.protocol_version,
    envelope.client_version,
    config,
  );
  if (envelope.commands.length === 0) {
    throw invalidBatch('A push batch must contain at least one command.');
  }
  if (envelope.commands.length > maximumPushOperations) {
    throw requestTooLarge(
      `A push batch may contain at most ${String(maximumPushOperations)} commands.`,
    );
  }
  requireOffsetTimestamp(envelope.sent_at, 'sent_at');
  const health = envelope.commands.some((c) => isHealthEntity(c.entity_type));
  if (health && envelope.commands.length !== 1) {
    throw invalidBatch('Health observations require a single-operation batch.');
  }
  if (
    serializedPayloadBytes(envelope) >
    (health ? maximumHealthRequestBytes : maximumRequestBytes)
  ) {
    throw requestTooLarge('The sync request exceeds its domain byte limit.');
  }

  const deviceId = envelope.commands[0]?.device_id;
  const operationIds = new Set<string>();
  const aggregates = new Set<string>();
  const commandAgeByOperationId: Record<string, CommandAgeClassification> = {};
  for (const command of envelope.commands) {
    if (command.device_id !== deviceId) {
      throw invalidBatch(
        'Every command in one batch must use the same device ID.',
      );
    }
    if (operationIds.has(command.operation_id)) {
      throw invalidBatch('A push batch contains a duplicate operation ID.');
    }
    operationIds.add(command.operation_id);
    const aggregate = `${command.entity_type}:${command.entity_id}`;
    if (aggregates.has(aggregate)) {
      throw invalidBatch(
        'A push batch may contain only one command for each entity aggregate.',
      );
    }
    aggregates.add(aggregate);
    // Typed aggregate payloads are measured in PostgreSQL JSONB text form,
    // matching the octet_length(payload::text) admission in SQL.
    const typedAggregatePayload =
      command.entity_type === 'workout' ||
      command.entity_type === 'routine' ||
      command.entity_type === 'custom_exercise' ||
      isNutritionEntity(command.entity_type) ||
      isPlannerEntity(command.entity_type);
    if (
      serializedPayloadBytes(command.payload, typedAggregatePayload) >
      (isHealthEntity(command.entity_type)
        ? maximumHealthCommandBytes
        : maximumCommandPayloadBytes)
    ) {
      throw requestTooLarge('A command payload exceeds its domain byte limit.');
    }
    // The P5 domain registry is intentionally flat. Validate it before the
    // ownership walk so adversarial nesting is rejected without recursive
    // work while the transport-size classification above remains stable.
    if (isHealthEntity(command.entity_type))
      validateHealthCommand(command, isOffsetTimestamp);
    else if (isPrivateDomainEntity(command.entity_type))
      validatePrivateDomainCommand(command, isOffsetTimestamp);
    else if (command.entity_type === 'workout')
      validateWorkoutCommand(command, isOffsetTimestamp);
    else if (command.entity_type === 'routine')
      validateRoutineCommand(command, isOffsetTimestamp);
    else if (command.entity_type === 'custom_exercise')
      validateCustomExerciseCommand(command);
    else if (isPlannerEntity(command.entity_type))
      validatePlannerCommand(command, isOffsetTimestamp);
    else if (isNutritionEntity(command.entity_type))
      validateNutritionCommand(command, isOffsetTimestamp);
    else validateCommandStructure(command);
    rejectOwnershipFields(command.payload, 'payload');
    commandAgeByOperationId[command.operation_id] = classifyCommandAge(
      command.created_at,
      now,
    );
  }
  return Object.freeze({
    commandAgeByOperationId: Object.freeze(commandAgeByOperationId),
    envelope,
  });
}

/**
 * Classifies a structurally valid command timestamp for later per-operation
 * handling. P5 request validation deliberately does not reject a whole batch
 * because one command is outside these temporal bounds.
 */
export function classifyCommandAge(
  createdAt: string,
  now: Date,
): CommandAgeClassification {
  if (!isOffsetTimestamp(createdAt)) {
    throw new RangeError(
      'createdAt must be a valid ISO-8601 offset timestamp.',
    );
  }
  if (!Number.isFinite(now.getTime())) {
    throw new RangeError('now must be a valid Date.');
  }
  const createdAtMilliseconds = Date.parse(createdAt);
  const difference = createdAtMilliseconds - now.getTime();
  if (difference > maximumCommandFutureSkewMilliseconds) {
    return 'too_far_in_future';
  }
  if (-difference > receiptRetentionMilliseconds) {
    return 'outside_receipt_retention';
  }
  return 'within_retention';
}

export function isOffsetTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = offsetTimestampPattern.exec(value);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const offsetHour = match[10] === undefined ? 0 : Number(match[10]);
  const offsetMinute = match[11] === undefined ? 0 : Number(match[11]);

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month) ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    offsetHour > 23 ||
    offsetMinute > 59
  ) {
    return false;
  }
  return Number.isFinite(Date.parse(value));
}

function validateCommandStructure(command: SyncCommand): void {
  requireOffsetTimestamp(command.created_at, 'command.created_at');
  if (command.payload_version !== 1) {
    throw invalidBatch('Weight and Water payload_version must be exactly 1.');
  }

  const specification = commandPayloadSpecifications[command.command];
  if (specification?.entityType !== command.entity_type) {
    throw invalidBatch(
      `Command ${command.command} is not valid for ${command.entity_type}.`,
    );
  }
  const payload: unknown = command.payload;
  if (
    payload === null ||
    Array.isArray(payload) ||
    typeof payload !== 'object'
  ) {
    throw invalidBatch('command.payload must be a JSON object.');
  }
  const payloadObject = payload as Readonly<Record<string, unknown>>;

  const actualKeys = Object.keys(payloadObject);
  const expectedKeys = Object.keys(specification.fields);
  for (const key of actualKeys) {
    if (!(key in specification.fields)) {
      throw invalidBatch(
        `payload.${key} is not accepted for ${command.command}.`,
      );
    }
  }
  for (const [key, kind] of Object.entries(specification.fields)) {
    if (!Object.hasOwn(payloadObject, key)) {
      throw invalidBatch(`payload.${key} is required for ${command.command}.`);
    }
    validatePayloadValue(payloadObject[key], kind, `payload.${key}`);
  }
  if (actualKeys.length !== expectedKeys.length) {
    throw invalidBatch(`The payload for ${command.command} is malformed.`);
  }
}

function validatePayloadValue(
  value: unknown,
  kind: PayloadValueKind,
  path: string,
): void {
  switch (kind) {
    case 'integer':
      if (typeof value === 'number' && Number.isInteger(value)) return;
      break;
    case 'number':
      if (typeof value === 'number' && Number.isFinite(value)) return;
      break;
    case 'string':
      if (typeof value === 'string') return;
      break;
    case 'timestamp':
      if (isOffsetTimestamp(value)) return;
      break;
  }
  throw invalidBatch(`${path} has an invalid structural value.`);
}

function requireOffsetTimestamp(value: unknown, path: string): void {
  if (!isOffsetTimestamp(value)) {
    throw invalidBatch(
      `${path} must be a valid ISO-8601 timestamp with offset.`,
    );
  }
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function rejectOwnershipFields(value: unknown, path: string): void {
  const pending: { readonly path: string; readonly value: unknown }[] = [
    { path, value },
  ];
  const visited = new WeakSet<object>();
  let traversedNodes = 0;
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined) break;
    if (
      current.value === null ||
      (typeof current.value !== 'object' && !Array.isArray(current.value))
    ) {
      continue;
    }
    const objectValue = current.value;
    if (visited.has(objectValue)) {
      throw invalidBatch('command.payload must be acyclic JSON data.');
    }
    visited.add(objectValue);
    traversedNodes += 1;
    if (traversedNodes > maximumPayloadTraversalNodes) {
      throw invalidBatch('command.payload exceeds the structural node limit.');
    }

    const entries = Array.isArray(current.value)
      ? current.value.map((entry, index): readonly [string, unknown] => [
          String(index),
          entry,
        ])
      : Object.entries(current.value as Readonly<Record<string, unknown>>);
    for (const [key, entry] of entries) {
      if (!Array.isArray(current.value) && ownershipFields.has(key)) {
        throw invalidBatch(
          `${current.path}.${key} is not accepted; ownership is auth-derived.`,
        );
      }
      pending.push({
        path: Array.isArray(current.value)
          ? `${current.path}[${key}]`
          : `${current.path}.${key}`,
        value: entry,
      });
    }
  }
}

function serializedPayloadBytes(value: unknown, postgresJsonb = false): number {
  const pending: unknown[] = [value];
  const visited = new WeakSet<object>();
  let serializedBytes = 0;
  let traversedNodes = 0;

  while (pending.length > 0) {
    const current = pending.pop();
    if (current === null) {
      serializedBytes += 4;
    } else if (
      typeof current === 'string' ||
      typeof current === 'number' ||
      typeof current === 'boolean'
    ) {
      if (typeof current === 'number' && !Number.isFinite(current)) {
        throw invalidBatch('command.payload must contain finite JSON numbers.');
      }
      serializedBytes +=
        postgresJsonb && typeof current === 'number'
          ? postgresJsonNumberBytes(current)
          : Buffer.byteLength(JSON.stringify(current), 'utf8');
    } else if (Array.isArray(current)) {
      requireUnvisitedPayloadNode(current, visited);
      traversedNodes = incrementPayloadNodeCount(traversedNodes);
      serializedBytes +=
        2 + Math.max(0, current.length - 1) * (postgresJsonb ? 2 : 1);
      for (const entry of current) pending.push(entry);
    } else if (typeof current === 'object') {
      requireUnvisitedPayloadNode(current, visited);
      traversedNodes = incrementPayloadNodeCount(traversedNodes);
      const entries = Object.entries(current);
      serializedBytes +=
        2 + Math.max(0, entries.length - 1) * (postgresJsonb ? 2 : 1);
      for (const [key, entry] of entries) {
        serializedBytes +=
          Buffer.byteLength(JSON.stringify(key), 'utf8') +
          (postgresJsonb ? 2 : 1);
        pending.push(entry);
      }
    } else {
      throw invalidBatch('command.payload must be serializable JSON data.');
    }

    if (serializedBytes > maximumCommandPayloadBytes) return serializedBytes;
  }
  return serializedBytes;
}

/**
 * PostgREST receives JSON.stringify's finite numeric literal. PostgreSQL JSONB
 * expands its exponent into decimal digits; its object/array separators also
 * include spaces. Admission must use that same 64 KiB representation as SQL.
 * Count digits without allocating an expanded number or changing payload bytes.
 */
function postgresJsonNumberBytes(value: number): number {
  const literal = JSON.stringify(value);
  const exponentAt = literal.indexOf('e');
  if (exponentAt < 0) return literal.length;
  const sign = literal.startsWith('-') ? 1 : 0;
  const mantissa = literal.slice(sign, exponentAt);
  const dot = mantissa.indexOf('.');
  const digits = mantissa.length - (dot < 0 ? 0 : 1);
  const decimalPosition =
    (dot < 0 ? mantissa.length : dot) + Number(literal.slice(exponentAt + 1));
  if (decimalPosition <= 0) return sign + 2 - decimalPosition + digits;
  if (decimalPosition >= digits) return sign + decimalPosition;
  return sign + digits + 1;
}

function requireUnvisitedPayloadNode(
  value: object,
  visited: WeakSet<object>,
): void {
  if (visited.has(value)) {
    throw invalidBatch('command.payload must be acyclic JSON data.');
  }
  visited.add(value);
}

function incrementPayloadNodeCount(current: number): number {
  const next = current + 1;
  if (next > maximumPayloadTraversalNodes) {
    throw invalidBatch('command.payload exceeds the structural node limit.');
  }
  return next;
}

function invalidBatch(message: string): ApiError {
  return new ApiError(400, 'invalid_batch', 'permanent_request', message);
}
