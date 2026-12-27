import { assertEquals } from 'jsr:@std/assert@1';
import { base64UrlEncode } from '../_shared/push/encoding.ts';
import type { PushContent } from '../_shared/push/types.ts';
import { addressKey, DEFAULT_LIMITS, type GatewayDependencies, handleRequest, RateLimiter } from './handler.ts';
import { importSealingKey, open, seal } from './seal.ts';

const APNS_TOKEN = 'AB'.repeat(32);
const FCM_TOKEN = 'fcm:token_with-enough.characters';
const SERVER = 'https://saker.example.org';

async function key(fill: number) {
  return (await importSealingKey(base64UrlEncode(new Uint8Array(32).fill(fill))))!;
}

function harness(overrides: Partial<GatewayDependencies> = {}) {
  let t = Date.parse('2026-12-12T12:00:00Z');
  const sent: { provider: string; token: string; environment?: string; content: PushContent }[] = [];
  let apnsOutcome: 'sent' | 'gone' | 'retry' = 'sent';
  const deps: GatewayDependencies = {
    sealingKeys: [],
    transports: {
      apns: {
        send: (token, environment, content) => {
          sent.push({ provider: 'apns', token, environment, content });
          return Promise.resolve(apnsOutcome === 'retry'
            ? { outcome: 'retry' as const, retryAfterSeconds: 30 }
            : { outcome: apnsOutcome });
        },
      },
      fcm: {
        send: (token, content) => {
          sent.push({ provider: 'fcm', token, content });
          return Promise.resolve({ outcome: 'sent' as const });
        },
      },
    },
    limits: DEFAULT_LIMITS,
    limiter: new RateLimiter(),
    now: () => new Date(t),
    ...overrides,
  };
  return {
    deps,
    sent,
    advance: (ms: number) => (t += ms),
    setApns: (o: typeof apnsOutcome) => (apnsOutcome = o),
  };
}

function req(path: string, body: unknown, ip = '203.0.113.7', method = 'POST') {
  return new Request(`https://gw.test/push-gateway${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-forwarded-for': `${ip}, 10.0.0.1` },
    body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
}

async function registerHandle(deps: GatewayDependencies, body: Record<string, unknown>) {
  const res = await handleRequest(req('/register', body), deps);
  assertEquals(res.status, 200);
  return (await res.json()).handle as string;
}

Deno.test('sealing: round trip, wrong key, tampering, rotation', async () => {
  const current = await key(1);
  const previous = await key(2);
  const device = { provider: 'fcm' as const, token: FCM_TOKEN, environment: 'production' as const, server: SERVER };
  const handle = await seal(current, device);
  assertEquals(handle.startsWith('v1.'), true);
  assertEquals(handle.includes(FCM_TOKEN), false);
  assertEquals(await open([current], handle), device);
  assertEquals(await open([previous], handle), null);
  assertEquals(await open([previous, current], handle), device);
  const flipped = handle.slice(0, -2) + (handle.at(-2) === 'A' ? 'B' : 'A') + handle.at(-1);
  assertEquals(await open([current], flipped), null);
  assertEquals(await open([current], 'v2.' + handle.slice(3)), null);
  assertEquals(await open([current], 'v1.!!!'), null);
  assertEquals(await importSealingKey(''), null);
  assertEquals(await importSealingKey(base64UrlEncode(new Uint8Array(16))), null);
  // Standard base64 with padding works too.
  assertEquals((await importSealingKey(btoa(String.fromCharCode(...new Uint8Array(32).fill(1))))) !== null, true);
});

Deno.test('unconfigured gateway and wrong methods or paths', async () => {
  const h = harness();
  assertEquals((await handleRequest(req('/register', {}), h.deps)).status, 503);
  h.deps.sealingKeys = [await key(1)];
  assertEquals((await handleRequest(req('/register', null, undefined, 'GET'), h.deps)).status, 405);
  assertEquals((await handleRequest(req('/elsewhere', {}), h.deps)).status, 404);
});

Deno.test('register: validates input, binds the server origin, refuses unconfigured providers', async () => {
  const h = harness();
  h.deps.sealingKeys = [await key(1)];
  const handle = await registerHandle(h.deps, { provider: 'apns', token: APNS_TOKEN, environment: 'sandbox', server: 'HTTPS://Saker.Example.org/app/' });
  assertEquals(await open(h.deps.sealingKeys, handle), {
    provider: 'apns', token: APNS_TOKEN.toLowerCase(), environment: 'sandbox', server: SERVER,
  });
  // The same phone and server always get the same handle, so the server can
  // see that a phone moved to another account.
  h.advance(60_000);
  assertEquals(
    await registerHandle(h.deps, { provider: 'apns', token: APNS_TOKEN, environment: 'sandbox', server: SERVER }),
    handle,
  );
  const fcmHandle = await registerHandle(h.deps, { provider: 'fcm', token: FCM_TOKEN, environment: 'sandbox', server: SERVER });
  assertEquals((await open(h.deps.sealingKeys, fcmHandle))!.environment, 'production');
  for (const bad of [
    { provider: 'webpush', token: FCM_TOKEN, server: SERVER },
    { provider: 'apns', token: 'xyz', server: SERVER },
    { provider: 'fcm', token: 'short', server: SERVER },
    { provider: 'fcm', token: FCM_TOKEN, server: 'ftp://saker.example.org' },
    { provider: 'fcm', token: FCM_TOKEN, server: 'https://user:pw@saker.example.org' },
    { provider: 'fcm', token: FCM_TOKEN },
  ]) {
    assertEquals((await handleRequest(req('/register', bad), h.deps)).status, 400, JSON.stringify(bad));
  }
  assertEquals((await handleRequest(req('/register', '{not json'), h.deps)).status, 400);
  assertEquals((await handleRequest(req('/register', { token: 'x'.repeat(9000) }), h.deps)).status, 413);
  const noApns = harness({ transports: { apns: null, fcm: h.deps.transports.fcm } });
  noApns.deps.sealingKeys = h.deps.sealingKeys;
  assertEquals((await handleRequest(req('/register', { provider: 'apns', token: APNS_TOKEN, server: SERVER }), noApns.deps)).status, 503);
});

Deno.test('register: 30 an hour per caller address', async () => {
  const h = harness();
  h.deps.sealingKeys = [await key(1)];
  const body = { provider: 'fcm', token: FCM_TOKEN, server: SERVER };
  for (let i = 0; i < 30; i++) await registerHandle(h.deps, body);
  assertEquals((await handleRequest(req('/register', body), h.deps)).status, 429);
  assertEquals((await handleRequest(req('/register', body, '198.51.100.1'), h.deps)).status, 200);
  h.advance(3600_000);
  assertEquals((await handleRequest(req('/register', body), h.deps)).status, 200);
});

Deno.test('register: CF-Connecting-IP wins over a written X-Forwarded-For, and all callers share a ceiling', async () => {
  const h = harness();
  h.deps.sealingKeys = [await key(1)];
  h.deps.limits = { ...h.deps.limits, registerPerAddressPerHour: 2, registerAllPerHour: 5 };
  const body = { provider: 'fcm', token: FCM_TOKEN, server: SERVER };
  const fromEdge = (spoofed: string) => {
    const r = req('/register', body, spoofed);
    r.headers.set('cf-connecting-ip', '192.0.2.50');
    return r;
  };
  assertEquals((await handleRequest(fromEdge('1.1.1.1'), h.deps)).status, 200);
  assertEquals((await handleRequest(fromEdge('2.2.2.2'), h.deps)).status, 200);
  assertEquals((await handleRequest(fromEdge('3.3.3.3'), h.deps)).status, 429);
  // Without the edge header, rotating X-Forwarded-For still meets the ceiling.
  let ok = 0;
  for (let i = 0; i < 10; i++) {
    if ((await handleRequest(req('/register', body, `198.51.100.${i}`), h.deps)).status === 200) ok++;
  }
  assertEquals(ok, 3);
});

Deno.test('notify: sends a fixed, content-free message, only for the bound server', async () => {
  const h = harness();
  h.deps.sealingKeys = [await key(1)];
  const apns = await registerHandle(h.deps, { provider: 'apns', token: APNS_TOKEN, environment: 'sandbox', server: SERVER });
  const fcm = await registerHandle(h.deps, { provider: 'fcm', token: FCM_TOKEN, server: SERVER });
  const other = await registerHandle(h.deps, { provider: 'fcm', token: FCM_TOKEN + 'x', server: 'https://other.example.org' });
  const forged = await seal(await key(9), { provider: 'fcm', token: FCM_TOKEN, environment: 'production', server: SERVER });

  const res = await handleRequest(req('/notify', {
    server: SERVER,
    notices: [
      { handle: apns, count: 3, type: 'activity' },
      { handle: fcm, count: 1, type: 'activity' },
      { handle: other, count: 1, type: 'activity' },
      { handle: forged, count: 1, type: 'activity' },
    ],
  }), h.deps);
  assertEquals(res.status, 200);
  assertEquals((await res.json()).results, [
    { outcome: 'sent' }, { outcome: 'sent' }, { outcome: 'invalid_handle' }, { outcome: 'invalid_handle' },
  ]);
  assertEquals(h.sent.map((s) => [s.provider, s.token, s.environment]), [
    ['apns', APNS_TOKEN.toLowerCase(), 'sandbox'], ['fcm', FCM_TOKEN, undefined],
  ]);
  assertEquals(h.sent[0].content.body, 'New activity on your Saker server');
  assertEquals(h.sent[0].content.data, { saker_push: '1', saker_type: 'activity', saker_count: '3' });
  assertEquals(h.sent[0].content.collapseKey, 'saker-activity');
});

Deno.test('notify: rejects malformed bodies and content', async () => {
  const h = harness();
  h.deps.sealingKeys = [await key(1)];
  const handle = await registerHandle(h.deps, { provider: 'fcm', token: FCM_TOKEN, server: SERVER });
  const notice = { handle, count: 1, type: 'activity' };
  for (const bad of [
    { notices: [notice] },
    { server: SERVER, notices: [] },
    { server: SERVER, notices: Array(101).fill(notice) },
    { server: SERVER, notices: [{ ...notice, count: 0 }] },
    { server: SERVER, notices: [{ ...notice, count: 1.5 }] },
    { server: SERVER, notices: [{ ...notice, type: 'comment' }] },
    { server: SERVER, notices: [{ ...notice, handle: 7 }] },
  ]) {
    assertEquals((await handleRequest(req('/notify', bad), h.deps)).status, 400, JSON.stringify(bad).slice(0, 80));
  }
  assertEquals(h.sent.length, 0);
});

Deno.test('notify: per-phone gap and hourly cap, per-server and per-address limits', async () => {
  const h = harness({ limits: { ...DEFAULT_LIMITS, pushesPerPhonePerHour: 3, noticesPerServerPerMinute: 5, notifyPerAddressPerMinute: 8 } });
  h.deps.sealingKeys = [await key(1)];
  const handle = await registerHandle(h.deps, { provider: 'fcm', token: FCM_TOKEN, server: SERVER });
  const once = async () => (await (await handleRequest(req('/notify', { server: SERVER, notices: [{ handle, count: 1, type: 'activity' }] }), h.deps)).json()).results[0].outcome;
  assertEquals(await once(), 'sent');
  assertEquals(await once(), 'rate_limited'); // within 10 s
  h.advance(10_000);
  assertEquals(await once(), 'sent');
  h.advance(10_000);
  assertEquals(await once(), 'sent');
  h.advance(10_000);
  assertEquals(await once(), 'rate_limited'); // 3 an hour
  // Per server: 5 notices a minute.
  h.advance(3600_000);
  const handles = await Promise.all([1, 2, 3, 4, 5, 6].map((i) =>
    registerHandle(h.deps, { provider: 'fcm', token: `${FCM_TOKEN}${i}`, server: SERVER })
  ));
  const res = await (await handleRequest(req('/notify', {
    server: SERVER,
    notices: handles.map((x) => ({ handle: x, count: 1, type: 'activity' })),
  }), h.deps)).json();
  assertEquals(res.results.map((r: { outcome: string }) => r.outcome), ['sent', 'sent', 'sent', 'sent', 'sent', 'retry']);
  assertEquals(res.results[5].retry_after_seconds, 60);
  // Per address: 8 notify calls a minute (6 used above in this window? no: new window after the hour).
  let status = 200;
  for (let i = 0; i < 9 && status === 200; i++) {
    status = (await handleRequest(req('/notify', { server: SERVER, notices: [{ handle, count: 1, type: 'activity' }] }), h.deps)).status;
  }
  assertEquals(status, 429);
});

Deno.test('notify: push service outcomes pass through; a throwing transport is a retry', async () => {
  const h = harness();
  h.deps.sealingKeys = [await key(1)];
  const handle = await registerHandle(h.deps, { provider: 'apns', token: APNS_TOKEN, server: SERVER });
  const once = async () => (await (await handleRequest(req('/notify', { server: SERVER, notices: [{ handle, count: 1, type: 'activity' }] }), h.deps)).json()).results[0];
  h.setApns('retry');
  assertEquals(await once(), { outcome: 'retry', retry_after_seconds: 30 });
  h.advance(10_000);
  const apns = h.deps.transports.apns;
  h.deps.transports.apns = { send: () => Promise.reject(new Error('boom')) };
  assertEquals(await once(), { outcome: 'retry' });
  h.advance(10_000);
  h.deps.transports.apns = null;
  assertEquals(await once(), { outcome: 'unconfigured' });
  h.advance(10_000);
  h.deps.transports.apns = apns;
  h.setApns('gone');
  assertEquals(await once(), { outcome: 'gone' });
});

Deno.test('rate limiter stays bounded', () => {
  const limiter = new RateLimiter(10);
  for (let i = 0; i < 100; i++) assertEquals(limiter.hit(`k${i}`, 1, 60_000, 0), true);
  assertEquals(limiter.hit('k99', 1, 60_000, 0), false);
});

Deno.test('notify: repeating one phone does not use up the server allowance of the others', async () => {
  const h = harness({ limits: { ...DEFAULT_LIMITS, noticesPerServerPerMinute: 5 } });
  h.deps.sealingKeys = [await key(1)];
  const one = await registerHandle(h.deps, { provider: 'fcm', token: FCM_TOKEN, server: SERVER });
  const two = await registerHandle(h.deps, { provider: 'fcm', token: `${FCM_TOKEN}2`, server: SERVER });
  const send = async (handle: string, times: number) =>
    (await (await handleRequest(req('/notify', {
      server: SERVER,
      notices: Array(times).fill({ handle, count: 1, type: 'activity' }),
    }), h.deps)).json()).results.map((r: { outcome: string }) => r.outcome);
  assertEquals((await send(one, 50)).filter((o: string) => o === 'sent').length, 1);
  assertEquals(await send(two, 1), ['sent']);
});

Deno.test('register: refused calls do not use up the ceiling for everyone', async () => {
  const h = harness({ limits: { ...DEFAULT_LIMITS, registerAllPerHour: 1 } });
  h.deps.sealingKeys = [await key(1)];
  for (let i = 0; i < 5; i++) {
    assertEquals((await handleRequest(req('/register', {}, `203.0.113.${i}`), h.deps)).status, 400);
  }
  await registerHandle(h.deps, { provider: 'fcm', token: FCM_TOKEN, server: SERVER });
  const more = await handleRequest(req('/register', { provider: 'fcm', token: FCM_TOKEN, server: SERVER }, '203.0.113.99'), h.deps);
  assertEquals(more.status, 429);
});

Deno.test('a body without a length is read only up to the cap', async () => {
  const h = harness();
  h.deps.sealingKeys = [await key(1)];
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled++;
      if (pulled > 1000) controller.close();
      else controller.enqueue(new Uint8Array(64 * 1024));
    },
  });
  const res = await handleRequest(new Request('https://gw.test/push-gateway/notify', { method: 'POST', body }), h.deps);
  assertEquals(res.status, 413);
  assertEquals(pulled < 10, true);
});

Deno.test('limits count an IPv6 caller by its /64', () => {
  assertEquals(addressKey('203.0.113.7'), '203.0.113.7');
  assertEquals(addressKey('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2::/64');
  assertEquals(addressKey('2001:DB8:1:2::9'), '2001:db8:1:2::/64');
  assertEquals(addressKey('2001:db8::1'), '2001:db8:0:0::/64');
  assertEquals(addressKey('::ffff:192.0.2.1') === addressKey('::ffff:192.0.2.2'), false);
  assertEquals(addressKey('bad:address'), 'unknown');
});

Deno.test("notify: another caller cannot use up a server's allowance", async () => {
  const h = harness({ limits: { ...DEFAULT_LIMITS, noticesPerServerPerMinute: 3 } });
  h.deps.sealingKeys = [await key(1)];
  const handles = await Promise.all([1, 2, 3, 4, 5].map((i) =>
    registerHandle(h.deps, { provider: 'fcm', token: `${FCM_TOKEN}${i}`, server: SERVER })
  ));
  const send = async (some: string[], ip: string) =>
    (await (await handleRequest(req('/notify', {
      server: SERVER,
      notices: some.map((handle) => ({ handle, count: 1, type: 'activity' })),
    }, ip), h.deps)).json()).results.map((r: { outcome: string }) => r.outcome);
  assertEquals(await send(handles.slice(0, 4), '198.51.100.9'), ['sent', 'sent', 'sent', 'retry']);
  assertEquals(await send(handles.slice(4), '203.0.113.7'), ['sent']);
});

Deno.test('notify: a phone that is gone is not sent to again for an hour', async () => {
  const h = harness();
  h.deps.sealingKeys = [await key(1)];
  h.setApns('gone');
  const handle = await registerHandle(h.deps, { provider: 'apns', token: APNS_TOKEN, server: SERVER });
  const once = async () =>
    (await (await handleRequest(req('/notify', {
      server: SERVER,
      notices: [{ handle, count: 1, type: 'activity' }],
    }), h.deps)).json()).results[0].outcome;
  assertEquals(await once(), 'gone');
  h.advance(60_000);
  assertEquals(await once(), 'gone');
  assertEquals(h.sent.length, 1);
  h.advance(3600_000);
  h.setApns('sent');
  assertEquals(await once(), 'sent');
});
