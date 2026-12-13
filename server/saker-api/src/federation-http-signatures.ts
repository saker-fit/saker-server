import {
  createHash,
  sign,
  timingSafeEqual,
  verify,
  type KeyObject,
} from 'node:crypto';

/**
 * Bounded Saker peer profile, not a general Structured Fields implementation.
 * RFC 9421 sections 2.1, 2.2.1–3, 2.3, 2.5, 3.3.6 and 4; RFC 9530 section 2.
 * https://www.rfc-editor.org/rfc/rfc9421.html
 * https://www.rfc-editor.org/rfc/rfc9530.html
 *
 * One `sig1` signature, exact ordered components below, Ed25519 and SHA-256.
 * Only canonical ASCII Structured Field strings (without escapes) are admitted.
 * Parameters may occur in any order; unknown/duplicate parameters are rejected.
 * No fetching, discovery, actor admission, JSON parsing or durable replay handling
 * occurs here. The caller must bound the stream BEFORE allocating rawBody, use
 * original undecoded bytes, and derive targetUri/authority from trusted request
 * metadata, never unchecked forwarded headers. Compressed bodies are rejected.
 */
export const FEDERATION_MAX_BODY_BYTES = 256 * 1024;
export const FEDERATION_MAX_SIGNATURE_LIFETIME_SECONDS = 300;
export const FEDERATION_MAX_CLOCK_SKEW_SECONDS = 60;
const components =
  '("@method" "@target-uri" "@authority" "content-type" "content-digest")';

export class FederationSignatureError extends Error {
  constructor() {
    super('Invalid federation HTTP signature');
    this.name = 'FederationSignatureError';
  }
}

export interface FederationHttpRequest {
  readonly method: string;
  /** Exact absolute HTTPS target URI, already reconstructed by trusted ingress. */
  readonly targetUri: string;
  /** Actual ingress authority, normalized lowercase without the default port. */
  readonly authority: string;
  /** Original field occurrences. Do not convert from a coalesced Headers map. */
  readonly headers: readonly (readonly [string, string])[];
  readonly rawBody: Uint8Array;
}

export interface FederationSigningParameters {
  readonly keyId: string;
  readonly privateKey: KeyObject;
  readonly created: number;
  readonly expires: number;
  /** Fresh unpredictable nonce supplied by the caller; at least 16 ASCII chars. */
  readonly nonce: string;
}

export interface AdmittedFederationKey {
  /** Actor from the exact activity body, or the authenticated actor on a read. */
  readonly expectedActorId: string;
  /** Actor already admitted independently by discovery/relationship policy. */
  readonly actorId: string;
  readonly keyOwner: string;
  readonly keyId: string;
  readonly publicKey: KeyObject;
}

const receiptBrand: unique symbol = Symbol('VerifiedFederationSignature');
export interface VerifiedFederationSignature {
  readonly [receiptBrand]: true;
  readonly actorId: string;
  readonly keyId: string;
  readonly keyOwner: string;
  readonly nonce: string;
  readonly created: number;
  readonly expires: number;
  readonly bodySha256: string;
  readonly method: string;
  readonly targetUri: string;
  readonly authority: string;
}

function reject(): never {
  throw new FederationSignatureError();
}

function field(request: FederationHttpRequest, name: string): string {
  const values = request.headers.filter(([key]) => key.toLowerCase() === name);
  if (values.length !== 1) reject();
  const value = values[0]?.[1];
  if (
    value === undefined ||
    value.length === 0 ||
    value.length > 4096 ||
    !/^[\x20-\x7e]+$/.test(value) ||
    value.trim() !== value
  )
    reject();
  return value;
}

/** Injected solely by the owned synthetic harness, never loaded from runtime
 * environment or request data. Ordinary callers retain HTTPS-only admission. */
export interface FederationSyntheticOrigins {
  readonly origins: readonly string[];
}

function permittedOrigins(
  policy?: FederationSyntheticOrigins,
): readonly string[] {
  if (policy === undefined) return [];
  if (policy.origins.length !== 2 || new Set(policy.origins).size !== 2)
    reject();
  for (const value of policy.origins) {
    let uri: URL;
    try {
      uri = new URL(value);
    } catch {
      return reject();
    }
    if (
      uri.origin !== value ||
      uri.protocol !== 'http:' ||
      uri.hostname !== '127.0.0.1' ||
      Number(uri.port) < 57000 ||
      Number(uri.port) > 59999
    )
      reject();
  }
  return policy.origins;
}

function httpsUri(
  value: string,
  fragmentAllowed = false,
  origins: readonly string[] = [],
): URL {
  if (value.length > 2048 || !/^[\x21-\x7e]+$/.test(value)) reject();
  let uri: URL;
  try {
    uri = new URL(value);
  } catch {
    return reject();
  }
  if (
    (uri.protocol !== 'https:' && !origins.includes(uri.origin)) ||
    uri.username ||
    uri.password ||
    (!fragmentAllowed && uri.hash) ||
    uri.href !== value
  )
    reject();
  return uri;
}

function validateRequest(
  request: FederationHttpRequest,
  origins: readonly string[] = [],
): void {
  if (
    !(request.rawBody instanceof Uint8Array) ||
    request.rawBody.byteLength > FEDERATION_MAX_BODY_BYTES ||
    !/^[A-Z][A-Z0-9!#$%&'*+.^_`|~-]{0,31}$/.test(request.method) ||
    request.headers.length > 100
  )
    reject();
  const uri = httpsUri(request.targetUri, false, origins);
  if (uri.host !== request.authority) reject();
  for (const [name, value] of request.headers) {
    if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(name) || /[\r\n\0]/.test(value))
      reject();
    if (name.toLowerCase() === 'content-encoding') reject();
  }
  // If Host is present it must be the single actual authority, too.
  const hosts = request.headers.filter(
    ([name]) => name.toLowerCase() === 'host',
  );
  if (hosts.length && field(request, 'host') !== request.authority) reject();
  field(request, 'content-type');
}

function textParameter(value: string, min = 1, max = 2048): string {
  if (
    value.length < min ||
    value.length > max ||
    !/^[\x21\x23-\x5b\x5d-\x7e]+$/.test(value)
  )
    reject();
  return `"${value}"`;
}

function validateTimes(created: number, expires: number, now: number): void {
  if (
    ![created, expires, now].every(
      (value) => Number.isSafeInteger(value) && value >= 0,
    ) ||
    created > 999_999_999_999_999 ||
    expires > 999_999_999_999_999 ||
    expires <= created ||
    expires - created > FEDERATION_MAX_SIGNATURE_LIFETIME_SECONDS ||
    created > now + FEDERATION_MAX_CLOCK_SKEW_SECONDS ||
    expires < now - FEDERATION_MAX_CLOCK_SKEW_SECONDS
  )
    reject();
}

function digest(body: Uint8Array): string {
  return createHash('sha256').update(body).digest('base64');
}

function signatureBase(
  request: FederationHttpRequest,
  parameters: string,
): Buffer {
  return Buffer.from(
    [
      `"@method": ${request.method}`,
      `"@target-uri": ${request.targetUri}`,
      `"@authority": ${request.authority}`,
      `"content-type": ${field(request, 'content-type')}`,
      `"content-digest": ${field(request, 'content-digest')}`,
      `"@signature-params": ${parameters}`,
    ].join('\n'),
    'ascii',
  );
}

/** Returns only fields to append to the unsigned request. Does not mutate it. */
export function signFederationRequest(
  request: FederationHttpRequest,
  parameters: FederationSigningParameters,
  nowSeconds: number,
  syntheticPolicy?: FederationSyntheticOrigins,
): readonly (readonly [string, string])[] {
  const origins = permittedOrigins(syntheticPolicy);
  validateRequest(request, origins);
  if (
    request.headers.some(([name]) =>
      ['signature', 'signature-input', 'content-digest'].includes(
        name.toLowerCase(),
      ),
    )
  )
    reject();
  if (
    parameters.privateKey.type !== 'private' ||
    parameters.privateKey.asymmetricKeyType !== 'ed25519'
  )
    reject();
  httpsUri(parameters.keyId, true, origins);
  validateTimes(parameters.created, parameters.expires, nowSeconds);
  const input = `${components};created=${String(parameters.created)};expires=${String(parameters.expires)};keyid=${textParameter(parameters.keyId)};alg="ed25519";nonce=${textParameter(parameters.nonce, 16, 128)}`;
  const contentDigest = `sha-256=:${digest(request.rawBody)}:`;
  const signedRequest = {
    ...request,
    headers: [...request.headers, ['content-digest', contentDigest] as const],
  };
  const signature = sign(
    null,
    signatureBase(signedRequest, input),
    parameters.privateKey,
  );
  return Object.freeze([
    Object.freeze(['content-digest', contentDigest] as const),
    Object.freeze(['signature-input', `sig1=${input}`] as const),
    Object.freeze([
      'signature',
      `sig1=:${signature.toString('base64')}:`,
    ] as const),
  ]);
}

function parseParameters(input: string): {
  created: number;
  expires: number;
  keyId: string;
  nonce: string;
} {
  if (!input.startsWith(`sig1=${components};`)) reject();
  let remaining = input.slice(`sig1=${components}`.length);
  const values = new Map<string, string>();
  while (remaining) {
    const match =
      /^;([a-z]+)=("[\x21\x23-\x5b\x5d-\x7e]*"|[0-9]{1,15})(?=;|$)/.exec(
        remaining,
      );
    if (!match?.[1] || match[2] === undefined) reject();
    const [, name, value] = match;
    if (
      !['created', 'expires', 'keyid', 'alg', 'nonce'].includes(name) ||
      values.has(name)
    )
      reject();
    values.set(name, value);
    remaining = remaining.slice(match[0].length);
  }
  if (values.size !== 5 || values.get('alg') !== '"ed25519"') reject();
  const createdText = values.get('created') ?? '';
  const expiresText = values.get('expires') ?? '';
  if (
    !/^(0|[1-9][0-9]{0,14})$/.test(createdText) ||
    !/^(0|[1-9][0-9]{0,14})$/.test(expiresText)
  )
    reject();
  function stringValue(name: string, min = 1, max = 2048): string {
    const encoded = values.get(name) ?? '';
    if (!encoded.startsWith('"') || !encoded.endsWith('"')) reject();
    const value = encoded.slice(1, -1);
    if (textParameter(value, min, max) !== encoded) reject();
    return value;
  }
  return {
    created: Number(createdText),
    expires: Number(expiresText),
    keyId: stringValue('keyid'),
    nonce: stringValue('nonce', 16, 128),
  };
}

/**
 * Cryptographic verification only. Before effects, persist nonce admission AND
 * actor/activity/body-hash/per-recipient dedupe in the durable effects transaction.
 * A second invocation deliberately returns another receipt: this is no replay store.
 * Caller must parse these same bytes and enforce actor/object/audience ownership.
 */
export function verifyFederationRequest(
  request: FederationHttpRequest,
  admitted: AdmittedFederationKey,
  nowSeconds: number,
  syntheticPolicy?: FederationSyntheticOrigins,
): VerifiedFederationSignature {
  const origins = permittedOrigins(syntheticPolicy);
  validateRequest(request, origins);
  httpsUri(admitted.actorId, false, origins);
  httpsUri(admitted.keyId, true, origins);
  if (
    admitted.expectedActorId !== admitted.actorId ||
    admitted.keyOwner !== admitted.actorId ||
    admitted.publicKey.type !== 'public' ||
    admitted.publicKey.asymmetricKeyType !== 'ed25519'
  )
    reject();
  const input = field(request, 'signature-input');
  const parameters = parseParameters(input);
  if (parameters.keyId !== admitted.keyId) reject();
  validateTimes(parameters.created, parameters.expires, nowSeconds);
  const bodySha256 = digest(request.rawBody);
  const expectedDigest = `sha-256=:${bodySha256}:`;
  const providedDigest = field(request, 'content-digest');
  if (
    providedDigest.length !== expectedDigest.length ||
    !timingSafeEqual(
      Buffer.from(providedDigest, 'ascii'),
      Buffer.from(expectedDigest, 'ascii'),
    )
  )
    reject();
  const signatureField = field(request, 'signature');
  const match = /^sig1=:([A-Za-z0-9+/]{86}==):$/.exec(signatureField);
  if (!match?.[1]) reject();
  const signature = Buffer.from(match[1], 'base64');
  if (
    signature.length !== 64 ||
    signature.toString('base64') !== match[1] ||
    !verify(
      null,
      signatureBase(request, input.slice(5)),
      admitted.publicKey,
      signature,
    )
  )
    reject();
  return Object.freeze({
    [receiptBrand]: true as const,
    actorId: admitted.actorId,
    keyId: admitted.keyId,
    keyOwner: admitted.keyOwner,
    nonce: parameters.nonce,
    created: parameters.created,
    expires: parameters.expires,
    bodySha256,
    method: request.method,
    targetUri: request.targetUri,
    authority: request.authority,
  });
}
