/**
 * Structured error events for the server log. Like lib/security/diagnostics,
 * an event carries no exception text, no query string, no account data and no
 * record ids: only an error class, a route shape and Next's error digest,
 * which is enough to count failures and find the matching server stack.
 */
const NAME = /^[A-Za-z][A-Za-z0-9]{0,39}$/;
const DIGEST = /^[A-Za-z0-9_-]{1,64}$/;
const ID_SEGMENT = /^(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[A-Za-z0-9_-]{20,})$/i;
const DIRECTIVE = /^[a-z][a-z-]{0,39}$/;

/** A path with ids replaced, so "/activities/health/123" and ".../456" count as one route. */
export function routePattern(pathname: unknown): string {
  if (typeof pathname !== "string" || !pathname.startsWith("/")) return "unknown";
  const path = pathname.split(/[?#]/)[0].slice(0, 200);
  return (
    path
      .split("/")
      .map((segment) => (ID_SEGMENT.test(segment) ? ":id" : segment.replace(/[^A-Za-z0-9._()[\]-]/g, "_").slice(0, 40)))
      .join("/") || "/"
  );
}

export function safeErrorName(value: unknown): string {
  return typeof value === "string" && NAME.test(value) ? value : "Error";
}

export function safeDigest(value: unknown): string | undefined {
  return typeof value === "string" && DIGEST.test(value) ? value : undefined;
}

export function safeDirective(value: unknown): string {
  const first = typeof value === "string" ? value.trim().split(/\s+/)[0] : "";
  return DIRECTIVE.test(first) ? first : "unknown";
}

/** What a CSP report says was blocked: an origin, or a keyword such as "inline" or "eval". */
export function blockedSource(value: unknown): string {
  if (typeof value !== "string" || !value) return "unknown";
  if (/^[a-z-]{1,20}$/.test(value)) return value;
  try {
    const url = new URL(value);
    return ["https:", "http:", "wss:", "ws:"].includes(url.protocol) ? url.origin.slice(0, 120) : url.protocol;
  } catch {
    return "unknown";
  }
}

/** The route shape of a document URL from a report. */
export function pathOfUrl(value: unknown): string {
  if (typeof value !== "string") return "unknown";
  try {
    return routePattern(new URL(value).pathname);
  } catch {
    return routePattern(value);
  }
}

export type ErrorEvent = Record<string, string | undefined>;

export function logErrorEvent(event: ErrorEvent): void {
  try {
    console.error("[saker-error]", event);
  } catch {
    /* Logging never changes the request. */
  }
}
