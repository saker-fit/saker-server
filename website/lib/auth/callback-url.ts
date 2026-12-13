import { getAppUrl, getSiteUrl } from "../site-url";
import { normalizeInternalRedirectPath } from "./redirect";

/** Restrict mail redirects to first-party origins without widening cookie scope. */
export function authRedirectOrigin(rawOrigin?: string | null): string {
  const fallback = new URL(getAppUrl()).origin;
  try {
    const candidate = new URL(rawOrigin || fallback);
    const allowed = new Set([new URL(getSiteUrl()).origin, fallback]);
    if (allowed.has(candidate.origin)) return candidate.origin;
    if (process.env.NODE_ENV !== "production" &&
        ["localhost", "127.0.0.1", "app.saker.fit", "builder.saker.fit"].includes(candidate.hostname) &&
        ["http:", "https:"].includes(candidate.protocol)) return candidate.origin;
  } catch { /* Use the pinned first-party fallback. */ }
  return fallback;
}

export function signupCallbackUrl(rawOrigin: string | null, next: string): string {
  const target = new URL("/auth/confirm", authRedirectOrigin(rawOrigin));
  target.searchParams.set("next", normalizeInternalRedirectPath(next, "/dashboard"));
  return target.href;
}
