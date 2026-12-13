"use server";

import { randomUUID } from "node:crypto";

import { deleteSakerAccount, reconcileDeletedAccountReceipt } from "@/lib/account-deletion/delete-account";
import { isAccountId } from "@/lib/admin/account-model";
import { createGuardedAdminClient } from "@/lib/admin/client";
import { runAdminMutation } from "@/lib/admin/mutate";
import {
  DELETION_CONFIRM_WORD,
  REASON_MAX_LENGTH,
  REASON_MIN_LENGTH,
  deletionFailedStage,
  deletionRemovalStarted,
  deletionVerified,
  isSupportAction,
  parseReason,
  supportAvailability,
  type SupportAction,
  type SupportState,
} from "@/lib/admin/support-rules";
import { requireAdminAction } from "@/lib/auth/admin";
import { ADMIN_MFA_REQUIRED_MESSAGE } from "@/lib/auth/isAdmin";
import { signupCallbackUrl } from "@/lib/auth/callback-url";
import { reportDiagnostic } from "@/lib/security/diagnostics";
import { RATE_LIMITS, checkRateLimit } from "@/lib/security/rate-limit";
import { getAppUrl } from "@/lib/site-url";
import { getRuntime } from "@/lib/connect-ai/runtime";
import { revokeOwnerGrantFamilies } from "@/lib/connect-ai/oauth-server";
import { connectionIdsFromList, revokeAccountAiAccess } from "@/lib/connect-ai/revoke-all";
import { rpcByName } from "@/lib/supabase/typed";

export type SupportActionResult = { ok: boolean; message: string };

/** Why a suspension is made; stored as its reason. The admin's own words go in the note. */
const SUSPENSION_CATEGORIES = ["spam", "harassment", "impersonation", "unsafe_content", "other"] as const;

type AdminClient = Awaited<ReturnType<typeof createGuardedAdminClient>>;

const refused = (message: string): SupportActionResult => ({ ok: false, message });

/** Sessions ended, but the AI side could not be confirmed: say exactly that. */
const AI_REVOKE_INCOMPLETE =
  "Every sign-in for this account was ended, but not every connected AI assistant could be confirmed disconnected. Run this again; it is safe to repeat.";

/**
 * OPC-01: an assistant connection is not an Auth session, so sign-out
 * everywhere also ends Connect AI. `admin_revoke_account_sessions` revokes the
 * account's connections in the database (round-6 migration); this confirms
 * that from the account's own list and drops each connection's token family
 * in the connection store.
 */
async function revokeAccountAiConnections(supabase: unknown, userId: string) {
  let items: Array<{ revoked_at?: unknown }> = [];
  const runtime = getRuntime();
  return revokeAccountAiAccess({
    async listConnectionIds() {
      const { data, error } = await rpcByName(supabase, "admin_account_ai_connections", { p_user: userId });
      if (error) throw error;
      const ids = connectionIdsFromList(data);
      items = (data as { items: Array<{ revoked_at?: unknown }> }).items;
      return ids;
    },
    async revokeInDatabase() {
      // Already done by admin_revoke_account_sessions; confirmed from the list.
      if (items.some((item) => typeof item.revoked_at !== "string")) throw new Error("ai_revoke_not_confirmed");
    },
    dropGrantFamilies: runtime ? (ids) => revokeOwnerGrantFamilies(runtime.store, userId, ids) : null,
  });
}

const DONE: Record<SupportAction, string> = {
  send_password_reset: "A password-reset email was sent to the address on this account.",
  resend_confirmation: "The confirmation email was sent again to the address on this account.",
  revoke_sessions: "Every sign-in for this account was ended and its connected AI assistants were disconnected. The next request from any device or assistant is refused.",
  retry_deletion: "The deletion finished: the account's data and sign-in are verified gone.",
  suspend_social: "Social features are now suspended for this account.",
  restore_social: "Social features are restored for this account.",
};

async function authUser(supabase: AdminClient, id: string): Promise<{ email: string | null; emailConfirmed: boolean } | null> {
  const { data, error } = await supabase.auth.admin.getUserById(id);
  if (error) {
    if ((error as { status?: number }).status === 404) return null;
    throw error;
  }
  const user = data?.user;
  return user ? { email: user.email ?? null, emailConfirmed: Boolean(user.email_confirmed_at) } : null;
}

/** The account's state read now, on the server, so the rules never rely on what the page showed. */
async function readSupportState(supabase: AdminClient, id: string, adminUserId: string): Promise<SupportState & { deletionRequestId: string | null }> {
  const [user, deletions, moderation] = await Promise.all([
    authUser(supabase, id),
    supabase.from("account_deletion_requests").select("id, status, created_at, updated_at, result_summary").eq("user_id", id).order("created_at", { ascending: false }).limit(1),
    supabase.from("social_account_moderation").select("is_suspended").eq("user_id", id).maybeSingle(),
  ]);
  const latest = (deletions.data?.[0] ?? null) as { id: string; status: string; created_at: string; updated_at?: string | null; result_summary?: unknown } | null;
  return {
    exists: user !== null,
    isSelf: id === adminUserId,
    hasEmail: Boolean(user?.email),
    emailConfirmed: user?.emailConfirmed ?? false,
    deletion: deletions.error
      ? undefined
      : latest
        ? {
            status: latest.status,
            lastTouchedAt: latest.updated_at ?? latest.created_at,
            removalStarted: deletionRemovalStarted(latest.status, latest.result_summary),
            failedStage: deletionFailedStage(latest.result_summary),
          }
        : null,
    suspended: moderation.error ? undefined : (moderation.data as { is_suspended?: boolean } | null)?.is_suspended === true,
    deletionRequestId: latest?.id ?? null,
  };
}

/**
 * One support action on one account. Every run needs a typed reason, is
 * limited per admin, is checked against the account's current state, and goes
 * through the audited mutation path: the intent is recorded before anything
 * happens and the outcome after.
 */
export async function runSupportAction(_: SupportActionResult, formData: FormData): Promise<SupportActionResult> {
  const id = String(formData.get("account_id") ?? "").toLowerCase();
  const action = formData.get("action");
  if (!isAccountId(id) || !isSupportAction(action)) return refused("That request was not understood. Reload the page and try again.");

  const reason = parseReason(formData.get("reason"));
  if (!reason) return refused(`Say why, in ${REASON_MIN_LENGTH} to ${REASON_MAX_LENGTH} characters. The reason is kept with the action in the audit log.`);
  if (action === "retry_deletion" && formData.get("confirm") !== DELETION_CONFIRM_WORD) {
    return refused(`Type ${DELETION_CONFIRM_WORD} to confirm. Finishing a deletion cannot be undone.`);
  }
  const category = String(formData.get("category") ?? "");
  if (action === "suspend_social" && !(SUSPENSION_CATEGORIES as readonly string[]).includes(category)) {
    return refused("Choose what the suspension is for.");
  }

  let adminUserId: string;
  let state: Awaited<ReturnType<typeof readSupportState>>;
  try {
    adminUserId = (await requireAdminAction()).id;
    const limit = await checkRateLimit(RATE_LIMITS.adminSupport, adminUserId);
    if (!limit.allowed) return refused(`Too many support actions in a short time. Wait ${limit.retryAfterSeconds} seconds and try again.`);
    state = await readSupportState(await createGuardedAdminClient(), id, adminUserId);
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "admin_mfa_required") return refused(ADMIN_MFA_REQUIRED_MESSAGE);
    reportDiagnostic("admin.query", "failed", error);
    return refused("The account's current state could not be checked, so nothing was done. Try again.");
  }

  // Refused here, before the audited path, so a refusal is not recorded as an attempt with an uncertain outcome.
  const availability = supportAvailability(state)[action];
  if (!availability.allowed) return refused(availability.why ?? "That action is not available for this account now.");

  let aiIncomplete = false;
  try {
    await runAdminMutation({
      action: "support_" + action,
      targetTable: "auth.users",
      revalidatePaths: [`/ops/accounts/${id}`, "/ops/audit", "/ops/health"],
      // Recorded before anything is sent or changed, so a failed or unanswered
      // attempt still says which account it was for and why.
      intent: { targetId: id, payload: { support_action: action, reason, ...(action === "suspend_social" ? { category } : {}) } },
      mutate: async ({ supabase, adminUserId: actor }) => {
        const payload: Record<string, string> = { support_action: action, reason };

        if (action === "send_password_reset" || action === "resend_confirmation") {
          // The email goes to the address on the account, never to one an admin typed.
          const email = (await authUser(supabase, id))?.email;
          if (!email) throw new Error("no_email");
          const { error } =
            action === "send_password_reset"
              ? await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${getAppUrl()}/auth/reset-password` })
              : await supabase.auth.resend({ type: "signup", email, options: { emailRedirectTo: signupCallbackUrl(null, "/dashboard") } });
          if (error) throw error;
        } else if (action === "revoke_sessions") {
          const { data, error } = await supabase.rpc("admin_revoke_account_sessions", { p_user: id });
          if (error) throw error;
          const revoked = (data as { revoked_sessions?: unknown } | null)?.revoked_sessions;
          if (typeof revoked !== "number") throw new Error("revoke_not_confirmed");
          payload.revoked_sessions = String(revoked);
          const ai = await revokeAccountAiConnections(supabase, id);
          payload.ai_connections_revoked = ai.databaseRevoked ? "confirmed" : "not_confirmed";
          payload.ai_grant_families_ended = ai.grantFamiliesEnded === null ? "unknown" : String(ai.grantFamiliesEnded);
          aiIncomplete = !ai.complete;
        } else if (action === "retry_deletion") {
          // The person asked for this deletion; this only finishes it. With the
          // sign-in already gone, the stored checkpoint is verified instead.
          const result = (await authUser(supabase, id))
            ? await deleteSakerAccount({ client: supabase, userId: id, idempotencyKey: randomUUID(), requestMetadata: { retried_by_admin_user_id: actor } })
            : await reconcileDeletedAccountReceipt({ client: supabase, userId: id, requestId: state.deletionRequestId ?? "" });
          if (!deletionVerified(result)) throw new Error("deletion_not_verified");
        } else if (action === "suspend_social") {
          payload.category = category;
          const { error } = await supabase.rpc("suspend_social_account", {
            p_target_user_id: id,
            p_actor_user_id: actor,
            p_reviewer_note: reason,
            p_suspension_reason: category,
            p_action_source: "admin",
            p_report_id: null,
          });
          if (error) throw error;
        } else {
          const { error } = await supabase.rpc("lift_social_suspension", { p_target_user_id: id, p_actor_user_id: actor, p_reviewer_note: reason, p_report_id: null });
          if (error) throw error;
          const { data: row, error: readError } = await supabase.from("social_account_moderation").select("is_suspended").eq("user_id", id).maybeSingle();
          if (readError || (row as { is_suspended?: boolean } | null)?.is_suspended !== false) throw new Error("suspension_not_lifted");
        }

        return { result: true, targetId: id, payload };
      },
    });
  } catch (error) {
    // runAdminMutation's message is safe to show: it names the audit reference and nothing else.
    return refused(error instanceof Error ? error.message : "The action failed. Check the audit log before trying again.");
  }
  if (aiIncomplete) return refused(AI_REVOKE_INCOMPLETE);
  return { ok: true, message: DONE[action] };
}
