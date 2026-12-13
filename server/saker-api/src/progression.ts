// PROG-04: read-only progression (XP, levels) for the signed-in athlete.
// Contract: docs/PROGRESSION_CLIENT_CONTRACT.md sections 0, 1, 2, 10 and 11.
// The routes call the progression RPCs with the athlete's own JWT; they never
// use an elevated key on behalf of a user.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthVerifier } from './auth.js';
import type { SakerApiConfig } from './config.js';
import { ApiError } from './errors.js';
import { requireFirstParty } from './permissions.js';
import {
  PostgrestRpcClient,
  type PostgrestFetch,
  type PostgrestRpc,
} from './postgrest-rpc.js';
import type { AuthenticatedPrincipal } from './protocol.js';
import { authenticateRequest } from './request-auth.js';

export { progressionCapability } from '../client/src/contracts.js';

export interface ProgressionEventsQuery {
  readonly beforeOccurredAt: string | null;
  readonly beforeId: number | null;
  readonly limit: number;
  readonly includeZero: boolean;
}

export interface ProgressionStore {
  summary(
    principal: AuthenticatedPrincipal,
    recentLimit: number,
  ): Promise<unknown>;
  events(
    principal: AuthenticatedPrincipal,
    query: ProgressionEventsQuery,
  ): Promise<unknown>;
}

/**
 * An older or self-hosted database has none of the progression RPCs. PostgREST
 * reports that as PGRST202 (HTTP 404) and PostgreSQL as 42883. The contract says
 * clients must hide progression and not retry, so this is a permanent 501, not
 * the retryable 503 a transient storage outage produces.
 */
export function progressionUnavailable(): ApiError {
  return new ApiError(
    501,
    'progression_unavailable',
    'permanent_request',
    'Progression is not available on this instance.',
  );
}

export function progressionDatabaseError(
  machineCode: string | undefined,
  status: number,
): ApiError | undefined {
  if (
    machineCode === 'PGRST202' ||
    machineCode === '42883' ||
    (status === 404 && machineCode === undefined)
  )
    return progressionUnavailable();
  return undefined;
}

export class PostgrestProgressionStore implements ProgressionStore {
  public constructor(private readonly rpc: PostgrestRpc) {}
  public summary(
    principal: AuthenticatedPrincipal,
    recentLimit: number,
  ): Promise<unknown> {
    return this.rpc.callAuthenticated(
      'get_my_progression',
      principal.accessToken,
      { p_recent_limit: recentLimit },
    );
  }
  public events(
    principal: AuthenticatedPrincipal,
    query: ProgressionEventsQuery,
  ): Promise<unknown> {
    return this.rpc.callAuthenticated(
      'get_my_xp_events',
      principal.accessToken,
      {
        p_before_occurred_at: query.beforeOccurredAt,
        p_before_id: query.beforeId,
        p_limit: query.limit,
        p_include_zero: query.includeZero,
      },
    );
  }
}

export function createPostgrestProgressionStore(options: {
  readonly restUrl: string | URL;
  readonly publishableKey: string;
  readonly fetch: PostgrestFetch;
}): ProgressionStore {
  return new PostgrestProgressionStore(
    new PostgrestRpcClient({
      ...options,
      mapDomainError: progressionDatabaseError,
    }),
  );
}

const defaultRecentLimit = 20;
const maximumRecentLimit = 100;
const defaultEventsLimit = 50;
const maximumEventsLimit = 200;
const instantPattern =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

function invalid(): ApiError {
  return new ApiError(
    400,
    'invalid_request',
    'permanent_request',
    'The request is malformed or contains invalid fields.',
  );
}

function invalidResponse(): ApiError {
  return new ApiError(
    500,
    'invalid_semantic_store_response',
    'unexpected',
    'Application storage returned an invalid response.',
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function queryRecord(
  value: unknown,
  allowed: readonly string[],
): Record<string, string> {
  if (!isRecord(value)) throw invalid();
  for (const [key, entry] of Object.entries(value))
    if (
      !allowed.includes(key) ||
      typeof entry !== 'string' ||
      entry.length > 64
    )
      throw invalid();
  return value as Record<string, string>;
}

function boundedInteger(
  value: string | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (value === undefined) return fallback;
  if (!/^(?:0|[1-9][0-9]{0,2})$/.test(value)) throw invalid();
  const parsed = Number(value);
  if (parsed < minimum || parsed > maximum) throw invalid();
  return parsed;
}

function validInstant(value: string): boolean {
  if (value.length > 40 || !instantPattern.test(value)) return false;
  if (!Number.isFinite(Date.parse(value))) return false;
  const day = value.slice(0, 10);
  // Year 0000 parses in JavaScript but not as a PostgreSQL timestamptz.
  if (day.startsWith('0000')) return false;
  return new Date(day).toISOString().slice(0, 10) === day;
}

export function parseEventsQuery(value: unknown): ProgressionEventsQuery {
  const query = queryRecord(value, [
    'before_occurred_at',
    'before_id',
    'limit',
    'include_zero',
  ]);
  const occurredAt = query.before_occurred_at;
  const id = query.before_id;
  // Keyset paging: both cursor values from the previous page, or neither.
  if ((occurredAt === undefined) !== (id === undefined)) throw invalid();
  let beforeId: number | null = null;
  if (occurredAt !== undefined && id !== undefined) {
    if (!validInstant(occurredAt) || !/^[1-9][0-9]{0,15}$/.test(id))
      throw invalid();
    beforeId = Number(id);
    if (!Number.isSafeInteger(beforeId)) throw invalid();
  }
  const include = query.include_zero;
  if (include !== undefined && include !== 'true' && include !== 'false')
    throw invalid();
  return {
    beforeOccurredAt: occurredAt ?? null,
    beforeId,
    limit: boundedInteger(
      query.limit,
      defaultEventsLimit,
      1,
      maximumEventsLimit,
    ),
    includeZero: include === 'true',
  };
}

function requireSchemaVersion(body: unknown): Record<string, unknown> {
  if (!isRecord(body) || body.schema_version !== 1) throw invalidResponse();
  return body;
}

function validEvent(value: unknown): boolean {
  return (
    isRecord(value) &&
    Number.isSafeInteger(value.id) &&
    typeof value.source_kind === 'string' &&
    typeof value.xp === 'number' &&
    Number.isFinite(value.xp) &&
    typeof value.occurred_at === 'string' &&
    (value.details === undefined ||
      value.details === null ||
      isRecord(value.details))
  );
}

// The RPC result is the published client contract (schema_version 1, clients
// ignore unknown keys), so it passes through unchanged once its envelope is
// checked. Additive database fields reach clients without an API deploy.
export function checkSummary(
  body: unknown,
  recentLimit: number,
): Record<string, unknown> {
  const summary = requireSchemaVersion(body);
  if (summary.status === 'pending') {
    if (typeof summary.queued !== 'boolean') throw invalidResponse();
    return summary;
  }
  if (
    summary.status !== 'ready' ||
    typeof summary.queued !== 'boolean' ||
    !Number.isSafeInteger(summary.level) ||
    !Number.isSafeInteger(summary.total_xp) ||
    !isRecord(summary.tracks) ||
    (summary.recent_events !== undefined &&
      (!Array.isArray(summary.recent_events) ||
        summary.recent_events.length > recentLimit ||
        !summary.recent_events.every(validEvent)))
  )
    throw invalidResponse();
  return summary;
}

export function checkEventsPage(
  body: unknown,
  limit: number,
): Record<string, unknown> {
  const page = requireSchemaVersion(body);
  const cursor = page.next_cursor;
  if (
    !Array.isArray(page.events) ||
    page.events.length > limit ||
    !page.events.every(validEvent) ||
    (cursor !== null &&
      (!isRecord(cursor) ||
        typeof cursor.before_occurred_at !== 'string' ||
        !Number.isFinite(Date.parse(cursor.before_occurred_at)) ||
        !Number.isSafeInteger(cursor.before_id)))
  )
    throw invalidResponse();
  return page;
}

export function registerProgressionRoutes(
  app: FastifyInstance,
  options: {
    readonly config: SakerApiConfig;
    readonly authVerifier: AuthVerifier;
    readonly progressionStore?: ProgressionStore;
  },
): void {
  const auth = async (
    request: FastifyRequest,
  ): Promise<{
    principal: AuthenticatedPrincipal;
    store: ProgressionStore;
  }> => {
    const principal = await authenticateRequest(request, options.authVerifier);
    // Delegated and third-party tokens run through the scope-checked semantic
    // executor, which has no progression action; only the athlete's own session
    // reads progression.
    requireFirstParty(principal);
    const store = options.progressionStore;
    if (options.config.progressionEnabled !== true || store === undefined)
      throw new ApiError(
        503,
        'capability_unavailable',
        'retryable_transport',
        'This instance does not enable progression reads.',
      );
    return { principal, store };
  };
  const routeOptions = {
    config: {
      sakerAuthenticated: true,
      rateLimit: { max: 120, timeWindow: '1 minute' },
    },
  };
  app.get('/api/v1/progression', routeOptions, async (request, reply) => {
    const { principal, store } = await auth(request);
    const query = queryRecord(request.query, ['recent_limit']);
    const recentLimit = boundedInteger(
      query.recent_limit,
      defaultRecentLimit,
      0,
      maximumRecentLimit,
    );
    const result = await store.summary(principal, recentLimit);
    void reply.header('cache-control', 'no-store');
    return checkSummary(result, recentLimit);
  });
  app.get(
    '/api/v1/progression/events',
    routeOptions,
    async (request, reply) => {
      const { principal, store } = await auth(request);
      const query = parseEventsQuery(request.query);
      const result = await store.events(principal, query);
      void reply.header('cache-control', 'no-store');
      return checkEventsPage(result, query.limit);
    },
  );
}
