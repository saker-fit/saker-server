import type { SupabaseClient, User } from "@supabase/supabase-js";

const JUST_NOW_MS = 10 * 60_000;

/**
 * A reset code or link also confirms an address that never was. The password
 * stored until then may belong to whoever signed up with the address first, so
 * a random one takes its place at once: the person may leave before choosing
 * theirs. Best effort: saving the new password does it too.
 */
export async function retireFirstPassword(client: Pick<SupabaseClient, "auth">, user: User | null | undefined): Promise<void> {
  // Both times come from the server, so this device's clock does not matter.
  const confirmed = Date.parse(user?.email_confirmed_at ?? "");
  const signedIn = Date.parse(user?.last_sign_in_at ?? "");
  if (!(Math.abs(signedIn - confirmed) < JUST_NOW_MS)) return;
  try {
    const random = crypto.getRandomValues(new Uint8Array(24));
    const password = `aA1!${Array.from(random, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    await client.auth.updateUser({ password });
  } catch { /* Saving the new password still ends the old one. */ }
}
