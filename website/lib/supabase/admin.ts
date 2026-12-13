import "server-only";

import { createClient } from "@supabase/supabase-js";
import type { Database } from "./database.types.ts";
import { getSupabaseServiceRoleKey, getSupabaseUrl } from "./env.ts";

export function createSupabaseAdminClient() {
  return createClient<Database>(getSupabaseUrl(), getSupabaseServiceRoleKey(), {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}
