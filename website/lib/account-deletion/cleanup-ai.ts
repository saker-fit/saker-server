import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cleanupConnectAiAccount, connectAiCleanupAvailable } from "../connect-ai/account-cleanup";

/** Connection id -> preview ids, read from the owner/request-bound manifest. */
export type AccountAiManifest = Map<string, Set<string>>;

/**
 * Reads the complete AI manifest and checks that the connection store is
 * configured when there is anything to retire. Changes nothing, so the
 * deletion runs it before the removal marker: a failure here leaves the
 * account usable and the request retryable (same order as the app's
 * delete-account Edge Function).
 */
export async function readAccountAiManifest(admin: SupabaseClient, owner: string, requestId: string): Promise<AccountAiManifest> {
  const connections = new Map<string, Set<string>>();
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < 1000; page++) {
    const { data, error } = await admin.rpc("account_deletion_ai_manifest", {
      p_user_id: owner, p_request_id: requestId, p_after: cursor, p_limit: 500,
    });
    if (error || !data || data.user_id !== owner || data.request_id !== requestId ||
        !Array.isArray(data.connection_ids) || !Array.isArray(data.preview_connections)) throw new Error("AI cleanup manifest unavailable.");
    for (const id of data.connection_ids) {
      if (typeof id !== "string") throw new Error("Invalid AI cleanup manifest.");
      if (!connections.has(id)) connections.set(id, new Set());
    }
    for (const preview of data.preview_connections) {
      if (!preview || typeof preview.connection_id !== "string" || typeof preview.preview_id !== "string") throw new Error("Invalid AI cleanup manifest.");
      const ids = connections.get(preview.connection_id) ?? new Set<string>();
      ids.add(preview.preview_id); connections.set(preview.connection_id, ids);
    }
    if (data.next_cursor == null) break;
    if (typeof data.next_cursor !== "string" || seen.has(data.next_cursor) || page === 999) throw new Error("AI cleanup manifest could not be completed.");
    seen.add(data.next_cursor); cursor = data.next_cursor;
  }
  if (connections.size > 0 && !connectAiCleanupAvailable()) throw new Error("AI cleanup unavailable: store not configured.");
  return connections;
}

/** Retires each manifest connection in the store (security tombstones). Runs after the removal marker. */
export async function retireAccountAi(owner: string, requestId: string, connections: AccountAiManifest) {
  for (const [id, previewIds] of connections) {
    const ids = Array.from(previewIds);
    // Exact known keys only. Identical-request retries are safe after partial failure.
    for (let offset = 0; offset < Math.max(1, ids.length); offset += 1000) {
      await cleanupConnectAiAccount({ owner, deletionRequestId: requestId, connections: [{ id, previewIds: ids.slice(offset, offset + 1000) }] });
    }
  }
  return { retired_connections: connections.size, security_tombstones_retained: true };
}

/** Only the existing fresh-password, confirmed durable deletion workflow calls this. */
export async function cleanupAccountAi(admin: SupabaseClient, owner: string, requestId: string) {
  return retireAccountAi(owner, requestId, await readAccountAiManifest(admin, owner, requestId));
}
