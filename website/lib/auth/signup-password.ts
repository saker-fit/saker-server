import "server-only";

import type { SupabaseClient, User } from "@supabase/supabase-js";

import { authErrorFields } from "@/lib/auth/auth-messages";

const ATTEMPTS = 3;
const FIRST_CONFIRMATION_MS = 10 * 60_000;

/**
 * Makes `password` the password of the account whose email was just confirmed.
 *
 * Supabase Auth keeps the first password when an address signs up again before
 * it is confirmed, so the stored one may not be the one this person typed.
 * Until this returns true the session must not reach the browser. The server
 * also ends the account's other sessions when the password changes.
 */
export async function saveSignupPassword(client: Pick<SupabaseClient, "auth">, password: string): Promise<boolean> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
    try {
      const { error } = await client.auth.updateUser({ password });
      if (!error) return true;
      const { code, status = 0 } = authErrorFields(error);
      // It already is the password, for nearly everyone; also after a lost reply.
      if (code === "same_password") return true;
      if (status >= 400 && status < 500) return false;
    } catch {
      /* The connection failed: try again. */
    }
  }
  return false;
}

/** Whether an emailed link has only now confirmed this account's address. */
export function isFirstConfirmation(user: User | null | undefined, now = Date.now()): boolean {
  const at = Date.parse(user?.email_confirmed_at ?? "");
  return Number.isFinite(at) && Math.abs(now - at) < FIRST_CONFIRMATION_MS;
}
