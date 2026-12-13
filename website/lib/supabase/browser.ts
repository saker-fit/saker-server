"use client";

import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient, SupabaseClientOptions } from "@supabase/supabase-js";

import type { Database } from "./database.types.ts";
import { supabaseCookieOptions } from "./cookie-options.ts";
import { getSupabaseAnonKey, getSupabaseUrl } from "./env.ts";

let browserClient: SupabaseClient<Database> | undefined;

export function createSupabaseBrowserClient(
  options?: SupabaseClientOptions<any> & {
    isSingleton?: boolean;
  },
) {
  if (options) {
    return createBrowserClient<Database>(getSupabaseUrl(), getSupabaseAnonKey(), {
      cookieOptions: supabaseCookieOptions(),
      ...options,
    });
  }

  if (!browserClient) {
    browserClient = createBrowserClient<Database>(getSupabaseUrl(), getSupabaseAnonKey(), {
      cookieOptions: supabaseCookieOptions(),
    });
  }

  return browserClient;
}
