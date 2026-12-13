import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildApp } from '../src/app.js';
import { loadConfig, type SakerApiConfig } from '../src/config.js';
import {
  authenticationRequired,
  dependencyUnavailable,
} from '../src/errors.js';
import {
  createLocalPrivateSyncAdmission,
  admitsLocalPrivateSync,
  type LocalPrivateSyncAdmission,
} from '../src/local-private-sync-runtime.js';
import type { AuthenticatedPrincipal, SyncRecord } from '../src/protocol.js';
import type { SyncStore } from '../src/store.js';

const environment = {
  SAKER_API_HOST: '127.0.0.1',
  SAKER_API_BASE_URI: 'http://127.0.0.1:57999/api/v1',
  SAKER_AUTH_ISSUER: 'http://127.0.0.1:57999/auth/v1',
  SAKER_CANONICAL_ORIGIN: 'http://127.0.0.1:57999',
  SAKER_INSTANCE_ID: '99999999-8888-4777-8666-555555555555',
  SAKER_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic',
  SAKER_TRUST_PROXY_CIDRS: 'none',
  SAKER_SYNC_STORE: 'supabase_postgrest',
  SAKER_SUPABASE_REST_URL: 'http://127.0.0.1:57999/rest/v1',
};
const enabled = { SAKER_LOCAL_PRIVATE_SYNC_RUNTIME: 'disposable-synthetic-v1' };
const owner = '11111111-2222-4333-8444-555555555555';
const other = '22222222-2222-4333-8444-555555555555';

void test('default is dark; admission cannot be serialized, forged or moved to another instance', () => {
  const config = loadConfig(environment);
  assert.equal(createLocalPrivateSyncAdmission(config, {}), undefined);
  assert.equal(admitsLocalPrivateSync(config), false);
  const admission = createLocalPrivateSyncAdmission(config, enabled);
  assert(admission);
  assert.equal(admitsLocalPrivateSync(config, admission), true);
  assert.throws(() =>
    admitsLocalPrivateSync(config, {} as LocalPrivateSyncAdmission),
  );
  assert.throws(() =>
    admitsLocalPrivateSync(
      config,
      JSON.parse(JSON.stringify(admission)) as LocalPrivateSyncAdmission,
    ),
  );
  assert.throws(() =>
    admitsLocalPrivateSync({ ...config, instanceId: other }, admission),
  );
  config.canonicalOrigin.port = '57998';
  assert.throws(() => admitsLocalPrivateSync(config, admission));
});

void test('local private sync refuses remote, delegated, non-loopback listener, canary and proxy configuration', () => {
  const config = loadConfig(environment);
  const changes: Partial<SakerApiConfig>[] = [
    { host: '0.0.0.0' },
    { canonicalOrigin: new URL('https://a.example.test') },
    { canonicalOrigin: new URL('http://127.0.0.1:54322') },
    { canonicalOrigin: new URL('http://127.0.0.1:60000') },
    { apiBaseUri: new URL('http://127.0.0.1:57998/api/v1') },
    { authIssuer: new URL('http://127.0.0.1:57998/auth/v1') },
    { syncStore: { kind: 'unavailable' } },
    {
      syncStore: {
        kind: 'supabase_postgrest',
        restUrl: new URL('http://127.0.0.1:57998/rest/v1'),
      },
    },
    { syncCanarySubjects: [owner] },
    { trustedProxyAddresses: ['127.0.0.1'] },
  ];
  for (const change of changes) {
    assert.throws(
      () => createLocalPrivateSyncAdmission({ ...config, ...change }, enabled),
      /local_private_sync_configuration_rejected/,
    );
  }
  for (const mode of ['', 'production', 'true']) {
    assert.throws(() =>
      createLocalPrivateSyncAdmission(config, {
        SAKER_LOCAL_PRIVATE_SYNC_RUNTIME: mode,
      }),
    );
  }
});

function fixture(name: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(
      new URL(
        '../../../contracts/saker-api/v1/fixtures/' + name,
        import.meta.url,
      ),
      'utf8',
    ),
  ) as Record<string, unknown>;
}

void test('all local sync routes still authenticate the exact owner; ordinary startup keeps the canary closed', async () => {
  const config = loadConfig(environment);
  const calls: AuthenticatedPrincipal[] = [];
  const hit = (principal: AuthenticatedPrincipal): Promise<never> => {
    calls.push(principal);
    return Promise.reject(dependencyUnavailable());
  };
  const store: SyncStore = {
    isReady: () => Promise.resolve(true),
    registerDevice: hit,
    push: hit,
    pull: hit,
    snapshot: hit,
  };
  const authVerifier = {
    verifyBearerToken: (token: string): Promise<AuthenticatedPrincipal> =>
      token === 'owner' || token === 'other'
        ? Promise.resolve({
            subject: token === 'owner' ? owner : other,
            accessToken: token,
          })
        : Promise.reject(authenticationRequired()),
  };
  const localPrivateSync = createLocalPrivateSyncAdmission(config, enabled);
  assert(localPrivateSync);
  for (const local of [false, true]) {
    const app = await buildApp({
      config,
      store,
      authVerifier,
      ...(local ? { localPrivateSync } : {}),
      now: () => new Date('2026-08-26T00:32:00.000Z'),
    });
    try {
      for (const url of ['/.well-known/saker', '/api/v1/instance']) {
        const response = await app.inject({ method: 'GET', url });
        assert.equal(response.statusCode, 200);
        assert.equal(
          response
            .json<{ capabilities: string[] }>()
            .capabilities.includes('local_private_sync_v1'),
          local,
        );
      }
      const routes = [
        {
          method: 'PUT',
          url: '/api/v1/devices/0198b7f6-4d2a-7a8b-9c9d-001122334403',
          payload: {
            ...fixture('device-registration-request.json'),
            client_version: 3,
          },
        },
        {
          method: 'POST',
          url: '/api/v1/sync/push',
          payload: {
            ...fixture('push-weight-water-request.json'),
            client_version: 3,
          },
        },
        {
          method: 'GET',
          url: '/api/v1/sync/pull?device_id=0198b7f6-4d2a-7a8b-9c9d-001122334403&domain=water&protocol_version=1&client_version=3&after_cursor=0&limit=200',
        },
        {
          method: 'POST',
          url: '/api/v1/sync/snapshot',
          payload: { ...fixture('snapshot-request.json'), client_version: 3 },
        },
      ] as const;
      for (const route of routes) {
        const before = calls.length;
        assert.equal((await app.inject(route)).statusCode, 401);
        assert.equal(
          (
            await app.inject({
              ...route,
              headers: { authorization: 'Bearer invalid' },
            })
          ).statusCode,
          401,
        );
        assert.equal(calls.length, before);
        for (const token of ['owner', 'other']) {
          const response = await app.inject({
            ...route,
            headers: { authorization: 'Bearer ' + token },
          });
          assert.equal(response.statusCode, 503);
          assert.equal(
            response.json<{ error: { code: string } }>().error.code,
            local ? 'sync_store_unavailable' : 'sync_canary_unavailable',
          );
          if (local)
            assert.deepEqual(calls.at(-1), {
              subject: token === 'owner' ? owner : other,
              accessToken: token,
            });
        }
        assert.equal(calls.length, before + (local ? 2 : 0));
      }
      assert.deepEqual(config.syncCanarySubjects, []);
    } finally {
      await app.close();
    }
  }
});
void test('production canary admission does not activate workout routes or discovery', async () => {
  const config = loadConfig({
    ...environment,
    SAKER_SYNC_CANARY_SUBJECTS: owner,
  });
  let calls = 0;
  const hit = (): Promise<never> => {
    calls++;
    return Promise.reject(dependencyUnavailable());
  };
  const app = await buildApp({
    config,
    store: {
      isReady: () => Promise.resolve(true),
      registerDevice: hit,
      push: hit,
      pull: hit,
      snapshot: hit,
    },
    authVerifier: {
      verifyBearerToken: () =>
        Promise.resolve({ subject: owner, accessToken: 'owner' }),
    },
  });
  try {
    const discovery = await app.inject({
      method: 'GET',
      url: '/api/v1/instance',
    });
    assert(
      !discovery
        .json<{ capabilities: string[] }>()
        .capabilities.includes('local_workout_sync_v1'),
    );
    const request = fixture('push-weight-water-request.json');
    const original = (request.commands as Record<string, unknown>[])[0];
    assert(original);
    const routes = [
      {
        method: 'GET',
        url: '/api/v1/sync/pull?device_id=0198b7f6-4d2a-7a8b-9c9d-001122334403&domain=workouts&protocol_version=1&client_version=3&after_cursor=0&limit=10',
      },
      {
        method: 'POST',
        url: '/api/v1/sync/snapshot',
        payload: {
          ...fixture('snapshot-request.json'),
          domain: 'workouts',
          client_version: 3,
        },
      },
      {
        method: 'POST',
        url: '/api/v1/sync/push',
        payload: {
          ...request,
          client_version: 3,
          commands: [
            {
              ...original,
              entity_type: 'workout',
              command: 'delete_workout',
              payload: { id: original.entity_id },
            },
          ],
        },
      },
    ] as const;
    for (const route of routes) {
      const response = await app.inject({
        ...route,
        headers: { authorization: 'Bearer owner' },
      });
      assert.equal(response.statusCode, 503);
      assert.equal(
        response.json<{ error: { code: string } }>().error.code,
        'workout_sync_unavailable',
      );
    }
    assert.equal(calls, 0);
  } finally {
    await app.close();
  }
});

void test('production canary admission does not activate custom exercise routes or discovery', async () => {
  const config = loadConfig({
    ...environment,
    SAKER_SYNC_CANARY_SUBJECTS: owner,
  });
  let calls = 0;
  const hit = (): Promise<never> => {
    calls++;
    return Promise.reject(dependencyUnavailable());
  };
  const app = await buildApp({
    config,
    store: {
      isReady: () => Promise.resolve(true),
      registerDevice: hit,
      push: hit,
      pull: hit,
      snapshot: hit,
    },
    authVerifier: {
      verifyBearerToken: () =>
        Promise.resolve({ subject: owner, accessToken: 'owner' }),
    },
  });
  try {
    const discovery = await app.inject({
      method: 'GET',
      url: '/api/v1/instance',
    });
    assert(
      !discovery
        .json<{ capabilities: string[] }>()
        .capabilities.includes('local_custom_exercise_sync_v1'),
    );
    const request = fixture('push-weight-water-request.json');
    const original = (request.commands as Record<string, unknown>[])[0];
    assert(original);
    const routes = [
      {
        method: 'GET',
        url: '/api/v1/sync/pull?device_id=0198b7f6-4d2a-7a8b-9c9d-001122334403&domain=custom_exercises&protocol_version=1&client_version=3&after_cursor=0&limit=10',
      },
      {
        method: 'POST',
        url: '/api/v1/sync/snapshot',
        payload: {
          ...fixture('snapshot-request.json'),
          domain: 'custom_exercises',
          client_version: 3,
        },
      },
      {
        method: 'POST',
        url: '/api/v1/sync/push',
        payload: {
          ...request,
          client_version: 3,
          commands: [
            {
              ...original,
              entity_type: 'custom_exercise',
              command: 'delete_custom_exercise',
              payload: { id: original.entity_id },
            },
          ],
        },
      },
    ] as const;
    for (const route of routes) {
      const response = await app.inject({
        ...route,
        headers: { authorization: 'Bearer owner' },
      });
      assert.equal(response.statusCode, 503);
      assert.equal(
        response.json<{ error: { code: string } }>().error.code,
        'custom_exercise_sync_unavailable',
      );
    }
    assert.equal(calls, 0);
  } finally {
    await app.close();
  }
});

void test('production canary admission does not activate routine routes or discovery', async () => {
  const config = loadConfig({
    ...environment,
    SAKER_SYNC_CANARY_SUBJECTS: owner,
  });
  let calls = 0;
  const hit = (): Promise<never> => {
    calls++;
    return Promise.reject(dependencyUnavailable());
  };
  const app = await buildApp({
    config,
    store: {
      isReady: () => Promise.resolve(true),
      registerDevice: hit,
      push: hit,
      pull: hit,
      snapshot: hit,
    },
    authVerifier: {
      verifyBearerToken: () =>
        Promise.resolve({ subject: owner, accessToken: 'owner' }),
    },
  });
  try {
    const discovery = await app.inject({
      method: 'GET',
      url: '/api/v1/instance',
    });
    assert(
      !discovery
        .json<{ capabilities: string[] }>()
        .capabilities.includes('local_routine_sync_v1'),
    );
    const request = fixture('push-weight-water-request.json');
    const original = (request.commands as Record<string, unknown>[])[0];
    assert(original);
    const routes = [
      {
        method: 'GET',
        url: '/api/v1/sync/pull?device_id=0198b7f6-4d2a-7a8b-9c9d-001122334403&domain=routines&protocol_version=1&client_version=3&after_cursor=0&limit=10',
      },
      {
        method: 'POST',
        url: '/api/v1/sync/snapshot',
        payload: {
          ...fixture('snapshot-request.json'),
          domain: 'routines',
          client_version: 3,
        },
      },
      {
        method: 'POST',
        url: '/api/v1/sync/push',
        payload: {
          ...request,
          client_version: 3,
          commands: [
            {
              ...original,
              entity_type: 'routine',
              command: 'delete_routine',
              payload: { id: original.entity_id },
            },
          ],
        },
      },
    ] as const;
    for (const route of routes) {
      const response = await app.inject({
        ...route,
        headers: { authorization: 'Bearer owner' },
      });
      assert.equal(response.statusCode, 503);
      assert.equal(
        response.json<{ error: { code: string } }>().error.code,
        'routine_sync_unavailable',
      );
    }
    assert.equal(calls, 0);
  } finally {
    await app.close();
  }
});

for (const kind of ['workout', 'custom_exercise', 'routine'] as const) {
  void test(`real response validation preserves ${kind} identity through push and pull`, async () => {
    const config = loadConfig(environment);
    const entity = '0198b7f6-4d2a-7a8b-9c9d-001122334405';
    const device = '0198b7f6-4d2a-7a8b-9c9d-001122334403';
    const time = '2026-08-26T00:32:00.000Z';
    const domain =
      kind === 'workout'
        ? 'workouts'
        : kind === 'routine'
          ? 'routines'
          : 'custom_exercises';
    const snapshot: Record<string, unknown> =
      kind === 'workout'
        ? {
            id: entity,
            name: 'Synthetic',
            workout_date: '2026-08-26',
            duration_seconds: 0,
            notes: '',
            logged_at: time,
            completion_status: 'finalized',
            metrics_sync_state: 'unavailable',
            hr_sample_count: 0,
            exercises: [],
          }
        : kind === 'routine'
          ? {
              id: entity,
              name: 'Private routine',
              folder: 'Strength',
              sort_order: 2,
              private_instructions: 'Private prescription',
              exercises: [],
            }
          : {
              id: entity,
              slug: 'synthetic',
              canonical_name: 'Synthetic',
              equipment: 'Barbell',
              primary_muscle: 'Chest',
              secondary_muscles: [],
              logged_metrics: ['weight', 'reps'],
              movement_pattern: 'Horizontal Push',
              plane_of_motion: 'Sagittal',
              laterality: 'Bilateral',
            };
    const baseRecord = { sync_id: entity, server_version: 1, snapshot };
    const record: SyncRecord =
      kind !== 'custom_exercise'
        ? { ...baseRecord, legacy_id: 41 }
        : { ...baseRecord, legacy_id: entity };
    const before = structuredClone(record);
    const unavailable = (): Promise<never> =>
      Promise.reject(dependencyUnavailable());
    const store: SyncStore = {
      isReady: () => Promise.resolve(true),
      registerDevice: unavailable,
      snapshot: unavailable,
      push: (_principal, request) => {
        const command = request.envelope.commands[0];
        assert(command);
        return Promise.resolve({
          request_id: request.envelope.request_id,
          request_status: 'accepted',
          server_time: time,
          operation_results: [
            {
              operation_id: command.operation_id,
              operation_status: 'applied',
              server_version: 1,
              server_record: record,
            },
          ],
        });
      },
      pull: () =>
        Promise.resolve({
          pull_status: 'changes',
          domain,
          from_cursor: 0,
          next_cursor: 1,
          has_more: false,
          server_time: time,
          changes: [
            {
              cursor: 1,
              entity_type: kind,
              entity_id: entity,
              change_type: 'upsert',
              version: 1,
              changed_at: time,
              record,
            },
          ],
        }),
    };
    const localPrivateSync = createLocalPrivateSyncAdmission(config, enabled);
    assert(localPrivateSync);
    const app = await buildApp({
      config,
      store,
      localPrivateSync,
      now: () => new Date(time),
      authVerifier: {
        verifyBearerToken: () =>
          Promise.resolve({ subject: owner, accessToken: 'owner' }),
      },
    });
    try {
      const push = await app.inject({
        method: 'POST',
        url: '/api/v1/sync/push',
        headers: { authorization: 'Bearer owner' },
        payload: {
          request_id: '0198b7f6-4d2a-7a8b-9c9d-001122334406',
          protocol_version: 1,
          client_version: 3,
          sent_at: time,
          commands: [
            {
              operation_id: '0198b7f6-4d2a-7a8b-9c9d-001122334407',
              device_id: device,
              entity_type: kind,
              entity_id: entity,
              command: `create_${kind}`,
              base_version: 0,
              payload_version: 1,
              created_at: time,
              payload: structuredClone(snapshot),
            },
          ],
        },
      });
      assert.equal(push.statusCode, 200, push.body);
      assert.deepEqual(
        record,
        before,
        'reply validation must not change database identity types',
      );
      const pull = await app.inject({
        method: 'GET',
        url: `/api/v1/sync/pull?device_id=${device}&domain=${domain}&protocol_version=1&client_version=3&after_cursor=0&limit=10`,
        headers: { authorization: 'Bearer owner' },
      });
      assert.equal(pull.statusCode, 200, pull.body);
      const pushed = push.json<{
        operation_results: { server_record: unknown }[];
      }>().operation_results[0];
      const pulled = pull.json<{ changes: { record: unknown }[] }>().changes[0];
      assert(pushed);
      assert(pulled);
      assert.deepEqual(pushed.server_record, before);
      assert.deepEqual(pulled.record, before);
    } finally {
      await app.close();
    }
  });
}
