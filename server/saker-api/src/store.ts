import { dependencyUnavailable } from './errors.js';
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
import type { ValidatedSyncPush } from './validation.js';

export interface SyncStore {
  isReady(): Promise<boolean>;

  registerDevice(
    principal: AuthenticatedPrincipal,
    deviceId: string,
    request: DeviceRegistrationRequest,
  ): Promise<DeviceRegistrationResponse>;

  push(
    principal: AuthenticatedPrincipal,
    request: ValidatedSyncPush,
  ): Promise<SyncPushReply>;

  pull(
    principal: AuthenticatedPrincipal,
    request: SyncPullRequest,
  ): Promise<SyncPullReply>;

  snapshot(
    principal: AuthenticatedPrincipal,
    request: SyncSnapshotRequest,
  ): Promise<SyncSnapshotReply>;
}

export class UnavailableSyncStore implements SyncStore {
  public isReady(): Promise<boolean> {
    return Promise.resolve(false);
  }

  public registerDevice(): Promise<DeviceRegistrationResponse> {
    return Promise.reject(dependencyUnavailable());
  }

  public push(): Promise<SyncPushReply> {
    return Promise.reject(dependencyUnavailable());
  }

  public pull(): Promise<SyncPullReply> {
    return Promise.reject(dependencyUnavailable());
  }

  public snapshot(): Promise<SyncSnapshotReply> {
    return Promise.reject(dependencyUnavailable());
  }
}
