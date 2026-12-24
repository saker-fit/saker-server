import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

import { selfHostedRouteFor } from "../../lib/self-hosted.mjs";
import { contactHref, parseServerNotice } from "../../lib/self-hosted/notice.ts";

test("Saker Cloud never applies the self-hosted route rules", () => {
  assert.equal(selfHostedRouteFor("/ops", false), null);
  assert.equal(selfHostedRouteFor("/pro", false), null);
});

test("a self-hosted server sends marketing pages home and policies to its own notice", () => {
  for (const path of ["/start", "/blog", "/blog/some-post", "/pro", "/pro/", "/calculators/plates", "/help", "/help/log-food", "/changelog", "/self-host"]) {
    assert.deepEqual(selfHostedRouteFor(path, true), { kind: "redirect", to: "/" }, path);
  }
  for (const path of ["/privacy-policy", "/terms-of-service", "/refund-policy", "/support", "/account-deletion"]) {
    assert.deepEqual(selfHostedRouteFor(path, true), { kind: "redirect", to: "/about-server" }, path);
  }
});

test("a self-hosted server leaves out features only Saker Cloud can run", () => {
  for (const path of ["/ops/medals", "/ops/races/1", "/ops/health", "/ops/flagged-foods", "/ops/submitted-foods", "/ops/challenges", "/ops/design", "/ops/arena/events", "/api/ops/events/1", "/arena", "/mcp", "/oauth/authorize", "/connect-ai", "/connect-ai/review/x", "/api/connect-ai"]) {
    assert.deepEqual(selfHostedRouteFor(path, true), { kind: "missing" }, path);
  }
});

test("a self-hosted server keeps the operator's admin pages and opens them on reports", () => {
  assert.deepEqual(selfHostedRouteFor("/ops", true), { kind: "redirect", to: "/ops/reports" });
  assert.deepEqual(selfHostedRouteFor("/ops/", true), { kind: "redirect", to: "/ops/reports" });
  for (const path of ["/ops/reports", "/ops/reports/abc", "/ops/word-filter", "/ops/accounts", "/ops/accounts/x", "/ops/servers", "/ops/audit", "/ops/mfa", "/ops/forbidden"]) {
    assert.equal(selfHostedRouteFor(path, true), null, path);
  }
});

test("a self-hosted server keeps the product, sign-in, importers and app download", () => {
  for (const path of ["/", "/dashboard", "/builder", "/settings", "/assistant", "/login", "/auth/confirm", "/onboarding", "/delete-account", "/migrate/hevy", "/get-app", "/download/android", "/about-server", "/api/assistant/tools", "/operations", "/project"]) {
    assert.equal(selfHostedRouteFor(path, true), null, path);
  }
});

function policyWith(env: Record<string, string>) {
  const script = `
    const p = await import("./lib/security/policy.mjs");
    const csp = p.buildContentSecurityPolicy({ nonce: "n", supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL, isProduction: true });
    const hsts = p.buildStaticSecurityHeaders({ isProduction: true }).find((h) => h.key === "Strict-Transport-Security")?.value ?? null;
    console.log(JSON.stringify({ api: p.SAKER_API_ORIGIN, appHost: p.isAppHost("fit.example.com"), upgrade: csp.includes("upgrade-insecure-requests"), hsts }));
  `;
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv,
    encoding: "utf8",
  });
  return JSON.parse(output) as { api: string; appHost: boolean; upgrade: boolean; hsts: string | null };
}

test("Saker Cloud keeps its API origin, HSTS preload and app host", () => {
  assert.deepEqual(policyWith({}), {
    api: "https://api.saker.fit",
    appHost: false,
    upgrade: true,
    hsts: "max-age=63072000; includeSubDomains; preload",
  });
});

test("a self-hosted site uses its own API, is all product, and never pins the operator's subdomains", () => {
  assert.deepEqual(
    policyWith({
      NEXT_PUBLIC_SAKER_SELF_HOSTED: "true",
      NEXT_PUBLIC_SITE_URL: "https://fit.example.com",
      NEXT_PUBLIC_SAKER_API_ORIGIN: "https://fit.example.com",
    }),
    { api: "https://fit.example.com", appHost: true, upgrade: true, hsts: "max-age=31536000" },
  );
  // A local trial over plain http must not be upgraded to https.
  assert.deepEqual(
    policyWith({
      NEXT_PUBLIC_SAKER_SELF_HOSTED: "true",
      NEXT_PUBLIC_SITE_URL: "http://127.0.0.1:8000",
      NEXT_PUBLIC_SAKER_API_ORIGIN: "http://127.0.0.1:8000",
    }),
    { api: "http://127.0.0.1:8000", appHost: true, upgrade: false, hsts: null },
  );
});

test("the operator's notice is read from the discovery document", () => {
  const notice = parseServerNotice({
    account_setup: { operator_name: " The Smiths ", privacy_notice: "Family only.", support_contact: "admin@example.com" },
  });
  assert.deepEqual(notice, { operatorName: "The Smiths", privacyNotice: "Family only.", supportContact: "admin@example.com" });
  assert.equal(parseServerNotice({ account_setup: { operator_name: "x" } }), null);
  assert.equal(parseServerNotice(null), null);
  assert.equal(contactHref("admin@example.com"), "mailto:admin@example.com");
  assert.equal(contactHref("https://example.com/help"), "https://example.com/help");
  assert.equal(contactHref("javascript:alert(1)"), null);
  assert.equal(contactHref("http://example.com"), null);
  assert.equal(contactHref("Ask Sam"), null);
});

test("the self-hosted assistant reaches the server's own API and limits each account per minute", async () => {
  const { countInMemory, selfHostedAssistantRuntime } = await import("../../lib/assistant/runtime.ts");
  assert.equal(selfHostedAssistantRuntime({}), null);
  const runtime = selfHostedAssistantRuntime({
    SAKER_API_ORIGIN: "https://fit.example.com",
    SAKER_API_BASE_URI: "https://fit.example.com/api/v1",
    SAKER_API_INSTANCE_ID: "f64400ef-fe2a-4dbd-bb2a-46f05d417b73",
    SAKER_PRIMARY_AUTH_ISSUER: "https://fit.example.com/auth/v1",
  });
  assert.equal(runtime?.api.origin, "https://fit.example.com");
  assert.equal(runtime?.api.expectedApiBaseUri, "https://fit.example.com/api/v1");
  const results = Array.from({ length: 61 }, () => countInMemory("assistant:a", 1_000));
  assert.equal(results.filter(Boolean).length, 60);
  assert.equal(countInMemory("assistant:a", 61_000), true);
});

test("behind a self-hosted server's gateway, the request origin is the server's public address", () => {
  const script = `
    const { requestOrigin } = await import("./lib/security/request-origin.ts");
    console.log(requestOrigin(new Request("http://localhost:3100/api/x")));
  `;
  const run = (env: Record<string, string>) =>
    execFileSync(process.execPath, ["--experimental-transform-types", "--input-type=module", "-e", script], {
      env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv,
      encoding: "utf8",
    }).trim();
  assert.equal(run({}), "http://localhost:3100");
  assert.equal(
    run({ NEXT_PUBLIC_SAKER_SELF_HOSTED: "true", NEXT_PUBLIC_SITE_URL: "https://fit.example.com" }),
    "https://fit.example.com",
  );
});
