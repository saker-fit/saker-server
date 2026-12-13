import test from "node:test";
import assert from "node:assert/strict";
import {
  blockedSource,
  pathOfUrl,
  routePattern,
  safeDigest,
  safeDirective,
  safeErrorName,
} from "../../lib/security/error-report.ts";
import { CSP_REPORT_PATH, buildContentSecurityPolicy } from "../../lib/security/policy.mjs";

test("route shapes carry no ids, queries or odd characters", () => {
  assert.equal(routePattern("/activities/health/12345"), "/activities/health/:id");
  assert.equal(routePattern("/event/3f2b8c1e-4a5d-4e6f-8a9b-0c1d2e3f4a5b"), "/event/:id");
  assert.equal(routePattern("/connect-ai/review/abcdefghijklmnopqrstuvwxyz012345?connection=secret"), "/connect-ai/review/:id");
  assert.equal(routePattern("/activities/[source]/[id]"), "/activities/[source]/[id]");
  assert.equal(routePattern("/settings#friends"), "/settings");
  assert.equal(routePattern("/a b/<script>"), "/a_b/_script_");
  assert.equal(routePattern("/"), "/");
  assert.equal(routePattern("https://evil.example/x"), "unknown");
  assert.equal(routePattern(undefined), "unknown");
});

test("error names and digests are accepted only in a narrow shape", () => {
  assert.equal(safeErrorName("TypeError"), "TypeError");
  assert.equal(safeErrorName("ChunkLoadError"), "ChunkLoadError");
  assert.equal(safeErrorName("Error: user@example.com failed"), "Error");
  assert.equal(safeErrorName(42), "Error");
  assert.equal(safeDigest("1234567890"), "1234567890");
  assert.equal(safeDigest("has spaces and <tags>"), undefined);
  assert.equal(safeDigest("x".repeat(65)), undefined);
});

test("CSP reports are reduced to a directive, an origin and a route shape", () => {
  assert.equal(safeDirective("script-src-elem"), "script-src-elem");
  assert.equal(safeDirective("style-src 'self' 'nonce-abc'"), "style-src");
  assert.equal(safeDirective("<bad>"), "unknown");
  assert.equal(blockedSource("https://cdn.example.com/path/file.js?token=secret"), "https://cdn.example.com");
  assert.equal(blockedSource("inline"), "inline");
  assert.equal(blockedSource("eval"), "eval");
  assert.equal(blockedSource("data:text/html;base64,AAAA"), "data:");
  assert.equal(blockedSource(""), "unknown");
  assert.equal(pathOfUrl("https://app.saker.fit/activities/health/987?x=1"), "/activities/health/:id");
  assert.equal(pathOfUrl(null), "unknown");
});

test("every policy tells the browser where to report violations", () => {
  const supabaseUrl = "https://project.supabase.co";
  for (const allowStyleAttributes of [false, true]) {
    const policy = buildContentSecurityPolicy({ nonce: "abc", supabaseUrl, isProduction: true, allowStyleAttributes });
    assert.ok(policy.split("; ").includes("report-uri " + CSP_REPORT_PATH), policy);
  }
  assert.equal(CSP_REPORT_PATH, "/api/csp-report");
});
