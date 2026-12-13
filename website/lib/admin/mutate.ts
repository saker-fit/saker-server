import { revalidatePath } from "next/cache";
import { randomUUID } from "node:crypto";

import { requireAdminAction } from "@/lib/auth/admin";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

type JsonPrimitive = string | number | boolean | null;
type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

interface MutationOutcome<T> {
  result: T;
  targetId: string;
  payload: JsonValue;
}

interface RunAdminMutationOptions<T> {
  action: string;
  targetTable: string;
  revalidatePaths: string[];
  /**
   * What is about to be done, written into the audit entry BEFORE the change
   * runs: which record, and anything needed to understand the attempt (a
   * reason, for instance). Without it a change that fails, or succeeds without
   * its answer arriving, leaves an entry that names neither. With it, the entry
   * carries the target from the start and keeps `intended` whatever happens.
   */
  intent?: { targetId: string; payload: JsonValue };
  mutate: (params: {
    supabase: ReturnType<typeof createSupabaseAdminClient>;
    adminUserId: string;
  }) => Promise<MutationOutcome<T>>;
}

export async function runAdminMutation<T>({
  action,
  targetTable,
  revalidatePaths,
  intent,
  mutate,
}: RunAdminMutationOptions<T>) {
  const adminUser = await requireAdminAction();
  const supabase = createSupabaseAdminClient();
  const operationId = randomUUID();
  const startedAt = new Date().toISOString();
  const pendingTargetId = intent?.targetId ?? "intent:" + operationId;
  const intended = intent ? { intended: intent.payload } : {};
  let confirmedIntent = false;
  try {
  const { data: intent, error: intentError } = await supabase.from("admin_audit_logs").insert({
    id: operationId,
    admin_user_id: adminUser.id,
    action,
    target_table: targetTable,
    target_id: pendingTargetId,
    payload: { audit_version: 1, operation_id: operationId, status: "pending", started_at: startedAt, ...intended },
  }).select("id").single();
  confirmedIntent = !intentError && intent?.id === operationId;
  } catch { /* Never forward an upstream exception or start an unjournaled mutation. */ }
  if (!confirmedIntent) {
    throw new Error("The audit intent could not be confirmed. No admin mutation was started. Reference: " + operationId);
  }
  const finishAudit = async (status: "succeeded" | "failed", targetId: string, payload: JsonValue) => {
    const { data, error } = await supabase.from("admin_audit_logs").update({
      target_id: targetId,
      payload: { audit_version: 1, operation_id: operationId, status, started_at: startedAt, finished_at: new Date().toISOString(), needs_reconciliation: status === "failed", mutation: payload, ...intended },
    }).eq("id", operationId).eq("admin_user_id", adminUser.id).select("id").single();
    return !error && data?.id === operationId;
  };
  let outcome: MutationOutcome<T>;
  try {
    outcome = await mutate({ supabase, adminUserId: adminUser.id });
  } catch {
    try { await finishAudit("failed", pendingTargetId, null); } catch { /* Original pending intent is durable. */ }
    // A failing callback can have partially committed. Never promise a rollback or leak its exception.
    throw new Error("Admin operation failed or its outcome is uncertain. Reconcile audit reference " + operationId + " before retrying.");
  }
  let completed = false;
  try { completed = await finishAudit("succeeded", outcome.targetId, outcome.payload); } catch { /* Keep the pending intent. */ }
  for (const path of revalidatePaths) {
    try { revalidatePath(path); } catch {
      try { console.error("[admin] cache refresh requires retry", { operation_id: operationId }); } catch { /* Durable audit remains authoritative. */ }
    }
  }
  if (!completed) {
    try { console.error("[admin] audit reconciliation required", { operation_id: operationId }); } catch { /* Logging is not the durable journal. */ }
    throw new Error("The operation may have completed, but its audit outcome could not be confirmed. Reconcile audit reference " + operationId + " before retrying.");
  }
  return outcome.result;
}
