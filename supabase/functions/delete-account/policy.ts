// Pure request policy for delete-account: the fresh sign-in check and the
// public shape of every error response. No network or Deno APIs, so
// policy_test.ts runs it directly.

/** How long after an interactive sign-in a token may delete its account. */
export const REAUTH_MAX_AGE_SECONDS = 10 * 60;

/** Tolerated clock difference between Auth and this function. */
export const CLOCK_SKEW_SECONDS = 60;

/**
 * The only `amr` method that counts as a fresh sign-in for deletion: the app
 * (and the website) confirm deletion by signing in again with the password.
 *
 * Everything else is refused on purpose:
 * - second factors (`totp`, `mfa/phone`, `mfa/webauthn`) are added to an
 *   EXISTING session, so a stolen access or refresh token could enroll its
 *   own TOTP, verify it and mint a fresh entry;
 * - email possession (`otp`, `magiclink`, `recovery`, `email/signup`,
 *   `invite`) and federated or other sign-ins (`oauth`, `sso/saml`, `web3`,
 *   `phone`) are not what the deletion flow asks for;
 * - `token_refresh`, `anonymous` and `email_change` are never sign-ins.
 *
 * This check ignores the MFA level (`aal`); see docs/release/AUTH_CONFIG.md.
 */
export const FRESH_SIGN_IN_AMR_METHODS: ReadonlySet<string> = new Set([
  'password',
]);

export type ReauthDecision =
  | { ok: true; authenticatedAt: number }
  | { ok: false; code: 'reauth_required' };

type JsonObject = Record<string, unknown>;

function base64UrlDecode(segment: string): string {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/**
 * Reads the claims of a token that Supabase Auth has ALREADY accepted
 * (`auth.getUser(token)` succeeded). This does not verify the signature and
 * must never be the only check.
 */
export function decodeJwtClaims(token: string): JsonObject | null {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const claims = JSON.parse(base64UrlDecode(parts[1]));
    if (typeof claims !== 'object' || claims === null || Array.isArray(claims)) {
      return null;
    }
    return claims as JsonObject;
  } catch (_) {
    return null;
  }
}

/** Latest `password` `amr` timestamp (seconds), or null when none exists. */
export function latestPasswordSignIn(claims: JsonObject): number | null {
  const amr = claims.amr;
  if (!Array.isArray(amr)) return null;
  let latest: number | null = null;
  for (const entry of amr) {
    if (typeof entry !== 'object' || entry === null) continue;
    const method = (entry as JsonObject).method;
    const timestamp = (entry as JsonObject).timestamp;
    if (typeof method !== 'string' || !FRESH_SIGN_IN_AMR_METHODS.has(method)) {
      continue;
    }
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) continue;
    if (latest === null || timestamp > latest) latest = timestamp;
  }
  return latest;
}

/**
 * Decides whether [token] comes from a password sign-in within the last
 * REAUTH_MAX_AGE_SECONDS. The signal is the per-session `amr` `password`
 * timestamp, which Supabase Auth sets when the person signs in and keeps
 * unchanged across token refreshes. `iat` is not used: every refresh issues
 * a new `iat`, so an hour-old session that just refreshed would look fresh.
 */
export function checkRecentSignIn(
  token: string,
  expectedUserId: string,
  nowSeconds: number,
  maxAgeSeconds = REAUTH_MAX_AGE_SECONDS,
): ReauthDecision {
  const refused = { ok: false, code: 'reauth_required' } as const;
  const claims = decodeJwtClaims(token);
  if (!claims || claims.sub !== expectedUserId) return refused;
  if (claims.is_anonymous === true) return refused;
  const signedInAt = latestPasswordSignIn(claims);
  if (signedInAt === null) return refused;
  if (signedInAt > nowSeconds + CLOCK_SKEW_SECONDS) return refused;
  if (nowSeconds - signedInAt > maxAgeSeconds) return refused;
  return { ok: true, authenticatedAt: signedInAt };
}

/**
 * Stage codes a client may see. Anything else (a function name, a database
 * or storage message) is reported as `account_deletion_failed` only.
 */
export const PUBLIC_FAILURE_STAGES: ReadonlySet<string> = new Set([
  'begin_request',
  'verify_completed_auth',
  'restart_request',
  'delete_billing_customer',
  'retire_ai_connections',
  'record_removal_start',
  'delete_storage',
  'verify_storage_deleted',
  'delete_database',
  'delete_auth',
  'verify_auth_deleted',
  'complete_request',
]);

export function publicStage(stage: unknown): string {
  return typeof stage === 'string' && PUBLIC_FAILURE_STAGES.has(stage)
    ? stage
    : 'account_deletion_failed';
}

/** The only body a failed deletion returns: codes, never server text. */
export function deletionFailureBody(
  stage: unknown,
  requestId: string | null,
  externalSystemsUntouched: readonly string[],
): JsonObject {
  return {
    error: 'account_deletion_failed',
    stage: publicStage(stage),
    request_id: requestId,
    external_systems_untouched: [...externalSystemsUntouched],
  };
}
