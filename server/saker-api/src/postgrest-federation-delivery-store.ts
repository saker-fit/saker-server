import { decodeJwt } from 'jose';
import {
  PostgrestRpcClient,
  type PostgrestRpcClientOptions,
} from './postgrest-rpc.js';
import type {
  FederationDispatchPermit,
  FederationDeliveryOutcome,
} from './federation-delivery-worker.js';
import type { FederationSupervisorStore } from './federation-delivery-supervisor.js';

const outcomes = new Set([
  'delivered',
  'cancelled_before_send',
  'failed_before_send',
  'uncertain_prior_delivery',
]);
function rejected(): never {
  throw new Error('invalid_federation_dispatch_response');
}
function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    rejected();
  return value as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== 'string') rejected();
  return value;
}
function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    rejected();
  return value;
}
function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') rejected();
  return value;
}
function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) rejected();
  return value as unknown[];
}
function outcome(value: unknown): FederationDeliveryOutcome | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !outcomes.has(value)) rejected();
  return value as FederationDeliveryOutcome;
}
function permit(value: unknown): FederationDispatchPermit | undefined {
  if (value === null) return undefined;
  const row = object(value);
  return {
    workerId: text(row.worker_id),
    jobId: text(row.job_id),
    leaseId: text(row.lease_id),
    permitId: text(row.permit_id),
    bodySha256: text(row.body_sha256),
    issuedAt: integer(row.issued_at),
    expiresAt: integer(row.expires_at),
    keyEpoch: integer(row.key_epoch),
    peerKeyEpoch: integer(row.peer_key_epoch),
    cancelRequested: boolean(row.cancel_requested),
    terminalOutcome: outcome(row.terminal_outcome),
  };
}

/** Host supervisor's home-only credential. It has no owner/publication authority
 * and is never passed to a peer. RPC deadlines abort and join their fetch. A
 * cancelled permit call may have committed; the worker resolves its exact lease. */
export function createPostgrestFederationDeliveryStore(
  options: PostgrestRpcClientOptions & { readonly executorToken: string },
): FederationSupervisorStore {
  try {
    const claims = decodeJwt(options.executorToken);
    if (
      claims.role !== 'saker_federation_dispatch' ||
      claims.sub !== undefined ||
      /\s/.test(options.executorToken)
    )
      throw new Error();
  } catch {
    throw new Error('invalid_federation_dispatch_executor');
  }
  const rpc = new PostgrestRpcClient(options);
  const call = (name: string, body: Record<string, unknown>) =>
    rpc.callAuthenticated<unknown>(name, options.executorToken, body);
  const bound = (workerId: string, jobId: string, leaseId: string) => ({
    p_worker: workerId,
    p_job: jobId,
    p_lease: leaseId,
  });
  return {
    async claim(workerId, limit) {
      const rows = list(
        await call('saker_federation_dispatch_claim', {
          p_worker: workerId,
          p_limit: limit,
        }),
      );
      if (rows.length > Math.min(limit, 4)) rejected();
      return rows.map((value) => {
        const row = object(value);
        return {
          workerId: text(row.worker_id),
          jobId: text(row.job_id),
          leaseId: text(row.lease_id),
          leaseExpiresAt: integer(row.lease_expires_at),
          actorUri: text(row.actor_uri),
          recipientActor: text(row.recipient_actor),
          inbox: text(row.inbox_uri),
          activityId: text(row.activity_id),
          body: Buffer.from(text(row.body_text), 'utf8'),
          bodySha256: text(row.body_sha256),
          keyId: text(row.key_id),
          keyEpoch: integer(row.key_epoch),
          keySha256: text(row.key_sha256),
          peerKeyEpoch: integer(row.peer_key_epoch),
        };
      });
    },
    async permit(workerId, jobId, leaseId, signal) {
      signal.throwIfAborted();
      return permit(
        await call(
          'saker_federation_dispatch_permit',
          bound(workerId, jobId, leaseId),
        ),
      );
    },
    async resolvePermit(workerId, jobId, leaseId) {
      return permit(
        await call(
          'saker_federation_dispatch_resolve_permit',
          bound(workerId, jobId, leaseId),
        ),
      );
    },
    async cancellations(workerId, signal) {
      signal.throwIfAborted();
      return list(
        await call('saker_federation_dispatch_cancellations', {
          p_worker: workerId,
        }),
      ).map((value) => {
        const row = object(value);
        return {
          workerId: text(row.worker_id),
          jobId: text(row.job_id),
          leaseId: text(row.lease_id),
          permitId: row.permit_id === null ? null : text(row.permit_id),
          revocationId: text(row.revocation_id),
        };
      });
    },
    async finish(workerId, jobId, leaseId, permitId, result, peerReceipt) {
      const row = object(
        await call('saker_federation_dispatch_finish', {
          ...bound(workerId, jobId, leaseId),
          p_permit: permitId,
          p_outcome: result,
          p_peer_receipt: peerReceipt,
        }),
      );
      if (
        row.worker_id !== workerId ||
        row.job_id !== jobId ||
        row.lease_id !== leaseId ||
        row.permit_id !== permitId ||
        row.outcome !== result ||
        typeof row.cancel_requested !== 'boolean'
      )
        rejected();
    },
    async recover(workerId) {
      return object(
        await call('saker_federation_dispatch_recover', {
          p_worker: workerId,
        }),
      );
    },
    async retryable(limit) {
      return list(
        await call('saker_federation_dispatch_retryable', { p_limit: limit }),
      ).map((value) => {
        const row = object(value);
        return {
          jobId: text(row.job_id),
          lastPermit: row.last_permit === null ? null : text(row.last_permit),
          workerId: text(row.worker_id),
        };
      });
    },
    async repairErasures(limit) {
      return object(
        await call('saker_federation_dispatch_repair_erasures', {
          p_limit: limit,
        }),
      );
    },
    async retry(workerId, jobId, lastPermit) {
      const row = object(
        await call('saker_federation_dispatch_retry', {
          p_worker: workerId,
          p_job: jobId,
          p_last_permit: lastPermit,
        }),
      );
      if (
        row.job_id !== jobId ||
        row.state !== 'queued' ||
        integer(row.attempts) > 8 ||
        outcome(row.prior_outcome) === null
      )
        rejected();
    },
  };
}
