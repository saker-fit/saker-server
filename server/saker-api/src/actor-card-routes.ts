import type { FastifyInstance, FastifyRequest } from 'fastify';
import { bearerTokenFromAuthorization, type AuthVerifier } from './auth.js';
import { ApiError, authenticationRequired } from './errors.js';
import type { AuthenticatedPrincipal } from './protocol.js';
import { ValidatedActorCardReview } from './actor-card-review.js';
import type {
  ActorCardConsentInput,
  ActorCardStore,
} from './actor-card-store.js';
import { ValidatedPublicationImage } from './publication-media.js';
import {
  rejectDuplicateKeys,
  maximumPublicationMediaBytes,
} from './publication-review.js';
import { requireFirstParty } from './permissions.js';
const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const operation =
  /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const manifestKeys = ['mime_type', 'width', 'height', 'byte_length', 'sha256'];
const options = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };
const jsonOptions = { ...options, bodyLimit: 65536 };
interface OperationParams {
  operationId: string;
}
/** Explicit local/server composition only. Generic author presentation remains
 * valid without a chosen card; neither consent nor reads enable federation. */
export function registerActorCardRoutes(
  app: FastifyInstance,
  store: ActorCardStore,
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
      if (Object.keys(request.query as object).length !== 0) invalidRequest();
      principals.set(request, principal);
    });
    const principalFor = (request: FastifyRequest): AuthenticatedPrincipal => {
      const value = principals.get(request);
      if (value === undefined) throw authenticationRequired();
      return value;
    };
    const target = (request: FastifyRequest<{ Params: OperationParams }>) => {
      if (!operation.test(request.params.operationId)) invalidRequest();
      return request.params.operationId;
    };
    const base = '/api/v1/actor-card-operations/:operationId';
    scope.get('/api/v1/actor-card', options, async (request) => {
      if (request.body !== undefined) invalidRequest();
      const principal = principalFor(request),
        v = object(await store.currentActorCard(principal), [
          'actor_card_version',
          'actor_id',
          'revision',
          'state',
          'operation_id',
          'updated_at',
        ]);
      if (
        v.actor_card_version !== 1 ||
        !integer(v.revision, 0, 1000000) ||
        (v.state !== 'absent' &&
          v.state !== 'published' &&
          v.state !== 'withdrawn') ||
        (v.actor_id !== null &&
          (!id(v.actor_id) || v.actor_id === principal.subject))
      )
        invalidResponse();
      if (v.state === 'absent') {
        if (
          v.revision !== 0 ||
          v.operation_id !== null ||
          v.updated_at !== null
        )
          invalidResponse();
      } else {
        if (
          !id(v.actor_id) ||
          !integer(v.revision, 1, 1000000) ||
          !timestamp(v.updated_at)
        )
          invalidResponse();
        if (
          v.state === 'published'
            ? !operationId(v.operation_id)
            : v.operation_id !== null
        )
          invalidResponse();
      }
      if (
        v.operation_id !== null &&
        new Set([v.actor_id, v.operation_id, principal.subject]).size !== 3
      )
        invalidResponse();
      return v;
    });
    scope.put<{ Params: OperationParams; Body: Buffer }>(
      base + '/review',
      jsonOptions,
      async (request) => {
        const op = target(request),
          input = consent(request),
          principal = principalFor(request);
        return receipt(
          await store.prepareActorCard(principal, op, input),
          principal,
          op,
          input,
        );
      },
    );
    scope.post<{ Params: OperationParams; Body: Buffer }>(
      base + '/commit',
      jsonOptions,
      async (request) => {
        const op = target(request),
          input = consent(request),
          principal = principalFor(request),
          result = receipt(
            await store.commitActorCard(principal, op, input),
            principal,
            op,
            input,
          );
        if (result.state !== 'published') invalidResponse();
        return result;
      },
    );
    scope.get<{ Params: OperationParams }>(base, options, async (request) => {
      const op = target(request);
      if (request.body !== undefined) invalidRequest();
      return receipt(
        await store.actorCardStatus(principalFor(request), op),
        principalFor(request),
        op,
      );
    });
    scope.put<{ Params: OperationParams; Body: Buffer }>(
      base + '/avatar',
      { ...options, bodyLimit: maximumPublicationMediaBytes },
      async (request) => {
        const op = target(request),
          principal = principalFor(request);
        if (request.headers['content-type']?.toLowerCase() !== 'image/png')
          unsupported();
        if (!Buffer.isBuffer(request.body)) invalidRequest();
        const before = receipt(
            await store.actorCardStatus(principal, op),
            principal,
            op,
          ),
          image = ValidatedPublicationImage.parse(request.body);
        if (
          before.avatar === null ||
          !sameManifest(before.avatar, image.manifest)
        )
          invalidRequest();
        const after = receipt(
          await store.putActorCardImage(principal, op, image),
          principal,
          op,
        );
        if (
          after.actor_id !== before.actor_id ||
          after.expected_revision !== before.expected_revision ||
          after.review_sha256 !== before.review_sha256 ||
          (before.state === 'published' &&
            (after.state !== 'published' ||
              after.revision !== before.revision ||
              after.published_at !== before.published_at)) ||
          after.avatar === null ||
          after.avatar.asset_id !== before.avatar.asset_id ||
          !sameManifest(after.avatar, before.avatar) ||
          after.avatar.uploaded !== true
        )
          invalidResponse();
        return after;
      },
    );
    scope.post<{ Body: Buffer }>(
      '/api/v1/actor-card/withdrawals',
      jsonOptions,
      async (request) => {
        const input = requestObject(request, [
          'request_id',
          'expected_revision',
          'expected_operation_id',
        ]);
        if (
          !operationId(input.request_id) ||
          !integer(input.expected_revision, 1, 999999) ||
          !operationId(input.expected_operation_id) ||
          input.request_id === input.expected_operation_id
        )
          invalidRequest();
        const principal = principalFor(request),
          v = object(
            await store.withdrawActorCard(principal, {
              requestId: input.request_id,
              expectedRevision: input.expected_revision,
              expectedOperationId: input.expected_operation_id,
            }),
            [
              'actor_card_version',
              'request_id',
              'actor_id',
              'expected_revision',
              'expected_operation_id',
              'revision',
              'state',
              'withdrawn_at',
            ],
          );
        if (
          v.actor_card_version !== 1 ||
          v.request_id !== input.request_id ||
          v.expected_revision !== input.expected_revision ||
          v.expected_operation_id !== input.expected_operation_id ||
          v.revision !== input.expected_revision + 1 ||
          v.state !== 'withdrawn' ||
          !id(v.actor_id) ||
          !timestamp(v.withdrawn_at) ||
          new Set([
            v.actor_id,
            v.request_id,
            v.expected_operation_id,
            principal.subject,
          ]).size !== 4
        )
          invalidResponse();
        return v;
      },
    );
    scope.get<{ Params: { actorId: string } }>(
      '/api/v1/actors/:actorId/card',
      options,
      async (request) => {
        const actor = request.params.actorId;
        if (!uuid.test(actor) || request.body !== undefined) invalidRequest();
        const v = object(
          await store.readActorCard(principalFor(request), actor),
          [
            'actor_card_version',
            'actor_id',
            'revision',
            'published_at',
            'handle',
            'display_name',
            'biography',
            'avatar',
          ],
        );
        if (
          v.actor_card_version !== 1 ||
          v.actor_id !== actor ||
          actor === principalFor(request).subject ||
          !integer(v.revision, 1, 1000000) ||
          !timestamp(v.published_at)
        )
          invalidResponse();
        const avatar = v.avatar === null ? null : asset(v.avatar, false);
        if (
          avatar !== null &&
          [actor, principalFor(request).subject].includes(
            String(avatar.asset_id),
          )
        )
          invalidResponse();
        let review: ValidatedActorCardReview;
        try {
          review = ValidatedActorCardReview.parse(
            Buffer.from(
              JSON.stringify({
                actor_card_version: 1,
                handle: v.handle,
                display_name: v.display_name,
                biography: v.biography,
                avatar: avatar === null ? null : manifest(avatar),
              }),
            ),
          );
        } catch {
          invalidResponse();
        }
        return {
          ...v,
          handle: review.value.handle,
          display_name: review.value.display_name,
          biography: review.value.biography,
          avatar,
        };
      },
    );
    scope.get<{
      Params: { actorId: string; revision: string; assetId: string };
    }>(
      '/api/v1/actors/:actorId/card/:revision/avatar/:assetId',
      options,
      async (request, reply) => {
        const { actorId, revision, assetId } = request.params;
        if (
          !uuid.test(actorId) ||
          !uuid.test(assetId) ||
          actorId === assetId ||
          !/^(?:[1-9][0-9]{0,5}|1000000)$/.test(revision) ||
          request.body !== undefined
        )
          invalidRequest();
        if (reply.raw.destroyed || reply.raw.writableFinished) return;
        if (mediaInFlight >= 4)
          throw new ApiError(
            429,
            'actor_card_media_busy',
            'rate_limited',
            'Actor avatar is busy.',
            { retryAfterSeconds: 1 },
          );
        mediaInFlight++;
        let workSettled = false,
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
          const v = object(
            await store.readActorCardAsset(
              principalFor(request),
              actorId,
              Number(revision),
              assetId,
            ),
            [
              'actor_card_version',
              'actor_id',
              'revision',
              'asset_id',
              ...manifestKeys,
              'image_base64',
            ],
          );
          if (
            v.actor_card_version !== 1 ||
            v.actor_id !== actorId ||
            v.revision !== Number(revision) ||
            v.asset_id !== assetId ||
            actorId === principalFor(request).subject ||
            assetId === principalFor(request).subject ||
            typeof v.image_base64 !== 'string' ||
            v.image_base64.length >
              Math.ceil(maximumPublicationMediaBytes / 3) * 4
          )
            invalidResponse();
          try {
            const bytes = Buffer.from(v.image_base64, 'base64');
            if (bytes.toString('base64') !== v.image_base64) invalidResponse();
            const image = ValidatedPublicationImage.parse(bytes);
            if (!sameManifest(v, image.manifest)) invalidResponse();
            void reply.header('x-content-type-options', 'nosniff');
            return await reply.type('image/png').send(image.bytes);
          } catch {
            invalidResponse();
          }
        } finally {
          workSettled = true;
          release();
        }
      },
    );
    done();
  });
}
function consent(request: FastifyRequest): ActorCardConsentInput {
  const v = requestObject(request, ['expected_revision', 'review_json']);
  if (
    !integer(v.expected_revision, 0, 999999) ||
    typeof v.review_json !== 'string' ||
    /[\uD800-\uDFFF]/u.test(v.review_json)
  )
    invalidRequest();
  return {
    expectedRevision: v.expected_revision,
    review: ValidatedActorCardReview.parse(Buffer.from(v.review_json, 'utf8')),
  };
}
function requestObject(
  request: FastifyRequest,
  keys: readonly string[],
): Record<string, unknown> {
  if (
    !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
      request.headers['content-type'] ?? '',
    )
  )
    unsupported();
  if (
    !Buffer.isBuffer(request.body) ||
    request.body.length === 0 ||
    request.body.length > 65536 ||
    request.body.subarray(0, 3).equals(Buffer.from([239, 187, 191]))
  )
    invalidRequest();
  let v: unknown;
  try {
    const text = new TextDecoder('utf8', { fatal: true }).decode(request.body);
    rejectDuplicateKeys(text);
    v = JSON.parse(text) as unknown;
  } catch {
    invalidRequest();
  }
  if (
    typeof v !== 'object' ||
    v === null ||
    Array.isArray(v) ||
    Object.keys(v).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(v, key))
  )
    invalidRequest();
  return v as Record<string, unknown>;
}
function receipt(
  raw: unknown,
  principal: AuthenticatedPrincipal,
  op: string,
  input?: ActorCardConsentInput,
): Record<string, unknown> & { avatar: Record<string, unknown> | null } {
  const v = object(raw, [
    'actor_card_version',
    'operation_id',
    'expected_revision',
    'review_sha256',
    'actor_id',
    'state',
    'revision',
    'published_at',
    'avatar',
  ]);
  if (
    v.actor_card_version !== 1 ||
    v.operation_id !== op ||
    !id(v.actor_id) ||
    new Set([op, v.actor_id, principal.subject]).size !== 3 ||
    !integer(v.expected_revision, 0, 999999) ||
    typeof v.review_sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(v.review_sha256) ||
    (v.state !== 'prepared' && v.state !== 'published') ||
    (v.state === 'prepared'
      ? v.revision !== null || v.published_at !== null
      : v.revision !== v.expected_revision + 1 || !timestamp(v.published_at))
  )
    invalidResponse();
  const avatar = v.avatar === null ? null : asset(v.avatar, true);
  if (
    avatar !== null &&
    new Set<unknown>([op, v.actor_id, principal.subject]).has(avatar.asset_id)
  )
    invalidResponse();
  if (v.state === 'published' && avatar !== null && avatar.uploaded !== true)
    invalidResponse();
  if (
    input !== undefined &&
    (v.expected_revision !== input.expectedRevision ||
      v.review_sha256 !== input.review.sha256 ||
      (avatar === null) !== (input.review.value.avatar === null) ||
      (avatar !== null &&
        input.review.value.avatar !== null &&
        !sameManifest(avatar, input.review.value.avatar)))
  )
    invalidResponse();
  return { ...v, avatar };
}
function asset(raw: unknown, uploaded: boolean): Record<string, unknown> {
  const v = object(raw, [
    'asset_id',
    ...(uploaded ? ['uploaded'] : []),
    ...manifestKeys,
  ]);
  if (
    !id(v.asset_id) ||
    (uploaded && typeof v.uploaded !== 'boolean') ||
    v.mime_type !== 'image/png' ||
    !integer(v.width, 1, 1200) ||
    !integer(v.height, 1, 1200) ||
    !integer(v.byte_length, 1, maximumPublicationMediaBytes) ||
    typeof v.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(v.sha256)
  )
    invalidResponse();
  return v;
}
function manifest(
  value: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return Object.fromEntries(manifestKeys.map((key) => [key, value[key]]));
}
function sameManifest(
  a: Readonly<Record<string, unknown>>,
  b: object,
): boolean {
  return manifestKeys.every(
    (key) => a[key] === (b as Record<string, unknown>)[key],
  );
}
function object(
  raw: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    invalidResponse();
  const v = raw as Record<string, unknown>;
  if (
    Object.keys(v).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(v, key))
  )
    invalidResponse();
  // Capture each checked field once and discard prototypes, accessors and
  // custom serialization before any DTO leaves this boundary.
  return Object.fromEntries(keys.map((key) => [key, v[key]]));
}
function operationId(value: unknown): value is string {
  return typeof value === 'string' && operation.test(value);
}
function id(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}
function integer(value: unknown, min: number, max: number): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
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
function invalidRequest(): never {
  throw new ApiError(
    400,
    'invalid_actor_card_request',
    'permanent_request',
    'The actor card request is invalid.',
  );
}
function invalidResponse(): never {
  throw new ApiError(
    502,
    'actor_card_response_invalid',
    'retryable_transport',
    'The actor card response is invalid.',
  );
}
function unsupported(): never {
  throw new ApiError(
    415,
    'unsupported_actor_card_content_type',
    'permanent_request',
    'The actor card content type is invalid.',
  );
}
