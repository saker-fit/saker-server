import "server-only";

import type { User } from "@supabase/supabase-js";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSakerAccountUser } from "@/lib/auth/saker-account";

export type EmailOwnershipStatus = { verified: boolean; enforcement_required: boolean };
type StatusClient = { rpc(name: string): PromiseLike<{ data: unknown; error: unknown }> };

export async function getEmailOwnershipStatus(client: StatusClient): Promise<EmailOwnershipStatus> {
  const { data, error } = await client.rpc("saker_email_ownership_status");
  const status = data as Partial<EmailOwnershipStatus> | null;
  if (error || typeof status?.verified !== "boolean" || typeof status.enforcement_required !== "boolean") {
    throw new Error("Email verification status is temporarily unavailable.");
  }
  return { verified: status.verified, enforcement_required: status.enforcement_required };
}

/** Call exclusively with the provider result of a successful email token/code redemption. */
export async function recordVerifiedEmailOwnership(providerUser: User | null | undefined): Promise<boolean> {
  const user = getSakerAccountUser(providerUser);
  if (!user?.email || user.email.length > 254) return false;
  // No submitted owner/email, metadata flag, or old email_confirmed_at is authority.
  try {
    const admin = createSupabaseAdminClient();
    const { data, error } = await admin.rpc("saker_record_email_ownership", { p_user: user.id, p_email: user.email });
    return !error && data === true;
  } catch { return false; }
}
