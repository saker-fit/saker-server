import type { JWTVerifyGetKey } from "jose";
import { SakerClient, SakerApiError } from "@saker/api-client";
import {
  AccessDenied,
  RequestRateLimited,
  requireScopes,
  type AuthorizedCaller,
} from "../mcp/access.ts";
import type { McpDeployment } from "../mcp/endpoint.ts";
import { LIMITS } from "../mcp/limits.ts";
import { configured, resource, connectionOrigin, type ConnectConfig } from "./config.ts";
import { ConnectionStore, isChangesetPreview, type Connection } from "./store.ts";
import { providerKeys, signDelegation, verifyExternal } from "./identity.ts";
import { createClientLookup, type ClientLookup } from "./dcr.ts";
import { authorizationMetadata, isSakerAccessToken, verifyAccessToken } from "./oauth-server.ts";
import {
  changesetAppliedDecoder,
  changesetScopes,
  contractRequest,
} from "../mcp/contract-api.ts";
import { trustedIngressKey } from "./ingress.ts";
import { emitToolMetric, emitOperationMetric } from "./telemetry.ts";

export function apiOptions(c: ConnectConfig) {
  return {
    origin: c.apiOrigin,
    expectedInstanceId: c.instanceId,
    expectedAuthIssuer: c.primaryIssuer,
    expectedApiBaseUri: c.apiBase,
    maximumResponseBytes: LIMITS.apiResponseBytes,
    timeoutMilliseconds: LIMITS.apiMilliseconds,
  };
}
export function createRuntime(
  c: ConnectConfig,
  store = new ConnectionStore(c),
  keys: JWTVerifyGetKey = providerKeys(c),
  lookup: ClientLookup | undefined = createClientLookup(c, store),
) {
  async function live(caller: AuthorizedCaller, signal: AbortSignal) {
    const connection = caller.connectionId
      ? await store.connection(caller.connectionId, signal)
      : null;
    if (
      !connection ||
      connection.revoked ||
      connection.owner !== caller.subject ||
      connection.clientId !== caller.clientId
    )
      throw new AccessDenied(401);
    return connection;
  }
  const saker = c.authorizationServer === "saker";
  /** Who the bearer is: a saker.fit-issued token, or (until retired) an Auth0 token. */
  async function external(bearer: string, signal: AbortSignal) {
    if (isSakerAccessToken(bearer)) {
      const token = await verifyAccessToken(store, bearer, signal);
      const connection = await store.connection(token.connectionId, signal);
      if (!connection || connection.authority !== "saker" || connection.clientId !== token.clientId) throw new AccessDenied(401);
      return { connection, clientId: token.clientId, issuedAt: token.issuedAt, expiresAt: token.expiresAt, scopes: token.scopes as readonly string[] };
    }
    if (!c.oauthIssuer) throw new AccessDenied(401);
    const verified = await verifyExternal(c, bearer, keys, lookup);
    let connection = await store.resolve(verified.identity, verified.clientId, signal);
    // A dynamic client's first verified token claims its family's pending link.
    if (!connection && verified.registered)
      connection = await store.claim(
        verified.identity,
        verified.registered.family,
        { id: verified.clientId, name: verified.registered.name, host: verified.registered.host, issuedAt: verified.issuedAt },
        signal,
      );
    if (!connection || connection.identity !== verified.identity || connection.authority === "saker") throw new AccessDenied(401);
    return { connection, ...verified };
  }
  const deployment: McpDeployment = {
    resource: resource(c),
    authorizationIssuer: saker ? c.origin : c.oauthIssuer,
    ...(saker
      ? { authorizationMetadata: (scopes: readonly string[]) => authorizationMetadata(c, scopes) }
      : c.dcr && c.oauthIssuer
        // Auth0 serves Dynamic Client Registration here once the tenant enables it.
        ? { registrationEndpoint: new URL("oidc/register", c.oauthIssuer).href }
        : {}),
    documentation: connectionOrigin(c) + "/connect-ai",
    api: apiOptions(c),
    allowedOrigins: [c.origin],
    metric: emitToolMetric,
    requestMetric: ({ request_id, latency_ms, status }) => emitOperationMetric({ event: "dependency", request_id, latency_ms, outcome: status < 400 ? "ok" : status === 401 ? "unauthorized" : status === 403 ? "forbidden" : status === 429 ? "rate_limited" : status >= 500 ? "unavailable" : "invalid_arguments", api_status_class: status >= 500 ? "5xx" : status >= 400 ? "4xx" : "2xx" }),
    ingressKey: trustedIngressKey,
    rateLimit: (key, signal) => store.rateLimit(key, signal),
    async authorize(bearer, signal) {
      const caller = await external(bearer, signal);
      const connection = caller.connection;
      if (
        connection.revoked ||
        connection.clientId !== caller.clientId ||
        caller.issuedAt < connection.createdAt
      )
        throw new AccessDenied(401);
      // Limit verified owner/client requests before spending the backend /me budget.
      if (!(await store.rateLimit("delegation:" + connection.owner + ":" + connection.clientId, signal))) throw new RequestRateLimited();
      if (!(await store.rateLimit("delegation-account:" + connection.owner, signal))) throw new RequestRateLimited();
      // Every Saker API call gets its own freshly signed delegation (new jti), so
      // no token is ever presented twice and the API can refuse a repeat.
      const issueApiToken = () => signDelegation(c, connection.id);
      // /me rechecks the live backend grant on EVERY MCP request, including discovery.
      const client = new SakerClient({
        ...apiOptions(c),
        accessToken: issueApiToken,
      });
      const discovery = await client.discover({ signal });
      const me = await client
        .me({ signal })
        .catch((error: unknown) => {
          if (
            error instanceof SakerApiError &&
            (error.status === 401 || error.status === 403)
          )
            throw new AccessDenied(error.status);
          throw error;
        });
      if (me.id !== connection.owner || me.instance_id !== c.instanceId)
        throw new AccessDenied(401);
      const scopes = connection.permissions.filter(
        (p) => caller.scopes.includes(p) && me.permissions.includes(p),
      );
      return {
        subject: me.id,
        connectionId: connection.id,
        clientId: caller.clientId,
        instanceId: me.instance_id,
        scopes,
        expiresAt: Math.min(caller.expiresAt, Date.now() / 1000 + 50),
        issueApiToken,
        capabilities: discovery.capabilities,
      };
    },
    async readVerified(caller, signal) {
      await store.markVerified(await live(caller, signal), signal);
    },
    async savePreview(caller, preview, signal) {
      requireScopes(caller, isChangesetPreview(preview) ? changesetScopes(preview.changes) : ["planner:read", "planner:write"]);
      const connection = await live(caller, signal);
      await store.savePreview(connection, preview, signal);
      return (
        connectionOrigin(c) +
        "/connect-ai/review/" +
        preview.preview_id +
        "?connection=" +
        connection.id
      );
    },
    async applyApproved(caller, previewId, signal) {
      requireScopes(caller, ["planner:write"]);
      const connection = await live(caller, signal);
      if (!(await store.approved(connection, previewId, signal))) return null;
      // The approval expires with its preview (store.approve), so this cannot
      // apply a stale review; a plan apply that already succeeded returns the
      // backend's duplicate receipt even if the Redis preview is gone.
      const api = new SakerClient({
        ...apiOptions(c),
        accessToken: () => signDelegation(c, connection.id, previewId),
      });
      return api.applyPlanChanges({ preview_id: previewId }, { signal });
    },
    async applyApprovedChangeset(caller, previewId, signal) {
      const connection = await live(caller, signal);
      if (!(await store.approved(connection, previewId, signal))) return null;
      // The backend rechecks every domain scope against the live grant; check the
      // saved preview here too so a narrowed token cannot apply it.
      // A missing (expired) or plan preview is never applied on the strength
      // of the backend's own recheck alone.
      const saved = await store.preview(connection.id, previewId);
      if (!saved || !isChangesetPreview(saved)) return null;
      requireScopes(caller, changesetScopes(saved.changes));
      return changesetAppliedDecoder.parse(
        await contractRequest({
          base: c.apiBase,
          path: "changes/apply",
          token: await signDelegation(c, connection.id, previewId),
          body: { preview_id: previewId },
          signal,
        }),
      );
    },
  };
  return { config: c, store, keys, deployment };
}
let cached: ReturnType<typeof createRuntime> | null | undefined;
export function getRuntime() {
  if (cached !== undefined) return cached;
  const c = configured();
  cached = c ? createRuntime(c) : null;
  return cached;
}
