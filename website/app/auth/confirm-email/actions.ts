"use server";

import { redirect } from "next/navigation";

import { emailValidationError, isAuthRateLimit } from "@/lib/auth/auth-messages";
import { signupCallbackUrl } from "@/lib/auth/callback-url";
import { writePendingSignup } from "@/lib/auth/pending-signup";
import { buildVerifyCodeUrl } from "@/lib/auth/redirect";
import { CAPTCHA_REQUIRED_MESSAGE, isCaptchaError, readCaptchaToken } from "@/lib/auth/turnstile";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type ConfirmationResult = { message: string; ok: boolean };

const UNAVAILABLE = "Confirmation email is temporarily unavailable. Wait a minute, then try again.";

export async function resendConfirmation(_: ConfirmationResult, form: FormData): Promise<ConfirmationResult> {
  const rawEmail = form.get("email");
  const email = typeof rawEmail === "string" ? rawEmail.trim() : "";
  const emailError = emailValidationError(email);
  if (emailError) return { ok: false, message: emailError };
  try {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.resend({
      type: "signup",
      email,
      options: {
        captchaToken: readCaptchaToken(form),
        emailRedirectTo: signupCallbackUrl(String(form.get("authOrigin") ?? ""), "/connect-ai"),
      },
    });
    if (error && isCaptchaError(error)) return { ok: false, message: CAPTCHA_REQUIRED_MESSAGE };
    if (error && (isAuthRateLimit(error) || (error.status ?? 0) >= 500)) return { ok: false, message: UNAVAILABLE };
  } catch {
    return { ok: false, message: UNAVAILABLE };
  }
  // Unlike sign-up, this page keeps one result for absent, already confirmed
  // and unconfirmed accounts: it always moves on to the code page.
  await writePendingSignup({ email, sentAt: Date.now() });
  redirect(buildVerifyCodeUrl("/dashboard"));
}
