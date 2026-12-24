import 'jsr:@supabase/functions-js@2.120.0/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2.120.0';
import { createMedalWorkerHandler } from './handler.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')?.trim() ?? '';
// Injected by Supabase into Edge Functions; never sent to the worker or logged.
const SUPABASE_SERVICE_ROLE_KEY =
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim() ?? '';

const service = SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY
  ? createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  : null;

Deno.serve(
  createMedalWorkerHandler({
    configured: service !== null,
    async rpc(fn, params) {
      const { data, error, status } = await service!.rpc(fn, params);
      return { data, error, status };
    },
  }),
);
