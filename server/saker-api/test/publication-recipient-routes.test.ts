import type { PublicationActivityRecipientStore } from '../src/publication-activity-recipient-store.js';
import type { PublicationVersionedRecipientStore } from '../src/publication-versioned-recipient-store.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildApp } from '../src/app.js';
import type { SakerApiConfig } from '../src/config.js';
import { authenticationRequired } from '../src/errors.js';
import type { AuthenticatedPrincipal } from '../src/protocol.js';
import type { PublicationRecipientStore } from '../src/publication-recipient-store.js';
import type { PublicationStore } from '../src/publication-store.js';
import { UnavailableSyncStore } from '../src/store.js';

const recipient = '11111111-2222-4333-8444-555555555555',
  profile = '22222222-2222-4333-8444-555555555555',
  actor = '99999999-2222-4333-8444-555555555555',
  post = '88888888-2222-4333-8444-555555555555',
  asset = '77777777-2222-4333-8444-555555555555',
  session = '66666666-2222-4333-8444-555555555555';
const fixture = JSON.parse(
  readFileSync(
    new URL('./fixtures/publication-client-media.json', import.meta.url),
    'utf8',
  ),
) as {
  manifest: {
    mime_type: 'image/png';
    width: number;
    height: number;
    byte_length: number;
    sha256: string;
  };
  base64: string;
};
const headers = { authorization: 'Bearer recipient-token' },
  listPath = `/api/v1/profiles/${profile}/publications`,
  detailPath = `/api/v1/social-publications/${post}`,
  mediaPath = `${detailPath}/media/${asset}`;
const projection = {
  schema_version: 1,
  kind: 'workout_summary',
  metrics_version: 'external-load-volume-v1',
  evidence_class: 'self_claimed',
  working_set_count: 3,
  external_load_volume_kg: 100,
};
const publication = () => ({
  publication_read_version: 1,
  actor_id: actor,
  post_id: post,
  publication_revision: 1,
  published_at: '2026-10-15T06:00:00.000Z',
  audience: 'followers',
  caption: 'Chosen caption',
  projection,
  media: [{ asset_id: asset, slot: 0, ...fixture.manifest }],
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
  supabasePublishableKey: 'synthetic-public-key',
  syncCanarySubjects: [],
  trustedProxyAddresses: false,
};
class RecordingRecipients implements PublicationRecipientStore {
  list: unknown = {
    publication_read_version: 1,
    profile_user_id: profile,
    items: [publication()],
    next_before: null,
  };
  detail: unknown = publication();
  image: unknown = {
    publication_read_version: 1,
    actor_id: actor,
    post_id: post,
    publication_revision: 1,
    asset_id: asset,
    slot: 0,
    ...fixture.manifest,
    image_base64: fixture.base64,
  };
  calls: unknown[] = [];
  imageHandler?: () => Promise<unknown>;
  listProfilePublications(
    principal: AuthenticatedPrincipal,
    profileUserId: string,
    limit: number,
    before?: string,
  ): Promise<unknown> {
    this.calls.push({ principal, profileUserId, limit, before });
    return Promise.resolve(this.list);
  }
  readPublication(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown> {
    this.calls.push({ principal, postId });
    return Promise.resolve(this.detail);
  }
  readPublicationAsset(
    principal: AuthenticatedPrincipal,
    postId: string,
    assetId: string,
  ): Promise<unknown> {
    this.calls.push({ principal, postId, assetId });
    return this.imageHandler?.() ?? Promise.resolve(this.image);
  }
}
async function makeApp(
  recipients?: PublicationRecipientStore,
  beforeVerify?: () => Promise<void>,
  versionedRecipients?: PublicationVersionedRecipientStore,
  activityRecipients?: PublicationActivityRecipientStore,
) {
  const unused = () =>
    Promise.reject(new Error('owner writer must not be invoked'));
  const publicationStore: PublicationStore = {
    prepare: unused,
    putImage: unused,
    commit: unused,
    status: unused,
    ...(recipients === undefined ? {} : { recipients }),
    ...(versionedRecipients === undefined ? {} : { versionedRecipients }),
    ...(activityRecipients === undefined ? {} : { activityRecipients }),
  };
  return buildApp({
    config,
    store: new UnavailableSyncStore(),
    publicationStore,
    authVerifier: {
      verifyBearerToken: async (token) => {
        await beforeVerify?.();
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
void test('general publication routes stay dark without explicit recipient store', async () => {
  const app = await makeApp();
  try {
    for (const url of [listPath, detailPath, mediaPath])
      assert.equal((await app.inject({ url, headers })).statusCode, 404);
  } finally {
    await app.close();
  }
});
void test('recipient list/detail preserve approved projection, opaque IDs, omissions and byte-short-page cursor', async () => {
  const store = new RecordingRecipients();
  store.list = {
    publication_read_version: 1,
    profile_user_id: profile,
    items: [publication()],
    next_before: post,
  };
  const app = await makeApp(store);
  try {
    const listed = await app.inject({ url: listPath + '?limit=2', headers });
    assert.equal(listed.statusCode, 200);
    assert.equal(listed.headers['cache-control'], 'no-store');
    assert.deepEqual(listed.json(), store.list);
    const detail = await app.inject({ url: detailPath, headers });
    assert.equal(detail.statusCode, 200);
    assert.deepEqual(detail.json(), store.detail);
    assert(!detail.body.includes('operation_id'));
    assert(!detail.body.includes('owner_id'));
    assert(!detail.body.includes('workout_id'));
    assert(!detail.body.includes('exercise_count'));
    assert(!detail.body.includes('total_volume_kg'));
    assert(!detail.body.includes('duration_seconds'));
    assert.deepEqual(store.calls[0], {
      principal: {
        subject: recipient,
        sessionId: session,
        accessToken: 'recipient-token',
      },
      profileUserId: profile,
      limit: 2,
      before: undefined,
    });
    store.detail = {
      ...publication(),
      projection: {
        schema_version: 1,
        kind: 'routine_template',
        template_version: 1,
        instructions: 'Chosen instructions',
        exercises: [],
      },
    };
    assert.deepEqual(
      (await app.inject({ url: detailPath, headers })).json(),
      store.detail,
    );
  } finally {
    await app.close();
  }
});
void test('missing sessions and malformed or owner-injected selectors never reach recipient store', async () => {
  const store = new RecordingRecipients(),
    app = await makeApp(store);
  try {
    for (const authorization of [
      '',
      'Bearer missing-session',
      'Bearer invalid',
    ])
      for (const url of [listPath, detailPath, mediaPath])
        assert.equal(
          (await app.inject({ url, headers: { authorization } })).statusCode,
          401,
        );
    for (const url of [
      listPath + '?owner=' + recipient,
      listPath + '?limit=0',
      listPath + '?limit=51',
      listPath + '?limit=1.0',
      listPath + '?before=42',
      '/api/v1/profiles/42/publications',
      detailPath + '?owner=' + recipient,
      detailPath + '/media/private-path',
      mediaPath + '?url=https://evil.example',
    ])
      assert.equal((await app.inject({ url, headers })).statusCode, 400);
    assert.deepEqual(store.calls, []);
  } finally {
    await app.close();
  }
});
void test('general publication API rejects private source fields, forged evidence and inconsistent pages', async () => {
  const store = new RecordingRecipients(),
    app = await makeApp(store);
  try {
    for (const detail of [
      { ...publication(), operation_id: post },
      { ...publication(), private_history: [] },
      { ...publication(), publication_revision: 2 },
      { ...publication(), projection: { ...projection, workout_id: 42 } },
      {
        ...publication(),
        projection: { ...projection, evidence_class: 'official_verified' },
      },
      { ...publication(), published_at: '2026-02-30T06:00:00.000Z' },
      {
        ...publication(),
        media: [{ asset_id: asset, slot: 1, ...fixture.manifest }],
      },
      {
        ...publication(),
        media: [
          {
            asset_id: asset,
            slot: 0,
            ...fixture.manifest,
            storage_path: 'PRIVATE',
          },
        ],
      },
    ]) {
      store.detail = detail;
      const reply = await app.inject({ url: detailPath, headers });
      assert.equal(reply.statusCode, 502);
      assert(!reply.body.includes('PRIVATE'));
    }
    for (const list of [
      {
        publication_read_version: 1,
        profile_user_id: recipient,
        items: [publication()],
        next_before: null,
      },
      {
        publication_read_version: 1,
        profile_user_id: profile,
        items: [publication(), publication()],
        next_before: null,
      },
      {
        publication_read_version: 1,
        profile_user_id: profile,
        items: [publication()],
        next_before: asset,
      },
      {
        publication_read_version: 1,
        profile_user_id: profile,
        items: [],
        next_before: post,
      },
      {
        publication_read_version: 1,
        profile_user_id: profile,
        items: [{ ...publication(), audience: 'private' }],
        next_before: null,
      },
      {
        publication_read_version: 1,
        profile_user_id: profile,
        items: [{ ...publication(), actor_id: profile }],
        next_before: null,
      },
    ]) {
      store.list = list;
      assert.equal(
        (await app.inject({ url: listPath, headers })).statusCode,
        502,
      );
    }
  } finally {
    await app.close();
  }
});
void test('recipient media revalidates exact transformed PNG bytes without Storage or URL fallback', async () => {
  const store = new RecordingRecipients(),
    app = await makeApp(store);
  try {
    const image = await app.inject({ url: mediaPath, headers });
    assert.equal(image.statusCode, 200);
    assert.equal(image.headers['content-type'], 'image/png');
    assert.equal(image.headers['cache-control'], 'no-store');
    assert.equal(image.headers['x-content-type-options'], 'nosniff');
    assert.deepEqual(image.rawPayload, Buffer.from(fixture.base64, 'base64'));
    const original = store.image as Record<string, unknown>;
    for (const bad of [
      { ...original, post_id: asset },
      { ...original, asset_id: post },
      { ...original, sha256: 'a'.repeat(64) },
      { ...original, width: 1201 },
      { ...original, image_base64: fixture.base64 + '\n' },
      { ...original, image_base64: Buffer.from('PRIVATE').toString('base64') },
      { ...original, legacy_public_url: 'https://evil.example/PRIVATE' },
    ]) {
      store.image = bad;
      const reply = await app.inject({ url: mediaPath, headers });
      assert.equal(reply.statusCode, 502);
      assert(!reply.body.includes('PRIVATE'));
    }
  } finally {
    await app.close();
  }
});

void test('media saturation is fail-fast, metadata independent and error completion releases permits', async () => {
  const store = new RecordingRecipients(),
    app = await makeApp(store);
  let release!: () => void,
    entered!: () => void,
    count = 0;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    allEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
  store.imageHandler = async () => {
    if (++count === 4) entered();
    await gate;
    return store.image;
  };
  const pending = Array.from({ length: 4 }, () =>
    app.inject({ url: mediaPath, headers }),
  );
  let busy: number, metadata: number;
  try {
    await allEntered;
    busy = (await app.inject({ url: mediaPath, headers })).statusCode;
    metadata = (await app.inject({ url: detailPath, headers })).statusCode;
  } finally {
    release();
    await Promise.all(pending);
  }
  try {
    assert.equal(busy, 429);
    assert.equal(metadata, 200);
    assert.equal(count, 4);
    store.imageHandler = () =>
      Promise.reject(new Error('PRIVATE backend failure'));
    for (let index = 0; index < 6; index++) {
      const reply = await app.inject({ url: mediaPath, headers });
      assert.equal(reply.statusCode, 500);
      assert(!reply.body.includes('PRIVATE'));
    }
    delete store.imageHandler;
    assert.equal(
      (await app.inject({ url: mediaPath, headers })).statusCode,
      200,
    );
  } finally {
    await app.close();
  }
});
void test('closing a recipient socket does not release its still-held original media work', async () => {
  const store = new RecordingRecipients(),
    app = await makeApp(store);
  let release!: () => void,
    entered!: () => void,
    count = 0;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    allEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
  store.imageHandler = async () => {
    if (++count === 4) entered();
    await gate;
    return store.image;
  };
  const origin = await app.listen({ host: '127.0.0.1', port: 0 }),
    controllers = Array.from({ length: 4 }, () => new AbortController());
  const requests = controllers.map((controller) =>
    fetch(origin + mediaPath, { headers, signal: controller.signal })
      .then(async (reply) => ({
        status: reply.status,
        bytes: await reply.arrayBuffer(),
      }))
      .catch(() => null),
  );
  let busy: number;
  try {
    await allEntered;
    controllers[0]?.abort();
    await requests[0];
    busy = (await fetch(origin + mediaPath, { headers })).status;
  } finally {
    release();
    await Promise.all(requests);
  }
  try {
    assert.equal(busy, 429);
    assert.equal(count, 4);
    delete store.imageHandler;
    assert.equal((await fetch(origin + mediaPath, { headers })).status, 200);
  } finally {
    for (const controller of controllers) controller.abort();
    await app.close();
  }
});

void test('closed-during-auth media never fetches and all four permits remain reusable', async () => {
  const store = new RecordingRecipients();
  let releaseAuth!: () => void,
    enteredAuth!: () => void,
    authCount = 0;
  const authGate = new Promise<void>((resolve) => {
      releaseAuth = resolve;
    }),
    authEntered = new Promise<void>((resolve) => {
      enteredAuth = resolve;
    });
  const app = await makeApp(store, async () => {
    if (++authCount === 1) {
      enteredAuth();
      await authGate;
    }
  });
  let releaseMedia!: () => void,
    enteredMedia!: () => void,
    count = 0;
  const mediaGate = new Promise<void>((resolve) => {
      releaseMedia = resolve;
    }),
    mediaEntered = new Promise<void>((resolve) => {
      enteredMedia = resolve;
    });
  store.imageHandler = async () => {
    if (++count === 4) enteredMedia();
    await mediaGate;
    return store.image;
  };
  const serverClosed = new Promise<void>((resolve) => {
    app.server.once('request', (_request, response) => {
      response.once('close', resolve);
    });
  });
  const origin = await app.listen({ host: '127.0.0.1', port: 0 }),
    controller = new AbortController();
  const retired = fetch(origin + mediaPath, {
    headers,
    signal: controller.signal,
  }).catch(() => null);
  const pending: Promise<number>[] = [];
  let statuses: number[];
  try {
    await authEntered;
    controller.abort();
    await retired;
    await serverClosed;
    releaseAuth();
    for (let index = 0; index < 4; index++)
      pending.push(
        fetch(origin + mediaPath, { headers }).then(async (reply) => {
          await reply.arrayBuffer();
          return reply.status;
        }),
      );
    await mediaEntered;
  } finally {
    releaseAuth();
    releaseMedia();
    statuses = await Promise.all(pending);
  }
  try {
    assert.equal(count, 4);
    assert.deepEqual(statuses, [200, 200, 200, 200]);
  } finally {
    controller.abort();
    await app.close();
  }
});

void test('v1 recipient composition refuses unnegotiated v2 projections and media', async () => {
  const store = new RecordingRecipients();
  const versioned = {
    ...publication(),
    publication_read_version: 2,
    publication_revision: 2,
    updated_at: '2026-10-15T07:00:00.000Z',
  };
  store.detail = versioned;
  store.list = {
    publication_read_version: 2,
    profile_user_id: profile,
    items: [versioned],
    next_before: null,
  };
  store.image = {
    ...(store.image as Record<string, unknown>),
    publication_read_version: 2,
    publication_revision: 2,
  };
  const app = await makeApp(store);
  try {
    for (const url of [listPath, detailPath, mediaPath]) {
      const response = await app.inject({ url, headers });
      assert.equal(response.statusCode, 502);
      assert(!response.body.includes('Chosen caption'));
    }
    const calls = store.calls.length;
    assert.equal(
      (await app.inject({ url: detailPath + '?read_version=2', headers }))
        .statusCode,
      400,
    );
    assert.equal(store.calls.length, calls);
  } finally {
    await app.close();
  }
});

void test('validated recipient media is reconstructed before response serialization', async () => {
  const store = new RecordingRecipients(),
    v = publication();
  const poisoned = Object.assign(
    Object.create({ toJSON: () => ({ private_path: 'PRIVATE' }) }),
    v.media[0],
  ) as unknown;
  store.detail = { ...v, media: [poisoned] };
  const app = await makeApp(store);
  try {
    const response = await app.inject({ url: detailPath, headers });
    assert.equal(response.statusCode, 200);
    assert(!response.body.includes('PRIVATE'));
    assert.deepEqual(response.json<{ media: unknown }>().media, v.media);
  } finally {
    await app.close();
  }
});

void test('recipient serialization uses parsed manifest primitives after nested scalar toJSON', async () => {
  const store = new RecordingRecipients(),
    v = publication();
  let calls = 0;
  store.detail = {
    ...v,
    media: [
      {
        ...v.media[0],
        sha256: {
          toJSON: () => (++calls === 1 ? fixture.manifest.sha256 : 'PRIVATE'),
        },
      },
    ],
  };
  const app = await makeApp(store);
  try {
    const response = await app.inject({ url: detailPath, headers });
    assert.equal(response.statusCode, 200);
    assert(!response.body.includes('PRIVATE'));
    assert.deepEqual(response.json<{ media: unknown }>().media, v.media);
  } finally {
    await app.close();
  }
});

class VersionedRecipients implements PublicationVersionedRecipientStore {
  calls: {
    method: string;
    principal: AuthenticatedPrincipal;
    selectors: unknown[];
  }[] = [];
  detail: unknown = {
    ...publication(),
    publication_read_version: 2,
    publication_revision: 4,
    updated_at: '2026-10-15T07:00:00.000Z',
  };
  image: unknown = {
    publication_read_version: 2,
    actor_id: actor,
    post_id: post,
    publication_revision: 4,
    asset_id: asset,
    slot: 0,
    ...fixture.manifest,
    image_base64: fixture.base64,
  };
  listProfilePublicationsV2(
    principal: AuthenticatedPrincipal,
    userId: string,
    limit: number,
    before?: string,
  ): Promise<unknown> {
    this.calls.push({
      method: 'list',
      principal,
      selectors: [userId, limit, before],
    });
    return Promise.resolve({
      publication_read_version: 2,
      profile_user_id: userId,
      items: [this.detail],
      next_before: null,
    });
  }
  readPublicationV2(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown> {
    this.calls.push({ method: 'detail', principal, selectors: [postId] });
    return Promise.resolve(this.detail);
  }
  readPublicationAssetV2(
    principal: AuthenticatedPrincipal,
    postId: string,
    revision: number,
    assetId: string,
  ): Promise<unknown> {
    this.calls.push({
      method: 'media',
      principal,
      selectors: [postId, revision, assetId],
    });
    return Promise.resolve(this.image);
  }
}
void test('explicit v2 negotiation selects only the installed current-head reader and exact media revision', async () => {
  const legacy = new RecordingRecipients(),
    current = new VersionedRecipients(),
    app = await makeApp(legacy, undefined, current);
  try {
    for (const url of [listPath, detailPath, mediaPath])
      assert.equal((await app.inject({ url, headers })).statusCode, 200);
    assert.equal(current.calls.length, 0);
    assert.equal(legacy.calls.length, 3);
    const list = await app.inject({
      url: listPath + '?read_version=2&limit=1',
      headers,
    });
    assert.equal(list.statusCode, 200);
    assert.equal(
      list.json<{ publication_read_version: number }>()
        .publication_read_version,
      2,
    );
    const detail = await app.inject({
      url: detailPath + '?read_version=2',
      headers,
    });
    assert.equal(detail.statusCode, 200);
    assert.equal(
      detail.json<{ publication_revision: number }>().publication_revision,
      4,
    );
    const media = await app.inject({
      url: mediaPath + '?read_version=2&revision=4',
      headers,
    });
    assert.equal(media.statusCode, 200);
    assert.deepEqual(media.rawPayload, Buffer.from(fixture.base64, 'base64'));
    assert.equal(legacy.calls.length, 3);
    assert.deepEqual(
      current.calls.map((c) => [c.method, c.selectors]),
      [
        ['list', [profile, 1, undefined]],
        ['detail', [post]],
        ['media', [post, 4, asset]],
      ],
    );
    for (const c of current.calls) {
      assert.equal(c.principal.subject, recipient);
      assert.equal(c.principal.sessionId, session);
    }
  } finally {
    await app.close();
  }
});
void test('v2 read selectors are closed and require canonical bounded media revisions before I/O', async () => {
  const legacy = new RecordingRecipients(),
    current = new VersionedRecipients(),
    app = await makeApp(legacy, undefined, current);
  try {
    for (const url of [
      detailPath + '?read_version=3',
      detailPath + '?read_version=2&read_version=2',
      detailPath + '?read_version=2&owner_id=PRIVATE',
      mediaPath + '?read_version=2',
      mediaPath + '?revision=4',
      ...['0', '-1', '01', '2.0', '2147483648'].map(
        (r) => mediaPath + '?read_version=2&revision=' + r,
      ),
    ]) {
      const r = await app.inject({ url, headers });
      assert.equal(r.statusCode, 400);
      assert(!r.body.includes('PRIVATE'));
    }
    assert.equal(legacy.calls.length, 0);
    assert.equal(current.calls.length, 0);
  } finally {
    await app.close();
  }
});
void test('v2 routes reject mixed wire versions, stale media and unexpected private response fields', async () => {
  const current = new VersionedRecipients(),
    app = await makeApp(new RecordingRecipients(), undefined, current);
  try {
    const original = current.detail as Record<string, unknown>;
    for (const delta of [
      { publication_read_version: 1 },
      { publication_revision: 0 },
      { private_source: 'PRIVATE' },
    ]) {
      current.detail = { ...original, ...delta };
      const r = await app.inject({
        url: detailPath + '?read_version=2',
        headers,
      });
      assert.equal(r.statusCode, 502);
      assert(!r.body.includes('PRIVATE'));
    }
    const image = current.image as Record<string, unknown>;
    for (const delta of [
      { publication_revision: 3 },
      { asset_id: post },
      { storage_path: 'PRIVATE' },
    ]) {
      current.image = { ...image, ...delta };
      const r = await app.inject({
        url: mediaPath + '?read_version=2&revision=4',
        headers,
      });
      assert.equal(r.statusCode, 502);
      assert(!r.body.includes('PRIVATE'));
    }
  } finally {
    await app.close();
  }
});
void test('v1 and v2 recipient media share original-work capacity while v2 metadata remains independent', async () => {
  const legacy = new RecordingRecipients(),
    current = new VersionedRecipients(),
    app = await makeApp(legacy, undefined, current);
  let release!: () => void,
    entered!: () => void,
    count = 0;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    allEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
  legacy.imageHandler = async () => {
    if (++count === 4) entered();
    await gate;
    return legacy.image;
  };
  const pending = Array.from({ length: 4 }, () =>
    app.inject({ url: mediaPath, headers }).then((r) => r.statusCode),
  );
  try {
    await allEntered;
    assert.equal(
      (
        await app.inject({
          url: mediaPath + '?read_version=2&revision=4',
          headers,
        })
      ).statusCode,
      429,
    );
    assert.equal(current.calls.length, 0);
    assert.equal(
      (await app.inject({ url: detailPath + '?read_version=2', headers }))
        .statusCode,
      200,
    );
  } finally {
    release();
    await Promise.all(pending);
  }
  try {
    assert.equal(
      (
        await app.inject({
          url: mediaPath + '?read_version=2&revision=4',
          headers,
        })
      ).statusCode,
      200,
    );
  } finally {
    await app.close();
  }
});

for (const framing of ['length', 'chunked'] as const)
  void test(
    'recipient GET refuses ' + framing + ' body framing before v1 or v2 I/O',
    async () => {
      const legacy = new RecordingRecipients(),
        current = new VersionedRecipients(),
        app = await makeApp(legacy, undefined, current);
      try {
        for (const url of [
          listPath,
          detailPath,
          mediaPath,
          listPath + '?read_version=2',
          detailPath + '?read_version=2',
          mediaPath + '?read_version=2&revision=4',
        ]) {
          const frame =
            framing === 'length'
              ? {
                  headers: { ...headers, 'content-length': '7' },
                  payload: 'PRIVATE',
                }
              : { headers: { ...headers, 'transfer-encoding': 'chunked' } };
          const r = await app.inject({ method: 'GET', url, ...frame });
          assert.equal(r.statusCode, 400);
          assert(!r.body.includes('PRIVATE'));
        }
        assert.equal(legacy.calls.length, 0);
        assert.equal(current.calls.length, 0);
        assert.equal(
          (
            await app.inject({
              url: mediaPath + '?read_version=2&revision=4',
              headers: { ...headers, 'content-length': '0' },
            })
          ).statusCode,
          200,
        );
      } finally {
        await app.close();
      }
    },
  );

void test('activity recipients require installed explicit v2 opt-in; legacy paths never emit activity projections', async () => {
  const legacy = new RecordingRecipients(),
    current = new VersionedRecipients();
  const activity = new VersionedRecipients();
  activity.detail = {
    ...publication(),
    publication_read_version: 2,
    updated_at: '2026-10-15T06:00:00.000Z',
    projection: {
      schema_version: 1,
      kind: 'activity_summary',
      metrics_version: 'activity-elapsed-distance-v1',
      evidence_class: 'self_claimed',
      distance_meters: 1000.25,
    },
  };
  const activities: PublicationActivityRecipientStore = {
    listProfilePublicationsWithActivities:
      activity.listProfilePublicationsV2.bind(activity),
    readPublicationWithActivities: activity.readPublicationV2.bind(activity),
  };
  const app = await makeApp(legacy, undefined, current, activities);
  try {
    for (const url of [listPath, detailPath]) {
      const result = await app.inject({
        url: url + '?read_version=2&include_activity=true',
        headers,
      });
      assert.equal(result.statusCode, 200);
      assert(result.body.includes('activity_summary'));
      const old = await app.inject({ url: url + '?read_version=2', headers });
      assert.equal(old.statusCode, 200);
      assert(!old.body.includes('activity_summary'));
      for (const query of [
        '?include_activity=true',
        '?read_version=2&include_activity=false',
        '?read_version=2&include_activity=1',
      ]) {
        assert.equal(
          (await app.inject({ url: url + query, headers })).statusCode,
          400,
        );
      }
    }
    assert.equal(activity.calls.length, 2);
    assert.equal(current.calls.length, 2);
    current.detail = activity.detail;
    assert.equal(
      (await app.inject({ url: detailPath + '?read_version=2', headers }))
        .statusCode,
      404,
    );
    assert.equal(
      (await app.inject({ url: listPath + '?read_version=2', headers }))
        .statusCode,
      502,
    );
    assert.equal(
      (
        await app.inject({
          url: mediaPath + '?read_version=2&revision=1&include_activity=true',
          headers,
        })
      ).statusCode,
      400,
    );
  } finally {
    await app.close();
  }
  const absent = await makeApp(legacy, undefined, current);
  try {
    assert.equal(
      (
        await absent.inject({
          url: listPath + '?read_version=2&include_activity=true',
          headers,
        })
      ).statusCode,
      400,
    );
  } finally {
    await absent.close();
  }
});
