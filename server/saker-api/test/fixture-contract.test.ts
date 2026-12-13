import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { after, describe, test } from 'node:test';

import Fastify, { type FastifyInstance } from 'fastify';

import { buildApp } from '../src/app.js';
import type { AuthVerifier } from '../src/auth.js';
import {
  discoveryDocument,
  instanceDocument,
  type SakerApiConfig,
} from '../src/config.js';
import type {
  AuthenticatedPrincipal,
  DeviceRegistrationRequest,
  DeviceRegistrationResponse,
  SyncPullReply,
  SyncPullRequest,
  SyncPushReply,
  SyncSnapshotReply,
  SyncSnapshotRequest,
} from '../src/protocol.js';
import { responseSchemas } from '../src/schemas.js';
import type { SyncStore } from '../src/store.js';
import type { ValidatedSyncPush } from '../src/validation.js';

const fixtureDirectory = new URL(
  '../../../contracts/saker-api/v1/fixtures/',
  import.meta.url,
);
const fixtureNames = [
  'device-registration-request.json',
  'device-registration-response.json',
  'discovery-response.json',
  'error-authentication-required.json',
  'error-client-upgrade-required.json',
  'error-rate-limited.json',
  'instance-response.json',
  'pull-full-resync-required-response.json',
  'pull-water-empty-response.json',
  'pull-weight-page-1-response.json',
  'pull-weight-page-2-response.json',
  'push-mixed-results-response.json',
  'push-tombstone-conflict-response.json',
  'push-weight-water-request.json',
  'snapshot-request.json',
  'snapshot-weight-page-response.json',
] as const;
const deviceId = '0198b7f6-4d2a-7a8b-9c9d-001122334403';
const principal: AuthenticatedPrincipal = Object.freeze({
  accessToken: 'fixture-access-token',
  subject: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
});
const config: SakerApiConfig = Object.freeze({
  apiBaseUri: new URL('https://api.saker.fit/api/v1'),
  authAudience: 'authenticated',
  authIssuer: new URL('https://fixture-project.supabase.co/auth/v1'),
  canonicalOrigin: new URL('https://cloud.saker.fit'),
  host: '127.0.0.1',
  instanceId: '11111111-2222-4333-8444-555555555555',
  minimumClientVersion: 1,
  port: 3000,
  supabasePublishableKey: 'fixture-publishable-key',
  syncCanarySubjects: [principal.subject],
  trustedProxyAddresses: false,
});

void describe('checked-in Saker API v1 fixtures', () => {
  let app: FastifyInstance | undefined;

  after(async () => {
    await app?.close();
  });

  void test('all 16 fixtures are present and valid JSON', async () => {
    const actualNames = (await readdir(fixtureDirectory))
      .filter((name) => name.endsWith('.json'))
      .sort();

    assert.deepEqual(actualNames, [...fixtureNames].sort());
    for (const name of fixtureNames) {
      const parsed = await readFixture(name);
      assert.equal(isJsonValue(parsed), true, `${name} is not valid JSON data`);
    }
  });

  void test('discovery and instance fixtures exactly match generated documents', async () => {
    const discovery = await readFixture('discovery-response.json');
    const instance = await readFixture('instance-response.json');

    assert.deepEqual(discoveryDocument(config), discovery);
    assert.deepEqual(
      instanceDocument(config, new Date('2026-08-26T00:30:00.000Z')),
      instance,
    );
  });

  void test('request fixtures pass the actual Fastify route schemas and validation', async () => {
    const store = new FixtureStore();
    app = await buildApp({
      authVerifier: new FixtureAuthVerifier(),
      config,
      now: () => new Date('2026-08-26T00:30:00.000Z'),
      store,
    });
    const headers = { authorization: `Bearer ${principal.accessToken}` };
    const deviceRequest = await readFixtureObject(
      'device-registration-request.json',
    );
    const pushRequest = await readFixtureObject(
      'push-weight-water-request.json',
    );
    const snapshotRequest = await readFixtureObject('snapshot-request.json');

    const deviceResponse = await app.inject({
      headers,
      method: 'PUT',
      payload: deviceRequest,
      url: `/api/v1/devices/${deviceId}`,
    });
    const pushResponse = await app.inject({
      headers,
      method: 'POST',
      payload: pushRequest,
      url: '/api/v1/sync/push',
    });
    const snapshotResponse = await app.inject({
      headers,
      method: 'POST',
      payload: snapshotRequest,
      url: '/api/v1/sync/snapshot',
    });

    assert.equal(deviceResponse.statusCode, 200, deviceResponse.body);
    assert.equal(pushResponse.statusCode, 200, pushResponse.body);
    assert.equal(snapshotResponse.statusCode, 200, snapshotResponse.body);
    assert.equal(store.deviceRegistrations, 1);
    assert.equal(store.pushes, 1);
    assert.equal(store.snapshots, 1);
  });

  void test('every response fixture passes production validation and serialization', async () => {
    const validator = Fastify({
      ajv: { customOptions: { coerceTypes: true, removeAdditional: false } },
      logger: false,
    });
    try {
      for (const [index, fixtureCase] of responseFixtureCases.entries()) {
        const fixture = await readFixture(fixtureCase.name);
        validator.get(
          `/fixture-response/${String(index)}`,
          { schema: { response: { 200: fixtureCase.schema } } },
          (request) => {
            const validate = request.compileValidationSchema(
              fixtureCase.schema,
            );
            assert.equal(
              validate(fixture),
              true,
              `${fixtureCase.name}: ${JSON.stringify(validate.errors)}`,
            );
            return fixture;
          },
        );
      }
      await validator.ready();

      for (const [index, fixtureCase] of responseFixtureCases.entries()) {
        const expected = await readFixture(fixtureCase.name);
        const response = await validator.inject({
          method: 'GET',
          url: `/fixture-response/${String(index)}`,
        });
        assert.equal(
          response.statusCode,
          200,
          `${fixtureCase.name}: ${response.body}`,
        );
        assert.deepEqual(response.json(), expected, fixtureCase.name);
      }
    } finally {
      await validator.close();
    }
  });
});

const responseFixtureCases = [
  {
    name: 'device-registration-response.json',
    schema: responseSchemas.deviceRegistration,
  },
  { name: 'discovery-response.json', schema: responseSchemas.discovery },
  {
    name: 'error-authentication-required.json',
    schema: responseSchemas.error,
  },
  {
    name: 'error-client-upgrade-required.json',
    schema: responseSchemas.error,
  },
  { name: 'error-rate-limited.json', schema: responseSchemas.error },
  { name: 'instance-response.json', schema: responseSchemas.instance },
  {
    name: 'pull-full-resync-required-response.json',
    schema: responseSchemas.fullResyncRequired,
  },
  {
    name: 'pull-water-empty-response.json',
    schema: responseSchemas.changePage,
  },
  {
    name: 'pull-weight-page-1-response.json',
    schema: responseSchemas.changePage,
  },
  {
    name: 'pull-weight-page-2-response.json',
    schema: responseSchemas.changePage,
  },
  {
    name: 'push-mixed-results-response.json',
    schema: responseSchemas.push,
  },
  {
    name: 'push-tombstone-conflict-response.json',
    schema: responseSchemas.push,
  },
  {
    name: 'snapshot-weight-page-response.json',
    schema: responseSchemas.snapshot,
  },
] as const;

class FixtureAuthVerifier implements AuthVerifier {
  public verifyBearerToken(token: string): Promise<AuthenticatedPrincipal> {
    return token === principal.accessToken
      ? Promise.resolve(principal)
      : Promise.reject(new Error('unexpected fixture token'));
  }
}

class FixtureStore implements SyncStore {
  public deviceRegistrations = 0;
  public pushes = 0;
  public snapshots = 0;

  public isReady(): Promise<boolean> {
    return Promise.resolve(true);
  }

  public registerDevice(
    _principal: AuthenticatedPrincipal,
    registeredDeviceId: string,
    _request: DeviceRegistrationRequest,
  ): Promise<DeviceRegistrationResponse> {
    this.deviceRegistrations += 1;
    return Promise.resolve({
      device_id: registeredDeviceId,
      device_status: 'active',
      last_seen_at: '2026-08-26T00:31:00.000Z',
      minimum_client_version: 1,
      protocol_version: 1,
      registered_at: '2026-08-26T00:31:00.000Z',
      server_time: '2026-08-26T00:31:00.000Z',
    });
  }

  public push(
    _principal: AuthenticatedPrincipal,
    request: ValidatedSyncPush,
  ): Promise<SyncPushReply> {
    this.pushes += 1;
    return Promise.resolve({
      operation_results: request.envelope.commands.map((command) => ({
        error_code: 'fixture_domain_rejection',
        operation_id: command.operation_id,
        operation_status: 'rejected' as const,
      })),
      request_id: request.envelope.request_id,
      request_status: 'accepted',
      server_time: '2026-08-26T00:32:01.000Z',
    });
  }

  public pull(
    _principal: AuthenticatedPrincipal,
    request: SyncPullRequest,
  ): Promise<SyncPullReply> {
    return Promise.resolve({
      changes: [],
      domain: request.domain,
      from_cursor: request.after_cursor,
      has_more: false,
      next_cursor: request.after_cursor,
      pull_status: 'changes',
      server_time: '2026-08-26T00:36:00.000Z',
    });
  }

  public snapshot(
    _principal: AuthenticatedPrincipal,
    request: SyncSnapshotRequest,
  ): Promise<SyncSnapshotReply> {
    this.snapshots += 1;
    return Promise.resolve({
      domain: request.domain,
      has_more: false,
      records: [],
      server_time: '2026-08-26T00:36:01.000Z',
      snapshot_cursor: request.snapshot_cursor,
    });
  }
}

async function readFixture(name: string): Promise<unknown> {
  const contents = await readFile(new URL(name, fixtureDirectory), 'utf8');
  return JSON.parse(contents) as unknown;
}

async function readFixtureObject(
  name: string,
): Promise<Record<string, unknown>> {
  const value = await readFixture(name);
  if (!isJsonObject(value)) throw new Error(`${name} must contain an object.`);
  return value;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && !Array.isArray(value) && typeof value === 'object';
}

function isJsonValue(value: unknown): boolean {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return true;
  }
  if (Array.isArray(value)) return value.every(isJsonValue);
  return isJsonObject(value) && Object.values(value).every(isJsonValue);
}
