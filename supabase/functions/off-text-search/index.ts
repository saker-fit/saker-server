import 'jsr:@supabase/functions-js@2.120.0/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2.120.0';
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

// Writes only what this function read from Open Food Facts itself.
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim() ?? '';
const service = SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY
  ? createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  : null;
/** A shared food is read from Open Food Facts again when a scan finds it older than this. */
const SHARED_FOOD_FRESH_MS = 30 * 24 * 60 * 60 * 1000;

function sharedFoodError(step: string, code: string): never {
  console.log(JSON.stringify({ event: 'off_text_search_share_failed', step, code }));
  throw new Error('shared_foods_unavailable');
}

Deno.serve(
  createOffTextSearchHandler({
    userAgent: Deno.env.get('OFF_USER_AGENT')?.trim() || undefined,
    async searchRestaurants(accessToken, query) {
      if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return [];
      // The caller's own token, so the read runs as that signed-in user
      // under the same row level security as the app's direct food search.
      const client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: { autoRefreshToken: false, persistSession: false },
        global: { headers: { Authorization: `Bearer ${accessToken}` } },
      });
      const { data, error } = await client.rpc('search_restaurant_foods', { p_query: query });
      if (error) {
        console.log(JSON.stringify({ event: 'off_text_search_restaurants_failed', code: error.code }));
        return [];
      }
      return Array.isArray(data) ? data : [];
    },
    sharedFoods: service
      ? {
        async wants(barcode) {
          const { data, error } = await service.from('food_cache')
            .select('is_shared,is_verified,is_quarantined,last_synced')
            .eq('barcode', barcode).maybeSingle();
          if (error) sharedFoodError('read', error.code);
          if (!data) return true;
          if (data.is_verified || data.is_quarantined) return false;
          return !data.is_shared ||
            Date.now() - Date.parse(data.last_synced) > SHARED_FOOD_FRESH_MS;
        },
        async store(rows) {
          const { error } = await service.rpc('share_open_food_facts_foods', { p_items: rows });
          if (error) sharedFoodError('store', error.code);
        },
      }
      : undefined,
    // deno-lint-ignore no-explicit-any
    waitUntil: (work) => (globalThis as any).EdgeRuntime?.waitUntil(work),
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
