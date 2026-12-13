import type { FastifyInstance, FastifyRequest } from 'fastify';
import { bearerTokenFromAuthorization, type AuthVerifier } from './auth.js';
import { ApiError, authenticationRequired } from './errors.js';
import type { AuthenticatedPrincipal } from './protocol.js';
import {
  parseWorkoutPublicationReview,
  validatePublicationTitle,
} from './publication-review.js';
import { publicationReadIsEmpty } from './publication-read-request.js';
import type {
  RoutineTemplateStore,
  VersionedRoutineTemplateStore,
} from './routine-template-store.js';
import { requireFirstParty } from './permissions.js';

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const envelope = [
  'template_read_version',
  'actor_id',
  'post_id',
  'publication_revision',
  'published_at',
  'audience',
];
type Version = 1 | 2;

/** Explicit authenticated recipient composition; v2 never falls back to v1. */
export function registerRoutineTemplateRoutes(
  app: FastifyInstance,
  store: RoutineTemplateStore,
  verifier: AuthVerifier,
  versioned?: VersionedRoutineTemplateStore,
): void {
  app.register((scope, _options, done) => {
    const principals = new WeakMap<FastifyRequest, AuthenticatedPrincipal>();
    scope.addHook('onRequest', async (request, reply) => {
      void reply.header('cache-control', 'no-store');
      const principal = await verifier.verifyBearerToken(
        bearerTokenFromAuthorization(request.headers.authorization),
      );
      // Delegated or externally scoped tokens never act as the owner here.
      requireFirstParty(principal);
      if (
        !uuid.test(principal.subject) ||
        !uuid.test(principal.sessionId ?? '')
      )
        throw authenticationRequired('invalid_subject');
      principals.set(request, principal);
    });
    const principalFor = (request: FastifyRequest): AuthenticatedPrincipal => {
      const principal = principals.get(request);
      if (principal === undefined) throw authenticationRequired();
      return principal;
    };
    const versionedFor = (): VersionedRoutineTemplateStore => {
      if (versioned === undefined) invalidRequest();
      return versioned;
    };
    const chooseVersion = (
      request: FastifyRequest,
      allowed: readonly string[],
    ): Version => {
      const query = request.query as Record<string, unknown>;
      if (
        !publicationReadIsEmpty(request) ||
        Object.keys(query).some(
          (key) => ![...allowed, 'read_version'].includes(key),
        ) ||
        (query.read_version !== undefined &&
          (query.read_version !== '2' || versioned === undefined))
      )
        invalidRequest();
      return query.read_version === undefined ? 1 : 2;
    };
    scope.get<{ Params: { userId: string } }>(
      '/api/v1/profiles/:userId/routine-template-actor',
      { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
      async (request) => {
        const version = chooseVersion(request, []),
          profile = request.params.userId;
        if (!uuid.test(profile)) invalidRequest();
        const raw =
          version === 2
            ? await versionedFor().resolveRoutineTemplateActorV2(
                principalFor(request),
                profile,
              )
            : await store.resolveRoutineTemplateActor(
                principalFor(request),
                profile,
              );
        const value = object(raw, [
          'actor_lookup_version',
          'profile_user_id',
          'actor_id',
        ]);
        if (
          value.actor_lookup_version !== version ||
          value.profile_user_id !== profile ||
          !(
            value.actor_id === null ||
            (typeof value.actor_id === 'string' &&
              uuid.test(value.actor_id) &&
              value.actor_id !== profile)
          )
        )
          invalidResponse();
        return {
          actor_lookup_version: version,
          profile_user_id: profile,
          actor_id: value.actor_id,
        };
      },
    );
    scope.get<{
      Params: { actorId: string };
      Querystring: { limit?: string; before?: string; read_version?: string };
    }>(
      '/api/v1/actors/:actorId/routine-templates',
      { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
      async (request) => {
        const version = chooseVersion(request, ['limit', 'before']),
          actor = request.params.actorId,
          query = request.query;
        if (
          !uuid.test(actor) ||
          (query.limit !== undefined &&
            (typeof query.limit !== 'string' ||
              !/^(?:[1-9]|[1-4][0-9]|50)$/.test(query.limit))) ||
          (query.before !== undefined &&
            (typeof query.before !== 'string' || !uuid.test(query.before)))
        )
          invalidRequest();
        const limit = query.limit === undefined ? 20 : Number(query.limit);
        const raw =
          version === 2
            ? await versionedFor().listRoutineTemplatesV2(
                principalFor(request),
                actor,
                limit,
                query.before,
              )
            : await store.listRoutineTemplates(
                principalFor(request),
                actor,
                limit,
                query.before,
              );
        if (!Array.isArray(raw) || raw.length > limit) invalidResponse();
        const seen = new Set<string>();
        let prior: Record<string, unknown> | undefined;
        const items = raw.map((raw: unknown) => {
          const item = summary(raw, version),
            post = item.post_id as string;
          if (
            item.actor_id !== actor ||
            seen.has(post) ||
            post === query.before ||
            (prior !== undefined &&
              (prior.published_at as string) < (item.published_at as string))
          )
            invalidResponse();
          seen.add(post);
          prior = item;
          return item;
        });
        return {
          template_read_version: version,
          actor_id: actor,
          items,
          next_before: items.length === limit ? items.at(-1)?.post_id : null,
        };
      },
    );
    scope.get<{ Params: { postId: string } }>(
      '/api/v1/routine-templates/:postId',
      { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
      async (request) => {
        const version = chooseVersion(request, []),
          post = request.params.postId;
        if (!uuid.test(post)) invalidRequest();
        const raw =
          version === 2
            ? await versionedFor().readRoutineTemplateV2(
                principalFor(request),
                post,
              )
            : await store.readRoutineTemplate(principalFor(request), post);
        const value = object(raw, [
          ...envelope,
          ...(version === 2 ? ['updated_at'] : []),
          'projection',
        ]);
        const checked = validateEnvelope(value, version);
        if (checked.post_id !== post) invalidResponse();
        try {
          const reviewed = parseWorkoutPublicationReview(
            Buffer.from(
              JSON.stringify({
                publication_version: 1,
                caption: '',
                audience: checked.audience,
                projection: value.projection,
                media: [],
              }),
            ),
          );
          if (reviewed.review.projection.kind !== 'routine_template')
            invalidResponse();
          return { ...checked, projection: reviewed.review.projection };
        } catch {
          invalidResponse();
        }
      },
    );
    done();
  });
}
function summary(raw: unknown, version: Version): Record<string, unknown> {
  const value = object(
    raw,
    [...envelope, ...(version === 2 ? ['updated_at'] : []), 'exercise_count'],
    ['title'],
  );
  const checked = validateEnvelope(value, version);
  if (!integer(value.exercise_count, 0, 100)) invalidResponse();
  if ('title' in value) {
    try {
      validatePublicationTitle(value.title);
    } catch {
      invalidResponse();
    }
  }
  return {
    ...checked,
    exercise_count: value.exercise_count,
    ...('title' in value ? { title: value.title } : {}),
  };
}
function validateEnvelope(
  value: Record<string, unknown>,
  version: Version,
): Record<string, unknown> {
  if (
    value.template_read_version !== version ||
    (version === 1
      ? value.publication_revision !== 1
      : !integer(value.publication_revision, 1, 2147483647)) ||
    typeof value.actor_id !== 'string' ||
    !uuid.test(value.actor_id) ||
    typeof value.post_id !== 'string' ||
    !uuid.test(value.post_id) ||
    value.actor_id === value.post_id ||
    !['public', 'followers'].includes(value.audience as string) ||
    !timestamp(value.published_at) ||
    (version === 2 && !timestamp(value.updated_at))
  )
    invalidResponse();
  return {
    template_read_version: version,
    actor_id: value.actor_id,
    post_id: value.post_id,
    publication_revision: value.publication_revision,
    published_at: value.published_at,
    audience: value.audience,
    ...(version === 2 ? { updated_at: value.updated_at } : {}),
  };
}
function integer(value: unknown, min: number, max: number): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}
function timestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  );
}
function object(
  raw: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    invalidResponse();
  const value = raw as Record<string, unknown>;
  if (
    required.some((key) => !Object.hasOwn(value, key)) ||
    Object.keys(value).some(
      (key) => !required.includes(key) && !optional.includes(key),
    )
  )
    invalidResponse();
  return Object.fromEntries(
    [...required, ...optional.filter((key) => Object.hasOwn(value, key))].map(
      (key) => [key, value[key]],
    ),
  );
}
function invalidRequest(): never {
  throw new ApiError(
    400,
    'invalid_template_request',
    'permanent_request',
    'The template request is invalid.',
  );
}
function invalidResponse(): never {
  throw new ApiError(
    502,
    'template_response_invalid',
    'retryable_transport',
    'The template response is invalid.',
  );
}
