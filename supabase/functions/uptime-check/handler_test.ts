import { assertEquals } from 'jsr:@std/assert@1';
import { buildEmail, handleRequest, type UptimeDependencies } from './handler.ts';

function deps(overrides: Partial<UptimeDependencies> = {}) {
  const calls: { fn: string; params: Record<string, unknown> }[] = [];
  const sent: unknown[] = [];
  const d: UptimeDependencies = {
    configured: true,
    config: {
      resendApiKey: 'k', to: 'ops@example.test', from: 'Up <up@example.test>',
      targets: [{ name: 'Site', url: 'https://site.test/' }],
      timeoutMs: 1000, retryDelayMs: 0,
    },
    sleep: () => Promise.resolve(),
    now: () => new Date('2026-12-11T20:00:00Z'),
    fetch: (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('https://api.resend.com')) {
        sent.push(JSON.parse(String(init?.body)));
        return Promise.resolve(new Response('{}', { status: 200 }));
      }
      return Promise.resolve(new Response('down', { status: 503 }));
    },
    rpc: (fn, params) => {
      calls.push({ fn, params });
      if (fn === 'uptime_check_authorized') {
        return Promise.resolve({ data: params.p_token === 'good', error: null });
      }
      return Promise.resolve({
        data: [{ target: 'Site', up: false, http_status: 503,
          error: 'HTTP 503', previous_since: null }],
        error: null,
      });
    },
    ...overrides,
  };
  return { d, calls, sent };
}

const post = (secret?: string) => new Request('https://fn.test', {
  method: 'POST',
  headers: secret ? { 'x-uptime-check-secret': secret } : {},
});

Deno.test('rejects a call without the secret before fetching', async () => {
  const { d, calls, sent } = deps();
  assertEquals((await handleRequest(post(), d)).status, 401);
  assertEquals((await handleRequest(post('bad'), d)).status, 401);
  assertEquals(calls.filter((c) => c.fn === 'uptime_record').length, 0);
  assertEquals(sent.length, 0);
});

Deno.test('records results and emails on a change', async () => {
  const { d, calls, sent } = deps();
  const res = await handleRequest(post('good'), d);
  assertEquals(res.status, 200);
  assertEquals(calls.at(-1)?.fn, 'uptime_record');
  assertEquals(sent.length, 1);
  assertEquals((sent[0] as { subject: string }).subject, 'Saker down: Site');
});

Deno.test('back-up email names the downtime', () => {
  const email = buildEmail(
    [{ target: 'API', up: true, http_status: 200, error: null,
      previous_since: '2026-12-11T19:35:00Z' }],
    deps().d.config, new Date('2026-12-11T20:00:00Z'),
  );
  assertEquals(email.subject, 'Saker back up: API');
  assertEquals(email.text.includes('was down about 25 min'), true);
});

Deno.test('keeps the alert pending when the email fails', async () => {
  const base = deps();
  const { d, calls } = deps({
    fetch: (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith('https://api.resend.com')) {
        return Promise.resolve(new Response('{}', { status: 500 }));
      }
      return Promise.resolve(new Response('down', { status: 503 }));
    },
    rpc: base.d.rpc,
  });
  const res = await handleRequest(post('good'), d);
  assertEquals(res.status, 200);
  const records = base.calls.filter((c) => c.fn === 'uptime_record');
  assertEquals(calls.length, 0);
  assertEquals(records.length, 2);
  const rollback = records[1].params.p_results as unknown[];
  assertEquals(rollback, [{
    target: 'Site', up: true, http_status: null,
    error: 'alert email not sent yet; retrying next run',
  }]);
});
