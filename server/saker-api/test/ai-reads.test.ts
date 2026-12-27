import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SignJWT, generateKeyPair, exportJWK } from 'jose';
import { buildApp } from '../src/app.js';
import { SupabaseAuthVerifier } from '../src/auth.js';
import type { SakerApiConfig } from '../src/config.js';
import { loadConfig } from '../src/config.js';
import { UnavailableSyncStore } from '../src/store.js';
import { aiReadCapabilities, type SemanticRead } from '../src/semantic.js';
import { SemanticConnectStore } from '../src/connect-store.js';
import {
  contextDecoder,
  fastingDecoder,
  foodLogDecoder,
  healthActivityDecoder,
  healthSummaryDecoder,
  programDecoder,
  routineDecoder,
  waterDecoder,
} from '../client/src/contracts.js';
import { SakerClient, SakerClientError } from '../client/src/index.js';
import type { AuthenticatedPrincipal } from '../src/protocol.js';

const owner = '11111111-2222-4333-8444-555555555555';
const instanceId = '99999999-8888-4777-8666-555555555555';
const issuer = 'https://project.supabase.co/auth/v1';
const ids = [
  '0199d400-0000-7000-8000-000000000001',
  '0199d400-0000-7000-8000-000000000002',
] as const;
const instant = { from: '2026-09-01T00:00:00Z', to: '2026-10-01T00:00:00Z' };
const civil = { from: '2026-09-01', to: '2026-10-01' };
const config: SakerApiConfig = {
  apiBaseUri: new URL('https://saker.test/api/v1'),
  canonicalOrigin: new URL('https://saker.test'),
  authIssuer: new URL(issuer),
  authAudience: 'authenticated',
  host: '127.0.0.1',
  port: 3000,
  instanceId,
  minimumClientVersion: 1,
  supabasePublishableKey: 'sb_publishable_test',
  syncCanarySubjects: [owner],
  trustedProxyAddresses: false,
  semanticReadsEnabled: true,
  aiReadsEnabled: true,
};
const pair = await generateKeyPair('ES256');
const jwk = await exportJWK(pair.publicKey);
const verifier = new SupabaseAuthVerifier(config, {
  fetch: () =>
    Promise.resolve(
      Response.json({ keys: [{ ...jwk, kid: 'test', alg: 'ES256' }] }),
    ),
});
const bearer = await new SignJWT({ role: 'authenticated', is_anonymous: false })
  .setProtectedHeader({ alg: 'ES256', kid: 'test' })
  .setSubject(owner)
  .setIssuer(issuer)
  .setAudience('authenticated')
  .setExpirationTime('5m')
  .sign(pair.privateKey);
const headers = { authorization: 'Bearer ' + bearer };

// Storage rows carry internal fields that the decoders must drop.
const internal = { user_id: owner, server_version: 3, sync_id: ids[0] };
const items: Record<string, Record<string, unknown>> = {
  health: {
    id: ids[0],
    date: '2026-09-02',
    steps: 9000,
    sleep_seconds: 27000,
    resting_hr: 51,
    hrv_rmssd: 63.5,
    active_kcal: 600,
    total_kcal: null,
    source: 'health_connect',
    version: 1,
  },
  health_activities: {
    id: ids[0],
    type: 'running',
    name: 'Morning run',
    started_at: '2026-09-02T12:00:00+00:00',
    duration_seconds: 1800,
    distance_m: 5000,
    calories: 400,
    avg_hr: 150,
    max_hr: null,
    source: 'health_connect',
    version: 2,
  },
  programs: {
    id: ids[0],
    name: 'Base',
    description: null,
    active: true,
    start_date: '2026-09-07',
    week_count: 7,
    current_phase: 'base',
    version: 1,
  },
  routines: {
    id: ids[0],
    name: 'Push',
    folder: null,
    version: 4,
    exercises: [
      {
        id: ids[1],
        name: 'Bench press',
        equipment: '',
        order: 0,
        target_sets: 3,
        target_reps: 8,
        rest_seconds: 90,
        notes: null,
        sets: [
          {
            id: ids[0],
            set_number: 1,
            set_type: 'normal',
            target_reps: 8,
            target_weight_kg: 60,
            target_rpe: null,
          },
        ],
      },
    ],
  },
  food_logs: {
    id: ids[0],
    name: 'Oats',
    brand: null,
    logged_at: '2026-09-02T14:00:00+00:00',
    quantity: 2,
    quantity_unit: 'serving',
    serving_size_g: null,
    serving_description: null,
    energy_kcal: 300,
    protein_g: 10,
    carbs_g: 54,
    fat_g: 6,
    fiber_g: 8,
    sugar_g: null,
    sodium_g: null,
    source: 'manual',
    version: 1,
  },
  water: {
    id: ids[0],
    amount_ml: 500,
    logged_at: '2026-09-02T08:00:00+00:00',
    version: 2,
  },
  fasting: {
    id: ids[0],
    started_at: '2026-09-01T20:00:00+00:00',
    ended_at: null,
    target_hours: 16,
    ended_reason: null,
    active: true,
    version: 1,
  },
};
const context = {
  units: {
    system: 'metric',
    weight: 'kg',
    distance: 'km',
    height: 'cm',
    temperature: 'C',
  },
  time_zone: 'America/Phoenix',
  weight_goal: {
    starting_weight_kg: 80,
    target_weight_kg: 75,
    start_date: '2026-09-01',
    target_date: '2026-12-01',
    mode: 'static',
  },
  nutrition_targets: null,
  program: {
    id: ids[0],
    name: 'Base',
    start_date: null,
    week_count: 7,
    current_phase: null,
    version: 1,
  },
  training: {
    window_start: '05:30',
    window_end: null,
    experience_level: 'intermediate',
    goals: null,
    injuries_limitations: null,
    schedule_constraints: null,
    equipment_constraints: null,
    max_heart_rate_bpm: 190,
    preferred_effort_mode: 'rpe',
    date_of_birth: '1990-01-01',
  },
  email: 'athlete@example.com',
};

async function fixture(
  overrides: Partial<SakerApiConfig> = {},
  respond?: (read: SemanticRead) => unknown,
) {
  const calls: SemanticRead[] = [];
  const app = await buildApp({
    config: { ...config, ...overrides },
    authVerifier: verifier,
    store: new UnavailableSyncStore(),
    semanticStore: {
      read(_principal, read) {
        calls.push(read);
        if (respond !== undefined) return Promise.resolve(respond(read));
        if (read.resource === 'context') return Promise.resolve(context);
        const item = items[read.resource];
        if (item === undefined || read.after !== null)
          return Promise.resolve({ items: [], has_more: false });
        return Promise.resolve({
          items: [{ ...item, ...internal }],
          has_more: true,
          next_after: ids[0],
        });
      },
    },
  });
  return { app, calls };
}

void test('discovery advertises AI reads only when both read flags are on', async (t) => {
  for (const [overrides, expected] of [
    [{}, true],
    [{ aiReadsEnabled: false }, false],
    [{ semanticReadsEnabled: false }, false],
  ] as const) {
    const { app } = await fixture(overrides);
    t.after(() => app.close());
    const { capabilities } = (
      await app.inject({ url: '/.well-known/saker' })
    ).json<{ capabilities: string[] }>();
    for (const capability of aiReadCapabilities)
      assert.equal(capabilities.includes(capability), expected, capability);
    assert.equal(
      capabilities.includes('weight_read_v1'),
      overrides.semanticReadsEnabled !== false,
    );
  }
  assert.equal(
    loadConfig({
      SAKER_INSTANCE_ID: instanceId,
      SAKER_CANONICAL_ORIGIN: 'https://saker.test',
      SAKER_API_BASE_URI: 'https://saker.test/api/v1',
      SAKER_AUTH_ISSUER: issuer,
      SAKER_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
      SAKER_TRUST_PROXY_CIDRS: 'none',
      SAKER_AI_READS_ENABLED: 'true',
    }).aiReadsEnabled,
    true,
  );
});

void test('AI read routes are unavailable until enabled and never reach storage', async (t) => {
  const { app, calls } = await fixture({ aiReadsEnabled: false });
  t.after(() => app.close());
  for (const url of [
    '/api/v1/context',
    '/api/v1/programs',
    '/api/v1/water?' + new URLSearchParams(instant).toString(),
  ]) {
    const response = await app.inject({ url, headers });
    assert.equal(response.statusCode, 503, url);
    assert.equal(
      response.json<{ error: { code: string } }>().error.code,
      'capability_unavailable',
    );
  }
  // Existing reads are unaffected by the AI flag.
  assert.equal(
    (
      await app.inject({
        url: '/api/v1/weight?' + new URLSearchParams(instant).toString(),
        headers,
      })
    ).statusCode,
    200,
  );
  assert.equal(calls.length, 1);
});

void test('AI read routes forward bounded reads and return only declared fields', async (t) => {
  const { app, calls } = await fixture();
  t.after(() => app.close());
  const context = await app.inject({ url: '/api/v1/context', headers });
  assert.equal(context.statusCode, 200);
  assert.equal(context.headers['cache-control'], 'no-store');
  const body = context.json<Record<string, unknown>>();
  assert.equal('email' in body, false);
  assert.equal(
    'date_of_birth' in (body.training as Record<string, unknown>),
    false,
  );
  assert.deepEqual(calls.at(-1), {
    resource: 'context',
    from: null,
    to: null,
    limit: 1,
    after: null,
    id: null,
  });
  for (const [resource, window] of [
    ['health', civil],
    ['health_activities', instant],
    ['food_logs', instant],
    ['water', instant],
    ['fasting', instant],
    ['programs', undefined],
    ['routines', undefined],
  ] as const) {
    const search = new URLSearchParams({ ...window, limit: '10' }).toString();
    const response = await app.inject({
      url: `/api/v1/${resource}?${search}`,
      headers,
    });
    assert.equal(response.statusCode, 200, resource);
    const page = response.json<{
      items: Record<string, unknown>[];
      has_more: boolean;
      next_page_token?: string;
    }>();
    assert.equal(page.has_more, true);
    assert.deepEqual(page.items[0], items[resource], resource);
    assert.deepEqual(calls.at(-1), {
      resource,
      from: window?.from ?? null,
      to: window?.to ?? null,
      limit: 10,
      after: null,
      id: null,
    });
    // The cursor continues only for identical bounds.
    const next = await app.inject({
      url: `/api/v1/${resource}?${new URLSearchParams({ ...window, page_token: page.next_page_token ?? '' }).toString()}`,
      headers,
    });
    assert.equal(next.statusCode, 200, resource);
    assert.equal(calls.at(-1)?.after, ids[0]);
  }
  const routines = await app.inject({ url: '/api/v1/routines', headers });
  const token = routines.json<{ next_page_token: string }>().next_page_token;
  assert.equal(
    (
      await app.inject({
        url: '/api/v1/programs?page_token=' + token,
        headers,
      })
    ).statusCode,
    400,
  );
});

void test('AI read routes reject malformed or mismatched query shapes before storage', async (t) => {
  const { app, calls } = await fixture();
  t.after(() => app.close());
  const long = { from: '2026-01-01T00:00:00Z', to: '2026-06-01T00:00:00Z' };
  for (const url of [
    '/api/v1/context?limit=1',
    '/api/v1/context?' + new URLSearchParams(instant).toString(),
    '/api/v1/programs?' + new URLSearchParams(instant).toString(),
    '/api/v1/routines?limit=101',
    '/api/v1/routines?limit=0',
    '/api/v1/routines?page_token=bad%20token',
    '/api/v1/health?' + new URLSearchParams(instant).toString(),
    '/api/v1/water?' + new URLSearchParams(civil).toString(),
    '/api/v1/fasting?' + new URLSearchParams(long).toString(),
    '/api/v1/food_logs?from=' + instant.from,
    '/api/v1/food_logs?' +
      new URLSearchParams({ ...instant, extra: '1' }).toString(),
    '/api/v1/programs/' + ids[0],
  ]) {
    const response = await app.inject({ url, headers });
    assert.ok(
      response.statusCode === 400 || response.statusCode === 404,
      `${url} ${String(response.statusCode)}`,
    );
  }
  assert.equal(calls.length, 0);
});

void test('invalid storage pages fail closed', async (t) => {
  for (const respond of [
    () => ({ items: [{ ...items.water, version: 0 }], has_more: false }),
    () => ({ items: [{ ...items.water, amount_ml: '500' }], has_more: false }),
    () => ({ items: [{ ...items.water, id: 'x' }], has_more: false }),
    () => ({ items: [items.water], has_more: true }),
  ]) {
    const { app } = await fixture({}, respond);
    t.after(() => app.close());
    const response = await app.inject({
      url: '/api/v1/water?' + new URLSearchParams(instant).toString(),
      headers,
    });
    assert.equal(response.statusCode, 500);
    assert.equal(
      response.json<{ error: { code: string } }>().error.code,
      'invalid_semantic_store_response',
    );
    assert.equal(response.body.includes('500'), false);
  }
  const { app } = await fixture({}, () => ({ ...context, units: 'metric' }));
  t.after(() => app.close());
  assert.equal(
    (await app.inject({ url: '/api/v1/context', headers })).statusCode,
    500,
  );
});

void test('decoders copy declared fields and enforce types', () => {
  assert.deepEqual(waterDecoder({ ...items.water, ...internal }), items.water);
  const routine = items.routines;
  assert.ok(routine);
  const exercise = (routine.exercises as Record<string, unknown>[])[0];
  const set = (exercise?.sets as Record<string, unknown>[])[0];
  assert.deepEqual(
    routineDecoder({
      ...routine,
      ...internal,
      exercises: [
        { ...exercise, legacy_id: 9, sets: [{ ...set, legacy_id: 9 }] },
      ],
    }),
    routine,
  );
  for (const [decode, value] of [
    [healthSummaryDecoder, { ...items.health, date: '2026-02-30' }],
    [healthActivityDecoder, { ...items.health_activities, started_at: 'now' }],
    [programDecoder, { ...items.programs, active: 'yes' }],
    [foodLogDecoder, { ...items.food_logs, energy_kcal: null }],
    [fastingDecoder, { ...items.fasting, version: 1.5 }],
    [waterDecoder, { ...items.water, version: undefined }],
    [contextDecoder, { ...context, program: { ...context.program, id: 7 } }],
  ] as const)
    assert.throws(() => decode(value), TypeError);
  const decoded = contextDecoder(context);
  assert.equal('email' in decoded, false);
  assert.equal(decoded.training?.max_heart_rate_bpm, 190);
});

void test('a connected assistant sees goals only with permission for that data', async (t) => {
  const full = {
    ...context,
    nutrition_targets: {
      mode: 'static',
      goal_direction: 'maintain',
      goal_pace: 'moderate',
      start_date: null,
      end_date: null,
      same_every_day: true,
      days: [
        {
          day_index: 0,
          energy_kcal: 2400,
          protein_g: 150,
          carbs_g: null,
          fat_g: null,
        },
      ],
    },
  };
  const assistant: AuthenticatedPrincipal = {
    subject: 'aaaaaaaa-2222-4333-8444-555555555555',
    accessToken: '',
    delegation: {
      issuer: 'https://saker.fit/mcp',
      audience: 'https://api.saker.fit/api/v1',
      clientId: 'saker_website',
    },
  };
  const read = async (
    principal: AuthenticatedPrincipal,
    me: () => Promise<unknown>,
  ) => {
    const app = await buildApp({
      config,
      authVerifier: { verifyBearerToken: () => Promise.resolve(principal) },
      store: new UnavailableSyncStore(),
      semanticStore: { read: () => Promise.resolve(full), me },
    });
    t.after(() => app.close());
    const response = await app.inject({ url: '/api/v1/context', headers });
    assert.equal(response.statusCode, 200);
    const body = response.json<Record<string, unknown>>();
    // The shape stays what every client expects.
    assert.doesNotThrow(() => contextDecoder(body));
    assert.equal(body.time_zone, 'America/Phoenix');
    return [body.weight_goal !== null, body.nutrition_targets !== null];
  };
  for (const [permissions, expected] of [
    [['profile:read'], [false, false]],
    [
      ['profile:read', 'weight:write', 'nutrition:write'],
      [false, false],
    ],
    [
      ['profile:read', 'weight:read'],
      [true, false],
    ],
    [
      ['profile:read', 'nutrition:read'],
      [false, true],
    ],
    [
      ['profile:read', 'weight:read', 'nutrition:read'],
      [true, true],
    ],
    ['weight:read', [false, false]],
  ] as const)
    assert.deepEqual(
      await read(assistant, () => Promise.resolve({ id: owner, permissions })),
      expected,
    );
  assert.deepEqual(
    await read(assistant, () => Promise.reject(new Error('down'))),
    [false, false],
  );
  // The athlete's own app and website keep both.
  assert.deepEqual(
    await read({ subject: owner, accessToken: 'first' }, () =>
      Promise.reject(new Error('not asked')),
    ),
    [true, true],
  );
});

void test('delegated AI reads pass the resource to the scope-checked executor', async () => {
  const executed: unknown[] = [];
  const store = new SemanticConnectStore(
    {
      read: () => Promise.reject(new Error('first-party path used')),
    },
    {
      callAnonymous: () => Promise.reject(new Error('unexpected')),
      callAuthenticated: () => Promise.reject(new Error('unexpected')),
    },
    {
      execute: (_principal, action, body) => {
        executed.push({ action, body });
        return Promise.resolve(context);
      },
    },
  );
  const read: SemanticRead = {
    resource: 'context',
    from: null,
    to: null,
    after: null,
    limit: 1,
    id: null,
  };
  await store.read(
    {
      subject: owner,
      accessToken: 'token',
      delegation: {
        issuer: 'https://saker.fit/mcp',
        audience: 'https://api.saker.fit/api/v1',
        clientId: 'saker_website',
      },
    },
    read,
  );
  assert.deepEqual(executed, [{ action: 'read', body: read }]);
});

void test('client exposes each AI read behind its capability', async (t) => {
  const { app } = await fixture();
  t.after(() => app.close());
  const paths: string[] = [];
  const client = new SakerClient({
    origin: 'https://saker.test',
    expectedInstanceId: instanceId,
    expectedAuthIssuer: issuer,
    accessToken: () => bearer,
    fetch: async (input, init) => {
      const url = new URL(
        input instanceof Request ? input.url : input.toString(),
      );
      paths.push(url.pathname + url.search);
      const response = await app.inject({
        url: url.pathname + url.search,
        headers: Object.fromEntries(new Headers(init?.headers)),
      });
      return new Response(response.body, {
        status: response.statusCode,
        headers: response.headers as Record<string, string>,
      });
    },
  });
  assert.equal((await client.context()).time_zone, 'America/Phoenix');
  assert.equal((await client.health(civil)).items[0]?.steps, 9000);
  assert.equal(
    (await client.healthActivities(instant)).items[0]?.type,
    'running',
  );
  assert.equal((await client.programs()).items[0]?.week_count, 7);
  const routines = await client.routines({ limit: 5 });
  assert.equal(routines.items[0]?.exercises[0]?.name, 'Bench press');
  assert.equal(
    (await client.routines({ page_token: routines.next_page_token ?? '' }))
      .has_more,
    false,
  );
  assert.equal((await client.foodLogs(instant)).items[0]?.energy_kcal, 300);
  assert.equal((await client.water(instant)).items[0]?.amount_ml, 500);
  assert.equal((await client.fasting(instant)).items[0]?.active, true);
  assert.ok(paths.includes('/api/v1/routines?limit=5'));
  assert.ok(
    paths.includes(
      '/api/v1/health_activities?' + new URLSearchParams(instant).toString(),
    ),
  );
  const requests = paths.length;
  await assert.rejects(client.health(instant), SakerClientError);
  await assert.rejects(client.water(civil), SakerClientError);
  await assert.rejects(client.programs({ limit: 101 }), SakerClientError);
  assert.equal(paths.length, requests);

  const { app: disabled } = await fixture({ aiReadsEnabled: false });
  t.after(() => disabled.close());
  const legacy = new SakerClient({
    origin: 'https://saker.test',
    expectedInstanceId: instanceId,
    expectedAuthIssuer: issuer,
    accessToken: () => bearer,
    fetch: async (input) => {
      const url = new URL(
        input instanceof Request ? input.url : input.toString(),
      );
      const response = await disabled.inject({ url: url.pathname });
      return new Response(response.body, {
        status: response.statusCode,
        headers: response.headers as Record<string, string>,
      });
    },
  });
  await assert.rejects(
    legacy.context(),
    (error: unknown) =>
      error instanceof SakerClientError &&
      error.code === 'unsupported_capability',
  );
});
