/**
 * Report a browser error to /api/diagnostics on this origin. Only the error's
 * class name, Next's digest and the current path are sent; never its message
 * or stack, which can contain what the person typed.
 */
const MAX_REPORTS_PER_PAGE = 5;
let sent = 0;

export type ClientErrorKind = "error" | "unhandledrejection" | "boundary";

export function reportClientError(kind: ClientErrorKind, error: unknown): void {
  try {
    if (sent >= MAX_REPORTS_PER_PAGE) return;
    sent += 1;
    const value = error as { name?: unknown; digest?: unknown } | null;
    const body = JSON.stringify({
      kind,
      name: typeof value?.name === "string" ? value.name.slice(0, 60) : "Error",
      digest: typeof value?.digest === "string" ? value.digest.slice(0, 80) : undefined,
      path: window.location.pathname.slice(0, 300),
    });
    void fetch("/api/diagnostics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: true,
      credentials: "same-origin",
    }).catch(() => undefined);
  } catch {
    /* Reporting an error must never cause another. */
  }
}
