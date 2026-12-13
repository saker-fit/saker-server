import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../src/app.js';
import type { SakerApiConfig } from '../src/config.js';
import { authenticationRequired } from '../src/errors.js';
import type { AuthenticatedPrincipal } from '../src/protocol.js';
import type { PublicationStore } from '../src/publication-store.js';
import type {
  PublicationCommentStore,
  PublicationCommentInput,
  PublicationVersionedCommentStore,
  PublicationVersionedCommentInput,
} from '../src/publication-comment-store.js';
import { UnavailableSyncStore } from '../src/store.js';
const owner = '11111111-2222-4333-8444-555555555555',
  actor = '99999999-2222-4333-8444-555555555555',
  post = '88888888-2222-4333-8444-555555555555',
  comment = '77777777-2222-4333-8444-555555555555',
  session = '66666666-2222-4333-8444-555555555555',
  request = '0199a000-0000-7000-8000-000000000001';
const path = `/api/v1/social-publications/${post}/comments`,
  headers = { authorization: 'Bearer owner-token' },
  jsonHeaders = { ...headers, 'content-type': 'application/json' };
const input = () => ({
  request_id: request,
  body: 'Explicit authored comment 🏃\nnew line',
  parent_comment_id: null,
});
const receipt = () => ({
  comment_version: 1,
  request_id: request,
  comment_id: comment,
  post_id: post,
  actor_id: actor,
  parent_comment_id: null,
  comment_revision: 1,
  state: 'created',
  created_at: '2026-10-15T09:00:00.000Z',
  deleted_at: null,
});
const row = () => ({
  comment_read_version: 1,
  post_id: post,
  comment_id: comment,
  actor_id: actor,
  parent_comment_id: null,
  body: input().body,
  state: 'visible',
  created_at: '2026-10-15T09:00:00.000Z',
  can_delete: true,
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
class RecordingComments implements PublicationCommentStore {
  calls: unknown[] = [];
  writeValue: unknown = receipt();
  readValue: unknown = row();
  pageValue: unknown = {
    comment_read_version: 1,
    post_id: post,
    items: [row()],
    next_before: null,
  };
  createPublicationComment(
    principal: AuthenticatedPrincipal,
    postId: string,
    value: PublicationCommentInput,
  ): Promise<unknown> {
    this.calls.push({ kind: 'create', principal, postId, value });
    return Promise.resolve(this.writeValue);
  }
  deletePublicationComment(
    principal: AuthenticatedPrincipal,
    postId: string,
    commentId: string,
  ): Promise<unknown> {
    this.calls.push({ kind: 'delete', principal, postId, commentId });
    return Promise.resolve(this.writeValue);
  }
  readPublicationComment(
    principal: AuthenticatedPrincipal,
    postId: string,
    commentId: string,
  ): Promise<unknown> {
    this.calls.push({ kind: 'read', principal, postId, commentId });
    return Promise.resolve(this.readValue);
  }
  listPublicationComments(
    principal: AuthenticatedPrincipal,
    postId: string,
    limit: number,
    before?: string,
  ): Promise<unknown> {
    this.calls.push({ kind: 'list', principal, postId, limit, before });
    return Promise.resolve(this.pageValue);
  }
}
async function makeApp(
  comments?: PublicationCommentStore,
  hasSession = true,
  versionedComments?: PublicationVersionedCommentStore,
) {
  const unused = () =>
    Promise.reject(new Error('private/legacy/publication writer must not run'));
  const publicationStore: PublicationStore = {
    prepare: unused,
    putImage: unused,
    commit: unused,
    status: unused,
    ...(comments === undefined ? {} : { comments }),
    ...(versionedComments === undefined ? {} : { versionedComments }),
  };
  return buildApp({
    config,
    store: new UnavailableSyncStore(),
    publicationStore,
    authVerifier: {
      verifyBearerToken: (token) => {
        if (token !== 'owner-token') throw authenticationRequired();
        return Promise.resolve({
          subject: owner,
          accessToken: token,
          ...(hasSession ? { sessionId: session } : {}),
        });
      },
    },
  });
}
void test('comment routes remain dark without explicit publication comment composition', async () => {
  const app = await makeApp();
  try {
    for (const r of [
      { method: 'POST' as const, url: path, payload: input() },
      { method: 'GET' as const, url: path },
      { method: 'GET' as const, url: path + '/' + comment },
      { method: 'DELETE' as const, url: path + '/' + comment },
    ])
      assert.equal((await app.inject({ ...r, headers })).statusCode, 404);
  } finally {
    await app.close();
  }
});
void test('authored comment create/read/page/delete use only server principal and strict separate targets', async () => {
  const s = new RecordingComments(),
    app = await makeApp(s);
  try {
    const create = await app.inject({
      method: 'POST',
      url: path,
      headers: jsonHeaders,
      payload: JSON.stringify(input()),
    });
    assert.equal(create.statusCode, 200);
    assert.deepEqual(create.json(), receipt());
    assert.equal(create.headers['cache-control'], 'no-store');
    assert(!create.body.includes(input().body));
    const read = await app.inject({ url: path + '/' + comment, headers });
    assert.equal(read.statusCode, 200);
    assert.deepEqual(read.json(), row());
    const page = await app.inject({
      url: path + '?limit=7&before=' + actor,
      headers,
    });
    assert.equal(page.statusCode, 200);
    assert.deepEqual(page.json(), s.pageValue);
    s.writeValue = {
      ...receipt(),
      state: 'deleted',
      comment_revision: 2,
      deleted_at: '2026-10-15T09:01:00.000Z',
    };
    const del = await app.inject({
      method: 'DELETE',
      url: path + '/' + comment,
      headers,
    });
    assert.equal(del.statusCode, 200);
    assert.deepEqual(del.json(), s.writeValue);
    const principal = {
      subject: owner,
      accessToken: 'owner-token',
      sessionId: session,
    };
    assert.deepEqual(s.calls, [
      {
        kind: 'create',
        principal,
        postId: post,
        value: {
          requestId: request,
          body: input().body,
          parentCommentId: null,
        },
      },
      { kind: 'read', principal, postId: post, commentId: comment },
      { kind: 'list', principal, postId: post, limit: 7, before: actor },
      { kind: 'delete', principal, postId: post, commentId: comment },
    ]);
  } finally {
    await app.close();
  }
});
void test('missing auth/session and injected private or malformed input create no comment calls', async () => {
  const s = new RecordingComments(),
    app = await makeApp(s),
    noSession = await makeApp(s, false);
  try {
    assert.equal(
      (await app.inject({ method: 'POST', url: path, payload: input() }))
        .statusCode,
      401,
    );
    assert.equal(
      (await noSession.inject({ url: path, headers })).statusCode,
      401,
    );
    for (const v of [
      null,
      [],
      {},
      { ...input(), owner_id: owner },
      { ...input(), health_id: 'PRIVATE' },
      { ...input(), request_id: actor },
      { ...input(), parent_comment_id: post },
      { ...input(), parent_comment_id: 7 },
      { ...input(), body: ' ' },
      { ...input(), body: 'a'.repeat(2001) },
      { ...input(), body: '\u0000' },
      { ...input(), body: '\ud800' },
    ])
      assert.equal(
        (
          await app.inject({
            method: 'POST',
            url: path,
            headers: jsonHeaders,
            payload: JSON.stringify(v),
          })
        ).statusCode,
        400,
      );
    for (const payload of [
      '{"request_id":"' +
        request +
        '","body":"PRIVATE","body":"visible","parent_comment_id":null}',
      '\ufeff' + JSON.stringify(input()),
      '[]',
      '{',
      JSON.stringify({ ...input(), body: 'x'.repeat(17000) }),
    ])
      assert(
        [400, 413].includes(
          (
            await app.inject({
              method: 'POST',
              url: path,
              headers: jsonHeaders,
              payload,
            })
          ).statusCode,
        ),
      );
    for (const url of [
      path + '?owner=' + owner,
      path + '?limit=0',
      path + '?limit=51',
      path + '?limit=01',
      path + '?limit=2&limit=3',
      path + '?before=not-id',
      path + '?limit=2&private_id=x',
    ])
      assert.equal((await app.inject({ url, headers })).statusCode, 400);
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: path + '?owner=' + owner,
          headers: jsonHeaders,
          payload: JSON.stringify(input()),
        })
      ).statusCode,
      400,
    );
    assert.equal(
      (
        await app.inject({
          method: 'DELETE',
          url: path + '/' + comment,
          headers: jsonHeaders,
          payload: '{}',
        })
      ).statusCode,
      400,
    );
    assert.equal(
      (await app.inject({ url: path + '/not-id', headers })).statusCode,
      400,
    );
    assert.deepEqual(s.calls, []);
  } finally {
    await app.close();
    await noSession.close();
  }
});
void test('comment body bounds count Unicode scalars and accept astral text at exact limit', async () => {
  const s = new RecordingComments(),
    app = await makeApp(s);
  try {
    const body = '🏃'.repeat(2000);
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: path,
          headers: jsonHeaders,
          payload: JSON.stringify({ ...input(), body }),
        })
      ).statusCode,
      200,
    );
    assert.equal(s.calls.length, 1);
  } finally {
    await app.close();
  }
});
void test('malformed or private-field comment receipt and recipient views fail closed', async () => {
  const s = new RecordingComments(),
    app = await makeApp(s);
  try {
    for (const v of [
      null,
      {},
      { ...receipt(), body: 'PRIVATE' },
      { ...receipt(), owner_id: owner },
      { ...receipt(), post_id: actor },
      { ...receipt(), actor_id: owner },
      { ...receipt(), parent_comment_id: actor },
      { ...receipt(), comment_id: post },
      { ...receipt(), request_id: actor },
      { ...receipt(), created_at: '2026-02-31T09:00:00.000Z' },
      { ...receipt(), state: 'deleted', comment_revision: 1 },
      { ...receipt(), deleted_at: '2026-10-15T09:01:00.000Z' },
    ]) {
      s.writeValue = v;
      assert.equal(
        (
          await app.inject({
            method: 'POST',
            url: path,
            headers: jsonHeaders,
            payload: JSON.stringify(input()),
          })
        ).statusCode,
        502,
      );
    }
    for (const v of [
      null,
      {},
      { ...row(), owner_id: owner },
      { ...row(), body: '\u0000' },
      { ...row(), actor_id: owner },
      { ...row(), state: 'deleted' },
      { ...row(), can_delete: 'true' },
      { ...row(), comment_id: actor },
      { ...row(), created_at: '2026-02-31T09:00:00.000Z' },
    ]) {
      s.readValue = v;
      assert.equal(
        (await app.inject({ url: path + '/' + comment, headers })).statusCode,
        502,
      );
    }
    s.readValue = { ...row(), state: 'deleted', body: null, actor_id: null };
    assert.equal(
      (await app.inject({ url: path + '/' + comment, headers })).statusCode,
      200,
    );
  } finally {
    await app.close();
  }
});
void test('comment pages reject duplicate/over-limit/foreign items and invalid continuation', async () => {
  const s = new RecordingComments(),
    app = await makeApp(s);
  try {
    for (const v of [
      null,
      {},
      { ...(s.pageValue as object), owner_id: owner },
      {
        comment_read_version: 1,
        post_id: post,
        items: [row(), row()],
        next_before: null,
      },
      {
        comment_read_version: 1,
        post_id: actor,
        items: [row()],
        next_before: null,
      },
      {
        comment_read_version: 1,
        post_id: post,
        items: [],
        next_before: comment,
      },
      {
        comment_read_version: 1,
        post_id: post,
        items: [row()],
        next_before: actor,
      },
    ]) {
      s.pageValue = v;
      assert.equal(
        (await app.inject({ url: path + '?limit=1', headers })).statusCode,
        502,
      );
    }
    s.pageValue = {
      comment_read_version: 1,
      post_id: post,
      items: [row()],
      next_before: comment,
    };
    assert.equal(
      (await app.inject({ url: path + '?before=' + comment, headers }))
        .statusCode,
      502,
    );
  } finally {
    await app.close();
  }
});

void test('delete requires a deleted acknowledgment and create binds exact requested reply parent', async () => {
  const s = new RecordingComments(),
    app = await makeApp(s);
  try {
    assert.equal(
      (
        await app.inject({
          method: 'DELETE',
          url: path + '/' + comment,
          headers,
        })
      ).statusCode,
      502,
    );
    const payload = JSON.stringify({ ...input(), parent_comment_id: actor });
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: path,
          headers: jsonHeaders,
          payload,
        })
      ).statusCode,
      502,
    );
    s.writeValue = { ...receipt(), parent_comment_id: actor };
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: path,
          headers: jsonHeaders,
          payload,
        })
      ).statusCode,
      200,
    );
  } finally {
    await app.close();
  }
});

class RecordingRootComments extends RecordingComments {
  rootValue: unknown = {
    comment_root_version: 1,
    post_id: post,
    comment_id: comment,
    state: 'available',
    root: row(),
  };
  readPublicationCommentRoot(
    p: AuthenticatedPrincipal,
    postId: string,
    commentId: string,
  ): Promise<unknown> {
    this.calls.push({ kind: 'root', p, postId, commentId });
    return Promise.resolve(this.rootValue);
  }
}
void test('optional root context stays dark without explicit root capability', async () => {
  const store = new RecordingComments(),
    app = await makeApp(store);
  try {
    assert.equal(
      (
        await app.inject({
          method: 'GET',
          url: path + '/' + comment + '/root',
          headers,
        })
      ).statusCode,
      404,
    );
    assert.equal(store.calls.length, 0);
  } finally {
    await app.close();
  }
});
void test('qualified root context exposes only strict current root or explicit absence', async () => {
  const store = new RecordingRootComments(),
    app = await makeApp(store);
  try {
    const result = await app.inject({
      method: 'GET',
      url: path + '/' + comment + '/root',
      headers,
    });
    assert.equal(result.statusCode, 200);
    assert.equal(result.headers['cache-control'], 'no-store');
    assert.deepEqual(result.json(), store.rootValue);
    store.rootValue = {
      comment_root_version: 1,
      post_id: post,
      comment_id: comment,
      state: 'unavailable',
      root: null,
    };
    assert.deepEqual(
      (
        await app.inject({
          method: 'GET',
          url: path + '/' + comment + '/root',
          headers,
        })
      ).json(),
      store.rootValue,
    );
    assert.deepEqual(store.calls, [
      {
        kind: 'root',
        p: { subject: owner, sessionId: session, accessToken: 'owner-token' },
        postId: post,
        commentId: comment,
      },
      {
        kind: 'root',
        p: { subject: owner, sessionId: session, accessToken: 'owner-token' },
        postId: post,
        commentId: comment,
      },
    ]);
  } finally {
    await app.close();
  }
});
void test('root responses refuse private fields, mismatched source/post and non-root nested views', async () => {
  const store = new RecordingRootComments(),
    app = await makeApp(store),
    base = {
      comment_root_version: 1,
      post_id: post,
      comment_id: comment,
      state: 'available',
      root: row(),
    };
  try {
    for (const change of [
      { profile_id: owner },
      { post_id: actor },
      { comment_id: actor },
      { state: 'unavailable' },
      { root: null },
      { root: { ...row(), owner_id: owner } },
      { root: { ...row(), parent_comment_id: actor } },
    ]) {
      store.rootValue = { ...base, ...change };
      assert.equal(
        (
          await app.inject({
            method: 'GET',
            url: path + '/' + comment + '/root',
            headers,
          })
        ).statusCode,
        502,
      );
    }
  } finally {
    await app.close();
  }
});
void test('root requests derive auth and reject query/subject injection before store', async () => {
  for (const session of [true, false]) {
    const store = new RecordingRootComments(),
      app = await makeApp(store, session);
    try {
      assert.equal(
        (
          await app.inject({
            method: 'GET',
            url: path + '/' + comment + '/root',
          })
        ).statusCode,
        401,
      );
      assert.equal(
        (
          await app.inject({
            method: 'GET',
            url: path + '/' + comment + '/root?owner=' + owner,
            headers,
          })
        ).statusCode,
        session ? 400 : 401,
      );
      assert.equal(store.calls.length, 0);
    } finally {
      await app.close();
    }
  }
});

class CurrentComments implements PublicationVersionedCommentStore {
  calls: unknown[] = [];
  writeValue: unknown = receipt();
  readValue: unknown = {
    ...row(),
    comment_read_version: 2,
    publication_revision: 7,
  };
  rootValue: unknown = {
    comment_root_version: 2,
    publication_revision: 7,
    post_id: post,
    comment_id: comment,
    state: 'available',
    root: this.readValue,
  };
  pageValue: unknown = {
    comment_read_version: 2,
    publication_revision: 7,
    post_id: post,
    items: [this.readValue],
    next_before: null,
  };
  createPublicationCommentV2(
    principal: AuthenticatedPrincipal,
    postId: string,
    value: PublicationVersionedCommentInput,
  ): Promise<unknown> {
    this.calls.push({ kind: 'create', principal, postId, value });
    return Promise.resolve(this.writeValue);
  }
  readPublicationCommentV2(
    principal: AuthenticatedPrincipal,
    postId: string,
    revision: number,
    commentId: string,
  ): Promise<unknown> {
    this.calls.push({ kind: 'read', principal, postId, revision, commentId });
    return Promise.resolve(this.readValue);
  }
  readPublicationCommentRootV2(
    principal: AuthenticatedPrincipal,
    postId: string,
    revision: number,
    commentId: string,
  ): Promise<unknown> {
    this.calls.push({ kind: 'root', principal, postId, revision, commentId });
    return Promise.resolve(this.rootValue);
  }
  listPublicationCommentsV2(
    principal: AuthenticatedPrincipal,
    postId: string,
    revision: number,
    limit: number,
    before?: string,
  ): Promise<unknown> {
    this.calls.push({
      kind: 'list',
      principal,
      postId,
      revision,
      limit,
      before,
    });
    return Promise.resolve(this.pageValue);
  }
}
class RootComments extends RecordingComments {
  rootValue: unknown = {
    comment_root_version: 1,
    post_id: post,
    comment_id: comment,
    state: 'available',
    root: row(),
  };
  readPublicationCommentRoot(
    principal: AuthenticatedPrincipal,
    postId: string,
    commentId: string,
  ): Promise<unknown> {
    this.calls.push({ kind: 'root', principal, postId, commentId });
    return Promise.resolve(this.rootValue);
  }
}
void test('legacy comment GET payload framing fails before root, detail or page I/O', async () => {
  const old = new RootComments(),
    app = await makeApp(old);
  try {
    for (const url of [
      path,
      path + '/' + comment,
      path + '/' + comment + '/root',
    ])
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
    for (const url of [
      path,
      path + '/' + comment,
      path + '/' + comment + '/root',
    ])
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
void test('legacy comment receipts, views, root and pages reconstruct checked serialization only', async () => {
  const old = new RootComments(),
    app = await makeApp(old),
    poison = { toJSON: () => ({ private: 'PRIVATE' }) };
  old.writeValue = Object.assign(Object.create(poison) as object, receipt());
  old.readValue = Object.assign(Object.create(poison) as object, row());
  old.rootValue = Object.assign(Object.create(poison) as object, {
    comment_root_version: 1,
    post_id: post,
    comment_id: comment,
    state: 'available',
    root: old.readValue,
  });
  old.pageValue = Object.assign(Object.create(poison) as object, {
    comment_read_version: 1,
    post_id: post,
    items: [old.readValue],
    next_before: null,
  });
  try {
    const write = await app.inject({
      method: 'POST',
      url: path,
      headers: jsonHeaders,
      payload: JSON.stringify(input()),
    });
    assert.equal(write.statusCode, 200);
    assert.deepEqual(write.json(), receipt());
    const view = await app.inject({ url: path + '/' + comment, headers });
    assert.equal(view.statusCode, 200);
    assert.deepEqual(view.json(), row());
    const root = await app.inject({
      url: path + '/' + comment + '/root',
      headers,
    });
    assert.equal(root.statusCode, 200);
    assert.deepEqual(root.json(), {
      comment_root_version: 1,
      post_id: post,
      comment_id: comment,
      state: 'available',
      root: row(),
    });
    const page = await app.inject({ url: path, headers });
    assert.equal(page.statusCode, 200);
    assert.deepEqual(page.json(), {
      comment_read_version: 1,
      post_id: post,
      items: [row()],
      next_before: null,
    });
  } finally {
    await app.close();
  }
});
void test('v2 comment command retains captured revision, exact authored bytes and historical wire-v1 ACK', async () => {
  const old = new RecordingComments(),
    current = new CurrentComments(),
    app = await makeApp(old, true, current);
  try {
    const body = {
      ...input(),
      body: '\ufeffChosen exact comment',
      write_version: 2,
      publication_revision: 7,
    };
    const reply = await app.inject({
      method: 'POST',
      url: path,
      headers: jsonHeaders,
      payload: JSON.stringify(body),
    });
    assert.equal(reply.statusCode, 200);
    assert.deepEqual(reply.json(), receipt());
    assert.deepEqual(current.calls, [
      {
        kind: 'create',
        principal: {
          subject: owner,
          accessToken: 'owner-token',
          sessionId: session,
        },
        postId: post,
        value: {
          requestId: request,
          body: body.body,
          parentCommentId: null,
          publicationRevision: 7,
        },
      },
    ]);
    assert.deepEqual(old.calls, []);
    const legacyRequest = '0199a000-0000-7000-8000-000000000002';
    old.writeValue = { ...receipt(), request_id: legacyRequest };
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: path,
          headers: jsonHeaders,
          payload: JSON.stringify({ ...input(), request_id: legacyRequest }),
        })
      ).statusCode,
      200,
    );
    assert.equal(old.calls.length, 1);
    assert.equal(current.calls.length, 1);
  } finally {
    await app.close();
  }
});
void test('comment v2 command refuses partial protocol pairs, missing capability and extra authority without fallback', async () => {
  const old = new RecordingComments(),
    current = new CurrentComments(),
    app = await makeApp(old, true, current),
    absent = await makeApp(old);
  try {
    const good = { ...input(), write_version: 2, publication_revision: 7 };
    assert.equal(
      (
        await absent.inject({
          method: 'POST',
          url: path,
          headers: jsonHeaders,
          payload: JSON.stringify(good),
        })
      ).statusCode,
      400,
    );
    for (const body of [
      { ...input(), write_version: 2 },
      { ...input(), publication_revision: 7 },
      ...['2', 1, null].map((write_version) => ({ ...good, write_version })),
      ...[0, -1, 1.5, '7', 2147483648].map((publication_revision) => ({
        ...good,
        publication_revision,
      })),
      { ...good, owner_id: 'PRIVATE' },
    ])
      assert.equal(
        (
          await app.inject({
            method: 'POST',
            url: path,
            headers: jsonHeaders,
            payload: JSON.stringify(body),
          })
        ).statusCode,
        400,
      );
    assert.deepEqual(old.calls, []);
    assert.deepEqual(current.calls, []);
  } finally {
    await app.close();
    await absent.close();
  }
});
void test('v2 comment detail, qualified root and paging require exact current-head query before transport', async () => {
  const old = new RootComments(),
    current = new CurrentComments(),
    app = await makeApp(old, true, current);
  try {
    for (const suffix of ['', '/' + comment, '/' + comment + '/root']) {
      for (const query of [
        'revision=7',
        'read_version=2',
        'read_version=1&revision=7',
        'read_version=2&revision=07',
        'read_version=2&revision=2147483648',
        'read_version=2&revision=7&revision=7',
        'read_version=2&revision=7&owner=x',
      ])
        assert.equal(
          (await app.inject({ url: path + suffix + '?' + query, headers }))
            .statusCode,
          400,
        );
      for (const framing of [
        { 'content-length': '7' },
        { 'transfer-encoding': 'chunked' },
      ])
        assert.equal(
          (
            await app.inject({
              url: path + suffix + '?read_version=2&revision=7',
              headers: { ...headers, ...framing },
              payload: 'PRIVATE',
            })
          ).statusCode,
          400,
        );
    }
    assert.deepEqual(old.calls, []);
    assert.deepEqual(current.calls, []);
    const detail = await app.inject({
      url: path + '/' + comment + '?read_version=2&revision=7',
      headers,
    });
    assert.equal(detail.statusCode, 200);
    assert.deepEqual(detail.json(), current.readValue);
    const root = await app.inject({
      url: path + '/' + comment + '/root?read_version=2&revision=7',
      headers,
    });
    assert.equal(root.statusCode, 200);
    assert.deepEqual(root.json(), current.rootValue);
    const page = await app.inject({
      url: path + '?read_version=2&revision=7&limit=7',
      headers,
    });
    assert.equal(page.statusCode, 200);
    assert.deepEqual(page.json(), current.pageValue);
    assert.equal(current.calls.length, 3);
    assert.deepEqual(old.calls, []);
  } finally {
    await app.close();
  }
});
void test('v2 comment read refuses mixed or substituted head rows while owned deletion remains unchanged', async () => {
  const old = new RootComments(),
    current = new CurrentComments(),
    app = await makeApp(old, true, current);
  try {
    for (const value of [
      row(),
      { ...row(), comment_read_version: 2, publication_revision: 6 },
      {
        ...row(),
        comment_read_version: 2,
        publication_revision: 7,
        private: 'PRIVATE',
      },
    ]) {
      current.readValue = value;
      assert.equal(
        (
          await app.inject({
            url: path + '/' + comment + '?read_version=2&revision=7',
            headers,
          })
        ).statusCode,
        502,
      );
      current.rootValue = {
        comment_root_version: 2,
        publication_revision: 7,
        post_id: post,
        comment_id: comment,
        state: 'available',
        root: value,
      };
      assert.equal(
        (
          await app.inject({
            url: path + '/' + comment + '/root?read_version=2&revision=7',
            headers,
          })
        ).statusCode,
        502,
      );
      current.pageValue = {
        comment_read_version: 2,
        publication_revision: 7,
        post_id: post,
        items: [value],
        next_before: null,
      };
      assert.equal(
        (
          await app.inject({
            url: path + '?read_version=2&revision=7',
            headers,
          })
        ).statusCode,
        502,
      );
    }
    old.writeValue = {
      ...receipt(),
      state: 'deleted',
      comment_revision: 2,
      deleted_at: '2026-10-15T09:01:00.000Z',
    };
    const removed = await app.inject({
      method: 'DELETE',
      url: path + '/' + comment,
      headers,
    });
    assert.equal(removed.statusCode, 200);
    assert.deepEqual(removed.json(), old.writeValue);
    assert.deepEqual(old.calls, [
      {
        kind: 'delete',
        principal: {
          subject: owner,
          accessToken: 'owner-token',
          sessionId: session,
        },
        postId: post,
        commentId: comment,
      },
    ]);
  } finally {
    await app.close();
  }
});
