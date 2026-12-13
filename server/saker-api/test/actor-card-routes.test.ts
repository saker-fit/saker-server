import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { buildApp } from '../src/app.js';
import type { SakerApiConfig } from '../src/config.js';
import { ApiError, authenticationRequired } from '../src/errors.js';
import { UnavailableSyncStore } from '../src/store.js';
import type {
  ActorCardStore,
  ActorCardConsentInput,
  ActorCardWithdrawalInput,
} from '../src/actor-card-store.js';
import type { AuthenticatedPrincipal } from '../src/protocol.js';
import type { ValidatedPublicationImage } from '../src/publication-media.js';
const owner = '11111111-2222-4333-8444-555555555555',
  session = '66666666-2222-4333-8444-555555555555',
  actor = '99999999-2222-4333-8444-555555555555',
  assetId = '77777777-2222-4333-8444-555555555555',
  op = '0199a172-0000-7000-8000-000000000401',
  requestId = '0199a172-0000-7000-8000-000000000402';
const fixture = JSON.parse(
  readFileSync(
    new URL('./fixtures/publication-client-media.json', import.meta.url),
    'utf8',
  ),
) as {
  base64: string;
  manifest: {
    mime_type: 'image/png';
    width: number;
    height: number;
    byte_length: number;
    sha256: string;
  };
};
const image = Buffer.from(fixture.base64, 'base64'),
  date = '2026-10-15T16:00:00.123Z';
const review = () => ({
  actor_card_version: 1,
  handle: 'chosen_handle',
  display_name: 'Chosen name',
  biography: 'Chosen biography',
  avatar: fixture.manifest,
});
const raw = JSON.stringify(review(), null, 2),
  command = () => ({ expected_revision: 0, review_json: raw });
const auth = { authorization: 'Bearer selected-token' },
  headers = { ...auth, 'content-type': 'application/json' };
const path = '/api/v1/actor-card-operations/' + op,
  cardPath = '/api/v1/actors/' + actor + '/card',
  mediaPath = cardPath + '/1/avatar/' + assetId;
const avatar = (uploaded: boolean) => ({
  asset_id: assetId,
  uploaded,
  ...fixture.manifest,
});
const receipt = (published = false) => ({
  actor_card_version: 1,
  operation_id: op,
  expected_revision: 0,
  review_sha256: createHash('sha256').update(raw).digest('hex'),
  actor_id: actor,
  state: published ? 'published' : 'prepared',
  revision: published ? 1 : null,
  published_at: published ? date : null,
  avatar: avatar(published),
});
const current = () => ({
  actor_card_version: 1,
  actor_id: null,
  revision: 0,
  state: 'absent',
  operation_id: null,
  updated_at: null,
});
const read = () => ({
  actor_card_version: 1,
  actor_id: actor,
  revision: 1,
  published_at: date,
  handle: 'chosen_handle',
  display_name: 'Chosen name',
  biography: 'Chosen biography',
  avatar: { asset_id: assetId, ...fixture.manifest },
});
const withdrawal = () => ({
  actor_card_version: 1,
  request_id: requestId,
  actor_id: actor,
  expected_revision: 1,
  expected_operation_id: op,
  revision: 2,
  state: 'withdrawn',
  withdrawn_at: date,
});
class Cards implements ActorCardStore {
  calls: { kind: string; p: AuthenticatedPrincipal; extra?: unknown }[] = [];
  currentValue: unknown = current();
  prepareValue: unknown = receipt();
  commitValue: unknown = receipt(true);
  statusValue: unknown = receipt();
  putValue: unknown = { ...receipt(), avatar: avatar(true) };
  readValue: unknown = read();
  withdrawValue: unknown = withdrawal();
  assetValue: unknown = {
    actor_card_version: 1,
    actor_id: actor,
    revision: 1,
    asset_id: assetId,
    ...fixture.manifest,
    image_base64: fixture.base64,
  };
  error: ApiError | undefined;
  imageHandler: (() => Promise<unknown>) | undefined;
  private result(
    kind: string,
    p: AuthenticatedPrincipal,
    value: unknown,
    extra?: unknown,
  ): Promise<unknown> {
    this.calls.push({ kind, p, extra });
    return this.error ? Promise.reject(this.error) : Promise.resolve(value);
  }
  currentActorCard(p: AuthenticatedPrincipal) {
    return this.result('current', p, this.currentValue);
  }
  prepareActorCard(
    p: AuthenticatedPrincipal,
    id: string,
    input: ActorCardConsentInput,
  ) {
    return this.result('prepare', p, this.prepareValue, { id, input });
  }
  commitActorCard(
    p: AuthenticatedPrincipal,
    id: string,
    input: ActorCardConsentInput,
  ) {
    return this.result('commit', p, this.commitValue, { id, input });
  }
  actorCardStatus(p: AuthenticatedPrincipal, id: string) {
    return this.result('status', p, this.statusValue, id);
  }
  putActorCardImage(
    p: AuthenticatedPrincipal,
    id: string,
    value: ValidatedPublicationImage,
  ) {
    return this.result('image', p, this.putValue, { id, value });
  }
  withdrawActorCard(
    p: AuthenticatedPrincipal,
    input: ActorCardWithdrawalInput,
  ) {
    return this.result('withdraw', p, this.withdrawValue, input);
  }
  readActorCard(p: AuthenticatedPrincipal, id: string) {
    return this.result('read', p, this.readValue, id);
  }
  readActorCardAsset(
    p: AuthenticatedPrincipal,
    id: string,
    revision: number,
    asset: string,
  ) {
    if (this.imageHandler) {
      this.calls.push({ kind: 'asset', p, extra: { id, revision, asset } });
      return this.imageHandler();
    }
    return this.result('asset', p, this.assetValue, { id, revision, asset });
  }
}
const config: SakerApiConfig = {
  authAudience: 'authenticated',
  apiBaseUri: new URL('https://a.example/api/v1'),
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
async function makeApp(cards?: Cards, hasSession = true) {
  const unused = () =>
    Promise.reject(new Error('private/legacy store must not run'));
  return buildApp({
    config,
    store: new UnavailableSyncStore(),
    publicationStore: {
      prepare: unused,
      commit: unused,
      putImage: unused,
      status: unused,
      ...(cards === undefined ? {} : { cards }),
    },
    authVerifier: {
      verifyBearerToken: (token) => {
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
void test('actor-card endpoints stay absent without separate card composition', async () => {
  const app = await makeApp();
  try {
    for (const [method, url] of [
      ['GET', '/api/v1/actor-card'],
      ['GET', path],
      ['PUT', path + '/review'],
      ['POST', path + '/commit'],
      ['PUT', path + '/avatar'],
      ['POST', '/api/v1/actor-card/withdrawals'],
      ['GET', cardPath],
      ['GET', mediaPath],
    ] as const)
      assert.equal(
        (
          await app.inject({
            method,
            url,
            headers,
            ...(['PUT', 'POST'].includes(method) ? { payload: command() } : {}),
          })
        ).statusCode,
        404,
      );
  } finally {
    await app.close();
  }
});
void test('card consent and status pass exact chosen review, CAS and original verified principal only', async () => {
  const store = new Cards(),
    app = await makeApp(store);
  try {
    assert.deepEqual(
      (await app.inject({ url: '/api/v1/actor-card', headers: auth })).json(),
      current(),
    );
    for (const [method, url, published] of [
      ['PUT', path + '/review', false],
      ['POST', path + '/commit', true],
    ] as const) {
      const r = await app.inject({ method, url, headers, payload: command() });
      assert.equal(r.statusCode, 200, r.body);
      assert.equal(r.headers['cache-control'], 'no-store');
      assert.deepEqual(r.json(), receipt(published));
    }
    assert.deepEqual(
      (await app.inject({ url: path, headers: auth })).json(),
      receipt(),
    );
    for (const call of store.calls) {
      assert.deepEqual(call.p, {
        subject: owner,
        sessionId: session,
        accessToken: 'selected-token',
      });
    }
    for (const call of store.calls.filter((c) =>
      ['prepare', 'commit'].includes(c.kind),
    )) {
      const extra = call.extra as { id: string; input: ActorCardConsentInput };
      assert.equal(extra.id, op);
      assert.equal(extra.input.expectedRevision, 0);
      assert.equal(extra.input.review.text, raw);
      assert.deepEqual(extra.input.review.value, review());
      assert(Object.isFrozen(extra.input.review.value));
    }
  } finally {
    await app.close();
  }
});
void test('card raw JSON boundaries reject hidden authority, duplicate fields, malformed encoding and stale-version shapes before store work', async () => {
  const store = new Cards(),
    app = await makeApp(store);
  try {
    const bad: unknown[] = [
      { ...command(), owner_id: owner },
      { ...command(), actor_id: actor },
      { ...command(), expected_revision: -1 },
      { ...command(), expected_revision: 1000000 },
      { ...command(), expected_revision: 0.5 },
      {
        ...command(),
        review_json: JSON.stringify({ ...review(), email: 'PRIVATE' }),
      },
      {
        ...command(),
        review_json: JSON.stringify({ ...review(), actor_card_version: 2 }),
      },
      {
        ...command(),
        review_json: '{"actor_card_version":1,"actor_card_version":1}',
      },
      { ...command(), review_json: raw.replace('Chosen name', '\ud800') },
      '{"expected_revision":0,"expected_revision":0,"review_json":"{}"}',
      Buffer.from([0xc3, 0x28]),
      Buffer.concat([
        Buffer.from([239, 187, 191]),
        Buffer.from(JSON.stringify(command())),
      ]),
    ];
    for (const payload of bad) {
      const r = await app.inject({
        method: 'PUT',
        url: path + '/review',
        headers,
        payload: payload as object,
      });
      assert.equal(r.statusCode, 400, r.body);
    }
    for (const url of [
      path + '/review?owner=' + owner,
      path.replace(op, actor) + '/review',
    ])
      assert.equal(
        (await app.inject({ method: 'PUT', url, headers, payload: command() }))
          .statusCode,
        400,
      );
    assert.equal(
      (
        await app.inject({
          method: 'PUT',
          url: path + '/review',
          headers: { ...auth, 'content-type': 'text/plain' },
          payload: raw,
        })
      ).statusCode,
      415,
    );
    assert.equal(
      (
        await app.inject({
          method: 'PUT',
          url: path + '/review',
          headers,
          payload: ' '.repeat(65537),
        })
      ).statusCode,
      413,
    );
    assert.equal(store.calls.length, 0);
  } finally {
    await app.close();
  }
});
void test('card routes require current session even for reads and old operation status', async () => {
  const store = new Cards(),
    app = await makeApp(store, false);
  try {
    for (const url of ['/api/v1/actor-card', path, cardPath, mediaPath])
      assert.equal((await app.inject({ url, headers: auth })).statusCode, 401);
    assert.equal(store.calls.length, 0);
  } finally {
    await app.close();
  }
});
void test('card receipts reject substituted actor, review, revision, avatar and private response fields', async () => {
  const store = new Cards(),
    app = await makeApp(store);
  try {
    for (const change of [
      { actor_id: owner },
      { operation_id: requestId },
      { expected_revision: 1 },
      { review_sha256: 'b'.repeat(64) },
      { state: 'published', revision: 2, published_at: date },
      { state: 'published', revision: 1, published_at: date },
      { avatar: null },
      { avatar: { ...avatar(false), asset_id: actor } },
      { avatar: { ...avatar(false), width: 1201 } },
      { email: 'PRIVATE' },
    ]) {
      store.prepareValue = { ...receipt(), ...change };
      const r = await app.inject({
        method: 'PUT',
        url: path + '/review',
        headers,
        payload: command(),
      });
      assert.equal(r.statusCode, 502, r.body);
      assert(!r.body.includes('PRIVATE'));
    }
  } finally {
    await app.close();
  }
});
void test('avatar upload verifies PNG bytes and immutable issued manifest, allowing a concurrent exact commit', async () => {
  const store = new Cards(),
    app = await makeApp(store);
  try {
    const send = (payload: Buffer) =>
      app.inject({
        method: 'PUT',
        url: path + '/avatar',
        headers: { ...auth, 'content-type': 'image/png' },
        payload,
      });
    let r = await send(image);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(store.calls.at(-1)?.kind, 'image');
    const bad = Buffer.from(image);
    bad[45] = (bad[45] ?? 0) ^ 1;
    r = await send(bad);
    assert.equal(r.statusCode, 400);
    store.putValue = receipt(true);
    r = await send(image);
    assert.equal(r.statusCode, 200, r.body);
    store.putValue = { ...receipt(true), actor_id: assetId };
    r = await send(image);
    assert.equal(r.statusCode, 502, r.body);
    store.putValue = {
      ...receipt(),
      avatar: { ...avatar(true), asset_id: requestId },
    };
    r = await send(image);
    assert.equal(r.statusCode, 502, r.body);
  } finally {
    await app.close();
  }
});
void test('card recipient metadata and avatar return only chosen closed data with revision-qualified bytes', async () => {
  const store = new Cards(),
    app = await makeApp(store);
  try {
    const r = await app.inject({ url: cardPath, headers: auth });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), read());
    const png = await app.inject({ url: mediaPath, headers: auth });
    assert.equal(png.statusCode, 200, png.body);
    assert.equal(png.headers['content-type'], 'image/png');
    assert.equal(png.headers['cache-control'], 'no-store');
    assert.equal(png.headers['x-content-type-options'], 'nosniff');
    assert.deepEqual(png.rawPayload, image);
    assert.deepEqual(store.calls.at(-1)?.extra, {
      id: actor,
      revision: 1,
      asset: assetId,
    });
    for (const change of [
      { email: 'PRIVATE' },
      { avatar: { ...read().avatar, url: 'https://example.invalid/private' } },
      { handle: 'PRIVATE@elsewhere' },
      { display_name: 'hidden\u202e' },
      { revision: 0 },
      { actor_id: owner },
    ]) {
      store.readValue = { ...read(), ...change };
      const denied = await app.inject({ url: cardPath, headers: auth });
      assert.equal(denied.statusCode, 502, denied.body);
      assert(!denied.body.includes('PRIVATE'));
    }
    for (const change of [
      { revision: 2 },
      { image_base64: fixture.base64 + ' ' },
      { sha256: '0'.repeat(64) },
      { storage_path: 'PRIVATE' },
    ]) {
      store.assetValue = {
        actor_card_version: 1,
        actor_id: actor,
        revision: 1,
        asset_id: assetId,
        ...fixture.manifest,
        image_base64: fixture.base64,
        ...change,
      };
      assert.equal(
        (await app.inject({ url: mediaPath, headers: auth })).statusCode,
        502,
      );
    }
  } finally {
    await app.close();
  }
});
void test('card withdrawal binds immutable request to selected revision and operation, while sanitized denial has no profile fallback', async () => {
  const store = new Cards(),
    app = await makeApp(store),
    input = {
      request_id: requestId,
      expected_revision: 1,
      expected_operation_id: op,
    };
  try {
    const r = await app.inject({
      method: 'POST',
      url: '/api/v1/actor-card/withdrawals',
      headers,
      payload: input,
    });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), withdrawal());
    assert.deepEqual(store.calls.at(-1)?.extra, {
      requestId,
      expectedRevision: 1,
      expectedOperationId: op,
    });
    store.withdrawValue = { ...withdrawal(), revision: 3 };
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/actor-card/withdrawals',
          headers,
          payload: input,
        })
      ).statusCode,
      502,
    );
    for (const change of [
      { expected_revision: 0 },
      { expected_operation_id: actor },
      { request_id: op },
      { owner_id: owner },
    ])
      assert.equal(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/actor-card/withdrawals',
            headers,
            payload: { ...input, ...change },
          })
        ).statusCode,
        400,
      );
    store.error = new ApiError(
      404,
      'publication_unavailable',
      'permanent_request',
      'Unavailable',
    );
    for (const url of [cardPath, mediaPath]) {
      const denied = await app.inject({ url, headers: auth });
      assert.equal(denied.statusCode, 404);
      assert(!denied.body.includes('Chosen'));
    }
  } finally {
    await app.close();
  }
});
void test('card current-head responses cannot imply consent from private or malformed state', async () => {
  const store = new Cards(),
    app = await makeApp(store);
  try {
    for (const value of [
      { ...current(), profile_id: owner },
      { ...current(), actor_id: owner },
      { ...current(), revision: 1 },
      {
        ...current(),
        state: 'published',
        actor_id: actor,
        revision: 1,
        operation_id: null,
        updated_at: date,
      },
      {
        ...current(),
        state: 'withdrawn',
        actor_id: actor,
        revision: 2,
        operation_id: op,
        updated_at: date,
      },
    ]) {
      store.currentValue = value;
      assert.equal(
        (await app.inject({ url: '/api/v1/actor-card', headers: auth }))
          .statusCode,
        502,
      );
    }
    store.currentValue = {
      ...current(),
      state: 'withdrawn',
      actor_id: actor,
      revision: 2,
      updated_at: date,
    };
    assert.equal(
      (await app.inject({ url: '/api/v1/actor-card', headers: auth }))
        .statusCode,
      200,
    );
  } finally {
    await app.close();
  }
});
void test('aborted avatar responses retain all four permits until held RPC work actually joins', async () => {
  const store = new Cards();
  let release!: () => void,
    entered!: () => void,
    count = 0;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      entered = resolve;
    });
  store.imageHandler = async () => {
    if (++count === 4) entered();
    await gate;
    return store.assetValue;
  };
  const app = await makeApp(store),
    origin = await app.listen({ host: '127.0.0.1', port: 0 }),
    controllers = Array.from({ length: 4 }, () => new AbortController());
  let closes = 0,
    closed!: () => void;
  const allClosed = new Promise<void>((resolve) => {
    closed = resolve;
  });
  app.server.on('request', (_request, response) =>
    response.once('close', () => {
      if (++closes === 4) closed();
    }),
  );
  const pending = controllers.map((controller) =>
    fetch(origin + mediaPath, { headers: auth, signal: controller.signal })
      .then((r) => r.arrayBuffer())
      .catch(() => null),
  );
  let busy: number;
  try {
    await started;
    for (const c of controllers) c.abort();
    await Promise.all(pending);
    await allClosed;
    const r = await fetch(origin + mediaPath, { headers: auth });
    await r.arrayBuffer();
    busy = r.status;
  } finally {
    release();
    await Promise.all(pending);
  }
  try {
    assert.equal(busy, 429);
    assert.equal(count, 4);
    store.imageHandler = undefined;
    const r = await fetch(origin + mediaPath, { headers: auth });
    await r.arrayBuffer();
    assert.equal(r.status, 200);
  } finally {
    for (const c of controllers) c.abort();
    await app.close();
  }
});

void test('card boundaries reject array coercion and reconstruct DTOs without custom serialization', async () => {
  const store = new Cards(),
    app = await makeApp(store);
  const malicious = (value: object) =>
    Object.defineProperty(value, 'toJSON', {
      value: () => ({ email: 'PRIVATE' }),
    });
  try {
    store.currentValue = malicious(current());
    let r = await app.inject({ url: '/api/v1/actor-card', headers: auth });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), current());
    store.withdrawValue = malicious(withdrawal());
    r = await app.inject({
      method: 'POST',
      url: '/api/v1/actor-card/withdrawals',
      headers,
      payload: {
        request_id: requestId,
        expected_revision: 1,
        expected_operation_id: op,
      },
    });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), withdrawal());
    store.prepareValue = { ...receipt(), avatar: malicious(avatar(false)) };
    r = await app.inject({
      method: 'PUT',
      url: path + '/review',
      headers,
      payload: command(),
    });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), receipt());
    store.readValue = { ...read(), avatar: malicious({ ...read().avatar }) };
    r = await app.inject({ url: cardPath, headers: auth });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), read());
    for (const value of [
      {
        ...current(),
        state: ['withdrawn'],
        actor_id: actor,
        revision: 2,
        updated_at: date,
      },
      {
        ...current(),
        state: 'published',
        actor_id: actor,
        revision: 1,
        updated_at: date,
        operation_id: [op],
      },
    ]) {
      store.currentValue = value;
      assert.equal(
        (await app.inject({ url: '/api/v1/actor-card', headers: auth }))
          .statusCode,
        502,
      );
    }
    const before = store.calls.length;
    for (const change of [
      { request_id: [requestId] },
      { expected_operation_id: [op] },
    ])
      assert.equal(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/actor-card/withdrawals',
            headers,
            payload: {
              request_id: requestId,
              expected_revision: 1,
              expected_operation_id: op,
              ...change,
            },
          })
        ).statusCode,
        400,
      );
    assert.equal(store.calls.length, before);
  } finally {
    await app.close();
  }
});
