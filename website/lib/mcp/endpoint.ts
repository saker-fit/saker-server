import { createHash, randomUUID } from "node:crypto";
import { createMcpHandler } from "@modelcontextprotocol/server";
import {
  SakerClient,
  type Discovery,
  type PlanPreview,
  type PlanResult,
  type ClientOptions,
} from "@saker/api-client";
import { z } from "zod";
import {
  AccessDenied,
  apiTokenFor,
  READ_SCOPES,
  WRITE_SCOPES,
  RequestRateLimited,
  requireScopes,
  type AuthorizedCaller,
} from "./access.ts";
import { LIMITS } from "./limits.ts";
import {
  argumentLimit,
  createToolServer,
  requiredScopes,
  TOOL_SCOPES,
  type MetricSink,
  type ToolName,
} from "./tools.ts";
import type { ChangesetApplied, ChangesetPreview } from "./contract-api.ts";

export interface McpDeployment {
  readonly resource: string;
  readonly authorizationIssuer?: string;
  /** Dynamic Client Registration endpoint advertised to MCP clients, when enabled. */
  readonly registrationEndpoint?: string;
  /** Full RFC 8414 metadata when this site is itself the authorization server. */
  readonly authorizationMetadata?: (scopes: readonly string[]) => Record<string, unknown>;
  /** Human setup page for the server, advertised as resource documentation. */
  readonly documentation?: string;
  readonly savePreview?: (
    caller: AuthorizedCaller,
    preview: PlanPreview | (ChangesetPreview & { kind: "changeset" }),
    signal: AbortSignal,
  ) => Promise<string>;
  readonly applyApprovedChangeset?: (
    caller: AuthorizedCaller,
    previewId: string,
    signal: AbortSignal,
  ) => Promise<ChangesetApplied | null>;
  readonly applyApproved?: (
    caller: AuthorizedCaller,
    previewId: string,
    signal: AbortSignal,
  ) => Promise<PlanResult | null>;
  readonly api: Pick<
    ClientOptions,
    | "origin"
    | "expectedInstanceId"
    | "expectedAuthIssuer"
    | "expectedApiBaseUri"
  >;
  /** Exact browser origins; clients without Origin are also supported. */
  readonly allowedOrigins: readonly string[];
  /**
   * Verify the external provider token, immutable connection and live backend grant.
   * The resulting API credential is an independent short-lived delegation assertion.
   */
  readonly authorize: (
    bearer: string,
    signal: AbortSignal,
  ) => Promise<AuthorizedCaller>;
  /** Mandatory shared limiter. False means denied; failures deny closed. */
  readonly rateLimit: (key: string, signal: AbortSignal) => Promise<boolean>;
  /** Only a deployment-controlled source identity, never an arbitrary forwarding header. */
  readonly ingressKey?: (request: Request) => string | null;
  readonly readVerified?: (caller: AuthorizedCaller, signal: AbortSignal) => Promise<void>;
  readonly metric: MetricSink;
  readonly requestMetric?: (value: { request_id: string; latency_ms: number; status: number }) => void;
}

export function unavailableResponse() {
  return Response.json(
    { error: "mcp_not_ready" },
    {
      status: 503,
      headers: { "Cache-Control": "no-store", "Retry-After": "300" },
    },
  );
}

function fixedResponse(
  status: number,
  error: string,
  extra: Record<string, string> = {},
) {
  return Response.json(
    { error },
    { status, headers: { "Cache-Control": "no-store", ...extra } },
  );
}

function challenge(config: McpDeployment, error: AccessDenied) {
  const metadata = new URL(
    "/.well-known/oauth-protected-resource/mcp",
    config.resource,
  ).href;
  const reason = error.status === 401 ? "invalid_token" : "insufficient_scope";
  const scope = error.scopes.length
    ? ', scope="' + error.scopes.join(" ") + '"'
    : "";
  return fixedResponse(error.status, reason, {
    "WWW-Authenticate":
      'Bearer resource_metadata="' +
      metadata +
      '", error="' +
      reason +
      '"' +
      scope,
  });
}

async function readBounded(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
  signal: AbortSignal,
) {
  const reader = body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) {
        cancel();
        throw new RangeError("Body limit.");
      }
      chunks.push(part.value);
    }
    signal.throwIfAborted();
    return Buffer.concat(chunks, size);
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

const callerSchema = z.object({
  subject: z.uuid(),
  clientId: z
    .string()
    .min(1)
    .max(256)
    .regex(/^[^\s]+$/),
  instanceId: z.uuid(),
  scopes: z.array(z.string()).max(32),
  expiresAt: z.number().finite(),
  apiAccessToken: z
    .string()
    .min(1)
    .max(16384)
    .regex(/^[^\s]+$/)
    .optional(),
  capabilities: z.array(z.string().max(64)).max(128).optional(),
});

function scopesSupported(config: McpDeployment) {
  return [...READ_SCOPES, ...(config.applyApproved || config.applyApprovedChangeset ? WRITE_SCOPES : [])];
}

export function protectedResourceMetadata(config: McpDeployment | null) {
  if (!config) return unavailableResponse();
  return Response.json(
    {
      resource: config.resource,
      authorization_servers: [
        config.authorizationIssuer ?? config.api.expectedAuthIssuer,
      ],
      bearer_methods_supported: ["header"],
      scopes_supported: scopesSupported(config),
      resource_name: "Saker",
      ...(config.documentation ? { resource_documentation: config.documentation } : {}),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * RFC 8414 metadata. When saker.fit is the authorization server it describes
 * this site's /oauth endpoints. Otherwise it mirrors the external Auth0 issuer
 * for clients that look for metadata on the MCP origin (the 2025-03-26 MCP revision).
 */
export function authorizationServerMetadata(config: McpDeployment | null) {
  if (config?.authorizationMetadata)
    return Response.json(config.authorizationMetadata(scopesSupported(config)), {
      headers: { "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*" },
    });
  if (!config?.authorizationIssuer) return unavailableResponse();
  const issuer = config.authorizationIssuer;
  return Response.json(
    {
      issuer,
      authorization_endpoint: new URL("authorize", issuer).href,
      token_endpoint: new URL("oauth/token", issuer).href,
      jwks_uri: new URL(".well-known/jwks.json", issuer).href,
      ...(config.registrationEndpoint ? { registration_endpoint: config.registrationEndpoint } : {}),
      revocation_endpoint: new URL("oauth/revoke", issuer).href,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      scopes_supported: ["openid", "offline_access", ...scopesSupported(config)],
    },
    { headers: { "Cache-Control": "public, max-age=300" } },
  );
}

/**
 * Per-request HTTP server; no sessions, user caches, refresh tokens or Supabase
 * domain access. Missing or invalid hosted configuration fails closed.
 */
export function createEndpoint(config: McpDeployment | null) {
  if (config) {
    const resource = new URL(config.resource);
    if (
      resource.protocol !== "https:" ||
      resource.pathname !== "/mcp" ||
      resource.search ||
      resource.hash ||
      resource.username ||
      resource.password
    )
      throw new Error("Invalid configured MCP resource.");
  }
  return async (request: Request): Promise<Response> => {
    if (!config) return unavailableResponse();
    const requestId = randomUUID(); // Never trust a caller-supplied correlation ID.
    const started = performance.now();
    let responseStatus = 503;
    const controller = new AbortController();
    const aborted = () => controller.abort();
    request.signal.addEventListener("abort", aborted, { once: true });
    if (request.signal.aborted) aborted();
    const timer = setTimeout(aborted, LIMITS.requestMilliseconds);
    const signal = controller.signal;
    const execute = async () => {
      const url = new URL(request.url);
      if (
        url.origin !== new URL(config.resource).origin ||
        url.pathname !== "/mcp" ||
        url.search
      )
        return fixedResponse(400, "invalid_request");
      const origin = request.headers.get("origin");
      if (origin !== null && !config.allowedOrigins.includes(origin))
        return fixedResponse(403, "invalid_origin");
      // All deployments are stateless. A session identifier is never authority.
      if (request.headers.has("mcp-session-id"))
        return fixedResponse(400, "sessions_not_supported");
      const ingress = config.ingressKey?.(request);
      const authorization = request.headers.get("authorization") ?? "";
      const match = /^Bearer ([^\s]{1,16384})$/i.exec(authorization);
      if (!match) {
        if (ingress && !(await config.rateLimit(ingress, signal))) throw new RequestRateLimited();
        throw new AccessDenied(401);
      }
      let resolved: AuthorizedCaller;
      try { resolved = await config.authorize(match[1], signal); }
      catch (error) {
        // Shared assistant egress/NAT must not let anonymous abuse lock out valid credentials.
        if (error instanceof AccessDenied && ingress && !(await config.rateLimit(ingress, signal))) throw new RequestRateLimited();
        throw error;
      }
      const parsed = callerSchema.safeParse(resolved);
      if (
        !parsed.success ||
        parsed.data.instanceId !== config.api.expectedInstanceId ||
        (typeof resolved.issueApiToken !== "function" && parsed.data.apiAccessToken === undefined)
      )
        throw new AccessDenied(401);
      // Snapshot the verified request identity so concurrent calls cannot change it.
      const caller: AuthorizedCaller = Object.freeze({
        ...resolved,
        scopes: Object.freeze([...resolved.scopes]),
      });
      requireScopes(caller, []);
      const rateKey = createHash("sha256")
        .update(
          caller.instanceId + "\0" + caller.subject + "\0" + caller.clientId,
        )
        .digest("hex");
      if (!(await config.rateLimit("caller:" + rateKey, signal)))
        return fixedResponse(429, "rate_limited", { "Retry-After": "60" });
      const accountKey = createHash("sha256").update(caller.instanceId + "\0" + caller.subject).digest("hex");
      if (!(await config.rateLimit("account:" + accountKey, signal)))
        return fixedResponse(429, "rate_limited", { "Retry-After": "60" });
      if (!(await config.rateLimit("account-day:" + accountKey, signal))) {
        // Worth an alert: one account hit its 24-hour ceiling.
        console.warn("[mcp] account daily request ceiling reached");
        return fixedResponse(429, "rate_limited", { "Retry-After": "3600" });
      }
      // Invalid/anonymous traffic never charges the authenticated capacity budget.
      if (!(await config.rateLimit("authorized-capacity", signal)))
        return fixedResponse(429, "rate_limited", { "Retry-After": "60" });
      if (request.method !== "POST")
        return fixedResponse(405, "method_not_allowed", { Allow: "POST" });
      if (
        !/^application\/json(?:\s*;|$)/i.test(
          request.headers.get("content-type") ?? "",
        ) ||
        request.headers.has("content-encoding")
      )
        return fixedResponse(415, "unsupported_media_type");
      const length = request.headers.get("content-length");
      if (
        length !== null &&
        (!/^\d+$/.test(length) || Number(length) > LIMITS.requestBytes)
      )
        return fixedResponse(413, "request_too_large");
      let body: unknown;
      try {
        const bytes = await readBounded(
          request.body,
          LIMITS.requestBytes,
          signal,
        );
        body = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        );
      } catch (error) {
        return fixedResponse(
          error instanceof RangeError ? 413 : 400,
          "invalid_request",
        );
      }
      if (!body || typeof body !== "object" || Array.isArray(body))
        return fixedResponse(400, "invalid_request");
      const rpc = body as {
        method?: string;
        params?: { name?: string; arguments?: unknown };
      };
      // Bound tool inputs and issue OAuth scope challenges before API/network work.
      if (rpc.method === "tools/call") {
        const name = rpc.params?.name;
        if (typeof name === "string" && Object.hasOwn(TOOL_SCOPES, name)) {
          requireScopes(caller, requiredScopes(name as ToolName, rpc.params?.arguments));
          if (
            Buffer.byteLength(JSON.stringify(rpc.params?.arguments ?? {})) >
            argumentLimit(name)
          )
            return fixedResponse(413, "arguments_too_large");
        }
      }
      signal.throwIfAborted();
      const api = new SakerClient({
        ...config.api,
        timeoutMilliseconds: LIMITS.apiMilliseconds,
        maximumResponseBytes: LIMITS.apiResponseBytes,
        accessToken: () => {
          requireScopes(caller, []);
          signal.throwIfAborted();
          return apiTokenFor(caller);
        },
      });
      let discovered: Promise<Discovery> | undefined;
      const discovery = () => (discovered ??= api.discover({ signal }));
      // Tool listing follows live discovery capabilities; authorization usually read them already.
      // A failed discovery on tools/call still runs the handler, which fails closed with a safe tool error.
      const capabilities =
        caller.capabilities ??
        (rpc.method === "tools/list"
          ? (await discovery()).capabilities
          : rpc.method === "tools/call"
            ? await discovery().then((d) => d.capabilities, () => undefined)
            : []);
      let authFailure: AccessDenied | undefined;
      const handler = createMcpHandler(
        () =>
          createToolServer({
            caller,
            api,
            requestId,
            signal,
            capabilities,
            discovery,
            metric: config.metric,
            savePreview: config.savePreview,
            applyApproved: config.applyApproved,
            applyApprovedChangeset: config.applyApprovedChangeset,
            readVerified: config.readVerified,
            authFailure: (error) => {
              authFailure = error;
            },
          }),
        {
          responseMode: "auto",
          legacy: "stateless",
          maxRequestBodySize: LIMITS.requestBytes,
          maxSubscriptions: 0,
          onerror: () => {
            /* SDK diagnostics may contain private arguments. */
          },
        },
      );
      try {
        const response = await handler.fetch(request, { parsedBody: body });
        // Also bounds legacy SSE framing and tool discovery, not only tool results.
        const bytes = await readBounded(
          response.body,
          LIMITS.resultBytes + 16 * 1024,
          signal,
        );
        if (authFailure) throw authFailure;
        requireScopes(caller, []);
        const headers = new Headers(response.headers);
        headers.set("Cache-Control", "no-store");
        headers.set("X-Request-Id", requestId);
        return new Response(
          response.status === 202 || response.status === 204 ? null : bytes,
          {
            status: response.status,
            headers,
          },
        );
      } finally {
        await handler.close();
      }
    };
    let cancelListener: (() => void) | undefined;
    try {
      const response = await Promise.race([
        execute(),
        new Promise<Response>((resolve) => {
          cancelListener = () => resolve(fixedResponse(504, "request_timeout"));
          signal.addEventListener("abort", cancelListener, { once: true });
          if (signal.aborted) cancelListener();
        }),
      ]);
      responseStatus = response.status;
      response.headers.set("X-Request-Id", requestId);
      return response;
    } catch (error) {
      const response = error instanceof AccessDenied
        ? challenge(config, error)
        : error instanceof RequestRateLimited
          ? fixedResponse(429, "rate_limited", { "Retry-After": "60" })
        : fixedResponse(503, "temporarily_unavailable", { "Retry-After": "15" });
      responseStatus = response.status;
      response.headers.set("X-Request-Id", requestId);
      return response;
    } finally {
      try { config.requestMetric?.({ request_id: requestId, latency_ms: Math.round(performance.now() - started), status: responseStatus }); } catch { /* Telemetry cannot change access. */ }
      clearTimeout(timer);
      if (cancelListener) signal.removeEventListener("abort", cancelListener);
      request.signal.removeEventListener("abort", aborted);
      controller.abort();
    }
  };
}
