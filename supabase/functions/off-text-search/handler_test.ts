import { assertEquals } from 'jsr:@std/assert@1';
import {
  createOffTextSearchHandler,
  type FetchLike,
  MAX_QUERY_CHARS,
  normalizeQuery,
  REFUSED_TOKEN_TTL_MS,
  SEARCHES_PER_MINUTE,
} from './handler.ts';

const USER = '11111111-1111-4111-8111-111111111111';

function setup(upstream: FetchLike = () =>
  Promise.resolve(new Response(JSON.stringify({ hits: [{ code: '1', product_name: 'Oats', secret: 'x' }] })))
) {
  let now = 1_000_000;
  const urls: string[] = [];
  const handler = createOffTextSearchHandler({
    authenticate: (token) => Promise.resolve(token === 'good' ? USER : null),
    now: () => now,
    fetch: (input, init) => {
      urls.push(input);
      return upstream(input, init);
    },
  });
  return { handler, urls, advance: (ms: number) => (now += ms) };
}

const search = (query: unknown, token: string | null = 'good', origin?: string) => {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (origin) headers.Origin = origin;
  return new Request('http://x/off-text-search', { method: 'POST', headers, body: JSON.stringify({ query }) });
};

Deno.test('a signed-in search returns allow-listed fields only', async () => {
  const { handler, urls } = setup();
  const res = await handler(search('Oats'));
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.products[0].product_name, 'Oats');
  assertEquals(body.products[0].secret, undefined);
  assertEquals(new URL(urls[0]).searchParams.get('q'), 'oats');
});

Deno.test('no token or a bad token is refused before any upstream call', async () => {
  const { handler, urls } = setup();
  assertEquals((await handler(search('oats', null))).status, 401);
  assertEquals((await handler(search('oats', 'bad'))).status, 401);
  assertEquals(urls.length, 0);
});

Deno.test('long queries are cut to the cap', async () => {
  const { handler, urls } = setup();
  assertEquals((await handler(search('a'.repeat(2000)))).status, 200);
  assertEquals(new URL(urls[0]).searchParams.get('q')!.length, MAX_QUERY_CHARS);
  assertEquals([...normalizeQuery('é'.repeat(300))].length, MAX_QUERY_CHARS);
  assertEquals((await handler(search(' a '))).status, 400);
  assertEquals((await handler(search('a'.repeat(20_000)))).status, 413);
});

Deno.test('each account is limited per minute', async () => {
  const { handler, urls, advance } = setup();
  for (let i = 0; i < SEARCHES_PER_MINUTE; i++) {
    assertEquals((await handler(search('oats'))).status, 200);
  }
  const limited = await handler(search('oats'));
  assertEquals(limited.status, 429);
  assertEquals(await limited.json(), { error: 'rate_limited' });
  assertEquals(urls.length, SEARCHES_PER_MINUTE);
  advance(60_000);
  assertEquals((await handler(search('oats'))).status, 200);
});

Deno.test('upstream exception text is not echoed', async () => {
  const { handler } = setup(() => Promise.reject(new Error('dns error: internal.host.example')));
  const res = await handler(search('oats'));
  assertEquals(res.status, 502);
  assertEquals(await res.json(), { error: 'off_unavailable' });
});

Deno.test('CORS echoes Saker web origins only', async () => {
  const { handler } = setup();
  const ok = await handler(search('oats', 'good', 'https://app.saker.fit'));
  assertEquals(ok.headers.get('access-control-allow-origin'), 'https://app.saker.fit');
  const other = await handler(search('oats', 'good', 'https://evil.example'));
  assertEquals(other.headers.get('access-control-allow-origin'), null);
  const preflight = await handler(new Request('http://x', { method: 'OPTIONS', headers: { Origin: 'https://saker.fit' } }));
  assertEquals(preflight.status, 200);
  assertEquals(preflight.headers.get('access-control-allow-origin'), 'https://saker.fit');
});

Deno.test('a refused token is not sent to Auth again until the cache expires (BE3-09)', async () => {
  let now = 1_000_000;
  const asked: string[] = [];
  const handler = createOffTextSearchHandler({
    authenticate: (token) => {
      asked.push(token);
      if (token === 'flaky') return Promise.reject(new Error('auth_unavailable'));
      return Promise.resolve(token === 'good' ? USER : null);
    },
    now: () => now,
    fetch: () => Promise.resolve(new Response(JSON.stringify({ hits: [] }))),
  });
  for (let i = 0; i < 5; i++) {
    assertEquals((await handler(search('oats', 'junk'))).status, 401);
  }
  assertEquals(asked.filter((t) => t === 'junk').length, 1);
  // Auth outages (5xx, 429 rate limit, not configured) are not remembered as
  // refusals and are not reported as a signed-out session (BE4-02).
  assertEquals((await handler(search('oats', 'flaky'))).status, 503);
  assertEquals((await handler(search('oats', 'flaky'))).status, 503);
  assertEquals(asked.filter((t) => t === 'flaky').length, 2);
  // Valid tokens are unaffected.
  assertEquals((await handler(search('oats', 'good'))).status, 200);
  now += REFUSED_TOKEN_TTL_MS;
  assertEquals((await handler(search('oats', 'junk'))).status, 401);
  assertEquals(asked.filter((t) => t === 'junk').length, 2);
});
