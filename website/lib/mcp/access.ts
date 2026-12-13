import type { SakerScope } from "@saker/api-client";

/** Training reads granted together; device health is a separate opt-in. */
export const BASE_READ_SCOPES = [
  "profile:read",
  "weight:read",
  "nutrition:read",
  "workouts:read",
  "planner:read",
  "recovery:read",
] as const satisfies readonly SakerScope[];
export const READ_SCOPES = [
  ...BASE_READ_SCOPES,
  "health:read",
] as const satisfies readonly SakerScope[];
/** Every write is still a preview the athlete approves in Saker. */
export const WRITE_SCOPES = [
  "planner:write",
  "workouts:write",
  "nutrition:write",
  "weight:write",
  "recovery:write",
] as const satisfies readonly SakerScope[];

/** Trusted verified request identity; API tokens are backend-only delegation assertions. */
export interface AuthorizedCaller {
  readonly subject: string;
  readonly connectionId?: string;
  readonly clientId: string;
  readonly instanceId: string;
  readonly scopes: readonly SakerScope[];
  readonly expiresAt: number;
  /**
   * Caller-scoped token accepted by Saker API, obtained by the approved flow.
   * Used only when the deployment cannot mint one per call (issueApiToken).
   */
  readonly apiAccessToken?: string;
  /**
   * Mints a fresh short-lived delegation token for one Saker API call, so no
   * token is ever sent twice (the API can then refuse a repeated jti).
   */
  readonly issueApiToken?: () => Promise<string>;
  /** Verified discovery capabilities, when authorization already read them. */
  readonly capabilities?: readonly string[];
}

export class AccessDenied extends Error {
  constructor(
    public readonly status: 401 | 403,
    public readonly scopes: readonly SakerScope[] = [],
  ) {
    super(
      status === 401
        ? "Authentication required."
        : "Additional permission required.",
    );
  }
}
export class RequestRateLimited extends Error {}

export function requireScopes(
  caller: AuthorizedCaller,
  scopes: readonly SakerScope[],
) {
  if (
    !Number.isFinite(caller.expiresAt) ||
    caller.expiresAt <= Date.now() / 1000
  )
    throw new AccessDenied(401);
  if (scopes.some((scope) => !caller.scopes.includes(scope)))
    throw new AccessDenied(403, scopes);
}

/** The token for one Saker API call: freshly minted when the deployment can. */
export async function apiTokenFor(caller: AuthorizedCaller): Promise<string> {
  if (caller.issueApiToken) return caller.issueApiToken();
  if (caller.apiAccessToken) return caller.apiAccessToken;
  throw new AccessDenied(401);
}
