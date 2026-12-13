import assert from "node:assert/strict";
import { test } from "node:test";
import { identityKey } from "../../lib/connect-ai/store.ts";
import { verifyExternal } from "../../lib/connect-ai/identity.ts";
import { createRuntime } from "../../lib/connect-ai/runtime.ts";
import { PERMISSIONS, readConfig, linkTargets, type ConnectConfig } from "../../lib/connect-ai/config.ts";
import { classifyRedirects, createClientLookup, displayName, type ClientLookup } from "../../lib/connect-ai/dcr.ts";
import { createEndpoint, protectedResourceMetadata, authorizationServerMetadata } from "../../lib/mcp/endpoint.ts";
import { accountA, instanceId } from "./fixtures.ts";
import { NOW, setup, fakeApi } from "./redis-fixture.ts";

const assistantClient = (family: "chatgpt" | "claude" | "local", name = "ChatGPT"): ClientLookup =>
  async () => ({ family, name, host: family === "chatgpt" ? "chatgpt.com" : family === "claude" ? "claude.ai" : "localhost" });

test("dynamic clients are classified only when every redirect URI is on one assistant's hosts", () => {
  assert.deepEqual(classifyRedirects(["https://chatgpt.com/connector_platform_oauth_redirect"]), { family: "chatgpt", host: "chatgpt.com" });
  assert.deepEqual(classifyRedirects(["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"]), { family: "claude", host: "claude.ai" });
  assert.deepEqual(classifyRedirects(["http://localhost:33418/callback", "http://127.0.0.1:6274/oauth/callback", "http://[::1]:8000/cb"]), { family: "local", host: "localhost" });
  for (const rejected of [
    [],
    ["https://evil.example/callback"],
    // Only the standard connector callback: other paths on an assistant host are third-party tools.
    ["https://chat.openai.com/aip/callback", "https://chatgpt.com/cb"],
    ["https://chatgpt.com/aip/g-123/oauth/callback"],
    ["https://claude.ai/cb"],
    ["https://chatgpt.com/connector_platform_oauth_redirect/"],
    ["https://chatgpt.com/connector_platform_oauth_redirect?x=1"],
    ["https://chatgpt.com/cb", "https://evil.example/cb"],
    ["https://chatgpt.com/cb", "https://claude.ai/api/mcp/auth_callback"],
    ["https://claude.ai/cb", "http://localhost:3000/cb"],
    ["http://chatgpt.com/cb"],
    ["https://chatgpt.com:8443/cb"],
    ["https://evil.chatgpt.com/cb"],
    ["https://chatgpt.com.evil.example/cb"],
    ["https://user:pass@claude.ai/cb"],
    ["https://claude.ai/cb#fragment"],
    ["vscode://saker/callback"],
    ["not a url"],
  ]) assert.equal(classifyRedirects(rejected), null, JSON.stringify(rejected));
  assert.equal(displayName("  Chat‮GPT\u0000 "), "ChatGPT");
  assert.equal(displayName(""), "MCP client");
});

test("Management API lookups accept assistant clients, reject foreign or mixed ones, cache briefly, and never turn an outage into a rejection", async (t) => {
  const { c, store } = await setup(t);
  const calls: string[] = [];
  let outage = false;
  const clients: Record<string, unknown> = {
    chat: { client_id: "chat", name: "ChatGPT", callbacks: ["https://chatgpt.com/connector_platform_oauth_redirect"], is_first_party: false },
    mixed: { client_id: "mixed", name: "Looks like Claude", callbacks: ["https://claude.ai/api/mcp/auth_callback", "https://attacker.example/cb"] },
    foreign: { client_id: "foreign", name: "Other", callbacks: ["https://attacker.example/cb"] },
    first: { client_id: "first", name: "Saker Account Link", callbacks: ["https://chatgpt.com/cb"], is_first_party: true },
  };
  const fetcher = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    if (outage) throw new TypeError("PRIVATE network failure");
    if (url.pathname === "/oauth/token") {
      const body = JSON.parse(String(init?.body));
      assert.deepEqual(body, { grant_type: "client_credentials", client_id: "mgmt", client_secret: "mgmt-secret", audience: "https://tenant.example/api/v2/" });
      return Response.json({ access_token: "mgmt-token", expires_in: 86400 });
    }
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer mgmt-token");
    assert.equal(url.origin, "https://tenant.example");
    const id = decodeURIComponent(url.pathname.split("/").pop()!);
    return clients[id] ? Response.json(clients[id]) : Response.json({ statusCode: 404 }, { status: 404 });
  }) as typeof fetch;
  const lookup = createClientLookup(c, store, fetcher)!;
  assert.deepEqual(await lookup("chat", "identity-1"), { family: "chatgpt", name: "ChatGPT", host: "chatgpt.com" });
  assert.equal(await lookup("mixed", "identity-1"), null);
  assert.equal(await lookup("foreign", "identity-1"), null);
  assert.equal(await lookup("first", "identity-1"), null);
  assert.equal(await lookup("missing", "identity-1"), null);
  assert.equal(await lookup("bad id/../x", "identity-1"), null);
  assert.equal(calls.filter((p) => p === "/oauth/token").length, 1); // Token reused in memory.
  const before = calls.length;
  outage = true;
  // Cached decisions keep working through an outage; an uncached client fails as an error, not a rejection.
  assert.deepEqual(await lookup("chat", "identity-1"), { family: "chatgpt", name: "ChatGPT", host: "chatgpt.com" });
  assert.equal(await lookup("foreign", "identity-1"), null);
  assert.equal(calls.length, before);
  await assert.rejects(lookup("uncached", "identity-1"), (error) => !(error as { status?: number }).status && !String(error).includes("PRIVATE"));
  const cached = await store.command(["TTL", store.key("dcr-client", (await import("node:crypto")).createHash("sha256").update("chat").digest("hex"))]);
  assert.ok(typeof cached === "number" && cached > 0 && cached <= 300);
  assert.equal(createClientLookup({ ...c, dcr: undefined }, store), undefined);
});

test("verifyExternal accepts a looked-up dynamic client, rejects unknown ones with 401, and reports lookup outages as unavailable", async (t) => {
  const { c, keys, token } = await setup(t);
  const verified = await verifyExternal(c, await token(), keys, assistantClient("chatgpt"));
  assert.equal(verified.clientId, "dyn-chatgpt-1");
  assert.deepEqual(verified.registered, { family: "chatgpt", name: "ChatGPT", host: "chatgpt.com" });
  const staticClient = await verifyExternal(c, await token({ azp: "chatgpt" }), keys, async () => { throw new Error("must not look up allowlisted clients"); });
  assert.equal(staticClient.registered, undefined);
  await assert.rejects(verifyExternal(c, await token(), keys, async () => null), (e) => (e as { status?: number }).status === 401);
  await assert.rejects(verifyExternal(c, await token(), keys), (e) => (e as { status?: number }).status === 401);
  await assert.rejects(verifyExternal(c, await token({ azp: "pending:chatgpt" }), keys, assistantClient("chatgpt")), (e) => (e as { status?: number }).status === 401);
  await assert.rejects(
    verifyExternal(c, await token(), keys, async () => { throw new TypeError("PRIVATE Management API down"); }),
    (e) => !(e as { status?: number }).status && !String(e).includes("PRIVATE"),
  );
  let looked = 0;
  await assert.rejects(verifyExternal(c, "not-a-token", keys, async () => { looked++; return null; }), (e) => (e as { status?: number }).status === 401);
  assert.equal(looked, 0); // Unverified tokens never spend a Management API lookup.
});

test("the first matching dynamic client claims the family link once, and then binds exactly like a registered client", async (t) => {
  const { c, store, keys, token, identity, pending, signing } = await setup(t);
  fakeApi(t, c, signing);
  const link = pending("chatgpt");
  assert.equal(await store.bind(link), true);
  const claude = pending("claude", { createdAt: NOW() - 5 });
  assert.equal(await store.bind(claude), true);
  const runtime = createRuntime(c, store, keys, async (clientId) =>
    clientId.startsWith("dyn-claude") ? { family: "claude", name: "Claude", host: "claude.ai" } : clientId.startsWith("dyn-chatgpt") ? { family: "chatgpt", name: "ChatGPT", host: "chatgpt.com" } : null);
  // A token issued before the link existed cannot claim it.
  await assert.rejects(runtime.deployment.authorize(await token({}, NOW() - 60), AbortSignal.timeout(5000)), (e) => (e as { status?: number }).status === 401);
  const caller = await runtime.deployment.authorize(await token(), AbortSignal.timeout(5000));
  assert.equal(caller.connectionId, link.id);
  assert.equal(caller.clientId, "dyn-chatgpt-1");
  assert.ok(caller.capabilities?.includes("profile_read_v1"));
  const claimed = (await store.connection(link.id))!;
  assert.equal(claimed.clientId, "dyn-chatgpt-1");
  assert.equal(claimed.pendingUntil, undefined);
  assert.equal(claimed.clientName, "ChatGPT");
  assert.equal(claimed.clientHost, "chatgpt.com");
  assert.deepEqual(claimed.permissions, [...PERMISSIONS]);
  assert.equal(await store.resolve(identity, "pending:chatgpt"), null);
  assert.equal(await store.bindingMatches(claimed), true);
  // The same client keeps working; another ChatGPT registration needs a new link.
  assert.equal((await runtime.deployment.authorize(await token(), AbortSignal.timeout(5000))).connectionId, link.id);
  await assert.rejects(runtime.deployment.authorize(await token({ azp: "dyn-chatgpt-2" }), AbortSignal.timeout(5000)), (e) => (e as { status?: number }).status === 401);
  // A family link only matches its own family: the Claude link is untouched by ChatGPT clients.
  assert.equal((await store.connection(claude.id))!.clientId, "pending:claude");
  assert.equal((await runtime.deployment.authorize(await token({ azp: "dyn-claude-1" }), AbortSignal.timeout(5000))).connectionId, claude.id);
  await assert.rejects(runtime.deployment.authorize(await token({ azp: "dyn-unknown" }), AbortSignal.timeout(5000)), (e) => (e as { status?: number }).status === 401);
  await store.revoke(link.id, accountA);
  await assert.rejects(runtime.deployment.authorize(await token(), AbortSignal.timeout(5000)), (e) => (e as { status?: number }).status === 401);
});

test("expired, revoked, foreign-identity and concurrent claims never bind a dynamic client", async (t) => {
  const { c, store, identity, pending } = await setup(t);
  const client = (id: string) => ({ id, name: "ChatGPT", host: "chatgpt.com", issuedAt: NOW() });
  const expired = pending("chatgpt", { pendingUntil: NOW() - 1 });
  assert.equal(await store.bind(expired), true);
  assert.equal(await store.claim(identity, "chatgpt", client("late")), null);
  await store.revoke(expired.id, accountA);
  const live = pending("chatgpt");
  assert.equal(await store.bind(live), true);
  assert.equal(await store.claim(identityKey(c.oauthIssuer, "someone-else"), "chatgpt", client("other")), null);
  const races = await Promise.all(Array.from({ length: 6 }, (_, i) => store.claim(identity, "chatgpt", client("race-" + i))));
  assert.equal(races.filter(Boolean).length, 1);
  const revokedLink = pending("local");
  assert.equal(await store.bind(revokedLink), true);
  await store.revoke(revokedLink.id, accountA);
  assert.equal(await store.claim(identity, "local", client("cli")), null);
});

test("a Management API outage on an uncached dynamic client returns 503 with Retry-After, never 401", async (t) => {
  const { c, store, keys, token, pending, signing } = await setup(t);
  fakeApi(t, c, signing);
  assert.equal(await store.bind(pending("chatgpt")), true);
  const runtime = createRuntime(c, store, keys, async () => { throw new TypeError("PRIVATE Management API unavailable"); });
  const response = await createEndpoint(runtime.deployment)(new Request(c.origin + "/mcp", {
    method: "POST",
    headers: { Authorization: "Bearer " + (await token()), "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  }));
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("retry-after"), "15");
  assert.equal(response.headers.has("www-authenticate"), false);
  assert.ok(!(await response.text()).includes("PRIVATE"));
  const rejected = createRuntime(c, store, keys, async () => null);
  const denied = await createEndpoint(rejected.deployment)(new Request(c.origin + "/mcp", {
    method: "POST",
    headers: { Authorization: "Bearer " + (await token({ azp: "dyn-foreign" })), "Content-Type": "application/json" },
    body: "{}",
  }));
  assert.equal(denied.status, 401);
  assert.match(denied.headers.get("www-authenticate") ?? "", /resource_metadata="https:\/\/saker\.example\/\.well-known\/oauth-protected-resource\/mcp"/);
});

test("discovery advertises the registration endpoint, every scope and the setup page", async (t) => {
  const { c, store, keys } = await setup(t);
  const runtime = createRuntime(c, store, keys);
  const resource = await protectedResourceMetadata(runtime.deployment).json();
  assert.deepEqual(resource.authorization_servers, ["https://external.example/"]);
  assert.deepEqual(resource.scopes_supported, [...PERMISSIONS]);
  assert.equal(resource.resource_documentation, "https://saker.example/connect-ai");
  const server = await authorizationServerMetadata(runtime.deployment).json();
  assert.equal(server.issuer, "https://external.example/");
  assert.equal(server.registration_endpoint, "https://external.example/oidc/register");
  assert.equal(server.authorization_endpoint, "https://external.example/authorize");
  assert.equal(server.token_endpoint, "https://external.example/oauth/token");
  assert.deepEqual(server.code_challenge_methods_supported, ["S256"]);
  const withoutDcr = createRuntime({ ...c, dcr: undefined }, store, keys);
  assert.equal((await authorizationServerMetadata(withoutDcr.deployment).json()).registration_endpoint, undefined);
  assert.equal(authorizationServerMetadata(null).status, 503);
  assert.deepEqual(linkTargets(c).map((x) => x.id), ["pending:chatgpt", "pending:claude", "pending:local", "chatgpt"]);
  assert.deepEqual(linkTargets({ ...c, dcr: undefined }).map((x) => x.id), ["chatgpt"]);
});

test("dynamic registration settings are all-or-nothing and may replace the static allowlist", () => {
  const base: Record<string, string> = {
    CONNECT_AI_ENABLED: "true",
    CONNECT_AI_ORIGIN: "https://saker.example",
    SAKER_API_ORIGIN: "https://api.saker.example",
    SAKER_API_BASE_URI: "https://api.saker.example/api/v1",
    SAKER_API_INSTANCE_ID: instanceId,
    SAKER_PRIMARY_AUTH_ISSUER: "https://primary.example/auth/v1",
    CONNECT_AI_OAUTH_ISSUER: "https://external.example/",
    CONNECT_AI_LINK_CLIENT_ID: "link",
    CONNECT_AI_LINK_CLIENT_SECRET: "secret",
    CONNECT_AI_SIGNING_JWK: JSON.stringify({ kty: "EC", crv: "P-256", x: "x", y: "y", d: "d", kid: "k" }),
    CONNECT_AI_ENCRYPTION_KEY: "ab".repeat(32),
    CONNECT_AI_REDIS_URL: "https://redis.example/",
    CONNECT_AI_REDIS_TOKEN: "token",
  };
  assert.throws(() => readConfig(base), /No AI clients/);
  const dcr = { CONNECT_AI_AUTH0_MANAGEMENT_DOMAIN: "tenant.us.auth0.com", CONNECT_AI_AUTH0_MANAGEMENT_CLIENT_ID: "mgmt", CONNECT_AI_AUTH0_MANAGEMENT_CLIENT_SECRET: "s" };
  assert.deepEqual(readConfig({ ...base, ...dcr })!.dcr, { managementDomain: "tenant.us.auth0.com", managementClientId: "mgmt", managementClientSecret: "s" });
  assert.throws(() => readConfig({ ...base, ...dcr, CONNECT_AI_AUTH0_MANAGEMENT_CLIENT_SECRET: "" }), /Incomplete/);
  assert.throws(() => readConfig({ ...base, ...dcr, CONNECT_AI_AUTH0_MANAGEMENT_DOMAIN: "https://tenant.us.auth0.com/" }));
  assert.throws(() => readConfig({ ...base, ...dcr, CONNECT_AI_AUTH0_MANAGEMENT_CLIENT_ID: "link" }), /separation/);
  assert.throws(() => readConfig({ ...base, CONNECT_AI_CLIENTS_JSON: JSON.stringify([{ id: "pending:chatgpt", name: "x" }]) }), /separation/);
});
