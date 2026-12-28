import { assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest, type NotifyConfig, parseNotice, secretsMatch } from './index.ts';

const config: NotifyConfig = {
  sharedSecret: 'right-secret',
  resendApiKey: 'resend-key',
  to: 'ops@example.test',
  from: 'Reports <reports@example.test>',
};

const report = {
  report_id: '11111111-1111-4111-8111-111111111111',
  target_type: 'post',
  target_id: '22222222-2222-4222-8222-222222222222',
  reason: 'harassment',
  reporter_user_id: '33333333-3333-4333-8333-333333333333',
  created_at: '2026-12-25T10:00:00Z',
};

function post(body: unknown, secret: string | null = config.sharedSecret): Request {
  return new Request('https://functions.test/notify-content-report', {
    method: 'POST',
    headers: secret === null ? {} : { 'x-report-notify-secret': secret },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

/** Answers for the email provider, and keeps what was sent to it. */
function mail(answer: () => Promise<Response> = () => Promise.resolve(new Response('{}'))) {
  const sent: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  const fetch = (url: string | URL | Request, init?: RequestInit) => {
    sent.push({
      url: String(url),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)),
    });
    return answer();
  };
  return { sent, fetch: fetch as typeof globalThis.fetch };
}

Deno.test('a report becomes one email to the operator', async () => {
  const { sent, fetch } = mail();
  const response = await handleRequest(post(report), { config, fetch });
  assertEquals(response.status, 200);
  assertEquals(sent.length, 1);
  assertEquals(sent[0].url, 'https://api.resend.com/emails');
  assertEquals(sent[0].headers.get('authorization'), 'Bearer resend-key');
  assertEquals(
    sent[0].headers.get('idempotency-key'),
    `content-report-${report.report_id}`,
  );
  assertEquals(sent[0].body.to, ['ops@example.test']);
  assertEquals(sent[0].body.subject, 'Saker report: harassment on post');
  assertStringIncludes(String(sent[0].body.text), report.target_id);
});

Deno.test('nothing is sent without the right secret', async () => {
  for (const secret of [null, '', 'wrong', 'right-secre', 'right-secret2']) {
    const { sent, fetch } = mail();
    const response = await handleRequest(post(report, secret), { config, fetch });
    assertEquals(response.status, 401);
    assertEquals(sent.length, 0);
  }
  // An unset secret refuses everyone, an empty header too.
  const { sent, fetch } = mail();
  const unset = { ...config, sharedSecret: '' };
  assertEquals((await handleRequest(post(report, ''), { config: unset, fetch })).status, 503);
  assertEquals(sent.length, 0);
  assertEquals(secretsMatch('', ''), false);
});

Deno.test('every kind of report the database can send is accepted', () => {
  for (
    const kind of [
      'post',
      'comment',
      'user_profile',
      'remote_post',
      'remote_comment',
      'club',
      'club_post',
      'member_event',
    ]
  ) {
    assertEquals(parseNotice({ ...report, target_type: kind })?.targetType, kind);
  }
});

Deno.test('a malformed report is refused and not emailed', async () => {
  const bad: unknown[] = [
    'not json',
    [],
    { ...report, report_id: 'x' },
    { ...report, target_type: 'something_else' },
    { ...report, target_id: `${report.target_id}\nBcc: a@example.test` },
    { ...report, reason: 'Bad reason\nwith lines' },
    { ...report, reporter_user_id: undefined },
    { ...report, created_at: 'yesterday' },
  ];
  for (const body of bad) {
    const { sent, fetch } = mail();
    assertEquals((await handleRequest(post(body), { config, fetch })).status, 400);
    assertEquals(sent.length, 0);
  }
});

Deno.test('a failed email is reported as failed', async () => {
  const refused = mail(() => Promise.resolve(new Response('no', { status: 422 })));
  assertEquals((await handleRequest(post(report), { config, fetch: refused.fetch })).status, 502);
  const down = mail(() => Promise.reject(new TypeError('network')));
  assertEquals((await handleRequest(post(report), { config, fetch: down.fetch })).status, 502);
  const get = new Request('https://functions.test/', { method: 'GET' });
  assertEquals((await handleRequest(get, { config, fetch: down.fetch })).status, 405);
});
