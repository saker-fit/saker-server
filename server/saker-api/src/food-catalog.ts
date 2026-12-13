// NUT-03b verified food catalog (docs/nutrition/NUT-03_VERIFIED_FOOD_CATALOG.md section 3b).
//
// Routes, registered only when SAKER_FOOD_CATALOG_ENABLED=true and the restricted
// saker_semantic database answers the catalog functions; discovery then advertises
// food_catalog_v1:
//   GET /api/v1/foods/search?q=&limit=&types=   per user 60/min
//   GET /api/v1/foods/:catalogId                per user 120/min (bare digits mean fdc:<id>)
//   GET /api/v1/foods/barcode/:gtin             per user 30/min; FDC calls at most 900 per hour
//   GET /api/v1/foods/catalog                   per user 10/min (device pack manifest)
// Every route needs an authenticated first-party Saker user (no delegated or external token). Reads go only through the four
// saker_semantic.food_catalog_* functions: never food_cache, never Open Food Facts (ODbL).
// USDA Branded lookups use the server-held FDC_API_KEY, which never reaches a client.
import { Pool } from 'pg';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthVerifier } from './auth.js';
import {
  restrictedSemanticRoleQuery,
  type SemanticRoleCheck,
  warnIfSemanticRoleReachesNet,
} from './connect-store.js';
import { semanticDatabaseOptions } from './connect-runtime.js';
import { ApiError } from './errors.js';
import { requireFirstParty } from './permissions.js';
import { authenticateRequest } from './request-auth.js';

export const foodCatalogCapability = 'food_catalog_v1';
export const fdcHourlyBudget = 900;
export const fdcSearchUrl = 'https://api.nal.usda.gov/fdc/v1/foods/search';
export const foodCatalogAttribution =
  'USDA FoodData Central (public domain, CC0 1.0). U.S. Department of Agriculture, Agricultural Research Service. fdc.nal.usda.gov';
const dataTypes = ['foundation', 'sr_legacy', 'survey_fndds'] as const;
const catalogIdPattern = /^(fdc|cnf|cofid|ausnut):[0-9A-Za-z_-]{1,40}$/;
const fdcTimeoutMilliseconds = 4000;
const notFoundTtlMilliseconds = 24 * 60 * 60 * 1000;
const maximumNotFoundEntries = 5000;

// ---------------------------------------------------------------------------
// Storage seam

export interface FoodCatalogStore {
  search(
    query: string,
    limit: number,
    types: readonly string[] | null,
  ): Promise<unknown>;
  get(catalogId: string): Promise<unknown>;
  brandedGet(gtin: string): Promise<unknown>;
  brandedPut(
    gtin: string,
    fdcId: number,
    payload: Record<string, unknown>,
  ): Promise<unknown>;
}

interface Queryable {
  query(
    text: string,
    values: unknown[],
  ): Promise<{ rows: Record<string, unknown>[] }>;
}

/** Calls only the four saker_semantic.food_catalog_* functions (migration 20261108140000). */
export class PgFoodCatalogStore implements FoodCatalogStore {
  public constructor(private readonly db: Queryable) {}
  public search(
    query: string,
    limit: number,
    types: readonly string[] | null,
  ): Promise<unknown> {
    return this.#one(
      'select saker_semantic.food_catalog_search($1,$2,$3::text[]) as result',
      [query, limit, types],
    );
  }
  public get(catalogId: string): Promise<unknown> {
    return this.#one('select saker_semantic.food_catalog_get($1) as result', [
      catalogId,
    ]);
  }
  public brandedGet(gtin: string): Promise<unknown> {
    return this.#one(
      'select saker_semantic.food_catalog_branded_get($1) as result',
      [gtin],
    );
  }
  public brandedPut(
    gtin: string,
    fdcId: number,
    payload: Record<string, unknown>,
  ): Promise<unknown> {
    return this.#one(
      'select saker_semantic.food_catalog_branded_put($1,$2,$3::jsonb) as result',
      [gtin, fdcId, JSON.stringify(payload)],
    );
  }
  async #one(text: string, values: unknown[]): Promise<unknown> {
    try {
      const result = await this.db.query(text, values);
      return result.rows[0]?.result ?? null;
    } catch (error) {
      if ((error as { code?: unknown }).code === '22023') throw invalid();
      throw catalogUnavailable();
    }
  }
}

export const foodCatalogFunctionsQuery = `select ${[
  'saker_semantic.food_catalog_search(text,integer,text[])',
  'saker_semantic.food_catalog_get(text)',
  'saker_semantic.food_catalog_branded_get(text)',
  'saker_semantic.food_catalog_branded_put(text,integer,jsonb)',
]
  .map(
    (signature) =>
      `has_function_privilege(current_user,'${signature}','EXECUTE')`,
  )
  .join(' and ')} as ready`;

/** Opens the restricted saker_semantic pool and checks the role and the catalog functions. */
export async function createPgFoodCatalogStore(
  databaseUrl: string | undefined,
  primaryIssuer?: URL,
): Promise<{ store: PgFoodCatalogStore; close: () => Promise<void> }> {
  const pool = new Pool({
    ...semanticDatabaseOptions(databaseUrl, primaryIssuer),
    max: 3,
  });
  pool.on('error', () => {
    /* Request errors are sanitized; never log driver messages. */
  });
  try {
    const role = await pool.query<SemanticRoleCheck>(
      restrictedSemanticRoleQuery,
    );
    warnIfSemanticRoleReachesNet(role.rows[0]);
    const functions = await pool.query<{ ready: boolean }>(
      foodCatalogFunctionsQuery,
    );
    if (role.rows[0]?.safe !== true || functions.rows[0]?.ready !== true)
      throw new Error('Unsafe or missing catalog');
  } catch {
    await pool.end();
    throw new Error('Food catalog database is unavailable');
  }
  return { store: new PgFoodCatalogStore(pool), close: () => pool.end() };
}

// ---------------------------------------------------------------------------
// Settings

export interface FoodCatalogPack {
  readonly version: string;
  readonly url: string;
  readonly sha256: string;
  readonly bytes: number;
}

export interface FoodCatalogSettings {
  readonly enabled: boolean;
  readonly fdcApiKey?: string;
  readonly pack?: FoodCatalogPack;
}

export function loadFoodCatalogSettings(
  env: NodeJS.ProcessEnv = process.env,
): FoodCatalogSettings {
  const flag = env.SAKER_FOOD_CATALOG_ENABLED;
  if (flag !== undefined && flag !== 'true' && flag !== 'false')
    throw new Error('SAKER_FOOD_CATALOG_ENABLED must be true or false.');
  if (flag !== 'true') return Object.freeze({ enabled: false });
  const key = env.FDC_API_KEY?.trim();
  if (key !== undefined && key !== '' && !/^[A-Za-z0-9]{20,64}$/.test(key))
    throw new Error('FDC_API_KEY is malformed.');
  const packValues = {
    version: env.SAKER_FOOD_CATALOG_PACK_VERSION?.trim(),
    url: env.SAKER_FOOD_CATALOG_PACK_URL?.trim(),
    sha256: env.SAKER_FOOD_CATALOG_PACK_SHA256?.trim(),
    bytes: env.SAKER_FOOD_CATALOG_PACK_BYTES?.trim(),
  };
  const given = Object.values(packValues).filter((value) => value);
  let pack: FoodCatalogPack | undefined;
  if (given.length > 0) {
    if (given.length !== 4)
      throw new Error('Set all four SAKER_FOOD_CATALOG_PACK_* values or none.');
    let url: URL;
    try {
      url = new URL(packValues.url ?? '');
    } catch {
      throw new Error('SAKER_FOOD_CATALOG_PACK_URL must be an https URL.');
    }
    if (url.protocol !== 'https:' || url.username || url.password || url.hash)
      throw new Error('SAKER_FOOD_CATALOG_PACK_URL must be an https URL.');
    const version = packValues.version ?? '';
    const sha256 = packValues.sha256 ?? '';
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(version))
      throw new Error('SAKER_FOOD_CATALOG_PACK_VERSION is malformed.');
    if (!/^[0-9a-f]{64}$/.test(sha256))
      throw new Error('SAKER_FOOD_CATALOG_PACK_SHA256 must be 64 hex digits.');
    const bytes = Number(packValues.bytes);
    if (
      !/^[1-9][0-9]{0,9}$/.test(packValues.bytes ?? '') ||
      bytes > 200_000_000
    )
      throw new Error('SAKER_FOOD_CATALOG_PACK_BYTES is malformed.');
    pack = Object.freeze({
      version,
      url: url.toString(),
      sha256,
      bytes,
    });
  }
  return Object.freeze({
    enabled: true,
    ...(key ? { fdcApiKey: key } : {}),
    ...(pack ? { pack } : {}),
  });
}

// ---------------------------------------------------------------------------
// FDC Branded proxy

/** Sliding one-hour window: never more than `limit` calls in any 60 minutes. */
export class HourlyBudget {
  readonly #calls: number[] = [];
  public constructor(
    private readonly limit: number,
    private readonly now: () => number,
  ) {}
  public tryTake(): boolean {
    const cutoff = this.now() - 3_600_000;
    let first = this.#calls[0];
    while (first !== undefined && first <= cutoff) {
      this.#calls.shift();
      first = this.#calls[0];
    }
    if (this.#calls.length >= this.limit) return false;
    this.#calls.push(this.now());
    return true;
  }
  public retryAfterSeconds(): number {
    const oldest = this.#calls[0];
    if (oldest === undefined) return 1;
    return Math.max(1, Math.ceil((oldest + 3_600_000 - this.now()) / 1000));
  }
}

// FDC nutrient id -> [Saker key, factor to storage units]; the same ids and factors as
// scripts/catalog/fdc_nutrient_map.json (a test keeps them in step).
export const brandedNutrientMap: readonly (readonly [
  string,
  readonly (readonly [number, string])[],
])[] = [
  [
    'calories',
    [
      [1008, 'kcal'],
      [2048, 'kcal'],
      [2047, 'kcal'],
    ],
  ],
  ['protein_g', [[1003, 'g']]],
  ['fat_g', [[1004, 'g']]],
  ['carbs_g', [[1005, 'g']]],
  ['fiber_g', [[1079, 'g']]],
  [
    'sugar_g',
    [
      [2000, 'g'],
      [1063, 'g'],
    ],
  ],
  ['added_sugar_g', [[1235, 'g']]],
  ['fat_saturated_g', [[1258, 'g']]],
  ['fat_monounsaturated_g', [[1292, 'g']]],
  ['fat_polyunsaturated_g', [[1293, 'g']]],
  [
    'fat_trans_monoenoic_g',
    [
      [1329, 'g'],
      [1257, 'g'],
    ],
  ],
  ['cholesterol_g', [[1253, 'mg']]],
  ['sodium_g', [[1093, 'mg']]],
  ['potassium_g', [[1092, 'mg']]],
  ['calcium_g', [[1087, 'mg']]],
  ['iron_g', [[1089, 'mg']]],
  ['magnesium_g', [[1090, 'mg']]],
  ['phosphorus_g', [[1091, 'mg']]],
  ['zinc_g', [[1095, 'mg']]],
  ['copper_g', [[1098, 'mg']]],
  ['manganese_g', [[1101, 'mg']]],
  ['selenium_g', [[1103, 'ug']]],
  ['iodine_g', [[1100, 'ug']]],
  ['chromium_g', [[1096, 'ug']]],
  ['molybdenum_g', [[1102, 'ug']]],
  ['chloride_g', [[1088, 'mg']]],
  ['vitamin_a_g', [[1106, 'ug']]],
  ['vitamin_c_g', [[1162, 'mg']]],
  ['vitamin_d_g', [[1114, 'ug']]],
  ['vitamin_e_g', [[1109, 'mg']]],
  ['vitamin_k_g', [[1185, 'ug']]],
  ['b1_thiamine_g', [[1165, 'mg']]],
  ['b2_riboflavin_g', [[1166, 'mg']]],
  ['b3_niacin_g', [[1167, 'mg']]],
  ['b5_pantothenic_acid_g', [[1170, 'mg']]],
  ['b6_pyridoxine_g', [[1175, 'mg']]],
  ['b7_biotin_g', [[1176, 'ug']]],
  [
    'b9_folate_g',
    [
      [1190, 'ug'],
      [1177, 'ug'],
    ],
  ],
  ['vitamin_b12_g', [[1178, 'ug']]],
  ['choline_g', [[1180, 'mg']]],
  ['caffeine_g', [[1057, 'mg']]],
  ['water_g', [[1051, 'g']]],
];
const unitFactors: Readonly<Record<string, number>> = {
  kcal: 1,
  g: 1,
  mg: 0.001,
  ug: 0.000001,
};

function normalizeUnit(value: unknown): string {
  const unit = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return ['ug', 'µg', 'μg', 'mcg'].includes(unit) ? 'ug' : unit;
}

function round(value: number): number {
  return Number(value.toPrecision(6));
}

/** FDC Branded foodNutrients (per 100 g or ml) -> Saker keys; unknown or mismatched units are dropped. */
export function brandedNutrients(
  foodNutrients: unknown,
): Record<string, number> {
  const values = new Map<number, number>();
  const units = new Map<number, string>();
  if (Array.isArray(foodNutrients)) {
    for (const raw of foodNutrients as unknown[]) {
      const item = asRecord(raw);
      const nested = asRecord(item.nutrient);
      const id = Number(item.nutrientId ?? nested.id);
      const value = Number(item.value ?? item.amount);
      if (!Number.isSafeInteger(id) || !Number.isFinite(value) || value < 0)
        continue;
      if (!values.has(id)) {
        values.set(id, value);
        units.set(id, normalizeUnit(item.unitName ?? nested.unitName));
      }
    }
  }
  const out: Record<string, number> = {};
  for (const [key, sources] of brandedNutrientMap) {
    const source = sources.find(
      ([id, unit]) => values.has(id) && units.get(id) === unit,
    );
    const value = source === undefined ? undefined : values.get(source[0]);
    const factor = source === undefined ? undefined : unitFactors[source[1]];
    if (value !== undefined && factor !== undefined)
      out[key] = round(value * factor);
  }
  const mono = out.fat_monounsaturated_g;
  const poly = out.fat_polyunsaturated_g;
  if (mono !== undefined && poly !== undefined)
    out.fat_unsaturated_g = round(mono + poly);
  return out;
}

/** GTIN-14 -> the form FDC Branded usually stores: 12-digit UPC-A, else 13-digit EAN, else 14. */
export function fdcQueryForm(gtin14: string): string {
  if (gtin14.startsWith('00')) return gtin14.slice(2);
  if (gtin14.startsWith('0')) return gtin14.slice(1);
  return gtin14;
}

export function canonicalGtin(value: string): string | null {
  if (!/^[0-9]{8,14}$/.test(value)) return null;
  return value.padStart(14, '0');
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  return trimmed === '' ? null : trimmed.slice(0, max);
}

/** One FDC Branded search hit -> the cached, client-facing item (CC0, no OFF fields). */
export function normalizeBrandedFood(
  food: Record<string, unknown>,
  gtin: string,
): Record<string, unknown> | null {
  const fdcId = Number(food.fdcId);
  const name = text(food.description, 300);
  if (!Number.isSafeInteger(fdcId) || fdcId <= 0 || name === null) return null;
  const nutrients = brandedNutrients(food.foodNutrients);
  if (Object.keys(nutrients).length === 0) return null;
  const servingSize = Number(food.servingSize);
  const servingUnit = normalizeUnit(food.servingSizeUnit);
  const grams =
    Number.isFinite(servingSize) &&
    servingSize > 0 &&
    servingSize <= 5000 &&
    (servingUnit === 'g' || servingUnit === 'grm')
      ? servingSize
      : null;
  const household = text(food.householdServingFullText, 200);
  const portions =
    grams === null
      ? []
      : [
          {
            portion_id: null,
            seq: 1,
            amount: 1,
            unit: 'serving',
            modifier: null,
            description: household ?? `${String(round(grams))} g`,
            gram_weight: round(grams),
          },
        ];
  const published = text(food.publishedDate, 40);
  return {
    catalog_id: `fdc:${String(fdcId)}`,
    fdc_id: fdcId,
    gtin_upc: gtin,
    name,
    brand: text(food.brandName, 200) ?? text(food.brandOwner, 200),
    data_type: 'branded',
    category: text(food.brandedFoodCategory ?? food.foodCategory, 200),
    verified: false,
    license: 'CC0-1.0',
    source_version:
      published === null ? 'FDC Branded' : `FDC Branded ${published}`,
    nutrients_per_100g: nutrients,
    density_g_per_ml: null,
    portions,
    default_portion_id: null,
  };
}

export type FetchLike = (
  input: string,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<Response>;

export class FdcBrandedClient {
  public constructor(
    private readonly apiKey: string,
    private readonly fetch: FetchLike,
  ) {}
  /** Branded result for this GTIN, null when FDC has none; throws on upstream failure. */
  public async lookup(gtin: string): Promise<Record<string, unknown> | null> {
    const url = new URL(fdcSearchUrl);
    url.searchParams.set('query', fdcQueryForm(gtin));
    url.searchParams.set('dataType', 'Branded');
    url.searchParams.set('pageSize', '10');
    let response: Response;
    try {
      // The key travels in a header, never in the URL, so proxies and logs never see it.
      response = await this.fetch(url.toString(), {
        headers: { accept: 'application/json', 'x-api-key': this.apiKey },
        signal: AbortSignal.timeout(fdcTimeoutMilliseconds),
      });
    } catch {
      throw upstreamUnavailable();
    }
    if (!response.ok) throw upstreamUnavailable();
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw upstreamUnavailable();
    }
    const foods = asRecord(body).foods;
    if (!Array.isArray(foods)) throw upstreamUnavailable();
    const wanted = gtin.replace(/^0+/, '');
    for (const raw of foods as unknown[]) {
      const food = asRecord(raw);
      const code = typeof food.gtinUpc === 'string' ? food.gtinUpc.trim() : '';
      if (!/^[0-9]{6,14}$/.test(code) || code.replace(/^0+/, '') !== wanted)
        continue;
      const item = normalizeBrandedFood(food, gtin);
      if (item !== null) return item;
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// Routes

export interface FoodCatalogRuntime {
  readonly store: FoodCatalogStore;
  readonly fdc?: FdcBrandedClient;
  readonly pack?: FoodCatalogPack;
  readonly now?: () => number;
  /** Shared FDC call budget; defaults to 900 calls in any hour. */
  readonly budget?: HourlyBudget;
}

function invalid(): ApiError {
  return new ApiError(
    400,
    'invalid_request',
    'permanent_request',
    'The request is malformed or contains invalid fields.',
  );
}
function notFound(code = 'food_not_found'): ApiError {
  return new ApiError(
    404,
    code,
    'permanent_request',
    'No matching food was found.',
  );
}
function catalogUnavailable(): ApiError {
  return new ApiError(
    503,
    'catalog_unavailable',
    'retryable_transport',
    'The food catalog is temporarily unavailable.',
  );
}
function upstreamUnavailable(retryAfterSeconds?: number): ApiError {
  return new ApiError(
    503,
    'catalog_upstream_unavailable',
    'retryable_transport',
    'Branded food lookup is temporarily unavailable.',
    retryAfterSeconds === undefined ? {} : { retryAfterSeconds },
  );
}
function invalidStoreResponse(): ApiError {
  return new ApiError(
    500,
    'invalid_catalog_response',
    'unexpected',
    'The food catalog returned an invalid response.',
  );
}

function queryRecord(
  value: unknown,
  allowed: readonly string[],
): Record<string, string> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw invalid();
  const entries = Object.entries(value as Record<string, unknown>);
  if (
    entries.some(
      ([key, item]) =>
        !allowed.includes(key) || typeof item !== 'string' || item.length > 512,
    )
  )
    throw invalid();
  return Object.fromEntries(entries) as Record<string, string>;
}

function isItem(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).catalog_id === 'string' &&
    typeof (value as Record<string, unknown>).name === 'string' &&
    (value as Record<string, unknown>).license !== undefined
  );
}

export function catalogIdFromParam(value: string): string {
  const id = /^[1-9][0-9]{0,9}$/.test(value) ? `fdc:${value}` : value;
  if (!catalogIdPattern.test(id)) throw invalid();
  return id;
}

export function registerFoodCatalogRoutes(
  app: FastifyInstance,
  options: { authVerifier: AuthVerifier; foodCatalog: FoodCatalogRuntime },
): void {
  const runtime = options.foodCatalog;
  const now = runtime.now ?? (() => Date.now());
  const budget = runtime.budget ?? new HourlyBudget(fdcHourlyBudget, now);
  const recentMisses = new Map<string, number>();
  const auth = async (request: FastifyRequest) => {
    const principal = await authenticateRequest(request, options.authVerifier);
    // First-party only: website delegation and external OAuth tokens are refused,
    // since these routes check no delegated grant and spend the shared FDC budget.
    requireFirstParty(principal);
    return principal;
  };
  const route = (max: number) => ({
    config: {
      sakerAuthenticated: true,
      rateLimit: { max, timeWindow: '1 minute' },
    },
  });

  app.get('/api/v1/foods/search', route(60), async (request, reply) => {
    await auth(request);
    const query = queryRecord(request.query, ['q', 'limit', 'types']);
    const q = (query.q ?? '').trim();
    if (q.length < 2 || q.length > 100) throw invalid();
    if (query.limit !== undefined && !/^[1-9][0-9]?$/.test(query.limit))
      throw invalid();
    const limit = query.limit === undefined ? 10 : Number(query.limit);
    if (limit > 25) throw invalid();
    let types: string[] | null = null;
    if (query.types !== undefined) {
      types = [...new Set(query.types.split(','))];
      if (
        types.length === 0 ||
        types.some((type) => !(dataTypes as readonly string[]).includes(type))
      )
        throw invalid();
    }
    const result = await runtime.store.search(q, limit, types);
    if (
      !Array.isArray(result) ||
      result.length > limit ||
      !result.every(isItem)
    )
      throw invalidStoreResponse();
    void reply.header('cache-control', 'private, max-age=300');
    return { items: result };
  });

  app.get('/api/v1/foods/catalog', route(10), async (request, reply) => {
    await auth(request);
    queryRecord(request.query, []);
    if (runtime.pack === undefined) throw notFound('catalog_pack_unavailable');
    void reply.header('cache-control', 'private, max-age=300');
    return {
      format: 'food_catalog_pack_v1',
      version: runtime.pack.version,
      url: runtime.pack.url,
      sha256: runtime.pack.sha256,
      bytes: runtime.pack.bytes,
      license: 'CC0-1.0',
      attribution: foodCatalogAttribution,
    };
  });

  app.get<{ Params: { gtin: string } }>(
    '/api/v1/foods/barcode/:gtin',
    route(30),
    async (request, reply) => {
      await auth(request);
      queryRecord(request.query, []);
      const gtin = canonicalGtin(request.params.gtin);
      if (gtin === null) throw invalid();
      void reply.header('cache-control', 'private, max-age=300');
      // Generic FDC foods carry no GTIN, so the lookup starts at the branded cache.
      const cached = await runtime.store.brandedGet(gtin);
      if (cached !== null) {
        const payload = (cached as { payload?: unknown }).payload;
        if (!isItem(payload)) throw invalidStoreResponse();
        return { item: payload, cached: true };
      }
      const missedAt = recentMisses.get(gtin);
      if (missedAt !== undefined && now() - missedAt < notFoundTtlMilliseconds)
        throw notFound();
      if (runtime.fdc === undefined) throw upstreamUnavailable();
      if (!budget.tryTake())
        throw upstreamUnavailable(budget.retryAfterSeconds());
      const item = await runtime.fdc.lookup(gtin);
      if (item === null) {
        if (recentMisses.size >= maximumNotFoundEntries) {
          const oldest = recentMisses.keys().next().value;
          if (oldest !== undefined) recentMisses.delete(oldest);
        }
        recentMisses.set(gtin, now());
        throw notFound();
      }
      try {
        await runtime.store.brandedPut(gtin, item.fdc_id as number, item);
      } catch {
        request.log.warn(
          { code: 'branded_cache_write_failed' },
          'Branded cache write failed',
        );
      }
      return { item, cached: false };
    },
  );

  app.get<{ Params: { catalogId: string } }>(
    '/api/v1/foods/:catalogId',
    route(120),
    async (request, reply) => {
      await auth(request);
      queryRecord(request.query, []);
      const id = catalogIdFromParam(request.params.catalogId);
      const item = await runtime.store.get(id);
      if (item === null) throw notFound();
      if (!isItem(item) || item.catalog_id !== id) throw invalidStoreResponse();
      void reply.header('cache-control', 'private, max-age=300');
      return { item };
    },
  );
}
