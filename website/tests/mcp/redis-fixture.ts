import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { createClient } from "redis";
import { generateKeyPair, exportJWK, createLocalJWKSet, jwtVerify, SignJWT } from "jose";
import { ConnectionStore, identityKey, type Connection } from "../../lib/connect-ai/store.ts";
import type { Auth0Config } from "../../lib/connect-ai/identity.ts";
import { PERMISSIONS, type ConnectConfig } from "../../lib/connect-ai/config.ts";
import { accountA, instanceId } from "./fixtures.ts";

/** Real Redis (via a REST shim), Auth0-style tokens and a dynamic-registration config. */
export const NOW = () => Math.floor(Date.now() / 1000);
export async function setup(t: TestContext) {
  const redis = createClient({ url: process.env.CONNECT_AI_TEST_REDIS_URL ?? "redis://127.0.0.1:6391" });
  redis.on("error", () => {});
  await redis.connect();
  const rest = createServer((req, res) => {
    void (async () => {
      let body = "";
      for await (const part of req) body += part.toString();
      if (req.headers.authorization !== "Bearer test-store-only") { res.writeHead(401).end(); return; }
      try {
        const result = await redis.sendCommand(JSON.parse(body).map(String));
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ result }));
      } catch { res.writeHead(503).end(); }
    })();
  });
  rest.listen(0, "127.0.0.1");
  await once(rest, "listening");
  const oauth = await generateKeyPair("RS256");
  const signing = await generateKeyPair("ES256", { extractable: true });
  const c: Auth0Config = {
    authorizationServer: "auth0",
    origin: "https://saker.example",
    apiOrigin: "https://api.saker.example",
    apiBase: "https://api.saker.example/api/v1",
    instanceId,
    primaryIssuer: "https://primary.example/auth/v1",
    oauthIssuer: "https://external.example/",
    linkingClientId: "linking-client",
    linkingClientSecret: "test-secret",
    clients: [{ id: "chatgpt", name: "ChatGPT" }],
    dcr: { managementDomain: "tenant.example", managementClientId: "mgmt", managementClientSecret: "mgmt-secret" },
    signingJwk: { ...(await exportJWK(signing.privateKey)), kid: "test-delegation" } as ConnectConfig["signingJwk"],
    encryptionKey: "cd".repeat(32),
    redisUrl: "http://127.0.0.1:" + (rest.address() as { port: number }).port,
    redisToken: "test-store-only",
  };
  const namespace = randomUUID();
  class Store extends ConnectionStore {
    override key(kind: string, id: string) { return namespace + ":" + super.key(kind, id); }
  }
  const store = new Store(c);
  const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(oauth.publicKey)), kid: "oauth" }] });
  const identity = identityKey(c.oauthIssuer, "immutable-A");
  const token = (claims: Record<string, unknown> = {}, issuedAt = NOW()) =>
    new SignJWT({ sub: "immutable-A", azp: "dyn-chatgpt-1", scope: PERMISSIONS.join(" "), ...claims })
      .setProtectedHeader({ alg: "RS256", kid: "oauth" })
      .setIssuer(c.oauthIssuer)
      .setAudience(c.origin + "/mcp")
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + 300)
      .sign(oauth.privateKey);
  const pending = (family: string, overrides: Partial<Connection> = {}): Connection => ({
    id: randomUUID(),
    owner: accountA,
    identity,
    clientId: "pending:" + family,
    permissions: [...PERMISSIONS],
    createdAt: NOW() - 5,
    revoked: false,
    pendingUntil: NOW() + 1800,
    ...overrides,
  });
  t.after(async () => {
    const found = await redis.keys(namespace + ":*");
    if (found.length) await redis.del(found);
    await redis.close();
    rest.closeAllConnections();
    await new Promise<void>((r) => rest.close(() => r()));
  });
  return { c, store, keys, token, identity, pending, signing };
}

/** Synthetic Saker API on the configured origin: discovery, delegated /me and the changeset endpoints. */
export function fakeApi(t: TestContext, c: ConnectConfig, signing: CryptoKeyPair, options: { capabilities?: string[]; onChange?: (path: string, body: Record<string, unknown>, claims: Record<string, unknown>) => Response | Promise<Response> } = {}) {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof originalFetch>[0], init?: Parameters<typeof originalFetch>[1]) => {
    const url = new URL(String(input));
    if (url.origin !== c.apiOrigin) return originalFetch(input, init);
    calls.push(url.pathname);
    if (url.pathname === "/.well-known/saker" || url.pathname === "/api/v1/instance")
      return Response.json({ discovery_version: 1, instance_id: instanceId, canonical_origin: c.apiOrigin, api_base_uri: c.apiBase, supported_api_versions: [1], auth_issuer: c.primaryIssuer, capabilities: options.capabilities ?? ["profile_read_v1", "weight_read_v1"], minimum_client_version: 1 });
    const { payload } = await jwtVerify(new Headers(init?.headers).get("authorization")!.slice(7), signing.publicKey, { issuer: c.origin + "/connect-ai", audience: c.apiBase });
    if (url.pathname === "/api/v1/me") return Response.json({ id: accountA, instance_id: instanceId, permissions: [...PERMISSIONS] });
    if (options.onChange) return options.onChange(url.pathname, JSON.parse(String(init?.body ?? "{}")), payload);
    return Response.json({ error: { code: "not_found", failure_kind: "permanent", request_id: randomUUID() } }, { status: 404 });
  });
  return calls;
}
