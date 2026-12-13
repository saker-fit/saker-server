// Gateway for the owner's medal worker (Event Passport medal queue).
//
// The five worker RPCs are SECURITY DEFINER and, since 20261203100000, executable only by
// service_role, so no public-key caller can run them (DB-02: anon has no SECURITY DEFINER
// execute). The worker on the owner's PC posts {fn, params} here with its worker token in
// params.p_worker_token; this function forwards only the allow-listed functions and
// parameters through a service client that never leaves Supabase. The database still checks
// the token against its stored sha256 (28000 when unknown or revoked), so this gateway adds a
// shape check, not a second authority. No user data passes through: the queue holds race
// facts and art keys only.
import { BodyTooLargeError, readBodyText } from '../_shared/body.ts';

export type RpcResult = {
  data: unknown;
  error: { code?: string | null; message?: string | null } | null;
  status?: number;
};

export type RpcCaller = (fn: string, params: Record<string, unknown>) => Promise<RpcResult>;

/** Allowed worker functions and their exact parameter names. */
export const WORKER_FUNCTIONS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  claim_medal_jobs: ['p_worker_token', 'p_limit', 'p_lease_seconds'],
  save_medal_brief: ['p_worker_token', 'p_race_year_id', 'p_brief'],
  complete_medal_job: [
    'p_worker_token',
    'p_job_id',
    'p_claim_token',
    'p_art_key',
    'p_label_in_art',
    'p_provenance',
  ],
  fail_medal_job: ['p_worker_token', 'p_job_id', 'p_claim_token', 'p_reason'],
  medal_queue_summary: ['p_worker_token'],
});

/** Bodies are small JSON (a brief is a few KB); anything larger is refused unread. */
export const MAX_BODY_BYTES = 64 * 1024;

const TOKEN = /^[0-9a-f]{64}$/;

/**
 * Database calls per minute (per function instance) for tokens this instance
 * has not yet seen accepted. The owner's worker makes a handful per job; a
 * flood of guessed tokens is cut off here instead of reaching Postgres.
 */
export const UNVERIFIED_CALLS_PER_MINUTE = 30;
/**
 * BE3-08: one source address may use only this share of the unverified
 * budget, so a flood of guessed tokens from one place cannot fill it and
 * delay the real worker's first call on a fresh instance. The address is
 * taken from `sourceAddress` (BE4-03); the global cap above holds whatever
 * the source. Once the worker's token is accepted it is not throttled.
 */
export const UNVERIFIED_CALLS_PER_SOURCE_PER_MINUTE = 10;
const MAX_TRACKED_SOURCES = 1024;
/** A token the database refused is not retried against it for this long. */
export const REFUSED_TOKEN_TTL_MS = 10 * 60 * 1000;
const MAX_REMEMBERED_TOKENS = 256;
const WINDOW_MS = 60 * 1000;

// Codes the medal functions raise on purpose with worker-facing messages. Any
// other database error gets a fixed message (no internal text leaves).
const MESSAGE_CODES = new Set(['28000', '42501', 'PT429', '22023', '23514']);

/**
 * BE4-03: the caller's address for the per-source share. Supabase's edge is
 * behind Cloudflare, which sets CF-Connecting-IP to the address that opened
 * the connection and overwrites any value a client sends (live function logs
 * carry it, equal to X-Real-IP). The left-most X-Forwarded-For entry is
 * whatever the client sent, so it is never used; without CF-Connecting-IP the
 * right-most entry (appended by the last proxy) is the fallback.
 */
export function sourceAddress(req: Request): string {
  const cf = req.headers.get('cf-connecting-ip')?.trim() ?? '';
  if (cf) return cf.slice(0, 64);
  const forwarded = req.headers.get('x-forwarded-for')?.split(',') ?? [];
  return (forwarded[forwarded.length - 1] ?? '').trim().slice(0, 64);
}

/** Small in-memory throttle; a fresh instance starts empty, which is fine. */
export class WorkerThrottle {
  #accepted = new Set<string>();
  #refused = new Map<string, number>();
  #windowStart = 0;
  #windowCalls = 0;
  #sourceCalls = new Map<string, number>();
  readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** 'ok' to call the database, or why not. */
  check(token: string, source = ''): 'ok' | 'refused' | 'busy' {
    if (this.#accepted.has(token)) return 'ok';
    const t = this.now();
    const refusedAt = this.#refused.get(token);
    if (refusedAt !== undefined) {
      if (t - refusedAt < REFUSED_TOKEN_TTL_MS) return 'refused';
      this.#refused.delete(token);
    }
    if (t - this.#windowStart >= WINDOW_MS) {
      this.#windowStart = t;
      this.#windowCalls = 0;
      this.#sourceCalls.clear();
    }
    if (this.#windowCalls >= UNVERIFIED_CALLS_PER_MINUTE) return 'busy';
    const fromSource = this.#sourceCalls.get(source) ?? 0;
    if (fromSource >= UNVERIFIED_CALLS_PER_SOURCE_PER_MINUTE) return 'busy';
    if (fromSource === 0 && this.#sourceCalls.size >= MAX_TRACKED_SOURCES) return 'busy';
    this.#sourceCalls.set(source, fromSource + 1);
    this.#windowCalls += 1;
    return 'ok';
  }

  record(token: string, errorCode: string | null) {
    if (errorCode === '28000') {
      this.#accepted.delete(token);
      if (this.#refused.size >= MAX_REMEMBERED_TOKENS) {
        this.#refused.delete(this.#refused.keys().next().value!);
      }
      this.#refused.set(token, this.now());
    } else if (errorCode === null) {
      if (this.#accepted.size >= MAX_REMEMBERED_TOKENS) this.#accepted.clear();
      this.#accepted.add(token);
    }
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

const refuse = (status: number, code: string, message: string) =>
  json(status, { code, message });

// PostgREST error codes the worker reacts to keep their HTTP meaning.
function statusFor(code: string | null | undefined, fallback?: number): number {
  if (code === '28000') return 401;
  if (code === '42501') return 403;
  if (code === 'PT429') return 429;
  if (code === '22023' || code === '23514' || code === '22P02') return 400;
  if (code === 'PGRST202') return 404;
  return fallback && fallback >= 400 ? fallback : 400;
}

export function createMedalWorkerHandler(deps: {
  configured: boolean;
  rpc: RpcCaller;
  throttle?: WorkerThrottle;
}): (req: Request) => Promise<Response> {
  const throttle = deps.throttle ?? new WorkerThrottle();
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') {
      return new Response(null, { status: 405, headers: { Allow: 'POST' } });
    }
    if (!deps.configured) return refuse(503, 'not_configured', 'Gateway is not configured.');
    let body: unknown;
    try {
      body = JSON.parse(await readBodyText(req, MAX_BODY_BYTES));
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        return refuse(413, 'too_large', 'Request body is too large.');
      }
      return refuse(400, 'bad_json', 'Body must be JSON.');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return refuse(400, 'bad_request', 'Body must be {fn, params}.');
    }
    const { fn, params } = body as { fn?: unknown; params?: unknown };
    if (typeof fn !== 'string' || !Object.hasOwn(WORKER_FUNCTIONS, fn)) {
      return refuse(404, 'unknown_function', 'Unknown worker function.');
    }
    if (!params || typeof params !== 'object' || Array.isArray(params)) {
      return refuse(400, 'bad_request', 'params must be an object.');
    }
    const allowed = new Set(WORKER_FUNCTIONS[fn]);
    const p = params as Record<string, unknown>;
    for (const key of Object.keys(p)) {
      if (!allowed.has(key)) return refuse(400, 'bad_param', `Unexpected parameter ${key}.`);
    }
    // Reject an obviously malformed token before it reaches the database.
    if (typeof p.p_worker_token !== 'string' || !TOKEN.test(p.p_worker_token)) {
      return refuse(401, '28000', 'Invalid worker token.');
    }
    const token = p.p_worker_token;
    const source = sourceAddress(req);
    const gate = throttle.check(token, source);
    if (gate === 'refused') return refuse(401, '28000', 'Invalid worker token.');
    if (gate === 'busy') return refuse(429, 'PT429', 'Too many requests; retry shortly.');
    let result: RpcResult;
    try {
      result = await deps.rpc(fn, p);
    } catch (_) {
      return refuse(502, 'upstream_failed', 'The database call failed.');
    }
    if (result.error) {
      const code = result.error.code ?? null;
      throttle.record(token, code);
      return json(statusFor(code, result.status), {
        code,
        message: code !== null && MESSAGE_CODES.has(code)
          ? String(result.error.message ?? 'Database error.').slice(0, 300)
          : 'Database error.',
      });
    }
    throttle.record(token, null);
    return json(200, result.data ?? null);
  };
}
