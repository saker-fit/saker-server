import test from "node:test";
import assert from "node:assert/strict";
import { RATE_LIMITS, checkRateLimit, resetRateLimitMemory } from "../../lib/security/rate-limit.ts";

const rule = { name: "test-rule", limit: 3, windowSeconds: 60 };
const redisEnv = {
  CONNECT_AI_KV_REST_API_URL: "https://redis.example.invalid",
  CONNECT_AI_KV_REST_API_TOKEN: "token",
};

function redisAnswering(counts: Array<[number, number]>) {
  const calls: Array<{ url: string; body: unknown; authorization: string | null }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      body: JSON.parse(String(init?.body)),
      authorization: new Headers(init?.headers).get("authorization"),
    });
    return new Response(JSON.stringify({ result: counts[calls.length - 1] }), { status: 200 });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

test("without Redis, one instance still stops a loop and reports when to retry", async () => {
  resetRateLimitMemory();
  let now = 1_000_000;
  const options = { env: {}, now: () => now };
  for (let i = 0; i < 3; i++) assert.deepEqual(await checkRateLimit(rule, "user-a", options), { allowed: true, retryAfterSeconds: 0 });
  now += 15_000;
  assert.deepEqual(await checkRateLimit(rule, "user-a", options), { allowed: false, retryAfterSeconds: 45 });
  // Another account and another rule have their own counts.
  assert.equal((await checkRateLimit(rule, "user-b", options)).allowed, true);
  assert.equal((await checkRateLimit({ ...rule, name: "other" }, "user-a", options)).allowed, true);
  // The window resets.
  now += 46_000;
  assert.equal((await checkRateLimit(rule, "user-a", options)).allowed, true);
});

test("with Redis, the shared count decides and the key hides the account id", async () => {
  resetRateLimitMemory();
  const { calls, fetchImpl } = redisAnswering([[3, 40], [4, 37]]);
  assert.deepEqual(await checkRateLimit(rule, "user-a", { env: redisEnv, fetchImpl }), { allowed: true, retryAfterSeconds: 0 });
  assert.deepEqual(await checkRateLimit(rule, "user-a", { env: redisEnv, fetchImpl }), { allowed: false, retryAfterSeconds: 37 });
  assert.equal(calls[0].url, redisEnv.CONNECT_AI_KV_REST_API_URL);
  assert.equal(calls[0].authorization, "Bearer token");
  const [command, , keyCount, key, windowSeconds] = calls[0].body as [string, string, number, string, number];
  assert.equal(command, "EVAL");
  assert.equal(keyCount, 1);
  assert.match(key, /^saker-web:v1:rate:[a-f0-9]{64}$/);
  assert.ok(!key.includes("user-a"));
  assert.equal(windowSeconds, 60);
});

test("a Redis failure falls back to this instance instead of failing the request", async () => {
  resetRateLimitMemory();
  const failing = (async () => { throw new Error("network down"); }) as typeof fetch;
  const options = { env: redisEnv, fetchImpl: failing, now: () => 5_000 };
  for (let i = 0; i < 3; i++) assert.equal((await checkRateLimit(rule, "user-a", options)).allowed, true);
  assert.equal((await checkRateLimit(rule, "user-a", options)).allowed, false);
});

test("a Redis address that is not https is ignored", async () => {
  resetRateLimitMemory();
  let called = false;
  const fetchImpl = (async () => { called = true; return new Response("{}"); }) as typeof fetch;
  const env = { CONNECT_AI_REDIS_URL: "http://redis.example.invalid", CONNECT_AI_REDIS_TOKEN: "token" };
  assert.equal((await checkRateLimit(rule, "user-a", { env, fetchImpl })).allowed, true);
  assert.equal(called, false);
});

test("the published limits are per minute and bounded", () => {
  for (const limit of Object.values(RATE_LIMITS)) {
    assert.equal(limit.windowSeconds, 60);
    assert.ok(limit.limit >= 1 && limit.limit <= 60, limit.name);
  }
});

test("expensive whole-account reads fail closed when the shared store is down or missing in production", async () => {
  resetRateLimitMemory();
  const failing = (async () => { throw new Error("network down"); }) as typeof fetch;
  for (const expensive of [RATE_LIMITS.dataExport, RATE_LIMITS.athleteExport, RATE_LIMITS.athleteCard]) {
    assert.deepEqual(await checkRateLimit(expensive, "user-a", { env: redisEnv, fetchImpl: failing }), { allowed: false, retryAfterSeconds: 30 });
    assert.deepEqual(await checkRateLimit(expensive, "user-a", { env: { VERCEL_ENV: "production" } }), { allowed: false, retryAfterSeconds: 30 });
    // Local development and previews without a store still count in memory.
    assert.equal((await checkRateLimit(expensive, "user-b", { env: {} })).allowed, true);
  }
  // Cheaper rules keep the per-instance fallback.
  assert.equal((await checkRateLimit(RATE_LIMITS.search, "user-a", { env: redisEnv, fetchImpl: failing })).allowed, true);
});
