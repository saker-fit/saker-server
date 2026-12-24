// Open Food Facts text search proxy for the app. Signed-in callers only.
//
// It also fills the shared food cache: the foods a search returns, and, for
// {"share_barcode": "..."}, one scanned product. The numbers are always the ones
// this server read from Open Food Facts, never numbers a phone sent.

import { withCors } from '../_shared/cors.ts';
import { BodyTooLargeError, readBodyText } from '../_shared/body.ts';
import { foodRowFromProduct } from './food_row.ts';

export const OFF_SEARCH_URL = 'https://search.openfoodfacts.org/search';
export const OFF_PRODUCT_URL = 'https://world.openfoodfacts.org/api/v2/product';
const OFF_FIELDS =
  'code,product_name,brands,nutriscore_grade,nova_group,' +
  'nutriments,serving_size,image_front_small_url,categories_tags';
const OFF_TIMEOUT_MS = 8000;
const DEFAULT_USER_AGENT = 'SakerApp/1.0 (dev@saker.fit)';

/** Longer queries are cut to this many characters before leaving Saker. */
export const MAX_QUERY_CHARS = 100;
/** Searches per account per minute, per function instance. */
export const SEARCHES_PER_MINUTE = 30;
/** Scanned products shared per account per minute, per function instance. */
export const SHARES_PER_MINUTE = 30;
const WINDOW_MS = 60 * 1000;
const MAX_TRACKED_ACCOUNTS = 5000;
/**
 * BE3-09: a token Supabase Auth refused is not sent to Auth again for this
 * long (per function instance), so junk tokens cost one Auth call each, not
 * one per request. Only hashes are kept.
 */
export const REFUSED_TOKEN_TTL_MS = 5 * 60 * 1000;
const MAX_REFUSED_TOKENS = 5000;

type OffSearchProduct = Record<string, unknown>;

export type FetchLike = (
  input: string,
  init: RequestInit & { signal?: AbortSignal },
) => Promise<Response>;

export interface OffTextSearchDeps {
  /**
   * Account id for a valid Supabase access token, null when Auth refuses the
   * token. Throws when Auth could not be asked (the token is not remembered).
   */
  authenticate(accessToken: string): Promise<string | null>;
  fetch?: FetchLike;
  userAgent?: string;
  now?: () => number;
  /**
   * Saker's own restaurant items (food_cache rows keyed 'rest:...') that
   * loosely match the query, as rows of public.search_restaurant_foods.
   * Best effort: a failure or a slow answer only drops these results.
   */
  searchRestaurants?(accessToken: string, query: string): Promise<unknown[]>;
  /** The shared food cache. Without it nothing is shared; search still works. */
  sharedFoods?: {
    /** False when everyone already has recent or approved numbers for it. */
    wants(barcode: string): Promise<boolean>;
    /** Stores food_cache rows for everyone. */
    store(rows: Record<string, unknown>[]): Promise<void>;
  };
  /** Keeps the function alive for work that outlives the response. */
  waitUntil?(work: Promise<unknown>): void;
}

const RESTAURANT_TIMEOUT_MS = 3000;
export const MAX_RESTAURANT_RESULTS = 20;

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

/**
 * One search_restaurant_foods row in the Open Food Facts product shape the
 * app already parses: exact per-serving numbers in *_serving, per-100 g
 * values where the chain publishes a serving weight. Returns null for a row
 * that is not a restaurant item.
 */
export function restaurantProductFromRow(row: unknown): OffSearchProduct | null {
  if (typeof row !== 'object' || row === null) return null;
  const r = row as Record<string, unknown>;
  const code = typeof r.barcode === 'string' ? r.barcode : '';
  const name = typeof r.name === 'string' ? r.name : '';
  if (!code.startsWith('rest:') || name === '') return null;
  const serving = typeof r.serving_nutrition === 'object' && r.serving_nutrition !== null
    ? r.serving_nutrition as Record<string, unknown>
    : {};
  const nutriments: Record<string, number> = {};
  const put = (key: string, value: unknown) => {
    const n = finiteNumber(value);
    if (n !== undefined) nutriments[key] = n;
  };
  put('energy-kcal_serving', serving.calories);
  put('proteins_serving', serving.protein_g);
  put('carbohydrates_serving', serving.carbs_g);
  put('fat_serving', serving.fat_g);
  put('fiber_serving', serving.fiber_g);
  put('sugars_serving', serving.sugar_g);
  put('energy-kcal_100g', r.calories_100g);
  put('proteins_100g', r.protein_100g);
  put('carbohydrates_100g', r.carbs_100g);
  put('fat_100g', r.fat_100g);
  put('fiber_100g', r.fiber_100g);
  put('sugars_100g', r.sugar_100g);
  put('sodium_100g', r.sodium_100g);
  return {
    code,
    product_name: name,
    brands: typeof r.brand === 'string' ? r.brand : undefined,
    nutriments,
    serving_size: typeof r.serving_description === 'string' ? r.serving_description : '1 serving',
    categories_tags: [],
  };
}

/**
 * Fixed-window counter per account. In memory, so each instance limits on
 * its own; it stops a single client from looping the endpoint, not a
 * distributed flood (the gateway and Open Food Facts limit that).
 */
export class AccountRateLimiter {
  #windows = new Map<string, { start: number; count: number }>();
  readonly limit: number;
  readonly now: () => number;

  constructor(limit: number, now: () => number = Date.now) {
    this.limit = limit;
    this.now = now;
  }

  take(account: string): boolean {
    const t = this.now();
    const current = this.#windows.get(account);
    if (!current || t - current.start >= WINDOW_MS) {
      if (!current && this.#windows.size >= MAX_TRACKED_ACCOUNTS) {
        for (const [key, value] of this.#windows) {
          if (t - value.start >= WINDOW_MS) this.#windows.delete(key);
        }
        if (this.#windows.size >= MAX_TRACKED_ACCOUNTS) {
          this.#windows.delete(this.#windows.keys().next().value!);
        }
      }
      this.#windows.set(account, { start: t, count: 1 });
      return true;
    }
    if (current.count >= this.limit) return false;
    current.count += 1;
    return true;
  }
}

/** Hashes of tokens Auth refused, with when; bounded and expiring. */
export class RefusedTokenCache {
  #refused = new Map<string, number>();
  readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  has(hash: string): boolean {
    const at = this.#refused.get(hash);
    if (at === undefined) return false;
    if (this.now() - at < REFUSED_TOKEN_TTL_MS) return true;
    this.#refused.delete(hash);
    return false;
  }

  add(hash: string) {
    if (this.#refused.size >= MAX_REFUSED_TOKENS) {
      const t = this.now();
      for (const [key, at] of this.#refused) {
        if (t - at >= REFUSED_TOKEN_TTL_MS) this.#refused.delete(key);
      }
      if (this.#refused.size >= MAX_REFUSED_TOKENS) {
        this.#refused.delete(this.#refused.keys().next().value!);
      }
    }
    this.#refused.set(hash, this.now());
  }
}

async function tokenHash(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function normalizeProducts(rawProducts: unknown): OffSearchProduct[] {
  if (!Array.isArray(rawProducts)) return [];

  return rawProducts
    .filter(
      (value): value is Record<string, unknown> =>
        typeof value === 'object' && value !== null,
    )
    .map((product) => ({
      code: product.code,
      product_name: product.product_name,
      brands: product.brands,
      nutriscore_grade: product.nutriscore_grade,
      nova_group: product.nova_group,
      nutriments:
        typeof product.nutriments === 'object' && product.nutriments !== null
          ? product.nutriments
          : {},
      serving_size: product.serving_size,
      image_front_small_url: product.image_front_small_url,
      categories_tags: Array.isArray(product.categories_tags)
        ? product.categories_tags
        : [],
    }));
}

/** Trimmed, lower-cased and cut to MAX_QUERY_CHARS code points. */
export function normalizeQuery(value: unknown): string {
  if (typeof value !== 'string') return '';
  return [...value.trim().toLowerCase()].slice(0, MAX_QUERY_CHARS).join('').trim();
}

function bearerToken(req: Request): string | null {
  const authorization = req.headers.get('Authorization')?.trim() ?? '';
  if (!authorization.toLowerCase().startsWith('bearer ')) return null;
  const token = authorization.slice(7).trim();
  return token.length > 0 && token.length <= 8192 ? token : null;
}

export function createOffTextSearchHandler(deps: OffTextSearchDeps) {
  const fetchImpl: FetchLike = deps.fetch ?? ((input, init) => fetch(input, init));
  const limiter = new AccountRateLimiter(SEARCHES_PER_MINUTE, deps.now);
  const shareLimiter = new AccountRateLimiter(SHARES_PER_MINUTE, deps.now);
  const refused = new RefusedTokenCache(deps.now);

  function jsonResponse(status: number, body: Record<string, unknown>): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  }

  /** Never rejects: restaurant results are an extra, not a dependency. */
  async function searchRestaurantProducts(
    accessToken: string,
    query: string,
  ): Promise<OffSearchProduct[]> {
    if (!deps.searchRestaurants) return [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const rows = await Promise.race([
        deps.searchRestaurants(accessToken, query),
        new Promise<unknown[]>((resolve) => {
          timer = setTimeout(() => resolve([]), RESTAURANT_TIMEOUT_MS);
        }),
      ]);
      if (!Array.isArray(rows)) return [];
      return rows
        .map(restaurantProductFromRow)
        .filter((product): product is OffSearchProduct => product !== null)
        .slice(0, MAX_RESTAURANT_RESULTS);
    } catch (_) {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  /** Never rejects: sharing is an extra, not part of the search. */
  async function storeShared(products: OffSearchProduct[]): Promise<boolean> {
    const rows = products.map(foodRowFromProduct).filter((row) => row !== null);
    if (!deps.sharedFoods || rows.length === 0) return false;
    try {
      await deps.sharedFoods.store(rows);
      return true;
    } catch (_) {
      return false;
    }
  }

  async function shareBarcode(account: string, value: unknown): Promise<Response> {
    const barcode = typeof value === 'string' ? value.trim() : '';
    if (!/^[0-9]{6,24}$/.test(barcode)) return jsonResponse(400, { error: 'invalid_barcode' });
    if (!shareLimiter.take(account)) return jsonResponse(429, { error: 'rate_limited' });
    try {
      if (!deps.sharedFoods || !(await deps.sharedFoods.wants(barcode))) {
        return jsonResponse(200, { shared: false });
      }
      const response = await fetchImpl(`${OFF_PRODUCT_URL}/${barcode}?fields=${OFF_FIELDS}`, {
        headers: {
          Accept: 'application/json',
          'User-Agent': deps.userAgent || DEFAULT_USER_AGENT,
        },
        redirect: 'error',
        signal: AbortSignal.timeout(OFF_TIMEOUT_MS),
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        if (response.status === 404) return jsonResponse(200, { shared: false });
        return jsonResponse(502, { error: 'off_unavailable' });
      }
      const product = (await response.json())?.product;
      const found = typeof product === 'object' && product !== null;
      return jsonResponse(200, {
        shared: found && await storeShared(normalizeProducts([{ code: barcode, ...product }])),
      });
    } catch (_) {
      return jsonResponse(502, { error: 'off_unavailable' });
    }
  }

  return withCors(async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') {
      return jsonResponse(405, { error: 'method_not_allowed' });
    }

    const token = bearerToken(req);
    let account: string | null = null;
    if (token) {
      const hash = await tokenHash(token);
      if (!refused.has(hash)) {
        try {
          account = await deps.authenticate(token);
          if (!account) refused.add(hash);
        } catch (_) {
          // Auth could not be asked (outage, Auth rate limit, not configured):
          // remember nothing, and answer 503 so the app does not treat a
          // valid session as signed out (BE4-02).
          return jsonResponse(503, { error: 'auth_unavailable' });
        }
      }
    }
    if (!account) {
      return jsonResponse(401, { error: 'unauthorized' });
    }

    let payload: { query?: unknown; share_barcode?: unknown };
    try {
      payload = JSON.parse(await readBodyText(req, 16 * 1024));
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        return jsonResponse(413, { error: 'too_large' });
      }
      return jsonResponse(400, { error: 'invalid_json' });
    }

    if (payload?.share_barcode !== undefined) {
      return shareBarcode(account, payload.share_barcode);
    }
    if (!limiter.take(account)) {
      return jsonResponse(429, { error: 'rate_limited' });
    }

    const query = normalizeQuery(payload?.query);
    if (query.length < 2) {
      return jsonResponse(400, { error: 'query_too_short' });
    }

    const params = new URLSearchParams({
      q: query,
      fields: OFF_FIELDS,
      page_size: '24',
      page: '1',
    });

    const restaurants = searchRestaurantProducts(token!, query);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), OFF_TIMEOUT_MS);

    try {
      const response = await fetchImpl(`${OFF_SEARCH_URL}?${params.toString()}`, {
        headers: {
          Accept: 'application/json',
          'User-Agent': deps.userAgent || DEFAULT_USER_AGENT,
        },
        redirect: 'error',
        signal: controller.signal,
      });

      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        const own = await restaurants;
        if (own.length > 0) return jsonResponse(200, { products: own });
        const status = response.status === 429 ? 429 : 502;
        return jsonResponse(status, {
          error: response.status === 429 ? 'rate_limited' : 'off_unavailable',
          status: response.status,
        });
      }

      const data = await response.json();
      const rawProducts = Array.isArray(data?.products)
        ? data.products
        : Array.isArray(data?.hits)
        ? data.hits
        : [];

      const own = await restaurants;
      const ownCodes = new Set(own.map((product) => product.code));
      const off = normalizeProducts(rawProducts).filter(
        (product) => !ownCodes.has(product.code),
      );
      const sharing = storeShared(off);
      if (deps.waitUntil) deps.waitUntil(sharing);
      else await sharing;
      return jsonResponse(200, { products: [...own, ...off] });
    } catch (_) {
      // Upstream exception text (host names, TLS details) stays here.
      const own = await restaurants;
      if (own.length > 0) return jsonResponse(200, { products: own });
      return jsonResponse(502, { error: 'off_unavailable' });
    } finally {
      clearTimeout(timeout);
    }
  });
}
