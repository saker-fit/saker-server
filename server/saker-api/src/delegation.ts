import { createRemoteJWKSet, customFetch, decodeJwt, jwtVerify } from 'jose';
import {
  authenticationDependencyUnavailable,
  isInvalidTokenJoseError,
  type AuthVerifier,
} from './auth.js';
import type { AuthenticatedPrincipal } from './protocol.js';
import { ApiError, authenticationRequired } from './errors.js';

export interface DelegationConfig {
  readonly issuer: string;
  readonly audience: string;
  readonly jwksUrl: URL;
  /**
   * B7-07: refuse a second use of the same `jti`. On by default in loadConfig (opt out with
   * SAKER_DELEGATION_SINGLE_USE_JTI=false): the website mints a fresh delegation for every
   * Saker API call (lib/connect-ai/runtime.ts issueApiToken; the API client asks for a token
   * per request). In memory: complete while the service runs as one instance (render.yaml
   * numInstances: 1).
   */
  readonly singleUseJti?: boolean;
}

/** Remembered token ids; tokens live at most 60 seconds, so this bounds a minute of use. */
export const maximumRememberedJtis = 100_000;
export interface Delegation {
  readonly approvedPreviewId?: string;
  readonly issuer: string;
  readonly audience: string;
  readonly clientId: 'saker_website';
}

// Only the website backend holds this signing key. Never trust a token-supplied
// JWKS URL, primary user ID, role or permission claim.
export class DelegatingAuthVerifier implements AuthVerifier {
  readonly #keys: ReturnType<typeof createRemoteJWKSet>;
  readonly #usedJtis = new Map<string, number>();
  public constructor(
    private readonly primary: AuthVerifier,
    private readonly config: DelegationConfig,
    private readonly primaryIssuer: string,
    fetch: typeof globalThis.fetch = globalThis.fetch,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.#keys = createRemoteJWKSet(config.jwksUrl, {
      [customFetch]: fetch,
      timeoutDuration: 5000,
    });
  }
  public async verifyBearerToken(
    token: string,
  ): Promise<AuthenticatedPrincipal> {
    if (token.length > 16384) throw authenticationRequired('invalid_token');
    let issuer: unknown;
    try {
      issuer = decodeJwt(token).iss;
    } catch {
      throw authenticationRequired('invalid_token');
    }
    if (issuer !== this.config.issuer) {
      if (issuer !== this.primaryIssuer)
        throw authenticationRequired('invalid_issuer');
      return this.primary.verifyBearerToken(token);
    }
    try {
      const { payload: p, protectedHeader: h } = await jwtVerify(
        token,
        this.#keys,
        {
          algorithms: ['ES256'],
          issuer: this.config.issuer,
          audience: this.config.audience,
          currentDate: this.now(),
          requiredClaims: ['sub', 'iat', 'nbf', 'exp', 'jti', 'client_id'],
        },
      );
      const seconds = Math.floor(this.now().getTime() / 1000);
      if (
        h.typ !== 'saker-delegation+jwt' ||
        typeof h.kid !== 'string' ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(h.kid) ||
        p.aud !== this.config.audience ||
        p.client_id !== 'saker_website' ||
        p.purpose !== 'semantic_api' ||
        typeof p.sub !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
          p.sub,
        ) ||
        !Number.isSafeInteger(p.iat) ||
        !Number.isSafeInteger(p.exp) ||
        !Number.isSafeInteger(p.nbf) ||
        p.iat === undefined ||
        p.exp === undefined ||
        p.nbf === undefined ||
        p.iat > seconds ||
        p.exp - p.iat > 60 ||
        p.exp <= p.iat ||
        p.nbf !== p.iat ||
        typeof p.jti !== 'string' ||
        !/^[A-Za-z0-9_-]{16,128}$/.test(p.jti) ||
        (p.approved_preview_id !== undefined &&
          (typeof p.approved_preview_id !== 'string' ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
              p.approved_preview_id,
            ))) ||
        [
          'role',
          'saker_scopes',
          'user_id',
          'saker_user_id',
          'user_metadata',
        ].some((k) => Object.hasOwn(p, k))
      )
        throw authenticationRequired('invalid_delegation');
      if (this.config.singleUseJti === true)
        this.#spendJti(p.jti, p.exp, seconds);
      return Object.freeze({
        subject: p.sub,
        accessToken: '',
        delegation: Object.freeze({
          issuer: this.config.issuer,
          audience: this.config.audience,
          clientId: 'saker_website' as const,
          ...(typeof p.approved_preview_id === 'string'
            ? { approvedPreviewId: p.approved_preview_id }
            : {}),
        }),
        // Grant decisions are performed live in the database, never in the JWT.
        external: Object.freeze({
          clientId: 'saker_website',
          scopes: Object.freeze([]),
        }),
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (
        isInvalidTokenJoseError(error) ||
        (error instanceof Error &&
          Reflect.get(error, 'code') === 'ERR_JWT_EXPIRED')
      )
        throw authenticationRequired('invalid_delegation');
      throw authenticationDependencyUnavailable();
    }
  }
  #spendJti(jti: string, exp: number, seconds: number): void {
    if (this.#usedJtis.has(jti))
      throw authenticationRequired('invalid_delegation');
    if (this.#usedJtis.size >= maximumRememberedJtis) {
      for (const [id, expiry] of this.#usedJtis)
        if (expiry < seconds) this.#usedJtis.delete(id);
      // Never forget an unexpired id to make room: refuse until some expire.
      if (this.#usedJtis.size >= maximumRememberedJtis)
        throw authenticationDependencyUnavailable();
    }
    // Kept a little past exp so clock skew cannot reopen it.
    this.#usedJtis.set(jti, exp + 60);
  }
}
