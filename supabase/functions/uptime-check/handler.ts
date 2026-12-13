// uptime-check: requests Saker's public endpoints and emails the operator
// when one goes down or comes back.
//
// Called every 5 minutes by pg_cron through pg_net (migration
// 20261211193138_uptime_check.sql). The request must carry the Vault secret
// in `x-uptime-check-secret`; the database checks it (this function holds no
// copy) before any endpoint is fetched.
//
// An endpoint counts as down only when two attempts, a few seconds apart,
// both fail (timeout, network error, or a non-2xx answer after redirects).

export interface UptimeTarget {
  name: string;
  url: string;
}

export const DEFAULT_TARGETS: UptimeTarget[] = [
  { name: 'Website (saker.fit)', url: 'https://saker.fit/' },
  { name: 'App (app.saker.fit)', url: 'https://app.saker.fit/' },
  { name: 'Arena (arena.saker.fit)', url: 'https://arena.saker.fit/' },
  { name: 'API (api.saker.fit)', url: 'https://api.saker.fit/healthz' },
];

export interface CheckResult {
  target: string;
  up: boolean;
  http_status: number | null;
  error: string | null;
}

export interface Change extends CheckResult {
  previous_since: string | null;
}

export interface UptimeConfig {
  resendApiKey: string;
  to: string;
  from: string;
  targets: UptimeTarget[];
  timeoutMs: number;
  retryDelayMs: number;
}

export interface UptimeDependencies {
  config: UptimeConfig;
  configured: boolean;
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
  rpc: (
    fn: string,
    params: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string } | null }>;
}

const RESEND_ENDPOINT = 'https://api.resend.com/emails';

function jsonResponse(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function attempt(
  target: UptimeTarget,
  deps: UptimeDependencies,
): Promise<CheckResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.config.timeoutMs);
  try {
    const res = await deps.fetch(target.url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': 'SakerUptimeCheck/1.0' },
    });
    // Drain the body so the connection is released.
    await res.body?.cancel();
    return {
      target: target.name,
      up: res.ok,
      http_status: res.status,
      error: res.ok ? null : `HTTP ${res.status}`,
    };
  } catch (error) {
    const aborted = error instanceof DOMException && error.name === 'AbortError';
    return {
      target: target.name,
      up: false,
      http_status: null,
      error: aborted
        ? `No answer within ${Math.round(deps.config.timeoutMs / 1000)} s`
        : (error instanceof Error ? error.message : String(error)).slice(0, 300),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function checkTarget(
  target: UptimeTarget,
  deps: UptimeDependencies,
): Promise<CheckResult> {
  const first = await attempt(target, deps);
  if (first.up) return first;
  await deps.sleep(deps.config.retryDelayMs);
  return attempt(target, deps);
}

function formatDuration(fromIso: string | null, to: Date): string | null {
  if (!fromIso) return null;
  const ms = to.getTime() - Date.parse(fromIso);
  if (!Number.isFinite(ms) || ms < 0) return null;
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${minutes % 60} min`;
}

export function buildEmail(changes: Change[], config: UptimeConfig, now: Date) {
  const down = changes.filter((c) => !c.up);
  const up = changes.filter((c) => c.up);
  const names = (list: Change[]) => list.map((c) => c.target).join(', ');
  const subject = down.length > 0
    ? `Saker down: ${names(down)}`
    : `Saker back up: ${names(up)}`;
  const lines = [`Saker uptime check at ${now.toISOString()} (UTC).`, ''];
  for (const c of down) {
    lines.push(`DOWN  ${c.target}: ${c.error ?? 'no answer'}`);
  }
  for (const c of up) {
    const was = formatDuration(c.previous_since, now);
    lines.push(`UP    ${c.target}${was ? ` (was down about ${was})` : ''}`);
  }
  lines.push(
    '',
    'Checked every 5 minutes from Supabase. You get one email when an',
    'endpoint goes down and one when it comes back.',
  );
  return { from: config.from, to: [config.to], subject, text: lines.join('\n') };
}

// The alert email did not go out, so put each changed target back in its
// previous state. The next run then sees the same change again and retries
// the email, instead of the alert being lost because the new state was
// already stored. (The rollback restarts that target's `since`, so a later
// "back up" email can understate how long it was down.)
async function keepAlertPending(
  token: string,
  changes: Change[],
  deps: UptimeDependencies,
): Promise<void> {
  const rollback = changes.map((c) => ({
    target: c.target,
    up: !c.up,
    http_status: null,
    error: 'alert email not sent yet; retrying next run',
  }));
  const res = await deps.rpc('uptime_record', {
    p_token: token,
    p_results: rollback,
  });
  if (res.error) {
    console.error('uptime-check: could not keep the alert pending',
      res.error.message);
  }
}

export async function handleRequest(
  req: Request,
  deps: UptimeDependencies,
): Promise<Response> {
  if (req.method !== 'POST') {
    return jsonResponse(405, { error: 'method_not_allowed' });
  }
  if (!deps.configured) {
    return jsonResponse(503, { error: 'not_configured' });
  }

  const token = req.headers.get('x-uptime-check-secret') ?? '';
  if (!token) return jsonResponse(401, { error: 'unauthorized' });
  const auth = await deps.rpc('uptime_check_authorized', { p_token: token });
  if (auth.error) {
    console.error('uptime-check: authorization check failed', auth.error.message);
    return jsonResponse(503, { error: 'auth_check_failed' });
  }
  if (auth.data !== true) return jsonResponse(401, { error: 'unauthorized' });

  const results = await Promise.all(
    deps.config.targets.map((t) => checkTarget(t, deps)),
  );

  const recorded = await deps.rpc('uptime_record', {
    p_token: token,
    p_results: results,
  });
  if (recorded.error) {
    console.error('uptime-check: could not record results', recorded.error.message);
    return jsonResponse(500, { error: 'record_failed', results });
  }
  const changes = Array.isArray(recorded.data) ? (recorded.data as Change[]) : [];

  let emailed = false;
  if (changes.length > 0) {
    if (!deps.config.resendApiKey || !deps.config.to || !deps.config.from) {
      console.error('uptime-check: state changed but email is not configured');
    } else {
      const now = deps.now();
      try {
        const res = await deps.fetch(RESEND_ENDPOINT, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${deps.config.resendApiKey}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': `uptime-${now.toISOString().slice(0, 16)}`,
          },
          body: JSON.stringify(buildEmail(changes, deps.config, now)),
        });
        emailed = res.ok;
        if (!res.ok) {
          console.error('uptime-check: Resend rejected the email', res.status);
        }
      } catch (error) {
        console.error('uptime-check: Resend request failed',
          error instanceof Error ? error.message : String(error));
      }
    }
    if (!emailed) await keepAlertPending(token, changes, deps);
  }

  return jsonResponse(200, { ok: true, results, changes, emailed });
}
