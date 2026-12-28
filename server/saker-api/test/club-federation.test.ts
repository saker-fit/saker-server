// Clubs across servers (club-federation.ts and its routes in app.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';

import { buildApp } from '../src/app.js';
import { SupabaseAuthVerifier } from '../src/auth.js';
import {
  boundClubAnswer,
  clubFederationCapability,
  clubServerOrigin,
  createClubFederationWorker,
  type ClubFederationWorker,
} from '../src/club-federation.js';
import type { SakerApiConfig } from '../src/config.js';
import type {
  FederationFunction,
  FollowFederationDatabase,
  JsonExchange,
  JsonTransport,
} from '../src/follow-federation.js';
import { UnavailableSyncStore } from '../src/store.js';

const settings = Object.freeze({
  enabled: true,
  origin: 'https://a.example',
  intervalMilliseconds: 30_000,
  allowPrivate: false,
});

interface Call {
  readonly url: string;
  readonly body: Record<string, unknown>;
}

function recorder(answer: (call: Call) => JsonExchange): {
  readonly calls: Call[];
  readonly transport: JsonTransport;
} {
  const calls: Call[] = [];
  return {
    calls,
    transport: (url, options) => {
      const call: Call = {
        url: url.toString(),
        body:
          options.body === undefined
            ? {}
            : (JSON.parse(options.body) as Record<string, unknown>),
      };
      calls.push(call);
      return Promise.resolve(answer(call));
    },
  };
}

interface DatabaseCall {
  readonly name: FederationFunction;
  readonly parameters: Record<string, unknown>;
}

function database(answers: Partial<Record<FederationFunction, unknown>>): {
  readonly calls: DatabaseCall[];
  readonly database: FollowFederationDatabase;
} {
  const calls: DatabaseCall[] = [];
  return {
    calls,
    database: {
      call(name, parameters) {
        calls.push({ name, parameters });
        return Promise.resolve(
          answers[name] ?? (name.startsWith('club_worker_') ? [] : null),
        );
      },
      close: () => Promise.resolve(),
    },
  };
}

const discovery = (capabilities: string[]) => ({
  canonical_origin: 'https://b.example',
  api_base_uri: 'https://api.b.example/api/v1',
  capabilities,
});

const token = 'c'.repeat(64);
const clubId = '0b0b0b0b-1111-4222-8333-444444444444';
const memberId = '11111111-2222-4333-8444-555555555555';

void test('a server address as typed becomes an origin, never this server or an address', () => {
  assert.equal(
    clubServerOrigin('Saker.Fit', 'https://a.example'),
    'https://saker.fit',
  );
  assert.equal(
    clubServerOrigin(' https://b.example/ ', 'https://a.example'),
    'https://b.example',
  );
  assert.equal(
    clubServerOrigin('b.example:443', 'https://a.example'),
    'https://b.example',
  );
  assert.equal(clubServerOrigin('a.example', 'https://a.example'), undefined);
  assert.equal(clubServerOrigin('10.0.0.1', 'https://a.example'), undefined);
  assert.equal(clubServerOrigin('localhost', 'https://a.example'), undefined);
  assert.equal(
    clubServerOrigin('b.example/path', 'https://a.example'),
    undefined,
  );
  assert.equal(
    clubServerOrigin('b.example', 'http://a.test:8080'),
    'http://b.example',
  );
});

void test('answers from a club server are bounded and carry links only to that server', () => {
  const deep: Record<string, unknown> = {};
  let cursor = deep;
  for (let level = 0; level < 10; level += 1) {
    const next: Record<string, unknown> = {};
    cursor.next = next;
    cursor = next;
  }
  const bounded = boundClubAnswer(
    {
      name: 'x'.repeat(5000),
      avatar_url: 'https://evil.example/a.png',
      image: 'https://b.example/ok.png',
      deep,
      count: Number.POSITIVE_INFINITY,
    },
    'https://b.example',
  ) as Record<string, unknown>;
  assert.equal((bounded.name as string).length, 4000);
  assert.equal(bounded.avatar_url, null);
  assert.equal(bounded.image, 'https://b.example/ok.png');
  assert.equal(bounded.count, null);
  assert.ok(
    !JSON.stringify(bounded).includes(
      '"next":{"next":{"next":{"next":{"next":{"next":{"next"',
    ),
  );
});

void test('a new membership is delivered, then checked with consenting totals', async () => {
  const remote = recorder((call) => {
    if (call.url.endsWith('/.well-known/saker'))
      return { status: 200, body: discovery([clubFederationCapability]) };
    if (call.url.endsWith('/club-federation/request-join'))
      return { status: 200, body: { result: { ok: true } } };
    if (call.url.endsWith('/club-federation/sync'))
      return {
        status: 200,
        body: {
          result: {
            status: 'member',
            share_activity: true,
            club: { name: 'Far' },
          },
        },
      };
    return { status: 404, body: null };
  });
  const db = database({
    club_worker_memberships: [
      {
        membership_id: 'm1',
        status: 'requesting',
        token,
        origin: 'https://b.example',
        club_id: clubId,
        member: 'alice',
        member_id: memberId,
        display_name: 'Alice',
        invite_code: null,
        share_activity: true,
        totals: null,
      },
      {
        membership_id: 'm2',
        status: 'member',
        token: 'd'.repeat(64),
        origin: 'https://b.example',
        club_id: clubId,
        member: 'alice',
        member_id: memberId,
        display_name: 'Alice',
        invite_code: null,
        share_activity: true,
        totals: {
          period_start: '2026-12-01',
          values: { 'distance:run': 5000 },
        },
      },
    ],
  });
  const worker = createClubFederationWorker(settings, {
    database: db.database,
    remote: remote.transport,
  });
  await worker.runOnce();
  const join = remote.calls.find((call) => call.url.endsWith('/request-join'));
  assert.deepEqual(join?.body, {
    p_member: 'alice',
    p_member_id: memberId,
    p_member_origin: 'https://a.example',
    p_display_name: 'Alice',
    p_club_id: clubId,
    p_invite_code: '',
    p_share_activity: true,
    p_token: token,
  });
  const sync = remote.calls.find((call) => call.url.endsWith('/sync'));
  assert.deepEqual(sync?.body.p_totals, {
    period_start: '2026-12-01',
    values: { 'distance:run': 5000 },
  });
  const results = db.calls.filter(
    (call) => call.name === 'club_worker_membership_result',
  );
  assert.deepEqual(
    results.map((call) => call.parameters.p_outcome),
    ['delivered', 'synced'],
  );
  assert.equal(
    (results[1]?.parameters.p_answer as Record<string, unknown>).status,
    'member',
  );
});

void test('a server without clubs across servers is not asked to join', async () => {
  const remote = recorder((call) =>
    call.url.endsWith('/.well-known/saker')
      ? { status: 200, body: discovery(['follow_federation_v1']) }
      : { status: 200, body: { result: { ok: true } } },
  );
  const db = database({
    club_worker_memberships: [
      {
        membership_id: 'm1',
        status: 'requesting',
        token,
        origin: 'https://b.example',
        club_id: clubId,
        member: 'alice',
        member_id: memberId,
        display_name: null,
        invite_code: null,
        share_activity: false,
        totals: null,
      },
    ],
  });
  const worker = createClubFederationWorker(settings, {
    database: db.database,
    remote: remote.transport,
  });
  await worker.runOnce();
  assert.ok(
    !remote.calls.some((call) => call.url.includes('/club-federation/')),
  );
  const result = db.calls.find(
    (call) => call.name === 'club_worker_membership_result',
  );
  assert.equal(result?.parameters.p_outcome, 'failed');
});

void test('a join request is confirmed by calling the joining server back', async () => {
  const remote = recorder((call) => {
    if (call.url.endsWith('/.well-known/saker'))
      return { status: 200, body: discovery([clubFederationCapability]) };
    if (call.url.endsWith('/club-federation/confirm'))
      return { status: 200, body: { result: call.body.p_token === token } };
    return { status: 404, body: null };
  });
  const db = database({});
  const worker = createClubFederationWorker(
    { ...settings, origin: 'https://club.example' },
    { database: db.database, remote: remote.transport },
  );
  worker.checkNow({
    token,
    origin: 'https://b.example',
    member: 'alice',
    member_id: memberId,
    club_id: clubId,
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const confirm = remote.calls.find((call) => call.url.endsWith('/confirm'));
  assert.equal(confirm?.body.p_club_origin, 'https://club.example');
  assert.deepEqual(
    db.calls.find((call) => call.name === 'club_worker_verified')?.parameters,
    { p_token: token, p_confirmed: true },
  );
});

// Routes ---------------------------------------------------------------------------------------
const issuer = 'https://fit.example.com/auth/v1';
const config: SakerApiConfig = {
  apiBaseUri: new URL('https://fit.example.com/api/v1'),
  canonicalOrigin: new URL('https://fit.example.com'),
  authIssuer: new URL(issuer),
  authAudience: 'authenticated',
  host: '127.0.0.1',
  port: 3000,
  instanceId: '99999999-8888-4777-8666-555555555555',
  minimumClientVersion: 1,
  supabasePublishableKey: 'sb_publishable_test',
  syncCanarySubjects: [],
  trustedProxyAddresses: false,
};
const pair = await generateKeyPair('ES256');
const jwk = await exportJWK(pair.publicKey);
const verifier = new SupabaseAuthVerifier(config, {
  fetch: () =>
    Promise.resolve(
      Response.json({ keys: [{ ...jwk, kid: 'test', alg: 'ES256' }] }),
    ),
});
async function bearer(): Promise<string> {
  const jwt = await new SignJWT({ role: 'authenticated', is_anonymous: false })
    .setProtectedHeader({ alg: 'ES256', kid: 'test' })
    .setSubject(memberId)
    .setIssuer(issuer)
    .setAudience('authenticated')
    .setExpirationTime('5m')
    .sign(pair.privateKey);
  return 'Bearer ' + jwt;
}

function fakeWorker(
  answer: (operation: string, parameters: Record<string, unknown>) => unknown,
): {
  readonly asked: {
    origin: string;
    operation: string;
    parameters: Record<string, unknown>;
  }[];
  readonly worker: ClubFederationWorker;
} {
  const asked: {
    origin: string;
    operation: string;
    parameters: Record<string, unknown>;
  }[] = [];
  return {
    asked,
    worker: {
      runOnce: () => Promise.resolve(),
      checkNow: () => undefined,
      ask(origin, operation, parameters) {
        asked.push({ origin, operation, parameters });
        return Promise.resolve(answer(operation, parameters));
      },
      start: () => undefined,
      stop: () => undefined,
    },
  };
}

void test('club federation routes exist only when it is on, and say so in discovery', async () => {
  const db = database({});
  const off = await buildApp({
    config,
    authVerifier: verifier,
    store: new UnavailableSyncStore(),
    followFederation: true,
    followFederationGateway: db.database,
  });
  const on = await buildApp({
    config,
    authVerifier: verifier,
    store: new UnavailableSyncStore(),
    followFederation: true,
    followFederationGateway: db.database,
    clubFederationWorker: fakeWorker(() => null).worker,
    clubFederationOrigin: 'https://fit.example.com',
  });
  try {
    const capabilities = async (app: typeof on) =>
      (await app.inject({ method: 'GET', url: '/.well-known/saker' })).json<{
        capabilities: string[];
      }>().capabilities;
    assert.ok(!(await capabilities(off)).includes(clubFederationCapability));
    assert.ok((await capabilities(on)).includes(clubFederationCapability));
    const sync = {
      method: 'POST' as const,
      url: '/api/v1/club-federation/sync',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        p_token: token,
        p_display_name: '',
        p_totals: {},
      }),
    };
    assert.equal((await off.inject(sync)).statusCode, 404);
    assert.equal((await on.inject(sync)).statusCode, 200);
    assert.deepEqual(db.calls.at(-1), {
      name: 'club_sync',
      parameters: { p_token: token, p_display_name: '', p_totals: {} },
    });
    // Unknown fields and unknown calls never reach the database.
    const before = db.calls.length;
    const bad = await on.inject({
      ...sync,
      url: '/api/v1/club-federation/call',
      payload: JSON.stringify({
        p_token: token,
        p_op: 'delete_club',
        p_args: {},
        p_totals: {},
      }),
    });
    assert.equal(bad.statusCode, 400);
    const extra = await on.inject({
      ...sync,
      payload: JSON.stringify({
        p_token: token,
        p_display_name: '',
        p_totals: {},
        p_user: memberId,
      }),
    });
    assert.equal(extra.statusCode, 400);
    assert.equal(db.calls.length, before);
    // The worker's own functions have no address.
    assert.equal(
      (
        await on.inject({
          ...sync,
          url: '/api/v1/club-federation/worker_memberships',
        })
      ).statusCode,
      404,
    );
  } finally {
    await off.close();
    await on.close();
  }
});

void test('a member reaches their club elsewhere through this server, with consenting totals', async () => {
  const db = database({
    club_viewer_route: {
      token,
      origin: 'https://b.example',
      club_id: clubId,
      status: 'member',
      server: 'b.example',
    },
    club_viewer_totals: {
      period_start: '2026-12-01',
      values: { 'distance:run': 1 },
    },
  });
  const remote = fakeWorker((operation) =>
    operation === 'call'
      ? {
          ok: true,
          result: {
            club: { name: 'Far', avatar_url: 'https://evil.example/x' },
            membership: { share_activity: true },
          },
        }
      : null,
  );
  const app = await buildApp({
    config,
    authVerifier: verifier,
    store: new UnavailableSyncStore(),
    followFederation: true,
    followFederationGateway: db.database,
    clubFederationWorker: remote.worker,
    clubFederationOrigin: 'https://fit.example.com',
  });
  try {
    const starts = Array.from({ length: 32 }, (_value, index) =>
      new Date(Date.UTC(2026, 11, 1 + index)).toISOString(),
    );
    const answer = await app.inject({
      method: 'POST',
      url: '/api/v1/club-federation-viewer/call',
      headers: {
        authorization: await bearer(),
        'content-type': 'application/json',
      },
      payload: JSON.stringify({
        membership_id: clubId,
        op: 'club',
        args: { period_start: '2026-12-01', day_starts: starts },
      }),
    });
    assert.equal(answer.statusCode, 200);
    const body = answer.json<{
      ok: boolean;
      server: string;
      result: { club: { avatar_url: unknown } };
    }>();
    assert.equal(body.ok, true);
    assert.equal(body.server, 'b.example');
    assert.equal(body.result.club.avatar_url, null);
    const [first] = remote.asked;
    assert.ok(first);
    assert.equal(first.operation, 'call');
    assert.deepEqual(first.parameters.p_totals, {
      period_start: '2026-12-01',
      values: { 'distance:run': 1 },
    });
    const totals = db.calls.find((call) => call.name === 'club_viewer_totals');
    assert.ok(totals);
    assert.equal(totals.parameters.p_user, memberId);
    assert.match(
      String(totals.parameters.p_day_starts),
      /^\{"2026-12-01T00:00:00.000Z",/,
    );
    assert.ok(db.calls.some((call) => call.name === 'club_viewer_after'));
    // The club's expedition is read the same way.
    const expedition = await app.inject({
      method: 'POST',
      url: '/api/v1/club-federation-viewer/call',
      headers: {
        authorization: await bearer(),
        'content-type': 'application/json',
      },
      payload: JSON.stringify({ membership_id: clubId, op: 'expedition' }),
    });
    assert.equal(expedition.statusCode, 200);
    assert.equal(remote.asked.length, 2);
    assert.equal(remote.asked[1]?.parameters.p_op, 'expedition');
    // Without a sign-in nothing is forwarded.
    const anonymous = await app.inject({
      method: 'POST',
      url: '/api/v1/club-federation-viewer/call',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ membership_id: clubId, op: 'members' }),
    });
    assert.equal(anonymous.statusCode, 401);
    assert.equal(remote.asked.length, 2);
  } finally {
    await app.close();
  }
});

void test("finding clubs on another server asks that server with this server's name", async () => {
  const remote = fakeWorker((operation) =>
    operation === 'directory'
      ? {
          clubs: [
            {
              id: clubId,
              name: 'Far Runners',
              description: 'Hi',
              visibility: 'public',
              member_count: 3,
              invite_code: 'SECRET',
            },
            { id: 'bad', name: 'x' },
          ],
        }
      : null,
  );
  const app = await buildApp({
    config,
    authVerifier: verifier,
    store: new UnavailableSyncStore(),
    followFederation: true,
    followFederationGateway: database({}).database,
    clubFederationWorker: remote.worker,
    clubFederationOrigin: 'https://fit.example.com',
  });
  try {
    const answer = await app.inject({
      method: 'POST',
      url: '/api/v1/club-federation-viewer/find',
      headers: {
        authorization: await bearer(),
        'content-type': 'application/json',
      },
      payload: JSON.stringify({ server: 'B.example', query: 'run' }),
    });
    assert.equal(answer.statusCode, 200);
    assert.deepEqual(answer.json(), {
      server: 'b.example',
      clubs: [
        {
          id: clubId,
          name: 'Far Runners',
          description: 'Hi',
          visibility: 'public',
          member_count: 3,
        },
      ],
    });
    assert.deepEqual(remote.asked[0], {
      origin: 'https://b.example',
      operation: 'directory',
      parameters: { p_origin: 'https://fit.example.com', p_query: 'run' },
    });
    const here = await app.inject({
      method: 'POST',
      url: '/api/v1/club-federation-viewer/find',
      headers: {
        authorization: await bearer(),
        'content-type': 'application/json',
      },
      payload: JSON.stringify({ server: 'fit.example.com' }),
    });
    assert.equal(here.statusCode, 400);
  } finally {
    await app.close();
  }
});
