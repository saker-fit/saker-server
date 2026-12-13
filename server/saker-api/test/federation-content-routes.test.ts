import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import Fastify from 'fastify';
import { ValidatedActorCardReview } from '../src/actor-card-review.js';
import { ApiError, authenticationRequired } from '../src/errors.js';
import {
  buildFederationLike,
  buildFederationComment,
} from '../src/federation-content-activities.js';
import { signFederationRequest } from '../src/federation-http-signatures.js';
import { passportAttestationPayload } from '../src/federation-issuer-attestation.js';
import {
  buildFederationPublicationActivity,
  parseFederationPublicationActivity,
} from '../src/federation-publication-activities.js';
import { registerFederationRoutes } from '../src/federation-routes.js';
import type { FederationStore } from '../src/federation-store.js';
import { parseWorkoutPublicationReview } from '../src/publication-review.js';
import type { AuthenticatedPrincipal } from '../src/protocol.js';

const local = 'http://127.0.0.1:57001',
  remote = 'http://127.0.0.1:57002';
const origins = [local, remote] as const;
const actorUuid = '11111111-2222-4333-8444-555555555555';
const remoteUuid = '22222222-2222-4333-8444-555555555555';
const ownerUuid = '44444444-2222-4333-8444-555555555555';
const sessionId = '55555555-2222-4333-8444-555555555555';
const instanceId = '66666666-2222-4333-8444-555555555555';
const remoteInstance = '77777777-2222-4333-8444-555555555555';
const postId = '88888888-2222-4333-8444-555555555555';
const remotePost = '99999999-2222-4333-8444-555555555555';
const requestId = '01a1871a-2500-7000-8000-000000000401';
const earlierLike = '01a1871a-2500-7000-8000-000000000301';
const laterLike = '01a1871a-2500-7000-8000-000000000501';
const staleConsent = '01a1871a-2500-7000-8000-000000000601';
const actor = `${local}/federation/actors/${actorUuid}`;
const sender = `${remote}/federation/actors/${remoteUuid}`;
const objectUri = `${remote}/federation/objects/${remotePost}`;
const now = Date.parse('2026-10-30T12:00:00Z') / 1000;
const pair = generateKeyPairSync('ed25519');
const retiredPair = generateKeyPairSync('ed25519');
const issuerPair = generateKeyPairSync('ed25519');
const fingerprint = (key: typeof pair.publicKey) =>
  createHash('sha256')
    .update(key.export({ type: 'spki', format: 'der' }))
    .digest('hex');
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const projection = {
  schema_version: 1,
  kind: 'workout_summary',
  metrics_version: 'external-load-volume-v1',
  evidence_class: 'self_claimed',
  title: 'Chosen strength',
  local_date: '2026-10-28',
  duration_seconds: 1800,
};
const reviewJson = (audience = 'followers', extra = {}) =>
  JSON.stringify({
    publication_version: 1,
    caption: 'Reviewed caption',
    audience,
    projection: { ...projection, ...extra },
    media: [],
  });
function remoteCreate(
  kind: 'workout_summary' | 'passport_result' = 'workout_summary',
  attestation: unknown = null,
) {
  const passport = {
    schema_version: 1,
    kind: 'passport_result',
    metrics_version: 1,
    evidence_class: 'self_claimed',
    event: {
      issuer: 'https://issuer.example.test/races',
      event_id: 'https://issuer.example.test/races/events/city-10k',
      name: 'City 10K',
      date: '2026-10-25',
    },
    result: { metric: 'time_s', value: 2580 },
    issuer_attestation: attestation,
  };
  const review = parseWorkoutPublicationReview(
    Buffer.from(
      JSON.stringify({
        publication_version: 1,
        caption: 'Remote caption',
        audience: 'public',
        projection: kind === 'passport_result' ? passport : projection,
        media: [],
      }),
    ),
  ).review;
  return JSON.stringify(
    buildFederationPublicationActivity({
      actor: sender,
      canonicalOrigin: remote,
      instanceId: remoteInstance,
      postId: remotePost,
      requestId: earlierLike,
      review,
      audience: 'public',
      revision: 1,
      published: '2026-10-29T10:00:00Z',
    }),
    null,
    2,
  );
}
const card = {
  actor_uri: sender,
  canonical_origin: remote,
  instance_id: remoteInstance,
  key_epoch: 1,
  key_sha256: 'a'.repeat(64),
  discovery_sha256: 'b'.repeat(64),
  handle: 'remote_actor',
  display_name: 'Remote',
  biography: '',
};
const item = (extra: Record<string, unknown> = {}) => ({
  object_uri: objectUri,
  remote_actor: sender,
  kind: 'workout_summary',
  audience: 'public',
  revision: 1,
  published_at: '2026-10-29T10:00:00Z',
  updated_at: null,
  tombstoned_at: null,
  issuer_verified: false,
  body_text: remoteCreate(),
  like_count: 1,
  comment_count: 0,
  liked_by_me: true,
  card,
  ...extra,
});
const interactOutcome = (id: string, kind: string, body?: string) => ({
  federation_version: 1,
  request_id: id,
  kind,
  object_uri: objectUri,
  activity_id: `${local}/federation/activities/${id}`,
  body_sha256: body === undefined ? 'c'.repeat(64) : sha(body),
  state: 'queued',
});

interface Call {
  readonly method: string;
  readonly args: readonly unknown[];
}
function fakeStore() {
  const calls: Call[] = [];
  const responses: Record<string, (...args: unknown[]) => unknown> = {};
  const record =
    (method: string, fallback: (...args: unknown[]) => unknown) =>
    async (...args: unknown[]) => {
      await Promise.resolve();
      calls.push({ method, args });
      return (responses[method] ?? fallback)(...args);
    };
  const store: FederationStore & { previousKeys?: unknown } = {
    currentConsent: record('currentConsent', () => ({
      federation_version: 1,
      actor_id: actorUuid,
      actor_uri: actor,
      enabled: true,
      card_revision: 1,
      consent_epoch: 1,
    })),
    consent: record('consent', () => undefined),
    send: record('send', () => undefined),
    peer: record('peer', () => ({
      actorId: sender,
      keyId: `${sender}#main-key`,
      keyOwner: sender,
      publicKey: pair.publicKey,
      keySha256: fingerprint(pair.publicKey),
      keyEpoch: 2,
      previousKeys: [
        {
          keyId: `${sender}#main-key`,
          publicKey: retiredPair.publicKey,
          keySha256: fingerprint(retiredPair.publicKey),
          keyEpoch: 1,
          retiredAt: now - 3600,
        },
      ],
    })) as FederationStore['peer'],
    receive: record('receive', (_recipient, input) => {
      const delivery = (
        input as {
          delivery: { command: { activity: { id: string }; sha256: string } };
        }
      ).delivery;
      return {
        federation_version: 1,
        actor_id: actorUuid,
        activity_id: delivery.command.activity.id,
        body_sha256: delivery.command.sha256,
        kind: 'content',
        effect: 'liked',
      };
    }),
    discovery: record(
      'discovery',
      () => undefined,
    ) as FederationStore['discovery'],
    publish: record('publish', (_owner, input) => {
      const value = input as {
        requestId: string;
        postId: string;
        rawBody: Buffer;
      };
      const body = value.rawBody.toString();
      const parsed = JSON.parse(body) as {
        object: { 'saker:publication': { revision: number } };
      };
      return {
        federation_version: 1,
        request_id: value.requestId,
        post_id: value.postId,
        object_uri: `${local}/federation/objects/${value.postId}`,
        activity_id: `${local}/federation/activities/${value.requestId}`,
        body_sha256: sha(body),
        revision: parsed.object['saker:publication'].revision,
        recipients: 1,
        state: 'published',
      };
    }),
    withdraw: record('withdraw', (_owner, input) => {
      const value = input as {
        requestId: string;
        postId: string;
        rawBody: Buffer;
      };
      const body = value.rawBody.toString();
      return {
        federation_version: 1,
        request_id: value.requestId,
        post_id: value.postId,
        object_uri: `${local}/federation/objects/${value.postId}`,
        activity_id: `${local}/federation/activities/${value.requestId}`,
        body_sha256: sha(body),
        revision: 3,
        recipients: 1,
        state: 'withdrawn',
      };
    }),
    interact: record('interact', (_owner, id, body) => {
      const text = (body as Buffer).toString();
      const kind = (JSON.parse(text) as { type: string }).type;
      const map: Record<string, string> = {
        Like: 'like',
        Undo: 'undo_like',
        Create: 'comment',
        Delete: 'delete_comment',
        Flag: 'flag',
      };
      const outcome = interactOutcome(id as string, map[kind] ?? 'like', text);
      const parsed = JSON.parse(text) as { object: { id?: string } };
      if (kind === 'Create')
        return {
          ...outcome,
          comment_uri: `${local}/federation/comments/${id as string}`,
        };
      if (kind === 'Delete')
        return { ...outcome, comment_uri: parsed.object.id };
      return outcome;
    }),
    block: record('block', (_owner, input) => {
      const value = input as {
        requestId: string;
        actor: string;
        blocked: boolean;
      };
      return {
        federation_version: 1,
        request_id: value.requestId,
        actor: value.actor,
        blocked: value.blocked,
      };
    }),
    rotateKey: record('rotateKey', (_owner, input) => {
      const value = input as {
        requestId: string;
        keyId: string;
        keySha256: string;
      };
      return {
        federation_version: 1,
        request_id: value.requestId,
        actor_id: actorUuid,
        key_id: value.keyId,
        key_sha256: value.keySha256,
        key_epoch: 2,
      };
    }),
    erase: record('erase', (_owner, id) => ({
      federation_version: 1,
      request_id: id,
      actor_id: actorUuid,
      activity_id: `${local}/federation/activities/${id as string}`,
      tombstones: 2,
      recipients: 1,
    })),
    eraseStatus: record('eraseStatus', (_owner, id) => ({
      federation_version: 1,
      request_id: id,
      actor_id: actorUuid,
      state: 'complete',
      pending: 0,
      delivered: 3,
      failed: 0,
    })),
    feed: record('feed', () => ({
      federation_version: 1,
      actor_id: actorUuid,
      items: [item()],
      next_before: null,
    })),
    object: record('object', () => ({
      ...item(),
      interactions: [],
      mine: [
        interactOutcome(earlierLike, 'like'),
        interactOutcome(laterLike, 'like'),
      ],
    })),
    notifications: record('notifications', () => ({
      federation_version: 1,
      actor_id: actorUuid,
      items: [
        {
          notification_id: remotePost,
          kind: 'remote_like',
          object_uri: `${local}/federation/objects/${postId}`,
          remote_actor: sender,
          interaction_id: postId,
          created_at: '2026-10-30T10:00:00.123456+00:00',
          read_at: null,
        },
      ],
      next_before: null,
    })),
    markNotifications: record('markNotifications', (_owner, id) => ({
      federation_version: 1,
      request_id: id,
      marked: 3,
    })),
    publicationStatus: record('publicationStatus', () => ({
      federation_version: 1,
      post_id: postId,
      object_uri: `${local}/federation/objects/${postId}`,
      kind: 'workout_summary',
      audience: 'followers',
      revision: 2,
      state: 'published',
      body_sha256: 'd'.repeat(64),
      delivered: 1,
      pending: 0,
      failed: 0,
    })),
    publicationSource: record('publicationSource', () => {
      const json = reviewJson();
      return {
        federation_version: 1,
        post_id: postId,
        review_json: json,
        review_sha256: sha(json),
        published_at: '2026-10-29T09:30:00.123456+00:00',
      };
    }),
    blocks: record('blocks', () => ({
      federation_version: 1,
      blocked: [sender],
    })),
    collection: record('collection', (_actor, kind) => ({
      federation_version: 1,
      kind,
      actor_uri: actor,
      items: kind === 'outbox' ? [] : [sender],
      next_before: kind === 'followers' ? 'cursor-2' : null,
    })),
    publicObject: record('publicObject', () => null),
    defederate: record('defederate', (_operator, input) => {
      const value = input as {
        requestId: string;
        origin: string;
        enabled: boolean;
      };
      return {
        federation_version: 1,
        request_id: value.requestId,
        origin: value.origin,
        defederated: value.enabled,
      };
    }),
    trustIssuer: record('trustIssuer', (_operator, input) => {
      const value = input as {
        requestId: string;
        issuerUri: string;
        keyId: string;
        enabled: boolean;
      };
      return {
        federation_version: 1,
        request_id: value.requestId,
        issuer_uri: value.issuerUri,
        key_id: value.keyId,
        key_sha256: fingerprint(issuerPair.publicKey),
        enabled: value.enabled,
      };
    }),
    remoteReports: record('remoteReports', () => ({
      federation_version: 1,
      items: [
        {
          report_id: remotePost,
          recipient_actor: actorUuid,
          remote_actor: sender,
          object_uri: `${local}/federation/objects/${postId}`,
          reason: 'spam',
          note: null,
          activity_id: `${remote}/federation/activities/${requestId}`,
          status: 'open',
          created_at: '2026-10-30T10:00:00Z',
        },
      ],
      next_before: null,
    })),
    refreshPeer: record('refreshPeer', () => undefined),
    issuer: record('issuer', () => ({
      issuerUri: 'https://issuer.example.test/races',
      keyId: 'https://issuer.example.test/races#key-1',
      publicKey: issuerPair.publicKey,
      keySha256: fingerprint(issuerPair.publicKey),
      enabled: true,
    })) as NonNullable<FederationStore['issuer']>,
    markIssuerVerified: record('markIssuerVerified', () => ({ ok: true })),
    resolveCommand: record('resolveCommand', () => undefined),
  };
  return { store, calls, responses };
}
async function harness(nowSeconds = now) {
  const { store, calls, responses } = fakeStore();
  const app = Fastify({ logger: false });
  const principal: AuthenticatedPrincipal = {
    subject: ownerUuid,
    accessToken: 'local-token',
    sessionId,
  };
  registerFederationRoutes(
    app,
    store,
    {
      async verifyBearerToken(token) {
        await Promise.resolve();
        if (token !== 'local-token') throw authenticationRequired();
        return principal;
      },
    },
    {
      canonicalOrigin: local,
      instanceId,
      origins,
      nowSeconds: () => nowSeconds,
    },
  );
  await app.ready();
  return { app, store, calls, responses };
}
const host = { host: '127.0.0.1:57001' };
const auth = { ...host, authorization: 'Bearer local-token' };
const jsonHeaders = { ...auth, 'content-type': 'application/json' };
const ownerRoutes: readonly {
  method: 'GET' | 'POST';
  url: string;
  payload?: Record<string, unknown>;
}[] = [
  {
    method: 'POST',
    url: `/api/v1/federation/publications/${postId}/consent`,
    // `inject` swaps the `preview` placeholder for the real preview hash.
    payload: {
      request_id: requestId,
      audience: 'followers',
      revision: 1,
      expected_sha256: 'preview',
    },
  },
  { method: 'GET', url: `/api/v1/federation/publications/${postId}` },
  { method: 'GET', url: '/api/v1/federation/feed' },
  {
    method: 'GET',
    url: `/api/v1/federation/objects?uri=${encodeURIComponent(objectUri)}`,
  },
  {
    method: 'POST',
    url: '/api/v1/federation/interactions',
    payload: { request_id: requestId, kind: 'like', object_uri: objectUri },
  },
  { method: 'GET', url: '/api/v1/federation/notifications' },
  {
    method: 'POST',
    url: '/api/v1/federation/notifications/read',
    payload: { request_id: requestId, before: null },
  },
  { method: 'GET', url: '/api/v1/federation/blocks' },
  {
    method: 'POST',
    url: '/api/v1/federation/blocks',
    payload: { request_id: requestId, actor: sender, blocked: true },
  },
  {
    method: 'POST',
    url: '/api/v1/federation/keys/rotate',
    payload: {
      request_id: requestId,
      key_id: `${actor}#main-key`,
      public_key_pem: pair.publicKey.export({ type: 'spki', format: 'pem' }),
    },
  },
  {
    method: 'POST',
    url: '/api/v1/federation/erase',
    payload: { request_id: requestId },
  },
  {
    method: 'POST',
    url: '/api/v1/operator/federation/defederate',
    payload: { request_id: requestId, origin: remote, enabled: true },
  },
  {
    method: 'POST',
    url: '/api/v1/operator/federation/issuers',
    payload: {
      request_id: requestId,
      issuer_uri: 'https://issuer.example.test/races',
      key_id: 'https://issuer.example.test/races#key-1',
      public_key_pem: issuerPair.publicKey.export({
        type: 'spki',
        format: 'pem',
      }),
      enabled: true,
    },
  },
  { method: 'GET', url: '/api/v1/operator/federation/reports' },
  { method: 'GET', url: `/api/v1/federation/erase/${requestId}` },
];
/** A publish consent must name the hash of the bytes it reviewed: the
 * `preview` placeholder is replaced by the preview route's hash when that
 * preview succeeds, and by a syntactically valid stranger otherwise. */
const inject = async (
  app: Awaited<ReturnType<typeof harness>>['app'],
  route: (typeof ownerRoutes)[number],
  headers: Record<string, string> = jsonHeaders,
) => {
  let payload = route.payload;
  // Only the untampered consent shape is previewed; a tampered payload or URL
  // keeps the placeholder so the route rejects it before any store call.
  if (
    payload?.expected_sha256 === 'preview' &&
    Object.keys(payload).length === 4 &&
    !route.url.includes('?')
  ) {
    const preview = await app.inject({
      method: 'POST',
      url: route.url.replace(/\/consent$/, '/preview'),
      headers,
      payload: JSON.stringify({
        request_id: payload.request_id,
        audience: payload.audience,
        revision: payload.revision,
      }),
    });
    payload = {
      ...payload,
      expected_sha256:
        preview.statusCode === 200
          ? preview.json<{ preview: { sha256: string } }>().preview.sha256
          : 'f'.repeat(64),
    };
  }
  return app.inject({
    method: route.method,
    url: route.url,
    headers:
      route.method === 'GET' ? { ...headers, 'content-type': '' } : headers,
    ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
  });
};

void test('every new owner and operator route succeeds with a verified bearer and no-store', async (t) => {
  const { app } = await harness();
  t.after(() => app.close());
  for (const route of ownerRoutes) {
    const response = await inject(app, route);
    assert.ok(
      [200, 202].includes(response.statusCode),
      `${route.url} ${String(response.statusCode)} ${response.body}`,
    );
    assert.equal(response.headers['cache-control'], 'no-store');
  }
});

void test('every new owner and operator route returns 401 without a bearer and never calls the store', async (t) => {
  const { app, calls } = await harness();
  t.after(() => app.close());
  for (const route of ownerRoutes) {
    for (const headers of [
      { ...host, 'content-type': 'application/json' },
      { ...jsonHeaders, authorization: 'Bearer wrong-token' },
    ]) {
      const response = await inject(app, route, headers);
      assert.equal(response.statusCode, 401, route.url);
      assert.ok(!response.body.includes('local-token'));
    }
  }
  assert.equal(calls.length, 0);
});

void test('owner isolation: tampered owner_id, extra keys or queries are rejected before storage', async (t) => {
  const { app, calls } = await harness();
  t.after(() => app.close());
  for (const route of ownerRoutes) {
    if (route.payload !== undefined) {
      const response = await inject(app, {
        ...route,
        payload: { ...route.payload, owner_id: ownerUuid },
      });
      assert.equal(response.statusCode, 400, route.url);
      const wrongType = await inject(app, route, {
        ...jsonHeaders,
        'content-type': 'text/plain',
      });
      assert.ok([400, 415].includes(wrongType.statusCode), route.url);
    } else {
      const separator = route.url.includes('?') ? '&' : '?';
      const response = await inject(app, {
        ...route,
        url: `${route.url}${separator}owner_id=${ownerUuid}`,
      });
      assert.equal(response.statusCode, 400, route.url);
    }
  }
  assert.equal(calls.length, 0);
});

void test('operator routes surface the SQL operator-grant refusal as 403 without details', async (t) => {
  const { app, responses } = await harness();
  t.after(() => app.close());
  for (const method of ['defederate', 'trustIssuer', 'remoteReports'])
    responses[method] = () => {
      throw new ApiError(
        403,
        'operator_access_refused',
        'permanent_request',
        'PRIVATE operator detail',
      );
    };
  for (const route of ownerRoutes.filter((r) => r.url.includes('/operator/'))) {
    const response = await inject(app, route);
    assert.equal(response.statusCode, 403, route.url);
    assert.ok(!response.body.includes('PRIVATE'));
  }
});

void test('consent builds exact Create/Update bytes from the committed review and returns them as preview', async (t) => {
  const { app, calls, responses } = await harness();
  t.after(() => app.close());
  const response = await inject(
    app,
    ownerRoutes[0] ?? { method: 'GET', url: '/' },
  );
  assert.equal(response.statusCode, 202, response.body);
  const body = response.json<{
    preview: { body_text: string; sha256: string };
    body_sha256: string;
    state: string;
  }>();
  const published = calls.find((call) => call.method === 'publish');
  assert.ok(published);
  const sent = (published.args[1] as { rawBody: Buffer }).rawBody.toString();
  assert.equal(body.preview.body_text, sent);
  assert.equal(body.preview.sha256, sha(sent));
  assert.equal(body.body_sha256, sha(sent));
  assert.equal(body.state, 'published');
  const parsed = parseFederationPublicationActivity(Buffer.from(sent), {
    verifiedActor: actor,
    expectedInstanceId: instanceId,
    localPeerOrigins: origins,
  });
  assert.equal(parsed.activity.type, 'Create');
  assert.equal(parsed.audience, 'followers');
  assert.equal(sent, JSON.stringify(parsed.activity, null, 2));
  assert.ok(!sent.includes(ownerUuid) && !sent.includes(sessionId));
  // Identical retries rebuild identical bytes (no wall-clock input).
  const again = await inject(
    app,
    ownerRoutes[0] ?? { method: 'GET', url: '/' },
  );
  assert.equal(
    again.json<{ preview: { body_text: string } }>().preview.body_text,
    sent,
  );
  // Revision > 1 becomes an Update.
  const update = await inject(app, {
    method: 'POST',
    url: `/api/v1/federation/publications/${postId}/consent`,
    payload: {
      request_id: laterLike,
      audience: 'followers',
      revision: 2,
      expected_sha256: 'preview',
    },
  });
  assert.equal(update.statusCode, 202, update.body);
  assert.equal(
    (
      JSON.parse(
        update.json<{ preview: { body_text: string } }>().preview.body_text,
      ) as { type: string }
    ).type,
    'Update',
  );
  // A followers-only review never widens to Public.
  const widened = await inject(app, {
    method: 'POST',
    url: `/api/v1/federation/publications/${postId}/consent`,
    payload: {
      request_id: requestId,
      audience: 'public',
      revision: 1,
      expected_sha256: 'preview',
    },
  });
  assert.equal(widened.statusCode, 409);
  // Bytes that differ from the reviewed preview never leave: the owner must
  // preview the changed publication again.
  const publishes = () =>
    calls.filter((call) => call.method === 'publish').length;
  const sentBefore = publishes();
  const stale = await inject(app, {
    method: 'POST',
    url: `/api/v1/federation/publications/${postId}/consent`,
    payload: {
      request_id: staleConsent,
      audience: 'followers',
      revision: 2,
      expected_sha256: 'a'.repeat(64),
    },
  });
  assert.equal(stale.statusCode, 409, stale.body);
  assert.equal(
    stale.json<{ error: { code: string } }>().error.code,
    'publication_changed',
  );
  assert.equal(publishes(), sentBefore);
  // The client can never supply projection, audience bytes or private fields.
  for (const payload of [
    {
      request_id: requestId,
      audience: 'followers',
      revision: 1,
      expected_sha256: 'preview',
      projection,
    },
    { request_id: requestId, audience: 'followers', revision: 1 },
    {
      request_id: requestId,
      audience: 'followers',
      revision: 1,
      expected_sha256: 'not-a-digest',
    },
    {
      request_id: requestId,
      audience: 'private',
      revision: 1,
      expected_sha256: 'preview',
    },
    {
      request_id: requestId,
      audience: 'followers',
      revision: 0,
      expected_sha256: 'preview',
    },
    {
      request_id: postId,
      audience: 'followers',
      revision: 1,
      expected_sha256: 'preview',
    },
  ]) {
    const rejected = await inject(app, {
      method: 'POST',
      url: `/api/v1/federation/publications/${postId}/consent`,
      payload,
    });
    assert.equal(rejected.statusCode, 400, JSON.stringify(payload));
  }
  // Receipt that does not bind the exact bytes fails closed.
  responses.publish = (_owner, input) => ({
    federation_version: 1,
    request_id: (input as { requestId: string }).requestId,
    post_id: postId,
    object_uri: `${local}/federation/objects/${postId}`,
    activity_id: `${local}/federation/activities/${requestId}`,
    body_sha256: 'e'.repeat(64),
    revision: 1,
    recipients: 0,
    state: 'published',
  });
  assert.equal(
    (await inject(app, ownerRoutes[0] ?? { method: 'GET', url: '/' }))
      .statusCode,
    503,
  );
  // Private review never leaves.
  responses.publicationSource = () => {
    const json = reviewJson('private');
    return {
      federation_version: 1,
      post_id: postId,
      review_json: json,
      review_sha256: sha(json),
      published_at: '2026-10-29T09:30:00Z',
    };
  };
  assert.equal(
    (await inject(app, ownerRoutes[0] ?? { method: 'GET', url: '/' }))
      .statusCode,
    409,
  );
  responses.publicationSource = () => null;
  assert.equal(
    (await inject(app, ownerRoutes[0] ?? { method: 'GET', url: '/' }))
      .statusCode,
    404,
  );
});

void test('erase status reports terminal tombstone delivery and fails closed otherwise', async (t) => {
  const { app, calls, responses } = await harness();
  t.after(() => app.close());
  const url = `/api/v1/federation/erase/${requestId}`;
  const complete = await app.inject({ url, headers: auth });
  assert.equal(complete.statusCode, 200, complete.body);
  assert.deepEqual(calls.at(-1)?.args.slice(1), [requestId]);
  assert.equal(complete.json<{ state: string }>().state, 'complete');
  // A complete state with queued jobs is a contradiction, never trusted.
  responses.eraseStatus = (_owner, id) => ({
    federation_version: 1,
    request_id: id,
    actor_id: actorUuid,
    state: 'complete',
    pending: 2,
    delivered: 0,
    failed: 0,
  });
  assert.equal((await app.inject({ url, headers: auth })).statusCode, 503);
  responses.eraseStatus = (_owner, id) => ({
    federation_version: 1,
    request_id: id,
    actor_id: actorUuid,
    state: 'pending',
    pending: 2,
    delivered: 0,
    failed: 0,
  });
  const pending = await app.inject({ url, headers: auth });
  assert.equal(pending.statusCode, 200, pending.body);
  assert.equal(pending.json<{ pending: number }>().pending, 2);
  assert.equal(
    (
      await app.inject({
        url: `/api/v1/federation/erase/${postId}`,
        headers: auth,
      })
    ).statusCode,
    400,
  );
});

void test('withdraw builds a Delete from the committed status and its audience', async (t) => {
  const { app, calls } = await harness();
  t.after(() => app.close());
  const response = await inject(app, {
    method: 'POST',
    url: `/api/v1/federation/publications/${postId}/consent`,
    payload: { request_id: requestId, withdraw: true, revision: 3 },
  });
  assert.equal(response.statusCode, 202, response.body);
  const sent = (
    calls.find((call) => call.method === 'withdraw')?.args[1] as {
      rawBody: Buffer;
    }
  ).rawBody.toString();
  const activity = JSON.parse(sent) as {
    type: string;
    to: string[];
    object: { type: string; 'saker:publication': { revision: number } };
  };
  assert.equal(activity.type, 'Delete');
  assert.deepEqual(activity.to, [`${actor}/followers`]);
  assert.equal(activity.object['saker:publication'].revision, 3);
  assert.equal(response.json<{ state: string }>().state, 'withdrawn');
  for (const payload of [
    { request_id: requestId, withdraw: true, revision: 1 },
    { request_id: requestId, withdraw: false, revision: 3 },
    { request_id: requestId, withdraw: true, revision: 3, audience: 'public' },
  ])
    assert.equal(
      (
        await inject(app, {
          method: 'POST',
          url: `/api/v1/federation/publications/${postId}/consent`,
          payload,
        })
      ).statusCode,
      400,
    );
});

void test('feed and object reads re-validate stored remote bytes and never re-expose tombstoned bodies', async (t) => {
  const { app, calls, responses } = await harness();
  t.after(() => app.close());
  const feed = await app.inject({
    url: '/api/v1/federation/feed?limit=5&before=cursor-1',
    headers: auth,
  });
  assert.equal(feed.statusCode, 200, feed.body);
  assert.deepEqual(calls.at(-1)?.args.slice(1), [5, 'cursor-1']);
  for (const url of [
    '/api/v1/federation/feed?limit=0',
    '/api/v1/federation/feed?limit=51',
    '/api/v1/federation/feed?limit=5&limit=6',
    '/api/v1/federation/feed?before=%20',
  ])
    assert.equal(
      (await app.inject({ url, headers: auth })).statusCode,
      400,
      url,
    );
  responses.feed = () => ({
    federation_version: 1,
    actor_id: actorUuid,
    items: [item({ tombstoned_at: '2026-10-30T09:00:00Z' })],
    next_before: null,
  });
  const tombstoned = await app.inject({
    url: '/api/v1/federation/feed',
    headers: auth,
  });
  assert.equal(tombstoned.statusCode, 200, tombstoned.body);
  assert.equal(
    tombstoned.json<{ items: { body_text: unknown }[] }>().items[0]?.body_text,
    null,
  );
  for (const bad of [
    item({
      body_text: remoteCreate().replace('Remote caption', 'Forged') + 'x',
    }),
    item({ kind: 'passport_result' }),
    item({ issuer_verified: true }),
    item({ remote_actor: actor }),
    item({ email: 'PRIVATE' }),
    item({
      card: { ...card, actor_uri: `${remote}/federation/actors/${remotePost}` },
    }),
  ]) {
    responses.feed = () => ({
      federation_version: 1,
      actor_id: actorUuid,
      items: [bad],
      next_before: null,
    });
    const response = await app.inject({
      url: '/api/v1/federation/feed',
      headers: auth,
    });
    assert.equal(response.statusCode, 503);
    assert.ok(!response.body.includes('PRIVATE'));
  }
  const object = await app.inject({
    url: `/api/v1/federation/objects?uri=${encodeURIComponent(objectUri)}`,
    headers: auth,
  });
  assert.equal(object.statusCode, 200, object.body);
  for (const url of [
    `/api/v1/federation/objects?uri=${encodeURIComponent(objectUri.replace(remote, local))}`,
    `/api/v1/federation/objects?uri=${encodeURIComponent('https://evil.example/federation/objects/' + remotePost)}`,
    '/api/v1/federation/objects',
  ])
    assert.equal(
      (await app.inject({ url, headers: auth })).statusCode,
      400,
      url,
    );
});

void test('interactions build exact §1.2 bytes; Undo targets the newest earlier own Like', async (t) => {
  const { app, calls, responses } = await harness();
  t.after(() => app.close());
  const send = (payload: Record<string, unknown>) =>
    inject(app, {
      method: 'POST',
      url: '/api/v1/federation/interactions',
      payload,
    });
  const sentBody = () =>
    (
      calls.filter((call) => call.method === 'interact').at(-1)
        ?.args[2] as Buffer
    ).toString();
  const liked = await send({
    request_id: requestId,
    kind: 'like',
    object_uri: objectUri,
  });
  assert.equal(liked.statusCode, 202, liked.body);
  assert.equal(
    sentBody(),
    JSON.stringify(
      buildFederationLike({
        actor,
        canonicalOrigin: local,
        requestId,
        recipientActor: sender,
        objectUri,
      }),
      null,
      2,
    ),
  );
  assert.equal(
    liked.json<{ preview: { body_text: string } }>().preview.body_text,
    sentBody(),
  );
  const commented = await send({
    request_id: requestId,
    kind: 'comment',
    object_uri: objectUri,
    content: 'Nice lift',
  });
  assert.equal(commented.statusCode, 202, commented.body);
  assert.equal(
    sentBody(),
    JSON.stringify(
      buildFederationComment({
        actor,
        canonicalOrigin: local,
        requestId,
        recipientActor: sender,
        objectUri,
        content: 'Nice lift',
      }),
      null,
      2,
    ),
  );
  const undo = await send({
    request_id: requestId,
    kind: 'undo_like',
    object_uri: objectUri,
  });
  assert.equal(undo.statusCode, 202, undo.body);
  assert.equal(
    (JSON.parse(sentBody()) as { object: { id: string } }).object.id,
    `${local}/federation/activities/${earlierLike}`,
  );
  const flagged = await send({
    request_id: requestId,
    kind: 'flag',
    object_uri: objectUri,
    reason: 'spam',
  });
  assert.equal(flagged.statusCode, 202, flagged.body);
  assert.deepEqual((JSON.parse(sentBody()) as { object: string[] }).object, [
    objectUri,
  ]);
  const deleted = await send({
    request_id: requestId,
    kind: 'delete_comment',
    object_uri: objectUri,
    comment_uri: `${local}/federation/comments/${earlierLike}`,
  });
  assert.equal(deleted.statusCode, 202, deleted.body);
  for (const payload of [
    { request_id: requestId, kind: 'comment', object_uri: objectUri },
    {
      request_id: requestId,
      kind: 'comment',
      object_uri: objectUri,
      content: '',
    },
    {
      request_id: requestId,
      kind: 'like',
      object_uri: objectUri,
      content: 'x',
    },
    {
      request_id: requestId,
      kind: 'flag',
      object_uri: objectUri,
      reason: 'bored',
    },
    {
      request_id: requestId,
      kind: 'delete_comment',
      object_uri: objectUri,
      comment_uri: `${remote}/federation/comments/${earlierLike}`,
    },
    { request_id: requestId, kind: 'boost', object_uri: objectUri },
    {
      request_id: requestId,
      kind: 'like',
      object_uri: objectUri.replace(remote, local),
    },
  ])
    assert.equal(
      (await send(payload)).statusCode,
      400,
      JSON.stringify(payload),
    );
  responses.object = () => ({ ...item(), interactions: [], mine: [] });
  assert.equal(
    (
      await send({
        request_id: requestId,
        kind: 'undo_like',
        object_uri: objectUri,
      })
    ).statusCode,
    409,
  );
  responses.object = () => null;
  assert.equal(
    (await send({ request_id: requestId, kind: 'like', object_uri: objectUri }))
      .statusCode,
    404,
  );
});

void test('blocks, key rotation, erase and notification receipts are strictly bound', async (t) => {
  const { app, calls, responses } = await harness();
  t.after(() => app.close());
  const rotate = await inject(
    app,
    ownerRoutes[9] ?? { method: 'GET', url: '/' },
  );
  assert.equal(rotate.statusCode, 200, rotate.body);
  const input = calls.find((call) => call.method === 'rotateKey')?.args[1] as {
    keySha256: string;
  };
  assert.equal(input.keySha256, fingerprint(pair.publicKey));
  for (const payload of [
    {
      request_id: requestId,
      key_id: `${sender}#main-key`,
      public_key_pem: 'x',
    },
    {
      request_id: requestId,
      key_id: `${sender}#main-key`,
      public_key_pem: pair.publicKey.export({ type: 'spki', format: 'pem' }),
    },
    {
      request_id: requestId,
      key_id: `${actor}#key-0`,
      public_key_pem: pair.publicKey.export({ type: 'spki', format: 'pem' }),
    },
  ])
    assert.equal(
      (
        await inject(app, {
          method: 'POST',
          url: '/api/v1/federation/keys/rotate',
          payload,
        })
      ).statusCode,
      400,
    );
  for (const payload of [
    { request_id: requestId, actor, blocked: true },
    { request_id: requestId, actor: sender, blocked: 'yes' },
  ])
    assert.equal(
      (
        await inject(app, {
          method: 'POST',
          url: '/api/v1/federation/blocks',
          payload,
        })
      ).statusCode,
      400,
    );
  responses.block = () => ({
    federation_version: 1,
    request_id: requestId,
    actor: sender,
    blocked: false,
  });
  assert.equal(
    (await inject(app, ownerRoutes[8] ?? { method: 'GET', url: '/' }))
      .statusCode,
    503,
  );
  responses.erase = () => ({
    federation_version: 1,
    request_id: requestId,
    actor_id: ownerUuid,
    activity_id: `${local}/federation/activities/${requestId}`,
    tombstones: 0,
    recipients: 0,
  });
  assert.equal(
    (await inject(app, ownerRoutes[10] ?? { method: 'GET', url: '/' }))
      .statusCode,
    503,
  );
  responses.markNotifications = () => ({
    federation_version: 1,
    request_id: requestId,
    marked: -1,
  });
  assert.equal(
    (await inject(app, ownerRoutes[6] ?? { method: 'GET', url: '/' }))
      .statusCode,
    503,
  );
  responses.publicationStatus = () => null;
  assert.equal(
    (await inject(app, ownerRoutes[1] ?? { method: 'GET', url: '/' }))
      .statusCode,
    404,
  );
});

void test('public collections render OrderedCollectionPage with orderedItems and next; objects serve the Note', async (t) => {
  const { app, responses } = await harness();
  t.after(() => app.close());
  const followers = await app.inject({
    url: `/federation/actors/${actorUuid}/followers`,
    headers: host,
  });
  assert.equal(followers.statusCode, 200, followers.body);
  assert.match(
    String(followers.headers['content-type']),
    /^application\/activity\+json/,
  );
  assert.deepEqual(followers.json(), {
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: `${actor}/followers`,
    type: 'OrderedCollectionPage',
    partOf: `${actor}/followers`,
    orderedItems: [sender],
    next: `${actor}/followers?before=cursor-2`,
  });
  const following = await app.inject({
    url: `/federation/actors/${actorUuid}/following?before=cursor-2`,
    headers: host,
  });
  assert.equal(following.statusCode, 200);
  assert.equal(
    following.json<{ id: string }>().id,
    `${actor}/following?before=cursor-2`,
  );
  const review = parseWorkoutPublicationReview(
    Buffer.from(reviewJson('public')),
  ).review;
  const publicActivity = buildFederationPublicationActivity({
    actor,
    canonicalOrigin: local,
    instanceId,
    postId,
    requestId,
    review,
    audience: 'public',
    revision: 1,
    published: '2026-10-29T09:30:00Z',
  });
  responses.collection = () => ({
    federation_version: 1,
    kind: 'outbox',
    actor_uri: actor,
    items: [publicActivity],
    next_before: null,
  });
  const outbox = await app.inject({
    url: `/federation/actors/${actorUuid}/outbox`,
    headers: host,
  });
  assert.equal(outbox.statusCode, 200, outbox.body);
  assert.deepEqual(outbox.json<{ orderedItems: unknown[] }>().orderedItems, [
    JSON.parse(JSON.stringify(publicActivity)),
  ]);
  responses.collection = () => ({
    federation_version: 1,
    kind: 'outbox',
    actor_uri: actor,
    items: [{ ...publicActivity, to: [`${actor}/followers`] }],
    next_before: null,
  });
  assert.equal(
    (
      await app.inject({
        url: `/federation/actors/${actorUuid}/outbox`,
        headers: host,
      })
    ).statusCode,
    503,
  );
  for (const url of [
    `/federation/actors/${actorUuid}/outbox?limit=5`,
    `/federation/actors/${actorUuid}/outbox?owner=x`,
  ])
    assert.equal(
      (await app.inject({ url, headers: host })).statusCode,
      400,
      url,
    );
  responses.collection = () => null;
  assert.equal(
    (
      await app.inject({
        url: `/federation/actors/${actorUuid}/outbox`,
        headers: host,
      })
    ).statusCode,
    404,
  );
  // Public object: the stored Public Note, never a followers-only or withdrawn one.
  assert.equal(
    (await app.inject({ url: `/federation/objects/${postId}`, headers: host }))
      .statusCode,
    404,
  );
  const stored = JSON.stringify(publicActivity, null, 2);
  responses.publicObject = () => ({
    federation_version: 1,
    post_id: postId,
    object_uri: `${local}/federation/objects/${postId}`,
    body_text: stored,
  });
  const note = await app.inject({
    url: `/federation/objects/${postId}`,
    headers: host,
  });
  assert.equal(note.statusCode, 200, note.body);
  assert.match(
    String(note.headers['content-type']),
    /^application\/activity\+json/,
  );
  assert.equal(note.body, JSON.stringify(publicActivity.object, null, 2));
  const followersOnly = buildFederationPublicationActivity({
    actor,
    canonicalOrigin: local,
    instanceId,
    postId,
    requestId,
    review,
    audience: 'followers',
    revision: 1,
    published: '2026-10-29T09:30:00Z',
  });
  responses.publicObject = () => ({
    federation_version: 1,
    post_id: postId,
    object_uri: `${local}/federation/objects/${postId}`,
    body_text: JSON.stringify(followersOnly),
  });
  assert.equal(
    (await app.inject({ url: `/federation/objects/${postId}`, headers: host }))
      .statusCode,
    503,
  );
});

function signedInbox(
  body: Buffer,
  key = pair.privateKey,
  keyId = `${sender}#main-key`,
) {
  const target = `${actor}/inbox`;
  const request = {
    method: 'POST',
    targetUri: target,
    authority: '127.0.0.1:57001',
    rawBody: body,
    headers: [
      ['content-type', 'application/activity+json'],
      ['host', '127.0.0.1:57001'],
    ] as const,
  };
  const fields = signFederationRequest(
    request,
    {
      keyId,
      privateKey: key,
      created: now,
      expires: now + 300,
      nonce: 'content-nonce-00000001',
    },
    now,
    { origins },
  );
  return {
    method: 'POST' as const,
    url: new URL(target).pathname,
    payload: body,
    headers: Object.fromEntries([...request.headers, ...fields]),
  };
}
const remoteLike = () =>
  Buffer.from(
    JSON.stringify(
      buildFederationLike({
        actor: sender,
        canonicalOrigin: remote,
        requestId,
        recipientActor: actor,
        objectUri: `${local}/federation/objects/${postId}`,
      }),
      null,
      2,
    ),
  );

void test('inbox dispatches content activities and returns the content receipt verbatim', async (t) => {
  const { app, calls, responses } = await harness();
  t.after(() => app.close());
  const response = await app.inject(signedInbox(remoteLike()));
  assert.equal(response.statusCode, 202, response.body);
  const receive = calls.find((call) => call.method === 'receive');
  assert.ok(receive);
  assert.equal(receive.args[0], actorUuid);
  assert.equal((receive.args[1] as { keyEpoch: number }).keyEpoch, 2);
  assert.deepEqual(response.json(), {
    federation_version: 1,
    actor_id: actorUuid,
    activity_id: `${remote}/federation/activities/${requestId}`,
    body_sha256: sha(remoteLike().toString()),
    kind: 'content',
    effect: 'liked',
  });
  for (const effect of ['deleted', 'erased'])
    responses.receive = (_r, input) => {
      const delivery = (
        input as {
          delivery: { command: { activity: { id: string }; sha256: string } };
        }
      ).delivery;
      return {
        federation_version: 1,
        actor_id: actorUuid,
        activity_id: delivery.command.activity.id,
        body_sha256: delivery.command.sha256,
        kind: 'content',
        effect,
      };
    };
  assert.equal((await app.inject(signedInbox(remoteLike()))).statusCode, 503);
});

void test('inbox accepts a retired key only within 24h of retirement and passes its epoch', async (t) => {
  const fresh = await harness();
  t.after(() => fresh.app.close());
  const accepted = await fresh.app.inject(
    signedInbox(remoteLike(), retiredPair.privateKey),
  );
  assert.equal(accepted.statusCode, 202, accepted.body);
  const receive = fresh.calls.find((call) => call.method === 'receive');
  assert.equal((receive?.args[1] as { keyEpoch: number }).keyEpoch, 1);
  const stranger = generateKeyPairSync('ed25519');
  assert.equal(
    (await fresh.app.inject(signedInbox(remoteLike(), stranger.privateKey)))
      .statusCode,
    401,
  );
  // After the grace window the retired key no longer verifies.
  fresh.responses.peer = () => ({
    actorId: sender,
    keyId: `${sender}#main-key`,
    keyOwner: sender,
    publicKey: pair.publicKey,
    keySha256: fingerprint(pair.publicKey),
    keyEpoch: 2,
    previousKeys: [
      {
        keyId: `${sender}#main-key`,
        publicKey: retiredPair.publicKey,
        keySha256: fingerprint(retiredPair.publicKey),
        keyEpoch: 1,
        retiredAt: now - 24 * 3600,
      },
    ],
  });
  const before = fresh.calls.filter((call) => call.method === 'receive').length;
  assert.equal(
    (await fresh.app.inject(signedInbox(remoteLike(), retiredPair.privateKey)))
      .statusCode,
    401,
  );
  assert.equal(
    fresh.calls.filter((call) => call.method === 'receive').length,
    before,
  );
});

void test('inbox recomputes passport issuer verification from the pinned issuer key only', async (t) => {
  const { app, calls, responses } = await harness();
  t.after(() => app.close());
  responses.receive = (_r, input) => {
    const delivery = (
      input as {
        delivery: { command: { activity: { id: string }; sha256: string } };
      }
    ).delivery;
    return {
      federation_version: 1,
      actor_id: actorUuid,
      activity_id: delivery.command.activity.id,
      body_sha256: delivery.command.sha256,
      kind: 'content',
      effect: 'created',
    };
  };
  const event = {
    issuer: 'https://issuer.example.test/races',
    event_id: 'https://issuer.example.test/races/events/city-10k',
    name: 'City 10K',
    date: '2026-10-25',
  };
  const result = { metric: 'time_s', value: 2580 };
  const signature = sign(
    null,
    passportAttestationPayload(sender, event, result),
    issuerPair.privateKey,
  ).toString('base64url');
  const keyId = 'https://issuer.example.test/races#key-1';
  const valid = Buffer.from(
    remoteCreate('passport_result', { key_id: keyId, signature }),
  );
  assert.equal((await app.inject(signedInbox(valid))).statusCode, 202);
  assert.deepEqual(
    calls.filter((call) => call.method === 'markIssuerVerified').at(-1)?.args,
    [objectUri, keyId, true],
  );
  const forged = Buffer.from(
    remoteCreate('passport_result', {
      key_id: keyId,
      signature: 'A'.repeat(86),
    }),
  );
  assert.equal((await app.inject(signedInbox(forged))).statusCode, 202);
  assert.deepEqual(
    calls.filter((call) => call.method === 'markIssuerVerified').at(-1)?.args,
    [objectUri, keyId, false],
  );
  const unsigned = Buffer.from(remoteCreate('passport_result', null));
  const marks = calls.filter(
    (call) => call.method === 'markIssuerVerified',
  ).length;
  assert.equal((await app.inject(signedInbox(unsigned))).statusCode, 202);
  assert.equal(
    calls.filter((call) => call.method === 'markIssuerVerified').length,
    marks,
  );
});

void test('command resolution covers every content kind with the original body grammar and receipt', async (t) => {
  const { app, responses } = await harness();
  t.after(() => app.close());
  const cases: [string, Record<string, unknown>, unknown][] = [
    [
      'publish',
      {
        request_id: requestId,
        audience: 'followers',
        revision: 1,
        expected_sha256: 'f'.repeat(64),
      },
      {
        federation_version: 1,
        request_id: requestId,
        post_id: postId,
        object_uri: `${local}/federation/objects/${postId}`,
        activity_id: `${local}/federation/activities/${requestId}`,
        body_sha256: 'f'.repeat(64),
        revision: 1,
        recipients: 1,
        state: 'published',
      },
    ],
    [
      'withdraw',
      { request_id: requestId, withdraw: true, revision: 2 },
      {
        federation_version: 1,
        request_id: requestId,
        post_id: postId,
        object_uri: `${local}/federation/objects/${postId}`,
        activity_id: `${local}/federation/activities/${requestId}`,
        body_sha256: 'f'.repeat(64),
        revision: 2,
        recipients: 1,
        state: 'withdrawn',
      },
    ],
    [
      'interact',
      { request_id: requestId, kind: 'like', object_uri: objectUri },
      interactOutcome(requestId, 'like'),
    ],
    [
      'block',
      { request_id: requestId, actor: sender, blocked: true },
      {
        federation_version: 1,
        request_id: requestId,
        actor: sender,
        blocked: true,
      },
    ],
    [
      'rotate_key',
      {
        request_id: requestId,
        key_id: `${actor}#main-key`,
        public_key_pem: pair.publicKey.export({ type: 'spki', format: 'pem' }),
      },
      {
        federation_version: 1,
        request_id: requestId,
        actor_id: actorUuid,
        key_id: `${actor}#main-key`,
        key_sha256: fingerprint(pair.publicKey),
        key_epoch: 2,
      },
    ],
    [
      'erase',
      { request_id: requestId },
      {
        federation_version: 1,
        request_id: requestId,
        actor_id: actorUuid,
        activity_id: `${local}/federation/activities/${requestId}`,
        tombstones: 0,
        recipients: 0,
      },
    ],
    [
      'mark_notifications',
      { request_id: requestId, before: null },
      { federation_version: 1, request_id: requestId, marked: 0 },
    ],
  ];
  for (const [kind, body, receipt] of cases) {
    responses.resolveCommand = () => ({
      federation_command_resolution_version: 1,
      kind,
      request_id: requestId,
      state: 'applied',
      receipt,
    });
    const url = `/api/v1/federation/commands/${kind}/${requestId}/resolve`;
    const ok = await app.inject({
      method: 'POST',
      url,
      headers: jsonHeaders,
      payload: JSON.stringify(body),
    });
    assert.equal(ok.statusCode, 200, `${kind} ${ok.body}`);
    assert.deepEqual(ok.json<{ receipt: unknown }>().receipt, receipt);
    const tampered = await app.inject({
      method: 'POST',
      url,
      headers: jsonHeaders,
      payload: JSON.stringify({ ...body, owner_id: ownerUuid }),
    });
    assert.equal(tampered.statusCode, 400, kind);
    responses.resolveCommand = () => ({
      federation_command_resolution_version: 1,
      kind,
      request_id: requestId,
      state: 'applied',
      receipt: { ...(receipt as object), private: 'PRIVATE' },
    });
    const forged = await app.inject({
      method: 'POST',
      url,
      headers: jsonHeaders,
      payload: JSON.stringify(body),
    });
    assert.equal(forged.statusCode, 503, kind);
    assert.ok(!forged.body.includes('PRIVATE'));
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url,
          headers: {
            ...jsonHeaders,
            'content-type': 'application/activity+json',
          },
          payload: JSON.stringify(body),
        })
      ).statusCode,
      415,
    );
  }
});

void test('peer card review is reused from owner reads (no private profile fields)', () => {
  assert.doesNotThrow(() =>
    ValidatedActorCardReview.parse(
      Buffer.from(
        JSON.stringify({
          actor_card_version: 1,
          handle: card.handle,
          display_name: card.display_name,
          biography: card.biography,
          avatar: null,
        }),
      ),
    ),
  );
});

void test('preview builds byte-identical consent bytes without any mutating RPC', async (t) => {
  const { app, calls } = await harness();
  t.after(() => app.close());
  const payload = { request_id: requestId, audience: 'followers', revision: 1 };
  const preview = await app.inject({
    method: 'POST',
    url: `/api/v1/federation/publications/${postId}/preview`,
    headers: jsonHeaders,
    payload: JSON.stringify(payload),
  });
  assert.equal(preview.statusCode, 200, preview.body);
  const body = preview.json<{
    federation_version: number;
    request_id: string;
    post_id: string;
    audience: string;
    revision: number;
    preview: { body_text: string; sha256: string };
  }>();
  assert.deepEqual(Object.keys(body), [
    'federation_version',
    'request_id',
    'post_id',
    'audience',
    'revision',
    'preview',
  ]);
  assert.equal(body.request_id, requestId);
  assert.equal(body.post_id, postId);
  assert.equal(body.audience, 'followers');
  assert.equal(body.revision, 1);
  assert.equal(body.preview.sha256, sha(body.preview.body_text));
  const mutating = [
    'publish',
    'withdraw',
    'interact',
    'block',
    'rotateKey',
    'erase',
  ];
  assert.ok(!calls.some((call) => mutating.includes(call.method)));
  const consent = await app.inject({
    method: 'POST',
    url: `/api/v1/federation/publications/${postId}/consent`,
    headers: jsonHeaders,
    payload: JSON.stringify({
      ...payload,
      expected_sha256: body.preview.sha256,
    }),
  });
  assert.equal(
    consent.json<{ preview: { body_text: string } }>().preview.body_text,
    body.preview.body_text,
  );
  for (const bad of [
    { ...payload, owner_id: ownerUuid },
    { request_id: requestId, withdraw: true },
    { request_id: requestId, audience: 'public', revision: 1, projection },
  ]) {
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/federation/publications/${postId}/preview`,
      headers: jsonHeaders,
      payload: JSON.stringify(bad),
    });
    assert.equal(response.statusCode, 400, JSON.stringify(bad));
  }
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: `/api/v1/federation/publications/${postId}/preview`,
        headers: { ...host, 'content-type': 'application/json' },
        payload: JSON.stringify(payload),
      })
    ).statusCode,
    401,
  );
});

void test('withdraw without a revision derives the Delete revision from the committed status', async (t) => {
  const { app, calls, responses } = await harness();
  t.after(() => app.close());
  const send = () =>
    app.inject({
      method: 'POST',
      url: `/api/v1/federation/publications/${postId}/consent`,
      headers: jsonHeaders,
      payload: JSON.stringify({ request_id: requestId, withdraw: true }),
    });
  const first = await send();
  assert.equal(first.statusCode, 202, first.body);
  const sentBody = () =>
    (
      calls.filter((call) => call.method === 'withdraw').at(-1)?.args[1] as {
        rawBody: Buffer;
      }
    ).rawBody.toString();
  const original = sentBody();
  assert.equal(
    (
      JSON.parse(original) as {
        object: { 'saker:publication': { revision: number } };
      }
    ).object['saker:publication'].revision,
    3,
  );
  // After commit the status shows the withdrawal; a retry rebuilds identical bytes.
  responses.publicationStatus = () => ({
    federation_version: 1,
    post_id: postId,
    object_uri: `${local}/federation/objects/${postId}`,
    kind: 'workout_summary',
    audience: 'followers',
    revision: 3,
    state: 'withdrawn',
    body_sha256: 'd'.repeat(64),
    delivered: 1,
    pending: 0,
    failed: 0,
  });
  assert.equal((await send()).statusCode, 202);
  assert.equal(sentBody(), original);
});

void test('interaction outcomes must echo the exact own comment_uri for comment kinds', async (t) => {
  const { app, responses } = await harness();
  t.after(() => app.close());
  const send = (payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/federation/interactions',
      headers: jsonHeaders,
      payload: JSON.stringify(payload),
    });
  const comment = await send({
    request_id: requestId,
    kind: 'comment',
    object_uri: objectUri,
    content: 'Nice',
  });
  assert.equal(comment.statusCode, 202, comment.body);
  assert.equal(
    comment.json<{ comment_uri: string }>().comment_uri,
    `${local}/federation/comments/${requestId}`,
  );
  for (const commentUri of [
    undefined,
    null,
    `${local}/federation/comments/${earlierLike}`,
    `${remote}/federation/comments/${requestId}`,
  ]) {
    responses.interact = (_owner, id, body) => {
      const base = interactOutcome(
        id as string,
        'comment',
        (body as Buffer).toString(),
      );
      return commentUri === undefined
        ? base
        : { ...base, comment_uri: commentUri };
    };
    assert.equal(
      (
        await send({
          request_id: requestId,
          kind: 'comment',
          object_uri: objectUri,
          content: 'Nice',
        })
      ).statusCode,
      503,
      String(commentUri),
    );
  }
  responses.interact = (_owner, id, body) => ({
    ...interactOutcome(id as string, 'like', (body as Buffer).toString()),
    comment_uri: `${local}/federation/comments/${requestId}`,
  });
  assert.equal(
    (await send({ request_id: requestId, kind: 'like', object_uri: objectUri }))
      .statusCode,
    503,
  );
  responses.interact = (_owner, id, body) => ({
    ...interactOutcome(id as string, 'like', (body as Buffer).toString()),
    comment_uri: null,
  });
  assert.equal(
    (await send({ request_id: requestId, kind: 'like', object_uri: objectUri }))
      .statusCode,
    202,
  );
});
