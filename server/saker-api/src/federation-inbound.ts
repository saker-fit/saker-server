import { createHash } from 'node:crypto';
import {
  parseFederationActivity,
  parseFederationRelationshipActivity,
  type ParsedFederationActivity,
  type ValidatedRelationshipCommand,
} from './federation-activities.js';
import {
  FederationSignatureError,
  verifyFederationRequest,
  type AdmittedFederationKey,
  type FederationHttpRequest,
  type FederationSyntheticOrigins,
  type VerifiedFederationSignature,
} from './federation-http-signatures.js';
import type { FederationPublicFetch } from './federation-public-fetch.js';

/** Verified bytes only; the caller must still atomically admit nonce, key epoch,
 * current policy and recipient effect in its persistent store. */
export function verifyFederationRelationshipDelivery(
  request: FederationHttpRequest,
  admitted: AdmittedFederationKey,
  recipientActor: string,
  nowSeconds: number,
  syntheticPolicy?: FederationSyntheticOrigins,
): Readonly<{
  signature: VerifiedFederationSignature;
  command: ValidatedRelationshipCommand;
  keySha256: string;
}> {
  if (
    request.method !== 'POST' ||
    request.targetUri !== `${recipientActor}/inbox` ||
    request.headers.filter(([name]) => name.toLowerCase() === 'content-type')
      .length !== 1 ||
    request.headers.find(
      ([name]) => name.toLowerCase() === 'content-type',
    )?.[1] !== 'application/activity+json'
  )
    throw new FederationSignatureError();
  const captured = { ...request, rawBody: Buffer.from(request.rawBody) };
  const signature = verifyFederationRequest(
    captured,
    admitted,
    nowSeconds,
    syntheticPolicy,
  );
  const command = parseFederationRelationshipActivity(captured.rawBody, {
    verifiedActor: signature.actorId,
    recipientActor,
    ...(syntheticPolicy === undefined
      ? {}
      : { localPeerOrigins: syntheticPolicy.origins }),
  });
  if (
    Buffer.from(signature.bodySha256, 'base64').toString('hex') !==
    command.sha256
  )
    throw new FederationSignatureError();
  return Object.freeze({
    signature,
    command,
    keySha256: createHash('sha256')
      .update(admitted.publicKey.export({ type: 'spki', format: 'der' }))
      .digest('hex'),
  });
}

/** Generic verified delivery: transport signature first, then the closed
 * per-kind activity parser over the SAME captured bytes. */
export function verifyFederationDelivery(
  request: FederationHttpRequest,
  admitted: AdmittedFederationKey,
  recipientActor: string,
  nowSeconds: number,
  syntheticPolicy?: FederationSyntheticOrigins,
  expectedInstanceId?: string,
): Readonly<{
  signature: VerifiedFederationSignature;
  command: ParsedFederationActivity['command'];
  parsed: ParsedFederationActivity;
  keySha256: string;
}> {
  if (
    request.method !== 'POST' ||
    request.targetUri !== `${recipientActor}/inbox` ||
    request.headers.filter(([name]) => name.toLowerCase() === 'content-type')
      .length !== 1 ||
    request.headers.find(
      ([name]) => name.toLowerCase() === 'content-type',
    )?.[1] !== 'application/activity+json'
  )
    throw new FederationSignatureError();
  const captured = { ...request, rawBody: Buffer.from(request.rawBody) };
  const signature = verifyFederationRequest(
    captured,
    admitted,
    nowSeconds,
    syntheticPolicy,
  );
  const parsed = parseFederationActivity(captured.rawBody, {
    verifiedActor: signature.actorId,
    recipientActor,
    ...(syntheticPolicy === undefined
      ? {}
      : { localPeerOrigins: syntheticPolicy.origins }),
    ...(expectedInstanceId === undefined ? {} : { expectedInstanceId }),
  });
  if (
    Buffer.from(signature.bodySha256, 'base64').toString('hex') !==
    parsed.command.sha256
  )
    throw new FederationSignatureError();
  return Object.freeze({
    signature,
    command: parsed.command,
    parsed,
    keySha256: createHash('sha256')
      .update(admitted.publicKey.export({ type: 'spki', format: 'der' }))
      .digest('hex'),
  });
}

// -----------------------------------------------------------------------------
// Remote object retrieval over the SSRF-safe public fetch.

export const maximumRemoteFederationObjectBytes = 262_144;
const federationUuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export interface FetchedRemoteFederationObject {
  readonly objectUri: string;
  readonly remoteActor: string;
  readonly type: 'Note' | 'Tombstone';
  readonly bytes: Buffer;
  readonly sha256: string;
  readonly object: Readonly<Record<string, unknown>>;
}

function objectIdentity(
  objectUri: string,
  remoteActor: string,
  origins: readonly string[],
): void {
  let object: URL, actor: URL;
  try {
    object = new URL(objectUri);
    actor = new URL(remoteActor);
  } catch {
    throw new FederationSignatureError();
  }
  const secureOrAllowed = (uri: URL) =>
    uri.protocol === 'https:' || origins.includes(uri.origin);
  if (
    object.href !== objectUri ||
    actor.href !== remoteActor ||
    !secureOrAllowed(object) ||
    !secureOrAllowed(actor) ||
    object.origin !== actor.origin ||
    object.search ||
    object.hash ||
    object.username ||
    actor.search ||
    actor.hash ||
    actor.username
  )
    throw new FederationSignatureError();
  const objectMatch = /^\/federation\/objects\/([0-9a-f-]{36})$/.exec(
    object.pathname,
  );
  const actorMatch = /^\/federation\/actors\/([0-9a-f-]{36})$/.exec(
    actor.pathname,
  );
  if (
    objectMatch?.[1] === undefined ||
    actorMatch?.[1] === undefined ||
    !federationUuid.test(objectMatch[1]) ||
    !federationUuid.test(actorMatch[1])
  )
    throw new FederationSignatureError();
}

/** GET a remote object at its URI over the safe transport. The document must
 * be served at the exact URI (no redirect drift), be attributed to the remote
 * actor it was referenced from (same origin, actor path), and be a `Note` or
 * `Tombstone`. The bytes and their digest are returned for frozen storage; the
 * content parsers still decide what the object may mean. Fetching never admits
 * a key, a relationship or an audience. */
export async function fetchRemoteFederationObject(
  fetcher: FederationPublicFetch,
  objectUri: string,
  options: Readonly<{
    remoteActor: string;
    syntheticPolicy?: FederationSyntheticOrigins;
  }>,
): Promise<FetchedRemoteFederationObject> {
  const origins = options.syntheticPolicy?.origins ?? [];
  objectIdentity(objectUri, options.remoteActor, origins);
  const result = await fetcher.get(objectUri, [
    'application/activity+json',
    'application/ld+json',
  ]);
  if (
    result.url !== objectUri ||
    result.body.byteLength === 0 ||
    result.body.byteLength > maximumRemoteFederationObjectBytes
  )
    throw new FederationSignatureError();
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(result.body),
    );
  } catch {
    throw new FederationSignatureError();
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new FederationSignatureError();
  const object = parsed as Record<string, unknown>;
  if (
    object.id !== objectUri ||
    object.attributedTo !== options.remoteActor ||
    (object.type !== 'Note' && object.type !== 'Tombstone')
  )
    throw new FederationSignatureError();
  return Object.freeze({
    objectUri,
    remoteActor: options.remoteActor,
    type: object.type,
    bytes: result.body,
    sha256: result.sha256,
    object: Object.freeze({ ...object }),
  });
}
