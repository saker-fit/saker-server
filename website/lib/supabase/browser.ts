"use client";

import { createBrowserClient, parseCookieHeader } from "@supabase/ssr";
import { createClient, type SupabaseClient, type SupabaseClientOptions } from "@supabase/supabase-js";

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

/** A browser client that keeps nothing and leaves the signed-in session alone, to look at a link's account first. */
export function createSupabaseThrowawayClient(): SupabaseClient<Database> {
  return createClient<Database>(getSupabaseUrl(), getSupabaseAnonKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: "saker-throwaway" },
  });
}

const RECOVERY_STORAGE_KEY = "saker-password-recovery";
let recoveryCookies: { name: string; value: string }[] | undefined;

function readRecoveryCookies() {
  if (!recoveryCookies) {
    try {
      recoveryCookies = JSON.parse(window.sessionStorage.getItem(RECOVERY_STORAGE_KEY) ?? "[]");
    } catch { /* Storage may be disabled; this page still remembers it. */ }
  }
  return recoveryCookies ?? [];
}

function writeRecoveryCookies(next: { name: string; value: string }[]) {
  recoveryCookies = next;
  try {
    if (next.length) window.sessionStorage.setItem(RECOVERY_STORAGE_KEY, JSON.stringify(next));
    else window.sessionStorage.removeItem(RECOVERY_STORAGE_KEY);
  } catch { /* Storage may be disabled; this page still remembers it. */ }
}

/**
 * Holds the session of a password reset for this tab only, outside the cookies
 * that sign the website in, until the new password is saved.
 */
export function createSupabaseRecoveryClient() {
  return createBrowserClient<Database>(getSupabaseUrl(), getSupabaseAnonKey(), {
    isSingleton: false,
    cookieOptions: { ...supabaseCookieOptions(), name: RECOVERY_STORAGE_KEY },
    cookies: {
      getAll() {
        // The browser that asked for a `code` link holds its verifier in a cookie.
        const verifier = parseCookieHeader(document.cookie).flatMap(({ name, value }) => {
          const part = /^sb-.+-auth-token(-code-verifier(?:\.\d+)?)$/.exec(name)?.[1];
          return part ? [{ name: RECOVERY_STORAGE_KEY + part, value: value ?? "" }] : [];
        });
        return [...readRecoveryCookies(), ...verifier];
      },
      setAll(changes) {
        const changed = new Set(changes.map(({ name }) => name));
        writeRecoveryCookies([
          ...readRecoveryCookies().filter(({ name }) => !changed.has(name)),
          ...changes.flatMap(({ name, value }) => (value ? [{ name, value }] : [])),
        ]);
      },
    },
  });
}

/** Forgets the reset's session here without ending it on the server. */
export function forgetRecoverySession() {
  writeRecoveryCookies([]);
}
