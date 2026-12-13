// What a push transport reports for one message. The push-sender maps these
// onto public.push_report outcomes:
//   sent   the push service accepted it
//   retry  try again later (5xx, 429, network, timeout)
//   failed will not work as sent (bad request, payload, credentials)
//   gone   the token or endpoint no longer exists: disable the device
export type PushOutcomeKind = 'sent' | 'retry' | 'failed' | 'gone';

export interface PushOutcome {
  outcome: PushOutcomeKind;
  status?: number;
  error?: string;
  retryAfterSeconds?: number;
}

/** What a phone shows. Data values are strings (FCM requires it). */
export interface PushContent {
  title: string;
  body: string;
  data: Record<string, string>;
  /** Pushes with the same key replace each other on the phone. */
  collapseKey?: string;
  /** Seconds the push service may hold the message for an offline phone. */
  ttlSeconds: number;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** Parses a Retry-After header (seconds or an HTTP date), capped at an hour. */
export function retryAfterSeconds(header: string | null, now: Date): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(3600, Math.max(1, Math.round(seconds)));
  const at = Date.parse(header);
  if (!Number.isFinite(at)) return undefined;
  return Math.min(3600, Math.max(1, Math.round((at - now.getTime()) / 1000)));
}

export function networkFailure(error: unknown): PushOutcome {
  const aborted = error instanceof DOMException && error.name === 'AbortError';
  return {
    outcome: 'retry',
    error: aborted ? 'timeout' : (error instanceof Error ? error.message : String(error)).slice(0, 200),
  };
}

/** fetch with a timeout. */
export async function fetchWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
