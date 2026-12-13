"use server";

import { headers } from "next/headers";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getSakerAccountUser } from "@/lib/auth/saker-account";
import { getEmailOwnershipStatus } from "@/lib/auth/email-ownership";
import { signupCallbackUrl } from "@/lib/auth/callback-url";
import { CAPTCHA_REQUIRED_MESSAGE, isCaptchaError, readCaptchaToken } from "@/lib/auth/turnstile";

export type VerifyEmailResult = { ok: boolean; message: string };
export async function sendEmailOwnershipLink(_: VerifyEmailResult, form: FormData): Promise<VerifyEmailResult> {
  try {
    const client = await createSupabaseServerClient();
    const { data, error } = await client.auth.getUser();
    if (error) return { ok: false, message: "Your session could not be verified. Sign in again or retry when your connection is available." };
    const user = getSakerAccountUser(data.user);
    if (!user?.email) return { ok: false, message: "Sign in to your Saker account before verifying its email." };
    const live = await client.rpc("saker_account_access_allowed");
    if (live.error || live.data !== true) return { ok: false, message: "Your session is unavailable. Sign in again before requesting a verification email." };
    const status = await getEmailOwnershipStatus(client);
    if (status.verified) return { ok: true, message: "Your current email ownership is already verified." };
    const h = await headers();
    const origin = h.get("origin") || `https://${h.get("host") ?? ""}`;
    const sent = await client.auth.signInWithOtp({
      email: user.email,
      options: { shouldCreateUser: false, emailRedirectTo: signupCallbackUrl(origin, "/auth/verify-email"), captchaToken: readCaptchaToken(form) },
    });
    if (sent.error && isCaptchaError(sent.error)) return { ok: false, message: CAPTCHA_REQUIRED_MESSAGE };
    if (sent.error) return { ok: false, message: "The verification email could not be sent. Wait a minute, then try again." };
    return { ok: true, message: "A verification link was sent to your current account email. Open it and press Confirm email to finish. This page remains incomplete until that succeeds." };
  } catch {
    return { ok: false, message: "Email verification is temporarily unavailable. Please try again; verification is still incomplete." };
  }
}
