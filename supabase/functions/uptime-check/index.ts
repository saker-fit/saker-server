import 'jsr:@supabase/functions-js@2.120.0/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2.120.0';
import { DEFAULT_TARGETS, handleRequest } from './handler.ts';

// Function secrets (set with `supabase secrets set`, never in the repo):
//   RESEND_API_KEY      shared with notify-content-report
//   UPTIME_ALERT_TO     optional; falls back to REPORT_NOTIFY_TO
//   UPTIME_ALERT_FROM   optional; falls back to "Saker Uptime <alerts@saker.fit>"
function env(name: string): string {
  return Deno.env.get(name)?.trim() ?? '';
}

const SUPABASE_URL = env('SUPABASE_URL');
// Injected by Supabase into Edge Functions; never logged.
const SUPABASE_SERVICE_ROLE_KEY = env('SUPABASE_SERVICE_ROLE_KEY');

const service = SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY
  ? createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  : null;

Deno.serve((req: Request) =>
  handleRequest(req, {
    configured: service !== null,
    config: {
      resendApiKey: env('RESEND_API_KEY'),
      to: env('UPTIME_ALERT_TO') || env('REPORT_NOTIFY_TO'),
      from: env('UPTIME_ALERT_FROM') || 'Saker Uptime <alerts@saker.fit>',
      targets: DEFAULT_TARGETS,
      timeoutMs: 15000,
      retryDelayMs: 5000,
    },
    fetch,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => new Date(),
    async rpc(fn, params) {
      const { data, error } = await service!.rpc(fn, params);
      return { data, error: error ? { message: error.message } : null };
    },
  })
);
