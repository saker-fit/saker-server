import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2.120.0';
import { withCors } from '../_shared/cors.ts';
import { readBodyText } from '../_shared/body.ts';
import { checkRecentSignIn, deletionFailureBody } from './policy.ts';
import type { BillingCustomerDeleter } from './revenuecat.ts';
import {
  type AiConnectionRetirer,
  readAiManifest,
  retireAiManifest,
} from './ai_connections.ts';
import type { GarminLinkForgetter } from './garmin.ts';
import { appleAuthorizationCode, type AppleTokenRevoker } from './apple_sign_in.ts';

/**
 * Every bucket that holds objects under an account's own folder. Must equal
 * ACCOUNT_STORAGE_BUCKETS in the website's lib/account-deletion/delete-account.ts:
 * both deletion paths remove the same things. Add a new user bucket to both.
 */
export const STORAGE_BUCKETS = [
  'post-images',
  'private-post-passport-media',
  'private-food-scan-training',
  'private-progress-photos',
] as const;
const STORAGE_REMOVE_BATCH_SIZE = 100;
/** The body carries at most an idempotency key (BE2-11). */
const MAX_PAYLOAD_BYTES = 4 * 1024;
export const EXTERNAL_SYSTEMS_UNTOUCHED = [
  'apple_health',
  'health_connect',
  'external_third_party_accounts',
] as const;

type JsonObject = Record<string, unknown>;

export type AuthenticatedCaller = { userId: string; accessToken: string };

export interface DeleteAccountDeps {
  /** False when the function's Supabase environment is incomplete. */
  configured: boolean;
  /** Validates the bearer token with Supabase Auth; null when it is not valid. */
  authenticate(accessToken: string): Promise<{ userId: string } | null>;
  /** Service-role client. Never exposed to callers. */
  serviceClient(): SupabaseClient;
  nowSeconds(): number;
  /**
   * Deletes RevenueCat customers (Saker Pro): every id the database names in
   * account_deletion_billing_manifest (legacy uuid and opaque `rc_` id). Null when the function has
   * no `REVENUECAT_SECRET_API_KEY`: deletion then proceeds and the summary
   * records `not_configured`, so a missing key never blocks account deletion.
   */
  billingCustomer?: BillingCustomerDeleter | null;
  /**
   * Retires Connect AI connections in the website's connection store. Null
   * when the function has no store credentials: an account WITH connections
   * then fails at `retire_ai_connections` before anything is removed (no
   * silent leftovers); an account without connections deletes normally.
   */
  aiConnections?: AiConnectionRetirer | null;
  /**
   * Ends Saker's access at Apple for an account confirmed with Apple's sheet.
   * Null when the function has no Apple key; the summary records
   * `not_configured` and the deletion is unaffected.
   */
  appleTokens?: AppleTokenRevoker | null;
  /** Ends Saker's access at Garmin. Null where there is no Garmin, as on a self-hosted server. */
  garminLink?: GarminLinkForgetter | null;
  /** Waits between database retries; defaults to setTimeout (tests pass a no-op). */
  sleep?: (ms: number) => Promise<void>;
}

class StageError extends Error {
  stage: string;

  constructor(stage: string, message: string) {
    super(message);
    this.name = 'StageError';
    this.stage = stage;
  }
}

function jsonResponse(status: number, body: JsonObject): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0
    ? value.trim()
    : null;
}

function asObject(value: unknown, stage: string): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new StageError(stage, `${stage}: invalid_response`);
  }

  return value as JsonObject;
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];

  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }

  return chunks;
}

function bearerToken(req: Request): string | null {
  const authorization = req.headers.get('Authorization')?.trim() ?? '';
  if (!authorization.toLowerCase().startsWith('bearer ')) return null;
  const token = authorization.slice(7).trim();
  return token.length > 0 ? token : null;
}

async function isAuthUserDeleted(
  client: SupabaseClient,
  userId: string,
  stage: string,
): Promise<boolean> {
  const { data, error } = await client.auth.admin.getUserById(userId);

  if (!error) {
    return !data.user;
  }

  const code = (error as { code?: unknown }).code;
  if (code === 'user_not_found' ||
      error.message.toLowerCase().includes('not found')) {
    return true;
  }

  throw new StageError(stage, `auth_lookup_failed:${error.message}`);
}

/**
 * OPF-02: an account holding the admin role is never deleted (the database refuses too, in
 * delete_account_owned_data, with 'admin_account_cannot_be_deleted'). Checked with the
 * service client before anything is recorded or removed. Throws when the role cannot be read,
 * so the request fails closed.
 */
export async function holdsAdminRole(
  client: SupabaseClient,
  userId: string,
): Promise<boolean> {
  const { data, error } = await client
    .from('user_roles')
    .select('role')
    .eq('user_id', userId)
    .eq('role', 'admin')
    .limit(1);
  if (error || !Array.isArray(data)) {
    throw new Error(`admin_check_failed:${error?.message ?? 'invalid_response'}`);
  }
  return data.length > 0;
}

async function readPayload(req: Request): Promise<JsonObject> {
  const contentType = req.headers.get('content-type')?.toLowerCase() ?? '';

  if (!contentType.includes('application/json')) {
    return {};
  }

  try {
    const rawText = await readBodyText(req, MAX_PAYLOAD_BYTES);
    if (!rawText.trim()) {
      return {};
    }

    const raw = JSON.parse(rawText);
    return asObject(raw, 'invalid_json');
  } catch (_) {
    throw new StageError('invalid_json', 'invalid_json');
  }
}

async function callRpcObject(
  client: SupabaseClient,
  fn: string,
  params: JsonObject,
  stage: string,
): Promise<JsonObject> {
  const { data, error } = await client.rpc(fn, params);

  if (error) {
    throw new StageError(stage, `${fn}: ${error.message}`);
  }

  return asObject(data, stage);
}

/**
 * D5-01: Postgres codes for a lock conflict the database rolled back as a
 * whole: 40P01 (deadlock; the deletion can be the victim when a concurrent
 * sync push takes the same table barriers in the other order) and 55P03
 * (lock_timeout). Nothing was removed, so the same call is safe to repeat.
 */
const RETRYABLE_LOCK_CODES = new Set(['40P01', '55P03']);
/** Back-off before each retry: up to three retries. */
export const DATABASE_RETRY_DELAYS_MS = [250, 750, 1500];

async function callRpcObjectRetryingLocks(
  client: SupabaseClient,
  fn: string,
  params: JsonObject,
  stage: string,
  sleep: (ms: number) => Promise<void>,
): Promise<JsonObject> {
  for (let attempt = 0; ; attempt += 1) {
    const { data, error } = await client.rpc(fn, params);
    if (!error) return asObject(data, stage);
    const code = (error as { code?: unknown }).code;
    if (
      typeof code === 'string' &&
      RETRYABLE_LOCK_CODES.has(code) &&
      attempt < DATABASE_RETRY_DELAYS_MS.length
    ) {
      await sleep(DATABASE_RETRY_DELAYS_MS[attempt]);
      continue;
    }
    throw new StageError(stage, `${fn}: ${error.message}`);
  }
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPAQUE_CUSTOMER_PATTERN = /^rc_[0-9a-f]{32}$/;
const MAX_BILLING_CUSTOMER_IDS = 10;

function isMissingFunctionError(error: { code?: unknown; message?: string }): boolean {
  return error.code === 'PGRST202' || error.code === '42883';
}

/**
 * BE2-04: every RevenueCat customer id of the account, from the service-only
 * manifest (same gate as account_deletion_ai_manifest). Before the round-2
 * migration the function does not exist and no opaque id can exist either, so
 * the account uuid alone is the complete list.
 */
export async function readBillingManifest(
  client: SupabaseClient,
  userId: string,
  requestId: string,
): Promise<string[]> {
  const { data, error } = await client.rpc('account_deletion_billing_manifest', {
    p_user_id: userId,
    p_request_id: requestId,
  });
  if (error) {
    if (isMissingFunctionError(error)) return [userId];
    throw new Error(`billing_manifest_failed:${error.message}`);
  }
  const manifest = asObject(data, 'delete_billing_customer');
  const ids = manifest.customer_ids;
  if (
    manifest.request_id !== requestId ||
    String(manifest.user_id ?? '').toLowerCase() !== userId.toLowerCase() ||
    !Array.isArray(ids) ||
    ids.length > MAX_BILLING_CUSTOMER_IDS ||
    !ids.every((id) =>
      typeof id === 'string' &&
      (OPAQUE_CUSTOMER_PATTERN.test(id) ||
        (UUID_PATTERN.test(id) && id.toLowerCase() === userId.toLowerCase()))
    )
  ) {
    throw new Error('billing_manifest_failed:invalid_response');
  }
  // The legacy uuid is always deleted, even if the manifest left it out.
  return [...new Set([userId, ...(ids as string[])])];
}

/**
 * Persists data_removal_started=true on the active request before the first
 * removal step, so a run that dies mid-removal (no catch runs) still leaves a
 * record that data may be gone. Must match exactly one in_progress row.
 *
 * BE3-05: when the update reports an error (for example a timeout whose
 * commit still landed), the row is read back. If the flag is stored, the
 * write succeeded and the deletion continues. If it is not stored, nothing
 * has been removed: the stage fails as record_removal_start, which the
 * database treats as "before removal", so the account stays usable and a
 * retry is safe. If the read-back also fails, the outcome is unknown: the
 * error says "unconfirmed"; the account may stay locked as a precaution
 * (fail closed), and retrying the deletion completes it.
 */
async function recordRemovalStarted(
  client: SupabaseClient,
  userId: string,
  requestId: string,
  summary: JsonObject,
): Promise<void> {
  const { data, error } = await client
    .from('account_deletion_requests')
    .update({ result_summary: { ...summary, data_removal_started: true } })
    .eq('id', requestId)
    .eq('user_id', userId)
    .eq('status', 'in_progress')
    .select('id');
  if (!error && Array.isArray(data) && data.length === 1) return;
  const reason = error?.message ?? 'no_rows';
  const { data: rows, error: readError } = await client
    .from('account_deletion_requests')
    .select('result_summary')
    .eq('id', requestId)
    .eq('user_id', userId)
    .eq('status', 'in_progress');
  if (readError || !Array.isArray(rows)) {
    throw new StageError(
      'record_removal_start',
      `record_removal_start_unconfirmed:${reason}`,
    );
  }
  const stored = rows.length === 1 &&
    (rows[0] as { result_summary?: JsonObject | null }).result_summary
        ?.data_removal_started === true;
  if (stored) return;
  throw new StageError(
    'record_removal_start',
    `record_removal_start_failed:${reason}`,
  );
}

/** A missing bucket holds nothing for this owner (matches the website). */
function isMissingBucketError(error: { message?: string } | null): boolean {
  return error?.message?.trim().toLowerCase() === 'bucket not found';
}

async function listBucketObjects(
  client: SupabaseClient,
  bucket: string,
  prefix: string,
  stage: string,
): Promise<string[]> {
  const objects: string[] = [];
  let offset = 0;

  while (true) {
    const { data, error } = await client.storage.from(bucket).list(prefix, {
      limit: 1000,
      offset,
      sortBy: { column: 'name', order: 'asc' },
    });

    if (error) {
      if (isMissingBucketError(error)) return objects;
      throw new StageError(
        stage,
        `storage_list_failed:${bucket}:${error.message}`,
      );
    }

    if (!Array.isArray(data)) {
      throw new StageError(stage, `storage_list_failed:${bucket}:invalid_response`);
    }
    if (data.length === 0) {
      break;
    }

    for (const entry of data) {
      const name = stringOrNull(entry?.name);
      // A name with a separator or dot segment could escape this owner's
      // folder; refuse instead of guessing (matches the website).
      if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) {
        throw new StageError(stage, `storage_list_failed:${bucket}:invalid_object_name`);
      }

      const fullPath = `${prefix}/${name}`;
      if (entry?.id == null) {
        objects.push(
          ...(await listBucketObjects(client, bucket, fullPath, stage)),
        );
      } else {
        objects.push(fullPath);
      }
    }

    if (data.length < 1000) {
      break;
    }

    offset += data.length;
  }

  return objects;
}

async function deleteUserStorage(
  client: SupabaseClient,
  userId: string,
): Promise<JsonObject> {
  let totalObjectsDeleted = 0;
  const buckets: JsonObject[] = [];

  for (const bucket of STORAGE_BUCKETS) {
    const objectPaths = await listBucketObjects(
      client,
      bucket,
      userId,
      'delete_storage',
    );

    for (const chunk of chunkArray(objectPaths, STORAGE_REMOVE_BATCH_SIZE)) {
      if (chunk.length === 0) continue;

      const { error } = await client.storage.from(bucket).remove(chunk);
      if (error) {
        throw new StageError(
          'delete_storage',
          `storage_remove_failed:${bucket}:${error.message}`,
        );
      }
    }

    const remaining = await listBucketObjects(
      client,
      bucket,
      userId,
      'verify_storage_deleted',
    );
    if (remaining.length > 0) {
      throw new StageError(
        'verify_storage_deleted',
        `storage_objects_remaining:${bucket}:${remaining.length}`,
      );
    }

    totalObjectsDeleted += objectPaths.length;
    buckets.push({
      bucket,
      prefix: `${userId}/`,
      deleted_objects: objectPaths.length,
    });
  }

  return {
    total_objects_deleted: totalObjectsDeleted,
    buckets,
  };
}

/** The database must acknowledge with non-negative per-table counts. */
function verifyDatabaseAcknowledgement(summary: JsonObject): void {
  const counts = summary.explicitly_deleted;
  if (typeof counts !== 'object' || counts === null || Array.isArray(counts)) {
    throw new StageError('delete_database', 'database_ack_missing');
  }
  const values = Object.values(counts as JsonObject);
  if (
    values.length === 0 ||
    values.some((value) =>
      typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0
    )
  ) {
    throw new StageError('delete_database', 'database_ack_invalid');
  }
}

async function markDeletionFailed(
  client: SupabaseClient,
  userId: string,
  failureReason: string,
  resultSummary: JsonObject,
): Promise<void> {
  const { error } = await client.rpc('fail_account_deletion_request', {
    p_user_id: userId,
    p_failure_reason: failureReason,
    p_result_summary: resultSummary,
  });

  if (!error) return;

  const updateFallback = await client
    .from('account_deletion_requests')
    .update({
      status: 'failed',
      failure_reason: failureReason,
      result_summary: resultSummary,
      completed_at: null,
    })
    .eq('user_id', userId)
    .select('user_id');

  if (!updateFallback.error && Array.isArray(updateFallback.data) &&
      updateFallback.data.length > 0) {
    return;
  }

  const insertFallback = await client
    .from('account_deletion_requests')
    .upsert(
      {
        user_id: userId,
        requested_via: 'edge_function',
        attempt_count: 1,
        request_metadata: {},
        status: 'failed',
        failure_reason: failureReason,
        result_summary: resultSummary,
        completed_at: null,
      },
      {
        onConflict: 'user_id',
      },
    );

  if (insertFallback.error) {
    throw new StageError(
      'mark_failed',
      `fail_account_deletion_request:${error.message}; update_fallback:${updateFallback.error?.message ?? 'no_rows'}; insert_fallback:${insertFallback.error.message}`,
    );
  }
}

async function markDeletionCompleted(
  client: SupabaseClient,
  userId: string,
  resultSummary: JsonObject,
): Promise<'recorded' | 'fallback_recorded' | 'record_failed'> {
  const { error } = await client.rpc('complete_account_deletion_request', {
    p_user_id: userId,
    p_result_summary: resultSummary,
  });

  if (!error) {
    return 'recorded';
  }

  const updateFallback = await client
    .from('account_deletion_requests')
    .update({
      status: 'completed',
      failure_reason: null,
      result_summary: resultSummary,
      completed_at: new Date().toISOString(),
    })
    .eq('user_id', userId)
    .select('user_id');

  if (!updateFallback.error && Array.isArray(updateFallback.data) &&
      updateFallback.data.length > 0) {
    return 'fallback_recorded';
  }

  const insertFallback = await client
    .from('account_deletion_requests')
    .upsert(
      {
        user_id: userId,
        requested_via: 'edge_function',
        attempt_count: 1,
        request_metadata: {},
        status: 'completed',
        failure_reason: null,
        result_summary: resultSummary,
        completed_at: new Date().toISOString(),
      },
      {
        onConflict: 'user_id',
      },
    );

  if (!insertFallback.error) {
    return 'fallback_recorded';
  }

  console.error(
    JSON.stringify({
      event: 'delete_account_complete_record_failed',
      userId,
      rpcError: error.message,
      updateFallbackError: updateFallback.error?.message ?? 'no_rows',
      insertFallbackError: insertFallback.error.message,
    }),
  );
  return 'record_failed';
}

export function createDeleteAccountHandler(deps: DeleteAccountDeps) {
  return withCors(async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') {
      return jsonResponse(405, { error: 'method_not_allowed' });
    }

    if (!deps.configured) {
      return jsonResponse(500, { error: 'missing_supabase_env' });
    }

    const accessToken = bearerToken(req);
    const authenticated = accessToken
      ? await deps.authenticate(accessToken).catch(() => null)
      : null;
    if (!accessToken || !authenticated?.userId) {
      return jsonResponse(401, { error: 'unauthorized' });
    }
    const auth: AuthenticatedCaller = {
      userId: authenticated.userId,
      accessToken,
    };

    // A valid session is not enough to delete an account: the caller must
    // have signed in (the app re-enters the password) within the last
    // REAUTH_MAX_AGE_SECONDS. Checked before anything is recorded or removed.
    const recency = checkRecentSignIn(
      auth.accessToken,
      auth.userId,
      deps.nowSeconds(),
    );
    if (!recency.ok) {
      return jsonResponse(403, {
        error: 'reauth_required',
        stage: 'reauth_required',
      });
    }

    // OPF-02: refuse an admin account before anything is recorded or removed.
    const serviceClient = deps.serviceClient();
    let isAdmin: boolean;
    try {
      isAdmin = await holdsAdminRole(serviceClient, auth.userId);
    } catch (error) {
      console.error(
        JSON.stringify({
          event: 'delete_account_admin_check_failed',
          userId: auth.userId,
          message: error instanceof Error ? error.message : 'unknown_error',
        }),
      );
      return jsonResponse(503, {
        error: 'admin_check_failed',
        stage: 'admin_check',
      });
    }
    if (isAdmin) {
      return jsonResponse(403, {
        error: 'admin_account_cannot_be_deleted',
        stage: 'admin_account',
      });
    }

    let payload: JsonObject;
    try {
      payload = await readPayload(req);
    } catch (_) {
      return jsonResponse(400, { error: 'invalid_json' });
    }

    const idempotencyKey =
      stringOrNull(req.headers.get('Idempotency-Key')) ??
      stringOrNull(req.headers.get('X-Idempotency-Key')) ??
      stringOrNull(payload.idempotencyKey);
    const requestMetadata: JsonObject = {
      idempotency_key: idempotencyKey,
      requested_at: new Date().toISOString(),
      reauthenticated_at: new Date(recency.authenticatedAt * 1000)
        .toISOString(),
      external_systems_untouched: [...EXTERNAL_SYSTEMS_UNTOUCHED],
    };

    let requestId: string | null = null;
    let stage = 'begin_request';
    const partialSummary: JsonObject = {
      external_systems_untouched: [...EXTERNAL_SYSTEMS_UNTOUCHED],
      // Read by private.saker_deletion_removal_started() (behind
      // saker_account_access_allowed()): true, or the storage/database/auth
      // keys, or a failed_stage outside its pre-removal list (begin_request,
      // restart_request, delete_billing_customer, retire_ai_connections,
      // record_removal_start) keeps the account locked. Persisted as true by
      // record_removal_start before the first removal. A new stage placed
      // before removal must be added to that SQL list too (BE2-14).
      data_removal_started: false,
    };

    try {
      const beginState = await callRpcObject(
        serviceClient,
        'begin_account_deletion_request',
        {
          p_user_id: auth.userId,
          p_requested_via: 'edge_function',
          p_idempotency_key: idempotencyKey,
          p_request_metadata: requestMetadata,
        },
        stage,
      );

      requestId = stringOrNull(beginState.request_id);
      let status = stringOrNull(beginState.status);
      let canProceed = beginState.can_proceed === true;

      if (status === 'completed') {
        stage = 'verify_completed_auth';
        const authAlreadyDeleted = await isAuthUserDeleted(
          serviceClient,
          auth.userId,
          stage,
        );

        if (authAlreadyDeleted) {
          return jsonResponse(200, {
            status: 'completed',
            request_id: requestId,
            external_systems_untouched: [...EXTERNAL_SYSTEMS_UNTOUCHED],
            message:
              'This account deletion request was already completed. Apple Health and Health Connect data in those external systems were not deleted by Saker.',
          });
        }

        await markDeletionFailed(
          serviceClient,
          auth.userId,
          'auth_delete_failed:user_still_exists_after_completed_request',
          {
            ...partialSummary,
            failed_stage: stage,
            data_removal_started: true,
            inconsistent_completed_request: true,
          },
        );

        stage = 'restart_request';
        const restartedState = await callRpcObject(
          serviceClient,
          'begin_account_deletion_request',
          {
            p_user_id: auth.userId,
            p_requested_via: 'edge_function',
            p_idempotency_key: idempotencyKey,
            p_request_metadata: requestMetadata,
          },
          stage,
        );

        requestId = stringOrNull(restartedState.request_id) ?? requestId;
        status = stringOrNull(restartedState.status);
        canProceed = restartedState.can_proceed === true;

        if (status === 'completed') {
          throw new StageError(
            stage,
            'auth_delete_failed:completed_request_could_not_be_recovered',
          );
        }
      }

      if (!canProceed) {
        return jsonResponse(409, {
          error: 'deletion_in_progress',
          status: 'in_progress',
          request_id: requestId,
        });
      }

      if (!requestId) {
        throw new StageError('delete_billing_customer', 'request_id_missing');
      }

      // Read-only checks first (W5-03): read the AI manifest and check the
      // connection store is configured before the RevenueCat customers are
      // deleted, so a failure here leaves the account usable, retryable and
      // with its billing record intact.
      stage = 'retire_ai_connections';
      const aiManifest = await readAiManifest(
        serviceClient,
        auth.userId,
        requestId,
      ).catch((error) => {
        throw new StageError(
          stage,
          error instanceof Error ? error.message : 'ai_cleanup_failed',
        );
      });
      if (aiManifest.size > 0 && !deps.aiConnections) {
        throw new StageError(stage, 'ai_cleanup_failed:not_configured');
      }

      // Then, as the last step before the removal marker and before Connect
      // AI is retired: a RevenueCat outage fails the request while the account and
      // its AI connections are intact, so the user can retry. Every customer
      // id the database names is deleted (legacy uuid and opaque id; BE2-04).
      stage = 'delete_billing_customer';
      if (deps.billingCustomer) {
        const billing = deps.billingCustomer;
        const customerIds = await readBillingManifest(
          serviceClient,
          auth.userId,
          requestId,
        ).catch((error) => {
          throw new StageError(
            stage,
            error instanceof Error ? error.message : 'billing_manifest_failed',
          );
        });
        const results: string[] = [];
        for (const customerId of customerIds) {
          results.push(
            await billing.deleteCustomer(customerId).catch((error) => {
              throw new StageError(
                stage,
                error instanceof Error ? error.message : 'revenuecat_delete_failed',
              );
            }),
          );
        }
        partialSummary.billing_customer = {
          provider: 'revenuecat',
          result: results.includes('deleted') ? 'deleted' : 'not_found',
          customers: customerIds.length,
        };
      } else {
        partialSummary.billing_customer = {
          provider: 'revenuecat',
          result: 'not_configured',
        };
      }

      // Before the marker, because the Saker API refuses a locked account.
      // Never a reason to fail the deletion.
      if (deps.garminLink) {
        partialSummary.garmin = await deps.garminLink
          .forget(auth.accessToken)
          .catch(() => 'failed');
      }

      // Persisted before the first removal, not only on failure: a run that
      // is killed during removal still leaves the account marked.
      stage = 'record_removal_start';
      await recordRemovalStarted(
        serviceClient,
        auth.userId,
        requestId,
        partialSummary,
      );
      partialSummary.data_removal_started = true;

      // Retire each connection in the store (security tombstones) after the
      // marker, so a store failure keeps the account locked for a retry
      // instead of leaving it usable with its assistant identity already
      // tombstoned (matches the website path).
      stage = 'retire_ai_connections';
      if (aiManifest.size > 0) {
        await retireAiManifest(
          deps.aiConnections!,
          auth.userId,
          requestId,
          aiManifest,
        ).catch((error) => {
          throw new StageError(
            stage,
            error instanceof Error ? error.message : 'ai_cleanup_failed',
          );
        });
      }
      partialSummary.ai = {
        retired_connections: aiManifest.size,
        security_tombstones_retained: aiManifest.size > 0,
      };

      stage = 'delete_storage';
      const storageSummary = await deleteUserStorage(serviceClient, auth.userId);
      partialSummary.storage = storageSummary;

      stage = 'delete_database';
      const databaseSummary = await callRpcObjectRetryingLocks(
        serviceClient,
        'delete_account_owned_data',
        { p_user_id: auth.userId },
        stage,
        deps.sleep ??
          ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
      );
      verifyDatabaseAcknowledgement(databaseSummary);
      partialSummary.database = databaseSummary;

      stage = 'delete_auth';
      const { error: authDeleteError } = await serviceClient.auth.admin
        .deleteUser(auth.userId);
      if (authDeleteError) {
        throw new StageError(
          stage,
          `auth_delete_failed:${authDeleteError.message}`,
        );
      }

      stage = 'verify_auth_deleted';
      const authDeleted = await isAuthUserDeleted(
        serviceClient,
        auth.userId,
        stage,
      );
      if (!authDeleted) {
        throw new StageError(
          stage,
          'auth_delete_failed:user_still_exists_after_delete',
        );
      }

      partialSummary.auth = {
        deleted_user_id: auth.userId,
        verified_deleted: true,
      };
      // Last, and never a reason to fail: the account is already gone.
      const appleCode = appleAuthorizationCode(payload.appleAuthorizationCode);
      if (appleCode) {
        partialSummary.apple_sign_in = deps.appleTokens
          ? await deps.appleTokens.revoke(appleCode).catch(() => 'failed')
          : 'not_configured';
      }
      partialSummary.scope_note =
        'Saker deleted app-controlled auth, cloud rows, and storage objects for this account. Apple Health and Health Connect data inside those external systems were not deleted.';

      stage = 'complete_request';
      const auditStatus = await markDeletionCompleted(
        serviceClient,
        auth.userId,
        partialSummary,
      );

      console.log(
        JSON.stringify({
          event: 'delete_account_completed',
          userId: auth.userId,
          requestId,
          auditStatus,
        }),
      );

      return jsonResponse(200, {
        status: 'completed',
        request_id: requestId,
        audit_status: auditStatus,
        summary: partialSummary,
        external_systems_untouched: [...EXTERNAL_SYSTEMS_UNTOUCHED],
        message:
          'Deleted Saker-managed auth, cloud data, and storage for this account. Apple Health and Health Connect data in those external systems were not deleted.',
      });
    } catch (error) {
      // The raw message stays in the service-only audit row and the function
      // log. The caller gets a stage code only.
      const failureMessage =
        error instanceof Error ? error.message : 'account_deletion_failed';
      const failureStage = error instanceof StageError ? error.stage : stage;
      const failureSummary: JsonObject = {
        ...partialSummary,
        failed_stage: failureStage,
        external_systems_untouched: [...EXTERNAL_SYSTEMS_UNTOUCHED],
      };

      try {
        await markDeletionFailed(
          serviceClient,
          auth.userId,
          failureMessage,
          failureSummary,
        );
      } catch (markError) {
        console.error(
          JSON.stringify({
            event: 'delete_account_mark_failed_error',
            userId: auth.userId,
            requestId,
            originalError: failureMessage,
            markError: markError instanceof Error
              ? markError.message
              : 'unknown_error',
          }),
        );
      }

      console.error(
        JSON.stringify({
          event: 'delete_account_failed',
          userId: auth.userId,
          requestId,
          stage: failureStage,
          message: failureMessage,
        }),
      );

      return jsonResponse(
        500,
        deletionFailureBody(
          failureStage,
          requestId,
          EXTERNAL_SYSTEMS_UNTOUCHED,
        ),
      );
    }
  });
}
