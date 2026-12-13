import {
  createHash,
  createPrivateKey,
  createPublicKey,
  hkdfSync,
  randomBytes,
  type KeyObject,
} from 'node:crypto';
import { signFederationRequest } from './federation-http-signatures.js';
import { ValidatedPublicationImage } from './publication-media.js';
import {
  discoverFederationActor,
  fetchFederationActorDocument,
  FederationDiscoveryError,
  type FederationDiscoveryPolicy,
  type FetchedFederationActor,
} from './federation-discovery.js';
import {
  FederationPublicFetchError,
  type FederationPublicFetch,
} from './federation-public-fetch.js';

/** The operator's one secret for actor signing keys. It never leaves this process
 * and is not in any database, so a stolen database backup cannot sign as anyone,
 * and it must be kept with the backups for a restored server to keep its identity. */
const seedBytes = 32;
const ed25519Pkcs8Prefix = Buffer.from(
  '302e020100300506032b657004220420',
  'hex',
);
export function deriveFederationActorKey(
  seed: Uint8Array,
  actorId: string,
  keyEpoch: number,
): KeyObject {
  if (seed.byteLength !== seedBytes)
    throw new Error('federation_key_seed_rejected');
  const derived = Buffer.from(
    hkdfSync(
      'sha256',
      seed,
      Buffer.from('saker-federation-actor-key-v1'),
      Buffer.from(`${actorId}:${String(keyEpoch)}`),
      32,
    ),
  );
  return createPrivateKey({
    key: Buffer.concat([ed25519Pkcs8Prefix, derived]),
    format: 'der',
    type: 'pkcs8',
  });
}
export function federationPublicKeyFacts(privateKey: KeyObject): {
  readonly publicKeyPem: string;
  readonly keySha256: string;
} {
  const publicKey = createPublicKey(privateKey);
  return Object.freeze({
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    keySha256: createHash('sha256')
      .update(publicKey.export({ type: 'spki', format: 'der' }))
      .digest('hex'),
  });
}

export interface FederationVerifiedPeer {
  readonly actor_uri: string;
  readonly origin: string;
  readonly instance_id: string;
  readonly key_id: string;
  readonly key_sha256: string;
  readonly public_key_pem: string;
  readonly key_epoch: number;
  readonly inbox: string;
  readonly discovery_sha256: string;
  readonly handle: string;
  readonly display_name: string;
  readonly biography: string;
}
export interface FederationRuntimeStore {
  bind(canonicalOrigin: string, instanceId: string): Promise<unknown>;
  keysNeeded(limit: number): Promise<readonly string[]>;
  provisionKey(
    actorId: string,
    keyId: string,
    keySha256: string,
    publicKeyPem: string,
  ): Promise<unknown>;
  operatorKeys(
    after: string | null,
    limit: number,
  ): Promise<
    readonly {
      readonly actorId: string;
      readonly keySha256: string;
      readonly keyEpoch: number;
    }[]
  >;
  operatorRotateKey(
    actorId: string,
    expectedEpoch: number,
    keySha256: string,
    publicKeyPem: string,
  ): Promise<unknown>;
  discoveryClaim(limit: number): Promise<
    readonly {
      readonly discoveryId: string;
      readonly origin: string;
      readonly handle: string;
    }[]
  >;
  discoveryFinish(
    discoveryId: string,
    refusal: string | null,
    peer: FederationVerifiedPeer | null,
  ): Promise<unknown>;
  rediscoveryClaim(
    limit: number,
    staleSeconds: number,
  ): Promise<
    readonly {
      readonly actorUri: string;
      readonly origin: string;
      readonly instanceId: string;
      readonly handle: string;
    }[]
  >;
  rediscoveryFinish(peer: FederationVerifiedPeer): Promise<unknown>;
  mediaClaim(limit: number): Promise<readonly FederationMediaClaim[]>;
  mediaStore(
    objectUri: string,
    slot: number,
    sha256: string,
    imageBase64: string,
  ): Promise<unknown>;
  mediaFailed(objectUri: string, slot: number, gone: boolean): Promise<unknown>;
}
export interface FederationMediaClaim {
  readonly objectUri: string;
  readonly slot: number;
  readonly url: string;
  readonly sha256: string;
  readonly byteLength: number;
  readonly audience: string;
  readonly readerActor: string | null;
  readonly readerKeyId: string | null;
  readonly readerKeyEpoch: number | null;
}
export interface FederationRuntimeOptions {
  readonly store: FederationRuntimeStore;
  readonly fetcher: FederationPublicFetch;
  readonly canonicalOrigin: string;
  /** Present only for the owned fixture pair. Absent means public HTTPS peers. */
  readonly policy?: FederationDiscoveryPolicy;
  /** Absent where keys are provisioned some other way (the owned fixture pair). */
  readonly seed?: Uint8Array;
  /** Bounded to one image. Absent means this runtime fetches no media. */
  readonly mediaFetcher?: FederationPublicFetch;
  /** The key a followers-only fetch signs with. Defaults to the seed's. */
  readonly signingKey?: (actorId: string, keyEpoch: number) => KeyObject;
  readonly staleSeconds?: number;
}

/** A refusal code only. Remote text never reaches the database or an owner. */
function refusalOf(error: unknown): string {
  if (error instanceof FederationPublicFetchError) return error.code;
  if (error instanceof FederationDiscoveryError) return 'document_invalid';
  return 'discovery_failed';
}

/** Everything the runtime does besides delivery. Each tick is bounded and owns no
 * state between calls, so a crash needs no recovery beyond the next tick: a claim
 * that was never finished returns to the queue when its lease ends. */
export class FederationRuntime {
  readonly #options: FederationRuntimeOptions;
  constructor(options: FederationRuntimeOptions) {
    this.#options = options;
  }
  #peer(
    origin: string,
    fetched: FetchedFederationActor,
  ): FederationVerifiedPeer {
    const { actor } = fetched;
    return Object.freeze({
      actor_uri: actor.actorId,
      origin,
      instance_id: actor.instanceId,
      key_id: actor.keyId,
      key_sha256: actor.keySha256,
      public_key_pem: actor.publicKey
        .export({ type: 'spki', format: 'pem' })
        .toString(),
      key_epoch: actor.keyEpoch,
      inbox: actor.inbox,
      discovery_sha256: fetched.discoverySha256,
      handle: actor.handle,
      display_name: actor.document.name,
      biography: actor.document.summary,
    });
  }
  async provisionKeys(limit = 16): Promise<number> {
    const { store, seed, canonicalOrigin } = this.#options;
    if (seed === undefined) return 0;
    const actors = await store.keysNeeded(limit);
    for (const actorId of actors) {
      const facts = federationPublicKeyFacts(
        deriveFederationActorKey(seed, actorId, 1),
      );
      await store.provisionKey(
        actorId,
        `${canonicalOrigin}/federation/actors/${actorId}#main-key`,
        facts.keySha256,
        facts.publicKeyPem,
      );
    }
    return actors.length;
  }
  /** After the operator replaces the seed: every actor whose stored key did not come
   * from this seed moves to its next epoch. Running it again finds nothing to do. */
  async rotateKeys(): Promise<{ rotated: number; unchanged: number }> {
    const { store, seed } = this.#options;
    if (seed === undefined) throw new Error('federation_key_seed_required');
    const counts = { rotated: 0, unchanged: 0 };
    let after: string | null = null;
    for (;;) {
      const page = await store.operatorKeys(after, 64);
      const last = page.at(-1);
      if (last === undefined) return counts;
      for (const { actorId, keyEpoch, keySha256 } of page) {
        const current = federationPublicKeyFacts(
          deriveFederationActorKey(seed, actorId, keyEpoch),
        );
        if (current.keySha256 === keySha256) {
          counts.unchanged += 1;
          continue;
        }
        const next = federationPublicKeyFacts(
          deriveFederationActorKey(seed, actorId, keyEpoch + 1),
        );
        await store.operatorRotateKey(
          actorId,
          keyEpoch,
          next.keySha256,
          next.publicKeyPem,
        );
        counts.rotated += 1;
      }
      after = last.actorId;
    }
  }
  /** Failures are recorded per request, so one bad peer never stops the rest. */
  async discoverQueued(limit = 8): Promise<number> {
    const { store } = this.#options;
    const claimed = await store.discoveryClaim(limit);
    for (const item of claimed) {
      let peer: FederationVerifiedPeer | null = null;
      let refusal: string | null = null;
      try {
        peer = this.#peer(
          item.origin,
          await discoverFederationActor(
            this.#options.fetcher,
            item,
            this.#options.policy,
          ),
        );
      } catch (error) {
        refusal = refusalOf(error);
      }
      await store.discoveryFinish(item.discoveryId, refusal, peer);
    }
    return claimed.length;
  }
  /** A peer that fails to answer keeps its pinned key: losing a fetch must never
   * unpin an identity, and a rejected rotation is the store's to refuse. */
  async rediscover(limit = 8): Promise<number> {
    const { store, staleSeconds = 86_400 } = this.#options;
    const claimed = await store.rediscoveryClaim(limit, staleSeconds);
    let refreshed = 0;
    for (const item of claimed) {
      try {
        // The pinned instance and handle must still match; a redirect away from
        // the actor's identity is refused by the fetch.
        const fetched = await fetchFederationActorDocument(
          this.#options.fetcher,
          {
            actorId: item.actorUri,
            canonicalOrigin: item.origin,
            instanceId: item.instanceId,
            handle: item.handle,
            inbox: `${item.actorUri}/inbox`,
          },
          this.#options.policy,
        );
        await store.rediscoveryFinish(this.#peer(item.origin, fetched));
        refreshed++;
      } catch (error) {
        if (
          !(error instanceof FederationPublicFetchError) &&
          !(error instanceof FederationDiscoveryError)
        )
          throw error;
      }
    }
    return refreshed;
  }
  /** Followers-only needs a signed request: the home decides per fetch whether this
   * reader still follows. A failure never removes a cached copy unless the home said
   * the image is gone; an expired copy stops being served either way. */
  async fetchMedia(limit = 4): Promise<number> {
    const { store, mediaFetcher, seed, signingKey, policy } = this.#options;
    if (mediaFetcher === undefined) return 0;
    const claimed = await store.mediaClaim(limit);
    let stored = 0;
    for (const item of claimed) {
      try {
        const headers: Record<string, string> = {};
        if (item.audience !== 'public') {
          if (
            item.readerActor === null ||
            item.readerKeyId === null ||
            item.readerKeyEpoch === null
          )
            throw new FederationPublicFetchError('status_refused');
          const key =
            signingKey?.(item.readerActor, item.readerKeyEpoch) ??
            (seed === undefined
              ? undefined
              : deriveFederationActorKey(
                  seed,
                  item.readerActor,
                  item.readerKeyEpoch,
                ));
          if (key === undefined)
            throw new FederationPublicFetchError('status_refused');
          const now = Math.floor(Date.now() / 1000);
          const unsigned = [
            ['content-type', 'application/octet-stream'],
          ] as const;
          const reader = `${this.#options.canonicalOrigin}/federation/actors/${item.readerActor}`;
          const fields = signFederationRequest(
            {
              method: 'GET',
              targetUri: item.url,
              authority: new URL(item.url).host,
              headers: unsigned,
              rawBody: new Uint8Array(0),
            },
            {
              keyId: item.readerKeyId,
              privateKey: key,
              created: now,
              expires: now + 300,
              nonce: randomBytes(24).toString('base64url'),
            },
            now,
            policy?.localPeerOrigins === undefined
              ? undefined
              : { origins: policy.localPeerOrigins },
          );
          Object.assign(headers, Object.fromEntries([...unsigned, ...fields]), {
            'saker-federation-actor': reader,
          });
        }
        const result = await mediaFetcher.get(item.url, ['image/png'], headers);
        // A redirect could serve anything: only the object's own URL counts.
        if (result.url !== item.url)
          throw new FederationPublicFetchError('redirect_refused');
        const image = ValidatedPublicationImage.parse(result.body);
        if (
          image.manifest.sha256 !== item.sha256 ||
          image.manifest.byte_length !== item.byteLength
        )
          throw new FederationDiscoveryError();
        await store.mediaStore(
          item.objectUri,
          item.slot,
          item.sha256,
          Buffer.from(result.body).toString('base64'),
        );
        stored++;
      } catch (error) {
        const gone =
          error instanceof FederationPublicFetchError && error.code === 'gone';
        await store.mediaFailed(item.objectUri, item.slot, gone);
      }
    }
    return stored;
  }
  async tick(): Promise<void> {
    await this.provisionKeys();
    await this.discoverQueued();
    await this.rediscover();
    await this.fetchMedia();
  }
}
