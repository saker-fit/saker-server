import { createSupabaseServerClient } from "@/lib/supabase/server";

/** Require the current SID/account fence before sensitive Auth or image work. */
export async function hasLiveAccountAccess(): Promise<boolean> {
  try {
    const client = await createSupabaseServerClient();
    const { data, error } = await client.rpc("saker_account_access_allowed");
    return !error && data === true;
  } catch { return false; }
}
