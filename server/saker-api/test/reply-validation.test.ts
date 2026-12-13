import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { SakerApiConfig } from '../src/config.js';
import type {
  DeviceRegistrationResponse,
  SyncAcceptedPushReply,
  SyncAppliedOperationReply,
  SyncChangePageReply,
  SyncCommand,
  SyncCommandEnvelope,
  SyncFullResyncRequiredReply,
  SyncPullRequest,
  SyncSnapshotReply,
  SyncSnapshotRecordReply,
  SyncSnapshotRequest,
  SyncUpsertChangeReply,
  WeightSyncRecord,
} from '../src/protocol.js';
import {
  assertDeviceRegistrationReply,
  assertSyncPullReply,
  assertSyncPushReply,
  assertSyncSnapshotReply,
} from '../src/reply-validation.js';
import { validatePushEnvelope } from '../src/validation.js';

const deviceId = '0198b7f6-4d2a-7a8b-8c9d-001122334455';
const requestId = '0198b7f6-4d2a-7a8b-8c9d-001122334401';
const operationId = '0198b7f6-4d2a-7a8b-8c9d-001122334402';
const entityId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const otherEntityId = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
const serverTime = '2026-08-26T00:00:00.000Z';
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
  syncCanarySubjects: [],
  trustedProxyAddresses: false,
});

void describe('Saker API reply semantic validation', () => {
  void test('accepts a matching device registration and rejects identity, protocol, or timestamp drift', () => {
    const reply = deviceReply();
    assert.doesNotThrow(() =>
      assertDeviceRegistrationReply(deviceId, 1, reply),
    );

    expectInvalid(() =>
      assertDeviceRegistrationReply(deviceId, 1, {
        ...reply,
        device_id: otherEntityId,
      }),
    );
    expectInvalid(() =>
      assertDeviceRegistrationReply(deviceId, 1, {
        ...reply,
        protocol_version: 2,
      }),
    );
    for (const field of [
      'registered_at',
      'last_seen_at',
      'server_time',
    ] as const) {
      expectInvalid(() =>
        assertDeviceRegistrationReply(deviceId, 1, {
          ...reply,
          [field]: 'not-a-timestampZ',
        }),
      );
    }
    expectInvalid(() =>
      assertDeviceRegistrationReply(deviceId, 1, {
        ...reply,
        registered_at: '2026-08-26T00:00:01.000Z',
      }),
    );
    expectInvalid(() =>
      assertDeviceRegistrationReply(deviceId, 1, {
        ...reply,
        last_seen_at: '2026-08-26T00:00:01.000Z',
      }),
    );
  });

  void test('accepts applied, deleted, conflicted, and rejected push operation outcomes', () => {
    const createRequest = validatedPush(weightCreate());
    const deleteRequest = validatedPush(weightDelete());

    assert.doesNotThrow(() =>
      assertSyncPushReply(createRequest, appliedPush(weightRecord())),
    );
    assert.doesNotThrow(() =>
      assertSyncPushReply(deleteRequest, {
        ...acceptedPushBase(),
        operation_results: [
          {
            operation_id: operationId,
            operation_status: 'applied',
            server_record: {},
            server_version: 2,
          },
        ],
      }),
    );
    assert.doesNotThrow(() =>
      assertSyncPushReply(createRequest, {
        ...acceptedPushBase(),
        operation_results: [
          {
            conflict: {
              base_version: 0,
              code: 'stale_base_version',
              entity_id: entityId,
              entity_type: 'weight_entry',
              server_changed_at: serverTime,
              server_change_type: 'upsert',
              server_record: weightRecord(2),
              server_version: 2,
            },
            operation_id: operationId,
            operation_status: 'conflict',
          },
        ],
      }),
    );
    assert.doesNotThrow(() =>
      assertSyncPushReply(createRequest, {
        ...acceptedPushBase(),
        operation_results: [
          {
            error_code: 'invalid_weight',
            operation_id: operationId,
            operation_status: 'rejected',
          },
        ],
      }),
    );
  });

  void test('rejects push timestamp, order, identity, and version inconsistencies', () => {
    const request = validatedPush(weightCreate());
    const valid = appliedPush(weightRecord());
    const result = appliedOperation(weightRecord());

    expectInvalid(() =>
      assertSyncPushReply(request, { ...valid, request_id: otherEntityId }),
    );
    expectInvalid(() =>
      assertSyncPushReply(request, {
        ...valid,
        server_time: 'not-a-timestampZ',
      }),
    );
    expectInvalid(() =>
      assertSyncPushReply(request, { ...valid, operation_results: [] }),
    );
    expectInvalid(() =>
      assertSyncPushReply(request, {
        ...valid,
        operation_results: [
          {
            ...result,
            operation_id: '0198b7f6-4d2a-7a8b-8c9d-001122334499',
          },
        ],
      }),
    );
    expectInvalid(() =>
      assertSyncPushReply(request, {
        ...valid,
        operation_results: [{ ...result, server_version: 0 }],
      }),
    );
  });

  void test('rejects push canonical-record and conflict semantic drift', () => {
    const request = validatedPush(weightCreate());

    for (const record of [
      { ...weightRecord(), sync_id: otherEntityId },
      { ...weightRecord(), server_version: 2 },
      { ...weightRecord(), logged_at: 'not-a-timestampZ' },
      {
        ...weightRecord(),
        amount_ml: 250,
      },
    ]) {
      expectInvalid(() => assertSyncPushReply(request, appliedPush(record)));
    }

    const conflict = conflictPush();
    const conflictResult = conflict.operation_results[0];
    if (conflictResult === undefined) throw new Error('Invalid test fixture.');
    expectInvalid(() =>
      assertSyncPushReply(request, {
        ...conflict,
        operation_results: [
          {
            ...conflictResult,
            conflict: {
              ...conflictResult.conflict,
              entity_id: otherEntityId,
            },
          },
        ],
      }),
    );
    expectInvalid(() =>
      assertSyncPushReply(request, conflictPush({ base_version: 1 })),
    );
    expectInvalid(() =>
      assertSyncPushReply(request, conflictPush({ server_version: 0 })),
    );
    expectInvalid(() =>
      assertSyncPushReply(request, {
        ...conflict,
        operation_results: [
          {
            ...conflictResult,
            conflict: {
              ...conflictResult.conflict,
              server_changed_at: 'not-a-timestampZ',
            },
          },
        ],
      }),
    );
  });

  void test('accepts valid change pages and full-resync replies', () => {
    const request = pullRequest();
    assert.doesNotThrow(() => assertSyncPullReply(request, changePage()));
    assert.doesNotThrow(() =>
      assertSyncPullReply(request, {
        changes: [],
        domain: 'weight',
        from_cursor: 10,
        has_more: false,
        next_cursor: 10,
        pull_status: 'changes',
        server_time: serverTime,
      }),
    );
    assert.doesNotThrow(() => assertSyncPullReply(request, fullResync()));
  });

  void test('rejects pull timestamp, cursor, ordering, and domain failures', () => {
    const request = pullRequest();
    const valid = changePage();
    const first = weightChange();
    const second = {
      ...first,
      cursor: 12,
      entity_id: otherEntityId,
      record: { ...weightRecord(), sync_id: otherEntityId },
    };

    const invalidReplies: readonly SyncChangePageReply[] = [
      { ...valid, domain: 'water' },
      { ...valid, server_time: 'not-a-timestampZ' },
      { ...valid, from_cursor: 9 },
      { ...valid, changes: [], next_cursor: 9 },
      { ...valid, changes: [], has_more: true, next_cursor: 10 },
      { ...valid, changes: [{ ...first, cursor: 10 }] },
      { ...valid, changes: [{ ...first, cursor: 12 }], next_cursor: 11 },
      { ...valid, changes: [second, first], next_cursor: 12 },
      {
        ...valid,
        changes: [
          {
            ...first,
            entity_type: 'water_entry',
            record: {
              amount_ml: 250,
              logged_at: serverTime,
              server_version: 1,
              sync_id: entityId,
            },
          },
        ],
      },
      { ...valid, changes: [{ ...first, changed_at: 'invalidZ' }] },
      { ...valid, changes: [{ ...first, version: 0 }] },
      {
        ...valid,
        changes: [
          { ...first, record: { ...weightRecord(), sync_id: otherEntityId } },
        ],
      },
      {
        ...valid,
        changes: [
          { ...first, record: { ...weightRecord(), server_version: 2 } },
        ],
      },
    ];

    invalidReplies.forEach((reply) =>
      expectInvalid(() => assertSyncPullReply(request, reply)),
    );
  });

  void test('rejects pull and snapshot pages that exceed the requested limit', () => {
    const pull = { ...pullRequest(), limit: 1 };
    const firstChange = weightChange();
    const secondChange: SyncUpsertChangeReply = {
      ...firstChange,
      cursor: 12,
      entity_id: otherEntityId,
      record: { ...weightRecord(), sync_id: otherEntityId },
    };
    expectInvalid(() =>
      assertSyncPullReply(pull, {
        ...changePage(),
        changes: [firstChange, secondChange],
        next_cursor: 12,
      }),
    );

    const snapshot = { ...snapshotRequest(), limit: 1 };
    const firstRecord = weightSnapshotRecord();
    const secondRecord: SyncSnapshotRecordReply = {
      ...firstRecord,
      entity_id: otherEntityId,
      record: { ...weightRecord(), sync_id: otherEntityId },
    };
    expectInvalid(() =>
      assertSyncSnapshotReply(snapshot, {
        ...snapshotReply(),
        records: [firstRecord, secondRecord],
      }),
    );
  });

  void test('rejects invalid resync tokens, cursor regression, and invalid expiry', () => {
    const request = pullRequest();
    for (const token of ['has space', 'line\nbreak', '\u0001control', '']) {
      expectInvalid(() =>
        assertSyncPullReply(request, fullResync({ resync_token: token })),
      );
    }
    expectInvalid(() =>
      assertSyncPullReply(request, fullResync({ snapshot_cursor: 9 })),
    );
    expectInvalid(() =>
      assertSyncPullReply(
        request,
        fullResync({ expires_at: 'not-a-timestampZ' }),
      ),
    );
    expectInvalid(() =>
      assertSyncPullReply(request, fullResync({ expires_at: serverTime })),
    );
    assert.doesNotThrow(() =>
      assertSyncPullReply(
        request,
        fullResync({ expires_at: '2026-08-26T00:15:00.000Z' }),
      ),
    );
    expectInvalid(() =>
      assertSyncPullReply(
        request,
        fullResync({ expires_at: '2026-08-26T00:15:00.001Z' }),
      ),
    );
  });

  void test('accepts terminal and paged snapshots', () => {
    const request = snapshotRequest();
    assert.doesNotThrow(() =>
      assertSyncSnapshotReply(request, snapshotReply()),
    );
    assert.doesNotThrow(() =>
      assertSyncSnapshotReply(request, {
        ...snapshotReply(),
        has_more: true,
        next_page_token: 'x',
      }),
    );
  });

  void test('rejects an echoed snapshot continuation token', () => {
    const request = { ...snapshotRequest(), page_token: 'same-page-token' };
    expectInvalid(() =>
      assertSyncSnapshotReply(request, {
        ...snapshotReply(),
        has_more: true,
        next_page_token: request.page_token,
      }),
    );
  });

  void test('rejects snapshot timestamp, cursor, uniqueness, identity, version, and domain failures', () => {
    const request = snapshotRequest();
    const valid = snapshotReply();
    const record = weightSnapshotRecord();
    const invalidReplies: readonly SyncSnapshotReply[] = [
      { ...valid, domain: 'water' },
      { ...valid, snapshot_cursor: 21 },
      { ...valid, server_time: 'not-a-timestampZ' },
      { ...valid, records: [{ ...record, changed_at: 'not-a-timestampZ' }] },
      { ...valid, records: [{ ...record, version: 0 }] },
      {
        ...valid,
        records: [
          {
            ...record,
            entity_type: 'water_entry',
            record: {
              amount_ml: 250,
              logged_at: serverTime,
              server_version: 1,
              sync_id: entityId,
            },
          },
        ],
      },
      { ...valid, records: [record, record] },
      {
        ...valid,
        records: [
          { ...record, record: { ...weightRecord(), sync_id: otherEntityId } },
        ],
      },
      {
        ...valid,
        records: [
          { ...record, record: { ...weightRecord(), server_version: 2 } },
        ],
      },
    ];

    invalidReplies.forEach((reply) =>
      expectInvalid(() => assertSyncSnapshotReply(request, reply)),
    );
    for (const token of ['has space', 'line\nbreak', '\u007f']) {
      expectInvalid(() =>
        assertSyncSnapshotReply(request, {
          ...valid,
          has_more: true,
          next_page_token: token,
        }),
      );
    }
  });
});

function deviceReply(): DeviceRegistrationResponse {
  return {
    device_id: deviceId,
    device_status: 'active',
    last_seen_at: serverTime,
    minimum_client_version: 1,
    protocol_version: 1,
    registered_at: serverTime,
    server_time: serverTime,
  };
}

function weightCreate(): SyncCommand {
  return {
    base_version: 0,
    command: 'create_weight_entry',
    created_at: serverTime,
    device_id: deviceId,
    entity_id: entityId,
    entity_type: 'weight_entry',
    operation_id: operationId,
    payload: {
      log_source: 'manual',
      logged_at: serverTime,
      weight_kg: 80.5,
    },
    payload_version: 1,
  };
}

function weightDelete(): SyncCommand {
  return {
    ...weightCreate(),
    base_version: 1,
    command: 'delete_weight_entry',
    payload: { deleted_at: serverTime },
  };
}

function envelope(command: SyncCommand): SyncCommandEnvelope {
  return {
    client_version: 1,
    commands: [command],
    protocol_version: 1,
    request_id: requestId,
    sent_at: serverTime,
  };
}

function validatedPush(command: SyncCommand) {
  return validatePushEnvelope(
    envelope(command),
    config,
    new Date('2026-08-26T00:01:00.000Z'),
  );
}

function acceptedPushBase() {
  return {
    request_id: requestId,
    request_status: 'accepted' as const,
    server_time: serverTime,
  };
}

function appliedPush(record: WeightSyncRecord): SyncAcceptedPushReply {
  return {
    ...acceptedPushBase(),
    operation_results: [appliedOperation(record)],
  };
}

function appliedOperation(record: WeightSyncRecord): SyncAppliedOperationReply {
  return {
    operation_id: operationId,
    operation_status: 'applied',
    server_record: record,
    server_version: 1,
  };
}

function conflictPush(
  overrides: Readonly<
    Partial<{
      base_version: number;
      server_version: number;
    }>
  > = {},
) {
  const serverVersion = overrides.server_version ?? 2;
  return {
    ...acceptedPushBase(),
    operation_results: [
      {
        conflict: {
          base_version: overrides.base_version ?? 0,
          code: 'stale_base_version',
          entity_id: entityId,
          entity_type: 'weight_entry' as const,
          server_changed_at: serverTime,
          server_change_type: 'upsert' as const,
          server_record: weightRecord(serverVersion),
          server_version: serverVersion,
        },
        operation_id: operationId,
        operation_status: 'conflict' as const,
      },
    ],
  };
}

function weightRecord(version = 1): WeightSyncRecord {
  return {
    log_source: 'manual',
    logged_at: serverTime,
    server_version: version,
    sync_id: entityId,
    weight_kg: 80.5,
  };
}

function pullRequest(): SyncPullRequest {
  return {
    after_cursor: 10,
    client_version: 1,
    device_id: deviceId,
    domain: 'weight',
    limit: 200,
    protocol_version: 1,
  };
}

function changePage(): SyncChangePageReply {
  return {
    changes: [weightChange()],
    domain: 'weight',
    from_cursor: 10,
    has_more: false,
    next_cursor: 11,
    pull_status: 'changes',
    server_time: serverTime,
  };
}

function weightChange(): SyncUpsertChangeReply {
  return {
    change_type: 'upsert',
    changed_at: serverTime,
    cursor: 11,
    entity_id: entityId,
    entity_type: 'weight_entry',
    record: weightRecord(),
    version: 1,
  };
}

function fullResync(
  overrides: Partial<SyncFullResyncRequiredReply> = {},
): SyncFullResyncRequiredReply {
  return {
    domain: 'weight',
    expires_at: '2026-08-26T00:15:00.000Z',
    pull_status: 'full_resync_required',
    reason_code: 'cursor_expired',
    resync_token: 'x',
    server_time: serverTime,
    snapshot_cursor: 20,
    ...overrides,
  };
}

function snapshotRequest(): SyncSnapshotRequest {
  return {
    client_version: 1,
    device_id: deviceId,
    domain: 'weight',
    limit: 200,
    protocol_version: 1,
    resync_token: 'x',
    snapshot_cursor: 20,
  };
}

function snapshotReply(): SyncSnapshotReply {
  return {
    domain: 'weight',
    has_more: false,
    records: [weightSnapshotRecord()],
    server_time: serverTime,
    snapshot_cursor: 20,
  };
}

function weightSnapshotRecord(): SyncSnapshotRecordReply {
  return {
    change_type: 'upsert',
    changed_at: serverTime,
    entity_id: entityId,
    entity_type: 'weight_entry',
    record: weightRecord(),
    version: 1,
  };
}

function expectInvalid(callback: () => void): void {
  assert.throws(callback, RangeError);
}
