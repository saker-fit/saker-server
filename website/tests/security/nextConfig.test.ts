import test from "node:test";
import assert from "node:assert/strict";

import nextConfig from "../../next.config.mjs";

test("server actions accept profile avatar upload payloads", () => {
  assert.equal(nextConfig.experimental?.serverActions?.bodySizeLimit, "5mb");
});

function withArenaFlag<T>(value: string | undefined, run: () => Promise<T>): Promise<T> {
  const previous = process.env.NEXT_PUBLIC_SAKER_ARENA_ENABLED;
  if (value === undefined) delete process.env.NEXT_PUBLIC_SAKER_ARENA_ENABLED;
  else process.env.NEXT_PUBLIC_SAKER_ARENA_ENABLED = value;
  return run().finally(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_SAKER_ARENA_ENABLED;
    else process.env.NEXT_PUBLIC_SAKER_ARENA_ENABLED = previous;
  });
}

test("Arena is hidden by default: no rewrite and no Arena header rules", async () => {
  await withArenaFlag(undefined, async () => {
    const rewrites = await nextConfig.rewrites();
    const beforeFiles = Array.isArray(rewrites) ? rewrites : rewrites.beforeFiles ?? [];
    assert.equal(
      beforeFiles.some((rule) => rule.source.startsWith("/arena")),
      false,
    );

    const headerRules = await nextConfig.headers();
    assert.equal(
      headerRules.some((rule) => rule.source.startsWith("/arena")),
      false,
    );
  });
});

test("Arena rewrite routes carry Arena-specific security headers when enabled", async () => {
  await withArenaFlag("true", async () => {
    const rewrites = await nextConfig.rewrites();
    const beforeFiles = Array.isArray(rewrites) ? rewrites : rewrites.beforeFiles ?? [];
    assert.deepEqual(
      beforeFiles.map((rule) => rule.source),
      ["/arena", "/arena/:path*"],
    );

    const headerRules = await nextConfig.headers();
    const arenaRules = headerRules.filter((rule) =>
      ["/arena", "/arena/:path*"].includes(rule.source),
    );

    assert.equal(arenaRules.length, 2);

    for (const rule of arenaRules) {
      const values = new Map(rule.headers.map((header) => [header.key, header.value]));
      const csp = values.get("Content-Security-Policy") ?? "";

      assert.match(csp, /script-src 'self'/);
      assert.match(csp, /connect-src[^;]*'self' blob:/);
      assert.match(csp, /worker-src 'self' blob:/);
      assert.doesNotMatch(csp.match(/connect-src[^;]*/)?.[0] ?? "", /\*/);
      assert.equal(
        values.get("Permissions-Policy"),
        "camera=(), microphone=(), geolocation=(), bluetooth=(self)",
      );
    }
  });
});

test("API responses carry CORP same-origin; sensitive pages carry COOP, OAuth pages do not", async () => {
  const headerRules = await nextConfig.headers();
  const valueFor = (source: string, key: string) =>
    headerRules
      .filter((rule) => rule.source === source)
      .flatMap((rule) => rule.headers)
      .find((header) => header.key === key)?.value;
  assert.equal(valueFor("/api/:path*", "Cross-Origin-Resource-Policy"), "same-origin");
  for (const source of ["/ops/:path*", "/settings", "/delete-account", "/assistant"])
    assert.equal(valueFor(source, "Cross-Origin-Opener-Policy"), "same-origin");
  assert.equal(
    headerRules.some(
      (rule) =>
        /^\/(oauth|login|signup|auth|onboarding)/.test(rule.source) &&
        rule.headers.some((header) => header.key === "Cross-Origin-Opener-Policy"),
    ),
    false,
  );
});
