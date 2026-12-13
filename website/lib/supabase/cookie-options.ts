import type { CookieOptionsWithName } from "@supabase/ssr";

/**
 * Attributes for the Supabase session cookie (`sb-<project>-auth-token`).
 *
 * The library default (0.7.0) is `path=/`, `SameSite=Lax`, not HttpOnly, a
 * 400-day max-age and no `Secure`. We keep the path, SameSite and lifetime,
 * and add `Secure` whenever the site is served over HTTPS so the session is
 * never sent over plain HTTP.
 *
 * The cookie stays readable by page script on purpose: the browser client
 * (`lib/supabase/browser.ts`) reads it for the Saker Pro assistant's call to
 * api.saker.fit, the Connect AI pages' sign-in listener and the password
 * reset view. Making it HttpOnly needs those calls moved behind route
 * handlers first.
 */
export function supabaseCookieOptions(): CookieOptionsWithName {
  return { path: "/", sameSite: "lax", secure: servedOverHttps() };
}

function servedOverHttps() {
  if (typeof window !== "undefined") return window.location.protocol === "https:";
  // Every Vercel deployment (production and preview) is HTTPS only; local
  // `next dev` / `next start` over http://localhost must still keep a session.
  // A self-hosted server is HTTPS unless it is a local trial over plain http.
  if (process.env.NEXT_PUBLIC_SAKER_SELF_HOSTED?.trim() === "true") {
    return process.env.NEXT_PUBLIC_SITE_URL?.trim().startsWith("https:") === true;
  }
  return process.env.VERCEL === "1";
}
