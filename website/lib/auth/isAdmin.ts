import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * "admin": an admin whose session passed a second factor (aal2) within the
 * last ADMIN_MFA_MAX_AGE_SECONDS.
 * "needs_mfa": an admin role on a password-only (aal1) session, or an aal2
 * session whose second factor was entered more than 12 hours ago. Nothing under
 * /ops opens, and no service-role client is handed out, until they verify.
 * "denied": not an admin, or the account/session fence refused.
 */
export type AdminAccess = "admin" | "needs_mfa" | "denied";

export const ADMIN_MFA_PATH = "/ops/mfa";
/** How long a second-factor check opens /ops before the code must be entered again. */
export const ADMIN_MFA_MAX_AGE_SECONDS = 12 * 60 * 60;
const SECOND_FACTOR_METHODS = new Set(["totp", "mfa/totp", "mfa/phone", "mfa/webauthn"]);

/**
 * Seconds since the session last passed a second factor, read from the
 * verified access token's `amr` entries, or null when it never did (or the
 * token carries no timestamps, which is treated as stale).
 */
export function secondFactorAgeSeconds(methods: unknown, nowSeconds = Math.floor(Date.now() / 1000)): number | null {
  if (!Array.isArray(methods)) return null;
  let newest: number | null = null;
  for (const entry of methods) {
    if (!entry || typeof entry !== "object") continue;
    const { method, timestamp } = entry as { method?: unknown; timestamp?: unknown };
    if (typeof method !== "string" || !SECOND_FACTOR_METHODS.has(method)) continue;
    if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) continue;
    if (newest === null || timestamp > newest) newest = timestamp;
  }
  if (newest === null) return null;
  // A timestamp in the future is not trusted to extend the window.
  return newest > nowSeconds + 60 ? null : Math.max(0, nowSeconds - newest);
}
export const ADMIN_MFA_REQUIRED_MESSAGE =
  "Admin access needs two-step verification. Open /ops/mfa, set up or confirm your authenticator code, then try again.";

export async function getAdminAccess(userId: string): Promise<AdminAccess> {
  const supabase = await createSupabaseServerClient();

  // Auth.getUser can accept a still-signed access token after global logout.
  // Confirm the live SID/deletion fence before any service-role privilege.
  const access = await supabase.rpc("saker_account_access_allowed");
  if (access.error) throw new Error("Account access could not be verified. Please try again.");
  if (access.data !== true) return "denied";

  const { data, error } = await supabase.rpc("is_admin", { uid: userId });
  if (error) {
    console.error("[auth] admin privilege verification unavailable");
    throw new Error("Admin privileges could not be verified. Please try again.");
  }
  if (data !== true) return "denied";

  // Read the assurance level from the session's access token, passing the
  // token explicitly so Supabase Auth verifies it (getUser) before its `aal`
  // claim is trusted. A cookie that only claims aal2 is not enough.
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  const session = sessionData?.session;
  if (sessionError || !session || session.user.id !== userId) return "denied";
  const aal = await supabase.auth.mfa.getAuthenticatorAssuranceLevel(session.access_token);
  if (aal.error) {
    console.error("[auth] admin assurance level verification unavailable");
    throw new Error("Two-step verification could not be checked. Please try again.");
  }
  if (aal.data?.currentLevel !== "aal2") return "needs_mfa";
  // aal2 alone never ages: a session refreshed for weeks would keep /ops open.
  // Require the second factor itself to have been entered recently.
  const age = secondFactorAgeSeconds(aal.data.currentAuthenticationMethods);
  return age !== null && age <= ADMIN_MFA_MAX_AGE_SECONDS ? "admin" : "needs_mfa";
}

/** True only for an admin on a session that passed a second factor (aal2). */
export async function isAdmin(userId: string) {
  return (await getAdminAccess(userId)) === "admin";
}
