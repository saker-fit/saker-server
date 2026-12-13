import { createClient } from "@supabase/supabase-js";

import type { Database } from "./database.types.ts";
import { getSupabaseAnonKey, getSupabaseUrl } from "./env.ts";

/**
 * An anon-key client that keeps no session and never touches cookies. Used to
 * check a password or redeem an emailed token without replacing the browser's
 * current session, so the result can be inspected before it is adopted.
 */
export function createSupabaseStatelessClient() {
  return createClient<Database>(getSupabaseUrl(), getSupabaseAnonKey(), {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
}
