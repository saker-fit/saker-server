import type { FastifyInstance, FastifyRequest } from 'fastify';
import { bearerTokenFromAuthorization, type AuthVerifier } from './auth.js';
import { ApiError, authenticationRequired } from './errors.js';
import type { AuthenticatedPrincipal } from './protocol.js';
import { publicationReadIsEmpty } from './publication-read-request.js';
import type {
  PublicationVersionedReactionStore,
  PublicationVersionedNotificationStore,
  PublicationReactionStore,
  PublicationNotificationStore,
} from './publication-engagement-store.js';
import { rejectDuplicateKeys } from './publication-review.js';
import { requireFirstParty } from './permissions.js';
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const operation =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const id = (v: unknown): v is string => typeof v === 'string' && uuid.test(v);
const date = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString() === v;
function invalidRequest(): never {
  throw new ApiError(
    400,
    'invalid_publication_engagement_request',
    'permanent_request',
    'Invalid publication engagement request.',
  );
}
function invalidResponse(): never {
  throw new ApiError(
    502,
    'invalid_publication_engagement_response',
    'retryable_transport',
    'Publication engagement is unavailable.',
  );
}
function object(
  raw: unknown,
  keys: readonly string[],
  fail: () => never,
): Record<string, unknown> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) fail();
  const value = raw as Record<string, unknown>;
  if (
    Object.keys(value).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(value, k))
  )
    fail();
  return Object.fromEntries(keys.map((key) => [key, value[key]]));
}
function json(r: FastifyRequest): unknown {
  if (
    !Buffer.isBuffer(r.body) ||
    r.body.length === 0 ||
    r.body.length > 1024 ||
    r.body.subarray(0, 3).equals(Buffer.from([239, 187, 191]))
  )
    invalidRequest();
  try {
    const text = new TextDecoder('utf8', { fatal: true }).decode(r.body);
    rejectDuplicateKeys(text);
    return JSON.parse(text) as unknown;
  } catch {
    invalidRequest();
  }
}
function empty(r: FastifyRequest): void {
  if (!publicationReadIsEmpty(r)) invalidRequest();
}
function noQuery(r: FastifyRequest): void {
  if (Object.keys(r.query as object).length !== 0) invalidRequest();
}
function reaction(
  raw: unknown,
  post: string,
  owner: string,
  expected: {
    request?: string;
    reaction?: string;
    comment?: string | null;
    undone?: boolean;
  },
): Record<string, unknown> {
  const v = object(
    raw,
    [
      'reaction_version',
      'request_id',
      'reaction_id',
      'post_id',
      'comment_id',
      'actor_id',
      'reaction_revision',
      'state',
      'created_at',
      'undone_at',
    ],
    invalidResponse,
  );
  if (
    v.reaction_version !== 1 ||
    v.post_id !== post ||
    !id(v.request_id) ||
    !operation.test(v.request_id) ||
    !id(v.reaction_id) ||
    !id(v.actor_id) ||
    new Set([owner, post, v.reaction_id, v.actor_id]).size !== 4 ||
    !(
      v.comment_id === null ||
      (id(v.comment_id) &&
        ![owner, post, v.reaction_id, v.actor_id].includes(v.comment_id))
    ) ||
    !date(v.created_at) ||
    (expected.request !== undefined && v.request_id !== expected.request) ||
    (expected.reaction !== undefined && v.reaction_id !== expected.reaction) ||
    (expected.comment !== undefined && v.comment_id !== expected.comment) ||
    (expected.undone === true && v.state !== 'undone') ||
    !(
      (v.state === 'liked' &&
        v.reaction_revision === 1 &&
        v.undone_at === null) ||
      (v.state === 'undone' &&
        v.reaction_revision === 2 &&
        date(v.undone_at) &&
        v.undone_at >= v.created_at)
    )
  )
    invalidResponse();
  return v;
}
function notification(
  raw: unknown,
  owner: string,
  expected?: string,
  read = false,
  version: 1 | 2 = 1,
): Record<string, unknown> {
  const v = object(
    raw,
    [
      'publication_notification_version',
      'notification_id',
      'kind',
      'actor_id',
      'post_id',
      'comment_id',
      'created_at',
      'read_at',
    ],
    invalidResponse,
  );
  if (
    v.publication_notification_version !== version ||
    !id(v.notification_id) ||
    !id(v.actor_id) ||
    !id(v.post_id) ||
    new Set([owner, v.notification_id, v.actor_id, v.post_id]).size !== 4 ||
    (expected !== undefined && v.notification_id !== expected) ||
    !date(v.created_at) ||
    !(v.read_at === null || (date(v.read_at) && v.read_at >= v.created_at)) ||
    (read && v.read_at === null) ||
    !(
      (v.kind === 'post_like' && v.comment_id === null) ||
      (typeof v.kind === 'string' &&
        ['comment_like', 'comment', 'reply'].includes(v.kind) &&
        id(v.comment_id) &&
        ![owner, v.notification_id, v.actor_id, v.post_id].includes(
          v.comment_id,
        ))
    )
  )
    invalidResponse();
  return v;
}
interface Target {
  Params: { postId: string; reactionId?: string };
}
export function registerPublicationEngagementRoutes(
  app: FastifyInstance,
  reactions: PublicationReactionStore | undefined,
  notifications: PublicationNotificationStore | undefined,
  verifier: AuthVerifier,
  versionedReactions?: PublicationVersionedReactionStore,
  versionedNotifications?: PublicationVersionedNotificationStore,
): void {
  app.register((scope, _options, done) => {
    const principals = new WeakMap<FastifyRequest, AuthenticatedPrincipal>();
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer' },
      (_r, b, finish) => finish(null, b),
    );
    scope.addHook('onRequest', async (r, reply) => {
      void reply.header('cache-control', 'no-store');
      const p = await verifier.verifyBearerToken(
        bearerTokenFromAuthorization(r.headers.authorization),
      );
      // Delegated or externally scoped tokens never act as the owner here.
      requireFirstParty(p);
      if (!id(p.subject) || !id(p.sessionId))
        throw authenticationRequired('invalid_subject');
      principals.set(r, p);
    });
    const principal = (r: FastifyRequest) => {
      const p = principals.get(r);
      if (p === undefined) throw authenticationRequired();
      return p;
    };
    const target = (r: FastifyRequest<Target>) => {
      if (
        !id(r.params.postId) ||
        (r.params.reactionId !== undefined && !id(r.params.reactionId))
      )
        invalidRequest();
      return r.params.postId;
    };
    const currentReactions = (): PublicationVersionedReactionStore => {
      if (versionedReactions === undefined) invalidRequest();
      return versionedReactions;
    };
    const currentNotifications = (): PublicationVersionedNotificationStore => {
      if (versionedNotifications === undefined) invalidRequest();
      return versionedNotifications;
    };
    const revision = (value: unknown): value is number =>
      typeof value === 'number' &&
      Number.isInteger(value) &&
      value >= 1 &&
      value <= 2147483647;
    const readVersion = (
      r: FastifyRequest,
      allowed: readonly string[],
      installed: boolean,
    ): 1 | 2 => {
      const q = r.query as Record<string, unknown>;
      if (
        Object.keys(q).some(
          (key) => ![...allowed, 'read_version'].includes(key),
        ) ||
        (q.read_version !== undefined && (q.read_version !== '2' || !installed))
      )
        invalidRequest();
      return q.read_version === undefined ? 1 : 2;
    };
    if (reactions !== undefined) {
      scope.post<Target>(
        '/api/v1/social-publications/:postId/reactions',
        {
          bodyLimit: 1024,
          config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
        },
        async (r) => {
          const post = target(r),
            p = principal(r);
          noQuery(r);
          const raw = json(r);
          if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
            invalidRequest();
          const candidate = raw as Record<string, unknown>,
            v2 =
              Object.hasOwn(candidate, 'write_version') ||
              Object.hasOwn(candidate, 'publication_revision');
          if (
            v2 &&
            (candidate.write_version !== 2 ||
              !revision(candidate.publication_revision) ||
              versionedReactions === undefined)
          )
            invalidRequest();
          const b = object(
            raw,
            [
              'request_id',
              'comment_id',
              ...(v2 ? ['write_version', 'publication_revision'] : []),
            ],
            invalidRequest,
          );
          if (
            typeof b.request_id !== 'string' ||
            !operation.test(b.request_id) ||
            !(
              b.comment_id === null ||
              (id(b.comment_id) && b.comment_id !== post)
            )
          )
            invalidRequest();
          return reaction(
            await (v2
              ? currentReactions().likePublicationV2(
                  p,
                  post,
                  b.publication_revision as number,
                  b.request_id,
                  b.comment_id,
                )
              : reactions.likePublication(p, post, b.request_id, b.comment_id)),
            post,
            p.subject,
            { request: b.request_id, comment: b.comment_id },
          );
        },
      );
      scope.delete<Target>(
        '/api/v1/social-publications/:postId/reactions/:reactionId',
        { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
        async (r) => {
          const post = target(r),
            p = principal(r);
          noQuery(r);
          empty(r);
          const reactionId = r.params.reactionId ?? invalidRequest();
          return reaction(
            await reactions.unlikePublication(p, post, reactionId),
            post,
            p.subject,
            { reaction: reactionId, undone: true },
          );
        },
      );
      scope.get<Target>(
        '/api/v1/social-publications/:postId/engagement',
        { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
        async (r) => {
          const post = target(r),
            p = principal(r);
          empty(r);
          const q = r.query as Record<string, unknown>,
            version = readVersion(
              r,
              ['comment_id', 'revision'],
              versionedReactions !== undefined,
            );
          if (
            version === 1
              ? q.revision !== undefined
              : typeof q.revision !== 'string' ||
                !/^[1-9][0-9]{0,9}$/.test(q.revision) ||
                !revision(Number(q.revision))
          )
            invalidRequest();
          if (
            Object.keys(q).some(
              (k) => !['comment_id', 'read_version', 'revision'].includes(k),
            ) ||
            (q.comment_id !== undefined &&
              (!id(q.comment_id) || q.comment_id === post))
          )
            invalidRequest();
          const comment = q.comment_id ?? null;
          const v = object(
            await (version === 2
              ? currentReactions().readPublicationEngagementV2(
                  p,
                  post,
                  Number(q.revision),
                  comment,
                )
              : reactions.readPublicationEngagement(p, post, comment)),
            [
              'engagement_version',
              ...(version === 2 ? ['publication_revision'] : []),
              'post_id',
              'comment_id',
              'like_count',
              'liked_by_me',
              'my_reaction_id',
            ],
            invalidResponse,
          );
          if (
            v.engagement_version !== version ||
            (version === 2 && v.publication_revision !== Number(q.revision)) ||
            v.post_id !== post ||
            v.comment_id !== comment ||
            !Number.isSafeInteger(v.like_count) ||
            (v.like_count as number) < 0 ||
            (v.like_count as number) > 8192 ||
            typeof v.liked_by_me !== 'boolean' ||
            !(v.liked_by_me
              ? id(v.my_reaction_id) &&
                ![p.subject, post, comment].includes(v.my_reaction_id) &&
                (v.like_count as number) > 0
              : v.my_reaction_id === null)
          )
            invalidResponse();
          return v;
        },
      );
    }
    if (notifications !== undefined) {
      scope.get(
        '/api/v1/social-publication-notifications',
        { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
        async (r) => {
          const p = principal(r);
          empty(r);
          const q = r.query as Record<string, unknown>,
            version = readVersion(
              r,
              ['limit', 'before'],
              versionedNotifications !== undefined,
            );
          if (
            Object.keys(q).some(
              (k) => !['limit', 'before', 'read_version'].includes(k),
            ) ||
            (q.limit !== undefined &&
              (typeof q.limit !== 'string' ||
                !/^([1-9]|[1-4][0-9]|50)$/.test(q.limit))) ||
            (q.before !== undefined && !id(q.before))
          )
            invalidRequest();
          const limit = q.limit === undefined ? 20 : Number(q.limit),
            before = q.before;
          const v = object(
            await (version === 2
              ? currentNotifications().listPublicationNotificationsV2(
                  p,
                  limit,
                  before,
                )
              : notifications.listPublicationNotifications(p, limit, before)),
            ['publication_notification_version', 'items', 'next_before'],
            invalidResponse,
          );
          if (
            v.publication_notification_version !== version ||
            !Array.isArray(v.items) ||
            v.items.length > limit ||
            !(v.next_before === null || id(v.next_before))
          )
            invalidResponse();
          const rows = v.items.map((item) =>
              notification(item, p.subject, undefined, false, version),
            ),
            ids = rows.map((row) => row.notification_id);
          if (
            new Set(ids).size !== ids.length ||
            (before !== undefined && ids.includes(before)) ||
            (v.next_before !== null &&
              (ids.length === 0 || v.next_before !== ids.at(-1))) ||
            Buffer.byteLength(JSON.stringify({ ...v, items: rows })) > 65536
          )
            invalidResponse();
          return { ...v, items: rows };
        },
      );
      scope.get(
        '/api/v1/social-publication-notifications/count',
        { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
        async (r) => {
          const p = principal(r);
          empty(r);
          const version = readVersion(
            r,
            [],
            versionedNotifications !== undefined,
          );
          const v = object(
            await (version === 2
              ? currentNotifications().countPublicationNotificationsV2(p)
              : notifications.countPublicationNotifications(p)),
            ['publication_notification_version', 'unread_count'],
            invalidResponse,
          );
          if (
            v.publication_notification_version !== version ||
            !Number.isSafeInteger(v.unread_count) ||
            (v.unread_count as number) < 0
          )
            invalidResponse();
          return v;
        },
      );
      scope.put<{ Params: { notificationId: string } }>(
        '/api/v1/social-publication-notifications/:notificationId/read',
        { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
        async (r) => {
          const p = principal(r);
          empty(r);
          const version = readVersion(
            r,
            [],
            versionedNotifications !== undefined,
          );
          if (!id(r.params.notificationId)) invalidRequest();
          return notification(
            await (version === 2
              ? currentNotifications().markPublicationNotificationReadV2(
                  p,
                  r.params.notificationId,
                )
              : notifications.markPublicationNotificationRead(
                  p,
                  r.params.notificationId,
                )),
            p.subject,
            r.params.notificationId,
            true,
            version,
          );
        },
      );
    }
    done();
  });
}
