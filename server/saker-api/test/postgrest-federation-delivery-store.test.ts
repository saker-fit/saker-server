import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPostgrestFederationDeliveryStore } from '../src/postgrest-federation-delivery-store.js';

const token = (claims: object) =>
  `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.synthetic`;
const executor = token({ role: 'saker_federation_dispatch' });
const worker = '11111111-1111-4111-8111-111111111111';
const job = '22222222-2222-4222-8222-222222222222';
const lease = '33333333-3333-4333-8333-333333333333';
const permitId = '44444444-4444-4444-8444-444444444444';
const binding = { worker_id: worker, job_id: job, lease_id: lease };
const permit = {
  ...binding,
  permit_id: permitId,
  body_sha256: 'a'.repeat(64),
  issued_at: 100,
  expires_at: 130,
  key_epoch: 1,
  peer_key_epoch: 2,
  cancel_requested: false,
  terminal_outcome: null,
};
function fixture() {
  let response: unknown = null;
  const calls: { name: string; body: unknown; headers: Headers }[] = [];
  const store = createPostgrestFederationDeliveryStore({
    restUrl: 'http://127.0.0.1:57991/rest/v1',
    publishableKey: 'synthetic-publishable',
    executorToken: executor,
    fetch: (url, init) => {
      assert(typeof init.body === 'string');
      calls.push({
        name: String(url).split('/').at(-1) ?? '',
        body: JSON.parse(init.body) as unknown,
        headers: new Headers(init.headers),
      });
      return Promise.resolve(
        new Response(JSON.stringify(response), {
          headers: { 'content-type': 'application/json' },
        }),
      );
    },
  });
  return {
    store,
    calls,
    reply(value: unknown) {
      response = value;
    },
  };
}

void test('dispatch maps exact frozen body, uses dedicated home credential and fences permit lookup', async () => {
  const f = fixture();
  f.reply([
    {
      ...binding,
      lease_expires_at: 160,
      actor_uri: 'local',
      recipient_actor: 'peer',
      inbox_uri: 'inbox',
      activity_id: 'activity',
      body_text: '{ "chosen": "é" }',
      body_sha256: 'a'.repeat(64),
      key_id: 'key',
      key_epoch: 1,
      key_sha256: 'b'.repeat(64),
      peer_key_epoch: 2,
      extra_private_column: 'must-not-leak',
    },
  ]);
  const jobs = await f.store.claim(worker, 4);
  assert.equal(
    Buffer.from(jobs[0]?.body ?? []).toString(),
    '{ "chosen": "é" }',
  );
  assert(!JSON.stringify(jobs).includes('must-not-leak'));
  assert.equal(f.calls[0]?.headers.get('authorization'), 'Bearer ' + executor);
  f.reply(permit);
  const result = await f.store.permit(
    worker,
    job,
    lease,
    new AbortController().signal,
  );
  assert.equal(result?.permitId, permitId);
  assert.deepEqual(await f.store.resolvePermit(worker, job, lease), result);
  assert.deepEqual(f.calls.at(-1)?.body, {
    p_worker: worker,
    p_job: job,
    p_lease: lease,
  });
  assert.equal(
    f.calls.at(-1)?.name,
    'saker_federation_dispatch_resolve_permit',
  );
  f.reply(null);
  assert.equal(await f.store.resolvePermit(worker, job, lease), undefined);
});

void test('cancellation and completion keep exact lease identity; substituted acknowledgment is refused', async () => {
  const f = fixture();
  f.reply([{ ...binding, permit_id: permitId, revocation_id: 'revocation' }]);
  assert.deepEqual(
    await f.store.cancellations(worker, new AbortController().signal),
    [
      {
        workerId: worker,
        jobId: job,
        leaseId: lease,
        permitId,
        revocationId: 'revocation',
      },
    ],
  );
  const terminal = {
    ...binding,
    permit_id: permitId,
    outcome: 'uncertain_prior_delivery',
    cancel_requested: true,
  };
  f.reply(terminal);
  await f.store.finish(
    worker,
    job,
    lease,
    permitId,
    'uncertain_prior_delivery',
    null,
  );
  f.reply({ ...terminal, lease_id: 'another-lease' });
  await assert.rejects(
    f.store.finish(
      worker,
      job,
      lease,
      permitId,
      'uncertain_prior_delivery',
      null,
    ),
  );
  const priorCalls = f.calls.length;
  await assert.rejects(f.store.permit(worker, job, lease, AbortSignal.abort()));
  assert.equal(f.calls.length, priorCalls);
});

void test('malformed durable replies never become absence or a successful completion', async () => {
  const f = fixture();
  for (const reply of [
    {},
    [],
    { ...permit, cancel_requested: null },
    { ...permit, terminal_outcome: 'cancelled' },
  ]) {
    f.reply(reply);
    await assert.rejects(f.store.resolvePermit(worker, job, lease));
  }
  for (const claims of [
    { role: 'service_role' },
    { role: 'saker_federation_dispatch', sub: worker },
  ]) {
    assert.throws(() =>
      createPostgrestFederationDeliveryStore({
        restUrl: 'http://127.0.0.1:57991/rest/v1',
        publishableKey: 'synthetic',
        executorToken: token(claims),
        fetch: () => {
          throw new Error('unexpected_network');
        },
      }),
    );
  }
});
