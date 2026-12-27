// Saker Pro billing (ADR-0009 decision 7; docs/release/BILLING_RUNBOOK.md).
//
// Routes, registered only when SAKER_BILLING_ENABLED=true (otherwise 404):
//   POST /v1/billing/revenuecat/webhook   RevenueCat webhook; per address 300/min; 64 KiB
//   GET  /v1/billing/manage                the caller's saker.fit subscription management link
//
// RevenueCat sends the shared secret REVENUECAT_WEBHOOK_AUTH verbatim in the Authorization
// header; it is compared in constant time before the body is parsed. The webhook body is only
// a trigger: for each Saker account it names, the route re-reads the subscriber from the
// RevenueCat REST API (REVENUECAT_SECRET_API_KEY) and writes that snapshot through
// saker_semantic.billing_apply_entitlement on the restricted saker_semantic connection.
// The snapshot time orders writes, so late or repeated deliveries cannot roll state back.
// RevenueCat customer ids are either the legacy Supabase user UUID or the opaque per-account id
// `rc_` + 32 hex (BE2-04, private.billing_customers). app_user_id, original_app_user_id and
// aliases in that form are refreshed (a TRANSFER: only transferred_from/transferred_to); every
// other id in the body is ignored. Opaque ids are resolved to an account only by the database
// (saker_semantic.billing_resolve_customer). OPB-02: when one event's ids belong to more than
// one Saker account, only the purchaser's account (app_user_id; a TRANSFER's single target) is
// granted; the rest are refused a grant with a warning log (R6V-06: but one that holds Pro is
// still lowered by an expiry or refund), and a TRANSFER source is never made Pro.
// OP-AU-02: a TRANSFER carries the sources' AI usage of the period to the target.
// Nothing here logs a header, body, token, receipt, email or account id.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { Pool } from 'pg';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  restrictedSemanticRoleQuery,
  type SemanticRoleCheck,
  warnIfSemanticRoleReachesNet,
} from './connect-store.js';
import { semanticDatabaseOptions } from './connect-runtime.js';
import type { AuthVerifier } from './auth.js';
import { CallerLookups, UnknownCallerLimit } from './load-limits.js';
import { ApiError, authenticationRequired } from './errors.js';
import { requireFirstParty } from './permissions.js';
import { authenticateRequest } from './request-auth.js';

export const revenueCatWebhookPath = '/v1/billing/revenuecat/webhook';
export const billingManagePath = '/v1/billing/manage';
/** Saker Pro for self-hosted accounts: the caller is `Authorization: Bearer sh_<32 hex>`. */
export const selfHostProStatusPath = '/v1/billing/selfhost/status';
export const selfHostProRefreshPath = '/v1/billing/selfhost/refresh';

/** The self-hosted Pro customer id in an Authorization header, or null. */
export function selfHostCustomerFromAuthorization(
  header: string | undefined,
): string | null {
  if (typeof header !== 'string') return null;
  const match = /^Bearer (sh_[0-9a-f]{32})$/.exec(header);
  return match?.[1] ?? null;
}

/** Rate-limit key for a self-hosted Pro caller: a hash, never the id itself. */
export function selfHostRateKey(request: FastifyRequest): string {
  const id = selfHostCustomerFromAuthorization(request.headers.authorization);
  return JSON.stringify([
    'selfhost_pro',
    id === null
      ? request.ip
      : createHash('sha256').update(id).digest('hex').slice(0, 32),
  ]);
}
/** Subscriptions sold on saker.fit (RevenueCat Web Billing). Only these are managed on the web. */
export const webBillingStores: ReadonlySet<string> = new Set([
  'rc_billing',
  'stripe',
]);
const maximumSandboxUsers = 20;
export const revenueCatApiBase = 'https://api.revenuecat.com/v1';
export const proEntitlementId = 'pro';
export const maximumWebhookBytes = 64 * 1024;
const restTimeoutMilliseconds = 5000;
const maximumAccountsPerEvent = 10;
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** BE2-04: the opaque RevenueCat customer id (private.billing_customers.customer_id). */
export const opaqueCustomerIdPattern = /^rc_[0-9a-f]{32}$/;
/**
 * Saker Pro bought from an account on a self-hosted server (migration 20261209110000): the
 * app makes this id itself; it names a stand-in account here once RevenueCat reports it.
 */
export const selfHostCustomerIdPattern = /^sh_[0-9a-f]{32}$/;

/**
 * A RevenueCat customer id Saker issues: a legacy account UUID (lower-cased), an opaque id,
 * or a self-hosted id.
 */
export function normalizeCustomerId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (uuidPattern.test(value)) return value.toLowerCase();
  return opaqueCustomerIdPattern.test(value) ||
    selfHostCustomerIdPattern.test(value)
    ? value
    : null;
}
const eventIdPattern = /^[A-Za-z0-9._:-]{1,128}$/;
const eventTypePattern = /^[A-Z_]{1,64}$/;
const productIdPattern = /^[A-Za-z0-9._:-]{1,100}$/;
const storePattern = /^[a-z_]{1,32}$/;

/** Event types that may change an account's Pro state; each one triggers a REST refresh. */
export const refreshEventTypes: ReadonlySet<string> = new Set([
  'INITIAL_PURCHASE',
  'RENEWAL',
  'CANCELLATION',
  'UNCANCELLATION',
  'EXPIRATION',
  'BILLING_ISSUE',
  'PRODUCT_CHANGE',
  'TRANSFER',
  'SUBSCRIPTION_EXTENDED',
  'REFUND_REVERSED',
  'TEMPORARY_ENTITLEMENT_GRANT',
]);

// ---------------------------------------------------------------------------
// Settings

export interface BillingSettings {
  readonly enabled: boolean;
  readonly webhookAuthorization?: string;
  readonly revenueCatSecretKey?: string;
  /** Sandbox (TestFlight, Play license tester) purchases grant Pro only when true. */
  readonly allowSandbox?: boolean;
  /**
   * Saker accounts whose sandbox purchases grant Pro even with allowSandbox off: the App
   * Review demo account and the owner's test accounts (lowercase UUIDs). Everyone else
   * still needs a production purchase.
   */
  readonly sandboxUserIds?: readonly string[];
}

function sandboxUserIds(env: NodeJS.ProcessEnv): readonly string[] {
  const value = env.SAKER_BILLING_SANDBOX_USER_IDS?.trim() ?? '';
  if (value.length === 0) return Object.freeze([]);
  const ids = value.split(',').map((id) => id.trim().toLowerCase());
  if (
    ids.length > maximumSandboxUsers ||
    !ids.every((id) => uuidPattern.test(id))
  )
    throw new Error(
      `SAKER_BILLING_SANDBOX_USER_IDS must be up to ${String(maximumSandboxUsers)} comma-separated account UUIDs.`,
    );
  return Object.freeze([...new Set(ids)]);
}

function flag(env: NodeJS.ProcessEnv, name: string): boolean | undefined {
  const value = env[name];
  if (value !== undefined && value !== 'true' && value !== 'false')
    throw new Error(`${name} must be true or false.`);
  return value === undefined ? undefined : value === 'true';
}

export function loadBillingSettings(
  env: NodeJS.ProcessEnv = process.env,
): BillingSettings {
  if (flag(env, 'SAKER_BILLING_ENABLED') !== true)
    return Object.freeze({ enabled: false });
  const authorization = env.REVENUECAT_WEBHOOK_AUTH ?? '';
  // Printable ASCII, no leading or trailing space, 32 to 512 characters.
  if (!/^[\x21-\x7e][\x20-\x7e]{30,510}[\x21-\x7e]$/.test(authorization))
    throw new Error(
      'REVENUECAT_WEBHOOK_AUTH must be 32 to 512 printable characters.',
    );
  const secretKey = env.REVENUECAT_SECRET_API_KEY?.trim() ?? '';
  if (!/^sk_[A-Za-z0-9]{16,128}$/.test(secretKey))
    throw new Error(
      'REVENUECAT_SECRET_API_KEY must be a RevenueCat secret key (sk_...).',
    );
  return Object.freeze({
    enabled: true,
    webhookAuthorization: authorization,
    revenueCatSecretKey: secretKey,
    allowSandbox: flag(env, 'SAKER_BILLING_ALLOW_SANDBOX') === true,
    sandboxUserIds: sandboxUserIds(env),
  });
}

// ---------------------------------------------------------------------------
// Storage seam

export interface EntitlementWrite {
  readonly userId: string;
  readonly eventId: string;
  readonly eventType: string;
  readonly sourceEventAt: Date;
  readonly active: boolean;
  readonly expiresAt: Date | null;
  readonly graceUntil: Date | null;
  readonly periodType: 'trial' | 'normal' | null;
  readonly store: string | null;
  readonly productId: string | null;
  readonly originalTransactionRef: string | null;
  /**
   * Pro reaches this account through Apple Family Sharing (RevenueCat `ownership_type`
   * FAMILY_SHARED). Such accounts get a smaller built-in AI allowance
   * (private.ai_allowance_limits_for). Absent counts as bought.
   */
  readonly familyShared?: boolean;
}

export type ApplyStatus = 'applied' | 'stale' | 'duplicate' | 'unknown_user';

export interface BillingStore {
  /** `customerId`: a RevenueCat customer id from normalizeCustomerId. */
  eventProcessed(eventId: string, customerId: string): Promise<boolean>;
  /** `write.userId` is the RevenueCat customer id the snapshot was read for. */
  apply(write: EntitlementWrite): Promise<ApplyStatus>;
  hasPro(userId: string): Promise<boolean>;
  /**
   * The Saker account (lower-case UUID) a customer id belongs to, or null when it names no
   * live account. Checked before RevenueCat is asked, so a deleted account's customer is not
   * re-created by a late webhook (BE2-10). Optional: stores without it skip the check.
   */
  resolveCustomer?(customerId: string): Promise<string | null>;
  /** The account's RevenueCat customer ids, opaque id first when there is one. */
  customerIds?(userId: string): Promise<string[]>;
  /**
   * OP-AU-02: on a TRANSFER, the source account's built-in AI usage of the current UTC month
   * (and day) is carried to the target account, so a moved subscription does not open a fresh
   * allowance. Idempotent (the target keeps the larger of the two figures), so a retried
   * webhook carries nothing twice. Optional: stores without it skip the carry.
   */
  carryAiUsage?(fromUserId: string, toUserId: string): Promise<void>;
  /**
   * The stand-in account of a self-hosted Pro customer (`sh_` id), made on first use. Call
   * it only for an id RevenueCat itself reported. Optional: without it, `sh_` ids name no
   * account.
   */
  selfHostAccount?(customerId: string): Promise<string | null>;
}

interface Queryable {
  query(
    text: string,
    values: unknown[],
  ): Promise<{ rows: Record<string, unknown>[] }>;
}

function storeUnavailable(): ApiError {
  return new ApiError(
    503,
    'billing_store_unavailable',
    'retryable_transport',
    'Billing storage is temporarily unavailable.',
  );
}

/**
 * Calls only the saker_semantic.billing_* functions (migration 20261121100000). With
 * `customerIds` (the BE2-04 text overloads are installed; see billingCustomerFunctionsQuery)
 * customer ids go to the text overloads as `$1::text`; without them only legacy UUIDs are
 * accepted, through the original uuid signatures, and opaque ids name no account.
 */
export class PgBillingStore implements BillingStore {
  public constructor(
    private readonly db: Queryable,
    private readonly customerIdFunctions = false,
    private readonly aiCarryFunction = false,
    private readonly selfHostFunction = false,
    private readonly familyFunction = false,
  ) {}
  public async selfHostAccount(customerId: string): Promise<string | null> {
    if (!this.selfHostFunction || !selfHostCustomerIdPattern.test(customerId))
      return null;
    const result = await this.#one(
      'select saker_semantic.billing_selfhost_account($1::text) as result',
      [customerId],
    );
    return typeof result === 'string' && uuidPattern.test(result)
      ? result.toLowerCase()
      : null;
  }
  public async carryAiUsage(
    fromUserId: string,
    toUserId: string,
  ): Promise<void> {
    // Before the round-6 migration the function does not exist; nothing is carried.
    if (!this.aiCarryFunction) return;
    if (!uuidPattern.test(fromUserId) || !uuidPattern.test(toUserId))
      throw storeUnavailable();
    await this.#one(
      'select saker_semantic.billing_carry_ai_usage($1::uuid,$2::uuid) as result',
      [fromUserId.toLowerCase(), toUserId.toLowerCase()],
    );
  }
  public async resolveCustomer(customerId: string): Promise<string | null> {
    const id = normalizeCustomerId(customerId);
    if (id === null) return null;
    if (selfHostCustomerIdPattern.test(id) && !this.selfHostFunction)
      return null;
    if (!this.customerIdFunctions) return uuidPattern.test(id) ? id : null;
    const result = await this.#one(
      'select saker_semantic.billing_resolve_customer($1::text) as result',
      [id],
    );
    return typeof result === 'string' && uuidPattern.test(result)
      ? result.toLowerCase()
      : null;
  }
  public async customerIds(userId: string): Promise<string[]> {
    if (!uuidPattern.test(userId)) return [];
    const legacy = userId.toLowerCase();
    if (!this.customerIdFunctions) return [legacy];
    const result = await this.#one(
      'select saker_semantic.billing_customer_ids($1::uuid) as result',
      [legacy],
    );
    const ids = Array.isArray(result)
      ? result
          .map((value) => normalizeCustomerId(value))
          .filter((value): value is string => value !== null)
      : [];
    const opaque = ids.filter((value) => opaqueCustomerIdPattern.test(value));
    return [...new Set([...opaque, legacy])];
  }
  public async eventProcessed(
    eventId: string,
    customerId: string,
  ): Promise<boolean> {
    const id = this.#customer(customerId);
    return (
      (await this.#one(
        this.customerIdFunctions
          ? 'select saker_semantic.billing_event_processed($1,$2::text) as result'
          : 'select saker_semantic.billing_event_processed($1,$2::uuid) as result',
        [eventId, id],
      )) === true
    );
  }
  public async hasPro(userId: string): Promise<boolean> {
    return (
      (await this.#one(
        'select saker_semantic.billing_has_pro($1::uuid) as result',
        [userId],
      )) === true
    );
  }
  public async apply(write: EntitlementWrite): Promise<ApplyStatus> {
    const id = this.#customer(write.userId);
    const result = (await this.#one(
      this.customerIdFunctions
        ? 'select saker_semantic.billing_apply_entitlement($1::text,$2,$3,$4::timestamptz,$5,$6::timestamptz,$7::timestamptz,$8,$9,$10,$11) as result'
        : 'select saker_semantic.billing_apply_entitlement($1::uuid,$2,$3,$4::timestamptz,$5,$6::timestamptz,$7::timestamptz,$8,$9,$10,$11) as result',
      [
        id,
        write.eventId,
        write.eventType,
        write.sourceEventAt.toISOString(),
        write.active,
        write.expiresAt?.toISOString() ?? null,
        write.graceUntil?.toISOString() ?? null,
        write.periodType,
        write.store,
        write.productId,
        write.originalTransactionRef,
      ],
    )) as { status?: unknown } | null;
    const status = result?.status;
    // Family Sharing (migration 20261217120000): recorded only with the write that won, so a
    // stale or repeated delivery cannot flip it. Without the function every account counts as
    // bought, which is the old behaviour.
    if (status === 'applied' && this.familyFunction && this.customerIdFunctions)
      await this.#one(
        'select saker_semantic.billing_set_family_shared($1::text,$2) as result',
        [id, write.familyShared === true],
      );
    if (
      status === 'applied' ||
      status === 'stale' ||
      status === 'duplicate' ||
      status === 'unknown_user'
    )
      return status;
    throw storeUnavailable();
  }
  /** Only ids this store can pass to the database; anything else is refused unread. */
  #customer(customerId: string): string {
    const id = normalizeCustomerId(customerId);
    if (
      id === null ||
      (!this.customerIdFunctions && !uuidPattern.test(id)) ||
      (!this.selfHostFunction && selfHostCustomerIdPattern.test(id))
    )
      throw storeUnavailable();
    return id;
  }
  async #one(text: string, values: unknown[]): Promise<unknown> {
    try {
      const result = await this.db.query(text, values);
      return result.rows[0]?.result ?? null;
    } catch {
      // Driver messages may echo values; never surface or log them.
      throw storeUnavailable();
    }
  }
}

export const billingFunctionsQuery = `select ${[
  'saker_semantic.billing_event_processed(text,uuid)',
  'saker_semantic.billing_has_pro(uuid)',
  'saker_semantic.billing_apply_entitlement(uuid,text,text,timestamptz,boolean,timestamptz,timestamptz,text,text,text,text)',
]
  .map(
    (signature) =>
      `has_function_privilege(current_user,'${signature}','EXECUTE')`,
  )
  .join(' and ')} as ready`;

/**
 * BE2-04 text overloads (round-2 migration). Feature-detected at startup: absent, the store
 * keeps the uuid signatures and the API still starts; present, opaque ids are accepted.
 */
export const billingCustomerFunctions = [
  'saker_semantic.billing_resolve_customer(text)',
  'saker_semantic.billing_event_processed(text,text)',
  'saker_semantic.billing_has_pro(text)',
  'saker_semantic.billing_apply_entitlement(text,text,text,timestamptz,boolean,timestamptz,timestamptz,text,text,text,text)',
  'saker_semantic.billing_customer_ids(uuid)',
] as const;
export const billingCustomerFunctionsQuery = `select ${billingCustomerFunctions
  .map(
    (signature) =>
      `coalesce(has_function_privilege(current_user,to_regprocedure('${signature}'),'EXECUTE'),false)`,
  )
  .join(' and ')} as ready`;

/** Self-hosted Pro (migration 20261209110000): feature-detected like the BE2-04 overloads. */
export const billingSelfHostFunctionQuery = `select coalesce(has_function_privilege(current_user,to_regprocedure('saker_semantic.billing_selfhost_account(text)'),'EXECUTE'),false) as ready`;

/** Family Sharing (migration 20261217120000): feature-detected like the BE2-04 overloads. */
export const billingFamilyFunctionQuery = `select coalesce(has_function_privilege(current_user,to_regprocedure('saker_semantic.billing_set_family_shared(text,boolean)'),'EXECUTE'),false) as ready`;

/** OP-AU-02 (round-6 migration): feature-detected like the BE2-04 overloads. */
export const billingCarryFunctionQuery = `select coalesce(has_function_privilege(current_user,to_regprocedure('saker_semantic.billing_carry_ai_usage(uuid,uuid)'),'EXECUTE'),false) as ready`;

/** Opens the restricted saker_semantic pool and checks the role and the billing functions. */
export async function createPgBillingStore(
  databaseUrl: string | undefined,
  primaryIssuer?: URL,
): Promise<{ store: PgBillingStore; close: () => Promise<void> }> {
  const pool = new Pool({
    ...semanticDatabaseOptions(databaseUrl, primaryIssuer),
    max: 3,
  });
  pool.on('error', () => {
    /* Request errors are sanitized; never log driver messages. */
  });
  let customerIdFunctions: boolean;
  let aiCarryFunction: boolean;
  let selfHostFunction: boolean;
  let familyFunction: boolean;
  try {
    const role = await pool.query<SemanticRoleCheck>(
      restrictedSemanticRoleQuery,
    );
    warnIfSemanticRoleReachesNet(role.rows[0]);
    const functions = await pool.query<{ ready: boolean }>(
      billingFunctionsQuery,
    );
    if (role.rows[0]?.safe !== true || functions.rows[0]?.ready !== true)
      throw new Error('Unsafe or missing billing functions');
    const customers = await pool.query<{ ready: boolean }>(
      billingCustomerFunctionsQuery,
    );
    customerIdFunctions = customers.rows[0]?.ready === true;
    const carry = await pool.query<{ ready: boolean }>(
      billingCarryFunctionQuery,
    );
    aiCarryFunction = carry.rows[0]?.ready === true;
    const selfHost = await pool.query<{ ready: boolean }>(
      billingSelfHostFunctionQuery,
    );
    selfHostFunction = customerIdFunctions && selfHost.rows[0]?.ready === true;
    const family = await pool.query<{ ready: boolean }>(
      billingFamilyFunctionQuery,
    );
    familyFunction = customerIdFunctions && family.rows[0]?.ready === true;
  } catch {
    await pool.end();
    throw new Error('Billing database is unavailable');
  }
  return {
    store: new PgBillingStore(
      pool,
      customerIdFunctions,
      aiCarryFunction,
      selfHostFunction,
      familyFunction,
    ),
    close: () => pool.end(),
  };
}

// ---------------------------------------------------------------------------
// isPro: the one entitlement check for other routes (the hosted AI route).

/**
 * `isPro(userId)` contract:
 * - resolves `true` only when the account's `pro` entitlement is active and now is before its
 *   grace or expiry time (private.saker_has_pro);
 * - resolves `false` for an account that is not Pro, has no row, or for any value that is not a
 *   user UUID;
 * - rejects with `ApiError` 503 `billing_store_unavailable` (failure kind `retryable_transport`)
 *   when billing storage is unavailable. Callers must let that error propagate to the error
 *   handler. They must not catch it and treat it as "not Pro" (that tells a paying user "Pro
 *   required"), and they must never treat it as Pro.
 */
export type IsPro = (userId: string) => Promise<boolean>;

/** Builds the `IsPro` check over the billing store; see `IsPro` for the contract. */
export function createIsPro(store: Pick<BillingStore, 'hasPro'>): IsPro {
  return async (userId: string): Promise<boolean> => {
    if (typeof userId !== 'string' || !uuidPattern.test(userId)) return false;
    return store.hasPro(userId.toLowerCase());
  };
}

// ---------------------------------------------------------------------------
// RevenueCat REST client

export type BillingFetch = (
  input: string,
  init: {
    method: 'GET';
    headers: Record<string, string>;
    signal: AbortSignal;
  },
) => Promise<Response>;

/** The parts of a subscriber snapshot the entitlement row needs. */
export interface SubscriberSnapshot {
  readonly at: Date;
  readonly active: boolean;
  readonly expiresAt: Date | null;
  readonly graceUntil: Date | null;
  readonly periodType: 'trial' | 'normal' | null;
  readonly store: string | null;
  readonly productId: string | null;
  /** Shared by a family member (Apple Family Sharing), not bought by this customer. */
  readonly familyShared?: boolean;
}

function upstreamUnavailable(): ApiError {
  return new ApiError(
    503,
    'billing_upstream_unavailable',
    'retryable_transport',
    'The billing provider is temporarily unavailable.',
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function optionalDate(value: unknown): Date | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || value.length > 64) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time) : undefined;
}

/** Maps GET /v1/subscribers/{id} to the stored state; throws when the reply is malformed. */
export function subscriberSnapshot(
  body: unknown,
  allowSandbox: boolean,
): SubscriberSnapshot {
  const root = asRecord(body);
  const subscriber = asRecord(root?.subscriber);
  const requestMs = root?.request_date_ms;
  const at =
    typeof requestMs === 'number' && Number.isSafeInteger(requestMs)
      ? new Date(requestMs)
      : optionalDate(root?.request_date);
  if (root === null || subscriber === null || !(at instanceof Date))
    throw upstreamUnavailable();
  const none: SubscriberSnapshot = {
    at,
    active: false,
    expiresAt: null,
    graceUntil: null,
    periodType: null,
    store: null,
    productId: null,
  };
  const entitlements = asRecord(subscriber.entitlements ?? {});
  if (entitlements === null) throw upstreamUnavailable();
  const pro = entitlements[proEntitlementId];
  if (pro === undefined || pro === null) return none;
  const entitlement = asRecord(pro);
  if (entitlement === null) throw upstreamUnavailable();
  const expiresAt = optionalDate(entitlement.expires_date);
  let graceUntil = optionalDate(entitlement.grace_period_expires_date);
  if (expiresAt === undefined || graceUntil === undefined)
    throw upstreamUnavailable();
  const product =
    typeof entitlement.product_identifier === 'string'
      ? entitlement.product_identifier
      : '';
  const subscriptions = asRecord(subscriber.subscriptions ?? {}) ?? {};
  // Google Play entitlements name "subscription:base-plan"; subscriptions use the subscription id.
  const subscription =
    asRecord(subscriptions[product]) ??
    asRecord(subscriptions[product.split(':')[0] ?? '']);
  // Fail closed: only a subscription record that says is_sandbox: false proves a production
  // purchase. A missing record, or one without the flag, counts only when sandbox is allowed.
  if (subscription?.is_sandbox !== false && !allowSandbox) return none;
  if (graceUntil !== null && expiresAt !== null && graceUntil < expiresAt)
    graceUntil = null;
  const end = graceUntil ?? expiresAt;
  const store =
    typeof subscription?.store === 'string' &&
    storePattern.test(subscription.store)
      ? subscription.store
      : null;
  return {
    at,
    // No expiry (a lifetime grant) is not Pro: ADR-0009 sells no lifetime option.
    active: expiresAt !== null && end !== null && end > at,
    expiresAt,
    graceUntil,
    periodType: subscription?.period_type === 'trial' ? 'trial' : 'normal',
    store,
    productId: productIdPattern.test(product) ? product : null,
    familyShared: subscription?.ownership_type === 'FAMILY_SHARED',
  };
}

/**
 * The page where a saker.fit (Web Billing) subscriber manages or cancels, or null when the
 * account's Pro subscription came from an app store (managed in that store) or there is none.
 */
export function webManagementUrl(body: unknown): string | null {
  const subscriber = asRecord(asRecord(body)?.subscriber);
  if (subscriber === null) throw upstreamUnavailable();
  const entitlements = asRecord(subscriber.entitlements ?? {});
  const pro = asRecord(entitlements?.[proEntitlementId]);
  const product =
    typeof pro?.product_identifier === 'string' ? pro.product_identifier : '';
  const subscriptions = asRecord(subscriber.subscriptions ?? {}) ?? {};
  const subscription =
    asRecord(subscriptions[product]) ??
    asRecord(subscriptions[product.split(':')[0] ?? '']);
  const store = subscription?.store;
  if (typeof store !== 'string' || !webBillingStores.has(store)) return null;
  const url = subscriber.management_url;
  if (typeof url !== 'string' || url.length > 2048) return null;
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

export class RevenueCatClient {
  private readonly sandboxUsers: ReadonlySet<string>;
  public constructor(
    private readonly secretKey: string,
    private readonly fetch: BillingFetch,
    private readonly allowSandbox: boolean,
    sandboxUserIds: readonly string[] = [],
    private readonly timeoutMilliseconds = restTimeoutMilliseconds,
  ) {
    this.sandboxUsers = new Set(sandboxUserIds.map((id) => id.toLowerCase()));
  }

  /** The authoritative subscriber state; throws ApiError 503 on any upstream problem. */
  /** `accountUserId`: the Saker account the customer id resolved to (sandbox allow-list). */
  public async subscriber(
    customerId: string,
    accountUserId: string = customerId,
  ): Promise<SubscriberSnapshot> {
    return subscriberSnapshot(
      await this.subscriberBody(customerId),
      this.allowSandbox || this.sandboxUsers.has(accountUserId.toLowerCase()),
    );
  }

  /** See webManagementUrl; throws ApiError 503 on any upstream problem. */
  public async managementUrl(userId: string): Promise<string | null> {
    return webManagementUrl(await this.subscriberBody(userId));
  }

  private async subscriberBody(userId: string): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetch(
        `${revenueCatApiBase}/subscribers/${encodeURIComponent(userId)}`,
        {
          method: 'GET',
          headers: {
            accept: 'application/json',
            authorization: `Bearer ${this.secretKey}`,
          },
          signal: AbortSignal.timeout(this.timeoutMilliseconds),
        },
      );
    } catch {
      throw upstreamUnavailable();
    }
    if (response.status !== 200) throw upstreamUnavailable();
    try {
      return (await response.json()) as unknown;
    } catch {
      throw upstreamUnavailable();
    }
  }
}

// ---------------------------------------------------------------------------
// Webhook

export interface WebhookEvent {
  readonly id: string;
  readonly type: string;
  readonly appUserId: string | null;
  readonly originalAppUserId: string | null;
  readonly aliases: readonly string[];
  readonly transferredFrom: readonly string[];
  readonly transferredTo: readonly string[];
  readonly originalTransactionId: string | null;
}

function invalidEvent(code = 'invalid_request'): ApiError {
  return new ApiError(
    400,
    code,
    'permanent_request',
    'The webhook event is malformed.',
  );
}

function idList(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (
    !Array.isArray(value) ||
    value.length > 50 ||
    !value.every((item) => typeof item === 'string' && item.length <= 256)
  )
    throw invalidEvent();
  return value as string[];
}

/** Strict on every field the route reads; other RevenueCat fields are ignored, never stored. */
export function parseWebhookEvent(body: unknown): WebhookEvent {
  const root = asRecord(body);
  const event = asRecord(root?.event);
  if (
    root === null ||
    event === null ||
    typeof root.api_version !== 'string' ||
    root.api_version.length > 16
  )
    throw invalidEvent();
  const { id, type, app_user_id: appUserId } = event;
  const timestamp = event.event_timestamp_ms;
  if (
    typeof id !== 'string' ||
    !eventIdPattern.test(id) ||
    typeof type !== 'string' ||
    !eventTypePattern.test(type) ||
    typeof timestamp !== 'number' ||
    !Number.isSafeInteger(timestamp) ||
    timestamp <= 0 ||
    (appUserId !== undefined &&
      appUserId !== null &&
      (typeof appUserId !== 'string' || appUserId.length > 256))
  )
    throw invalidEvent();
  const originalAppUserId = event.original_app_user_id;
  if (
    originalAppUserId !== undefined &&
    originalAppUserId !== null &&
    (typeof originalAppUserId !== 'string' || originalAppUserId.length > 256)
  )
    throw invalidEvent();
  const original = event.original_transaction_id;
  if (
    original !== undefined &&
    original !== null &&
    (typeof original !== 'string' || original.length > 256)
  )
    throw invalidEvent();
  return {
    id,
    type,
    appUserId: typeof appUserId === 'string' ? appUserId : null,
    originalAppUserId:
      typeof originalAppUserId === 'string' ? originalAppUserId : null,
    aliases: idList(event.aliases),
    transferredFrom: idList(event.transferred_from),
    transferredTo: idList(event.transferred_to),
    originalTransactionId:
      typeof original === 'string' && original !== '' ? original : null,
  };
}

/**
 * The RevenueCat customer ids an event names that Saker issues (normalizeCustomerId: legacy
 * account UUIDs, lower-cased, and opaque `rc_` ids), at most ten: app_user_id,
 * original_app_user_id and aliases; for a TRANSFER only the two TRANSFER lists (OPB-02: a
 * transfer moves Pro between exactly the accounts it names). Anonymous and other ids are
 * dropped; an empty result means the event names no Saker account (the route acknowledges it
 * as ignored). More than ten ids is malformed.
 */
export function eventAccounts(event: WebhookEvent): string[] {
  const candidates =
    event.type === 'TRANSFER'
      ? [...event.transferredFrom, ...event.transferredTo]
      : [event.appUserId, event.originalAppUserId, ...event.aliases];
  const accounts = [
    ...new Set(
      candidates
        .map((value) => normalizeCustomerId(value))
        .filter((value): value is string => value !== null),
    ),
  ];
  if (accounts.length > maximumAccountsPerEvent) throw invalidEvent();
  return accounts;
}

/** The normalized Saker customer ids of a TRANSFER's target list. */
function transferTargets(event: WebhookEvent): Set<string> {
  return new Set(
    event.type === 'TRANSFER'
      ? event.transferredTo
          .map((value) => normalizeCustomerId(value))
          .filter((value): value is string => value !== null)
      : [],
  );
}

/**
 * One account's state from the snapshots of all its RevenueCat customers (BE3-01): Pro when
 * any customer holds an active entitlement, taking the active one that ends last; otherwise
 * the newest inactive snapshot. The time is the newest read, so the merged write is not
 * treated as stale against a write from one of the same reads.
 */
export function mergeSnapshots(
  snapshots: readonly SubscriberSnapshot[],
): SubscriberSnapshot {
  const first = snapshots[0];
  if (first === undefined) throw upstreamUnavailable();
  const end = (snapshot: SubscriberSnapshot) =>
    (snapshot.graceUntil ?? snapshot.expiresAt)?.getTime() ?? 0;
  let chosen: SubscriberSnapshot | undefined;
  for (const snapshot of snapshots) {
    if (!snapshot.active) continue;
    if (chosen === undefined || end(snapshot) > end(chosen)) chosen = snapshot;
  }
  if (chosen === undefined)
    for (const snapshot of snapshots)
      if (chosen === undefined || snapshot.at > chosen.at) chosen = snapshot;
  const at = Math.max(...snapshots.map((snapshot) => snapshot.at.getTime()));
  return { ...(chosen ?? first), at: new Date(at) };
}

export function transactionRef(
  originalTransactionId: string | null,
): string | null {
  return originalTransactionId === null
    ? null
    : 'sha256:' +
        createHash('sha256').update(originalTransactionId).digest('hex');
}

export interface BillingRuntime {
  readonly store: BillingStore;
  readonly revenueCat: RevenueCatClient;
  readonly webhookAuthorization: string;
  /** Exposed for later routes (hosted AI): see createIsPro. */
  readonly isPro: IsPro;
}

export function createBillingRuntime(
  settings: BillingSettings,
  store: BillingStore,
  fetch: BillingFetch,
): BillingRuntime {
  if (
    !settings.enabled ||
    settings.webhookAuthorization === undefined ||
    settings.revenueCatSecretKey === undefined
  )
    throw new Error('Billing is not enabled.');
  return {
    store,
    revenueCat: new RevenueCatClient(
      settings.revenueCatSecretKey,
      fetch,
      settings.allowSandbox === true,
      settings.sandboxUserIds ?? [],
    ),
    webhookAuthorization: settings.webhookAuthorization,
    isPro: createIsPro(store),
  };
}

function unauthorized(): ApiError {
  return new ApiError(
    401,
    'webhook_unauthorized',
    'authentication_required',
    'The webhook authorization is missing or wrong.',
  );
}

/** Constant time: both sides are hashed to 32 bytes, so neither content nor length leaks. */
export function webhookAuthorizationMatches(
  given: unknown,
  expectedDigest: Buffer,
): boolean {
  const value = typeof given === 'string' ? given : '';
  const digest = createHash('sha256').update(value, 'utf8').digest();
  return timingSafeEqual(digest, expectedDigest) && value.length > 0;
}

export function registerBillingRoutes(
  app: FastifyInstance,
  runtime: BillingRuntime,
  authVerifier: AuthVerifier,
): void {
  const expected = createHash('sha256')
    .update(runtime.webhookAuthorization, 'utf8')
    .digest();
  // saker.fit/pro asks this from its server with the signed-in member's own session, so a
  // web subscriber can cancel as easily as they subscribed. Store subscribers get null:
  // they manage in Google Play or the App Store.
  app.get(
    billingManagePath,
    {
      config: {
        sakerAuthenticated: true,
        rateLimit: { max: 20, timeWindow: '1 minute' },
      },
    },
    async (request, reply) => {
      const principal = await authenticateRequest(request, authVerifier);
      requireFirstParty(principal);
      if (!uuidPattern.test(principal.subject))
        throw authenticationRequired('invalid_subject');
      // BE2-04: the opaque customer id first. BE4-04: the legacy UUID customer is asked only
      // when no opaque customer has a management URL and the account holds Pro (a
      // subscription bought before the opaque id existed stays on the UUID customer).
      // RevenueCat creates a customer on a read, so the UUID of an account that never had
      // a legacy subscription is not sent.
      const subject = principal.subject.toLowerCase();
      const ids = (await runtime.store.customerIds?.(subject)) ?? [subject];
      const opaque = ids.filter((id) => opaqueCustomerIdPattern.test(id));
      let url: string | null = null;
      for (const id of opaque) {
        url = await runtime.revenueCat.managementUrl(id);
        if (url !== null) break;
      }
      if (
        url === null &&
        (opaque.length === 0 || (await runtime.store.hasPro(subject)))
      )
        url = await runtime.revenueCat.managementUrl(subject);
      void reply.header('cache-control', 'no-store');
      return { manage_url: url };
    },
  );
  // Anyone can make up a new id for each request. An id with a stand-in account here is never
  // held up by that; a refresh of any other id costs a RevenueCat call, so those share an
  // hourly limit. Webhooks still store purchases if that limit is ever reached.
  const lookups = new CallerLookups();
  const unknownRefreshes = new UnknownCallerLimit(600);
  const findSelfHost = (id: string): Promise<string | null> =>
    lookups.find(
      id,
      async () => (await runtime.store.resolveCustomer?.(id)) ?? null,
    );
  // Saker Pro bought from an account on a self-hosted server (migration 20261209110000).
  // The id is the caller: nothing here needs or gives a Saker Cloud session.
  const selfHostCaller = (request: FastifyRequest): string => {
    const id = selfHostCustomerFromAuthorization(request.headers.authorization);
    if (id === null) throw unauthorized();
    return id;
  };
  app.get(
    selfHostProStatusPath,
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
          keyGenerator: selfHostRateKey,
        },
      },
    },
    async (request, reply) => {
      const id = selfHostCaller(request);
      const user = await findSelfHost(id);
      void reply.header('cache-control', 'no-store');
      return { is_pro: user !== null && (await runtime.store.hasPro(user)) };
    },
  );
  // After a purchase or restore in the app: reads the customer from RevenueCat and stores
  // what it says, without waiting for the webhook. A stand-in account is made only when
  // RevenueCat shows an active Saker Pro purchase for the id.
  app.post(
    selfHostProRefreshPath,
    {
      config: {
        rateLimit: {
          max: 6,
          timeWindow: '1 minute',
          keyGenerator: selfHostRateKey,
        },
      },
    },
    async (request, reply) => {
      const id = selfHostCaller(request);
      if (runtime.store.selfHostAccount === undefined)
        throw new ApiError(
          503,
          'selfhost_pro_unavailable',
          'retryable_transport',
          'Saker Pro for self-hosted accounts is not available yet.',
        );
      const known = await findSelfHost(id);
      if (known === null) unknownRefreshes.check();
      const snapshot = await runtime.revenueCat.subscriber(id, id);
      const user =
        known ??
        (snapshot.active ? await runtime.store.selfHostAccount(id) : null);
      void reply.header('cache-control', 'no-store');
      if (user === null) return { is_pro: false };
      await runtime.store.apply({
        userId: id,
        eventId: `selfhost_refresh:${randomUUID()}`,
        eventType: 'SELFHOST_REFRESH',
        sourceEventAt: snapshot.at,
        active: snapshot.active,
        expiresAt: snapshot.expiresAt,
        graceUntil: snapshot.graceUntil,
        periodType: snapshot.periodType,
        store: snapshot.store,
        productId: snapshot.productId,
        originalTransactionRef: null,
        familyShared: snapshot.familyShared === true,
      });
      return { is_pro: await runtime.store.hasPro(user) };
    },
  );
  app.post(
    revenueCatWebhookPath,
    {
      bodyLimit: maximumWebhookBytes,
      config: { rateLimit: { max: 300, timeWindow: '1 minute' } },
      // Checked before the body is read or parsed.
      onRequest: (
        request: FastifyRequest,
        _reply: FastifyReply,
        done: (error?: Error) => void,
      ) => {
        done(
          webhookAuthorizationMatches(request.headers.authorization, expected)
            ? undefined
            : unauthorized(),
        );
      },
      preValidation: (
        request: FastifyRequest,
        _reply: FastifyReply,
        done: (error?: Error) => void,
      ) => {
        const type = request.headers['content-type'];
        if (
          typeof type !== 'string' ||
          !/^application\/json(?:\s*;|$)/i.test(type)
        ) {
          done(
            new ApiError(
              415,
              'unsupported_media_type',
              'permanent_request',
              'Content-Type must be application/json.',
            ),
          );
          return;
        }
        done();
      },
    },
    async (request) => {
      const event = parseWebhookEvent(request.body);
      if (event.type === 'TEST') return { status: 'test' };
      if (!refreshEventTypes.has(event.type)) return { status: 'ignored' };
      const accounts = eventAccounts(event);
      if (accounts.length === 0) {
        // Anonymous or non-UUID app_user_id: acknowledged so RevenueCat does not retry.
        // Logged by count only, never the id.
        request.log.info(
          {
            code: 'billing_webhook_no_account',
            event_type: event.type,
            accounts: 0,
          },
          'Billing webhook names no Saker account',
        );
        return { status: 'ignored' };
      }
      const counts: Record<ApplyStatus, number> = {
        applied: 0,
        stale: 0,
        duplicate: 0,
        unknown_user: 0,
      };
      // Each id is resolved to a live account before RevenueCat is asked (BE2-10: a GET for a
      // deleted account's id would re-create its customer). Ids of one account (its UUID and
      // its opaque rc_ id) are grouped, and the account's opaque customer is read as well as
      // the ids the event names (BE3-01): a TRANSFER from the legacy UUID customer to the
      // opaque one must not turn Pro off because the UUID customer no longer holds the
      // purchase. BE4-04: the legacy UUID customer is read only when the event names it;
      // RevenueCat creates a customer on a read, so an account's UUID is never sent to
      // RevenueCat for an event about its opaque customer alone.
      // OPB-02: Pro goes only to the account that owns the purchasing customer. Outside a
      // TRANSFER that is the account of app_user_id: when the ids of one event (app_user_id,
      // original_app_user_id, aliases) belong to more than one Saker account, for example a
      // RevenueCat project that aliases App User IDs on restore, only the purchaser's account
      // is refreshed and the others are refused a grant (alert logged); R6V-06: one of them
      // that holds Pro is still written when its snapshot is not Pro (expiry, refund), never
      // when it is. With no purchaser account nothing is granted. A TRANSFER moves Pro to exactly one target account; its
      // source accounts are only ever written as "not Pro".
      const transfer = event.type === 'TRANSFER';
      const targets = transferTargets(event);
      const purchaser = transfer ? null : normalizeCustomerId(event.appUserId);
      const groups = new Map<
        string,
        {
          first: string;
          ids: string[];
          purchaser: boolean;
          /** R6V-06: a non-purchaser account named by the event; it may lose Pro, never gain it. */
          lowerOnly?: boolean;
        }
      >();
      // A self-hosted customer gets its stand-in account here only when the event gives it
      // the purchase and RevenueCat still shows it active. When none can be made right now,
      // the other accounts are still written, and then RevenueCat is asked to send the event
      // again.
      let standInFailed = false;
      const early = new Map<string, SubscriberSnapshot>();
      for (const account of accounts) {
        const isPurchaser = transfer
          ? targets.has(account)
          : account === purchaser;
        const selfHost = selfHostCustomerIdPattern.test(account);
        let user =
          runtime.store.resolveCustomer === undefined
            ? selfHost
              ? null
              : account
            : await runtime.store.resolveCustomer(account);
        if (
          user === null &&
          selfHost &&
          isPurchaser &&
          runtime.store.selfHostAccount !== undefined
        ) {
          const snapshot = await runtime.revenueCat.subscriber(account);
          early.set(account, snapshot);
          if (snapshot.active)
            try {
              user = await runtime.store.selfHostAccount(account);
            } catch {
              standInFailed = true;
              continue;
            }
        }
        if (user === null) {
          counts.unknown_user += 1;
          continue;
        }
        const group = groups.get(user);
        if (group === undefined)
          groups.set(user, {
            first: account,
            ids: [account],
            purchaser: isPurchaser,
          });
        else {
          group.ids.push(account);
          if (isPurchaser) group.purchaser = true;
        }
      }
      let refused = 0;
      const alert = (code: string, accountCount: number) => {
        // Counts only: never an id.
        request.log.warn(
          { code, event_type: event.type, accounts: accountCount },
          'Billing webhook refused a Pro grant',
        );
      };
      if (transfer) {
        const targetAccounts = [...groups.values()].filter(
          (group) => group.purchaser,
        ).length;
        if (targetAccounts + (standInFailed ? 1 : 0) > 1) {
          standInFailed = false;
          refused += groups.size;
          alert('billing_webhook_ambiguous_transfer', groups.size);
          groups.clear();
        }
      } else if (groups.size + (standInFailed ? 1 : 0) > 1) {
        // R6V-06: the other accounts are never granted Pro, but an expiry, cancellation or
        // refund still reaches them: an account that currently holds Pro is read and written
        // only when its snapshot is not Pro (below). An account without Pro is left alone and
        // never read from RevenueCat.
        const total = groups.size;
        for (const [user, group] of groups)
          if (!group.purchaser) {
            refused += 1;
            if (await runtime.store.hasPro(user)) group.lowerOnly = true;
            else groups.delete(user);
          }
        alert('billing_webhook_ambiguous_accounts', total);
      }
      // OP-AU-02: the built-in AI allowance follows the subscription. Before anything is
      // written, the target of a TRANSFER takes on the sources' usage of the current period
      // (idempotent, so a retry after a later failure carries nothing twice). Not when it is
      // named only by its account UUID, which other members can see, and already holds Pro:
      // anyone could restore a purchase onto it, and it has an allowance of its own.
      if (transfer && runtime.store.carryAiUsage !== undefined) {
        const [target, targetGroup] =
          [...groups].find(([, group]) => group.purchaser) ?? [];
        if (
          target !== undefined &&
          !(
            targetGroup?.ids.every((id) => uuidPattern.test(id)) === true &&
            (await runtime.store.hasPro(target))
          )
        )
          for (const [user, group] of groups)
            if (!group.purchaser)
              await runtime.store.carryAiUsage(user, target);
      }
      const pending: [string, string, string[], boolean, boolean][] = [];
      for (const [user, group] of groups) {
        if (await runtime.store.eventProcessed(event.id, group.first)) {
          counts.duplicate += 1;
          continue;
        }
        const known = ((await runtime.store.customerIds?.(user)) ?? []).filter(
          (id) => opaqueCustomerIdPattern.test(id),
        );
        pending.push([
          group.first,
          user,
          [...new Set([...group.ids, ...known])],
          group.purchaser,
          group.lowerOnly === true,
        ]);
      }
      // Every snapshot is fetched before anything is written, so a REST failure writes
      // nothing and RevenueCat retries the whole event. A storage failure part-way through a
      // multi-account TRANSFER can leave earlier accounts applied; the retry skips them
      // (eventProcessed) and finishes the rest.
      const snapshots: [string, SubscriberSnapshot, boolean][] = [];
      for (const [account, user, ids, isPurchaser, lowerOnly] of pending) {
        const reads: SubscriberSnapshot[] = [];
        for (const id of ids)
          reads.push(
            early.get(id) ?? (await runtime.revenueCat.subscriber(id, user)),
          );
        let merged = mergeSnapshots(reads);
        // BE5-02: the same evidence test as the manage route. When the customers read so far
        // hold no entitlement but the account holds Pro, the purchase may sit on the legacy
        // UUID customer (bought before the opaque id existed), so it is read before Pro is
        // switched off. An account that never had Pro has no row here, so its UUID is still
        // never sent to RevenueCat.
        if (
          !merged.active &&
          !ids.includes(user) &&
          (await runtime.store.hasPro(user))
        ) {
          reads.push(await runtime.revenueCat.subscriber(user, user));
          merged = mergeSnapshots(reads);
        }
        // OPB-02: a TRANSFER never grants Pro to a source account. A source that still reads
        // as Pro (another purchase, or shared customers) is left to its own events.
        if (transfer && !isPurchaser && merged.active) {
          refused += 1;
          alert('billing_transfer_source_still_active', 1);
          continue;
        }
        // R6V-06: an alias account (already counted as refused) is only ever lowered.
        if (lowerOnly && merged.active) continue;
        snapshots.push([account, merged, isPurchaser]);
      }
      for (const [account, snapshot, isPurchaser] of snapshots) {
        const status = await runtime.store.apply({
          userId: account,
          eventId: event.id,
          eventType: event.type,
          sourceEventAt: snapshot.at,
          active: snapshot.active,
          expiresAt: snapshot.expiresAt,
          graceUntil: snapshot.graceUntil,
          periodType: snapshot.periodType,
          store: snapshot.store,
          productId: snapshot.productId,
          // The transaction belongs to the purchaser (a TRANSFER's target), never to a
          // TRANSFER source.
          originalTransactionRef: isPurchaser
            ? transactionRef(event.originalTransactionId)
            : null,
          familyShared: snapshot.familyShared === true,
        });
        counts[status] += 1;
      }
      request.log.info(
        { code: 'billing_webhook', event_type: event.type, ...counts, refused },
        'Billing webhook processed',
      );
      if (standInFailed) throw storeUnavailable();
      return {
        status: 'processed',
        ...counts,
        ...(refused > 0 ? { refused } : {}),
      };
    },
  );
}
