import type { FastifyRequest } from 'fastify';
import { bearerTokenFromAuthorization, type AuthVerifier } from './auth.js';
import type { AuthenticatedPrincipal } from './protocol.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    sakerAuthenticated?: boolean;
  }
}

const principals = new WeakMap<FastifyRequest, AuthenticatedPrincipal>();

export async function authenticateRequest(
  request: FastifyRequest,
  verifier: AuthVerifier,
): Promise<AuthenticatedPrincipal> {
  const existing = principals.get(request);
  if (existing !== undefined) return existing;
  const principal = await verifier.verifyBearerToken(
    bearerTokenFromAuthorization(request.headers.authorization),
  );
  principals.set(request, principal);
  return principal;
}

// Routes marked sakerAuthenticated reach this after the cryptographic onRequest
// gate and are keyed by verified account. Never trust token contents before
// verification or a browser-supplied account identifier. Other routes keep the
// per-address key, which honors only the configured trusted proxies.
export function authenticatedRateKey(request: FastifyRequest): string {
  const principal = principals.get(request);
  if (principal === undefined) {
    if (request.routeOptions.config.sakerAuthenticated === true)
      throw new Error('Missing verified principal');
    return JSON.stringify(['address', request.ip]);
  }
  return JSON.stringify([
    principal.delegation?.issuer ?? 'primary',
    principal.delegation?.clientId ??
      principal.external?.clientId ??
      'first-party',
    principal.subject,
  ]);
}
