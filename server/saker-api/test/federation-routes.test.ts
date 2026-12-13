import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import Fastify from 'fastify';
import { ValidatedActorCardReview } from '../src/actor-card-review.js';
import { authenticationRequired, ApiError } from '../src/errors.js';
import { parseFederationRelationshipActivity } from '../src/federation-activities.js';
import { signFederationRequest } from '../src/federation-http-signatures.js';
import { registerFederationRoutes } from '../src/federation-routes.js';
import type {
  FederationStore,
  FederationConsentInput,
  FederationReceiveInput,
  FederationPeerKey,
  FederationDiscoveryLookup,
} from '../src/federation-store.js';
import type { AuthenticatedPrincipal } from '../src/protocol.js';

const local = 'http://127.0.0.1:57001',
  remote = 'http://127.0.0.1:57002';
const origins = [local, remote] as const;
const actorUuid = '11111111-2222-4333-8444-555555555555';
const remoteUuid = '22222222-2222-4333-8444-555555555555';
const otherUuid = '33333333-2222-4333-8444-555555555555';
const ownerUuid = '44444444-2222-4333-8444-555555555555';
const sessionId = '55555555-2222-4333-8444-555555555555';
const instanceId = '66666666-2222-4333-8444-555555555555';
const requestId = '0199a172-0000-7000-8000-000000000401';
const actor = `${local}/federation/actors/${actorUuid}`;
const sender = `${remote}/federation/actors/${remoteUuid}`;
const pair = generateKeyPairSync('ed25519'),
  localPair = generateKeyPairSync('ed25519');
const now = 1_800_000_000;
void test('command resolution verifies original receipts after mutable consent withdrawal without sending', async () => {
  const { app, store } = await harness();
  const headers = {
    host: new URL(local).host,
    authorization: 'Bearer local-token',
  };
  const calls: Buffer[] = [];
  let outcome: unknown;
  Object.assign(store, {
    async resolveCommand(
      principal: AuthenticatedPrincipal,
      kind: string,
      id: string,
      body: Buffer,
    ) {
      await Promise.resolve();
      assert.equal(principal.subject, ownerUuid);
      assert.equal(principal.sessionId, sessionId);
      calls.push(Buffer.from(body));
      return {
        federation_command_resolution_version: 1,
        kind,
        request_id: id,
        state: 'applied',
        receipt: outcome,
      };
    },
  });
  store.error = new Error('CURRENT_CARD_PRIVATE');
  try {
    for (const kind of [
      'enable',
      'disable',
      'Follow',
      'Accept',
      'Reject',
      'Undo',
    ]) {
      const consent = kind === 'enable' || kind === 'disable';
      const body =
        kind === 'enable'
          ? {
              request_id: requestId,
              expected_epoch: 1,
              enabled: true,
              card_revision: 3,
            }
          : kind === 'disable'
            ? { request_id: requestId, expected_epoch: 1 }
            : {
                '@context': 'https://www.w3.org/ns/activitystreams',
                id: `${local}/federation/activities/${requestId}`,
                type: kind,
                actor,
                object:
                  kind === 'Follow'
                    ? sender
                    : kind === 'Undo'
                      ? follow(actor, sender)
                      : follow(sender, actor),
                to: [sender],
              };
      const bytes = Buffer.from(JSON.stringify(body, null, 2));
      outcome =
        kind === 'enable'
          ? {
              federation_version: 1,
              request_id: requestId,
              actor_id: actorUuid,
              actor_uri: actor,
              enabled: true,
              card_revision: 3,
              consent_epoch: 2,
            }
          : kind === 'disable'
            ? {
                federation_version: 1,
                request_id: requestId,
                revocation_id: otherUuid,
                actor_id: actorUuid,
                consent_epoch: 2,
                state: 'cancelled_before_send',
                captured_count: 0,
                pending_count: 0,
                uncertain_count: 0,
                delivered_count: 0,
              }
            : ack(bytes, actorUuid);
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/federation/commands/${kind}/${requestId}/resolve`,
        headers: {
          ...headers,
          'content-type': consent
            ? 'application/json'
            : 'application/activity+json',
        },
        payload: bytes,
      });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.deepEqual(response.json<{ receipt: unknown }>().receipt, outcome);
      assert.deepEqual(calls.at(-1), bytes);
    }
  } finally {
    await app.close();
  }
});
void test('command resolution never converts unknown or malformed receipts into negative finality', async () => {
  const { app, store } = await harness();
  const body = {
    request_id: requestId,
    expected_epoch: 1,
    enabled: true,
    card_revision: 3,
  };
  const headers = {
    host: new URL(local).host,
    authorization: 'Bearer local-token',
    'content-type': 'application/json',
  };
  const base = {
    federation_command_resolution_version: 1,
    kind: 'enable',
    request_id: requestId,
    state: 'unresolved',
    receipt: null,
  };
  let response: unknown = base;
  let calls = 0;
  Object.assign(store, {
    async resolveCommand() {
      await Promise.resolve();
      calls++;
      return response;
    },
  });
  const request = {
    method: 'POST' as const,
    url: `/api/v1/federation/commands/enable/${requestId}/resolve`,
    headers,
    payload: body,
  };
  try {
    assert.deepEqual((await app.inject(request)).json(), base);
    for (const delta of [
      { state: 'failed' },
      { state: 'applied' },
      { request_id: otherUuid },
      { kind: 'disable' },
      { federation_command_resolution_version: 2 },
      { receipt: {} },
      { private: 'PRIVATE' },
    ]) {
      response = { ...base, ...delta };
      const reply = await app.inject(request);
      assert.equal(reply.statusCode, 503);
      assert(!reply.body.includes('PRIVATE'));
    }
    const receipt = {
      federation_version: 1,
      request_id: requestId,
      actor_id: actorUuid,
      actor_uri: actor,
      enabled: true,
      card_revision: 3,
      consent_epoch: 2,
    };
    for (const delta of [
      { actor_id: ownerUuid },
      { enabled: false },
      { card_revision: 4 },
      { consent_epoch: 3 },
      { private_email: 'PRIVATE' },
    ]) {
      response = {
        ...base,
        state: 'applied',
        receipt: { ...receipt, ...delta },
      };
      assert.equal((await app.inject(request)).statusCode, 503);
    }
    const prior = calls;
    for (const delta of [
      { request_id: otherUuid },
      { expected_epoch: -1 },
      { enabled: false },
      { card_revision: 0 },
      { owner_id: ownerUuid },
    ])
      assert.equal(
        (await app.inject({ ...request, payload: { ...body, ...delta } }))
          .statusCode,
        400,
      );
    assert.equal(
      (await app.inject({ ...request, url: request.url + '?owner=PRIVATE' }))
        .statusCode,
      400,
    );
    assert.equal(
      (
        await app.inject({
          ...request,
          url: request.url.replace('enable', 'ENable'),
        })
      ).statusCode,
      400,
    );
    assert.equal(
      (
        await app.inject({
          ...request,
          url: request.url.replace('enable', '%65nable'),
        })
      ).statusCode,
      400,
    );
    assert.equal(
      (
        await app.inject({
          ...request,
          headers: { ...headers, 'content-type': 'application/activity+json' },
        })
      ).statusCode,
      415,
    );
    assert.equal(
      (
        await app.inject({
          ...request,
          headers: {
            host: new URL(local).host,
            'content-type': 'application/json',
          },
        })
      ).statusCode,
      401,
    );
    assert.equal(calls, prior);
  } finally {
    await app.close();
  }
});
void test('command resolution refuses rewritten relationship bytes and mismatched actor receipts', async () => {
  const { app, store } = await harness();
  const body = {
    ...follow(actor, sender),
    id: `${local}/federation/activities/${requestId}`,
  };
  const request = {
    method: 'POST' as const,
    url: `/api/v1/federation/commands/Follow/${requestId}/resolve`,
    headers: {
      host: new URL(local).host,
      authorization: 'Bearer local-token',
      'content-type': 'application/activity+json',
    },
    payload: raw(body),
  };
  let receipt: unknown = ack(raw(body), otherUuid);
  let calls = 0;
  Object.assign(store, {
    async resolveCommand() {
      await Promise.resolve();
      calls++;
      return {
        federation_command_resolution_version: 1,
        kind: 'Follow',
        request_id: requestId,
        state: 'applied',
        receipt,
      };
    },
  });
  try {
    assert.equal((await app.inject(request)).statusCode, 503);
    receipt = ack(Buffer.from(JSON.stringify(body, null, 2)), actorUuid);
    assert.equal((await app.inject(request)).statusCode, 503);
    const prior = calls;
    for (const delta of [
      { actor: `${local}/federation/actors/${ownerUuid}` },
      { actor: sender },
      { id: follow().id },
      { type: 'Accept' },
      { private: 'PRIVATE' },
    ])
      assert.equal(
        (await app.inject({ ...request, payload: raw({ ...body, ...delta }) }))
          .statusCode,
        400,
      );
    assert.equal(calls, prior);
    const missing = await harness();
    try {
      assert.equal((await missing.app.inject(request)).statusCode, 503);
    } finally {
      await missing.app.close();
    }
  } finally {
    await app.close();
  }
});
void test('owner reads authenticate home principal and reject query or private response expansion', async () => {
  const { app, store } = await harness();
  const calls: unknown[] = [];
  let response: unknown = {
    federation_owner_read_version: 1,
    actor_id: actorUuid,
    peers: [],
    next_before: null,
  };
  Object.assign(store, {
    async peerCards(
      principal: AuthenticatedPrincipal,
      limit: number,
      before: string | null,
    ) {
      await Promise.resolve();
      calls.push({ principal, limit, before });
      return response;
    },
    async relationships(
      principal: AuthenticatedPrincipal,
      direction: string,
      limit: number,
      before: string | null,
    ) {
      await Promise.resolve();
      calls.push({ principal, direction, limit, before });
      return {
        federation_owner_read_version: 1,
        actor_id: actorUuid,
        direction,
        relationships: [],
        next_before: null,
      };
    },
  });
  const headers = {
    host: new URL(local).host,
    authorization: 'Bearer local-token',
  };
  try {
    const good = await app.inject({
      url: '/api/v1/federation/peers?limit=5',
      headers,
    });
    assert.equal(good.statusCode, 200);
    assert.equal(good.headers['cache-control'], 'no-store');
    assert.deepEqual(calls[0], {
      principal: { subject: ownerUuid, sessionId, accessToken: 'local-token' },
      limit: 5,
      before: null,
    });
    assert.equal(
      (
        await app.inject({
          url: '/api/v1/federation/relationships?direction=incoming',
          headers,
        })
      ).statusCode,
      200,
    );
    assert.equal(
      (
        await app.inject({
          url: '/api/v1/federation/peers',
          headers: { host: new URL(local).host },
        })
      ).statusCode,
      401,
    );
    for (const suffix of [
      '?owner_id=PRIVATE',
      '?limit=1&limit=2',
      '?limit=51',
      '?before=PRIVATE',
    ])
      assert.equal(
        (
          await app.inject({
            url: '/api/v1/federation/peers' + suffix,
            headers,
          })
        ).statusCode,
        400,
      );
    assert.equal(calls.length, 2);
    response = {
      federation_owner_read_version: 1,
      actor_id: actorUuid,
      peers: [],
      next_before: null,
      private_email: 'PRIVATE',
    };
    const denied = await app.inject({
      url: '/api/v1/federation/peers',
      headers,
    });
    assert.equal(denied.statusCode, 503);
    assert(!denied.body.includes('PRIVATE'));
  } finally {
    await app.close();
  }
});
void test('older federation stores fail owner-read routes closed', async () => {
  const { app } = await harness();
  try {
    for (const path of ['peers', 'relationships?direction=outgoing'])
      assert.equal(
        (
          await app.inject({
            url: '/api/v1/federation/' + path,
            headers: {
              host: new URL(local).host,
              authorization: 'Bearer local-token',
            },
          })
        ).statusCode,
        503,
      );
  } finally {
    await app.close();
  }
});
const review = ValidatedActorCardReview.parse(
  Buffer.from(
    JSON.stringify({
      actor_card_version: 1,
      handle: 'local_actor',
      display_name: 'Chosen name',
      biography: 'Chosen biography',
      avatar: null,
    }),
  ),
);
function follow(from = sender, to = actor) {
  return {
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: `${new URL(from).origin}/federation/activities/77777777-2222-4333-8444-555555555555`,
    type: 'Follow',
    actor: from,
    object: to,
    to: [to],
  };
}
function raw(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value));
}
function ack(body: Buffer, recipient = actorUuid) {
  const value = JSON.parse(body.toString()) as { actor: string; to: string[] };
  const command = parseFederationRelationshipActivity(body, {
    verifiedActor: value.actor,
    recipientActor: value.to[0] ?? '',
    localPeerOrigins: origins,
  });
  return {
    federation_version: 1,
    actor_id: recipient,
    activity_id: command.activity.id,
    body_sha256: command.sha256,
    follow_id:
      command.activity.type === 'Follow'
        ? command.activity.id
        : command.activity.object.id,
    state: command.activity.type === 'Undo' ? 'revoked' : 'pending',
    revision: 1,
    effect: command.activity.type === 'Undo' ? 'revoke' : 'request',
  };
}
class Store implements FederationStore {
  revocationResult: unknown;
  revocationCalls: {
    principal: AuthenticatedPrincipal;
    requestId: string;
    epoch?: number;
  }[] = [];
  async revocationStatus(principal: AuthenticatedPrincipal, requestId: string) {
    await Promise.resolve();
    this.revocationCalls.push({ principal, requestId });
    if (this.error) throw this.error;
    return this.revocationResult;
  }
  async disable(
    principal: AuthenticatedPrincipal,
    requestId: string,
    epoch: number,
  ) {
    await Promise.resolve();
    this.revocationCalls.push({ principal, requestId, epoch });
    if (this.error) throw this.error;
    return this.revocationResult;
  }
  enabled = true;
  receiveCalls: { recipient: string; input: FederationReceiveInput }[] = [];
  sendCalls: { principal: AuthenticatedPrincipal; body: Buffer }[] = [];
  consentCalls: {
    principal: AuthenticatedPrincipal;
    input: FederationConsentInput;
  }[] = [];
  discoveryCalls: FederationDiscoveryLookup[] = [];
  peerCalls: string[] = [];
  peerKey: FederationPeerKey | undefined = {
    actorId: sender,
    keyId: `${sender}#main-key`,
    keyOwner: sender,
    publicKey: pair.publicKey,
    keySha256: createHash('sha256')
      .update(pair.publicKey.export({ type: 'spki', format: 'der' }))
      .digest('hex'),
    keyEpoch: 2,
  };
  error: Error | undefined;
  receiveError: Error | undefined;
  sendError: Error | undefined;
  result: unknown;
  async currentConsent() {
    await Promise.resolve();
    if (this.error) throw this.error;
    return (
      this.result ?? {
        federation_version: 1,
        actor_id: actorUuid,
        actor_uri: actor,
        enabled: this.enabled,
        card_revision: 1,
        consent_epoch: 1,
      }
    );
  }
  async consent(
    principal: AuthenticatedPrincipal,
    input: FederationConsentInput,
  ) {
    await Promise.resolve();
    if (this.error) throw this.error;
    this.consentCalls.push({ principal, input });
    return (
      this.result ?? {
        federation_version: 1,
        request_id: input.requestId,
        actor_id: actorUuid,
        actor_uri: actor,
        enabled: input.enabled,
        card_revision: input.cardRevision,
        consent_epoch: input.expectedEpoch + 1,
      }
    );
  }
  async send(principal: AuthenticatedPrincipal, body: Buffer) {
    await Promise.resolve();
    if (this.error) throw this.error;
    this.sendCalls.push({ principal, body });
    if (this.sendError) throw this.sendError;
    return this.result ?? ack(body);
  }
  async peer(actorId: string) {
    await Promise.resolve();
    if (this.error) throw this.error;
    this.peerCalls.push(actorId);
    return this.peerKey;
  }
  async receive(recipient: string, input: FederationReceiveInput) {
    await Promise.resolve();
    if (this.error) throw this.error;
    this.receiveCalls.push({ recipient, input });
    if (this.receiveError) throw this.receiveError;
    if (!this.enabled && input.delivery.command.activity.type !== 'Undo') {
      throw new ApiError(
        403,
        'withdrawn_consent',
        'permanent_request',
        'Consent withdrawn.',
      );
    }
    return this.result ?? ack(input.rawBody, recipient);
  }
  async discovery(lookup: FederationDiscoveryLookup) {
    await Promise.resolve();
    if (this.error) throw this.error;
    this.discoveryCalls.push(lookup);
    if (
      !this.enabled ||
      ('actorUuid' in lookup && lookup.actorUuid !== actorUuid) ||
      ('handle' in lookup && lookup.handle !== review.value.handle)
    )
      return undefined;
    return {
      canonicalOrigin: local,
      actorUuid,
      instanceId,
      review,
      publicKey: localPair.publicKey,
    };
  }
}
void test('disable and revocation polling report pending joins, known delivery and uncertainty without claiming no-send', async () => {
  const { app, store } = await harness();
  const headers = {
    host: new URL(local).host,
    authorization: 'Bearer local-token',
    'content-type': 'application/json',
  };
  const receipt = {
    federation_version: 1,
    request_id: requestId,
    revocation_id: otherUuid,
    actor_id: actorUuid,
    consent_epoch: 2,
    state: 'pending',
    captured_count: 1,
    pending_count: 1,
    uncertain_count: 0,
    delivered_count: 0,
  };
  try {
    store.revocationResult = receipt;
    const pending = await app.inject({
      method: 'POST',
      url: '/api/v1/federation/disable',
      headers,
      payload: { request_id: requestId, expected_epoch: 1 },
    });
    assert.equal(pending.statusCode, 202);
    assert.equal(
      pending.headers.location,
      `/api/v1/federation/revocations/${requestId}`,
    );
    const called = store.revocationCalls[0];
    assert.ok(called);
    assert.equal(called.principal.subject, ownerUuid);
    assert.equal(called.principal.sessionId, sessionId);
    for (const delta of [
      {
        state: 'completed_with_delivery',
        pending_count: 0,
        delivered_count: 1,
      },
      {
        state: 'uncertain_prior_delivery',
        pending_count: 0,
        uncertain_count: 1,
      },
      {
        state: 'uncertain_prior_delivery',
        pending_count: 0,
        uncertain_count: 1,
        delivered_count: 1,
      },
      { state: 'cancelled_before_send', pending_count: 0 },
    ]) {
      store.revocationResult = { ...receipt, ...delta };
      const response = await app.inject({
        url: `/api/v1/federation/revocations/${requestId}`,
        headers,
      });
      assert.equal(response.statusCode, 200);
      assert.deepEqual(response.json(), store.revocationResult);
    }
  } finally {
    await app.close();
  }
});

void test('revocation routes reject absent sessions, caller ownership and misleading or private receipts', async () => {
  const { app, store } = await harness();
  const headers = {
    host: new URL(local).host,
    authorization: 'Bearer local-token',
    'content-type': 'application/json',
  };
  const url = `/api/v1/federation/revocations/${requestId}`;
  try {
    assert.equal(
      (await app.inject({ url, headers: { host: new URL(local).host } }))
        .statusCode,
      401,
    );
    assert.equal(
      (await app.inject({ url: url + '?owner_id=' + ownerUuid, headers }))
        .statusCode,
      400,
    );
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/federation/disable',
          headers,
          payload: {
            request_id: requestId,
            expected_epoch: 1,
            owner_id: ownerUuid,
          },
        })
      ).statusCode,
      400,
    );
    assert.equal(store.revocationCalls.length, 0);
    const receipt = {
      federation_version: 1,
      request_id: requestId,
      revocation_id: otherUuid,
      actor_id: actorUuid,
      consent_epoch: 2,
      state: 'cancelled_before_send',
      captured_count: 1,
      pending_count: 0,
      uncertain_count: 0,
      delivered_count: 0,
    };
    for (const delta of [
      { pending_count: 1 },
      { uncertain_count: 1 },
      { delivered_count: 1 },
      { request_id: otherUuid },
      { actor_id: ownerUuid },
      { private_token: 'PRIVATE' },
      { pending_count: -1 },
    ]) {
      store.revocationResult = { ...receipt, ...delta };
      const response = await app.inject({ url, headers });
      assert.equal(response.statusCode, 503);
      assert(!response.body.includes('PRIVATE'));
    }
  } finally {
    await app.close();
  }
});
async function harness(
  principal: AuthenticatedPrincipal = {
    subject: ownerUuid,
    accessToken: 'local-token',
    sessionId,
  },
) {
  const store = new Store();
  const app = Fastify({ logger: false });
  app.post('/unrelated-json', (request) => request.body);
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
    { canonicalOrigin: local, instanceId, origins, nowSeconds: () => now },
  );
  await app.ready();
  return { app, store };
}
function signed(
  body = raw(follow()),
  target = `${actor}/inbox`,
  created = now,
) {
  const request = {
    method: 'POST',
    targetUri: target,
    authority: new URL(target).host,
    rawBody: body,
    headers: [
      ['content-type', 'application/activity+json'],
      ['host', new URL(target).host],
    ] as const,
  };
  const fields = signFederationRequest(
    request,
    {
      keyId: `${sender}#main-key`,
      privateKey: pair.privateKey,
      created,
      expires: created + 300,
      nonce: 'fresh-request-nonce-0001',
    },
    created,
    { origins },
  );
  return {
    method: 'POST' as const,
    url: new URL(target).pathname,
    payload: body,
    headers: Object.fromEntries([...request.headers, ...fields]),
  };
}
const authHeaders = {
  host: '127.0.0.1:57001',
  authorization: 'Bearer local-token',
};

void test('actual Fastify inbox verifies original raw signed bytes and delivers typed epoch receipt', async (t) => {
  const { app, store } = await harness();
  t.after(() => app.close());
  const request = signed();
  const response = await app.inject(request);
  assert.equal(response.statusCode, 202, response.body);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(response.json(), ack(request.payload));
  assert.deepEqual(store.peerCalls, [sender]);
  assert.equal(store.receiveCalls.length, 1);
  const captured = store.receiveCalls[0];
  assert.ok(captured);
  assert.equal(captured.recipient, actorUuid);
  assert.deepEqual(captured.input.rawBody, request.payload);
  assert.equal(captured.input.keyEpoch, 2);
  assert.equal(captured.input.delivery.signature.actorId, sender);
  assert.equal(captured.input.delivery.keySha256, store.peerKey?.keySha256);
  assert.equal(
    captured.input.delivery.command.sha256,
    ack(request.payload).body_sha256,
  );
  assert.equal(
    captured.input.delivery.signature.nonce,
    'fresh-request-nonce-0001',
  );
});

void test('discovery renders only consented public actor and exact WebFinger qualification', async (t) => {
  const { app, store } = await harness();
  t.after(() => app.close());
  const card = await app.inject({
    url: `/federation/actors/${actorUuid}`,
    headers: { host: '127.0.0.1:57001' },
  });
  assert.equal(card.statusCode, 200, card.body);
  assert.match(
    String(card.headers['content-type']),
    /^application\/activity\+json/,
  );
  assert.equal(card.headers['cache-control'], 'no-store');
  const parsed = card.json<Record<string, unknown>>();
  assert.equal(parsed.id, actor);
  assert.equal(parsed.name, 'Chosen name');
  assert.equal(parsed['saker:instanceId'], instanceId);
  assert.ok(
    !card.body.includes(ownerUuid) &&
      !card.body.includes(sessionId) &&
      !card.body.includes('local-token'),
  );
  const finger = await app.inject({
    url: `/.well-known/webfinger?resource=${encodeURIComponent('acct:local_actor@127.0.0.1:57001')}`,
    headers: { host: '127.0.0.1:57001' },
  });
  assert.equal(finger.statusCode, 200, finger.body);
  assert.match(
    String(finger.headers['content-type']),
    /^application\/jrd\+json/,
  );
  assert.deepEqual(finger.json(), {
    subject: 'acct:local_actor@127.0.0.1:57001',
    links: [{ rel: 'self', type: 'application/activity+json', href: actor }],
  });
  store.enabled = false;
  for (const url of [
    `/federation/actors/${actorUuid}`,
    '/.well-known/webfinger?resource=acct:local_actor@127.0.0.1:57001',
  ]) {
    const disabled = await app.inject({
      url,
      headers: { host: '127.0.0.1:57001' },
    });
    assert.equal(disabled.statusCode, 404);
    assert.equal(disabled.headers['cache-control'], 'no-store');
  }
  const inbox = await app.inject(signed());
  assert.equal(inbox.statusCode, 403);
  assert.equal(store.receiveCalls.length, 1);
});

void test('unrecognized actor and unqualified/duplicate WebFinger resources never reveal a card', async (t) => {
  const { app } = await harness();
  t.after(() => app.close());
  for (const url of [
    `/federation/actors/${otherUuid}`,
    '/federation/actors/not-a-uuid',
    '/.well-known/webfinger?resource=acct:local_actor@evil.example',
    '/.well-known/webfinger?resource=local_actor',
    '/.well-known/webfinger?resource=acct:local_actor@127.0.0.1:57001&resource=acct:other@127.0.0.1:57001',
    '/.well-known/webfinger?resource=acct:local_actor@127.0.0.1:57001&private=1',
  ]) {
    const response = await app.inject({
      url,
      headers: { host: '127.0.0.1:57001' },
    });
    assert.ok([400, 404].includes(response.statusCode), response.body);
  }
});

void test('rejects modified bytes, missing signatures, wrong content type and expiry before receive', async (t) => {
  const { app, store } = await harness();
  t.after(() => app.close());
  const original = signed();
  for (const request of [
    {
      ...original,
      payload: Buffer.concat([original.payload, Buffer.from('\n')]),
    },
    {
      ...original,
      headers: {
        host: '127.0.0.1:57001',
        'content-type': 'application/activity+json',
      },
    },
    {
      ...original,
      headers: { ...original.headers, 'content-type': 'application/json' },
    },
    {
      ...original,
      headers: {
        ...original.headers,
        'content-type': 'application/activity+json; charset=utf-8',
      },
    },
    signed(raw(follow()), `${actor}/inbox`, now - 361),
  ]) {
    const response = await app.inject(request);
    assert.equal(response.statusCode, 401, response.body);
  }
  assert.equal(store.receiveCalls.length, 0);
});

void test('different recipient, target query, method and host cannot reuse an inbox signature', async (t) => {
  const { app, store } = await harness();
  t.after(() => app.close());
  const original = signed();
  for (const request of [
    { ...original, url: `/federation/actors/${otherUuid}/inbox` },
    { ...original, url: original.url + '?x=1' },
    { ...original, headers: { ...original.headers, host: 'evil.example' } },
    { ...original, method: 'PUT' as const },
    signed(raw(follow(sender, `${local}/federation/actors/${otherUuid}`))),
  ]) {
    const response = await app.inject(request);
    assert.ok([400, 401, 404].includes(response.statusCode), response.body);
  }
  assert.equal(store.receiveCalls.length, 0);
});

void test('bounded actor hint makes no fetch and rejects malformed/duplicate/private relationship data', async (t) => {
  const { app, store } = await harness();
  t.after(() => app.close());
  const bodies = [
    Buffer.from('invalid JSON'),
    raw({ ...follow(), actor: 'http://169.254.169.254/metadata' }),
    raw({ ...follow(), actor: 'x'.repeat(2049) }),
    raw({ ...follow(), actor: sender.replace(remoteUuid, 'alice') }),
    Buffer.from(
      JSON.stringify(follow()).replace(
        '"actor":',
        `"actor":"${actor}","actor":`,
      ),
    ),
    raw({ ...follow(), private_account_id: 'PRIVATE' }),
    Buffer.concat([Buffer.from([239, 187, 191]), raw(follow())]),
    Buffer.from([255]),
  ];
  for (const body of bodies) {
    const response = await app.inject(signed(body));
    assert.ok([400, 401].includes(response.statusCode), response.body);
  }
  assert.equal(store.receiveCalls.length, 0);
  assert.ok(store.peerCalls.every((value) => value === sender));
});

void test('unknown peer, owner mismatch, DER fingerprint and invalid epochs fail before database receive', async (t) => {
  const { app, store } = await harness();
  t.after(() => app.close());
  const valid = store.peerKey;
  assert.ok(valid);
  for (const peerKey of [
    undefined,
    { ...valid, keyOwner: actor },
    { ...valid, actorId: actor },
    { ...valid, keySha256: 'a'.repeat(64) },
    { ...valid, keyEpoch: 0 },
    { ...valid, keyEpoch: 1.5 },
    { ...valid, publicKey: generateKeyPairSync('ed25519').publicKey },
  ]) {
    store.peerKey = peerKey;
    assert.equal((await app.inject(signed())).statusCode, 401);
  }
  assert.equal(store.receiveCalls.length, 0);
});

void test('enforces scoped 256KiB inbox raw parser without changing unrelated JSON parsers', async (t) => {
  const { app, store } = await harness();
  t.after(() => app.close());
  // Publications may reach 256 KiB on the inbox; anything larger never parses.
  const response = await app.inject({
    method: 'POST',
    url: `/federation/actors/${actorUuid}/inbox`,
    payload: Buffer.alloc(262_145, 32),
    headers: {
      host: new URL(local).host,
      'content-type': 'application/activity+json',
    },
  });
  assert.equal(response.statusCode, 413, response.body);
  assert.equal(store.peerCalls.length, 0);
  assert.equal(store.receiveCalls.length, 0);
  // A within-bound body still fails closed before any peer lookup.
  const blank = await app.inject(signed(Buffer.alloc(16_385, 32)));
  assert.equal(blank.statusCode, 400, blank.body);
  assert.equal(store.peerCalls.length, 0);
  // Owner command routes keep the 16 KiB relationship cap.
  const owner = await app.inject({
    method: 'POST',
    url: '/api/v1/federation/relationships',
    payload: Buffer.alloc(16_385, 32),
    headers: { ...authHeaders, 'content-type': 'application/activity+json' },
  });
  assert.equal(owner.statusCode, 413, owner.body);
  const outside = await app.inject({
    method: 'POST',
    url: '/unrelated-json',
    payload: { preserved: true },
  });
  assert.deepEqual(outside.json(), { preserved: true });
});

void test('authenticated consent uses verified owner/live session and exact CAS operation', async (t) => {
  const { app, store } = await harness();
  t.after(() => app.close());
  const current = await app.inject({
    url: '/api/v1/federation/consent',
    headers: authHeaders,
  });
  assert.equal(current.statusCode, 200, current.body);
  const body = {
    request_id: requestId,
    expected_epoch: 1,
    enabled: false,
    card_revision: 1,
  };
  const result = await app.inject({
    method: 'POST',
    url: '/api/v1/federation/consent',
    payload: raw(body),
    headers: { ...authHeaders, 'content-type': 'application/json' },
  });
  assert.equal(result.statusCode, 200, result.body);
  assert.deepEqual(store.consentCalls[0], {
    principal: { subject: ownerUuid, accessToken: 'local-token', sessionId },
    input: { requestId, expectedEpoch: 1, enabled: false, cardRevision: 1 },
  });
  assert.equal(result.headers['cache-control'], 'no-store');
});

void test('authenticated relationship command sends exact bytes through verified owner/session', async (t) => {
  const { app, store } = await harness();
  t.after(() => app.close());
  const body = raw(follow(actor, sender));
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/federation/relationships',
    payload: body,
    headers: { ...authHeaders, 'content-type': 'application/activity+json' },
  });
  assert.equal(response.statusCode, 202, response.body);
  assert.deepEqual(store.sendCalls[0], {
    principal: { subject: ownerUuid, accessToken: 'local-token', sessionId },
    body,
  });
});

void test('missing or expired auth, absent live session and invalid owner never invoke owner mutations', async (t) => {
  for (const principal of [
    { subject: ownerUuid, accessToken: 'local-token' },
    { subject: 'not-a-uuid', accessToken: 'local-token', sessionId },
  ]) {
    const { app, store } = await harness(principal);
    t.after(() => app.close());
    const response = await app.inject({
      url: '/api/v1/federation/consent',
      headers: authHeaders,
    });
    assert.equal(response.statusCode, 401);
    assert.equal(store.consentCalls.length, 0);
  }
  const { app, store } = await harness();
  t.after(() => app.close());
  for (const authorization of [
    undefined,
    'Bearer expired',
    'Bearer two tokens',
  ]) {
    const headers =
      authorization === undefined
        ? { host: '127.0.0.1:57001' }
        : { host: '127.0.0.1:57001', authorization };
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/federation/relationships',
      payload: raw(follow(actor, sender)),
      headers: { ...headers, 'content-type': 'application/activity+json' },
    });
    assert.equal(response.statusCode, 401, response.body);
  }
  assert.equal(store.sendCalls.length, 0);
});

void test('consent rejects body ownership, stale shape, invalid CAS and duplicate JSON properties', async (t) => {
  const { app, store } = await harness();
  t.after(() => app.close());
  const good = {
    request_id: requestId,
    expected_epoch: 1,
    enabled: true,
    card_revision: 1,
  };
  for (const body of [
    raw({ ...good, owner_id: ownerUuid }),
    raw({ ...good, expected_epoch: -1 }),
    raw({ ...good, card_revision: 0 }),
    raw({ ...good, request_id: actorUuid }),
    Buffer.from(
      JSON.stringify(good).replace(
        '"enabled":true',
        '"enabled":false,"enabled":true',
      ),
    ),
  ]) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/federation/consent',
      payload: body,
      headers: { ...authHeaders, 'content-type': 'application/json' },
    });
    assert.equal(response.statusCode, 400, response.body);
  }
  assert.equal(store.consentCalls.length, 0);
});

void test('no secret database/crypto errors or unknown response properties reach HTTP clients', async (t) => {
  const { app, store } = await harness();
  t.after(() => app.close());
  store.error = new Error('PRIVATE secret database SQL payload key');
  const response = await app.inject(signed());
  assert.equal(response.statusCode, 503);
  assert.ok(!response.body.includes('PRIVATE'));
  store.error = new ApiError(409, 'PRIVATE', 'permanent_request', 'PRIVATE');
  const forbidden = await app.inject({
    url: '/api/v1/federation/consent',
    headers: authHeaders,
  });
  assert.equal(forbidden.statusCode, 409);
  assert.ok(!forbidden.body.includes('PRIVATE'));
  store.error = undefined;
  store.result = { ...ack(raw(follow())), service_role_key: 'PRIVATE' };
  const extra = await app.inject(signed());
  assert.ok(extra.statusCode >= 400);
  assert.ok(!extra.body.includes('PRIVATE'));
});

void test('ordinary route composition requires exact paired synthetic origins, never public activation', () => {
  const app = Fastify({ logger: false });
  assert.throws(() =>
    registerFederationRoutes(
      app,
      new Store(),
      {
        async verifyBearerToken() {
          await Promise.resolve();
          throw authenticationRequired();
        },
      },
      {
        canonicalOrigin: 'https://public.example',
        instanceId,
        origins: ['https://public.example', remote],
      },
    ),
  );
});

void test('duplicate raw signature fields are rejected and forwarded headers cannot change trusted target', async (t) => {
  const { app, store } = await harness();
  t.after(() => app.close());
  const original = signed();
  const input = original.headers['signature-input'];
  assert.ok(input);
  const duplicate = await app.inject({
    ...original,
    headers: { ...original.headers, 'signature-input': [input, input] },
  });
  assert.equal(duplicate.statusCode, 401, duplicate.body);
  assert.equal(store.receiveCalls.length, 0);
  const forwarded = await app.inject({
    ...original,
    headers: {
      ...original.headers,
      'x-forwarded-host': 'evil.example',
      'x-forwarded-proto': 'https',
      forwarded: 'host=evil.example;proto=https',
    },
  });
  assert.equal(forwarded.statusCode, 202, forwarded.body);
  assert.equal(
    store.receiveCalls[0]?.input.delivery.signature.targetUri,
    `${actor}/inbox`,
  );
});

void test('durable store can reject verified commands without exposing ownership or epoch errors', async (t) => {
  const { app, store } = await harness();
  t.after(() => app.close());
  store.receiveError = store.sendError = new ApiError(
    403,
    'PRIVATE owner/key/consent details',
    'permanent_request',
    'PRIVATE',
  );
  const outgoing = await app.inject({
    method: 'POST',
    url: '/api/v1/federation/relationships',
    headers: { ...authHeaders, 'content-type': 'application/activity+json' },
    payload: raw(follow(actor, sender)),
  });
  assert.equal(outgoing.statusCode, 403);
  assert.ok(!outgoing.body.includes('PRIVATE'));
  const incoming = await app.inject(signed());
  assert.equal(incoming.statusCode, 403);
  assert.equal(store.receiveCalls.length, 1);
  assert.equal(store.sendCalls.length, 1);
  assert.ok(!incoming.body.includes('PRIVATE'));
});

void test('withdrawn public discovery does not block signed Undo before transactional policy', async (t) => {
  const { app, store } = await harness();
  t.after(() => app.close());
  store.enabled = false;
  const undo = {
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: `${remote}/federation/activities/88888888-2222-4333-8444-555555555555`,
    type: 'Undo',
    actor: sender,
    object: follow(),
    to: [actor],
  };
  const withdrawn = await app.inject({
    url: `/federation/actors/${actorUuid}`,
    headers: { host: '127.0.0.1:57001' },
  });
  assert.equal(withdrawn.statusCode, 404);
  const discoveries = store.discoveryCalls.length;
  const response = await app.inject(signed(raw(undo)));
  assert.equal(response.statusCode, 202, response.body);
  assert.equal(
    store.receiveCalls[0]?.input.delivery.command.activity.type,
    'Undo',
  );
  assert.equal(store.discoveryCalls.length, discoveries);
  const denied = await app.inject(signed());
  assert.equal(denied.statusCode, 403, denied.body);
  assert.equal(
    store.receiveCalls[1]?.input.delivery.command.activity.type,
    'Follow',
  );
  assert.equal(store.discoveryCalls.length, discoveries);
});

void test('cancel answers finally: applied with its receipt, or fenced', async () => {
  const { app, store } = await harness();
  const body = {
    request_id: requestId,
    expected_epoch: 1,
    enabled: true,
    card_revision: 3,
  };
  const headers = {
    host: new URL(local).host,
    authorization: 'Bearer local-token',
    'content-type': 'application/json',
  };
  const base = {
    federation_command_cancellation_version: 1,
    kind: 'enable',
    request_id: requestId,
    state: 'cancelled',
    receipt: null,
  };
  let response: unknown = base;
  const received: Buffer[] = [];
  Object.assign(store, {
    async cancelCommand(
      principal: AuthenticatedPrincipal,
      kind: string,
      id: string,
      raw: Buffer,
    ) {
      await Promise.resolve();
      assert.equal(principal.subject, ownerUuid);
      assert.equal(kind, 'enable');
      assert.equal(id, requestId);
      received.push(Buffer.from(raw));
      return response;
    },
  });
  const request = {
    method: 'POST' as const,
    url: `/api/v1/federation/commands/enable/${requestId}/cancel`,
    headers,
    payload: body,
  };
  try {
    const fenced = await app.inject(request);
    assert.equal(fenced.statusCode, 200, fenced.body);
    assert.deepEqual(fenced.json(), base);
    assert.deepEqual(JSON.parse(received[0]?.toString() ?? ''), body);
    // Anything short of the two final answers is unavailable, never a guess.
    for (const delta of [
      { state: 'unresolved' },
      { state: 'applied' },
      { request_id: otherUuid },
      { kind: 'disable' },
      { federation_command_cancellation_version: 2 },
      { receipt: {} },
      { private: 'PRIVATE' },
    ]) {
      response = { ...base, ...delta };
      const reply = await app.inject(request);
      assert.equal(reply.statusCode, 503);
      assert(!reply.body.includes('PRIVATE'));
    }
    // An erase is finished by retrying its recorded id, so it cannot be cancelled.
    const erase = await app.inject({
      ...request,
      url: `/api/v1/federation/commands/erase/${requestId}/cancel`,
      payload: { request_id: requestId },
    });
    assert.equal(erase.statusCode, 400);
    // A missing store method refuses rather than pretending to cancel.
    Object.assign(store, { cancelCommand: undefined });
    assert.equal((await app.inject(request)).statusCode, 503);
    // Owner authentication is required.
    const anonymous = await app.inject({
      ...request,
      headers: {
        host: headers.host,
        'content-type': headers['content-type'],
      },
    });
    assert.equal(anonymous.statusCode, 401);
  } finally {
    await app.close();
  }
});
