import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { buildApp } from '../src/app.js';
import type { SakerApiConfig } from '../src/config.js';
import type {
  PlannerSyncRecord,
  WorkoutSyncRecord,
  SyncCommand,
  SyncCommandEnvelope,
  SyncAppliedOperationReply,
  SyncOperationReply,
} from '../src/protocol.js';
import type { SyncStore } from '../src/store.js';
import { assertPlannerOperationReply } from '../src/planner-sync-reply-validation.js';

const plans = JSON.parse(
  readFileSync(
    new URL(
      '../../../test/fixtures/planner_sync_records.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Record<string, PlannerSyncRecord>;
const workouts = JSON.parse(
  readFileSync(
    new URL(
      '../../../contracts/saker-api/v1/workout-fixtures/canonical-records.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Record<string, WorkoutSyncRecord>;
const time = '2026-09-21T02:00:00.123456Z';
const owner = '9b100000-0000-4000-8000-000000000001';
const operation = '0199b000-0000-7000-8000-000000000010';
const device = '0199b000-0000-7000-8000-000000000001';
function present<T>(value: T | undefined): T {
  assert.ok(value !== undefined);
  return value;
}
function completion(): {
  command: SyncCommand;
  reply: SyncAppliedOperationReply;
} {
  const plan = structuredClone(present(plans.planned_workout));
  const workout = {
    ...structuredClone(present(workouts.workout)),
    server_version: 2,
  };
  const command: SyncCommand = {
    operation_id: operation,
    device_id: device,
    entity_type: 'planned_workout',
    entity_id: plan.sync_id,
    command: 'complete_planned_workout',
    base_version: plan.server_version - 1,
    payload_version: 1,
    created_at: time,
    payload: {
      requested_id: plan.sync_id,
      completed_workout_id: workout.sync_id,
      health_activity_id: null,
      expected_effects: [
        {
          entity_type: 'planned_workout',
          entity_id: plan.sync_id,
          base_version: plan.server_version - 1,
          change_type: 'upsert',
        },
        {
          entity_type: 'workout',
          entity_id: workout.sync_id,
          base_version: workout.server_version - 1,
          change_type: 'upsert',
        },
      ],
    },
  };
  const reply: SyncAppliedOperationReply = {
    operation_id: operation,
    operation_status: 'applied',
    server_version: plan.server_version,
    server_record: plan,
    effects: [
      {
        cursor: 90,
        entity_type: 'planned_workout',
        entity_id: plan.sync_id,
        version: plan.server_version,
        change_type: 'upsert',
        changed_at: time,
        record: plan,
      },
      {
        cursor: 3,
        entity_type: 'workout',
        entity_id: workout.sync_id,
        version: workout.server_version,
        change_type: 'upsert',
        changed_at: time,
        record: workout,
      },
    ],
  };
  return { command, reply };
}
void test('cross-domain ACK retains independent cursors and both exact heads', () => {
  const { command, reply } = completion();
  assertPlannerOperationReply(command, reply);
  assertPlannerOperationReply(command, {
    ...reply,
    operation_status: 'duplicate',
  });
  for (const mode of [
    'missing',
    'duplicate',
    'stale',
    'wrong_primary',
    'owner',
  ]) {
    const altered = structuredClone(reply);
    const effects = [...present(altered.effects)];
    const workout = present(effects[1]);
    assert.ok(workout.change_type === 'upsert');
    if (mode === 'missing') effects.pop();
    if (mode === 'duplicate') effects.push(present(effects[0]));
    if (mode === 'stale') effects[1] = { ...present(effects[1]), version: 100 };
    if (mode === 'wrong_primary')
      Reflect.set(altered, 'server_record', workout.record);
    if (mode === 'owner')
      Reflect.set((workout.record as WorkoutSyncRecord).data, 'user_id', owner);
    assert.throws(
      () => assertPlannerOperationReply(command, { ...altered, effects }),
      mode,
    );
  }
});
void test('cross-domain conflicts require a reviewed secondary and preserve absence', () => {
  const { command, reply } = completion();
  const secondary = present(present(reply.effects)[1]);
  assert.ok(secondary.change_type === 'upsert');
  const absent: SyncOperationReply = {
    operation_id: operation,
    operation_status: 'conflict',
    effect_conflicts: [
      {
        code: 'entity_not_found',
        entity_type: secondary.entity_type,
        entity_id: secondary.entity_id,
        base_version: secondary.version - 1,
        server_version: null,
      },
    ],
  };
  assertPlannerOperationReply(command, absent);
  const stale: SyncOperationReply = {
    operation_id: operation,
    operation_status: 'conflict',
    effect_conflicts: [
      {
        code: 'stale_base_version',
        entity_type: secondary.entity_type,
        entity_id: secondary.entity_id,
        base_version: secondary.version - 1,
        server_version: secondary.version,
        server_change_type: 'upsert',
        server_changed_at: time,
        server_record: present(secondary.record),
      },
    ],
  };
  assertPlannerOperationReply(command, stale);
  const bad = structuredClone(stale);
  Reflect.set(present(bad.effect_conflicts[0]), 'entity_id', device);
  assert.throws(() => assertPlannerOperationReply(command, bad));
});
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
const apps: ReturnType<typeof buildApp>[] = [];
after(async () => {
  await Promise.all(apps.map(async (app) => (await app).close()));
});
async function appFor(result: SyncOperationReply) {
  let calls = 0;
  const store: SyncStore = {
    isReady: () => Promise.resolve(true),
    registerDevice: () => Promise.reject(new Error('Unexpected registration')),
    push: (_principal, request) => {
      calls++;
      return Promise.resolve({
        request_id: request.envelope.request_id,
        request_status: 'accepted',
        server_time: time,
        operation_results: [result],
      });
    },
    pull: () => Promise.reject(new Error('Unexpected pull')),
    snapshot: () => Promise.reject(new Error('Unexpected snapshot')),
  };
  const instance = buildApp({
    config,
    store,
    now: () => new Date(time),
    authVerifier: {
      verifyBearerToken: () =>
        Promise.resolve({ subject: owner, accessToken: 'fixture-token' }),
    },
  });
  apps.push(instance);
  return { app: await instance, calls: () => calls };
}
function envelope(command: SyncCommand): SyncCommandEnvelope {
  return {
    request_id: operation,
    protocol_version: 1,
    client_version: 1,
    sent_at: time,
    commands: [command],
  };
}
// The surviving private sync implementation (planner-sync.ts) owns
// /api/v1/sync; canonical P9 planner envelopes from a canary subject are
// refused outside the attested private runtime before persistence.
void test('planner commands, batches and program edits stay away from persistence outside the private runtime', async () => {
  const { command, reply } = completion();
  const { app, calls } = await appFor(reply);
  for (const commands of [
    [command],
    [command, { ...command, operation_id: device, entity_id: device }],
    [
      {
        ...command,
        entity_type: 'training_program',
        command: 'update_training_program',
      },
    ],
  ]) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sync/push',
      headers: { authorization: 'Bearer fixture-token' },
      payload: { ...envelope(command), commands },
    });
    assert.equal(response.statusCode, 503, response.body);
    assert.equal(
      response.json<{ error: { code: string } }>().error.code,
      'planner_sync_unavailable',
    );
  }
  assert.equal(calls(), 0);
});
