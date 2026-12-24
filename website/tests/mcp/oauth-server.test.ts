import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { setup, fakeApi } from "./redis-fixture.ts";
import { accountA, accountB } from "./fixtures.ts";
import { BASE_READ_SCOPES } from "../../lib/mcp/access.ts";
import { authorizationServerMetadata, protectedResourceMetadata } from "../../lib/mcp/endpoint.ts";
import { createRuntime } from "../../lib/connect-ai/runtime.ts";
import { readConfig, PERMISSIONS, type ConnectConfig, type Permission } from "../../lib/connect-ai/config.ts";
import { connectionIdsFromList, revokeAccountAiAccess } from "../../lib/connect-ai/revoke-all.ts";
import {
  approve,
  authorize,
  consentedPermissions,
  deny,
  getClient,
  hasLiveGrant,
  register,
  RequestExpired,
  RequestNotBound,
  readRequestBinding,
  requestBindingCookie,
  REVOKE_PER_SOURCE_MINUTE,
  TOKEN_AUTH_FAILURES,
  revoke,
  revokeConnectionTokens,
  revokeOwnerGrantFamilies,
  sakerIdentity,
  token,
  verifyAccessToken,
} from "../../lib/connect-ai/oauth-server.ts";

const CHATGPT = "https://chatgpt.com/connector_platform_oauth_redirect";
const s256 = (v: string) => createHash("sha256").update(v).digest("base64url");
const form = (url: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  new Request(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(fields).toString(),
  });

/** Real Redis, a saker-mode config, and backend grant operations recorded in memory. */
async function sakerSetup(t: TestContext) {
  const base = await setup(t);
  const c: ConnectConfig = { ...base.c, authorizationServer: "saker" };
  const { store } = base;
  const created: { id: string; permissions: Permission[] }[] = [];
  const removed: string[] = [];
  const grants = {
    async create(permissions: Permission[]) {
      const grant = { id: randomUUID(), permissions };
      created.push(grant);
      return grant;
    },
    async remove(id: string) { removed.push(id); },
  };
  async function registerClient(metadata: Record<string, unknown> = { redirect_uris: [CHATGPT], client_name: "ChatGPT", token_endpoint_auth_method: "none" }) {
    const response = await register(c, store, new Request(c.origin + "/oauth/register", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(metadata),
    }), null);
    return { response, body: await response.json() as Record<string, unknown> };
  }
  async function begin(clientId: string, params: Record<string, string> = {}) {
    const verifier = randomBytes(32).toString("base64url");
    const url = new URL(c.origin + "/oauth/authorize");
    url.search = new URLSearchParams({
      response_type: "code", client_id: clientId, redirect_uri: CHATGPT, code_challenge: s256(verifier),
      code_challenge_method: "S256", state: "state-1", scope: "profile:read planner:write", resource: c.origin + "/mcp", ...params,
    }).toString();
    const response = await authorize(c, store, url);
    const location = response.headers.get("location");
    const requestId = location ? new URL(location).searchParams.get("request") ?? "" : "";
    // The browser that started the request keeps its binding cookie.
    const binding = readRequestBinding(c, requestId, (response.headers.get("set-cookie") ?? "").split(";")[0]);
    return { response, verifier, location, requestId, binding };
  }
  async function consent(clientId: string, owner = accountA, permissions: Permission[] = [...BASE_READ_SCOPES]) {
    const started = await begin(clientId);
    const response = await approve(c, store, grants, { requestId: started.requestId, owner, permissions, binding: started.binding });
    const back = new URL(response.headers.get("location")!);
    return { ...started, response, back, code: back.searchParams.get("code")!, connectionId: created.at(-1)!.id };
  }
  const exchange = (clientId: string, code: string, verifier: string, extra: Record<string, string> = {}) =>
    token(c, store, form(c.origin + "/oauth/token", { grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: CHATGPT, ...extra }));
  const refresh = (clientId: string, refreshToken: string, extra: Record<string, string> = {}) =>
    token(c, store, form(c.origin + "/oauth/token", { grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken, ...extra }));
  return { ...base, c, created, removed, grants, registerClient, begin, consent, exchange, refresh };
}

test("saker mode advertises this site as the authorization server with PKCE-only public and confidential clients", async (t) => {
  const { c, store, keys } = await sakerSetup(t);
  const { deployment } = createRuntime(c, store, keys, undefined);
  const metadata = await authorizationServerMetadata(deployment).json();
  assert.equal(metadata.issuer, c.origin);
  assert.equal(metadata.authorization_endpoint, c.origin + "/oauth/authorize");
  assert.equal(metadata.token_endpoint, c.origin + "/oauth/token");
  assert.equal(metadata.registration_endpoint, c.origin + "/oauth/register");
  assert.equal(metadata.revocation_endpoint, c.origin + "/oauth/revoke");
  assert.deepEqual(metadata.code_challenge_methods_supported, ["S256"]);
  assert.deepEqual(metadata.grant_types_supported, ["authorization_code", "refresh_token"]);
  assert.ok(!("jwks_uri" in metadata), "opaque tokens publish no signing keys");
  const resource = await protectedResourceMetadata(deployment).json();
  assert.deepEqual(resource.authorization_servers, [c.origin]);
  assert.equal(resource.resource, c.origin + "/mcp");
});

test("registration accepts only assistant-family redirects and the code flow", async (t) => {
  const { registerClient, store } = await sakerSetup(t);
  const ok = await registerClient();
  assert.equal(ok.response.status, 201);
  assert.match(String(ok.body.client_id), /^sk_client_[A-Za-z0-9_-]{43}$/);
  assert.equal(ok.body.token_endpoint_auth_method, "none");
  assert.ok(!("client_secret" in ok.body));
  const stored = await getClient(store, String(ok.body.client_id));
  assert.equal(stored?.family, "chatgpt");
  assert.equal(stored?.host, "chatgpt.com");
  // RFC 7591 default is a confidential client; its secret is returned once and stored only as a hash.
  const confidential = await registerClient({ redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] });
  assert.equal(confidential.response.status, 201);
  assert.equal(confidential.body.token_endpoint_auth_method, "client_secret_basic");
  assert.match(String(confidential.body.client_secret), /^sk_secret_/);
  assert.ok(!JSON.stringify(await getClient(store, String(confidential.body.client_id))).includes(String(confidential.body.client_secret)));
  for (const metadata of [
    { redirect_uris: ["https://evil.example/callback"] },
    { redirect_uris: [CHATGPT, "https://claude.ai/api/mcp/auth_callback"] },
    { redirect_uris: ["http://chatgpt.com/callback"] },
    // Another path on an assistant host (a custom GPT action, say) is not the standard connector.
    { redirect_uris: ["https://chatgpt.com/aip/g-attacker/oauth/callback"] },
    { redirect_uris: ["https://chat.openai.com/aip/g-attacker/oauth/callback"] },
    { redirect_uris: ["https://claude.ai/api/mcp/auth_callback/extra"] },
    { redirect_uris: [CHATGPT + "?x=1"] },
    { redirect_uris: [CHATGPT], grant_types: ["client_credentials"] },
    { redirect_uris: [CHATGPT], response_types: ["token"] },
    { redirect_uris: [CHATGPT], token_endpoint_auth_method: "private_key_jwt" },
    { client_name: "no redirects" },
  ]) {
    const rejected = await registerClient(metadata);
    assert.equal(rejected.response.status, 400, JSON.stringify(metadata));
  }
  const loopback = await registerClient({ redirect_uris: ["http://127.0.0.1:33418/callback"], token_endpoint_auth_method: "none" });
  assert.equal(loopback.response.status, 201);
});

test("authorize never redirects for unknown clients or redirects and requires S256 PKCE", async (t) => {
  const { c, registerClient, begin } = await sakerSetup(t);
  const { body } = await registerClient();
  const clientId = String(body.client_id);
  const unknown = await begin("sk_client_" + "A".repeat(43));
  assert.equal(unknown.response.status, 400);
  assert.equal(unknown.location, null);
  const foreign = await begin(clientId, { redirect_uri: "https://evil.example/cb" });
  assert.equal(foreign.response.status, 400);
  assert.equal(foreign.location, null);
  for (const [params, error] of [
    [{ code_challenge_method: "plain" }, "invalid_request"],
    [{ code_challenge: "short" }, "invalid_request"],
    [{ response_type: "token" }, "unsupported_response_type"],
    [{ resource: "https://other.example/mcp" }, "invalid_target"],
  ] as const) {
    const failed = await begin(clientId, params);
    const back = new URL(failed.location!);
    assert.equal(back.origin + back.pathname, CHATGPT);
    assert.equal(back.searchParams.get("error"), error);
    assert.equal(back.searchParams.get("state"), "state-1");
    assert.equal(back.searchParams.get("iss"), c.origin);
  }
  const ok = await begin(clientId);
  assert.equal(ok.response.status, 302);
  assert.equal(new URL(ok.location!).pathname, "/oauth/consent");
  assert.match(ok.requestId, /^[A-Za-z0-9_-]{43}$/);
  const cookie = ok.response.headers.get("set-cookie") ?? "";
  assert.match(cookie, /^__Host-saker-oauth-[a-f0-9]{24}=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/);
});

test("a consent request works only in the browser that started it", async (t) => {
  const { c, store, registerClient, begin, grants, created } = await sakerSetup(t);
  const clientId = String((await registerClient()).body.client_id);
  const started = await begin(clientId);
  const input = { requestId: started.requestId, owner: accountA, permissions: [...BASE_READ_SCOPES] };
  // A copied or forwarded consent link arrives without the cookie, or with another request's.
  const other = await begin(clientId);
  for (const binding of [null, "", other.binding, "A".repeat(43)]) {
    await assert.rejects(approve(c, store, grants, { ...input, binding }), RequestNotBound);
    await assert.rejects(deny(c, store, started.requestId, binding), RequestNotBound);
  }
  assert.equal(created.length, 0);
  assert.ok(started.binding);
  const back = new URL((await approve(c, store, grants, { ...input, binding: started.binding })).headers.get("location")!);
  assert.ok(back.searchParams.get("code"));
});

test("the binding cookie reaches the consent host: same host, parent domain, or no binding", () => {
  const base = { origin: "https://saker.fit", connectionOrigin: "https://saker.fit" } as ConnectConfig;
  const id = "A".repeat(43);
  assert.equal(requestBindingCookie(base, id)?.domain, null);
  assert.match(requestBindingCookie(base, id)!.name, /^__Host-/);
  const split = { ...base, connectionOrigin: "https://app.saker.fit" } as ConnectConfig;
  assert.deepEqual(
    { domain: requestBindingCookie(split, id)?.domain, secure: requestBindingCookie(split, id)?.name.startsWith("__Secure-") },
    { domain: "saker.fit", secure: true },
  );
  assert.equal(requestBindingCookie({ ...base, connectionOrigin: "https://other.example" } as ConnectConfig, id), null);
  const name = requestBindingCookie(split, id)!.name;
  assert.equal(readRequestBinding(split, id, "a=1; " + name + "=" + "B".repeat(43) + "; b=2"), "B".repeat(43));
  assert.equal(readRequestBinding(split, id, "a=1"), null);
});

test("authorize and registration are rate limited per source and per client, and fail closed without Redis", async (t) => {
  const { c, store, registerClient, begin } = await sakerSetup(t);
  const clientId = String((await registerClient()).body.client_id);
  const source = "source:" + "a".repeat(64);
  let limited = 0;
  for (let i = 0; i < 32; i++) {
    const url = new URL(c.origin + "/oauth/authorize?" + new URLSearchParams({ client_id: clientId }).toString());
    if ((await authorize(c, store, url, source)).status === 429) limited++;
  }
  assert.equal(limited, 2, "30 requests per source per minute");
  assert.equal((await begin(clientId)).response.status, 302, "an unattributed caller still counts against the client only");
  // Callers at other sources cannot use up this client's sign-ins for everyone.
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 30; j++) await authorize(c, store, new URL(c.origin + "/oauth/authorize?client_id=" + clientId), "source:" + String(i).repeat(64));
  }
  const fresh = await authorize(c, store, new URL(c.origin + "/oauth/authorize?client_id=" + clientId), "source:" + "f".repeat(64));
  assert.notEqual(fresh.status, 429, "a new source still gets through after others hit their limits");
  let rejected = 0;
  for (let i = 0; i < 12; i++) {
    const response = await register(c, store, new Request(c.origin + "/oauth/register", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: [CHATGPT], token_endpoint_auth_method: "none" }),
    }), source);
    if (response.status === 429) rejected++;
  }
  assert.equal(rejected, 2, "10 registrations per source per minute");
  const broken = new (store.constructor as typeof store.constructor & (new (config: unknown) => typeof store))({ redisUrl: "https://127.0.0.1:1/", redisToken: "x", encryptionKey: "0".repeat(64) });
  assert.equal((await authorize(c, broken, new URL(c.origin + "/oauth/authorize?client_id=" + clientId), source)).status, 503);
  assert.equal((await register(c, broken, new Request(c.origin + "/oauth/register", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), source)).status, 503);
});

test("approval creates one backend grant, a single-use PKCE-bound code, and tokens limited to the grant", async (t) => {
  const { c, store, keys, signing, registerClient, consent, exchange, created } = await sakerSetup(t);
  const clientId = String((await registerClient()).body.client_id);
  const done = await consent(clientId, accountA, consentedPermissions(["planner:write", "nonsense"], [...PERMISSIONS]));
  assert.equal(done.response.status, 303);
  assert.equal(done.back.searchParams.get("state"), "state-1");
  assert.equal(done.back.searchParams.get("iss"), c.origin);
  assert.deepEqual(created.at(-1)!.permissions, [...BASE_READ_SCOPES, "planner:write"]);
  const connection = await store.connection(done.connectionId);
  assert.equal(connection?.authority, "saker");
  assert.equal(connection?.clientId, clientId);
  assert.equal(connection?.identity, sakerIdentity(c, accountA));
  assert.equal(await hasLiveGrant(store, done.connectionId), false, "no grant until the code is redeemed");

  assert.equal((await exchange(clientId, done.code, randomBytes(32).toString("base64url"))).status, 400, "wrong verifier");
  const again = await consent(clientId);
  const otherClient = String((await registerClient()).body.client_id);
  assert.equal((await exchange(otherClient, again.code, again.verifier)).status, 400, "code bound to its client");
  assert.equal((await exchange(clientId, again.code, again.verifier)).status, 400, "a failed redemption still consumes the code");

  const fresh = await consent(clientId);
  const issued = await exchange(clientId, fresh.code, fresh.verifier);
  assert.equal(issued.status, 200);
  assert.equal(issued.headers.get("cache-control"), "no-store");
  const body = await issued.json();
  assert.equal(body.token_type, "Bearer");
  assert.equal(body.expires_in, 3600);
  assert.match(body.access_token, /^sk_at_/);
  assert.match(body.refresh_token, /^sk_rt_/);
  assert.equal((await exchange(otherClient, fresh.code, fresh.verifier)).status, 400, "codes are single use");
  // Re-consent for the same account and client replaced the earlier connections.
  assert.equal(await store.connection(done.connectionId).then((x) => x?.revoked), true);

  fakeApi(t, c, signing);
  const { deployment } = createRuntime(c, store, keys, undefined);
  const caller = await deployment.authorize(body.access_token, new AbortController().signal);
  assert.equal(caller.subject, accountA);
  assert.equal(caller.connectionId, fresh.connectionId);
  assert.deepEqual([...caller.scopes].sort(), [...BASE_READ_SCOPES].sort(), "only the consented scopes");
  assert.ok(!caller.scopes.includes("planner:write"));
  const verified = await verifyAccessToken(store, body.access_token);
  assert.equal(verified.clientId, clientId);
  // The token is useless as anything but a saker.fit MCP bearer: no Supabase or API credential is inside.
  assert.ok(!JSON.stringify(body).includes("eyJ"));
});

test("a delegated token never crosses accounts, clients or authorities", async (t) => {
  const { c, store, keys, signing, registerClient, consent, exchange, pending } = await sakerSetup(t);
  fakeApi(t, c, signing);
  const { deployment } = createRuntime(c, store, keys, undefined);
  const signal = new AbortController().signal;
  const clientId = String((await registerClient()).body.client_id);
  // The fake API's /me is account A; account B's token must be refused by the live owner check.
  const b = await consent(clientId, accountB);
  const tokenB = (await (await exchange(clientId, b.code, b.verifier)).json()).access_token;
  await assert.rejects(deployment.authorize(tokenB, signal), { status: 401 });
  // A saker token cannot resolve an Auth0-linked connection, and a tampered client binding is refused.
  const a = await consent(clientId, accountA);
  const tokenA = (await (await exchange(clientId, a.code, a.verifier)).json()).access_token;
  assert.equal((await deployment.authorize(tokenA, signal)).subject, accountA);
  const raw = await store.get<Record<string, unknown>>(store.key("connection", a.connectionId));
  await store.command(["SET", store.key("connection", a.connectionId), JSON.stringify({ ...raw, authority: undefined })]);
  await assert.rejects(deployment.authorize(tokenA, signal), { status: 401 });
  await store.command(["SET", store.key("connection", a.connectionId), JSON.stringify({ ...raw, clientId: "sk_client_" + "B".repeat(43) })]);
  await assert.rejects(deployment.authorize(tokenA, signal), { status: 401 });
  await store.command(["SET", store.key("connection", a.connectionId), JSON.stringify(raw)]);
  assert.equal((await deployment.authorize(tokenA, signal)).subject, accountA);
  // An Auth0-linked connection is never minted saker tokens.
  const legacy = pending("chatgpt", { clientId, pendingUntil: undefined });
  assert.equal(await store.bind(legacy), true);
  await store.command(["SET", store.key("oauth-code", createHash("sha256").update("sk_code_" + "C".repeat(43)).digest("hex")), JSON.stringify(store.seal({ client_id: clientId, redirect_uri: CHATGPT, code_challenge: s256("v".repeat(43)), connection_id: legacy.id, scopes: ["profile:read"] }))]);
  assert.equal((await exchange(clientId, "sk_code_" + "C".repeat(43), "v".repeat(43))).status, 400);
  for (const bad of ["sk_at_short", "sk_at_" + "A".repeat(43), "eyJhbGciOi.fake.jwt"])
    await assert.rejects(deployment.authorize(bad, signal), { status: 401 });
});

test("a code used twice, or a revoked older refresh token, ends what the code gave out", async (t) => {
  const { store, c, registerClient, consent, exchange, refresh } = await sakerSetup(t);
  const id = String((await registerClient()).body.client_id);
  const other = String((await registerClient()).body.client_id);

  const first = await consent(id);
  const tokens = await (await exchange(id, first.code, first.verifier)).json();
  // Someone else's client replaying it ends nothing.
  assert.equal((await exchange(other, first.code, first.verifier)).status, 400);
  assert.ok(await verifyAccessToken(store, tokens.access_token));
  assert.equal((await exchange(id, first.code, first.verifier)).status, 400);
  await assert.rejects(verifyAccessToken(store, tokens.access_token), { status: 401 });
  assert.equal((await refresh(id, tokens.refresh_token)).status, 400);

  const second = await consent(id);
  const old = await (await exchange(id, second.code, second.verifier)).json();
  const rotated = await (await refresh(id, old.refresh_token)).json();
  const end = (client_id: string) => revoke(store, form(c.origin + "/oauth/revoke", { token: old.refresh_token, client_id }));
  assert.equal((await end(other)).status, 200);
  assert.ok(await verifyAccessToken(store, rotated.access_token));
  assert.equal((await end(id)).status, 200);
  await assert.rejects(verifyAccessToken(store, rotated.access_token), { status: 401 });
});

test("refresh rotates, narrows but never widens, and reuse of a rotated refresh token ends the family", async (t) => {
  const { store, registerClient, consent, exchange, refresh } = await sakerSetup(t);
  const clientId = String((await registerClient()).body.client_id);
  const done = await consent(clientId, accountA, [...BASE_READ_SCOPES, "planner:write"]);
  const first = await (await exchange(clientId, done.code, done.verifier)).json();
  assert.equal((await refresh(clientId, first.refresh_token, { scope: "profile:read workouts:write" })).status, 400);
  const narrowed = await refresh(clientId, first.refresh_token, { scope: "profile:read planner:read" });
  assert.equal(narrowed.status, 200);
  const second = await narrowed.json();
  assert.equal(second.scope, "profile:read planner:read");
  assert.notEqual(second.refresh_token, first.refresh_token);
  assert.deepEqual((await verifyAccessToken(store, second.access_token)).scopes, ["profile:read", "planner:read"]);
  const other = String((await registerClient()).body.client_id);
  assert.equal((await refresh(other, second.refresh_token)).status, 400, "refresh token bound to its client");
  // A different client replaying the rotated-out token cannot end someone else's family.
  assert.equal((await refresh(other, first.refresh_token)).status, 400);
  assert.ok(await verifyAccessToken(store, second.access_token));
  assert.equal(await hasLiveGrant(store, done.connectionId), true);
  // The issuing client presents the rotated-out token again: every token of the family stops working.
  assert.equal((await refresh(clientId, first.refresh_token)).status, 400);
  await assert.rejects(verifyAccessToken(store, second.access_token), { status: 401 });
  assert.equal((await refresh(clientId, second.refresh_token)).status, 400);
  assert.equal(await hasLiveGrant(store, done.connectionId), false);
});

test("confidential clients must authenticate; revocation and disconnect end access immediately", async (t) => {
  const { c, store, registerClient, begin, grants, exchange, consent } = await sakerSetup(t);
  const confidential = await registerClient({ redirect_uris: [CHATGPT], token_endpoint_auth_method: "client_secret_basic" });
  const id = String(confidential.body.client_id);
  const secret = String(confidential.body.client_secret);
  const started = await begin(id);
  const back = new URL((await approve(c, store, grants, { requestId: started.requestId, owner: accountA, permissions: [...BASE_READ_SCOPES], binding: started.binding })).headers.get("location")!);
  const code = back.searchParams.get("code")!;
  const fields = { grant_type: "authorization_code", code, code_verifier: started.verifier, redirect_uri: CHATGPT };
  const basic = (s: string) => ({ authorization: "Basic " + Buffer.from(id + ":" + s).toString("base64") });
  assert.equal((await token(c, store, form(c.origin + "/oauth/token", fields, basic("wrong")))).status, 401);
  assert.equal((await token(c, store, form(c.origin + "/oauth/token", { ...fields, client_id: id }))).status, 401);
  const issued = await token(c, store, form(c.origin + "/oauth/token", fields, basic(secret)));
  assert.equal(issued.status, 200);
  const pair = await issued.json();
  assert.equal((await revoke(store, form(c.origin + "/oauth/revoke", { token: pair.refresh_token }, basic(secret)))).status, 200);
  await assert.rejects(verifyAccessToken(store, pair.access_token), { status: 401 });
  // Public client: disconnect (store revoke) deletes the live grant at once.
  const publicId = String((await registerClient()).body.client_id);
  const done = await consent(publicId);
  const tokens = await (await exchange(publicId, done.code, done.verifier)).json();
  assert.ok(await verifyAccessToken(store, tokens.access_token));
  await store.revoke(done.connectionId, accountB);
  assert.ok(await verifyAccessToken(store, tokens.access_token), "another owner cannot revoke it");
  await store.revoke(done.connectionId, accountA);
  await assert.rejects(verifyAccessToken(store, tokens.access_token), { status: 401 });
  const again = await consent(publicId);
  const more = await (await exchange(publicId, again.code, again.verifier)).json();
  await revokeConnectionTokens(store, again.connectionId);
  await assert.rejects(verifyAccessToken(store, more.access_token), { status: 401 });
  assert.equal((await revoke(store, form(c.origin + "/oauth/revoke", { token: "sk_at_unknown", client_id: publicId }))).status, 200);
});

test("revocation is rate limited per source before the client is authenticated", async (t) => {
  const { c, store, registerClient } = await sakerSetup(t);
  const clientId = String((await registerClient()).body.client_id);
  const attempt = (ingress: string | null, fields: Record<string, string>) =>
    revoke(store, form(c.origin + "/oauth/revoke", fields), ingress);
  for (let i = 0; i < REVOKE_PER_SOURCE_MINUTE; i++)
    assert.equal((await attempt("source:a", { token: "sk_at_unknown", client_id: "unknown-client" })).status, 401);
  const limited = await attempt("source:a", { token: "sk_at_unknown", client_id: clientId });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  // Another source keeps its own allowance.
  assert.equal((await attempt("source:b", { token: "sk_at_unknown", client_id: clientId })).status, 200);
});

test("failed client authentication at the token endpoint is metered per client and source", async (t) => {
  const { c, store, registerClient } = await sakerSetup(t);
  const confidential = await registerClient({ redirect_uris: [CHATGPT], token_endpoint_auth_method: "client_secret_basic" });
  const id = String(confidential.body.client_id);
  const secret = String(confidential.body.client_secret);
  const basic = (s: string) => ({ authorization: "Basic " + Buffer.from(id + ":" + s).toString("base64") });
  const fields = { grant_type: "refresh_token", refresh_token: "sk_rt_" + "A".repeat(43) };
  const attempt = (ingress: string | null, s: string) =>
    token(c, store, form(c.origin + "/oauth/token", fields, basic(s)), ingress);
  // A correctly authenticated request is never counted as a failure.
  for (let i = 0; i < TOKEN_AUTH_FAILURES + 5; i++) assert.equal((await attempt("source:a", secret)).status, 400);
  for (let i = 0; i < TOKEN_AUTH_FAILURES; i++) assert.equal((await attempt("source:a", "wrong")).status, 401);
  const limited = await attempt("source:a", secret);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "600");
  // The same client from another source, and another client from this source, keep their allowance.
  assert.equal((await attempt("source:b", secret)).status, 400);
  const other = String((await registerClient()).body.client_id);
  assert.equal((await token(c, store, form(c.origin + "/oauth/token", { ...fields, client_id: other }), "source:a")).status, 400);
});

test("deny, expiry and repeated parameters never create a grant", async (t) => {
  const { c, store, registerClient, begin, grants, created } = await sakerSetup(t);
  const clientId = String((await registerClient()).body.client_id);
  const started = await begin(clientId);
  const denied = new URL((await deny(c, store, started.requestId, started.binding)).headers.get("location")!);
  assert.equal(denied.searchParams.get("error"), "access_denied");
  assert.equal(denied.searchParams.get("state"), "state-1");
  await assert.rejects(approve(c, store, grants, { requestId: started.requestId, owner: accountA, permissions: [...BASE_READ_SCOPES], binding: started.binding }), RequestExpired);
  await assert.rejects(approve(c, store, grants, { requestId: "x".repeat(43), owner: accountA, permissions: [...BASE_READ_SCOPES], binding: null }), RequestExpired);
  assert.equal(created.length, 0);
  const url = new URL(c.origin + "/oauth/authorize?client_id=" + clientId + "&redirect_uri=" + encodeURIComponent(CHATGPT) + "&scope=a&scope=b");
  assert.equal(new URL((await authorize(c, store, url)).headers.get("location")!).searchParams.get("error"), "invalid_request");
  assert.equal((await token(c, store, new Request(c.origin + "/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=authorization_code&code=a&code=b&client_id=" + clientId }))).status, 400);
});

test("confirmed account deletion removes the token grant with the connection manifest", async (t) => {
  const { store, registerClient, consent, exchange } = await sakerSetup(t);
  const clientId = String((await registerClient()).body.client_id);
  const done = await consent(clientId);
  const tokens = await (await exchange(clientId, done.code, done.verifier)).json();
  assert.equal(await hasLiveGrant(store, done.connectionId), true);
  await store.retireForDeletedAccount(accountA, randomUUID(), done.connectionId, []);
  assert.equal(await hasLiveGrant(store, done.connectionId), false);
  await assert.rejects(verifyAccessToken(store, tokens.access_token), { status: 401 });
  assert.equal(await store.connection(done.connectionId), null);
});

test("sign out everywhere ends every token family of the account and no one else's (OPC-01)", async (t) => {
  const { store, registerClient, consent, exchange, refresh } = await sakerSetup(t);
  const first = String((await registerClient()).body.client_id);
  const second = String((await registerClient()).body.client_id);
  const a1 = await consent(first);
  const a1Tokens = await (await exchange(first, a1.code, a1.verifier)).json();
  const a2 = await consent(second);
  const a2Tokens = await (await exchange(second, a2.code, a2.verifier)).json();
  const b = await consent(first, accountB);
  const bTokens = await (await exchange(first, b.code, b.verifier)).json();
  assert.ok(await verifyAccessToken(store, a1Tokens.access_token));

  // Another account's connection id in the list is left alone.
  const ended = await revokeOwnerGrantFamilies(store, accountA, [a1.connectionId, a2.connectionId, a1.connectionId, b.connectionId, "not-a-uuid"]);
  assert.equal(ended, 2);
  await assert.rejects(verifyAccessToken(store, a1Tokens.access_token), { status: 401 });
  await assert.rejects(verifyAccessToken(store, a2Tokens.access_token), { status: 401 });
  assert.equal(await hasLiveGrant(store, a1.connectionId), false);
  assert.equal((await store.connection(a1.connectionId))?.revoked, true);
  // The refresh token is dead too.
  assert.notEqual((await refresh(first, a1Tokens.refresh_token)).status, 200);
  assert.ok(await verifyAccessToken(store, bTokens.access_token), "account B keeps its assistant");
  assert.equal((await store.connection(b.connectionId))?.revoked, false);
  // A family whose connection record is gone is still dropped.
  const orphan = randomUUID();
  await store.command(["SET", store.key("oauth-grant", orphan), "family"]);
  assert.equal(await revokeOwnerGrantFamilies(store, accountA, [orphan]), 1);
  assert.equal(await hasLiveGrant(store, orphan), false);
});

test("the account-wide revocation runs every step even when one fails, and claims only what it confirmed", async () => {
  const ids = ["c1c1c1c1-0000-4000-8000-000000000001", "C2C2C2C2-0000-4000-8000-000000000002"];
  assert.deepEqual(connectionIdsFromList({ items: ids.map((id) => ({ id })) }), ids.map((id) => id.toLowerCase()));
  assert.throws(() => connectionIdsFromList({ items: [{ id: "x" }] }));
  assert.throws(() => connectionIdsFromList(null));

  const calls: string[] = [];
  const ok = await revokeAccountAiAccess({
    async listConnectionIds() { calls.push("list"); return ids; },
    async revokeInDatabase() { calls.push("db"); },
    async dropGrantFamilies(list) { calls.push("drop:" + list.length); return list.length; },
  });
  assert.deepEqual(calls, ["list", "db", "drop:2"]);
  assert.deepEqual(ok, { databaseRevoked: true, grantFamiliesEnded: 2, complete: true });

  const dbDown = await revokeAccountAiAccess({
    async listConnectionIds() { return ids; },
    async revokeInDatabase() { throw new Error("down"); },
    async dropGrantFamilies(list) { return list.length; },
  });
  assert.deepEqual(dbDown, { databaseRevoked: false, grantFamiliesEnded: 2, complete: false });

  let revoked = false;
  const listDown = await revokeAccountAiAccess({
    async listConnectionIds() { throw new Error("down"); },
    async revokeInDatabase() { revoked = true; },
    async dropGrantFamilies() { throw new Error("must not run without a list"); },
  });
  assert.equal(revoked, true);
  assert.deepEqual(listDown, { databaseRevoked: true, grantFamiliesEnded: null, complete: false });

  const noStore = await revokeAccountAiAccess({ async listConnectionIds() { return ids; }, async revokeInDatabase() {}, dropGrantFamilies: null });
  assert.equal(noStore.complete, true);
});

test("saker mode needs no Auth0 settings; Auth0 settings stay all-or-nothing", () => {
  const env = {
    CONNECT_AI_ENABLED: "true",
    CONNECT_AI_AUTHORIZATION_SERVER: "saker",
    CONNECT_AI_ORIGIN: "https://saker.example",
    SAKER_API_ORIGIN: "https://saker.example",
    SAKER_API_BASE_URI: "https://api.saker.example/api/v1",
    SAKER_API_INSTANCE_ID: "1560006f-fa87-4f53-9a96-4a86d0682287",
    SAKER_PRIMARY_AUTH_ISSUER: "https://primary.example/auth/v1",
    CONNECT_AI_SIGNING_JWK: JSON.stringify({ kty: "EC", crv: "P-256", x: "x", y: "y", d: "d", kid: "k" }),
    CONNECT_AI_ENCRYPTION_KEY: "ab".repeat(32),
    CONNECT_AI_REDIS_URL: "https://redis.example",
    CONNECT_AI_REDIS_TOKEN: "t",
  };
  assert.equal(readConfig(env)?.authorizationServer, "saker");
  assert.equal(readConfig(env)?.oauthIssuer, undefined);
  assert.throws(() => readConfig({ ...env, CONNECT_AI_OAUTH_ISSUER: "https://external.example/" }));
  assert.throws(() => readConfig({ ...env, CONNECT_AI_AUTHORIZATION_SERVER: "supabase" }));
  assert.throws(() => readConfig({ ...env, CONNECT_AI_AUTHORIZATION_SERVER: "auth0" }));
  assert.equal(readConfig({
    ...env,
    CONNECT_AI_OAUTH_ISSUER: "https://external.example/",
    CONNECT_AI_LINK_CLIENT_ID: "link",
    CONNECT_AI_LINK_CLIENT_SECRET: "secret",
  })?.oauthIssuer, "https://external.example/");
});
