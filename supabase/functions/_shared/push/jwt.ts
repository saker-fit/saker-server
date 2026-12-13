// Compact JWS signing with Web Crypto: ES256 for APNs provider tokens,
// RS256 for the Google service-account assertion that buys
// an FCM HTTP v1 access token.
import { base64UrlDecode, base64UrlEncode, base64UrlJson, buf, pemToDer, utf8 } from './encoding.ts';

export function importEcPkcs8(pem: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'pkcs8',
    buf(pemToDer(pem)),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
}

export function importRsaPkcs8(pem: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'pkcs8',
    buf(pemToDer(pem)),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

export async function signJwt(
  key: CryptoKey,
  header: Record<string, unknown>,
  claims: Record<string, unknown>,
): Promise<string> {
  const input = `${base64UrlJson(header)}.${base64UrlJson(claims)}`;
  const algorithm = header.alg === 'RS256'
    ? { name: 'RSASSA-PKCS1-v1_5' }
    : { name: 'ECDSA', hash: 'SHA-256' };
  // Web Crypto's ECDSA signature is already the raw r || s that JWS wants.
  const signature = new Uint8Array(await crypto.subtle.sign(algorithm, key, buf(utf8(input))));
  return `${input}.${base64UrlEncode(signature)}`;
}
