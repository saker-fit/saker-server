import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import type { SakerApiConfig } from '../src/config.js';
import { ApiError } from '../src/errors.js';
import type {
  SyncCommand,
  SyncCommandEnvelope,
  SyncPullReply,
  SyncPullRequest,
} from '../src/protocol.js';
import { syncEntityTypes } from '../src/protocol.js';
import { assertSyncPullReply } from '../src/reply-validation.js';
import { responseSchemas } from '../src/schemas.js';
import { validatePushEnvelope } from '../src/validation.js';
import {
  privateDomainByEntity,
  privateDomainCapabilities,
} from '../src/private-domain-sync.js';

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
const goalId = '0198b7f6-4d2a-7a8b-8c9d-0011223344aa';
const preferenceId = '6f1c2b4e-1d2a-5b3c-8d4e-5f6a7b8c9d0e';
const goalPayload = () => ({
  target_weight_kg: 75,
  start_weight_kg: 82.5,
  start_date: '2026-10-01',
  target_date: '2027-01-15',
  weekly_rate_kg: -0.5,
  active: true,
  weigh_in_weekday: 1,
  mode: 'adaptive',
});
const preferencePayload = () => ({
  key: 'units.weight',
  value: { unit: 'kg' },
  updated_at: '2026-10-30T12:00:00.000Z',
});
function command(
  entityType: 'weight_goal' | 'private_preference',
  name: string,
  payload: Record<string, unknown>,
  entityId = entityType === 'weight_goal' ? goalId : preferenceId,
): SyncCommand {
  return {
    base_version: 0,
    command: name,
    created_at: '2026-10-30T12:00:00Z',
    device_id: deviceId,
    entity_id: entityId,
    entity_type: entityType,
    operation_id: '0198b7f6-4d2a-7a8b-8c9d-001122334401',
    payload,
    payload_version: 1,
  };
}
const envelope = (value: SyncCommand): SyncCommandEnvelope => ({
  client_version: 1,
  commands: [value],
  protocol_version: 1,
  request_id: '0198b7f6-4d2a-7a8b-8c9d-001122334402',
  sent_at: '2026-10-30T12:00:01Z',
});
const invalid = (value: SyncCommand) =>
  assert.throws(
    () => validatePushEnvelope(envelope(value), config),
    (error: unknown) =>
      error instanceof ApiError &&
      error.statusCode === 400 &&
      error.code === 'invalid_batch',
  );

void test('entity types, domains and capabilities are registered', () => {
  assert.ok(syncEntityTypes.includes('weight_goal'));
  assert.ok(syncEntityTypes.includes('private_preference'));
  assert.deepEqual(privateDomainByEntity, {
    weight_goal: 'weight_goals',
    private_preference: 'private_preferences',
  });
  assert.deepEqual(privateDomainCapabilities, [
    'local_weight_goal_sync_v1',
    'local_private_preference_sync_v1',
    'local_planner_restore_v1',
  ]);
});

void test('weight goal upsert/delete and preference upsert validate payload v1 exactly', () => {
  for (const value of [
    command('weight_goal', 'upsert_weight_goal', goalPayload()),
    command('weight_goal', 'upsert_weight_goal', {
      ...goalPayload(),
      start_weight_kg: null,
      target_date: null,
      weekly_rate_kg: null,
      weigh_in_weekday: null,
      mode: 'static',
    }),
    command('weight_goal', 'delete_weight_goal', {}),
    command(
      'private_preference',
      'upsert_private_preference',
      preferencePayload(),
    ),
    command('private_preference', 'upsert_private_preference', {
      ...preferencePayload(),
      value: null,
    }),
  ])
    assert.doesNotThrow(() => validatePushEnvelope(envelope(value), config));
  for (const delta of [
    { target_weight_kg: 0 },
    { target_weight_kg: 1000.1 },
    { start_weight_kg: -1 },
    { start_date: '2026-02-30' },
    { target_date: '2026-09-30' },
    { weekly_rate_kg: 50.5 },
    { weekly_rate_kg: '1' },
    { active: 'yes' },
    { weigh_in_weekday: 0 },
    { weigh_in_weekday: 8 },
    { weigh_in_weekday: 1.5 },
    { mode: 'manual' },
    { user_id: 'PRIVATE' },
  ])
    invalid(
      command('weight_goal', 'upsert_weight_goal', {
        ...goalPayload(),
        ...delta,
      }),
    );
  const missing: Record<string, unknown> = goalPayload();
  Reflect.deleteProperty(missing, 'mode');
  invalid(command('weight_goal', 'upsert_weight_goal', missing));
  invalid(
    command('weight_goal', 'delete_weight_goal', {
      deleted_at: '2026-10-30T12:00:00Z',
    }),
  );
  invalid(command('weight_goal', 'create_weight_goal', goalPayload()));
  invalid(
    command('weight_goal', 'upsert_private_preference', preferencePayload()),
  );
  for (const delta of [
    { key: 'Units' },
    { key: 'x'.repeat(65) },
    { updated_at: 'yesterday' },
    { owner_id: 'PRIVATE' },
  ])
    invalid(
      command('private_preference', 'upsert_private_preference', {
        ...preferencePayload(),
        ...delta,
      }),
    );
  invalid(command('private_preference', 'delete_private_preference', {}));
  invalid(
    command('private_preference', 'upsert_private_preference', {
      ...preferencePayload(),
      value: { owner_id: 'PRIVATE' },
    }),
  );
  invalid({
    ...command('weight_goal', 'upsert_weight_goal', goalPayload()),
    payload_version: 2,
  });
});

const goalRecord = (extra: Record<string, unknown> = {}) => ({
  ...goalPayload(),
  id: goalId,
  entity_id: goalId,
  sync_id: goalId,
  server_version: 3,
  created_at: '2026-10-30T12:00:00Z',
  updated_at: '2026-10-30T12:05:00Z',
  ...extra,
});
const preferenceRecord = (extra: Record<string, unknown> = {}) => ({
  ...preferencePayload(),
  id: preferenceId,
  entity_id: preferenceId,
  server_version: 2,
  created_at: '2026-10-30T12:00:00Z',
  ...extra,
});
function pull(domain: 'weight_goals' | 'private_preferences', record: unknown) {
  const request: SyncPullRequest = {
    device_id: deviceId,
    domain,
    protocol_version: 1,
    client_version: 1,
    after_cursor: 0,
    limit: 10,
  };
  const weight = domain === 'weight_goals';
  const reply = {
    pull_status: 'changes',
    domain,
    from_cursor: 0,
    next_cursor: 1,
    has_more: false,
    server_time: '2026-10-30T12:10:00Z',
    changes: [
      {
        cursor: 1,
        entity_type: weight ? 'weight_goal' : 'private_preference',
        entity_id: weight ? goalId : preferenceId,
        change_type: 'upsert',
        version: weight ? 3 : 2,
        changed_at: '2026-10-30T12:05:00Z',
        record,
      },
    ],
  } as unknown as SyncPullReply;
  return { request, reply };
}
async function schemaAccepts(value: unknown): Promise<boolean> {
  const app = Fastify({
    ajv: { customOptions: { coerceTypes: true, removeAdditional: false } },
  });
  let result = false;
  app.get('/', (request) => {
    result = request.validateInput(
      value,
      responseSchemas.pull as Record<string, unknown>,
    );
    return {};
  });
  await app.inject('/');
  await app.close();
  return result;
}

void test('pulled records are payload plus declared server fields only, never owner fields', async () => {
  for (const [domain, record] of [
    ['weight_goals', goalRecord()],
    ['private_preferences', preferenceRecord()],
    ['private_preferences', preferenceRecord({ value: null })],
  ] as const) {
    const { request, reply } = pull(domain, record);
    assert.doesNotThrow(() => assertSyncPullReply(request, reply));
    assert.equal(await schemaAccepts(reply), true, domain);
  }
  for (const record of [
    goalRecord({ user_id: 'PRIVATE' }),
    goalRecord({ entity_id: preferenceId }),
    goalRecord({ sync_id: preferenceId }),
    goalRecord({ server_version: 2 }),
    goalRecord({ mode: 'manual' }),
  ]) {
    const { request, reply } = pull('weight_goals', record);
    assert.throws(() => assertSyncPullReply(request, reply));
  }
  assert.equal(
    await schemaAccepts(
      pull('weight_goals', goalRecord({ owner_id: 'PRIVATE' })).reply,
    ),
    false,
  );
  for (const record of [
    preferenceRecord({ sync_id: preferenceId }),
    preferenceRecord({ updated_at: undefined }),
    preferenceRecord({ owner_id: 'PRIVATE' }),
  ]) {
    const { request, reply } = pull(
      'private_preferences',
      JSON.parse(JSON.stringify(record)),
    );
    assert.throws(() => assertSyncPullReply(request, reply));
  }
  // Wrong domain for the entity type fails.
  const { reply } = pull('weight_goals', goalRecord());
  assert.throws(() =>
    assertSyncPullReply(
      { ...pull('private_preferences', preferenceRecord()).request },
      { ...reply, domain: 'private_preferences' },
    ),
  );
});
