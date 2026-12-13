import type { FastifyInstance, FastifyRequest } from 'fastify';
import { bearerTokenFromAuthorization, type AuthVerifier } from './auth.js';
import { ApiError, authenticationRequired } from './errors.js';
import type { AuthenticatedPrincipal } from './protocol.js';
import type {
  PublicationReportStore,
  PublicationVersionedReportStore,
} from './publication-report-store.js';
import { rejectDuplicateKeys } from './publication-review.js';
import { requireFirstParty } from './permissions.js';
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const operation =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const reasons = new Set([
  'spam',
  'harassment',
  'hate',
  'nudity',
  'violence',
  'self_harm',
  'misinformation',
  'impersonation',
  'other',
]);
const id = (value: unknown): value is string =>
  typeof value === 'string' && uuid.test(value);
function invalidRequest(): never {
  throw new ApiError(
    400,
    'invalid_publication_report_request',
    'permanent_request',
    'Invalid publication report request.',
  );
}
function invalidResponse(): never {
  throw new ApiError(
    502,
    'invalid_publication_report_response',
    'retryable_transport',
    'Publication reporting is unavailable.',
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
    keys.some((key) => !Object.hasOwn(value, key))
  )
    fail();
  return Object.fromEntries(keys.map((key) => [key, value[key]]));
}
function note(value: unknown): value is string | null {
  if (value === null) return true;
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    Buffer.byteLength(value, 'utf8') > 4000 ||
    value !== value.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '')
  )
    return false;
  // The contract counts Unicode scalars, matching Postgres char_length; it does
  // not count grapheme clusters or split surrogate pairs. Preserve TAB/LF/CR.
  let count = 0;
  for (const character of value) {
    const point = character.codePointAt(0) ?? 0;
    if (
      ++count > 1000 ||
      (point <= 31 && point !== 9 && point !== 10 && point !== 13) ||
      (point >= 127 && point <= 159) ||
      (point >= 0x202a && point <= 0x202e) ||
      (point >= 0x2066 && point <= 0x2069) ||
      (point >= 0xd800 && point <= 0xdfff)
    )
      return false;
  }
  return true;
}

function json(request: FastifyRequest): unknown {
  if (
    !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
      request.headers['content-type'] ?? '',
    ) ||
    !Buffer.isBuffer(request.body) ||
    request.body.length === 0 ||
    request.body.length > 6144 ||
    request.body.subarray(0, 3).equals(Buffer.from([239, 187, 191]))
  )
    invalidRequest();
  try {
    const text = new TextDecoder('utf8', { fatal: true }).decode(request.body);
    rejectDuplicateKeys(text);
    return JSON.parse(text) as unknown;
  } catch {
    invalidRequest();
  }
}
function receipt(
  raw: unknown,
  owner: string,
  post: string,
  requestId: string,
  comment: string | null,
): Record<string, unknown> {
  const value = object(
    raw,
    [
      'publication_report_version',
      'request_id',
      'report_id',
      'post_id',
      'comment_id',
      'status',
      'created',
      'already_reported',
      'submitted_at',
    ],
    invalidResponse,
  );
  const date = value.submitted_at;
  if (
    value.publication_report_version !== 1 ||
    value.request_id !== requestId ||
    value.post_id !== post ||
    value.comment_id !== comment ||
    !id(value.report_id) ||
    [owner, post, requestId, comment].includes(value.report_id) ||
    typeof value.status !== 'string' ||
    !['open', 'under_review', 'resolved'].includes(value.status) ||
    typeof value.created !== 'boolean' ||
    value.already_reported !== !value.created ||
    typeof date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString() !== date
  )
    invalidResponse();
  return value;
}
export function registerPublicationReportRoutes(
  app: FastifyInstance,
  store: PublicationReportStore,
  verifier: AuthVerifier,
  versioned?: PublicationVersionedReportStore,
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
      const principal = await verifier.verifyBearerToken(
        bearerTokenFromAuthorization(request.headers.authorization),
      );
      // Delegated or externally scoped tokens never act as the owner here.
      requireFirstParty(principal);
      if (!id(principal.subject) || !id(principal.sessionId))
        throw authenticationRequired('invalid_subject');
      principals.set(request, principal);
    });
    const current = (): PublicationVersionedReportStore => {
      if (versioned === undefined) invalidRequest();
      return versioned;
    };
    const revision = (value: unknown): value is number =>
      typeof value === 'number' &&
      Number.isInteger(value) &&
      value >= 1 &&
      value <= 2147483647;
    scope.post<{ Params: { postId: string } }>(
      '/api/v1/social-publications/:postId/reports',
      {
        bodyLimit: 6144,
        config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
      },
      async (request) => {
        const principal = principals.get(request);
        if (principal === undefined) throw authenticationRequired();
        const post = request.params.postId;
        if (!id(post) || Object.keys(request.query as object).length !== 0)
          invalidRequest();
        const raw = json(request);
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
            versioned === undefined)
        )
          invalidRequest();
        const body = object(
          raw,
          [
            'request_id',
            'comment_id',
            'reason',
            'note',
            ...(v2 ? ['write_version', 'publication_revision'] : []),
          ],
          invalidRequest,
        );
        if (
          typeof body.request_id !== 'string' ||
          !operation.test(body.request_id) ||
          !(
            body.comment_id === null ||
            (id(body.comment_id) && body.comment_id !== post)
          ) ||
          typeof body.reason !== 'string' ||
          !reasons.has(body.reason) ||
          !note(body.note)
        )
          invalidRequest();
        return receipt(
          await (v2
            ? current().submitPublicationReportV2(principal, post, {
                requestId: body.request_id,
                commentId: body.comment_id,
                reason: body.reason,
                note: body.note,
                publicationRevision: body.publication_revision as number,
              })
            : store.submitPublicationReport(principal, post, {
                requestId: body.request_id,
                commentId: body.comment_id,
                reason: body.reason,
                note: body.note,
              })),
          principal.subject,
          post,
          body.request_id,
          body.comment_id,
        );
      },
    );
    done();
  });
}
