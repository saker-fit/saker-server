import { PostgrestSemanticStore } from '../src/semantic.js';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';

import type { FastifyInstance } from 'fastify';

import { buildApp } from '../src/app.js';
import { SupabaseAuthVerifier } from '../src/auth.js';
import type { SakerApiConfig } from '../src/config.js';
import { PostgrestRpcClient } from '../src/postgrest-rpc.js';
import type {
  SyncChangePageReply,
  SyncCommand,
  SyncCommandEnvelope,
  SyncFullResyncRequiredReply,
  SyncPullReply,
  SyncPushReply,
  SyncSnapshotReply,
} from '../src/protocol.js';
import { SupabaseSyncStore } from '../src/supabase-sync-store.js';

const fullStackEnabled =
  process.env.SAKER_API_FULL_STACK_ENABLED?.trim().toLowerCase() === 'true';

const deviceA = '0198b7f6-4d2a-7a8b-8c9d-001122334401';
const deviceB = '0198b7f6-4d2a-7a8b-8c9d-001122334402';
const initialWeightEntity = '0198b7f6-4d2a-7a8b-8c9d-001122334431';
const initialWaterEntity = '0198b7f6-4d2a-7a8b-8c9d-001122334432';
const sharedWeightEntity = '0198b7f6-4d2a-7a8b-8c9d-001122334433';
const responseLossEntity = '0198b7f6-4d2a-7a8b-8c9d-001122334434';
const unauthorizedEntity = '0198b7f6-4d2a-7a8b-8c9d-001122334435';

interface FullStackEnvironment {
  readonly apiUrl: URL;
  readonly anonKey: string;
  readonly serviceRoleKey: string;
  readonly databaseUrl: URL;
  readonly psqlCommand: string;
  readonly psqlPrefixArguments: readonly string[];
}

interface FixtureUser {
  readonly id: string;
  readonly accessToken: string;
}

interface ApiErrorResponse {
  readonly error: {
    readonly code: string;
    readonly failure_kind: string;
    readonly message: string;
  };
}

void test(
  'caller-scoped Saker API converges through the disposable Supabase stack',
  { skip: !fullStackEnabled, timeout: 180_000 },
  async (context) => {
    const environment = loadFullStackEnvironment();
    const users: FixtureUser[] = [];
    const apps: FastifyInstance[] = [];
    registerCleanup(context, environment, users, apps);

    const userA = await createFixtureUser(environment);
    users.push(userA);
    const userB = await createFixtureUser(environment);
    users.push(userB);

    const canarySubjects = [userA.id, userB.id];
    const app = await createRealApp(environment, canarySubjects);
    apps.push(app);

    const readiness = await app.inject({ method: 'GET', url: '/readyz' });
    assert.equal(readiness.statusCode, 200, 'Readiness was not healthy.');
    assert.deepEqual(readiness.json(), { status: 'ready' });

    await registerDevice(app, userA.accessToken, deviceA);
    await registerDevice(app, userB.accessToken, deviceB);

    const initialTimestamp = new Date().toISOString();
    const initialWeightPush = envelope(
      '0198b7f6-4d2a-7a8b-8c9d-001122334421',
      weightCreateCommand({
        createdAt: initialTimestamp,
        deviceId: deviceA,
        entityId: initialWeightEntity,
        operationId: '0198b7f6-4d2a-7a8b-8c9d-001122334411',
        weightKg: 78.4,
      }),
      initialTimestamp,
    );
    // Real JWT + PostgREST + canonical legacy/sync state, with no device read envelope.
    const range = new URLSearchParams({
      from: new Date(Date.now() - 86400000).toISOString(),
      to: new Date(Date.now() + 86400000).toISOString(),
    });
    const headers = { authorization: 'Bearer ' + userA.accessToken };
    for (const path of [
      'me',
      'weight?' + range.toString(),
      'nutrition/summary?' + range.toString(),
      'workouts?' + range.toString(),
      'recovery?' + range.toString(),
      'planner?from=2026-09-01&to=2026-10-01',
    ]) {
      const read = await app.inject({ url: '/api/v1/' + path, headers });
      assert.equal(
        read.statusCode,
        200,
        'Semantic read failed: ' + (path.split('?')[0] ?? ''),
      );
    }
    const initialWaterPush = envelope(
      '0198b7f6-4d2a-7a8b-8c9d-001122334422',
      waterCreateCommand({
        amountMl: 450,
        createdAt: initialTimestamp,
        deviceId: deviceA,
        entityId: initialWaterEntity,
        operationId: '0198b7f6-4d2a-7a8b-8c9d-001122334412',
      }),
      initialTimestamp,
    );

    assert.equal(
      operationStatus(
        await push(app, userA.accessToken, initialWeightPush, 200),
      ),
      'applied',
    );
    assert.equal(
      operationStatus(
        await push(app, userA.accessToken, initialWaterPush, 200),
      ),
      'applied',
    );

    const semanticWeight = await app.inject({
      url: '/api/v1/weight?' + range.toString(),
      headers,
    });
    assert.equal(semanticWeight.statusCode, 200);
    assert.equal(
      semanticWeight.json<{ items: { id: string; weight_kg: number }[] }>()
        .items[0]?.id,
      initialWeightEntity,
    );
    const otherWeight = await app.inject({
      url: '/api/v1/weight?' + range.toString(),
      headers: { authorization: 'Bearer ' + userB.accessToken },
    });
    assert.deepEqual(otherWeight.json(), { items: [], has_more: false });

    await verifySemanticDomains(environment, app, userA, userB);

    const duplicate = await push(
      app,
      userA.accessToken,
      initialWeightPush,
      200,
    );
    assert.equal(operationStatus(duplicate), 'duplicate');

    const weightPage = requireChangePage(
      await pull(app, userA.accessToken, deviceA, 'weight'),
    );
    assert.equal(weightPage.changes.length, 1);
    const initialWeightChange = weightPage.changes[0];
    assert.ok(initialWeightChange);
    assert.equal(initialWeightChange.entity_id, initialWeightEntity);
    assert.equal(
      initialWeightChange.change_type === 'upsert'
        ? 'weight_kg' in initialWeightChange.record
          ? initialWeightChange.record.weight_kg
          : undefined
        : undefined,
      78.4,
    );

    const waterPage = requireChangePage(
      await pull(app, userA.accessToken, deviceA, 'water'),
    );
    assert.equal(waterPage.changes.length, 1);
    const initialWaterChange = waterPage.changes[0];
    assert.ok(initialWaterChange);
    assert.equal(initialWaterChange.entity_id, initialWaterEntity);
    assert.equal(
      initialWaterChange.change_type === 'upsert'
        ? 'amount_ml' in initialWaterChange.record
          ? initialWaterChange.record.amount_ml
          : undefined
        : undefined,
      450,
    );

    const waterDeleteTimestamp = new Date().toISOString();
    const waterDelete = await push(
      app,
      userA.accessToken,
      envelope(
        '0198b7f6-4d2a-7a8b-8c9d-001122334426',
        waterDeleteCommand({
          createdAt: waterDeleteTimestamp,
          deviceId: deviceA,
          entityId: initialWaterEntity,
          operationId: '0198b7f6-4d2a-7a8b-8c9d-001122334416',
        }),
        waterDeleteTimestamp,
      ),
      200,
    );
    assert.equal(operationStatus(waterDelete), 'applied');
    const waterWithTombstone = requireChangePage(
      await pull(app, userA.accessToken, deviceA, 'water'),
    );
    assert.equal(waterWithTombstone.changes.length, 2);
    const waterDeleteChange = waterWithTombstone.changes[1];
    assert.ok(waterDeleteChange);
    assert.equal(waterDeleteChange.change_type, 'delete');
    assert.equal(waterDeleteChange.entity_id, initialWaterEntity);

    const unauthorizedTimestamp = new Date().toISOString();
    const unauthorizedPush = envelope(
      '0198b7f6-4d2a-7a8b-8c9d-001122334425',
      weightCreateCommand({
        createdAt: unauthorizedTimestamp,
        deviceId: deviceA,
        entityId: unauthorizedEntity,
        operationId: '0198b7f6-4d2a-7a8b-8c9d-001122334415',
        weightKg: 99.1,
      }),
      unauthorizedTimestamp,
    );
    const forbiddenPush = await app.inject({
      headers: { authorization: `Bearer ${userB.accessToken}` },
      method: 'POST',
      payload: unauthorizedPush,
      url: '/api/v1/sync/push',
    });
    assertGenericForbidden(forbiddenPush.statusCode, forbiddenPush.body);

    const forbiddenPull = await app.inject({
      headers: { authorization: `Bearer ${userB.accessToken}` },
      method: 'GET',
      url: pullUrl(deviceA, 'weight'),
    });
    assertGenericForbidden(forbiddenPull.statusCode, forbiddenPull.body);

    const sharedTimestamp = new Date().toISOString();
    const sharedOperationId = '0198b7f6-4d2a-7a8b-8c9d-001122334413';
    const sharedRequestId = '0198b7f6-4d2a-7a8b-8c9d-001122334423';
    const [sameIdsForA, sameIdsForB] = await Promise.all([
      push(
        app,
        userA.accessToken,
        envelope(
          sharedRequestId,
          weightCreateCommand({
            createdAt: sharedTimestamp,
            deviceId: deviceA,
            entityId: sharedWeightEntity,
            operationId: sharedOperationId,
            weightKg: 71.1,
          }),
          sharedTimestamp,
        ),
        200,
      ),
      push(
        app,
        userB.accessToken,
        envelope(
          sharedRequestId,
          weightCreateCommand({
            createdAt: sharedTimestamp,
            deviceId: deviceB,
            entityId: sharedWeightEntity,
            operationId: sharedOperationId,
            weightKg: 91.2,
          }),
          sharedTimestamp,
        ),
        200,
      ),
    ]);
    assert.equal(operationStatus(sameIdsForA), 'applied');
    assert.equal(operationStatus(sameIdsForB), 'applied');

    const userAWeight = requireChangePage(
      await pull(app, userA.accessToken, deviceA, 'weight'),
    );
    const userBWeight = requireChangePage(
      await pull(app, userB.accessToken, deviceB, 'weight'),
    );
    assert.equal(weightValue(userAWeight, sharedWeightEntity), 71.1);
    assert.equal(weightValue(userBWeight, sharedWeightEntity), 91.2);
    assert.equal(
      userBWeight.changes.some(
        (change) => change.entity_id === initialWeightEntity,
      ),
      false,
    );

    let responseWasLost = false;
    const responseLossFetch: typeof globalThis.fetch = async (input, init) => {
      const response = await globalThis.fetch(input, init);
      if (
        !responseWasLost &&
        requestUrl(input).pathname.endsWith('/rpc/saker_sync_push')
      ) {
        responseWasLost = true;
        await response.arrayBuffer();
        throw new TypeError('Synthetic response loss after commit.');
      }
      return response;
    };
    const responseLossApp = await createRealApp(
      environment,
      canarySubjects,
      responseLossFetch,
    );
    apps.push(responseLossApp);
    const responseLossTimestamp = new Date().toISOString();
    const responseLossPush = envelope(
      '0198b7f6-4d2a-7a8b-8c9d-001122334424',
      weightCreateCommand({
        createdAt: responseLossTimestamp,
        deviceId: deviceA,
        entityId: responseLossEntity,
        operationId: '0198b7f6-4d2a-7a8b-8c9d-001122334414',
        weightKg: 72.3,
      }),
      responseLossTimestamp,
    );
    const lostResponse = await responseLossApp.inject({
      headers: { authorization: `Bearer ${userA.accessToken}` },
      method: 'POST',
      payload: responseLossPush,
      url: '/api/v1/sync/push',
    });
    assert.equal(responseWasLost, true);
    assert.equal(
      lostResponse.statusCode,
      503,
      'Synthetic response loss was not classified as unavailable.',
    );
    assert.equal(
      lostResponse.json<ApiErrorResponse>().error.code,
      'sync_store_unavailable',
    );

    const responseLossRetry = await push(
      app,
      userA.accessToken,
      responseLossPush,
      200,
    );
    assert.equal(operationStatus(responseLossRetry), 'duplicate');

    const floorCursor = await advanceRetentionFloor(
      environment,
      userA.id,
      'weight',
    );
    assert.ok(floorCursor > 0);
    const fullResync = requireFullResync(
      await pull(app, userA.accessToken, deviceA, 'weight'),
    );
    assert.equal(fullResync.snapshot_cursor, floorCursor);

    const snapshotResponse = await app.inject({
      headers: { authorization: `Bearer ${userA.accessToken}` },
      method: 'POST',
      payload: {
        client_version: 1,
        device_id: deviceA,
        domain: 'weight',
        limit: 1000,
        protocol_version: 1,
        resync_token: fullResync.resync_token,
        snapshot_cursor: fullResync.snapshot_cursor,
      },
      url: '/api/v1/sync/snapshot',
    });
    assert.equal(
      snapshotResponse.statusCode,
      200,
      'Full-resync snapshot failed.',
    );
    const snapshot = snapshotResponse.json<SyncSnapshotReply>();
    assert.equal(snapshot.has_more, false);
    assert.equal(snapshot.snapshot_cursor, floorCursor);
    assert.deepEqual(
      new Set(snapshot.records.map((record) => record.entity_id)),
      new Set([initialWeightEntity, sharedWeightEntity, responseLossEntity]),
    );
    assert.equal(
      snapshot.records.some(
        (record) =>
          record.entity_id === sharedWeightEntity &&
          'weight_kg' in record.record &&
          record.record.weight_kg === 91.2,
      ),
      false,
    );

    let readinessFailureInjected = false;
    const recoveringFetch: typeof globalThis.fetch = async (input, init) => {
      if (
        !readinessFailureInjected &&
        requestUrl(input).pathname.endsWith('/rpc/saker_sync_contract_version')
      ) {
        readinessFailureInjected = true;
        throw new TypeError('Synthetic one-shot readiness dependency failure.');
      }
      return globalThis.fetch(input, init);
    };
    const recoveringApp = await createRealApp(
      environment,
      canarySubjects,
      recoveringFetch,
    );
    apps.push(recoveringApp);
    const unavailable = await recoveringApp.inject({
      method: 'GET',
      url: '/readyz',
    });
    const recovered = await recoveringApp.inject({
      method: 'GET',
      url: '/readyz',
    });
    assert.equal(
      unavailable.statusCode,
      503,
      'Synthetic readiness failure was not fail-closed.',
    );
    assert.equal(
      unavailable.json<ApiErrorResponse>().error.code,
      'sync_store_unavailable',
    );
    assert.equal(
      recovered.statusCode,
      200,
      'Readiness did not recover after a one-shot dependency failure.',
    );
  },
);

function registerCleanup(
  context: TestContext,
  environment: FullStackEnvironment,
  users: FixtureUser[],
  apps: FastifyInstance[],
): void {
  context.after(async () => {
    const cleanupErrors: unknown[] = [];
    const closeResults = await Promise.allSettled(
      apps.splice(0).map(async (app) => app.close()),
    );
    for (const result of closeResults) {
      if (result.status === 'rejected') cleanupErrors.push(result.reason);
    }
    for (const user of [...users].reverse()) {
      try {
        await deleteFixtureUser(environment, user.id);
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (users.length > 0) {
      try {
        assert.equal(await countFixtureRows(environment, users), 0);
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        cleanupErrors,
        'One or more disposable full-stack fixtures could not be cleaned.',
      );
    }
  });
}

function loadFullStackEnvironment(): FullStackEnvironment {
  const apiUrl = new URL(requireEnvironment('SAKER_TEST_SUPABASE_URL'));
  const databaseUrl = new URL(requireEnvironment('SAKER_TEST_DATABASE_URL'));
  requireLoopbackUrl(apiUrl, ['http:', 'https:'], 'Supabase API');
  requireLoopbackUrl(databaseUrl, ['postgres:', 'postgresql:'], 'PostgreSQL');
  if (
    apiUrl.username !== '' ||
    apiUrl.password !== '' ||
    apiUrl.search !== '' ||
    apiUrl.hash !== ''
  ) {
    throw new Error('The disposable Supabase API URL must be uncredentialed.');
  }
  return {
    anonKey: requireHeaderValue(
      requireEnvironment('SAKER_TEST_SUPABASE_ANON_KEY'),
      'anon key',
    ),
    apiUrl,
    databaseUrl,
    psqlCommand: requireExecutableName(
      process.env.SAKER_TEST_PSQL_COMMAND?.trim() ?? 'psql',
    ),
    psqlPrefixArguments: parseExecutableArguments(
      process.env.SAKER_TEST_PSQL_PREFIX_ARGUMENTS_JSON,
    ),
    serviceRoleKey: requireHeaderValue(
      requireEnvironment('SAKER_TEST_SUPABASE_SERVICE_ROLE_KEY'),
      'service-role key',
    ),
  };
}

function requireExecutableName(value: string): string {
  if (value.length === 0 || /\r|\n/.test(value)) {
    throw new Error('SAKER_TEST_PSQL_COMMAND must name one executable.');
  }
  return value;
}

function parseExecutableArguments(
  value: string | undefined,
): readonly string[] {
  if (value === undefined) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(
      'SAKER_TEST_PSQL_PREFIX_ARGUMENTS_JSON must be a JSON string array.',
    );
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length > 16 ||
    parsed.some(
      (entry) =>
        typeof entry !== 'string' ||
        entry.length === 0 ||
        entry.length > 256 ||
        /\r|\n/.test(entry),
    )
  ) {
    throw new Error(
      'SAKER_TEST_PSQL_PREFIX_ARGUMENTS_JSON must contain at most 16 bounded arguments.',
    );
  }
  return parsed as string[];
}

function requireEnvironment(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required for the full-stack test.`);
  return value;
}

function requireHeaderValue(value: string, name: string): string {
  if (/\r|\n/.test(value)) {
    throw new Error(`The ${name} cannot contain line breaks.`);
  }
  return value;
}

function requireLoopbackUrl(
  value: URL,
  protocols: readonly string[],
  name: string,
): void {
  if (
    !protocols.includes(value.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]', '::1'].includes(value.hostname)
  ) {
    throw new Error(`${name} must target an explicit loopback URL.`);
  }
}

async function createFixtureUser(
  environment: FullStackEnvironment,
): Promise<FixtureUser> {
  const nonce = randomUUID();
  const email = `saker-p5c-${nonce}@example.test`;
  const password = `Saker-P5c-${nonce}-Aa1!`;
  const response = await globalThis.fetch(
    new URL('/auth/v1/admin/users', environment.apiUrl),
    {
      body: JSON.stringify({ email, email_confirm: true, password }),
      headers: adminHeaders(environment),
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!response.ok) {
    await discardResponse(response);
    throw new Error(
      `Fixture user creation failed with ${String(response.status)}.`,
    );
  }
  const createPayload = requireObject(await response.json());
  const rawUser =
    'user' in createPayload ? requireObject(createPayload.user) : createPayload;
  const id = requireUuid(rawUser.id, 'created fixture user ID');

  const tokenResponse = await globalThis.fetch(
    new URL('/auth/v1/token?grant_type=password', environment.apiUrl),
    {
      body: JSON.stringify({ email, password }),
      headers: {
        apikey: environment.anonKey,
        'content-type': 'application/json',
      },
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!tokenResponse.ok) {
    await discardResponse(tokenResponse);
    await deleteFixtureUser(environment, id);
    throw new Error(
      `Fixture password sign-in failed with ${String(tokenResponse.status)}.`,
    );
  }
  const tokenPayload = requireObject(await tokenResponse.json());
  const tokenUser = requireObject(tokenPayload.user);
  assert.equal(requireUuid(tokenUser.id, 'signed-in fixture user ID'), id);
  assert.notEqual(tokenUser.is_anonymous, true);
  const accessToken = requireHeaderValue(
    requireString(tokenPayload.access_token, 'fixture access token'),
    'fixture access token',
  );
  return { accessToken, id };
}

async function deleteFixtureUser(
  environment: FullStackEnvironment,
  userId: string,
): Promise<void> {
  await runPsql(
    environment,
    `BEGIN;
    SET LOCAL ROLE service_role;
    SELECT set_config('request.jwt.claims','{"role":"service_role"}',true);
    SELECT public.delete_account_owned_data(:'user_id'::uuid);
    COMMIT;`,
    { user_id: requireUuid(userId, 'fixture user ID') },
  );
  const response = await globalThis.fetch(
    new URL(
      `/auth/v1/admin/users/${encodeURIComponent(userId)}?should_soft_delete=false`,
      environment.apiUrl,
    ),
    {
      headers: adminHeaders(environment),
      method: 'DELETE',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!response.ok && response.status !== 404) {
    await discardResponse(response);
    throw new Error(
      `Fixture user cleanup failed with ${String(response.status)}.`,
    );
  }
  await discardResponse(response);
}

function adminHeaders(
  environment: FullStackEnvironment,
): Readonly<Record<string, string>> {
  return {
    apikey: environment.serviceRoleKey,
    authorization: `Bearer ${environment.serviceRoleKey}`,
    'content-type': 'application/json',
  };
}

async function discardResponse(response: Response): Promise<void> {
  try {
    await response.arrayBuffer();
  } catch {
    // Cleanup and error paths deliberately do not expose a response body.
  }
}

async function createRealApp(
  environment: FullStackEnvironment,
  canarySubjects: readonly string[],
  fetchImplementation: typeof globalThis.fetch = globalThis.fetch,
): Promise<FastifyInstance> {
  const config: SakerApiConfig = {
    apiBaseUri: new URL('/api/v1', environment.apiUrl),
    authAudience: 'authenticated',
    authIssuer: new URL('/auth/v1', environment.apiUrl),
    canonicalOrigin: new URL(environment.apiUrl.origin),
    host: '127.0.0.1',
    instanceId: '99999999-8888-4777-8666-555555555555',
    minimumClientVersion: 1,
    port: 3000,
    supabasePublishableKey: environment.anonKey,
    syncCanarySubjects: canarySubjects,
    semanticReadsEnabled: true,
    syncStore: {
      kind: 'supabase_postgrest',
      restUrl: new URL('/rest/v1/', environment.apiUrl),
    },
    trustedProxyAddresses: false,
  };
  const rpc = new PostgrestRpcClient({
    fetch: fetchImplementation,
    publishableKey: environment.anonKey,
    restUrl: new URL('/rest/v1/', environment.apiUrl),
    timeoutMilliseconds: 10_000,
  });
  return buildApp({
    authVerifier: new SupabaseAuthVerifier(config, {
      fetch: fetchImplementation,
    }),
    config,
    semanticStore: new PostgrestSemanticStore(rpc),
    store: new SupabaseSyncStore({
      readinessCacheMilliseconds: 0,
      rpc,
    }),
  });
}

async function registerDevice(
  app: FastifyInstance,
  accessToken: string,
  deviceId: string,
): Promise<void> {
  const response = await app.inject({
    headers: { authorization: `Bearer ${accessToken}` },
    method: 'PUT',
    payload: {
      app_build: 1,
      app_version: 'p5c-full-stack',
      client_version: 1,
      platform: 'android',
      protocol_version: 1,
    },
    url: `/api/v1/devices/${deviceId}`,
  });
  assert.equal(response.statusCode, 200, 'Device registration failed.');
  assert.equal(response.json<{ device_id: string }>().device_id, deviceId);
}

async function push(
  app: FastifyInstance,
  accessToken: string,
  payload: SyncCommandEnvelope,
  expectedStatus: number,
): Promise<SyncPushReply> {
  const response = await app.inject({
    headers: { authorization: `Bearer ${accessToken}` },
    method: 'POST',
    payload,
    url: '/api/v1/sync/push',
  });
  assert.equal(
    response.statusCode,
    expectedStatus,
    'Push returned an unexpected HTTP status.',
  );
  return response.json<SyncPushReply>();
}

async function pull(
  app: FastifyInstance,
  accessToken: string,
  deviceId: string,
  domain: 'weight' | 'water',
): Promise<SyncPullReply> {
  const response = await app.inject({
    headers: { authorization: `Bearer ${accessToken}` },
    method: 'GET',
    url: pullUrl(deviceId, domain),
  });
  assert.equal(response.statusCode, 200, 'Pull returned an unexpected status.');
  return response.json<SyncPullReply>();
}

function pullUrl(deviceId: string, domain: 'weight' | 'water'): string {
  const query = new URLSearchParams({
    after_cursor: '0',
    client_version: '1',
    device_id: deviceId,
    domain,
    limit: '1000',
    protocol_version: '1',
  });
  return `/api/v1/sync/pull?${query.toString()}`;
}

function operationStatus(reply: SyncPushReply): string {
  assert.equal(reply.request_status, 'accepted');
  assert.equal(reply.operation_results.length, 1);
  return reply.operation_results[0]?.operation_status ?? '';
}

function requireChangePage(reply: SyncPullReply): SyncChangePageReply {
  assert.equal(reply.pull_status, 'changes');
  return reply;
}

function requireFullResync(reply: SyncPullReply): SyncFullResyncRequiredReply {
  assert.equal(reply.pull_status, 'full_resync_required');
  return reply;
}

function weightValue(
  page: SyncChangePageReply,
  entityId: string,
): number | undefined {
  const change = page.changes.find((entry) => entry.entity_id === entityId);
  return change?.change_type === 'upsert' && 'weight_kg' in change.record
    ? change.record.weight_kg
    : undefined;
}

function assertGenericForbidden(status: number, body: string): void {
  assert.equal(status, 403, body);
  const error = JSON.parse(body) as ApiErrorResponse;
  assert.equal(error.error.code, 'sync_store_forbidden');
  assert.equal(error.error.failure_kind, 'permanent_request');
  assert.equal(
    error.error.message,
    'The synchronization request is not authorized.',
  );
  assert.equal(body.includes('device_revoked'), false);
}

function envelope(
  requestId: string,
  command: SyncCommand,
  sentAt: string,
): SyncCommandEnvelope {
  return {
    client_version: 1,
    commands: [command],
    protocol_version: 1,
    request_id: requestId,
    sent_at: sentAt,
  };
}

function weightCreateCommand(options: {
  readonly operationId: string;
  readonly deviceId: string;
  readonly entityId: string;
  readonly createdAt: string;
  readonly weightKg: number;
}): SyncCommand {
  return {
    base_version: 0,
    command: 'create_weight_entry',
    created_at: options.createdAt,
    device_id: options.deviceId,
    entity_id: options.entityId,
    entity_type: 'weight_entry',
    operation_id: options.operationId,
    payload: {
      log_source: 'manual',
      logged_at: options.createdAt,
      weight_kg: options.weightKg,
    },
    payload_version: 1,
  };
}

function waterCreateCommand(options: {
  readonly operationId: string;
  readonly deviceId: string;
  readonly entityId: string;
  readonly createdAt: string;
  readonly amountMl: number;
}): SyncCommand {
  return {
    base_version: 0,
    command: 'create_water_entry',
    created_at: options.createdAt,
    device_id: options.deviceId,
    entity_id: options.entityId,
    entity_type: 'water_entry',
    operation_id: options.operationId,
    payload: {
      amount_ml: options.amountMl,
      logged_at: options.createdAt,
    },
    payload_version: 1,
  };
}

function waterDeleteCommand(options: {
  readonly operationId: string;
  readonly deviceId: string;
  readonly entityId: string;
  readonly createdAt: string;
}): SyncCommand {
  return {
    base_version: 1,
    command: 'delete_water_entry',
    created_at: options.createdAt,
    device_id: options.deviceId,
    entity_id: options.entityId,
    entity_type: 'water_entry',
    operation_id: options.operationId,
    payload: { deleted_at: options.createdAt },
    payload_version: 1,
  };
}

async function advanceRetentionFloor(
  environment: FullStackEnvironment,
  userId: string,
  domain: 'weight' | 'water',
): Promise<number> {
  const canonicalUserId = requireUuid(userId, 'retention fixture user ID');
  const output = await runPsql(
    environment,
    `UPDATE private.sync_streams
       SET retention_floor_cursor = current_cursor,
           updated_at = pg_catalog.clock_timestamp()
     WHERE user_id = :'user_id'::uuid
       AND domain = :'domain'
       AND current_cursor > 0
     RETURNING current_cursor;`,
    { domain, user_id: canonicalUserId },
  );
  const cursor = Number(output);
  if (!Number.isSafeInteger(cursor) || cursor <= 0) {
    throw new Error('The fixture retention floor did not advance.');
  }
  return cursor;
}

async function countFixtureRows(
  environment: FullStackEnvironment,
  users: readonly FixtureUser[],
): Promise<number> {
  const values = users
    .map((_user, index) => `(:'user_id_${String(index)}'::uuid)`)
    .join(', ');
  const variables = Object.fromEntries(
    users.map((user, index) => [
      `user_id_${String(index)}`,
      requireUuid(user.id, 'cleanup fixture user ID'),
    ]),
  );
  const output = await runPsql(
    environment,
    `WITH fixture_users(user_id) AS (VALUES ${values})
     SELECT
       (SELECT count(*) FROM auth.users u
         JOIN fixture_users f ON f.user_id = u.id) +
       (SELECT count(*) FROM public.user_profiles p
         JOIN fixture_users f ON f.user_id = p.id) +
       (SELECT count(*) FROM private.performance_recompute_queue q
         JOIN fixture_users f USING (user_id)) +
       (SELECT count(*) FROM private.sync_devices d
         JOIN fixture_users f USING (user_id)) +
       (SELECT count(*) FROM private.sync_streams s
         JOIN fixture_users f USING (user_id)) +
       (SELECT count(*) FROM private.sync_entities e
         JOIN fixture_users f USING (user_id)) +
       (SELECT count(*) FROM private.sync_changes c
         JOIN fixture_users f USING (user_id)) +
       (SELECT count(*) FROM private.sync_receipts r
         JOIN fixture_users f USING (user_id)) +
       (SELECT count(*) FROM private.sync_checkpoints c
         JOIN fixture_users f USING (user_id)) +
       (SELECT count(*) FROM private.sync_snapshot_sessions s
         JOIN fixture_users f USING (user_id)) +
       (SELECT count(*) FROM private.sync_snapshot_records r
         JOIN fixture_users f USING (user_id)) +
       (SELECT count(*) FROM public.weight_logs w
         JOIN fixture_users f USING (user_id)) +
       (SELECT count(*) FROM public.water_logs w
         JOIN fixture_users f USING (user_id)) +
       (SELECT count(*) FROM public.workouts w JOIN fixture_users f USING (user_id)) +
       (SELECT count(*) FROM public.food_logs w JOIN fixture_users f USING (user_id)) +
       (SELECT count(*) FROM public.planned_workouts w JOIN fixture_users f USING (user_id)) +
       (SELECT count(*) FROM public.recovery_sessions w JOIN fixture_users f USING (user_id)) +
       (SELECT count(*) FROM public.user_exercises w JOIN fixture_users f USING (user_id));`,
    variables,
  );
  const count = Number(output);
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error('Fixture cleanup returned an invalid residue count.');
  }
  return count;
}

async function runPsql(
  environment: FullStackEnvironment,
  sql: string,
  variables: Readonly<Record<string, string>> = {},
): Promise<string> {
  const database = environment.databaseUrl;
  const databaseName = decodeURIComponent(database.pathname.replace(/^\//, ''));
  if (!databaseName)
    throw new Error('The disposable database name is missing.');
  const childEnvironment: NodeJS.ProcessEnv = {
    PGCONNECT_TIMEOUT: '5',
    PGDATABASE: databaseName,
    PGHOST: database.hostname.replace(/^\[|\]$/g, ''),
    PGPASSWORD: decodeURIComponent(database.password),
    PGPORT: database.port || '5432',
    PGSSLMODE: 'disable',
    PGUSER: decodeURIComponent(database.username),
  };
  for (const name of [
    'ComSpec',
    'LANG',
    'LC_ALL',
    'PATH',
    'PATHEXT',
    'SystemRoot',
    'WINDIR',
  ]) {
    const value = process.env[name];
    if (value !== undefined) childEnvironment[name] = value;
  }
  return new Promise((resolve, reject) => {
    const variableArguments = Object.entries(variables).flatMap(
      ([name, value]) => {
        if (!/^[a-z][a-z0-9_]*$/.test(name) || /\r|\n/.test(value)) {
          throw new Error('A disposable psql fixture variable is invalid.');
        }
        return ['--set', `${name}=${value}`];
      },
    );
    const child = spawn(
      environment.psqlCommand,
      [
        ...environment.psqlPrefixArguments,
        '--no-psqlrc',
        '--quiet',
        '--set',
        'ON_ERROR_STOP=1',
        ...variableArguments,
        '--tuples-only',
        '--no-align',
      ],
      { env: childEnvironment, shell: false, windowsHide: true },
    );
    let stdout = '';
    let stderrBytes = 0;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (stdout.length < 64 * 1024) stdout += chunk;
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.byteLength;
    });
    child.stdin.on('error', () => {
      // Process exit handling below reports the bounded fixture failure.
    });
    child.once('error', () => {
      reject(new Error('The disposable psql fixture command could not start.'));
    });
    child.once('close', (code) => {
      if (code !== 0) {
        reject(
          new Error(
            `The disposable psql fixture command failed with code ${String(code)} (${String(stderrBytes)} diagnostic bytes suppressed).`,
          ),
        );
        return;
      }
      resolve(stdout.trim());
    });
    child.stdin.end(sql, 'utf8');
  });
}

function requestUrl(input: string | URL | Request): URL {
  return input instanceof Request
    ? new URL(input.url)
    : new URL(input.toString());
}

function requireObject(value: unknown): Record<string, unknown> {
  if (value === null || Array.isArray(value) || typeof value !== 'object') {
    throw new Error('A fixture endpoint returned an invalid response shape.');
  }
  return value as Record<string, unknown>;
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`The ${name} is invalid.`);
  }
  return value;
}

function requireUuid(value: unknown, name: string): string {
  const uuid = requireString(value, name);
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      uuid,
    )
  ) {
    throw new Error(`The ${name} is not a canonical UUID.`);
  }
  return uuid;
}

async function verifySemanticDomains(
  environment: FullStackEnvironment,
  app: FastifyInstance,
  owner: FixtureUser,
  other: FixtureUser,
): Promise<void> {
  await runPsql(
    environment,
    `BEGIN;
    INSERT INTO public.workouts(user_id,name,logged_at,workout_date,sync_id) VALUES
      (:'owner'::uuid,'Semantic workout','2026-09-02T00:00:00Z','2026-09-01','0199c000-0000-7000-8000-000000000081');
    INSERT INTO public.user_exercises(id,user_id,slug,canonical_name,equipment,logged_metrics,primary_muscle,movement_pattern,plane_of_motion,laterality)
      VALUES('0199c000-0000-7000-8000-000000000083',:'owner'::uuid,'semantic-legacy','Legacy exercise','Dumbbell',ARRAY['weight','reps'],'Chest','Horizontal Push','Sagittal','Bilateral');
    INSERT INTO public.workout_exercises(workout_id,user_id,user_exercise_id,sync_id)
      SELECT id,:'owner'::uuid,'0199c000-0000-7000-8000-000000000083','0199c000-0000-7000-8000-000000000082' FROM public.workouts WHERE user_id=:'owner'::uuid AND sync_id='0199c000-0000-7000-8000-000000000081';
    INSERT INTO public.exercise_sets(workout_exercise_id,set_number,set_type)
      SELECT id,1,NULL FROM public.workout_exercises WHERE sync_id='0199c000-0000-7000-8000-000000000082';
    INSERT INTO public.planned_workouts(user_id,name,scheduled_date) VALUES (:'owner'::uuid,'Semantic plan','2026-09-02');
    INSERT INTO public.recovery_sessions(user_id,recovery_type,started_at,ended_at,duration_seconds,source) VALUES
      (:'owner'::uuid,'stretch','2026-09-02T00:00:00Z','2026-09-02T00:10:00Z',600,'manual_unscheduled');
    SELECT set_config('request.jwt.claims',jsonb_build_object('sub',:'owner','role','authenticated')::text,true);
    INSERT INTO public.food_logs(user_id,food_name,calories,quantity,logged_at) VALUES (:'owner'::uuid,'Semantic food',100,2,'2026-09-02T00:00:00Z');
    COMMIT;`,
    { owner: owner.id },
  );
  const range = new URLSearchParams({
    from: '2026-09-01T00:00:00Z',
    to: '2026-10-01T00:00:00Z',
  }).toString();
  for (const path of [
    'workouts?' + range,
    'recovery?' + range,
    'planner?from=2026-09-01&to=2026-10-01',
  ]) {
    for (const user of [owner, other]) {
      const response = await app.inject({
        url: '/api/v1/' + path,
        headers: { authorization: 'Bearer ' + user.accessToken },
      });
      assert.equal(
        response.statusCode,
        200,
        'Real semantic projection failed.',
      );
      assert.equal(
        response.json<{ items: unknown[] }>().items.length,
        user === owner ? 1 : 0,
      );
    }
  }
  for (const user of [owner, other]) {
    const response = await app.inject({
      url: '/api/v1/workouts/0199c000-0000-7000-8000-000000000081',
      headers: { authorization: 'Bearer ' + user.accessToken },
    });
    assert.equal(response.statusCode, user === owner ? 200 : 404);
    if (user === owner)
      assert.equal(
        response.json<{
          exercises: { sets: { set_type: string | null }[] }[];
        }>().exercises[0]?.sets[0]?.set_type,
        null,
      );
    const summary = await app.inject({
      url: '/api/v1/nutrition/summary?' + range,
      headers: { authorization: 'Bearer ' + user.accessToken },
    });
    assert.equal(summary.statusCode, 200);
    assert.equal(
      summary.json<{ energy_kcal: number }>().energy_kcal,
      user === owner ? 200 : 0,
    );
  }
}
