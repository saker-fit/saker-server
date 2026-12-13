import { parseWorkoutPublicationReview } from '../src/publication-review.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../src/app.js';
import { authenticationRequired } from '../src/errors.js';
import type { SakerApiConfig } from '../src/config.js';
import type { PublicationStore } from '../src/publication-store.js';
import type { RoutineTemplateStore } from '../src/routine-template-store.js';
import type { AuthenticatedPrincipal } from '../src/protocol.js';
import { UnavailableSyncStore } from '../src/store.js';

const recipient = '11111111-2222-4333-8444-555555555555',
  actor = '99999999-2222-4333-8444-555555555555';
const post = '88888888-2222-4333-8444-555555555555',
  session = '66666666-2222-4333-8444-555555555555';
const headers = { authorization: 'Bearer recipient-token' };
const listPath = '/api/v1/actors/' + actor + '/routine-templates',
  detailPath = '/api/v1/routine-templates/' + post;
const envelope = {
  template_read_version: 1,
  actor_id: actor,
  post_id: post,
  publication_revision: 1,
  published_at: '2026-10-14T12:00:00.000Z',
  audience: 'followers',
};
const projection = {
  schema_version: 1,
  kind: 'routine_template',
  template_version: 1,
  instructions: 'Chosen instructions',
  exercises: [
    {
      definition: {
        kind: 'authored',
        reference: '77777777-2222-4333-8444-555555555555',
        label: 'Chosen custom',
      },
    },
  ],
};
const config: SakerApiConfig = {
  apiBaseUri: new URL('https://a.example/api/v1'),
  authAudience: 'authenticated',
  authIssuer: new URL('https://a.example/auth/v1'),
  canonicalOrigin: new URL('https://a.example'),
  host: '127.0.0.1',
  instanceId: '99999999-8888-4777-8666-555555555555',
  minimumClientVersion: 1,
  port: 3000,
  supabasePublishableKey: 'synthetic-public-key',
  syncCanarySubjects: [],
  trustedProxyAddresses: false,
};
async function makeApp(templates?: RoutineTemplateStore) {
  const unused = () =>
    Promise.reject(new Error('owner writer must not be invoked'));
  const publicationStore: PublicationStore = {
    prepare: unused,
    putImage: unused,
    commit: unused,
    status: unused,
    ...(templates === undefined ? {} : { templates }),
  };
  return buildApp({
    config,
    store: new UnavailableSyncStore(),
    publicationStore,
    authVerifier: {
      verifyBearerToken: (token) => {
        if (token === 'recipient-token')
          return Promise.resolve({
            subject: recipient,
            sessionId: session,
            accessToken: token,
          });
        if (token === 'missing-session')
          return Promise.resolve({ subject: recipient, accessToken: token });
        return Promise.reject(authenticationRequired());
      },
    },
  });
}
class RecordingTemplates implements RoutineTemplateStore {
  actor: unknown = {
    actor_lookup_version: 1,
    profile_user_id: recipient,
    actor_id: actor,
  };
  resolveRoutineTemplateActor(
    principal: AuthenticatedPrincipal,
    profileUserId: string,
  ): Promise<unknown> {
    this.calls.push({ principal, profileUserId });
    return Promise.resolve(this.actor);
  }
  list: unknown = [{ ...envelope, exercise_count: 1 }];
  detail: unknown = { ...envelope, projection };
  calls: unknown[] = [];
  listRoutineTemplates(
    principal: AuthenticatedPrincipal,
    author: string,
    limit: number,
    before?: string,
  ): Promise<unknown> {
    this.calls.push({ principal, author, limit, before });
    return Promise.resolve(this.list);
  }
  readRoutineTemplate(
    principal: AuthenticatedPrincipal,
    id: string,
  ): Promise<unknown> {
    this.calls.push({ principal, id });
    return Promise.resolve(this.detail);
  }
}
void test('recipient routes remain absent without an explicit template store', async () => {
  const app = await makeApp();
  try {
    assert.equal(
      (await app.inject({ url: listPath, headers })).statusCode,
      404,
    );
    assert.equal(
      (await app.inject({ url: detailPath, headers })).statusCode,
      404,
    );
    assert.equal(
      (
        await app.inject({
          url: '/api/v1/profiles/' + recipient + '/routine-template-actor',
          headers,
        })
      ).statusCode,
      404,
    );
  } finally {
    await app.close();
  }
});
void test('recipient read forwards captured principal and preserves omitted prescriptions without private fields', async () => {
  const store = new RecordingTemplates(),
    app = await makeApp(store);
  try {
    const listed = await app.inject({ url: listPath + '?limit=1', headers });
    assert.equal(listed.statusCode, 200);
    assert.equal(listed.headers['cache-control'], 'no-store');
    assert.deepEqual(listed.json(), {
      template_read_version: 1,
      actor_id: actor,
      items: store.list,
      next_before: post,
    });
    const detail = await app.inject({ url: detailPath, headers });
    assert.equal(detail.statusCode, 200);
    assert.deepEqual(detail.json(), store.detail);
    const copy = detail.json<{ projection: Record<string, unknown> }>()
      .projection;
    assert(!Object.hasOwn(copy, 'title'));
    assert(!detail.body.includes('target_reps'));
    assert(!detail.body.includes('owner'));
    assert(!detail.body.includes('operation_id'));
    assert.deepEqual(store.calls[0], {
      principal: {
        subject: recipient,
        sessionId: session,
        accessToken: 'recipient-token',
      },
      author: actor,
      limit: 1,
      before: undefined,
    });
  } finally {
    await app.close();
  }
});
void test('invalid recipients and malformed or owner-injected selectors never reach store', async () => {
  const store = new RecordingTemplates(),
    app = await makeApp(store);
  try {
    for (const authorization of [
      'Bearer missing-session',
      'Bearer invalid',
      '',
    ]) {
      assert.equal(
        (await app.inject({ url: listPath, headers: { authorization } }))
          .statusCode,
        401,
      );
    }
    for (const path of [
      listPath + '?owner=' + recipient,
      listPath + '?limit=0',
      listPath + '?limit=51',
      listPath + '?limit=1.0',
      listPath + '?limit=1&limit=2',
      listPath + '?before=private',
      detailPath + '?owner=' + recipient,
    ]) {
      assert.equal((await app.inject({ url: path, headers })).statusCode, 400);
    }
    assert.equal(store.calls.length, 0);
  } finally {
    await app.close();
  }
});
void test('opaque post cursor is forwarded and empty page terminates pagination', async () => {
  const store = new RecordingTemplates();
  store.list = [];
  const app = await makeApp(store);
  try {
    const result = await app.inject({
      url: listPath + '?before=' + post,
      headers,
    });
    assert.equal(result.statusCode, 200);
    assert.deepEqual(result.json(), {
      template_read_version: 1,
      actor_id: actor,
      items: [],
      next_before: null,
    });
    assert.equal((store.calls[0] as { before: string }).before, post);
  } finally {
    await app.close();
  }
});
void test('private, mixed-actor, duplicate, normalized-time and oversized list responses fail closed', async () => {
  const store = new RecordingTemplates(),
    app = await makeApp(store);
  try {
    const row = { ...envelope, exercise_count: 1 };
    for (const value of [
      [{ ...row, owner_id: 'PRIVATE' }],
      [{ ...row, audience: 'private' }],
      [{ ...row, actor_id: recipient }],
      [row, row],
      [{ ...row, published_at: '2026-02-30T12:00:00.000Z' }],
      [{ ...row, exercise_count: 101 }],
      [{ ...row, title: ' PRIVATE\n' }],
      Array.from({ length: 21 }, () => row),
    ]) {
      store.list = value;
      const result = await app.inject({ url: listPath, headers });
      assert.equal(result.statusCode, 502);
      assert(!result.body.includes('PRIVATE'));
    }
  } finally {
    await app.close();
  }
});
void test('detail rejects private source fields, forged object, wrong kind and invalid projection', async () => {
  const store = new RecordingTemplates(),
    app = await makeApp(store);
  try {
    for (const value of [
      { ...envelope, projection, operation_id: 'PRIVATE' },
      { ...envelope, post_id: actor, projection },
      { ...envelope, projection: { ...projection, health: 'PRIVATE' } },
      {
        ...envelope,
        projection: {
          schema_version: 1,
          kind: 'workout_summary',
          metrics_version: 'external-load-volume-v1',
          evidence_class: 'self_claimed',
        },
      },
      {
        ...envelope,
        projection: {
          ...projection,
          exercises: [
            { definition: projection.exercises[0]?.definition, sets: [{}] },
          ],
        },
      },
    ]) {
      store.detail = value;
      const result = await app.inject({ url: detailPath, headers });
      assert.equal(result.statusCode, 502);
      assert(!result.body.includes('PRIVATE'));
    }
  } finally {
    await app.close();
  }
});

void test('Unicode scalar title accepted for publication remains readable in recipient summary', async () => {
  const title = '🏋'.repeat(101);
  const reviewed = parseWorkoutPublicationReview(
    Buffer.from(
      JSON.stringify({
        publication_version: 1,
        caption: '',
        audience: 'public',
        projection: { ...projection, title },
        media: [],
      }),
    ),
  );
  const store = new RecordingTemplates();
  store.list = [{ ...envelope, title, exercise_count: 1 }];
  store.detail = { ...envelope, projection: reviewed.review.projection };
  const app = await makeApp(store);
  try {
    const result = await app.inject({ url: listPath, headers });
    assert.equal(result.statusCode, 200);
    assert.equal(
      result.json<{ items: { title: string }[] }>().items[0]?.title,
      title,
    );
    store.list = [{ ...envelope, title: '\ud800', exercise_count: 1 }];
    assert.equal(
      (await app.inject({ url: listPath, headers })).statusCode,
      502,
    );
  } finally {
    await app.close();
  }
});

void test('profile actor bridge preserves distinct identities and exact nullable disclosure with captured principal', async () => {
  const store = new RecordingTemplates(),
    app = await makeApp(store);
  const url = '/api/v1/profiles/' + recipient + '/routine-template-actor';
  try {
    const result = await app.inject({ url, headers });
    assert.equal(result.statusCode, 200);
    assert.equal(result.headers['cache-control'], 'no-store');
    assert.deepEqual(result.json(), store.actor);
    assert.deepEqual(store.calls, [
      {
        principal: {
          subject: recipient,
          sessionId: session,
          accessToken: 'recipient-token',
        },
        profileUserId: recipient,
      },
    ]);
    store.actor = {
      actor_lookup_version: 1,
      profile_user_id: recipient,
      actor_id: null,
    };
    assert.deepEqual((await app.inject({ url, headers })).json(), store.actor);
    for (const value of [
      null,
      [],
      { actor_lookup_version: 1, profile_user_id: actor, actor_id: actor },
      { actor_lookup_version: 2, profile_user_id: recipient, actor_id: actor },
      { actor_lookup_version: 1, profile_user_id: recipient },
      {
        actor_lookup_version: 1,
        profile_user_id: recipient,
        actor_id: recipient,
      },
      {
        actor_lookup_version: 1,
        profile_user_id: recipient,
        actor_id: 'PRIVATE',
      },
      {
        actor_lookup_version: 1,
        profile_user_id: recipient,
        actor_id: actor,
        owner_id: 'PRIVATE',
      },
    ]) {
      store.actor = value;
      const invalid = await app.inject({ url, headers });
      assert.equal(invalid.statusCode, 502);
      assert(!invalid.body.includes('PRIVATE'));
    }
    const before = store.calls.length;
    for (const path of [
      url + '?owner=' + actor,
      url + '?session=' + session,
      '/api/v1/profiles/private/routine-template-actor',
    ])
      assert.equal((await app.inject({ url: path, headers })).statusCode, 400);
    for (const authorization of [
      '',
      'Bearer missing-session',
      'Bearer invalid',
    ])
      assert.equal(
        (await app.inject({ url, headers: { authorization } })).statusCode,
        401,
      );
    assert.equal(store.calls.length, before);
  } finally {
    await app.close();
  }
});
