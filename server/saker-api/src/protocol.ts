import type { Delegation } from './delegation.js';
import type { ExternalAuthorization } from './permissions.js';
import type { PlannerSyncEntityType } from './planner-sync-fields.js';
import type { NutritionSyncEntityType } from './nutrition-sync-fields.js';

export const syncProtocolVersion = 1;
export const minimumClientVersion = 1;
export const maximumPushOperations = 100;
export const maximumCommandPayloadBytes = 64 * 1024;
export const defaultPullLimit = 200;
export const maximumPullLimit = 1000;
export const maximumRequestBytes = 1024 * 1024;
export const retentionDays = 365;

export const syncDomains = ['weight', 'water'] as const;
export type SyncDomain =
  | (typeof syncDomains)[number]
  | 'workouts'
  | 'custom_exercises'
  | 'routines'
  | 'planner'
  | 'nutrition'
  | 'health'
  | 'weight_goals'
  | 'private_preferences';

export const syncEntityTypes = [
  'weight_entry',
  'water_entry',
  'workout',
  'custom_exercise',
  'routine',
  'training_program',
  'planned_workout',
  'planned_recovery',
  'recovery_session',
  'food_log',
  'fasting_session',
  'recipe',
  'custom_food',
  'library_favorite',
  'nutrition_goal',
  'nutrition_checkin',
  'nutrition_preferences',
  'tdee_day_decision',
  'health_activity',
  'health_summary',
  'weight_goal',
  'private_preference',
] as const;
export type SyncEntityType = (typeof syncEntityTypes)[number];

export interface AuthenticatedPrincipal {
  readonly delegation?: Delegation;
  readonly subject: string;
  readonly accessToken: string;
  readonly sessionId?: string;
  readonly external?: ExternalAuthorization;
}

export interface DeviceRegistrationRequest {
  readonly protocol_version: number;
  readonly client_version: number;
  readonly platform: 'android' | 'ios';
  readonly app_version: string;
  readonly app_build: number;
}

export interface DeviceRegistrationResponse {
  readonly device_id: string;
  readonly device_status: 'active';
  readonly protocol_version: number;
  readonly minimum_client_version: number;
  readonly registered_at: string;
  readonly last_seen_at: string;
  readonly server_time: string;
}

export interface SyncCommand {
  readonly operation_id: string;
  readonly device_id: string;
  readonly entity_type: SyncEntityType;
  readonly entity_id: string;
  readonly command: string;
  readonly base_version: number;
  readonly payload_version: number;
  readonly created_at: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface SyncCommandEnvelope {
  readonly request_id: string;
  readonly protocol_version: number;
  readonly client_version: number;
  readonly sent_at: string;
  readonly commands: readonly SyncCommand[];
}

export interface SyncPullRequest {
  readonly device_id: string;
  readonly domain: SyncDomain;
  readonly protocol_version: number;
  readonly client_version: number;
  readonly after_cursor: number;
  readonly limit: number;
}

export interface SyncSnapshotRequest {
  readonly device_id: string;
  readonly domain: SyncDomain;
  readonly protocol_version: number;
  readonly client_version: number;
  readonly snapshot_cursor: number;
  readonly resync_token: string;
  readonly page_token?: string;
  readonly limit: number;
}

export interface WeightSyncRecord {
  readonly sync_id: string;
  readonly weight_kg: number;
  readonly logged_at: string;
  readonly log_source: string;
  readonly server_version: number;
}

export interface WaterSyncRecord {
  readonly sync_id: string;
  readonly amount_ml: number;
  readonly logged_at: string;
  readonly server_version: number;
}

/**
 * Private-sync record envelopes served by the surviving self-host sync
 * implementation (workout-sync.ts, routine-sync.ts, planner-sync.ts, ...).
 */
export interface PrivateWorkoutSyncRecord {
  readonly sync_id: string;
  readonly server_version: number;
  readonly legacy_id: number;
  readonly snapshot: Readonly<Record<string, unknown>>;
}
export interface PrivateRoutineSyncRecord {
  readonly sync_id: string;
  readonly server_version: number;
  readonly legacy_id: number;
  readonly snapshot: Readonly<Record<string, unknown>>;
}
export interface PrivateCustomExerciseSyncRecord {
  readonly sync_id: string;
  readonly server_version: number;
  readonly legacy_id: string;
  readonly snapshot: Readonly<Record<string, unknown>>;
}
export interface PrivatePlannerSyncRecord {
  readonly sync_id: string;
  readonly server_version: number;
  readonly legacy_id: number | string;
  readonly snapshot: Readonly<Record<string, unknown>>;
}
export interface PrivateNutritionSyncRecord extends PrivatePlannerSyncRecord {
  readonly references: Readonly<Record<string, string | null>>;
  readonly device_identity?: Readonly<Record<string, unknown>>;
}
export interface SyncOperationEffect {
  readonly entity_type: SyncEntityType;
  readonly entity_id: string;
  readonly version: number;
  readonly changed_at: string;
  readonly change_type: SyncChangeType;
  readonly record?: SyncRecord | SyncTombstoneRecord;
}
interface SyncOperationEffects {
  readonly operation_effects?: readonly SyncOperationEffect[];
}
/**
 * Canonical `data` record envelopes used by the retained P7/P9 validation
 * modules (workout-sync-validation.ts, nutrition-sync-*.ts, planner-sync-*.ts).
 */
export interface WorkoutSyncRecord {
  readonly sync_id: string;
  readonly server_version: number;
  readonly payload_version: 1;
  readonly entity_type: 'workout' | 'routine' | 'custom_exercise';
  readonly data: Readonly<Record<string, unknown>>;
}
export interface NutritionSyncRecord {
  readonly sync_id: string;
  readonly server_version: number;
  readonly payload_version: 1;
  readonly entity_type: NutritionSyncEntityType;
  readonly data: Readonly<Record<string, unknown>>;
}
export interface PlannerSyncRecord {
  readonly sync_id: string;
  readonly server_version: number;
  readonly payload_version: 1;
  readonly entity_type: PlannerSyncEntityType;
  readonly data: Readonly<Record<string, unknown>>;
}
export type SyncRecord =
  | WeightSyncRecord
  | WaterSyncRecord
  | PrivateWorkoutSyncRecord
  | PrivateCustomExerciseSyncRecord
  | PrivateRoutineSyncRecord
  | PrivatePlannerSyncRecord
  | PrivateNutritionSyncRecord
  | WorkoutSyncRecord
  | NutritionSyncRecord
  | PlannerSyncRecord;
export type SyncTombstoneRecord = Readonly<Record<string, never>>;

export type SyncChangeType = 'upsert' | 'delete';

export interface SyncConflictReply {
  readonly code: string;
  readonly entity_type: SyncEntityType;
  readonly entity_id: string;
  readonly base_version: number;
  readonly server_version: number;
  readonly server_change_type: SyncChangeType;
  readonly server_changed_at: string;
  readonly message?: string;
  readonly server_record: SyncRecord | SyncTombstoneRecord;
}

export interface SyncAppliedOperationReply extends SyncOperationEffects {
  readonly operation_id: string;
  readonly operation_status: 'applied';
  readonly server_version: number;
  readonly server_record: SyncRecord | SyncTombstoneRecord;
  readonly effects?: readonly SyncChangeReply[];
}

export interface SyncDuplicateOperationReply extends SyncOperationEffects {
  readonly operation_id: string;
  readonly operation_status: 'duplicate';
  readonly server_version: number;
  readonly server_record: SyncRecord | SyncTombstoneRecord;
  readonly effects?: readonly SyncChangeReply[];
}

export interface SyncConflictOperationReply extends SyncOperationEffects {
  readonly operation_id: string;
  readonly operation_status: 'conflict';
  readonly conflict: SyncConflictReply;
  readonly effect_conflicts?: never;
}

export type SyncEffectConflictReply =
  | SyncConflictReply
  | {
      readonly code: string;
      readonly entity_type: SyncEntityType;
      readonly entity_id: string;
      readonly base_version: number;
      readonly server_version: null;
    };
export interface SyncCompoundConflictOperationReply extends SyncOperationEffects {
  readonly operation_id: string;
  readonly operation_status: 'conflict';
  readonly conflict?: never;
  readonly effect_conflicts: readonly SyncEffectConflictReply[];
}

export interface SyncRejectedOperationReply extends SyncOperationEffects {
  readonly operation_id: string;
  readonly operation_status: 'rejected';
  readonly error_code: string;
  readonly error_message?: string;
}

export type SyncOperationReply =
  | SyncAppliedOperationReply
  | SyncDuplicateOperationReply
  | SyncConflictOperationReply
  | SyncCompoundConflictOperationReply
  | SyncRejectedOperationReply;

export interface SyncAcceptedPushReply {
  readonly request_id: string;
  readonly request_status: 'accepted';
  readonly server_time: string;
  readonly operation_results: readonly SyncOperationReply[];
}

export interface SyncRejectedPushReply {
  readonly request_id: string;
  readonly request_status: 'rejected';
  readonly server_time: string;
  readonly operation_results: readonly [];
  readonly request_error_code: string;
  readonly request_error_message?: string;
}

export type SyncPushReply = SyncAcceptedPushReply | SyncRejectedPushReply;

interface SyncChangeReplyBase {
  readonly cursor: number;
  readonly entity_type: SyncEntityType;
  readonly entity_id: string;
  readonly version: number;
  readonly changed_at: string;
}

export interface SyncUpsertChangeReply extends SyncChangeReplyBase {
  readonly change_type: 'upsert';
  readonly record: SyncRecord;
}

export interface SyncDeleteChangeReply extends SyncChangeReplyBase {
  readonly change_type: 'delete';
}

export type SyncChangeReply = SyncUpsertChangeReply | SyncDeleteChangeReply;

export interface SyncChangePageReply {
  readonly pull_status: 'changes';
  readonly domain: SyncDomain;
  readonly from_cursor: number;
  readonly next_cursor: number;
  readonly has_more: boolean;
  readonly server_time: string;
  readonly changes: readonly SyncChangeReply[];
}

export interface SyncFullResyncRequiredReply {
  readonly pull_status: 'full_resync_required';
  readonly domain: SyncDomain;
  readonly reason_code: string;
  readonly snapshot_cursor: number;
  readonly resync_token: string;
  readonly expires_at: string;
  readonly server_time: string;
}

export type SyncPullReply = SyncChangePageReply | SyncFullResyncRequiredReply;

export interface SyncSnapshotRecordReply {
  readonly entity_type: SyncEntityType;
  readonly entity_id: string;
  readonly change_type: 'upsert';
  readonly version: number;
  readonly changed_at: string;
  readonly record: SyncRecord;
}

interface SyncSnapshotReplyBase {
  readonly domain: SyncDomain;
  readonly snapshot_cursor: number;
  readonly server_time: string;
  readonly records: readonly SyncSnapshotRecordReply[];
}

export interface SyncSnapshotPageReply extends SyncSnapshotReplyBase {
  readonly has_more: true;
  readonly next_page_token: string;
}

export interface SyncSnapshotTerminalReply extends SyncSnapshotReplyBase {
  readonly has_more: false;
}

export type SyncSnapshotReply =
  SyncSnapshotPageReply | SyncSnapshotTerminalReply;

export interface SakerAccountSetupDocument {
  readonly schema_version: 1;
  readonly auth_public_key: string;
  readonly operator_name: string;
  readonly privacy_notice: string;
  readonly support_contact: string;
}

export interface SakerDiscoveryDocument {
  readonly discovery_version: 1;
  readonly instance_id: string;
  readonly canonical_origin: string;
  readonly api_base_uri: string;
  readonly supported_api_versions: readonly [1];
  readonly auth_issuer: string;
  readonly capabilities: readonly string[];
  readonly minimum_client_version: number;
  readonly account_setup?: SakerAccountSetupDocument;
}

export interface SakerInstanceDocument extends SakerDiscoveryDocument {
  readonly server_time: string;
  readonly sync: {
    readonly protocol_versions: readonly [1];
    readonly domains: readonly SyncDomain[];
    readonly maximum_push_operations: number;
    readonly default_pull_limit: number;
    readonly maximum_pull_limit: number;
    readonly receipt_retention_days: number;
    readonly tombstone_retention_days: number;
    readonly cursor_retention_days: number;
  };
}
