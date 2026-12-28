import {
  array,
  weightDecoder,
  workoutDecoder,
  workoutDetailDecoder,
  plannerDecoder,
  recoveryDecoder,
  nutritionDecoder,
  meDecoder,
  contextDecoder,
  healthSummaryDecoder,
  healthActivityDecoder,
  programDecoder,
  routineDecoder,
  foodLogDecoder,
  waterDecoder,
  fastingDecoder,
  type Decoder,
  type TrainingContext,
} from '../client/src/contracts.js';
import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthVerifier } from './auth.js';
import { authenticateRequest } from './request-auth.js';
import type { SakerApiConfig } from './config.js';
import { ApiError, authenticationRequired } from './errors.js';
import {
  requirePermission,
  sakerPermissions,
  type SakerPermission,
} from './permissions.js';
import type { AuthenticatedPrincipal } from './protocol.js';
import type { PostgrestRpc } from './postgrest-rpc.js';

export const semanticCapabilities = [
  'profile_read_v1',
  'weight_read_v1',
  'nutrition_summary_v1',
  'workouts_read_v1',
  'planner_read_v1',
  'recovery_read_v1',
] as const;
// Advertised only with SAKER_AI_READS_ENABLED, once the database has the
// 20261107120020 read resources.
export const aiReadCapabilities = [
  'context_read_v1',
  'health_read_v1',
  'programs_read_v1',
  'routines_read_v1',
  'food_logs_read_v1',
  'water_read_v1',
  'fasting_read_v1',
] as const;
type Window = 'instant' | 'civil' | 'summary' | 'cursor' | 'none';
interface ResourceSpec {
  readonly path: string;
  readonly permission: SakerPermission;
  readonly window: Window;
  readonly decode: Decoder<unknown>;
  readonly ai: boolean;
}
function spec(
  path: string,
  permission: SakerPermission,
  window: Window,
  decode: Decoder<unknown>,
  ai = false,
): ResourceSpec {
  return { path: '/api/v1/' + path, permission, window, decode, ai };
}
const resources = {
  weight: spec('weight', 'weight:read', 'instant', weightDecoder),
  nutrition: spec(
    'nutrition/summary',
    'nutrition:read',
    'summary',
    nutritionDecoder,
  ),
  workouts: spec('workouts', 'workouts:read', 'instant', workoutDecoder),
  planner: spec('planner', 'planner:read', 'civil', plannerDecoder),
  recovery: spec('recovery', 'recovery:read', 'instant', recoveryDecoder),
  context: spec('context', 'profile:read', 'none', contextDecoder, true),
  health: spec('health', 'health:read', 'civil', healthSummaryDecoder, true),
  health_activities: spec(
    'health_activities',
    'health:read',
    'instant',
    healthActivityDecoder,
    true,
  ),
  programs: spec('programs', 'planner:read', 'cursor', programDecoder, true),
  routines: spec('routines', 'workouts:read', 'cursor', routineDecoder, true),
  food_logs: spec(
    'food_logs',
    'nutrition:read',
    'instant',
    foodLogDecoder,
    true,
  ),
  water: spec('water', 'nutrition:read', 'instant', waterDecoder, true),
  fasting: spec('fasting', 'nutrition:read', 'instant', fastingDecoder, true),
};
export type SemanticResource = keyof typeof resources;

// Garmin data is left out of these reads unless the Saker app's own AI asks for it with
// include_garmin=true on a first-party session (owner decision, December 20, 2026; Garmin
// developer agreement 15.11). Delegated and external tokens (Connect AI), the website
// assistant and older app builds never get it.
const garminResources = new Set<SemanticResource>([
  'health',
  'health_activities',
]);
const garminSummaryFields = [
  'steps',
  'sleep_seconds',
  'resting_hr',
  'hrv_rmssd',
  'active_kcal',
  'total_kcal',
] as const;

/** Summary fields Garmin's value replaces for each local day (see the overlay trigger). */
export type GarminDaysLookup = (
  userId: string,
  from: string,
  to: string,
) => Promise<Map<string, Set<string>>>;

export function garminFieldsForDay(day: Record<string, unknown>): Set<string> {
  const has = (key: string) => typeof day[key] === 'number';
  const fields = new Set<string>();
  if (has('steps')) fields.add('steps');
  if (has('sleep_seconds')) fields.add('sleep_seconds');
  if (has('resting_hr')) fields.add('resting_hr');
  if (has('hrv_last_night_avg')) fields.add('hrv_rmssd');
  if (has('active_kcal')) {
    fields.add('active_kcal');
    fields.add('total_kcal');
  }
  if (has('bmr_kcal')) fields.add('total_kcal');
  return fields;
}

/** Numbers Garmin filled into activities typed by hand, by activity id. */
export type GarminFilledLookup = (
  userId: string,
  activityIds: string[],
) => Promise<Map<string, Set<string>>>;
/** The account whose data was read; rejects when it cannot be told. */
type OwnerLookup = () => Promise<string>;
const garminFilledFields = [
  'distance_m',
  'calories',
  'avg_hr',
  'max_hr',
] as const;

async function activitiesWithoutGarmin(
  owner: OwnerLookup,
  items: unknown[],
  lookup: GarminFilledLookup | undefined,
): Promise<unknown[]> {
  const rows = items
    .map((item) => record(item))
    .filter((row) => row.source !== 'garmin');
  const manual = rows.filter((row) => row.source === 'manual');
  if (lookup === undefined || manual.length === 0) return rows;
  let filled: Map<string, Set<string>> | null;
  try {
    filled = await lookup(
      await owner(),
      manual.map((row) => String(row.id)),
    );
  } catch {
    filled = null; // Unknown: blank every number rather than risk sending Garmin data.
  }
  return rows.map((row) => {
    if (row.source !== 'manual') return row;
    const fields =
      filled === null
        ? garminFilledFields
        : (filled.get(String(row.id)) ?? new Set<string>());
    const copy = { ...row };
    for (const field of fields) copy[field] = null;
    return copy;
  });
}

async function withoutGarmin(
  resource: SemanticResource,
  owner: OwnerLookup,
  items: unknown[],
  lookup: GarminDaysLookup | undefined,
  filledLookup: GarminFilledLookup | undefined,
): Promise<unknown[]> {
  if (resource === 'health_activities')
    return activitiesWithoutGarmin(owner, items, filledLookup);
  // Without Garmin set up on this server there are no Garmin numbers to remove.
  if (lookup === undefined || items.length === 0) return items;
  const dates = items
    .map((item) => record(item).date)
    .filter((d): d is string => typeof d === 'string')
    .sort();
  const first = dates.at(0);
  const last = dates.at(-1);
  let byDate: Map<string, Set<string>> | null = new Map();
  if (first !== undefined && last !== undefined) {
    try {
      byDate = await lookup(await owner(), first, last);
    } catch {
      byDate = null; // Unknown: blank every number rather than risk sending Garmin data.
    }
  }
  return items.map((item) => {
    const row = { ...record(item) };
    const fields =
      byDate === null
        ? new Set<string>(garminSummaryFields)
        : (byDate.get(String(row.date)) ?? new Set<string>());
    for (const field of fields) row[field] = null;
    return row;
  });
}
export interface SemanticRead {
  readonly resource: SemanticResource;
  readonly from: string | null;
  readonly to: string | null;
  readonly after: string | null;
  readonly limit: number;
  readonly id: string | null;
}
export interface SemanticStore {
  isPrimarySessionLive?(principal: AuthenticatedPrincipal): Promise<boolean>;
  me?(principal: AuthenticatedPrincipal): Promise<unknown>;
  read(
    principal: AuthenticatedPrincipal,
    request: SemanticRead,
  ): Promise<unknown>;
}
export class PostgrestSemanticStore implements SemanticStore {
  public constructor(private readonly rpc: PostgrestRpc) {}
  public async isPrimarySessionLive(
    principal: AuthenticatedPrincipal,
  ): Promise<boolean> {
    return (
      (await this.rpc.callAuthenticated(
        'saker_account_access_allowed',
        principal.accessToken,
        {},
      )) === true
    );
  }
  public read(
    principal: AuthenticatedPrincipal,
    request: SemanticRead,
  ): Promise<unknown> {
    return this.rpc.callAuthenticated('saker_api_read', principal.accessToken, {
      p_resource: request.resource,
      p_from: request.from,
      p_to: request.to,
      p_after: request.after,
      p_limit: request.limit,
      p_id: request.id,
    });
  }
}
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const maxDays = 93;
function invalid(): ApiError {
  return new ApiError(
    400,
    'invalid_request',
    'permanent_request',
    'The request is malformed or contains invalid fields.',
  );
}
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw invalid();
  return value as Record<string, unknown>;
}
function validBoundary(value: unknown, civil: boolean): value is string {
  if (typeof value !== 'string' || value.length > 40) return false;
  const pattern = civil
    ? /^\d{4}-\d{2}-\d{2}$/
    : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
  if (!pattern.test(value) || !Number.isFinite(Date.parse(value))) return false;
  const day = value.slice(0, 10);
  return new Date(day).toISOString().slice(0, 10) === day;
}
function readQuery(
  value: unknown,
  resource: SemanticResource,
  id: string | undefined,
): SemanticRead & { pageToken?: string; includeGarmin?: boolean } {
  const query = record(value);
  const window = resources[resource].window;
  const allowed =
    id !== undefined || window === 'none'
      ? []
      : window === 'summary'
        ? ['from', 'to']
        : window === 'cursor'
          ? ['limit', 'page_token']
          : ['from', 'to', 'limit', 'page_token'];
  if (garminResources.has(resource)) allowed.push('include_garmin');
  if (query.include_garmin !== undefined && query.include_garmin !== 'true')
    throw invalid();
  if (
    Object.keys(query).some((key) => !allowed.includes(key)) ||
    Object.values(query).some((v) => typeof v !== 'string' || v.length > 512)
  )
    throw invalid();
  if (id !== undefined) {
    if (!uuid.test(id)) throw invalid();
    return { resource, from: null, to: null, limit: 1, after: null, id };
  }
  if (window === 'none')
    return { resource, from: null, to: null, limit: 1, after: null, id: null };
  let from: string | null = null;
  let to: string | null = null;
  if (window !== 'cursor') {
    if (
      !validBoundary(query.from, window === 'civil') ||
      !validBoundary(query.to, window === 'civil')
    )
      throw invalid();
    from = query.from;
    to = query.to;
    const span = Date.parse(to) - Date.parse(from);
    if (span <= 0 || span > maxDays * 86400000) throw invalid();
  }
  const limit = query.limit === undefined ? 50 : Number(query.limit);
  if (
    (query.limit !== undefined &&
      !/^[1-9][0-9]{0,2}$/.test(query.limit as string)) ||
    !Number.isInteger(limit) ||
    limit > 100
  )
    throw invalid();
  if (
    query.page_token !== undefined &&
    (typeof query.page_token !== 'string' ||
      !/^[A-Za-z0-9_-]{1,512}$/.test(query.page_token))
  )
    throw invalid();
  return {
    resource,
    from,
    to,
    limit,
    id: null,
    after: null,
    includeGarmin: query.include_garmin === 'true',
    ...(typeof query.page_token === 'string'
      ? { pageToken: query.page_token }
      : {}),
  };
}
/**
 * A delegated principal's subject is its AI connection id, not an account id, so the store is
 * asked whose connection it is. Every connection holds profile:read, which `me` needs.
 */
async function dataOwner(
  principal: AuthenticatedPrincipal,
  store: SemanticStore | undefined,
): Promise<string> {
  if (principal.delegation === undefined) return principal.subject;
  const id = record(await store?.me?.(principal)).id;
  if (typeof id !== 'string' || !uuid.test(id))
    throw new Error('Unknown connection owner');
  return id;
}
/**
 * The training context holds the weight goal and the nutrition targets. A connected assistant gets
 * each one only with permission for that data; the athlete's own session gets both.
 */
async function contextForCaller(
  principal: AuthenticatedPrincipal,
  store: SemanticStore | undefined,
  context: TrainingContext,
): Promise<TrainingContext> {
  if (principal.delegation === undefined) return context;
  let permissions: unknown;
  try {
    permissions = record(await store?.me?.(principal)).permissions;
  } catch {
    permissions = undefined; // Unknown: leave both out.
  }
  const may = (permission: SakerPermission) =>
    Array.isArray(permissions) && permissions.includes(permission);
  return {
    ...context,
    weight_goal: may('weight:read') ? context.weight_goal : null,
    nutrition_targets: may('nutrition:read') ? context.nutrition_targets : null,
  };
}
function binding(
  principal: AuthenticatedPrincipal,
  config: SakerApiConfig,
  query: SemanticRead,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        config.instanceId,
        principal.subject,
        principal.delegation?.issuer,
        principal.delegation?.clientId,
        query.resource,
        query.from,
        query.to,
      ]),
    )
    .digest('hex');
}
function decodePage(token: string, expectedBinding: string): string {
  try {
    const cursor = record(
      JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as unknown,
    );
    if (
      cursor.v !== 1 ||
      cursor.binding !== expectedBinding ||
      typeof cursor.after !== 'string' ||
      !uuid.test(cursor.after)
    )
      throw invalid();
    return cursor.after;
  } catch {
    throw invalid();
  }
}

export function registerSemanticRoutes(
  app: FastifyInstance,
  options: {
    config: SakerApiConfig;
    authVerifier: AuthVerifier;
    semanticStore?: SemanticStore;
    garminDays?: GarminDaysLookup;
    garminFilled?: GarminFilledLookup;
  },
): void {
  const auth = async (
    request: FastifyRequest,
    permission: SakerPermission,
    ai = false,
  ): Promise<AuthenticatedPrincipal> => {
    const principal = await authenticateRequest(request, options.authVerifier);
    requirePermission(principal, permission);
    if (
      options.config.semanticReadsEnabled !== true ||
      (ai && options.config.aiReadsEnabled !== true) ||
      options.semanticStore === undefined
    ) {
      throw new ApiError(
        503,
        'capability_unavailable',
        'retryable_transport',
        'This instance does not enable semantic reads.',
      );
    }
    return principal;
  };
  const routeOptions = {
    config: {
      sakerAuthenticated: true,
      rateLimit: { max: 120, timeWindow: '1 minute' },
    },
  };
  app.get('/api/v1/me', routeOptions, async (request, reply) => {
    const principal = await auth(request, 'profile:read');
    if (Object.keys(record(request.query)).length > 0) throw invalid();
    void reply.header('cache-control', 'no-store');
    if (principal.delegation !== undefined) {
      if (options.semanticStore?.me === undefined)
        throw new Error('Missing delegated store');
      const result = await options.semanticStore.me(principal);
      if (result === null || typeof result !== 'object')
        throw new Error('Invalid identity');
      return meDecoder({ ...result, instance_id: options.config.instanceId });
    }
    if (
      options.semanticStore?.isPrimarySessionLive !== undefined &&
      !(await options.semanticStore.isPrimarySessionLive(principal))
    )
      throw authenticationRequired('session_unavailable');
    return {
      id: principal.subject,
      instance_id: options.config.instanceId,
      permissions: principal.external?.scopes ?? sakerPermissions,
    };
  });
  for (const resource of Object.keys(resources) as SemanticResource[]) {
    const { path, permission, window, decode, ai } = resources[resource];
    const paths = resource === 'workouts' ? [path, path + '/:id'] : [path];
    for (const url of paths)
      app.get<{ Params: { id?: string } }>(
        url,
        routeOptions,
        async (request, reply) => {
          const principal = await auth(request, permission, ai);
          const query = readQuery(request.query, resource, request.params.id);
          const cursorBinding = binding(principal, options.config, query);
          if (options.semanticStore === undefined)
            throw new Error('Missing semantic store');
          const after =
            query.pageToken === undefined
              ? null
              : decodePage(query.pageToken, cursorBinding);
          const { includeGarmin: _includeGarmin, ...read } = query;
          const result = await options.semanticStore.read(principal, {
            ...read,
            after,
          });
          void reply.header('cache-control', 'no-store');
          try {
            const body = record(result);
            if (query.id !== null) {
              if (body.item === null)
                throw new ApiError(
                  404,
                  'not_found',
                  'permanent_request',
                  'The requested resource does not exist.',
                );
              if (record(body.item).id !== query.id)
                throw new Error('Invalid item');
              return workoutDetailDecoder(body.item);
            }
            if (resource === 'context')
              return await contextForCaller(
                principal,
                options.semanticStore,
                contextDecoder(body),
              );
            if (window === 'summary' || window === 'none') return decode(body);
            if (
              !Array.isArray(body.items) ||
              body.items.length > query.limit ||
              typeof body.has_more !== 'boolean'
            )
              throw new Error('Invalid page');
            if (
              body.has_more &&
              (body.items.length === 0 ||
                typeof body.next_after !== 'string' ||
                !uuid.test(body.next_after))
            )
              throw new Error('Invalid continuation');
            let previous = after ?? '';
            for (const item of body.items) {
              const itemId = record(item).id;
              if (
                typeof itemId !== 'string' ||
                !uuid.test(itemId) ||
                itemId <= previous
              )
                throw new Error('Invalid page ordering');
              previous = itemId;
            }
            if (body.has_more && body.next_after !== previous)
              throw new Error('Invalid page continuation');
            const decoded = array<unknown>(decode, 100)(body.items);
            const includeGarmin =
              query.includeGarmin === true &&
              principal.delegation === undefined &&
              principal.external === undefined;
            return {
              items:
                garminResources.has(resource) && !includeGarmin
                  ? await withoutGarmin(
                      resource,
                      () => dataOwner(principal, options.semanticStore),
                      decoded,
                      options.garminDays,
                      options.garminFilled,
                    )
                  : decoded,
              has_more: body.has_more,
              ...(body.has_more
                ? {
                    next_page_token: Buffer.from(
                      JSON.stringify({
                        v: 1,
                        binding: cursorBinding,
                        after: body.next_after,
                      }),
                    ).toString('base64url'),
                  }
                : {}),
            };
          } catch (error) {
            if (error instanceof ApiError && error.statusCode === 404)
              throw error;
            throw new ApiError(
              500,
              'invalid_semantic_store_response',
              'unexpected',
              'Application storage returned an invalid response.',
            );
          }
        },
      );
  }
}
