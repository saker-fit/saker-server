import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { buildApp } from '../src/app.js';
import { SupabaseAuthVerifier } from '../src/auth.js';
import type { SakerApiConfig } from '../src/config.js';
import { UnavailableSyncStore } from '../src/store.js';
import {
  FdcBrandedClient,
  PgFoodCatalogStore,
  brandedNutrientMap,
  brandedNutrients,
  canonicalGtin,
  catalogIdFromParam,
  fdcQueryForm,
  foodCatalogFunctionsQuery,
  loadFoodCatalogSettings,
  normalizeBrandedFood,
  type FetchLike,
  type FoodCatalogRuntime,
  type FoodCatalogStore,
} from '../src/food-catalog.js';
import { HourlyBudget } from '../src/load-limits.js';

const owner = '11111111-2222-4333-8444-555555555555';
const other = '11111111-2222-4333-8444-555555555556';
const issuer = 'https://project.supabase.co/auth/v1';
const fdcKey = 'abcdefghijklmnopqrstuvwxyz0123456789ABCD';
const config: SakerApiConfig = {
  apiBaseUri: new URL('https://saker.test/api/v1'),
  canonicalOrigin: new URL('https://saker.test'),
  authIssuer: new URL(issuer),
  authAudience: 'authenticated',
  host: '127.0.0.1',
  port: 3000,
  instanceId: '99999999-8888-4777-8666-555555555555',
  minimumClientVersion: 1,
  supabasePublishableKey: 'sb_publishable_test',
  syncCanarySubjects: [owner],
  trustedProxyAddresses: false,
};
const pair = await generateKeyPair('ES256');
const jwk = await exportJWK(pair.publicKey);
const verifier = new SupabaseAuthVerifier(config, {
  fetch: () =>
    Promise.resolve(
      Response.json({ keys: [{ ...jwk, kid: 'test', alg: 'ES256' }] }),
    ),
});
async function bearer(claims: Record<string, unknown> = {}): Promise<string> {
  const jwt = await new SignJWT({
    role: 'authenticated',
    is_anonymous: false,
    ...claims,
  })
    .setProtectedHeader({ alg: 'ES256', kid: 'test' })
    .setSubject(typeof claims.sub === 'string' ? claims.sub : owner)
    .setIssuer(issuer)
    .setAudience('authenticated')
    .setExpirationTime('5m')
    .sign(pair.privateKey);
  return 'Bearer ' + jwt;
}

const egg = {
  catalog_id: 'fdc:172187',
  fdc_id: 172187,
  name: 'Egg, whole, cooked, scrambled',
  data_type: 'sr_legacy',
  category: 'Dairy and Egg Products',
  aliases: [],
  verified: true,
  license: 'CC0-1.0',
  source_version: 'FDC SR Legacy 2018-04',
  nutrients_per_100g: { calories: 149, protein_g: 9.99 },
  density_g_per_ml: 0.9299,
  portions: [
    {
      portion_id: 81001,
      seq: 1,
      amount: 1,
      unit: 'cup',
      modifier: null,
      description: '1 cup',
      gram_weight: 220,
    },
  ],
  default_portion_id: 81001,
};

interface Calls {
  search: unknown[][];
  get: string[];
  brandedGet: string[];
  brandedPut: unknown[][];
  fetch: { url: string; headers: Record<string, string> }[];
}

function fakeStore(calls: Calls): FoodCatalogStore {
  const branded = new Map<string, Record<string, unknown>>();
  return {
    search(query, limit, types) {
      calls.search.push([query, limit, types]);
      return Promise.resolve(query === 'broken' ? [{ nope: 1 }] : [egg]);
    },
    get(id) {
      calls.get.push(id);
      return Promise.resolve(id === egg.catalog_id ? egg : null);
    },
    brandedGet(gtin) {
      calls.brandedGet.push(gtin);
      const payload = branded.get(gtin);
      return Promise.resolve(
        payload === undefined
          ? null
          : { gtin_upc: gtin, payload, fetched_at: '2026-11-08T00:00:00Z' },
      );
    },
    brandedPut(gtin, fdcId, payload) {
      calls.brandedPut.push([gtin, fdcId, payload]);
      branded.set(gtin, payload);
      return Promise.resolve({ gtin_upc: gtin });
    },
  };
}

const brandedHit = {
  fdcId: 2100001,
  description: 'Peanut Butter Bar',
  dataType: 'Branded',
  gtinUpc: '012345678905',
  brandOwner: 'Example Foods Inc.',
  brandName: 'EXAMPLE',
  brandedFoodCategory: 'Snack, Energy & Granola Bars',
  servingSize: 40,
  servingSizeUnit: 'g',
  householdServingFullText: '1 bar',
  publishedDate: '2026-10-29',
  foodNutrients: [
    { nutrientId: 1008, unitName: 'KCAL', value: 450 },
    { nutrientId: 1003, unitName: 'G', value: 20 },
    { nutrientId: 1093, unitName: 'MG', value: 300 },
    { nutrientId: 1110, unitName: 'IU', value: 40 },
    { nutrientId: 1089, unitName: 'UG', value: 3 },
  ],
};

function fdcFetch(
  calls: Calls,
  respond: () => Response | Promise<Response> = () =>
    Response.json({ foods: [{ ...brandedHit, gtinUpc: '999' }, brandedHit] }),
): FetchLike {
  return (url, init) => {
    calls.fetch.push({ url, headers: init.headers });
    return Promise.resolve(respond());
  };
}

async function fixture(
  runtime: Partial<FoodCatalogRuntime> & {
    fetch?: FetchLike;
    withoutFdc?: boolean;
  } = {},
  enabled = true,
) {
  const calls: Calls = {
    search: [],
    get: [],
    brandedGet: [],
    brandedPut: [],
    fetch: [],
  };
  const { fetch, withoutFdc, ...rest } = runtime;
  const foodCatalog: FoodCatalogRuntime = {
    store: fakeStore(calls),
    ...(withoutFdc === true
      ? {}
      : { fdc: new FdcBrandedClient(fdcKey, fetch ?? fdcFetch(calls)) }),
    ...rest,
  };
  const app = await buildApp({
    config,
    authVerifier: verifier,
    store: new UnavailableSyncStore(),
    ...(enabled ? { foodCatalog } : {}),
  });
  return { app, calls };
}

void test('capability off: no food_catalog_v1 and no catalog routes', async (t) => {
  const { app } = await fixture({}, false);
  t.after(() => app.close());
  const discovery = (await app.inject({ url: '/.well-known/saker' })).json<{
    capabilities: string[];
  }>();
  assert.ok(!discovery.capabilities.includes('food_catalog_v1'));
  for (const url of [
    '/api/v1/foods/search?q=egg',
    '/api/v1/foods/171705',
    '/api/v1/foods/barcode/012345678905',
    '/api/v1/foods/catalog',
  ]) {
    const response = await app.inject({
      url,
      headers: { authorization: await bearer() },
    });
    assert.equal(response.statusCode, 404, url);
    assert.equal(
      response.json<{ error: { code: string } }>().error.code,
      'route_not_found',
    );
  }
});

void test('capability on: discovery and instance advertise food_catalog_v1', async (t) => {
  const { app } = await fixture();
  t.after(() => app.close());
  for (const url of ['/.well-known/saker', '/api/v1/instance']) {
    const body = (await app.inject({ url })).json<{ capabilities: string[] }>();
    assert.ok(body.capabilities.includes('food_catalog_v1'), url);
  }
});

void test('every catalog route requires a first-party Saker user', async (t) => {
  const { app, calls } = await fixture();
  t.after(() => app.close());
  const urls = [
    '/api/v1/foods/search?q=egg',
    '/api/v1/foods/171705',
    '/api/v1/foods/barcode/012345678905',
    '/api/v1/foods/catalog',
  ];
  for (const url of urls) {
    assert.equal((await app.inject({ url })).statusCode, 401, url);
    const forged = await app.inject({
      url,
      headers: { authorization: 'Bearer not-a-jwt' },
    });
    assert.equal(forged.statusCode, 401, url);
    const external = await app.inject({
      url,
      headers: {
        authorization: await bearer({
          client_id: 'external',
          saker_scopes: ['nutrition:read'],
        }),
      },
    });
    assert.equal(external.statusCode, 403, url);
  }
  assert.equal(
    calls.search.length + calls.get.length + calls.brandedGet.length,
    0,
  );
});

void test('website-delegated principals are refused on every catalog route', async (t) => {
  const calls: Calls = {
    search: [],
    get: [],
    brandedGet: [],
    brandedPut: [],
    fetch: [],
  };
  const app = await buildApp({
    config,
    authVerifier: {
      verifyBearerToken: () =>
        Promise.resolve({
          subject: owner,
          accessToken: 'delegated',
          delegation: {
            issuer: 'https://saker.fit/mcp',
            audience: 'https://saker.test/api/v1',
            clientId: 'saker_website',
          },
        }),
    },
    store: new UnavailableSyncStore(),
    foodCatalog: {
      store: fakeStore(calls),
      fdc: new FdcBrandedClient(fdcKey, fdcFetch(calls)),
    },
  });
  t.after(() => app.close());
  for (const url of [
    '/api/v1/foods/search?q=egg',
    '/api/v1/foods/171705',
    '/api/v1/foods/barcode/012345678905',
    '/api/v1/foods/catalog',
  ]) {
    const response = await app.inject({
      url,
      headers: { authorization: 'Bearer delegated-assertion' },
    });
    assert.equal(response.statusCode, 403, url);
    assert.equal(
      response.json<{ error: { code: string } }>().error.code,
      'insufficient_scope',
    );
  }
  assert.equal(
    calls.search.length + calls.get.length + calls.brandedGet.length,
    0,
  );
  assert.equal(calls.fetch.length, 0, 'no FDC budget spent');
  assert.equal(calls.fetch.length, 0);
});

void test('search validates input and returns catalog items only', async (t) => {
  const { app, calls } = await fixture();
  t.after(() => app.close());
  const authorization = await bearer();
  const ok = await app.inject({
    url: '/api/v1/foods/search?q=%20scrambled%20egg%20&limit=5&types=sr_legacy,survey_fndds',
    headers: { authorization },
  });
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(ok.json(), { items: [egg] });
  assert.equal(ok.headers['cache-control'], 'private, max-age=300');
  assert.deepEqual(calls.search, [
    ['scrambled egg', 5, ['sr_legacy', 'survey_fndds']],
  ]);
  await app.inject({
    url: '/api/v1/foods/search?q=egg',
    headers: { authorization },
  });
  assert.deepEqual(calls.search[1], ['egg', 10, null]);
  for (const query of [
    'q=e',
    'q=' + 'a'.repeat(101),
    'q=egg&limit=0',
    'q=egg&limit=26',
    'q=egg&limit=abc',
    'q=egg&types=branded',
    'q=egg&types=',
    'q=egg&extra=1',
    'q=egg&q=egg',
    '',
  ]) {
    const response = await app.inject({
      url: '/api/v1/foods/search?' + query,
      headers: { authorization },
    });
    assert.equal(response.statusCode, 400, query);
  }
  assert.equal(calls.search.length, 2);
  const broken = await app.inject({
    url: '/api/v1/foods/search?q=broken',
    headers: { authorization },
  });
  assert.equal(broken.statusCode, 500);
  assert.equal(
    broken.json<{ error: { code: string } }>().error.code,
    'invalid_catalog_response',
  );
});

void test('one food by catalog id; bare digits mean fdc:<id>', async (t) => {
  const { app, calls } = await fixture();
  t.after(() => app.close());
  const authorization = await bearer();
  const bare = await app.inject({
    url: '/api/v1/foods/172187',
    headers: { authorization },
  });
  assert.equal(bare.statusCode, 200);
  assert.deepEqual(bare.json(), { item: egg });
  const prefixed = await app.inject({
    url: '/api/v1/foods/fdc:172187',
    headers: { authorization },
  });
  assert.equal(prefixed.statusCode, 200);
  const missing = await app.inject({
    url: '/api/v1/foods/fdc:1',
    headers: { authorization },
  });
  assert.equal(missing.statusCode, 404);
  assert.equal(
    missing.json<{ error: { code: string } }>().error.code,
    'food_not_found',
  );
  for (const id of ['off:123', '0', 'fdc:', 'fdc:a%20b', '12345678901']) {
    const response = await app.inject({
      url: '/api/v1/foods/' + id,
      headers: { authorization },
    });
    assert.equal(response.statusCode, 400, id);
  }
  assert.deepEqual(calls.get, ['fdc:172187', 'fdc:172187', 'fdc:1']);
  assert.equal(catalogIdFromParam('171705'), 'fdc:171705');
  assert.equal(catalogIdFromParam('cnf:2091'), 'cnf:2091');
});

void test('barcode: cache miss proxies FDC with the server key, then caches', async (t) => {
  const { app, calls } = await fixture();
  t.after(() => app.close());
  const authorization = await bearer();
  const first = await app.inject({
    url: '/api/v1/foods/barcode/012345678905',
    headers: { authorization },
  });
  assert.equal(first.statusCode, 200);
  const body = first.json<{ item: Record<string, unknown>; cached: boolean }>();
  assert.equal(body.cached, false);
  assert.equal(body.item.catalog_id, 'fdc:2100001');
  assert.equal(body.item.gtin_upc, '00012345678905');
  assert.equal(body.item.data_type, 'branded');
  assert.equal(body.item.license, 'CC0-1.0');
  assert.equal(body.item.brand, 'EXAMPLE');
  assert.deepEqual(body.item.nutrients_per_100g, {
    calories: 450,
    protein_g: 20,
    sodium_g: 0.3,
  });
  assert.equal(calls.fetch.length, 1);
  const call = calls.fetch[0];
  assert.ok(call);
  const url = new URL(call.url);
  assert.equal(
    url.origin + url.pathname,
    'https://api.nal.usda.gov/fdc/v1/foods/search',
  );
  assert.equal(url.searchParams.get('query'), '012345678905');
  assert.equal(url.searchParams.get('dataType'), 'Branded');
  assert.ok(!call.url.includes(fdcKey), 'the FDC key never goes in the URL');
  assert.equal(call.headers['x-api-key'], fdcKey);
  assert.ok(
    !first.body.includes(fdcKey),
    'the FDC key never reaches the client',
  );
  assert.equal(calls.brandedPut.length, 1);
  assert.deepEqual(calls.brandedPut[0]?.slice(0, 2), [
    '00012345678905',
    2100001,
  ]);
  // GTIN-13/14 spellings of the same code hit the cache; FDC is not called again.
  const second = await app.inject({
    url: '/api/v1/foods/barcode/0012345678905',
    headers: { authorization },
  });
  assert.equal(second.statusCode, 200);
  assert.equal(second.json<{ cached: boolean }>().cached, true);
  assert.equal(calls.fetch.length, 1);
  for (const gtin of ['1234567', '123456789012345', '01234567890a']) {
    const response = await app.inject({
      url: '/api/v1/foods/barcode/' + gtin,
      headers: { authorization },
    });
    assert.equal(response.statusCode, 400, gtin);
  }
});

void test('barcode: FDC miss is 404 and remembered; FDC failure is 503', async (t) => {
  let mode: 'empty' | 'error' | 'throw' = 'empty';
  const calls0: Calls = {
    search: [],
    get: [],
    brandedGet: [],
    brandedPut: [],
    fetch: [],
  };
  const { app, calls } = await fixture({
    fetch: fdcFetch(calls0, () => {
      if (mode === 'throw') throw new TypeError('network');
      return mode === 'empty'
        ? Response.json({ foods: [] })
        : new Response('upstream', { status: 502 });
    }),
  });
  t.after(() => app.close());
  const authorization = await bearer();
  const miss = await app.inject({
    url: '/api/v1/foods/barcode/04000000000007',
    headers: { authorization },
  });
  assert.equal(miss.statusCode, 404);
  const again = await app.inject({
    url: '/api/v1/foods/barcode/04000000000007',
    headers: { authorization },
  });
  assert.equal(again.statusCode, 404);
  assert.equal(
    calls0.fetch.length,
    1,
    'a remembered miss does not spend FDC budget',
  );
  for (const failure of ['error', 'throw'] as const) {
    mode = failure;
    const response = await app.inject({
      url:
        '/api/v1/foods/barcode/0400000000001' +
        (failure === 'error' ? '4' : '5'),
      headers: { authorization },
    });
    assert.equal(response.statusCode, 503, failure);
    assert.equal(
      response.json<{ error: { code: string } }>().error.code,
      'catalog_upstream_unavailable',
    );
  }
  assert.equal(calls.brandedPut.length, 0);
});

void test('barcode without FDC_API_KEY serves the cache and is 503 on a miss', async (t) => {
  const { app } = await fixture({ withoutFdc: true });
  t.after(() => app.close());
  const response = await app.inject({
    url: '/api/v1/foods/barcode/012345678905',
    headers: { authorization: await bearer() },
  });
  assert.equal(response.statusCode, 503);
  assert.equal(
    response.json<{ error: { code: string } }>().error.code,
    'catalog_upstream_unavailable',
  );
});

void test('global FDC budget: at most 900 calls in any hour, then 503 with retry-after', async (t) => {
  let clock = 1_000_000;
  const budget = new HourlyBudget(900, () => clock);
  for (let i = 0; i < 900; i += 1) assert.equal(budget.tryTake(), true);
  assert.equal(budget.tryTake(), false);
  clock += 3_599_000;
  assert.equal(budget.tryTake(), false);
  assert.equal(budget.retryAfterSeconds(), 1);
  clock += 1000;
  assert.equal(budget.tryTake(), true);

  const exhausted = new HourlyBudget(1, () => clock);
  const { app, calls } = await fixture({ budget: exhausted, now: () => clock });
  t.after(() => app.close());
  const authorization = await bearer();
  assert.equal(
    (
      await app.inject({
        url: '/api/v1/foods/barcode/012345678905',
        headers: { authorization },
      })
    ).statusCode,
    200,
  );
  const blocked = await app.inject({
    url: '/api/v1/foods/barcode/04000000000021',
    headers: { authorization: await bearer({ sub: other }) },
  });
  assert.equal(blocked.statusCode, 503);
  assert.equal(blocked.headers['retry-after'], '3600');
  assert.equal(calls.fetch.length, 1, 'the budget is shared by every user');
  // Cache hits never spend budget.
  assert.equal(
    (
      await app.inject({
        url: '/api/v1/foods/barcode/012345678905',
        headers: { authorization },
      })
    ).statusCode,
    200,
  );
});

void test('per-user limit: 30 barcode lookups a minute, counted per account', async (t) => {
  const { app } = await fixture();
  t.after(() => app.close());
  const authorization = await bearer();
  for (let i = 0; i < 30; i += 1) {
    const response = await app.inject({
      url: '/api/v1/foods/barcode/012345678905',
      headers: { authorization },
    });
    assert.equal(response.statusCode, 200, String(i));
  }
  const limited = await app.inject({
    url: '/api/v1/foods/barcode/012345678905',
    headers: { authorization },
  });
  assert.equal(limited.statusCode, 429);
  assert.equal(
    limited.json<{ error: { code: string } }>().error.code,
    'rate_limited',
  );
  const otherUser = await app.inject({
    url: '/api/v1/foods/barcode/012345678905',
    headers: { authorization: await bearer({ sub: other }) },
  });
  assert.equal(otherUser.statusCode, 200);
});

void test('per-user limits on search (60), get (120) and catalog (10)', async (t) => {
  const { app } = await fixture({
    pack: {
      version: 'fdc-2026-11-08',
      url: 'https://saker.fit/catalog/fdc-2026-11-08/food_catalog_pack_v1.sqlite.gz',
      sha256: 'a'.repeat(64),
      bytes: 7_000_000,
    },
  });
  t.after(() => app.close());
  const authorization = await bearer();
  for (const [url, limit] of [
    ['/api/v1/foods/search?q=egg', 60],
    ['/api/v1/foods/172187', 120],
    ['/api/v1/foods/catalog', 10],
  ] as const) {
    for (let i = 0; i < limit; i += 1) {
      const response = await app.inject({ url, headers: { authorization } });
      assert.equal(response.statusCode, 200, `${url} #${String(i)}`);
    }
    assert.equal(
      (await app.inject({ url, headers: { authorization } })).statusCode,
      429,
      url,
    );
  }
});

void test('catalog manifest: 404 without a pack, the pack fields with one', async (t) => {
  const without = await fixture();
  t.after(() => without.app.close());
  const missing = await without.app.inject({
    url: '/api/v1/foods/catalog',
    headers: { authorization: await bearer() },
  });
  assert.equal(missing.statusCode, 404);
  assert.equal(
    missing.json<{ error: { code: string } }>().error.code,
    'catalog_pack_unavailable',
  );
  const pack = {
    version: 'fdc-2026-11-08',
    url: 'https://saker.fit/catalog/fdc-2026-11-08/food_catalog_pack_v1.sqlite.gz',
    sha256: 'b'.repeat(64),
    bytes: 6_543_210,
  };
  const withPack = await fixture({ pack });
  t.after(() => withPack.app.close());
  const response = await withPack.app.inject({
    url: '/api/v1/foods/catalog',
    headers: { authorization: await bearer() },
  });
  assert.equal(response.statusCode, 200);
  const body = response.json<Record<string, unknown>>();
  assert.deepEqual(
    {
      version: body.version,
      url: body.url,
      sha256: body.sha256,
      bytes: body.bytes,
    },
    pack,
  );
  assert.equal(body.license, 'CC0-1.0');
  assert.equal(body.format, 'food_catalog_pack_v1');
});

void test('settings: off by default, strict flag, secret key format, all-or-nothing pack', () => {
  assert.deepEqual(loadFoodCatalogSettings({}), { enabled: false });
  assert.deepEqual(
    loadFoodCatalogSettings({
      SAKER_FOOD_CATALOG_ENABLED: 'false',
      FDC_API_KEY: fdcKey,
    }),
    {
      enabled: false,
    },
  );
  assert.throws(() =>
    loadFoodCatalogSettings({ SAKER_FOOD_CATALOG_ENABLED: 'yes' }),
  );
  assert.deepEqual(
    loadFoodCatalogSettings({ SAKER_FOOD_CATALOG_ENABLED: 'true' }),
    {
      enabled: true,
    },
  );
  assert.throws(() =>
    loadFoodCatalogSettings({
      SAKER_FOOD_CATALOG_ENABLED: 'true',
      FDC_API_KEY: 'short',
    }),
  );
  const pack = {
    SAKER_FOOD_CATALOG_PACK_VERSION: 'fdc-2026-11-08',
    SAKER_FOOD_CATALOG_PACK_URL: 'https://saker.fit/catalog/pack.sqlite.gz',
    SAKER_FOOD_CATALOG_PACK_SHA256: 'c'.repeat(64),
    SAKER_FOOD_CATALOG_PACK_BYTES: '7000000',
  };
  assert.deepEqual(
    loadFoodCatalogSettings({
      SAKER_FOOD_CATALOG_ENABLED: 'true',
      FDC_API_KEY: fdcKey,
      ...pack,
    }),
    {
      enabled: true,
      fdcApiKey: fdcKey,
      pack: {
        version: 'fdc-2026-11-08',
        url: 'https://saker.fit/catalog/pack.sqlite.gz',
        sha256: 'c'.repeat(64),
        bytes: 7_000_000,
      },
    },
  );
  assert.throws(() =>
    loadFoodCatalogSettings({
      SAKER_FOOD_CATALOG_ENABLED: 'true',
      SAKER_FOOD_CATALOG_PACK_URL: pack.SAKER_FOOD_CATALOG_PACK_URL,
    }),
  );
  assert.throws(() =>
    loadFoodCatalogSettings({
      SAKER_FOOD_CATALOG_ENABLED: 'true',
      ...pack,
      SAKER_FOOD_CATALOG_PACK_URL: 'http://saker.fit/p',
    }),
  );
  assert.throws(() =>
    loadFoodCatalogSettings({
      SAKER_FOOD_CATALOG_ENABLED: 'true',
      ...pack,
      SAKER_FOOD_CATALOG_PACK_SHA256: 'xyz',
    }),
  );
});

void test('Postgres store calls only the four saker_semantic catalog functions', async () => {
  const sql: string[] = [];
  let fail: { code?: string } | undefined;
  const store = new PgFoodCatalogStore({
    query(text: string, values: unknown[]) {
      sql.push(text);
      assert.ok(Array.isArray(values));
      if (fail !== undefined)
        return Promise.reject(Object.assign(new Error('db'), fail));
      return Promise.resolve({ rows: [{ result: [egg] }] });
    },
  });
  assert.deepEqual(await store.search('egg', 10, null), [egg]);
  await store.get('fdc:172187');
  await store.brandedGet('00012345678905');
  await store.brandedPut('00012345678905', 1, { name: 'x' });
  assert.deepEqual(
    sql.map((text) => /saker_semantic\.(food_catalog_\w+)\(/.exec(text)?.[1]),
    [
      'food_catalog_search',
      'food_catalog_get',
      'food_catalog_branded_get',
      'food_catalog_branded_put',
    ],
  );
  fail = { code: '22023' };
  await assert.rejects(store.search('x', 1, null), { statusCode: 400 });
  fail = { code: '57014' };
  await assert.rejects(store.search('egg', 1, null), {
    statusCode: 503,
    code: 'catalog_unavailable',
  });
  assert.match(
    foodCatalogFunctionsQuery,
    /food_catalog_branded_put\(text,integer,jsonb\)/,
  );
});

void test('ODbL isolation: the catalog module never touches food_cache or Open Food Facts', () => {
  const code = readFileSync(
    new URL('../src/food-catalog.ts', import.meta.url),
    'utf8',
  )
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');
  assert.doesNotMatch(
    code,
    /food_cache|openfoodfacts|open_food_facts|world\.openfood/i,
  );
});

void test('branded normalisation: units checked, IU and unknown ids dropped, GTIN canonical', () => {
  assert.deepEqual(brandedNutrients(brandedHit.foodNutrients), {
    calories: 450,
    protein_g: 20,
    sodium_g: 0.3,
  });
  assert.deepEqual(
    brandedNutrients([
      { nutrient: { id: 1292, unitName: 'g' }, amount: 4 },
      { nutrient: { id: 1293, unitName: 'g' }, amount: 2 },
      { nutrientId: 1178, unitName: 'µg', value: 2.4 },
    ]),
    {
      fat_monounsaturated_g: 4,
      fat_polyunsaturated_g: 2,
      vitamin_b12_g: 0.0000024,
      fat_unsaturated_g: 6,
    },
  );
  assert.equal(canonicalGtin('012345678905'), '00012345678905');
  assert.equal(canonicalGtin('96385074'), '00000096385074');
  assert.equal(canonicalGtin('123'), null);
  assert.equal(fdcQueryForm('00012345678905'), '012345678905');
  assert.equal(fdcQueryForm('04006381333931'), '4006381333931');
  assert.equal(fdcQueryForm('14006381333938'), '14006381333938');
  const item = normalizeBrandedFood(brandedHit, '00012345678905');
  assert.ok(item);
  assert.deepEqual(item.portions, [
    {
      portion_id: null,
      seq: 1,
      amount: 1,
      unit: 'serving',
      modifier: null,
      description: '1 bar',
      gram_weight: 40,
    },
  ]);
  assert.equal(item.verified, false);
  assert.equal(item.source_version, 'FDC Branded 2026-10-29');
  assert.equal(
    normalizeBrandedFood({ ...brandedHit, foodNutrients: [] }, '1'),
    null,
  );
  assert.deepEqual(
    normalizeBrandedFood({ ...brandedHit, servingSizeUnit: 'ml' }, '1')
      ?.portions,
    [],
  );
});

const mapPath = new URL(
  '../../../scripts/catalog/fdc_nutrient_map.json',
  import.meta.url,
);
void test(
  'branded nutrient ids and units match the importer map',
  { skip: existsSync(mapPath) ? false : 'importer map not on this branch yet' },
  () => {
    const map = JSON.parse(readFileSync(mapPath, 'utf8')) as {
      nutrients: { column: string; sources: { id: number; unit: string }[] }[];
    };
    const expected = map.nutrients
      .filter((entry) => entry.sources.length > 0)
      .map((entry) => [
        entry.column,
        entry.sources.map((source) => [source.id, source.unit]),
      ]);
    assert.deepEqual(
      brandedNutrientMap.map(([key, sources]) => [
        key,
        sources.map(([id, unit]) => [id, unit]),
      ]),
      expected,
    );
  },
);
