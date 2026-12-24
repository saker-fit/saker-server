import { createHash } from "node:crypto";

import { reportDiagnostic } from "./diagnostics.ts";

/**
 * Per-account request limits for routes that are expensive or that write.
 *
 * Counts live in the same Upstash Redis the Connect AI store uses, so a limit
 * holds across serverless instances. Without Redis (local development, a
 * preview with no store) or when Redis fails, counting falls back to this
 * instance's memory: weaker, but a tight loop against one instance still stops.
 * Rules marked `failClosed` (the expensive whole-account reads) refuse instead
 * when Redis fails, and in production when no Redis is configured at all.
 */
export interface RateLimitRule {
  /** Stable name; part of the counter key. */
  name: string;
  /** Requests allowed per window. */
  limit: number;
  windowSeconds: number;
  /** Refuse (429) rather than count per instance when the shared store is unavailable. */
  failClosed?: boolean;
}

export interface RateLimitResult {
  allowed: boolean;
  /** Seconds until the window resets; 0 when the request is allowed. */
  retryAfterSeconds: number;
}

export const RATE_LIMITS = {
  /** Loads full history and renders an image. */
  athleteCard: { name: "athlete-card", limit: 5, windowSeconds: 60, failClosed: true },
  /** Reads every exportable table for the account. */
  athleteExport: { name: "athlete-export", limit: 5, windowSeconds: 60, failClosed: true },
  /** Builder publish, template edit and start-session writes. */
  builderWrite: { name: "builder-write", limit: 30, windowSeconds: 60 },
  /** "Download all my data": reads every table the account owns. */
  dataExport: { name: "data-export", limit: 2, windowSeconds: 60, failClosed: true },
  /** The search palette: a handful of name lookups per keystroke pause. */
  search: { name: "search", limit: 60, windowSeconds: 60 },
  /** Calendar move, swap and mark-done. */
  calendarWrite: { name: "calendar-write", limit: 30, windowSeconds: 60 },
  /** Weigh-ins and food logged, changed or removed on the website. */
  journalWrite: { name: "journal-write", limit: 60, windowSeconds: 60 },
  /** Reading a FIT file takes seconds of server time. */
  fitUpload: { name: "fit-upload", limit: 5, windowSeconds: 60, failClosed: true },
  /** Batches of a Strava export; a long history is many batches in a row. */
  stravaImport: { name: "strava-import", limit: 60, windowSeconds: 60 },
  /** Decodes and re-encodes a picture. */
  avatarUpload: { name: "avatar-upload", limit: 5, windowSeconds: 60 },
  /** Guesses at the password from a browser that is already signed in. */
  passwordCheck: { name: "password-check", limit: 5, windowSeconds: 60 },
  /** Support actions an admin takes on someone's account; counted per admin. */
  adminSupport: { name: "admin-support", limit: 10, windowSeconds: 60 },
  /** The public APK redirect; counted per client, generous for people retrying. */
  apkDownload: { name: "apk-download", limit: 20, windowSeconds: 60 },
  /** Admin badge regeneration renders and stores an SVG; counted per admin. */
  badgeGenerate: { name: "badge-generate", limit: 20, windowSeconds: 60 },
} as const satisfies Record<string, RateLimitRule>;

/** How long a fail-closed rule asks the caller to wait while the store is down. */
const STORE_UNAVAILABLE_RETRY_SECONDS = 30;

type Env = Record<string, string | undefined>;

interface RateLimitOptions {
  env?: Env;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

const INCREMENT =
  "local n = redis.call('INCR', KEYS[1])\nif n == 1 then redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1])) end\nreturn {n, redis.call('TTL', KEYS[1])}";
const REDIS_TIMEOUT_MS = 2000;
const MEMORY_MAX_KEYS = 10_000;

const memory = new Map<string, { count: number; resetAt: number }>();

/** The REST URL and token are selected as a pair, the same way lib/connect-ai/config.ts does. */
export function redisRest(env: Env): { url: string; token: string } | null {
  const marketplace = env.CONNECT_AI_KV_REST_API_URL !== undefined || env.CONNECT_AI_KV_REST_API_TOKEN !== undefined;
  const url = marketplace ? env.CONNECT_AI_KV_REST_API_URL : env.CONNECT_AI_REDIS_URL;
  const token = marketplace ? env.CONNECT_AI_KV_REST_API_TOKEN : env.CONNECT_AI_REDIS_TOKEN;
  if (!url || !token) return null;
  try {
    return new URL(url).protocol === "https:" ? { url, token } : null;
  } catch {
    return null;
  }
}

function countInMemory(key: string, rule: RateLimitRule, now: number): RateLimitResult {
  const current = memory.get(key);
  const entry = current && current.resetAt > now ? current : { count: 0, resetAt: now + rule.windowSeconds * 1000 };
  entry.count += 1;
  memory.set(key, entry);
  if (memory.size > MEMORY_MAX_KEYS) {
    for (const [storedKey, stored] of memory) if (stored.resetAt <= now) memory.delete(storedKey);
  }
  return entry.count <= rule.limit
    ? { allowed: true, retryAfterSeconds: 0 }
    : { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
}

async function countInRedis(
  redis: { url: string; token: string },
  key: string,
  rule: RateLimitRule,
  fetchImpl: typeof fetch,
): Promise<RateLimitResult> {
  const response = await fetchImpl(redis.url, {
    method: "POST",
    headers: { Authorization: "Bearer " + redis.token, "Content-Type": "application/json" },
    body: JSON.stringify(["EVAL", INCREMENT, 1, key, rule.windowSeconds]),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
  });
  const data = (await response.json()) as { result?: unknown };
  const [count, ttl] = Array.isArray(data.result) ? data.result : [];
  if (!response.ok || typeof count !== "number") throw new Error("Rate limit store unavailable");
  if (count <= rule.limit) return { allowed: true, retryAfterSeconds: 0 };
  return { allowed: false, retryAfterSeconds: typeof ttl === "number" && ttl > 0 ? ttl : rule.windowSeconds };
}

/** Count one request by `subject` (an account id) against `rule`. Never throws. */
export async function checkRateLimit(
  rule: RateLimitRule,
  subject: string,
  options: RateLimitOptions = {},
): Promise<RateLimitResult> {
  const key = "saker-web:v1:rate:" + createHash("sha256").update(rule.name + "\n" + subject).digest("hex");
  const env = options.env ?? process.env;
  const redis = redisRest(env);
  const failClosed = "failClosed" in rule && rule.failClosed === true;
  if (redis) {
    try {
      return await countInRedis(redis, key, rule, options.fetchImpl ?? fetch);
    } catch (error) {
      reportDiagnostic("security.rate_limit", "failed", error, "warn");
      if (failClosed) return { allowed: false, retryAfterSeconds: STORE_UNAVAILABLE_RETRY_SECONDS };
    }
  } else if (failClosed && env.VERCEL_ENV === "production") {
    // A production deployment without the shared store would count per instance.
    reportDiagnostic("security.rate_limit", "failed", new Error("Rate limit store not configured"), "warn");
    return { allowed: false, retryAfterSeconds: STORE_UNAVAILABLE_RETRY_SECONDS };
  }
  return countInMemory(key, rule, (options.now ?? Date.now)());
}

/** For tests: forget every in-memory count. */
export function resetRateLimitMemory(): void {
  memory.clear();
}
