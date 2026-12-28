import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../src/app.js';
import { SupabaseAuthVerifier, type AuthVerifier } from '../src/auth.js';
import type { SakerApiConfig } from '../src/config.js';
import { UnavailableSyncStore } from '../src/store.js';
import { ApiError } from '../src/errors.js';
import {
  PgBillingStore,
  billingFunctionsQuery,
  billingManagePath,
  selfHostProRefreshPath,
  selfHostProStatusPath,
  createBillingRuntime,
  createIsPro,
  eventAccounts,
  mergeSnapshots,
  loadBillingSettings,
  parseWebhookEvent,
  revenueCatWebhookPath,
  subscriberSnapshot,
  transactionRef,
  webhookAuthorizationMatches,
  type ApplyStatus,
  type BillingFetch,
  type BillingStore,
  type EntitlementWrite,
  billingCustomerFunctionsQuery,
  billingCarryFunctionQuery,
  webManagementUrl,
} from '../src/billing.js';
import {
  restrictedSemanticRoleQuery,
  warnIfSemanticRoleReachesNet,
} from '../src/connect-store.js';

const owner = '11111111-2222-4333-8444-555555555555';
const other = '11111111-2222-4333-8444-555555555556';
// Low-entropy placeholders, not credentials.
const webhookAuth = 'Bearer ' + 'w'.repeat(40);
const secretKey = 'sk_' + 'k'.repeat(32);
const email = 'buyer@example.invalid';
const rawTransaction = 'GPA.3333-4444-5555-66666';
const config: SakerApiConfig = {
  apiBaseUri: new URL('https://saker.test/api/v1'),
  canonicalOrigin: new URL('https://saker.test'),
  authIssuer: new URL('https://project.supabase.co/auth/v1'),
  authAudience: 'authenticated',
  host: '127.0.0.1',
  port: 3000,
  instanceId: '99999999-8888-4777-8666-555555555555',
  minimumClientVersion: 1,
  supabasePublishableKey: 'sb_publishable_test',
  syncCanarySubjects: [owner],
  trustedProxyAddresses: false,
};
const verifier = new SupabaseAuthVerifier(config, {
  fetch: () => Promise.resolve(Response.json({ keys: [] })),
});
const settings = loadBillingSettings({
  SAKER_BILLING_ENABLED: 'true',
  REVENUECAT_WEBHOOK_AUTH: webhookAuth,
  REVENUECAT_SECRET_API_KEY: secretKey,
});

/** Mirrors saker_semantic.billing_apply_entitlement and private.saker_has_pro. */
class MemoryBillingStore implements BillingStore {
  public readonly rows = new Map<string, EntitlementWrite>();
  public readonly events = new Set<string>();
  public readonly users = new Set([owner, other]);
  public applyCalls = 0;
  public now = Date.now();
  public eventProcessed(eventId: string, userId: string): Promise<boolean> {
    return Promise.resolve(this.events.has(`${eventId}|${userId}`));
  }
  public apply(write: EntitlementWrite): Promise<ApplyStatus> {
    this.applyCalls += 1;
    if (!this.users.has(write.userId)) return Promise.resolve('unknown_user');
    const key = `${write.eventId}|${write.userId}`;
    if (this.events.has(key)) return Promise.resolve('duplicate');
    this.events.add(key);
    const current = this.rows.get(write.userId);
    if (
      current !== undefined &&
      current.sourceEventAt.getTime() >= write.sourceEventAt.getTime()
    )
      return Promise.resolve('stale');
    this.rows.set(write.userId, write);
    return Promise.resolve('applied');
  }
  public hasPro(userId: string): Promise<boolean> {
    const row = this.rows.get(userId);
    const end = row?.graceUntil ?? row?.expiresAt ?? null;
    return Promise.resolve(
      row?.active === true && end !== null && this.now < end.getTime(),
    );
  }
}

const hour = 3_600_000;
const day = 24 * hour;

interface EntitlementShape {
  expires?: number | null;
  grace?: number | null;
  sandbox?: boolean;
  period?: string;
}

/** A RevenueCat GET /v1/subscribers reply at `at`, with or without the pro entitlement. */
function subscriberReply(at: number, pro?: EntitlementShape): unknown {
  const iso = (value: number | null | undefined) =>
    value === null || value === undefined
      ? null
      : new Date(value).toISOString();
  return {
    request_date: new Date(at).toISOString(),
    request_date_ms: at,
    subscriber: {
      original_app_user_id: owner,
      subscriber_attributes: { $email: { value: email } },
      entitlements:
        pro === undefined
          ? {}
          : {
              pro: {
                expires_date: iso(pro.expires),
                grace_period_expires_date: iso(pro.grace),
                product_identifier: 'saker_pro_monthly:monthly',
                purchase_date: new Date(at - day).toISOString(),
              },
            },
      subscriptions:
        pro === undefined
          ? {}
          : {
              saker_pro_monthly: {
                expires_date: iso(pro.expires),
                period_type: pro.period ?? 'normal',
                store: 'play_store',
                is_sandbox: pro.sandbox === true,
                store_transaction_id: rawTransaction,
              },
            },
    },
  };
}

interface Harness {
  readonly app: Awaited<ReturnType<typeof buildApp>>;
  readonly store: MemoryBillingStore;
  readonly requests: { url: string; init: Parameters<BillingFetch>[1] }[];
  readonly logs: string[];
  replies: Map<string, () => Promise<Response>>;
}

async function harness(
  overrides: {
    allowSandbox?: boolean;
    sandboxUserIds?: readonly string[];
    authVerifier?: AuthVerifier;
  } = {},
): Promise<Harness> {
  const store = new MemoryBillingStore();
  const requests: Harness['requests'] = [];
  const logs: string[] = [];
  const state: Harness = {
    app: undefined as never,
    store,
    requests,
    logs,
    replies: new Map(),
  };
  const fetch: BillingFetch = (url, init) => {
    requests.push({ url, init });
    const id = decodeURIComponent(url.split('/').pop() ?? '');
    const reply = state.replies.get(id);
    return reply === undefined
      ? Promise.resolve(new Response('{}', { status: 404 }))
      : reply();
  };
  const app = await buildApp({
    config,
    authVerifier: overrides.authVerifier ?? verifier,
    store: new UnavailableSyncStore(),
    billing: createBillingRuntime(
      {
        ...settings,
        allowSandbox: overrides.allowSandbox === true,
        sandboxUserIds: overrides.sandboxUserIds ?? [],
      },
      store,
      fetch,
    ),
    logger: {
      level: 'trace',
      stream: {
        write: (line: string) => {
          logs.push(line);
        },
      },
    },
  });
  return Object.assign(state, { app });
}

function reply(body: unknown): () => Promise<Response> {
  return () => Promise.resolve(Response.json(body));
}

function event(fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    api_version: '1.0',
    event: {
      id: 'EVT-' + Math.random().toString(16).slice(2).toUpperCase(),
      type: 'INITIAL_PURCHASE',
      app_user_id: owner,
      original_app_user_id: owner,
      aliases: [owner, '$RCAnonymousID:abc'],
      event_timestamp_ms: Date.now(),
      original_transaction_id: rawTransaction,
      product_id: 'saker_pro_monthly',
      environment: 'PRODUCTION',
      subscriber_attributes: { $email: { value: email } },
      ...fields,
    },
  };
}

function post(
  h: Harness,
  body: unknown,
  authorization: string | null = webhookAuth,
  contentType = 'application/json',
) {
  return h.app.inject({
    method: 'POST',
    url: revenueCatWebhookPath,
    headers: {
      'content-type': contentType,
      ...(authorization === null ? {} : { authorization }),
    },
    payload: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

type Injected = Awaited<ReturnType<typeof post>>;
function errorCode(response: Injected): string {
  return response.json<{ error: { code: string } }>().error.code;
}
function counts(response: Injected): Record<string, unknown> {
  return response.json<Record<string, unknown>>();
}

// ---------------------------------------------------------------------------
// Settings

void test('billing settings are off by default and strict when on', () => {
  assert.deepEqual(loadBillingSettings({}), { enabled: false });
  assert.deepEqual(loadBillingSettings({ SAKER_BILLING_ENABLED: 'false' }), {
    enabled: false,
  });
  assert.throws(
    () => loadBillingSettings({ SAKER_BILLING_ENABLED: 'yes' }),
    /must be true or false/,
  );
  const base = {
    SAKER_BILLING_ENABLED: 'true',
    REVENUECAT_WEBHOOK_AUTH: webhookAuth,
    REVENUECAT_SECRET_API_KEY: secretKey,
  };
  assert.throws(
    () => loadBillingSettings({ ...base, REVENUECAT_WEBHOOK_AUTH: undefined }),
    /REVENUECAT_WEBHOOK_AUTH/,
  );
  assert.throws(
    () => loadBillingSettings({ ...base, REVENUECAT_WEBHOOK_AUTH: 'short' }),
    /REVENUECAT_WEBHOOK_AUTH/,
  );
  assert.throws(
    () =>
      loadBillingSettings({
        ...base,
        REVENUECAT_SECRET_API_KEY: 'appl_publicSdkKey0123456789',
      }),
    /REVENUECAT_SECRET_API_KEY/,
  );
  assert.throws(
    () => loadBillingSettings({ ...base, SAKER_BILLING_ALLOW_SANDBOX: '1' }),
    /SAKER_BILLING_ALLOW_SANDBOX/,
  );
  // Error messages never echo the configured values.
  try {
    loadBillingSettings({ ...base, REVENUECAT_SECRET_API_KEY: 'sk_bad!' });
  } catch (error) {
    assert.ok(!String(error).includes('sk_bad'));
  }
  assert.deepEqual(loadBillingSettings(base), {
    enabled: true,
    webhookAuthorization: webhookAuth,
    revenueCatSecretKey: secretKey,
    allowSandbox: false,
    sandboxUserIds: [],
  });
  assert.deepEqual(
    loadBillingSettings({
      ...base,
      SAKER_BILLING_SANDBOX_USER_IDS: ` ${owner.toUpperCase()}, ${other},${owner} `,
    }).sandboxUserIds,
    [owner, other],
  );
  for (const bad of [
    'not-a-uuid',
    `${owner},`,
    Array(21).fill(owner).join(','),
  ])
    assert.throws(
      () =>
        loadBillingSettings({ ...base, SAKER_BILLING_SANDBOX_USER_IDS: bad }),
      /SAKER_BILLING_SANDBOX_USER_IDS/,
    );
  assert.equal(
    loadBillingSettings({ ...base, SAKER_BILLING_ALLOW_SANDBOX: 'true' })
      .allowSandbox,
    true,
  );
  assert.throws(
    () =>
      createBillingRuntime({ enabled: false }, new MemoryBillingStore(), fetch),
    /not enabled/,
  );
});

// ---------------------------------------------------------------------------
// Route gate

void test('the webhook is 404 when billing is disabled', async () => {
  const app = await buildApp({
    config,
    authVerifier: verifier,
    store: new UnavailableSyncStore(),
  });
  const response = await app.inject({
    method: 'POST',
    url: revenueCatWebhookPath,
    headers: { 'content-type': 'application/json', authorization: webhookAuth },
    payload: JSON.stringify(event()),
  });
  assert.equal(response.statusCode, 404);
  assert.equal(errorCode(response), 'route_not_found');
  await app.close();
});

void test('missing or wrong authorization is 401 before the body is read', async () => {
  const h = await harness();
  h.replies.set(
    owner,
    reply(subscriberReply(Date.now(), { expires: Date.now() + day })),
  );
  for (const authorization of [
    null,
    '',
    webhookAuth.slice(0, -1),
    webhookAuth + 'x',
    webhookAuth.toUpperCase(),
    'Bearer ' + secretKey,
    'x'.repeat(4096),
  ]) {
    const response = await post(h, event(), authorization);
    assert.equal(response.statusCode, 401, String(authorization?.length));
    assert.equal(errorCode(response), 'webhook_unauthorized');
  }
  // Wrong auth with an unparseable body is still 401, never 400: auth runs first.
  const garbage = await post(h, '{not json', 'wrong');
  assert.equal(garbage.statusCode, 401);
  assert.equal(h.requests.length, 0);
  assert.equal(h.store.applyCalls, 0);
  await h.app.close();
});

void test('authorization comparison hashes both sides to equal lengths', () => {
  const digest = createHash('sha256').update(webhookAuth).digest();
  assert.equal(webhookAuthorizationMatches(webhookAuth, digest), true);
  // Any length or type compares 32 bytes to 32 bytes and never throws.
  for (const value of ['', 'a', 'a'.repeat(10_000), undefined, ['x'], 7])
    assert.equal(webhookAuthorizationMatches(value, digest), false);
  // The empty string is refused even when the expected digest is of the empty string.
  const empty = createHash('sha256').update('').digest();
  assert.equal(webhookAuthorizationMatches('', empty), false);
});

void test('content type, body size and body shape are strict', async () => {
  const h = await harness();
  assert.equal(
    (await post(h, event(), webhookAuth, 'text/plain')).statusCode,
    415,
  );
  const huge = event({ padding: 'x'.repeat(70 * 1024) });
  assert.equal((await post(h, huge)).statusCode, 413);
  for (const body of [
    {},
    { api_version: '1.0' },
    { api_version: 1, event: event().event },
    event({ id: 'has spaces' }),
    event({ id: undefined }),
    event({ type: 'initial_purchase' }),
    event({ event_timestamp_ms: 'yesterday' }),
    event({ event_timestamp_ms: -1 }),
    event({ app_user_id: 42 }),
    event({ transferred_from: 'not-a-list' }),
    event({ original_transaction_id: { id: 1 } }),
  ]) {
    const response = await post(h, body);
    assert.equal(response.statusCode, 400, JSON.stringify(body).slice(0, 120));
  }
  assert.equal(h.requests.length, 0);
  assert.equal(h.store.applyCalls, 0);
  await h.app.close();
});

void test('a non-UUID app_user_id is acknowledged as ignored, without a retry', async () => {
  const h = await harness();
  const ids = [
    '$RCAnonymousID:8f2e0c5b9a4d4f1e',
    'not-a-uuid',
    owner + ' ',
    '11111111-2222-0333-8444-555555555555',
    null,
  ];
  for (const id of ids) {
    const response = await post(
      h,
      event({ app_user_id: id, original_app_user_id: id, aliases: [] }),
    );
    assert.equal(response.statusCode, 200, String(id));
    assert.deepEqual(response.json(), { status: 'ignored' });
  }
  // Other ids in the body that are not Saker customer ids are never used.
  const aliased = await post(
    h,
    event({
      app_user_id: '$RCAnonymousID:x',
      original_app_user_id: 'rc_' + 'A'.repeat(32),
      aliases: ['rc_short', 'not-a-uuid', '$RCAnonymousID:y'],
    }),
  );
  assert.equal(aliased.statusCode, 200);
  assert.deepEqual(aliased.json(), { status: 'ignored' });
  // Logged by count only: never the id.
  const text = h.logs.join(' ');
  assert.ok(text.includes('billing_webhook_no_account'));
  for (const id of ['RCAnonymousID', 'not-a-uuid', owner, '11111111-2222-0333'])
    assert.ok(!text.includes(id), `log leaked ${id}`);
  assert.equal(h.requests.length, 0);
  assert.equal(h.store.applyCalls, 0);
  await h.app.close();
});

// ---------------------------------------------------------------------------
// Event handling

void test('TEST and unrelated events are acknowledged without a write', async () => {
  const h = await harness();
  const testEvent = await post(
    h,
    event({ type: 'TEST', app_user_id: 'rc-test-user' }),
  );
  assert.equal(testEvent.statusCode, 200);
  assert.deepEqual(testEvent.json(), { status: 'test' });
  const alias = await post(h, event({ type: 'SUBSCRIBER_ALIAS' }));
  assert.deepEqual(alias.json(), { status: 'ignored' });
  assert.equal(h.requests.length, 0);
  assert.equal(h.store.applyCalls, 0);
  await h.app.close();
});

void test('a purchase is read back from the REST API and written once', async () => {
  const h = await harness();
  const now = Date.now();
  h.replies.set(
    owner,
    reply(subscriberReply(now, { expires: now + 7 * day, period: 'trial' })),
  );
  const body = event({ app_user_id: owner.toUpperCase() });
  const first = await post(h, body);
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.json(), {
    status: 'processed',
    applied: 1,
    stale: 0,
    duplicate: 0,
    unknown_user: 0,
  });
  assert.equal(h.requests.length, 1);
  const request = h.requests[0];
  assert.ok(request);
  assert.equal(
    request.url,
    `https://api.revenuecat.com/v1/subscribers/${owner}`,
  );
  assert.equal(request.init.method, 'GET');
  assert.equal(request.init.headers.authorization, `Bearer ${secretKey}`);
  assert.ok(request.init.signal instanceof AbortSignal);
  const row = h.store.rows.get(owner);
  assert.ok(row);
  assert.equal(row.active, true);
  assert.equal(row.periodType, 'trial');
  assert.equal(row.store, 'play_store');
  assert.equal(row.productId, 'saker_pro_monthly:monthly');
  assert.equal(row.sourceEventAt.getTime(), now);
  assert.equal(row.originalTransactionRef, transactionRef(rawTransaction));
  assert.match(row.originalTransactionRef ?? '', /^sha256:[0-9a-f]{64}$/);
  assert.equal(await createIsPro(h.store)(owner), true);

  // The same event again: idempotent, no second REST call, no write.
  const again = await post(h, body);
  assert.equal(again.statusCode, 200);
  assert.equal(counts(again).duplicate, 1);
  assert.equal(counts(again).applied, 0);
  assert.equal(h.requests.length, 1);
  assert.equal(h.store.applyCalls, 1);
  await h.app.close();
});

void test('an older snapshot delivered late is ignored', async () => {
  const h = await harness();
  const now = Date.now();
  // The newer event (expired) lands first.
  h.replies.set(owner, reply(subscriberReply(now, { expires: now - hour })));
  const newer = await post(h, event({ type: 'EXPIRATION' }));
  assert.equal(counts(newer).applied, 1);
  // The older one carries an older snapshot (a slow concurrent fetch): stale.
  h.replies.set(
    owner,
    reply(subscriberReply(now - 10 * 60_000, { expires: now + day })),
  );
  const older = await post(h, event({ type: 'RENEWAL' }));
  assert.equal(older.statusCode, 200);
  assert.equal(counts(older).stale, 1);
  assert.equal(h.store.rows.get(owner)?.active, false);
  assert.equal(await createIsPro(h.store)(owner), false);
  await h.app.close();
});

void test('cancellation keeps access until expiry; expiration ends it', async () => {
  const h = await harness();
  const isPro = createIsPro(h.store);
  let now = Date.now();
  h.replies.set(owner, reply(subscriberReply(now, { expires: now + 3 * day })));
  await post(h, event({ type: 'INITIAL_PURCHASE' }));
  assert.equal(await isPro(owner), true);
  now += 1000;
  h.replies.set(owner, reply(subscriberReply(now, { expires: now + 3 * day })));
  await post(h, event({ type: 'CANCELLATION' }));
  assert.equal(await isPro(owner), true);
  now += 1000;
  h.replies.set(owner, reply(subscriberReply(now, { expires: now - 1 })));
  const expired = await post(h, event({ type: 'EXPIRATION' }));
  assert.equal(counts(expired).applied, 1);
  assert.equal(h.store.rows.get(owner)?.active, false);
  assert.equal(await isPro(owner), false);
  // The entitlement gone from RevenueCat altogether also deactivates.
  now += 1000;
  h.replies.set(owner, reply(subscriberReply(now)));
  await post(h, event({ type: 'EXPIRATION' }));
  assert.equal(h.store.rows.get(owner)?.expiresAt, null);
  assert.equal(await isPro(owner), false);
  await h.app.close();
});

void test('a billing issue keeps access during the grace period', async () => {
  const h = await harness();
  const isPro = createIsPro(h.store);
  const now = Date.now();
  h.replies.set(
    owner,
    reply(subscriberReply(now, { expires: now - hour, grace: now + 6 * day })),
  );
  const response = await post(h, event({ type: 'BILLING_ISSUE' }));
  assert.equal(counts(response).applied, 1);
  const row = h.store.rows.get(owner);
  assert.ok(row);
  assert.equal(row.active, true);
  assert.equal(row.graceUntil?.getTime(), now + 6 * day);
  assert.equal(await isPro(owner), true);
  // After the grace period the same row is no longer Pro.
  h.store.now = now + 7 * day;
  assert.equal(await isPro(owner), false);
  await h.app.close();
});

void test('a REST failure returns 5xx and writes nothing', async () => {
  const failures: (() => Promise<Response>)[] = [
    () => Promise.reject(new Error(`network down ${secretKey}`)),
    () => Promise.resolve(new Response('upstream', { status: 500 })),
    () => Promise.resolve(new Response('limited', { status: 429 })),
    () => Promise.resolve(new Response('not json', { status: 200 })),
    reply({ request_date_ms: Date.now() }),
    reply({ subscriber: { entitlements: {} } }),
    reply({
      ...(subscriberReply(Date.now()) as object),
      request_date_ms: 'x',
      request_date: 'never',
    }),
    () =>
      Promise.reject(
        Object.assign(new Error('The operation was aborted due to timeout'), {
          name: 'TimeoutError',
        }),
      ),
  ];
  for (const failure of failures) {
    const h = await harness();
    h.replies.set(owner, failure);
    const response = await post(h, event());
    assert.equal(response.statusCode, 503);
    assert.equal(errorCode(response), 'billing_upstream_unavailable');
    assert.equal(h.store.applyCalls, 0);
    assert.equal(h.store.events.size, 0);
    assert.ok(!h.logs.join('\n').includes(secretKey));
    await h.app.close();
  }
  // A TRANSFER whose second account fails writes neither account.
  const h = await harness();
  const now = Date.now();
  // OPB-02: a TRANSFER names only its two lists, sources first.
  h.replies.set(owner, reply(subscriberReply(now)));
  h.replies.set(other, () =>
    Promise.resolve(new Response('', { status: 502 })),
  );
  const response = await post(
    h,
    event({
      type: 'TRANSFER',
      app_user_id: other,
      transferred_from: [owner],
      transferred_to: [other],
    }),
  );
  assert.equal(response.statusCode, 503);
  assert.equal(h.requests.length, 2);
  assert.equal(h.store.applyCalls, 0);
  await h.app.close();
});

void test('a storage failure returns 5xx so RevenueCat retries', async () => {
  const h = await harness();
  h.replies.set(
    owner,
    reply(subscriberReply(Date.now(), { expires: Date.now() + day })),
  );
  h.store.apply = () =>
    Promise.reject(
      new ApiError(
        503,
        'billing_store_unavailable',
        'retryable_transport',
        'x',
      ),
    );
  const response = await post(h, event());
  assert.equal(response.statusCode, 503);
  assert.equal(errorCode(response), 'billing_store_unavailable');
  await h.app.close();
});

void test('TRANSFER refreshes every Saker account it names and nothing else', async () => {
  const h = await harness();
  const now = Date.now();
  h.replies.set(owner, reply(subscriberReply(now)));
  h.replies.set(other, reply(subscriberReply(now, { expires: now + day })));
  const response = await post(
    h,
    event({
      type: 'TRANSFER',
      app_user_id: other,
      transferred_from: [owner, '$RCAnonymousID:old'],
      transferred_to: [other.toUpperCase()],
    }),
  );
  assert.equal(response.statusCode, 200);
  assert.equal(counts(response).applied, 2);
  assert.equal(h.requests.length, 2);
  assert.equal(h.store.rows.get(owner)?.active, false);
  assert.equal(h.store.rows.get(owner)?.originalTransactionRef, null);
  assert.equal(h.store.rows.get(other)?.active, true);
  // An unknown account (deleted) is acknowledged without a row.
  h.store.users.delete(other);
  h.replies.set(other, reply(subscriberReply(now + 1, { expires: now + day })));
  const gone = await post(h, event({ app_user_id: other, type: 'RENEWAL' }));
  assert.equal(gone.statusCode, 200);
  assert.equal(counts(gone).unknown_user, 1);
  await h.app.close();
});

void test('sandbox purchases grant Pro only when allowed', async () => {
  const now = Date.now();
  const sandbox = subscriberReply(now, { expires: now + day, sandbox: true });
  const denied = await harness();
  denied.replies.set(owner, reply(sandbox));
  await post(denied, event());
  assert.equal(denied.store.rows.get(owner)?.active, false);
  await denied.app.close();
  const allowed = await harness({ allowSandbox: true });
  allowed.replies.set(owner, reply(sandbox));
  await post(allowed, event());
  assert.equal(allowed.store.rows.get(owner)?.active, true);
  await allowed.app.close();
});

void test('listed review accounts get Pro from sandbox purchases; nobody else does', async () => {
  const now = Date.now();
  const sandbox = subscriberReply(now, { expires: now + day, sandbox: true });
  const h = await harness({ sandboxUserIds: [owner] });
  h.replies.set(owner, reply(sandbox));
  h.replies.set(other, reply(sandbox));
  await post(h, event());
  await post(h, event({ app_user_id: other, original_app_user_id: other }));
  assert.equal(h.store.rows.get(owner)?.active, true);
  assert.equal(h.store.rows.get(other)?.active, false);
  await h.app.close();
});

void test('an entitlement without a production subscription record is not Pro', async () => {
  const now = Date.now();
  const production = subscriberReply(now, { expires: now + day }) as {
    subscriber: Record<string, unknown>;
  };
  const noRecord = {
    ...production,
    subscriber: { ...production.subscriber, subscriptions: {} },
  };
  const noFlag = {
    ...production,
    subscriber: {
      ...production.subscriber,
      subscriptions: { saker_pro_monthly: { store: 'play_store' } },
    },
  };
  for (const body of [noRecord, noFlag]) {
    assert.equal(subscriberSnapshot(body, false).active, false);
    assert.equal(subscriberSnapshot(body, true).active, true);
  }
  // A record that says is_sandbox: false is a production purchase.
  assert.equal(subscriberSnapshot(production, false).active, true);
  const h = await harness();
  h.replies.set(owner, reply(noRecord));
  await post(h, event());
  assert.equal(h.store.rows.get(owner)?.active, false);
  assert.equal(await createIsPro(h.store)(owner), false);
  await h.app.close();
});

void test('logs carry no secret, token, email, receipt or account id', async () => {
  const h = await harness();
  const now = Date.now();
  h.replies.set(owner, reply(subscriberReply(now, { expires: now + day })));
  await post(h, event());
  await post(h, event(), 'Bearer wrong-' + secretKey);
  h.replies.set(owner, () =>
    Promise.reject(new Error(`boom ${secretKey} ${email}`)),
  );
  await post(h, event());
  await post(
    h,
    '{"api_version":"1.0","event":' +
      JSON.stringify({ id: 'x y', email }) +
      '}',
  );
  const text = h.logs.join('\n');
  assert.ok(h.logs.length > 0, 'expected some log lines');
  assert.ok(text.includes('billing_webhook'), 'expected the outcome line');
  for (const secret of [
    webhookAuth,
    'w'.repeat(40),
    secretKey,
    email,
    rawTransaction,
    owner,
    'Bearer',
  ])
    assert.ok(!text.includes(secret), `log leaked ${secret.slice(0, 8)}`);
  await h.app.close();
});

// ---------------------------------------------------------------------------
// Units

void test('isPro is false for non-UUIDs and fails closed on storage errors', async () => {
  const seen: string[] = [];
  const isPro = createIsPro({
    hasPro: (userId) => {
      seen.push(userId);
      return Promise.resolve(true);
    },
  });
  assert.equal(await isPro('not-a-uuid'), false);
  assert.equal(await isPro(''), false);
  assert.equal(await isPro(owner.toUpperCase()), true);
  assert.deepEqual(seen, [owner]);
  const failing = createIsPro({
    hasPro: () =>
      Promise.reject(
        new ApiError(
          503,
          'billing_store_unavailable',
          'retryable_transport',
          'x',
        ),
      ),
  });
  await assert.rejects(failing(owner), { code: 'billing_store_unavailable' });
});

void test('snapshot mapping honours expiry, grace, products and lifetime grants', () => {
  const now = Date.UTC(2026, 10, 17, 12);
  const active = subscriberSnapshot(
    subscriberReply(now, { expires: now + day }),
    false,
  );
  assert.equal(active.active, true);
  assert.equal(active.at.getTime(), now);
  assert.equal(active.periodType, 'normal');
  const grace = subscriberSnapshot(
    subscriberReply(now, { expires: now - 1, grace: now + day }),
    false,
  );
  assert.equal(grace.active, true);
  const graceOver = subscriberSnapshot(
    subscriberReply(now, { expires: now - day, grace: now - 1 }),
    false,
  );
  assert.equal(graceOver.active, false);
  // A grace end before the expiry is dropped (the database refuses it).
  const odd = subscriberSnapshot(
    subscriberReply(now, { expires: now + day, grace: now }),
    false,
  );
  assert.equal(odd.graceUntil, null);
  // No expiry is a lifetime grant: not Pro under ADR-0009.
  const lifetime = subscriberSnapshot(
    subscriberReply(now, { expires: null }),
    false,
  );
  assert.equal(lifetime.active, false);
  // request_date is used when request_date_ms is absent.
  const dated = subscriberSnapshot(
    {
      request_date: new Date(now).toISOString(),
      subscriber: { entitlements: {} },
    },
    false,
  );
  assert.equal(dated.at.getTime(), now);
  assert.equal(dated.active, false);
  assert.throws(() =>
    subscriberSnapshot(
      {
        request_date_ms: now,
        subscriber: { entitlements: { pro: { expires_date: 'soon' } } },
      },
      false,
    ),
  );
});

void test('event parsing ignores untrusted ids and caps TRANSFER fan-out', () => {
  const parsed = parseWebhookEvent(
    event({ id: 'A1', original_transaction_id: '' }),
  );
  assert.equal(parsed.originalTransactionId, null);
  assert.deepEqual(eventAccounts(parsed), [owner]);
  // BE2-04: original_app_user_id and aliases count when they are Saker customer ids.
  const opaque = 'rc_' + '0123456789abcdef'.repeat(2);
  assert.deepEqual(
    eventAccounts(
      parseWebhookEvent(
        event({
          app_user_id: '$RCAnonymousID:x',
          original_app_user_id: opaque,
          aliases: [owner.toUpperCase(), opaque, 'rc_' + 'A'.repeat(32)],
        }),
      ),
    ),
    [opaque, owner],
  );
  assert.throws(() => parseWebhookEvent(event({ original_app_user_id: 7 })), {
    code: 'invalid_request',
  });
  assert.throws(() => parseWebhookEvent(event({ aliases: 'x' })), {
    code: 'invalid_request',
  });
  const many = parseWebhookEvent(
    event({
      type: 'TRANSFER',
      transferred_from: Array.from(
        { length: 11 },
        (_, i) => `11111111-2222-4333-8444-${String(i).padStart(12, '0')}`,
      ),
    }),
  );
  assert.throws(() => eventAccounts(many), { code: 'invalid_request' });
  assert.deepEqual(
    eventAccounts(
      parseWebhookEvent(
        event({
          app_user_id: '$RCAnonymousID:x',
          original_app_user_id: '$RCAnonymousID:x',
          aliases: ['$RCAnonymousID:x'],
        }),
      ),
    ),
    [],
  );
  assert.equal(transactionRef(null), null);
});

void test('the Postgres store calls only the billing functions and hides driver errors', async () => {
  const calls: { text: string; values: unknown[] }[] = [];
  const store = new PgBillingStore({
    query: (text, values) => {
      calls.push({ text, values });
      if (text.includes('billing_apply_entitlement'))
        return Promise.resolve({
          rows: [{ result: { status: 'stale', is_pro: false } }],
        });
      return Promise.resolve({ rows: [{ result: true }] });
    },
  });
  assert.equal(await store.eventProcessed('E1', owner), true);
  assert.equal(await store.hasPro(owner), true);
  const at = new Date(Date.UTC(2026, 10, 17));
  assert.equal(
    await store.apply({
      userId: owner,
      eventId: 'E1',
      eventType: 'RENEWAL',
      sourceEventAt: at,
      active: true,
      expiresAt: at,
      graceUntil: null,
      periodType: 'normal',
      store: 'app_store',
      productId: 'saker_pro_yearly',
      originalTransactionRef: null,
    }),
    'stale',
  );
  assert.ok(
    calls.every((call) =>
      /^select saker_semantic\.billing_[a-z_]+\(/.test(call.text),
    ),
  );
  assert.equal(calls[2]?.values[3], at.toISOString());
  const broken = new PgBillingStore({
    query: () => Promise.reject(new Error(`password=${secretKey}`)),
  });
  await assert.rejects(broken.hasPro(owner), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, 'billing_store_unavailable');
    assert.ok(!error.message.includes(secretKey));
    return true;
  });
  const odd = new PgBillingStore({
    query: () => Promise.resolve({ rows: [{ result: { status: 'weird' } }] }),
  });
  await assert.rejects(
    odd.apply({
      userId: owner,
      eventId: 'E',
      eventType: 'RENEWAL',
      sourceEventAt: at,
      active: false,
      expiresAt: null,
      graceUntil: null,
      periodType: null,
      store: null,
      productId: null,
      originalTransactionRef: null,
    }),
    { code: 'billing_store_unavailable' },
  );
  assert.match(
    billingFunctionsQuery,
    /billing_apply_entitlement\(uuid,text,text,timestamptz,boolean,timestamptz,timestamptz,text,text,text,text\)/,
  );
});

// ---------------------------------------------------------------------------
// Web subscription management link

function webReply(at: number, store: string, url: unknown): unknown {
  const body = subscriberReply(at, { expires: at + day }) as {
    subscriber: Record<string, unknown> & {
      subscriptions: { saker_pro_monthly: Record<string, unknown> };
    };
  };
  body.subscriber.subscriptions.saker_pro_monthly.store = store;
  body.subscriber.management_url = url;
  return body;
}

void test('the management link is given only for saker.fit subscriptions', () => {
  const now = Date.now();
  const portal = 'https://billing.example.invalid/manage/abc';
  assert.equal(webManagementUrl(webReply(now, 'rc_billing', portal)), portal);
  assert.equal(webManagementUrl(webReply(now, 'stripe', portal)), portal);
  // App store subscriptions are managed in that store.
  assert.equal(webManagementUrl(webReply(now, 'app_store', portal)), null);
  assert.equal(webManagementUrl(webReply(now, 'play_store', portal)), null);
  assert.equal(webManagementUrl(subscriberReply(now)), null);
  for (const bad of ['http://billing.example.invalid/x', 'not a url', 7, null])
    assert.equal(webManagementUrl(webReply(now, 'rc_billing', bad)), null);
  assert.throws(() => webManagementUrl({}), ApiError);
});

const principals: Record<string, unknown> = {
  owner: { subject: owner, accessToken: 'owner' },
  delegated: {
    subject: owner,
    accessToken: 'delegated',
    delegation: {
      issuer: 'https://saker.fit/mcp',
      audience: 'https://saker.test/api/v1',
      clientId: 'saker_website',
    },
  },
};
const fakeVerifier: AuthVerifier = {
  verifyBearerToken: (token) => {
    const principal = principals[token];
    return principal === undefined
      ? Promise.reject(
          new ApiError(
            401,
            'authentication_required',
            'authentication_required',
            'Sign in.',
          ),
        )
      : Promise.resolve(principal as never);
  },
};

void test('GET /v1/billing/manage answers for the caller only', async () => {
  const h = await harness({ authVerifier: fakeVerifier });
  const now = Date.now();
  const portal = 'https://billing.example.invalid/manage/abc';
  h.replies.set(owner, reply(webReply(now, 'rc_billing', portal)));
  const ok = await h.app.inject({
    url: billingManagePath,
    headers: { authorization: 'Bearer owner' },
  });
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(ok.json(), { manage_url: portal });
  assert.equal(ok.headers['cache-control'], 'no-store');
  assert.ok(h.requests.at(-1)?.url.endsWith(`/subscribers/${owner}`));

  const anonymous = await h.app.inject({ url: billingManagePath });
  assert.equal(anonymous.statusCode, 401);
  const delegated = await h.app.inject({
    url: billingManagePath,
    headers: { authorization: 'Bearer delegated' },
  });
  assert.equal(delegated.statusCode, 403);
  assert.equal(h.requests.length, 1);

  h.replies.set(owner, () => Promise.reject(new Error('down')));
  const down = await h.app.inject({
    url: billingManagePath,
    headers: { authorization: 'Bearer owner' },
  });
  assert.equal(down.statusCode, 503);
  assert.equal(errorCode(down), 'billing_upstream_unavailable');
  await h.app.close();
});

// ---------------------------------------------------------------------------
// BE2-04: opaque RevenueCat customer ids

const opaqueOwner = 'rc_' + 'a1'.repeat(16);
const opaqueGone = 'rc_' + 'b2'.repeat(16);

/** A store with the round-2 text overloads: opaque ids resolve to accounts. */
class ResolvingBillingStore extends MemoryBillingStore {
  public readonly opaque = new Map([[opaqueOwner, owner]]);
  public resolveCustomer(customerId: string): Promise<string | null> {
    const user = this.opaque.get(customerId) ?? customerId;
    return Promise.resolve(this.users.has(user) ? user : null);
  }
  public customerIds(userId: string): Promise<string[]> {
    const ids = [...this.opaque].filter(([, u]) => u === userId);
    return Promise.resolve([...ids.map(([id]) => id), userId]);
  }
  public override apply(write: EntitlementWrite): Promise<ApplyStatus> {
    const user = this.opaque.get(write.userId) ?? write.userId;
    return super.apply({ ...write, userId: user });
  }
}

async function resolvingHarness(
  overrides: { sandboxUserIds?: readonly string[] } = {},
) {
  const store = new ResolvingBillingStore();
  const requests: string[] = [];
  const replies = new Map<string, () => Promise<Response>>();
  const fetch: BillingFetch = (url) => {
    requests.push(url);
    const id = decodeURIComponent(url.split('/').pop() ?? '');
    const answer = replies.get(id);
    return answer === undefined
      ? Promise.resolve(new Response('{}', { status: 404 }))
      : answer();
  };
  const app = await buildApp({
    config,
    authVerifier: fakeVerifier,
    store: new UnavailableSyncStore(),
    billing: createBillingRuntime(
      { ...settings, sandboxUserIds: overrides.sandboxUserIds ?? [] },
      store,
      fetch,
    ),
  });
  return { app, store, requests, replies };
}

void test('opaque ids are refreshed; unknown ids never reach RevenueCat (BE2-10)', async () => {
  const h = await resolvingHarness();
  const now = Date.now();
  h.replies.set(
    opaqueOwner,
    reply(subscriberReply(now, { expires: now + day })),
  );
  h.replies.set(owner, reply(subscriberReply(now)));
  const response = await h.app.inject({
    method: 'POST',
    url: revenueCatWebhookPath,
    headers: { 'content-type': 'application/json', authorization: webhookAuth },
    payload: JSON.stringify(
      event({
        app_user_id: opaqueOwner,
        original_app_user_id: owner,
        aliases: [owner, opaqueOwner, opaqueGone],
      }),
    ),
  });
  assert.equal(response.statusCode, 200);
  // The UUID and its opaque alias are one account: both customers are read, one write.
  assert.deepEqual(response.json(), {
    status: 'processed',
    applied: 1,
    stale: 0,
    duplicate: 0,
    unknown_user: 1,
  });
  assert.deepEqual(
    h.requests.map((url) => url.split('/').pop()),
    [opaqueOwner, owner],
  );
  assert.equal(await h.store.hasPro(owner), true);
  const written = h.store.rows.get(owner);
  assert.equal(written?.originalTransactionRef, transactionRef(rawTransaction));

  // A deleted account's ids: acknowledged, nothing fetched, nothing written.
  h.store.users.delete(owner);
  const before = h.requests.length;
  const gone = await h.app.inject({
    method: 'POST',
    url: revenueCatWebhookPath,
    headers: { 'content-type': 'application/json', authorization: webhookAuth },
    payload: JSON.stringify(
      event({ type: 'EXPIRATION', app_user_id: owner, aliases: [opaqueOwner] }),
    ),
  });
  assert.equal(gone.statusCode, 200);
  assert.equal(counts(gone).unknown_user, 2);
  assert.equal(h.requests.length, before);
  await h.app.close();
});

void test('a TRANSFER from the legacy UUID to the opaque id of one account keeps Pro (BE3-01)', async () => {
  const h = await resolvingHarness();
  const now = Date.now();
  // The purchase moved: the opaque customer holds it, the UUID customer is now empty.
  h.replies.set(
    opaqueOwner,
    reply(subscriberReply(now, { expires: now + day })),
  );
  h.replies.set(owner, reply(subscriberReply(now + 1)));
  const send = (payload: Record<string, unknown>) =>
    h.app.inject({
      method: 'POST',
      url: revenueCatWebhookPath,
      headers: {
        'content-type': 'application/json',
        authorization: webhookAuth,
      },
      payload: JSON.stringify(event(payload)),
    });
  const response = await send({
    type: 'TRANSFER',
    app_user_id: null,
    original_app_user_id: null,
    aliases: [],
    transferred_from: [owner],
    transferred_to: [opaqueOwner],
  });
  assert.equal(response.statusCode, 200);
  assert.equal(counts(response).applied, 1);
  assert.deepEqual(
    h.requests.map((url) => url.split('/').pop()).sort(),
    [opaqueOwner, owner].sort(),
  );
  assert.equal(await h.store.hasPro(owner), true);
  assert.equal(h.store.rows.get(owner)?.expiresAt?.getTime(), now + day);
  // An event that names only the UUID customer still reads the opaque one.
  h.requests.length = 0;
  h.replies.set(
    opaqueOwner,
    reply(subscriberReply(now + 10, { expires: now + day })),
  );
  h.replies.set(owner, reply(subscriberReply(now + 11)));
  const legacyOnly = await send({
    id: 'evt_legacy_only',
    type: 'CANCELLATION',
    app_user_id: owner,
    original_app_user_id: owner,
    aliases: [],
  });
  assert.equal(legacyOnly.statusCode, 200);
  assert.equal(counts(legacyOnly).applied, 1);
  assert.deepEqual(
    h.requests.map((url) => url.split('/').pop()),
    [owner, opaqueOwner],
  );
  assert.equal(await h.store.hasPro(owner), true);
  // BE5-02: when the opaque customer holds no entitlement but the account holds Pro, the
  // legacy UUID customer is read before Pro is switched off. Pro ends when both hold none.
  h.requests.length = 0;
  h.replies.set(opaqueOwner, reply(subscriberReply(now + 20)));
  h.replies.set(owner, reply(subscriberReply(now + 21)));
  const expired = await send({
    id: 'evt_expired',
    type: 'EXPIRATION',
    app_user_id: opaqueOwner,
    original_app_user_id: opaqueOwner,
    aliases: [],
  });
  assert.equal(counts(expired).applied, 1);
  assert.deepEqual(
    h.requests.map((url) => url.split('/').pop()),
    [opaqueOwner, owner],
  );
  assert.equal(await h.store.hasPro(owner), false);
  // BE4-04: an event about the opaque customer alone, for an account without Pro, never
  // sends the account UUID to RevenueCat (a read would create a UUID customer).
  h.requests.length = 0;
  h.replies.set(opaqueOwner, reply(subscriberReply(now + 30)));
  const again = await send({
    id: 'evt_expired_again',
    type: 'EXPIRATION',
    app_user_id: opaqueOwner,
    original_app_user_id: opaqueOwner,
    aliases: [],
  });
  assert.equal(counts(again).applied, 1);
  assert.deepEqual(
    h.requests.map((url) => url.split('/').pop()),
    [opaqueOwner],
  );
  assert.equal(await h.store.hasPro(owner), false);
  await h.app.close();
});

void test('an opaque customer expiring while the legacy UUID customer is active keeps Pro (BE5-02)', async () => {
  const h = await resolvingHarness();
  const now = Date.now();
  const send = (payload: Record<string, unknown>) =>
    h.app.inject({
      method: 'POST',
      url: revenueCatWebhookPath,
      headers: {
        'content-type': 'application/json',
        authorization: webhookAuth,
      },
      payload: JSON.stringify(event(payload)),
    });
  // A legacy subscription on the UUID customer grants Pro.
  h.replies.set(owner, reply(subscriberReply(now, { expires: now + day })));
  h.replies.set(opaqueOwner, reply(subscriberReply(now + 1)));
  const renewal = await send({
    id: 'evt_legacy_renewal',
    type: 'RENEWAL',
    app_user_id: owner,
    original_app_user_id: owner,
    aliases: [],
  });
  assert.equal(counts(renewal).applied, 1);
  assert.equal(await h.store.hasPro(owner), true);
  // A second purchase on the opaque customer expires; the event names only that id.
  h.requests.length = 0;
  h.replies.set(opaqueOwner, reply(subscriberReply(now + 10)));
  h.replies.set(
    owner,
    reply(subscriberReply(now + 11, { expires: now + day })),
  );
  const expired = await send({
    id: 'evt_opaque_expired',
    type: 'EXPIRATION',
    app_user_id: opaqueOwner,
    original_app_user_id: opaqueOwner,
    aliases: [],
  });
  assert.equal(counts(expired).applied, 1);
  assert.deepEqual(
    h.requests.map((url) => url.split('/').pop()),
    [opaqueOwner, owner],
  );
  assert.equal(await h.store.hasPro(owner), true);
  assert.equal(h.store.rows.get(owner)?.expiresAt?.getTime(), now + day);
  await h.app.close();
});

void test('mergeSnapshots prefers any active customer and the newest read time', () => {
  const at = (ms: number) => new Date(ms);
  const base = {
    graceUntil: null,
    periodType: 'normal' as const,
    store: 'app_store',
    productId: 'saker_pro_monthly',
  };
  const inactive = { ...base, at: at(30), active: false, expiresAt: null };
  const shortActive = { ...base, at: at(10), active: true, expiresAt: at(100) };
  const longActive = { ...base, at: at(20), active: true, expiresAt: at(200) };
  const merged = mergeSnapshots([inactive, shortActive, longActive]);
  assert.equal(merged.active, true);
  assert.equal(merged.expiresAt?.getTime(), 200);
  assert.equal(merged.at.getTime(), 30);
  const none = mergeSnapshots([inactive, { ...inactive, at: at(5) }]);
  assert.equal(none.active, false);
  assert.equal(none.at.getTime(), 30);
  assert.throws(() => mergeSnapshots([]));
});

void test('the sandbox allow-list applies to the account an opaque id resolves to', async () => {
  const h = await resolvingHarness({ sandboxUserIds: [owner] });
  const now = Date.now();
  h.replies.set(
    opaqueOwner,
    reply(subscriberReply(now, { expires: now + day, sandbox: true })),
  );
  h.replies.set(owner, reply(subscriberReply(now)));
  const response = await h.app.inject({
    method: 'POST',
    url: revenueCatWebhookPath,
    headers: { 'content-type': 'application/json', authorization: webhookAuth },
    payload: JSON.stringify(
      event({
        app_user_id: opaqueOwner,
        original_app_user_id: null,
        aliases: [],
      }),
    ),
  });
  assert.equal(response.statusCode, 200);
  assert.equal(await h.store.hasPro(owner), true);
  await h.app.close();
});

void test('GET /v1/billing/manage tries the opaque id first, then the legacy UUID', async () => {
  const h = await resolvingHarness();
  const now = Date.now();
  const portal = 'https://billing.example.invalid/manage/abc';
  h.replies.set(opaqueOwner, reply(subscriberReply(now)));
  h.replies.set(owner, reply(webReply(now, 'rc_billing', portal)));
  // BE4-04: without Pro the legacy UUID is not sent to RevenueCat.
  const free = await h.app.inject({
    url: billingManagePath,
    headers: { authorization: 'Bearer owner' },
  });
  assert.equal(free.statusCode, 200);
  assert.deepEqual(free.json(), { manage_url: null });
  assert.deepEqual(
    h.requests.map((url) => url.split('/').pop()),
    [opaqueOwner],
  );
  h.requests.length = 0;
  // A Pro account whose subscription is still on the UUID customer reaches it.
  h.store.rows.set(owner, {
    userId: owner,
    eventId: 'E0',
    eventType: 'RENEWAL',
    sourceEventAt: new Date(now),
    active: true,
    expiresAt: new Date(now + day),
    graceUntil: null,
    periodType: 'normal',
    store: 'rc_billing',
    productId: 'saker_pro_monthly',
    originalTransactionRef: null,
  });
  const legacy = await h.app.inject({
    url: billingManagePath,
    headers: { authorization: 'Bearer owner' },
  });
  assert.equal(legacy.statusCode, 200);
  assert.deepEqual(legacy.json(), { manage_url: portal });
  assert.deepEqual(
    h.requests.map((url) => url.split('/').pop()),
    [opaqueOwner, owner],
  );
  h.requests.length = 0;
  h.replies.set(opaqueOwner, reply(webReply(now, 'rc_billing', portal)));
  const opaque = await h.app.inject({
    url: billingManagePath,
    headers: { authorization: 'Bearer owner' },
  });
  assert.deepEqual(opaque.json(), { manage_url: portal });
  assert.deepEqual(
    h.requests.map((url) => url.split('/').pop()),
    [opaqueOwner],
  );
  await h.app.close();
});

void test('the Postgres store uses the text overloads only when they are installed', async () => {
  const calls: { text: string; values: unknown[] }[] = [];
  const db = {
    query: (text: string, values: unknown[]) => {
      calls.push({ text, values });
      if (text.includes('billing_resolve_customer'))
        return Promise.resolve({ rows: [{ result: owner.toUpperCase() }] });
      if (text.includes('billing_customer_ids'))
        return Promise.resolve({
          rows: [{ result: [owner, opaqueOwner, 'junk'] }],
        });
      if (text.includes('billing_apply_entitlement'))
        return Promise.resolve({ rows: [{ result: { status: 'applied' } }] });
      return Promise.resolve({ rows: [{ result: false }] });
    },
  };
  const write: EntitlementWrite = {
    userId: opaqueOwner,
    eventId: 'E1',
    eventType: 'RENEWAL',
    sourceEventAt: new Date(),
    active: true,
    expiresAt: null,
    graceUntil: null,
    periodType: 'normal',
    store: 'app_store',
    productId: null,
    originalTransactionRef: null,
  };
  const current = new PgBillingStore(db, true);
  assert.equal(await current.resolveCustomer(opaqueOwner), owner);
  assert.deepEqual(await current.customerIds(owner), [opaqueOwner, owner]);
  assert.equal(await current.eventProcessed('E1', opaqueOwner), false);
  assert.equal(await current.apply(write), 'applied');
  assert.equal(await current.resolveCustomer('rc_short'), null);
  assert.match(calls[0]?.text ?? '', /billing_resolve_customer\(\$1::text\)/);
  assert.match(
    calls[2]?.text ?? '',
    /billing_event_processed\(\$1,\$2::text\)/,
  );
  assert.match(calls[3]?.text ?? '', /billing_apply_entitlement\(\$1::text,/);
  assert.equal(calls.length, 4);

  // Before the migration: legacy UUIDs only, through the uuid signatures.
  calls.length = 0;
  const legacy = new PgBillingStore(db);
  assert.equal(await legacy.resolveCustomer(owner.toUpperCase()), owner);
  assert.equal(await legacy.resolveCustomer(opaqueOwner), null);
  assert.deepEqual(await legacy.customerIds(owner), [owner]);
  await assert.rejects(legacy.eventProcessed('E1', opaqueOwner), {
    code: 'billing_store_unavailable',
  });
  await assert.rejects(legacy.apply(write), {
    code: 'billing_store_unavailable',
  });
  assert.equal(await legacy.eventProcessed('E1', owner), false);
  assert.equal(calls.length, 1);
  assert.match(calls[0]?.text ?? '', /\$2::uuid/);

  // Feature detection never errors on a missing function.
  assert.match(
    billingCustomerFunctionsQuery,
    /to_regprocedure\('saker_semantic\.billing_resolve_customer\(text\)'\)/,
  );
  assert.match(billingCustomerFunctionsQuery, /coalesce\(/);
});

void test('pg_net reachability warns once and does not make the role unsafe (BE2-01)', () => {
  const safeColumn = restrictedSemanticRoleQuery.split(' as safe')[0] ?? '';
  assert.ok(!safeColumn.includes("'net'"));
  assert.match(restrictedSemanticRoleQuery, / as net_reachable/);
  const lines: string[] = [];
  warnIfSemanticRoleReachesNet({ safe: true, net_reachable: false }, (l) =>
    lines.push(l),
  );
  assert.equal(lines.length, 0);
  warnIfSemanticRoleReachesNet({ safe: true, net_reachable: true }, (l) =>
    lines.push(l),
  );
  warnIfSemanticRoleReachesNet({ safe: true, net_reachable: true }, (l) =>
    lines.push(l),
  );
  assert.equal(lines.length, 1);
  const logged = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
  assert.equal(logged.level, 'warn');
  assert.equal(logged.code, 'saker_semantic_pg_net_reachable');
  assert.ok(!/postgres(ql)?:\/\/|password/i.test(lines[0] ?? ''));
});

// ---------------------------------------------------------------------------
// OPB-02 / OP-DB-04: Pro only for the account that owns the purchasing customer.
// OP-AU-02: a TRANSFER carries the AI usage of the period to the new account.

/** Records carryAiUsage calls (the database keeps the larger figure, so repeats are harmless). */
class CarryingBillingStore extends MemoryBillingStore {
  public readonly carries: [string, string][] = [];
  public carryAiUsage(fromUserId: string, toUserId: string): Promise<void> {
    this.carries.push([fromUserId, toUserId]);
    return Promise.resolve();
  }
}

void test('aliases of two Saker accounts grant Pro only to the purchaser (OPB-02)', async () => {
  const h = await harness();
  const now = Date.now();
  const active = reply(subscriberReply(now, { expires: now + day }));
  h.replies.set(owner, active);
  h.replies.set(other, active);
  const response = await post(
    h,
    event({ type: 'RENEWAL', app_user_id: owner, aliases: [owner, other] }),
  );
  assert.equal(response.statusCode, 200);
  assert.equal(counts(response).applied, 1);
  assert.equal(counts(response).refused, 1);
  assert.equal(h.store.rows.get(owner)?.active, true);
  assert.equal(h.store.rows.has(other), false);
  // The other account is never read from RevenueCat either.
  assert.ok(h.requests.every((r) => !r.url.endsWith(other)));
  const alert = h.logs.find((line) =>
    line.includes('billing_webhook_ambiguous_accounts'),
  );
  assert.ok(alert !== undefined);
  assert.ok(!alert.includes(owner) && !alert.includes(other));

  // No purchaser account among them (anonymous app_user_id): nothing is written.
  const anonymous = await post(
    h,
    event({
      type: 'RENEWAL',
      app_user_id: '$RCAnonymousID:x',
      original_app_user_id: other,
      aliases: [owner, other],
    }),
  );
  assert.equal(anonymous.statusCode, 200);
  assert.equal(counts(anonymous).applied, 0);
  assert.equal(counts(anonymous).refused, 2);
  assert.equal(h.store.rows.has(other), false);

  // One account named under several ids is unaffected (no refused key).
  h.replies.set(owner, reply(subscriberReply(now + 1, { expires: now + day })));
  const single = await post(h, event({ type: 'RENEWAL' }));
  assert.equal(counts(single).applied, 1);
  assert.equal(counts(single).refused, undefined);
  await h.app.close();
});

void test('an alias account loses Pro on expiry or refund but is never granted it (R6V-06)', async () => {
  const h = await harness();
  const now = Date.now();
  // The other account holds Pro (its own row) ending in two days.
  h.store.rows.set(other, {
    userId: other,
    eventId: 'seed',
    eventType: 'INITIAL_PURCHASE',
    sourceEventAt: new Date(now - day),
    active: true,
    expiresAt: new Date(now + 2 * day),
    graceUntil: null,
    periodType: 'normal',
    store: 'app_store',
    productId: null,
    originalTransactionRef: null,
  });
  // A renewal on the aliased (shared) customer that would extend Pro: never written to other.
  const extended = reply(subscriberReply(now, { expires: now + 30 * day }));
  h.replies.set(owner, extended);
  h.replies.set(other, extended);
  const renewal = await post(
    h,
    event({
      id: 'R6V06-renew',
      type: 'RENEWAL',
      app_user_id: owner,
      aliases: [owner, other],
    }),
  );
  assert.equal(renewal.statusCode, 200);
  assert.equal(counts(renewal).applied, 1);
  assert.equal(counts(renewal).refused, 1);
  assert.equal(h.store.rows.get(other)?.eventId, 'seed');
  assert.equal(h.store.rows.get(other)?.expiresAt?.getTime(), now + 2 * day);
  assert.equal(h.store.rows.get(owner)?.active, true);

  // A refund / expiry on the same customer: Pro is removed from both accounts.
  const lapsed = reply(subscriberReply(now + 1));
  h.replies.set(owner, lapsed);
  h.replies.set(other, lapsed);
  const expiry = await post(
    h,
    event({
      id: 'R6V06-expire',
      type: 'EXPIRATION',
      app_user_id: owner,
      aliases: [owner, other],
    }),
  );
  assert.equal(expiry.statusCode, 200);
  assert.equal(counts(expiry).applied, 2);
  assert.equal(counts(expiry).refused, 1);
  assert.equal(h.store.rows.get(owner)?.active, false);
  assert.equal(h.store.rows.get(other)?.active, false);
  assert.equal(h.store.rows.get(other)?.originalTransactionRef, null);
  assert.equal(await h.store.hasPro(other), false);

  // Without Pro, a later grant still never reaches the alias account.
  const later = reply(subscriberReply(now + 2, { expires: now + 30 * day }));
  h.replies.set(owner, later);
  h.replies.set(other, later);
  const again = await post(
    h,
    event({
      id: 'R6V06-again',
      type: 'RENEWAL',
      app_user_id: owner,
      aliases: [owner, other],
    }),
  );
  assert.equal(counts(again).applied, 1);
  assert.equal(h.store.rows.get(other)?.active, false);
  assert.equal(await h.store.hasPro(other), false);
  await h.app.close();
});

void test('a TRANSFER moves Pro to one target and never grants a source (OPB-02)', async () => {
  const h = await harness();
  const now = Date.now();
  // Two targets: refused as a whole.
  h.replies.set(owner, reply(subscriberReply(now, { expires: now + day })));
  h.replies.set(other, reply(subscriberReply(now, { expires: now + day })));
  const ambiguous = await post(
    h,
    event({
      type: 'TRANSFER',
      app_user_id: null,
      transferred_from: ['$RCAnonymousID:old'],
      transferred_to: [owner, other],
    }),
  );
  assert.equal(ambiguous.statusCode, 200);
  assert.equal(counts(ambiguous).applied, 0);
  assert.equal(counts(ambiguous).refused, 2);
  assert.equal(h.requests.length, 0);
  assert.equal(h.store.applyCalls, 0);
  // Aliases of a TRANSFER are not accounts: only the two lists count.
  assert.deepEqual(
    eventAccounts(
      parseWebhookEvent(
        event({
          type: 'TRANSFER',
          app_user_id: other,
          aliases: [other],
          transferred_from: [],
          transferred_to: [owner],
        }),
      ),
    ),
    [owner],
  );
  // A source that still reads as Pro is not written by the transfer.
  const response = await post(
    h,
    event({
      type: 'TRANSFER',
      app_user_id: other,
      transferred_from: [owner],
      transferred_to: [other],
    }),
  );
  assert.equal(response.statusCode, 200);
  assert.equal(counts(response).applied, 1);
  assert.equal(counts(response).refused, 1);
  assert.equal(h.store.rows.get(other)?.active, true);
  assert.equal(
    h.store.rows.get(other)?.originalTransactionRef,
    transactionRef(rawTransaction),
  );
  assert.equal(h.store.rows.has(owner), false);
  assert.ok(
    h.logs.some((line) =>
      line.includes('billing_transfer_source_still_active'),
    ),
  );
  await h.app.close();
});

void test('a TRANSFER carries the AI usage of the period to the target (OP-AU-02)', async () => {
  const store = new CarryingBillingStore();
  const now = Date.now();
  const replies = new Map<string, () => Promise<Response>>([
    [owner, reply(subscriberReply(now))],
    [other, reply(subscriberReply(now, { expires: now + day }))],
  ]);
  const app = await buildApp({
    config,
    authVerifier: verifier,
    store: new UnavailableSyncStore(),
    billing: createBillingRuntime(settings, store, (url) => {
      const id = decodeURIComponent(url.split('/').pop() ?? '');
      const answer = replies.get(id);
      return answer === undefined
        ? Promise.resolve(new Response('{}', { status: 404 }))
        : answer();
    }),
  });
  const transfer = event({
    type: 'TRANSFER',
    app_user_id: other,
    transferred_from: [owner],
    transferred_to: [other],
  });
  const send = () =>
    app.inject({
      method: 'POST',
      url: revenueCatWebhookPath,
      headers: {
        'content-type': 'application/json',
        authorization: webhookAuth,
      },
      payload: JSON.stringify(transfer),
    });
  const first = await send();
  assert.equal(first.statusCode, 200);
  assert.deepEqual(store.carries, [[owner, other]]);
  assert.equal(await store.hasPro(other), true);
  assert.equal(await store.hasPro(owner), false);
  // A redelivery carries and writes nothing new.
  const again = await send();
  assert.equal(counts(again).duplicate, 2);
  assert.deepEqual(store.carries, [[owner, other]]);
  // A renewal is not a transfer: nothing is carried.
  await app.inject({
    method: 'POST',
    url: revenueCatWebhookPath,
    headers: { 'content-type': 'application/json', authorization: webhookAuth },
    payload: JSON.stringify(
      event({ type: 'RENEWAL', app_user_id: other, aliases: [other] }),
    ),
  });
  assert.equal(store.carries.length, 1);
  await app.close();

  // The Postgres store calls the function only once it is installed.
  const calls: string[] = [];
  const db = {
    query: (text: string) => {
      calls.push(text);
      return Promise.resolve({ rows: [{ result: { status: 'carried' } }] });
    },
  };
  await new PgBillingStore(db, true).carryAiUsage(owner, other);
  assert.equal(calls.length, 0);
  await new PgBillingStore(db, true, true).carryAiUsage(owner, other);
  assert.deepEqual(calls, [
    'select saker_semantic.billing_carry_ai_usage($1::uuid,$2::uuid) as result',
  ]);
  await assert.rejects(
    new PgBillingStore(db, true, true).carryAiUsage('x', other),
    { code: 'billing_store_unavailable' },
  );
  assert.match(
    billingCarryFunctionQuery,
    /to_regprocedure\('saker_semantic\.billing_carry_ai_usage\(uuid,uuid\)'\)/,
  );
});

// ---------------------------------------------------------------------------
// Saker Pro bought from a self-hosted account (migration 20261209110000)

const selfHostId = 'sh_' + 'c3'.repeat(16);
const selfHostStandIn = '9e0b0000-0000-4000-8000-0000000005aa';

/** A store with the self-hosted functions: sh_ ids get a stand-in account when asked. */
class SelfHostBillingStore extends ResolvingBillingStore {
  public readonly selfHost = new Map<string, string>();
  public created = 0;
  /** No more stand-ins today (the database's daily limit). */
  public full = false;
  public readonly carries: [string, string][] = [];
  public carryAiUsage(fromUserId: string, toUserId: string): Promise<void> {
    this.carries.push([fromUserId, toUserId]);
    return Promise.resolve();
  }
  public override resolveCustomer(customerId: string): Promise<string | null> {
    const standIn = this.selfHost.get(customerId);
    if (standIn !== undefined) return Promise.resolve(standIn);
    if (customerId.startsWith('sh_')) return Promise.resolve(null);
    return super.resolveCustomer(customerId);
  }
  public selfHostAccount(customerId: string): Promise<string | null> {
    if (!this.selfHost.has(customerId)) {
      if (this.full) return Promise.reject(new Error('full'));
      const standIn =
        this.created === 0
          ? selfHostStandIn
          : selfHostStandIn.slice(0, -2) + String(10 + this.created);
      this.created += 1;
      this.selfHost.set(customerId, standIn);
      this.users.add(standIn);
    }
    return Promise.resolve(this.selfHost.get(customerId) ?? null);
  }
  public override apply(write: EntitlementWrite): Promise<ApplyStatus> {
    const user = this.selfHost.get(write.userId) ?? write.userId;
    return super.apply({ ...write, userId: user });
  }
}

async function selfHostHarness() {
  const store = new SelfHostBillingStore();
  const requests: string[] = [];
  const replies = new Map<string, () => Promise<Response>>();
  const fetch: BillingFetch = (url) => {
    requests.push(url);
    const id = decodeURIComponent(url.split('/').pop() ?? '');
    const answer = replies.get(id);
    return answer === undefined
      ? Promise.resolve(new Response('{}', { status: 404 }))
      : answer();
  };
  const app = await buildApp({
    config,
    authVerifier: fakeVerifier,
    store: new UnavailableSyncStore(),
    billing: createBillingRuntime(settings, store, fetch),
  });
  return { app, store, requests, replies };
}

void test('a self-hosted purchase needs no saker.fit login', async () => {
  const h = await selfHostHarness();
  const now = Date.now();
  const status = () =>
    h.app.inject({
      url: selfHostProStatusPath,
      headers: { authorization: `Bearer ${selfHostId}` },
    });
  assert.deepEqual((await status()).json(), { is_pro: false });

  // Nothing bought yet: no stand-in account is made.
  h.replies.set(selfHostId, reply(subscriberReply(now)));
  const before = await h.app.inject({
    method: 'POST',
    url: selfHostProRefreshPath,
    headers: { authorization: `Bearer ${selfHostId}` },
  });
  assert.deepEqual(before.json(), { is_pro: false });
  assert.equal(h.store.created, 0);

  // Bought: RevenueCat says so, and Pro is on at once.
  h.replies.set(
    selfHostId,
    reply(subscriberReply(now + 1000, { expires: now + day })),
  );
  const after = await h.app.inject({
    method: 'POST',
    url: selfHostProRefreshPath,
    headers: { authorization: `Bearer ${selfHostId}` },
  });
  assert.deepEqual(after.json(), { is_pro: true });
  assert.equal(h.store.created, 1);
  assert.deepEqual((await status()).json(), { is_pro: true });

  // Anything that is not a self-hosted id is refused unread.
  const wrong = await h.app.inject({
    url: selfHostProStatusPath,
    headers: { authorization: 'Bearer owner' },
  });
  assert.equal(wrong.statusCode, 401);
  await h.app.close();
});

void test('made-up self-hosted ids cannot spend RevenueCat calls without limit', async () => {
  const h = await selfHostHarness();
  const refresh = (id: string) =>
    h.app.inject({
      method: 'POST',
      url: selfHostProRefreshPath,
      headers: { authorization: `Bearer ${id}` },
    });
  const now = Date.now();
  h.replies.set(
    selfHostId,
    reply(subscriberReply(now, { expires: now + day })),
  );
  assert.deepEqual((await refresh(selfHostId)).json(), { is_pro: true });
  let refused = 0;
  for (let i = 0; i < 620; i++) {
    const made = `sh_${i.toString(16).padStart(32, '0')}`;
    if ((await refresh(made)).statusCode === 429) refused++;
  }
  assert.equal(refused, 21);
  // Someone whose purchase was seen is not held up by it.
  assert.deepEqual((await refresh(selfHostId)).json(), { is_pro: true });
  // Nor is someone the database knows but this process has not seen yet (after a restart).
  const earlier = 'sh_' + 'e5'.repeat(16);
  await h.store.selfHostAccount(earlier);
  h.replies.set(earlier, reply(subscriberReply(now, { expires: now + day })));
  assert.deepEqual((await refresh(earlier)).json(), { is_pro: true });
  await h.app.close();
});

void test('the webhook makes the stand-in account for a self-hosted purchase', async () => {
  const h = await selfHostHarness();
  const now = Date.now();
  h.replies.set(
    selfHostId,
    reply(subscriberReply(now, { expires: now + day })),
  );
  const response = await h.app.inject({
    method: 'POST',
    url: revenueCatWebhookPath,
    headers: { 'content-type': 'application/json', authorization: webhookAuth },
    payload: JSON.stringify(
      event({
        app_user_id: selfHostId,
        original_app_user_id: selfHostId,
        aliases: [selfHostId],
      }),
    ),
  });
  assert.equal(response.statusCode, 200);
  assert.equal(counts(response).applied, 1);
  assert.equal(await h.store.hasPro(selfHostStandIn), true);
  await h.app.close();
});

void test('a moved self-hosted purchase always ends Pro on the old id', async () => {
  const h = await selfHostHarness();
  let now = Date.now();
  const first = 'sh_' + 'a1'.repeat(16);
  const second = 'sh_' + 'b2'.repeat(16);
  const third = 'sh_' + 'd4'.repeat(16);
  /** RevenueCat's view: one receipt, held by one id at a time. */
  const heldBy = (holder: string) => {
    now += 1000;
    for (const id of [first, second, third, ...h.store.selfHost.values()])
      h.replies.set(
        id,
        reply(
          subscriberReply(now, id === holder ? { expires: now + day } : {}),
        ),
      );
  };
  const transfer = (id: string, from: string, to: string) =>
    h.app.inject({
      method: 'POST',
      url: revenueCatWebhookPath,
      headers: {
        'content-type': 'application/json',
        authorization: webhookAuth,
      },
      payload: JSON.stringify(
        event({
          id,
          type: 'TRANSFER',
          app_user_id: null,
          transferred_from: [from],
          transferred_to: [to],
        }),
      ),
    });
  heldBy(first);
  await h.app.inject({
    method: 'POST',
    url: selfHostProRefreshPath,
    headers: { authorization: `Bearer ${first}` },
  });
  const firstUser = h.store.selfHost.get(first) ?? '';
  assert.equal(await h.store.hasPro(firstUser), true);

  // No stand-in can be made for the new id: the old one still loses Pro, and RevenueCat is
  // told to send the event again.
  h.store.full = true;
  heldBy(second);
  assert.equal((await transfer('T1', first, second)).statusCode, 503);
  assert.equal(await h.store.hasPro(firstUser), false);
  assert.equal(h.store.selfHost.has(second), false);

  // Sent again once there is room: the new id gets Pro and takes the usage with it.
  h.store.full = false;
  assert.equal((await transfer('T1', first, second)).statusCode, 200);
  const secondUser = h.store.selfHost.get(second) ?? '';
  assert.equal(await h.store.hasPro(secondUser), true);
  assert.deepEqual(h.store.carries, [[firstUser, secondUser]]);

  // An id the purchase only passed through never gets a stand-in, as source or as target.
  h.store.full = true;
  heldBy(first);
  assert.equal((await transfer('T2', second, third)).statusCode, 200);
  assert.equal(await h.store.hasPro(secondUser), false);
  assert.equal((await transfer('T3', third, first)).statusCode, 200);
  assert.equal(await h.store.hasPro(firstUser), true);
  assert.equal(h.store.selfHost.has(third), false);
  await h.app.close();
});

void test('restoring onto a member who already has Pro leaves their AI allowance alone', async () => {
  const h = await selfHostHarness();
  const now = Date.now();
  const move = (id: string, to: string) =>
    h.app.inject({
      method: 'POST',
      url: revenueCatWebhookPath,
      headers: {
        'content-type': 'application/json',
        authorization: webhookAuth,
      },
      payload: JSON.stringify(
        event({
          id,
          type: 'TRANSFER',
          app_user_id: null,
          transferred_from: [selfHostId],
          transferred_to: [to],
        }),
      ),
    });
  await h.store.selfHostAccount(selfHostId);
  h.store.users.add(owner);
  h.replies.set(selfHostId, reply(subscriberReply(now)));
  h.replies.set(selfHostStandIn, reply(subscriberReply(now)));
  h.replies.set(opaqueOwner, reply(subscriberReply(now)));
  h.replies.set(owner, reply(subscriberReply(now, { expires: now + day })));
  // Without Pro of its own the account takes on the usage, as before.
  assert.equal((await move('V1', owner)).statusCode, 200);
  assert.deepEqual(h.store.carries, [[selfHostStandIn, owner]]);
  assert.equal(await h.store.hasPro(owner), true);
  assert.equal((await move('V2', owner)).statusCode, 200);
  assert.equal(h.store.carries.length, 1);
  assert.equal(await h.store.hasPro(owner), true);
  await h.app.close();
});

void test('family-shared Pro is read from RevenueCat and recorded after a fresh write', async () => {
  const now = Date.now();
  const bought = subscriberReply(now, { expires: now + day }) as {
    subscriber: { subscriptions: Record<string, Record<string, unknown>> };
  };
  const product = Object.keys(bought.subscriber.subscriptions)[0] ?? '';
  const shared = {
    ...bought,
    subscriber: {
      ...bought.subscriber,
      subscriptions: {
        [product]: {
          ...bought.subscriber.subscriptions[product],
          ownership_type: 'FAMILY_SHARED',
        },
      },
    },
  };
  assert.equal(subscriberSnapshot(bought, false).familyShared, false);
  assert.equal(subscriberSnapshot(shared, false).familyShared, true);
  assert.equal(subscriberSnapshot(shared, false).active, true);

  const calls: string[] = [];
  let status = 'applied';
  const db = {
    query: (text: string, values: unknown[]) => {
      calls.push(`${text} ${JSON.stringify(values.slice(0, 2))}`);
      if (text.includes('billing_apply_entitlement'))
        return Promise.resolve({ rows: [{ result: { status } }] });
      return Promise.resolve({ rows: [{ result: { status: 'recorded' } }] });
    },
  };
  const write: EntitlementWrite = {
    userId: opaqueOwner,
    eventId: 'E1',
    eventType: 'RENEWAL',
    sourceEventAt: new Date(),
    active: true,
    expiresAt: null,
    graceUntil: null,
    periodType: 'normal',
    store: 'app_store',
    productId: null,
    originalTransactionRef: null,
    familyShared: true,
  };
  const store = new PgBillingStore(db, true, false, false, true);
  assert.equal(await store.apply(write), 'applied');
  assert.equal(calls.length, 2);
  assert.match(
    calls[1] ?? '',
    /billing_set_family_shared\(\$1::text,\$2\).*\["rc_[0-9a-f]{32}",true\]/,
  );

  // A stale or repeated delivery does not touch it.
  calls.length = 0;
  status = 'stale';
  assert.equal(await store.apply(write), 'stale');
  assert.equal(calls.length, 1);

  // Before the migration nothing extra is called.
  calls.length = 0;
  status = 'applied';
  const before = new PgBillingStore(db, true, false, false, false);
  assert.equal(await before.apply(write), 'applied');
  assert.equal(calls.length, 1);
});
