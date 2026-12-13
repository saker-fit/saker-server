// push-sender: delivers queued push notifications.
//
// Woken by the database (pg_net from the notifications trigger, at most one
// wake every two seconds, plus the pg_cron sweep every minute; migration
// 20261212130000_push_notifications.sql). The request must carry the Vault
// secret in `x-push-sender-secret`; the database checks it (this function
// holds no copy) before anything is claimed.
//
// Each round claims due rows with public.push_claim(), sends them and
// reports the outcomes with public.push_report(). After an empty claim it
// waits a moment and looks once more, so notifications that arrive while the
// wake is debounced go out now instead of on the next sweep.
//
// Transports, each optional (a missing key never crashes anything; rows for
// it are reported skipped_unconfigured and cleaned up by retention):
//   apns     iPhone, token auth (.p8)                  APNS_* secrets
//   fcm      Android Play build, FCM HTTP v1           FCM_SERVICE_ACCOUNT_JSON
//   gateway  self-hosted server -> Saker push gateway  PUSH_GATEWAY_URL
import {
  GATEWAY_MAX_NOTICES,
  type GatewayNotice,
  type GatewayNoticeResult,
  gatewayResultToReport,
} from '../_shared/push/gateway_protocol.ts';
import type { PushContent, PushOutcome } from '../_shared/push/types.ts';

export interface ApnsTransport {
  send(token: string, environment: string, content: PushContent): Promise<PushOutcome>;
}
export interface FcmTransport {
  send(token: string, content: PushContent): Promise<PushOutcome>;
}
export interface GatewayTransport {
  notify(notices: GatewayNotice[]): Promise<(GatewayNoticeResult & { error?: string })[]>;
}

export interface Transports {
  apns: ApnsTransport | null;
  fcm: FcmTransport | null;
  gateway: GatewayTransport | null;
}

/** One row of public.push_claim(). */
export interface ClaimedDelivery {
  id: number;
  attempt: number;
  provider: string;
  platform: string;
  token: string;
  environment: string;
  device_id: string;
  notification_id: string;
  type: string;
  reference_id: string | null;
  actor_id: string | null;
  message: string | null;
}

export type ReportOutcome = 'sent' | 'retry' | 'failed' | 'gone' | 'skipped_unconfigured';

export interface DeliveryReport {
  id: number;
  outcome: ReportOutcome;
  error: string | null;
  retry_after_seconds: number | null;
}

export interface SenderOptions {
  batchSize: number;
  maxRounds: number;
  /** Wait before the one extra claim after an empty round. */
  settleMs: number;
  /** Stop starting rounds after this long. */
  budgetMs: number;
  /** Parallel sends to APNs / FCM. */
  concurrency: number;
  ttlSeconds: number;
}

export const DEFAULT_OPTIONS: SenderOptions = {
  batchSize: 100,
  maxRounds: 20,
  settleMs: 2500,
  budgetMs: 40000,
  concurrency: 10,
  ttlSeconds: 3600,
};

export interface SenderDependencies {
  configured: boolean;
  transports: Transports;
  options: SenderOptions;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
  rpc: (
    fn: string,
    params: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string } | null }>;
  log?: (message: string) => void;
}

function jsonResponse(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const FALLBACK_BODY: Record<string, string> = {
  comment: 'New comment on your post',
  like: 'New like on your post',
  comment_like: 'New like on your comment',
  new_follower: 'You have a new follower',
  follow_request: 'New follow request',
  follow_accepted: 'Your follow request was accepted',
};

/** What the phone shows for a delivery on a server that sends directly. */
export function contentFor(row: ClaimedDelivery, ttlSeconds: number): PushContent {
  const message = (row.message ?? '').trim();
  const data: Record<string, string> = {
    saker_push: '1',
    saker_type: row.type,
    saker_nid: String(row.notification_id),
  };
  if (row.reference_id) data.saker_ref = String(row.reference_id);
  if (row.actor_id) data.saker_actor = String(row.actor_id);
  return {
    title: 'Saker',
    body: message || FALLBACK_BODY[row.type] || 'New activity',
    data,
    collapseKey: String(row.notification_id),
    ttlSeconds,
  };
}

function report(id: number, outcome: PushOutcome | { outcome: ReportOutcome; error?: string; retryAfterSeconds?: number }): DeliveryReport {
  return {
    id,
    outcome: outcome.outcome,
    error: outcome.error ? outcome.error.slice(0, 200) : null,
    retry_after_seconds: outcome.retryAfterSeconds ?? null,
  };
}

const UNCONFIGURED = (what: string) => ({ outcome: 'skipped_unconfigured' as const, error: `${what} not configured` });

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

async function sendDirect(row: ClaimedDelivery, deps: SenderDependencies): Promise<DeliveryReport> {
  const { transports, options } = deps;
  const content = contentFor(row, options.ttlSeconds);
  try {
    switch (row.provider) {
      case 'apns':
        if (!transports.apns) return report(row.id, UNCONFIGURED('APNs'));
        return report(row.id, await transports.apns.send(row.token, row.environment, content));
      case 'fcm':
        if (!transports.fcm) return report(row.id, UNCONFIGURED('FCM'));
        return report(row.id, await transports.fcm.send(row.token, content));
      default:
        return report(row.id, { outcome: 'failed', error: `unknown provider ${row.provider}` });
    }
  } catch (error) {
    // A transport bug must not leave the row claimed until its lock runs out.
    return report(row.id, {
      outcome: 'retry',
      error: `send threw: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
}

/** Gateway rows: one content-free notice per phone, counting its rows. */
async function sendViaGateway(rows: ClaimedDelivery[], deps: SenderDependencies): Promise<DeliveryReport[]> {
  const gateway = deps.transports.gateway;
  if (!gateway) return rows.map((row) => report(row.id, UNCONFIGURED('push gateway')));
  const byHandle = new Map<string, ClaimedDelivery[]>();
  for (const row of rows) {
    const list = byHandle.get(row.token) ?? [];
    list.push(row);
    byHandle.set(row.token, list);
  }
  const handles = [...byHandle.keys()];
  const reports: DeliveryReport[] = [];
  for (let start = 0; start < handles.length; start += GATEWAY_MAX_NOTICES) {
    const chunk = handles.slice(start, start + GATEWAY_MAX_NOTICES);
    const notices: GatewayNotice[] = chunk.map((handle) => ({
      handle,
      count: Math.min(byHandle.get(handle)!.length, 99),
      type: 'activity',
    }));
    let results: (GatewayNoticeResult & { error?: string })[];
    try {
      results = await gateway.notify(notices);
    } catch (error) {
      results = notices.map(() => ({
        outcome: 'retry' as const,
        error: `gateway threw: ${error instanceof Error ? error.message : String(error)}`,
      }));
    }
    chunk.forEach((handle, index) => {
      const result = results[index] ?? { outcome: 'retry' as const };
      const mapped = gatewayResultToReport(result);
      const error = result.error ?? mapped.error;
      for (const row of byHandle.get(handle)!) {
        reports.push(report(row.id, { ...mapped, error }));
      }
    });
  }
  return reports;
}

export async function deliver(rows: ClaimedDelivery[], deps: SenderDependencies): Promise<DeliveryReport[]> {
  const direct = rows.filter((row) => row.provider !== 'gateway');
  const viaGateway = rows.filter((row) => row.provider === 'gateway');
  const [directReports, gatewayReports] = await Promise.all([
    mapLimit(direct, deps.options.concurrency, (row) => sendDirect(row, deps)),
    viaGateway.length > 0 ? sendViaGateway(viaGateway, deps) : Promise.resolve([]),
  ]);
  return [...directReports, ...gatewayReports];
}

function parseClaim(data: unknown): ClaimedDelivery[] {
  if (!Array.isArray(data)) return [];
  return data.filter((row) =>
    row && typeof row === 'object' && typeof (row as ClaimedDelivery).id === 'number' &&
    typeof (row as ClaimedDelivery).token === 'string'
  ) as ClaimedDelivery[];
}

export async function handleRequest(req: Request, deps: SenderDependencies): Promise<Response> {
  if (req.method !== 'POST') return jsonResponse(405, { error: 'method not allowed' });
  if (!deps.configured) return jsonResponse(503, { error: 'not configured' });

  const secret = req.headers.get('x-push-sender-secret') ?? '';
  if (!secret) return jsonResponse(401, { error: 'unauthorized' });
  const auth = await deps.rpc('push_sender_authorized', { p_token: secret });
  if (auth.error) return jsonResponse(500, { error: 'authorization check failed' });
  if (auth.data !== true) return jsonResponse(401, { error: 'unauthorized' });

  const started = deps.now().getTime();
  const totals: Record<ReportOutcome, number> & { claimed: number; rounds: number } = {
    claimed: 0,
    rounds: 0,
    sent: 0,
    retry: 0,
    failed: 0,
    gone: 0,
    skipped_unconfigured: 0,
  };
  let settled = false;

  while (totals.rounds < deps.options.maxRounds && deps.now().getTime() - started < deps.options.budgetMs) {
    totals.rounds++;
    const claim = await deps.rpc('push_claim', { p_token: secret, p_limit: deps.options.batchSize });
    if (claim.error) {
      deps.log?.(`push_claim failed: ${claim.error.message}`);
      return jsonResponse(500, { error: 'claim failed', ...totals });
    }
    const rows = parseClaim(claim.data);
    if (rows.length === 0) {
      if (settled) break;
      settled = true;
      await deps.sleep(deps.options.settleMs);
      continue;
    }
    settled = false;
    totals.claimed += rows.length;

    const reports = await deliver(rows, deps);
    for (const r of reports) totals[r.outcome]++;
    const result = await deps.rpc('push_report', { p_token: secret, p_results: reports });
    if (result.error) {
      // The rows stay claimed until their lock runs out and are tried again.
      deps.log?.(`push_report failed: ${result.error.message}`);
      return jsonResponse(500, { error: 'report failed', ...totals });
    }
    if (rows.length < deps.options.batchSize) {
      // Nothing more was due a moment ago: settle once, then look again.
      settled = true;
      await deps.sleep(deps.options.settleMs);
    }
  }

  return jsonResponse(200, { ok: true, ...totals });
}
