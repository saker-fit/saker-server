import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createFollowFederationWorker,
  createGuardedTransport,
  federationStatement,
  followFederationCapability,
  loadFollowFederationSettings,
  type FederationFunction,
  type FollowFederationDatabase,
  type JsonExchange,
  type JsonTransport,
  cleanRemotePost,
} from '../src/follow-federation.js';

const env = {
  SAKER_FOLLOW_FEDERATION_ENABLED: 'true',
  SAKER_CANONICAL_ORIGIN: 'https://a.example',
};

interface Call {
  readonly url: string;
  readonly body: Record<string, unknown>;
  readonly headers: Readonly<Record<string, string>>;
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
        headers: options.headers,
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

/** A stand-in for this server's database: fixed work lists, recorded calls. */
function database(work: Partial<Record<FederationFunction, unknown>>): {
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
          work[name] ?? (name.startsWith('worker_') ? [] : null),
        );
      },
      close: () => Promise.resolve(),
    },
  };
}

const discovery = {
  canonical_origin: 'https://b.example',
  api_base_uri: 'https://api.b.example/api/v1',
  capabilities: [followFederationCapability],
};

const following = (status: string) => ({
  following_id: 'f1',
  status,
  token: 't'.repeat(64),
  origin: 'https://b.example',
  target: 'bobby',
  follower: 'alice',
  follower_id: '11111111-1111-4111-8111-111111111111',
});

void test('federation settings are off by default and validated when on', () => {
  assert.equal(loadFollowFederationSettings({}), undefined);
  assert.equal(loadFollowFederationSettings(env)?.intervalMilliseconds, 30_000);
  assert.throws(
    () =>
      loadFollowFederationSettings({
        ...env,
        SAKER_CANONICAL_ORIGIN: 'http://a.example',
      }),
    /https/,
  );
});

void test('database calls name fixed functions and pass every value as a parameter', () => {
  assert.deepEqual(
    federationStatement('pull', { p_token: "x'); drop table users; --" }),
    {
      text: 'select to_jsonb(saker_fed.api_pull(p_token => $1)) as result',
      values: ["x'); drop table users; --"],
    },
  );
  assert.deepEqual(
    federationStatement('worker_following_result', {
      p_following_id: 'f1',
      p_outcome: 'pulled',
      p_answer: { status: 'accepted' },
    }),
    {
      text: 'select saker_fed.api_worker_following_result(p_following_id => $1, p_outcome => $2, p_answer => $3)',
      values: ['f1', 'pulled', '{"status":"accepted"}'],
    },
  );
  assert.match(
    federationStatement('worker_outbox', { p_limit: 50 }).text,
    /from saker_fed\.api_worker_outbox\(p_limit => \$1\) t$/,
  );
  assert.throws(
    () => federationStatement('pull', { 'p_token) or (true': 1 }),
    /bad_parameter/,
  );
});

void test('a new follow is delivered to the other server through its API', async () => {
  const settings = loadFollowFederationSettings(env);
  assert.ok(settings);
  const local = database({ worker_following: [following('requesting')] });
  const remote = recorder((call) =>
    call.url.endsWith('/.well-known/saker')
      ? { status: 200, body: discovery }
      : { status: 200, body: { result: { ok: true } } },
  );
  await createFollowFederationWorker(settings, {
    database: local.database,
    remote: remote.transport,
  }).runOnce();

  const delivered = remote.calls.find(
    (call) =>
      call.url ===
      'https://api.b.example/api/v1/follow-federation/request-follow',
  );
  assert.deepEqual(delivered?.body, {
    p_follower: 'alice',
    p_follower_id: '11111111-1111-4111-8111-111111111111',
    p_follower_origin: 'https://a.example',
    p_target: 'bobby',
    p_token: 't'.repeat(64),
  });
  // No key, sign-in or cookie of this server goes to another server.
  assert.ok(
    remote.calls.every(
      (call) =>
        !('authorization' in call.headers) &&
        !('apikey' in call.headers) &&
        !('cookie' in call.headers),
    ),
  );
  const result = local.calls.find(
    (call) => call.name === 'worker_following_result',
  );
  assert.equal(result?.parameters.p_outcome, 'delivered');
});

void test('an announced follow is confirmed with the server that announced it', async () => {
  const settings = loadFollowFederationSettings(env);
  assert.ok(settings);
  const local = database({
    worker_unverified: [
      {
        token: 't'.repeat(64),
        origin: 'https://b.example',
        follower: 'bobby',
        follower_id: '22222222-2222-4222-8222-222222222222',
        target: 'alice',
      },
    ],
  });
  const remote = recorder((call) =>
    call.url.endsWith('/.well-known/saker')
      ? { status: 200, body: discovery }
      : { status: 200, body: { result: false } },
  );
  await createFollowFederationWorker(settings, {
    database: local.database,
    remote: remote.transport,
  }).runOnce();
  const asked = remote.calls.find((call) =>
    call.url.endsWith('/follow-federation/confirm'),
  );
  assert.equal(asked?.body.p_target_origin, 'https://a.example');
  const verdict = local.calls.find((call) => call.name === 'worker_verified');
  assert.equal(verdict?.parameters.p_confirmed, false);
});

void test('a server whose discovery names another address is not trusted', async () => {
  const settings = loadFollowFederationSettings(env);
  assert.ok(settings);
  const local = database({ worker_following: [following('accepted')] });
  const remote = recorder(() => ({
    status: 200,
    body: { ...discovery, canonical_origin: 'https://evil.example' },
  }));
  await createFollowFederationWorker(settings, {
    database: local.database,
    remote: remote.transport,
  }).runOnce();
  assert.equal(remote.calls.length, 1);
  const result = local.calls.find(
    (call) => call.name === 'worker_following_result',
  );
  assert.equal(result?.parameters.p_outcome, 'failed');
});

void test('posts are fetched from the other server and stored here', async () => {
  const settings = loadFollowFederationSettings(env);
  assert.ok(settings);
  const local = database({ worker_following: [following('accepted')] });
  const answer = { status: 'accepted', posts: [] };
  const remote = recorder((call) =>
    call.url.endsWith('/.well-known/saker')
      ? { status: 200, body: discovery }
      : { status: 200, body: { result: answer } },
  );
  await createFollowFederationWorker(settings, {
    database: local.database,
    remote: remote.transport,
  }).runOnce();
  const result = local.calls.find(
    (call) => call.name === 'worker_following_result',
  );
  assert.equal(result?.parameters.p_outcome, 'pulled');
  assert.deepEqual(result.parameters.p_answer, answer);
});

void test('a server that fails is left alone for the rest of the pass', async () => {
  const settings = loadFollowFederationSettings(env);
  assert.ok(settings);
  const local = database({
    worker_following: [
      following('accepted'),
      { ...following('accepted'), following_id: 'f2' },
    ],
  });
  const remote = recorder((call) =>
    call.url.endsWith('/.well-known/saker')
      ? { status: 200, body: discovery }
      : { status: 503, body: null },
  );
  await createFollowFederationWorker(settings, {
    database: local.database,
    remote: remote.transport,
  }).runOnce();
  assert.equal(
    remote.calls.filter((call) => call.url.endsWith('/follow-federation/pull'))
      .length,
    1,
  );
});

void test('a failed server rests across passes and never delays another server', async () => {
  const settings = loadFollowFederationSettings(env);
  assert.ok(settings);
  const local = database({
    worker_following: [
      following('accepted'),
      {
        ...following('accepted'),
        following_id: 'f2',
        origin: 'https://c.example',
      },
    ],
  });
  const remote = recorder((call) => {
    if (call.url === 'https://b.example/.well-known/saker')
      return { status: 503, body: null };
    if (call.url.endsWith('/.well-known/saker'))
      return {
        status: 200,
        body: {
          ...discovery,
          canonical_origin: 'https://c.example',
          api_base_uri: 'https://c.example/api/v1',
        },
      };
    return { status: 200, body: { result: { status: 'accepted', posts: [] } } };
  });
  const worker = createFollowFederationWorker(settings, {
    database: local.database,
    remote: remote.transport,
  });
  await worker.runOnce();
  await worker.runOnce();
  // The dead server was asked once in two passes; the live one both times.
  assert.equal(
    remote.calls.filter((call) => call.url.startsWith('https://b.example/'))
      .length,
    1,
  );
  assert.equal(
    remote.calls.filter((call) =>
      call.url.endsWith('c.example/api/v1/follow-federation/pull'),
    ).length,
    2,
  );
});

void test('a follow request is checked at once, and refused when its server cannot be reached', async () => {
  const settings = loadFollowFederationSettings(env);
  assert.ok(settings);
  const local = database({});
  const remote = recorder(() => ({ status: 503, body: null }));
  const worker = createFollowFederationWorker(settings, {
    database: local.database,
    remote: remote.transport,
  });
  worker.checkNow({
    token: 't'.repeat(64),
    origin: 'https://b.example',
    follower: 'bobby',
    follower_id: '22222222-2222-4222-8222-222222222222',
    target: 'alice',
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const verdict = local.calls.find((call) => call.name === 'worker_verified');
  assert.deepEqual(verdict?.parameters, {
    p_token: 't'.repeat(64),
    p_confirmed: false,
  });
});

void test('other servers are only reached over https at public addresses', async () => {
  const transport = createGuardedTransport(false);
  const get = { method: 'GET' as const, headers: {} };
  await assert.rejects(
    transport(new URL('http://example.com/'), get),
    /refused_scheme/,
  );
  await assert.rejects(
    transport(new URL('https://127.0.0.1/'), get),
    /address_refused/,
  );
  await assert.rejects(
    transport(new URL('https://10.1.2.3/'), get),
    /address_refused/,
  );
  await assert.rejects(
    transport(new URL('https://user:pass@example.com/'), get),
    /refused_credentials/,
  );
});

void test('a full post from another server keeps only links from that server', () => {
  const cleaned = cleanRemotePost(
    {
      ok: true,
      post: {
        post_id: 'p1',
        post_date: '2026-12-07',
        caption: 'x'.repeat(5000),
        image_urls: [
          'https://b.example.com/storage/v1/object/sign/post-images/a.jpg',
          'https://evil.example.net/track.gif',
        ],
        author_avatar_url: 'https://evil.example.net/a.png',
        activities: [{ name: 'Run', distance_m: Number.NaN }],
      },
      comments: [
        {
          id: 'c1',
          author: 'carol',
          body: 'Nice',
          created_at: '2026-12-07T10:00:00Z',
          mine: true,
        },
        { id: 'c2', body: 'no date' },
        'not a comment',
      ],
    },
    'https://b.example.com',
  );
  assert.ok(cleaned);
  const post = cleaned.post as Record<string, unknown>;
  assert.deepEqual(post.image_urls, [
    'https://b.example.com/storage/v1/object/sign/post-images/a.jpg',
  ]);
  assert.equal('author_avatar_url' in post, false);
  assert.equal((post.caption as string).length, 2000);
  assert.deepEqual(post.activities, [{ name: 'Run', distance_m: null }]);
  const comments = cleaned.comments as Record<string, unknown>[];
  assert.equal(comments.length, 1);
  assert.equal(comments[0]?.mine, true);
});

void test('a full post without an id or date is refused', () => {
  assert.equal(
    cleanRemotePost(
      { ok: true, post: { caption: 'hi' } },
      'https://b.example.com',
    ),
    undefined,
  );
});

void test('only Saker servers are followed: a server without Saker discovery gets nothing', async () => {
  const settings = loadFollowFederationSettings(env);
  assert.ok(settings);
  // A Mastodon or other ActivityPub server: no /.well-known/saker at all,
  // or a document that does not offer following across Saker servers.
  for (const answer of [
    { status: 404, body: { error: 'not_found' } },
    { status: 200, body: { ...discovery, capabilities: ['activitypub'] } },
    { status: 200, body: { links: [{ rel: 'self' }] } },
  ]) {
    const local = database({ worker_following: [following('requesting')] });
    const remote = recorder(() => answer);
    await createFollowFederationWorker(settings, {
      database: local.database,
      remote: remote.transport,
    }).runOnce();
    assert.deepEqual(
      remote.calls.map((call) => call.url),
      ['https://b.example/.well-known/saker'],
    );
    const result = local.calls.find(
      (call) => call.name === 'worker_following_result',
    );
    assert.equal(result?.parameters.p_outcome, 'failed');
  }
});

void test('only Saker servers can follow: a request from a server without Saker discovery is refused', async () => {
  const settings = loadFollowFederationSettings(env);
  assert.ok(settings);
  const local = database({
    worker_unverified: [
      {
        token: 't'.repeat(64),
        origin: 'https://mastodon.example',
        follower: 'bobby',
        follower_id: '22222222-2222-4222-8222-222222222222',
        target: 'alice',
      },
    ],
  });
  const remote = recorder(() => ({ status: 404, body: null }));
  await createFollowFederationWorker(settings, {
    database: local.database,
    remote: remote.transport,
  }).runOnce();
  assert.equal(
    remote.calls.some((call) =>
      call.url.endsWith('/follow-federation/confirm'),
    ),
    false,
  );
  const verdict = local.calls.find((call) => call.name === 'worker_verified');
  assert.equal(verdict?.parameters.p_confirmed, false);
});

void test('Saker Cloud follows someone on a self-hosted server', async () => {
  const settings = loadFollowFederationSettings({
    SAKER_FOLLOW_FEDERATION_ENABLED: 'true',
    SAKER_CANONICAL_ORIGIN: 'https://saker.fit',
  });
  assert.ok(settings);
  const selfHosted = {
    canonical_origin: 'https://fit.example.com',
    api_base_uri: 'https://fit.example.com/api/v1',
    capabilities: ['account_setup_v1', followFederationCapability],
  };
  const work = (status: string) => ({
    ...following(status),
    origin: 'https://fit.example.com',
    target: 'alex',
    follower: 'sam',
  });
  // 1. The follow is announced to the self-hosted server.
  let local = database({ worker_following: [work('requesting')] });
  let remote = recorder((call) =>
    call.url.endsWith('/.well-known/saker')
      ? { status: 200, body: selfHosted }
      : { status: 200, body: { result: { ok: true } } },
  );
  await createFollowFederationWorker(settings, {
    database: local.database,
    remote: remote.transport,
  }).runOnce();
  const announced = remote.calls.find((call) =>
    call.url.endsWith('/follow-federation/request-follow'),
  );
  assert.equal(
    announced?.url,
    'https://fit.example.com/api/v1/follow-federation/request-follow',
  );
  assert.equal(announced.body.p_follower_origin, 'https://saker.fit');
  assert.equal(announced.body.p_target, 'alex');

  // 2. Once accepted there, saker.fit fetches the posts with its token.
  const answer = { status: 'accepted', posts: [] };
  local = database({ worker_following: [work('accepted')] });
  remote = recorder((call) =>
    call.url.endsWith('/.well-known/saker')
      ? { status: 200, body: selfHosted }
      : { status: 200, body: { result: answer } },
  );
  await createFollowFederationWorker(settings, {
    database: local.database,
    remote: remote.transport,
  }).runOnce();
  const pulled = remote.calls.find((call) =>
    call.url.endsWith('/follow-federation/pull'),
  );
  assert.deepEqual(pulled?.body, { p_token: 't'.repeat(64) });
  const result = local.calls.find(
    (call) => call.name === 'worker_following_result',
  );
  assert.equal(result?.parameters.p_outcome, 'pulled');
});
