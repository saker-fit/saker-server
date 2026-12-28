// push-gateway: the Saker push relay for self-hosted servers.
//
// A self-hosted Saker server has no Apple or Google push keys, and it should
// not: the app is signed by Saker. So an iPhone or Play-build Android phone
// signed in to a self-hosted server registers here instead and gets a sealed
// handle (see seal.ts) that it stores on its own server. When something
// happens, that server's push-sender posts a content-free notice for the
// handle here, and this function sends "New activity on your Saker server"
// through Saker's APNs / FCM keys. The app then fetches the details from the
// server itself.
//
// Stateless: no database. What it keeps in memory (rate-limit counters)
// resets with the worker. Abuse limits:
//   - body size caps, at most 100 notices per call, content-free notices only
//   - a handle opens only for the server origin it was registered for
//   - per caller address: 30 registrations an hour, 120 notify calls a minute
//   - per server origin and caller address: 600 notices a minute
//   - per phone: one push every 10 seconds and 60 an hour; none for an hour after
//     Apple or Google said the phone is gone
// A notice over the phone's limit is answered rate_limited and dropped; the
// next one to the same phone replaces it anyway (same collapse key). One over
// the server's limit is answered retry.
//
// Unconfigured = harmless: without PUSH_GATEWAY_SEALING_KEY every call is
// answered 503 unconfigured; without the APNs or FCM keys, registrations for
// that provider are refused and notices answered unconfigured.
import { BodyTooLargeError, readBodyText } from '../_shared/body.ts';
import { sha256Hex } from '../_shared/push/encoding.ts';
import {
  GATEWAY_MAX_NOTICES,
  GATEWAY_NOTICE_TYPES,
  type GatewayNoticeResult,
  serverOrigin,
} from '../_shared/push/gateway_protocol.ts';
import type { PushContent, PushOutcome } from '../_shared/push/types.ts';
import { open, seal, type SealedDevice, type SealingKey } from './seal.ts';

export interface GatewayTransports {
  apns: { send(token: string, environment: string, content: PushContent): Promise<PushOutcome> } | null;
  fcm: { send(token: string, content: PushContent): Promise<PushOutcome> } | null;
}

export interface GatewayLimits {
  registerPerAddressPerHour: number;
  /** All callers together, per gateway instance. */
  registerAllPerHour: number;
  notifyPerAddressPerMinute: number;
  noticesPerServerPerMinute: number;
  pushesPerPhonePerHour: number;
  minSecondsBetweenPushes: number;
}

export const DEFAULT_LIMITS: GatewayLimits = {
  registerPerAddressPerHour: 30,
  registerAllPerHour: 3000,
  notifyPerAddressPerMinute: 120,
  noticesPerServerPerMinute: 600,
  pushesPerPhonePerHour: 60,
  minSecondsBetweenPushes: 10,
};

export const MAX_REGISTER_BYTES = 8 * 1024;
export const MAX_NOTIFY_BYTES = 128 * 1024;

/** Fixed-window counters, bounded in size. */
export class RateLimiter {
  #windows = new Map<string, { count: number; resetAt: number; last: number }>();
  readonly maxKeys: number;

  constructor(maxKeys = 50000) {
    this.maxKeys = maxKeys;
  }

  /** Counts one hit; false when it would exceed `limit` in `windowMs` or come sooner than `minGapMs`. */
  hit(key: string, limit: number, windowMs: number, nowMs: number, minGapMs = 0): boolean {
    let entry = this.#windows.get(key);
    if (!entry || entry.resetAt <= nowMs) {
      if (!entry && this.#windows.size >= this.maxKeys) this.#evict(nowMs);
      entry = { count: 0, resetAt: nowMs + windowMs, last: -Infinity };
      this.#windows.set(key, entry);
    }
    if (entry.count >= limit || nowMs - entry.last < minGapMs) return false;
    entry.count++;
    entry.last = nowMs;
    return true;
  }

  /** Whether `key` was hit and its window is still open; counts nothing. */
  has(key: string, nowMs: number): boolean {
    return (this.#windows.get(key)?.resetAt ?? 0) > nowMs;
  }

  #evict(nowMs: number) {
    for (const [key, entry] of this.#windows) {
      if (entry.resetAt <= nowMs) this.#windows.delete(key);
    }
    // Still full: drop the oldest half rather than grow without bound.
    if (this.#windows.size >= this.maxKeys) {
      let drop = Math.ceil(this.#windows.size / 2);
      for (const key of this.#windows.keys()) {
        if (drop-- <= 0) break;
        this.#windows.delete(key);
      }
    }
  }
}

export interface GatewayDependencies {
  /** Current key first, then any previous key still accepted. Empty = unconfigured. */
  sealingKeys: SealingKey[];
  transports: GatewayTransports;
  limits: GatewayLimits;
  limiter: RateLimiter;
  now: () => Date;
  concurrency?: number;
}

function json(status: number, body: unknown, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extraHeaders },
  });
}

// The caller's address for rate limits. Cloudflare's CF-Connecting-IP
// (Saker Cloud's edge sets it and the caller cannot) comes first, then
// X-Real-IP, then the first X-Forwarded-For entry. That last one can be
// written by the caller, so register also has a ceiling for all callers
// together (registerAllPerHour).
export function callerAddress(req: Request): string {
  const cf = req.headers.get('cf-connecting-ip')?.trim();
  if (cf) return cf;
  const real = req.headers.get('x-real-ip')?.trim();
  if (real) return real;
  return (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown';
}

/** What a limit counts per: the address, or for IPv6 its /64, which one caller owns whole. */
export function addressKey(address: string): string {
  if (!address.includes(':')) return address;
  try {
    const host = new URL(`http://[${address}]/`).hostname.slice(1, -1);
    // An IPv4 address written as IPv6 (::ffff:c000:201).
    if (host.startsWith('::ffff:')) return host;
    const [head, tail = ''] = host.split('::');
    const left = head ? head.split(':') : [];
    const right = tail ? tail.split(':') : [];
    const zeros = host.includes('::') ? Array(8 - left.length - right.length).fill('0') : [];
    return `${[...left, ...zeros, ...right].slice(0, 4).join(':')}::/64`;
  } catch {
    return 'unknown';
  }
}

async function readJson(req: Request, maxBytes: number): Promise<{ ok: true; value: unknown } | { ok: false; status: number }> {
  let text: string;
  try {
    text = await readBodyText(req, maxBytes);
  } catch (error) {
    return { ok: false, status: error instanceof BodyTooLargeError ? 413 : 400 };
  }
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, status: 400 };
  }
}

const APNS_TOKEN = /^[0-9a-f]+$/;
const FCM_TOKEN = /^[A-Za-z0-9_:.-]+$/;

export function validDeviceToken(provider: string, token: string): boolean {
  if (provider === 'apns') return token.length >= 64 && token.length <= 200 && APNS_TOKEN.test(token);
  if (provider === 'fcm') return token.length >= 20 && token.length <= 4096 && FCM_TOKEN.test(token);
  return false;
}

async function register(req: Request, deps: GatewayDependencies): Promise<Response> {
  const nowMs = deps.now().getTime();
  const limited = () => json(429, { error: 'rate_limited' }, { 'Retry-After': '600' });
  if (
    !deps.limiter.hit(
      `register:${addressKey(callerAddress(req))}`,
      deps.limits.registerPerAddressPerHour,
      3600_000,
      nowMs,
    )
  ) return limited();
  const body = await readJson(req, MAX_REGISTER_BYTES);
  if (!body.ok) return json(body.status, { error: 'invalid_request' });
  const input = body.value as Record<string, unknown> | null;
  const provider = typeof input?.provider === 'string' ? input.provider : '';
  const rawToken = typeof input?.token === 'string' ? input.token.trim() : '';
  const token = provider === 'apns' ? rawToken.toLowerCase() : rawToken;
  const environment = provider === 'apns' && input?.environment === 'sandbox' ? 'sandbox' : 'production';
  const server = typeof input?.server === 'string' ? serverOrigin(input.server) : '';
  if (!validDeviceToken(provider, token) || !server) return json(400, { error: 'invalid_request' });
  if (!(provider === 'apns' ? deps.transports.apns : deps.transports.fcm)) {
    return json(503, { error: 'unconfigured' });
  }
  // Everyone's ceiling counts only calls that would register a phone, so junk can't use it up.
  if (!deps.limiter.hit('register:*', deps.limits.registerAllPerHour, 3600_000, nowMs)) {
    return limited();
  }
  const handle = await seal(deps.sealingKeys[0], {
    provider: provider as 'apns' | 'fcm',
    token,
    environment,
    server,
  });
  return json(200, { handle });
}

/** What a phone shows for a gateway notice. Nothing from the server is in it. */
export function noticeContent(count: number): PushContent {
  return {
    title: 'Saker',
    body: 'New activity on your Saker server',
    data: { saker_push: '1', saker_type: 'activity', saker_count: String(count) },
    collapseKey: 'saker-activity',
    ttlSeconds: 3600,
  };
}

async function deliverNotice(
  device: SealedDevice,
  count: number,
  deps: GatewayDependencies,
): Promise<GatewayNoticeResult> {
  const content = noticeContent(count);
  let outcome: PushOutcome;
  try {
    if (device.provider === 'apns') {
      if (!deps.transports.apns) return { outcome: 'unconfigured' };
      outcome = await deps.transports.apns.send(device.token, device.environment, content);
    } else {
      if (!deps.transports.fcm) return { outcome: 'unconfigured' };
      outcome = await deps.transports.fcm.send(device.token, content);
    }
  } catch {
    return { outcome: 'retry' };
  }
  return outcome.outcome === 'retry' && outcome.retryAfterSeconds
    ? { outcome: 'retry', retry_after_seconds: outcome.retryAfterSeconds }
    : { outcome: outcome.outcome };
}

async function notify(req: Request, deps: GatewayDependencies): Promise<Response> {
  const nowMs = deps.now().getTime();
  const caller = addressKey(callerAddress(req));
  if (!deps.limiter.hit(`notify:${caller}`, deps.limits.notifyPerAddressPerMinute, 60_000, nowMs)) {
    return json(429, { error: 'rate_limited' }, { 'Retry-After': '60' });
  }
  const body = await readJson(req, MAX_NOTIFY_BYTES);
  if (!body.ok) return json(body.status, { error: 'invalid_request' });
  const input = body.value as Record<string, unknown> | null;
  const server = typeof input?.server === 'string' ? serverOrigin(input.server) : '';
  const notices = input?.notices;
  if (!server || !Array.isArray(notices) || notices.length === 0 || notices.length > GATEWAY_MAX_NOTICES) {
    return json(400, { error: 'invalid_request' });
  }
  for (const notice of notices) {
    const n = notice as Record<string, unknown> | null;
    if (
      typeof n?.handle !== 'string' || n.handle.length > 4096 ||
      !Number.isInteger(n.count) || (n.count as number) < 1 || (n.count as number) > 99 ||
      !(GATEWAY_NOTICE_TYPES as readonly unknown[]).includes(n.type)
    ) {
      return json(400, { error: 'invalid_request' });
    }
  }

  const results: GatewayNoticeResult[] = new Array(notices.length);
  const work: { index: number; device: SealedDevice; count: number; gone: string }[] = [];
  for (let index = 0; index < notices.length; index++) {
    const { handle, count } = notices[index] as { handle: string; count: number };
    const device = await open(deps.sealingKeys, handle);
    // A handle registered for another server is answered like a forged one,
    // so a server cannot probe other servers' phones.
    if (!device || device.server !== server) {
      results[index] = { outcome: 'invalid_handle' };
      continue;
    }
    const phone = await sha256Hex(`${device.provider}:${device.token}`);
    // Anyone can register a made-up phone. Once Apple or Google has refused it, it
    // is not sent to again for an hour.
    const gone = `gone:${device.environment}:${phone}`;
    if (deps.limiter.has(gone, nowMs)) {
      results[index] = { outcome: 'gone' };
      continue;
    }
    if (
      !deps.limiter.hit(
        `phone:${phone}`,
        deps.limits.pushesPerPhonePerHour,
        3600_000,
        nowMs,
        deps.limits.minSecondsBetweenPushes * 1000,
      )
    ) {
      results[index] = { outcome: 'rate_limited' };
      continue;
    }
    // After the phone's own limit, so repeating one handle can't use up what the server's
    // other phones need, and per caller, so nobody else can use it up by naming this
    // server. A phone that this limit stops is told to try again.
    if (!deps.limiter.hit(`server:${server}:${caller}`, deps.limits.noticesPerServerPerMinute, 60_000, nowMs)) {
      results[index] = { outcome: 'retry', retry_after_seconds: 60 };
      continue;
    }
    work.push({ index, device, count, gone });
  }

  let next = 0;
  const workers = Array.from({ length: Math.min(deps.concurrency ?? 10, work.length) }, async () => {
    while (next < work.length) {
      const item = work[next++];
      const result = await deliverNotice(item.device, item.count, deps);
      if (result.outcome === 'gone') deps.limiter.hit(item.gone, 1, 3600_000, nowMs);
      results[item.index] = result;
    }
  });
  await Promise.all(workers);
  return json(200, { results });
}

export async function handleRequest(req: Request, deps: GatewayDependencies): Promise<Response> {
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  if (deps.sealingKeys.length === 0) return json(503, { error: 'unconfigured' });
  const path = new URL(req.url).pathname.replace(/\/+$/, '');
  if (path.endsWith('/register')) return register(req, deps);
  if (path.endsWith('/notify')) return notify(req, deps);
  return json(404, { error: 'not_found' });
}
