import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import Fastify from 'fastify';

import type { PostgrestRpc } from '../src/postgrest-rpc.js';
import type {
  AuthenticatedPrincipal,
  SyncCommandEnvelope,
  SyncPullRequest,
  SyncSnapshotRequest,
} from '../src/protocol.js';
import { responseSchemas } from '../src/schemas.js';
import { SupabaseSyncStore } from '../src/supabase-sync-store.js';
import type { ValidatedSyncPush } from '../src/validation.js';

const principal: AuthenticatedPrincipal = {
  accessToken: 'caller-token',
  subject: '11111111-1111-4111-8111-111111111111',
};
const deviceId = '22222222-2222-4222-8222-222222222222';

void describe('SupabaseSyncStore', () => {
  void test('maps the four public RPCs to their exact caller-scoped PostgREST bodies', async () => {
    const rpc = new RecordingRpc();
    const store = new SupabaseSyncStore({ rpc });

    await store.registerDevice(principal, deviceId, {
      app_build: 42,
      app_version: '1.2.3',
      client_version: 7,
      platform: 'android',
      protocol_version: 1,
    });

    const envelope: SyncCommandEnvelope = {
      client_version: 7,
      commands: [],
      protocol_version: 1,
      request_id: '33333333-3333-4333-8333-333333333333',
      sent_at: '2026-08-26T00:00:00Z',
    };
    const validatedPush: ValidatedSyncPush = {
      commandAgeByOperationId: Object.freeze({
        '44444444-4444-4444-8444-444444444444': 'within_retention',
      }),
      envelope,
    };
    await store.push(principal, validatedPush);

    const pull: SyncPullRequest = {
      after_cursor: 9,
      client_version: 7,
      device_id: deviceId,
      domain: 'weight',
      limit: 200,
      protocol_version: 1,
    };
    await store.pull(principal, pull);

    const snapshot: SyncSnapshotRequest = {
      client_version: 7,
      device_id: deviceId,
      domain: 'water',
      limit: 100,
      page_token: 'opaque-page',
      protocol_version: 1,
      resync_token: 'opaque-resync',
      snapshot_cursor: 17,
    };
    await store.snapshot(principal, snapshot);

    assert.deepEqual(rpc.authenticatedCalls, [
      {
        accessToken: 'caller-token',
        body: {
          p_app_build: 42,
          p_app_version: '1.2.3',
          p_client_version: 7,
          p_device_id: deviceId,
          p_platform: 'android',
          p_protocol_version: 1,
        },
        rpcName: 'saker_sync_register_device',
      },
      {
        accessToken: 'caller-token',
        body: { p_request: envelope },
        rpcName: 'saker_sync_push',
      },
      {
        accessToken: 'caller-token',
        body: {
          p_after_cursor: 9,
          p_client_version: 7,
          p_device_id: deviceId,
          p_domain: 'weight',
          p_limit: 200,
          p_protocol_version: 1,
        },
        rpcName: 'saker_sync_pull',
      },
      {
        accessToken: 'caller-token',
        body: { p_request: snapshot },
        rpcName: 'saker_sync_snapshot',
      },
    ]);
    const serializedCalls = JSON.stringify(rpc.authenticatedCalls);
    assert.equal(serializedCalls.includes(principal.subject), false);
    assert.equal(serializedCalls.includes('commandAgeByOperationId'), false);
    assert.equal(serializedCalls.includes('within_retention'), false);
  });

  void test('serves only the self-host projection of a shared-stream record', async () => {
    const owner = principal.subject;
    const wire = {
      legacy_id: owner,
      references: {},
      server_version: 1,
      snapshot: {
        created_at: '2026-10-31T12:00:00.123456+00:00',
        follow_builder_plan: false,
        sync_id: owner,
        user_id: owner,
      },
      sync_id: owner,
    };
    const stored = {
      ...wire,
      data: { follow_builder_plan: false, id: owner },
      entity_type: 'nutrition_preferences',
      payload_version: 1,
    };
    const entry = {
      change_type: 'upsert',
      changed_at: '2026-10-31T12:00:00.000Z',
      entity_id: owner,
      entity_type: 'nutrition_preferences',
      version: 1,
    };
    const snapshotRequest: SyncSnapshotRequest = {
      client_version: 3,
      device_id: deviceId,
      domain: 'nutrition',
      limit: 100,
      protocol_version: 1,
      resync_token: 'opaque-resync',
      snapshot_cursor: 1,
    };
    const snapshotReply = (record: unknown): Record<string, unknown> => ({
      domain: 'nutrition',
      has_more: false,
      records: [{ ...entry, record }],
      server_time: '2026-10-31T12:00:00.000Z',
      snapshot_cursor: 1,
    });

    const rpc = new RecordingRpc();
    const store = new SupabaseSyncStore({ rpc });
    rpc.authenticatedImplementation = () =>
      Promise.resolve(snapshotReply(stored));
    const served = await store.snapshot(principal, snapshotRequest);
    assert.deepEqual(served, snapshotReply(wire));

    rpc.authenticatedImplementation = () =>
      Promise.resolve({
        changes: [{ ...entry, cursor: 2, record: stored }],
        domain: 'nutrition',
        from_cursor: 1,
        has_more: false,
        next_cursor: 2,
        pull_status: 'changes',
        server_time: '2026-10-31T12:00:00.000Z',
      });
    const pulled = await store.pull(principal, {
      after_cursor: 1,
      client_version: 3,
      device_id: deviceId,
      domain: 'nutrition',
      limit: 100,
      protocol_version: 1,
    });
    assert.deepEqual(
      (pulled as unknown as { changes: { record: unknown }[] }).changes[0]
        ?.record,
      wire,
    );

    rpc.authenticatedImplementation = () =>
      Promise.resolve({
        operation_results: [
          {
            operation_effects: [{ ...entry, record: stored }],
            operation_id: '44444444-4444-4444-8444-444444444444',
            operation_status: 'applied',
            server_record: stored,
            server_version: 1,
          },
          {
            conflict: { code: 'version_conflict', server_record: stored },
            operation_id: '55555555-5555-4555-8555-555555555555',
            operation_status: 'conflict',
          },
        ],
        request_id: '33333333-3333-4333-8333-333333333333',
        request_status: 'accepted',
        server_time: '2026-10-31T12:00:00.000Z',
      });
    const pushed = (await store.push(principal, {
      commandAgeByOperationId: Object.freeze({}),
      envelope: {
        client_version: 3,
        commands: [],
        protocol_version: 1,
        request_id: '33333333-3333-4333-8333-333333333333',
        sent_at: '2026-10-31T12:00:00.000Z',
      },
    })) as unknown as {
      operation_results: [
        {
          operation_effects: { record: unknown }[];
          server_record: unknown;
        },
        { conflict: { server_record: unknown } },
      ];
    };
    assert.deepEqual(pushed.operation_results[0].server_record, wire);
    assert.deepEqual(
      pushed.operation_results[0].operation_effects[0]?.record,
      wire,
    );
    assert.deepEqual(pushed.operation_results[1].conflict.server_record, wire);

    // The API's own reply gate refuses the stored record and admits the served
    // one, with the app's exact validator options.
    const gate = Fastify({
      ajv: { customOptions: { coerceTypes: true, removeAdditional: false } },
    });
    let verdicts: boolean[] = [];
    gate.post(
      '/gate',
      {
        schema: { body: { type: 'object' } },
      },
      (request, reply) => {
        verdicts = [snapshotReply(stored), served].map((value) =>
          request.validateInput(
            value,
            responseSchemas.snapshot as Record<string, unknown>,
          ),
        );
        void reply.send({});
      },
    );
    await gate.inject({ method: 'POST', payload: {}, url: '/gate' });
    await gate.close();
    assert.deepEqual(verdicts, [false, true]);
  });

  void test('leaves records without a released projection untouched', async () => {
    const rpc = new RecordingRpc();
    const store = new SupabaseSyncStore({ rpc });
    const weight = {
      domain: 'weight',
      has_more: false,
      records: [
        {
          record: { logged_at: '2026-10-31T12:00:00.000Z', weight_kg: 80 },
        },
      ],
      server_time: '2026-10-31T12:00:00.000Z',
      snapshot_cursor: 1,
    };
    rpc.authenticatedImplementation = () => Promise.resolve(weight);
    assert.deepEqual(
      await store.snapshot(principal, {
        client_version: 3,
        device_id: deviceId,
        domain: 'weight',
        limit: 100,
        protocol_version: 1,
        resync_token: 'opaque-resync',
        snapshot_cursor: 1,
      }),
      weight,
    );
    // A malformed store reply still reaches the API's reply gate unchanged.
    rpc.authenticatedImplementation = () => Promise.resolve('not-an-object');
    assert.equal(
      await store.snapshot(principal, {
        client_version: 3,
        device_id: deviceId,
        domain: 'weight',
        limit: 100,
        protocol_version: 1,
        resync_token: 'opaque-resync',
        snapshot_cursor: 1,
      }),
      'not-an-object',
    );
  });

  void test('uses an exact contract-version scalar, a TTL, and one single-flight readiness probe', async () => {
    let now = 1_000;
    let resolveProbe: ((value: unknown) => void) | undefined;
    const rpc = new RecordingRpc();
    rpc.anonymousImplementation = () =>
      new Promise<unknown>((resolve) => {
        resolveProbe = resolve;
      });
    const store = new SupabaseSyncStore({
      nowMilliseconds: () => now,
      readinessCacheMilliseconds: 5_000,
      rpc,
    });

    const first = store.isReady();
    const second = store.isReady();
    assert.strictEqual(first, second);
    assert.equal(rpc.anonymousCalls.length, 1);
    assert.deepEqual(rpc.anonymousCalls[0], {
      body: {},
      rpcName: 'saker_sync_contract_version',
    });
    resolveProbe?.(4);
    assert.equal(await first, true);
    assert.equal(await second, true);

    now = 5_999;
    assert.equal(await store.isReady(), true);
    assert.equal(rpc.anonymousCalls.length, 1);

    now = 6_000;
    rpc.anonymousImplementation = () => Promise.resolve(4);
    assert.equal(await store.isReady(), true);
    assert.equal(rpc.anonymousCalls.length, 2);
  });

  void test('does not cache readiness failures or wrong contract versions and recovers', async () => {
    const values: unknown[] = [new Error('temporary outage'), '4', 4.1, 3, 4];
    const rpc = new RecordingRpc();
    rpc.anonymousImplementation = () => {
      const value = values.shift();
      return value instanceof Error
        ? Promise.reject(value)
        : Promise.resolve(value);
    };
    const store = new SupabaseSyncStore({
      readinessCacheMilliseconds: 0,
      rpc,
    });

    await assert.rejects(store.isReady(), /temporary outage/);
    assert.equal(await store.isReady(), false);
    assert.equal(await store.isReady(), false);
    assert.equal(await store.isReady(), false);
    assert.equal(await store.isReady(), true);
    assert.equal(rpc.anonymousCalls.length, 5);
  });

  void test('supports a configurable readiness RPC and exact contract version', async () => {
    const rpc = new RecordingRpc();
    rpc.anonymousImplementation = () => Promise.resolve(7);
    const store = new SupabaseSyncStore({
      contractRpcName: 'custom_contract_version',
      expectedContractVersion: 7,
      rpc,
    });

    assert.equal(await store.isReady(), true);
    assert.deepEqual(rpc.anonymousCalls, [
      { body: {}, rpcName: 'custom_contract_version' },
    ]);
  });
});

interface RecordedRpcCall {
  readonly rpcName: string;
  readonly body: Readonly<Record<string, unknown>>;
}

interface RecordedAuthenticatedRpcCall extends RecordedRpcCall {
  readonly accessToken: string;
}

class RecordingRpc implements PostgrestRpc {
  public readonly authenticatedCalls: RecordedAuthenticatedRpcCall[] = [];
  public readonly anonymousCalls: RecordedRpcCall[] = [];
  public anonymousImplementation: () => Promise<unknown> = () =>
    Promise.resolve(1);
  public authenticatedImplementation: () => Promise<unknown> = () =>
    Promise.resolve({});

  public callAuthenticated<T>(
    rpcName: string,
    accessToken: string,
    body: Readonly<Record<string, unknown>>,
  ): Promise<T> {
    this.authenticatedCalls.push({ accessToken, body, rpcName });
    return this.authenticatedImplementation() as Promise<T>;
  }

  public callAnonymous<T>(
    rpcName: string,
    body: Readonly<Record<string, unknown>>,
  ): Promise<T> {
    this.anonymousCalls.push({ body, rpcName });
    return this.anonymousImplementation() as Promise<T>;
  }
}
