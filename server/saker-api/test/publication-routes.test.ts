import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { buildApp } from '../src/app.js';
import { authenticationRequired, ApiError } from '../src/errors.js';
import type { SakerApiConfig } from '../src/config.js';
import type { AuthenticatedPrincipal } from '../src/protocol.js';
import type { ValidatedPublicationImage } from '../src/publication-media.js';
import type { ValidatedPublicationReview } from '../src/publication-review.js';
import type {
  PublicationReceipt,
  PublicationStore,
} from '../src/publication-store.js';
import { UnavailableSyncStore } from '../src/store.js';

const owner = '11111111-2222-4333-8444-555555555555';
const other = '11111111-2222-4333-8444-555555555556';
const operation = '0198b7f6-4d2a-7a8b-8c9d-001122334401';
const actor = '99999999-2222-4333-8444-555555555555';
const post = '88888888-2222-4333-8444-555555555555';
const assetId = '77777777-2222-4333-8444-555555555555';
const base = `/api/v1/publications/${operation}`;
const headers = {
  authorization: 'Bearer owner-token',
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
const image = Buffer.from(fixture.base64, 'base64');
const reviewBody = (media = false) =>
  Buffer.from(
    JSON.stringify(
      {
        publication_version: 1,
        caption: 'Chosen caption',
        audience: 'followers',
        projection: {
          schema_version: 1,
          kind: 'workout_summary',
          metrics_version: 'external-load-volume-v1',
          evidence_class: 'self_claimed',
        },
        media: media ? [fixture.manifest] : [],
      },
      null,
      2,
    ),
  );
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
async function makeApp(store?: RecordingPublicationStore) {
  return buildApp({
    config,
    store: new UnavailableSyncStore(),
    authVerifier: {
      verifyBearerToken: (token) => {
        if (token === 'no-session-token')
          return Promise.resolve({ subject: owner, accessToken: token });
        if (token === 'owner-token' || token === 'other-token')
          return Promise.resolve({
            subject: token === 'owner-token' ? owner : other,
            accessToken: token,
            sessionId: '66666666-2222-4333-8444-555555555555',
          });
        return Promise.reject(authenticationRequired());
      },
    },
    ...(store === undefined ? {} : { publicationStore: store }),
  });
}

void test('publication routes are absent in default composition and independent of the closed private-sync canary', async () => {
  const dark = await makeApp();
  try {
    assert.equal(
      (
        await dark.inject({
          method: 'PUT',
          url: `${base}/review`,
          headers,
          payload: reviewBody(),
        })
      ).statusCode,
      404,
    );
  } finally {
    await dark.close();
  }
  const store = new RecordingPublicationStore(),
    app = await makeApp(store);
  try {
    const result = await app.inject({
      method: 'PUT',
      url: `${base}/review`,
      headers,
      payload: reviewBody(),
    });
    assert.equal(result.statusCode, 200);
    assert.equal(result.headers['cache-control'], 'no-store');
    assert.equal(store.principal?.subject, owner);
    assert.equal(store.review?.reviewJson, reviewBody().toString());
    assert.equal(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/sync/pull?device_id=0198b7f6-4d2a-7a8b-8c9d-001122334455&domain=weight&protocol_version=1&client_version=1&after_cursor=0&limit=1',
          headers,
        })
      ).statusCode,
      503,
    );
  } finally {
    await app.close();
  }
});

void test('auth, IDs, extra queries, private fields and duplicate source keys reject before store mutation', async () => {
  const store = new RecordingPublicationStore(),
    app = await makeApp(store);
  try {
    for (const [url, payload, requestHeaders, expected] of [
      [`${base}/review`, Buffer.from('{PRIVATE'), {}, 401],
      ['/api/v1/publications/' + owner + '/review', reviewBody(), headers, 400],
      [`${base}/review?owner=${other}`, reviewBody(), headers, 400],
      [
        `${base}/review`,
        Buffer.from(
          reviewBody()
            .toString()
            .replace(
              '"projection":',
              '"projection":{"notes":"PRIVATE"},"projection":',
            ),
        ),
        headers,
        400,
      ],
      [
        `${base}/review`,
        Buffer.from(
          reviewBody()
            .toString()
            .replace('"caption":', '"owner":"PRIVATE","caption":'),
        ),
        headers,
        400,
      ],
      [
        `${base}/review`,
        reviewBody(),
        { ...headers, 'content-type': 'text/plain' },
        415,
      ],
    ] as const) {
      const response = await app.inject({
        method: 'PUT',
        url,
        payload,
        headers: requestHeaders,
      });
      assert.equal(response.statusCode, expected, response.body);
      assert(!response.body.includes('PRIVATE'));
    }
    assert.equal(store.mutations, 0);
    assert.equal(
      (
        await app.inject({
          method: 'PUT',
          url: `${base}/review`,
          headers: { ...headers, authorization: 'Bearer no-session-token' },
          payload: reviewBody(),
        })
      ).statusCode,
      401,
    );
    const oversized = await app.inject({
      method: 'PUT',
      url: `${base}/review`,
      headers,
      payload: Buffer.alloc(262145),
    });
    assert.equal(oversized.statusCode, 413);
    assert.equal(store.mutations, 0);
  } finally {
    await app.close();
  }
});

void test('prepare, exact transformed asset, commit and retry bind authenticated owner and same immutable review', async () => {
  const store = new RecordingPublicationStore(),
    app = await makeApp(store);
  try {
    const prepared = await app.inject({
      method: 'PUT',
      url: `${base}/review`,
      headers,
      payload: reviewBody(true),
    });
    assert.equal(prepared.statusCode, 200, prepared.body);
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: `${base}/commit`,
          headers,
          payload: reviewBody(true),
        })
      ).statusCode,
      409,
    );
    const upload = await app.inject({
      method: 'PUT',
      url: `${base}/media/0`,
      headers: { ...headers, 'content-type': 'image/png' },
      payload: image,
    });
    assert.equal(upload.statusCode, 200, upload.body);
    assert.deepEqual(store.image?.bytes, image);
    const committed = await app.inject({
      method: 'POST',
      url: `${base}/commit`,
      headers,
      payload: reviewBody(true),
    });
    assert.equal(committed.statusCode, 200, committed.body);
    assert.equal(committed.json<PublicationReceipt>().state, 'published');
    const retry = await app.inject({
      method: 'POST',
      url: `${base}/commit`,
      headers,
      payload: reviewBody(true),
    });
    assert.equal(retry.body, committed.body);
    assert.equal(
      (
        await app.inject({
          method: 'GET',
          url: base,
          headers: { authorization: 'Bearer other-token' },
        })
      ).statusCode,
      404,
    );
    assert.equal(
      (
        await app.inject({
          method: 'PUT',
          url: `${base}/media/0`,
          headers: {
            authorization: 'Bearer other-token',
            'content-type': 'image/png',
          },
          payload: image,
        })
      ).statusCode,
      404,
    );
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: `${base}/commit`,
          headers,
          payload: reviewBody(true).toString().replace('followers', 'public'),
        })
      ).statusCode,
      409,
    );
  } finally {
    await app.close();
  }
});

void test('unissued slots, alternate bytes, raw metadata and media/body limits do not reach upload mutation', async () => {
  const store = new RecordingPublicationStore(),
    app = await makeApp(store);
  try {
    await app.inject({
      method: 'PUT',
      url: `${base}/review`,
      headers,
      payload: reviewBody(true),
    });
    const uploaded = store.mutations;
    for (const index of ['1', '01', '-1', '10'])
      assert.equal(
        (
          await app.inject({
            method: 'PUT',
            url: `${base}/media/${index}`,
            headers: { ...headers, 'content-type': 'image/png' },
            payload: image,
          })
        ).statusCode,
        400,
      );
    for (const bytes of [
      Buffer.concat([image, Buffer.from('PRIVATE')]),
      Buffer.from('PRIVATE'),
      Buffer.alloc(8388609),
    ]) {
      const response = await app.inject({
        method: 'PUT',
        url: `${base}/media/0`,
        headers: { ...headers, 'content-type': 'image/png' },
        payload: bytes,
      });
      assert.equal(response.statusCode, bytes.length > 8388608 ? 413 : 400);
      assert(!response.body.includes('PRIVATE'));
    }
    const receipt = store.receipt;
    assert(receipt !== undefined);
    const asset = receipt.media[0];
    assert(asset !== undefined);
    store.receipt = {
      ...receipt,
      media: [{ ...asset, sha256: 'a'.repeat(64) }],
    };
    assert.equal(
      (
        await app.inject({
          method: 'PUT',
          url: `${base}/media/0`,
          headers: { ...headers, 'content-type': 'image/png' },
          payload: image,
        })
      ).statusCode,
      400,
    );
    assert.equal(store.mutations, uploaded);
  } finally {
    await app.close();
  }
});

void test('store receipts with private extras, wrong owner IDs/hash/audience/assets or incomplete commit fail closed', async () => {
  const store = new RecordingPublicationStore(),
    app = await makeApp(store);
  try {
    for (const patch of [
      { owner: 'PRIVATE' },
      { actor_id: owner },
      { post_id: actor },
      { operation_id: other },
      { review_sha256: 'a'.repeat(64) },
      { visibility: 'public' },
      { media: [{ asset_id: assetId, uploaded: true, ...fixture.manifest }] },
    ]) {
      store.patch = patch;
      const response = await app.inject({
        method: 'PUT',
        url: `${base}/review`,
        headers,
        payload: reviewBody(),
      });
      assert.equal(response.statusCode, 500, response.body);
      assert(!response.body.includes('PRIVATE'));
    }
    store.patch = {};
    await app.inject({
      method: 'PUT',
      url: `${base}/review`,
      headers,
      payload: reviewBody(),
    });
    store.patch = { state: 'prepared' };
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: `${base}/commit`,
          headers,
          payload: reviewBody(),
        })
      ).statusCode,
      500,
    );
  } finally {
    await app.close();
  }
});

/** Controlled boundary collaborator, not database or durability evidence. */
class RecordingPublicationStore implements PublicationStore {
  principal: AuthenticatedPrincipal | undefined;
  review: ValidatedPublicationReview | undefined;
  image: ValidatedPublicationImage | undefined;
  receipt: PublicationReceipt | undefined;
  mutations = 0;
  patch: Record<string, unknown> = {};
  prepare(
    principal: AuthenticatedPrincipal,
    operationId: string,
    review: ValidatedPublicationReview,
  ): Promise<PublicationReceipt> {
    this.principal = principal;
    this.review = review;
    this.mutations++;
    this.receipt = {
      publication_version: 1,
      operation_id: operationId,
      review_sha256: review.sha256,
      actor_id: actor,
      post_id: post,
      visibility: review.review.audience,
      state: 'prepared',
      media: review.review.media.map((media) => ({
        ...media,
        asset_id: assetId,
        uploaded: false,
      })),
    };
    return Promise.resolve({ ...this.receipt, ...this.patch });
  }
  status(
    principal: AuthenticatedPrincipal,
    _operationId: string,
  ): Promise<PublicationReceipt> {
    if (
      principal.subject !== this.principal?.subject ||
      this.receipt === undefined
    )
      return Promise.reject(
        new ApiError(
          404,
          'publication_unavailable',
          'permanent_request',
          'Publication is unavailable.',
        ),
      );
    return Promise.resolve({ ...this.receipt, ...this.patch });
  }
  async putImage(
    principal: AuthenticatedPrincipal,
    operationId: string,
    index: number,
    imageValue: ValidatedPublicationImage,
  ): Promise<PublicationReceipt> {
    const receipt = await this.status(principal, operationId);
    this.image = imageValue;
    this.mutations++;
    this.receipt = {
      ...receipt,
      media: receipt.media.map((media, slot) => ({
        ...media,
        uploaded: slot === index || media.uploaded,
      })),
    };
    return this.receipt;
  }
  async commit(
    principal: AuthenticatedPrincipal,
    operationId: string,
    review: ValidatedPublicationReview,
  ): Promise<PublicationReceipt> {
    const receipt = await this.status(principal, operationId);
    if (
      review.sha256 !== receipt.review_sha256 ||
      receipt.media.some((media) => !media.uploaded)
    )
      throw new ApiError(
        409,
        'publication_conflict',
        'permanent_request',
        'Publication is incomplete or conflicts.',
      );
    this.mutations++;
    this.receipt = { ...receipt, state: 'published' };
    return { ...this.receipt, ...this.patch };
  }
}

void test('routine template routes retain authenticated owner and exact review bytes', async () => {
  const store = new RecordingPublicationStore(),
    app = await makeApp(store);
  const body = Buffer.from(
    JSON.stringify({
      publication_version: 1,
      caption: 'Chosen template',
      audience: 'followers',
      projection: {
        schema_version: 1,
        kind: 'routine_template',
        template_version: 1,
        exercises: [
          {
            definition: {
              kind: 'catalog',
              namespace: 'https://a.example/catalog/exercises',
              key: 'canonical-1',
            },
            sets: [{ target_reps: 8, target_weight_kg: 40.25 }],
          },
        ],
      },
      media: [],
    }),
  );
  try {
    const result = await app.inject({
      method: 'PUT',
      url: `${base}/review`,
      headers,
      payload: body,
    });
    assert.equal(result.statusCode, 200);
    assert.equal(store.principal?.subject, owner);
    assert(store.review);
    assert.equal(store.review.reviewJson, body.toString());
    assert.equal(store.review.review.projection.kind, 'routine_template');
    const rejected = await app.inject({
      method: 'PUT',
      url: `${base}/review`,
      headers,
      payload: Buffer.from(
        body
          .toString()
          .replace('"target_reps":8', '"target_reps":8,"is_completed":true'),
      ),
    });
    assert.equal(rejected.statusCode, 400);
    assert(store.review);
    assert.equal(store.review.reviewJson, body.toString());
  } finally {
    await app.close();
  }
});
