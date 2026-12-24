import type { DelegationConfig } from './delegation.js';
import { aiReadCapabilities, semanticCapabilities } from './semantic.js';
import { isIP } from 'node:net';

import { decodeJwt, decodeProtectedHeader } from 'jose';

import {
  defaultPullLimit,
  maximumPullLimit,
  maximumPushOperations,
  minimumClientVersion,
  retentionDays,
  syncDomains,
  syncProtocolVersion,
  type SakerDiscoveryDocument,
  type SakerInstanceDocument,
} from './protocol.js';

const canonicalUuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const maximumSupabaseApiKeyLength = 4096;
const maximumSyncCanarySubjects = 100;

function delegationConfiguration(
  env: NodeJS.ProcessEnv,
  api: URL,
  primary: URL,
): Pick<SakerApiConfig, 'delegation'> {
  if (env.SAKER_DELEGATION_ENABLED !== 'true') {
    if (
      env.SAKER_DELEGATION_ENABLED !== undefined &&
      env.SAKER_DELEGATION_ENABLED !== 'false'
    )
      throw new Error('Invalid delegation switch');
    return {};
  }
  const issuer = requireHttpsUrl(
    env.SAKER_DELEGATION_ISSUER,
    'SAKER_DELEGATION_ISSUER',
    false,
  );
  const jwksUrl = requireHttpsUrl(
    env.SAKER_DELEGATION_JWKS_URL,
    'SAKER_DELEGATION_JWKS_URL',
    false,
  );
  if (issuer.origin === primary.origin || jwksUrl.origin !== issuer.origin)
    throw new Error('Delegation requires independent website keys');
  if (!env.SAKER_SEMANTIC_DATABASE_URL)
    throw new Error('Delegated storage is required');
  const singleUse = env.SAKER_DELEGATION_SINGLE_USE_JTI;
  if (singleUse !== undefined && singleUse !== 'true' && singleUse !== 'false')
    throw new Error('Invalid delegation single-use switch');
  return {
    delegation: Object.freeze({
      issuer: issuer.toString().replace(/\/$/, ''),
      audience: api.toString().replace(/\/$/, ''),
      jwksUrl,
      // B7-07: on by default (the website mints a fresh delegation for every API call);
      // SAKER_DELEGATION_SINGLE_USE_JTI=false is the explicit opt-out.
      ...(singleUse === 'false' ? {} : { singleUseJti: true }),
    }),
  };
}

export interface SakerApiConfig {
  readonly plannerWritesEnabled?: boolean;
  readonly changesEnabled?: boolean;
  readonly delegation?: DelegationConfig;
  readonly host: string;
  readonly semanticReadsEnabled?: boolean;
  readonly aiReadsEnabled?: boolean;
  /** PROG-04: off unless SAKER_PROGRESSION_ENABLED=true. */
  readonly progressionEnabled?: boolean;
  /** A self-hosted server that also serves the website (SAKER_WEBSITE_ENABLED=true). */
  readonly websiteEnabled?: boolean;
  readonly port: number;
  readonly instanceId: string;
  readonly canonicalOrigin: URL;
  readonly apiBaseUri: URL;
  readonly authIssuer: URL;
  readonly authAudience: string;
  readonly supabasePublishableKey: string;
  readonly accountSetup?: Readonly<{
    operatorName: string;
    privacyNotice: string;
    supportContact: string;
  }>;
  readonly syncCanarySubjects: readonly string[];
  /**
   * Optional on the shared interface so characterized test/application
   * configurations that do not construct a store can remain source-compatible.
   * `loadConfig` always supplies this value.
   */
  readonly syncStore?: SyncStoreConfig;
  readonly minimumClientVersion: number;
  readonly trustedProxyAddresses: readonly string[] | false;
  /**
   * A self-hosted server whose sign-ups need an invite code. The app then asks
   * for the code on its sign-up screen (capability signup_invite_v1).
   */
  readonly signupInviteRequired?: boolean;
}

export type SyncStoreConfig =
  | Readonly<{ kind: 'unavailable' }>
  | Readonly<{ kind: 'supabase_postgrest'; restUrl: URL }>;

export interface LoadedSakerApiConfig extends SakerApiConfig {
  readonly syncStore: SyncStoreConfig;
}

export function loadConfig(
  environment: NodeJS.ProcessEnv = process.env,
): LoadedSakerApiConfig {
  const canonicalOrigin = requireHttpsUrl(
    environment.SAKER_CANONICAL_ORIGIN,
    'SAKER_CANONICAL_ORIGIN',
    true,
  );
  const apiBaseUri = requireHttpsUrl(
    environment.SAKER_API_BASE_URI,
    'SAKER_API_BASE_URI',
    false,
  );
  const authIssuer = requireHttpsUrl(
    environment.SAKER_AUTH_ISSUER,
    'SAKER_AUTH_ISSUER',
    false,
  );
  const instanceId = requireText(
    environment.SAKER_INSTANCE_ID,
    'SAKER_INSTANCE_ID',
  );
  if (!canonicalUuid.test(instanceId)) {
    throw new Error('SAKER_INSTANCE_ID must be a canonical lowercase UUID.');
  }
  const supabasePublishableKey = requirePublishableKey(
    environment.SAKER_SUPABASE_PUBLISHABLE_KEY,
  );

  const accountSetup = parseAccountSetup(environment);

  const signupInvite = environment.SAKER_SIGNUP_INVITE_ONLY?.trim() ?? 'false';
  if (!['true', 'false', ''].includes(signupInvite)) {
    throw new Error('SAKER_SIGNUP_INVITE_ONLY must be true or false.');
  }

  return Object.freeze({
    ...(accountSetup ? { accountSetup } : {}),
    ...(signupInvite === 'true' ? { signupInviteRequired: true } : {}),
    host: nonEmptyOrDefault(environment.SAKER_API_HOST, '0.0.0.0'),
    port: parsePort(environment.SAKER_API_PORT),
    instanceId,
    semanticReadsEnabled: parseSemanticEnabled(
      environment.SAKER_SEMANTIC_READS_ENABLED,
    ),
    plannerWritesEnabled: parseSemanticEnabled(
      environment.SAKER_PLANNER_WRITES_ENABLED,
    ),
    changesEnabled: parseSemanticEnabled(environment.SAKER_CHANGES_ENABLED),
    aiReadsEnabled: parseSemanticEnabled(environment.SAKER_AI_READS_ENABLED),
    progressionEnabled: parseSemanticEnabled(
      environment.SAKER_PROGRESSION_ENABLED,
    ),
    websiteEnabled: parseSemanticEnabled(environment.SAKER_WEBSITE_ENABLED),
    ...delegationConfiguration(environment, apiBaseUri, authIssuer),
    canonicalOrigin,
    apiBaseUri,
    authIssuer,
    authAudience: nonEmptyOrDefault(
      environment.SAKER_AUTH_AUDIENCE,
      'authenticated',
    ),
    supabasePublishableKey,
    syncCanarySubjects: parseSyncCanarySubjects(
      environment.SAKER_SYNC_CANARY_SUBJECTS,
    ),
    syncStore: parseSyncStoreConfig(
      environment.SAKER_SYNC_STORE,
      environment.SAKER_SUPABASE_REST_URL,
      authIssuer,
    ),
    minimumClientVersion,
    trustedProxyAddresses: parseTrustedProxyAddresses(
      environment.SAKER_TRUST_PROXY_CIDRS,
    ),
  });
}

function parseSyncCanarySubjects(value: string | undefined): readonly string[] {
  const normalized = value?.trim();
  if (normalized === undefined || normalized.length === 0) {
    return Object.freeze([]);
  }

  const subjects = normalized.split(',').map((subject) => subject.trim());
  if (
    subjects.length > maximumSyncCanarySubjects ||
    subjects.some((subject) => !canonicalUuid.test(subject)) ||
    new Set(subjects).size !== subjects.length
  ) {
    throw new Error(
      'SAKER_SYNC_CANARY_SUBJECTS must contain 1 through 100 unique canonical lowercase UUIDs.',
    );
  }
  return Object.freeze(subjects);
}

function parseSyncStoreConfig(
  storeValue: string | undefined,
  restUrlValue: string | undefined,
  authIssuer: URL,
): SyncStoreConfig {
  const store = nonEmptyOrDefault(storeValue, 'unavailable');
  if (store === 'unavailable') {
    return Object.freeze({ kind: 'unavailable' });
  }
  if (store !== 'supabase_postgrest') {
    throw new Error(
      'SAKER_SYNC_STORE must be unavailable or supabase_postgrest.',
    );
  }

  const restUrl = requireHttpsUrl(
    restUrlValue,
    'SAKER_SUPABASE_REST_URL',
    false,
  );
  if (restUrl.pathname !== '/rest/v1' && restUrl.pathname !== '/rest/v1/') {
    throw new Error(
      'SAKER_SUPABASE_REST_URL must end with the unambiguous /rest/v1 Data API path.',
    );
  }
  if (restUrl.origin !== authIssuer.origin) {
    throw new Error(
      'SAKER_SUPABASE_REST_URL must use the same origin as SAKER_AUTH_ISSUER.',
    );
  }
  restUrl.pathname = '/rest/v1/';
  return Object.freeze({ kind: 'supabase_postgrest', restUrl });
}

function parseAccountSetup(
  environment: NodeJS.ProcessEnv,
): SakerApiConfig['accountSetup'] {
  const enabled = environment.SAKER_ACCOUNT_SETUP_ENABLED?.trim() ?? 'false';
  if (enabled === 'false') return undefined;
  if (enabled !== 'true')
    throw new Error('SAKER_ACCOUNT_SETUP_ENABLED must be true or false.');
  const text = (name: string, maximum: number): string => {
    const value = requireText(environment[name], name);
    if (
      Buffer.byteLength(value, 'utf8') > maximum ||
      Array.from(value).some((character) => {
        const point = character.charCodeAt(0);
        return (
          (point < 32 && ![9, 10, 13].includes(point)) ||
          (point >= 127 && point <= 159) ||
          (point >= 0x202a && point <= 0x202e) ||
          (point >= 0x2066 && point <= 0x2069)
        );
      })
    ) {
      throw new Error(`${name} contains unsupported text.`);
    }
    return value;
  };
  return Object.freeze({
    operatorName: text('SAKER_OPERATOR_NAME', 120),
    privacyNotice: text('SAKER_PRIVACY_NOTICE', 4096),
    supportContact: text('SAKER_SUPPORT_CONTACT', 512),
  });
}

function requirePublishableKey(value: string | undefined): string {
  const key = requireText(value, 'SAKER_SUPABASE_PUBLISHABLE_KEY');
  if (key.length > maximumSupabaseApiKeyLength) {
    throw new Error('SAKER_SUPABASE_PUBLISHABLE_KEY is too long.');
  }
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) return key;

  if (key.startsWith('sb_secret_')) {
    throw new Error(
      'SAKER_SUPABASE_PUBLISHABLE_KEY must not contain an elevated Supabase secret key.',
    );
  }

  try {
    const header = decodeProtectedHeader(key);
    const claims = decodeJwt(key);
    if (header.alg === 'HS256' && claims.role === 'anon') return key;
  } catch {
    // Fall through to the same non-sensitive configuration error.
  }
  throw new Error(
    'SAKER_SUPABASE_PUBLISHABLE_KEY must be an sb_publishable_ key or a legacy anon-role JWT.',
  );
}

export function discoveryDocument(
  config: SakerApiConfig,
  additionalCapabilities: readonly string[] = [],
): SakerDiscoveryDocument {
  return Object.freeze({
    ...(config.accountSetup
      ? {
          account_setup: Object.freeze({
            schema_version: 1 as const,
            auth_public_key: requirePublishableKey(
              config.supabasePublishableKey,
            ),
            operator_name: config.accountSetup.operatorName,
            privacy_notice: config.accountSetup.privacyNotice,
            support_contact: config.accountSetup.supportContact,
          }),
        }
      : {}),
    discovery_version: 1,
    instance_id: config.instanceId,
    canonical_origin: config.canonicalOrigin.origin,
    api_base_uri: config.apiBaseUri.toString().replace(/\/$/, ''),
    supported_api_versions: [1] as const,
    auth_issuer: config.authIssuer.toString().replace(/\/$/, ''),
    capabilities: Object.freeze([
      'device_registration_v1',
      'sync_snapshot_v1',
      'sync_v1',
      'sync_weight_v1',
      'sync_water_v1',
      ...(config.semanticReadsEnabled === true ? semanticCapabilities : []),
      ...(config.semanticReadsEnabled === true && config.aiReadsEnabled === true
        ? aiReadCapabilities
        : []),
      ...(config.plannerWritesEnabled === true ? ['planner_changes_v1'] : []),
      ...(config.changesEnabled === true ? ['changes_v1'] : []),
      ...(config.accountSetup ? ['account_setup_v1'] : []),
      ...(config.signupInviteRequired === true ? ['signup_invite_v1'] : []),
      ...additionalCapabilities,
    ]),
    minimum_client_version: config.minimumClientVersion,
  });
}

export function instanceDocument(
  config: SakerApiConfig,
  now: Date,
  additionalCapabilities: readonly string[] = [],
): SakerInstanceDocument {
  return Object.freeze({
    ...discoveryDocument(config, additionalCapabilities),
    server_time: now.toISOString(),
    sync: Object.freeze({
      protocol_versions: [syncProtocolVersion] as const,
      domains: [
        ...syncDomains,
        ...(additionalCapabilities.includes('local_workout_sync_v1')
          ? ['workouts' as const]
          : []),
        ...(additionalCapabilities.includes('local_routine_sync_v1')
          ? ['routines' as const]
          : []),
        ...(additionalCapabilities.includes('local_custom_exercise_sync_v1')
          ? ['custom_exercises' as const]
          : []),
      ],
      maximum_push_operations: maximumPushOperations,
      default_pull_limit: defaultPullLimit,
      maximum_pull_limit: maximumPullLimit,
      receipt_retention_days: retentionDays,
      tombstone_retention_days: retentionDays,
      cursor_retention_days: retentionDays,
    }),
  });
}

function requireText(value: string | undefined, name: string): string {
  const normalized = value?.trim();
  if (!normalized) {
    throw new Error(`${name} is required.`);
  }
  return normalized;
}

function nonEmptyOrDefault(
  value: string | undefined,
  defaultValue: string,
): string {
  const normalized = value?.trim();
  return normalized === undefined || normalized.length === 0
    ? defaultValue
    : normalized;
}

function requireHttpsUrl(
  value: string | undefined,
  name: string,
  originOnly: boolean,
): URL {
  const parsed = new URL(requireText(value, name));
  const loopback = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname);
  if (
    parsed.protocol !== 'https:' &&
    !(parsed.protocol === 'http:' && loopback)
  ) {
    throw new Error(
      `${name} must use HTTPS, except for an explicit loopback host.`,
    );
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error(
      `${name} must not contain credentials, a query, or a fragment.`,
    );
  }
  if (originOnly && parsed.pathname !== '/') {
    throw new Error(`${name} must contain only an origin.`);
  }
  return parsed;
}

function parsePort(value: string | undefined): number {
  if (!value) return 3000;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 65_535) {
    throw new Error('SAKER_API_PORT must be an integer from 1 through 65535.');
  }
  return parsed;
}

function parseTrustedProxyAddresses(
  value: string | undefined,
): readonly string[] | false {
  const normalized = value?.trim();
  if (normalized === undefined || normalized.length === 0) {
    throw new Error(
      'SAKER_TRUST_PROXY_CIDRS is required; use none to ignore all forwarded client addresses.',
    );
  }
  if (normalized === 'none') return false;

  const entries = normalized.split(',').map((entry) => entry.trim());
  if (
    entries.length === 0 ||
    entries.length > 16 ||
    entries.some((entry) => entry.length === 0) ||
    new Set(entries).size !== entries.length
  ) {
    throw new Error(
      'SAKER_TRUST_PROXY_CIDRS must contain 1 through 16 unique IP/CIDR entries.',
    );
  }

  for (const entry of entries) {
    const [address = '', prefix, extra] = entry.split('/');
    const family = isIP(address);
    if (family === 0 || extra !== undefined) {
      throw new Error(
        'SAKER_TRUST_PROXY_CIDRS entries must be literal IP addresses or CIDRs.',
      );
    }
    if (prefix !== undefined) {
      const parsedPrefix = Number(prefix);
      const maximumPrefix = family === 4 ? 32 : 128;
      if (
        !/^[1-9][0-9]*$/.test(prefix) ||
        !Number.isSafeInteger(parsedPrefix) ||
        parsedPrefix > maximumPrefix
      ) {
        throw new Error(
          'SAKER_TRUST_PROXY_CIDRS must not trust an invalid or universal CIDR.',
        );
      }
    }
  }

  return Object.freeze(entries);
}

function parseSemanticEnabled(value: string | undefined): boolean {
  if (value === undefined || value === 'false') return false;
  if (value === 'true') return true;
  throw new Error('SAKER_SEMANTIC_READS_ENABLED must be true or false.');
}
