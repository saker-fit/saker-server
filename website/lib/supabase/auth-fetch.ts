import { selfHostedForwardedFor } from "../security/self-hosted-visitor.ts";
import { SELF_HOSTED } from "../self-hosted.mjs";
import { getSupabaseUrl } from "./env.ts";

type CookieChange = { value: string };

/**
 * On a self-hosted server SAKER_INTERNAL_ORIGIN is the gateway's address inside
 * the server. A request to the public address could leave the server and come
 * back, and the visitor's address would be lost on the way. Only requests to
 * Supabase move; cookie names and redirects keep the public address.
 */
export function internalAddress(url: string, selfHosted = SELF_HOSTED): string {
  const internal = selfHosted ? process.env.SAKER_INTERNAL_ORIGIN?.trim() : null;
  if (!internal) return url;
  try {
    const target = new URL(url);
    if (target.origin !== new URL(getSupabaseUrl()).origin) return url;
    return new URL(internal).origin + target.pathname + target.search;
  } catch {
    return url;
  }
}

/**
 * The fetch the server-side Supabase clients use.
 *
 * - On a self-hosted server it passes the visitor's address on, so the sign-in
 *   service counts its limits per visitor and not for the whole website.
 * - It notices when a session refresh was refused only for being too busy. The
 *   library then forgets the session; `dropsLimitedSession` lets the caller
 *   keep the cookies, and the next request simply tries again.
 */
export function createAuthFetch(requestHeaders: () => Promise<Headers> | Headers) {
  let refreshLimited = false;
  const authFetch: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    try {
      const forwardedFor = selfHostedForwardedFor(await requestHeaders());
      if (forwardedFor) headers.set("X-Forwarded-For", forwardedFor);
    } catch { /* Outside a request there is no visitor to name. */ }
    const url = input instanceof Request ? input.url : String(input);
    const address = internalAddress(url);
    // The Supabase clients pass text; anything else goes where it was going.
    const response = await fetch(input instanceof Request ? input : address, { ...init, headers });
    if (/\/token\?(.*&)?grant_type=refresh_token/.test(url)) refreshLimited = response.status === 429;
    return response;
  };
  return {
    fetch: authFetch,
    dropsLimitedSession: (changes: CookieChange[]) => refreshLimited && changes.every(({ value }) => !value),
  };
}
