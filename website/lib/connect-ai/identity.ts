import { randomBytes, randomUUID, createHash } from "node:crypto";
import {
  createRemoteJWKSet,
  importJWK,
  jwtVerify,
  SignJWT,
  errors,
  type JWTVerifyGetKey,
} from "jose";
import { z } from "zod";
import { AccessDenied, BASE_READ_SCOPES, RequestRateLimited } from "../mcp/access.ts";
import { delegationIssuer, resource, connectionOrigin, verifiedEmailClaim, isLinkTarget, PERMISSIONS, type ConnectConfig } from "./config.ts";
import type { ClientLookup, RegisteredClient } from "./dcr.ts";
import { ConnectionStore, identityKey, type Connection } from "./store.ts";
import { boundedJson, timeout } from "./http.ts";
export type Auth0Config = ConnectConfig & { oauthIssuer: string; linkingClientId: string; linkingClientSecret: string };
/** The Auth0 settings, which are absent once only saker.fit issues assistant tokens. */
export function auth0(c: ConnectConfig): Auth0Config {
  if (!c.oauthIssuer || !c.linkingClientId || !c.linkingClientSecret) throw new AccessDenied(401);
  return c as Auth0Config;
}
export function providerKeys(config: ConnectConfig): JWTVerifyGetKey {
  if (!config.oauthIssuer) return () => Promise.reject(new AccessDenied(401));
  const c = config as Auth0Config;
  return createRemoteJWKSet(new URL(".well-known/jwks.json", c.oauthIssuer), {
    timeoutDuration: 4000,
    cooldownDuration: 30000,
  });
}
export async function verifyExternal(
  config: ConnectConfig,
  token: string,
  keys: JWTVerifyGetKey,
  lookup?: ClientLookup,
) {
  // Token verification needs only the issuer; the linking client is for beginLink.
  if (!config.oauthIssuer) throw new AccessDenied(401);
  const c = config as Auth0Config;
  try {
    const { payload } = await jwtVerify(token, keys, {
      algorithms: ["RS256"],
      issuer: c.oauthIssuer,
      audience: resource(c),
      requiredClaims: ["sub", "iat", "exp"],
      clockTolerance: 0,
    });
    const clientId = payload.azp ?? payload.client_id;
    const now = Math.floor(Date.now() / 1000);
    if (
      typeof clientId !== "string" ||
      !/^[^\s:]{1,256}$/.test(clientId) ||
      (payload.azp && payload.client_id && payload.azp !== payload.client_id) ||
      typeof payload.sub !== "string" ||
      !payload.sub.length ||
      payload.sub.length > 256 ||
      payload.sub.endsWith("@clients") ||
      !Number.isInteger(payload.iat) ||
      !Number.isInteger(payload.exp) ||
      payload.iat! > now ||
      payload.exp! - payload.iat! > 3600 ||
      (c.requireVerifiedEmail && payload[verifiedEmailClaim(c)] !== true) ||
      typeof payload.scope !== "string"
    )
      throw new InvalidExternalIdentity();
    const identity = identityKey(c.oauthIssuer, payload.sub);
    let registered: RegisteredClient | undefined;
    // Only a verified token may spend a Management API lookup.
    if (!c.clients.some((x) => x.id === clientId)) {
      registered = (await lookup?.(clientId, identity)) ?? undefined;
      if (!registered) throw new InvalidExternalIdentity();
    }
    return {
      identity,
      clientId,
      registered,
      issuedAt: payload.iat!,
      expiresAt: payload.exp!,
      scopes: payload.scope.split(" "),
    };
  } catch (error) {
    // Network/JWKS failures are dependency outages, not evidence of bad identity.
    if (
      error instanceof errors.JOSEError &&
      !(error instanceof errors.JWKSTimeout) &&
      !(error instanceof errors.JWKSInvalid) &&
      !(error instanceof errors.JWKInvalid)
    ) throw new AccessDenied(401);
    if (error instanceof InvalidExternalIdentity) throw new AccessDenied(401);
    if (error instanceof RequestRateLimited) throw error;
    throw new Error("Identity provider temporarily unavailable");
  }
}
class InvalidExternalIdentity extends Error {}
export async function signDelegation(
  c: ConnectConfig,
  connectionId: string,
  approvedPreviewId?: string,
) {
  z.uuid({ version: "v4" }).parse(connectionId);
  if (approvedPreviewId) z.uuid().parse(approvedPreviewId);
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    client_id: "saker_website",
    purpose: "semantic_api",
    ...(approvedPreviewId ? { approved_preview_id: approvedPreviewId } : {}),
  })
    .setProtectedHeader({
      alg: "ES256",
      typ: "saker-delegation+jwt",
      kid: c.signingJwk.kid,
    })
    .setIssuer(delegationIssuer(c))
    .setAudience(c.apiBase)
    .setSubject(connectionId)
    .setIssuedAt(now)
    .setNotBefore(now)
    .setExpirationTime(now + 55)
    .setJti(randomUUID())
    .sign(await importJWK(c.signingJwk, "ES256"));
}
export interface LinkState {
  owner: string;
  clientId: string;
  permissions: Connection["permissions"];
  verifier: string;
  nonce: string;
  redirectUri?: string;
}
/**
 * clientId is a pre-registered client or "pending:<family>", which the first
 * matching dynamically registered client claims. Training reads are one bundle;
 * device health and each write scope are separate opt-ins.
 */
export async function beginLink(
  config: ConnectConfig,
  store: ConnectionStore,
  owner: string,
  clientId: string,
  requested: readonly string[],
) {
  const c = auth0(config);
  if (!isLinkTarget(c, clientId)) throw new AccessDenied(403);
  if (
    requested.length > PERMISSIONS.length ||
    requested.some((p) => !(PERMISSIONS as readonly string[]).includes(p)) ||
    BASE_READ_SCOPES.some((p) => !requested.includes(p))
  )
    throw new AccessDenied(403);
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const nonce = randomBytes(32).toString("base64url");
  const permissions = PERMISSIONS.filter((p) => requested.includes(p)) as Connection["permissions"];
  const redirectUri = connectionOrigin(c) + "/connect-ai/callback";
  const data: LinkState = { owner, clientId, permissions, verifier, nonce, redirectUri };
  await store.command([
    "SET",
    store.key("link", state),
    JSON.stringify(store.seal(data)),
    "EX",
    600,
    "NX",
  ]);
  const url = new URL("authorize", c.oauthIssuer);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: c.linkingClientId,
    redirect_uri: redirectUri,
    scope: "openid",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state,
    nonce,
    prompt: "login",
    max_age: "0",
  }).toString();
  return { state, url: url.href };
}
export class LinkStateUnavailable extends AccessDenied {
  constructor() {
    super(401);
  }
}
export async function finishLinkIdentity(
  config: ConnectConfig,
  store: ConnectionStore,
  input: {
    owner: string;
    state: string;
    cookieState: string;
    code: string;
    callbackOrigin?: string;
  },
  keys: JWTVerifyGetKey,
) {
  const c = auth0(config);
  if (
    !/^[A-Za-z0-9_-]{43}$/.test(input.state) ||
    !input.code ||
    input.code.length > 4096
  )
    throw new AccessDenied(401);
  if (!input.cookieState) throw new LinkStateUnavailable();
  if (input.state !== input.cookieState) throw new AccessDenied(401);
  const raw = await store.command(["GETDEL", store.key("link", input.state)]);
  if (typeof raw !== "string") throw new LinkStateUnavailable();
  const saved = store.unseal<LinkState>(JSON.parse(raw));
  // Missing pin means a pre-rollout ten-minute state, issued on the original site.
  const redirectUri = saved.redirectUri ?? c.origin + "/connect-ai/callback";
  const allowedCallbacks = [c.origin + "/connect-ai/callback", connectionOrigin(c) + "/connect-ai/callback"];
  if (
    saved.owner !== input.owner ||
    !allowedCallbacks.includes(redirectUri) ||
    new URL(redirectUri).origin !== (input.callbackOrigin ?? c.origin) ||
    !isLinkTarget(c, saved.clientId)
  )
    throw new AccessDenied(401);
  const response = await fetch(new URL("oauth/token", c.oauthIssuer), {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    signal: timeout(),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: c.linkingClientId,
      client_secret: c.linkingClientSecret,
      redirect_uri: redirectUri,
      code: input.code,
      code_verifier: saved.verifier,
    }),
  });
  const tokens = z
    .object({ id_token: z.string().max(16384) })
    .parse(await boundedJson(response, 32768));
  const { payload } = await jwtVerify(tokens.id_token, keys, {
    algorithms: ["RS256"],
    issuer: c.oauthIssuer,
    audience: c.linkingClientId,
    requiredClaims: ["sub", "exp", "iat", "nonce", "auth_time"],
    maxTokenAge: "10m",
  });
  if (
    payload.nonce !== saved.nonce ||
    (payload.azp && payload.azp !== c.linkingClientId) ||
    typeof payload.sub !== "string" ||
    !payload.sub ||
    payload.sub.length > 256 ||
    typeof payload.auth_time !== "number" ||
    Math.abs(Date.now() / 1000 - payload.auth_time) > 600
  )
    throw new AccessDenied(401);
  if (c.requireVerifiedEmail && payload[verifiedEmailClaim(c)] !== true) throw new IdentityEmailVerificationRequired();
  return { ...saved, redirectUri, identity: identityKey(c.oauthIssuer, payload.sub) };
}
export class IdentityEmailVerificationRequired extends AccessDenied {
  constructor() { super(401); }
}
