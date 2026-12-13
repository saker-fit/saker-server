import { createHash } from 'node:crypto';
import { externalAuthorization } from './permissions.js';
import {
  createRemoteJWKSet,
  customFetch,
  decodeJwt,
  decodeProtectedHeader,
  errors as joseErrors,
  jwtVerify,
  type JWTPayload,
} from 'jose';

import type { SakerApiConfig } from './config.js';
import { ApiError, authenticationRequired } from './errors.js';
import type { AuthenticatedPrincipal } from './protocol.js';

const canonicalUuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const maximumBearerLength = 16 * 1024;
const authenticationDependencyTimeoutMilliseconds = 5000;
// BE2-08: legacy HS256 tokens that Supabase Auth refused are remembered briefly (by SHA-256),
// so replaying the same junk token does not reach Auth again.
const legacyRejectionTtlMilliseconds = 60_000;
const maximumLegacyRejections = 2048;
const invalidTokenJoseCodes = new Set([
  'ERR_JOSE_ALG_NOT_ALLOWED',
  'ERR_JOSE_NOT_SUPPORTED',
  'ERR_JWKS_MULTIPLE_MATCHING_KEYS',
  'ERR_JWKS_NO_MATCHING_KEY',
  'ERR_JWS_INVALID',
  'ERR_JWS_SIGNATURE_VERIFICATION_FAILED',
  'ERR_JWT_CLAIM_VALIDATION_FAILED',
  'ERR_JWT_INVALID',
]);

export interface AuthVerifier {
  verifyBearerToken(token: string): Promise<AuthenticatedPrincipal>;
}

export interface SupabaseAuthDependencies {
  readonly fetch: typeof globalThis.fetch;
  readonly now: () => Date;
}

export class SupabaseAuthVerifier implements AuthVerifier {
  readonly #config: SakerApiConfig;
  readonly #dependencies: SupabaseAuthDependencies;
  readonly #jwks: ReturnType<typeof createRemoteJWKSet>;
  readonly #legacyRejections = new Map<string, number>();

  public constructor(
    config: SakerApiConfig,
    dependencies: Partial<SupabaseAuthDependencies> = {},
  ) {
    this.#config = config;
    this.#dependencies = {
      fetch: dependencies.fetch ?? globalThis.fetch,
      now: dependencies.now ?? (() => new Date()),
    };
    const issuer = config.authIssuer.toString().replace(/\/$/, '');
    this.#jwks = createRemoteJWKSet(
      new URL(`${issuer}/.well-known/jwks.json`),
      {
        [customFetch]: this.#dependencies.fetch,
        timeoutDuration: authenticationDependencyTimeoutMilliseconds,
      },
    );
  }

  public async verifyBearerToken(
    token: string,
  ): Promise<AuthenticatedPrincipal> {
    if (!token || token.length > maximumBearerLength) {
      throw authenticationRequired(
        'invalid_token',
        'The access token is invalid.',
      );
    }

    let algorithm: string;
    try {
      algorithm = decodeProtectedHeader(token).alg ?? '';
    } catch {
      throw authenticationRequired(
        'invalid_token',
        'The access token is invalid.',
      );
    }

    if (algorithm === 'HS256') {
      return this.#verifyLegacyToken(token);
    }
    if (algorithm !== 'ES256' && algorithm !== 'RS256') {
      throw authenticationRequired(
        'invalid_token',
        'The access token is invalid.',
      );
    }

    let claims: JWTPayload;
    try {
      const result = await jwtVerify(token, this.#jwks, {
        algorithms: ['ES256', 'RS256'],
        audience: this.#config.authAudience,
        currentDate: this.#dependencies.now(),
        issuer: this.#config.authIssuer.toString().replace(/\/$/, ''),
        requiredClaims: ['exp', 'role'],
      });
      claims = result.payload;
    } catch (error) {
      if (error instanceof joseErrors.JWTExpired) {
        throw authenticationRequired(
          'token_expired',
          'The access token has expired.',
        );
      }
      if (!isInvalidTokenJoseError(error)) {
        throw authenticationDependencyUnavailable();
      }
      throw authenticationRequired(
        'invalid_token',
        'The access token is invalid.',
      );
    }
    return principalFromClaims(claims, token);
  }

  async #verifyLegacyToken(token: string): Promise<AuthenticatedPrincipal> {
    let claims: JWTPayload;
    try {
      claims = decodeJwt(token);
    } catch {
      throw authenticationRequired(
        'invalid_token',
        'The access token is invalid.',
      );
    }

    const issuer = this.#config.authIssuer.toString().replace(/\/$/, '');
    // BE2-08: every claim check that needs no network runs before Supabase Auth is called,
    // so junk HS256 tokens (wrong issuer, audience, role, subject, expired) cost nothing
    // upstream. Auth still decides the signature; the same checks run again afterwards.
    validateLegacyClaims(
      claims,
      {
        id:
          typeof claims.sub === 'string' && canonicalUuid.test(claims.sub)
            ? claims.sub
            : undefined,
        is_anonymous: claims.is_anonymous,
      },
      issuer,
      this.#config.authAudience,
      this.#dependencies.now(),
    );
    const fingerprint = createHash('sha256').update(token).digest('hex');
    if (this.#recentlyRejected(fingerprint)) {
      throw authenticationRequired(
        'invalid_token',
        'The access token is invalid.',
      );
    }
    let response: Response;
    try {
      response = await this.#dependencies.fetch(`${issuer}/user`, {
        headers: {
          apikey: this.#config.supabasePublishableKey,
          authorization: `Bearer ${token}`,
        },
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(
          authenticationDependencyTimeoutMilliseconds,
        ),
      });
    } catch {
      throw authenticationDependencyUnavailable();
    }
    if (response.status === 429 || response.status >= 500) {
      throw authenticationDependencyUnavailable();
    }
    if (!response.ok) {
      this.#rememberRejection(fingerprint);
      throw authenticationRequired(
        'invalid_token',
        'The access token is invalid.',
      );
    }

    let user: { id: string; is_anonymous: boolean };
    try {
      user = parseAuthUserResponse(await response.json());
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw authenticationDependencyUnavailable();
    }
    validateLegacyClaims(
      claims,
      user,
      issuer,
      this.#config.authAudience,
      this.#dependencies.now(),
    );
    return principalFromClaims(claims, token);
  }

  #recentlyRejected(fingerprint: string): boolean {
    const until = this.#legacyRejections.get(fingerprint);
    if (until === undefined) return false;
    if (until > this.#dependencies.now().getTime()) return true;
    this.#legacyRejections.delete(fingerprint);
    return false;
  }

  #rememberRejection(fingerprint: string): void {
    if (this.#legacyRejections.size >= maximumLegacyRejections) {
      const oldest = this.#legacyRejections.keys().next();
      if (oldest.done !== true) this.#legacyRejections.delete(oldest.value);
    }
    this.#legacyRejections.set(
      fingerprint,
      this.#dependencies.now().getTime() + legacyRejectionTtlMilliseconds,
    );
  }
}

export function authenticationDependencyUnavailable(): ApiError {
  return new ApiError(
    503,
    'auth_dependency_unavailable',
    'retryable_transport',
    'Authentication is temporarily unavailable.',
  );
}

export function isInvalidTokenJoseError(error: unknown): boolean {
  return (
    error instanceof joseErrors.JOSEError &&
    invalidTokenJoseCodes.has(error.code)
  );
}

function parseAuthUserResponse(value: unknown): {
  id: string;
  is_anonymous: boolean;
} {
  if (
    value === null ||
    Array.isArray(value) ||
    typeof value !== 'object' ||
    typeof Reflect.get(value, 'id') !== 'string' ||
    typeof Reflect.get(value, 'is_anonymous') !== 'boolean'
  ) {
    throw authenticationDependencyUnavailable();
  }
  return {
    id: Reflect.get(value, 'id') as string,
    is_anonymous: Reflect.get(value, 'is_anonymous') as boolean,
  };
}

export function bearerTokenFromAuthorization(
  value: string | undefined,
): string {
  if (!value) throw authenticationRequired();
  const match = /^Bearer ([^\s]+)$/.exec(value);
  if (!match?.[1]) {
    throw authenticationRequired('invalid_authorization_header');
  }
  return match[1];
}

function principalFromClaims(
  claims: JWTPayload,
  token: string,
): AuthenticatedPrincipal {
  if (claims.role !== 'authenticated') {
    throw authenticationRequired(
      'invalid_token',
      'The access token is invalid.',
    );
  }
  const subject = claims.sub;
  if (
    !subject ||
    !canonicalUuid.test(subject) ||
    (claims.is_anonymous !== undefined && claims.is_anonymous !== false)
  ) {
    throw authenticationRequired(
      'invalid_subject',
      'The access token subject is invalid.',
    );
  }
  const sessionId = claims.session_id;
  const external = externalAuthorization(claims);
  return Object.freeze({
    subject,
    accessToken: token,
    ...(typeof sessionId === 'string' && canonicalUuid.test(sessionId)
      ? { sessionId }
      : {}),
    ...(external === undefined ? {} : { external }),
  });
}

function validateLegacyClaims(
  claims: JWTPayload,
  user: { id?: unknown; is_anonymous?: unknown },
  issuer: string,
  audience: string,
  now: Date,
): void {
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (
    claims.iss !== issuer ||
    !audiences.includes(audience) ||
    typeof claims.exp !== 'number' ||
    claims.exp <= nowSeconds ||
    (claims.nbf !== undefined &&
      (typeof claims.nbf !== 'number' ||
        !Number.isFinite(claims.nbf) ||
        claims.nbf > nowSeconds)) ||
    claims.role !== 'authenticated' ||
    typeof user.id !== 'string' ||
    claims.sub !== user.id ||
    user.is_anonymous === true
  ) {
    throw authenticationRequired(
      'invalid_token',
      'The access token is invalid.',
    );
  }
}
