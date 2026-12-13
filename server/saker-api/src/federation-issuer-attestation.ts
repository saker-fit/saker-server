import { verify, type KeyObject } from 'node:crypto';

/** Deterministic canonical JSON: object keys sorted recursively by UTF-16 code
 * unit order, arrays kept in order, no insignificant whitespace. Only JSON
 * values from an already validated projection reach this function. */
export function canonicalAttestationJson(value: unknown): string {
  return JSON.stringify(sorted(value));
}
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value !== null && typeof value === 'object') {
    const input = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(input)
        .sort()
        .map((key) => [key, sorted(input[key])]),
    );
  }
  return value;
}
/** Exact signed bytes: canonical JSON of `{actor, event, result}`. */
export function passportAttestationPayload(
  actor: string,
  event: unknown,
  result: unknown,
): Buffer {
  return Buffer.from(
    canonicalAttestationJson({ actor, event, result }),
    'utf8',
  );
}
export interface PassportAttestationInput {
  /** Verified sender actor of the carrying activity. */
  readonly actor: string;
  readonly projection: Readonly<Record<string, unknown>>;
}
export interface PinnedPassportIssuer {
  readonly issuerUri: string;
  readonly keyId: string;
  readonly publicKey: KeyObject;
  readonly enabled: boolean;
}
/** Attestation key id carried in a passport projection, if any. */
export function passportAttestationKeyId(
  projection: Readonly<Record<string, unknown>>,
): string | undefined {
  if (projection.kind !== 'passport_result') return undefined;
  const attestation = projection.issuer_attestation;
  if (attestation === null || typeof attestation !== 'object') return undefined;
  const keyId = (attestation as Record<string, unknown>).key_id;
  return typeof keyId === 'string' ? keyId : undefined;
}
/** True only for an enabled operator-pinned issuer whose URI owns the event
 * and key id, with a valid Ed25519 signature. Never derived from wire claims. */
export function verifyPassportAttestation(
  input: PassportAttestationInput,
  issuer: PinnedPassportIssuer,
): boolean {
  const projection = input.projection;
  if (projection.kind !== 'passport_result' || !issuer.enabled) return false;
  const attestation = projection.issuer_attestation as
    Record<string, unknown> | null | undefined;
  const event = projection.event as Record<string, unknown> | undefined;
  if (
    attestation === null ||
    attestation === undefined ||
    event === undefined ||
    attestation.key_id !== issuer.keyId ||
    event.issuer !== issuer.issuerUri ||
    !issuer.keyId.startsWith(`${issuer.issuerUri}#key-`) ||
    typeof attestation.signature !== 'string' ||
    !/^[A-Za-z0-9_-]{86}$/.test(attestation.signature) ||
    issuer.publicKey.type !== 'public' ||
    issuer.publicKey.asymmetricKeyType !== 'ed25519'
  )
    return false;
  const signature = Buffer.from(attestation.signature, 'base64url');
  if (
    signature.length !== 64 ||
    signature.toString('base64url') !== attestation.signature
  )
    return false;
  try {
    return verify(
      null,
      passportAttestationPayload(input.actor, event, projection.result),
      issuer.publicKey,
      signature,
    );
  } catch {
    return false;
  }
}
