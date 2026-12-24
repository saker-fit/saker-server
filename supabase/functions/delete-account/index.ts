import 'jsr:@supabase/functions-js@2.120.0/edge-runtime.d.ts';
import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2.120.0';
import { createDeleteAccountHandler } from './handler.ts';
import {
  type BillingCustomerDeleter,
  createRevenueCatCustomerDeleter,
} from './revenuecat.ts';
import {
  type AiConnectionRetirer,
  createRedisAiConnectionRetirer,
} from './ai_connections.ts';
import { createGarminLinkForgetter } from './garmin.ts';
import { createAppleTokenRevoker } from './apple_sign_in.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')?.trim() ?? '';
const SUPABASE_ANON_KEY =
  Deno.env.get('SUPABASE_ANON_KEY')?.trim() ??
  Deno.env.get('SUPABASE_PUBLISHABLE_KEY')?.trim() ??
  '';
const SUPABASE_SERVICE_ROLE_KEY =
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim() ?? '';

// Saker Pro: the RevenueCat secret (sk_) key, the same one the Saker API uses.
// Unset means no RevenueCat customer is deleted (recorded as not_configured).
const REVENUECAT_SECRET_API_KEY =
  Deno.env.get('REVENUECAT_SECRET_API_KEY')?.trim() ?? '';

function billingCustomer(): BillingCustomerDeleter | null {
  if (!REVENUECAT_SECRET_API_KEY) return null;
  try {
    return createRevenueCatCustomerDeleter(REVENUECAT_SECRET_API_KEY);
  } catch (_) {
    // A malformed key must fail deletions loudly, not skip RevenueCat.
    return {
      deleteCustomer: () =>
        Promise.reject(new Error('revenuecat_delete_failed:bad_secret_key')),
    };
  }
}

// Connect AI: the website's connection store (Upstash REST URL and its
// read/write token), the same pair the website reads. Selected as a pair,
// like the website: the marketplace names win when either is set.
const marketplaceRedis =
  Deno.env.get('CONNECT_AI_KV_REST_API_URL') !== undefined ||
  Deno.env.get('CONNECT_AI_KV_REST_API_TOKEN') !== undefined;
const CONNECT_AI_STORE_URL = (marketplaceRedis
  ? Deno.env.get('CONNECT_AI_KV_REST_API_URL')
  : Deno.env.get('CONNECT_AI_REDIS_URL'))?.trim() ?? '';
const CONNECT_AI_STORE_TOKEN = (marketplaceRedis
  ? Deno.env.get('CONNECT_AI_KV_REST_API_TOKEN')
  : Deno.env.get('CONNECT_AI_REDIS_TOKEN'))?.trim() ?? '';

function aiConnections(): AiConnectionRetirer | null {
  if (!CONNECT_AI_STORE_URL && !CONNECT_AI_STORE_TOKEN) return null;
  try {
    return createRedisAiConnectionRetirer(
      CONNECT_AI_STORE_URL,
      CONNECT_AI_STORE_TOKEN,
    );
  } catch (_) {
    // A half-set or malformed pair must fail deletions that need it, loudly.
    return {
      retire: () =>
        Promise.reject(new Error('ai_cleanup_failed:bad_store_config')),
    };
  }
}

function createAuthClient(): SupabaseClient {
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

function createServiceClient(): SupabaseClient {
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

Deno.serve(
  createDeleteAccountHandler({
    configured: Boolean(
      SUPABASE_URL && SUPABASE_ANON_KEY && SUPABASE_SERVICE_ROLE_KEY,
    ),
    async authenticate(accessToken) {
      // Auth checks the signature, expiry and that the session still exists.
      const { data, error } = await createAuthClient().auth.getUser(
        accessToken,
      );
      if (error || !data.user?.id) return null;
      return { userId: data.user.id };
    },
    serviceClient: createServiceClient,
    nowSeconds: () => Math.floor(Date.now() / 1000),
    billingCustomer: billingCustomer(),
    aiConnections: aiConnections(),
    // Saker Cloud only: the origin of the Saker API, which holds the Garmin keys.
    garminLink: createGarminLinkForgetter(
      Deno.env.get('SAKER_API_ORIGIN')?.trim() ?? '',
    ),
    // Sign in with Apple: the key made under Certificates, Identifiers &
    // Profiles > Keys. Unset means Saker's access at Apple is not ended.
    appleTokens: createAppleTokenRevoker({
      teamId: Deno.env.get('APPLE_SIGN_IN_TEAM_ID')?.trim() ?? '',
      keyId: Deno.env.get('APPLE_SIGN_IN_KEY_ID')?.trim() ?? '',
      privateKey: Deno.env.get('APPLE_SIGN_IN_PRIVATE_KEY')?.trim() ?? '',
      clientId: Deno.env.get('APPLE_SIGN_IN_CLIENT_ID')?.trim() ??
        'com.sakerpro.sakerPro',
    }),
  }),
);
