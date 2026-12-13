import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../src/app.js';
import { authenticationRequired } from '../src/errors.js';
import type { SakerApiConfig } from '../src/config.js';
import type { PublicationStore } from '../src/publication-store.js';
import type {
  RoutineTemplateStore,
  VersionedRoutineTemplateStore,
} from '../src/routine-template-store.js';
import type { AuthenticatedPrincipal } from '../src/protocol.js';
import { UnavailableSyncStore } from '../src/store.js';
const owner = '11111111-2222-4333-8444-555555555555',
  actor = '99999999-2222-4333-8444-555555555555',
  post = '77777777-2222-4333-8444-555555555555',
  other = '88888888-2222-4333-8444-555555555555',
  session = '66666666-2222-4333-8444-555555555555';
const headers = { authorization: 'Bearer selected-token' },
  profilePath = '/api/v1/profiles/' + owner + '/routine-template-actor',
  listPath = '/api/v1/actors/' + actor + '/routine-templates',
  detailPath = '/api/v1/routine-templates/' + post;
const projection = {
  schema_version: 1,
  kind: 'routine_template',
  template_version: 1,
  exercises: [],
};
const envelope = (version: 1 | 2) => ({
  template_read_version: version,
  actor_id: actor,
  post_id: post,
  publication_revision: version === 1 ? 1 : 7,
  published_at: '2026-10-15T10:00:00.000Z',
  audience: 'public',
  ...(version === 2 ? { updated_at: '2026-10-15T11:00:00.000Z' } : {}),
});
const config: SakerApiConfig = {
  apiBaseUri: new URL('https://a.example/api/v1'),
  authAudience: 'authenticated',
  authIssuer: new URL('https://a.example/auth/v1'),
  canonicalOrigin: new URL('https://a.example'),
  host: '127.0.0.1',
  instanceId: actor,
  minimumClientVersion: 1,
  port: 3000,
  supabasePublishableKey: 'synthetic-public',
  syncCanarySubjects: [],
  trustedProxyAddresses: false,
};
class Templates implements RoutineTemplateStore, VersionedRoutineTemplateStore {
  calls: unknown[] = [];
  actorValue: unknown;
  listValue: unknown;
  detailValue: unknown;
  constructor(readonly version: 1 | 2) {
    this.actorValue = {
      actor_lookup_version: version,
      profile_user_id: owner,
      actor_id: actor,
    };
    this.listValue = [{ ...envelope(version), exercise_count: 0 }];
    this.detailValue = { ...envelope(version), projection };
  }
  resolveRoutineTemplateActor(
    principal: AuthenticatedPrincipal,
    profileUserId: string,
  ): Promise<unknown> {
    this.calls.push({ kind: 'actor', principal, profileUserId });
    return Promise.resolve(this.actorValue);
  }
  listRoutineTemplates(
    principal: AuthenticatedPrincipal,
    actorId: string,
    limit: number,
    before?: string,
  ): Promise<unknown> {
    this.calls.push({ kind: 'list', principal, actorId, limit, before });
    return Promise.resolve(this.listValue);
  }
  readRoutineTemplate(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown> {
    this.calls.push({ kind: 'detail', principal, postId });
    return Promise.resolve(this.detailValue);
  }
  resolveRoutineTemplateActorV2(
    principal: AuthenticatedPrincipal,
    profileUserId: string,
  ): Promise<unknown> {
    return this.resolveRoutineTemplateActor(principal, profileUserId);
  }
  listRoutineTemplatesV2(
    principal: AuthenticatedPrincipal,
    actorId: string,
    limit: number,
    before?: string,
  ): Promise<unknown> {
    return this.listRoutineTemplates(principal, actorId, limit, before);
  }
  readRoutineTemplateV2(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown> {
    return this.readRoutineTemplate(principal, postId);
  }
}
async function makeApp(old: Templates, current?: Templates, hasSession = true) {
  const unused = () => Promise.reject(new Error('writer must not run'));
  const publicationStore: PublicationStore = {
    prepare: unused,
    putImage: unused,
    commit: unused,
    status: unused,
    templates: old,
    ...(current === undefined ? {} : { versionedTemplates: current }),
  };
  return buildApp({
    config,
    store: new UnavailableSyncStore(),
    publicationStore,
    authVerifier: {
      verifyBearerToken(token) {
        if (token !== 'selected-token') throw authenticationRequired();
        return Promise.resolve({
          subject: owner,
          accessToken: token,
          ...(hasSession ? { sessionId: session } : {}),
        });
      },
    },
  });
}
void test('legacy template GET framing rejects ignored payload before any recipient I/O', async () => {
  const old = new Templates(1),
    app = await makeApp(old);
  try {
    for (const url of [profilePath, listPath, detailPath])
      for (const framing of [
        { 'content-length': '7' },
        { 'transfer-encoding': 'chunked' },
      ])
        assert.equal(
          (
            await app.inject({
              url,
              headers: { ...headers, ...framing },
              payload: 'PRIVATE',
            })
          ).statusCode,
          400,
        );
    assert.deepEqual(old.calls, []);
    for (const url of [profilePath, listPath, detailPath])
      assert.equal(
        (
          await app.inject({
            url,
            headers: { ...headers, 'content-length': '0' },
          })
        ).statusCode,
        200,
      );
  } finally {
    await app.close();
  }
});
void test('legacy template disclosures reconstruct validated wrappers before serialization', async () => {
  const old = new Templates(1),
    app = await makeApp(old),
    poison = { toJSON: () => ({ private: 'PRIVATE' }) };
  const actorValue = old.actorValue,
    listValue = old.listValue,
    detailValue = old.detailValue;
  old.actorValue = Object.assign(Object.create(poison) as object, actorValue);
  old.listValue = (listValue as object[]).map((item) =>
    Object.assign(Object.create(poison) as object, item),
  );
  old.detailValue = Object.assign(Object.create(poison) as object, detailValue);
  try {
    for (const [url, value] of [
      [profilePath, actorValue],
      [
        listPath,
        {
          template_read_version: 1,
          actor_id: actor,
          items: listValue,
          next_before: null,
        },
      ],
      [detailPath, detailValue],
    ] as const) {
      const reply = await app.inject({ url, headers });
      assert.equal(reply.statusCode, 200);
      assert.deepEqual(reply.json(), value);
      assert(!reply.body.includes('PRIVATE'));
    }
  } finally {
    await app.close();
  }
});
void test('explicit template v2 routes select only installed current head transport and preserve original principal', async () => {
  const old = new Templates(1),
    current = new Templates(2),
    app = await makeApp(old, current),
    absent = await makeApp(old);
  try {
    for (const url of [profilePath, listPath, detailPath]) {
      assert.equal(
        (await absent.inject({ url: url + '?read_version=2', headers }))
          .statusCode,
        400,
      );
      const reply = await app.inject({ url: url + '?read_version=2', headers });
      assert.equal(reply.statusCode, 200);
      assert.equal(reply.headers['cache-control'], 'no-store');
    }
    assert.deepEqual(old.calls, []);
    const principal = {
      subject: owner,
      sessionId: session,
      accessToken: 'selected-token',
    };
    assert.deepEqual(current.calls, [
      { kind: 'actor', principal, profileUserId: owner },
      { kind: 'list', principal, actorId: actor, limit: 20, before: undefined },
      { kind: 'detail', principal, postId: post },
    ]);
    assert.equal(
      (await app.inject({ url: detailPath, headers })).json<{
        template_read_version: number;
      }>().template_read_version,
      1,
    );
  } finally {
    await app.close();
    await absent.close();
  }
});
void test('versioned template selectors and body framing fail before any read', async () => {
  const old = new Templates(1),
    current = new Templates(2),
    app = await makeApp(old, current),
    noSession = await makeApp(old, current, false);
  try {
    for (const url of [profilePath, listPath, detailPath]) {
      assert.equal(
        (await noSession.inject({ url: url + '?read_version=2', headers }))
          .statusCode,
        401,
      );
      for (const query of [
        'read_version=1',
        'read_version=02',
        'read_version=2&read_version=2',
        'read_version=2&owner=x',
      ])
        assert.equal(
          (await app.inject({ url: url + '?' + query, headers })).statusCode,
          400,
        );
      for (const framing of [
        { 'content-length': '7' },
        { 'transfer-encoding': 'chunked' },
      ])
        assert.equal(
          (
            await app.inject({
              url: url + '?read_version=2',
              headers: { ...headers, ...framing },
              payload: 'PRIVATE',
            })
          ).statusCode,
          400,
        );
    }
    assert.deepEqual(old.calls, []);
    assert.deepEqual(current.calls, []);
  } finally {
    await app.close();
    await noSession.close();
  }
});
void test('v1 and v2 template pages retain valid full SQL ordering within one rendered millisecond', async () => {
  const old = new Templates(1),
    current = new Templates(2),
    app = await makeApp(old, current);
  try {
    for (const [version, store] of [
      [1, old],
      [2, current],
    ] as const) {
      store.listValue = [
        { ...envelope(version), exercise_count: 0 },
        { ...envelope(version), post_id: other, exercise_count: 0 },
      ];
      const reply = await app.inject({
        url: listPath + (version === 2 ? '?read_version=2' : ''),
        headers,
      });
      assert.equal(reply.statusCode, 200);
      assert.deepEqual(
        reply
          .json<{ items: { post_id: string }[] }>()
          .items.map((item) => item.post_id),
        [post, other],
      );
    }
  } finally {
    await app.close();
  }
});
void test('template v2 refuses stale mixed wire versions, private additions and malformed current head projections', async () => {
  const old = new Templates(1),
    current = new Templates(2),
    app = await makeApp(old, current);
  try {
    for (const value of [
      { ...envelope(1), projection },
      { ...envelope(2), projection, owner_id: 'PRIVATE' },
      { ...envelope(2), projection, publication_revision: 2147483648 },
      { ...envelope(2), projection, updated_at: '2026-02-31T10:00:00.000Z' },
      { ...envelope(2), projection: { ...projection, private: 'PRIVATE' } },
      { ...envelope(2), projection, actor_id: post },
    ]) {
      current.detailValue = value;
      const reply = await app.inject({
        url: detailPath + '?read_version=2',
        headers,
      });
      assert.equal(reply.statusCode, 502);
      assert(!reply.body.includes('PRIVATE'));
    }
    old.detailValue = { ...envelope(2), projection };
    assert.equal(
      (await app.inject({ url: detailPath, headers })).statusCode,
      502,
    );
    for (const value of [
      [{ ...envelope(1), exercise_count: 0 }],
      [
        {
          ...envelope(2),
          exercise_count: 0,
          title: 'Chosen',
          private: 'PRIVATE',
        },
      ],
    ]) {
      current.listValue = value;
      assert.equal(
        (await app.inject({ url: listPath + '?read_version=2', headers }))
          .statusCode,
        502,
      );
    }
    for (const value of [
      { actor_lookup_version: 1, profile_user_id: owner, actor_id: actor },
      { actor_lookup_version: 2, profile_user_id: owner, actor_id: owner },
    ]) {
      current.actorValue = value;
      assert.equal(
        (await app.inject({ url: profilePath + '?read_version=2', headers }))
          .statusCode,
        502,
      );
    }
    current.listValue = [
      { ...envelope(2), exercise_count: 0 },
      { ...envelope(2), post_id: other, actor_id: owner, exercise_count: 0 },
    ];
    assert.equal(
      (await app.inject({ url: listPath + '?read_version=2', headers }))
        .statusCode,
      502,
    );
  } finally {
    await app.close();
  }
});
