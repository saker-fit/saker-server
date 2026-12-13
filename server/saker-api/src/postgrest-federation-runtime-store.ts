import { decodeJwt } from 'jose';
import {
  PostgrestRpcClient,
  type PostgrestRpcClientOptions,
} from './postgrest-rpc.js';
import type { FederationRuntimeStore } from './federation-runtime.js';

function rejected(): never {
  throw new Error('invalid_federation_runtime_response');
}
function list(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) rejected();
  return value as readonly unknown[];
}
function row(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    rejected();
  return value as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) rejected();
  return value;
}

/** The delivery process's home-only credential. It has no owner authority and is
 * never sent to a peer. Every remote fact it writes was verified before this call. */
export function createPostgrestFederationRuntimeStore(
  options: PostgrestRpcClientOptions & { readonly executorToken: string },
): FederationRuntimeStore {
  try {
    const claims = decodeJwt(options.executorToken);
    if (claims.role !== 'saker_federation_dispatch' || claims.sub !== undefined)
      throw new Error();
  } catch {
    throw new Error('invalid_federation_dispatch_executor');
  }
  const rpc = new PostgrestRpcClient(options);
  const call = (name: string, body: Record<string, unknown>) =>
    rpc.callAuthenticated<unknown>(name, options.executorToken, body);
  return {
    bind: (canonicalOrigin, instanceId) =>
      call('saker_federation_runtime_bind', {
        p_origin: canonicalOrigin,
        p_instance: instanceId,
      }),
    async keysNeeded(limit) {
      return list(
        await call('saker_federation_keys_needed', { p_limit: limit }),
      ).map(text);
    },
    provisionKey: (actorId, keyId, keySha256, publicKeyPem) =>
      call('saker_federation_provision_key', {
        p_actor: actorId,
        p_key_id: keyId,
        p_key_sha256: keySha256,
        p_public_key_pem: publicKeyPem,
      }),
    async operatorKeys(after, limit) {
      return list(
        await call('saker_federation_operator_keys', {
          p_after: after,
          p_limit: limit,
        }),
      ).map((value) => {
        const item = row(value);
        if (typeof item.key_epoch !== 'number')
          throw new Error('invalid_federation_runtime_response');
        return {
          actorId: text(item.actor_id),
          keySha256: text(item.key_sha256),
          keyEpoch: item.key_epoch,
        };
      });
    },
    operatorRotateKey: (actorId, expectedEpoch, keySha256, publicKeyPem) =>
      call('saker_federation_operator_rotate_key', {
        p_actor: actorId,
        p_expected_epoch: expectedEpoch,
        p_key_sha256: keySha256,
        p_public_key_pem: publicKeyPem,
      }),
    async discoveryClaim(limit) {
      return list(
        await call('saker_federation_discovery_claim', { p_limit: limit }),
      ).map((value) => {
        const item = row(value);
        return {
          discoveryId: text(item.discovery_id),
          origin: text(item.origin),
          handle: text(item.handle),
        };
      });
    },
    discoveryFinish: (discoveryId, refusal, peer) =>
      call('saker_federation_discovery_finish', {
        p_discovery: discoveryId,
        p_refusal: refusal,
        p_peer: peer,
      }),
    async rediscoveryClaim(limit, staleSeconds) {
      return list(
        await call('saker_federation_rediscovery_claim', {
          p_limit: limit,
          p_stale_seconds: staleSeconds,
        }),
      ).map((value) => {
        const item = row(value);
        return {
          actorUri: text(item.actor_uri),
          origin: text(item.origin),
          instanceId: text(item.instance_id),
          handle: text(item.handle),
        };
      });
    },
    async mediaClaim(limit) {
      return list(
        await call('saker_federation_media_claim', { p_limit: limit }),
      ).map((value) => {
        const item = row(value);
        return {
          objectUri: text(item.object_uri),
          slot: item.slot as number,
          url: text(item.url),
          sha256: text(item.sha256),
          byteLength: item.byte_length as number,
          audience: text(item.audience),
          readerActor:
            item.reader_actor === null ? null : text(item.reader_actor),
          readerKeyId:
            item.reader_key_id === null ? null : text(item.reader_key_id),
          readerKeyEpoch:
            item.reader_key_epoch === null
              ? null
              : (item.reader_key_epoch as number),
        };
      });
    },
    mediaStore: (objectUri, slot, sha256, imageBase64) =>
      call('saker_federation_media_store', {
        p_object: objectUri,
        p_slot: slot,
        p_sha256: sha256,
        p_image_base64: imageBase64,
      }),
    mediaFailed: (objectUri, slot, gone) =>
      call('saker_federation_media_failed', {
        p_object: objectUri,
        p_slot: slot,
        p_gone: gone,
      }),
    rediscoveryFinish: (peer) =>
      call('saker_federation_rediscovery_finish', { p_peer: peer }),
  };
}
