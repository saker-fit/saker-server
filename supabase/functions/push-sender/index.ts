import 'jsr:@supabase/functions-js@2.120.0/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2.120.0';
import { DEFAULT_OPTIONS, handleRequest } from './handler.ts';
import { createTransports } from './transports.ts';

// Function secrets (set with `supabase secrets set` or the Community Server's
// .env, never in the repo). Every one is optional; see
// docs/release/PUSH_NOTIFICATION_KEYS.md.
//   APNS_KEY_P8, APNS_KEY_ID, APNS_TEAM_ID, APNS_BUNDLE_ID   iPhone
//   FCM_SERVICE_ACCOUNT_JSON                                 Android (Play)
//   PUSH_GATEWAY_URL, PUSH_SERVER_ORIGIN, PUSH_GATEWAY_API_KEY
//                                                            self-hosted only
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

// Built once per worker so the APNs provider token and the FCM access token
// are reused across wakes.
const transports = createTransports(env, fetch, () => new Date());

Deno.serve((req: Request) =>
  handleRequest(req, {
    configured: service !== null,
    transports,
    options: DEFAULT_OPTIONS,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => new Date(),
    log: (message) => console.warn(message),
    async rpc(fn, params) {
      const { data, error } = await service!.rpc(fn, params);
      return { data, error: error ? { message: error.message } : null };
    },
  })
);
