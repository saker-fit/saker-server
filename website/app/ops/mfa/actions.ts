"use server";

import { redirect } from "next/navigation";

import { recordAdminSecurityEvent } from "@/lib/admin/client";
import { getAdminAccess, type AdminAccess } from "@/lib/auth/isAdmin";
import { checkPasswordWithoutSession } from "@/lib/auth/password-check";
import { normalizeInternalRedirectPath } from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";
import { CAPTCHA_REQUIRED_MESSAGE, readCaptchaToken } from "@/lib/auth/turnstile";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type EnrollState =
  | { status: "idle"; message: string }
  | { status: "enrolling"; message: string; factorId: string; qrCode: string; secret: string };
export type VerifyState = { message: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Fail closed: without the shared store a per-instance count would multiply the guess budget.
const MFA_VERIFY_LIMIT = { name: "admin-mfa-verify", limit: 5, windowSeconds: 60, failClosed: true };
const MFA_VERIFY_HOURLY_LIMIT = { name: "admin-mfa-verify-hour", limit: 20, windowSeconds: 3600, failClosed: true };
const MFA_ENROLL_LIMIT = { name: "admin-mfa-enroll", limit: 5, windowSeconds: 600 };
const unavailable = "Two-step verification is unavailable right now. Check that TOTP MFA is enabled in Supabase Auth, then try again.";

/** Only an admin (aal1 is enough) may use these; they hand out no privilege. */
async function adminRoleUser(): Promise<{ user: NonNullable<Awaited<ReturnType<typeof getSessionUser>>>; access: AdminAccess } | null> {
  const user = await getSessionUser();
  if (!user) return null;
  const access = await getAdminAccess(user.id);
  return access === "denied" ? null : { user, access };
}

function nextPathFor(form: FormData) {
  const value = form.get("next");
  const path = normalizeInternalRedirectPath(typeof value === "string" && value.length <= 2048 ? value : null, "/ops");
  return path === "/ops" || path.startsWith("/ops/") ? path : "/ops";
}

/**
 * Starts a TOTP enrolment: returns the QR code and secret for an authenticator app.
 *
 * The current password is asked again first, so a session cookie alone (or a
 * session left open on another computer) cannot claim the admin's second
 * factor. The first factor can be enrolled from a password-only session; once
 * the account has a verified factor, another one needs a fresh aal2 session.
 */
export async function startAdminTotpEnrollment(_: EnrollState, form: FormData): Promise<EnrollState> {
  const caller = await adminRoleUser();
  if (!caller) return { status: "idle", message: "Forbidden" };
  const { user, access } = caller;
  if (!(await checkRateLimit(MFA_ENROLL_LIMIT, user.id)).allowed)
    return { status: "idle", message: "Too many attempts. Wait a few minutes and try again." };
  try {
    const supabase = await createSupabaseServerClient();
    const factors = await supabase.auth.mfa.listFactors();
    if (factors.error) return { status: "idle", message: unavailable };
    // A further factor can be added only from a session that recently passed
    // an existing one; otherwise a stolen password could add the thief's device.
    const hasVerified = factors.data.totp.some((factor) => factor.status === "verified");
    if (hasVerified && access !== "admin")
      return { status: "idle", message: "This account already has an authenticator. Enter its code below first." };

    const check = await checkPasswordWithoutSession({
      userId: user.id,
      email: user.email,
      password: form.get("password"),
      captchaToken: readCaptchaToken(form),
    });
    if (check === "captcha") return { status: "idle", message: CAPTCHA_REQUIRED_MESSAGE };
    if (check === "unavailable") return { status: "idle", message: "Password confirmation is temporarily unavailable. Wait a moment and try again." };
    if (check !== "ok") return { status: "idle", message: "Password confirmation failed. Enter the current password for this account." };

    // Abandoned, never-verified enrolments would block a new one.
    for (const factor of factors.data.all) {
      if (factor.factor_type === "totp" && factor.status !== "verified") {
        await supabase.auth.mfa.unenroll({ factorId: factor.id });
      }
    }
    const { data, error } = await supabase.auth.mfa.enroll({
      factorType: "totp",
      friendlyName: hasVerified ? `Saker admin ${new Date().toISOString().slice(0, 16)}` : "Saker admin",
    });
    if (error || !data) return { status: "idle", message: unavailable };
    // Journal the attempt before handing out the secret; no journal, no secret.
    const recorded = await recordAdminSecurityEvent({
      adminUserId: user.id,
      action: "admin_mfa_enrollment_started",
      targetId: data.id,
      payload: { additional_factor: hasVerified },
    });
    if (!recorded) {
      await supabase.auth.mfa.unenroll({ factorId: data.id }).catch(() => undefined);
      return { status: "idle", message: "This change could not be recorded in the audit log, so nothing was set up. Please try again." };
    }
    return { status: "enrolling", message: "", factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret };
  } catch {
    return { status: "idle", message: unavailable };
  }
}

/** Verifies a 6-digit code for one of the caller's own TOTP factors; success raises the session to aal2. */
export async function verifyAdminTotp(_: VerifyState, form: FormData): Promise<VerifyState> {
  const nextPath = nextPathFor(form);
  const factorId = String(form.get("factorId") ?? "");
  const code = String(form.get("code") ?? "").replace(/\s/g, "");
  if (!UUID.test(factorId)) return { message: "Start again: the authenticator setup is missing." };
  if (!/^\d{6}$/.test(code)) return { message: "Enter the 6-digit code from your authenticator app." };
  const caller = await adminRoleUser();
  if (!caller) return { message: "Forbidden" };
  const { user } = caller;
  if (!(await checkRateLimit(MFA_VERIFY_LIMIT, user.id)).allowed || !(await checkRateLimit(MFA_VERIFY_HOURLY_LIMIT, user.id)).allowed)
    return { message: "Too many attempts. Wait a minute and try again." };
  let verified = false;
  try {
    const supabase = await createSupabaseServerClient();
    const factors = await supabase.auth.mfa.listFactors();
    if (factors.error) return { message: unavailable };
    const factor = factors.data.all.find((candidate) => candidate.id === factorId && candidate.factor_type === "totp");
    if (!factor) return { message: "Start again: that authenticator is not on this account." };
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
    if (error) return { message: "That code did not match. Check the time on your device and try the newest code." };
    verified = true;
    if (factor.status !== "verified") {
      // A new factor now guards the admin account: journal it. Supabase Auth's
      // "MFA factor enrolled" security email (when switched on) tells the owner.
      const recorded = await recordAdminSecurityEvent({ adminUserId: user.id, action: "admin_mfa_factor_enrolled", targetId: factorId });
      if (!recorded) console.error("[ops/mfa] factor enrolment could not be journaled");
    }
  } catch {
    return { message: unavailable };
  }
  if (verified) redirect(nextPath);
  return { message: unavailable };
}
