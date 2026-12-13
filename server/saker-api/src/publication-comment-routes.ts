import type { FastifyInstance, FastifyRequest } from 'fastify';
import { bearerTokenFromAuthorization, type AuthVerifier } from './auth.js';
import { ApiError, authenticationRequired } from './errors.js';
import type { AuthenticatedPrincipal } from './protocol.js';
import { publicationReadIsEmpty } from './publication-read-request.js';
import type {
  PublicationCommentStore,
  PublicationVersionedCommentStore,
} from './publication-comment-store.js';
import { rejectDuplicateKeys } from './publication-review.js';
import { requireFirstParty } from './permissions.js';
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const operation =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
interface Target {
  Params: { postId: string; commentId?: string };
}
function invalidRequest(): never {
  throw new ApiError(
    400,
    'invalid_publication_comment_request',
    'permanent_request',
    'Invalid publication comment request.',
  );
}
function invalidResponse(): never {
  throw new ApiError(
    502,
    'invalid_publication_comment_response',
    'retryable_transport',
    'Publication comments are unavailable.',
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
function authored(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.trim().length > 0 &&
    Array.from(raw).length <= 2000 &&
    Buffer.byteLength(raw, 'utf8') <= 8000 &&
    Array.from(raw).every((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code !== 127 && (code >= 32 || [9, 10, 13].includes(code));
    }) &&
    !/[\ud800-\udfff]/u.test(raw)
  );
}
function date(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(raw) &&
    Number.isFinite(Date.parse(raw)) &&
    new Date(raw).toISOString() === raw
  );
}
function parent(raw: unknown, id: unknown): boolean {
  return (
    raw === null || (typeof raw === 'string' && uuid.test(raw) && raw !== id)
  );
}
function receipt(
  raw: unknown,
  post: string,
  owner: string,
  expectedComment?: string,
  request?: string,
  expectedParent?: string | null,
  deleted = false,
): unknown {
  const v = object(
    raw,
    [
      'comment_version',
      'request_id',
      'comment_id',
      'post_id',
      'actor_id',
      'parent_comment_id',
      'comment_revision',
      'state',
      'created_at',
      'deleted_at',
    ],
    invalidResponse,
  );
  if (
    v.comment_version !== 1 ||
    v.post_id !== post ||
    (expectedParent !== undefined && v.parent_comment_id !== expectedParent) ||
    (deleted && v.state !== 'deleted') ||
    typeof v.request_id !== 'string' ||
    !operation.test(v.request_id) ||
    (request !== undefined && v.request_id !== request) ||
    typeof v.comment_id !== 'string' ||
    !uuid.test(v.comment_id) ||
    (expectedComment !== undefined && v.comment_id !== expectedComment) ||
    typeof v.actor_id !== 'string' ||
    !uuid.test(v.actor_id) ||
    new Set([owner, post, v.comment_id, v.actor_id]).size !== 4 ||
    !parent(v.parent_comment_id, v.comment_id) ||
    !date(v.created_at) ||
    !(
      (v.state === 'created' &&
        v.comment_revision === 1 &&
        v.deleted_at === null) ||
      (v.state === 'deleted' &&
        v.comment_revision === 2 &&
        date(v.deleted_at) &&
        v.deleted_at >= v.created_at)
    )
  )
    invalidResponse();
  return v;
}
function view(
  raw: unknown,
  post: string,
  owner: string,
  expectedComment?: string,
  expectedRevision?: number,
): Record<string, unknown> {
  const v = object(
    raw,
    [
      'comment_read_version',
      ...(expectedRevision === undefined ? [] : ['publication_revision']),
      'post_id',
      'comment_id',
      'actor_id',
      'parent_comment_id',
      'body',
      'state',
      'created_at',
      'can_delete',
    ],
    invalidResponse,
  );
  if (
    v.comment_read_version !== (expectedRevision === undefined ? 1 : 2) ||
    (expectedRevision !== undefined &&
      v.publication_revision !== expectedRevision) ||
    v.post_id !== post ||
    typeof v.comment_id !== 'string' ||
    !uuid.test(v.comment_id) ||
    v.comment_id === post ||
    v.comment_id === owner ||
    (expectedComment !== undefined && v.comment_id !== expectedComment) ||
    !parent(v.parent_comment_id, v.comment_id) ||
    !date(v.created_at) ||
    typeof v.can_delete !== 'boolean' ||
    !(
      (v.state === 'deleted' && v.body === null && v.actor_id === null) ||
      (v.state === 'visible' &&
        authored(v.body) &&
        typeof v.actor_id === 'string' &&
        uuid.test(v.actor_id) &&
        new Set([owner, post, v.comment_id, v.actor_id]).size === 4)
    )
  )
    invalidResponse();
  return v;
}
export function registerPublicationCommentRoutes(
  app: FastifyInstance,
  store: PublicationCommentStore,
  verifier: AuthVerifier,
  versioned?: PublicationVersionedCommentStore,
): void {
  app.register((scope, _options, done) => {
    const principals = new WeakMap<FastifyRequest, AuthenticatedPrincipal>();
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer' },
      (_request, body, finish) => finish(null, body),
    );
    scope.addHook('onRequest', async (request, reply) => {
      void reply.header('cache-control', 'no-store');
      const p = await verifier.verifyBearerToken(
        bearerTokenFromAuthorization(request.headers.authorization),
      );
      // Delegated or externally scoped tokens never act as the owner here.
      requireFirstParty(p);
      if (!uuid.test(p.subject) || !uuid.test(p.sessionId ?? ''))
        throw authenticationRequired('invalid_subject');
      principals.set(request, p);
    });
    const principal = (r: FastifyRequest) => {
      const p = principals.get(r);
      if (p === undefined) throw authenticationRequired();
      return p;
    };
    const target = (r: FastifyRequest<Target>, query = false) => {
      if (
        !uuid.test(r.params.postId) ||
        (r.params.commentId !== undefined && !uuid.test(r.params.commentId)) ||
        (!query && Object.keys(r.query as object).length !== 0)
      )
        invalidRequest();
      return r.params.postId;
    };
    const empty = (r: FastifyRequest) => {
      if (!publicationReadIsEmpty(r)) invalidRequest();
    };
    const current = (): PublicationVersionedCommentStore => {
      if (versioned === undefined) invalidRequest();
      return versioned;
    };
    const revision = (value: unknown): value is number =>
      typeof value === 'number' &&
      Number.isInteger(value) &&
      value >= 1 &&
      value <= 2147483647;
    const readTarget = (r: FastifyRequest<Target>, page = false) => {
      const post = target(r, true),
        q = r.query as Record<string, unknown>;
      const allowed = page
        ? ['read_version', 'revision', 'limit', 'before']
        : ['read_version', 'revision'];
      if (Object.keys(q).some((key) => !allowed.includes(key)))
        invalidRequest();
      if (q.read_version === undefined) {
        if (q.revision !== undefined) invalidRequest();
        return { post, expected: undefined };
      }
      if (
        q.read_version !== '2' ||
        versioned === undefined ||
        typeof q.revision !== 'string' ||
        !/^[1-9][0-9]{0,9}$/.test(q.revision) ||
        !revision(Number(q.revision))
      )
        invalidRequest();
      return { post, expected: Number(q.revision) };
    };
    scope.post<Target>(
      '/api/v1/social-publications/:postId/comments',
      {
        bodyLimit: 16384,
        config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      },
      async (r) => {
        const post = target(r),
          p = principal(r);
        if (
          !Buffer.isBuffer(r.body) ||
          r.body.length === 0 ||
          r.body.length > 16384 ||
          r.body.subarray(0, 3).equals(Buffer.from([239, 187, 191]))
        )
          invalidRequest();
        let parsed: unknown;
        try {
          const text = new TextDecoder('utf8', { fatal: true }).decode(r.body);
          parsed = JSON.parse(text) as unknown;
          rejectDuplicateKeys(text);
        } catch {
          invalidRequest();
        }
        if (
          parsed === null ||
          typeof parsed !== 'object' ||
          Array.isArray(parsed)
        )
          invalidRequest();
        const candidate = parsed as Record<string, unknown>;
        const v2 =
          Object.hasOwn(candidate, 'write_version') ||
          Object.hasOwn(candidate, 'publication_revision');
        if (
          v2 &&
          (candidate.write_version !== 2 ||
            !revision(candidate.publication_revision) ||
            versioned === undefined)
        )
          invalidRequest();
        const body = object(
          parsed,
          [
            'request_id',
            'body',
            'parent_comment_id',
            ...(v2 ? ['write_version', 'publication_revision'] : []),
          ],
          invalidRequest,
        );
        if (
          (v2 && !revision(body.publication_revision)) ||
          typeof body.request_id !== 'string' ||
          !operation.test(body.request_id) ||
          !authored(body.body) ||
          !parent(body.parent_comment_id, post)
        )
          invalidRequest();
        return receipt(
          await (v2
            ? current().createPublicationCommentV2(p, post, {
                requestId: body.request_id,
                body: body.body,
                parentCommentId: body.parent_comment_id as string | null,
                publicationRevision: body.publication_revision as number,
              })
            : store.createPublicationComment(p, post, {
                requestId: body.request_id,
                body: body.body,
                parentCommentId: body.parent_comment_id as string | null,
              })),
          post,
          p.subject,
          undefined,
          body.request_id,
          body.parent_comment_id as string | null,
        );
      },
    );
    scope.delete<Target>(
      '/api/v1/social-publications/:postId/comments/:commentId',
      { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
      async (r) => {
        const post = target(r),
          p = principal(r);
        empty(r);
        return receipt(
          await store.deletePublicationComment(
            p,
            post,
            r.params.commentId ?? invalidRequest(),
          ),
          post,
          p.subject,
          r.params.commentId,
          undefined,
          undefined,
          true,
        );
      },
    );
    scope.get<Target>(
      '/api/v1/social-publications/:postId/comments/:commentId',
      { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
      async (r) => {
        const { post, expected } = readTarget(r),
          p = principal(r);
        empty(r);
        return view(
          await (expected === undefined
            ? store.readPublicationComment(
                p,
                post,
                r.params.commentId ?? invalidRequest(),
              )
            : current().readPublicationCommentV2(
                p,
                post,
                expected,
                r.params.commentId ?? invalidRequest(),
              )),
          post,
          p.subject,
          r.params.commentId,
          expected,
        );
      },
    );
    const readRoot = store.readPublicationCommentRoot?.bind(store);
    if (readRoot !== undefined || versioned !== undefined)
      scope.get<Target>(
        '/api/v1/social-publications/:postId/comments/:commentId/root',
        { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
        async (r) => {
          const { post, expected } = readTarget(r),
            p = principal(r),
            comment = r.params.commentId ?? invalidRequest();
          empty(r);
          const raw = object(
            await (expected === undefined
              ? (
                  readRoot ??
                  (() => {
                    throw new ApiError(
                      404,
                      'publication_unavailable',
                      'permanent_request',
                      'Publication comments are unavailable.',
                    );
                  })
                )(p, post, comment)
              : current().readPublicationCommentRootV2(
                  p,
                  post,
                  expected,
                  comment,
                )),
            [
              'comment_root_version',
              ...(expected === undefined ? [] : ['publication_revision']),
              'post_id',
              'comment_id',
              'state',
              'root',
            ],
            invalidResponse,
          );
          if (
            raw.comment_root_version !== (expected === undefined ? 1 : 2) ||
            (expected !== undefined && raw.publication_revision !== expected) ||
            raw.post_id !== post ||
            raw.comment_id !== comment
          )
            invalidResponse();
          if (raw.state === 'unavailable' && raw.root === null) return raw;
          if (raw.state !== 'available' || raw.root === null) invalidResponse();
          const root = view(raw.root, post, p.subject, undefined, expected);
          if (root.parent_comment_id !== null) invalidResponse();
          return { ...raw, root };
        },
      );
    scope.get<Target>(
      '/api/v1/social-publications/:postId/comments',
      { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
      async (r) => {
        const { post, expected } = readTarget(r, true),
          p = principal(r);
        empty(r);
        const q = r.query as Record<string, unknown>;
        if (
          Object.keys(q).some(
            (k) => !['limit', 'before', 'read_version', 'revision'].includes(k),
          ) ||
          (q.limit !== undefined &&
            (typeof q.limit !== 'string' ||
              !/^[1-9][0-9]?$/.test(q.limit) ||
              Number(q.limit) > 50)) ||
          (q.before !== undefined &&
            (typeof q.before !== 'string' || !uuid.test(q.before)))
        )
          invalidRequest();
        const limit = q.limit === undefined ? 20 : Number(q.limit),
          before = q.before;
        const raw = await (expected === undefined
            ? store.listPublicationComments(p, post, limit, before)
            : current().listPublicationCommentsV2(
                p,
                post,
                expected,
                limit,
                before,
              )),
          page = object(
            raw,
            [
              'comment_read_version',
              ...(expected === undefined ? [] : ['publication_revision']),
              'post_id',
              'items',
              'next_before',
            ],
            invalidResponse,
          );
        if (
          page.comment_read_version !== (expected === undefined ? 1 : 2) ||
          (expected !== undefined && page.publication_revision !== expected) ||
          page.post_id !== post ||
          !Array.isArray(page.items) ||
          page.items.length > limit ||
          (page.next_before !== null &&
            (typeof page.next_before !== 'string' ||
              !uuid.test(page.next_before)))
        )
          invalidResponse();
        const rows = page.items.map((item) =>
            view(item, post, p.subject, undefined, expected),
          ),
          ids = rows.map((row) => row.comment_id);
        if (
          new Set(ids).size !== ids.length ||
          (page.next_before !== null &&
            (ids.length === 0 || page.next_before !== ids.at(-1))) ||
          (before !== undefined && ids.includes(before))
        )
          invalidResponse();
        const response = { ...page, items: rows };
        if (Buffer.byteLength(JSON.stringify(response)) > 524288)
          invalidResponse();
        return response;
      },
    );
    done();
  });
}
