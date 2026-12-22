import "server-only";

import { rpcNotInSnapshot } from "@/lib/supabase/typed";

import { createGuardedAdminClient } from "./client";

/**
 * Whether the admin database update (app migration 20261221110000) is on this
 * database. It asks `admin_medal_action` with no medal: the function refuses
 * that before touching anything, while a missing function answers PGRST202.
 * Used before a switch runs, so a missing function never leaves an uncertain
 * entry in the audit log.
 */
export async function adminConsoleRpcsInstalled(): Promise<boolean> {
  const { error } = await rpcNotInSnapshot(await createGuardedAdminClient(), "admin_medal_action", { p_medal_key: null, p_action: null });
  return !(error && (error.code === "PGRST202" || error.code === "42883"));
}

export const NEEDS_CONSOLE_UPDATE = "This needs the admin database update first (app migration 20261221110000_admin_console). Nothing changed.";
