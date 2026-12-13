import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  ownerReadWindow,
  validateFederationOwnerRead,
} from './federation-owner-reads.js';
import { bearerTokenFromAuthorization, type AuthVerifier } from './auth.js';
import { ApiError, authenticationRequired } from './errors.js';
import {
  createFederationActorDocument,
  createFederationWebFingerDocument,
  federationRetiredKeyGraceSeconds,
  type FederationActorDocument,
} from './federation-discovery.js';
import {
  maximumRelationshipActivityBytes,
  parseFederationRelationshipActivity,
  type ValidatedRelationshipCommand,
} from './federation-activities.js';
import { verifyFederationDelivery } from './federation-inbound.js';
import type { FederationSyntheticOrigins } from './federation-http-signatures.js';
import {
  federationContentCommandKinds,
  federationRelationshipCommandKinds,
  type FederationStore,
  type FederationConsentInput,
  type FederationCommandKind,
} from './federation-store.js';
import type { AuthenticatedPrincipal } from './protocol.js';
import { maximumFederationPublicationBytes } from './federation-publication-activities.js';
import {
  failure,
  admittedFederationUri,
  federationOperation as operation,
  federationUuid as uuid,
  integer,
  record,
  responseRecord,
  storeCall,
  strictJson,
} from './federation-route-support.js';
import {
  federationContentCommandResolution,
  registerFederationContentRoutes,
  verifyInboundContent,
} from './federation-content-routes.js';
import { requireFirstParty } from './permissions.js';

const routeOptions = {
  bodyLimit: maximumRelationshipActivityBytes,
  config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
};
const inboxOptions = {
  bodyLimit: maximumFederationPublicationBytes,
  config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
};
export interface SyntheticFederationRouteOptions {
  readonly canonicalOrigin: string;
  readonly instanceId: string;
  /** The owned fixture pair, or empty for public HTTPS peers. Empty is reachable
   * only through the explicit operator setting: see federation-runtime-entry. */
  readonly origins: readonly string[];
  readonly nowSeconds?: () => number;
}
function json(
  body: unknown,
  maximum = maximumRelationshipActivityBytes,
): Record<string, unknown> {
  return strictJson(body, maximum);
}
function rawFields(
  request: FastifyRequest,
): readonly (readonly [string, string])[] {
  const raw = request.raw.rawHeaders;
  if (raw.length % 2 || raw.length > 200) failure();
  const pairs: (readonly [string, string])[] = [];
  for (let index = 0; index < raw.length; index += 2) {
    const name = raw[index],
      value = raw[index + 1];
    if (name === undefined || value === undefined) failure();
    pairs.push([name, value]);
  }
  return pairs;
}
function actorHint(
  body: Record<string, unknown>,
  origins: readonly string[],
): string {
  if (!admittedFederationUri(body.actor, 'actors', origins)) failure();
  return body.actor;
}
function revocationState(
  value: unknown,
  requestId: string,
  owner: AuthenticatedPrincipal,
) {
  const row = responseRecord(value, [
    'federation_version',
    'request_id',
    'revocation_id',
    'actor_id',
    'consent_epoch',
    'state',
    'captured_count',
    'pending_count',
    'uncertain_count',
    'delivered_count',
  ]);
  const captured = row.captured_count,
    pending = row.pending_count,
    uncertain = row.uncertain_count,
    delivered = row.delivered_count;
  if (
    row.federation_version !== 1 ||
    row.request_id !== requestId ||
    typeof row.revocation_id !== 'string' ||
    !uuid.test(row.revocation_id) ||
    typeof row.actor_id !== 'string' ||
    !uuid.test(row.actor_id) ||
    row.actor_id === owner.subject ||
    !integer(row.consent_epoch, 1) ||
    !integer(captured) ||
    !integer(pending) ||
    !integer(uncertain) ||
    !integer(delivered) ||
    // Historical deadline uncertainty remains recorded after a late known ACK;
    // that lease may appear in both uncertain and delivered counts.
    pending + uncertain > captured ||
    pending + delivered > captured
  )
    failure(503);
  const state =
    uncertain > 0
      ? 'uncertain_prior_delivery'
      : pending > 0
        ? 'pending'
        : delivered > 0
          ? 'completed_with_delivery'
          : 'cancelled_before_send';
  if (row.state !== state) failure(503);
  return {
    federation_version: 1,
    request_id: requestId,
    revocation_id: row.revocation_id,
    actor_id: row.actor_id,
    consent_epoch: row.consent_epoch,
    state,
    captured_count: captured,
    pending_count: pending,
    uncertain_count: uncertain,
    delivered_count: delivered,
  };
}
function consentState(
  value: unknown,
  canonicalOrigin: string,
  principal: AuthenticatedPrincipal,
  input?: FederationConsentInput,
): Record<string, unknown> {
  const fields = [
    'federation_version',
    'actor_id',
    'actor_uri',
    'enabled',
    'card_revision',
    'consent_epoch',
  ];
  const result = responseRecord(
    value,
    input === undefined ? fields : [...fields, 'request_id'],
  );
  if (
    result.federation_version !== 1 ||
    typeof result.actor_id !== 'string' ||
    !uuid.test(result.actor_id) ||
    result.actor_id === principal.subject ||
    typeof result.enabled !== 'boolean' ||
    !integer(result.consent_epoch) ||
    (result.actor_uri !== null &&
      result.actor_uri !==
        `${canonicalOrigin}/federation/actors/${result.actor_id}`) ||
    (result.enabled && result.actor_uri === null) ||
    (result.card_revision !== null &&
      (!integer(result.card_revision) || result.card_revision > 1_000_000)) ||
    (result.enabled && !integer(result.card_revision, 1))
  )
    failure(503);
  if (
    input !== undefined &&
    (result.request_id !== input.requestId ||
      result.enabled !== input.enabled ||
      result.card_revision !== input.cardRevision ||
      result.consent_epoch !== input.expectedEpoch + 1)
  )
    failure(503);
  return result;
}
function relationshipReceipt(
  value: unknown,
  command: ValidatedRelationshipCommand,
  recipientUuid?: string,
): Record<string, unknown> {
  const result = responseRecord(value, [
    'federation_version',
    'actor_id',
    'activity_id',
    'body_sha256',
    'follow_id',
    'state',
    'revision',
    'effect',
  ]);
  const activity = command.activity;
  if (
    result.federation_version !== 1 ||
    typeof result.actor_id !== 'string' ||
    !uuid.test(result.actor_id) ||
    (recipientUuid !== undefined && result.actor_id !== recipientUuid) ||
    result.activity_id !== activity.id ||
    result.body_sha256 !== command.sha256 ||
    result.follow_id !==
      (activity.type === 'Follow' ? activity.id : activity.object.id) ||
    !['pending', 'accepted', 'rejected', 'revoked'].includes(
      String(result.state),
    ) ||
    !integer(result.revision, 1) ||
    !['request', 'accept', 'reject', 'revoke', 'none'].includes(
      String(result.effect),
    )
  )
    failure(503);
  return result;
}

/** Explicit owned SYNTHETIC composition only. Nothing registers from app/index
 * or environment variables. Store rechecks key epoch, live session, consent,
 * blocks, durable nonce/activity dedupe and effects in one database transaction. */
export function registerFederationRoutes(
  app: FastifyInstance,
  store: FederationStore,
  verifier: AuthVerifier,
  options: SyntheticFederationRouteOptions,
): void {
  const publicMode = Array.from(options.origins).length === 0;
  // Discovery's closed origin policy validates the exact two synthetic origins.
  if (!publicMode && Array.from(options.origins).length !== 2) failure();
  const origins = Object.freeze([...options.origins]);
  if (
    (publicMode
      ? !options.canonicalOrigin.startsWith('https://')
      : !origins.includes(options.canonicalOrigin)) ||
    !uuid.test(options.instanceId)
  )
    failure();
  const canonicalOrigin = options.canonicalOrigin,
    authority = new URL(canonicalOrigin).host;
  const policy = publicMode
    ? {}
    : { localPeerOrigins: origins as unknown as readonly [string, string] };
  createFederationWebFingerDocument(
    {
      actorId: `${canonicalOrigin}/federation/actors/11111111-1111-4111-8111-111111111111`,
      canonicalOrigin,
      instanceId: options.instanceId,
      handle: 'validation',
      inbox: `${canonicalOrigin}/federation/actors/11111111-1111-4111-8111-111111111111/inbox`,
    },
    policy,
  );
  const synthetic: FederationSyntheticOrigins | undefined = publicMode
    ? undefined
    : { origins };
  const nowSeconds =
    options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  app.register((scope, _config, done) => {
    scope.removeAllContentTypeParsers();
    for (const type of ['application/json', 'application/activity+json']) {
      scope.addContentTypeParser(
        type,
        { parseAs: 'buffer' },
        (_request, body, finish) => finish(null, body),
      );
    }
    // This scope never serializes arbitrary database or crypto error messages.
    scope.setErrorHandler((error, request, reply) => {
      // First-party refusal keeps the shared API v1 scope error shape, and a
      // consent whose previewed bytes went stale names that so the owner is
      // sent back to a fresh preview instead of a generic conflict.
      if (
        error instanceof ApiError &&
        (error.code === 'insufficient_scope' ||
          error.code === 'publication_changed')
      ) {
        void reply
          .header('cache-control', 'no-store')
          .status(error.statusCode)
          .send({
            error: {
              code: error.code,
              failure_kind: error.failureKind,
              message: error.message,
              request_id: request.id,
            },
          });
        return;
      }
      const supplied = error as { statusCode?: number };
      const status = [
        400, 401, 403, 404, 409, 410, 413, 415, 429, 503,
      ].includes(supplied.statusCode ?? 0)
        ? (supplied.statusCode ?? 500)
        : 500;
      const code =
        status === 401
          ? 'authentication_required'
          : status === 404
            ? 'not_found'
            : status === 413
              ? 'request_too_large'
              : status === 415
                ? 'unsupported_media_type'
                : status === 503 || status === 500
                  ? 'federation_unavailable'
                  : 'federation_request_rejected';
      void reply
        .header('cache-control', 'no-store')
        .status(status)
        .send({ error: { code, message: 'Federation request rejected.' } });
    });
    scope.addHook('onRequest', async (request, reply) => {
      void reply.header('cache-control', 'no-store');
      const hosts = rawFields(request).filter(
        ([name]) => name.toLowerCase() === 'host',
      );
      if (hosts.length !== 1 || hosts[0]?.[1] !== authority) failure();
    });
    async function principal(
      request: FastifyRequest,
    ): Promise<AuthenticatedPrincipal> {
      const credentials = rawFields(request).filter(
        ([name]) => name.toLowerCase() === 'authorization',
      );
      if (credentials.length !== 1) throw authenticationRequired();
      const result = await verifier.verifyBearerToken(
        bearerTokenFromAuthorization(credentials[0]?.[1]),
      );
      // Delegated or externally scoped tokens never act as the owner here.
      requireFirstParty(result);
      if (!uuid.test(result.subject) || !uuid.test(result.sessionId ?? ''))
        throw authenticationRequired();
      return result;
    }
    function queryless(request: FastifyRequest): void {
      if (Object.keys(request.query as object).length) failure();
    }
    async function discovered(
      lookup: Parameters<FederationStore['discovery']>[0],
    ): Promise<FederationActorDocument> {
      const source = await storeCall(() => store.discovery(lookup));
      if (source === undefined) failure(404);
      if (
        source.canonicalOrigin !== canonicalOrigin ||
        source.instanceId !== options.instanceId ||
        ('actorUuid' in lookup && source.actorUuid !== lookup.actorUuid) ||
        ('handle' in lookup && source.review.value.handle !== lookup.handle)
      )
        failure(503);
      try {
        return createFederationActorDocument(source, policy);
      } catch {
        return failure(503);
      }
    }
    scope.get(
      '/.well-known/webfinger',
      routeOptions,
      async (request, reply) => {
        if (request.body !== undefined) failure();
        const query = record(request.query, ['resource']);
        const suffix = `@${authority}`;
        if (
          typeof query.resource !== 'string' ||
          !query.resource.startsWith('acct:') ||
          !query.resource.endsWith(suffix)
        )
          failure(404);
        const handle = query.resource.slice(5, -suffix.length);
        if (!/^[a-z0-9][a-z0-9_]{1,29}$/.test(handle)) failure(404);
        const document = await discovered({ handle });
        void reply.type('application/jrd+json');
        return createFederationWebFingerDocument(
          {
            actorId: document.id,
            canonicalOrigin,
            instanceId: options.instanceId,
            handle,
            inbox: document.inbox,
          },
          policy,
        );
      },
    );
    scope.get<{ Params: { actorUuid: string } }>(
      '/federation/actors/:actorUuid',
      routeOptions,
      async (request, reply) => {
        queryless(request);
        if (
          request.body !== undefined ||
          !uuid.test(request.params.actorUuid) ||
          request.raw.url !== `/federation/actors/${request.params.actorUuid}`
        )
          failure(404);
        void reply.type('application/activity+json');
        return discovered({ actorUuid: request.params.actorUuid });
      },
    );
    scope.post<{ Params: { actorUuid: string }; Body: Buffer }>(
      '/federation/actors/:actorUuid/inbox',
      inboxOptions,
      async (request, reply) => {
        queryless(request);
        const recipientUuid = request.params.actorUuid;
        if (
          !uuid.test(recipientUuid) ||
          request.raw.url !== `/federation/actors/${recipientUuid}/inbox`
        )
          failure(404);
        // Public card discovery can be withdrawn while authenticated Undo remains
        // admissible. The transaction checks recipient existence and current policy.
        const recipientActor = `${canonicalOrigin}/federation/actors/${recipientUuid}`;
        const hint = actorHint(
          json(request.body, maximumFederationPublicationBytes),
          origins.filter((origin) => origin !== canonicalOrigin),
        );
        // Public mode admits any HTTPS actor here, so this names our own origin out.
        if (hint.startsWith(`${canonicalOrigin}/`)) failure();
        const peer = await storeCall(() => store.peer(hint));
        if (
          peer?.actorId !== hint ||
          !integer(peer.keyEpoch, 1) ||
          !/^[a-f0-9]{64}$/.test(peer.keySha256)
        )
          failure(401);
        const body = Buffer.from(request.body);
        const now = nowSeconds();
        // Current key first; a pinned retired key from trusted peer history is
        // admitted only inside its 24h grace window, and its own epoch is passed
        // so the store re-checks `peer_key_history` in the same transaction.
        const candidates = [
          {
            keyId: peer.keyId,
            publicKey: peer.publicKey,
            keySha256: peer.keySha256,
            keyEpoch: peer.keyEpoch,
          },
          ...(peer.previousKeys ?? [])
            .slice(0, 3)
            .filter(
              (key) =>
                integer(key.keyEpoch, 1) &&
                key.keyEpoch < peer.keyEpoch &&
                integer(key.retiredAt) &&
                key.retiredAt <= now &&
                key.retiredAt + federationRetiredKeyGraceSeconds > now,
            ),
        ];
        let delivery: ReturnType<typeof verifyFederationDelivery> | undefined,
          keyEpoch = 0;
        for (const candidate of candidates) {
          try {
            delivery = verifyFederationDelivery(
              {
                method: request.method,
                targetUri: canonicalOrigin + request.raw.url,
                authority,
                headers: rawFields(request),
                rawBody: body,
              },
              {
                expectedActorId: hint,
                actorId: peer.actorId,
                keyId: candidate.keyId,
                keyOwner: peer.keyOwner,
                publicKey: candidate.publicKey,
              },
              recipientActor,
              now,
              synthetic,
            );
          } catch {
            continue;
          }
          if (delivery.keySha256 !== candidate.keySha256) failure(401);
          keyEpoch = candidate.keyEpoch;
          break;
        }
        if (delivery === undefined) {
          // The peer may have rotated. Rediscovery is bounded per peer in SQL and
          // never admits anything by itself, and this request still fails.
          await store.requestRediscovery?.(hint).catch(() => undefined);
          return failure(401);
        }
        const verified = delivery;
        const result = await storeCall(() =>
          store.receive(recipientUuid, {
            delivery: verified,
            rawBody: body,
            keyEpoch,
          }),
        );
        void reply.status(202);
        if (verified.parsed.kind === 'relationship')
          return relationshipReceipt(
            result,
            verified.parsed.command,
            recipientUuid,
          );
        return verifyInboundContent(store, result, verified, recipientUuid);
      },
    );
    for (const relationships of [false, true]) {
      scope.get(
        `/api/v1/federation/${relationships ? 'relationships' : 'peers'}`,
        routeOptions,
        async (request) => {
          const owner = await principal(request);
          if (request.body !== undefined) failure();
          const window = ownerReadWindow(
            request.raw.url ?? '',
            relationships,
            origins,
          );
          let result: unknown;
          if (relationships) {
            const read = store.relationships?.bind(store);
            const direction = window.direction;
            if (!read || !direction) failure(503);
            result = await storeCall(() =>
              read(owner, direction, window.limit, window.before),
            );
          } else {
            const read = store.peerCards?.bind(store);
            if (!read) failure(503);
            result = await storeCall(() =>
              read(owner, window.limit, window.before),
            );
          }
          try {
            return validateFederationOwnerRead(result, window, {
              canonicalOrigin,
              instanceId: options.instanceId,
              origins,
              ownerId: owner.subject,
            });
          } catch {
            return failure(503);
          }
        },
      );
    }
    scope.get('/api/v1/federation/consent', routeOptions, async (request) => {
      const owner = await principal(request);
      queryless(request);
      if (request.body !== undefined) failure();
      return consentState(
        await storeCall(() => store.currentConsent(owner)),
        canonicalOrigin,
        owner,
      );
    });
    scope.get<{ Params: { requestId: string } }>(
      '/api/v1/federation/revocations/:requestId',
      routeOptions,
      async (request, reply) => {
        const owner = await principal(request);
        queryless(request);
        const requestId = request.params.requestId;
        if (
          request.body !== undefined ||
          !operation.test(requestId) ||
          request.raw.url !== `/api/v1/federation/revocations/${requestId}`
        )
          failure();
        const read = store.revocationStatus?.bind(store);
        if (read === undefined) failure(503);
        const result = revocationState(
          await storeCall(() => read(owner, requestId)),
          requestId,
          owner,
        );
        if (result.pending_count > 0) void reply.status(202);
        return result;
      },
    );
    /** One validation for both: the exact saved command, then either a read of
     * its receipt or a cancellation that returns the receipt or fences the id. */
    for (const action of ['resolve', 'cancel'] as const)
      scope.post<{ Body: Buffer; Params: { kind: string; requestId: string } }>(
        `/api/v1/federation/commands/:kind/:requestId/${action}`,
        routeOptions,
        async (request) => {
          const owner = await principal(request);
          queryless(request);
          const { kind, requestId } = request.params;
          if (action === 'cancel' && kind === 'erase') failure();
          const content = (
            federationContentCommandKinds as readonly string[]
          ).includes(kind);
          if (
            (!(
              federationRelationshipCommandKinds as readonly string[]
            ).includes(kind) &&
              !content) ||
            !operation.test(requestId) ||
            request.raw.url !==
              `/api/v1/federation/commands/${kind}/${requestId}/${action}`
          )
            failure();
          const consent = kind === 'enable' || kind === 'disable';
          if (
            request.headers['content-type'] !==
            (consent || content
              ? 'application/json'
              : 'application/activity+json')
          )
            failure(415);
          const value = json(request.body);
          let validate: (receipt: unknown) => Record<string, unknown>;
          if (content) {
            // Same closed body grammar as the original owner route; the database
            // resolves by request id and the receipt keeps the route's validator.
            validate = federationContentCommandResolution(
              kind as (typeof federationContentCommandKinds)[number],
              value,
              requestId,
              { canonicalOrigin, origins, ownerId: owner.subject },
            );
          } else if (consent) {
            record(value, [
              'request_id',
              'expected_epoch',
              ...(kind === 'enable' ? ['enabled', 'card_revision'] : []),
            ]);
            if (
              value.request_id !== requestId ||
              !integer(value.expected_epoch) ||
              value.expected_epoch >= Number.MAX_SAFE_INTEGER
            )
              failure();
            const expectedEpoch = value.expected_epoch;
            if (kind === 'enable') {
              if (
                value.enabled !== true ||
                !integer(value.card_revision, 1) ||
                value.card_revision > 1_000_000
              )
                failure();
              const input: FederationConsentInput = {
                requestId,
                expectedEpoch,
                enabled: true,
                cardRevision: value.card_revision,
              };
              validate = (receipt) =>
                consentState(receipt, canonicalOrigin, owner, input);
            } else {
              validate = (receipt) => {
                const status = revocationState(receipt, requestId, owner);
                if (status.consent_epoch !== expectedEpoch + 1) failure(503);
                return status;
              };
            }
          } else {
            const hint = actorHint(value, [canonicalOrigin]);
            const actorUuid = hint.slice(hint.lastIndexOf('/') + 1);
            if (
              actorUuid === owner.subject ||
              value.id !==
                `${canonicalOrigin}/federation/activities/${requestId}` ||
              value.type !== kind ||
              !Array.isArray(value.to) ||
              value.to.length !== 1 ||
              typeof value.to[0] !== 'string'
            )
              failure();
            let command: ValidatedRelationshipCommand;
            try {
              command = parseFederationRelationshipActivity(request.body, {
                verifiedActor: hint,
                recipientActor: value.to[0],
                localPeerOrigins: origins,
              });
            } catch {
              return failure();
            }
            validate = (receipt) =>
              relationshipReceipt(receipt, command, actorUuid);
          }
          const call =
            action === 'resolve'
              ? store.resolveCommand?.bind(store)
              : store.cancelCommand?.bind(store);
          if (!call) failure(503);
          const version =
            action === 'resolve'
              ? 'federation_command_resolution_version'
              : 'federation_command_cancellation_version';
          const response = responseRecord(
            await storeCall(() =>
              call(
                owner,
                kind as FederationCommandKind,
                requestId,
                Buffer.from(request.body),
              ),
            ),
            [version, 'kind', 'request_id', 'state', 'receipt'],
          );
          const open = action === 'resolve' ? 'unresolved' : 'cancelled';
          if (
            response[version] !== 1 ||
            response.kind !== kind ||
            response.request_id !== requestId ||
            (response.state !== 'applied' && response.state !== open)
          )
            failure(503);
          // Only `cancelled` is final without a receipt. A resolve keeps no negative
          // finality: missing, mismatched or unavailable history keeps the original
          // client intent. Never inspect mutable discovery/consent here.
          if (response.state === open) {
            if (response.receipt !== null) failure(503);
            return response;
          }
          return { ...response, receipt: validate(response.receipt) };
        },
      );
    scope.post<{ Body: Buffer }>(
      '/api/v1/federation/disable',
      routeOptions,
      async (request, reply) => {
        const owner = await principal(request);
        queryless(request);
        if (request.headers['content-type'] !== 'application/json')
          failure(415);
        const value = record(json(request.body), [
          'request_id',
          'expected_epoch',
        ]);
        if (
          typeof value.request_id !== 'string' ||
          !operation.test(value.request_id) ||
          !integer(value.expected_epoch) ||
          value.expected_epoch >= Number.MAX_SAFE_INTEGER
        )
          failure();
        const disable = store.disable?.bind(store);
        if (disable === undefined) failure(503);
        const requestId = value.request_id,
          epoch = value.expected_epoch;
        const result = revocationState(
          await storeCall(() => disable(owner, requestId, epoch)),
          requestId,
          owner,
        );
        void reply.header(
          'location',
          `/api/v1/federation/revocations/${requestId}`,
        );
        if (result.pending_count > 0) void reply.status(202);
        return result;
      },
    );
    scope.post<{ Body: Buffer }>(
      '/api/v1/federation/consent',
      routeOptions,
      async (request) => {
        const owner = await principal(request);
        queryless(request);
        if (request.headers['content-type'] !== 'application/json')
          failure(415);
        const value = record(json(request.body), [
          'request_id',
          'expected_epoch',
          'enabled',
          'card_revision',
        ]);
        if (
          typeof value.request_id !== 'string' ||
          !operation.test(value.request_id) ||
          !integer(value.expected_epoch) ||
          value.expected_epoch >= Number.MAX_SAFE_INTEGER ||
          typeof value.enabled !== 'boolean' ||
          !integer(value.card_revision) ||
          value.card_revision > 1_000_000 ||
          (value.enabled && value.card_revision === 0)
        )
          failure();
        const input = {
          requestId: value.request_id,
          expectedEpoch: value.expected_epoch,
          enabled: value.enabled,
          cardRevision: value.card_revision,
        };
        return consentState(
          await storeCall(() => store.consent(owner, input)),
          canonicalOrigin,
          owner,
          input,
        );
      },
    );
    scope.post<{ Body: Buffer }>(
      '/api/v1/federation/relationships',
      routeOptions,
      async (request, reply) => {
        const owner = await principal(request);
        queryless(request);
        if (request.headers['content-type'] !== 'application/activity+json')
          failure(415);
        const value = json(request.body),
          hint = actorHint(value, [canonicalOrigin]);
        if (
          !Array.isArray(value.to) ||
          value.to.length !== 1 ||
          typeof value.to[0] !== 'string'
        )
          failure();
        let command;
        try {
          command = parseFederationRelationshipActivity(request.body, {
            verifiedActor: hint,
            recipientActor: value.to[0],
            localPeerOrigins: origins,
          });
        } catch {
          return failure();
        }
        const result = await storeCall(() =>
          store.send(owner, Buffer.from(request.body)),
        );
        void reply.status(202);
        return relationshipReceipt(
          result,
          command,
          hint.slice(hint.lastIndexOf('/') + 1),
        );
      },
    );
    const discoveryView = (value: unknown, requestId: string) => {
      const row = responseRecord(value, [
        'federation_version',
        'request_id',
        'state',
        'refusal',
        'actor_uri',
      ]);
      if (
        row.federation_version !== 1 ||
        row.request_id !== requestId ||
        !['pending', 'admitted', 'refused'].includes(String(row.state)) ||
        (row.state === 'refused') !== (typeof row.refusal === 'string') ||
        (row.state === 'admitted') !==
          admittedFederationUri(row.actor_uri, 'actors', origins)
      )
        failure(503);
      return row;
    };
    scope.post<{ Body: Buffer }>(
      '/api/v1/federation/discoveries',
      routeOptions,
      async (request, reply) => {
        const owner = await principal(request);
        queryless(request);
        if (request.headers['content-type'] !== 'application/json')
          failure(415);
        const value = record(json(request.body), [
          'request_id',
          'origin',
          'handle',
        ]);
        if (
          typeof value.request_id !== 'string' ||
          !operation.test(value.request_id) ||
          typeof value.origin !== 'string' ||
          typeof value.handle !== 'string' ||
          !/^[a-z0-9][a-z0-9_]{1,29}$/.test(value.handle)
        )
          failure();
        const requestId = value.request_id,
          origin = value.origin,
          handle = value.handle;
        const queue = store.requestDiscovery?.bind(store);
        if (queue === undefined) failure(503);
        void reply.status(202);
        return discoveryView(
          await storeCall(() => queue(owner, requestId, origin, handle)),
          requestId,
        );
      },
    );
    scope.get<{ Params: { requestId: string } }>(
      '/api/v1/federation/discoveries/:requestId',
      routeOptions,
      async (request) => {
        const owner = await principal(request);
        queryless(request);
        const requestId = request.params.requestId;
        if (request.body !== undefined || !operation.test(requestId)) failure();
        const read = store.discoveryStatus?.bind(store);
        if (read === undefined) failure(503);
        return discoveryView(
          await storeCall(() => read(owner, requestId)),
          requestId,
        );
      },
    );
    registerFederationContentRoutes(scope, {
      store,
      canonicalOrigin,
      instanceId: options.instanceId,
      origins,
      nowSeconds,
      principal,
      routeOptions,
    });
    done();
  });
}
