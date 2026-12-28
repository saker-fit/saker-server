import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { AccessDenied, BASE_READ_SCOPES } from "../mcp/access.ts";
import {
  ASSISTANT_FAMILIES,
  PERMISSIONS,
  connectionOrigin,
  resource,
  type AssistantFamily,
  type ConnectConfig,
  type Permission,
} from "./config.ts";
import { classifyRedirects, displayName } from "./dcr.ts";
import { identityKey, type ConnectionStore } from "./store.ts";

/**
 * saker.fit as the OAuth 2.1 authorization server for assistant MCP clients.
 * The athlete signs in with their normal Saker account and approves a consent
 * page; the assistant receives only opaque saker.fit tokens that are useful at
 * /mcp and nowhere else. No Supabase or Saker API credential leaves this site.
 * See sakerpro-android docs/architecture/CONNECT_AI_SAKER_SIGN_IN.md.
 */
export const ACCESS_SECONDS = 3600;
export const REFRESH_SECONDS = 30 * 86400;
export const CODE_SECONDS = 600;
export const REQUEST_SECONDS = 600;
/** Unused registrations expire after a day; consent makes a client permanent. */
const CLIENT_SECONDS = 86400;
/** Per source address: registrations per minute and per day, authorization requests per minute. */
export const REGISTER_PER_MINUTE = 10;
export const REGISTER_PER_DAY = 50;
export const AUTHORIZE_PER_SOURCE_MINUTE = 30;
/**
 * Authorization requests one registered client may start per minute from one
 * source. Counted per client and source, so callers elsewhere cannot use up a
 * client's allowance for everyone (client ids are public in every URL).
 */
export const AUTHORIZE_PER_CLIENT_MINUTE = 30;
/** Without a trusted source (off Vercel), one client-wide count is the only brake. */
export const AUTHORIZE_PER_CLIENT_UNATTRIBUTED_MINUTE = 60;
/**
 * Revocation requests per minute: per trusted source, and one shared count
 * when there is none (off Vercel). Charged before the client is authenticated,
 * so failed client authentication counts too.
 */
export const REVOKE_PER_SOURCE_MINUTE = 30;
export const REVOKE_UNATTRIBUTED_MINUTE = 120;
/**
 * Failed client authentications at /oauth/token per claimed client and source
 * (one shared source when there is none) within TOKEN_AUTH_FAILURE_WINDOW
 * seconds. Past it, that client is refused from that source until the window
 * ends; successful requests are never counted.
 */
export const TOKEN_AUTH_FAILURES = 20;
export const TOKEN_AUTH_FAILURE_WINDOW = 600;
const AUTH_METHODS = ["none", "client_secret_post", "client_secret_basic"] as const;
type AuthMethod = (typeof AUTH_METHODS)[number];
const RANDOM = /^[A-Za-z0-9_-]{43}$/;
const familyNames = Object.keys(ASSISTANT_FAMILIES) as [AssistantFamily, ...AssistantFamily[]];

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const random = (prefix = "") => prefix + randomBytes(32).toString("base64url");
const tokenPart = (value: string, prefix: string) =>
  value.startsWith(prefix) && RANDOM.test(value.slice(prefix.length));
/** The athlete's own Saker account is the identity; one connection per (account, client). */
export const sakerIdentity = (c: Pick<ConnectConfig, "origin">, owner: string) =>
  identityKey(c.origin + "/oauth", owner);
export const isSakerAccessToken = (bearer: string) => tokenPart(bearer, "sk_at_");

const clientSchema = z.strictObject({
  client_id: z.string().regex(/^sk_client_[A-Za-z0-9_-]{43}$/),
  client_name: z.string().max(80),
  family: z.enum(familyNames),
  host: z.string().max(253),
  redirect_uris: z.array(z.string().max(2048)).min(1).max(20),
  token_endpoint_auth_method: z.enum(AUTH_METHODS),
  secret_hash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  created_at: z.number().int(),
});
export type OAuthClient = z.infer<typeof clientSchema>;
const requestSchema = z.strictObject({
  client_id: z.string(),
  redirect_uri: z.string().max(2048),
  code_challenge: z.string().regex(RANDOM),
  state: z.string().max(1024).optional(),
  scopes: z.array(z.enum(PERMISSIONS)),
  created_at: z.number().int(),
  /** SHA-256 of the browser-binding cookie set by /oauth/authorize. */
  binding: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});
export type AuthorizationRequest = z.infer<typeof requestSchema>;
const codeSchema = z.strictObject({
  client_id: z.string(),
  redirect_uri: z.string(),
  code_challenge: z.string().regex(RANDOM),
  connection_id: z.uuid(),
  scopes: z.array(z.enum(PERMISSIONS)),
});
const tokenSchema = z.strictObject({
  c: z.uuid(),
  f: z.string().regex(RANDOM),
  client_id: z.string(),
  scopes: z.array(z.enum(PERMISSIONS)),
  iat: z.number().int(),
  exp: z.number().int(),
});
/** Plain connection and family IDs let Redis scripts check the live grant; the sealed part is authoritative. */
const storedToken = z.strictObject({ c: z.uuid(), f: z.string().regex(RANDOM), s: z.string().max(4096) });
/** A rotated-out refresh token remembers its issuing client, so only that client's reuse ends the family. */
const usedToken = z.strictObject({ c: z.uuid(), f: z.string().regex(RANDOM), client_id: z.string() });

const noStore = { "Cache-Control": "no-store", Pragma: "no-cache" };
/** Token-style endpoints carry no cookies, so browser-based MCP clients may call them. */
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
export const preflight = () =>
  new Response(null, { status: 204, headers: { ...cors, "Access-Control-Max-Age": "600" } });
export function oauthError(status: number, error: string, description?: string, extra: Record<string, string> = {}) {
  return Response.json(
    { error, ...(description ? { error_description: description } : {}) },
    { status, headers: { ...noStore, ...cors, ...extra } },
  );
}
const unavailable = () => oauthError(503, "temporarily_unavailable", undefined, { "Retry-After": "15" });

export function authorizationMetadata(c: ConnectConfig, scopes: readonly string[]) {
  const base = c.origin;
  return {
    issuer: base,
    authorization_endpoint: base + "/oauth/authorize",
    token_endpoint: base + "/oauth/token",
    registration_endpoint: base + "/oauth/register",
    revocation_endpoint: base + "/oauth/revoke",
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: [...AUTH_METHODS],
    revocation_endpoint_auth_methods_supported: [...AUTH_METHODS],
    scopes_supported: [...scopes],
    authorization_response_iss_parameter_supported: true,
    service_documentation: connectionOrigin(c) + "/connect-ai",
  };
}

async function readText(request: Request, limit: number) {
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit)) throw new RangeError("Body limit");
  if (request.headers.has("content-encoding")) throw new RangeError("Encoded body");
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new RangeError("Body limit");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size));
}

export async function getClient(store: ConnectionStore, id: string): Promise<OAuthClient | null> {
  if (!/^sk_client_[A-Za-z0-9_-]{43}$/.test(id)) return null;
  const value = await store.get<unknown>(store.key("oauth-client", id));
  if (value === null) return null;
  const client = clientSchema.parse(value);
  if (client.client_id !== id) throw new Error("Invalid stored client identity");
  return client;
}

const registration = z.looseObject({
  redirect_uris: z.array(z.string().max(2048)).min(1).max(20),
  client_name: z.string().max(512).optional(),
  token_endpoint_auth_method: z.string().max(64).optional(),
  grant_types: z.array(z.string().max(64)).max(8).optional(),
  response_types: z.array(z.string().max(64)).max(8).optional(),
});

/**
 * RFC 7591 dynamic registration. Every redirect URI must belong to one assistant
 * family (ChatGPT, Claude, or loopback), so a look-alike site cannot register a
 * client that sends the consent result to itself.
 */
export async function register(c: ConnectConfig, store: ConnectionStore, request: Request, ingress: string | null) {
  try {
    // A Redis failure throws to the 503 below: registration fails closed.
    // Off Vercel (development, tests) there is no trusted source address, so
    // every caller shares one wider bucket.
    const source = ingress ? "register:" + ingress : "register:unattributed";
    const shared = ingress ? 1 : 6;
    if (!(await store.withinLimit(source, REGISTER_PER_MINUTE * shared, 60)))
      return oauthError(429, "slow_down", "Too many registrations. Try again in a minute.", { "Retry-After": "60" });
    if (!(await store.withinLimit(source, ingress ? REGISTER_PER_DAY : REGISTER_PER_DAY * 24, 86400)))
      return oauthError(429, "slow_down", "Too many registrations today. Try again tomorrow.", { "Retry-After": "3600" });
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? ""))
      return oauthError(400, "invalid_client_metadata", "Send client metadata as JSON.");
    let body: unknown;
    try { body = JSON.parse(await readText(request, 16384)); }
    catch { return oauthError(400, "invalid_client_metadata", "The client metadata is not valid JSON."); }
    const parsed = registration.safeParse(body);
    if (!parsed.success) return oauthError(400, "invalid_client_metadata", "redirect_uris is required.");
    const metadata = parsed.data;
    const redirects = classifyRedirects(metadata.redirect_uris);
    if (!redirects)
      return oauthError(
        400,
        "invalid_redirect_uri",
        "Redirect URIs must all be the standard ChatGPT or Claude connector callback, or a local loopback address.",
      );
    // RFC 7591 default; most MCP clients ask for "none" and use PKCE alone.
    const method = (metadata.token_endpoint_auth_method ?? "client_secret_basic") as AuthMethod;
    if (!AUTH_METHODS.includes(method))
      return oauthError(400, "invalid_client_metadata", "Unsupported token_endpoint_auth_method.");
    if ((metadata.grant_types ?? []).some((g) => g !== "authorization_code" && g !== "refresh_token") ||
        (metadata.grant_types && !metadata.grant_types.includes("authorization_code")) ||
        (metadata.response_types ?? []).some((r) => r !== "code"))
      return oauthError(400, "invalid_client_metadata", "Only the authorization code flow is supported.");
    const secret = method === "none" ? undefined : random("sk_secret_");
    const client: OAuthClient = {
      client_id: random("sk_client_"),
      client_name: displayName(metadata.client_name),
      family: redirects.family,
      host: redirects.host,
      redirect_uris: [...metadata.redirect_uris],
      token_endpoint_auth_method: method,
      ...(secret ? { secret_hash: digest(secret) } : {}),
      created_at: Math.floor(Date.now() / 1000),
    };
    await store.command(["SET", store.key("oauth-client", client.client_id), JSON.stringify(client), "EX", CLIENT_SECONDS, "NX"]);
    return Response.json(
      {
        client_id: client.client_id,
        client_id_issued_at: client.created_at,
        ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
        client_name: client.client_name,
        redirect_uris: client.redirect_uris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: method,
      },
      { status: 201, headers: { ...noStore, ...cors } },
    );
  } catch {
    return unavailable();
  }
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
/** Client and redirect problems are never redirected to the unverified URI. */
export function errorPage(status: number, message: string) {
  return new Response(
    "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><title>Saker</title></head>" +
      "<body style=\"font-family:system-ui,sans-serif;background:#080d14;color:#e2e8f0;padding:3rem 1.5rem;max-width:36rem;margin:auto\">" +
      "<h1 style=\"font-size:1.5rem\">Saker could not connect this assistant</h1><p>" + escapeHtml(message) + "</p></body></html>",
    { status, headers: { ...noStore, "Content-Type": "text/html; charset=utf-8", "Referrer-Policy": "no-referrer" } },
  );
}
function redirectTo(target: string, params: Record<string, string | undefined>, status = 302) {
  const url = new URL(target);
  for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, value);
  return new Response(null, { status, headers: { ...noStore, Location: url.href, "Referrer-Policy": "no-referrer" } });
}

/** Saker permissions named in an OAuth scope string; other values (openid, offline_access) are ignored. */
export function requestedScopes(scope: string | null): Permission[] {
  const asked = (scope ?? "").split(" ").filter(Boolean);
  return PERMISSIONS.filter((p) => asked.includes(p));
}

/**
 * The cookie that ties an authorization request to the browser that started
 * it. A consent link copied to another browser, or sent to someone else, finds
 * no cookie and is refused. The cookie must reach the consent origin too, so
 * when the two hosts differ it is scoped to the parent of the pair. Returns
 * null only when the hosts share no parent (no binding is then possible).
 */
export function requestBindingCookie(c: ConnectConfig, requestId: string) {
  const issuer = new URL(c.origin).hostname;
  const consent = new URL(connectionOrigin(c)).hostname;
  const suffix = digest("oauth-request:" + requestId).slice(0, 24);
  if (issuer === consent) return { name: "__Host-saker-oauth-" + suffix, domain: null as string | null };
  const [shorter, longer] = issuer.length <= consent.length ? [issuer, consent] : [consent, issuer];
  if (!longer.endsWith("." + shorter)) return null;
  return { name: "__Secure-saker-oauth-" + suffix, domain: shorter };
}
function bindingCookieHeader(cookie: { name: string; domain: string | null }, value: string, maxAge: number) {
  return (
    cookie.name + "=" + value + "; Path=/; Max-Age=" + maxAge + "; HttpOnly; Secure; SameSite=Lax" +
    (cookie.domain ? "; Domain=" + cookie.domain : "")
  );
}
/** Set-Cookie that removes a request's binding once the athlete has decided. */
export function clearRequestBinding(c: ConnectConfig, requestId: string) {
  if (!RANDOM.test(requestId)) return null;
  const cookie = requestBindingCookie(c, requestId);
  return cookie ? bindingCookieHeader(cookie, "", 0) : null;
}
/** The binding cookie's value for a request, read from a Cookie header. */
export function readRequestBinding(c: ConnectConfig, requestId: string, cookieHeader: string | null) {
  if (!RANDOM.test(requestId)) return null;
  const cookie = requestBindingCookie(c, requestId);
  if (!cookie) return null;
  for (const part of (cookieHeader ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === cookie.name) return part.slice(eq + 1).trim();
  }
  return null;
}

/** GET /oauth/authorize: validate, save the request briefly, and send the athlete to the consent page. */
export async function authorize(c: ConnectConfig, store: ConnectionStore, url: URL, ingress: string | null = null) {
  const p = url.searchParams;
  const single = ["response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state", "scope", "resource"];
  try {
    // Each request stores a record for 10 minutes; a Redis failure throws to
    // the 503 below, so authorization fails closed.
    if (ingress && !(await store.withinLimit("authorize:" + ingress, AUTHORIZE_PER_SOURCE_MINUTE, 60)))
      return errorPage(429, "Too many sign-in attempts from this network. Wait a minute, then connect again from your assistant.");
    const client = await getClient(store, p.get("client_id") ?? "");
    if (!client || p.getAll("client_id").length !== 1)
      return errorPage(400, "This assistant is not registered with Saker. Remove Saker from the assistant, add it again, and retry.");
    const clientKey = "authorize-client:" + client.client_id + (ingress ? ":" + ingress : "");
    if (!(await store.withinLimit(clientKey, ingress ? AUTHORIZE_PER_CLIENT_MINUTE : AUTHORIZE_PER_CLIENT_UNATTRIBUTED_MINUTE, 60)))
      return errorPage(429, "This assistant is starting too many sign-ins. Wait a minute, then connect again.");
    const requested = p.get("redirect_uri");
    const redirectUri = requested ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : null);
    if (!redirectUri || p.getAll("redirect_uri").length > 1 || !client.redirect_uris.includes(redirectUri))
      return errorPage(400, "The assistant sent an unregistered return address, so Saker stopped here.");
    // Clients registered before callbacks were pinned may hold a return address
    // that registration now refuses; never send a code there.
    if (classifyRedirects([redirectUri])?.family !== client.family)
      return errorPage(400, "This assistant returns to an address Saker no longer accepts. Remove Saker from the assistant, add it again, and retry.");
    const state = p.get("state") ?? undefined;
    const fail = (error: string, description: string) =>
      redirectTo(redirectUri, { error, error_description: description, state, iss: c.origin });
    if (single.some((key) => p.getAll(key).length > 1)) return fail("invalid_request", "Repeated parameter.");
    if (p.get("response_type") !== "code") return fail("unsupported_response_type", "Only code is supported.");
    if (p.get("code_challenge_method") !== "S256" || !RANDOM.test(p.get("code_challenge") ?? ""))
      return fail("invalid_request", "PKCE with S256 is required.");
    if (state !== undefined && state.length > 1024) return fail("invalid_request", "state is too long.");
    if (p.has("resource") && p.get("resource") !== resource(c)) return fail("invalid_target", "Unknown resource.");
    const id = random();
    const cookie = requestBindingCookie(c, id);
    const binding = cookie ? random() : null;
    const saved: AuthorizationRequest = {
      client_id: client.client_id,
      redirect_uri: redirectUri,
      code_challenge: p.get("code_challenge")!,
      ...(state !== undefined ? { state } : {}),
      scopes: requestedScopes(p.get("scope")),
      created_at: Math.floor(Date.now() / 1000),
      ...(binding ? { binding: digest(binding) } : {}),
    };
    await store.command(["SET", store.key("oauth-request", id), JSON.stringify(store.seal(saved)), "EX", REQUEST_SECONDS, "NX"]);
    const consent = new URL("/oauth/consent", connectionOrigin(c));
    consent.searchParams.set("request", id);
    const response = redirectTo(consent.href, {});
    if (cookie && binding) response.headers.append("Set-Cookie", bindingCookieHeader(cookie, binding, REQUEST_SECONDS));
    return response;
  } catch {
    return errorPage(503, "Saker is temporarily unavailable. Wait a minute, then connect again from your assistant.");
  }
}

/** Thrown when a live request is opened in a browser other than the one that started it. */
export class RequestNotBound extends Error {}

/**
 * The saved request, if it is live and `binding` is the cookie value set in the
 * browser that started it. A request without a recorded binding (hosts that
 * share no parent) is accepted as before.
 */
export async function loadRequest(store: ConnectionStore, id: string, binding: string | null) {
  if (!RANDOM.test(id)) return null;
  const raw = await store.get<string>(store.key("oauth-request", id));
  if (raw === null) return null;
  const saved = requestSchema.parse(store.unseal(raw));
  if (saved.binding !== undefined) {
    const given = Buffer.from(digest(binding ?? ""), "hex");
    if (!binding || !RANDOM.test(binding) || !timingSafeEqual(given, Buffer.from(saved.binding, "hex")))
      throw new RequestNotBound();
  }
  const client = await getClient(store, saved.client_id);
  return client && client.redirect_uris.includes(saved.redirect_uri) ? { request: saved, client } : null;
}

/** First-party backend grant operations, performed with the athlete's own Saker session. */
export interface GrantOperations {
  create(permissions: Permission[]): Promise<{ id: string; permissions: Permission[] }>;
  remove(id: string): Promise<void>;
}
export class RequestExpired extends Error {}

/** The permissions consent grants: the training read bundle plus each available opt-in the athlete checked. */
export function consentedPermissions(chosen: readonly string[], available: readonly string[]): Permission[] {
  return PERMISSIONS.filter(
    (p) => (BASE_READ_SCOPES as readonly string[]).includes(p) || (chosen.includes(p) && available.includes(p)),
  );
}

/**
 * Approve: create a fresh backend grant (new opaque subject), bind it to this
 * client, and return the assistant redirect carrying a single-use code. An
 * earlier live connection for the same account and client is revoked first;
 * changed permissions always mean a new subject.
 */
export async function approve(
  c: ConnectConfig,
  store: ConnectionStore,
  grants: GrantOperations,
  input: { requestId: string; owner: string; permissions: Permission[]; binding: string | null },
) {
  const loaded = await loadRequest(store, input.requestId, input.binding);
  if (!loaded) throw new RequestExpired();
  const { request, client } = loaded;
  const identity = sakerIdentity(c, input.owner);
  const existing = await store.resolve(identity, client.client_id);
  if (existing && !existing.revoked) {
    if (existing.owner !== input.owner) throw new AccessDenied(403);
    await grants.remove(existing.id);
    await store.revoke(existing.id, input.owner);
  }
  const created = await grants.create(input.permissions);
  let bound = false;
  try {
    bound = await store.bind({
      id: created.id,
      owner: input.owner,
      identity,
      clientId: client.client_id,
      permissions: created.permissions,
      createdAt: Math.floor(Date.now() / 1000),
      revoked: false,
      clientName: client.client_name,
      clientHost: client.host,
      authority: "saker",
    });
  } finally {
    // An ambiguous storage failure must not leave a usable orphaned delegation.
    if (!bound) {
      await grants.remove(created.id);
      await store.revoke(created.id, input.owner);
    }
  }
  if (!bound) throw new AccessDenied(403);
  const code = random("sk_code_");
  await store.command([
    "SET",
    store.key("oauth-code", digest(code)),
    JSON.stringify(store.seal({
      client_id: client.client_id,
      redirect_uri: request.redirect_uri,
      code_challenge: request.code_challenge,
      connection_id: created.id,
      scopes: created.permissions,
    } satisfies z.infer<typeof codeSchema>)),
    "EX",
    CODE_SECONDS,
    "NX",
  ]);
  await store.command(["PERSIST", store.key("oauth-client", client.client_id)]);
  await store.command(["DEL", store.key("oauth-request", input.requestId)]);
  return redirectTo(request.redirect_uri, { code, state: request.state, iss: c.origin }, 303);
}

export async function deny(c: ConnectConfig, store: ConnectionStore, requestId: string, binding: string | null) {
  const loaded = await loadRequest(store, requestId, binding);
  if (!loaded) throw new RequestExpired();
  await store.command(["DEL", store.key("oauth-request", requestId)]);
  return redirectTo(loaded.request.redirect_uri, {
    error: "access_denied",
    error_description: "The athlete declined access.",
    state: loaded.request.state,
    iss: c.origin,
  }, 303);
}

/** Kill every token of a connection at once: tokens are valid only while their family is the live grant. */
export async function revokeConnectionTokens(store: ConnectionStore, connectionId: string) {
  await store.command(["DEL", store.key("oauth-grant", connectionId)]);
}
/**
 * Sign out everywhere (OPC-01): end every saker.fit token family of one
 * account's connections and mark the stored connections revoked. The ids come
 * from the account's own connection list in the database (the backend list or
 * `admin_account_ai_connections`), never from a scan. A stored connection that
 * belongs to another owner is left alone; a missing or retired record only has
 * its grant family dropped. Returns how many families were ended.
 */
export async function revokeOwnerGrantFamilies(store: ConnectionStore, owner: string, connectionIds: readonly string[]) {
  const lua =
    "local raw = redis.call('GET', KEYS[1])\nif raw then\n local c = cjson.decode(raw)\n if c.owner ~= nil and c.owner ~= ARGV[1] then return 0 end\n if c.owner == ARGV[1] and not c.revoked then c.revoked = true redis.call('SET', KEYS[1], cjson.encode(c)) end\nend\nredis.call('DEL', KEYS[2])\nreturn 1";
  const owned = z.uuid().parse(owner);
  let ended = 0;
  for (const id of new Set(connectionIds)) {
    if (!z.uuid().safeParse(id).success) continue;
    const result = await store.command(["EVAL", lua, 2, store.key("connection", id), store.key("oauth-grant", id), owned]);
    if (result === 1) ended += 1;
  }
  return ended;
}
export async function hasLiveGrant(store: ConnectionStore, connectionId: string) {
  return (await store.command(["EXISTS", store.key("oauth-grant", connectionId)])) === 1;
}

class ClientRejected extends Error {}
function authenticateClient(client: OAuthClient, form: URLSearchParams, basic: { id: string; secret: string } | null) {
  if (client.token_endpoint_auth_method === "none") return;
  const secret = client.token_endpoint_auth_method === "client_secret_basic" ? basic?.secret : form.get("client_secret");
  if (!secret || !client.secret_hash) throw new ClientRejected();
  const given = Buffer.from(digest(secret), "hex");
  if (!timingSafeEqual(given, Buffer.from(client.secret_hash, "hex"))) throw new ClientRejected();
}
function basicCredentials(header: string | null) {
  const match = /^Basic ([A-Za-z0-9+/=]{1,2048})$/i.exec(header ?? "");
  if (!match) return null;
  const decoded = Buffer.from(match[1], "base64").toString("utf8");
  const colon = decoded.indexOf(":");
  if (colon < 1) return null;
  try {
    return { id: decodeURIComponent(decoded.slice(0, colon)), secret: decodeURIComponent(decoded.slice(colon + 1)) };
  } catch {
    return null;
  }
}

async function mintPair(store: ConnectionStore, connectionId: string, family: string, clientId: string, scopes: Permission[]) {
  const now = Math.floor(Date.now() / 1000);
  const access = random("sk_at_");
  const refresh = random("sk_rt_");
  const value = (exp: number) =>
    JSON.stringify({ c: connectionId, f: family, s: store.seal({ c: connectionId, f: family, client_id: clientId, scopes, iat: now, exp }) });
  return {
    access,
    refresh,
    accessKey: store.key("oauth-at", digest(access)),
    refreshKey: store.key("oauth-rt", digest(refresh)),
    accessValue: value(now + ACCESS_SECONDS),
    refreshValue: value(now + REFRESH_SECONDS),
    body: {
      access_token: access,
      token_type: "Bearer",
      expires_in: ACCESS_SECONDS,
      refresh_token: refresh,
      scope: scopes.join(" "),
    },
  };
}
const tokenResponse = (body: Record<string, unknown>) => Response.json(body, { headers: { ...noStore, ...cors } });
// A token is minted only for a live, saker-issued connection of exactly this client.
const LIVE = "local raw=redis.call('GET',KEYS[1])\nif not raw then return 0 end\nlocal c=cjson.decode(raw)\nif c.revoked or c.clientId~=ARGV[1] or c.authority~='saker' then return 0 end\n";
const EXCHANGE = LIVE + "if not redis.call('SET',KEYS[2],ARGV[2],'NX','EX',ARGV[6]) then return 0 end\nredis.call('SET',KEYS[3],ARGV[3],'EX',ARGV[4])\nredis.call('SET',KEYS[4],ARGV[5],'EX',ARGV[6])\nredis.call('SADD',KEYS[5],KEYS[2])\nredis.call('SET',KEYS[6],ARGV[7],'EX',ARGV[4])\nreturn 1";
const ROTATE = LIVE + "if redis.call('GET',KEYS[2])~=ARGV[2] then return 0 end\nif redis.call('GET',KEYS[6])~=ARGV[7] then return 0 end\nredis.call('DEL',KEYS[6])\nredis.call('SET',KEYS[7],ARGV[8],'EX',ARGV[6])\nredis.call('SET',KEYS[3],ARGV[3],'EX',ARGV[4])\nredis.call('SET',KEYS[4],ARGV[5],'EX',ARGV[6])\nredis.call('EXPIRE',KEYS[2],ARGV[6])\nreturn 1";
// A refresh token presented again after rotation ends its whole family (OAuth 2.1 section 4.3.1).
const END_FAMILY = "if redis.call('GET',KEYS[1])==ARGV[1] then redis.call('DEL',KEYS[1]) end\nreturn 1";

/** Ends the grant a spent code or refresh token led to, if this client was the one that spent it. */
async function endFamilyOfSpent(store: ConnectionStore, spentKey: string, clientId: string) {
  const used = await store.command(["GET", spentKey]);
  if (typeof used !== "string") return;
  const prior = usedToken.parse(JSON.parse(used));
  // Another client presenting the token proves nothing about the issuing client; leave its family alone.
  if (prior.client_id === clientId)
    await store.command(["EVAL", END_FAMILY, 1, store.key("oauth-grant", prior.c), prior.f]);
}

async function readForm(request: Request) {
  if (!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) return null;
  const form = new URLSearchParams(await readText(request, 8192));
  for (const key of new Set(form.keys())) if (form.getAll(key).length > 1) return null;
  return form;
}
async function formClient(store: ConnectionStore, request: Request, form: URLSearchParams) {
  const basic = basicCredentials(request.headers.get("authorization"));
  const id = form.get("client_id") ?? basic?.id ?? "";
  if (basic && form.has("client_id") && basic.id !== form.get("client_id")) throw new ClientRejected();
  const client = await getClient(store, id);
  if (!client) throw new ClientRejected();
  authenticateClient(client, form, basic);
  return client;
}

/** POST /oauth/token: authorization_code (PKCE S256) and rotating refresh_token grants. */
export async function token(c: ConnectConfig, store: ConnectionStore, request: Request, ingress: string | null = null) {
  let failureKey: string | null = null;
  try {
    let form: URLSearchParams | null;
    try { form = await readForm(request); }
    catch { return oauthError(400, "invalid_request", "Malformed request body."); }
    if (!form) return oauthError(400, "invalid_request", "Send a form-encoded request without repeated parameters.");
    const claimed = form.get("client_id") ?? basicCredentials(request.headers.get("authorization"))?.id ?? "";
    failureKey = "token-auth-failed:" + digest(claimed) + ":" + (ingress ?? "unattributed");
    if (await store.limitReached(failureKey, TOKEN_AUTH_FAILURES, TOKEN_AUTH_FAILURE_WINDOW))
      return oauthError(429, "slow_down", undefined, { "Retry-After": String(TOKEN_AUTH_FAILURE_WINDOW) });
    const client = await formClient(store, request, form);
    if (!(await store.rateLimit("oauth-token:" + client.client_id)))
      return oauthError(429, "slow_down", undefined, { "Retry-After": "60" });
    if (form.has("resource") && form.get("resource") !== resource(c)) return oauthError(400, "invalid_target");
    const grant = form.get("grant_type");
    if (grant === "authorization_code") {
      const code = form.get("code") ?? "";
      const verifier = form.get("code_verifier") ?? "";
      if (!tokenPart(code, "sk_code_") || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier))
        return oauthError(400, "invalid_grant");
      const raw = await store.command(["GETDEL", store.key("oauth-code", digest(code))]);
      const usedKey = store.key("oauth-code-used", digest(code));
      if (typeof raw !== "string") {
        // A code used twice may have been stolen: what it gave out ends too (OAuth 2.1 section 4.1.3).
        await endFamilyOfSpent(store, usedKey, client.client_id);
        return oauthError(400, "invalid_grant");
      }
      const saved = codeSchema.parse(store.unseal(JSON.parse(raw)));
      const challenge = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
      if (
        saved.client_id !== client.client_id ||
        (form.has("redirect_uri") && form.get("redirect_uri") !== saved.redirect_uri) ||
        challenge.length !== saved.code_challenge.length ||
        !timingSafeEqual(challenge, Buffer.from(saved.code_challenge))
      )
        return oauthError(400, "invalid_grant");
      const family = random();
      const pair = await mintPair(store, saved.connection_id, family, client.client_id, saved.scopes);
      const minted = await store.command([
        "EVAL", EXCHANGE, 6,
        store.key("connection", saved.connection_id), store.key("oauth-grant", saved.connection_id),
        pair.accessKey, pair.refreshKey, store.key("content", saved.connection_id), usedKey,
        client.client_id, family, pair.accessValue, ACCESS_SECONDS, pair.refreshValue, REFRESH_SECONDS,
        JSON.stringify({ c: saved.connection_id, f: family, client_id: client.client_id }),
      ]);
      return minted === 1 ? tokenResponse(pair.body) : oauthError(400, "invalid_grant");
    }
    if (grant === "refresh_token") {
      const refresh = form.get("refresh_token") ?? "";
      if (!tokenPart(refresh, "sk_rt_")) return oauthError(400, "invalid_grant");
      const key = store.key("oauth-rt", digest(refresh));
      const usedKey = store.key("oauth-rt-used", digest(refresh));
      const raw = await store.command(["GET", key]);
      if (typeof raw !== "string") {
        await endFamilyOfSpent(store, usedKey, client.client_id);
        return oauthError(400, "invalid_grant");
      }
      const outer = storedToken.parse(JSON.parse(raw));
      const saved = tokenSchema.parse(store.unseal(outer.s));
      const now = Math.floor(Date.now() / 1000);
      if (saved.c !== outer.c || saved.f !== outer.f || saved.client_id !== client.client_id || saved.exp <= now)
        return oauthError(400, "invalid_grant");
      let scopes = saved.scopes;
      if (form.has("scope")) {
        const asked = (form.get("scope") ?? "").split(" ").filter(Boolean);
        if (asked.some((s) => !(saved.scopes as string[]).includes(s))) return oauthError(400, "invalid_scope");
        scopes = saved.scopes.filter((s) => asked.includes(s));
      }
      const pair = await mintPair(store, saved.c, saved.f, client.client_id, scopes);
      const rotated = await store.command([
        "EVAL", ROTATE, 7,
        store.key("connection", saved.c), store.key("oauth-grant", saved.c),
        pair.accessKey, pair.refreshKey, store.key("content", saved.c), key, usedKey,
        client.client_id, saved.f, pair.accessValue, ACCESS_SECONDS, pair.refreshValue, REFRESH_SECONDS,
        raw, JSON.stringify({ c: saved.c, f: saved.f, client_id: client.client_id }),
      ]);
      return rotated === 1 ? tokenResponse(pair.body) : oauthError(400, "invalid_grant");
    }
    return oauthError(400, "unsupported_grant_type");
  } catch (error) {
    if (error instanceof ClientRejected) {
      // Meter the failure; a store outage answers 503 like every other limit.
      try { if (failureKey) await store.withinLimit(failureKey, TOKEN_AUTH_FAILURES, TOKEN_AUTH_FAILURE_WINDOW); }
      catch { return unavailable(); }
      return oauthError(401, "invalid_client", undefined, { "WWW-Authenticate": 'Basic realm="saker"' });
    }
    return unavailable();
  }
}

/** POST /oauth/revoke (RFC 7009): always 200; revoking a refresh token ends its family. */
export async function revoke(store: ConnectionStore, request: Request, ingress: string | null = null) {
  try {
    const source = ingress ? "revoke:" + ingress : "revoke:unattributed";
    if (!(await store.withinLimit(source, ingress ? REVOKE_PER_SOURCE_MINUTE : REVOKE_UNATTRIBUTED_MINUTE, 60)))
      return oauthError(429, "slow_down", undefined, { "Retry-After": "60" });
    let form: URLSearchParams | null;
    try { form = await readForm(request); }
    catch { return oauthError(400, "invalid_request"); }
    if (!form) return oauthError(400, "invalid_request");
    const client = await formClient(store, request, form);
    const value = form.get("token") ?? "";
    const kind = tokenPart(value, "sk_rt_") ? "oauth-rt" : tokenPart(value, "sk_at_") ? "oauth-at" : null;
    if (kind) {
      const key = store.key(kind, digest(value));
      const raw = await store.command(["GET", key]);
      if (typeof raw === "string") {
        const outer = storedToken.parse(JSON.parse(raw));
        const saved = tokenSchema.parse(store.unseal(outer.s));
        if (saved.client_id === client.client_id) {
          await store.command(["DEL", key]);
          if (kind === "oauth-rt") await store.command(["EVAL", END_FAMILY, 1, store.key("oauth-grant", outer.c), outer.f]);
        }
      } else if (kind === "oauth-rt") {
        // An older refresh token of the same grant: the person still wants the access gone.
        await endFamilyOfSpent(store, store.key("oauth-rt-used", digest(value)), client.client_id);
      }
    }
    return new Response(null, { status: 200, headers: { ...noStore, ...cors } });
  } catch (error) {
    if (error instanceof ClientRejected) return oauthError(401, "invalid_client");
    return unavailable();
  }
}

/** A verified saker.fit access token; the caller still checks the live connection and backend grant. */
export async function verifyAccessToken(store: ConnectionStore, bearer: string, signal?: AbortSignal) {
  if (!isSakerAccessToken(bearer)) throw new AccessDenied(401);
  const raw = await store.command(["GET", store.key("oauth-at", digest(bearer))], signal);
  if (typeof raw !== "string") throw new AccessDenied(401);
  const outer = storedToken.parse(JSON.parse(raw));
  const family = await store.command(["GET", store.key("oauth-grant", outer.c)], signal);
  if (family !== outer.f) throw new AccessDenied(401);
  const saved = tokenSchema.parse(store.unseal(outer.s));
  if (saved.c !== outer.c || saved.f !== outer.f || saved.exp <= Date.now() / 1000) throw new AccessDenied(401);
  return { connectionId: saved.c, clientId: saved.client_id, scopes: saved.scopes, issuedAt: saved.iat, expiresAt: saved.exp };
}
