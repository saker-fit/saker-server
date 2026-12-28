"use server";

import { headers } from "next/headers";

import {
  EMAIL_PATTERN,
  MAX_EMAIL_LENGTH,
  RecoveryCodeMessages,
  VerifyCodeMessages,
  isAuthRateLimit,
  verifyCodeFailureMessage,
} from "@/lib/auth/auth-messages";
import { revokeMyAiConnections } from "@/lib/connect-ai/self-revoke";
import { reportDiagnostic } from "@/lib/security/diagnostics";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { reportSource } from "@/lib/security/report-source";
import { retireFirstPassword } from "@/lib/auth/first-password";
import { createSupabaseStatelessClient } from "@/lib/supabase/stateless";

/**
 * Called by the reset page just before it signs out everywhere: a connected
 * AI assistant is not an Auth session, so the global sign-out alone would
 * leave it working (OPC-01). Best effort: the page signs out either way.
 */
export async function revokeAiConnectionsBeforeSignOutAction(): Promise<{ ok: boolean }> {
  try {
    const result = await revokeMyAiConnections();
    if (result && !result.complete) reportDiagnostic("connect_ai.signout_revoke", "incomplete", null);
    return { ok: result?.complete === true };
  } catch (error) {
    reportDiagnostic("connect_ai.signout_revoke", "failed", error);
    return { ok: false };
  }
}

export type RecoveryCodeResult = {
  ok: boolean;
  owner?: string;
  tokens?: { access_token: string; refresh_token: string };
  message?: string;
};

/**
 * Code guesses per address and network source, on top of Supabase Auth's own
 * per-IP limit, keyed as the sign-up code is (W3-06) so that a stranger who
 * knows the address cannot spend the owner's attempts.
 */
const RECOVERY_CODE_VERIFY_LIMIT = { name: "recovery-code-verify-source", limit: 6, windowSeconds: 600 };
/** A wider ceiling per address across all sources, against guessing from many networks. */
const RECOVERY_CODE_VERIFY_ADDRESS_LIMIT = { name: "recovery-code-verify-address", limit: 30, windowSeconds: 3600 };

async function requestSource(): Promise<string> {
  try {
    return reportSource(new Request("https://saker.invalid/", { headers: await headers() }));
  } catch {
    return "source:unknown";
  }
}

/**
 * Redeems the code from a password reset email. Success gives the page the
 * same session a reset link gives. No cookie is set: this browser is signed in
 * only after the new password is saved.
 */
export async function verifyRecoveryCodeAction(rawEmail: unknown, rawCode: unknown): Promise<RecoveryCodeResult> {
  const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";
  const code = typeof rawCode === "string" ? rawCode.replace(/\s/g, "") : "";
  if (!email || email.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(email)) {
    return { ok: false, message: RecoveryCodeMessages.badEmail };
  }
  // Supabase sends 6 to 10 digits depending on the project's OTP length.
  if (!/^\d{6,10}$/.test(code)) return { ok: false, message: RecoveryCodeMessages.wrongCode };
  if (
    !(await checkRateLimit(RECOVERY_CODE_VERIFY_LIMIT, `${email}|${await requestSource()}`)).allowed ||
    !(await checkRateLimit(RECOVERY_CODE_VERIFY_ADDRESS_LIMIT, email)).allowed
  ) {
    return { ok: false, message: RecoveryCodeMessages.tooManyAttempts };
  }

  try {
    const supabase = createSupabaseStatelessClient();
    const { data, error } = await supabase.auth.verifyOtp({ email, token: code, type: "recovery" });
    if (error || !data.session?.user?.id) {
      if (error && isAuthRateLimit(error)) return { ok: false, message: RecoveryCodeMessages.tooManyAttempts };
      const message = error ? verifyCodeFailureMessage(error) : "";
      return {
        ok: false,
        message: message === VerifyCodeMessages.verifyFailed ? RecoveryCodeMessages.failed : RecoveryCodeMessages.wrongCode,
      };
    }
    await retireFirstPassword(supabase, data.session.user);
    const { access_token, refresh_token } = data.session;
    return { ok: true, owner: data.session.user.id, tokens: { access_token, refresh_token } };
  } catch {
    /* Never log codes or provider messages. */
    return { ok: false, message: RecoveryCodeMessages.failed };
  }
}
