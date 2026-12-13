import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SignJWT, generateKeyPair, exportJWK } from 'jose';
import { buildApp } from '../src/app.js';
import { SupabaseAuthVerifier } from '../src/auth.js';
import type { SakerApiConfig } from '../src/config.js';
import { loadConfig } from '../src/config.js';
import { UnavailableSyncStore } from '../src/store.js';
import {
  createPostgrestProgressionStore,
  type ProgressionEventsQuery,
  type ProgressionStore,
} from '../src/progression.js';
import {
  progressionSummaryDecoder,
  xpEventDecoder,
  xpEventsPageDecoder,
} from '../client/src/contracts.js';
import {
  SakerApiError,
  SakerClient,
  SakerClientError,
} from '../client/src/index.js';

const owner = '11111111-2222-4333-8444-555555555555';
const instanceId = '99999999-8888-4777-8666-555555555555';
const issuer = 'https://project.supabase.co/auth/v1';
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
  progressionEnabled: true,
};
const pair = await generateKeyPair('ES256');
const jwk = await exportJWK(pair.publicKey);
const verifier = new SupabaseAuthVerifier(config, {
  fetch: () =>
    Promise.resolve(
      Response.json({ keys: [{ ...jwk, kid: 'test', alg: 'ES256' }] }),
    ),
});
async function sign(claims: Record<string, unknown> = {}): Promise<string> {
  return new SignJWT({ role: 'authenticated', is_anonymous: false, ...claims })
    .setProtectedHeader({ alg: 'ES256', kid: 'test' })
    .setSubject(owner)
    .setIssuer(issuer)
    .setAudience('authenticated')
    .setExpirationTime('5m')
    .sign(pair.privateKey);
}
const bearer = await sign();
const headers = { authorization: 'Bearer ' + bearer };

const track = (xp: number, level: number) => ({
  xp,
  level,
  level_start_xp: 100,
  next_level_xp: 300,
  xp_into_level: xp - 100,
  xp_to_next_level: 300 - xp,
  level_progress: 0.495,
});
const event = {
  id: 1229,
  source_kind: 'activity',
  source_ref: 'health_activity:4711',
  track: 'run',
  xp: 101,
  ranked: true,
  evidence_class: 'device',
  occurred_at: '2026-11-11T12:49:00+00:00',
  local_day: '2026-11-11',
  rule_version: 1,
  title: 'Run',
  details: {
    title: 'Run',
    sport: 'run',
    source_type: 'health_activity',
    source_id: '4711',
    distance_m: 8400.0,
    duration_s: 2700,
    base_xp: 84.0,
    hr_bonus: 0.2,
    multiplier: 1.0,
  },
};
const badgeEvent = {
  ...event,
  id: 1228,
  source_kind: 'badge_tier',
  source_ref: 'badge_tier:run_5k:0',
  track: 'general',
  xp: 25,
  ranked: false,
  evidence_class: null,
  details: { title: '5K Finisher', badge_key: 'run_5k', tier_index: 0 },
};
const ready = {
  schema_version: 1,
  status: 'ready',
  queued: false,
  rule_version: 1,
  total_xp: 199,
  xp: 199,
  level: 2,
  level_start_xp: 100,
  next_level_xp: 300,
  xp_into_level: 99,
  xp_to_next_level: 101,
  level_progress: 0.495,
  title: 'Eyas',
  title_key: 'eyas',
  tracks: {
    run: track(139, 2),
    ride: { ...track(100, 1), xp: 0 },
    strength: track(100, 1),
    move: track(110, 1),
  },
  general_xp: 50,
  ranked_xp_week: 111,
  ranked_xp_30d: 111,
  this_week: {
    week_start: '2026-11-09',
    xp: 199,
    ranked_xp: 111,
    active_days: 3,
    by_track: { run: 139, ride: 0, strength: 0, move: 10, general: 50 },
    by_source: {
      activity: 124,
      badge_tier: 25,
      passport_event: 0,
      personal_record: 0,
      weekly_consistency: 50,
      planned_workout: 0,
    },
  },
  consistency: {
    current_week_met: true,
    streak_weeks: 1,
    rest_passes_used: 0,
    min_active_days: 3,
  },
  badges: { earned_tiers: 1, total_tiers: 55 },
  next_badges: [
    {
      badge_key: 'run_10k',
      badge_name: '10K',
      tier_index: 0,
      title: '10K Finisher',
      rarity: 'uncommon',
      threshold: 10000,
      unit: 'meters',
      value: 8400,
      progress: 0.84,
      xp: 50,
    },
  ],
  recent_events: [event, badgeEvent],
  first_computed_at: '2026-11-11T17:49:06.218596+00:00',
  updated_at: '2026-11-11T17:49:06.218596+00:00',
  last_computed_at: '2026-11-11T17:49:06.218596+00:00',
};
const pending = {
  schema_version: 1,
  status: 'pending',
  queued: true,
  rule_version: 1,
};
const eventsPage = {
  schema_version: 1,
  events: [event, badgeEvent],
  next_cursor: {
    before_occurred_at: '2026-11-11T12:49:00+00:00',
    before_id: 1228,
  },
};

type Call =
  | { kind: 'summary'; recentLimit: number; token: string }
  | { kind: 'events'; query: ProgressionEventsQuery; token: string };

async function fixture(
  overrides: Partial<SakerApiConfig> = {},
  respond: {
    summary?: (recentLimit: number) => unknown;
    events?: () => unknown;
  } = {},
  withStore = true,
) {
  const calls: Call[] = [];
  const store: ProgressionStore = {
    summary(principal, recentLimit) {
      calls.push({
        kind: 'summary',
        recentLimit,
        token: principal.accessToken,
      });
      // Like the RPC, return at most recentLimit recent events.
      return Promise.resolve(
        (
          respond.summary ??
          ((limit: number) => ({
            ...ready,
            recent_events: ready.recent_events.slice(0, limit),
          }))
        )(recentLimit),
      );
    },
    events(principal, query) {
      calls.push({ kind: 'events', query, token: principal.accessToken });
      return Promise.resolve((respond.events ?? (() => eventsPage))());
    },
  };
  const app = await buildApp({
    config: { ...config, ...overrides },
    authVerifier: verifier,
    store: new UnavailableSyncStore(),
    ...(withStore ? { progressionStore: store } : {}),
  });
  return { app, calls };
}

function errorCode(response: { json: () => unknown }): string {
  return (response.json() as { error: { code: string } }).error.code;
}

void test('SAKER_PROGRESSION_ENABLED defaults off and accepts only true or false', () => {
  const env = {
    SAKER_INSTANCE_ID: instanceId,
    SAKER_CANONICAL_ORIGIN: 'https://saker.test',
    SAKER_API_BASE_URI: 'https://saker.test/api/v1',
    SAKER_AUTH_ISSUER: issuer,
    SAKER_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    SAKER_TRUST_PROXY_CIDRS: 'none',
  };
  assert.equal(loadConfig(env).progressionEnabled, false);
  assert.equal(
    loadConfig({ ...env, SAKER_PROGRESSION_ENABLED: 'true' })
      .progressionEnabled,
    true,
  );
  assert.throws(() => loadConfig({ ...env, SAKER_PROGRESSION_ENABLED: 'yes' }));
});

void test('progression_v1 is advertised only when enabled with a store', async (t) => {
  for (const [overrides, withStore, expected] of [
    [{}, true, true],
    [{ progressionEnabled: false }, true, false],
    [{}, false, false],
  ] as const) {
    const { app } = await fixture(overrides, {}, withStore);
    t.after(() => app.close());
    for (const url of ['/.well-known/saker', '/api/v1/instance']) {
      const { capabilities } = (await app.inject({ url })).json<{
        capabilities: string[];
      }>();
      assert.equal(capabilities.includes('progression_v1'), expected, url);
    }
  }
});

void test('progression routes are unavailable until enabled and never reach storage', async (t) => {
  for (const [overrides, withStore] of [
    [{ progressionEnabled: false }, true],
    [{}, false],
  ] as const) {
    const { app, calls } = await fixture(overrides, {}, withStore);
    t.after(() => app.close());
    for (const url of ['/api/v1/progression', '/api/v1/progression/events']) {
      const response = await app.inject({ url, headers });
      assert.equal(response.statusCode, 503, url);
      assert.equal(errorCode(response), 'capability_unavailable');
    }
    assert.equal(calls.length, 0);
  }
});

void test('progression routes require the athlete session', async (t) => {
  const { app, calls } = await fixture();
  t.after(() => app.close());
  for (const url of ['/api/v1/progression', '/api/v1/progression/events']) {
    const anonymous = await app.inject({ url });
    assert.equal(anonymous.statusCode, 401, url);
    const forged = await app.inject({
      url,
      headers: { authorization: 'Bearer not-a-jwt' },
    });
    assert.equal(forged.statusCode, 401, url);
  }
  // A third-party (OAuth client) token is refused: progression is first party.
  const external = await sign({
    client_id: 'third_party',
    saker_scopes: ['profile:read'],
  });
  const response = await app.inject({
    url: '/api/v1/progression',
    headers: { authorization: 'Bearer ' + external },
  });
  assert.equal(response.statusCode, 403);
  assert.equal(errorCode(response), 'insufficient_scope');
  assert.equal(calls.length, 0);
});

void test('summary passes the RPC body through with the caller JWT', async (t) => {
  const extra = { ...ready, future_field: { kept: true } };
  const { app, calls } = await fixture(
    {},
    {
      summary: (limit) => ({
        ...extra,
        recent_events: extra.recent_events.slice(0, limit),
      }),
    },
  );
  t.after(() => app.close());
  const response = await app.inject({ url: '/api/v1/progression', headers });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(response.json(), extra);
  assert.deepEqual(calls, [
    { kind: 'summary', recentLimit: 20, token: bearer },
  ]);
  for (const [search, expected] of [
    ['?recent_limit=0', 0],
    ['?recent_limit=100', 100],
    ['?recent_limit=5', 5],
  ] as const) {
    const limited = await app.inject({
      url: '/api/v1/progression' + search,
      headers,
    });
    assert.equal(limited.statusCode, 200, search);
    assert.equal(
      (calls.at(-1) as { recentLimit: number }).recentLimit,
      expected,
    );
  }
});

void test('summary returns the pending status as an empty state, not an error', async (t) => {
  const { app } = await fixture({}, { summary: () => pending });
  t.after(() => app.close());
  const response = await app.inject({ url: '/api/v1/progression', headers });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), pending);
});

void test('events forward the keyset cursor, limit and include_zero', async (t) => {
  const { app, calls } = await fixture();
  t.after(() => app.close());
  const first = await app.inject({
    url: '/api/v1/progression/events',
    headers,
  });
  assert.equal(first.statusCode, 200);
  assert.equal(first.headers['cache-control'], 'no-store');
  assert.deepEqual(first.json(), eventsPage);
  assert.deepEqual(calls.at(-1), {
    kind: 'events',
    token: bearer,
    query: {
      beforeOccurredAt: null,
      beforeId: null,
      limit: 50,
      includeZero: false,
    },
  });
  const search = new URLSearchParams({
    before_occurred_at: '2026-11-11T12:49:00+00:00',
    before_id: '1228',
    limit: '200',
    include_zero: 'true',
  }).toString();
  const next = await app.inject({
    url: '/api/v1/progression/events?' + search,
    headers,
  });
  assert.equal(next.statusCode, 200);
  assert.deepEqual(calls.at(-1), {
    kind: 'events',
    token: bearer,
    query: {
      beforeOccurredAt: '2026-11-11T12:49:00+00:00',
      beforeId: 1228,
      limit: 200,
      includeZero: true,
    },
  });
});

void test('malformed progression queries are rejected before storage', async (t) => {
  const { app, calls } = await fixture();
  t.after(() => app.close());
  for (const url of [
    '/api/v1/progression?recent_limit=101',
    '/api/v1/progression?recent_limit=-1',
    '/api/v1/progression?recent_limit=1.5',
    '/api/v1/progression?limit=5',
    '/api/v1/progression?recent_limit=1&recent_limit=2',
    // Half a cursor (the RPC would raise 22023).
    '/api/v1/progression/events?before_id=1228',
    '/api/v1/progression/events?before_occurred_at=2026-11-11T12%3A49%3A00Z',
    '/api/v1/progression/events?before_occurred_at=yesterday&before_id=1',
    '/api/v1/progression/events?before_occurred_at=2026-02-30T00%3A00%3A00Z&before_id=1',
    '/api/v1/progression/events?before_occurred_at=0000-01-01T00%3A00%3A00Z&before_id=1',
    '/api/v1/progression/events?before_occurred_at=2026-11-11T12%3A49%3A00Z&before_id=0',
    '/api/v1/progression/events?before_occurred_at=2026-11-11T12%3A49%3A00Z&before_id=x',
    // An unencoded '+' offset decodes to a space and is refused.
    '/api/v1/progression/events?before_occurred_at=2026-11-11T12:49:00+00:00&before_id=1',
    '/api/v1/progression/events?limit=0',
    '/api/v1/progression/events?limit=201',
    '/api/v1/progression/events?include_zero=1',
    '/api/v1/progression/events?page_token=abc',
  ]) {
    const response = await app.inject({ url, headers });
    assert.equal(response.statusCode, 400, url);
    assert.equal(errorCode(response), 'invalid_request', url);
  }
  assert.equal(calls.length, 0);
});

void test('invalid storage replies fail closed', async (t) => {
  // More recent events than requested is a storage contract violation.
  {
    const { app } = await fixture({}, { summary: () => ready });
    t.after(() => app.close());
    const response = await app.inject({
      url: '/api/v1/progression?recent_limit=1',
      headers,
    });
    assert.equal(response.statusCode, 500);
  }
  for (const summary of [
    () => ({ ...ready, schema_version: 2 }),
    () => ({ ...ready, status: 'unknown' }),
    () => ({ ...ready, level: '2' }),
    () => ({ ...pending, queued: 'yes' }),
    () => [ready],
    () => ({ ...ready, recent_events: [{ ...event, id: 'x' }] }),
  ]) {
    const { app } = await fixture({}, { summary });
    t.after(() => app.close());
    const response = await app.inject({ url: '/api/v1/progression', headers });
    assert.equal(response.statusCode, 500);
    assert.equal(errorCode(response), 'invalid_semantic_store_response');
  }
  for (const events of [
    () => ({ ...eventsPage, events: 'none' }),
    () => ({ ...eventsPage, next_cursor: { before_id: 1 } }),
    () => ({ ...eventsPage, schema_version: undefined }),
    () => ({ ...eventsPage, events: [{ ...event, details: [] }] }),
  ]) {
    const { app } = await fixture({}, { events });
    t.after(() => app.close());
    const response = await app.inject({
      url: '/api/v1/progression/events',
      headers,
    });
    assert.equal(response.statusCode, 500);
    assert.equal(errorCode(response), 'invalid_semantic_store_response');
  }
  // Oversized pages are refused too.
  const { app } = await fixture({}, { events: () => eventsPage });
  t.after(() => app.close());
  assert.equal(
    (await app.inject({ url: '/api/v1/progression/events?limit=1', headers }))
      .statusCode,
    500,
  );
});

function postgrestFetch(
  status: number,
  body: unknown,
  seen: { url: string; init: RequestInit }[] = [],
) {
  return (input: string | URL, init: RequestInit) => {
    seen.push({ url: input.toString(), init });
    return Promise.resolve(
      new Response(body === undefined ? null : JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
}

void test('PostgREST store calls the progression RPCs with the user JWT', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const store = createPostgrestProgressionStore({
    restUrl: 'https://project.supabase.co/rest/v1/',
    publishableKey: 'sb_publishable_test',
    fetch: postgrestFetch(200, ready, seen),
  });
  const principal = { subject: owner, accessToken: bearer };
  assert.deepEqual(await store.summary(principal, 20), ready);
  await store.events(principal, {
    beforeOccurredAt: '2026-11-11T12:49:00+00:00',
    beforeId: 1228,
    limit: 50,
    includeZero: false,
  });
  assert.deepEqual(
    seen.map((call) => call.url),
    [
      'https://project.supabase.co/rest/v1/rpc/get_my_progression',
      'https://project.supabase.co/rest/v1/rpc/get_my_xp_events',
    ],
  );
  for (const call of seen) {
    const callHeaders = call.init.headers as Record<string, string>;
    assert.equal(callHeaders.Authorization, 'Bearer ' + bearer);
    assert.equal(callHeaders.apikey, 'sb_publishable_test');
  }
  assert.deepEqual(JSON.parse(seen[0]?.init.body as string), {
    p_recent_limit: 20,
  });
  assert.deepEqual(JSON.parse(seen[1]?.init.body as string), {
    p_before_occurred_at: '2026-11-11T12:49:00+00:00',
    p_before_id: 1228,
    p_limit: 50,
    p_include_zero: false,
  });
});

void test('a database without the progression RPCs maps to progression_unavailable', async (t) => {
  for (const [status, body] of [
    [404, { code: 'PGRST202', message: 'Could not find the function' }],
    [404, { code: '42883', message: 'function does not exist' }],
    [400, { code: '42883', message: 'function does not exist' }],
    [404, {}],
  ] as const) {
    const app = await buildApp({
      config,
      authVerifier: verifier,
      store: new UnavailableSyncStore(),
      progressionStore: createPostgrestProgressionStore({
        restUrl: 'https://project.supabase.co/rest/v1/',
        publishableKey: 'sb_publishable_test',
        fetch: postgrestFetch(status, body),
      }),
    });
    t.after(() => app.close());
    for (const url of ['/api/v1/progression', '/api/v1/progression/events']) {
      const response = await app.inject({ url, headers });
      assert.equal(response.statusCode, 501, `${url} ${JSON.stringify(body)}`);
      const error = response.json<{
        error: { code: string; failure_kind: string };
      }>().error;
      assert.equal(error.code, 'progression_unavailable');
      assert.equal(error.failure_kind, 'permanent_request');
    }
  }
  // Other storage failures keep their existing meanings.
  for (const [status, body, expected] of [
    [503, { code: 'PGRST001' }, 503],
    [401, { code: 'PGRST301' }, 401],
    [403, { code: '42501' }, 403],
    [400, { code: '22023' }, 400],
  ] as const) {
    const app = await buildApp({
      config,
      authVerifier: verifier,
      store: new UnavailableSyncStore(),
      progressionStore: createPostgrestProgressionStore({
        restUrl: 'https://project.supabase.co/rest/v1/',
        publishableKey: 'sb_publishable_test',
        fetch: postgrestFetch(status, body),
      }),
    });
    t.after(() => app.close());
    const response = await app.inject({ url: '/api/v1/progression', headers });
    assert.equal(response.statusCode, expected, JSON.stringify(body));
  }
});

void test('client decoders ignore unknown keys and keep details loose', () => {
  const decoded = progressionSummaryDecoder({ ...ready, future_field: 1 });
  assert.equal('future_field' in decoded, false);
  assert.equal(decoded.status, 'ready');
  assert.equal(decoded.tracks.run.level, 2);
  assert.equal(decoded.this_week.by_source.weekly_consistency, 50);
  assert.deepEqual(decoded.recent_events[0]?.details, event.details);
  assert.deepEqual(
    progressionSummaryDecoder({ ...pending, extra: true }),
    pending,
  );
  const withNewDetail = xpEventDecoder({
    ...event,
    details: { ...event.details, new_key: 'kept' },
    internal: 'dropped',
  });
  assert.equal(withNewDetail.details.new_key, 'kept');
  assert.equal('internal' in withNewDetail, false);
  assert.deepEqual(xpEventDecoder({ ...event, details: null }).details, {});
  assert.equal(
    xpEventsPageDecoder({ ...eventsPage, next_cursor: null }).next_cursor,
    null,
  );
  for (const [decode, value] of [
    [progressionSummaryDecoder, { ...ready, schema_version: 2 }],
    [progressionSummaryDecoder, { ...ready, level: 2.5 }],
    [progressionSummaryDecoder, { ...pending, status: 'later' }],
    [progressionSummaryDecoder, null],
    [xpEventDecoder, { ...event, local_day: '2026-02-30' }],
    [xpEventDecoder, { ...event, details: [] }],
    [xpEventsPageDecoder, { ...eventsPage, next_cursor: { before_id: 1 } }],
  ] as const)
    assert.throws(() => (decode as (v: unknown) => unknown)(value), TypeError);
});

function clientFor(
  app: Awaited<ReturnType<typeof fixture>>['app'],
  paths: string[],
) {
  return new SakerClient({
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
}

void test('client reads progression behind progression_v1', async (t) => {
  const { app, calls } = await fixture();
  t.after(() => app.close());
  const paths: string[] = [];
  const client = clientFor(app, paths);
  const summary = await client.progression();
  assert.equal(summary.status, 'ready');
  await client.progression({ recent_limit: 0 });
  const page = await client.progressionEvents({ limit: 2, include_zero: true });
  assert.equal(page.events[1]?.evidence_class, null);
  assert.ok(page.next_cursor);
  await client.progressionEvents({ ...page.next_cursor, limit: 2 });
  assert.deepEqual(calls.at(-1), {
    kind: 'events',
    token: bearer,
    query: {
      beforeOccurredAt: '2026-11-11T12:49:00+00:00',
      beforeId: 1228,
      limit: 2,
      includeZero: false,
    },
  });
  assert.ok(paths.includes('/api/v1/progression'));
  assert.ok(paths.includes('/api/v1/progression?recent_limit=0'));
  assert.ok(
    paths.includes(
      '/api/v1/progression/events?before_occurred_at=2026-11-11T12%3A49%3A00%2B00%3A00&before_id=1228&limit=2',
    ),
  );
  const requests = paths.length;
  assert.throws(
    () => client.progression({ recent_limit: 101 }),
    SakerClientError,
  );
  assert.throws(
    () => client.progressionEvents({ before_id: 1 }),
    SakerClientError,
  );
  assert.throws(
    () => client.progressionEvents({ limit: 201 }),
    SakerClientError,
  );
  assert.equal(paths.length, requests);

  const { app: disabled } = await fixture({ progressionEnabled: false });
  t.after(() => disabled.close());
  await assert.rejects(
    clientFor(disabled, []).progression(),
    (error: unknown) =>
      error instanceof SakerClientError &&
      error.code === 'unsupported_capability',
  );
});

void test('client surfaces progression_unavailable as a typed API error', async (t) => {
  const app = await buildApp({
    config,
    authVerifier: verifier,
    store: new UnavailableSyncStore(),
    progressionStore: createPostgrestProgressionStore({
      restUrl: 'https://project.supabase.co/rest/v1/',
      publishableKey: 'sb_publishable_test',
      fetch: postgrestFetch(404, { code: 'PGRST202' }),
    }),
  });
  t.after(() => app.close());
  await assert.rejects(
    clientFor(app, []).progression(),
    (error: unknown) =>
      error instanceof SakerApiError &&
      error.status === 501 &&
      error.code === 'progression_unavailable' &&
      error.failureKind === 'permanent_request',
  );
});
