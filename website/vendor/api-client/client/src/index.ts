import {
  array,
  id,
  number,
  object,
  text,
  meDecoder,
  weightDecoder,
  workoutDecoder,
  workoutDetailDecoder,
  plannerDecoder,
  recoveryDecoder,
  nutritionDecoder,
  contextDecoder,
  healthSummaryDecoder,
  healthActivityDecoder,
  programDecoder,
  routineDecoder,
  foodLogDecoder,
  waterDecoder,
  fastingDecoder,
  pageDecoder,
  progressionCapability,
  progressionSummaryDecoder,
  xpEventsPageDecoder,
  type Decoder,
} from './contracts.js';
import {
  planDetailDecoder,
  planResultDecoder,
  validatePlanRequest,
  planExerciseSearchDecoder,
  type PlanPreviewRequest,
  type PlanApplyRequest,
} from './planner.js';
import {
  changeResultDecoder,
  validateChangeRequest,
  type ChangePreviewRequest,
  type ChangeApplyRequest,
} from './changes.js';
export type {
  ChangeDomain,
  ChangeRequestItem,
  ChangePreviewRequest,
  ChangeApplyRequest,
  ChangeEffect,
  ChangePreviewItem,
  ChangePreview,
  ChangePending,
  ChangeApplied,
  ChangeExpired,
  ChangeRefusal,
  ChangeResult,
} from './changes.js';
export {
  changeDomains,
  changeResultDecoder,
  validateChangeRequest,
} from './changes.js';
export type {
  PlanDetail,
  PlanExercise,
  PlanAction,
  PlanPreviewRequest,
  PlanApplyRequest,
  PlanResult,
  PlanPreview,
  PlanApplied,
  PlanExerciseSearch,
} from './planner.js';
export type {
  Me,
  WeightEntry,
  Workout,
  WorkoutDetail,
  PlannerEntry,
  RecoverySession,
  NutritionSummary,
  TrainingContext,
  HealthSummary,
  HealthActivity,
  TrainingProgramSummary,
  Routine,
  FoodLogEntry,
  WaterEntry,
  FastingSession,
  Page,
  ProgressionTrack,
  XpEvent,
  PendingProgression,
  ReadyProgression,
  ProgressionSummary,
  XpEventsPage,
  XpEventsCursor,
} from './contracts.js';
export {
  progressionCapability,
  progressionSummaryDecoder,
  progressionTrackDecoder,
  xpEventDecoder,
  xpEventsPageDecoder,
} from './contracts.js';
export {
  assistantChangeCommands,
  assistantToolSpec,
  assistantToolsFor,
  assistantToolInputSchema,
  type AssistantTool,
  type AssistantToolName,
  type AssistantToolKind,
  type AssistantChangeDomain,
  type AssistantSurface,
} from './assistant-tools.js';
export type SakerScope =
  | 'profile:read'
  | 'weight:read'
  | 'weight:write'
  | 'nutrition:read'
  | 'nutrition:write'
  | 'workouts:read'
  | 'workouts:write'
  | 'planner:read'
  | 'planner:write'
  | 'recovery:read'
  | 'recovery:write'
  | 'health:read';
export interface ReadWindow {
  readonly from: string;
  readonly to: string;
}
export interface CursorQuery {
  readonly limit?: number;
  readonly page_token?: string;
}
export interface PageQuery extends ReadWindow, CursorQuery {}
export interface ProgressionQuery {
  /** Recent XP events with xp > 0 to include, 0 through 100 (default 20). */
  readonly recent_limit?: number;
}
export interface XpEventsQuery {
  /** Both cursor values from the previous page's next_cursor, or neither. */
  readonly before_occurred_at?: string;
  readonly before_id?: number;
  /** 1 through 200 (default 50). */
  readonly limit?: number;
  /** Also return 0-XP rows (overlaps, caps, implausible activities). */
  readonly include_zero?: boolean;
}
export interface RequestOptions {
  readonly signal?: AbortSignal;
}
export interface ClientOptions {
  readonly origin: string;
  readonly expectedInstanceId: string;
  readonly expectedApiBaseUri?: string;
  readonly expectedAuthIssuer: string;
  readonly accessToken: (signal: AbortSignal) => string | Promise<string>;
  readonly fetch?: typeof globalThis.fetch;
  readonly timeoutMilliseconds?: number;
  readonly maximumResponseBytes?: number;
}
export class SakerApiError extends Error {
  public constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly failureKind: string,
    public readonly requestId?: string,
    public readonly retryAfterSeconds?: number,
    // The failing change of a refused changeset, when the server names one.
    public readonly index?: number,
  ) {
    super('Saker API request failed: ' + code);
    this.name = 'SakerApiError';
  }
}
export class SakerClientError extends Error {
  public constructor(public readonly code: string) {
    super('Saker API client: ' + code);
    this.name = 'SakerClientError';
  }
}
const discoveryDecoder = object({
  discovery_version: number,
  instance_id: id,
  canonical_origin: text,
  api_base_uri: text,
  supported_api_versions: array(number, 16),
  auth_issuer: text,
  capabilities: array(text, 128),
  minimum_client_version: number,
});
export type Discovery = ReturnType<typeof discoveryDecoder>;
function location(value: string, originOnly = false): URL {
  const url = new URL(value);
  if (
    (url.protocol !== 'https:' &&
      !(
        url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      )) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (originOnly && url.pathname !== '/')
  )
    throw new SakerClientError('invalid_location');
  return url;
}
function bounded(
  value: number | undefined,
  fallback: number,
  maximum: number,
): number {
  const selected = value ?? fallback;
  if (!Number.isInteger(selected) || selected < 1 || selected > maximum)
    throw new SakerClientError('invalid_bound');
  return selected;
}
export class SakerClient {
  readonly #options: ClientOptions;
  readonly #origin: URL;
  readonly #fetch: typeof globalThis.fetch;
  readonly #timeout: number;
  readonly #maxBytes: number;
  #discovery: Discovery | undefined;
  public constructor(options: ClientOptions) {
    this.#origin = location(options.origin, true);
    id(options.expectedInstanceId);
    location(options.expectedAuthIssuer);
    this.#options = options;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#timeout = bounded(options.timeoutMilliseconds, 10000, 60000);
    this.#maxBytes = bounded(options.maximumResponseBytes, 1048576, 4194304);
  }
  public async discover(options: RequestOptions = {}): Promise<Discovery> {
    this.#discovery = undefined;
    const discovery = decodeDiscovery(
      await this.#request(
        new URL('/.well-known/saker', this.#origin),
        false,
        options,
      ),
    );
    this.#verify(discovery);
    const instance = decodeDiscovery(
      await this.#request(
        new URL(discovery.api_base_uri.replace(/\/$/, '') + '/instance'),
        false,
        options,
      ),
    );
    this.#verify(instance);
    for (const key of [
      'instance_id',
      'canonical_origin',
      'api_base_uri',
      'auth_issuer',
    ] as const) {
      if (instance[key] !== discovery[key])
        throw new SakerClientError('instance_mismatch');
    }
    if (
      JSON.stringify([...instance.capabilities].sort()) !==
      JSON.stringify([...discovery.capabilities].sort())
    )
      throw new SakerClientError('instance_mismatch');
    this.#discovery = Object.freeze({
      ...discovery,
      capabilities: Object.freeze([
        ...discovery.capabilities,
      ]) as unknown as string[],
      supported_api_versions: Object.freeze([
        ...discovery.supported_api_versions,
      ]) as unknown as number[],
    });
    return structuredClone(this.#discovery);
  }
  public supports(capability: string): boolean {
    return this.#discovery?.capabilities.includes(capability) ?? false;
  }
  #verify(document: Discovery): void {
    if (
      document.discovery_version !== 1 ||
      !document.supported_api_versions.includes(1)
    )
      throw new SakerClientError('unsupported_api_version');
    if (
      document.instance_id !== this.#options.expectedInstanceId ||
      document.auth_issuer !==
        this.#options.expectedAuthIssuer.replace(/\/$/, '')
    )
      throw new SakerClientError('instance_mismatch');
    const api = location(document.api_base_uri);
    // Never forward credentials to an origin learned from untrusted discovery.
    if (
      document.canonical_origin !== this.#origin.origin ||
      (this.#options.expectedApiBaseUri === undefined
        ? api.origin !== this.#origin.origin
        : api.href !== location(this.#options.expectedApiBaseUri).href) ||
      !api.pathname.endsWith('/api/v1')
    )
      throw new SakerClientError('untrusted_api_location');
  }
  public me(options?: RequestOptions) {
    return this.#read('me', 'profile_read_v1', undefined, meDecoder, options);
  }
  public weight(query: PageQuery, options?: RequestOptions) {
    return this.#read(
      'weight',
      'weight_read_v1',
      query,
      pageDecoder(weightDecoder),
      options,
    );
  }
  public nutritionSummary(query: ReadWindow, options?: RequestOptions) {
    return this.#read(
      'nutrition/summary',
      'nutrition_summary_v1',
      query,
      nutritionDecoder,
      options,
    );
  }
  public workouts(query: PageQuery, options?: RequestOptions) {
    return this.#read(
      'workouts',
      'workouts_read_v1',
      query,
      pageDecoder(workoutDecoder),
      options,
    );
  }
  public workout(workoutId: string, options?: RequestOptions) {
    return this.#read(
      'workouts/' + id(workoutId),
      'workouts_read_v1',
      undefined,
      workoutDetailDecoder,
      options,
    );
  }
  public planner(query: PageQuery, options?: RequestOptions) {
    return this.#read(
      'planner',
      'planner_read_v1',
      query,
      pageDecoder(plannerDecoder),
      options,
    );
  }
  public recovery(query: PageQuery, options?: RequestOptions) {
    return this.#read(
      'recovery',
      'recovery_read_v1',
      query,
      pageDecoder(recoveryDecoder),
      options,
    );
  }
  public context(options?: RequestOptions) {
    return this.#read(
      'context',
      'context_read_v1',
      undefined,
      contextDecoder,
      options,
    );
  }
  /** Daily summaries between two civil dates. */
  public health(query: PageQuery, options?: RequestOptions) {
    return this.#read(
      'health',
      'health_read_v1',
      query,
      pageDecoder(healthSummaryDecoder),
      options,
    );
  }
  public healthActivities(query: PageQuery, options?: RequestOptions) {
    return this.#read(
      'health_activities',
      'health_read_v1',
      query,
      pageDecoder(healthActivityDecoder),
      options,
    );
  }
  public programs(query: CursorQuery = {}, options?: RequestOptions) {
    return this.#read(
      'programs',
      'programs_read_v1',
      query,
      pageDecoder(programDecoder),
      options,
    );
  }
  public routines(query: CursorQuery = {}, options?: RequestOptions) {
    return this.#read(
      'routines',
      'routines_read_v1',
      query,
      pageDecoder(routineDecoder),
      options,
    );
  }
  public foodLogs(query: PageQuery, options?: RequestOptions) {
    return this.#read(
      'food_logs',
      'food_logs_read_v1',
      query,
      pageDecoder(foodLogDecoder),
      options,
    );
  }
  public water(query: PageQuery, options?: RequestOptions) {
    return this.#read(
      'water',
      'water_read_v1',
      query,
      pageDecoder(waterDecoder),
      options,
    );
  }
  public fasting(query: PageQuery, options?: RequestOptions) {
    return this.#read(
      'fasting',
      'fasting_read_v1',
      query,
      pageDecoder(fastingDecoder),
      options,
    );
  }
  /** XP and levels; `status: "pending"` until the first recompute. */
  public progression(query: ProgressionQuery = {}, options?: RequestOptions) {
    const search = new URLSearchParams();
    if (query.recent_limit !== undefined) {
      if (
        !Number.isInteger(query.recent_limit) ||
        query.recent_limit < 0 ||
        query.recent_limit > 100
      )
        throw new SakerClientError('invalid_query');
      search.set('recent_limit', String(query.recent_limit));
    }
    return this.#read(
      'progression' + (search.size === 0 ? '' : '?' + search.toString()),
      progressionCapability,
      undefined,
      progressionSummaryDecoder,
      options,
    );
  }
  /** The XP ledger, newest first; continue with the page's next_cursor. */
  public progressionEvents(
    query: XpEventsQuery = {},
    options?: RequestOptions,
  ) {
    const search = new URLSearchParams();
    const { before_occurred_at: at, before_id: beforeId } = query;
    if ((at === undefined) !== (beforeId === undefined))
      throw new SakerClientError('invalid_query');
    if (at !== undefined && beforeId !== undefined) {
      if (
        typeof at !== 'string' ||
        at.length > 40 ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(
          at,
        ) ||
        !Number.isFinite(Date.parse(at)) ||
        !Number.isSafeInteger(beforeId) ||
        beforeId < 1
      )
        throw new SakerClientError('invalid_query');
      search.set('before_occurred_at', at);
      search.set('before_id', String(beforeId));
    }
    if (query.limit !== undefined)
      search.set('limit', String(bounded(query.limit, 50, 200)));
    if (query.include_zero !== undefined) {
      if (typeof query.include_zero !== 'boolean')
        throw new SakerClientError('invalid_query');
      search.set('include_zero', String(query.include_zero));
    }
    return this.#read(
      'progression/events' + (search.size === 0 ? '' : '?' + search.toString()),
      progressionCapability,
      undefined,
      xpEventsPageDecoder,
      options,
    );
  }
  public plannedWorkout(planId: string, options?: RequestOptions) {
    return this.#read(
      'planner/workouts/' + id(planId),
      'planner_changes_v1',
      undefined,
      planDetailDecoder,
      options,
    );
  }
  public planExercises(query: string, options?: RequestOptions) {
    validatePlanRequest('exercises', { query });
    return this.#read(
      'planner/exercises?query=' + encodeURIComponent(query),
      'planner_changes_v1',
      undefined,
      planExerciseSearchDecoder,
      options,
    );
  }
  public previewPlanChanges(
    body: PlanPreviewRequest,
    options: RequestOptions = {},
  ) {
    return this.#plan('preview', body, options);
  }
  public applyPlanChanges(
    body: PlanApplyRequest,
    options: RequestOptions = {},
  ) {
    return this.#plan('apply', body, options);
  }
  async #plan(
    action: 'preview' | 'apply',
    body: PlanPreviewRequest | PlanApplyRequest,
    options: RequestOptions,
  ) {
    validatePlanRequest(action, body);
    if (this.#discovery === undefined) await this.discover(options);
    if (this.#discovery === undefined || !this.supports('planner_changes_v1'))
      throw new SakerClientError('unsupported_capability');
    return planResultDecoder(
      await this.#request(
        new URL(
          this.#discovery.api_base_uri.replace(/\/$/, '') +
            '/planner/changes/' +
            action,
        ),
        true,
        options,
        body,
      ),
    );
  }
  public previewChanges(
    body: ChangePreviewRequest,
    options: RequestOptions = {},
  ) {
    return this.#change('preview', body, options);
  }
  // Call only from an explicit athlete approval of the reviewed preview.
  public applyChanges(body: ChangeApplyRequest, options: RequestOptions = {}) {
    return this.#change('apply', body, options);
  }
  public changeStatus(previewId: string, options: RequestOptions = {}) {
    return this.#change('status', { preview_id: previewId }, options);
  }
  async #change(
    action: 'preview' | 'apply' | 'status',
    body: ChangePreviewRequest | ChangeApplyRequest,
    options: RequestOptions,
  ) {
    try {
      validateChangeRequest(action, body);
    } catch {
      throw new SakerClientError('invalid_request');
    }
    if (this.#discovery === undefined) await this.discover(options);
    if (this.#discovery === undefined || !this.supports('changes_v1'))
      throw new SakerClientError('unsupported_capability');
    const base = this.#discovery.api_base_uri.replace(/\/$/, '') + '/changes/';
    try {
      return changeResultDecoder(
        action === 'status'
          ? await this.#request(
              new URL(base + (body as ChangeApplyRequest).preview_id),
              true,
              options,
            )
          : await this.#request(new URL(base + action), true, options, body),
      );
    } catch (error) {
      if (error instanceof TypeError)
        throw new SakerClientError('invalid_response');
      throw error;
    }
  }
  async #read<T>(
    path: string,
    capability: string,
    query: ReadWindow | PageQuery | CursorQuery | undefined,
    decode: Decoder<T>,
    options: RequestOptions = {},
  ): Promise<T> {
    const cursor = path === 'programs' || path === 'routines';
    if (query !== undefined && !cursor) {
      const window = query as ReadWindow;
      const civil = path === 'planner' || path === 'health';
      const pattern = civil
        ? /^\d{4}-\d{2}-\d{2}$/
        : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
      for (const value of [window.from, window.to]) {
        if (
          typeof value !== 'string' ||
          value.length > 40 ||
          !pattern.test(value) ||
          !Number.isFinite(Date.parse(value)) ||
          new Date(value.slice(0, 10)).toISOString().slice(0, 10) !==
            value.slice(0, 10)
        )
          throw new SakerClientError('invalid_query');
      }
      const span = Date.parse(window.to) - Date.parse(window.from);
      if (span <= 0 || span > 93 * 86400000)
        throw new SakerClientError('invalid_query');
      if ('limit' in query) bounded(query.limit, 50, 100);
    }
    if (this.#discovery === undefined) await this.discover(options);
    const discovery = this.#discovery;
    if (discovery === undefined || !this.supports(capability))
      throw new SakerClientError('unsupported_capability');
    const url = new URL(discovery.api_base_uri.replace(/\/$/, '') + '/' + path);
    if (query !== undefined) {
      for (const [key, value] of Object.entries(query)) {
        if (
          !(
            path === 'nutrition/summary'
              ? ['from', 'to']
              : cursor
                ? ['limit', 'page_token']
                : ['from', 'to', 'limit', 'page_token']
          ).includes(key) ||
          (typeof value !== 'string' && typeof value !== 'number') ||
          String(value).length > 512
        )
          throw new SakerClientError('invalid_query');
        url.searchParams.set(key, String(value));
      }
      if ('limit' in query) bounded(query.limit, 50, 100);
    }
    try {
      return decode(await this.#request(url, true, options));
    } catch (error) {
      if (error instanceof TypeError)
        throw new SakerClientError('invalid_response');
      throw error;
    }
  }
  async #request(
    url: URL,
    authenticated: boolean,
    options: RequestOptions,
    requestBody?: unknown,
  ): Promise<unknown> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) abort();
    const timeout = setTimeout(abort, this.#timeout);
    try {
      const operation = async (): Promise<unknown> => {
        const headers: Record<string, string> = { accept: 'application/json' };
        if (requestBody !== undefined)
          headers['content-type'] = 'application/json';
        if (authenticated) {
          const token = await this.#options.accessToken(controller.signal);
          if (typeof token !== 'string' || !/^[^\s]{1,16384}$/.test(token))
            throw new SakerClientError('invalid_access_token');
          controller.signal.throwIfAborted();
          headers.authorization = 'Bearer ' + token;
        }
        const response = await this.#fetch(url, {
          method: requestBody === undefined ? 'GET' : 'POST',
          ...(requestBody === undefined
            ? {}
            : { body: JSON.stringify(requestBody) }),
          headers,
          redirect: 'error',
          credentials: 'omit',
          cache: 'no-store',
          signal: controller.signal,
        });
        if (
          !/^application\/json(?:\s*;|$)/i.test(
            response.headers.get('content-type') ?? '',
          )
        )
          throw new SakerClientError('invalid_response');
        if (Number(response.headers.get('content-length')) > this.#maxBytes) {
          void response.body?.cancel().catch(() => {
            /* Already rejected. */
          });
          throw new SakerClientError('response_too_large');
        }
        if (controller.signal.aborted) {
          void response.body?.cancel().catch(() => {
            /* Already aborted. */
          });
          throw new SakerClientError('aborted');
        }
        const reader = response.body?.getReader();
        const cancelReader = () => {
          void reader?.cancel().catch(() => {
            /* Already aborted. */
          });
        };
        controller.signal.addEventListener('abort', cancelReader, {
          once: true,
        });
        let size = 0;
        const chunks: Uint8Array[] = [];
        try {
          if (reader !== undefined)
            for (;;) {
              const part = await reader.read();
              if (part.done) break;
              size += part.value.length;
              if (size > this.#maxBytes) {
                void reader.cancel().catch(() => {
                  /* Already rejected. */
                });
                throw new SakerClientError('response_too_large');
              }
              chunks.push(part.value);
            }
        } finally {
          controller.signal.removeEventListener('abort', cancelReader);
          reader?.releaseLock();
        }
        controller.signal.throwIfAborted();
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
        let body: unknown;
        try {
          body = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
        } catch {
          throw new SakerClientError('invalid_response');
        }
        if (!response.ok) {
          try {
            const envelope = object({
              error: object({
                code: text,
                failure_kind: text,
                request_id: text,
              }),
            })(body);
            if (!/^[a-z][a-z0-9_]{0,63}$/.test(envelope.error.code))
              throw new TypeError();
            const raw = (
              body as {
                error: { retry_after_seconds?: unknown; index?: unknown };
              }
            ).error;
            const retry =
              typeof raw.retry_after_seconds === 'number' &&
              Number.isInteger(raw.retry_after_seconds) &&
              raw.retry_after_seconds >= 1 &&
              raw.retry_after_seconds <= 86400
                ? raw.retry_after_seconds
                : undefined;
            const index =
              typeof raw.index === 'number' &&
              Number.isInteger(raw.index) &&
              raw.index >= 0 &&
              raw.index < 8
                ? raw.index
                : undefined;
            throw new SakerApiError(
              response.status,
              envelope.error.code,
              envelope.error.failure_kind,
              envelope.error.request_id,
              retry,
              index,
            );
          } catch (error) {
            if (error instanceof SakerApiError) throw error;
            throw new SakerClientError('invalid_error_response');
          }
        }
        return body;
      };
      // The deadline includes token acquisition, headers and streamed body, even
      // when an injected transport ignores AbortSignal.
      return await new Promise<unknown>((resolve, reject) => {
        const cancelled = () =>
          reject(
            new SakerClientError(
              options.signal?.aborted ? 'aborted' : 'timeout',
            ),
          );
        controller.signal.addEventListener('abort', cancelled, { once: true });
        if (controller.signal.aborted) {
          cancelled();
          return;
        }
        void operation()
          .then(resolve, (error: unknown) =>
            reject(
              error instanceof SakerApiError ||
                error instanceof SakerClientError
                ? error
                : new SakerClientError('transport_error'),
            ),
          )
          .finally(() =>
            controller.signal.removeEventListener('abort', cancelled),
          );
      });
    } finally {
      clearTimeout(timeout);
      options.signal?.removeEventListener('abort', abort);
    }
  }
}

function decodeDiscovery(value: unknown): Discovery {
  try {
    return discoveryDecoder(value);
  } catch {
    throw new SakerClientError('invalid_response');
  }
}
