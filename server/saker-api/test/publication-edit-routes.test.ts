import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildApp } from '../src/app.js';
import type { SakerApiConfig } from '../src/config.js';
import { authenticationRequired } from '../src/errors.js';
import type { AuthenticatedPrincipal } from '../src/protocol.js';
import { maximumPublicationReviewBytes } from '../src/publication-review.js';
import type {
  PublicationEditInput,
  PublicationEditStore,
} from '../src/publication-edit-store.js';
import type { ValidatedPublicationImage } from '../src/publication-media.js';
import type { PublicationStore } from '../src/publication-store.js';
import { UnavailableSyncStore } from '../src/store.js';
const owner = '11111111-1111-4111-8111-111111111111',
  session = '22222222-2222-4222-8222-222222222222',
  post = '33333333-3333-4333-8333-333333333333',
  actor = '44444444-4444-4444-8444-444444444444',
  asset = '55555555-5555-4555-8555-555555555555';
const op = '0199a600-0000-7000-8000-000000000001',
  base = '/api/v1/publication-edit-operations/' + op,
  headPath = '/api/v1/social-publications/' + post + '/edit-head';
const headers = {
  authorization: 'Bearer edit-token',
  'content-type': 'application/json',
};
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
const review = () => ({
  publication_version: 1,
  caption: 'Chosen edit',
  audience: 'followers',
  projection: {
    schema_version: 1,
    kind: 'routine_template',
    template_version: 1,
    exercises: [],
  },
  media: [] as unknown[],
});
const input = () => ({
  publication_edit_version: 1,
  post_id: post,
  expected_revision: 1,
  review_json: JSON.stringify(review()),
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
class EditStore implements PublicationEditStore {
  calls: {
    method: string;
    principal: AuthenticatedPrincipal;
    op?: string;
    input?: PublicationEditInput;
    index?: number;
    bytes?: number;
  }[] = [];
  receipt: unknown = {
    publication_edit_version: 1,
    operation_id: op,
    post_id: post,
    actor_id: actor,
    expected_revision: 1,
    publication_revision: null,
    committed_at: null,
    review_sha256: '0'.repeat(64),
    visibility: 'followers',
    state: 'prepared',
    media: [],
  };
  head: unknown = {
    publication_head_version: 1,
    post_id: post,
    actor_id: actor,
    publication_revision: 1,
    withdrawal_revision: null,
    state: 'published',
    publication: {
      publication_read_version: 2,
      post_id: post,
      actor_id: actor,
      publication_revision: 1,
      published_at: '2026-10-15T01:00:00.000Z',
      updated_at: '2026-10-15T01:00:00.000Z',
      audience: 'followers',
      caption: 'Chosen edit',
      projection: review().projection,
      media: [],
    },
  };
  prepareHandler?: (input: PublicationEditInput) => Promise<unknown>;
  imageHandler?: () => Promise<unknown>;
  private ack(i: PublicationEditInput, published = false) {
    return {
      publication_edit_version: 1,
      operation_id: op,
      post_id: i.postId,
      actor_id: actor,
      expected_revision: i.expectedRevision,
      publication_revision: published ? i.expectedRevision + 1 : null,
      committed_at: published ? '2026-10-15T02:00:00.000Z' : null,
      review_sha256: i.reviewed.sha256,
      visibility: i.reviewed.review.audience,
      state: published ? 'published' : 'prepared',
      media: i.reviewed.review.media.map((m) => ({
        asset_id: asset,
        uploaded: published,
        ...m,
      })),
    };
  }
  currentPublicationHead(
    principal: AuthenticatedPrincipal,
    _postId: string,
  ): Promise<unknown> {
    this.calls.push({ method: 'head', principal });
    return Promise.resolve(this.head);
  }
  preparePublicationEdit(
    principal: AuthenticatedPrincipal,
    operationId: string,
    i: PublicationEditInput,
  ): Promise<unknown> {
    this.calls.push({
      method: 'prepare',
      principal,
      op: operationId,
      input: i,
    });
    if (this.prepareHandler !== undefined) return this.prepareHandler(i);
    this.receipt = this.ack(i);
    return Promise.resolve(this.receipt);
  }
  commitPublicationEdit(
    principal: AuthenticatedPrincipal,
    operationId: string,
    i: PublicationEditInput,
  ): Promise<unknown> {
    this.calls.push({ method: 'commit', principal, op: operationId, input: i });
    this.receipt = this.ack(i, true);
    return Promise.resolve(this.receipt);
  }
  publicationEditStatus(
    principal: AuthenticatedPrincipal,
    operationId: string,
  ): Promise<unknown> {
    this.calls.push({ method: 'status', principal, op: operationId });
    return Promise.resolve(this.receipt);
  }
  putPublicationEditImage(
    principal: AuthenticatedPrincipal,
    operationId: string,
    index: number,
    image: ValidatedPublicationImage,
  ): Promise<unknown> {
    this.calls.push({
      method: 'image',
      principal,
      op: operationId,
      index,
      bytes: image.bytes.length,
    });
    if (this.imageHandler !== undefined) return this.imageHandler();
    const old = this.receipt as { media: Record<string, unknown>[] };
    this.receipt = {
      ...old,
      media: old.media.map((m) => ({ ...m, uploaded: true })),
    };
    return Promise.resolve(this.receipt);
  }
}
async function makeApp(edits?: PublicationEditStore) {
  const unused = () =>
    Promise.reject(new Error('private writer must not be invoked'));
  const publicationStore: PublicationStore = {
    prepare: unused,
    putImage: unused,
    commit: unused,
    status: unused,
    ...(edits === undefined ? {} : { edits }),
  };
  return buildApp({
    config,
    store: new UnavailableSyncStore(),
    publicationStore,
    authVerifier: {
      verifyBearerToken: (token) => {
        if (token === 'edit-token')
          return Promise.resolve({
            subject: owner,
            sessionId: session,
            accessToken: token,
          });
        if (token === 'missing-session')
          return Promise.resolve({ subject: owner, accessToken: token });
        return Promise.reject(authenticationRequired());
      },
    },
  });
}
void test('edit routes and owner head remain dark without explicit collaborator', async () => {
  const app = await makeApp();
  try {
    for (const [method, url] of [
      ['GET', base],
      ['PUT', base + '/review'],
      ['POST', base + '/commit'],
      ['GET', headPath],
    ] as const)
      assert.equal(
        (
          await app.inject({
            method,
            url,
            headers,
            ...(method === 'GET' ? {} : { payload: input() }),
          })
        ).statusCode,
        404,
      );
  } finally {
    await app.close();
  }
});
void test('edit review/commit/status/head forward original principal and exact detached review', async () => {
  const store = new EditStore(),
    app = await makeApp(store),
    i = input();
  try {
    let reply = await app.inject({
      method: 'PUT',
      url: base + '/review',
      headers,
      payload: i,
    });
    assert.equal(reply.statusCode, 200);
    assert.equal(reply.json<{ state: string }>().state, 'prepared');
    reply = await app.inject({
      method: 'POST',
      url: base + '/commit',
      headers,
      payload: i,
    });
    assert.equal(reply.statusCode, 200);
    assert.equal(
      reply.json<{ publication_revision: number }>().publication_revision,
      2,
    );
    assert.equal((await app.inject({ url: base, headers })).statusCode, 200);
    assert.equal(
      (await app.inject({ url: headPath, headers })).statusCode,
      200,
    );
    assert.deepEqual(
      store.calls.map((c) => c.method),
      ['prepare', 'commit', 'status', 'head'],
    );
    for (const c of store.calls) {
      assert.equal(c.principal.subject, owner);
      assert.equal(c.principal.sessionId, session);
      if (c.input !== undefined)
        assert.equal(c.input.reviewed.reviewJson, i.review_json);
    }
  } finally {
    await app.close();
  }
});
void test('edit auth, selectors and closed request authority reject before any store call', async () => {
  const store = new EditStore(),
    app = await makeApp(store);
  try {
    for (const request of [
      {
        method: 'PUT' as const,
        url: base + '/review',
        headers: { ...headers, authorization: 'Bearer missing-session' },
        payload: input(),
      },
      {
        method: 'PUT' as const,
        url: base + '/review?owner_id=' + owner,
        headers,
        payload: input(),
      },
      {
        method: 'PUT' as const,
        url: base + '/review',
        headers,
        payload: { ...input(), owner_id: 'PRIVATE' },
      },
      {
        method: 'PUT' as const,
        url: base.replace(op, post) + '/review',
        headers,
        payload: input(),
      },
      { method: 'GET' as const, url: headPath + '?source=PRIVATE', headers },
    ]) {
      const r = await app.inject(request);
      assert([400, 401].includes(r.statusCode));
      assert(!r.body.includes('PRIVATE'));
    }
    assert.equal(store.calls.length, 0);
  } finally {
    await app.close();
  }
});
void test('valid escaped edit envelope above default global body size uses its bounded route override', async () => {
  const store = new EditStore(),
    app = await makeApp(store);
  try {
    const i = input(),
      exact =
        i.review_json +
        ' '.repeat(
          maximumPublicationReviewBytes - Buffer.byteLength(i.review_json),
        );
    const escaped =
      '"' +
      exact
        .split('')
        .map((c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
        .join('') +
      '"';
    const payload = JSON.stringify({ ...i, review_json: '' }).replace(
      '"review_json":""',
      '"review_json":' + escaped,
    );
    assert(Buffer.byteLength(payload) > 1024 * 1024);
    const r = await app.inject({
      method: 'PUT',
      url: base + '/review',
      headers,
      payload,
    });
    assert.equal(r.statusCode, 200);
    assert.equal(store.calls[0]?.input?.reviewed.reviewJson, exact);
  } finally {
    await app.close();
  }
});
void test('edit receipt/head rejects mismatched CAS, target and private response fields', async () => {
  const store = new EditStore(),
    app = await makeApp(store);
  try {
    for (const delta of [
      { expected_revision: 2 },
      { post_id: owner },
      { private_source: 'PRIVATE' },
    ]) {
      store.prepareHandler = () =>
        Promise.resolve({
          ...(store.receipt as object),
          ...delta,
        });
      const r = await app.inject({
        method: 'PUT',
        url: base + '/review',
        headers,
        payload: input(),
      });
      assert.equal(r.statusCode, 502);
      assert(!r.body.includes('PRIVATE'));
    }
    store.head = { ...(store.head as object), withdrawal_revision: 2 };
    assert.equal(
      (await app.inject({ url: headPath, headers })).statusCode,
      502,
    );
    store.head = {
      publication_head_version: 1,
      post_id: post,
      actor_id: actor,
      publication_revision: 3,
      withdrawal_revision: 4,
      state: 'withdrawn',
      publication: null,
    };
    assert.equal(
      (await app.inject({ url: headPath, headers })).statusCode,
      200,
    );
    store.head = { ...(store.head as object), withdrawal_revision: 3 };
    assert.equal(
      (await app.inject({ url: headPath, headers })).statusCode,
      502,
    );
  } finally {
    await app.close();
  }
});
void test('edit upload validates original manifest and preserves immutable operation across ACK', async () => {
  const store = new EditStore(),
    app = await makeApp(store);
  try {
    const i = {
      ...input(),
      review_json: JSON.stringify({ ...review(), media: [fixture.manifest] }),
    };
    assert.equal(
      (
        await app.inject({
          method: 'PUT',
          url: base + '/review',
          headers,
          payload: i,
        })
      ).statusCode,
      200,
    );
    const png = {
        authorization: headers.authorization,
        'content-type': 'image/png',
      },
      payload = Buffer.from(fixture.base64, 'base64');
    let r = await app.inject({
      method: 'PUT',
      url: base + '/media/0',
      headers: png,
      payload,
    });
    assert.equal(r.statusCode, 200);
    assert.equal(store.calls.at(-1)?.bytes, payload.length);
    store.imageHandler = () =>
      Promise.resolve({
        ...(store.receipt as object),
        actor_id: '66666666-6666-4666-8666-666666666666',
      });
    r = await app.inject({
      method: 'PUT',
      url: base + '/media/0',
      headers: png,
      payload,
    });
    assert.equal(r.statusCode, 502);
    const calls = store.calls.length;
    assert.equal(
      (
        await app.inject({
          method: 'PUT',
          url: base + '/media/10',
          headers: png,
          payload,
        })
      ).statusCode,
      400,
    );
    assert.equal(store.calls.length, calls);
  } finally {
    await app.close();
  }
});

void test('aborting edit upload socket retains its original held RPC permit and independent metadata', async () => {
  const store = new EditStore(),
    app = await makeApp(store);
  const i = {
    ...input(),
    review_json: JSON.stringify({ ...review(), media: [fixture.manifest] }),
  };
  assert.equal(
    (
      await app.inject({
        method: 'PUT',
        url: base + '/review',
        headers,
        payload: i,
      })
    ).statusCode,
    200,
  );
  const original = store.receipt as { media: Record<string, unknown>[] },
    uploaded = {
      ...original,
      media: original.media.map((m) => ({ ...m, uploaded: true })),
    };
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
    return uploaded;
  };
  const origin = await app.listen({ host: '127.0.0.1', port: 0 }),
    controllers = Array.from({ length: 4 }, () => new AbortController()),
    png = { authorization: headers.authorization, 'content-type': 'image/png' },
    body = Uint8Array.from(Buffer.from(fixture.base64, 'base64'));
  const pending = controllers.map((c) =>
    fetch(origin + base + '/media/0', {
      method: 'PUT',
      headers: png,
      body,
      signal: c.signal,
    })
      .then(async (r) => ({ status: r.status, bytes: await r.arrayBuffer() }))
      .catch(() => null),
  );
  try {
    await allEntered;
    controllers[0]?.abort();
    await pending[0];
    const busy = await fetch(origin + base + '/media/0', {
      method: 'PUT',
      headers: png,
      body,
    });
    assert.equal(busy.status, 429);
    await busy.arrayBuffer();
    assert.equal(count, 4);
    const metadata = await fetch(origin + headPath, { headers });
    assert.equal(metadata.status, 200);
    await metadata.arrayBuffer();
  } finally {
    release();
    await Promise.all(pending);
  }
  try {
    delete store.imageHandler;
    assert.equal(
      (
        await app.inject({
          method: 'PUT',
          url: base + '/media/0',
          headers: png,
          payload: Buffer.from(body),
        })
      ).statusCode,
      200,
    );
  } finally {
    for (const c of controllers) c.abort();
    await app.close();
  }
});

for (const framing of ['length', 'chunked'] as const)
  void test(
    'edit GET refuses ' + framing + ' body framing before owner or receipt I/O',
    async () => {
      const store = new EditStore(),
        app = await makeApp(store);
      try {
        for (const url of [headPath, base]) {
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
        assert.equal(store.calls.length, 0);
        assert.equal(
          (
            await app.inject({
              url: headPath,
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
