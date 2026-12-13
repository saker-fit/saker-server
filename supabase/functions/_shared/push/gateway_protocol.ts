// Wire format between a self-hosted Saker server's push-sender and the
// Saker push gateway (supabase/functions/push-gateway), plus the client the
// push-sender uses.
//
// POST <gateway>/register  (called by the app, not by a server)
//   {"provider": "apns" | "fcm", "token": "...", "environment": "production"
//    | "sandbox", "server": "https://saker.example.org"}
//   -> 200 {"handle": "v1.<sealed>"}
//
// POST <gateway>/notify    (called by a self-hosted server's push-sender)
//   {"server": "https://saker.example.org",
//    "notices": [{"handle": "v1....", "count": 2, "type": "activity"}]}
//   -> 200 {"results": [{"outcome": "sent" | "retry" | "gone" | "failed"
//            | "rate_limited" | "unconfigured" | "invalid_handle",
//            "retry_after_seconds"?: n}]}   (same order as notices)
//
// A notice carries no content: the phone shows "New activity on your Saker
// server" and the app fetches the rest from the server itself.
import { type FetchLike, fetchWithTimeout, retryAfterSeconds } from './types.ts';

export const GATEWAY_MAX_NOTICES = 100;
export const GATEWAY_NOTICE_TYPES = ['activity'] as const;
export type GatewayNoticeType = typeof GATEWAY_NOTICE_TYPES[number];

export interface GatewayNotice {
  handle: string;
  count: number;
  type: GatewayNoticeType;
}

export type GatewayOutcomeKind =
  | 'sent'
  | 'retry'
  | 'gone'
  | 'failed'
  | 'rate_limited'
  | 'unconfigured'
  | 'invalid_handle';

export interface GatewayNoticeResult {
  outcome: GatewayOutcomeKind;
  retry_after_seconds?: number;
}

/** How the push-sender records a gateway result (public.push_report). */
export function gatewayResultToReport(
  result: GatewayNoticeResult,
): { outcome: 'sent' | 'retry' | 'failed' | 'gone' | 'skipped_unconfigured'; error?: string; retryAfterSeconds?: number } {
  switch (result.outcome) {
    case 'sent':
      return { outcome: 'sent' };
    // The gateway dropped it on purpose. The next notice to the same phone
    // replaces it anyway (same collapse key), so retrying would only add load.
    case 'rate_limited':
      return { outcome: 'sent', error: 'gateway rate limited' };
    case 'unconfigured':
      return { outcome: 'skipped_unconfigured', error: 'gateway transport not configured' };
    case 'gone':
    case 'invalid_handle':
      return { outcome: 'gone', error: `gateway ${result.outcome}` };
    case 'retry':
      return { outcome: 'retry', error: 'gateway retry', retryAfterSeconds: result.retry_after_seconds };
    default:
      return { outcome: 'failed', error: 'gateway failed' };
  }
}

/** Normalises an origin ("https://host[:port]"); '' when not usable. */
export function serverOrigin(value: string): string {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    if (url.username || url.password) return '';
    return url.origin.toLowerCase();
  } catch {
    return '';
  }
}

export class GatewayClient {
  readonly baseUrl: string;
  readonly server: string;
  readonly apiKey: string;
  readonly fetchImpl: FetchLike;
  readonly now: () => Date;
  readonly timeoutMs: number;

  constructor(
    baseUrl: string,
    server: string,
    apiKey: string,
    fetchImpl: FetchLike,
    now: () => Date,
    timeoutMs = 15000,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.server = server;
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.timeoutMs = timeoutMs;
  }

  /**
   * Sends up to GATEWAY_MAX_NOTICES notices. Any failure of the call itself
   * (network, timeout, non-2xx, unreadable answer) is a retry for all of
   * them: the rows give up after five attempts without counting against the
   * phones.
   */
  async notify(notices: GatewayNotice[]): Promise<(GatewayNoticeResult & { error?: string })[]> {
    const retryAll = (error: string, retryAfter?: number) =>
      notices.map(() => ({ outcome: 'retry' as const, error, retry_after_seconds: retryAfter }));
    if (notices.length === 0) return [];
    if (notices.length > GATEWAY_MAX_NOTICES) throw new Error('too many notices');
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    // Supabase's API gateway wants an apikey even when the function itself
    // checks nothing (verify_jwt = false); the anon key is public.
    if (this.apiKey) {
      headers.apikey = this.apiKey;
      headers.authorization = `Bearer ${this.apiKey}`;
    }
    let res: Response;
    try {
      res = await fetchWithTimeout(this.fetchImpl, `${this.baseUrl}/notify`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ server: this.server, notices }),
        redirect: 'manual',
      }, this.timeoutMs);
    } catch (error) {
      const aborted = error instanceof DOMException && error.name === 'AbortError';
      return retryAll(aborted ? 'gateway timeout' : 'gateway unreachable');
    }
    if (!res.ok) {
      await res.body?.cancel();
      return retryAll(`gateway ${res.status}`, retryAfterSeconds(res.headers.get('retry-after'), this.now()));
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      return retryAll('gateway answer unreadable');
    }
    const results = (body as { results?: unknown })?.results;
    if (!Array.isArray(results) || results.length !== notices.length) {
      return retryAll('gateway answer unreadable');
    }
    return results.map((r) => {
      const outcome = (r as { outcome?: unknown })?.outcome;
      const retry = (r as { retry_after_seconds?: unknown })?.retry_after_seconds;
      const known: GatewayOutcomeKind[] = ['sent', 'retry', 'gone', 'failed', 'rate_limited', 'unconfigured', 'invalid_handle'];
      return {
        outcome: known.includes(outcome as GatewayOutcomeKind) ? outcome as GatewayOutcomeKind : 'failed',
        retry_after_seconds: typeof retry === 'number' && retry > 0 ? Math.min(3600, Math.round(retry)) : undefined,
      };
    });
  }
}
