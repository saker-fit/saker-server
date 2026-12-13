import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../src/app.js';
import type { SakerApiConfig } from '../src/config.js';
import { authenticationRequired } from '../src/errors.js';
import type { AuthenticatedPrincipal } from '../src/protocol.js';
import type { PublicationStore } from '../src/publication-store.js';
import type {
  PublicationReactionStore,
  PublicationNotificationStore,
  PublicationVersionedReactionStore,
  PublicationVersionedNotificationStore,
} from '../src/publication-engagement-store.js';
import { UnavailableSyncStore } from '../src/store.js';
const owner = '11111111-2222-4333-8444-555555555555',
  actor = '99999999-2222-4333-8444-555555555555',
  post = '88888888-2222-4333-8444-555555555555',
  comment = '77777777-2222-4333-8444-555555555555',
  session = '66666666-2222-4333-8444-555555555555',
  reactionId = '55555555-2222-4333-8444-555555555555',
  notificationId = '44444444-2222-4333-8444-555555555555',
  requestId = '0199a000-0000-7000-8000-000000000001';
const path = `/api/v1/social-publications/${post}`,
  notificationPath = '/api/v1/social-publication-notifications',
  headers = { authorization: 'Bearer owner-token' },
  jsonHeaders = { ...headers, 'content-type': 'application/json' };
const receipt = () => ({
  reaction_version: 1,
  request_id: requestId,
  reaction_id: reactionId,
  post_id: post,
  comment_id: null,
  actor_id: actor,
  reaction_revision: 1,
  state: 'liked',
  created_at: '2026-10-15T09:00:00.123Z',
  undone_at: null,
});
const notice = () => ({
  publication_notification_version: 1,
  notification_id: notificationId,
  kind: 'post_like',
  actor_id: actor,
  post_id: post,
  comment_id: null,
  created_at: '2026-10-15T09:00:00.123Z',
  read_at: null,
});
class RecordingEngagement
  implements PublicationReactionStore, PublicationNotificationStore
{
  calls: unknown[] = [];
  writeValue: unknown = receipt();
  noticeValue: unknown = { ...notice(), read_at: '2026-10-15T09:01:00.123Z' };
  engagementValue: unknown = {
    engagement_version: 1,
    post_id: post,
    comment_id: null,
    like_count: 1,
    liked_by_me: true,
    my_reaction_id: reactionId,
  };
  pageValue: unknown = {
    publication_notification_version: 1,
    items: [notice()],
    next_before: null,
  };
  countValue: unknown = {
    publication_notification_version: 1,
    unread_count: 1,
  };
  likePublication(
    p: AuthenticatedPrincipal,
    postId: string,
    request: string,
    commentId: string | null,
  ): Promise<unknown> {
    this.calls.push({ kind: 'like', p, postId, request, commentId });
    return Promise.resolve(this.writeValue);
  }
  unlikePublication(
    p: AuthenticatedPrincipal,
    postId: string,
    reaction: string,
  ): Promise<unknown> {
    this.calls.push({ kind: 'undo', p, postId, reaction });
    return Promise.resolve(this.writeValue);
  }
  readPublicationEngagement(
    p: AuthenticatedPrincipal,
    postId: string,
    commentId: string | null,
  ): Promise<unknown> {
    this.calls.push({ kind: 'engagement', p, postId, commentId });
    return Promise.resolve(this.engagementValue);
  }
  listPublicationNotifications(
    p: AuthenticatedPrincipal,
    limit: number,
    before?: string,
  ): Promise<unknown> {
    this.calls.push({ kind: 'list', p, limit, before });
    return Promise.resolve(this.pageValue);
  }
  countPublicationNotifications(p: AuthenticatedPrincipal): Promise<unknown> {
    this.calls.push({ kind: 'count', p });
    return Promise.resolve(this.countValue);
  }
  markPublicationNotificationRead(
    p: AuthenticatedPrincipal,
    id: string,
  ): Promise<unknown> {
    this.calls.push({ kind: 'read', p, id });
    return Promise.resolve(this.noticeValue);
  }
}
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
async function makeApp(
  store?: RecordingEngagement,
  hasSession = true,
  reactions = true,
  notifications = true,
  current?: CurrentEngagement,
) {
  const unused = () =>
    Promise.reject(new Error('private/legacy adapter must not run'));
  const publicationStore: PublicationStore = {
    prepare: unused,
    putImage: unused,
    commit: unused,
    status: unused,
    ...(store !== undefined && reactions ? { reactions: store } : {}),
    ...(store !== undefined && notifications ? { notifications: store } : {}),
    ...(current !== undefined && reactions
      ? { versionedReactions: current }
      : {}),
    ...(current !== undefined && notifications
      ? { versionedNotifications: current }
      : {}),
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
void test('engagement routes are separately dark unless explicitly composed', async () => {
  for (const enabled of [undefined, new RecordingEngagement()]) {
    const app = await makeApp(enabled, true, enabled !== undefined, false);
    try {
      assert.equal(
        (await app.inject({ method: 'GET', url: notificationPath, headers }))
          .statusCode,
        404,
      );
      if (enabled === undefined)
        assert.equal(
          (
            await app.inject({
              method: 'GET',
              url: path + '/engagement',
              headers,
            })
          ).statusCode,
          404,
        );
    } finally {
      await app.close();
    }
  }
});
void test('Like and bodyless original Undo retain the authenticated principal and strict target', async () => {
  const store = new RecordingEngagement(),
    app = await makeApp(store);
  try {
    const result = await app.inject({
      method: 'POST',
      url: path + '/reactions',
      headers: jsonHeaders,
      payload: { request_id: requestId, comment_id: null },
    });
    assert.equal(result.statusCode, 200);
    assert.equal(result.headers['cache-control'], 'no-store');
    assert.deepEqual(result.json(), receipt());
    store.writeValue = {
      ...receipt(),
      state: 'undone',
      reaction_revision: 2,
      undone_at: '2026-10-15T09:01:00.123Z',
    };
    assert.equal(
      (
        await app.inject({
          method: 'DELETE',
          url: path + '/reactions/' + reactionId,
          headers,
        })
      ).statusCode,
      200,
    );
    assert.deepEqual(store.calls, [
      {
        kind: 'like',
        p: { subject: owner, accessToken: 'owner-token', sessionId: session },
        postId: post,
        request: requestId,
        commentId: null,
      },
      {
        kind: 'undo',
        p: { subject: owner, accessToken: 'owner-token', sessionId: session },
        postId: post,
        reaction: reactionId,
      },
    ]);
  } finally {
    await app.close();
  }
});
void test('authenticated gates run before every reaction or notification store call', async () => {
  for (const hasSession of [true, false]) {
    const store = new RecordingEngagement(),
      app = await makeApp(store, hasSession);
    try {
      for (const [method, url, payload] of [
        [
          'POST',
          path + '/reactions',
          { request_id: requestId, comment_id: null },
        ],
        ['DELETE', path + '/reactions/' + reactionId, undefined],
        ['GET', path + '/engagement', undefined],
        ['GET', notificationPath, undefined],
        ['GET', notificationPath + '/count', undefined],
        ['PUT', notificationPath + '/' + notificationId + '/read', undefined],
      ] as const) {
        const r = await app.inject({
          method,
          url,
          ...(hasSession ? {} : { headers }),
          ...(payload === undefined ? {} : { payload }),
        });
        assert.equal(r.statusCode, 401);
      }
      assert.equal(store.calls.length, 0);
    } finally {
      await app.close();
    }
  }
});
void test('Like rejects malformed UTF8, duplicate keys, extra owner fields and changed identifier kinds', async () => {
  const store = new RecordingEngagement(),
    app = await makeApp(store);
  try {
    const bodies = [
      Buffer.from([0xff]),
      Buffer.from([239, 187, 191, ...Buffer.from('{}')]),
      `{"request_id":"${requestId}","request_id":"${requestId}","comment_id":null}`,
      JSON.stringify({
        request_id: requestId,
        comment_id: null,
        owner_id: owner,
      }),
      JSON.stringify({ request_id: owner, comment_id: null }),
      JSON.stringify({ request_id: requestId, comment_id: post }),
      JSON.stringify({ request_id: requestId }),
      JSON.stringify({ request_id: requestId, comment_id: 7 }),
    ];
    for (const payload of bodies)
      assert.equal(
        (
          await app.inject({
            method: 'POST',
            url: path + '/reactions',
            headers: jsonHeaders,
            payload,
          })
        ).statusCode,
        400,
      );
    assert.equal(store.calls.length, 0);
  } finally {
    await app.close();
  }
});
void test('Like and Undo refuse substituted or private upstream receipts', async () => {
  const store = new RecordingEngagement(),
    app = await makeApp(store);
  try {
    for (const change of [
      { owner_id: owner },
      { actor_id: owner },
      { reaction_id: post },
      { request_id: '0199a000-0000-7000-8000-000000000002' },
      { post_id: actor },
      { comment_id: comment },
      { state: 'undone' },
      { reaction_revision: 2 },
      { created_at: '2026-02-30T00:00:00.000Z' },
      { undone_at: '2026-10-15T09:01:00.123Z' },
    ]) {
      store.writeValue = { ...receipt(), ...change };
      assert.equal(
        (
          await app.inject({
            method: 'POST',
            url: path + '/reactions',
            headers: jsonHeaders,
            payload: { request_id: requestId, comment_id: null },
          })
        ).statusCode,
        502,
      );
    }
    store.writeValue = receipt();
    assert.equal(
      (
        await app.inject({
          method: 'DELETE',
          url: path + '/reactions/' + reactionId,
          headers,
        })
      ).statusCode,
      502,
    );
  } finally {
    await app.close();
  }
});
void test('engagement preserves target-specific counts and rejects inconsistent state', async () => {
  const store = new RecordingEngagement(),
    app = await makeApp(store);
  try {
    assert.equal(
      (await app.inject({ method: 'GET', url: path + '/engagement', headers }))
        .statusCode,
      200,
    );
    store.engagementValue = {
      engagement_version: 1,
      post_id: post,
      comment_id: comment,
      like_count: 0,
      liked_by_me: false,
      my_reaction_id: null,
    };
    assert.equal(
      (
        await app.inject({
          method: 'GET',
          url: path + '/engagement?comment_id=' + comment,
          headers,
        })
      ).statusCode,
      200,
    );
    for (const change of [
      { like_count: -1 },
      { like_count: 8193 },
      { like_count: 1.2 },
      { liked_by_me: true },
      { my_reaction_id: reactionId },
      { comment_id: null },
      { private_profile: owner },
    ]) {
      store.engagementValue = {
        engagement_version: 1,
        post_id: post,
        comment_id: comment,
        like_count: 0,
        liked_by_me: false,
        my_reaction_id: null,
        ...change,
      };
      assert.equal(
        (
          await app.inject({
            method: 'GET',
            url: path + '/engagement?comment_id=' + comment,
            headers,
          })
        ).statusCode,
        502,
      );
    }
    for (const query of [
      '?owner=' + owner,
      '?comment_id=' + post,
      '?comment_id=' + comment + '&comment_id=' + actor,
    ])
      assert.equal(
        (
          await app.inject({
            method: 'GET',
            url: path + '/engagement' + query,
            headers,
          })
        ).statusCode,
        400,
      );
  } finally {
    await app.close();
  }
});
void test('typed notification paging, count and bodyless mark-read use their own namespace', async () => {
  const store = new RecordingEngagement(),
    app = await makeApp(store);
  try {
    for (const url of [notificationPath, notificationPath + '/count']) {
      const r = await app.inject({ method: 'GET', url, headers });
      assert.equal(r.statusCode, 200);
      assert.equal(r.headers['cache-control'], 'no-store');
    }
    assert.equal(
      (
        await app.inject({
          method: 'PUT',
          url: notificationPath + '/' + notificationId + '/read',
          headers,
        })
      ).statusCode,
      200,
    );
    assert.deepEqual(
      store.calls.map((v) => (v as { kind: string }).kind),
      ['list', 'count', 'read'],
    );
  } finally {
    await app.close();
  }
});
void test('notifications reject private fields, foreign IDs, impossible destinations and pagination shadows', async () => {
  const store = new RecordingEngagement(),
    app = await makeApp(store);
  try {
    for (const change of [
      { profile_id: owner },
      { actor_id: owner },
      { post_id: notificationId },
      { kind: 'legacy_comment' },
      { kind: ['comment'], comment_id: comment },
      { kind: ['reply'], comment_id: comment },
      { kind: { value: 'comment' }, comment_id: comment },
      { comment_id: comment },
      { read_at: '2020-01-01T00:00:00.000Z' },
    ]) {
      store.pageValue = {
        publication_notification_version: 1,
        items: [{ ...notice(), ...change }],
        next_before: null,
      };
      assert.equal(
        (await app.inject({ method: 'GET', url: notificationPath, headers }))
          .statusCode,
        502,
      );
    }
    for (const page of [
      { items: [notice(), notice()], next_before: null },
      { items: [notice()], next_before: comment },
      { items: [], next_before: notificationId },
    ]) {
      store.pageValue = { publication_notification_version: 1, ...page };
      assert.equal(
        (await app.inject({ method: 'GET', url: notificationPath, headers }))
          .statusCode,
        502,
      );
    }
    store.noticeValue = notice();
    assert.equal(
      (
        await app.inject({
          method: 'PUT',
          url: notificationPath + '/' + notificationId + '/read',
          headers,
        })
      ).statusCode,
      502,
    );
    for (const url of [
      notificationPath + '?limit=51',
      notificationPath + '?limit=01',
      notificationPath + '?limit=2&limit=3',
      notificationPath + '?before=x',
      notificationPath + '/count?owner=' + owner,
    ])
      assert.equal(
        (await app.inject({ method: 'GET', url, headers })).statusCode,
        400,
      );
    for (const value of [-1, 1.1, '1']) {
      store.countValue = {
        publication_notification_version: 1,
        unread_count: value,
      };
      assert.equal(
        (
          await app.inject({
            method: 'GET',
            url: notificationPath + '/count',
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

class CurrentEngagement
  extends RecordingEngagement
  implements
    PublicationVersionedReactionStore,
    PublicationVersionedNotificationStore
{
  override engagementValue: unknown = {
    engagement_version: 2,
    publication_revision: 7,
    post_id: post,
    comment_id: null,
    like_count: 1,
    liked_by_me: true,
    my_reaction_id: reactionId,
  };
  override noticeValue: unknown = {
    ...notice(),
    publication_notification_version: 2,
    read_at: '2026-10-15T09:01:00.123Z',
  };
  override pageValue: unknown = {
    publication_notification_version: 2,
    items: [{ ...notice(), publication_notification_version: 2 }],
    next_before: null,
  };
  override countValue: unknown = {
    publication_notification_version: 2,
    unread_count: 1,
  };
  likePublicationV2(
    p: AuthenticatedPrincipal,
    postId: string,
    revision: number,
    request: string,
    commentId: string | null,
  ): Promise<unknown> {
    this.calls.push({
      kind: 'likeV2',
      p,
      postId,
      revision,
      request,
      commentId,
    });
    return Promise.resolve(this.writeValue);
  }
  readPublicationEngagementV2(
    p: AuthenticatedPrincipal,
    postId: string,
    revision: number,
    commentId: string | null,
  ): Promise<unknown> {
    this.calls.push({ kind: 'engagementV2', p, postId, revision, commentId });
    return Promise.resolve(this.engagementValue);
  }
  listPublicationNotificationsV2(
    p: AuthenticatedPrincipal,
    limit: number,
    before?: string,
  ): Promise<unknown> {
    this.calls.push({ kind: 'listV2', p, limit, before });
    return Promise.resolve(this.pageValue);
  }
  countPublicationNotificationsV2(p: AuthenticatedPrincipal): Promise<unknown> {
    this.calls.push({ kind: 'countV2', p });
    return Promise.resolve(this.countValue);
  }
  markPublicationNotificationReadV2(
    p: AuthenticatedPrincipal,
    id: string,
  ): Promise<unknown> {
    this.calls.push({ kind: 'readV2', p, id });
    return Promise.resolve(this.noticeValue);
  }
}
void test('legacy engagement and notification GET framing rejects ignored payload before transport', async () => {
  const store = new RecordingEngagement(),
    app = await makeApp(store);
  try {
    for (const url of [
      path + '/engagement',
      notificationPath,
      notificationPath + '/count',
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
    assert.deepEqual(store.calls, []);
    for (const url of [
      path + '/engagement',
      notificationPath,
      notificationPath + '/count',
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
void test('legacy engagement and notification disclosures reconstruct checked outer and nested objects', async () => {
  const store = new RecordingEngagement(),
    app = await makeApp(store),
    poison = { toJSON: () => ({ private: 'PRIVATE' }) };
  const expectedEngagement = store.engagementValue,
    expectedPage = store.pageValue,
    expectedCount = store.countValue,
    expectedNotice = store.noticeValue;
  store.writeValue = Object.assign(Object.create(poison) as object, receipt());
  store.engagementValue = Object.assign(
    Object.create(poison) as object,
    expectedEngagement,
  );
  store.pageValue = Object.assign(Object.create(poison) as object, {
    ...(expectedPage as object),
    items: [Object.assign(Object.create(poison) as object, notice())],
  });
  store.countValue = Object.assign(
    Object.create(poison) as object,
    expectedCount,
  );
  store.noticeValue = Object.assign(
    Object.create(poison) as object,
    expectedNotice,
  );
  try {
    const write = await app.inject({
      method: 'POST',
      url: path + '/reactions',
      headers: jsonHeaders,
      payload: JSON.stringify({ request_id: requestId, comment_id: null }),
    });
    assert.equal(write.statusCode, 200);
    assert.deepEqual(write.json(), receipt());
    for (const [url, value] of [
      [path + '/engagement', expectedEngagement],
      [notificationPath, expectedPage],
      [notificationPath + '/count', expectedCount],
    ] as const) {
      const reply = await app.inject({ url, headers });
      assert.equal(reply.statusCode, 200);
      assert.deepEqual(reply.json(), value);
      assert(!reply.body.includes('PRIVATE'));
    }
    const read = await app.inject({
      method: 'PUT',
      url: notificationPath + '/' + notificationId + '/read',
      headers,
    });
    assert.equal(read.statusCode, 200);
    assert.deepEqual(read.json(), expectedNotice);
  } finally {
    await app.close();
  }
});
void test('v2 Like binds captured publication head while original wire-v1 acknowledgment and owned Undo remain stable', async () => {
  const old = new RecordingEngagement(),
    current = new CurrentEngagement(),
    app = await makeApp(old, true, true, true, current);
  const p = { subject: owner, sessionId: session, accessToken: 'owner-token' };
  try {
    const reply = await app.inject({
      method: 'POST',
      url: path + '/reactions',
      headers: jsonHeaders,
      payload: JSON.stringify({
        request_id: requestId,
        comment_id: null,
        write_version: 2,
        publication_revision: 7,
      }),
    });
    assert.equal(reply.statusCode, 200);
    assert.deepEqual(reply.json(), receipt());
    assert.deepEqual(current.calls, [
      {
        kind: 'likeV2',
        p,
        postId: post,
        revision: 7,
        request: requestId,
        commentId: null,
      },
    ]);
    assert.deepEqual(old.calls, []);
    old.writeValue = {
      ...receipt(),
      state: 'undone',
      reaction_revision: 2,
      undone_at: '2026-10-15T09:01:00.123Z',
    };
    const undo = await app.inject({
      method: 'DELETE',
      url: path + '/reactions/' + reactionId,
      headers,
    });
    assert.equal(undo.statusCode, 200);
    assert.deepEqual(undo.json(), old.writeValue);
    assert.deepEqual(old.calls, [
      { kind: 'undo', p, postId: post, reaction: reactionId },
    ]);
  } finally {
    await app.close();
  }
});
void test('v2 Like rejects missing protocol pairs, invalid revision or absent capability with no downgrade', async () => {
  const old = new RecordingEngagement(),
    current = new CurrentEngagement(),
    app = await makeApp(old, true, true, true, current),
    absent = await makeApp(old);
  const base = { request_id: requestId, comment_id: null },
    good = { ...base, write_version: 2, publication_revision: 7 };
  try {
    assert.equal(
      (
        await absent.inject({
          method: 'POST',
          url: path + '/reactions',
          headers: jsonHeaders,
          payload: JSON.stringify(good),
        })
      ).statusCode,
      400,
    );
    for (const body of [
      { ...base, write_version: 2 },
      { ...base, publication_revision: 7 },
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
            url: path + '/reactions',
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
void test('v2 engagement requires strict current head and rejects mixed or private response without fallback', async () => {
  const old = new RecordingEngagement(),
    current = new CurrentEngagement(),
    app = await makeApp(old, true, true, true, current),
    absent = await makeApp(old);
  try {
    const valid = path + '/engagement?read_version=2&revision=7';
    assert.equal(
      (await absent.inject({ url: valid, headers })).statusCode,
      400,
    );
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
        (await app.inject({ url: path + '/engagement?' + query, headers }))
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
            url: valid,
            headers: { ...headers, ...framing },
            payload: 'PRIVATE',
          })
        ).statusCode,
        400,
      );
    assert.deepEqual(old.calls, []);
    assert.deepEqual(current.calls, []);
    const reply = await app.inject({ url: valid, headers });
    assert.equal(reply.statusCode, 200);
    assert.deepEqual(reply.json(), current.engagementValue);
    const good = current.engagementValue as object;
    for (const value of [
      old.engagementValue,
      { ...good, publication_revision: 6 },
      { ...good, private: 'PRIVATE' },
    ]) {
      current.engagementValue = value;
      const bad = await app.inject({ url: valid, headers });
      assert.equal(bad.statusCode, 502);
      assert(!bad.body.includes('PRIVATE'));
    }
  } finally {
    await app.close();
    await absent.close();
  }
});
void test('v2 notification selection uses qualified pointers and rejects revision-bearing or mixed wire data', async () => {
  const old = new RecordingEngagement(),
    current = new CurrentEngagement(),
    app = await makeApp(old, true, true, true, current),
    absent = await makeApp(old);
  const urls = [
    notificationPath,
    notificationPath + '/count',
    notificationPath + '/' + notificationId + '/read',
  ];
  try {
    for (const [index, url] of urls.entries()) {
      const method = index === 2 ? 'PUT' : 'GET';
      assert.equal(
        (await absent.inject({ method, url: url + '?read_version=2', headers }))
          .statusCode,
        400,
      );
      for (const query of [
        'read_version=1',
        'read_version=02',
        'read_version=2&read_version=2',
        'read_version=2&revision=7',
        'read_version=2&owner=x',
      ])
        assert.equal(
          (await app.inject({ method, url: url + '?' + query, headers }))
            .statusCode,
          400,
        );
    }
    assert.deepEqual(old.calls, []);
    assert.deepEqual(current.calls, []);
    for (const [index, url] of urls.entries()) {
      const reply = await app.inject({
        method: index === 2 ? 'PUT' : 'GET',
        url: url + '?read_version=2',
        headers,
      });
      assert.equal(reply.statusCode, 200);
      assert.equal(reply.headers['cache-control'], 'no-store');
      assert(!reply.body.includes('publication_revision'));
    }
    assert.deepEqual(
      current.calls.map((v) => (v as { kind: string }).kind),
      ['listV2', 'countV2', 'readV2'],
    );
    assert.deepEqual(old.calls, []);
    for (const value of [
      old.pageValue,
      {
        publication_notification_version: 2,
        items: [notice()],
        next_before: null,
      },
      {
        publication_notification_version: 2,
        items: [
          {
            ...notice(),
            publication_notification_version: 2,
            publication_revision: 7,
          },
        ],
        next_before: null,
      },
    ]) {
      current.pageValue = value;
      assert.equal(
        (
          await app.inject({
            url: notificationPath + '?read_version=2',
            headers,
          })
        ).statusCode,
        502,
      );
    }
    current.countValue = old.countValue;
    assert.equal(
      (
        await app.inject({
          url: notificationPath + '/count?read_version=2',
          headers,
        })
      ).statusCode,
      502,
    );
    current.noticeValue = old.noticeValue;
    assert.equal(
      (
        await app.inject({
          method: 'PUT',
          url: notificationPath + '/' + notificationId + '/read?read_version=2',
          headers,
        })
      ).statusCode,
      502,
    );
  } finally {
    await app.close();
    await absent.close();
  }
});
