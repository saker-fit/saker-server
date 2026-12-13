import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import {
  FederationDeliveryWorker,
  type FederationDeliveryJob,
  type FederationDeliveryOutcome,
  type FederationPeerReceipt,
  type FederationWorkerSignedRequest,
} from '../src/federation-delivery-worker.js';
import { buildFederationLike } from '../src/federation-content-activities.js';
import { buildFederationPublicationActivity } from '../src/federation-publication-activities.js';
import { verifyFederationDelivery } from '../src/federation-inbound.js';
import { parseWorkoutPublicationReview } from '../src/publication-review.js';

const origin = 'http://127.0.0.1:57001',
  remote = 'http://127.0.0.1:57002';
const origins = [origin, remote] as const;
const workerId = '11111111-2222-4333-8444-555555555555';
const jobId = '22222222-2222-4333-8444-555555555555';
const leaseId = '33333333-2222-4333-8444-555555555555';
const permitId = '44444444-2222-4333-8444-555555555555';
const actorUuid = '55555555-2222-4333-8444-555555555555';
const recipientUuid = '66666666-2222-4333-8444-555555555555';
const postId = '77777777-2222-4333-8444-555555555555';
const requestId = '01a1871a-2500-7000-8000-000000000401';
const actorUri = `${origin}/federation/actors/${actorUuid}`;
const recipientActor = `${remote}/federation/actors/${recipientUuid}`;
const pair = generateKeyPairSync('ed25519');
const keySha256 = createHash('sha256')
  .update(pair.publicKey.export({ type: 'spki', format: 'der' }))
  .digest('hex');
const now = 1_800_000_000;
const sha = (value: Buffer) => createHash('sha256').update(value).digest('hex');

function publication(): Buffer {
  // A routine larger than the 16 KiB relationship cap proves the content bound.
  const review = parseWorkoutPublicationReview(
    Buffer.from(
      JSON.stringify({
        publication_version: 1,
        caption: 'Shared routine',
        audience: 'public',
        projection: {
          schema_version: 1,
          kind: 'routine_template',
          template_version: 1,
          title: 'Long routine',
          instructions: 'x'.repeat(4000),
          exercises: Array.from({ length: 20 }, () => ({
            definition: {
              kind: 'catalog',
              namespace: 'https://catalog.example.test/catalog/exercises',
              key: 'barbell-back-squat@1',
            },
            instructions: 'y'.repeat(900),
          })),
        },
        media: [],
      }),
    ),
  ).review;
  return Buffer.from(
    JSON.stringify(
      buildFederationPublicationActivity({
        actor: actorUri,
        canonicalOrigin: origin,
        instanceId: '88888888-2222-4333-8444-555555555555',
        postId,
        requestId,
        review,
        audience: 'public',
        revision: 1,
        published: '2026-10-29T09:30:00Z',
      }),
      null,
      2,
    ),
  );
}
function like(): Buffer {
  return Buffer.from(
    JSON.stringify(
      buildFederationLike({
        actor: actorUri,
        canonicalOrigin: origin,
        requestId,
        recipientActor,
        objectUri: `${remote}/federation/objects/${postId}`,
      }),
      null,
      2,
    ),
  );
}
function run(
  body: Buffer,
  effect: string,
  keyId = `${actorUri}#main-key`,
  receiptOverride: Record<string, unknown> = {},
) {
  const finishes: {
    outcome: FederationDeliveryOutcome;
    receipt: FederationPeerReceipt | null;
  }[] = [];
  const sent: FederationWorkerSignedRequest[] = [];
  const bodySha256 = sha(body);
  const activityId = `${origin}/federation/activities/${requestId}`;
  const job: FederationDeliveryJob = {
    workerId,
    jobId,
    leaseId,
    leaseExpiresAt: now + 120,
    actorUri,
    recipientActor,
    inbox: `${recipientActor}/inbox`,
    activityId,
    body,
    bodySha256,
    keyId,
    keyEpoch: 3,
    keySha256,
    peerKeyEpoch: 1,
  };
  const worker = new FederationDeliveryWorker({
    workerId,
    origins,
    nowSeconds: () => now,
    nonce: () => 'content-dispatch-nonce-0001',
    cancellationPollMilliseconds: 1,
    resolveKey: () =>
      Promise.resolve({
        actorUri,
        keyOwner: actorUri,
        keyId,
        keyEpoch: 3,
        privateKey: pair.privateKey,
      }),
    prepareTransport: () =>
      Promise.resolve({
        reattest: () => Promise.resolve(),
        send: (request) => {
          sent.push(request);
          return Promise.resolve({
            status: 202,
            headers: [['content-type', 'application/json']],
            body: Buffer.from(
              JSON.stringify({
                federation_version: 1,
                actor_id: recipientUuid,
                activity_id: activityId,
                body_sha256: bodySha256,
                kind: 'content',
                effect,
                ...receiptOverride,
              }),
            ),
          });
        },
        close: () => Promise.resolve(),
      }),
    store: {
      claim: () => Promise.resolve([job]),
      permit: () =>
        Promise.resolve({
          cancelRequested: false,
          terminalOutcome: null,
          workerId,
          jobId,
          leaseId,
          permitId,
          bodySha256,
          issuedAt: now,
          expiresAt: now + 60,
          keyEpoch: 3,
          peerKeyEpoch: 1,
        }),
      resolvePermit: () => Promise.resolve(undefined),
      cancellations: () => Promise.resolve([]),
      finish: (_w, _j, _l, _p, outcome, receipt) => {
        finishes.push({ outcome, receipt });
        return Promise.resolve();
      },
    },
  });
  return { worker, finishes, sent };
}

void test('worker delivers a >16 KiB publication and records the exact content receipt', async () => {
  const body = publication();
  assert.ok(body.byteLength > 16_384);
  const { worker, finishes, sent } = run(body, 'created');
  await worker.runBatch();
  await worker.stop();
  assert.equal(finishes.length, 1);
  assert.equal(finishes[0]?.outcome, 'delivered');
  assert.deepEqual(finishes[0].receipt, {
    federation_version: 1,
    actor_id: recipientUuid,
    activity_id: `${origin}/federation/activities/${requestId}`,
    body_sha256: sha(body),
    kind: 'content',
    effect: 'created',
  });
  // Exact frozen bytes go on the wire and verify at the recipient inbox.
  const request = sent[0];
  assert.ok(request);
  assert.deepEqual(request.body, body);
  const verified = verifyFederationDelivery(
    {
      method: 'POST',
      targetUri: request.target,
      authority: new URL(request.target).host,
      headers: Object.entries(request.headers),
      rawBody: request.body,
    },
    {
      expectedActorId: actorUri,
      actorId: actorUri,
      keyOwner: actorUri,
      keyId: `${actorUri}#main-key`,
      publicKey: pair.publicKey,
    },
    recipientActor,
    now,
    { origins },
  );
  assert.equal(verified.parsed.kind, 'publication');
});

void test('worker accepts interaction receipts and rotated #main-key epochs', async () => {
  const { worker, finishes } = run(like(), 'liked');
  await worker.runBatch();
  await worker.stop();
  assert.equal(finishes[0]?.outcome, 'delivered');
  assert.equal((finishes[0].receipt as { effect: string }).effect, 'liked');
  const rotated = run(like(), 'none', `${actorUri}#key-4`);
  await rotated.worker.runBatch();
  await rotated.worker.stop();
  assert.equal(rotated.finishes[0]?.outcome, 'delivered');
});

void test('worker never records untruthful or mismatched content receipts as delivered', async () => {
  for (const [effect, override] of [
    ['deleted', {}],
    ['erased', {}],
    ['liked', { actor_id: actorUuid }],
    ['liked', { body_sha256: 'a'.repeat(64) }],
    ['liked', { kind: 'relationship' }],
    ['liked', { private: 'PRIVATE' }],
  ] as const) {
    const { worker, finishes } = run(like(), effect, undefined, override);
    await worker.runBatch();
    await worker.stop();
    assert.equal(finishes[0]?.outcome, 'uncertain_prior_delivery');
    assert.equal(finishes[0].receipt, null);
  }
  const foreignKey = run(like(), 'liked', `${actorUri}#other`);
  await foreignKey.worker.runBatch();
  await foreignKey.worker.stop();
  assert.equal(foreignKey.finishes[0]?.outcome, 'failed_before_send');
});
