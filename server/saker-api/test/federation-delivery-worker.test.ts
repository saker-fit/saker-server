import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import {
  FederationDeliveryWorker,
  type FederationDeliveryWorkerOptions,
  type FederationDeliveryJob,
  type FederationDispatchPermit,
  type FederationDispatchCancellation,
  type FederationDeliveryOutcome,
  type FederationPeerReceipt,
  type FederationWorkerSignedRequest,
  type PreparedFederationTransport,
} from '../src/federation-delivery-worker.js';
import { verifyFederationRelationshipDelivery } from '../src/federation-inbound.js';
const origin = 'http://127.0.0.1:57001',
  remote = 'http://127.0.0.1:57002';
const origins = [origin, remote] as const;
const workerId = '11111111-2222-4333-8444-555555555555';
const jobId = '22222222-2222-4333-8444-555555555555';
const leaseId = '33333333-2222-4333-8444-555555555555';
const permitId = '44444444-2222-4333-8444-555555555555';
const actorUuid = '55555555-2222-4333-8444-555555555555';
const recipientUuid = '66666666-2222-4333-8444-555555555555';
const activityId = `${origin}/federation/activities/77777777-2222-4333-8444-555555555555`;
const actorUri = `${origin}/federation/actors/${actorUuid}`;
const recipientActor = `${remote}/federation/actors/${recipientUuid}`;
const pair = generateKeyPairSync('ed25519');
const keySha256 = createHash('sha256')
  .update(pair.publicKey.export({ type: 'spki', format: 'der' }))
  .digest('hex');
const now = 1_800_000_000;
const body = Buffer.from(
  JSON.stringify({
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: activityId,
    type: 'Follow',
    actor: actorUri,
    object: recipientActor,
    to: [recipientActor],
  }),
);
const bodySha256 = createHash('sha256').update(body).digest('hex');
const abort = (signal: AbortSignal): Promise<void> =>
  signal.aborted
    ? Promise.resolve()
    : new Promise((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      );
function fixture() {
  const events: string[] = [],
    sent: FederationWorkerSignedRequest[] = [];
  let job: FederationDeliveryJob = {
    workerId,
    jobId,
    leaseId,
    leaseExpiresAt: now + 120,
    actorUri,
    recipientActor,
    inbox: recipientActor + '/inbox',
    activityId,
    body: Buffer.from(body),
    bodySha256,
    keyId: actorUri + '#main-key',
    keyEpoch: 2,
    keySha256,
    peerKeyEpoch: 3,
  };
  let cancellations: readonly FederationDispatchCancellation[] = [];
  let clock = now,
    nonce = 0;
  const finishes: {
    worker: string;
    job: string;
    lease: string;
    permit: string | null;
    outcome: FederationDeliveryOutcome;
    receipt: FederationPeerReceipt | null;
  }[] = [];
  const ack: FederationPeerReceipt = {
    federation_version: 1,
    actor_id: recipientUuid,
    activity_id: activityId,
    body_sha256: bodySha256,
    follow_id: activityId,
    state: 'pending',
    revision: 1,
    effect: 'request',
  };
  const permission = (): FederationDispatchPermit => ({
    cancelRequested: false,
    terminalOutcome: null,
    workerId,
    jobId: job.jobId,
    leaseId: job.leaseId,
    permitId,
    bodySha256,
    issuedAt: clock,
    expiresAt: clock + 60,
    keyEpoch: 2,
    peerKeyEpoch: 3,
  });
  const prepared: PreparedFederationTransport = {
    reattest: () => {
      events.push('reattest');
      return Promise.resolve(undefined);
    },
    send: (request) => {
      events.push('send');
      sent.push(request);
      return Promise.resolve({
        status: 202,
        headers: [['content-type', 'application/json']],
        body: Buffer.from(JSON.stringify(ack)),
      });
    },
    close: () => {
      events.push('close');
      return Promise.resolve(undefined);
    },
  };
  const options: FederationDeliveryWorkerOptions = {
    workerId,
    origins,
    nowSeconds: () => clock,
    nonce: () => `fresh-dispatch-nonce-${String(++nonce).padStart(4, '0')}`,
    cancellationPollMilliseconds: 1,
    resolveKey: (metadata) => {
      events.push('key');
      assert.ok(!Object.hasOwn(metadata, 'body'));
      return Promise.resolve({
        actorUri,
        keyOwner: actorUri,
        keyId: job.keyId,
        keyEpoch: job.keyEpoch,
        privateKey: pair.privateKey,
      });
    },
    prepareTransport: () => {
      events.push('prepare');
      return Promise.resolve(prepared);
    },
    store: {
      claim: (worker, limit) => {
        events.push('claim');
        assert.equal(worker, workerId);
        assert.equal(limit, 4);
        return Promise.resolve([job]);
      },
      permit: (worker, id, lease) => {
        events.push('permit');
        assert.deepEqual(
          [worker, id, lease],
          [workerId, job.jobId, job.leaseId],
        );
        return Promise.resolve(permission());
      },
      resolvePermit: () => {
        events.push('resolvePermit');
        return Promise.resolve(permission());
      },
      cancellations: () => {
        events.push('poll');
        return Promise.resolve(cancellations);
      },
      finish: (worker, id, lease, permit, outcome, receipt) => {
        events.push('finish');
        finishes.push({ worker, job: id, lease, permit, outcome, receipt });
        return Promise.resolve(undefined);
      },
    },
  };
  return {
    options,
    prepared,
    events,
    sent,
    finishes,
    ack,
    permission,
    get job() {
      return job;
    },
    setJob(value: FederationDeliveryJob) {
      job = value;
    },
    tick() {
      clock++;
    },
    cancel() {
      cancellations = [
        {
          workerId,
          jobId: job.jobId,
          leaseId: job.leaseId,
          permitId: null,
          revocationId: '88888888-2222-4333-8444-555555555555',
        },
      ];
    },
  };
}

function finished(f: ReturnType<typeof fixture>, index = 0) {
  const value = f.finishes[index];
  assert.ok(value);
  return value;
}

void test('claims max four, prepares and reattests before permit, signs exact frozen bytes and validates exact ACK', async () => {
  const f = fixture(),
    worker = new FederationDeliveryWorker(f.options);
  await worker.runBatch();
  await worker.stop();
  assert.equal(f.events[0], 'poll');
  assert.deepEqual(
    f.events.filter((event) => event !== 'poll'),
    [
      'claim',
      'key',
      'prepare',
      'reattest',
      'permit',
      'send',
      'close',
      'finish',
    ],
  );
  assert.deepEqual(f.finishes[0], {
    worker: workerId,
    job: jobId,
    lease: leaseId,
    permit: permitId,
    outcome: 'delivered',
    receipt: f.ack,
  });
  const request = f.sent[0];
  assert.ok(request);
  assert.deepEqual(request.body, body);
  const verified = verifyFederationRelationshipDelivery(
    {
      method: request.method,
      targetUri: request.target,
      authority: new URL(request.target).host,
      headers: Object.entries(request.headers),
      rawBody: request.body,
    },
    {
      expectedActorId: actorUri,
      actorId: actorUri,
      keyOwner: actorUri,
      keyId: actorUri + '#main-key',
      publicKey: pair.publicKey,
    },
    recipientActor,
    now,
    { origins },
  );
  assert.equal(verified.command.sha256, bodySha256);
});

void test('tampered frozen jobs and wrong actor/recipient/inbox/key fail before preparation or permit', async () => {
  for (const change of [
    { body: Buffer.from('changed') },
    { bodySha256: 'a'.repeat(64) },
    { actorUri: recipientActor },
    { recipientActor: actorUri },
    { inbox: recipientActor + '/other' },
    { activityId: activityId + '/alias' },
    { keySha256: 'b'.repeat(64) },
    { leaseExpiresAt: now - 1 },
  ]) {
    const f = fixture();
    f.setJob({ ...f.job, ...change });
    const worker = new FederationDeliveryWorker(f.options);
    await worker.runBatch();
    await worker.stop();
    assert.equal(f.sent.length, 0);
    assert.ok(!f.events.includes('permit'));
    assert.equal(finished(f, 0).outcome, 'failed_before_send');
  }
});

void test('cancellation while preparation is held joins preparation and closes without permit/send', async () => {
  const f = fixture(),
    started = Promise.withResolvers<AbortSignal>(),
    release = Promise.withResolvers<PreparedFederationTransport>();
  const options = {
    ...f.options,
    prepareTransport: (_target: string, signal: AbortSignal) => {
      started.resolve(signal);
      return release.promise;
    },
  };
  const worker = new FederationDeliveryWorker(options),
    running = worker.runBatch();
  const signal = await started.promise;
  f.cancel();
  await abort(signal);
  assert.equal(f.finishes.length, 0);
  release.resolve(f.prepared);
  await running;
  await worker.stop();
  assert.ok(!f.events.includes('permit'));
  assert.equal(f.sent.length, 0);
  assert.equal(finished(f, 0).outcome, 'cancelled_before_send');
  assert.ok(f.events.includes('close'));
});

void test('cancelled lease generation stays cancelled when held permit commits and replies late', async () => {
  const f = fixture(),
    started = Promise.withResolvers<AbortSignal>(),
    release = Promise.withResolvers<FederationDispatchPermit>();
  f.options.store.permit = (_w, _j, _l, signal) => {
    started.resolve(signal);
    return release.promise;
  };
  const worker = new FederationDeliveryWorker(f.options),
    running = worker.runBatch();
  const signal = await started.promise;
  f.cancel();
  await abort(signal);
  release.resolve(f.permission());
  await running;
  await worker.stop();
  assert.equal(f.sent.length, 0);
  assert.equal(finished(f, 0).permit, permitId);
  assert.equal(finished(f, 0).outcome, 'cancelled_before_send');
});

void test('stop joins delayed permit and every task, and prevents any later batch or send', async () => {
  const f = fixture(),
    started = Promise.withResolvers<AbortSignal>(),
    release = Promise.withResolvers<FederationDispatchPermit>();
  f.options.store.permit = (_w, _j, _l, signal) => {
    started.resolve(signal);
    return release.promise;
  };
  const worker = new FederationDeliveryWorker(f.options),
    running = worker.runBatch();
  const signal = await started.promise;
  let stopped = false;
  const stopping = worker.stop().then(() => {
    stopped = true;
  });
  await abort(signal);
  assert.equal(stopped, false);
  assert.equal(f.finishes.length, 0);
  release.resolve(f.permission());
  await stopping;
  await running;
  assert.equal(stopped, true);
  assert.equal(finished(f, 0).outcome, 'cancelled_before_send');
  assert.equal(f.sent.length, 0);
  await assert.rejects(worker.runBatch());
});

void test('cancellation after transport invocation is uncertain and finish waits for joined close', async () => {
  const f = fixture(),
    sending = Promise.withResolvers<AbortSignal>(),
    closeStarted = Promise.withResolvers<undefined>(),
    closeRelease = Promise.withResolvers<undefined>();
  f.prepared.send = async (_request, signal) => {
    sending.resolve(signal);
    await abort(signal);
    throw new Error('lost ack');
  };
  f.prepared.close = () => {
    closeStarted.resolve(undefined);
    return closeRelease.promise;
  };
  const worker = new FederationDeliveryWorker(f.options),
    running = worker.runBatch();
  const signal = await sending.promise;
  f.cancel();
  await abort(signal);
  await closeStarted.promise;
  assert.equal(f.finishes.length, 0);
  closeRelease.resolve(undefined);
  await running;
  await worker.stop();
  assert.equal(finished(f, 0).outcome, 'uncertain_prior_delivery');
  assert.equal(finished(f, 0).permit, permitId);
});

void test('lost permit response resolves exact committed permit before recording a joined no-send outcome', async () => {
  const f = fixture();
  f.options.store.permit = () => Promise.reject(new Error('response lost'));
  const worker = new FederationDeliveryWorker(f.options);
  await worker.runBatch();
  await worker.stop();
  assert.ok(f.events.includes('resolvePermit'));
  assert.equal(f.sent.length, 0);
  assert.equal(finished(f, 0).permit, permitId);
  assert.equal(finished(f, 0).outcome, 'failed_before_send');
});

void test('unresolvable permit or unjoined resource close leaves durable work pending for supervisor', async () => {
  for (const brokenClose of [false, true]) {
    const f = fixture();
    if (brokenClose)
      f.prepared.close = () => Promise.reject(new Error('close not joined'));
    else {
      f.options.store.permit = () => Promise.reject(new Error('lost permit'));
      f.options.store.resolvePermit = () =>
        Promise.reject(new Error('database unavailable'));
    }
    const worker = new FederationDeliveryWorker(f.options);
    await assert.rejects(worker.runBatch());
    await worker.stop();
    assert.equal(f.finishes.length, 0);
  }
});

void test('changed ACK actor/activity/body and malformed/private receipt are uncertain after send, never cancelled', async () => {
  for (const receipt of [
    { ...fixture().ack, actor_id: actorUuid },
    { ...fixture().ack, activity_id: activityId + '/other' },
    { ...fixture().ack, body_sha256: 'c'.repeat(64) },
    { ...fixture().ack, private: 'PRIVATE' },
    { ...fixture().ack, state: 'fabricated' },
  ]) {
    const f = fixture();
    f.prepared.send = () =>
      Promise.resolve({
        status: 202,
        headers: [['content-type', 'application/json']],
        body: Buffer.from(JSON.stringify(receipt)),
      });
    const worker = new FederationDeliveryWorker(f.options);
    await worker.runBatch();
    await worker.stop();
    assert.equal(finished(f, 0).outcome, 'uncertain_prior_delivery');
    assert.equal(finished(f, 0).receipt, null);
  }
});

void test('explicit durable retry preserves activity bytes and uses a fresh nonce/signature after lost ACK', async () => {
  const f = fixture(),
    send = f.prepared.send.bind(f.prepared);
  f.prepared.send = (request) => {
    f.sent.push(request);
    return Promise.reject(new Error('lost ACK after send'));
  };
  const worker = new FederationDeliveryWorker(f.options);
  await worker.runBatch();
  assert.equal(finished(f, 0).outcome, 'uncertain_prior_delivery');
  // The fake durable store explicitly issues a NEW lease. The worker does not retry itself.
  f.setJob({ ...f.job, leaseId: '99999999-2222-4333-8444-555555555555' });
  f.tick();
  f.prepared.send = send;
  await worker.runBatch();
  await worker.stop();
  assert.equal(finished(f, 1).outcome, 'delivered');
  assert.equal(f.sent.length, 2);
  assert.deepEqual(f.sent[0]?.body, f.sent[1]?.body);
  assert.notEqual(
    f.sent[0]?.headers['signature-input'],
    f.sent[1]?.headers['signature-input'],
  );
  assert.notEqual(f.sent[0]?.headers.signature, f.sent[1]?.headers.signature);
});

void test('claim limit is enforced and concurrent runBatch calls share one supervised generation', async () => {
  const f = fixture(),
    claim = Promise.withResolvers<readonly FederationDeliveryJob[]>();
  let claims = 0;
  f.options.store.claim = (_worker, limit) => {
    claims++;
    assert.equal(limit, 4);
    return claim.promise;
  };
  const worker = new FederationDeliveryWorker(f.options),
    first = worker.runBatch(),
    second = worker.runBatch();
  assert.equal(first, second);
  assert.equal(claims, 1);
  claim.resolve([]);
  await first;
  await worker.stop();
  const tooMany = fixture();
  tooMany.options.store.claim = () =>
    Promise.resolve(Array.from({ length: 5 }, () => tooMany.job));
  const other = new FederationDeliveryWorker(tooMany.options);
  await assert.rejects(other.runBatch());
  await other.stop();
  assert.equal(tooMany.sent.length, 0);
});

void test('claim body is copied before held preparation so caller mutation cannot change transmitted bytes', async () => {
  const f = fixture(),
    started = Promise.withResolvers<undefined>(),
    release = Promise.withResolvers<PreparedFederationTransport>();
  const options = {
    ...f.options,
    prepareTransport: () => {
      started.resolve(undefined);
      return release.promise;
    },
  };
  const worker = new FederationDeliveryWorker(options),
    running = worker.runBatch();
  await started.promise;
  f.job.body.fill(0);
  release.resolve(f.prepared);
  await running;
  await worker.stop();
  assert.deepEqual(f.sent[0]?.body, body);
  assert.equal(finished(f, 0).outcome, 'delivered');
});

void test('held fresh attestation failure and mismatched permit never invoke transport', async () => {
  const f = fixture();
  f.prepared.reattest = () => Promise.reject(new Error('fixture changed'));
  const worker = new FederationDeliveryWorker(f.options);
  await worker.runBatch();
  await worker.stop();
  assert.ok(!f.events.includes('permit'));
  assert.equal(f.sent.length, 0);
  const bad = fixture();
  bad.options.store.permit = () =>
    Promise.resolve({ ...bad.permission(), leaseId: jobId });
  const other = new FederationDeliveryWorker(bad.options);
  await assert.rejects(other.runBatch());
  await other.stop();
  assert.equal(bad.sent.length, 0);
  assert.equal(bad.finishes.length, 0);
});

void test('cancellation during fresh attestation joins it without ever requesting a permit', async () => {
  const f = fixture(),
    started = Promise.withResolvers<AbortSignal>(),
    release = Promise.withResolvers<undefined>();
  f.prepared.reattest = (signal) => {
    started.resolve(signal);
    return release.promise;
  };
  const worker = new FederationDeliveryWorker(f.options),
    running = worker.runBatch();
  const signal = await started.promise;
  f.cancel();
  await abort(signal);
  release.resolve(undefined);
  await running;
  await worker.stop();
  assert.equal(f.sent.length, 0);
  assert.ok(!f.events.includes('permit'));
  assert.equal(finished(f).outcome, 'cancelled_before_send');
});

void test('a permit that expires during final signing cannot authorize a late transport call', async () => {
  const f = fixture();
  f.options.store.permit = () =>
    Promise.resolve({ ...f.permission(), expiresAt: now + 1 });
  const options = {
    ...f.options,
    nonce: () => {
      f.tick();
      return 'fresh-expiry-boundary-nonce';
    },
  };
  const worker = new FederationDeliveryWorker(options);
  await worker.runBatch();
  await worker.stop();
  assert.equal(f.sent.length, 0);
  assert.equal(finished(f).outcome, 'failed_before_send');
});

void test('already cancelled permits cannot send before the polling watcher catches up', async () => {
  const f = fixture();
  f.options.store.permit = () =>
    Promise.resolve({ ...f.permission(), cancelRequested: true });
  const worker = new FederationDeliveryWorker(f.options);
  await worker.runBatch();
  await worker.stop();
  assert.equal(f.sent.length, 0);
  assert.equal(finished(f).outcome, 'cancelled_before_send');
});

void test('historical terminal permits stay untouched rather than being rewritten as no-send', async () => {
  const f = fixture();
  f.options.store.permit = () =>
    Promise.resolve({
      ...f.permission(),
      terminalOutcome: 'uncertain_prior_delivery',
    });
  const worker = new FederationDeliveryWorker(f.options);
  await assert.rejects(worker.runBatch());
  await worker.stop();
  assert.equal(f.sent.length, 0);
  assert.equal(f.finishes.length, 0);
});

void test('batch completion joins a held cancellation poll instead of abandoning its I/O', async () => {
  const f = fixture();
  let watcherJoined = false;
  f.options.store.claim = () => Promise.resolve([]);
  f.options.store.cancellations = async (_worker, signal) => {
    await abort(signal);
    watcherJoined = true;
    return [];
  };
  const worker = new FederationDeliveryWorker(f.options);
  await worker.runBatch();
  await worker.stop();
  assert.equal(watcherJoined, true);
  assert.equal(f.finishes.length, 0);
});

void test('exact late Follow ACK against an Undo tombstone is delivered with revoked/none', async () => {
  const f = fixture(),
    ack = { ...f.ack, state: 'revoked', effect: 'none' };
  f.prepared.send = () =>
    Promise.resolve({
      status: 202,
      headers: [['content-type', 'application/json']],
      body: Buffer.from(JSON.stringify(ack)),
    });
  const worker = new FederationDeliveryWorker(f.options);
  await worker.runBatch();
  await worker.stop();
  assert.equal(finished(f).outcome, 'delivered');
  assert.deepEqual(finished(f).receipt, ack);
});

void test('exact stale Accept ACK after an Undo tombstone is delivered with revoked/none', async () => {
  const f = fixture();
  const followId = `${remote}/federation/activities/aaaaaaaa-2222-4333-8444-555555555555`;
  const accepted = Buffer.from(
    JSON.stringify({
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: activityId,
      type: 'Accept',
      actor: actorUri,
      object: {
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: followId,
        type: 'Follow',
        actor: recipientActor,
        object: actorUri,
        to: [actorUri],
      },
      to: [recipientActor],
    }),
  );
  const hash = createHash('sha256').update(accepted).digest('hex');
  f.setJob({ ...f.job, body: accepted, bodySha256: hash });
  f.options.store.permit = () =>
    Promise.resolve({ ...f.permission(), bodySha256: hash });
  const ack = {
    ...f.ack,
    body_sha256: hash,
    follow_id: followId,
    state: 'revoked',
    effect: 'none',
  };
  f.prepared.send = () =>
    Promise.resolve({
      status: 202,
      headers: [['content-type', 'application/json']],
      body: Buffer.from(JSON.stringify(ack)),
    });
  const worker = new FederationDeliveryWorker(f.options);
  await worker.runBatch();
  await worker.stop();
  assert.equal(finished(f).outcome, 'delivered');
  assert.deepEqual(finished(f).receipt, ack);
});
