import { registerPublicationEditRoutes } from './publication-edit-routes.js';
import { registerActorCardRoutes } from './actor-card-routes.js';
import { registerPublicationReportRoutes } from './publication-report-routes.js';
import { registerPublicationEngagementRoutes } from './publication-engagement-routes.js';
import { registerPublicationCommentRoutes } from './publication-comment-routes.js';
import { registerPublicationWithdrawalRoutes } from './publication-withdrawal-routes.js';
import { registerPublicationRecipientRoutes } from './publication-recipient-routes.js';
import { registerRoutineTemplateRoutes } from './routine-template-routes.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { bearerTokenFromAuthorization, type AuthVerifier } from './auth.js';
import { ApiError, authenticationRequired } from './errors.js';
import type { AuthenticatedPrincipal } from './protocol.js';
import { ValidatedPublicationImage } from './publication-media.js';
import {
  maximumPublicationMediaBytes,
  maximumPublicationReviewBytes,
  parseWorkoutPublicationReview,
  type PublicationMediaManifest,
  type ValidatedPublicationReview,
} from './publication-review.js';
import type {
  PublicationAssetReceipt,
  PublicationReceipt,
  PublicationStore,
} from './publication-store.js';
import { requireFirstParty } from './permissions.js';

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const operationUuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
interface Params {
  operationId: string;
  index?: string;
}

/** Installed only by an explicit server composition. Production index leaves
 * this absent; publication permission never inherits the private-sync canary. */
export function registerPublicationRoutes(
  app: FastifyInstance,
  store: PublicationStore,
  verifier: AuthVerifier,
): void {
  if (store.edits !== undefined)
    registerPublicationEditRoutes(app, store.edits, verifier);
  if (store.cards !== undefined)
    registerActorCardRoutes(app, store.cards, verifier);
  if (store.reports !== undefined)
    registerPublicationReportRoutes(
      app,
      store.reports,
      verifier,
      store.versionedReports,
    );
  if (store.reactions !== undefined || store.notifications !== undefined)
    registerPublicationEngagementRoutes(
      app,
      store.reactions,
      store.notifications,
      verifier,
      store.versionedReactions,
      store.versionedNotifications,
    );
  if (store.comments !== undefined)
    registerPublicationCommentRoutes(
      app,
      store.comments,
      verifier,
      store.versionedComments,
    );
  if (store.withdrawals !== undefined)
    registerPublicationWithdrawalRoutes(
      app,
      store.withdrawals,
      verifier,
      store.versionedWithdrawals,
    );
  if (store.recipients !== undefined)
    registerPublicationRecipientRoutes(
      app,
      store.recipients,
      verifier,
      store.versionedRecipients,
      store.activityRecipients,
    );
  if (store.templates !== undefined)
    registerRoutineTemplateRoutes(
      app,
      store.templates,
      verifier,
      store.versionedTemplates,
    );
  app.register((scope, _options, done) => {
    const principals = new WeakMap<FastifyRequest, AuthenticatedPrincipal>();
    scope.removeAllContentTypeParsers();
    for (const type of ['application/json', 'image/png']) {
      scope.addContentTypeParser(
        type,
        { parseAs: 'buffer' },
        (_request, body, finish) => finish(null, body),
      );
    }
    scope.addHook('onRequest', async (request, reply) => {
      void reply.header('cache-control', 'no-store');
      const token = bearerTokenFromAuthorization(request.headers.authorization);
      const principal = await verifier.verifyBearerToken(token);
      // Delegated or externally scoped tokens never act as the owner here.
      requireFirstParty(principal);
      if (
        !uuid.test(principal.subject) ||
        !uuid.test(principal.sessionId ?? '')
      )
        throw authenticationRequired('invalid_subject');
      principals.set(request, principal);
      const params = request.params as Params;
      if (
        !operationUuid.test(params.operationId) ||
        Object.keys(request.query as object).length !== 0
      )
        invalidRequest();
    });
    const principalFor = (request: FastifyRequest): AuthenticatedPrincipal => {
      const principal = principals.get(request);
      if (principal === undefined) throw authenticationRequired();
      return principal;
    };
    const reviewed = (request: FastifyRequest): ValidatedPublicationReview => {
      if (
        !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
          request.headers['content-type'] ?? '',
        )
      )
        unsupportedType();
      if (!Buffer.isBuffer(request.body)) invalidRequest();
      const review = parseWorkoutPublicationReview(request.body);
      if (
        review.review.projection.kind === 'activity_summary' &&
        (store.activityRecipients === undefined ||
          store.versionedRecipients === undefined)
      )
        invalidRequest();
      return review;
    };
    const base = '/api/v1/publications/:operationId';
    const reviewOptions = {
      bodyLimit: maximumPublicationReviewBytes,
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    };
    scope.put<{ Params: Params; Body: Buffer }>(
      `${base}/review`,
      reviewOptions,
      async (request) => {
        const principal = principalFor(request),
          review = reviewed(request);
        const receipt = await store.prepare(
          principal,
          request.params.operationId,
          review,
        );
        return validatedReceipt(
          receipt,
          principal,
          request.params.operationId,
          review,
        );
      },
    );
    scope.post<{ Params: Params; Body: Buffer }>(
      `${base}/commit`,
      reviewOptions,
      async (request) => {
        const principal = principalFor(request),
          review = reviewed(request);
        const receipt = validatedReceipt(
          await store.commit(principal, request.params.operationId, review),
          principal,
          request.params.operationId,
          review,
        );
        if (receipt.state !== 'published') invalidResponse();
        return receipt;
      },
    );
    scope.get<{ Params: Params }>(
      base,
      { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
      async (request) => {
        const principal = principalFor(request);
        return validatedReceipt(
          await store.status(principal, request.params.operationId),
          principal,
          request.params.operationId,
        );
      },
    );
    scope.put<{ Params: Params; Body: Buffer }>(
      `${base}/media/:index`,
      {
        bodyLimit: maximumPublicationMediaBytes,
        config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
      },
      async (request) => {
        const principal = principalFor(request);
        if (request.headers['content-type']?.toLowerCase() !== 'image/png')
          unsupportedType();
        if (
          !Buffer.isBuffer(request.body) ||
          !/^[0-9]$/.test(request.params.index ?? '')
        )
          invalidRequest();
        const index = Number(request.params.index);
        const before = validatedReceipt(
          await store.status(principal, request.params.operationId),
          principal,
          request.params.operationId,
        );
        const expected = before.media[index];
        if (expected === undefined) invalidRequest();
        const image = ValidatedPublicationImage.parse(request.body);
        if (!sameManifest(expected, image.manifest)) invalidRequest();
        const after = validatedReceipt(
          await store.putImage(
            principal,
            request.params.operationId,
            index,
            image,
          ),
          principal,
          request.params.operationId,
        );
        if (
          after.actor_id !== before.actor_id ||
          after.post_id !== before.post_id ||
          after.review_sha256 !== before.review_sha256 ||
          after.visibility !== before.visibility ||
          (before.state === 'published' && after.state !== 'published') ||
          after.media.length !== before.media.length ||
          after.media.some((asset, slot) => {
            const prior = before.media[slot];
            return (
              asset.asset_id !== prior?.asset_id ||
              !sameManifest(asset, prior) ||
              (slot === index
                ? !asset.uploaded
                : prior.uploaded && !asset.uploaded)
            );
          })
        )
          invalidResponse();
        return after;
      },
    );
    done();
  });
}

function validatedReceipt(
  raw: unknown,
  principal: AuthenticatedPrincipal,
  operationId: string,
  review?: ValidatedPublicationReview,
): PublicationReceipt {
  const keys = [
    'publication_version',
    'operation_id',
    'review_sha256',
    'actor_id',
    'post_id',
    'visibility',
    'state',
    'media',
  ];
  const input = exactObject(raw, keys);
  if (
    input.publication_version !== 1 ||
    input.operation_id !== operationId ||
    typeof input.review_sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/.test(input.review_sha256) ||
    typeof input.actor_id !== 'string' ||
    !uuid.test(input.actor_id) ||
    typeof input.post_id !== 'string' ||
    !uuid.test(input.post_id) ||
    new Set([input.actor_id, input.post_id, operationId, principal.subject])
      .size !== 4 ||
    (input.visibility !== 'private' &&
      input.visibility !== 'followers' &&
      input.visibility !== 'public') ||
    (input.state !== 'prepared' && input.state !== 'published') ||
    !Array.isArray(input.media) ||
    input.media.length > 10
  )
    invalidResponse();
  const assets = new Set<string>();
  const mediaReceipts: PublicationAssetReceipt[] = [];
  const rawMedia: readonly unknown[] = input.media;
  for (const rawAsset of rawMedia) {
    const media = exactObject(rawAsset, [
      'asset_id',
      'uploaded',
      'mime_type',
      'width',
      'height',
      'byte_length',
      'sha256',
    ]);
    if (
      typeof media.asset_id !== 'string' ||
      !uuid.test(media.asset_id) ||
      assets.has(media.asset_id) ||
      [input.actor_id, input.post_id, operationId, principal.subject].includes(
        media.asset_id,
      ) ||
      typeof media.uploaded !== 'boolean' ||
      media.mime_type !== 'image/png' ||
      typeof media.width !== 'number' ||
      !Number.isSafeInteger(media.width) ||
      media.width < 1 ||
      media.width > 1200 ||
      typeof media.height !== 'number' ||
      !Number.isSafeInteger(media.height) ||
      media.height < 1 ||
      media.height > 1200 ||
      typeof media.byte_length !== 'number' ||
      !Number.isSafeInteger(media.byte_length) ||
      media.byte_length < 1 ||
      media.byte_length > maximumPublicationMediaBytes ||
      typeof media.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(media.sha256) ||
      (input.state === 'published' && !media.uploaded)
    )
      invalidResponse();
    assets.add(media.asset_id);
    mediaReceipts.push({
      asset_id: media.asset_id,
      uploaded: media.uploaded,
      mime_type: 'image/png',
      width: media.width,
      height: media.height,
      byte_length: media.byte_length,
      sha256: media.sha256,
    });
  }
  if (
    review !== undefined &&
    (input.review_sha256 !== review.sha256 ||
      input.visibility !== review.review.audience ||
      mediaReceipts.length !== review.review.media.length ||
      mediaReceipts.some((asset, index) => {
        const expected = review.review.media[index];
        return expected === undefined || !sameManifest(asset, expected);
      }))
  )
    invalidResponse();
  // Reconstruct only receipt fields, so store prototypes/non-enumerable values
  // cannot add private fields during framework serialization.
  return {
    publication_version: 1,
    operation_id: operationId,
    review_sha256: input.review_sha256,
    actor_id: input.actor_id,
    post_id: input.post_id,
    visibility: input.visibility,
    state: input.state,
    media: mediaReceipts,
  };
}
function exactObject(
  input: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    invalidResponse();
  if (
    Object.keys(input).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(input, key)) ||
    Object.keys(input).some((key) => !keys.includes(key))
  )
    invalidResponse();
  return input as Record<string, unknown>;
}
function sameManifest(
  left: PublicationMediaManifest,
  right: PublicationMediaManifest,
): boolean {
  return (
    left.width === right.width &&
    left.height === right.height &&
    left.byte_length === right.byte_length &&
    left.sha256 === right.sha256
  );
}
function invalidRequest(): never {
  throw new ApiError(
    400,
    'invalid_publication_request',
    'permanent_request',
    'The publication request is invalid.',
  );
}
function invalidResponse(): never {
  throw new ApiError(
    500,
    'invalid_publication_store_response',
    'unexpected',
    'Publication storage returned an invalid response.',
  );
}
function unsupportedType(): never {
  throw new ApiError(
    415,
    'unsupported_media_type',
    'permanent_request',
    'The publication content type is unsupported.',
  );
}
