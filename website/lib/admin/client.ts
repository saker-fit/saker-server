import "server-only";

import { cache } from "react";

import { requireAdminAction } from "@/lib/auth/admin";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

// One admin check per request, however many helpers a page calls.
const verifyAdmin = cache(async () => requireAdminAction());

/**
 * The service-role client for admin reads. It bypasses row-level security, so
 * it is handed out only after confirming the caller is a signed-in admin. The
 * helpers in lib/admin use this instead of trusting the page that called them.
 */
export async function createGuardedAdminClient() {
  await verifyAdmin();
  return createSupabaseAdminClient();
}

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/**
 * Record that an admin looked something up, before showing it. Reading another
 * person's account is logged like a change is, and if the record cannot be
 * written the caller gets an error and shows nothing.
 *
 * The payload should say what kind of lookup it was, never the search text:
 * a typed email address is itself personal data.
 */
export async function recordAdminRead(input: {
  action: string;
  targetTable: string;
  targetId: string;
  payload?: { [key: string]: JsonValue };
}): Promise<void> {
  const admin = await verifyAdmin();
  const supabase = createSupabaseAdminClient();
  let recorded = false;
  try {
    const { error } = await supabase.from("admin_audit_logs").insert({
      admin_user_id: admin.id,
      action: input.action,
      target_table: input.targetTable,
      target_id: input.targetId,
      payload: { audit_version: 1, kind: "read", status: "succeeded", ...input.payload },
    });
    recorded = !error;
  } catch {
    recorded = false;
  }
  if (!recorded) throw new Error("This lookup could not be recorded in the audit log, so nothing was shown. Please try again.");
}

/**
 * Journal a change to an admin's own sign-in security (a second factor started
 * or added). Called from /ops/mfa, where the caller is an admin who may not
 * have passed a second factor yet, so it cannot use verifyAdmin; the caller
 * must already have confirmed the admin role. Returns false when the entry
 * could not be written, and the caller then refuses to continue.
 */
export async function recordAdminSecurityEvent(input: {
  adminUserId: string;
  action: "admin_mfa_enrollment_started" | "admin_mfa_factor_enrolled";
  targetId: string;
  payload?: { [key: string]: JsonValue };
}): Promise<boolean> {
  try {
    const { error } = await createSupabaseAdminClient().from("admin_audit_logs").insert({
      admin_user_id: input.adminUserId,
      action: input.action,
      target_table: "auth.mfa_factors",
      target_id: input.targetId,
      payload: { audit_version: 1, kind: "security", status: "succeeded", ...input.payload },
    });
    return !error;
  } catch {
    return false;
  }
}
