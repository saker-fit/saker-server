import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, describe, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import type { SakerApiConfig } from '../src/config.js';
import { ApiError } from '../src/errors.js';
import type {
  AuthenticatedPrincipal,
  DeviceRegistrationResponse,
  SyncCommandEnvelope,
  SyncPullReply,
  SyncPushReply,
  SyncSnapshotReply,
  WorkoutSyncRecord,
} from '../src/protocol.js';
import type { SyncStore } from '../src/store.js';
import {
  validatePushEnvelope,
  type ValidatedSyncPush,
} from '../src/validation.js';
import { assertWorkoutCanonicalRecord } from '../src/workout-sync-reply-validation.js';
import {
  workoutSyncEntityTypes,
  type WorkoutSyncEntityType,
} from '../src/workout-sync-validation.js';

const examples = JSON.parse(
  readFileSync(
    new URL('./fixtures/p7-workout-command-examples.json', import.meta.url),
    'utf8',
  ),
) as Record<WorkoutSyncEntityType, Record<string, unknown>>;
const time = '2026-09-13T23:00:00.123456Z';
const owner = '8b100000-0000-4000-8000-000000000001';
const operation = '0199a000-0000-7000-8000-000000000002';
const device = '0199a000-0000-7000-8000-000000000001';
const config: SakerApiConfig = {
  apiBaseUri: new URL('https://api.saker.fit/api/v1'),
  canonicalOrigin: new URL('https://saker.fit'),
  authAudience: 'authenticated',
  authIssuer: new URL('https://fixture.supabase.co/auth/v1'),
  host: '127.0.0.1',
  instanceId: '11111111-2222-4333-8444-555555555555',
  minimumClientVersion: 1,
  port: 3000,
  supabasePublishableKey: 'fixture-publishable',
  syncCanarySubjects: [owner],
  trustedProxyAddresses: false,
};

function canonical(type: WorkoutSyncEntityType): WorkoutSyncRecord {
  const data = structuredClone(examples[type]);
  data.created_at = time;
  if (type === 'custom_exercise') {
    Object.assign(data, {
      source: null,
      normalized_title: null,
      archived_at: null,
      performance_tags: [],
    });
  } else {
    data.legacy_id = 1;
    if (type === 'workout')
      Object.assign(data, {
        external_source: 'manual',
        external_id: null,
        external_fingerprint: null,
      });
    else Object.assign(data, { updated_at: time, is_shared: false });
    let identity = 10;
    for (const e of data.exercises as Record<string, unknown>[]) {
      e.legacy_id = identity++;
      for (const s of e.sets as Record<string, unknown>[])
        s.legacy_id = identity++;
    }
  }
  return {
    sync_id: data.id as string,
    server_version: 1,
    payload_version: 1,
    entity_type: type,
    data,
  };
}
function envelope(type: WorkoutSyncEntityType): SyncCommandEnvelope {
  return {
    request_id: operation,
    protocol_version: 1,
    client_version: 1,
    sent_at: time,
    commands: [
      {
        operation_id: operation,
        device_id: device,
        entity_type: type,
        entity_id: examples[type].id as string,
        command: 'create_' + type,
        base_version: 0,
        payload_version: 1,
        created_at: time,
        payload: structuredClone(examples[type]),
      },
    ],
  };
}
class Store implements SyncStore {
  record = canonical('workout');
  calls = 0;
  isReady(): Promise<boolean> {
    return Promise.resolve(true);
  }
  registerDevice(): Promise<DeviceRegistrationResponse> {
    throw new Error('Unexpected registration');
  }
  push(
    principal: AuthenticatedPrincipal,
    request: ValidatedSyncPush,
  ): Promise<SyncPushReply> {
    assert.equal(principal.subject, owner);
    this.calls++;
    return Promise.resolve({
      request_id: request.envelope.request_id,
      request_status: 'accepted',
      server_time: time,
      operation_results: [
        {
          operation_id: operation,
          operation_status: 'applied',
          server_version: 1,
          server_record: this.record,
        },
      ],
    });
  }
  pull(): Promise<SyncPullReply> {
    this.calls++;
    return Promise.reject(new Error('Unexpected pull'));
  }
  snapshot(): Promise<SyncSnapshotReply> {
    this.calls++;
    return Promise.reject(new Error('Unexpected snapshot'));
  }
}

function admissionStatus(request: SyncCommandEnvelope): number | undefined {
  try {
    validatePushEnvelope(request, config, new Date(time));
    return undefined;
  } catch (error) {
    assert.ok(error instanceof ApiError);
    return error.statusCode;
  }
}

void describe('Workout API admission and canonical records', () => {
  let app: FastifyInstance;
  const store = new Store();
  const headers = { authorization: 'Bearer fixture' };
  after(async () => {
    await app.close();
  });
  void test('constructs the same bounded authenticated API used by the pilot', async () => {
    app = await buildApp({
      config,
      store,
      now: () => new Date(time),
      authVerifier: {
        verifyBearerToken: () =>
          Promise.resolve({ subject: owner, accessToken: 'fixture' }),
      },
    });
  });
  void test('accepts the exact canonical records captured from PostgreSQL for the shared Dart fixtures', () => {
    const records = JSON.parse(
      readFileSync(
        new URL(
          '../../../contracts/saker-api/v1/workout-fixtures/canonical-records.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as Record<WorkoutSyncEntityType, WorkoutSyncRecord>;
    for (const type of workoutSyncEntityTypes) {
      const record = records[type];
      assertWorkoutCanonicalRecord(type, record.sync_id, record);
    }
  });
  // The surviving private sync implementation (workout-sync.ts, routine-sync.ts,
  // custom-exercise-sync.ts) owns /api/v1/sync. Outside the attested private
  // runtime a canary subject cannot reach storage with these aggregates, and
  // the canonical singular `workout` domain is not a sync domain.
  for (const type of workoutSyncEntityTypes) {
    void test(
      type + ' commands stay confined to the private runtime before storage',
      async () => {
        const before = store.calls;
        const response = await app.inject({
          method: 'POST',
          url: '/api/v1/sync/push',
          headers,
          payload: envelope(type),
        });
        assert.equal(response.statusCode, 503, response.body);
        assert.equal(
          response.json<{ error: { code: string } }>().error.code,
          type + '_sync_unavailable',
        );
        const pull = await app.inject({
          method: 'GET',
          headers,
          url:
            '/api/v1/sync/pull?device_id=' +
            device +
            '&domain=workout&protocol_version=1&client_version=1&after_cursor=0&limit=200',
        });
        assert.equal(pull.statusCode, 400, pull.body);
        const snapshot = await app.inject({
          method: 'POST',
          headers,
          url: '/api/v1/sync/snapshot',
          payload: {
            device_id: device,
            domain: 'workout',
            protocol_version: 1,
            client_version: 1,
            snapshot_cursor: 1,
            resync_token: 'rs1_fixture',
            limit: 200,
          },
        });
        assert.equal(snapshot.statusCode, 400, snapshot.body);
        assert.equal(store.calls, before);
      },
    );
  }
  void test('rejects the database-normalized payload limit before store admission', () => {
    const request = envelope('workout');
    assert.equal(admissionStatus(request), undefined);
    const command = request.commands[0];
    assert.ok(command);
    const payload = command.payload as Record<string, unknown>;
    payload.notes = '';
    payload.notes = 'x'.repeat(
      65536 - Buffer.byteLength(JSON.stringify(payload), 'utf8'),
    );
    assert.equal(Buffer.byteLength(JSON.stringify(payload), 'utf8'), 65536);
    assert.equal(admissionStatus(request), 413);
  });
  void test('rejects hidden owner fields and mismatched custom references before store admission', () => {
    const request = envelope('workout');
    const command = request.commands[0];
    assert.ok(command);
    const data = command.payload as Record<string, unknown>;
    data.hr_source_metadata = { user_id: owner };
    assert.equal(admissionStatus(request), 400);
    delete data.hr_source_metadata;
    const e = (data.exercises as Record<string, unknown>[])[0];
    assert.ok(e);
    e.exercise_id = null;
    e.user_exercise_id = owner;
    e.local_custom_exercise_id = operation;
    assert.equal(admissionStatus(request), 400);
  });
  void test('rejects unknown canonical fields, lossy legacy IDs, invalid dates and different entity types', () => {
    for (const mutate of [
      (r: WorkoutSyncRecord) => {
        (r.data as Record<string, unknown>).user_id = owner;
      },
      (r: WorkoutSyncRecord) => {
        (r.data as Record<string, unknown>).legacy_id =
          Number.MAX_SAFE_INTEGER + 1;
      },
      (r: WorkoutSyncRecord) => {
        (r.data as Record<string, unknown>).created_at = '2026-02-30T00:00:00Z';
      },
      (r: WorkoutSyncRecord) => {
        (r.data as Record<string, unknown>).id = owner;
      },
    ]) {
      const r = canonical('workout');
      mutate(r);
      assert.throws(
        () => assertWorkoutCanonicalRecord('workout', r.sync_id, r),
        RangeError,
      );
    }
    assert.throws(
      () =>
        assertWorkoutCanonicalRecord(
          'routine',
          examples.routine.id as string,
          canonical('workout'),
        ),
      RangeError,
    );
  });
});
