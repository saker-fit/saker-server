import type { KeyObject } from 'node:crypto';
import type { FederationActorSource } from './federation-discovery.js';
import type { VerifiedFederationSignature } from './federation-http-signatures.js';
import type { ParsedFederationActivity } from './federation-activities.js';
import type { AuthenticatedPrincipal } from './protocol.js';

export interface FederationConsentInput {
  readonly requestId: string;
  readonly expectedEpoch: number;
  readonly enabled: boolean;
  readonly cardRevision: number;
}
export const federationRelationshipCommandKinds = [
  'enable',
  'disable',
  'Follow',
  'Accept',
  'Reject',
  'Undo',
] as const;
export const federationContentCommandKinds = [
  'publish',
  'withdraw',
  'interact',
  'block',
  'rotate_key',
  'erase',
  'mark_notifications',
] as const;
export type FederationCommandKind =
  | (typeof federationRelationshipCommandKinds)[number]
  | (typeof federationContentCommandKinds)[number];
/** A retired peer key admitted for 24h after `retiredAt` (seconds). */
export interface FederationRetiredPeerKey {
  readonly keyId: string;
  readonly publicKey: KeyObject;
  readonly keySha256: string;
  readonly keyEpoch: number;
  readonly retiredAt: number;
}
export interface FederationPeerKey {
  readonly actorId: string;
  readonly keyId: string;
  readonly keyOwner: string;
  readonly publicKey: KeyObject;
  readonly keySha256: string;
  readonly keyEpoch: number;
  /** Optional pinned history from `peer_key_history`; never fetched by URL. */
  readonly previousKeys?: readonly FederationRetiredPeerKey[];
}
/** Verified transport signature plus the exact parsed command over the same
 * bytes. Relationship deliveries keep their original structural shape. */
export interface FederationVerifiedDelivery {
  readonly signature: VerifiedFederationSignature;
  readonly command: Readonly<{
    activity: Readonly<{ id: string; type: string; actor: string }>;
    sha256: string;
    recipientActor: string | null;
  }>;
  readonly keySha256: string;
  readonly parsed?: ParsedFederationActivity;
}
export interface FederationReceiveInput {
  readonly delivery: FederationVerifiedDelivery;
  /** Exact verified original bytes. Persist the nonce, digest, epoch, current
   * consent/block policy and recipient effect in the SAME database transaction. */
  readonly rawBody: Buffer;
  readonly keyEpoch: number;
}
export type FederationDiscoveryLookup =
  Readonly<{ actorUuid: string }> | Readonly<{ handle: string }>;
export interface FederationPublishInput {
  readonly requestId: string;
  readonly postId: string;
  /** Exact server-built activity bytes; frozen once stored. */
  readonly rawBody: Buffer;
}
export interface FederationBlockInput {
  readonly requestId: string;
  readonly actor: string;
  readonly blocked: boolean;
}
export interface FederationRotateKeyInput {
  readonly requestId: string;
  readonly keyId: string;
  readonly keySha256: string;
  readonly publicKeyPem: string;
}
export interface FederationDefederateInput {
  readonly requestId: string;
  readonly origin: string;
  readonly enabled: boolean;
}
export interface FederationTrustIssuerInput {
  readonly requestId: string;
  readonly issuerUri: string;
  readonly keyId: string;
  readonly publicKeyPem: string;
  readonly enabled: boolean;
}
export interface FederationRefreshPeerInput {
  readonly actor: string;
  readonly keyId: string;
  readonly keySha256: string;
  readonly publicKeyPem: string;
  readonly keyEpoch: number;
  readonly inboxUri: string;
  readonly discoverySha256: string;
}
export type FederationCollectionKind = 'outbox' | 'followers' | 'following';
export interface FederationTrustedIssuer {
  readonly issuerUri: string;
  readonly keyId: string;
  readonly publicKey: KeyObject;
  readonly keySha256: string;
  readonly enabled: boolean;
}

/** Narrow synthetic federation boundary. No private profile hydration or
 * network/key discovery belongs in these methods. RPC implementations must use
 * the supplied live owner/session and recheck ownership and consent atomically.
 * Returned unknown receipts are validated before any client serialization.
 * Optional methods fail closed (503) at the route when a composition omits them. */
export interface FederationStore {
  /** Positive-only lookup. Unresolved never means safe to discard an intent. */
  resolveCommand?(
    principal: AuthenticatedPrincipal,
    kind: FederationCommandKind,
    requestId: string,
    rawBody: Buffer,
  ): Promise<unknown>;
  /** Applied returns the receipt. Otherwise fences the request so it can never
   * apply. Both outcomes are final, unlike `resolveCommand`'s unresolved. */
  cancelCommand?(
    principal: AuthenticatedPrincipal,
    kind: FederationCommandKind,
    requestId: string,
    rawBody: Buffer,
  ): Promise<unknown>;
  peerCards?(
    principal: AuthenticatedPrincipal,
    limit: number,
    before: string | null,
  ): Promise<unknown>;
  relationships?(
    principal: AuthenticatedPrincipal,
    direction: 'incoming' | 'outgoing',
    limit: number,
    before: string | null,
  ): Promise<unknown>;
  currentConsent(principal: AuthenticatedPrincipal): Promise<unknown>;
  /** Optional for pre-dispatch compositions. Absence fails closed at the route. */
  revocationStatus?(
    principal: AuthenticatedPrincipal,
    requestId: string,
  ): Promise<unknown>;
  disable?(
    principal: AuthenticatedPrincipal,
    requestId: string,
    expectedEpoch: number,
  ): Promise<unknown>;
  consent(
    principal: AuthenticatedPrincipal,
    input: FederationConsentInput,
  ): Promise<unknown>;
  send(principal: AuthenticatedPrincipal, rawBody: Buffer): Promise<unknown>;
  /** Existing independently pinned/admitted peer only; never fetch by body URL. */
  peer(actorId: string): Promise<FederationPeerKey | undefined>;
  receive(
    recipientUuid: string,
    input: FederationReceiveInput,
  ): Promise<unknown>;
  /** Undefined for disabled, withdrawn or absent actors; source already has
   * current separate card consent. UUIDs and keys come from trusted store state. */
  discovery(
    lookup: FederationDiscoveryLookup,
  ): Promise<FederationActorSource | undefined>;

  // §2.2 owner RPCs.
  publish?(
    principal: AuthenticatedPrincipal,
    input: FederationPublishInput,
  ): Promise<unknown>;
  withdraw?(
    principal: AuthenticatedPrincipal,
    input: FederationPublishInput,
  ): Promise<unknown>;
  interact?(
    principal: AuthenticatedPrincipal,
    requestId: string,
    rawBody: Buffer,
  ): Promise<unknown>;
  block?(
    principal: AuthenticatedPrincipal,
    input: FederationBlockInput,
  ): Promise<unknown>;
  rotateKey?(
    principal: AuthenticatedPrincipal,
    input: FederationRotateKeyInput,
  ): Promise<unknown>;
  erase?(
    principal: AuthenticatedPrincipal,
    requestId: string,
  ): Promise<unknown>;
  /** Delivery state of an erasure's tombstones. The owner must not delete the
   * account (and with it the signing authority) before this is `complete`. */
  eraseStatus?(
    principal: AuthenticatedPrincipal,
    requestId: string,
  ): Promise<unknown>;
  feed?(
    principal: AuthenticatedPrincipal,
    limit: number,
    before: string | null,
  ): Promise<unknown>;
  object?(
    principal: AuthenticatedPrincipal,
    objectUri: string,
  ): Promise<unknown>;
  notifications?(
    principal: AuthenticatedPrincipal,
    limit: number,
    before: string | null,
  ): Promise<unknown>;
  markNotifications?(
    principal: AuthenticatedPrincipal,
    requestId: string,
    before: string | null,
  ): Promise<unknown>;
  publicationStatus?(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown>;
  /** The owner's exact committed review for this post; never client input. */
  publicationSource?(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown>;
  blocks?(principal: AuthenticatedPrincipal): Promise<unknown>;
  /** Unauthenticated public read; consent and Public-only rules are in SQL. */
  collection?(
    actorUuid: string,
    kind: FederationCollectionKind,
    limit: number,
    before: string | null,
  ): Promise<unknown>;
  /** Latest stored Public Create/Update bytes of a consented post, or null. */
  publicObject?(postId: string): Promise<unknown>;

  // §2.2 operator RPCs (operator grant `federation_moderate` checked in SQL).
  defederate?(
    principal: AuthenticatedPrincipal,
    input: FederationDefederateInput,
  ): Promise<unknown>;
  trustIssuer?(
    principal: AuthenticatedPrincipal,
    input: FederationTrustIssuerInput,
  ): Promise<unknown>;
  remoteReports?(
    principal: AuthenticatedPrincipal,
    limit: number,
    before: string | null,
  ): Promise<unknown>;

  /** One image of a current federated publication, for the verified reader. */
  mediaSource?(
    postId: string,
    slot: number,
    readerActor: string | null,
  ): Promise<unknown>;
  /** The cached image of a remote object this owner may read. */
  remoteMedia?(
    principal: AuthenticatedPrincipal,
    objectUri: string,
    slot: number,
  ): Promise<unknown>;

  // Service RPCs (executor only).
  /** Asks the delivery process to re-read a known peer's document. */
  requestRediscovery?(actorId: string): Promise<unknown>;
  /** Queues one remote handle for the delivery process to resolve. */
  requestDiscovery?(
    principal: AuthenticatedPrincipal,
    requestId: string,
    origin: string,
    handle: string,
  ): Promise<unknown>;
  discoveryStatus?(
    principal: AuthenticatedPrincipal,
    requestId: string,
  ): Promise<unknown>;
  refreshPeer?(input: FederationRefreshPeerInput): Promise<unknown>;
  /** Pinned issuer key; undefined when unknown. */
  issuer?(keyId: string): Promise<FederationTrustedIssuer | undefined>;
  markIssuerVerified?(
    objectUri: string,
    keyId: string,
    verified: boolean,
  ): Promise<unknown>;
}
