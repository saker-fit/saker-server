const statePattern = /^[A-Za-z0-9_-]{43}$/;

/** Each independent tab/client flow gets its own host-only, one-use cookie. */
export function linkCookieName(state: string): string | null {
  return statePattern.test(state) ? "__Host-saker-ai-link-" + state : null;
}
