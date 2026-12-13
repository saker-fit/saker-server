import "server-only";

import { isCaptchaError } from "@/lib/auth/turnstile";
import { createSupabaseStatelessClient } from "@/lib/supabase/stateless";

export type PasswordCheck = "ok" | "wrong" | "captcha" | "unavailable";

/**
 * Checks the current password for this exact account without touching the
 * browser's session cookie. The check signs in on a throwaway client that keeps
 * nothing, then revokes that one extra session (scope "local", so the person's
 * other sessions stay signed in). Use it where replacing the cookie session
 * would drop an earned second factor (aal2), for example on /ops/mfa.
 */
export async function checkPasswordWithoutSession(input: {
  userId: string;
  email: string | null | undefined;
  password: unknown;
  captchaToken?: string;
}): Promise<PasswordCheck> {
  const { userId, email, password, captchaToken } = input;
  if (!email || typeof password !== "string" || !password || password.length > 256) return "wrong";
  try {
    const client = createSupabaseStatelessClient();
    const { data, error } = await client.auth.signInWithPassword({ email, password, options: { captchaToken } });
    if (error && isCaptchaError(error)) return "captcha";
    if (error) {
      const status = (error as { status?: number }).status;
      return typeof status === "number" && (status === 429 || status >= 500) ? "unavailable" : "wrong";
    }
    const matches = data.user?.id === userId;
    if (data.session) {
      try {
        await client.auth.signOut({ scope: "local" });
      } catch {
        // The throwaway session expires on its own; never fail the check on cleanup.
      }
    }
    return matches ? "ok" : "wrong";
  } catch {
    return "unavailable";
  }
}
