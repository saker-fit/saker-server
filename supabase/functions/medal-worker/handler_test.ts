import { assertEquals } from 'jsr:@std/assert@1';
import {
  createMedalWorkerHandler,
  MAX_BODY_BYTES,
  REFUSED_TOKEN_TTL_MS,
  type RpcCaller,
  sourceAddress,
  UNVERIFIED_CALLS_PER_MINUTE,
  UNVERIFIED_CALLS_PER_SOURCE_PER_MINUTE,
  WorkerThrottle,
} from './handler.ts';

const TOKEN = 'a'.repeat(64);

function setup(result: Awaited<ReturnType<RpcCaller>> = { data: { ok: true }, error: null }) {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const handler = createMedalWorkerHandler({
    configured: true,
    rpc: (fn, params) => {
      calls.push([fn, params]);
      return Promise.resolve(result);
    },
  });
  return { handler, calls };
}

const post = (body: unknown) =>
  new Request('http://x/medal-worker', { method: 'POST', body: JSON.stringify(body) });

Deno.test('forwards an allowed call and returns its data', async () => {
  const { handler, calls } = setup({ data: [{ job_id: 1 }], error: null });
  const res = await handler(
    post({ fn: 'claim_medal_jobs', params: { p_worker_token: TOKEN, p_limit: 2, p_lease_seconds: 900 } }),
  );
  assertEquals(res.status, 200);
  assertEquals(await res.json(), [{ job_id: 1 }]);
  assertEquals(calls, [['claim_medal_jobs', { p_worker_token: TOKEN, p_limit: 2, p_lease_seconds: 900 }]]);
});

Deno.test('refuses unknown functions, extra params, bad tokens and non-POST', async () => {
  const { handler, calls } = setup();
  assertEquals((await handler(post({ fn: 'request_medal', params: { p_worker_token: TOKEN } }))).status, 404);
  assertEquals((await handler(post({ fn: 'toString', params: { p_worker_token: TOKEN } }))).status, 404);
  assertEquals(
    (await handler(post({ fn: 'medal_queue_summary', params: { p_worker_token: TOKEN, x: 1 } }))).status,
    400,
  );
  assertEquals((await handler(post({ fn: 'medal_queue_summary', params: { p_worker_token: 'abc' } }))).status, 401);
  assertEquals((await handler(new Request('http://x', { method: 'GET' }))).status, 405);
  assertEquals((await handler(new Request('http://x', { method: 'POST', body: 'nope' }))).status, 400);
  assertEquals(
    (await handler(new Request('http://x', { method: 'POST', body: 'x'.repeat(MAX_BODY_BYTES + 1) }))).status,
    413,
  );
  assertEquals(calls.length, 0);
});

Deno.test('maps database errors to their HTTP meaning', async () => {
  for (const [code, status] of [['28000', 401], ['PT429', 429], ['22023', 400], ['XX000', 400]] as const) {
    const { handler } = setup({ data: null, error: { code, message: 'nope' } });
    const res = await handler(post({ fn: 'medal_queue_summary', params: { p_worker_token: TOKEN } }));
    assertEquals(res.status, status);
    assertEquals((await res.json()).code, code);
  }
});

Deno.test('an unconfigured gateway answers 503 without calling the database', async () => {
  let called = false;
  const handler = createMedalWorkerHandler({
    configured: false,
    rpc: () => {
      called = true;
      return Promise.resolve({ data: null, error: null });
    },
  });
  const res = await handler(post({ fn: 'medal_queue_summary', params: { p_worker_token: TOKEN } }));
  assertEquals(res.status, 503);
  assertEquals(called, false);
});

Deno.test('internal database error text is replaced by a fixed message', async () => {
  const { handler } = setup({ data: null, error: { code: 'XX000', message: 'relation private.x does not exist' } });
  const res = await handler(post({ fn: 'medal_queue_summary', params: { p_worker_token: TOKEN } }));
  assertEquals(await res.json(), { code: 'XX000', message: 'Database error.' });
});

Deno.test('a refused token is not sent to the database again', async () => {
  let now = 1_000_000;
  const calls: string[] = [];
  const handler = createMedalWorkerHandler({
    configured: true,
    throttle: new WorkerThrottle(() => now),
    rpc: (fn) => {
      calls.push(fn);
      return Promise.resolve({ data: null, error: { code: '28000', message: 'Invalid worker token.' } });
    },
  });
  const req = () => post({ fn: 'medal_queue_summary', params: { p_worker_token: TOKEN } });
  assertEquals((await handler(req())).status, 401);
  assertEquals((await handler(req())).status, 401);
  assertEquals(calls.length, 1);
  now += REFUSED_TOKEN_TTL_MS;
  assertEquals((await handler(req())).status, 401);
  assertEquals(calls.length, 2);
});

Deno.test('unverified tokens are capped per minute; an accepted token is not', async () => {
  let now = 1_000_000;
  const good = 'b'.repeat(64);
  let calls = 0;
  const handler = createMedalWorkerHandler({
    configured: true,
    throttle: new WorkerThrottle(() => now),
    rpc: (_fn, params) => {
      calls += 1;
      return Promise.resolve(
        params.p_worker_token === good
          ? { data: { ok: true }, error: null }
          : { data: null, error: { code: '28000', message: 'Invalid worker token.' } },
      );
    },
  });
  const req = (token: string, source = '198.51.100.1') =>
    new Request('http://x/medal-worker', {
      method: 'POST',
      headers: { 'cf-connecting-ip': source },
      body: JSON.stringify({ fn: 'medal_queue_summary', params: { p_worker_token: token } }),
    });
  assertEquals((await handler(req(good))).status, 200);
  // Spread over many sources, the global cap still holds.
  for (let i = 0; i < UNVERIFIED_CALLS_PER_MINUTE - 1; i++) {
    await handler(req(i.toString(16).padStart(64, 'c'), `203.0.113.${i}`));
  }
  assertEquals((await handler(req('d'.repeat(64), '192.0.2.1'))).status, 429);
  assertEquals(calls, UNVERIFIED_CALLS_PER_MINUTE);
  // The worker's own, already accepted token keeps working during a flood.
  assertEquals((await handler(req(good))).status, 200);
  now += 60_000;
  assertEquals((await handler(req('d'.repeat(64)))).status, 401);
});

Deno.test('one source cannot use the whole unverified budget (BE3-08)', async () => {
  const now = 1_000_000;
  const worker = 'b'.repeat(64);
  let calls = 0;
  const handler = createMedalWorkerHandler({
    configured: true,
    throttle: new WorkerThrottle(() => now),
    rpc: (_fn, params) => {
      calls += 1;
      return Promise.resolve(
        params.p_worker_token === worker
          ? { data: { ok: true }, error: null }
          : { data: null, error: { code: '28000', message: 'Invalid worker token.' } },
      );
    },
  });
  const req = (token: string, source: string) =>
    new Request('http://x/medal-worker', {
      method: 'POST',
      // BE4-03: the client-chosen X-Forwarded-For entry varies on every call;
      // the share is keyed on the address Cloudflare saw.
      headers: {
        'cf-connecting-ip': source,
        'x-forwarded-for': `${forged++}.0.0.1, ${source}`,
      },
      body: JSON.stringify({ fn: 'medal_queue_summary', params: { p_worker_token: token } }),
    });
  let forged = 1;
  for (let i = 0; i < UNVERIFIED_CALLS_PER_SOURCE_PER_MINUTE; i++) {
    assertEquals((await handler(req(i.toString(16).padStart(64, 'c'), '203.0.113.9'))).status, 401);
  }
  assertEquals((await handler(req('d'.repeat(64), '203.0.113.9'))).status, 429);
  assertEquals(calls, UNVERIFIED_CALLS_PER_SOURCE_PER_MINUTE);
  // A fresh instance still lets the real worker through from its own address.
  assertEquals((await handler(req(worker, '198.51.100.7'))).status, 200);
});

Deno.test('sourceAddress ignores the client-chosen X-Forwarded-For entry (BE4-03)', () => {
  const r = (headers: Record<string, string>) => new Request('http://x', { headers });
  assertEquals(sourceAddress(r({ 'cf-connecting-ip': '203.0.113.5', 'x-forwarded-for': '1.2.3.4, 203.0.113.5' })), '203.0.113.5');
  assertEquals(sourceAddress(r({ 'x-forwarded-for': '1.2.3.4, 203.0.113.5' })), '203.0.113.5');
  assertEquals(sourceAddress(r({})), '');
});
