import { publicationReadIsEmpty } from './publication-read-request.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { bearerTokenFromAuthorization, type AuthVerifier } from './auth.js';
import { ApiError, authenticationRequired } from './errors.js';
import type { AuthenticatedPrincipal } from './protocol.js';
import {
  parsePublicationEditInput,
  maximumPublicationEditRequestBytes,
} from './publication-edit-input.js';
import type {
  PublicationEditInput,
  PublicationEditStore,
} from './publication-edit-store.js';
import {
  validatePublicationEditReceipt,
  type PublicationEditReceipt,
} from './publication-edit-receipt.js';
import { ValidatedPublicationImage } from './publication-media.js';
import {
  maximumPublicationMediaBytes,
  type PublicationMediaManifest,
} from './publication-review.js';
import { validateVersionedPublication } from './publication-recipient-routes.js';
import { requireFirstParty } from './permissions.js';
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const operation =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const options = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };
interface Params {
  operationId: string;
  index?: string;
}
/** Optional separately consented edit operations. Construction/registration does
 * not acquire credentials, read a private fitness source or enable federation. */
export function registerPublicationEditRoutes(
  app: FastifyInstance,
  store: PublicationEditStore,
  verifier: AuthVerifier,
): void {
  app.register((scope, _options, done) => {
    const principals = new WeakMap<FastifyRequest, AuthenticatedPrincipal>();
    let mediaInFlight = 0;
    scope.removeAllContentTypeParsers();
    for (const type of ['application/json', 'image/png'])
      scope.addContentTypeParser(
        type,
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
      if (Object.keys(request.query as object).length !== 0) invalidRequest();
      principals.set(request, p);
    });
    const principalFor = (request: FastifyRequest): AuthenticatedPrincipal => {
      const p = principals.get(request);
      if (p === undefined) throw authenticationRequired();
      return p;
    };
    const target = (request: FastifyRequest<{ Params: Params }>) => {
      if (!operation.test(request.params.operationId)) invalidRequest();
      return request.params.operationId;
    };
    const inputFor = (request: FastifyRequest): PublicationEditInput => {
      if (
        !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
          request.headers['content-type'] ?? '',
        )
      )
        unsupported();
      if (!Buffer.isBuffer(request.body)) invalidRequest();
      return parsePublicationEditInput(request.body);
    };
    const base = '/api/v1/publication-edit-operations/:operationId';
    scope.get<{ Params: { postId: string } }>(
      '/api/v1/social-publications/:postId/edit-head',
      options,
      async (request) => {
        if (
          !uuid.test(request.params.postId) ||
          !publicationReadIsEmpty(request)
        )
          invalidRequest();
        const p = principalFor(request);
        return head(
          await store.currentPublicationHead(p, request.params.postId),
          p,
          request.params.postId,
        );
      },
    );
    scope.put<{ Params: Params; Body: Buffer }>(
      base + '/review',
      { ...options, bodyLimit: maximumPublicationEditRequestBytes },
      async (request) => {
        const op = target(request),
          input = inputFor(request),
          p = principalFor(request);
        return validatePublicationEditReceipt(
          await store.preparePublicationEdit(p, op, input),
          p,
          op,
          input,
        );
      },
    );
    scope.post<{ Params: Params; Body: Buffer }>(
      base + '/commit',
      { ...options, bodyLimit: maximumPublicationEditRequestBytes },
      async (request) => {
        const op = target(request),
          input = inputFor(request),
          p = principalFor(request);
        const ack = validatePublicationEditReceipt(
          await store.commitPublicationEdit(p, op, input),
          p,
          op,
          input,
        );
        if (ack.state !== 'published') invalidResponse();
        return ack;
      },
    );
    scope.get<{ Params: Params }>(base, options, async (request) => {
      const op = target(request);
      if (!publicationReadIsEmpty(request)) invalidRequest();
      const p = principalFor(request);
      return validatePublicationEditReceipt(
        await store.publicationEditStatus(p, op),
        p,
        op,
      );
    });
    scope.put<{ Params: Params; Body: Buffer }>(
      base + '/media/:index',
      { ...options, bodyLimit: maximumPublicationMediaBytes },
      async (request, reply) => {
        const op = target(request),
          p = principalFor(request);
        if (request.headers['content-type']?.toLowerCase() !== 'image/png')
          unsupported();
        if (
          !Buffer.isBuffer(request.body) ||
          !/^[0-9]$/.test(request.params.index ?? '')
        )
          invalidRequest();
        if (reply.raw.destroyed || reply.raw.writableFinished) return;
        if (mediaInFlight >= 4)
          throw new ApiError(
            429,
            'publication_edit_media_busy',
            'rate_limited',
            'Publication edit media is busy.',
            { retryAfterSeconds: 1 },
          );
        mediaInFlight++;
        try {
          const index = Number(request.params.index),
            before = validatePublicationEditReceipt(
              await store.publicationEditStatus(p, op),
              p,
              op,
            ),
            expected = before.media[index];
          if (expected === undefined) invalidRequest();
          const image = ValidatedPublicationImage.parse(request.body);
          if (!sameManifest(expected, image.manifest)) invalidRequest();
          const after = validatePublicationEditReceipt(
            await store.putPublicationEditImage(p, op, index, image),
            p,
            op,
          );
          if (
            !sameOperation(before, after) ||
            after.media[index]?.uploaded !== true
          )
            invalidResponse();
          return after;
        } finally {
          // Public/socket cancellation never settles an admitted original RPC.
          mediaInFlight--;
        }
      },
    );
    done();
  });
}
function sameOperation(
  before: PublicationEditReceipt,
  after: PublicationEditReceipt,
): boolean {
  return (
    before.actor_id === after.actor_id &&
    before.post_id === after.post_id &&
    before.expected_revision === after.expected_revision &&
    before.review_sha256 === after.review_sha256 &&
    before.visibility === after.visibility &&
    (before.state !== 'published' ||
      (after.state === 'published' &&
        before.publication_revision === after.publication_revision &&
        before.committed_at === after.committed_at)) &&
    before.media.length === after.media.length &&
    after.media.every((asset, index) => {
      const prior = before.media[index];
      return (
        prior?.asset_id === asset.asset_id &&
        sameManifest(prior, asset) &&
        (!prior.uploaded || asset.uploaded)
      );
    })
  );
}
function sameManifest(
  a: PublicationMediaManifest,
  b: PublicationMediaManifest,
): boolean {
  return (
    a.width === b.width &&
    a.height === b.height &&
    a.byte_length === b.byte_length &&
    a.sha256 === b.sha256
  );
}
function head(
  raw: unknown,
  p: AuthenticatedPrincipal,
  post: string,
): Record<string, unknown> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
    invalidResponse();
  const v = raw as Record<string, unknown>;
  const keys = [
    'publication_head_version',
    'post_id',
    'actor_id',
    'publication_revision',
    'withdrawal_revision',
    'state',
    'publication',
  ];
  if (
    Object.keys(v).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(v, k)) ||
    v.publication_head_version !== 1 ||
    v.post_id !== post ||
    !id(v.actor_id) ||
    new Set([v.actor_id, post, p.subject]).size !== 3 ||
    !integer(v.publication_revision, 1, 2147483647) ||
    !['published', 'hidden', 'withdrawn'].includes(v.state as string)
  )
    invalidResponse();
  if (
    v.state === 'withdrawn'
      ? v.withdrawal_revision !== v.publication_revision + 1
      : v.withdrawal_revision !== null
  )
    invalidResponse();
  let publication: Record<string, unknown> | null = null;
  if (v.state === 'published') {
    publication = validateVersionedPublication(v.publication);
    if (
      publication.post_id !== post ||
      publication.actor_id !== v.actor_id ||
      publication.publication_revision !== v.publication_revision
    )
      invalidResponse();
  } else if (v.publication !== null) invalidResponse();
  return {
    publication_head_version: 1,
    post_id: post,
    actor_id: v.actor_id,
    publication_revision: v.publication_revision,
    withdrawal_revision: v.withdrawal_revision,
    state: v.state,
    publication,
  };
}
function id(v: unknown): v is string {
  return typeof v === 'string' && uuid.test(v);
}
function integer(v: unknown, min: number, max: number): v is number {
  return (
    typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max
  );
}
function invalidRequest(): never {
  throw new ApiError(
    400,
    'invalid_publication_edit',
    'permanent_request',
    'The publication edit request is invalid.',
  );
}
function invalidResponse(): never {
  throw new ApiError(
    502,
    'publication_edit_response_invalid',
    'retryable_transport',
    'The publication edit response is invalid.',
  );
}
function unsupported(): never {
  throw new ApiError(
    415,
    'unsupported_media_type',
    'permanent_request',
    'The publication edit content type is unsupported.',
  );
}
