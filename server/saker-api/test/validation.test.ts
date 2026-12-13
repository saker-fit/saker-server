import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { SakerApiConfig } from '../src/config.js';
import { ApiError } from '../src/errors.js';
import type { SyncCommand, SyncCommandEnvelope } from '../src/protocol.js';
import {
  classifyCommandAge,
  isOffsetTimestamp,
  validatePushEnvelope,
} from '../src/validation.js';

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

const deviceId = '0198b7f6-4d2a-7a8b-8c9d-001122334455';
const entityId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const operationId = '0198b7f6-4d2a-7a8b-8c9d-001122334401';

void describe('Saker API v1 push structural validation', () => {
  void test('parses actual offset timestamps instead of accepting suffixes', () => {
    assert.equal(isOffsetTimestamp('2026-08-26T01:02:03.456-07:00'), true);
    assert.equal(isOffsetTimestamp('2024-02-29T23:59:59Z'), true);
    assert.equal(isOffsetTimestamp('not-a-dateZ'), false);
    assert.equal(isOffsetTimestamp('2026-02-29T00:00:00Z'), false);
    assert.equal(isOffsetTimestamp('2026-04-31T00:00:00+00:00'), false);
    assert.equal(isOffsetTimestamp('2026-08-26T24:00:00Z'), false);
    assert.equal(isOffsetTimestamp('2026-08-26T00:00:00'), false);
  });

  void test('rejects malformed envelope and command timestamps', () => {
    expectInvalidBatch({ ...envelope(weightCreate()), sent_at: 'garbageZ' });
    expectInvalidBatch(
      envelope({ ...weightCreate(), created_at: '2026-02-30T00:00:00Z' }),
    );
  });

  void test('requires payload version 1', () => {
    expectInvalidBatch(envelope({ ...weightCreate(), payload_version: 2 }));
  });

  void test('requires each entity type to use its registered commands', () => {
    expectInvalidBatch(
      envelope({ ...weightCreate(), command: 'create_water_entry' }),
    );
    expectInvalidBatch(
      envelope({ ...waterCreate(), entity_type: 'weight_entry' }),
    );
  });

  void test('rejects unknown, missing, and structurally invalid payload fields', () => {
    expectInvalidBatch(
      envelope({
        ...weightCreate(),
        payload: { ...weightCreate().payload, note: 'not in v1' },
      }),
    );
    expectInvalidBatch(
      envelope({
        ...weightCreate(),
        payload: { logged_at: '2026-08-26T00:00:00Z', weight_kg: 80 },
      }),
    );
    expectInvalidBatch(
      envelope({
        ...waterCreate(),
        payload: { amount_ml: '500', logged_at: '2026-08-26T00:00:00Z' },
      }),
    );
    expectInvalidBatch(
      envelope({
        ...weightCreate(),
        payload: {
          log_source: 'manual',
          logged_at: 'yesterdayZ',
          weight_kg: 80,
        },
      }),
    );
    expectInvalidBatch(
      envelope({
        ...weightDelete(),
        payload: { deleted_at: '2026-02-30T00:00:00Z' },
      }),
    );
  });

  void test('accepts all six registered command payload shapes', () => {
    const commands: readonly SyncCommand[] = [
      weightCreate(),
      { ...weightCreate(), command: 'update_weight_entry', base_version: 1 },
      weightDelete(),
      waterCreate(),
      {
        ...waterCreate(),
        base_version: 1,
        command: 'update_water_entry',
        payload: { amount_ml: 500 },
      },
      {
        ...waterCreate(),
        base_version: 1,
        command: 'delete_water_entry',
        payload: { deleted_at: '2026-08-26T00:00:00Z' },
      },
    ];

    commands.forEach((command) =>
      assert.doesNotThrow(() =>
        validatePushEnvelope(envelope(command), config),
      ),
    );
  });

  void test('leaves domain ranges to per-operation storage decisions', () => {
    const fixtureEquivalent = waterCreate();
    assert.deepEqual(fixtureEquivalent.payload, {
      amount_ml: 0,
      logged_at: '2026-08-26T00:00:00Z',
    });
    assert.doesNotThrow(() =>
      validatePushEnvelope(envelope(fixtureEquivalent), config),
    );
  });

  void test('classifies temporal bounds without rejecting the push batch', () => {
    const now = new Date('2026-08-26T00:00:00Z');
    assert.equal(
      classifyCommandAge('2026-08-26T00:05:00Z', now),
      'within_retention',
    );
    assert.equal(
      classifyCommandAge('2026-08-26T00:05:00.001Z', now),
      'too_far_in_future',
    );
    assert.equal(
      classifyCommandAge('2025-08-25T23:59:59.999Z', now),
      'outside_receipt_retention',
    );
    assert.doesNotThrow(() =>
      validatePushEnvelope(
        envelope({
          ...weightCreate(),
          created_at: '2025-08-25T23:59:59.999Z',
        }),
        config,
      ),
    );
  });
});

function expectInvalidBatch(value: SyncCommandEnvelope): void {
  assert.throws(
    () => validatePushEnvelope(value, config),
    (error: unknown) =>
      error instanceof ApiError &&
      error.statusCode === 400 &&
      error.code === 'invalid_batch',
  );
}

function envelope(command: SyncCommand): SyncCommandEnvelope {
  return {
    client_version: 1,
    commands: [command],
    protocol_version: 1,
    request_id: '0198b7f6-4d2a-7a8b-8c9d-001122334402',
    sent_at: '2026-08-26T00:00:01Z',
  };
}

function weightCreate(): SyncCommand {
  return {
    base_version: 0,
    command: 'create_weight_entry',
    created_at: '2026-08-26T00:00:00Z',
    device_id: deviceId,
    entity_id: entityId,
    entity_type: 'weight_entry',
    operation_id: operationId,
    payload: {
      log_source: 'manual',
      logged_at: '2026-08-26T00:00:00Z',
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
    payload: { deleted_at: '2026-08-26T00:00:00Z' },
  };
}

function waterCreate(): SyncCommand {
  return {
    ...weightCreate(),
    command: 'create_water_entry',
    entity_type: 'water_entry',
    payload: { amount_ml: 0, logged_at: '2026-08-26T00:00:00Z' },
  };
}
