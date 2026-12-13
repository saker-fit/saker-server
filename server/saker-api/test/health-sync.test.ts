import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { validateHealthCommand } from '../src/health-sync.js';
import { isOffsetTimestamp } from '../src/validation.js';
import { assertSyncPushReply } from '../src/reply-validation.js';
import type { SyncCommand } from '../src/protocol.js';

void test('actual encrypted Dart health intents satisfy the unchanged wire contract', () => {
  const commands = JSON.parse(
    readFileSync(
      new URL('./fixtures/health-dart-commands.json', import.meta.url),
      'utf8',
    ),
  ) as SyncCommand[];
  assert.equal(commands.length, 6);
  for (const c of commands) validateHealthCommand(c, isOffsetTimestamp);
  assert.deepEqual(
    new Set(commands.map((c) => c.command)),
    new Set([
      'save_health_activity',
      'delete_health_activity',
      'save_health_summary',
      'delete_health_summary',
    ]),
  );
});

const id = '01990000-0000-7000-8000-000000000001';
const canonical = '01990000-0000-7000-8000-000000000002';
const time = '2026-10-28T16:00:00.123456Z';
function command(type: 'health_activity' | 'health_summary'): SyncCommand {
  return {
    operation_id: id,
    device_id: id,
    entity_id: id,
    entity_type: type,
    command: `save_${type}`,
    payload_version: 1,
    base_version: 0,
    created_at: time,
    payload:
      type === 'health_summary'
        ? {
            snapshot: {
              summary_date: '2026-03-08',
              steps: 1234,
              resting_hr: 60,
              sleep_seconds: 27000,
              hrv_rmssd: 42.5,
              active_calories: 300,
              total_calories: 2000,
              source: 'health_connect',
            },
            observed_fields: ['steps', 'sleep_seconds'],
          }
        : {
            snapshot: {
              external_id: 'native-one',
              stored_external_id: 'native-one',
              legacy_external_id:
                'health_connect_running_2026-10-28T16:00:00.123456Z',
              activity_type: 'running',
              name: 'Synthetic private run',
              start_time: time,
              duration_seconds: 3600,
              distance_m: 1234.5,
              calories: 300,
              avg_hr: 123,
              max_hr: 160,
              source: 'health_connect',
              fit_file_hash: null,
              summary_json: JSON.stringify({
                private_note: 'retained',
                user_id: 'untrusted private data only',
              }),
              hr_zone_data_json: JSON.stringify({
                zone_seconds: [100, 200, 300, 400, 500],
              }),
              logged_at: null,
              aliases: [{ alias: 'native-one', kind: 'external' }],
            },
          },
  };
}
void test('health normalized values, observed day fields and complete large adjuncts remain private content', () => {
  for (const type of ['health_activity', 'health_summary'] as const) {
    const c = command(type),
      original = structuredClone(c);
    validateHealthCommand(c, isOffsetTimestamp);
    assert.deepEqual(c, original);
    validateHealthCommand(
      { ...c, command: `delete_${type}` },
      isOffsetTimestamp,
    );
  }
  const large = command('health_activity');
  (large.payload.snapshot as Record<string, unknown>).summary_json =
    JSON.stringify({ note: '界'.repeat(100000) });
  validateHealthCommand(large, isOffsetTimestamp);
});
void test('health rejects outer authority, missing aliases, invalid days and unobserved field names', () => {
  for (const type of ['health_activity', 'health_summary'] as const) {
    const c = command(type);
    assert.throws(() =>
      validateHealthCommand(
        { ...c, payload: { ...c.payload, user_id: id } },
        isOffsetTimestamp,
      ),
    );
    const row = c.payload.snapshot as Record<string, unknown>;
    row.user_id = id;
    assert.throws(() => validateHealthCommand(c, isOffsetTimestamp));
  }
  const badDay = command('health_summary');
  (badDay.payload.snapshot as Record<string, unknown>).summary_date =
    '2026-02-30';
  assert.throws(() => validateHealthCommand(badDay, isOffsetTimestamp));
  const badFields = command('health_summary');
  (badFields.payload as Record<string, unknown>).observed_fields = ['user_id'];
  assert.throws(() => validateHealthCommand(badFields, isOffsetTimestamp));
  const noAlias = command('health_activity');
  (noAlias.payload.snapshot as Record<string, unknown>).aliases = [];
  assert.throws(() => validateHealthCommand(noAlias, isOffsetTimestamp));
});
void test('health receipt explicitly binds native dedupe to one canonical effect', () => {
  const c = command('health_activity');
  const record = {
    sync_id: canonical,
    server_version: 3,
    legacy_id: 7,
    snapshot: {
      ...(c.payload.snapshot as Record<string, unknown>),
      id: 7,
      sync_id: canonical,
      user_id: '11111111-1111-4111-8111-111111111111',
    },
  };
  const request = {
    envelope: {
      request_id: id,
      protocol_version: 1,
      client_version: 3,
      sent_at: time,
      commands: [c],
    },
    commandAgeByOperationId: {},
  };
  const reply = {
    request_id: id,
    request_status: 'accepted' as const,
    server_time: time,
    operation_results: [
      {
        operation_id: id,
        operation_status: 'applied' as const,
        server_version: 3,
        server_record: record,
        operation_effects: [
          {
            entity_type: 'health_activity' as const,
            entity_id: canonical,
            version: 3,
            changed_at: time,
            change_type: 'upsert' as const,
            record,
          },
        ],
      },
    ],
  };
  assert.doesNotThrow(() => assertSyncPushReply(request, reply));
  const broken = structuredClone(reply);
  const effect = broken.operation_results[0]?.operation_effects[0];
  assert(effect);
  effect.entity_id = id;
  assert.throws(() => assertSyncPushReply(request, broken));
});
