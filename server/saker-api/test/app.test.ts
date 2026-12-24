import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';

import type { FastifyInstance } from 'fastify';

import { buildApp, dropEndedWindows } from '../src/app.js';
import type { AuthVerifier } from '../src/auth.js';
import type { SakerApiConfig } from '../src/config.js';
import { ApiError, authenticationRequired } from '../src/errors.js';
import type {
  AuthenticatedPrincipal,
  DeviceRegistrationRequest,
  DeviceRegistrationResponse,
  SyncCommand,
  SyncCommandEnvelope,
  SyncPullReply,
  SyncPullRequest,
  SyncPushReply,
  SyncSnapshotReply,
  SyncSnapshotRequest,
} from '../src/protocol.js';
import type { SyncStore } from '../src/store.js';
import type { ValidatedSyncPush } from '../src/validation.js';

const ownerId = '11111111-2222-4333-8444-555555555555';
const deviceId = '0198b7f6-4d2a-7a8b-8c9d-001122334455';
const entityId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const operationId = '0198b7f6-4d2a-7a8b-8c9d-001122334401';
const requestId = '0198b7f6-4d2a-7a8b-8c9d-001122334402';

const config: SakerApiConfig = Object.freeze({
  apiBaseUri: new URL('https://api.saker.fit/api/v1'),
  authAudience: 'authenticated',
  authIssuer: new URL('https://project.supabase.co/auth/v1'),
  canonicalOrigin: new URL('https://saker.fit'),
  host: '127.0.0.1',
  instanceId: '99999999-8888-4777-8666-555555555555',
  minimumClientVersion: 1,
  port: 3000,
  supabasePublishableKey: 'publishable-test-key',
  syncCanarySubjects: [ownerId],
  trustedProxyAddresses: false,
});

const principal: AuthenticatedPrincipal = Object.freeze({
  accessToken: 'valid-token',
  subject: ownerId,
});

void describe('Saker API v1 scaffold', () => {
  const apps: FastifyInstance[] = [];

  afterEach(async () => {
    await Promise.all(apps.splice(0).map(async (app) => app.close()));
  });

  void test('discovery, instance, health, and readiness expose bounded metadata', async () => {
    const store = new RecordingStore();
    const app = await makeApp(store);
    apps.push(app);

    const discovery = await app.inject({
      method: 'GET',
      url: '/.well-known/saker',
    });
    const instance = await app.inject({
      method: 'GET',
      url: '/api/v1/instance',
    });
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    const ready = await app.inject({ method: 'GET', url: '/readyz' });

    assert.equal(discovery.statusCode, 200);
    assert.equal(instance.statusCode, 200);
    assert.equal(health.statusCode, 200);
    assert.equal(ready.statusCode, 200);
    const discoveryBody = discovery.json<{ instance_id: string }>();
    const instanceBody = instance.json<{
      instance_id: string;
      sync: { domains: string[] };
    }>();
    assert.equal(discoveryBody.instance_id, instanceBody.instance_id);
    // Workout, nutrition and planner sync are served only by the attested
    // private runtime (local_*_sync_v1); the default instance advertises none.
    assert.deepEqual(instanceBody.sync.domains, ['weight', 'water']);
    assert.equal(
      JSON.stringify(discovery.json()).includes('publishable-test-key'),
      false,
    );
  });

  void test('both public setup routes serialize agreeing metadata without calling Auth or private storage', async () => {
    const verifier = new FakeAuthVerifier();
    const store = new RecordingStore();
    const app = await makeApp(
      store,
      {
        ...config,
        supabasePublishableKey: 'sb_publishable_synthetic_setup',
        accountSetup: {
          operatorName: 'Synthetic operator',
          privacyNotice: 'Private history stays on this home server.',
          supportContact: 'Synthetic support',
        },
      },
      verifier,
    );
    apps.push(app);
    const first = await app.inject({
      method: 'GET',
      url: '/.well-known/saker',
    });
    const second = await app.inject({ method: 'GET', url: '/api/v1/instance' });
    assert.equal(first.statusCode, 200);
    assert.equal(second.statusCode, 200);
    const setup = first.json<{ account_setup: unknown }>().account_setup;
    assert.deepEqual(setup, {
      schema_version: 1,
      auth_public_key: 'sb_publishable_synthetic_setup',
      operator_name: 'Synthetic operator',
      privacy_notice: 'Private history stays on this home server.',
      support_contact: 'Synthetic support',
    });
    assert.deepEqual(
      second.json<{ account_setup: unknown }>().account_setup,
      setup,
    );
    assert.equal(verifier.verifyCalls, 0);
    assert.equal(store.lastPrincipal, undefined);
  });

  void test('readiness fails closed when the store is unavailable', async () => {
    const store = new RecordingStore();
    store.ready = false;
    const app = await makeApp(store);
    apps.push(app);

    const response = await app.inject({ method: 'GET', url: '/readyz' });

    assert.equal(response.statusCode, 503);
    const error = response.json<ApiErrorBody>().error;
    assert.equal(error.code, 'sync_store_unavailable');
    assert.equal(error.failure_kind, 'retryable_transport');
  });

  void test('readiness probes are shared and a ready result is briefly reused', async () => {
    const store = new CountingReadyStore();
    const app = await makeApp(store);
    apps.push(app);

    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        app.inject({ method: 'GET', url: '/readyz' }),
      ),
    );
    assert.ok(results.every((r) => r.statusCode === 200));
    assert.equal(
      (await app.inject({ method: 'GET', url: '/readyz' })).statusCode,
      200,
    );
    assert.equal(store.probes, 1);

    // A failure is not reused: recovery shows on the next call.
    const failing = new CountingReadyStore();
    failing.ready = false;
    const failingApp = await makeApp(failing);
    apps.push(failingApp);
    assert.equal(
      (await failingApp.inject({ method: 'GET', url: '/readyz' })).statusCode,
      503,
    );
    failing.ready = true;
    assert.equal(
      (await failingApp.inject({ method: 'GET', url: '/readyz' })).statusCode,
      200,
    );
    assert.equal(failing.probes, 2);
  });

  void test('readiness probe exceptions remain typed dependency outages', async () => {
    const store = new RecordingStore();
    store.readinessError = new Error('synthetic database timeout');
    const app = await makeApp(store);
    apps.push(app);

    const response = await app.inject({ method: 'GET', url: '/readyz' });

    assert.equal(response.statusCode, 503);
    const error = response.json<ApiErrorBody>().error;
    assert.equal(error.code, 'sync_store_unavailable');
    assert.equal(error.failure_kind, 'retryable_transport');
  });

  void test('serializes a bounded store rate limit with matching header and body delay', async () => {
    const store = new RecordingStore();
    store.pushError = new ApiError(
      429,
      'sync_store_rate_limited',
      'rate_limited',
      'Synchronization storage is temporarily rate limited.',
      { retryAfterSeconds: 17 },
    );
    const app = await makeApp(store);
    apps.push(app);

    const response = await app.inject({
      headers: { authorization: `Bearer ${principal.accessToken}` },
      method: 'POST',
      payload: pushEnvelope(weightCreateCommand()),
      url: '/api/v1/sync/push',
    });

    assert.equal(response.statusCode, 429);
    assert.equal(response.headers['retry-after'], '17');
    const error = response.json<ApiErrorBody>().error;
    assert.equal(error.code, 'sync_store_rate_limited');
    assert.equal(error.failure_kind, 'rate_limited');
    assert.equal(error.retry_after_seconds, 17);
  });

  void test('changing even trusted forwarded IPs cannot bypass a verified account quota', async () => {
    const store = new RecordingStore();
    const app = await makeApp(store, {
      ...config,
      trustedProxyAddresses: ['10.0.0.0/8'],
    });
    apps.push(app);
    const requestFor = (forwardedFor: string) =>
      app.inject({
        headers: {
          authorization: 'Bearer valid-token',
          'content-type': 'application/json',
          'x-forwarded-for': forwardedFor,
        },
        method: 'PUT',
        payload: deviceRequest,
        remoteAddress: '10.0.0.10',
        url: `/api/v1/devices/${deviceId}`,
      });

    for (let index = 0; index < 60; index += 1) {
      const response = await requestFor('203.0.113.10');
      assert.equal(response.statusCode, 200);
    }
    assert.equal((await requestFor('203.0.113.10')).statusCode, 429);
    assert.equal((await requestFor('203.0.113.11')).statusCode, 429);
  });

  void test('unknown routes use the canonical error envelope', async () => {
    const app = await makeApp(new RecordingStore());
    apps.push(app);

    const response = await app.inject({ method: 'GET', url: '/not-a-route' });

    assert.equal(response.statusCode, 404);
    const error = response.json<ApiErrorBody>().error;
    assert.equal(error.code, 'route_not_found');
    assert.equal(error.failure_kind, 'permanent_request');
  });

  void test('unsupported JSON request media uses a typed 415 envelope', async () => {
    const store = new RecordingStore();
    const app = await makeApp(store);
    apps.push(app);

    const response = await app.inject({
      headers: {
        authorization: 'Bearer valid-token',
        'content-type': 'text/plain',
      },
      method: 'POST',
      payload: JSON.stringify(pushEnvelope(weightCreateCommand())),
      url: '/api/v1/sync/push',
    });

    assert.equal(response.statusCode, 415);
    const error = response.json<ApiErrorBody>().error;
    assert.equal(error.code, 'unsupported_media_type');
    assert.equal(error.failure_kind, 'permanent_request');
    assert.equal(store.pushCalls, 0);
  });

  void test('device registration is authenticated and owner context is not request data', async () => {
    const store = new RecordingStore();
    const app = await makeApp(store);
    apps.push(app);

    const missing = await app.inject({
      method: 'PUT',
      payload: deviceRequest,
      url: `/api/v1/devices/${deviceId}`,
    });
    const registered = await app.inject({
      headers: { authorization: 'Bearer valid-token' },
      method: 'PUT',
      payload: deviceRequest,
      url: `/api/v1/devices/${deviceId}`,
    });

    assert.equal(missing.statusCode, 401);
    assert.equal(
      missing.json<ApiErrorBody>().error.failure_kind,
      'authentication_required',
    );
    assert.equal(registered.statusCode, 200);
    assert.equal(store.lastPrincipal?.subject, ownerId);
    assert.equal(store.lastDeviceId, deviceId);
    assert.equal(
      JSON.stringify(store.lastDeviceRequest).includes('user_id'),
      false,
    );
  });

  void test('default-deny canary rejects every authenticated sync route before storage', async () => {
    const store = new RecordingStore();
    const authVerifier = new FakeAuthVerifier();
    const app = await makeApp(
      store,
      { ...config, syncCanarySubjects: [] },
      authVerifier,
    );
    apps.push(app);
    const headers = { authorization: 'Bearer valid-token' };
    const requests = [
      app.inject({
        headers,
        method: 'PUT',
        payload: deviceRequest,
        url: `/api/v1/devices/${deviceId}`,
      }),
      app.inject({
        headers,
        method: 'POST',
        payload: pushEnvelope(weightCreateCommand()),
        url: '/api/v1/sync/push',
      }),
      app.inject({
        headers,
        method: 'GET',
        url:
          `/api/v1/sync/pull?device_id=${deviceId}&domain=weight` +
          '&protocol_version=1&client_version=1&after_cursor=0&limit=200',
      }),
      app.inject({
        headers,
        method: 'POST',
        payload: {
          client_version: 1,
          device_id: deviceId,
          domain: 'weight',
          limit: 200,
          protocol_version: 1,
          resync_token: 'opaque-resync-token',
          snapshot_cursor: 42,
        },
        url: '/api/v1/sync/snapshot',
      }),
    ];

    const responses = await Promise.all(requests);
    for (const response of responses) {
      assert.equal(response.statusCode, 503, response.body);
      assert.equal(response.headers['retry-after'], '300');
      const error = response.json<ApiErrorBody>().error;
      assert.equal(error.code, 'sync_canary_unavailable');
      assert.equal(error.failure_kind, 'retryable_transport');
      assert.equal(error.retry_after_seconds, 300);
    }
    assert.equal(authVerifier.verifyCalls, 4);
    assert.equal(store.lastPrincipal, undefined);
    assert.equal(store.lastDeviceId, undefined);
    assert.equal(store.pushCalls, 0);
    assert.equal(store.lastPull, undefined);
    assert.equal(store.lastSnapshot, undefined);
  });

  void test('push rejects repeated aggregates before the store is called', async () => {
    const store = new RecordingStore();
    const app = await makeApp(store);
    apps.push(app);
    const command = weightCreateCommand();

    const response = await app.inject({
      headers: { authorization: 'Bearer valid-token' },
      method: 'POST',
      payload: {
        ...pushEnvelope(command),
        commands: [
          command,
          { ...command, operation_id: '0198b7f6-4d2a-7a8b-8c9d-001122334499' },
        ],
      },
      url: '/api/v1/sync/push',
    });

    assert.equal(response.statusCode, 400);
    assert.equal(response.json<ApiErrorBody>().error.code, 'invalid_batch');
    assert.equal(store.pushCalls, 0);
  });

  void test('push rejects duplicate operation IDs before the store is called', async () => {
    const store = new RecordingStore();
    const app = await makeApp(store);
    apps.push(app);
    const command = weightCreateCommand();

    const response = await app.inject({
      headers: { authorization: 'Bearer valid-token' },
      method: 'POST',
      payload: {
        ...pushEnvelope(command),
        commands: [
          command,
          {
            ...command,
            entity_id: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff',
          },
        ],
      },
      url: '/api/v1/sync/push',
    });

    assert.equal(response.statusCode, 400);
    assert.equal(response.json<ApiErrorBody>().error.code, 'invalid_batch');
    assert.equal(store.pushCalls, 0);
  });

  void test('push returns typed 413 when a batch exceeds 100 commands', async () => {
    const store = new RecordingStore();
    const app = await makeApp(store);
    apps.push(app);
    const command = weightCreateCommand();
    const commands = Array.from({ length: 101 }, (_, index) => ({
      ...command,
      entity_id: indexedUuid(index + 1, '4'),
      operation_id: indexedUuid(index + 1, '7'),
    }));

    const response = await app.inject({
      headers: { authorization: 'Bearer valid-token' },
      method: 'POST',
      payload: { ...pushEnvelope(command), commands },
      url: '/api/v1/sync/push',
    });

    assert.equal(response.statusCode, 413);
    const error = response.json<ApiErrorBody>().error;
    assert.equal(error.code, 'request_too_large');
    assert.equal(error.failure_kind, 'permanent_request');
    assert.equal(store.pushCalls, 0);
  });

  void test('push returns typed 413 when one payload exceeds 64 KiB', async () => {
    const store = new RecordingStore();
    const app = await makeApp(store);
    apps.push(app);
    const command = weightCreateCommand();

    const response = await app.inject({
      headers: { authorization: 'Bearer valid-token' },
      method: 'POST',
      payload: pushEnvelope({
        ...command,
        payload: { opaque_value: 'x'.repeat(64 * 1024) },
      }),
      url: '/api/v1/sync/push',
    });

    assert.equal(response.statusCode, 413);
    const error = response.json<ApiErrorBody>().error;
    assert.equal(error.code, 'request_too_large');
    assert.equal(error.failure_kind, 'permanent_request');
    assert.equal(store.pushCalls, 0);
  });

  void test('push recursively rejects ownership fields', async () => {
    const store = new RecordingStore();
    const app = await makeApp(store);
    apps.push(app);
    const command = weightCreateCommand();

    const response = await app.inject({
      headers: { authorization: 'Bearer valid-token' },
      method: 'POST',
      payload: pushEnvelope({
        ...command,
        payload: { ...command.payload, nested: { user_id: ownerId } },
      }),
      url: '/api/v1/sync/push',
    });

    assert.equal(response.statusCode, 400);
    assert.equal(response.json<ApiErrorBody>().error.code, 'invalid_batch');
    assert.equal(store.pushCalls, 0);
  });

  void test('deeply nested payloads fail as bounded client errors', async () => {
    const store = new RecordingStore();
    const app = await makeApp(store);
    apps.push(app);
    const command = weightCreateCommand();
    const sentinel = '__deep_payload_sentinel__';
    const nestedJson =
      '{"x":'.repeat(6000) +
      `{"user_id":${JSON.stringify(ownerId)}}` +
      '}'.repeat(6000);
    const body = JSON.stringify(
      pushEnvelope({
        ...command,
        payload: { ...command.payload, nested: sentinel },
      }),
    ).replace(JSON.stringify(sentinel), nestedJson);

    const response = await app.inject({
      headers: {
        authorization: 'Bearer valid-token',
        'content-type': 'application/json',
      },
      method: 'POST',
      payload: body,
      url: '/api/v1/sync/push',
    });

    assert.equal(response.statusCode, 400, response.body);
    assert.equal(response.json<ApiErrorBody>().error.code, 'invalid_batch');
    assert.equal(store.pushCalls, 0);
  });

  void test('push, pull, and snapshot pass typed auth-scoped requests to the store', async () => {
    const store = new RecordingStore();
    const app = await makeApp(store);
    apps.push(app);

    const push = await app.inject({
      headers: { authorization: 'Bearer valid-token' },
      method: 'POST',
      payload: pushEnvelope(weightCreateCommand()),
      url: '/api/v1/sync/push',
    });
    const pull = await app.inject({
      headers: { authorization: 'Bearer valid-token' },
      method: 'GET',
      url:
        `/api/v1/sync/pull?device_id=${deviceId}&domain=weight` +
        '&protocol_version=1&client_version=1&after_cursor=0&limit=200',
    });
    const snapshot = await app.inject({
      headers: { authorization: 'Bearer valid-token' },
      method: 'POST',
      payload: {
        client_version: 1,
        device_id: deviceId,
        domain: 'weight',
        limit: 200,
        protocol_version: 1,
        resync_token: 'opaque-resync-token',
        snapshot_cursor: 42,
      },
      url: '/api/v1/sync/snapshot',
    });

    assert.equal(push.statusCode, 200);
    assert.equal(pull.statusCode, 200);
    assert.equal(snapshot.statusCode, 200);
    assert.equal(store.lastPrincipal?.subject, ownerId);
    assert.equal(store.lastPull?.after_cursor, 0);
    assert.equal(store.lastSnapshot?.snapshot_cursor, 42);
  });

  void test('an owner-bearing store reply fails closed before serialization', async () => {
    const store = new RecordingStore();
    store.returnInvalidPushReply = true;
    const app = await makeApp(store);
    apps.push(app);

    const response = await app.inject({
      headers: { authorization: 'Bearer valid-token' },
      method: 'POST',
      payload: pushEnvelope(weightCreateCommand()),
      url: '/api/v1/sync/push',
    });

    assert.equal(response.statusCode, 500);
    const error = response.json<ApiErrorBody>().error;
    assert.equal(error.code, 'invalid_sync_store_response');
    assert.equal(error.failure_kind, 'unexpected');
  });

  void test('a semantically invalid store reply fails closed before serialization', async () => {
    const store = new RecordingStore();
    store.returnInvalidPullReply = true;
    const app = await makeApp(store);
    apps.push(app);

    const response = await app.inject({
      headers: { authorization: 'Bearer valid-token' },
      method: 'GET',
      url:
        `/api/v1/sync/pull?device_id=${deviceId}&domain=weight` +
        '&protocol_version=1&client_version=1&after_cursor=10&limit=200',
    });

    assert.equal(response.statusCode, 500);
    const error = response.json<ApiErrorBody>().error;
    assert.equal(error.code, 'invalid_sync_store_response');
    assert.equal(error.failure_kind, 'unexpected');
  });

  void test('old clients receive a typed 426 without reaching storage', async () => {
    const store = new RecordingStore();
    const app = await makeApp(store, { ...config, minimumClientVersion: 3 });
    apps.push(app);

    const response = await app.inject({
      headers: { authorization: 'Bearer valid-token' },
      method: 'POST',
      payload: pushEnvelope(weightCreateCommand()),
      url: '/api/v1/sync/push',
    });

    assert.equal(response.statusCode, 426);
    const error = response.json<ApiErrorBody>().error;
    assert.equal(error.failure_kind, 'client_upgrade_required');
    assert.equal(error.minimum_client_version, 3);
    assert.equal(store.pushCalls, 0);
  });

  async function makeApp(
    store: RecordingStore,
    apiConfig: SakerApiConfig = config,
    authVerifier: AuthVerifier = new FakeAuthVerifier(),
  ): Promise<FastifyInstance> {
    return buildApp({
      authVerifier,
      config: apiConfig,
      now: () => new Date('2026-08-26T00:00:00.000Z'),
      store,
    });
  }
});

const deviceRequest: DeviceRegistrationRequest = {
  app_build: 11,
  app_version: '1.0.6',
  client_version: 1,
  platform: 'android',
  protocol_version: 1,
};

interface ApiErrorBody {
  readonly error: {
    readonly code: string;
    readonly failure_kind: string;
    readonly minimum_client_version?: number;
    readonly retry_after_seconds?: number;
  };
}

function weightCreateCommand(): SyncCommand {
  return {
    base_version: 0,
    command: 'create_weight_entry',
    created_at: '2026-08-26T00:00:00.000Z',
    device_id: deviceId,
    entity_id: entityId,
    entity_type: 'weight_entry' as const,
    operation_id: operationId,
    payload: {
      log_source: 'manual',
      logged_at: '2026-08-25T23:30:00.000Z',
      weight_kg: 80.5,
    },
    payload_version: 1,
  };
}

function pushEnvelope(command: SyncCommand): SyncCommandEnvelope {
  return {
    client_version: 1,
    commands: [command],
    protocol_version: 1,
    request_id: requestId,
    sent_at: '2026-08-26T00:00:01.000Z',
  };
}

function indexedUuid(index: number, version: '4' | '7'): string {
  const suffix = index.toString(16).padStart(12, '0');
  return `0198b7f6-4d2a-${version}a8b-8c9d-${suffix}`;
}

class FakeAuthVerifier implements AuthVerifier {
  public verifyCalls = 0;

  public verifyBearerToken(token: string): Promise<AuthenticatedPrincipal> {
    this.verifyCalls += 1;
    if (token !== principal.accessToken) {
      return Promise.reject(authenticationRequired('invalid_token'));
    }
    return Promise.resolve(principal);
  }
}

class RecordingStore implements SyncStore {
  public ready = true;
  public readinessError: Error | undefined;
  public returnInvalidPullReply = false;
  public returnInvalidPushReply = false;
  public lastPrincipal: AuthenticatedPrincipal | undefined;
  public lastDeviceId: string | undefined;
  public lastDeviceRequest: DeviceRegistrationRequest | undefined;
  public lastPull: SyncPullRequest | undefined;
  public lastSnapshot: SyncSnapshotRequest | undefined;
  public pushCalls = 0;
  public pushError: Error | undefined;

  public isReady(): Promise<boolean> {
    if (this.readinessError !== undefined) {
      return Promise.reject(this.readinessError);
    }
    return Promise.resolve(this.ready);
  }

  public registerDevice(
    principalValue: AuthenticatedPrincipal,
    registeredDeviceId: string,
    request: DeviceRegistrationRequest,
  ): Promise<DeviceRegistrationResponse> {
    this.lastPrincipal = principalValue;
    this.lastDeviceId = registeredDeviceId;
    this.lastDeviceRequest = request;
    return Promise.resolve({
      device_id: registeredDeviceId,
      device_status: 'active',
      last_seen_at: '2026-08-26T00:00:00.000Z',
      minimum_client_version: 1,
      protocol_version: 1,
      registered_at: '2026-08-26T00:00:00.000Z',
      server_time: '2026-08-26T00:00:00.000Z',
    });
  }

  public push(
    principalValue: AuthenticatedPrincipal,
    request: ValidatedSyncPush,
  ): Promise<SyncPushReply> {
    this.lastPrincipal = principalValue;
    this.pushCalls += 1;
    if (this.pushError !== undefined) return Promise.reject(this.pushError);
    assert.equal(
      request.commandAgeByOperationId[operationId],
      'within_retention',
    );
    const serverRecord = {
      log_source: 'manual',
      logged_at: '2026-08-25T23:30:00.000Z',
      server_version: 1,
      sync_id: entityId,
      weight_kg: 80.5,
      ...(this.returnInvalidPushReply ? { user_id: ownerId } : {}),
    };
    return Promise.resolve({
      operation_results: [
        {
          operation_id: operationId,
          operation_status: 'applied',
          server_record: serverRecord,
          server_version: 1,
        },
      ],
      request_id: requestId,
      request_status: 'accepted',
      server_time: '2026-08-26T00:00:00.000Z',
    });
  }

  public pull(
    principalValue: AuthenticatedPrincipal,
    request: SyncPullRequest,
  ): Promise<SyncPullReply> {
    this.lastPrincipal = principalValue;
    this.lastPull = request;
    if (this.returnInvalidPullReply) {
      return Promise.resolve({
        changes: [],
        domain: request.domain,
        from_cursor: request.after_cursor,
        has_more: true,
        next_cursor: request.after_cursor - 1,
        pull_status: 'changes',
        server_time: 'not-a-timestampZ',
      });
    }
    return Promise.resolve({
      changes: [],
      domain: request.domain,
      from_cursor: request.after_cursor,
      has_more: false,
      next_cursor: request.after_cursor,
      pull_status: 'changes',
      server_time: '2026-08-26T00:00:00.000Z',
    });
  }

  public snapshot(
    principalValue: AuthenticatedPrincipal,
    request: SyncSnapshotRequest,
  ): Promise<SyncSnapshotReply> {
    this.lastPrincipal = principalValue;
    this.lastSnapshot = request;
    return Promise.resolve({
      domain: request.domain,
      has_more: false,
      records: [],
      server_time: '2026-08-26T00:00:00.000Z',
      snapshot_cursor: request.snapshot_cursor,
    });
  }
}

class CountingReadyStore extends RecordingStore {
  public probes = 0;
  public override isReady(): Promise<boolean> {
    this.probes += 1;
    return super.isReady();
  }
}

void test('a flooded rate-limit table is never emptied', () => {
  const now = 1_000_000;
  const windows = new Map<string, { count: number; startedAt: number }>();
  windows.set('honest-server', { count: 30, startedAt: now - 1_000 });
  for (let i = 0; i < 60_000; i += 1)
    windows.set(`junk-${String(i)}`, { count: 1, startedAt: now - 500 });
  windows.set('ended', { count: 9, startedAt: now - 120_000 });
  dropEndedWindows(windows, now, 50_000);
  assert.equal(windows.size, 50_000);
  assert.equal(windows.has('ended'), false);
  // The newest windows stay, so a flood only pushes out what is older than it.
  assert.equal(windows.has('junk-59999'), true);
});
