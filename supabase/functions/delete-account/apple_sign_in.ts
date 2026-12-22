/**
 * Ends Saker's access at Apple when an account that signed in with Apple is
 * deleted (App Store guideline 5.1.1(v), Apple TN3194).
 *
 * Saker stores no Apple tokens. The app confirms a deletion with Apple's
 * sheet, which returns a single-use authorization code (valid five minutes).
 * This exchanges that code for a refresh token and revokes it.
 *
 * Best effort by design: Apple requires the account to be deleted even when
 * its tokens cannot be revoked. The result is recorded in the summary.
 */

export type AppleRevocationResult = 'revoked' | 'failed';

export interface AppleTokenRevoker {
  revoke(authorizationCode: string): Promise<AppleRevocationResult>;
}

export type AppleKeyConfig = {
  /** Apple Developer team id. */
  teamId: string;
  /** Id of the "Sign in with Apple" key. */
  keyId: string;
  /** Contents of the key's .p8 file (PKCS#8 PEM). */
  privateKey: string;
  /** The app's bundle id. */
  clientId: string;
};

export type FetchLike = (
  input: string,
  init: RequestInit & { signal?: AbortSignal },
) => Promise<Response>;

const APPLE_ORIGIN = 'https://appleid.apple.com';
const TIMEOUT_MS = 8000;

/** Apple's codes are short tokens; anything else is ignored, not sent. */
export function appleAuthorizationCode(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9._-]{8,2048}$/.test(value)
    ? value
    : null;
}

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Apple's "client secret": a short-lived ES256 token signed with the key. */
export async function appleClientSecret(
  config: AppleKeyConfig,
  nowSeconds: number,
): Promise<string> {
  // Dashboards often store the line breaks as the two characters "\n".
  const pem = config.privateKey
    .replace(/\\n/g, '\n')
    .replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (char) => char.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    'pkcs8',
    der,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const encode = (value: unknown) =>
    base64Url(new TextEncoder().encode(JSON.stringify(value)));
  const unsigned = `${encode({ alg: 'ES256', kid: config.keyId, typ: 'JWT' })}.${
    encode({
      iss: config.teamId,
      iat: nowSeconds,
      exp: nowSeconds + 300,
      aud: APPLE_ORIGIN,
      sub: config.clientId,
    })
  }`;
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    new TextEncoder().encode(unsigned),
  );
  return `${unsigned}.${base64Url(new Uint8Array(signature))}`;
}

/** Null unless every value is set: revocation is then `not_configured`. */
export function createAppleTokenRevoker(
  config: AppleKeyConfig,
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
  nowSeconds: () => number = () => Math.floor(Date.now() / 1000),
): AppleTokenRevoker | null {
  if (!config.teamId || !config.keyId || !config.privateKey || !config.clientId) {
    return null;
  }
  const post = async (path: string, form: Record<string, string>) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await fetchImpl(`${APPLE_ORIGIN}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(form).toString(),
        signal: controller.signal,
      });
      return { ok: response.status === 200, text: await response.text() };
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    async revoke(authorizationCode) {
      // Nothing from Apple's answers or the key is ever logged.
      try {
        const credentials = {
          client_id: config.clientId,
          client_secret: await appleClientSecret(config, nowSeconds()),
        };
        const exchanged = await post('/auth/token', {
          ...credentials,
          code: authorizationCode,
          grant_type: 'authorization_code',
        });
        if (!exchanged.ok) return 'failed';
        const refreshToken = JSON.parse(exchanged.text)?.refresh_token;
        if (typeof refreshToken !== 'string' || !refreshToken) return 'failed';
        const revoked = await post('/auth/revoke', {
          ...credentials,
          token: refreshToken,
          token_type_hint: 'refresh_token',
        });
        return revoked.ok ? 'revoked' : 'failed';
      } catch (_) {
        return 'failed';
      }
    },
  };
}
