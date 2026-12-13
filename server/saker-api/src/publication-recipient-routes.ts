import type { PublicationActivityRecipientStore } from './publication-activity-recipient-store.js';
import { publicationReadIsEmpty } from './publication-read-request.js';
import type { PublicationVersionedRecipientStore } from './publication-versioned-recipient-store.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { bearerTokenFromAuthorization, type AuthVerifier } from './auth.js';
import { ApiError, authenticationRequired } from './errors.js';
import { ValidatedPublicationImage } from './publication-media.js';
import {
  maximumPublicationMediaBytes,
  parseWorkoutPublicationReview,
} from './publication-review.js';
import type { AuthenticatedPrincipal } from './protocol.js';
import type { PublicationRecipientStore } from './publication-recipient-store.js';
import { requireFirstParty } from './permissions.js';

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const envelope = [
  'publication_read_version',
  'actor_id',
  'post_id',
  'publication_revision',
  'published_at',
  'audience',
];
const manifest = [
  'mime_type',
  'width',
  'height',
  'byte_length',
  'sha256',
] as const;
const options = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };

/** Explicit synthetic/server composition only. No anonymous discovery, private
 * source fallbacks, legacy post mutations or federation delivery is installed. */
export function registerPublicationRecipientRoutes(
  app: FastifyInstance,
  store: PublicationRecipientStore,
  verifier: AuthVerifier,
  versioned?: PublicationVersionedRecipientStore,
  activities?: PublicationActivityRecipientStore,
): void {
  app.register((scope, _options, done) => {
    const principals = new WeakMap<FastifyRequest, AuthenticatedPrincipal>();
    let mediaInFlight = 0;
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
    const current = (): PublicationVersionedRecipientStore => {
      if (versioned === undefined) invalidRequest();
      return versioned;
    };
    const readVersion = (query: { read_version?: string }): 1 | 2 => {
      if (query.read_version === undefined) return 1;
      if (query.read_version !== '2') invalidRequest();
      current();
      return 2;
    };
    const activityStore = (query: {
      read_version?: string;
      include_activity?: string;
    }): PublicationActivityRecipientStore | undefined => {
      if (query.include_activity === undefined) return undefined;
      if (
        query.include_activity !== 'true' ||
        query.read_version !== '2' ||
        activities === undefined
      )
        invalidRequest();
      current();
      return activities;
    };
    scope.get<{
      Params: { userId: string };
      Querystring: {
        limit?: string;
        before?: string;
        read_version?: string;
        include_activity?: string;
      };
    }>('/api/v1/profiles/:userId/publications', options, async (request) => {
      const profile = request.params.userId,
        query = request.query;
      if (
        !uuid.test(profile) ||
        !publicationReadIsEmpty(request) ||
        Object.keys(query).some(
          (key) =>
            !['limit', 'before', 'read_version', 'include_activity'].includes(
              key,
            ),
        ) ||
        (query.limit !== undefined &&
          !/^(?:[1-9]|[1-4][0-9]|50)$/.test(query.limit)) ||
        (query.before !== undefined && !uuid.test(query.before))
      )
        invalidRequest();
      const limit = query.limit === undefined ? 20 : Number(query.limit);
      const version = readVersion(query),
        activity = activityStore(query);
      const raw = object(
        await (activity !== undefined
          ? activity.listProfilePublicationsWithActivities(
              principalFor(request),
              profile,
              limit,
              query.before,
            )
          : version === 2
            ? current().listProfilePublicationsV2(
                principalFor(request),
                profile,
                limit,
                query.before,
              )
            : store.listProfilePublications(
                principalFor(request),
                profile,
                limit,
                query.before,
              )),
        ['publication_read_version', 'profile_user_id', 'items', 'next_before'],
      );
      if (
        raw.publication_read_version !== version ||
        raw.profile_user_id !== profile ||
        !Array.isArray(raw.items) ||
        raw.items.length > limit
      )
        invalidResponse();
      const seen = new Set<string>();
      let actor: unknown;
      const items = raw.items.map((row: unknown) => {
        const value = publication(row, version);
        if (
          activity === undefined &&
          (value.projection as Record<string, unknown>).kind ===
            'activity_summary'
        )
          invalidResponse();
        if (
          value.actor_id === profile ||
          seen.has(value.post_id as string) ||
          value.post_id === query.before ||
          (actor !== undefined && actor !== value.actor_id) ||
          (value.audience === 'private' &&
            profile !== principalFor(request).subject)
        )
          invalidResponse();
        actor = value.actor_id;
        seen.add(value.post_id as string);
        return value;
      });
      if (
        Buffer.byteLength(JSON.stringify(items)) > 524288 + 1024 ||
        (raw.next_before !== null &&
          (items.length === 0 || raw.next_before !== items.at(-1)?.post_id))
      )
        invalidResponse();
      return {
        publication_read_version: version,
        profile_user_id: profile,
        items,
        next_before: raw.next_before,
      };
    });
    scope.get<{
      Params: { postId: string };
      Querystring: { read_version?: string; include_activity?: string };
    }>('/api/v1/social-publications/:postId', options, async (request) => {
      if (
        !uuid.test(request.params.postId) ||
        !publicationReadIsEmpty(request) ||
        Object.keys(request.query).some(
          (key) => !['read_version', 'include_activity'].includes(key),
        )
      )
        invalidRequest();
      const version = readVersion(request.query),
        activity = activityStore(request.query);
      const value = publication(
        await (activity !== undefined
          ? activity.readPublicationWithActivities(
              principalFor(request),
              request.params.postId,
            )
          : version === 2
            ? current().readPublicationV2(
                principalFor(request),
                request.params.postId,
              )
            : store.readPublication(
                principalFor(request),
                request.params.postId,
              )),
        version,
      );
      if (value.post_id !== request.params.postId) invalidResponse();
      if (
        activity === undefined &&
        (value.projection as Record<string, unknown>).kind ===
          'activity_summary'
      )
        throw new ApiError(
          404,
          'publication_unavailable',
          'permanent_request',
          'The publication is unavailable.',
        );
      return value;
    });
    scope.get<{
      Params: { postId: string; assetId: string };
      Querystring: { read_version?: string; revision?: string };
    }>(
      '/api/v1/social-publications/:postId/media/:assetId',
      options,
      async (request, reply) => {
        const { postId, assetId } = request.params;
        if (
          !uuid.test(postId) ||
          !uuid.test(assetId) ||
          !publicationReadIsEmpty(request) ||
          Object.keys(request.query).some(
            (key) => !['read_version', 'revision'].includes(key),
          )
        )
          invalidRequest();
        const version = readVersion(request.query);
        if (version === 1 && request.query.revision !== undefined)
          invalidRequest();
        const revision =
          version === 2 ? requestedRevision(request.query.revision) : 1;
        if (reply.raw.destroyed || reply.raw.writableFinished) return;
        if (mediaInFlight >= 4)
          throw new ApiError(
            429,
            'publication_media_busy',
            'rate_limited',
            'Publication media is busy.',
            { retryAfterSeconds: 1 },
          );
        mediaInFlight++;
        let workSettled = false,
          // The live-response guard and listener installation are synchronous.
          outputSettled = false,
          released = false;
        const release = () => {
          if (released || !workSettled || !outputSettled) return;
          released = true;
          mediaInFlight--;
          reply.raw.off('finish', outputDone);
          reply.raw.off('close', outputDone);
        };
        const outputDone = () => {
          outputSettled = true;
          release();
        };
        reply.raw.once('finish', outputDone);
        reply.raw.once('close', outputDone);
        try {
          const value = object(
            await (version === 2
              ? current().readPublicationAssetV2(
                  principalFor(request),
                  postId,
                  revision,
                  assetId,
                )
              : store.readPublicationAsset(
                  principalFor(request),
                  postId,
                  assetId,
                )),
            [
              'publication_read_version',
              'actor_id',
              'post_id',
              'publication_revision',
              'asset_id',
              'slot',
              ...manifest,
              'image_base64',
            ],
          );
          if (
            value.publication_read_version !== version ||
            value.publication_revision !== revision ||
            !uuid.test(String(value.actor_id)) ||
            value.post_id !== postId ||
            value.asset_id !== assetId ||
            !Number.isInteger(value.slot) ||
            (value.slot as number) < 0 ||
            (value.slot as number) > 9 ||
            typeof value.image_base64 !== 'string' ||
            value.image_base64.length >
              Math.ceil(maximumPublicationMediaBytes / 3) * 4
          )
            invalidResponse();
          try {
            const bytes = Buffer.from(value.image_base64, 'base64');
            if (bytes.toString('base64') !== value.image_base64)
              invalidResponse();
            const image = ValidatedPublicationImage.parse(bytes);
            for (const key of manifest)
              if (value[key] !== image.manifest[key]) invalidResponse();
            void reply.header('x-content-type-options', 'nosniff');
            return await reply.type('image/png').send(image.bytes);
          } catch {
            invalidResponse();
          }
        } finally {
          // Closing the recipient socket never releases a still-held original
          // RPC/parse. Successful output retains the permit until finish/close.
          workSettled = true;
          release();
        }
      },
    );
    done();
  });
}
/** Explicit v2 validation only; existing routes retain the default v1 contract. */
export function validateVersionedPublication(
  raw: unknown,
): Record<string, unknown> {
  return publication(raw, 2);
}
function publication(
  raw: unknown,
  readVersion: 1 | 2 = 1,
): Record<string, unknown> {
  const value = object(raw, [
    ...envelope,
    ...(readVersion === 2 ? ['updated_at'] : []),
    'caption',
    'projection',
    'media',
  ]);
  if (
    value.publication_read_version !== readVersion ||
    (readVersion === 1
      ? value.publication_revision !== 1
      : typeof value.publication_revision !== 'number' ||
        !Number.isSafeInteger(value.publication_revision) ||
        value.publication_revision < 1 ||
        value.publication_revision > 2147483647) ||
    (readVersion === 2 &&
      (!timestamp(value.updated_at) || value.actor_id === value.post_id)) ||
    typeof value.actor_id !== 'string' ||
    !uuid.test(value.actor_id) ||
    typeof value.post_id !== 'string' ||
    !uuid.test(value.post_id) ||
    !timestamp(value.published_at) ||
    !Array.isArray(value.media) ||
    value.media.length > 10
  )
    invalidResponse();
  const ids = new Set<string>();
  const media = value.media.map((raw: unknown, index: number) => {
    const asset = object(raw, ['asset_id', 'slot', ...manifest]);
    if (
      typeof asset.asset_id !== 'string' ||
      !uuid.test(asset.asset_id) ||
      ids.has(asset.asset_id) ||
      (readVersion === 2 &&
        [value.actor_id, value.post_id].includes(asset.asset_id)) ||
      asset.slot !== index
    )
      invalidResponse();
    ids.add(asset.asset_id);
    return {
      asset_id: asset.asset_id,
      slot: index,
      mime_type: asset.mime_type,
      width: asset.width,
      height: asset.height,
      byte_length: asset.byte_length,
      sha256: asset.sha256,
    };
  });
  try {
    const reviewed = parseWorkoutPublicationReview(
      Buffer.from(
        JSON.stringify({
          publication_version: 1,
          caption: value.caption,
          audience: value.audience,
          projection: value.projection,
          media: media.map((asset) =>
            Object.fromEntries(manifest.map((key) => [key, asset[key]])),
          ),
        }),
      ),
    );
    return {
      publication_read_version: readVersion,
      actor_id: value.actor_id,
      post_id: value.post_id,
      publication_revision: value.publication_revision,
      published_at: value.published_at,
      ...(readVersion === 2 ? { updated_at: value.updated_at } : {}),
      audience: reviewed.review.audience,
      caption: reviewed.review.caption,
      projection: reviewed.review.projection,
      media: media.map((asset, index) => {
        const verified = reviewed.review.media[index];
        if (verified === undefined) invalidResponse();
        return { asset_id: asset.asset_id, slot: asset.slot, ...verified };
      }),
    };
  } catch {
    invalidResponse();
  }
}
function requestedRevision(raw: unknown): number {
  if (typeof raw !== 'string' || !/^[1-9][0-9]{0,9}$/.test(raw))
    invalidRequest();
  const revision = Number(raw);
  if (!Number.isSafeInteger(revision) || revision < 1 || revision > 2147483647)
    invalidRequest();
  return revision;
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
  keys: readonly string[],
): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    invalidResponse();
  const value = raw as Record<string, unknown>;
  if (
    keys.some((key) => !Object.hasOwn(value, key)) ||
    Object.keys(value).some((key) => !keys.includes(key))
  )
    invalidResponse();
  return value;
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
    502,
    'publication_response_invalid',
    'retryable_transport',
    'The publication response is invalid.',
  );
}
