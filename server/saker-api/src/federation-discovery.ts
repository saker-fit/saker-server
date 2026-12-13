import { createHash, createPublicKey, type KeyObject } from 'node:crypto';
import { ValidatedActorCardReview } from './actor-card-review.js';
import type { FederationSyntheticOrigins } from './federation-http-signatures.js';
import {
  createFederationPublicFetch,
  type FederationPublicFetch,
  type FederationPublicFetchOptions,
} from './federation-public-fetch.js';
import { rejectDuplicateKeys } from './publication-review.js';

/** Pure bounded Saker discovery profile. ActivityPub 4.1 and RFC 7033 4.4:
 * https://www.w3.org/TR/activitypub/#actor-objects
 * https://www.rfc-editor.org/rfc/rfc7033.html#section-4.4
 * Public-key/instance extensions are this profile's contract, not WebFinger
 * authentication. No network, JSON-LD expansion, consent grant, registration,
 * key rotation or production activation happens here. Callers separately admit
 * current consent/opt-in, provenance, key revocation and safe-fetch transport.
 */
export const maximumFederationDiscoveryBytes = 16_384;
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const actorContext = Object.freeze([
  'https://www.w3.org/ns/activitystreams',
  'https://w3id.org/security/v1',
  Object.freeze({ saker: 'https://saker.fit/ns/federation/v1#' }),
] as const);
const actorFields = [
  '@context',
  'id',
  'type',
  'preferredUsername',
  'name',
  'summary',
  'inbox',
  'outbox',
  'publicKey',
  'saker:instanceId',
  'icon',
];
/** Rotation-aware documents add both fields; epoch-1 legacy documents omit both. */
const rotationFields = ['saker:keyEpoch', 'saker:previousKeys'];
/** Retired keys stay verifiable for this window after `retiredAt`. */
export const federationRetiredKeyGraceSeconds = 24 * 60 * 60;
const maximumPreviousKeys = 3;

export class FederationDiscoveryError extends Error {
  constructor() {
    super('Invalid federation discovery document');
    this.name = 'FederationDiscoveryError';
  }
}
function invalid(): never {
  throw new FederationDiscoveryError();
}
export interface FederationDiscoveryPolicy {
  /** Test-only exact owned origins. If present, exactly two distinct loopback
   * HTTP origins with ports 57000..59999; never a production toggle. */
  readonly localPeerOrigins?: readonly [string, string];
}
export interface PublishedFederationAvatar {
  readonly revision: number;
  readonly assetId: string;
  readonly sha256: string;
}
export interface FederationActorSource {
  readonly canonicalOrigin: string;
  /** Immutable store-allocated actor UUID, never the private account UUID. */
  readonly actorUuid: string;
  readonly instanceId: string;
  /** The exact separately consented card; must not be hydrated from a profile. */
  readonly review: ValidatedActorCardReview;
  readonly publicKey: KeyObject;
  /** Separate already-published avatar matching the review; no private URL. */
  readonly publishedAvatar?: PublishedFederationAvatar;
  /** Current key id after rotation; defaults to `<actor>#main-key`. */
  readonly keyId?: string;
  /** Current key epoch; defaults to 1. */
  readonly keyEpoch?: number;
  /** Up to three retired keys, newest first, from trusted key history. */
  readonly previousKeys?: readonly FederationPreviousKeySource[];
}
export interface FederationPreviousKeySource {
  readonly keyId: string;
  readonly publicKey: KeyObject;
  readonly keyEpoch: number;
  /** Canonical RFC 3339 UTC instant. */
  readonly retiredAt: string;
}
export interface FederationPreviousKeyDocument {
  readonly id: string;
  readonly owner: string;
  readonly publicKeyPem: string;
  readonly keyEpoch: number;
  readonly retiredAt: string;
}
export interface ParsedFederationPreviousKey {
  readonly keyId: string;
  readonly publicKey: KeyObject;
  readonly keySha256: string;
  readonly keyEpoch: number;
  /** Unix seconds. */
  readonly retiredAt: number;
}
export interface FederationActorDocument {
  readonly '@context': typeof actorContext;
  readonly id: string;
  readonly type: 'Person';
  readonly preferredUsername: string;
  readonly name: string;
  /** Plain authored text. Renderers must escape it, never interpret it as HTML. */
  readonly summary: string;
  readonly inbox: string;
  readonly outbox: string;
  readonly publicKey: Readonly<{
    id: string;
    owner: string;
    publicKeyPem: string;
  }>;
  readonly 'saker:instanceId': string;
  readonly icon: Readonly<{
    type: 'Image';
    mediaType: 'image/png';
    url: string;
  }> | null;
  readonly 'saker:keyEpoch': number;
  readonly 'saker:previousKeys': readonly FederationPreviousKeyDocument[];
}
export interface FederationActorExpectation {
  readonly actorId: string;
  readonly canonicalOrigin: string;
  readonly instanceId: string;
  readonly handle: string;
  readonly inbox: string;
}
export interface ParsedFederationActor {
  readonly document: FederationActorDocument;
  readonly actorId: string;
  readonly keyId: string;
  readonly keyOwner: string;
  readonly publicKey: KeyObject;
  /** SHA-256 over canonical Ed25519 SPKI DER, lowercase hex; not PEM text. */
  readonly keySha256: string;
  readonly keyEpoch: number;
  readonly previousKeys: readonly ParsedFederationPreviousKey[];
  readonly instanceId: string;
  readonly inbox: string;
  readonly outbox: string;
  readonly handle: string;
}
export interface FederationWebFingerDocument {
  readonly subject: string;
  readonly links: readonly [
    Readonly<{ rel: 'self'; type: 'application/activity+json'; href: string }>,
  ];
}

function record(
  value: unknown,
  fields: readonly string[],
): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    invalid();
  const object = value as Record<string, unknown>;
  if (
    Object.keys(object).length !== fields.length ||
    fields.some((key) => !Object.hasOwn(object, key))
  )
    invalid();
  return object;
}
function url(value: unknown): URL {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !/^[\x21-\x7e]+$/.test(value)
  )
    invalid();
  let result: URL;
  try {
    result = new URL(value);
  } catch {
    return invalid();
  }
  if (
    result.href !== value ||
    result.username ||
    result.password ||
    result.hash ||
    result.search ||
    result.hostname.endsWith('.')
  )
    invalid();
  return result;
}
function peerOrigins(policy: FederationDiscoveryPolicy): readonly string[] {
  if (policy.localPeerOrigins === undefined) return [];
  const origins = Array.from(policy.localPeerOrigins);
  if (origins.length !== 2 || new Set(origins).size !== 2) invalid();
  for (const origin of origins) {
    const parsed = url(`${origin}/`);
    if (
      parsed.origin !== origin ||
      parsed.protocol !== 'http:' ||
      parsed.hostname !== '127.0.0.1' ||
      !parsed.port ||
      Number(parsed.port) < 57000 ||
      Number(parsed.port) > 59999
    )
      invalid();
  }
  return origins;
}
function origin(value: string, peers: readonly string[]): string {
  const parsed = url(`${value}/`);
  if (
    parsed.origin !== value ||
    (parsed.protocol !== 'https:' && !peers.includes(value)) ||
    (parsed.protocol === 'https:' && parsed.port !== '')
  )
    invalid();
  return value;
}
function identity(
  actorId: string,
  canonicalOrigin: string,
  peers: readonly string[],
): string {
  origin(canonicalOrigin, peers);
  const prefix = `${canonicalOrigin}/federation/actors/`;
  if (!actorId.startsWith(prefix) || !uuid.test(actorId.slice(prefix.length)))
    invalid();
  return actorId;
}
function expectation(
  expected: FederationActorExpectation,
  peers: readonly string[],
): void {
  identity(expected.actorId, expected.canonicalOrigin, peers);
  if (
    !uuid.test(expected.instanceId) ||
    !/^[a-z0-9][a-z0-9_]{1,29}$/.test(expected.handle) ||
    expected.inbox !== `${expected.actorId}/inbox`
  )
    invalid();
}
function canonicalPublicKey(key: KeyObject): {
  pem: string;
  fingerprint: string;
} {
  if (key.type !== 'public' || key.asymmetricKeyType !== 'ed25519') invalid();
  return {
    pem: key.export({ type: 'spki', format: 'pem' }).toString(),
    fingerprint: createHash('sha256')
      .update(key.export({ type: 'spki', format: 'der' }))
      .digest('hex'),
  };
}
function parsedKey(pem: unknown): KeyObject {
  if (
    typeof pem !== 'string' ||
    pem.length > 256 ||
    !pem.startsWith('-----BEGIN PUBLIC KEY-----\n')
  )
    invalid();
  let key: KeyObject;
  try {
    key = createPublicKey({ key: pem, type: 'spki', format: 'pem' });
  } catch {
    return invalid();
  }
  if (canonicalPublicKey(key).pem !== pem) invalid();
  return key;
}
function actorKeyId(actorId: string, value: unknown): string {
  if (
    typeof value !== 'string' ||
    (value !== `${actorId}#main-key` &&
      !(
        value.startsWith(`${actorId}#key-`) &&
        /^[1-9][0-9]{0,5}$/.test(value.slice(`${actorId}#key-`.length))
      ))
  )
    invalid();
  return value;
}
function epoch(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > 1_000_000
  )
    invalid();
  return value;
}
function utcSeconds(value: unknown): number {
  if (
    typeof value !== 'string' ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/.test(value)
  )
    invalid();
  const parsed = Date.parse(value);
  if (
    !Number.isFinite(parsed) ||
    new Date(parsed).toISOString().replace('.000Z', 'Z') !== value
  )
    invalid();
  return parsed / 1000;
}
/** Shared closed rotation profile for generation and parsing: distinct key
 * material, strictly decreasing epochs below the current epoch. The id stays
 * `<actor>#main-key` across rotations by default; epochs distinguish keys. */
function rotation(
  actorId: string,
  currentKeyId: string,
  currentEpoch: number,
  currentFingerprint: string,
  values: unknown,
): ParsedFederationPreviousKey[] {
  if (!Array.isArray(values) || values.length > maximumPreviousKeys) invalid();
  const seenIds = new Set([currentKeyId]);
  const seenKeys = new Set([currentFingerprint]);
  let previousEpoch = currentEpoch;
  return values.map((value: unknown) => {
    const row = record(value, [
      'id',
      'owner',
      'publicKeyPem',
      'keyEpoch',
      'retiredAt',
    ]);
    const keyId = actorKeyId(actorId, row.id);
    const keyEpoch = epoch(row.keyEpoch);
    // `#main-key` may persist across epochs (the epoch distinguishes keys);
    // explicit `#key-<n>` ids must stay unique.
    if (
      row.owner !== actorId ||
      (keyId !== `${actorId}#main-key` && seenIds.has(keyId)) ||
      keyEpoch >= previousEpoch
    )
      invalid();
    previousEpoch = keyEpoch;
    seenIds.add(keyId);
    const publicKey = parsedKey(row.publicKeyPem);
    const fingerprint = canonicalPublicKey(publicKey).fingerprint;
    if (seenKeys.has(fingerprint)) invalid();
    seenKeys.add(fingerprint);
    return Object.freeze({
      keyId,
      publicKey,
      keySha256: fingerprint,
      keyEpoch,
      retiredAt: utcSeconds(row.retiredAt),
    });
  });
}
function parsedJson(bytes: Uint8Array): unknown {
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.byteLength === 0 ||
    bytes.byteLength > maximumFederationDiscoveryBytes ||
    (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191)
  )
    invalid();
  try {
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    rejectDuplicateKeys(raw);
    return JSON.parse(raw) as unknown;
  } catch {
    return invalid();
  }
}
function avatar(
  value: unknown,
  actorId: string,
): FederationActorDocument['icon'] {
  if (value === null) return null;
  const icon = record(value, ['type', 'mediaType', 'url']);
  const prefix = `${actorId}/card/`;
  if (
    icon.type !== 'Image' ||
    icon.mediaType !== 'image/png' ||
    typeof icon.url !== 'string' ||
    !icon.url.startsWith(prefix)
  )
    invalid();
  const match = /^([1-9][0-9]{0,5}|1000000)\/avatar\/([^/]+)$/.exec(
    icon.url.slice(prefix.length),
  );
  if (
    !match?.[2] ||
    !uuid.test(match[2]) ||
    match[2] === actorId.slice(actorId.lastIndexOf('/') + 1)
  )
    invalid();
  return Object.freeze({
    type: 'Image',
    mediaType: 'image/png',
    url: icon.url,
  });
}

/** Only explicit chosen fields are copied. This function cannot grant consent. */
export function createFederationActorDocument(
  source: FederationActorSource,
  policy: FederationDiscoveryPolicy = {},
): FederationActorDocument {
  const allowed = [
    'canonicalOrigin',
    'actorUuid',
    'instanceId',
    'review',
    'publicKey',
  ];
  record(source, [
    ...allowed,
    ...['publishedAvatar', 'keyId', 'keyEpoch', 'previousKeys'].filter(
      (key) =>
        (source as unknown as Record<string, unknown>)[key] !== undefined,
    ),
  ]);
  const peers = peerOrigins(policy);
  if (
    !uuid.test(source.actorUuid) ||
    !uuid.test(source.instanceId) ||
    !(source.review instanceof ValidatedActorCardReview)
  )
    invalid();
  const actorId = identity(
    `${source.canonicalOrigin}/federation/actors/${source.actorUuid}`,
    source.canonicalOrigin,
    peers,
  );
  const key = canonicalPublicKey(source.publicKey);
  const keyId = actorKeyId(actorId, source.keyId ?? `${actorId}#main-key`);
  const keyEpoch = epoch(source.keyEpoch ?? 1);
  const previousKeys = Object.freeze(
    (source.previousKeys ?? []).map((item) => {
      record(item, ['keyId', 'publicKey', 'keyEpoch', 'retiredAt']);
      return Object.freeze({
        id: item.keyId,
        owner: actorId,
        publicKeyPem: canonicalPublicKey(item.publicKey).pem,
        keyEpoch: item.keyEpoch,
        retiredAt: item.retiredAt,
      });
    }),
  );
  rotation(actorId, keyId, keyEpoch, key.fingerprint, previousKeys);
  const card = source.review.value;
  let icon: FederationActorDocument['icon'] = null;
  if (card.avatar !== null) {
    const published = source.publishedAvatar;
    if (published === undefined) invalid();
    record(published, ['revision', 'assetId', 'sha256']);
    if (
      published.sha256 !== card.avatar.sha256 ||
      !Number.isSafeInteger(published.revision)
    )
      invalid();
    icon = avatar(
      {
        type: 'Image',
        mediaType: 'image/png',
        url: `${actorId}/card/${String(published.revision)}/avatar/${published.assetId}`,
      },
      actorId,
    );
  } else if (source.publishedAvatar !== undefined) invalid();
  const document: FederationActorDocument = Object.freeze({
    '@context': actorContext,
    id: actorId,
    type: 'Person',
    preferredUsername: card.handle,
    name: card.display_name,
    summary: card.biography,
    inbox: `${actorId}/inbox`,
    outbox: `${actorId}/outbox`,
    publicKey: Object.freeze({
      id: keyId,
      owner: actorId,
      publicKeyPem: key.pem,
    }),
    'saker:instanceId': source.instanceId,
    icon,
    'saker:keyEpoch': keyEpoch,
    'saker:previousKeys': previousKeys,
  });
  // Keep generation and parsing on one closed profile, including reviewed text.
  parseFederationActorDocument(
    Buffer.from(JSON.stringify(document)),
    {
      actorId,
      canonicalOrigin: source.canonicalOrigin,
      instanceId: source.instanceId,
      handle: card.handle,
      inbox: document.inbox,
    },
    policy,
  );
  return document;
}

export function parseFederationActorDocument(
  bytes: Uint8Array,
  expected: FederationActorExpectation,
  policy: FederationDiscoveryPolicy = {},
): ParsedFederationActor {
  expectation(expected, peerOrigins(policy));
  const raw = parsedJson(bytes);
  const rotated =
    raw !== null &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    Object.hasOwn(raw, 'saker:keyEpoch');
  const value = record(
    raw,
    rotated ? [...actorFields, ...rotationFields] : actorFields,
  );
  if (
    JSON.stringify(value['@context']) !== JSON.stringify(actorContext) ||
    value.id !== expected.actorId ||
    value.type !== 'Person' ||
    value.preferredUsername !== expected.handle ||
    value['saker:instanceId'] !== expected.instanceId ||
    value.inbox !== expected.inbox ||
    value.outbox !== `${expected.actorId}/outbox`
  )
    invalid();
  // Reuse the existing reviewed-text limits, Unicode/control and handle rules.
  try {
    ValidatedActorCardReview.parse(
      Buffer.from(
        JSON.stringify({
          actor_card_version: 1,
          handle: value.preferredUsername,
          display_name: value.name,
          biography: value.summary,
          avatar: null,
        }),
      ),
    );
  } catch {
    return invalid();
  }
  const key = record(value.publicKey, ['id', 'owner', 'publicKeyPem']);
  const keyId = actorKeyId(expected.actorId, key.id);
  const keyEpoch = rotated ? epoch(value['saker:keyEpoch']) : 1;
  if (
    key.owner !== expected.actorId ||
    (!rotated && keyId !== `${expected.actorId}#main-key`)
  )
    invalid();
  const publicKey = parsedKey(key.publicKeyPem);
  const fingerprint = canonicalPublicKey(publicKey).fingerprint;
  const previousKeys = Object.freeze(
    rotation(
      expected.actorId,
      keyId,
      keyEpoch,
      fingerprint,
      rotated ? value['saker:previousKeys'] : [],
    ),
  );
  const icon = avatar(value.icon, expected.actorId);
  const document: FederationActorDocument = Object.freeze({
    '@context': actorContext,
    id: expected.actorId,
    type: 'Person',
    preferredUsername: expected.handle,
    name: value.name as string,
    summary: value.summary as string,
    inbox: expected.inbox,
    outbox: `${expected.actorId}/outbox`,
    publicKey: Object.freeze({
      id: keyId,
      owner: expected.actorId,
      publicKeyPem: canonicalPublicKey(publicKey).pem,
    }),
    'saker:instanceId': expected.instanceId,
    icon,
    'saker:keyEpoch': keyEpoch,
    'saker:previousKeys': Object.freeze(
      previousKeys.map((item) =>
        Object.freeze({
          id: item.keyId,
          owner: expected.actorId,
          publicKeyPem: canonicalPublicKey(item.publicKey).pem,
          keyEpoch: item.keyEpoch,
          retiredAt: new Date(item.retiredAt * 1000)
            .toISOString()
            .replace('.000Z', 'Z'),
        }),
      ),
    ),
  });
  return Object.freeze({
    document,
    actorId: expected.actorId,
    keyId: document.publicKey.id,
    keyOwner: document.publicKey.owner,
    publicKey,
    keySha256: fingerprint,
    keyEpoch,
    previousKeys,
    instanceId: expected.instanceId,
    inbox: expected.inbox,
    outbox: document.outbox,
    handle: expected.handle,
  });
}

export function createFederationWebFingerDocument(
  expected: FederationActorExpectation,
  policy: FederationDiscoveryPolicy = {},
): FederationWebFingerDocument {
  expectation(expected, peerOrigins(policy));
  const authority = new URL(expected.canonicalOrigin).host;
  return Object.freeze({
    subject: `acct:${expected.handle}@${authority}`,
    links: Object.freeze([
      Object.freeze({
        rel: 'self',
        type: 'application/activity+json',
        href: expected.actorId,
      }),
    ] as const),
  });
}

/** WebFinger resolution alone never admits a key or authenticates the actor. */
export function parseFederationWebFingerDocument(
  bytes: Uint8Array,
  expected: FederationActorExpectation,
  policy: FederationDiscoveryPolicy = {},
): FederationWebFingerDocument {
  const canonical = createFederationWebFingerDocument(expected, policy);
  const value = record(parsedJson(bytes), ['subject', 'links']);
  if (
    value.subject !== canonical.subject ||
    !Array.isArray(value.links) ||
    value.links.length !== 1
  )
    invalid();
  const link = record(value.links[0], ['rel', 'type', 'href']);
  if (
    link.rel !== 'self' ||
    link.type !== 'application/activity+json' ||
    link.href !== expected.actorId
  )
    invalid();
  return canonical;
}

// -----------------------------------------------------------------------------
// Safe-fetch transport. The pure parsers above stay network-free; these
// helpers bind them to the SSRF-safe public fetch. The policy's loopback
// allowance is the owned fixture pair only.

function fetchPolicy(
  policy: FederationDiscoveryPolicy,
): FederationSyntheticOrigins | undefined {
  const origins = peerOrigins(policy);
  return origins.length === 0 ? undefined : { origins };
}

export interface FetchedFederationActor {
  readonly actor: ParsedFederationActor;
  /** SHA-256 of the exact bytes served at the actor id (peer card pinning). */
  readonly discoverySha256: string;
  readonly bytes: Buffer;
}

/** GET the actor document at its own id over the safe transport and parse it
 * against the expectation. A redirect away from the actor id is refused: the
 * document must be served where the identity says it lives. */
export async function fetchFederationActorDocument(
  fetcher: FederationPublicFetch,
  expected: FederationActorExpectation,
  policy: FederationDiscoveryPolicy = {},
): Promise<FetchedFederationActor> {
  expectation(expected, peerOrigins(policy));
  const result = await fetcher.get(expected.actorId, [
    'application/activity+json',
    'application/ld+json',
  ]);
  if (
    result.url !== expected.actorId ||
    result.body.byteLength > maximumFederationDiscoveryBytes
  )
    invalid();
  return Object.freeze({
    actor: parseFederationActorDocument(result.body, expected, policy),
    discoverySha256: result.sha256,
    bytes: result.body,
  });
}

/** Resolve `acct:handle@host` at the expected origin's WebFinger endpoint over
 * the safe transport. Resolution never admits a key: the caller still fetches
 * and verifies the actor document. */
export async function fetchFederationWebFingerDocument(
  fetcher: FederationPublicFetch,
  expected: FederationActorExpectation,
  policy: FederationDiscoveryPolicy = {},
): Promise<FederationWebFingerDocument> {
  const canonical = createFederationWebFingerDocument(expected, policy);
  const target = new URL('/.well-known/webfinger', expected.canonicalOrigin);
  target.search = new URLSearchParams({
    resource: canonical.subject,
  }).toString();
  const result = await fetcher.get(target.href, [
    'application/jrd+json',
    'application/json',
  ]);
  if (result.url !== target.href) invalid();
  return parseFederationWebFingerDocument(result.body, expected, policy);
}

/** First contact, when neither the actor id nor its instance is known. The name
 * only says where to look: the document served at that identity is what binds the
 * key, and its instance is pinned from here on. Any later change is a refusal. */
export async function discoverFederationActor(
  fetcher: FederationPublicFetch,
  target: Readonly<{ origin: string; handle: string }>,
  policy: FederationDiscoveryPolicy = {},
): Promise<FetchedFederationActor> {
  const peers = peerOrigins(policy);
  origin(target.origin, peers);
  if (!/^[a-z0-9][a-z0-9_]{1,29}$/.test(target.handle)) invalid();
  const finger = new URL('/.well-known/webfinger', target.origin);
  finger.search = new URLSearchParams({
    resource: `acct:${target.handle}@${new URL(target.origin).host}`,
  }).toString();
  const named = await fetcher.get(finger.href, [
    'application/jrd+json',
    'application/json',
  ]);
  if (named.url !== finger.href) invalid();
  const value = record(parsedJson(named.body), ['subject', 'links']);
  if (!Array.isArray(value.links) || value.links.length !== 1) invalid();
  const link = record(value.links[0], ['rel', 'type', 'href']);
  if (
    typeof link.href !== 'string' ||
    link.rel !== 'self' ||
    link.type !== 'application/activity+json'
  )
    invalid();
  const actorId = identity(link.href, target.origin, peers);
  const result = await fetcher.get(actorId, [
    'application/activity+json',
    'application/ld+json',
  ]);
  if (
    result.url !== actorId ||
    result.body.byteLength > maximumFederationDiscoveryBytes
  )
    invalid();
  const raw = parsedJson(result.body);
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) invalid();
  const instanceId = (raw as Record<string, unknown>)['saker:instanceId'];
  if (typeof instanceId !== 'string') invalid();
  return Object.freeze({
    actor: parseFederationActorDocument(
      result.body,
      {
        actorId,
        canonicalOrigin: target.origin,
        instanceId,
        handle: target.handle,
        inbox: `${actorId}/inbox`,
      },
      policy,
    ),
    discoverySha256: result.sha256,
    bytes: result.body,
  });
}

/** Convenience for callers holding a discovery policy. */
export function createFederationDiscoveryFetch(
  policy: FederationDiscoveryPolicy = {},
  options: Omit<FederationPublicFetchOptions, 'syntheticOrigins'> = {},
): FederationPublicFetch {
  const synthetic = fetchPolicy(policy);
  return createFederationPublicFetch({
    ...options,
    ...(synthetic === undefined ? {} : { syntheticOrigins: synthetic }),
  });
}
