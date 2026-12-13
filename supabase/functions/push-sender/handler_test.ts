import { assertEquals } from 'jsr:@std/assert@1';
import { GatewayClient } from '../_shared/push/gateway_protocol.ts';
import type { PushContent } from '../_shared/push/types.ts';
import {
  type ClaimedDelivery,
  contentFor,
  DEFAULT_OPTIONS,
  type DeliveryReport,
  handleRequest,
  type SenderDependencies,
  type Transports,
} from './handler.ts';
import { createTransports } from './transports.ts';

const NOW = new Date('2026-12-12T12:00:00Z');

function row(id: number, provider: string, extra: Partial<ClaimedDelivery> = {}): ClaimedDelivery {
  return {
    id,
    attempt: 1,
    provider,
    platform: provider === 'apns' ? 'ios' : 'android',
    token: provider === 'apns' ? 'ab'.repeat(32) : `${provider}-token-${id}`,
    environment: 'production',
    device_id: `device-${id}`,
    notification_id: `n-${id}`,
    type: 'comment',
    reference_id: 'post-1',
    actor_id: 'actor-1',
    message: 'Alex commented on your post',
    ...extra,
  };
}

interface Harness {
  deps: SenderDependencies;
  calls: { fn: string; params: Record<string, unknown> }[];
  reports: DeliveryReport[][];
  sent: { provider: string; token: string; content?: PushContent; payload?: unknown }[];
  sleeps: number[];
}

function harness(batches: ClaimedDelivery[][], overrides: Partial<SenderDependencies> = {}, transports?: Partial<Transports>): Harness {
  const calls: Harness['calls'] = [];
  const reports: DeliveryReport[][] = [];
  const sent: Harness['sent'] = [];
  const sleeps: number[] = [];
  const queue = [...batches];
  const deps: SenderDependencies = {
    configured: true,
    options: { ...DEFAULT_OPTIONS, batchSize: 3 },
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    now: () => NOW,
    transports: {
      apns: {
        send: (token, _env, content) => {
          sent.push({ provider: 'apns', token, content });
          return Promise.resolve({ outcome: 'sent' as const, status: 200 });
        },
      },
      fcm: {
        send: (token, content) => {
          sent.push({ provider: 'fcm', token, content });
          if (token === 'fcm-token-3') {
            return Promise.resolve({ outcome: 'retry' as const, status: 503, error: 'FCM 503', retryAfterSeconds: 90 });
          }
          return Promise.resolve({ outcome: 'gone' as const, status: 404, error: 'FCM UNREGISTERED' });
        },
      },
      gateway: null,
      ...transports,
    },
    rpc: (fn, params) => {
      calls.push({ fn, params });
      if (fn === 'push_sender_authorized') return Promise.resolve({ data: params.p_token === 'good', error: null });
      if (fn === 'push_claim') return Promise.resolve({ data: queue.shift() ?? [], error: null });
      if (fn === 'push_report') {
        reports.push(params.p_results as DeliveryReport[]);
        return Promise.resolve({ data: { updated: 1 }, error: null });
      }
      return Promise.resolve({ data: null, error: { message: 'unknown rpc' } });
    },
    ...overrides,
  };
  return { deps, calls, reports, sent, sleeps };
}

const post = (secret?: string) =>
  new Request('https://fn.test/push-sender', {
    method: 'POST',
    headers: secret ? { 'x-push-sender-secret': secret } : {},
  });

Deno.test('rejects other methods, missing setup and wrong secrets before claiming', async () => {
  const h = harness([[row(1, 'apns')]]);
  assertEquals((await handleRequest(new Request('https://fn.test', { method: 'GET' }), h.deps)).status, 405);
  assertEquals((await handleRequest(post('good'), { ...h.deps, configured: false })).status, 503);
  assertEquals((await handleRequest(post(), h.deps)).status, 401);
  assertEquals((await handleRequest(post('bad'), h.deps)).status, 401);
  assertEquals(h.calls.map((c) => c.fn), ['push_sender_authorized']);
  const broken = harness([], { rpc: () => Promise.resolve({ data: null, error: { message: 'down' } }) });
  assertEquals((await handleRequest(post('good'), broken.deps)).status, 500);
});

Deno.test('sends each provider, reports every row, settles once and stops', async () => {
  const h = harness([[row(1, 'apns'), row(2, 'fcm'), row(3, 'fcm')], [row(4, 'apns')]]);
  const res = await handleRequest(post('good'), h.deps);
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.claimed, 4);
  assertEquals([body.sent, body.gone, body.retry], [2, 1, 1]);
  assertEquals(h.reports[0], [
    { id: 1, outcome: 'sent', error: null, retry_after_seconds: null },
    { id: 2, outcome: 'gone', error: 'FCM UNREGISTERED', retry_after_seconds: null },
    { id: 3, outcome: 'retry', error: 'FCM 503', retry_after_seconds: 90 },
  ]);
  // Full batch -> claim again at once; short batch -> settle, empty -> stop.
  assertEquals(h.calls.map((c) => c.fn), [
    'push_sender_authorized', 'push_claim', 'push_report', 'push_claim', 'push_report', 'push_claim',
  ]);
  assertEquals(h.sleeps, [DEFAULT_OPTIONS.settleMs]);
  assertEquals(h.calls[1].params, { p_token: 'good', p_limit: 3 });
  const apns = h.sent.find((s) => s.provider === 'apns')!;
  assertEquals(apns.content!.body, 'Alex commented on your post');
  assertEquals(apns.content!.data, {
    saker_push: '1', saker_type: 'comment', saker_nid: 'n-1', saker_ref: 'post-1', saker_actor: 'actor-1',
  });
  assertEquals(apns.content!.title, 'Saker');
});

Deno.test('an empty first claim waits once and looks again', async () => {
  const h = harness([[], [row(1, 'apns')]]);
  const body = await (await handleRequest(post('good'), h.deps)).json();
  assertEquals(body.claimed, 1);
  assertEquals(h.sleeps.length, 2);
  assertEquals(h.calls.filter((c) => c.fn === 'push_claim').length, 3);
});

Deno.test('missing keys: rows are skipped_unconfigured, nothing is sent, no crash', async () => {
  const transports = createTransports(() => '', () => Promise.reject(new Error('no network in tests')), () => NOW);
  assertEquals([transports.apns, transports.fcm, transports.gateway], [null, null, null]);
  const h = harness([[row(1, 'apns'), row(2, 'fcm'), row(3, 'gateway', { token: 'v1.handle' })]], {}, transports);
  const body = await (await handleRequest(post('good'), h.deps)).json();
  assertEquals(body.skipped_unconfigured, 3);
  assertEquals(h.reports[0].map((r) => r.outcome), ['skipped_unconfigured', 'skipped_unconfigured', 'skipped_unconfigured']);
  assertEquals(h.sent, []);
});

Deno.test('gateway settings need an https URL and a server origin', () => {
  const read = (values: Record<string, string>) => (name: string) => values[name] ?? '';
  const fetchNever = () => Promise.reject(new Error('unused'));
  assertEquals(createTransports(read({ PUSH_GATEWAY_URL: 'https://gw.test/push-gateway' }), fetchNever, () => NOW).gateway, null);
  assertEquals(createTransports(read({ PUSH_GATEWAY_URL: 'http://gw.test', PUSH_SERVER_ORIGIN: 'https://s.test' }), fetchNever, () => NOW).gateway, null);
  const gw = createTransports(read({ PUSH_GATEWAY_URL: 'https://gw.test/push-gateway/', PUSH_SERVER_ORIGIN: 'https://Saker.Example.org/x' }), fetchNever, () => NOW).gateway as GatewayClient;
  assertEquals([gw.baseUrl, gw.server], ['https://gw.test/push-gateway', 'https://saker.example.org']);
});

Deno.test('gateway rows: one content-free notice per phone with a count, mapped outcomes', async () => {
  const notifies: unknown[] = [];
  const gateway = new GatewayClient('https://gw.test/push-gateway', 'https://saker.example.org', 'anon', (url, init) => {
    notifies.push({ url: String(url), headers: init!.headers, body: JSON.parse(String(init!.body)) });
    return Promise.resolve(new Response(JSON.stringify({
      results: [{ outcome: 'sent' }, { outcome: 'invalid_handle' }, { outcome: 'rate_limited' }, { outcome: 'unconfigured' }],
    }), { status: 200 }));
  }, () => NOW);
  const rows = [
    row(1, 'gateway', { token: 'v1.a', message: 'Alex commented: secret words' }),
    row(2, 'gateway', { token: 'v1.a' }),
    row(3, 'gateway', { token: 'v1.b' }),
    row(4, 'gateway', { token: 'v1.c' }),
    row(5, 'gateway', { token: 'v1.d' }),
  ];
  const h = harness([rows], { options: { ...DEFAULT_OPTIONS, batchSize: 10 } }, { gateway });
  await handleRequest(post('good'), h.deps);
  assertEquals(notifies.length, 1);
  const call = notifies[0] as { url: string; headers: Record<string, string>; body: Record<string, unknown> };
  assertEquals(call.url, 'https://gw.test/push-gateway/notify');
  assertEquals(call.headers.apikey, 'anon');
  assertEquals(call.body, {
    server: 'https://saker.example.org',
    notices: [
      { handle: 'v1.a', count: 2, type: 'activity' },
      { handle: 'v1.b', count: 1, type: 'activity' },
      { handle: 'v1.c', count: 1, type: 'activity' },
      { handle: 'v1.d', count: 1, type: 'activity' },
    ],
  });
  assertEquals(JSON.stringify(call.body).includes('secret words'), false);
  assertEquals(h.reports[0].map((r) => [r.id, r.outcome]), [
    [1, 'sent'], [2, 'sent'], [3, 'gone'], [4, 'sent'], [5, 'skipped_unconfigured'],
  ]);
});

Deno.test('gateway outage is a retry for every row, never a device failure', async () => {
  for (const fetchImpl of [
    () => Promise.resolve(new Response('busy', { status: 503, headers: { 'retry-after': '30' } })),
    () => Promise.reject(new TypeError('connection refused')),
    () => Promise.resolve(new Response('{"results":[]}', { status: 200 })),
  ]) {
    const gateway = new GatewayClient('https://gw.test', 'https://s.test', '', fetchImpl, () => NOW);
    const h = harness([[row(1, 'gateway', { token: 'v1.a' }), row(2, 'gateway', { token: 'v1.b' })]], {}, { gateway });
    await handleRequest(post('good'), h.deps);
    assertEquals(h.reports[0].map((r) => r.outcome), ['retry', 'retry']);
  }
});

Deno.test('a transport that throws is reported as a retry; report failure is a 500', async () => {
  const h = harness([[row(1, 'apns')]], {}, {
    apns: { send: () => Promise.reject(new Error('boom')) },
  });
  await handleRequest(post('good'), h.deps);
  assertEquals(h.reports[0][0].outcome, 'retry');
  assertEquals(h.reports[0][0].error, 'send threw: boom');

  const failing = harness([[row(1, 'apns')]]);
  const rpc = failing.deps.rpc;
  failing.deps.rpc = (fn, params) => fn === 'push_report' ? Promise.resolve({ data: null, error: { message: 'x' } }) : rpc(fn, params);
  assertEquals((await handleRequest(post('good'), failing.deps)).status, 500);
});

Deno.test('unknown providers (an old webpush row too) fail', async () => {
  const h = harness([[row(1, 'webpush'), row(2, 'carrier-pigeon')]]);
  await handleRequest(post('good'), h.deps);
  assertEquals(h.reports[0].map((r) => r.outcome), ['failed', 'failed']);
});

Deno.test('content falls back to a generic line and stops at the time budget', async () => {
  assertEquals(contentFor(row(1, 'apns', { message: '  ', type: 'follow_request' }), 60).body, 'New follow request');
  assertEquals(contentFor(row(1, 'apns', { message: null, type: 'mystery' }), 60).body, 'New activity');
  let t = NOW.getTime();
  const many = Array.from({ length: 50 }, (_, i) => [row(i * 3 + 1, 'apns'), row(i * 3 + 2, 'apns'), row(i * 3 + 3, 'apns')]);
  const h = harness(many, {
    now: () => {
      t += 5000;
      return new Date(t);
    },
  });
  const body = await (await handleRequest(post('good'), h.deps)).json();
  assertEquals(body.rounds < 10, true);
});
