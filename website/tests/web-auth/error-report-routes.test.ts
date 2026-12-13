import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as cspReport } from "@/app/api/csp-report/route";
import { POST as diagnostics } from "@/app/api/diagnostics/route";
import { resetRateLimitMemory } from "@/lib/security/rate-limit";

const origin = "https://saker.fit";

function diagnosticsRequest(body: unknown, headers: Record<string, string> = {}) {
  return new Request(origin + "/api/diagnostics", {
    method: "POST",
    headers: { Origin: origin, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function cspRequest(body: unknown, type = "application/csp-report") {
  return new Request(origin + "/api/csp-report", {
    method: "POST",
    headers: { "Content-Type": type },
    body: JSON.stringify(body),
  });
}

describe("error report endpoints", () => {
  let logged: unknown[][];

  beforeEach(() => {
    resetRateLimitMemory();
    logged = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("logs a browser error as a class, a digest and a route shape, never free text", async () => {
    const response = await diagnostics(
      diagnosticsRequest({ kind: "boundary", name: "TypeError", digest: "987654321", path: "/activities/health/12345" }),
    );
    expect(response.status).toBe(204);
    expect(logged).toEqual([[
      "[saker-error]",
      { source: "client", kind: "boundary", name: "TypeError", digest: "987654321", route: "/activities/health/:id" },
    ]]);
  });

  it("drops a name that is not an error class", async () => {
    await diagnostics(diagnosticsRequest({ kind: "error", name: "user@example.com could not save", path: "/settings" }));
    expect(logged[0][1]).toMatchObject({ name: "Error", route: "/settings" });
    expect(JSON.stringify(logged)).not.toContain("example.com");
  });

  it("refuses cross-site posts, other content types, extra fields and oversized bodies", async () => {
    expect((await diagnostics(diagnosticsRequest({ kind: "error", path: "/" }, { Origin: "https://evil.example" }))).status).toBe(403);
    expect((await diagnostics(diagnosticsRequest({ kind: "error", path: "/" }, { "Content-Type": "text/plain" }))).status).toBe(415);
    expect((await diagnostics(diagnosticsRequest({ kind: "error", path: "/", message: "free text" }))).status).toBe(400);
    expect((await diagnostics(diagnosticsRequest({ kind: "error", path: "/" + "a".repeat(2000) }))).status).toBe(413);
    expect((await diagnostics(diagnosticsRequest("not json"))).status).toBe(400);
    expect(logged).toEqual([]);
  });

  it("stops one source from flooding the log", async () => {
    const send = () => diagnostics(diagnosticsRequest({ kind: "error", path: "/" }));
    for (let i = 0; i < 20; i++) expect((await send()).status).toBe(204);
    expect((await send()).status).toBe(429);
    expect(logged).toHaveLength(20);
  });

  it("logs a CSP violation in the older report format", async () => {
    const response = await cspReport(cspRequest({
      "csp-report": {
        "document-uri": "https://app.saker.fit/progression?tab=badges",
        "effective-directive": "style-src-attr",
        "blocked-uri": "inline",
        disposition: "enforce",
      },
    }));
    expect(response.status).toBe(204);
    expect(logged).toEqual([[
      "[saker-error]",
      { source: "csp", directive: "style-src-attr", blocked: "inline", route: "/progression", disposition: "enforce" },
    ]]);
  });

  it("logs Reporting API violations with the blocked origin only", async () => {
    const response = await cspReport(cspRequest([
      { type: "csp-violation", body: { documentURL: "https://saker.fit/", effectiveDirective: "connect-src", blockedURL: "https://store.saker.pro/email-subscribe/external?x=1", disposition: "enforce" } },
      { type: "deprecation", body: { id: "ignored" } },
    ], "application/reports+json"));
    expect(response.status).toBe(204);
    expect(logged).toHaveLength(1);
    expect(logged[0][1]).toEqual({ source: "csp", directive: "connect-src", blocked: "https://store.saker.pro", route: "/", disposition: "enforce" });
  });

  it("refuses CSP posts that are not reports", async () => {
    expect((await cspReport(cspRequest({ anything: true }, "application/json"))).status).toBe(415);
    expect((await cspReport(cspRequest({ unrelated: true }))).status).toBe(204);
    expect(logged).toEqual([]);
  });
});
