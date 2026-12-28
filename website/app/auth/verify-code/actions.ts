"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { SIGNUP_CODE_LENGTH, VerifyCodeMessages, isAuthRateLimit, verifyCodeFailureMessage } from "@/lib/auth/auth-messages";
import { recordVerifiedEmailOwnership } from "@/lib/auth/email-ownership";
import {
  RESEND_COOLDOWN_SECONDS,
  clearPendingSignup,
  readPendingSignup,
  resendCooldownSeconds,
  writePendingSignup,
} from "@/lib/auth/pending-signup";
import { MAX_PASSWORD_LENGTH, PASSWORD_TOO_LONG_MESSAGE, passwordPolicyError } from "@/lib/auth/password-policy";
import { buildCreateAccountUrl, normalizeInternalRedirectPath } from "@/lib/auth/redirect";
import { saveSignupPassword } from "@/lib/auth/signup-password";
import { CAPTCHA_REQUIRED_MESSAGE, isCaptchaError, readCaptchaToken } from "@/lib/auth/turnstile";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { reportSource } from "@/lib/security/report-source";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseStatelessClient } from "@/lib/supabase/stateless";

export type VerifyCodeResult = {
  message: string;
  /** The code was accepted but the person must continue elsewhere: this page is finished. */
  continueAt?: "reset" | "sign-in";
};
export type ResendCodeResult = {
  ok: boolean;
  message: string;
  /** Seconds before another code may be requested. */
  cooldown: number;
  /** Increments per completed attempt, so the client can restart its timer. */
  attempt: number;
};

function nextPathFor(form: FormData) {
  const value = form.get("next");
  return normalizeInternalRedirectPath(typeof value === "string" && value.length <= 2048 ? value : null, "/dashboard");
}

const noPendingSignup = "Your sign-up has expired. Start again to get a new code.";
/**
 * Code guesses per pending address and network source, on top of Supabase
 * Auth's own limit. Keyed by both so that someone else who knows the address
 * cannot use up the person's own attempts (W3-06).
 */
const SIGNUP_CODE_VERIFY_LIMIT = { name: "signup-code-verify-source", limit: 6, windowSeconds: 600 };
/** A wider ceiling per address across all sources, against guessing from many networks. */
const SIGNUP_CODE_VERIFY_ADDRESS_LIMIT = { name: "signup-code-verify-address", limit: 60, windowSeconds: 3600 };

/** The caller's network source (hashed address on Vercel), as the other unauthenticated limits count it. */
async function requestSource(): Promise<string> {
  try {
    return reportSource(new Request("https://saker.invalid/", { headers: await headers() }));
  } catch {
    return "source:unknown";
  }
}

/**
 * Confirms the sign-up with the emailed 6-digit code, makes the posted password
 * the account's password, and only then signs the person in.
 */
export async function verifySignupCode(_: VerifyCodeResult, form: FormData): Promise<VerifyCodeResult> {
  const nextPath = nextPathFor(form);
  const raw = form.get("code");
  const code = typeof raw === "string" ? raw.replace(/\s/g, "") : "";
  if (!new RegExp(`^\\d{${SIGNUP_CODE_LENGTH}}$`).test(code)) {
    return { message: VerifyCodeMessages.wrongCode };
  }
  // Checked before the one-use code is spent.
  const password = form.get("password");
  if (typeof password !== "string" || !password) return { message: VerifyCodeMessages.passwordRequired };
  const passwordError = password.length > MAX_PASSWORD_LENGTH ? PASSWORD_TOO_LONG_MESSAGE : passwordPolicyError(password);
  if (passwordError) return { message: passwordError };
  const pending = await readPendingSignup();
  if (!pending) return { message: noPendingSignup };
  const address = pending.email.toLowerCase();
  if (
    !(await checkRateLimit(SIGNUP_CODE_VERIFY_LIMIT, `${address}|${await requestSource()}`)).allowed ||
    !(await checkRateLimit(SIGNUP_CODE_VERIFY_ADDRESS_LIMIT, address)).allowed
  ) {
    return { message: VerifyCodeMessages.tooManyAttempts };
  }

  let confirmed = false;
  let passwordSaved = false;
  let signedIn = false;
  let failure: string = VerifyCodeMessages.verifyFailed;
  try {
    // A client that keeps nothing: the browser gets the session only once the
    // password is saved.
    const verifier = createSupabaseStatelessClient();
    // The address comes from the server-set cookie, never from the form.
    const { data, error } = await verifier.auth.verifyOtp({ email: pending.email, token: code, type: "signup" });
    if (error || !data.session) {
      failure = error ? verifyCodeFailureMessage(error) : VerifyCodeMessages.verifyFailed;
    } else {
      confirmed = true;
      passwordSaved = await saveSignupPassword(verifier, password);
      if (passwordSaved) {
        // A redeemed emailed code proves ownership of the address, as the link
        // does in /auth/confirm. Best effort: sign-in does not depend on it.
        await recordVerifiedEmailOwnership(data.user);
        const supabase = await createSupabaseServerClient();
        const adopted = await supabase.auth.setSession({
          access_token: data.session.access_token,
          refresh_token: data.session.refresh_token,
        });
        signedIn = !adopted.error;
      } else {
        await verifier.auth.signOut({ scope: "local" }).catch(() => undefined);
      }
    }
  } catch {
    /* Never log codes, passwords or provider messages. */
  }
  if (!confirmed) return { message: failure };
  await clearPendingSignup();
  if (!passwordSaved) return { message: VerifyCodeMessages.passwordNotSaved, continueAt: "reset" };
  if (!signedIn) return { message: VerifyCodeMessages.confirmedSignIn, continueAt: "sign-in" };
  redirect(nextPath);
}

/** Sends a new sign-up code behind a fresh security check, at most once a minute. */
export async function resendSignupCode(previous: ResendCodeResult, form: FormData): Promise<ResendCodeResult> {
  const attempt = previous.attempt + 1;
  const pending = await readPendingSignup();
  if (!pending) return { ok: false, message: noPendingSignup, cooldown: 0, attempt };
  const wait = resendCooldownSeconds(pending);
  if (wait > 0) return { ok: false, message: VerifyCodeMessages.resendWait, cooldown: wait, attempt };

  try {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.resend({
      type: "signup",
      email: pending.email,
      options: { captchaToken: readCaptchaToken(form) },
    });
    if (error) {
      if (isCaptchaError(error)) return { ok: false, message: CAPTCHA_REQUIRED_MESSAGE, cooldown: 0, attempt };
      if (isAuthRateLimit(error)) {
        await writePendingSignup({ email: pending.email, sentAt: Date.now() });
        return { ok: false, message: VerifyCodeMessages.resendWait, cooldown: RESEND_COOLDOWN_SECONDS, attempt };
      }
      return { ok: false, message: VerifyCodeMessages.resendFailed, cooldown: 0, attempt };
    }
  } catch {
    return { ok: false, message: VerifyCodeMessages.resendFailed, cooldown: 0, attempt };
  }
  await writePendingSignup({ email: pending.email, sentAt: Date.now() });
  return { ok: true, message: VerifyCodeMessages.codeSent(pending.email), cooldown: RESEND_COOLDOWN_SECONDS, attempt };
}

/** "Use a different email": forget the pending sign-up and start over. */
export async function forgetPendingSignup(form: FormData): Promise<void> {
  const nextPath = nextPathFor(form);
  await clearPendingSignup();
  redirect(buildCreateAccountUrl(nextPath));
}
