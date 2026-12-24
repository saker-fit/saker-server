import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2.120.0';
import {
  createDeleteAccountHandler,
  type DeleteAccountDeps,
  STORAGE_BUCKETS,
} from './handler.ts';
import type { BillingCustomerDeleter } from './revenuecat.ts';
import type { AiConnectionRetirer } from './ai_connections.ts';
import type { GarminLinkForgetter } from './garmin.ts';
import type { AppleTokenRevoker } from './apple_sign_in.ts';
import { assert, assertEquals, fakeJwt } from './test_support.ts';

const USER = '11111111-1111-4111-8111-111111111111';
const NOW = 1_800_000_000;
const RAW_DB_TEXT = 'permission denied for table private.secret_internal_table';

type Rpc = { fn: string; params: Record<string, unknown> };

/** In-memory stand-in for the service-role client the handler uses. */
class FakeService {
  rpcs: Rpc[] = [];
  objects = new Map<string, Set<string>>();
  authUserExists = true;
  missingBuckets = new Set<string>();
  ignoreRemoveIn = new Set<string>();
  failRpc: Record<string, string> = {};
  /** Errors returned (in order) by the next calls of an RPC, then it answers normally. */
  rpcErrorQueue: Record<string, { code: string; message: string }[]> = {};
  deleteAck: unknown = { explicitly_deleted: { workouts: 2, food_logs: 0 } };
  aiConnectionIds: string[] = [];
  aiPreviews: { connection_id: string; preview_id: string }[] = [];
  /** null: the manifest function is missing (before the round-2 migration). */
  billingIds: string[] | null = [USER];
  billingManifestUser: string = USER;
  /** Every update of account_deletion_requests, with its filters. */
  requestUpdates: { values: Record<string, unknown>; filters: string[] }[] = [];
  failRequestUpdate = false;
  /** The update reports an error although its write landed (lost reply). */
  requestUpdateLandsAnyway = false;
  failRequestRead = false;
  /** The stored result_summary of req-1, as the read-back sees it. */
  storedSummary: Record<string, unknown> = {};
  /** Storage removals and RPCs, in order, to check what ran before what. */
  events: string[] = [];
  /** OPF-02: the account holds the admin role; or the role read fails. */
  adminRole = false;
  failAdminRead = false;

  constructor(files: Record<string, string[]>) {
    for (const bucket of STORAGE_BUCKETS) this.objects.set(bucket, new Set());
    for (const [bucket, paths] of Object.entries(files)) {
      this.objects.set(bucket, new Set(paths));
    }
  }

  client(): SupabaseClient {
    const self = this;
    return {
      rpc(fn: string, params: Record<string, unknown>) {
        self.rpcs.push({ fn, params });
        self.events.push(`rpc:${fn}`);
        const queued = self.rpcErrorQueue[fn]?.shift();
        if (queued) return Promise.resolve({ data: null, error: queued });
        if (self.failRpc[fn]) {
          return Promise.resolve({ data: null, error: { message: self.failRpc[fn] } });
        }
        switch (fn) {
          case 'begin_account_deletion_request':
            return Promise.resolve({
              data: { request_id: 'req-1', status: 'in_progress', can_proceed: true },
              error: null,
            });
          case 'account_deletion_billing_manifest':
            if (self.billingIds === null) {
              return Promise.resolve({
                data: null,
                error: { code: 'PGRST202', message: 'Could not find the function' },
              });
            }
            return Promise.resolve({
              data: {
                request_id: params.p_request_id,
                user_id: self.billingManifestUser,
                customer_ids: self.billingIds,
              },
              error: null,
            });
          case 'delete_account_owned_data':
            return Promise.resolve({ data: self.deleteAck, error: null });
          case 'account_deletion_ai_manifest':
            return Promise.resolve({
              data: {
                request_id: params.p_request_id,
                user_id: params.p_user_id,
                connection_ids: self.aiConnectionIds,
                preview_ids: self.aiPreviews.map((p) => p.preview_id),
                preview_connections: self.aiPreviews,
                next_cursor: null,
              },
              error: null,
            });
          default:
            return Promise.resolve({ data: { ok: true }, error: null });
        }
      },
      storage: {
        from(bucket: string) {
          return {
            list(prefix: string) {
              if (self.missingBuckets.has(bucket)) {
                return Promise.resolve({ data: null, error: { message: 'Bucket not found' } });
              }
              const names = [...(self.objects.get(bucket) ?? [])]
                .filter((path) => path.startsWith(`${prefix}/`))
                .map((path) => path.slice(prefix.length + 1))
                .filter((rest) => !rest.includes('/'))
                .map((name) => ({ name, id: `id-${name}` }));
              return Promise.resolve({ data: names, error: null });
            },
            remove(paths: string[]) {
              self.events.push(`remove:${bucket}`);
              if (!self.ignoreRemoveIn.has(bucket)) {
                for (const path of paths) self.objects.get(bucket)?.delete(path);
              }
              return Promise.resolve({ data: [], error: null });
            },
          };
        },
      },
      auth: {
        admin: {
          getUserById() {
            return Promise.resolve(
              self.authUserExists
                ? { data: { user: { id: USER } }, error: null }
                : { data: { user: null }, error: { message: 'User not found', code: 'user_not_found' } },
            );
          },
          deleteUser() {
            self.authUserExists = false;
            return Promise.resolve({ data: {}, error: null });
          },
        },
      },
      from(table: string) {
        if (table === 'user_roles') {
          const filters: string[] = [];
          const builder = {
            select(_columns: string) {
              return builder;
            },
            eq(column: string, value: unknown) {
              filters.push(`${column}=${value}`);
              return builder;
            },
            limit(_count: number) {
              self.events.push(`read:user_roles:${filters.join('&')}`);
              if (self.failAdminRead) {
                return Promise.resolve({ data: null, error: { message: 'read refused' } });
              }
              return Promise.resolve({
                data: self.adminRole ? [{ role: 'admin' }] : [],
                error: null,
              });
            },
          };
          return builder;
        }
        if (table !== 'account_deletion_requests') {
          throw new Error(`unexpected table ${table}`);
        }
        return {
          update(values: Record<string, unknown>) {
            const filters: string[] = [];
            const builder = {
              eq(column: string, value: unknown) {
                filters.push(`${column}=${value}`);
                return builder;
              },
              select() {
                self.requestUpdates.push({ values, filters });
                self.events.push('update:account_deletion_requests');
                if (!self.failRequestUpdate || self.requestUpdateLandsAnyway) {
                  self.storedSummary = values.result_summary as Record<string, unknown>;
                }
                return Promise.resolve(
                  self.failRequestUpdate
                    ? { data: null, error: { message: 'update refused' } }
                    : { data: [{ id: 'req-1' }], error: null },
                );
              },
            };
            return builder;
          },
          select(_columns: string) {
            self.events.push('read:account_deletion_requests');
            const result = self.failRequestRead
              ? { data: null, error: { message: 'read timed out' } }
              : { data: [{ result_summary: self.storedSummary }], error: null };
            const builder = {
              eq(_column: string, _value: unknown) {
                return builder;
              },
              then<T>(resolve: (value: typeof result) => T) {
                return Promise.resolve(result).then(resolve);
              },
            };
            return builder;
          },
          upsert() {
            throw new Error('insert fallback not expected in these tests');
          },
        };
      },
    } as unknown as SupabaseClient;
  }

  rpcNames() {
    return this.rpcs.map((r) => r.fn);
  }
}

function tokenSignedInAt(secondsAgo: number, methods = ['password']) {
  return fakeJwt({
    sub: USER,
    iat: NOW,
    exp: NOW + 3600,
    amr: methods.map((method) => ({ method, timestamp: NOW - secondsAgo })),
    session_id: 'session-1',
  });
}

function handlerFor(
  service: FakeService,
  authenticated = true,
  billingCustomer: BillingCustomerDeleter | null = null,
  aiConnections: AiConnectionRetirer | null = null,
  appleTokens: AppleTokenRevoker | null = null,
  garminLink: GarminLinkForgetter | null = null,
) {
  let serviceCreated = 0;
  const sleeps: number[] = [];
  const deps: DeleteAccountDeps = {
    billingCustomer,
    aiConnections,
    appleTokens,
    garminLink,
    configured: true,
    authenticate: () => Promise.resolve(authenticated ? { userId: USER } : null),
    serviceClient: () => {
      serviceCreated += 1;
      return service.client();
    },
    nowSeconds: () => NOW,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
  };
  return {
    handle: createDeleteAccountHandler(deps),
    serviceCreated: () => serviceCreated,
    sleeps,
  };
}

function post(token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return new Request('http://localhost/delete-account', {
    method: 'POST',
    headers,
    body: JSON.stringify({ idempotencyKey: 'k-1' }),
  });
}

Deno.test('a signed-out request is refused before anything runs', async () => {
  const service = new FakeService({});
  const { handle, serviceCreated } = handlerFor(service);
  const response = await handle(post());
  assertEquals(response.status, 401);
  assertEquals(await response.json(), { error: 'unauthorized' });
  assertEquals(serviceCreated(), 0);
});

Deno.test('a token Auth rejects is refused', async () => {
  const service = new FakeService({});
  const { handle, serviceCreated } = handlerFor(service, false);
  const response = await handle(post(tokenSignedInAt(5)));
  assertEquals(response.status, 401);
  assertEquals(serviceCreated(), 0);
});

Deno.test('a 30-minute-old sign-in is refused with reauth_required', async () => {
  const service = new FakeService({ 'post-images': [`${USER}/a.jpg`] });
  const { handle, serviceCreated } = handlerFor(service);
  const response = await handle(post(tokenSignedInAt(30 * 60)));
  assertEquals(response.status, 403);
  assertEquals(await response.json(), { error: 'reauth_required', stage: 'reauth_required' });
  assertEquals(serviceCreated(), 0);
  assert(service.authUserExists);
  assertEquals(service.objects.get('post-images')?.size, 1);
});

Deno.test('a just-refreshed old session is still refused', async () => {
  const service = new FakeService({});
  const { handle } = handlerFor(service);
  const token = fakeJwt({
    sub: USER,
    iat: NOW - 1,
    exp: NOW + 3599,
    amr: [
      { method: 'token_refresh', timestamp: NOW - 1 },
      { method: 'password', timestamp: NOW - 5 * 3600 },
    ],
  });
  const response = await handle(post(token));
  assertEquals(response.status, 403);
  assertEquals(service.rpcs.length, 0);
});

Deno.test('a fresh second factor on an old session cannot delete', async () => {
  const service = new FakeService({});
  const { handle, serviceCreated } = handlerFor(service);
  const token = fakeJwt({
    sub: USER,
    iat: NOW,
    exp: NOW + 3600,
    amr: [
      { method: 'totp', timestamp: NOW - 10 },
      { method: 'password', timestamp: NOW - 3 * 3600 },
    ],
  });
  const response = await handle(post(token));
  assertEquals(response.status, 403);
  assertEquals(serviceCreated(), 0);
  assert(service.authUserExists);
});

Deno.test('a fresh sign-in deletes storage, rows and auth, leaving no objects', async () => {
  const service = new FakeService({
    'post-images': [`${USER}/a.jpg`, `${USER}/b.jpg`, 'someone-else/c.jpg'],
    'private-post-passport-media': [`${USER}/p.png`],
    'private-food-scan-training': [`${USER}/t.jpg`],
    'private-progress-photos': [`${USER}/front.jpg`, 'someone-else/front.jpg'],
  });
  const { handle } = handlerFor(service);
  const response = await handle(post(tokenSignedInAt(60)));
  const body = await response.json();
  assertEquals(response.status, 200, JSON.stringify(body));
  assertEquals(body.status, 'completed');
  assertEquals(service.rpcNames(), [
    'begin_account_deletion_request',
    'account_deletion_ai_manifest',
    'delete_account_owned_data',
    'complete_account_deletion_request',
  ]);
  assert(!service.authUserExists, 'auth user should be deleted');
  for (const bucket of STORAGE_BUCKETS) {
    const left = [...(service.objects.get(bucket) ?? [])].filter((p) => p.startsWith(USER));
    assertEquals(left, [], bucket);
  }
  assertEquals([...(service.objects.get('post-images') ?? [])], ['someone-else/c.jpg']);
  assertEquals(body.summary.storage.total_objects_deleted, 5);
  assertEquals([...(service.objects.get('private-progress-photos') ?? [])], ['someone-else/front.jpg']);
  // The app is named Saker; "Saker Pro" names only the paid tier.
  assert(String(body.message).startsWith('Deleted Saker-managed auth'), body.message);
  assert(String(body.summary.scope_note).startsWith('Saker deleted'), body.summary.scope_note);
  assert(!JSON.stringify(body).includes('Saker Pro'), 'the app is named Saker');
});

Deno.test('a missing bucket is treated as empty', async () => {
  const service = new FakeService({ 'post-images': [`${USER}/a.jpg`] });
  service.missingBuckets.add('private-food-scan-training');
  const { handle } = handlerFor(service);
  const response = await handle(post(tokenSignedInAt(60)));
  assertEquals(response.status, 200);
});

Deno.test('database error text never reaches the caller', async () => {
  const service = new FakeService({});
  service.failRpc.delete_account_owned_data = RAW_DB_TEXT;
  const { handle } = handlerFor(service);
  const response = await handle(post(tokenSignedInAt(60)));
  const text = await response.text();
  assertEquals(response.status, 500);
  assert(!text.includes('permission denied'), text);
  assert(!text.includes('secret_internal_table'), text);
  assertEquals(JSON.parse(text), {
    error: 'account_deletion_failed',
    stage: 'delete_database',
    request_id: 'req-1',
    external_systems_untouched: ['apple_health', 'health_connect', 'external_third_party_accounts'],
  });
  assert(service.authUserExists, 'auth must survive a failed data delete');
  // The raw reason is kept server-side in the audit row.
  const failed = service.rpcs.find((r) => r.fn === 'fail_account_deletion_request');
  assert(String(failed?.params.p_failure_reason).includes(RAW_DB_TEXT));
  // Storage was already emptied: the failed request must keep the account locked.
  assertEquals(
    (failed?.params.p_result_summary as Record<string, unknown>).data_removal_started,
    true,
  );
});

Deno.test('a begin-request error reports only its stage', async () => {
  const service = new FakeService({});
  service.failRpc.begin_account_deletion_request = 'duplicate key value violates unique constraint "x"';
  const { handle } = handlerFor(service);
  const response = await handle(post(tokenSignedInAt(60)));
  const text = await response.text();
  assertEquals(response.status, 500);
  assert(!text.includes('duplicate key'), text);
  assertEquals(JSON.parse(text).stage, 'begin_request');
});

Deno.test('objects that survive removal stop the deletion before auth', async () => {
  const service = new FakeService({ 'post-images': [`${USER}/a.jpg`] });
  service.ignoreRemoveIn.add('post-images');
  const { handle } = handlerFor(service);
  const response = await handle(post(tokenSignedInAt(60)));
  assertEquals(response.status, 500);
  assertEquals((await response.json()).stage, 'verify_storage_deleted');
  assert(service.authUserExists);
  assert(!service.rpcNames().includes('delete_account_owned_data'));
});

Deno.test('an unacknowledged database delete stops before auth', async () => {
  const service = new FakeService({});
  service.deleteAck = { ok: true };
  const { handle } = handlerFor(service);
  const response = await handle(post(tokenSignedInAt(60)));
  assertEquals(response.status, 500);
  assertEquals((await response.json()).stage, 'delete_database');
  assert(service.authUserExists);
});

Deno.test('non-POST methods are refused', async () => {
  const { handle } = handlerFor(new FakeService({}));
  const response = await handle(new Request('http://localhost/delete-account', { method: 'GET' }));
  assertEquals(response.status, 405);
});

Deno.test('the RevenueCat customer is deleted first, then Saker data', async () => {
  const service = new FakeService({ 'post-images': [`${USER}/a.jpg`] });
  const calls: string[] = [];
  const billing: BillingCustomerDeleter = {
    deleteCustomer(userId) {
      calls.push(`${userId}|rpcs=${service.rpcs.length}|auth=${service.authUserExists}`);
      return Promise.resolve('deleted');
    },
  };
  const { handle } = handlerFor(service, true, billing);
  const response = await handle(post(tokenSignedInAt(60)));
  const body = await response.json();
  assertEquals(response.status, 200, JSON.stringify(body));
  // Called once, after the request is recorded and the read-only AI manifest is read
  // (begin, AI manifest, billing manifest; W5-03), and before any data is removed.
  assertEquals(calls, [`${USER}|rpcs=3|auth=true`]);
  assertEquals(service.rpcNames().slice(0, 3), [
    'begin_account_deletion_request',
    'account_deletion_ai_manifest',
    'account_deletion_billing_manifest',
  ]);
  assertEquals(body.summary.billing_customer, { provider: 'revenuecat', result: 'deleted', customers: 1 });
  assert(!service.authUserExists);
});

Deno.test('an account RevenueCat never saw still deletes', async () => {
  const service = new FakeService({});
  const billing: BillingCustomerDeleter = {
    deleteCustomer: () => Promise.resolve('not_found'),
  };
  const { handle } = handlerFor(service, true, billing);
  const response = await handle(post(tokenSignedInAt(60)));
  const body = await response.json();
  assertEquals(response.status, 200);
  assertEquals(body.summary.billing_customer.result, 'not_found');
});

Deno.test('without a RevenueCat key the deletion runs and records not_configured', async () => {
  const service = new FakeService({});
  const { handle } = handlerFor(service);
  const response = await handle(post(tokenSignedInAt(60)));
  const body = await response.json();
  assertEquals(response.status, 200);
  assertEquals(body.summary.billing_customer, { provider: 'revenuecat', result: 'not_configured' });
});

Deno.test('a RevenueCat failure stops the deletion before any data is removed', async () => {
  const service = new FakeService({ 'post-images': [`${USER}/a.jpg`] });
  const billing: BillingCustomerDeleter = {
    deleteCustomer: () => Promise.reject(new Error('revenuecat_delete_failed:http_500')),
  };
  const { handle } = handlerFor(service, true, billing);
  const response = await handle(post(tokenSignedInAt(60)));
  const text = await response.text();
  assertEquals(response.status, 500);
  assertEquals(JSON.parse(text).stage, 'delete_billing_customer');
  assert(!text.includes('http_500'), text);
  assert(service.authUserExists);
  assertEquals(service.objects.get('post-images')?.size, 1);
  assert(!service.rpcNames().includes('delete_account_owned_data'));
  const failed = service.rpcs.find((r) => r.fn === 'fail_account_deletion_request');
  assert(String(failed?.params.p_failure_reason).includes('http_500'));
});

function summaryOfFailure(service: FakeService): Record<string, unknown> {
  const failed = service.rpcs.find((r) => r.fn === 'fail_account_deletion_request');
  return failed?.params.p_result_summary as Record<string, unknown>;
}

Deno.test('a RevenueCat failure records that no data removal started', async () => {
  const service = new FakeService({ 'post-images': [`${USER}/a.jpg`] });
  const billing: BillingCustomerDeleter = {
    deleteCustomer: () => Promise.reject(new Error('revenuecat_delete_failed:http_503')),
  };
  const { handle } = handlerFor(service, true, billing);
  await handle(post(tokenSignedInAt(60)));
  const summary = summaryOfFailure(service);
  assertEquals(summary.data_removal_started, false);
  assertEquals(summary.failed_stage, 'delete_billing_customer');
});

const CONN_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CONN_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PREVIEW = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

Deno.test('AI connections are retired before any Saker data is removed', async () => {
  const service = new FakeService({ 'post-images': [`${USER}/a.jpg`] });
  service.aiConnectionIds = [CONN_A, CONN_B];
  service.aiPreviews = [{ connection_id: CONN_A, preview_id: PREVIEW }];
  const retired: string[] = [];
  const retirer: AiConnectionRetirer = {
    retire(owner, requestId, id, previewIds) {
      retired.push(
        `${owner}|${requestId}|${id}|${previewIds.join(',')}|objects=${service.objects.get('post-images')?.size}`,
      );
      return Promise.resolve();
    },
  };
  const { handle } = handlerFor(service, true, null, retirer);
  const response = await handle(post(tokenSignedInAt(60)));
  const body = await response.json();
  assertEquals(response.status, 200, JSON.stringify(body));
  assertEquals(retired, [
    `${USER}|req-1|${CONN_A}|${PREVIEW}|objects=1`,
    `${USER}|req-1|${CONN_B}||objects=1`,
  ]);
  assertEquals(body.summary.ai, { retired_connections: 2, security_tombstones_retained: true });
  assert(!service.authUserExists);
});

Deno.test('AI connections without a configured store stop the deletion, unlocked', async () => {
  const service = new FakeService({ 'post-images': [`${USER}/a.jpg`] });
  service.aiConnectionIds = [CONN_A];
  const { handle } = handlerFor(service);
  const response = await handle(post(tokenSignedInAt(60)));
  const text = await response.text();
  assertEquals(response.status, 500);
  assertEquals(JSON.parse(text).stage, 'retire_ai_connections');
  assert(!text.includes('not_configured'), text);
  assert(service.authUserExists);
  assertEquals(service.objects.get('post-images')?.size, 1);
  assert(!service.rpcNames().includes('delete_account_owned_data'));
  assertEquals(summaryOfFailure(service).data_removal_started, false);
});

Deno.test('an AI store failure after the removal marker keeps the account locked', async () => {
  const service = new FakeService({});
  service.aiConnectionIds = [CONN_A];
  const retirer: AiConnectionRetirer = {
    retire: () => Promise.reject(new Error('ai_cleanup_failed:store_http_500')),
  };
  const billingCalls: string[] = [];
  const billing: BillingCustomerDeleter = {
    deleteCustomer(id) {
      billingCalls.push(id);
      return Promise.resolve('deleted');
    },
  };
  const { handle } = handlerFor(service, true, billing, retirer);
  const response = await handle(post(tokenSignedInAt(60)));
  assertEquals(response.status, 500);
  assertEquals((await response.json()).stage, 'retire_ai_connections');
  // RevenueCat runs first, so a RevenueCat failure leaves Connect AI usable.
  assertEquals(billingCalls, [USER]);
  assert(service.authUserExists);
  assertEquals(summaryOfFailure(service).data_removal_started, true);
});

Deno.test('an unreadable AI manifest stops the deletion before data removal', async () => {
  const service = new FakeService({});
  service.failRpc.account_deletion_ai_manifest = 'Active owned deletion request required.';
  const { handle } = handlerFor(service);
  const response = await handle(post(tokenSignedInAt(60)));
  assertEquals(response.status, 500);
  assertEquals((await response.json()).stage, 'retire_ai_connections');
  assert(service.authUserExists);
});

Deno.test('CORS is limited to Saker web origins', async () => {
  const { handle } = handlerFor(new FakeService({}));
  const preflight = (origin: string) =>
    handle(new Request('http://localhost/delete-account', { method: 'OPTIONS', headers: { Origin: origin } }));
  assertEquals((await preflight('https://saker.fit')).headers.get('access-control-allow-origin'), 'https://saker.fit');
  assertEquals((await preflight('https://evil.example')).headers.get('access-control-allow-origin'), null);
  const response = await handle(post(tokenSignedInAt(60)));
  assertEquals(response.headers.get('access-control-allow-origin'), null);
  assertEquals(response.headers.get('content-type'), 'application/json');
});

const OPAQUE = 'rc_' + '0123456789abcdef'.repeat(2);

Deno.test('every RevenueCat id in the billing manifest is deleted, 404 counting as done', async () => {
  const service = new FakeService({});
  service.billingIds = [USER, OPAQUE];
  const deleted: string[] = [];
  const billing: BillingCustomerDeleter = {
    deleteCustomer(id) {
      deleted.push(id);
      return Promise.resolve(id === USER ? 'not_found' : 'deleted');
    },
  };
  const { handle } = handlerFor(service, true, billing);
  const response = await handle(post(tokenSignedInAt(60)));
  const body = await response.json();
  assertEquals(response.status, 200, JSON.stringify(body));
  assertEquals(deleted, [USER, OPAQUE]);
  assertEquals(body.summary.billing_customer, {
    provider: 'revenuecat',
    result: 'deleted',
    customers: 2,
  });
  const manifest = service.rpcs.find((r) => r.fn === 'account_deletion_billing_manifest');
  assertEquals(manifest?.params, { p_user_id: USER, p_request_id: 'req-1' });
});

Deno.test('before the migration the account uuid alone is deleted', async () => {
  const service = new FakeService({});
  service.billingIds = null;
  const deleted: string[] = [];
  const billing: BillingCustomerDeleter = {
    deleteCustomer(id) {
      deleted.push(id);
      return Promise.resolve('deleted');
    },
  };
  const { handle } = handlerFor(service, true, billing);
  const response = await handle(post(tokenSignedInAt(60)));
  assertEquals(response.status, 200);
  assertEquals(deleted, [USER]);
});

Deno.test('a billing manifest for another account or with foreign ids stops the deletion', async () => {
  for (const setup of [
    (s: FakeService) => { s.billingManifestUser = '22222222-2222-4222-8222-222222222222'; },
    (s: FakeService) => { s.billingIds = [USER, '22222222-2222-4222-8222-222222222222']; },
    (s: FakeService) => { s.billingIds = [USER, '$RCAnonymousID:x']; },
  ]) {
    const service = new FakeService({ 'post-images': [`${USER}/a.jpg`] });
    setup(service);
    const deleted: string[] = [];
    const billing: BillingCustomerDeleter = {
      deleteCustomer(id) {
        deleted.push(id);
        return Promise.resolve('deleted');
      },
    };
    const { handle } = handlerFor(service, true, billing);
    const response = await handle(post(tokenSignedInAt(60)));
    assertEquals(response.status, 500);
    assertEquals((await response.json()).stage, 'delete_billing_customer');
    assertEquals(deleted, []);
    assertEquals(service.objects.get('post-images')?.size, 1);
    assertEquals(summaryOfFailure(service).data_removal_started, false);
  }
});

Deno.test('a RevenueCat failure happens before Connect AI is retired (manifest read first, W5-03)', async () => {
  const service = new FakeService({});
  service.aiConnectionIds = [CONN_A];
  const retired: string[] = [];
  const retirer: AiConnectionRetirer = {
    retire(_owner, _request, id) {
      retired.push(id);
      return Promise.resolve();
    },
  };
  const billing: BillingCustomerDeleter = {
    deleteCustomer: () => Promise.reject(new Error('revenuecat_delete_failed:http_500')),
  };
  const { handle } = handlerFor(service, true, billing, retirer);
  const response = await handle(post(tokenSignedInAt(60)));
  assertEquals(response.status, 500);
  assertEquals((await response.json()).stage, 'delete_billing_customer');
  assertEquals(retired, []);
  // W5-03: the read-only AI manifest is read before RevenueCat is touched.
  const names = service.rpcNames();
  assert(
    names.indexOf('account_deletion_ai_manifest') < names.indexOf('account_deletion_billing_manifest'),
    names.join(','),
  );
  assertEquals(summaryOfFailure(service).data_removal_started, false);
});

Deno.test('an unreadable AI manifest keeps the RevenueCat customers (W5-03)', async () => {
  const service = new FakeService({});
  service.failRpc.account_deletion_ai_manifest = 'Active owned deletion request required.';
  const billingCalls: string[] = [];
  const billing: BillingCustomerDeleter = {
    deleteCustomer(id) {
      billingCalls.push(id);
      return Promise.resolve('deleted');
    },
  };
  const { handle } = handlerFor(service, true, billing);
  const response = await handle(post(tokenSignedInAt(60)));
  assertEquals(response.status, 500);
  assertEquals((await response.json()).stage, 'retire_ai_connections');
  assertEquals(billingCalls, []);
  assert(service.authUserExists);
  assertEquals(summaryOfFailure(service).data_removal_started, false);
});

Deno.test('AI connections without a configured store keep the RevenueCat customers (W5-03)', async () => {
  const service = new FakeService({});
  service.aiConnectionIds = [CONN_A];
  const billingCalls: string[] = [];
  const billing: BillingCustomerDeleter = {
    deleteCustomer(id) {
      billingCalls.push(id);
      return Promise.resolve('deleted');
    },
  };
  const { handle } = handlerFor(service, true, billing, null);
  const response = await handle(post(tokenSignedInAt(60)));
  assertEquals(response.status, 500);
  assertEquals((await response.json()).stage, 'retire_ai_connections');
  assertEquals(billingCalls, []);
  assertEquals(summaryOfFailure(service).data_removal_started, false);
});

Deno.test('removal start is persisted on the request before storage is touched', async () => {
  const service = new FakeService({ 'post-images': [`${USER}/a.jpg`] });
  const { handle } = handlerFor(service);
  const response = await handle(post(tokenSignedInAt(60)));
  assertEquals(response.status, 200);
  assertEquals(service.requestUpdates.length, 1);
  const update = service.requestUpdates[0];
  assertEquals(update.filters, [`id=req-1`, `user_id=${USER}`, 'status=in_progress']);
  const summary = update.values.result_summary as Record<string, unknown>;
  assertEquals(summary.data_removal_started, true);
  const marked = service.events.indexOf('update:account_deletion_requests');
  const firstRemoval = service.events.findIndex((e) => e.startsWith('remove:'));
  assert(marked >= 0 && firstRemoval > marked, service.events.join(','));
  assert(service.events.indexOf('rpc:account_deletion_ai_manifest') < marked);
});

Deno.test('a failed removal-start record stops the deletion with nothing removed', async () => {
  const service = new FakeService({ 'post-images': [`${USER}/a.jpg`] });
  service.failRequestUpdate = true;
  const { handle } = handlerFor(service);
  const response = await handle(post(tokenSignedInAt(60)));
  assertEquals(response.status, 500);
  assertEquals((await response.json()).stage, 'record_removal_start');
  assertEquals(service.objects.get('post-images')?.size, 1);
  assert(service.authUserExists);
  assertEquals(summaryOfFailure(service).data_removal_started, false);
});

Deno.test('a removal-start write that landed despite an error continues the deletion (BE3-05)', async () => {
  const service = new FakeService({ 'post-images': [`${USER}/a.jpg`] });
  service.failRequestUpdate = true;
  service.requestUpdateLandsAnyway = true;
  const { handle } = handlerFor(service);
  const response = await handle(post(tokenSignedInAt(60)));
  assertEquals(response.status, 200);
  assert(service.events.includes('read:account_deletion_requests'));
  assertEquals(service.objects.get('post-images')?.size, 0);
  assert(!service.authUserExists);
});

Deno.test('an unconfirmed removal-start write fails before removal and names itself (BE3-05)', async () => {
  const service = new FakeService({ 'post-images': [`${USER}/a.jpg`] });
  service.failRequestUpdate = true;
  service.failRequestRead = true;
  const { handle } = handlerFor(service);
  const response = await handle(post(tokenSignedInAt(60)));
  assertEquals(response.status, 500);
  assertEquals((await response.json()).stage, 'record_removal_start');
  assertEquals(service.objects.get('post-images')?.size, 1);
  assert(service.authUserExists);
  const failed = service.rpcs.find((r) => r.fn === 'fail_account_deletion_request');
  assert(
    String(failed?.params.p_failure_reason ?? '').startsWith('record_removal_start_unconfirmed:'),
    JSON.stringify(failed?.params),
  );
});

Deno.test('a deadlocked or lock-timed-out database delete is retried (D5-01)', async () => {
  const service = new FakeService({ 'post-images': [`${USER}/a.jpg`] });
  service.rpcErrorQueue.delete_account_owned_data = [
    { code: '40P01', message: 'deadlock detected' },
    { code: '55P03', message: 'canceling statement due to lock timeout' },
  ];
  const { handle, sleeps } = handlerFor(service);
  const response = await handle(post(tokenSignedInAt(60)));
  assertEquals(response.status, 200);
  assertEquals(
    service.rpcNames().filter((fn) => fn === 'delete_account_owned_data').length,
    3,
  );
  assertEquals(sleeps, [250, 750]);
  assert(!service.authUserExists);
});

Deno.test('a database delete that keeps deadlocking fails after three retries (D5-01)', async () => {
  const service = new FakeService({});
  service.rpcErrorQueue.delete_account_owned_data = Array.from({ length: 5 }, () => ({
    code: '40P01',
    message: 'deadlock detected',
  }));
  const { handle, sleeps } = handlerFor(service);
  const response = await handle(post(tokenSignedInAt(60)));
  assertEquals(response.status, 500);
  assertEquals((await response.json()).stage, 'delete_database');
  assertEquals(
    service.rpcNames().filter((fn) => fn === 'delete_account_owned_data').length,
    4,
  );
  assertEquals(sleeps, [250, 750, 1500]);
  assert(service.authUserExists);
});

Deno.test('other database delete errors are not retried (D5-01)', async () => {
  const service = new FakeService({});
  service.rpcErrorQueue.delete_account_owned_data = [
    { code: '42501', message: 'permission denied' },
  ];
  const { handle, sleeps } = handlerFor(service);
  const response = await handle(post(tokenSignedInAt(60)));
  assertEquals(response.status, 500);
  assertEquals(
    service.rpcNames().filter((fn) => fn === 'delete_account_owned_data').length,
    1,
  );
  assertEquals(sleeps, []);
});

Deno.test('an admin account is refused before anything is recorded or removed (OPF-02)', async () => {
  const service = new FakeService({ 'post-images': [`${USER}/a.jpg`] });
  service.adminRole = true;
  const { handle } = handlerFor(service);
  const response = await handle(post(tokenSignedInAt(5)));
  assertEquals(response.status, 403);
  assertEquals(await response.json(), {
    error: 'admin_account_cannot_be_deleted',
    stage: 'admin_account',
  });
  assertEquals(service.rpcs.length, 0);
  assertEquals(service.requestUpdates.length, 0);
  assertEquals(service.events, [`read:user_roles:user_id=${USER}&role=admin`]);
  assert(service.authUserExists);
  assertEquals(service.objects.get('post-images')?.size, 1);
});

Deno.test('a failed admin-role read fails closed (OPF-02)', async () => {
  const service = new FakeService({ 'post-images': [`${USER}/a.jpg`] });
  service.failAdminRead = true;
  const { handle } = handlerFor(service);
  const response = await handle(post(tokenSignedInAt(5)));
  assertEquals(response.status, 503);
  assertEquals(await response.json(), { error: 'admin_check_failed', stage: 'admin_check' });
  assertEquals(service.rpcs.length, 0);
  assert(service.authUserExists);
});

Deno.test('a non-admin account is checked first, then deleted (OPF-02)', async () => {
  const service = new FakeService({});
  const { handle } = handlerFor(service);
  const response = await handle(post(tokenSignedInAt(5)));
  assertEquals(response.status, 200);
  assertEquals(service.events[0], `read:user_roles:user_id=${USER}&role=admin`);
  assert(!service.authUserExists);
});

function postWithAppleCode(code: unknown) {
  return new Request('http://localhost/delete-account', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenSignedInAt(5)}`,
    },
    body: JSON.stringify({ idempotencyKey: 'k-1', appleAuthorizationCode: code }),
  });
}

Deno.test("Saker's access at Apple is ended after the account is gone", async () => {
  const service = new FakeService({});
  let existedAtRevoke: boolean | null = null;
  const { handle } = handlerFor(service, true, null, null, {
    revoke: (code) => {
      assertEquals(code, 'apple-code-1');
      existedAtRevoke = service.authUserExists;
      return Promise.resolve('revoked');
    },
  });
  const response = await handle(postWithAppleCode('apple-code-1'));
  assertEquals(response.status, 200);
  assertEquals(existedAtRevoke, false);
  assertEquals((await response.json()).summary.apple_sign_in, 'revoked');
});

Deno.test('a deletion completes when Apple fails or is not configured', async () => {
  const failing = handlerFor(new FakeService({}), true, null, null, {
    revoke: () => Promise.reject(new Error('apple is down')),
  });
  const failed = await failing.handle(postWithAppleCode('apple-code-1'));
  assertEquals(failed.status, 200);
  assertEquals((await failed.json()).summary.apple_sign_in, 'failed');

  const unset = await handlerFor(new FakeService({}))
    .handle(postWithAppleCode('apple-code-1'));
  assertEquals((await unset.json()).summary.apple_sign_in, 'not_configured');

  const plain = await handlerFor(new FakeService({}))
    .handle(post(tokenSignedInAt(5)));
  assertEquals((await plain.json()).summary.apple_sign_in, undefined);
});

Deno.test("Saker's access at Garmin is ended before removal, and never stops it", async () => {
  const service = new FakeService({});
  let rpcsBefore: string[] = [];
  const { handle } = handlerFor(service, true, null, null, null, {
    forget: (token) => {
      assertEquals(token, tokenSignedInAt(5));
      rpcsBefore = service.rpcNames();
      return Promise.resolve('done');
    },
  });
  const done = await handle(post(tokenSignedInAt(5)));
  assertEquals(done.status, 200);
  assertEquals((await done.json()).summary.garmin, 'done');
  assert(rpcsBefore.includes('begin_account_deletion_request'));
  assert(!rpcsBefore.includes('delete_account_owned_data'));

  const down = handlerFor(new FakeService({}), true, null, null, null, {
    forget: () => Promise.reject(new Error('down')),
  });
  const response = await down.handle(post(tokenSignedInAt(5)));
  assertEquals(response.status, 200);
  assertEquals((await response.json()).summary.garmin, 'failed');
});
