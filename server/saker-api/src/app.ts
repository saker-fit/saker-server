import { isNutritionEntity } from './nutrition-sync.js';
import { isHealthEntity, maximumHealthRequestBytes } from './health-sync.js';
import {
  isPrivateDomainEntity,
  privateDomainCapabilities,
} from './private-domain-sync.js';
import { isPlannerEntity } from './planner-sync.js';
import {
  admitsLocalPrivateSync,
  type LocalPrivateSyncAdmission,
} from './local-private-sync-runtime.js';
import {
  federationOperations,
  isRecord,
  type FederationOperation,
  type FollowFederationDatabase,
  type UnverifiedWork,
} from './follow-federation.js';
import {
  boundClubAnswer,
  clubFederationCapability,
  clubOperations,
  clubServerOrigin,
  clubViewerOperations,
  type ClubFederationWorker,
  type ClubOperation,
  type ClubViewerOperation,
} from './club-federation.js';
import { registerSemanticRoutes, type SemanticStore } from './semantic.js';
import { progressionCapability } from '../client/src/contracts.js';
import {
  registerProgressionRoutes,
  type ProgressionStore,
} from './progression.js';
import { requireFirstParty } from './permissions.js';
import { registerConnectRoutes } from './connect.js';
import {
  foodCatalogCapability,
  registerFoodCatalogRoutes,
  type FoodCatalogRuntime,
} from './food-catalog.js';
import { registerChangeRoutes } from './changes.js';
import { registerWeatherRoutes, type WeatherProxyRuntime } from './weather.js';
import { registerBillingRoutes, type BillingRuntime } from './billing.js';
import {
  garminDaysLookup,
  garminFilledLookup,
  registerGarminRoutes,
  type GarminRuntime,
} from './garmin.js';
import { registerHostedAiRoutes, type HostedAiRuntime } from './hosted-ai.js';
import { authenticateRequest, authenticatedRateKey } from './request-auth.js';
import type { ConnectStore } from './connect-store.js';
import rateLimit from '@fastify/rate-limit';
import {
  personalKeysCapability,
  registerPersonalKeyRoutes,
  type PersonalKeyStore,
} from './personal-keys.js';
import Fastify, {
  LogController,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
  type HookHandlerDoneFunction,
} from 'fastify';

import type { AuthVerifier } from './auth.js';
import {
  discoveryDocument,
  instanceDocument,
  type SakerApiConfig,
} from './config.js';
import {
  ApiError,
  authenticationRequired,
  dependencyUnavailable,
  syncCanaryUnavailable,
} from './errors.js';
import {
  maximumRequestBytes,
  type AuthenticatedPrincipal,
  type DeviceRegistrationRequest,
  type DeviceRegistrationResponse,
  type SyncCommandEnvelope,
  type SyncPullReply,
  type SyncPullRequest,
  type SyncPushReply,
  type SyncSnapshotReply,
  type SyncSnapshotRequest,
} from './protocol.js';
import {
  deviceRegistrationSchema,
  discoverySchema,
  healthSchema,
  instanceSchema,
  pullSchema,
  pushSchema,
  readinessSchema,
  responseSchemas,
  snapshotSchema,
} from './schemas.js';
import {
  assertDeviceRegistrationReply,
  assertSyncPullReply,
  assertSyncPushReply,
  assertSyncSnapshotReply,
} from './reply-validation.js';
import type { SyncStore } from './store.js';
import { requireCompatibleClient, validatePushEnvelope } from './validation.js';
import { registerSecurityHeaders } from './security-headers.js';

export const requestTimeoutMilliseconds = 60_000;
/** How long one /readyz probe result is reused (B7-06). */
export const readinessCacheMilliseconds = 5_000;

export interface BuildAppOptions {
  readonly config: SakerApiConfig;
  readonly authVerifier: AuthVerifier;
  readonly store: SyncStore;
  readonly semanticStore?: SemanticStore;
  /**
   * Whether a first-party session may still be used (not signed out, banned or being
   * deleted). Used when there is no semanticStore to ask.
   */
  readonly sessionCheck?: Required<Pick<SemanticStore, 'isPrimarySessionLive'>>;
  /** PROG-04: advertised and served only with SAKER_PROGRESSION_ENABLED=true. */
  readonly progressionStore?: ProgressionStore;
  readonly connectStore?: ConnectStore;
  readonly now?: () => Date;
  readonly logger?: FastifyServerOptions['logger'];
  readonly localPrivateSync?: LocalPrivateSyncAdmission;
  /** NUT-03b: present only when SAKER_FOOD_CATALOG_ENABLED=true and the catalog database is ready. */
  readonly foodCatalog?: FoodCatalogRuntime;
  readonly personalKeys?: PersonalKeyStore;
  /** Cost plan 1-D: present only when SAKER_WEATHER_PROXY_ENABLED=true and a provider is set. */
  readonly weather?: WeatherProxyRuntime;
  /** Self-hosted servers: following people on other servers is on. */
  readonly followFederation?: boolean;
  /**
   * This server's federation functions. With it, other servers may send
   * follow requests, confirmations, post fetches, likes and comments here.
   */
  readonly followFederationGateway?: FollowFederationDatabase;
  /** Called with each follow request another server sends, to check it at once. */
  readonly followFederationCheckNow?: (request: UnverifiedWork) => void;
  /** Fetches one post in full from another server (FollowFederationWorker.fetchPost). */
  readonly followFederationFetchPost?: (
    origin: string,
    token: string,
    postId: string,
  ) => Promise<Record<string, unknown> | undefined>;
  /** Clubs across servers (club-federation.ts); needs followFederationGateway. */
  readonly clubFederationWorker?: ClubFederationWorker;
  /** This server's public address, for clubs across servers. */
  readonly clubFederationOrigin?: string;
  /** ADR-0009: present only when SAKER_BILLING_ENABLED=true; otherwise the webhook is 404. */
  readonly billing?: BillingRuntime;
  /** Garmin Connect (SAKER_GARMIN_ENABLED); Saker Cloud only. */
  readonly garmin?: GarminRuntime;
  /** ADR-0009: present only when SAKER_HOSTED_AI_ENABLED=true; otherwise /v1/ai/* is 404. */
  readonly hostedAi?: HostedAiRuntime;
}

interface DeviceParams {
  readonly deviceId: string;
}

export async function buildApp(
  options: BuildAppOptions,
): Promise<FastifyInstance> {
  const now = options.now ?? (() => new Date());
  const localSync = admitsLocalPrivateSync(
    options.config,
    options.localPrivateSync,
  );
  const capabilities = [
    ...(localSync
      ? [
          'local_private_sync_v1',
          'local_workout_sync_v1',
          'local_custom_exercise_sync_v1',
          'local_routine_sync_v1',
          'local_planner_sync_v1',
          'local_nutrition_sync_v1',
          'local_health_sync_v1',
          ...privateDomainCapabilities,
        ]
      : []),
    ...(options.foodCatalog === undefined ? [] : [foodCatalogCapability]),
    ...(options.personalKeys === undefined ? [] : [personalKeysCapability]),
    // A self-hosted server whose operator pays for AI with their own key.
    ...(options.hostedAi?.everyoneEntitled === true ? ['operator_ai_v1'] : []),
    // The operator's AI is a model they run themselves, not Claude.
    ...(options.hostedAi?.localModel === true ? ['local_ai_v1'] : []),
    ...(options.followFederation === true ? ['follow_federation_v1'] : []),
    ...(options.clubFederationWorker !== undefined &&
    options.followFederationGateway !== undefined &&
    options.clubFederationOrigin !== undefined
      ? [clubFederationCapability]
      : []),
    // The website runs at this server's own address (community kit).
    ...(options.config.websiteEnabled === true ? ['website_v1'] : []),
    ...(options.config.progressionEnabled === true &&
    options.progressionStore !== undefined
      ? [progressionCapability]
      : []),
  ];
  const syncCanarySubjects = new Set(options.config.syncCanarySubjects);
  const app = Fastify({
    ajv: { customOptions: { coerceTypes: true, removeAdditional: false } },
    bodyLimit: maximumRequestBytes,
    logController: new LogController({ disableRequestLogging: true }),
    logger: options.logger ?? false,
    // Bounds how long a client may take to send one request, so slow or
    // stalled uploads can't hold connections open indefinitely.
    requestTimeout: requestTimeoutMilliseconds,
    trustProxy:
      options.config.trustedProxyAddresses === false
        ? false
        : [...options.config.trustedProxyAddresses],
  });
  registerSecurityHeaders(app, options.config.apiBaseUri);

  await app.register(rateLimit, {
    global: false,
    max: 120,
    timeWindow: '1 minute',
    hook: 'preHandler',
    keyGenerator: authenticatedRateKey,
  });

  const sessionCheck =
    options.semanticStore?.isPrimarySessionLive === undefined
      ? options.sessionCheck
      : options.semanticStore;
  app.addHook('onRequest', async (request) => {
    if (request.routeOptions.config.sakerAuthenticated === true) {
      const principal = await authenticateRequest(
        request,
        options.authVerifier,
      );
      if (
        principal.delegation === undefined &&
        sessionCheck?.isPrimarySessionLive !== undefined &&
        !(await sessionCheck.isPrimarySessionLive(principal))
      )
        throw authenticationRequired('session_unavailable');
    }
  });

  app.setErrorHandler((error, request, reply) => {
    const apiError = normalizeError(error);
    if (apiError.statusCode >= 500) {
      request.log.error(
        { code: apiError.code, request_id: request.id },
        'Saker API request failed',
      );
    }
    const retryAfterSeconds = apiError.options.retryAfterSeconds;
    if (retryAfterSeconds !== undefined) {
      void reply.header('retry-after', String(retryAfterSeconds));
    }
    const errorBody = {
      code: apiError.code,
      failure_kind: apiError.failureKind,
      message: apiError.message,
      request_id: request.id,
      ...(retryAfterSeconds === undefined
        ? {}
        : { retry_after_seconds: retryAfterSeconds }),
      ...(apiError.options.minimumClientVersion === undefined
        ? {}
        : { minimum_client_version: apiError.options.minimumClientVersion }),
      ...(apiError.options.index === undefined
        ? {}
        : { index: apiError.options.index }),
    };
    void reply.status(apiError.statusCode).send({ error: errorBody });
  });

  app.get('/healthz', { schema: healthSchema }, () => ({ status: 'ok' }));

  // B7-06: /readyz is public. Concurrent callers share one probe, so at most one
  // probe is ever in flight, and a ready result is reused for readinessCacheMilliseconds,
  // so a flood cannot occupy the small saker_semantic pool. A failed probe is not reused:
  // the next call probes again (one at a time) so recovery shows at once.
  let readiness:
    | { at: number; ready: Promise<boolean>; done: boolean; ok: boolean }
    | undefined;
  const probeReadiness = async (): Promise<boolean> => {
    try {
      let isReady = await options.store.isReady();
      if (isReady && options.config.delegation !== undefined)
        isReady = (await options.connectStore?.isReady?.()) === true;
      return isReady;
    } catch {
      return false;
    }
  };
  app.get('/readyz', { schema: readinessSchema }, async () => {
    const at = now().getTime();
    let entry = readiness;
    const reusable =
      entry !== undefined &&
      (!entry.done ||
        (entry.ok &&
          at >= entry.at &&
          at - entry.at < readinessCacheMilliseconds));
    if (entry === undefined || !reusable) {
      const fresh = {
        at,
        ready: probeReadiness(),
        done: false,
        ok: false,
      };
      void fresh.ready.then((ok) => {
        fresh.done = true;
        fresh.ok = ok;
      });
      readiness = fresh;
      entry = fresh;
    }
    if (!(await entry.ready)) {
      throw dependencyUnavailable();
    }
    return { status: 'ready' };
  });

  app.get('/.well-known/saker', { schema: discoverySchema }, () =>
    discoveryDocument(options.config, capabilities),
  );

  // What other Saker servers may ask of this one. Every rule is in the
  // database function behind each address: a follow only counts once this
  // server has called the other one back, and everything else needs the
  // secret token of an accepted follow. Nothing here needs a sign-in.
  const followFederationGateway = options.followFederationGateway;
  if (
    options.followFederation === true &&
    followFederationGateway !== undefined
  ) {
    const string = (maxLength: number) => ({ type: 'string', maxLength });
    const uuid = {
      type: 'string',
      pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
    };
    const token = string(128);
    const bodies: Record<FederationOperation, Record<string, unknown>> = {
      'request-follow': {
        p_follower: string(64),
        p_follower_id: uuid,
        p_follower_origin: string(300),
        p_target: string(64),
        p_token: token,
      },
      confirm: {
        p_follower: string(64),
        p_follower_id: uuid,
        p_target: string(64),
        p_target_origin: string(300),
        p_token: token,
      },
      pull: { p_token: token },
      unfollow: { p_token: token },
      like: { p_token: token, p_post_id: uuid, p_liked: { type: 'boolean' } },
      comment: {
        p_token: token,
        p_post_id: uuid,
        p_body: string(4000),
        p_client_id: uuid,
      },
      post: { p_token: token, p_post_id: uuid },
    };
    // Limits per follow (its token) and per asking server, so one caller
    // cannot use up what the others need. All servers may arrive from one
    // address behind a proxy, so the address alone says too little.
    const windows = new Map<string, { count: number; startedAt: number }>();
    const allowed = (key: string, max: number): boolean => {
      const now = Date.now();
      const window = windows.get(key);
      if (window === undefined || now - window.startedAt >= 60_000) {
        if (windows.size > 50_000) dropEndedWindows(windows, now);
        windows.set(key, { count: 1, startedAt: now });
        return true;
      }
      window.count += 1;
      return window.count <= max;
    };
    const text = (value: unknown): string =>
      typeof value === 'string' ? value : '';
    for (const operation of Object.keys(bodies) as FederationOperation[]) {
      const properties = bodies[operation];
      app.post<{ Body: Record<string, unknown> }>(
        `/api/v1/follow-federation/${operation}`,
        {
          // A request names its own server, so that name alone cannot be the
          // limit: per sender it stays well under what all servers share.
          config: {
            rateLimit: {
              max: operation === 'request-follow' ? 60 : 3000,
              timeWindow: '1 minute',
            },
          },
          bodyLimit: 16_384,
          preValidation: requireJsonContentType,
          schema: {
            body: {
              type: 'object',
              additionalProperties: false,
              required: Object.keys(properties),
              properties,
            },
          },
        },
        async (request, reply) => {
          const body = request.body;
          const within =
            operation === 'request-follow'
              ? allowed(`from:${text(body.p_follower_origin)}`, 30) &&
                allowed('requests', 300)
              : allowed(`${operation}:${text(body.p_token)}`, 120);
          if (!within) return reply.code(429).send({ error: 'slow_down' });
          try {
            const result = await followFederationGateway.call(
              federationOperations[operation],
              body,
            );
            if (operation === 'request-follow')
              options.followFederationCheckNow?.({
                token: text(body.p_token),
                origin: text(body.p_follower_origin),
                follower: text(body.p_follower),
                follower_id: text(body.p_follower_id),
                target: text(body.p_target),
              });
            return { result };
          } catch {
            // Never say why: the database's own message stays here.
            return reply.code(400).send({ error: 'refused' });
          }
        },
      );
    }

    // For people on this server: one post in full from someone they follow
    // on another server, so it opens like any other post. The database
    // checks that this person follows that account and was sent that post;
    // the other server decides what its stand-in follower may see.
    const fetchPost = options.followFederationFetchPost;
    if (fetchPost !== undefined) {
      app.get<{ Querystring: { account_id: string; post_id: string } }>(
        '/api/v1/follow-federation-viewer/post',
        {
          config: {
            sakerAuthenticated: true,
            rateLimit: { max: 60, timeWindow: '1 minute' },
          },
          schema: {
            querystring: {
              type: 'object',
              additionalProperties: false,
              required: ['account_id', 'post_id'],
              properties: { account_id: uuid, post_id: uuid },
            },
          },
        },
        async (request, reply) => {
          const principal = await authenticate(request, options.authVerifier);
          requireFirstParty(principal);
          const parameters = {
            p_user: principal.subject,
            p_account_id: request.query.account_id,
            p_post_id: request.query.post_id,
          };
          let route: unknown;
          let pending: unknown;
          try {
            route = await followFederationGateway.call(
              'viewer_post',
              parameters,
            );
            pending = await followFederationGateway.call(
              'viewer_pending_comments',
              parameters,
            );
          } catch {
            return reply.code(503).send({ error: 'unavailable' });
          }
          if (
            typeof route !== 'object' ||
            route === null ||
            typeof (route as Record<string, unknown>).token !== 'string' ||
            typeof (route as Record<string, unknown>).origin !== 'string'
          )
            return reply.code(404).send({ error: 'not_found' });
          const { token, origin } = route as { token: string; origin: string };
          const post = await fetchPost(origin, token, request.query.post_id);
          if (post === undefined)
            return reply.code(502).send({ error: 'other_server_unavailable' });
          return {
            ...post,
            pending_comments: Array.isArray(pending) ? pending : [],
          };
        },
      );
    }
  }

  // Clubs across servers. Other servers may ask for this server's clubs open to them, send a
  // join request (which counts only once this server has called theirs back), and, with the
  // token of a confirmed membership, check it or forward their member's requests. Every rule is
  // in the database function behind each address. People on this server reach clubs elsewhere
  // through the viewer routes, which forward with the membership's token.
  const clubWorker = options.clubFederationWorker;
  const clubGateway = options.followFederationGateway;
  const clubOrigin = options.clubFederationOrigin;
  if (
    clubWorker !== undefined &&
    clubGateway !== undefined &&
    clubOrigin !== undefined
  ) {
    const string = (maxLength: number) => ({ type: 'string', maxLength });
    const uuid = {
      type: 'string',
      pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
    };
    const token = string(128);
    const object = { type: 'object' };
    const bodies: Record<ClubOperation, Record<string, unknown>> = {
      'request-join': {
        p_member: string(64),
        p_member_id: uuid,
        p_member_origin: string(300),
        p_display_name: string(200),
        p_club_id: uuid,
        p_invite_code: string(32),
        p_share_activity: { type: 'boolean' },
        p_token: token,
      },
      confirm: {
        p_member: string(64),
        p_member_id: uuid,
        p_club_id: uuid,
        p_club_origin: string(300),
        p_token: token,
      },
      sync: { p_token: token, p_display_name: string(200), p_totals: object },
      leave: { p_token: token },
      call: {
        p_token: token,
        p_op: { type: 'string', enum: [...clubViewerOperations] },
        p_args: object,
        p_totals: object,
      },
      directory: { p_origin: string(300), p_query: string(100) },
      lookup: {
        p_origin: string(300),
        p_club_id: uuid,
        p_invite_code: string(32),
      },
    };
    const optional: Partial<Record<ClubOperation, string[]>> = {
      lookup: ['p_club_id', 'p_invite_code'],
    };
    const windows = new Map<string, { count: number; startedAt: number }>();
    const allowed = (key: string, max: number): boolean => {
      const now = Date.now();
      const window = windows.get(key);
      if (window === undefined || now - window.startedAt >= 60_000) {
        if (windows.size > 50_000) dropEndedWindows(windows, now);
        windows.set(key, { count: 1, startedAt: now });
        return true;
      }
      window.count += 1;
      return window.count <= max;
    };
    const text = (value: unknown): string =>
      typeof value === 'string' ? value : '';
    for (const operation of Object.keys(bodies) as ClubOperation[]) {
      const properties = bodies[operation];
      const skip = optional[operation] ?? [];
      app.post<{ Body: Record<string, unknown> }>(
        `/api/v1/club-federation/${operation}`,
        {
          config: {
            rateLimit: {
              // As for request-follow: what all servers share is 300 and 600.
              max:
                operation === 'request-join'
                  ? 60
                  : operation === 'directory' || operation === 'lookup'
                    ? 120
                    : 3000,
              timeWindow: '1 minute',
            },
          },
          bodyLimit: 16_384,
          preValidation: requireJsonContentType,
          schema: {
            body: {
              type: 'object',
              additionalProperties: false,
              required: Object.keys(properties).filter(
                (name) => !skip.includes(name),
              ),
              properties,
            },
          },
        },
        async (request, reply) => {
          const body = request.body;
          const within =
            operation === 'request-join'
              ? allowed(`club-from:${text(body.p_member_origin)}`, 30) &&
                allowed('club-requests', 300)
              : operation === 'directory' || operation === 'lookup'
                ? allowed(`club-list:${text(body.p_origin)}`, 60) &&
                  allowed('club-lists', 600)
                : allowed(`club-${operation}:${text(body.p_token)}`, 120);
          if (!within) return reply.code(429).send({ error: 'slow_down' });
          try {
            const result = await clubGateway.call(clubOperations[operation], {
              ...(operation === 'lookup'
                ? { p_club_id: null, p_invite_code: null }
                : {}),
              ...body,
            });
            if (operation === 'request-join')
              clubWorker.checkNow({
                token: text(body.p_token),
                origin: text(body.p_member_origin),
                member: text(body.p_member),
                member_id: text(body.p_member_id),
                club_id: text(body.p_club_id),
              });
            return { result };
          } catch {
            return reply.code(400).send({ error: 'refused' });
          }
        },
      );
    }

    // For people on this server, about clubs on other servers.
    const viewerConfig = {
      sakerAuthenticated: true,
      rateLimit: { max: 120, timeWindow: '1 minute' },
    };
    app.post<{
      Body: {
        membership_id: string;
        op: ClubViewerOperation;
        args?: Record<string, unknown>;
      };
    }>(
      '/api/v1/club-federation-viewer/call',
      {
        config: viewerConfig,
        bodyLimit: 16_384,
        preValidation: requireJsonContentType,
        schema: {
          body: {
            type: 'object',
            additionalProperties: false,
            required: ['membership_id', 'op'],
            properties: {
              membership_id: uuid,
              op: { type: 'string', enum: [...clubViewerOperations] },
              args: object,
            },
          },
        },
      },
      async (request, reply) => {
        const principal = await authenticate(request, options.authVerifier);
        requireFirstParty(principal);
        const { membership_id: membershipId, op } = request.body;
        const args = request.body.args ?? {};
        let route: unknown;
        let totals: unknown = null;
        try {
          route = await clubGateway.call('club_viewer_route', {
            p_user: principal.subject,
            p_membership_id: membershipId,
          });
          if (op === 'club' && typeof args.period_start === 'string') {
            const starts = Array.isArray(args.day_starts)
              ? args.day_starts.filter(
                  (value): value is string =>
                    typeof value === 'string' &&
                    /^[0-9T:.+\-Z]{10,40}$/.test(value),
                )
              : [];
            if (
              /^[0-9]{4}-[0-9]{2}-01$/.test(args.period_start) &&
              starts.length >= 29 &&
              starts.length <= 32
            )
              totals = await clubGateway.call('club_viewer_totals', {
                p_user: principal.subject,
                p_membership_id: membershipId,
                p_period_start: args.period_start,
                // A Postgres array literal; every entry was checked above.
                p_day_starts: `{${starts.map((value) => `"${value}"`).join(',')}}`,
              });
          }
        } catch {
          return reply.code(503).send({ error: 'unavailable' });
        }
        if (
          !isRecord(route) ||
          typeof route.token !== 'string' ||
          typeof route.origin !== 'string'
        )
          return reply.code(404).send({ error: 'not_found' });
        const origin = route.origin;
        const answer = await clubWorker.ask(origin, 'call', {
          p_token: route.token,
          p_op: op,
          p_args: args,
          p_totals: isRecord(totals) ? totals : {},
        });
        if (!isRecord(answer))
          return reply.code(502).send({ error: 'other_server_unavailable' });
        const bounded = boundClubAnswer(answer, origin) as Record<
          string,
          unknown
        >;
        if (bounded.ok === true && isRecord(bounded.result)) {
          await clubGateway
            .call('club_viewer_after', {
              p_user: principal.subject,
              p_membership_id: membershipId,
              p_answer: bounded.result,
              // Sharing turns on only when the member asked for it here.
              p_consent:
                op === 'set_membership' &&
                typeof args.share_activity === 'boolean'
                  ? args.share_activity
                  : null,
            })
            .catch(() => undefined);
          return { ok: true, result: bounded.result, server: route.server };
        }
        return {
          ok: false,
          reason:
            typeof bounded.reason === 'string' &&
            /^[a-z_]{1,48}$/.test(bounded.reason)
              ? bounded.reason
              : 'club_refused',
        };
      },
    );

    app.post<{
      Body: {
        server: string;
        query?: string;
        club_id?: string;
        invite_code?: string;
      };
    }>(
      '/api/v1/club-federation-viewer/find',
      {
        config: {
          ...viewerConfig,
          rateLimit: { max: 30, timeWindow: '1 minute' },
        },
        bodyLimit: 4_096,
        preValidation: requireJsonContentType,
        schema: {
          body: {
            type: 'object',
            additionalProperties: false,
            required: ['server'],
            properties: {
              server: string(300),
              query: string(100),
              club_id: uuid,
              invite_code: string(32),
            },
          },
        },
      },
      async (request, reply) => {
        const principal = await authenticate(request, options.authVerifier);
        requireFirstParty(principal);
        const origin = clubServerOrigin(request.body.server, clubOrigin);
        if (origin === undefined)
          return reply.code(400).send({ error: 'server_invalid' });
        const single =
          request.body.club_id !== undefined ||
          request.body.invite_code !== undefined;
        const answer = single
          ? await clubWorker.ask(origin, 'lookup', {
              p_origin: clubOrigin,
              ...(request.body.club_id === undefined
                ? {}
                : { p_club_id: request.body.club_id }),
              ...(request.body.invite_code === undefined
                ? {}
                : { p_invite_code: request.body.invite_code }),
            })
          : await clubWorker.ask(origin, 'directory', {
              p_origin: clubOrigin,
              p_query: request.body.query ?? '',
            });
        if (!isRecord(answer))
          return reply.code(502).send({ error: 'other_server_unavailable' });
        const bounded = boundClubAnswer(answer, origin) as Record<
          string,
          unknown
        >;
        const clubs = (
          single
            ? isRecord(bounded.club)
              ? [bounded.club]
              : []
            : Array.isArray(bounded.clubs)
              ? bounded.clubs
              : []
        ).filter(isRecord);
        return {
          server: origin.replace(/^https?:\/\//, ''),
          clubs: clubs
            .slice(0, 30)
            .map((club) => ({
              id: typeof club.id === 'string' ? club.id : null,
              name: typeof club.name === 'string' ? club.name.slice(0, 48) : '',
              description:
                typeof club.description === 'string'
                  ? club.description.slice(0, 500)
                  : '',
              visibility: club.visibility === 'private' ? 'private' : 'public',
              member_count:
                typeof club.member_count === 'number'
                  ? Math.max(
                      0,
                      Math.min(100_000, Math.trunc(club.member_count)),
                    )
                  : 0,
            }))
            .filter(
              (club) => club.id !== null && /^[0-9a-f-]{36}$/.test(club.id),
            ),
        };
      },
    );
  }

  app.get('/api/v1/instance', { schema: instanceSchema }, () =>
    instanceDocument(options.config, now(), capabilities),
  );

  app.put<{
    Body: DeviceRegistrationRequest;
    Params: DeviceParams;
    Reply: DeviceRegistrationResponse;
  }>(
    '/api/v1/devices/:deviceId',
    {
      config: {
        sakerAuthenticated: true,
        rateLimit: { max: 60, timeWindow: '1 minute' },
      },
      preValidation: requireJsonContentType,
      schema: deviceRegistrationSchema,
    },
    async (request) => {
      const principal = await authenticate(request, options.authVerifier);
      requireFirstParty(principal);
      if (!admitsLocalPrivateSync(options.config, options.localPrivateSync)) {
        requireSyncCanaryAdmission(principal, syncCanarySubjects);
      }
      requireCompatibleClient(
        request.body.protocol_version,
        request.body.client_version,
        options.config,
      );
      const result = await options.store.registerDevice(
        principal,
        request.params.deviceId,
        request.body,
      );
      return requireValidStoreReply(
        request,
        responseSchemas.deviceRegistration,
        result,
        (value) =>
          assertDeviceRegistrationReply(
            request.params.deviceId,
            options.config.minimumClientVersion,
            value,
          ),
      );
    },
  );

  app.post<{ Body: SyncCommandEnvelope; Reply: SyncPushReply }>(
    '/api/v1/sync/push',
    {
      bodyLimit: localSync ? maximumHealthRequestBytes : maximumRequestBytes,
      config: {
        sakerAuthenticated: true,
        rateLimit: { max: 120, timeWindow: '1 minute' },
      },
      preValidation: requireJsonContentType,
      schema: pushSchema,
    },
    async (request) => {
      const principal = await authenticate(request, options.authVerifier);
      requireFirstParty(principal);
      if (!admitsLocalPrivateSync(options.config, options.localPrivateSync)) {
        requireSyncCanaryAdmission(principal, syncCanarySubjects);
      }
      if (
        !localSync &&
        request.body.commands.some((c) => isPrivateDomainEntity(c.entity_type))
      ) {
        throw privateDomainUnavailable();
      }
      if (
        !localSync &&
        request.body.commands.some((c) => isHealthEntity(c.entity_type))
      ) {
        throw new ApiError(
          503,
          'health_sync_unavailable',
          'retryable_transport',
          'Health delivery is confined to the attested disposable local runtime.',
        );
      }
      if (
        !localSync &&
        request.body.commands.some(
          (command) => command.entity_type === 'workout',
        )
      ) {
        throw new ApiError(
          503,
          'workout_sync_unavailable',
          'retryable_transport',
          'Workout synchronization is not enabled.',
        );
      }
      if (
        !localSync &&
        request.body.commands.some((command) =>
          isNutritionEntity(command.entity_type),
        )
      ) {
        throw new ApiError(
          503,
          'nutrition_sync_unavailable',
          'retryable_transport',
          'Nutrition delivery is confined to the attested disposable local runtime.',
        );
      }
      if (
        !localSync &&
        request.body.commands.some((command) =>
          isPlannerEntity(command.entity_type),
        )
      ) {
        throw new ApiError(
          503,
          'planner_sync_unavailable',
          'retryable_transport',
          'Planner delivery is confined to the attested disposable local runtime.',
        );
      }
      if (
        !localSync &&
        request.body.commands.some(
          (command) => command.entity_type === 'routine',
        )
      ) {
        throw new ApiError(
          503,
          'routine_sync_unavailable',
          'retryable_transport',
          'Routine synchronization is not enabled.',
        );
      }
      if (
        !localSync &&
        request.body.commands.some(
          (command) => command.entity_type === 'custom_exercise',
        )
      ) {
        throw new ApiError(
          503,
          'custom_exercise_sync_unavailable',
          'retryable_transport',
          'Custom exercise synchronization is not enabled.',
        );
      }
      const validatedPush = validatePushEnvelope(
        request.body,
        options.config,
        now(),
      );
      const result = await options.store.push(principal, validatedPush);
      return requireValidStoreReply(
        request,
        responseSchemas.push,
        result,
        (value) => assertSyncPushReply(validatedPush, value),
      );
    },
  );

  app.get<{ Querystring: SyncPullRequest; Reply: SyncPullReply }>(
    '/api/v1/sync/pull',
    {
      config: {
        sakerAuthenticated: true,
        rateLimit: { max: 240, timeWindow: '1 minute' },
      },
      schema: pullSchema,
    },
    async (request) => {
      const principal = await authenticate(request, options.authVerifier);
      requireFirstParty(principal);
      if (!admitsLocalPrivateSync(options.config, options.localPrivateSync)) {
        requireSyncCanaryAdmission(principal, syncCanarySubjects);
      }
      requireCompatibleClient(
        request.query.protocol_version,
        request.query.client_version,
        options.config,
      );
      if (!localSync && request.query.domain === 'workouts') {
        throw new ApiError(
          503,
          'workout_sync_unavailable',
          'retryable_transport',
          'Workout synchronization is not enabled.',
        );
      }
      if (
        !localSync &&
        (request.query.domain === 'weight_goals' ||
          request.query.domain === 'private_preferences')
      ) {
        throw privateDomainUnavailable();
      }
      if (!localSync && request.query.domain === 'nutrition') {
        throw new ApiError(
          503,
          'nutrition_sync_unavailable',
          'retryable_transport',
          'Nutrition delivery is confined to the attested disposable local runtime.',
        );
      }
      if (request.query.domain === 'health') {
        if (!localSync)
          throw new ApiError(
            503,
            'health_sync_unavailable',
            'retryable_transport',
            'Health delivery is confined to the attested disposable local runtime.',
          );
        if (request.query.limit !== 1)
          throw new ApiError(
            400,
            'invalid_health_page',
            'permanent_request',
            'Health pages contain one bounded normalized observation.',
          );
      }
      if (!localSync && request.query.domain === 'planner') {
        throw new ApiError(
          503,
          'planner_sync_unavailable',
          'retryable_transport',
          'Planner delivery is confined to the attested disposable local runtime.',
        );
      }
      if (!localSync && request.query.domain === 'routines') {
        throw new ApiError(
          503,
          'routine_sync_unavailable',
          'retryable_transport',
          'Routine synchronization is not enabled.',
        );
      }
      if (!localSync && request.query.domain === 'custom_exercises') {
        throw new ApiError(
          503,
          'custom_exercise_sync_unavailable',
          'retryable_transport',
          'Custom exercise synchronization is not enabled.',
        );
      }
      const result = await options.store.pull(principal, request.query);
      return requireValidStoreReply(
        request,
        responseSchemas.pull,
        result,
        (value) => assertSyncPullReply(request.query, value),
      );
    },
  );

  app.post<{ Body: SyncSnapshotRequest; Reply: SyncSnapshotReply }>(
    '/api/v1/sync/snapshot',
    {
      config: {
        sakerAuthenticated: true,
        rateLimit: { max: 120, timeWindow: '1 minute' },
      },
      preValidation: requireJsonContentType,
      schema: snapshotSchema,
    },
    async (request) => {
      const principal = await authenticate(request, options.authVerifier);
      requireFirstParty(principal);
      if (!admitsLocalPrivateSync(options.config, options.localPrivateSync)) {
        requireSyncCanaryAdmission(principal, syncCanarySubjects);
      }
      requireCompatibleClient(
        request.body.protocol_version,
        request.body.client_version,
        options.config,
      );
      if (!localSync && request.body.domain === 'workouts') {
        throw new ApiError(
          503,
          'workout_sync_unavailable',
          'retryable_transport',
          'Workout synchronization is not enabled.',
        );
      }
      if (
        !localSync &&
        (request.body.domain === 'weight_goals' ||
          request.body.domain === 'private_preferences')
      ) {
        throw privateDomainUnavailable();
      }
      if (!localSync && request.body.domain === 'nutrition') {
        throw new ApiError(
          503,
          'nutrition_sync_unavailable',
          'retryable_transport',
          'Nutrition delivery is confined to the attested disposable local runtime.',
        );
      }
      if (request.body.domain === 'health') {
        if (!localSync)
          throw new ApiError(
            503,
            'health_sync_unavailable',
            'retryable_transport',
            'Health delivery is confined to the attested disposable local runtime.',
          );
        if (request.body.limit !== 1)
          throw new ApiError(
            400,
            'invalid_health_page',
            'permanent_request',
            'Health pages contain one bounded normalized observation.',
          );
      }
      if (!localSync && request.body.domain === 'planner') {
        throw new ApiError(
          503,
          'planner_sync_unavailable',
          'retryable_transport',
          'Planner delivery is confined to the attested disposable local runtime.',
        );
      }
      if (!localSync && request.body.domain === 'routines') {
        throw new ApiError(
          503,
          'routine_sync_unavailable',
          'retryable_transport',
          'Routine synchronization is not enabled.',
        );
      }
      if (!localSync && request.body.domain === 'custom_exercises') {
        throw new ApiError(
          503,
          'custom_exercise_sync_unavailable',
          'retryable_transport',
          'Custom exercise synchronization is not enabled.',
        );
      }
      const result = await options.store.snapshot(principal, request.body);
      return requireValidStoreReply(
        request,
        responseSchemas.snapshot,
        result,
        (value) => assertSyncSnapshotReply(request.body, value),
      );
    },
  );

  registerSemanticRoutes(app, {
    ...options,
    ...(options.garmin === undefined
      ? {}
      : {
          garminDays: garminDaysLookup(options.garmin),
          garminFilled: garminFilledLookup(options.garmin),
        }),
  });
  registerProgressionRoutes(app, options);
  registerConnectRoutes(app, options);
  registerChangeRoutes(app, options);
  if (options.personalKeys !== undefined) {
    registerPersonalKeyRoutes(app, options.personalKeys);
  }
  if (options.foodCatalog !== undefined) {
    registerFoodCatalogRoutes(app, {
      authVerifier: options.authVerifier,
      foodCatalog: options.foodCatalog,
    });
  }
  if (options.weather !== undefined) {
    registerWeatherRoutes(app, {
      authVerifier: options.authVerifier,
      weather: options.weather,
    });
  }
  if (options.billing !== undefined) {
    registerBillingRoutes(app, options.billing, options.authVerifier);
  }
  if (options.garmin !== undefined) {
    registerGarminRoutes(app, options.garmin, options.authVerifier);
  }
  if (options.hostedAi !== undefined) {
    registerHostedAiRoutes(app, {
      authVerifier: options.authVerifier,
      hostedAi: options.hostedAi,
      ...(options.billing === undefined ? {} : { billing: options.billing }),
    });
  }

  app.setNotFoundHandler((_request, reply) => {
    // Malformed targets can reach this handler outside the router's exception
    // boundary. Send through Fastify's error handler instead of throwing.
    return reply.send(
      new ApiError(
        404,
        'route_not_found',
        'permanent_request',
        'The requested route does not exist.',
      ),
    );
  });

  return app;
}

function requireSyncCanaryAdmission(
  principal: AuthenticatedPrincipal,
  syncCanarySubjects: ReadonlySet<string>,
): void {
  requireFirstParty(principal);
  if (!syncCanarySubjects.has(principal.subject)) {
    throw syncCanaryUnavailable();
  }
}

async function authenticate(
  request: FastifyRequest,
  verifier: AuthVerifier,
): Promise<AuthenticatedPrincipal> {
  const principal = await authenticateRequest(request, verifier);
  if (!principal.subject) throw authenticationRequired('invalid_subject');
  return principal;
}

function requireJsonContentType(
  request: FastifyRequest,
  _reply: FastifyReply,
  done: HookHandlerDoneFunction,
): void {
  const contentType = request.headers['content-type'];
  if (
    typeof contentType !== 'string' ||
    !/^application\/json(?:\s*;|$)/i.test(contentType)
  ) {
    done(
      new ApiError(
        415,
        'unsupported_media_type',
        'permanent_request',
        'Content-Type must be application/json.',
      ),
    );
    return;
  }
  done();
}

function requireValidStoreReply<T>(
  request: FastifyRequest,
  schema: Readonly<Record<string, unknown>>,
  value: T,
  assertSemantics: (value: T) => void,
): T {
  try {
    const valid = request.validateInput(
      value,
      schema as Record<string, unknown>,
    );
    if (!valid) throw new RangeError('Invalid Saker sync reply shape.');
    assertSemantics(value);
  } catch {
    throw new ApiError(
      500,
      'invalid_sync_store_response',
      'unexpected',
      'Synchronization storage returned an invalid response.',
    );
  }
  return value;
}

function normalizeError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  const fastifyError = error as Error & {
    statusCode?: number;
    validation?: unknown;
  };
  if (fastifyError.statusCode === 429) {
    return new ApiError(
      429,
      'rate_limited',
      'rate_limited',
      'Too many requests.',
      { retryAfterSeconds: 60 },
    );
  }
  if (fastifyError.statusCode === 413) {
    return new ApiError(
      413,
      'request_too_large',
      'permanent_request',
      'The request body exceeds the allowed size.',
    );
  }
  if (fastifyError.statusCode === 415) {
    return new ApiError(
      415,
      'unsupported_media_type',
      'permanent_request',
      'Content-Type must be application/json.',
    );
  }
  if (
    fastifyError.validation !== undefined ||
    fastifyError.statusCode === 400
  ) {
    return new ApiError(
      400,
      'invalid_request',
      'permanent_request',
      'The request is malformed or contains invalid fields.',
    );
  }
  return new ApiError(
    500,
    'unexpected_error',
    'unexpected',
    'An unexpected server error occurred.',
  );
}

function privateDomainUnavailable(): ApiError {
  return new ApiError(
    503,
    'private_domain_sync_unavailable',
    'retryable_transport',
    'Weight goal and preference delivery is confined to the attested disposable local runtime.',
  );
}

/**
 * Makes room in a table of rate-limit windows by dropping those that have
 * ended, then the oldest. Never empties it, so flooding it with made-up
 * keys cannot reset everyone else's limits.
 */
export function dropEndedWindows(
  windows: Map<string, { count: number; startedAt: number }>,
  now: number,
  keep = 50_000,
): void {
  for (const [key, window] of windows)
    if (now - window.startedAt >= 60_000) windows.delete(key);
  // Maps keep insertion order: the first keys are the oldest.
  for (const key of windows.keys()) {
    if (windows.size <= keep) break;
    windows.delete(key);
  }
}
