import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  AI_PROVIDER_ORIGINS,
  SAKER_API_ORIGIN,
  DEFAULT_ARENA_ORIGIN,
  buildArenaContentSecurityPolicy,
  buildContentSecurityPolicy,
  buildStaticSecurityHeaders,
  getUrlOrigin,
  isArenaPath,
  isAppHost,
  isBuilderHost,
  isBuilderPath,
  shouldServeAppDashboard,
  shouldApplyDocumentCsp,
} from "../../lib/security/policy.mjs";

function parseDirectives(policy: string): Map<string, string[]> {
  return new Map(
    policy.split(";").map((directive) => {
      const [name, ...sources] = directive.trim().split(/\s+/);
      return [name ?? "", sources];
    }),
  );
}

function directiveSources(policy: string, directiveName: string): string[] {
  const sources = parseDirectives(policy).get(directiveName);

  assert.ok(sources, `${directiveName} directive missing`);
  return sources;
}

test("static security headers include scanner-required policies", () => {
  const headers = buildStaticSecurityHeaders({ isProduction: false });
  const values = new Map(headers.map((header) => [header.key, header.value]));

  assert.equal(
    values.get("Permissions-Policy"),
    "camera=(), microphone=(), geolocation=(), bluetooth=()",
  );
  assert.equal(values.get("Referrer-Policy"), "strict-origin-when-cross-origin");
  assert.equal(values.get("X-Content-Type-Options"), "nosniff");
  assert.equal(values.get("X-Frame-Options"), "DENY");
  assert.equal(values.has("Cross-Origin-Opener-Policy"), false);
  assert.equal(values.has("Strict-Transport-Security"), false);
});

test("arena static security headers allow Bluetooth only for that route family", () => {
  const headers = buildStaticSecurityHeaders({
    isProduction: false,
    allowBluetooth: true,
  });
  const values = new Map(headers.map((header) => [header.key, header.value]));

  assert.equal(
    values.get("Permissions-Policy"),
    "camera=(), microphone=(), geolocation=(), bluetooth=(self)",
  );
});

test("production static security headers add HSTS", () => {
  const headers = buildStaticSecurityHeaders({ isProduction: true });
  const values = new Map(headers.map((header) => [header.key, header.value]));

  assert.equal(
    values.get("Strict-Transport-Security"),
    "max-age=63072000; includeSubDomains; preload",
  );
});

test("document CSP applies only to HTML-style requests", () => {
  assert.equal(
    shouldApplyDocumentCsp({
      method: "GET",
      accept: "text/html,application/xhtml+xml",
      secFetchDest: "document",
      pathname: "/login",
    }),
    true,
  );
  assert.equal(
    shouldApplyDocumentCsp({
      method: "GET",
      accept: "application/json",
      secFetchDest: "empty",
      pathname: "/api/ops/events/123/generate-badge",
    }),
    false,
  );
  assert.equal(
    shouldApplyDocumentCsp({
      method: "GET",
      accept: "application/json",
      secFetchDest: "document",
      pathname: "/.well-known/assetlinks.json",
    }),
    false,
  );
});

test("arena path detection is limited to arena route family", () => {
  assert.equal(isArenaPath("/arena"), true);
  assert.equal(isArenaPath("/arena/assets/index.js"), true);
  assert.equal(isArenaPath("/arena-sw.js"), false);
  assert.equal(isArenaPath("/builder"), false);
});

test("builder path detection is limited to builder route family", () => {
  assert.equal(isBuilderPath("/builder"), true);
  assert.equal(isBuilderPath("/builder/session"), true);
  assert.equal(isBuilderPath("/builder-assets"), false);
  assert.equal(isBuilderPath("/arena"), false);
});

test("builder host detection tolerates port suffixes", () => {
  assert.equal(isBuilderHost("builder.saker.fit"), true);
  assert.equal(isBuilderHost("builder.saker.fit:443"), true);
  assert.equal(isBuilderHost("app.saker.fit"), false);
  assert.equal(isBuilderHost(null), false);
});

test("app host detection tolerates port suffixes", () => {
  assert.equal(isAppHost("app.saker.fit"), true);
  assert.equal(isAppHost("app.saker.fit:443"), true);
  assert.equal(isAppHost("saker.fit"), false);
  assert.equal(isAppHost(null), false);
});

test("only app root requests are internally served by the dashboard", () => {
  assert.equal(shouldServeAppDashboard({ host: "app.saker.fit", pathname: "/" }), true);
  assert.equal(shouldServeAppDashboard({ host: "app.saker.fit", pathname: "/builder" }), false);
  assert.equal(shouldServeAppDashboard({ host: "app.saker.fit", pathname: "/arena" }), false);
  assert.equal(shouldServeAppDashboard({ host: "saker.fit", pathname: "/" }), false);
});

test("production CSP includes nonce, Supabase origins, and upgrade-insecure-requests", () => {
  const policy = buildContentSecurityPolicy({
    nonce: "nonce-value",
    supabaseUrl: "https://example.supabase.co",
    isProduction: true,
  });
  const directives = parseDirectives(policy);

  assert.match(policy, /script-src 'nonce-nonce-value' 'strict-dynamic'/);
  assert.doesNotMatch(policy, /script-src[^;]*'self'/);
  assert.match(policy, /style-src 'self' 'nonce-nonce-value'/);
  assert.match(policy, /style-src-attr 'unsafe-hashes' 'sha256-aqNNdDLnnrDOnTNdkJpYlAxKVJtLt9CtFLklmInuUAE='/);
  assert.match(policy, /img-src 'self' data: blob: https:\/\/example\.supabase\.co/);
  assert.match(policy, /connect-src 'self' https:\/\/example\.supabase\.co wss:\/\/example\.supabase\.co/);
  assert.deepEqual(directives.get("connect-src"), [
    "'self'",
    "https://example.supabase.co",
    "wss://example.supabase.co",
    "https://api.openai.com",
    "https://api.anthropic.com",
    "https://generativelanguage.googleapis.com",
    "https://api.saker.fit",
  ]);
  assert.equal(directives.get("connect-src")?.includes("blob:"), false);
  assert.match(policy, /upgrade-insecure-requests/);
  assert.doesNotMatch(policy, /unsafe-eval/);
});

test("document CSP admits exactly the three bring-your-own-key model provider APIs", () => {
  assert.deepEqual([...AI_PROVIDER_ORIGINS], [
    "https://api.openai.com",
    "https://api.anthropic.com",
    "https://generativelanguage.googleapis.com",
  ]);
  const document = buildContentSecurityPolicy({
    nonce: "nonce-value",
    supabaseUrl: "https://example.supabase.co",
    isProduction: true,
  });
  const before = (policy: string) =>
    [...parseDirectives(policy)].filter(([name]) => name !== "connect-src");
  // Only connect-src gains the providers; scripts, frames, images and forms do not.
  for (const [name, sources] of before(document)) {
    for (const origin of AI_PROVIDER_ORIGINS) {
      assert.equal(sources.includes(origin), false, `${name} must not admit ${origin}`);
    }
  }
  for (const origin of AI_PROVIDER_ORIGINS) {
    assert.equal(directiveSources(document, "connect-src").includes(origin), true);
    assert.equal(
      directiveSources(
        buildArenaContentSecurityPolicy({ supabaseUrl: "https://example.supabase.co", isProduction: true }),
        "connect-src",
      ).includes(origin),
      false,
    );
  }
});

test("document CSP admits only the Turnstile origin for the auth CAPTCHA", () => {
  const policy = buildContentSecurityPolicy({
    nonce: "nonce-value",
    supabaseUrl: "https://example.supabase.co",
    isProduction: true,
  });

  assert.deepEqual(directiveSources(policy, "frame-src"), ["https://challenges.cloudflare.com"]);
  assert.ok(directiveSources(policy, "script-src").includes("https://challenges.cloudflare.com"));
  assert.equal(directiveSources(policy, "frame-ancestors").join(" "), "'none'");
});

test("builder CSP allows style attributes without allowing JavaScript eval", () => {
  const policy = buildContentSecurityPolicy({
    nonce: "nonce-value",
    supabaseUrl: "https://example.supabase.co",
    isProduction: true,
    allowStyleAttributes: true,
  });

  assert.match(policy, /style-src 'self' 'nonce-nonce-value'/);
  assert.match(policy, /style-src-attr 'unsafe-inline'/);
  assert.doesNotMatch(policy, /unsafe-eval/);
});

test("builder style-attribute exception remains scoped away from normal and Arena CSPs", () => {
  const normalPolicy = buildContentSecurityPolicy({
    nonce: "normal-nonce",
    supabaseUrl: "https://example.supabase.co",
    isProduction: true,
  });
  const builderPolicy = buildContentSecurityPolicy({
    nonce: "builder-nonce",
    supabaseUrl: "https://example.supabase.co",
    isProduction: true,
    allowStyleAttributes: true,
  });
  const arenaPolicy = buildArenaContentSecurityPolicy({
    supabaseUrl: "https://example.supabase.co",
    isProduction: true,
    arenaOrigin: DEFAULT_ARENA_ORIGIN,
  });

  assert.deepEqual(parseDirectives(normalPolicy).get("style-src-attr"), ["'unsafe-hashes'", "'sha256-aqNNdDLnnrDOnTNdkJpYlAxKVJtLt9CtFLklmInuUAE='"]);
  assert.deepEqual(parseDirectives(builderPolicy).get("style-src-attr"), [
    "'unsafe-inline'",
  ]);
  assert.equal(parseDirectives(arenaPolicy).has("style-src-attr"), false);
});

test("arena CSP allows Vite assets and blob GLTF fetches without weakening the default nonce policy", () => {
  const policy = buildArenaContentSecurityPolicy({
    supabaseUrl: "https://example.supabase.co",
    isProduction: true,
    arenaOrigin: "https://saker-connect.vercel.app/arena",
    arenaRealtimeOrigin: "wss://arena-realtime.saker.fit/socket",
  });
  const directives = parseDirectives(policy);
  const connectSrc = directiveSources(policy, "connect-src");

  assert.match(policy, /script-src 'self'/);
  assert.doesNotMatch(policy, /nonce-/);
  assert.doesNotMatch(policy, /strict-dynamic/);
  assert.match(policy, /style-src 'self' 'unsafe-inline'/);
  assert.match(policy, /img-src 'self' data: blob:/);
  assert.match(policy, /font-src 'self' data:/);
  assert.deepEqual(connectSrc, [
    "'self'",
    "blob:",
    "https://example.supabase.co",
    "wss://example.supabase.co",
    "https://saker-connect.vercel.app",
    "wss://arena-realtime.saker.fit",
  ]);
  assert.match(policy, /worker-src 'self' blob:/);
  assert.deepEqual(directives.get("worker-src"), ["'self'", "blob:"]);
  assert.match(policy, /manifest-src 'self'/);
  assert.match(policy, /media-src 'self' blob:/);
  assert.match(policy, /object-src 'none'/);
  assert.match(policy, /base-uri 'self'/);
  assert.match(policy, /form-action 'self'/);
  assert.match(policy, /frame-ancestors 'none'/);
  assert.match(policy, /upgrade-insecure-requests/);
});

test("arena CSP omits arena-realtime origin unless configured", () => {
  const policy = buildArenaContentSecurityPolicy({
    supabaseUrl: "https://example.supabase.co",
    isProduction: true,
    arenaOrigin: DEFAULT_ARENA_ORIGIN,
  });
  const connectSrc = directiveSources(policy, "connect-src");

  assert.equal(connectSrc.includes("wss://arena-realtime.saker.fit"), false);
});

test("connect-src policies do not allow wildcards", () => {
  const policies = [
    buildContentSecurityPolicy({
      nonce: "nonce-value",
      supabaseUrl: "https://example.supabase.co",
      isProduction: true,
    }),
    buildContentSecurityPolicy({
      nonce: "builder-nonce",
      supabaseUrl: "https://example.supabase.co",
      isProduction: true,
      allowStyleAttributes: true,
    }),
    buildArenaContentSecurityPolicy({
      supabaseUrl: "https://example.supabase.co",
      isProduction: true,
      arenaOrigin: DEFAULT_ARENA_ORIGIN,
      arenaRealtimeOrigin: "wss://arena-realtime.saker.fit/socket",
    }),
  ];

  policies.forEach((policy) => {
    assert.equal(
      directiveSources(policy, "connect-src").some((source) => source.includes("*")),
      false,
    );
  });
});

test("development CSP adds only the extra allowances needed for local execution", () => {
  const policy = buildContentSecurityPolicy({
    nonce: "dev-nonce",
    supabaseUrl: "https://example.supabase.co",
    isProduction: false,
  });

  assert.match(policy, /script-src 'nonce-dev-nonce' 'strict-dynamic' 'unsafe-eval'/);
  assert.match(policy, /connect-src 'self' https:\/\/example\.supabase\.co wss:\/\/example\.supabase\.co https:\/\/api\.openai\.com https:\/\/api\.anthropic\.com https:\/\/generativelanguage\.googleapis\.com https:\/\/api\.saker\.fit ws:/);
  assert.doesNotMatch(policy, /upgrade-insecure-requests/);
});

test("URL origin parsing strips paths and rejects invalid origins", () => {
  assert.equal(
    getUrlOrigin("https://saker-connect.vercel.app/arena/assets/index.js"),
    "https://saker-connect.vercel.app",
  );
  assert.equal(
    getUrlOrigin("wss://arena-realtime.saker.fit/socket"),
    "wss://arena-realtime.saker.fit",
  );
  assert.equal(getUrlOrigin("not an origin"), null);
});

test("security header sources do not expose service-role key names publicly", () => {
  const policySources = ["proxy.ts", "next.config.mjs", "lib/security/policy.mjs"];

  for (const file of policySources) {
    const source = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(source, /NEXT_PUBLIC_[A-Z0-9_]*SERVICE_ROLE/i);
  }
});

test("the Saker API is allowed for Saker Pro's built-in AI on app documents only", () => {
  assert.equal(SAKER_API_ORIGIN, "https://api.saker.fit");
  const plain = buildContentSecurityPolicy({ nonce: "n", supabaseUrl: "https://example.supabase.co", isProduction: true });
  assert.equal(directiveSources(plain, "connect-src").includes(SAKER_API_ORIGIN), true);
  for (const [name, sources] of parseDirectives(plain)) {
    if (name !== "connect-src") assert.equal(sources.includes(SAKER_API_ORIGIN), false, `${name} must not admit the Saker API`);
  }
  assert.equal(
    directiveSources(
      buildArenaContentSecurityPolicy({ supabaseUrl: "https://example.supabase.co", isProduction: true }),
      "connect-src",
    ).includes(SAKER_API_ORIGIN),
    false,
  );
});

test("model provider APIs are allowed on every app document", () => {
  // Pages are reached by client-side navigation, which keeps the first
  // document's CSP, so scoping the providers to /assistant would break it.
  const plain = buildContentSecurityPolicy({ nonce: "n", supabaseUrl: "https://example.supabase.co", isProduction: true });
  for (const origin of AI_PROVIDER_ORIGINS) {
    assert.equal(directiveSources(plain, "connect-src").includes(origin), true);
  }
});

test("the proxy (and so the document CSP) runs for every page path, whatever its extension", () => {
  const source = fs.readFileSync("proxy.ts", "utf8");
  const literal = /matcher:\s*\[\s*("(?:[^"\\]|\\.)*")/.exec(source);
  assert.ok(literal, "matcher literal");
  const matcher = new RegExp("^" + (JSON.parse(literal[1]) as string) + "$");
  for (const page of ["/", "/share/event/abc.js", "/blog/post.css", "/share/event/x.svg", "/event/a.txt", "/ops/mfa", "/oauth/consent", "/dashboard.map"])
    assert.equal(matcher.test(page), true, page);
  for (const asset of ["/_next/static/chunks/app.js", "/_next/image", "/media/Chat1.png", "/favicon.ico", "/icon.png", "/robots.txt", "/sitemap.xml", "/manifest.webmanifest", "/opengraph-image.png", "/.well-known/assetlinks.json"])
    assert.equal(matcher.test(asset), false, asset);
});
