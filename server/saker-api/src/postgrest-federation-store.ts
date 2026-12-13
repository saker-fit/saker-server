import { createHash, createPublicKey, type KeyObject } from 'node:crypto';
import { decodeJwt } from 'jose';
import { ValidatedActorCardReview } from './actor-card-review.js';
import { ApiError, authenticationRequired } from './errors.js';
import {
  PostgrestRpcClient,
  type PostgrestRpcClientOptions,
} from './postgrest-rpc.js';
import type { FederationStore } from './federation-store.js';
import type { AuthenticatedPrincipal } from './protocol.js';

const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const invalid = (): never => {
  throw new ApiError(
    502,
    'invalid_federation_store_response',
    'retryable_transport',
    'Federation storage returned an invalid response.',
  );
};
function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return invalid();
  return value as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== 'string') return invalid();
  return value;
}
function publicKey(row: Record<string, unknown>): KeyObject {
  const pem = text(row.public_key_pem);
  if (pem.length > 1024 || !pem.startsWith('-----BEGIN PUBLIC KEY-----\n'))
    return invalid();
  let key: KeyObject;
  try {
    key = createPublicKey(pem);
  } catch {
    return invalid();
  }
  if (
    key.asymmetricKeyType !== 'ed25519' ||
    key.export({ format: 'pem', type: 'spki' }) !== pem ||
    createHash('sha256')
      .update(key.export({ format: 'der', type: 'spki' }))
      .digest('hex') !== row.key_sha256 ||
    typeof row.key_epoch !== 'number' ||
    !Number.isSafeInteger(row.key_epoch) ||
    row.key_epoch < 1
  )
    return invalid();
  return key;
}
/** Current or rotated actor key id: `#main-key` (epoch 1) or `#key-<n>`. */
function actorKeyId(actor: string, value: unknown): string {
  if (
    typeof value !== 'string' ||
    (value !== `${actor}#main-key` &&
      !(
        value.startsWith(`${actor}#key-`) &&
        /^[1-9][0-9]{0,5}$/.test(value.slice(`${actor}#key-`.length))
      ))
  )
    return invalid();
  return value;
}
function epochSeconds(value: unknown): number {
  const parsed = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(parsed)) return invalid();
  return Math.floor(parsed / 1000);
}
/** Optional `previous_keys` history (<= 3), each older than the current epoch. */
function retiredKeys(actor: string, value: unknown, current: number) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 3) return invalid();
  return value.map((item) => {
    const row = object(item);
    const key = publicKey(row);
    const epoch = row.key_epoch as number;
    if (epoch >= current) return invalid();
    return Object.freeze({
      keyId: actorKeyId(actor, row.key_id),
      publicKey: key,
      keySha256: text(row.key_sha256),
      keyEpoch: epoch,
      retiredAt: epochSeconds(row.retired_at),
    });
  });
}
function owner(principal: AuthenticatedPrincipal): {
  p_owner: string;
  p_session: string;
} {
  if (!uuid.test(principal.subject) || !uuid.test(principal.sessionId ?? ''))
    throw authenticationRequired();
  return { p_owner: principal.subject, p_session: principal.sessionId ?? '' };
}
function operator(principal: AuthenticatedPrincipal): {
  p_operator: string;
  p_session: string;
} {
  const value = owner(principal);
  return { p_operator: value.p_owner, p_session: value.p_session };
}
function utf8(value: Buffer): string {
  return new TextDecoder('utf8', { fatal: true }).decode(value);
}

/** Server-only dedicated executor. End-user tokens never become executor tokens
 * or travel to peers. All network I/O stays on the injected home RPC transport. */
export function createPostgrestFederationStore(
  options: PostgrestRpcClientOptions & { readonly executorToken: string },
): FederationStore {
  try {
    if (decodeJwt(options.executorToken).role !== 'saker_federation_executor')
      throw new Error();
  } catch {
    throw new Error('invalid_federation_executor');
  }
  const rpc = new PostgrestRpcClient({
    ...options,
    mapDomainError(code) {
      if (code === 'P0002')
        return new ApiError(
          404,
          'federation_not_found',
          'permanent_request',
          'Federation resource is unavailable.',
        );
      if (code === '23505')
        return new ApiError(
          409,
          'federation_conflict',
          'permanent_request',
          'Federation state changed.',
        );
      if (code === '55006')
        return new ApiError(
          409,
          'federation_request_cancelled',
          'permanent_request',
          'This request was cancelled.',
        );
      if (code === 'P4003')
        return new ApiError(
          403,
          'operator_access_refused',
          'permanent_request',
          'Operator capability is required.',
        );
      if (code === '54000')
        return new ApiError(
          429,
          'federation_capacity',
          'rate_limited',
          'Federation capacity reached.',
        );
      return undefined;
    },
  });
  const call = (name: string, body: Readonly<Record<string, unknown>>) =>
    rpc.callAuthenticated<unknown>(name, options.executorToken, body);
  return {
    resolveCommand(principal, kind, requestId, rawBody) {
      return call('saker_federation_resolve_command', {
        ...owner(principal),
        p_kind: kind,
        p_request: requestId,
        p_command: new TextDecoder('utf8', { fatal: true }).decode(rawBody),
      });
    },
    mediaSource(postId, slot, readerActor) {
      return call('saker_federation_media_source', {
        p_post: postId,
        p_slot: slot,
        p_reader: readerActor,
      });
    },
    remoteMedia(principal, objectUri, slot) {
      return call('saker_federation_remote_media_read', {
        ...owner(principal),
        p_object: objectUri,
        p_slot: slot,
      });
    },
    requestRediscovery(actorId) {
      return call('saker_federation_request_rediscovery', { p_actor: actorId });
    },
    requestDiscovery(principal, requestId, origin, handle) {
      return call('saker_federation_request_discovery', {
        ...owner(principal),
        p_request: requestId,
        p_origin: origin,
        p_handle: handle,
      });
    },
    discoveryStatus(principal, requestId) {
      return call('saker_federation_discovery_status', {
        ...owner(principal),
        p_request: requestId,
      });
    },
    cancelCommand(principal, kind, requestId, rawBody) {
      return call('saker_federation_cancel_command', {
        ...owner(principal),
        p_kind: kind,
        p_request: requestId,
        p_command: new TextDecoder('utf8', { fatal: true }).decode(rawBody),
      });
    },
    peerCards(principal, limit, before) {
      return call('saker_federation_peer_cards', {
        ...owner(principal),
        p_limit: limit,
        p_before: before,
      });
    },
    relationships(principal, direction, limit, before) {
      return call('saker_federation_relationships', {
        ...owner(principal),
        p_direction: direction,
        p_limit: limit,
        p_before: before,
      });
    },
    revocationStatus(principal, requestId) {
      return call('saker_federation_revocation_status', {
        ...owner(principal),
        p_request: requestId,
      });
    },
    disable(principal, requestId, expectedEpoch) {
      return call('saker_federation_disable', {
        ...owner(principal),
        p_request: requestId,
        p_expected_epoch: expectedEpoch,
      });
    },
    currentConsent(principal) {
      return call('saker_federation_consent_current', owner(principal));
    },
    consent(principal, input) {
      return call('saker_federation_consent', {
        ...owner(principal),
        p_request: input.requestId,
        p_expected_epoch: input.expectedEpoch,
        p_enabled: input.enabled,
        p_card_revision: input.cardRevision,
      });
    },
    send(principal, rawBody) {
      return call('saker_federation_send', {
        ...owner(principal),
        p_body: new TextDecoder('utf8', { fatal: true }).decode(rawBody),
      });
    },
    async peer(actorId) {
      let value: unknown;
      try {
        value = await call('saker_federation_peer', { p_actor: actorId });
      } catch (error) {
        if (error instanceof ApiError && error.code === 'federation_not_found')
          return undefined;
        throw error;
      }
      const row = object(value),
        key = publicKey(row);
      if (row.federation_version !== 1 || row.actor_uri !== actorId)
        return invalid();
      const keyId = actorKeyId(actorId, row.key_id);
      const previousKeys = retiredKeys(
        actorId,
        row.previous_keys,
        row.key_epoch as number,
      );
      return {
        actorId,
        keyOwner: actorId,
        keyId,
        publicKey: key,
        keySha256: text(row.key_sha256),
        keyEpoch: row.key_epoch as number,
        ...(previousKeys.length ? { previousKeys } : {}),
      };
    },
    receive(recipient, input) {
      const { signature, command, keySha256 } = input.delivery;
      if (
        !uuid.test(recipient) ||
        createHash('sha256').update(input.rawBody).digest('hex') !==
          command.sha256 ||
        Buffer.from(signature.bodySha256, 'base64').toString('hex') !==
          command.sha256 ||
        signature.method !== 'POST' ||
        signature.actorId !== command.activity.actor ||
        command.recipientActor === null ||
        signature.targetUri !== `${command.recipientActor}/inbox` ||
        !command.recipientActor.endsWith(`/federation/actors/${recipient}`)
      )
        return invalid();
      return call('saker_federation_receive', {
        p_recipient: recipient,
        p_verified_actor: signature.actorId,
        p_key_id: signature.keyId,
        p_key_sha256: keySha256,
        p_key_epoch: input.keyEpoch,
        p_nonce: signature.nonce,
        p_created: signature.created,
        p_expires: signature.expires,
        p_body: new TextDecoder('utf8', { fatal: true }).decode(input.rawBody),
      });
    },
    publish(principal, input) {
      return call('saker_federation_publish', {
        ...owner(principal),
        p_request: input.requestId,
        p_post: input.postId,
        p_body: utf8(input.rawBody),
      });
    },
    withdraw(principal, input) {
      return call('saker_federation_withdraw', {
        ...owner(principal),
        p_request: input.requestId,
        p_post: input.postId,
        p_body: utf8(input.rawBody),
      });
    },
    interact(principal, requestId, rawBody) {
      return call('saker_federation_interact', {
        ...owner(principal),
        p_request: requestId,
        p_body: utf8(rawBody),
      });
    },
    block(principal, input) {
      return call('saker_federation_block', {
        ...owner(principal),
        p_request: input.requestId,
        p_actor: input.actor,
        p_blocked: input.blocked,
      });
    },
    rotateKey(principal, input) {
      return call('saker_federation_rotate_key', {
        ...owner(principal),
        p_request: input.requestId,
        p_key_id: input.keyId,
        p_key_sha256: input.keySha256,
        p_public_key_pem: input.publicKeyPem,
      });
    },
    erase(principal, requestId) {
      return call('saker_federation_erase', {
        ...owner(principal),
        p_request: requestId,
      });
    },
    eraseStatus(principal, requestId) {
      return call('saker_federation_erase_status', {
        ...owner(principal),
        p_request: requestId,
      });
    },
    feed(principal, limit, before) {
      return call('saker_federation_feed', {
        ...owner(principal),
        p_limit: limit,
        p_before: before,
      });
    },
    object(principal, objectUri) {
      return call('saker_federation_object', {
        ...owner(principal),
        p_object_uri: objectUri,
      });
    },
    notifications(principal, limit, before) {
      return call('saker_federation_notifications', {
        ...owner(principal),
        p_limit: limit,
        p_before: before,
      });
    },
    markNotifications(principal, requestId, before) {
      return call('saker_federation_mark_notifications', {
        ...owner(principal),
        p_request: requestId,
        p_before: before,
      });
    },
    publicationStatus(principal, postId) {
      return call('saker_federation_publication_status', {
        ...owner(principal),
        p_post: postId,
      });
    },
    publicationSource(principal, postId) {
      return call('saker_federation_publication_source', {
        ...owner(principal),
        p_post: postId,
      });
    },
    blocks(principal) {
      return call('saker_federation_blocks', owner(principal));
    },
    collection(actorUuid, kind, limit, before) {
      return call('saker_federation_collection', {
        p_actor: actorUuid,
        p_kind: kind,
        p_limit: limit,
        p_before: before,
      });
    },
    publicObject(postId) {
      return call('saker_federation_public_object', { p_post: postId });
    },
    defederate(principal, input) {
      return call('saker_federation_defederate', {
        ...operator(principal),
        p_request: input.requestId,
        p_origin: input.origin,
        p_enabled: input.enabled,
      });
    },
    trustIssuer(principal, input) {
      return call('saker_federation_trust_issuer', {
        ...operator(principal),
        p_request: input.requestId,
        p_issuer_uri: input.issuerUri,
        p_key_id: input.keyId,
        p_public_key_pem: input.publicKeyPem,
        p_enabled: input.enabled,
      });
    },
    remoteReports(principal, limit, before) {
      return call('saker_federation_remote_reports', {
        ...operator(principal),
        p_limit: limit,
        p_before: before,
      });
    },
    refreshPeer(input) {
      return call('saker_federation_refresh_peer', {
        p_actor: input.actor,
        p_key_id: input.keyId,
        p_key_sha256: input.keySha256,
        p_public_key_pem: input.publicKeyPem,
        p_key_epoch: input.keyEpoch,
        p_inbox_uri: input.inboxUri,
        p_discovery_sha256: input.discoverySha256,
      });
    },
    async issuer(keyId) {
      let value: unknown;
      try {
        value = await call('saker_federation_issuer', { p_key_id: keyId });
      } catch (error) {
        if (error instanceof ApiError && error.code === 'federation_not_found')
          return undefined;
        throw error;
      }
      if (value === null) return undefined;
      const row = object(value);
      const pem = text(row.public_key_pem);
      let key: KeyObject;
      try {
        key = createPublicKey(pem);
      } catch {
        return invalid();
      }
      if (
        row.federation_version !== 1 ||
        row.key_id !== keyId ||
        typeof row.enabled !== 'boolean' ||
        key.asymmetricKeyType !== 'ed25519' ||
        key.export({ format: 'pem', type: 'spki' }) !== pem ||
        createHash('sha256')
          .update(key.export({ format: 'der', type: 'spki' }))
          .digest('hex') !== row.key_sha256
      )
        return invalid();
      return {
        issuerUri: text(row.issuer_uri),
        keyId,
        publicKey: key,
        keySha256: text(row.key_sha256),
        enabled: row.enabled,
      };
    },
    markIssuerVerified(objectUri, keyId, verified) {
      return call('saker_federation_mark_issuer_verified', {
        p_object_uri: objectUri,
        p_key_id: keyId,
        p_verified: verified,
      });
    },
    async discovery(lookup) {
      const result = await call('saker_federation_discovery', {
        p_actor: 'actorUuid' in lookup ? lookup.actorUuid : null,
        p_handle: 'handle' in lookup ? lookup.handle : null,
      });
      if (result === null) return undefined;
      const row = object(result),
        key = publicKey(row),
        actorUuid = text(row.actor_id),
        canonicalOrigin = text(row.canonical_origin),
        instanceId = text(row.instance_id);
      if (
        row.federation_version !== 1 ||
        !uuid.test(actorUuid) ||
        !uuid.test(instanceId) ||
        row.actor_uri !== `${canonicalOrigin}/federation/actors/${actorUuid}`
      )
        return invalid();
      const actorUri = `${canonicalOrigin}/federation/actors/${actorUuid}`,
        keyId = actorKeyId(actorUri, row.key_id),
        keyEpoch = row.key_epoch as number;
      const previous = retiredKeys(actorUri, row.previous_keys, keyEpoch);
      const review = ValidatedActorCardReview.parse(
        Buffer.from(text(row.review_json), 'utf8'),
      );
      if (
        ('actorUuid' in lookup && lookup.actorUuid !== actorUuid) ||
        ('handle' in lookup && lookup.handle !== review.value.handle)
      )
        return invalid();
      let publishedAvatar;
      if (review.value.avatar !== null) {
        const avatar = object(row.published_avatar);
        if (
          typeof avatar.revision !== 'number' ||
          !Number.isSafeInteger(avatar.revision) ||
          avatar.revision < 1 ||
          !uuid.test(text(avatar.asset_id)) ||
          avatar.sha256 !== review.value.avatar.sha256
        )
          return invalid();
        publishedAvatar = {
          revision: avatar.revision,
          assetId: text(avatar.asset_id),
          sha256: text(avatar.sha256),
        };
      } else if (row.published_avatar !== null) return invalid();
      return {
        actorUuid,
        canonicalOrigin,
        instanceId,
        review,
        publicKey: key,
        ...(publishedAvatar === undefined ? {} : { publishedAvatar }),
        // Epoch-1 sources keep the original closed shape; rotated actors carry
        // their current key id/epoch and bounded retired-key history.
        ...(keyId === `${actorUri}#main-key` &&
        keyEpoch === 1 &&
        previous.length === 0
          ? {}
          : {
              keyId,
              keyEpoch,
              previousKeys: previous.map((item) => ({
                keyId: item.keyId,
                publicKey: item.publicKey,
                keyEpoch: item.keyEpoch,
                retiredAt: new Date(item.retiredAt * 1000)
                  .toISOString()
                  .replace('.000Z', 'Z'),
              })),
            }),
      };
    },
  };
}
