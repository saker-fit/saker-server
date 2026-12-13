import { ApiError, authenticationRequired } from './errors.js';
import type { AuthenticatedPrincipal } from './protocol.js';

export const sakerPermissions = [
  'profile:read',
  'weight:read',
  'weight:write',
  'nutrition:read',
  'nutrition:write',
  'workouts:read',
  'workouts:write',
  'planner:read',
  'planner:write',
  'recovery:read',
  'recovery:write',
  'health:read',
] as const;
export type SakerPermission = (typeof sakerPermissions)[number];
export interface ExternalAuthorization {
  readonly clientId: string;
  readonly scopes: readonly SakerPermission[];
}

// Called only after signature/Auth, issuer, audience and lifetime validation.
// These are issuer-controlled top-level claims, never user_metadata or OIDC scope.
export function externalAuthorization(
  claims: Record<string, unknown>,
): ExternalAuthorization | undefined {
  if (!Object.hasOwn(claims, 'client_id')) {
    if (Object.hasOwn(claims, 'saker_scopes'))
      throw authenticationRequired('invalid_token');
    return undefined;
  }
  if (
    typeof claims.client_id !== 'string' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(claims.client_id)
  ) {
    throw authenticationRequired('invalid_token');
  }
  const scopes = claims.saker_scopes ?? [];
  if (
    !Array.isArray(scopes) ||
    scopes.length > 32 ||
    scopes.some(
      (scope: unknown) => typeof scope !== 'string' || scope.length > 64,
    )
  ) {
    throw authenticationRequired('invalid_token');
  }
  return Object.freeze({
    clientId: claims.client_id,
    scopes: Object.freeze(
      sakerPermissions.filter((scope) => scopes.includes(scope)),
    ),
  });
}

export function requirePermission(
  principal: AuthenticatedPrincipal,
  _scope: SakerPermission,
): void {
  if (principal.delegation === undefined && principal.external !== undefined)
    throw scopeDenied();
}
export function requireFirstParty(principal: AuthenticatedPrincipal): void {
  if (principal.external !== undefined || principal.delegation !== undefined)
    throw scopeDenied();
}
export function scopeDenied(): ApiError {
  return new ApiError(
    403,
    'insufficient_scope',
    'permanent_request',
    'The access token does not grant this operation.',
  );
}
