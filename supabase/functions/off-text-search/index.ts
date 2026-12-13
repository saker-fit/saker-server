import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { createOffTextSearchHandler } from './handler.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')?.trim() ?? '';
const SUPABASE_ANON_KEY =
  Deno.env.get('SUPABASE_ANON_KEY')?.trim() ??
  Deno.env.get('SUPABASE_PUBLISHABLE_KEY')?.trim() ??
  '';

const authClient = SUPABASE_URL && SUPABASE_ANON_KEY
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  : null;

Deno.serve(
  createOffTextSearchHandler({
    userAgent: Deno.env.get('OFF_USER_AGENT')?.trim() || undefined,
    async authenticate(accessToken) {
      if (!authClient) {
        // Not configured is an outage, not a refusal: throw so the handler
        // does not remember the token as refused (BE4-02).
        console.log(JSON.stringify({ event: 'off_text_search_auth_result', authSucceeded: false, reason: 'missing_supabase_env' }));
        throw new Error('auth_unavailable');
      }
      // Auth checks the signature, expiry and that the session still exists.
      const { data, error } = await authClient.auth.getUser(accessToken);
      if (error) {
        // BE4-02: only 401/403 mean Auth refused the token. 429 (Auth rate
        // limit), 408, other 4xx, 5xx and network errors are thrown so the
        // handler never remembers a valid token as refused.
        if (error.status === 401 || error.status === 403) {
          console.log(JSON.stringify({ event: 'off_text_search_auth_result', authSucceeded: false }));
          return null;
        }
        console.log(JSON.stringify({ event: 'off_text_search_auth_result', authSucceeded: false, reason: 'auth_unavailable' }));
        throw new Error('auth_unavailable');
      }
      const userId = data.user?.id ?? null;
      if (userId === null) {
        console.log(JSON.stringify({ event: 'off_text_search_auth_result', authSucceeded: false, reason: 'auth_unavailable' }));
        throw new Error('auth_unavailable');
      }
      console.log(JSON.stringify({ event: 'off_text_search_auth_result', authSucceeded: true }));
      return userId;
    },
  }),
);
