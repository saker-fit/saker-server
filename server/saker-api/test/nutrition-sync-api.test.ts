import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { buildApp } from '../src/app.js';
import type { SakerApiConfig } from '../src/config.js';
import type {
  NutritionSyncRecord,
  SyncCommand,
  SyncCommandEnvelope,
  SyncOperationReply,
  SyncPullReply,
  SyncSnapshotReply,
} from '../src/protocol.js';
import type { SyncStore } from '../src/store.js';
import {
  assertNutritionCanonicalRecord,
  nutritionSyncEntityTypes,
} from '../src/nutrition-sync-validation.js';
import { assertNutritionOperationReply } from '../src/nutrition-sync-reply-validation.js';

const records = JSON.parse(
  readFileSync(
    new URL(
      '../../../test/fixtures/nutrition_sync_records.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Record<
  string,
  Omit<NutritionSyncRecord, 'data'> & { data: Record<string, unknown> }
>;
const examples = JSON.parse(
  readFileSync(
    new URL('./fixtures/p9a-nutrition-command-examples.json', import.meta.url),
    'utf8',
  ),
) as SyncCommand[];
const time = '2026-09-20T12:00:00.123456Z';
const owner = '9a100000-0000-4000-8000-000000000001';
const operation = '0199a000-0000-7000-8000-000000000010';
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
function recipeCommand(): SyncCommand {
  const c = structuredClone(present(examples[0]));
  return { ...c, operation_id: operation, device_id: device, created_at: time };
}
function applied(command: SyncCommand): SyncOperationReply {
  const record = structuredClone(present(records.recipe));
  record.data.id = command.entity_id;
  for (const child of record.data.ingredients as Record<string, unknown>[])
    child.recipe_id = command.entity_id;
  return {
    operation_id: operation,
    operation_status: 'applied',
    server_version: 1,
    server_record: { ...record, sync_id: command.entity_id, server_version: 1 },
    effects: [
      {
        cursor: 10,
        entity_type: 'recipe',
        entity_id: command.entity_id,
        change_type: 'upsert',
        version: 1,
        changed_at: time,
        record: { ...record, sync_id: command.entity_id, server_version: 1 },
      },
    ],
  };
}
for (const type of nutritionSyncEntityTypes) {
  void test(`complete ${type} canonical evidence is retained and missing fields fail`, () => {
    const record = present(records[type]);
    assertNutritionCanonicalRecord(
      type,
      record.sync_id,
      record.server_version,
      record,
    );
    for (const key of Object.keys(record.data)) {
      const changed = structuredClone(record);
      Reflect.deleteProperty(changed.data, key);
      assert.throws(
        () =>
          assertNutritionCanonicalRecord(
            type,
            record.sync_id,
            record.server_version,
            changed,
          ),
        RangeError,
        key,
      );
    }
    const changed = structuredClone(record);
    changed.data.user_id = owner;
    assert.throws(
      () =>
        assertNutritionCanonicalRecord(
          type,
          record.sync_id,
          record.server_version,
          changed,
        ),
      RangeError,
    );
  });
}
void test('fast duration validation retains sub-millisecond precision', () => {
  const r = structuredClone(present(records.fasting_session));
  r.data.start_time = '2026-09-20T12:00:00.000001Z';
  r.data.end_time = '2026-09-20T12:00:00.000002Z';
  assertNutritionCanonicalRecord(
    'fasting_session',
    r.sync_id,
    r.server_version,
    r,
  );
  r.data.end_time = r.data.start_time;
  assert.throws(
    () =>
      assertNutritionCanonicalRecord(
        'fasting_session',
        r.sync_id,
        r.server_version,
        r,
      ),
    RangeError,
  );
});
void test('compound receipt must cover exactly the reviewed effects', () => {
  const c = recipeCommand();
  const reply = applied(c);
  assertNutritionOperationReply(c, reply);
  const asObject = reply as unknown as Record<string, unknown>;
  for (const effects of [
    undefined,
    [],
    [...(asObject.effects as unknown[]), ...(asObject.effects as unknown[])],
  ]) {
    assert.throws(
      () =>
        assertNutritionOperationReply(c, {
          ...reply,
          effects,
        } as SyncOperationReply),
      RangeError,
    );
  }
  const wrong = structuredClone(reply);
  if (wrong.operation_status !== 'applied' || !wrong.effects)
    throw new Error('Bad fixture');
  const effect = present(wrong.effects[0]) as unknown as Record<
    string,
    unknown
  >;
  effect.version = 2;
  assert.throws(() => assertNutritionOperationReply(c, wrong), RangeError);
});
void test('absent effect conflicts do not invent a canonical revision', () => {
  const c = recipeCommand();
  const reply: SyncOperationReply = {
    operation_id: operation,
    operation_status: 'conflict',
    effect_conflicts: [
      {
        code: 'entity_not_found',
        entity_type: c.entity_type,
        entity_id: c.entity_id,
        base_version: 0,
        server_version: null,
      },
    ],
  };
  assertNutritionOperationReply(c, reply);
  const wrong = structuredClone(reply);
  assert.throws(() =>
    assertNutritionOperationReply({ ...c, entity_id: device }, wrong),
  );
});

const instances: ReturnType<typeof buildApp>[] = [];
after(async () => {
  await Promise.all(
    instances.map(async (app) => {
      await (await app).close();
    }),
  );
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
    pull: () => Promise.reject<SyncPullReply>(new Error('Unexpected pull')),
    snapshot: () =>
      Promise.reject<SyncSnapshotReply>(new Error('Unexpected snapshot')),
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
  instances.push(instance);
  return { app: await instance, calls: () => calls };
}
function envelope(c: SyncCommand): SyncCommandEnvelope {
  return {
    request_id: operation,
    protocol_version: 1,
    client_version: 1,
    sent_at: time,
    commands: [c],
  };
}
// The surviving private sync implementation (nutrition-sync.ts) owns
// /api/v1/sync; canonical P9 nutrition envelopes from a canary subject are
// refused outside the attested private runtime before persistence.
void test('API keeps nutrition commands and batches away from persistence outside the private runtime', async () => {
  const c = recipeCommand();
  const { app, calls } = await appFor(applied(c));
  for (const commands of [
    [c],
    [c, { ...c, operation_id: device, entity_id: device }],
  ]) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sync/push',
      headers: { authorization: 'Bearer fixture-token' },
      payload: { ...envelope(c), commands },
    });
    assert.equal(response.statusCode, 503, response.body);
    assert.equal(
      response.json<{ error: { code: string } }>().error.code,
      'nutrition_sync_unavailable',
    );
  }
  assert.equal(calls(), 0);
});

function present<T>(value: T | undefined): T {
  assert.ok(value !== undefined);
  return value;
}
