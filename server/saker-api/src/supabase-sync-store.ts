import type {
  AuthenticatedPrincipal,
  DeviceRegistrationRequest,
  DeviceRegistrationResponse,
  SyncPullReply,
  SyncPullRequest,
  SyncPushReply,
  SyncSnapshotReply,
  SyncSnapshotRequest,
} from './protocol.js';
import type { PostgrestRpc } from './postgrest-rpc.js';
import type { SyncStore } from './store.js';
import type { ValidatedSyncPush } from './validation.js';

export interface SupabaseSyncStoreOptions {
  readonly rpc: PostgrestRpc;
  readonly contractRpcName?: string;
  readonly expectedContractVersion?: number;
  readonly readinessCacheMilliseconds?: number;
  readonly nowMilliseconds?: () => number;
}

const defaultContractRpcName = 'saker_sync_contract_version';
const defaultExpectedContractVersion = 4;
const defaultReadinessCacheMilliseconds = 5_000;

/**
 * The shared nutrition and planner streams store two projections of one record:
 * `legacy_id`/`snapshot`/`references` for this API's clients and
 * `payload_version`/`entity_type`/`data` for the released direct readers. This
 * API serves exactly the first, so older self-host clients keep their wire
 * shape and the second projection never leaves the database.
 */
const releasedProjectionKeys = new Set([
  'payload_version',
  'entity_type',
  'data',
]);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function selfHostField<T>(holder: T, key: string): T {
  if (!isObject(holder)) return holder;
  const record = holder[key];
  if (!isObject(record) || !('snapshot' in record) || !('data' in record)) {
    return holder;
  }
  return {
    ...holder,
    [key]: Object.fromEntries(
      Object.entries(record).filter(
        ([field]) => !releasedProjectionKeys.has(field),
      ),
    ),
  };
}

function selfHostRecordList<T>(holder: T, list: string, key: string): T {
  if (!isObject(holder)) return holder;
  const items = holder[list];
  if (!Array.isArray(items)) return holder;
  return {
    ...holder,
    [list]: items.map((item: unknown) => selfHostField(item, key)),
  };
}

function selfHostPushReply(reply: SyncPushReply): SyncPushReply {
  if (!isObject(reply) || !Array.isArray(reply.operation_results)) return reply;
  return {
    ...reply,
    operation_results: reply.operation_results.map((result: unknown) => {
      const projected = selfHostRecordList(
        selfHostField(result, 'server_record'),
        'operation_effects',
        'record',
      );
      if (!isObject(projected) || !isObject(projected.conflict)) {
        return projected;
      }
      return {
        ...projected,
        conflict: selfHostField(projected.conflict, 'server_record'),
      };
    }),
  } as SyncPushReply;
}

export class SupabaseSyncStore implements SyncStore {
  private readonly rpc: PostgrestRpc;
  private readonly contractRpcName: string;
  private readonly expectedContractVersion: number;
  private readonly readinessCacheMilliseconds: number;
  private readonly nowMilliseconds: () => number;
  private readyUntilMilliseconds = 0;
  private readinessProbe: Promise<boolean> | undefined;

  public constructor(options: SupabaseSyncStoreOptions) {
    this.rpc = options.rpc;
    this.contractRpcName = options.contractRpcName ?? defaultContractRpcName;
    this.expectedContractVersion = requireInteger(
      options.expectedContractVersion ?? defaultExpectedContractVersion,
      'expectedContractVersion',
    );
    this.readinessCacheMilliseconds = requireNonNegativeInteger(
      options.readinessCacheMilliseconds ?? defaultReadinessCacheMilliseconds,
      'readinessCacheMilliseconds',
    );
    this.nowMilliseconds = options.nowMilliseconds ?? Date.now;
  }

  public isReady(): Promise<boolean> {
    const now = this.nowMilliseconds();
    if (now < this.readyUntilMilliseconds) return Promise.resolve(true);
    if (this.readinessProbe !== undefined) return this.readinessProbe;

    const probe = this.probeReadiness();
    this.readinessProbe = probe;
    void probe.then(
      () => {
        if (this.readinessProbe === probe) this.readinessProbe = undefined;
      },
      () => {
        if (this.readinessProbe === probe) this.readinessProbe = undefined;
      },
    );
    return probe;
  }

  public registerDevice(
    principal: AuthenticatedPrincipal,
    deviceId: string,
    request: DeviceRegistrationRequest,
  ): Promise<DeviceRegistrationResponse> {
    return this.rpc.callAuthenticated<DeviceRegistrationResponse>(
      'saker_sync_register_device',
      principal.accessToken,
      {
        p_app_build: request.app_build,
        p_app_version: request.app_version,
        p_client_version: request.client_version,
        p_device_id: deviceId,
        p_platform: request.platform,
        p_protocol_version: request.protocol_version,
      },
    );
  }

  public push(
    principal: AuthenticatedPrincipal,
    request: ValidatedSyncPush,
  ): Promise<SyncPushReply> {
    return this.rpc
      .callAuthenticated<SyncPushReply>(
        'saker_sync_push',
        principal.accessToken,
        { p_request: request.envelope },
      )
      .then(selfHostPushReply);
  }

  public pull(
    principal: AuthenticatedPrincipal,
    request: SyncPullRequest,
  ): Promise<SyncPullReply> {
    return this.rpc
      .callAuthenticated<SyncPullReply>(
        'saker_sync_pull',
        principal.accessToken,
        {
          p_after_cursor: request.after_cursor,
          p_client_version: request.client_version,
          p_device_id: request.device_id,
          p_domain: request.domain,
          p_limit: request.limit,
          p_protocol_version: request.protocol_version,
        },
      )
      .then((reply) => selfHostRecordList(reply, 'changes', 'record'));
  }

  public snapshot(
    principal: AuthenticatedPrincipal,
    request: SyncSnapshotRequest,
  ): Promise<SyncSnapshotReply> {
    return this.rpc
      .callAuthenticated<SyncSnapshotReply>(
        'saker_sync_snapshot',
        principal.accessToken,
        { p_request: request },
      )
      .then((reply) => selfHostRecordList(reply, 'records', 'record'));
  }

  private async probeReadiness(): Promise<boolean> {
    const version = await this.rpc.callAnonymous<unknown>(
      this.contractRpcName,
      {},
    );
    if (
      typeof version !== 'number' ||
      !Number.isInteger(version) ||
      version !== this.expectedContractVersion
    ) {
      return false;
    }
    this.readyUntilMilliseconds =
      this.nowMilliseconds() + this.readinessCacheMilliseconds;
    return true;
  }
}

function requireInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${name} must be an integer.`);
  }
  return value;
}

function requireNonNegativeInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer.`);
  }
  return value;
}
