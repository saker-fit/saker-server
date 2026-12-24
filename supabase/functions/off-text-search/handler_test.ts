import { assertEquals } from 'jsr:@std/assert@1';
import {
  createOffTextSearchHandler,
  type FetchLike,
  MAX_RESTAURANT_RESULTS,
  type OffTextSearchDeps,
  MAX_QUERY_CHARS,
  normalizeQuery,
  REFUSED_TOKEN_TTL_MS,
  SEARCHES_PER_MINUTE,
  SHARES_PER_MINUTE,
} from './handler.ts';

const USER = '11111111-1111-4111-8111-111111111111';

function setup(upstream: FetchLike = () =>
  Promise.resolve(new Response(JSON.stringify({ hits: [{ code: '1', product_name: 'Oats', secret: 'x' }] }))),
  searchRestaurants?: OffTextSearchDeps['searchRestaurants'],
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
    searchRestaurants,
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

const NUGGETS = {
  barcode: 'rest:chick-fil-a:nuggets-8-ct',
  name: 'Chick-fil-A Nuggets 8 ct',
  brand: 'Chick-fil-A',
  calories_100g: 226.415,
  protein_100g: 26.415,
  carbs_100g: 10.377,
  fat_100g: 5.66,
  fiber_100g: 0.943,
  sugar_100g: 0.943,
  sodium_100g: 1.0,
  serving_size_g: 113,
  serving_description: '1 serving (113 g)',
  serving_nutrition: { calories: 250, protein_g: 27, carbs_g: 11, fat_g: 11, fiber_g: 0, sugar_g: 1 },
  score: 0.68,
  secret: 'x',
};

Deno.test('restaurant matches come first, shaped like Open Food Facts products', async () => {
  const seen: string[][] = [];
  const { handler } = setup(undefined, (token, query) => {
    seen.push([token, query]);
    return Promise.resolve([NUGGETS, { barcode: '123', name: 'not ours' }]);
  });
  const res = await handler(search('chicfila nuggets'));
  assertEquals(res.status, 200);
  const { products } = await res.json();
  assertEquals(seen, [['good', 'chicfila nuggets']]);
  assertEquals(products.length, 2);
  assertEquals(products[0], {
    code: 'rest:chick-fil-a:nuggets-8-ct',
    product_name: 'Chick-fil-A Nuggets 8 ct',
    brands: 'Chick-fil-A',
    nutriments: {
      'energy-kcal_serving': 250,
      proteins_serving: 27,
      carbohydrates_serving: 11,
      fat_serving: 11,
      fiber_serving: 0,
      sugars_serving: 1,
      'energy-kcal_100g': 226.415,
      proteins_100g: 26.415,
      carbohydrates_100g: 10.377,
      fat_100g: 5.66,
      fiber_100g: 0.943,
      sugars_100g: 0.943,
      sodium_100g: 1.0,
    },
    serving_size: '1 serving (113 g)',
    categories_tags: [],
  });
  assertEquals(products[1].product_name, 'Oats');
});

Deno.test('an item without published grams carries per-serving numbers only', async () => {
  const { handler } = setup(undefined, () =>
    Promise.resolve([{
      ...NUGGETS,
      calories_100g: null,
      protein_100g: null,
      carbs_100g: null,
      fat_100g: null,
      fiber_100g: null,
      sugar_100g: null,
      sodium_100g: null,
      serving_size_g: null,
      serving_description: '1 serving',
    }])
  );
  const { products } = await (await handler(search('nuggets'))).json();
  assertEquals(Object.keys(products[0].nutriments).every((k) => k.endsWith('_serving')), true);
  assertEquals(products[0].serving_size, '1 serving');
});

Deno.test('a failing or slow restaurant lookup only drops those results', async () => {
  const failing = setup(undefined, () => Promise.reject(new Error('db down')));
  const res = await failing.handler(search('oats'));
  assertEquals(res.status, 200);
  assertEquals((await res.json()).products.map((p: { code: string }) => p.code), ['1']);

  const many = Array.from({ length: 50 }, (_, i) => ({ ...NUGGETS, barcode: `rest:x:${i}` }));
  const capped = setup(undefined, () => Promise.resolve(many));
  const body = await (await capped.handler(search('oats'))).json();
  assertEquals(body.products.length, MAX_RESTAURANT_RESULTS + 1);
});

Deno.test('restaurant matches are still served when Open Food Facts is down', async () => {
  const { handler } = setup(
    () => Promise.reject(new Error('down')),
    () => Promise.resolve([NUGGETS]),
  );
  const res = await handler(search('nuggets'));
  assertEquals(res.status, 200);
  assertEquals((await res.json()).products[0].code, NUGGETS.barcode);

  const offError = setup(
    () => Promise.resolve(new Response('busy', { status: 503 })),
    () => Promise.resolve([NUGGETS]),
  );
  assertEquals((await offError.handler(search('nuggets'))).status, 200);
});

Deno.test('a refused caller never reaches the restaurant lookup', async () => {
  let calls = 0;
  const { handler } = setup(undefined, () => {
    calls++;
    return Promise.resolve([NUGGETS]);
  });
  assertEquals((await handler(search('nuggets', 'bad'))).status, 401);
  assertEquals(calls, 0);
});

const OATS = {
  code: '4000000000010',
  product_name: 'Oats',
  nutriments: { 'energy-kcal_100g': 380, proteins_100g: 13, carbohydrates_100g: 60, fat_100g: 7 },
};

function sharing(upstream: FetchLike, wanted = true) {
  const stored: Record<string, unknown>[] = [];
  const urls: string[] = [];
  const handler = createOffTextSearchHandler({
    authenticate: (token) => Promise.resolve(token === 'good' ? USER : null),
    now: () => 1_000_000,
    fetch: (input, init) => {
      urls.push(input);
      return upstream(input, init);
    },
    sharedFoods: {
      wants: () => Promise.resolve(wanted),
      store: (rows) => {
        stored.push(...rows);
        return Promise.resolve();
      },
    },
  });
  const share = (barcode: unknown, token = 'good', extra = {}) =>
    handler(
      new Request('http://x/off-text-search', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ share_barcode: barcode, ...extra }),
      }),
    );
  return { handler, share, stored, urls };
}

const product = (value: unknown) => () =>
  Promise.resolve(new Response(JSON.stringify({ product: value })));

Deno.test('a scanned barcode is shared with the numbers Open Food Facts gave the server', async () => {
  const s = sharing(product(OATS));
  // Numbers a phone adds to the request are ignored.
  const res = await s.share(OATS.code, 'good', { calories_100g: 1, name: 'Planted' });
  assertEquals(await res.json(), { shared: true });
  assertEquals(new URL(s.urls[0]).pathname, `/api/v2/product/${OATS.code}`);
  assertEquals(s.stored.length, 1);
  assertEquals(s.stored[0].name, 'Oats');
  assertEquals(s.stored[0].calories_100g, 380);
});

Deno.test('sharing needs a session, a plain barcode and a food that is not shared yet', async () => {
  const s = sharing(product(OATS));
  assertEquals((await s.share(OATS.code, 'bad')).status, 401);
  for (const bad of ['rest:x:y', '../search', '123', 5, null]) {
    assertEquals((await s.share(bad)).status, 400);
  }
  const known = sharing(product(OATS), false);
  assertEquals(await (await known.share(OATS.code)).json(), { shared: false });
  assertEquals([...s.urls, ...known.urls], []);
});

Deno.test('an unknown product or an outage shares nothing', async () => {
  const unknown = sharing(() => Promise.resolve(new Response('', { status: 404 })));
  assertEquals(await (await unknown.share(OATS.code)).json(), { shared: false });
  const down = sharing(() => Promise.reject(new Error('internal.host')));
  const res = await down.share(OATS.code);
  assertEquals([res.status, await res.json()], [502, { error: 'off_unavailable' }]);
  assertEquals([...unknown.stored, ...down.stored], []);
});

Deno.test('shares are limited per minute and apart from searches', async () => {
  const s = sharing(product(OATS));
  for (let i = 0; i < SHARES_PER_MINUTE; i++) assertEquals((await s.share(OATS.code)).status, 200);
  assertEquals((await s.share(OATS.code)).status, 429);
  assertEquals((await s.handler(search('oats'))).status, 200);
});

Deno.test('a search shares what it found, and a failing cache does not break it', async () => {
  const hits = () => Promise.resolve(new Response(JSON.stringify({ hits: [OATS, { code: '1' }] })));
  const s = sharing(hits);
  assertEquals((await (await s.handler(search('oats'))).json()).products.length, 2);
  assertEquals(s.stored.map((row) => row.barcode), [OATS.code]);

  const broken = createOffTextSearchHandler({
    authenticate: () => Promise.resolve(USER),
    fetch: hits,
    sharedFoods: { wants: () => Promise.resolve(true), store: () => Promise.reject(new Error('db')) },
  });
  assertEquals((await broken(search('oats'))).status, 200);
});
