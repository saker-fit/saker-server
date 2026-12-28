import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { forgetGarminLink } from "./garmin";
import { readAccountAiManifest, retireAccountAi } from "./cleanup-ai";
import { billingCustomerFromEnv, type BillingCustomerDeleter, type BillingCustomerResult } from "./revenuecat";

/**
 * Every bucket that holds objects under an account's own folder. This list
 * must equal STORAGE_BUCKETS in the app repository's delete-account Edge
 * Function (supabase/functions/delete-account/index.ts): the two deletion
 * paths have to remove the same things. Add a new user bucket to both.
 */
export const ACCOUNT_STORAGE_BUCKETS = [
  "post-images",
  "private-post-passport-media",
  "private-food-scan-training",
  "private-progress-photos",
] as const;
const STORAGE_REMOVE_BATCH_SIZE = 100;
const RECEIPT_ATTEMPTS = 3;
const RECEIPT_TIMEOUT_MS = 3000;

export const EXTERNAL_SYSTEMS_UNTOUCHED = [
  "apple_health",
  "health_connect",
  "external_third_party_accounts",
] as const;

type JsonObject = Record<string, unknown>;

type DeleteSakerAccountInput = {
  /** The person's own session, to end the Garmin link; absent when an admin retries a deletion. */
  accessToken?: string | null;
  /** Defaults to REVENUECAT_SECRET_API_KEY; null records `not_configured`. */
  billingCustomer?: BillingCustomerDeleter | null;
  client?: SupabaseClient;
  idempotencyKey?: string | null;
  requestMetadata?: JsonObject;
  userId: string;
};

export class AccountDeletionStageError extends Error {
  readonly stage: string;

  constructor(stage: string, message: string) {
    super(message);
    this.name = "AccountDeletionStageError";
    this.stage = stage;
  }
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asObject(value: unknown, label: string): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AccountDeletionStageError(label, `${label}: invalid_response`);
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

function isMissingBucketError(error: unknown) {
  if (!error || typeof error !== "object") {
    return false;
  }

  const payload = error as { message?: string };
  // A proxy/router 404 does not establish that this owner's storage is absent.
  return payload.message?.trim().toLowerCase() === "bucket not found";
}

async function callRpcObject(
  client: SupabaseClient,
  fn: string,
  params: JsonObject,
  stage: string,
): Promise<JsonObject> {
  const { data, error } = await client.rpc(fn, params);

  if (error) {
    throw new AccountDeletionStageError(stage, `${fn}: ${error.message}`);
  }

  // Always the caller's own stage name: the database fence only recognises
  // those (a function name would lock an untouched account).
  return asObject(data, stage);
}

async function isAuthUserDeleted(client: SupabaseClient, userId: string, stage: string) {
  const { data, error } = await client.auth.admin.getUserById(userId);

  if (!error) {
    if (data?.user === null) return true;
    if (data?.user?.id === userId) return false;
    throw new AccountDeletionStageError(stage, "auth_lookup_failed:invalid_response");
  }

  if (error.code === "user_not_found" || error.message.trim().toLowerCase() === "user not found") {
    return true;
  }

  throw new AccountDeletionStageError(stage, `auth_lookup_failed:${error.message}`);
}

async function boundedReceipt<T>(start: (signal: AbortSignal) => PromiseLike<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      Promise.resolve().then(() => start(controller.signal)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new Error("Receipt confirmation timed out")); }, RECEIPT_TIMEOUT_MS);
      }),
    ]);
  } finally { clearTimeout(timer!); controller.abort(); }
}

function withReceiptSignal<T>(query: PromiseLike<T>, signal: AbortSignal): PromiseLike<T> {
  const abortable = query as PromiseLike<T> & { abortSignal?: (signal: AbortSignal) => PromiseLike<T> };
  return typeof abortable.abortSignal === "function" ? abortable.abortSignal(signal) : query;
}

async function checkpointDeletedData(client: SupabaseClient, userId: string, requestId: string, summary: JsonObject) {
  const { data, error } = await boundedReceipt(signal => withReceiptSignal(client.from("account_deletion_requests")
    .update({ result_summary: { ...summary, data_deletion_verified: true, receipt_phase: "data_deleted_auth_pending" } })
    .eq("id", requestId).eq("user_id", userId).eq("status", "in_progress")
    .select("id,user_id,status").maybeSingle(), signal));
  if (error || data?.id !== requestId || data?.user_id !== userId || data?.status !== "in_progress") throw new AccountDeletionStageError("checkpoint_deleted_data", "Deletion checkpoint could not be confirmed; authentication was not deleted.");
}

/**
 * Writes data_removal_started=true onto this exact in_progress request before
 * anything is removed. Must confirm exactly that row, or nothing is removed.
 *
 * When the write reports an error or its answer does not arrive in time (a
 * commit can still land), the row is read back before deciding, as the app's
 * delete-account Edge Function does:
 * - the flag is stored: the marker is in place and the deletion continues;
 * - the flag is provably not stored: nothing was removed, the stage fails as
 *   record_removal_start and the account stays usable (retry is safe);
 * - the read-back fails too: the outcome is unknown and the stage fails with
 *   record_removal_start_unconfirmed; the database may keep the account
 *   locked as a precaution, and retrying the deletion completes it.
 */
async function recordRemovalStarted(client: SupabaseClient, userId: string, requestId: string, summary: JsonObject) {
  try {
    const { data, error } = await boundedReceipt(signal => withReceiptSignal(client.from("account_deletion_requests")
      .update({ result_summary: { ...summary, data_removal_started: true } })
      .eq("id", requestId).eq("user_id", userId).eq("status", "in_progress")
      .select("id,user_id,status").maybeSingle(), signal));
    if (!error && data?.id === requestId && data?.user_id === userId && data?.status === "in_progress") return;
  } catch { /* Lost or late answer: read the row back below. */ }

  let stored: boolean;
  try {
    const { data, error } = await boundedReceipt(signal => withReceiptSignal(client.from("account_deletion_requests")
      .select("id,user_id,status,result_summary")
      .eq("id", requestId).eq("user_id", userId).eq("status", "in_progress")
      .maybeSingle(), signal));
    if (error) throw new Error("read_back_failed");
    stored = data?.id === requestId && data?.user_id === userId && data?.status === "in_progress" &&
      (data?.result_summary as JsonObject | null | undefined)?.data_removal_started === true;
  } catch {
    throw new AccountDeletionStageError("record_removal_start", "record_removal_start_unconfirmed");
  }
  if (!stored) throw new AccountDeletionStageError("record_removal_start", "record_removal_start_failed");
}

async function listBucketObjects(
  client: SupabaseClient,
  bucket: string,
  prefix: string,
): Promise<string[]> {
  const objects: string[] = [];
  let offset = 0;

  while (true) {
    const { data, error } = await client.storage.from(bucket).list(prefix, {
      limit: 1000,
      offset,
      sortBy: { column: "name", order: "asc" },
    });

    if (error) {
      if (isMissingBucketError(error)) {
        return objects;
      }

      throw new AccountDeletionStageError(
        "delete_storage",
        `storage_list_failed:${bucket}:${error.message}`,
      );
    }

    if (!Array.isArray(data)) {
      throw new AccountDeletionStageError("delete_storage", "storage_list_failed:invalid_response");
    }
    if (data.length === 0) {
      break;
    }

    for (const entry of data) {
      const name = stringOrNull(entry?.name);
      if (!name || name === "." || name === ".." || /[\\/]/.test(name)) {
        throw new AccountDeletionStageError("delete_storage", "storage_list_failed:invalid_object_name");
      }

      const fullPath = `${prefix}/${name}`;
      if (entry?.id == null) {
        objects.push(...(await listBucketObjects(client, bucket, fullPath)));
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

async function deleteUserStorage(client: SupabaseClient, userId: string): Promise<JsonObject> {
  let totalObjectsDeleted = 0;
  const buckets: JsonObject[] = [];

  for (const bucket of ACCOUNT_STORAGE_BUCKETS) {
    const objectPaths = await listBucketObjects(client, bucket, userId);

    for (const chunk of chunkArray(objectPaths, STORAGE_REMOVE_BATCH_SIZE)) {
      if (chunk.length === 0) continue;

      const { error } = await client.storage.from(bucket).remove(chunk);
      if (error) {
        throw new AccountDeletionStageError(
          "delete_storage",
          `storage_remove_failed:${bucket}:${error.message}`,
        );
      }
    }

    const remaining = await listBucketObjects(client, bucket, userId);
    if (remaining.length > 0) {
      throw new AccountDeletionStageError("verify_storage_deleted", "Storage deletion could not be verified.");
    }

    totalObjectsDeleted += objectPaths.length;
    buckets.push({
      bucket,
      deleted_objects: objectPaths.length,
      prefix: `${userId}/`,
    });
  }

  return {
    buckets,
    total_objects_deleted: totalObjectsDeleted,
  };
}

async function markDeletionFailed(
  client: SupabaseClient,
  userId: string,
  failureReason: string,
  resultSummary: JsonObject,
) {
  const { error } = await client.rpc("fail_account_deletion_request", {
    p_failure_reason: failureReason,
    p_result_summary: resultSummary,
    p_user_id: userId,
  });

  if (!error) return;

  const updateFallback = await client
    .from("account_deletion_requests")
    .update({
      completed_at: null,
      failure_reason: failureReason,
      result_summary: resultSummary,
      status: "failed",
    })
    .eq("user_id", userId)
    .select("user_id");

  if (!updateFallback.error && Array.isArray(updateFallback.data) && updateFallback.data.length > 0) {
    return;
  }

  const insertFallback = await client.from("account_deletion_requests").upsert(
    {
      attempt_count: 1,
      completed_at: null,
      failure_reason: failureReason,
      request_metadata: {},
      requested_via: "web_server_action",
      result_summary: resultSummary,
      status: "failed",
      user_id: userId,
    },
    { onConflict: "user_id" },
  );

  if (insertFallback.error) {
    throw new AccountDeletionStageError(
      "mark_failed",
      `fail_account_deletion_request:${error.message}; update_fallback:${
        updateFallback.error?.message ?? "no_rows"
      }; insert_fallback:${insertFallback.error.message}`,
    );
  }
}

async function markDeletionCompleted(
  client: SupabaseClient, userId: string, requestId: string, resultSummary: JsonObject,
): Promise<"recorded" | "record_failed"> {
  for (let attempt = 0; attempt < RECEIPT_ATTEMPTS; attempt++) {
    try {
      const current = await boundedReceipt(signal => withReceiptSignal(client.from("account_deletion_requests")
        .select("id,user_id,status,result_summary").eq("id", requestId).eq("user_id", userId).maybeSingle(), signal));
      if (current.error || current.data?.id !== requestId || current.data?.user_id !== userId ||
          !["in_progress", "completed"].includes(current.data?.status) ||
          current.data?.result_summary?.data_deletion_verified !== true) continue;
      if (current.data.status === "completed" && current.data.result_summary?.auth?.verified_deleted === true) return "recorded";
      try {
        // The legacy user-only completion RPC performs an UPSERT. Receipt-only
        // reconciliation must never create a request, so update this existing row.
        const final = await boundedReceipt(signal => withReceiptSignal(client.from("account_deletion_requests").update({
          completed_at: new Date().toISOString(), failure_reason: null, result_summary: resultSummary, status: "completed",
        }).eq("id", requestId).eq("user_id", userId).in("status", ["in_progress", "completed"])
          .select("id,user_id,status").maybeSingle(), signal));
        if (!final.error && final.data?.id === requestId && final.data?.user_id === userId && final.data?.status === "completed") return "recorded";
      } catch { /* Re-read on the next attempt to recover a lost acknowledgement. */ }
    } catch { /* Keep the exact confirmed request's durable checkpoint for operator reconciliation. */ }
  }
  return "record_failed";
}

function verifiedDeletionResult(requestId: string, summary: JsonObject, auditStatus: string): JsonObject {
  const pending = auditStatus === "record_failed";
  return {
    status: pending ? "deleted_receipt_pending" : "completed", deleted: true, deletion_verified: true,
    receipt_pending: pending, audit_status: auditStatus, request_id: requestId,
    external_systems_untouched: [...EXTERNAL_SYSTEMS_UNTOUCHED], summary,
    message: pending
      ? "Your Saker account deletion was verified. The final receipt still needs server reconciliation; do not try to sign in and delete again. Keep your request reference for support."
      : "Deleted Saker-managed auth, ordinary cloud data and storage, and retired AI access. Minimal security and deletion audit records remain. Separate assistant accounts, browser drafts, Apple Health and Health Connect copies were not deleted.",
  };
}

/** Server operators only: finalize an exact checkpointed request after independently
 * verifying missing Auth. Never deletes data/Auth or creates a new request/authority.
 */
export async function reconcileDeletedAccountReceipt({ client, userId, requestId }: {
  client?: SupabaseClient; userId: string; requestId: string;
}): Promise<JsonObject> {
  const admin = client ?? createSupabaseAdminClient();
  const { data, error } = await boundedReceipt(signal => withReceiptSignal(admin.from("account_deletion_requests")
    .select("id,user_id,status,result_summary").eq("id", requestId).eq("user_id", userId).maybeSingle(), signal));
  const summary = asObject(data?.result_summary, "reconcile_receipt");
  if (error || data?.id !== requestId || data?.user_id !== userId ||
      !["in_progress", "completed"].includes(data?.status) || summary.data_deletion_verified !== true)
    throw new AccountDeletionStageError("reconcile_receipt", "The exact deletion checkpoint could not be verified.");
  if (!(await isAuthUserDeleted(admin, userId, "reconcile_auth")))
    throw new AccountDeletionStageError("reconcile_auth", "Authentication deletion could not be verified.");
  const verified = { ...summary, auth: { deleted_user_id: userId, verified_deleted: true }, receipt_phase: "deletion_verified" };
  return verifiedDeletionResult(requestId, verified, await markDeletionCompleted(admin, userId, requestId, verified));
}
const OPAQUE_BILLING_ID = /^rc_[0-9a-f]{32}$/;

/**
 * The RevenueCat customer ids for this account, from the database's
 * service-role manifest (legacy user id first, then the opaque `rc_` id when
 * one was issued). Before that function exists in a database, the legacy user
 * id is the only id there can be.
 */
export async function billingCustomerIds(client: SupabaseClient, userId: string, requestId: string): Promise<string[]> {
  const stage = "delete_billing_customer";
  const { data, error } = await client.rpc("account_deletion_billing_manifest", { p_user_id: userId, p_request_id: requestId });
  if (error) {
    const code = (error as { code?: string }).code;
    if (code === "PGRST202" || code === "42883") return [userId];
    throw new AccountDeletionStageError(stage, "billing_manifest_unavailable");
  }
  const manifest = asObject(data, stage);
  const ids = manifest.customer_ids;
  if (manifest.user_id !== userId || manifest.request_id !== requestId || !Array.isArray(ids) || ids.length === 0) {
    throw new AccountDeletionStageError(stage, "billing_manifest_invalid");
  }
  const unique: string[] = [];
  for (const id of ids) {
    const valid = typeof id === "string" && (id.toLowerCase() === userId.toLowerCase() || OPAQUE_BILLING_ID.test(id));
    if (!valid) throw new AccountDeletionStageError(stage, "billing_manifest_invalid");
    if (!unique.includes(id)) unique.push(id);
  }
  if (!unique.some((id) => id.toLowerCase() === userId.toLowerCase())) unique.unshift(userId);
  return unique;
}

export async function deleteSakerAccount({
  accessToken,
  billingCustomer,
  client,
  idempotencyKey,
  requestMetadata,
  userId,
}: DeleteSakerAccountInput): Promise<JsonObject> {
  const admin = client ?? createSupabaseAdminClient();
  const metadata = {
    ...(requestMetadata ?? {}),
    external_systems_untouched: [...EXTERNAL_SYSTEMS_UNTOUCHED],
    requested_at: new Date().toISOString(),
  };
  const partialSummary: JsonObject = {
    external_systems_untouched: [...EXTERNAL_SYSTEMS_UNTOUCHED],
    // Read by public.saker_account_access_allowed(): a 'failed' request whose
    // summary says false removed nothing, so it must not lock the account out
    // of its own data. Set to true right before the first removal.
    data_removal_started: false,
  };
  let requestId: string | null = null;
  let stage = "begin_request";
  let checkpointConfirmed = false;
  let deletionVerified = false;

  try {
    const beginState = await callRpcObject(
      admin,
      "begin_account_deletion_request",
      {
        p_idempotency_key: idempotencyKey ?? null,
        p_request_metadata: metadata,
        p_requested_via: "web_server_action",
        p_user_id: userId,
      },
      stage,
    );

    requestId = stringOrNull(beginState.request_id);
    let status = stringOrNull(beginState.status);
    let canProceed = beginState.can_proceed === true;

    if (status === "completed") {
      stage = "verify_completed_auth";
      const authAlreadyDeleted = await isAuthUserDeleted(admin, userId, stage);

      if (authAlreadyDeleted) {
        return {
          external_systems_untouched: [...EXTERNAL_SYSTEMS_UNTOUCHED],
          message:
            "This account deletion request was already completed. Apple Health and Health Connect data in those external systems were not deleted by Saker.",
          request_id: requestId,
          status: "completed",
        };
      }

      await markDeletionFailed(
        admin,
        userId,
        "auth_delete_failed:user_still_exists_after_completed_request",
        {
          ...partialSummary,
          failed_stage: stage,
          data_removal_started: true,
          inconsistent_completed_request: true,
        },
      );

      stage = "restart_request";
      const restartedState = await callRpcObject(
        admin,
        "begin_account_deletion_request",
        {
          p_idempotency_key: idempotencyKey ?? null,
          p_request_metadata: metadata,
          p_requested_via: "web_server_action",
          p_user_id: userId,
        },
        stage,
      );

      requestId = stringOrNull(restartedState.request_id) ?? requestId;
      status = stringOrNull(restartedState.status);
      canProceed = restartedState.can_proceed === true;

      if (status === "completed") {
        throw new AccountDeletionStageError(
          stage,
          "auth_delete_failed:completed_request_could_not_be_recovered",
        );
      }
    }

    if (!canProceed) {
      return {
        error: "deletion_in_progress",
        request_id: requestId,
        status: "in_progress",
      };
    }

    if (!requestId) throw new AccountDeletionStageError(stage, "Deletion request could not be verified.");

    // The AI manifest is read and the connection store checked first: both
    // change nothing, so a failure there leaves the account usable, its
    // billing customer intact and the request retryable.
    stage = "retire_ai_connections";
    const aiManifest = await readAccountAiManifest(admin, userId, requestId);

    // Billing last before the removal marker, still before anything
    // irreversible on Saker's side: a RevenueCat outage or a bad key fails the
    // request while the account, its data and its assistant connections are
    // intact, so the person can keep using everything or retry. Nothing that
    // can still stop the deletion before the marker runs after this, except
    // the marker write itself. (AI connections are retired only after
    // record_removal_start, because retiring them tombstones the AI identity.)
    stage = "delete_billing_customer";
    const billing = billingCustomer === undefined ? billingCustomerFromEnv() : billingCustomer;
    if (billing) {
      const customerIds = await billingCustomerIds(admin, userId, requestId);
      const results: Record<string, BillingCustomerResult> = {};
      // Every id RevenueCat may know this account by: the legacy user id and
      // the opaque rc_ id. A 404 for an id it never saw counts as done.
      for (const id of customerIds) {
        results[id.startsWith("rc_") ? "opaque" : "legacy"] = await billing.deleteCustomer(id);
      }
      partialSummary.billing_customer = {
        provider: "revenuecat",
        result: Object.values(results).includes("deleted") ? "deleted" : "not_found",
        customers: results,
      };
    } else {
      partialSummary.billing_customer = { provider: "revenuecat", result: "not_configured" };
    }

    // Before the marker, because the Saker API refuses a locked account. Never
    // a reason to fail the deletion.
    if (accessToken) partialSummary.garmin = await forgetGarminLink(accessToken);

    // Persisted before the first irreversible step, not only on failure: a
    // run that is cut off later (platform time limit, deploy, crash) still
    // leaves the request marked, so the database keeps the account locked
    // (private.saker_deletion_removal_started) instead of reopening a
    // half-deleted account after an hour. Same stage and field as the app's
    // delete-account Edge Function.
    stage = "record_removal_start";
    await recordRemovalStarted(admin, userId, requestId, partialSummary);
    partialSummary.data_removal_started = true;

    // After the point of no return: retiring AI connections tombstones the
    // account's assistant identity, which a kept account could never use
    // again. A failure here leaves the account locked for a retry, like a
    // storage failure, never usable without an assistant.
    stage = "retire_ai_connections";
    partialSummary.ai = await retireAccountAi(userId, requestId, aiManifest);

    stage = "delete_storage";
    partialSummary.storage = await deleteUserStorage(admin, userId);

    stage = "delete_database";
    partialSummary.database = await callRpcObject(
      admin,
      "delete_account_owned_data",
      { p_user_id: userId },
      stage,
    );
    const databaseSummary = asObject(partialSummary.database, stage);
    const deletedCounts = asObject(databaseSummary.explicitly_deleted, stage);
    if (Object.keys(deletedCounts).length === 0 || Object.values(deletedCounts).some(value =>
      typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)) {
      throw new AccountDeletionStageError(stage, "Database deletion acknowledgement could not be verified.");
    }

    stage = "checkpoint_deleted_data";
    partialSummary.data_deletion_verified = true;
    await checkpointDeletedData(admin, userId, requestId, partialSummary);
    checkpointConfirmed = true;

    stage = "delete_auth";
    const { error: authDeleteError } = await admin.auth.admin.deleteUser(userId);
    if (authDeleteError) {
      throw new AccountDeletionStageError(stage, `auth_delete_failed:${authDeleteError.message}`);
    }

    stage = "verify_auth_deleted";
    const authDeleted = await isAuthUserDeleted(admin, userId, stage);
    if (!authDeleted) {
      throw new AccountDeletionStageError(stage, "auth_delete_failed:user_still_exists_after_delete");
    }

    partialSummary.auth = {
      deleted_user_id: userId,
      verified_deleted: true,
    };
    deletionVerified = true;
    partialSummary.receipt_phase = "deletion_verified";
    partialSummary.scope_note =
      "Saker deleted account auth, ordinary cloud rows and storage, and retired AI access. Minimal security tombstones and durable audit receipts remain. Separate Auth0 and assistant accounts, browser-local drafts, Apple Health and Health Connect copies were not deleted.";

    stage = "complete_request";
    const auditStatus = await markDeletionCompleted(admin, userId, requestId, partialSummary);

    try { console.log("[delete-account] verified deletion", {
      auditStatus,
      requestId,
    }); } catch { /* Logging cannot relabel a verified deletion as failed. */ }

    return verifiedDeletionResult(requestId, partialSummary, auditStatus);
  } catch (error) {
    const failureMessage = error instanceof Error ? error.message : "account_deletion_failed";
    const failureStage = error instanceof AccountDeletionStageError ? error.stage : stage;
    if (checkpointConfirmed && requestId) {
      if (deletionVerified) return verifiedDeletionResult(requestId, partialSummary, "record_failed");
      // Preserve the in-progress checkpoint/barrier. Auth may have been removed,
      // but its verification is incomplete; a deleted owner cannot reauthenticate.
      try { console.error("[delete-account] verification needs reconciliation", { requestId, stage: failureStage }); } catch {}
      return { status: "verification_pending", error: "deletion_verification_pending", deletion_verified: false, request_id: requestId,
        message: "Deletion could not be fully verified. Some steps may have finished. Keep your request reference and contact support for verification rather than starting another deletion." };
    }
    const failureSummary: JsonObject = {
      ...partialSummary,
      external_systems_untouched: [...EXTERNAL_SYSTEMS_UNTOUCHED],
      failed_stage: failureStage,
    };

    try {
      await markDeletionFailed(admin, userId, failureMessage, failureSummary);
    } catch {
      console.error("[delete-account] failure audit record failed", {
        requestId,
        stage: failureStage,
      });
    }

    console.error("[delete-account] failed", {
      requestId,
      stage: failureStage,
    });

    throw new AccountDeletionStageError(failureStage, failureMessage);
  }
}
