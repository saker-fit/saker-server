// notify-content-report: emails the operator when a content report is filed.
//
// Called only by the database: the AFTER INSERT trigger on
// public.content_reports (migration 20261113100500_content_report_email.sql)
// queues a pg_net POST here with the report's id, target type, target id,
// reason, reporter id and created time. The function sends one plain-text
// email through Resend and returns.
//
// Authentication: the request must carry the shared secret in the
// `x-report-notify-secret` header. The database reads it from the Vault
// secret `content_report_notify_secret`; this function reads the same value
// from REPORT_NOTIFY_SHARED_SECRET. pg_net sends no user JWT, so deploy with
// gateway JWT verification off:
//   supabase functions deploy notify-content-report --no-verify-jwt
//
// Function secrets (set with `supabase secrets set`, never in the repo):
//   REPORT_NOTIFY_SHARED_SECRET  shared secret (also in Vault, see above)
//   RESEND_API_KEY               Resend API key
//   REPORT_NOTIFY_TO             operator address that receives the email
//   REPORT_NOTIFY_FROM           verified Resend sender, e.g.
//                                "Saker Reports <reports@saker.fit>"
import 'jsr:@supabase/functions-js@2.120.0/edge-runtime.d.ts';

const RESEND_ENDPOINT = 'https://api.resend.com/emails';
const TARGET_TYPES = new Set([
  'post',
  'comment',
  'user_profile',
  // Posts and comments from people on other Saker servers
  // (saker_fed.reports, migration 20261210100000).
  'remote_post',
  'remote_comment',
  // Club names and descriptions, and club posts (migration 20261212140000).
  'club',
  'club_post',
  // Events members add to Event Passport (migration 20261226131000).
  'member_event',
]);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type JsonObject = Record<string, unknown>;

export interface NotifyConfig {
  sharedSecret: string;
  resendApiKey: string;
  to: string;
  from: string;
}

export interface ContentReportNotice {
  reportId: string;
  targetType: string;
  targetId: string;
  reason: string;
  reporterUserId: string;
  createdAt: string;
}

/** Injectable collaborators so the handler can be tested without network. */
export interface NotifyDependencies {
  config: NotifyConfig;
  fetch: typeof fetch;
}

function env(name: string): string {
  return Deno.env.get(name)?.trim() ?? '';
}

export function configFromEnv(): NotifyConfig {
  return {
    sharedSecret: env('REPORT_NOTIFY_SHARED_SECRET'),
    resendApiKey: env('RESEND_API_KEY'),
    to: env('REPORT_NOTIFY_TO'),
    from: env('REPORT_NOTIFY_FROM'),
  };
}

function jsonResponse(status: number, body: JsonObject): Response {
  return new Response(JSON.stringify(body), {
    status,
    // No CORS: only the database (pg_net) calls this function.
    headers: {
      'Content-Type': 'application/json',
    },
  });
}

/** Compares two strings without an early exit on the first difference. */
export function secretsMatch(provided: string, expected: string): boolean {
  const encoder = new TextEncoder();
  const a = encoder.encode(provided);
  const b = encoder.encode(expected);
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index++) {
    diff |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return diff === 0 && expected.length > 0;
}

function requiredString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) return null;
  return trimmed;
}

/** Validates the trigger payload; null when any field is missing or odd. */
export function parseNotice(payload: unknown): ContentReportNotice | null {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return null;
  }
  const body = payload as JsonObject;
  const reportId = requiredString(body.report_id, 64);
  const targetType = requiredString(body.target_type, 32);
  const targetId = requiredString(body.target_id, 64);
  const reason = requiredString(body.reason, 64);
  const reporterUserId = requiredString(body.reporter_user_id, 64);
  const createdAt = requiredString(body.created_at, 64);
  if (
    !reportId || !UUID_PATTERN.test(reportId) ||
    !targetType || !TARGET_TYPES.has(targetType) ||
    !targetId || !UUID_PATTERN.test(targetId) ||
    !reason || !/^[a-z_]+$/.test(reason) ||
    !reporterUserId || !UUID_PATTERN.test(reporterUserId) ||
    !createdAt || Number.isNaN(Date.parse(createdAt))
  ) {
    return null;
  }
  return { reportId, targetType, targetId, reason, reporterUserId, createdAt };
}

export function buildEmail(notice: ContentReportNotice, config: NotifyConfig) {
  const subject = `Saker report: ${notice.reason} on ${notice.targetType}`;
  const text = [
    'A new content report was filed in Saker.',
    '',
    `Report ID:   ${notice.reportId}`,
    `Target type: ${notice.targetType}`,
    `Target ID:   ${notice.targetId}`,
    `Reason:      ${notice.reason}`,
    `Reporter ID: ${notice.reporterUserId}`,
    `Created:     ${notice.createdAt}`,
    '',
    notice.targetType.startsWith('remote_')
      ? 'It is about someone on another Saker server. Review it at ' +
        'saker.fit/ops/reports under "Reports from other servers".'
      : 'Review it in the moderation queue (public.content_reports).',
  ].join('\n');
  return {
    from: config.from,
    to: [config.to],
    subject,
    text,
  };
}

export async function handleRequest(
  req: Request,
  deps: NotifyDependencies,
): Promise<Response> {
  if (req.method !== 'POST') {
    return jsonResponse(405, { error: 'method_not_allowed' });
  }

  const { config } = deps;
  if (!config.sharedSecret) {
    // Never accept a call when the secret is unset.
    return jsonResponse(503, { error: 'not_configured' });
  }

  const provided = req.headers.get('x-report-notify-secret') ?? '';
  if (!secretsMatch(provided, config.sharedSecret)) {
    return jsonResponse(401, { error: 'unauthorized' });
  }

  if (!config.resendApiKey || !config.to || !config.from) {
    return jsonResponse(503, { error: 'not_configured' });
  }

  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return jsonResponse(400, { error: 'invalid_json' });
  }

  const notice = parseNotice(payload);
  if (!notice) {
    return jsonResponse(400, { error: 'invalid_payload' });
  }

  let resendResponse: Response;
  try {
    resendResponse = await deps.fetch(RESEND_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.resendApiKey}`,
        'Content-Type': 'application/json',
        // One email per report even if the request is ever delivered twice.
        'Idempotency-Key': `content-report-${notice.reportId}`,
      },
      body: JSON.stringify(buildEmail(notice, config)),
    });
  } catch (error) {
    console.error('notify-content-report: Resend request failed', {
      reportId: notice.reportId,
      error: error instanceof Error ? error.message : String(error),
    });
    return jsonResponse(502, { error: 'email_failed' });
  }

  if (!resendResponse.ok) {
    console.error('notify-content-report: Resend rejected the email', {
      reportId: notice.reportId,
      status: resendResponse.status,
    });
    return jsonResponse(502, { error: 'email_failed' });
  }

  return jsonResponse(200, { ok: true, report_id: notice.reportId });
}

if (import.meta.main) {
  Deno.serve((req: Request) =>
    handleRequest(req, { config: configFromEnv(), fetch })
  );
}
