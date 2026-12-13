import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID, randomBytes } from "node:crypto";
import { createClient } from "redis";
import type { Auth0Config } from "../../lib/connect-ai/identity.ts";
import {
  generateKeyPair,
  exportJWK,
  createLocalJWKSet,
  jwtVerify,
  SignJWT,
} from "jose";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type { PlanPreview, PlanDetail } from "@saker/api-client";
import {
  ConnectionStore,
  identityKey,
  type Connection,
} from "../../lib/connect-ai/store.ts";
import {
  signDelegation,
  verifyExternal,
  beginLink,
  finishLinkIdentity,
  LinkStateUnavailable,
} from "../../lib/connect-ai/identity.ts";
import { createRuntime } from "../../lib/connect-ai/runtime.ts";
import {
  PERMISSIONS,
  readConfig,
  type ConnectConfig,
} from "../../lib/connect-ai/config.ts";
import { createEndpoint } from "../../lib/mcp/endpoint.ts";
import { BASE_READ_SCOPES } from "../../lib/mcp/access.ts";
import { accountA, accountB, instanceId, workoutId } from "./fixtures.ts";

async function setup(t: TestContext) {
  const redis = createClient({
    url: process.env.CONNECT_AI_TEST_REDIS_URL ?? "redis://127.0.0.1:6391",
  });
  redis.on("error", () => {});
  await redis.connect();
  const rest = createServer((req, res) => {
    void (async () => {
      let body = "";
      for await (const part of req) body += part.toString();
      if (req.headers.authorization !== "Bearer test-store-only") {
        res.writeHead(401).end();
        return;
      }
      try {
        const result = await redis.sendCommand(JSON.parse(body).map(String));
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ result }));
      } catch {
        res.writeHead(503).end();
      }
    })();
  });
  rest.listen(0, "127.0.0.1");
  await once(rest, "listening");
  const oauth = await generateKeyPair("RS256");
  const signing = await generateKeyPair("ES256", { extractable: true });
  const signingJwk = {
    ...(await exportJWK(signing.privateKey)),
    kid: "test-delegation",
  } as ConnectConfig["signingJwk"];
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
    clients: [
      { id: "chatgpt", name: "ChatGPT" },
      { id: "inspector", name: "Inspector" },
    ],
    signingJwk,
    encryptionKey: "ab".repeat(32),
    redisUrl: "http://127.0.0.1:" + (rest.address() as { port: number }).port,
    redisToken: "test-store-only",
  };
  const namespace = randomUUID();
  class Store extends ConnectionStore {
    override key(kind: string, id: string) {
      return namespace + ":" + super.key(kind, id);
    }
  }
  const store = new Store(c);
  const keys = createLocalJWKSet({
    keys: [{ ...(await exportJWK(oauth.publicKey)), kid: "oauth" }],
  });
  const owner: Connection = {
    id: randomUUID(),
    owner: accountA,
    identity: identityKey(c.oauthIssuer, "immutable-A"),
    clientId: "chatgpt",
    permissions: [...PERMISSIONS],
    createdAt: Math.floor(Date.now() / 1000) - 2,
    revoked: false,
  };
  await store.bind(owner);
  const token = (claims: Record<string, unknown> = {}) =>
    new SignJWT({
      sub: "immutable-A",
      azp: "chatgpt",
      scope: PERMISSIONS.join(" "),
      ...claims,
    })
      .setProtectedHeader({ alg: "RS256", kid: "oauth" })
      .setIssuer(c.oauthIssuer)
      .setAudience(c.origin + "/mcp")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(oauth.privateKey);
  t.after(async () => {
    const found = await redis.keys(namespace + ":*");
    if (found.length) await redis.del(found);
    await redis.close();
    rest.closeAllConnections();
    await new Promise<void>((r) => rest.close(() => r()));
  });
  return { c, store, owner, token, keys, signing, oauth };
}
const workout: PlanDetail = {
  id: workoutId,
  version: 7,
  program_id: null,
  name: "Intervals",
  workout_type: "running",
  scheduled_date: "2026-10-06",
  day_of_week: null,
  duration_minutes: 30,
  notes: null,
  target_distance_m: 5000,
  target_pace_sec_per_km: null,
  target_hr_zone: null,
  completed: false,
  current: true,
  exercises: [],
};
function preview(): PlanPreview {
  return {
    status: "preview",
    preview_id: randomUUID(),
    expires_at: new Date(Date.now() + 600000).toISOString(),
    actions: [
      {
        action: "move",
        id: workoutId,
        expected_version: 7,
        scheduled_date: "2026-10-07",
      },
    ],
    before: [workout],
    after: [{ ...workout, scheduled_date: "2026-10-07" }],
  };
}
test("Redis bindings are immutable, client-isolated, durable across revoke, and atomic under concurrency", async (t) => {
  const { store, owner, c } = await setup(t);
  assert.equal(
    await store.bind({ ...owner, id: randomUUID(), owner: accountB }),
    false,
  );
  assert.equal(await store.resolve(owner.identity, "inspector"), null);
  assert.equal(
    await store.bind({ ...owner, id: randomUUID(), clientId: "inspector" }),
    true,
  );
  await store.revoke(owner.id, accountB);
  assert.equal((await store.connection(owner.id))!.revoked, false);
  await store.revoke(owner.id, accountA);
  assert.equal(
    await store.bind({ ...owner, id: randomUUID(), owner: accountB }),
    false,
  );
  const races = await Promise.all(
    Array.from({ length: 8 }, () => store.bind({ ...owner, id: randomUUID() })),
  );
  assert.equal(races.filter(Boolean).length, 1);
  assert.equal((await store.connection(owner.id))!.revoked, true);
  const encrypted = store.seal({ notes: "private-training" });
  assert.ok(!encrypted.includes("private-training"));
  assert.deepEqual(store.unseal(encrypted), { notes: "private-training" });
  assert.throws(() => store.unseal(encrypted.slice(0, -4) + "AAAA"));
  assert.equal(readConfig({ CONNECT_AI_ENABLED: "false" }), null);
  assert.throws(() => readConfig({ CONNECT_AI_ENABLED: "true" }));
  const publicJwk = {
    kty: c.signingJwk.kty,
    crv: c.signingJwk.crv,
    x: c.signingJwk.x,
    y: c.signingJwk.y,
    kid: c.signingJwk.kid,
  };
  assert.equal("d" in publicJwk, false);
});

test("confirmed deletion manifest retires only the exact owner and preserves minimal non-reassignable tombstones", async (t) => {
  const { c, store, owner } = await setup(t);
  const p = preview();
  await store.savePreview(owner, p);
  assert.equal(await store.approve(owner, p), true);
  await store.markVerified(owner);
  assert.ok(await store.verifiedAt(owner.id));
  const historical = Array.from({ length: 1200 }, () => store.key("approval", owner.id + ":" + randomUUID()));
  await store.command(["EVAL", "for i=2,#KEYS do redis.call('SET',KEYS[i],ARGV[1]); redis.call('SADD',KEYS[1],KEYS[i]) end return 1", historical.length + 1, store.key("content", owner.id), ...historical, accountA]);
  const other: Connection = { ...owner, id: randomUUID(), owner: accountB, identity: identityKey(c.oauthIssuer, "immutable-B") };
  assert.equal(await store.bind(other), true);
  const otherPreview = preview(); await store.savePreview(other, otherPreview);
  assert.equal(await store.approve(other, otherPreview), true);
  const deletionRequestId = randomUUID();
  await assert.rejects(store.retireForDeletedAccount(accountB, deletionRequestId, owner.id, [p.preview_id]));
  assert.ok(await store.connection(owner.id));
  await store.retireForDeletedAccount(accountA, deletionRequestId, owner.id, [p.preview_id, otherPreview.preview_id]);
  await store.retireForDeletedAccount(accountA, deletionRequestId, owner.id, [p.preview_id]);
  await store.retireForDeletedAccount(accountA, randomUUID(), owner.id, [p.preview_id]);
  await assert.rejects(store.retireForDeletedAccount(accountB, randomUUID(), owner.id, [p.preview_id]));
  assert.equal(await store.connection(owner.id), null);
  assert.equal(await store.preview(owner.id, p.preview_id), null);
  assert.equal(await store.command(["GET", store.key("approval", owner.id + ":" + p.preview_id)]), null);
  assert.equal(await store.verifiedAt(owner.id), null);
  assert.equal(await store.command(["SCARD", store.key("content", owner.id)]), 0);
  assert.equal(await store.command(["EXISTS", historical[0]]), 0);
  assert.equal(await store.command(["EXISTS", historical[historical.length - 1]]), 0);
  const retired = await store.get<Record<string, unknown>>(store.key("connection", owner.id));
  assert.deepEqual(Object.keys(retired!).sort(), ["deletion", "identity", "ownerHash", "revoked"]);
  assert.ok(!JSON.stringify(retired).includes(accountA));
  assert.equal(await store.bind({ ...owner, id: randomUUID(), owner: accountB }), false);
  await assert.rejects(store.savePreview(owner, preview()));
  await store.markVerified(owner); assert.equal(await store.verifiedAt(owner.id), null);
  assert.ok(await store.connection(other.id));
  assert.equal(await store.approved(other, otherPreview.preview_id), true);
  assert.ok(await store.preview(other.id, otherPreview.preview_id));
});
test("provider verifies cryptographic issuer/audience/client identity; API assertions use only the canonical claims", async (t) => {
  const { c, token, keys, owner, signing } = await setup(t);
  const verified = await verifyExternal(
    c,
    await token({ email: "other@example.invalid" }),
    keys,
  );
  assert.equal(verified.identity, owner.identity);
  await assert.rejects(
    verifyExternal(c, await token({ azp: "foreign-client" }), keys),
  );
  await assert.rejects(
    verifyExternal(c, await token({ client_id: "inspector" }), keys),
  );
  await assert.rejects(
    verifyExternal(
      { ...c, origin: "https://other.example" },
      await token(),
      keys,
    ),
  );
  await assert.rejects(
    verifyExternal(
      { ...c, oauthIssuer: "https://wrong.example/" },
      await token(),
      keys,
    ),
  );
  await assert.rejects(
    verifyExternal(c, (await token()).slice(0, -10) + "AAAAAAAAAA", keys),
  );
  const p = preview();
  const encoded = await signDelegation(c, owner.id, p.preview_id);
  const jwt = await jwtVerify(encoded, signing.publicKey, {
    issuer: c.origin + "/connect-ai",
    audience: c.apiBase,
  });
  assert.equal(jwt.protectedHeader.typ, "saker-delegation+jwt");
  assert.equal(jwt.payload.sub, owner.id);
  assert.notEqual(jwt.payload.sub, accountA);
  assert.equal(jwt.payload.client_id, "saker_website");
  assert.equal(jwt.payload.purpose, "semantic_api");
  assert.equal(jwt.payload.approved_preview_id, p.preview_id);
  assert.ok(jwt.payload.exp! - jwt.payload.iat! <= 60);
  for (const key of [
    "role",
    "user_metadata",
    "saker_scopes",
    "owner",
    "access_token",
  ])
    assert.equal(key in jwt.payload, false);
  const another = await jwtVerify(
    await signDelegation(c, owner.id),
    signing.publicKey,
  );
  assert.notEqual(another.payload.jti, jwt.payload.jti);
  assert.equal(another.payload.approved_preview_id, undefined);
  await assert.rejects(signDelegation(c, accountA)); // Saker UUIDv7 is not a connection subject.
});
test("linking uses S256, one-use owner-bound state, nonce, fixed callback and no primary credential", async (t) => {
  const { c, store, keys } = await setup(t);
  const link = await beginLink(c, store, accountA, "chatgpt", [...BASE_READ_SCOPES]);
  const url = new URL(link.url);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(
    url.searchParams.get("redirect_uri"),
    c.origin + "/connect-ai/callback",
  );
  assert.equal(url.searchParams.get("scope"), "openid");
  assert.ok(!link.url.includes(c.linkingClientSecret));
  await assert.rejects(
    finishLinkIdentity(
      c,
      store,
      { owner: accountA, state: link.state, cookieState: "forged", code: "x" },
      keys,
    ),
  );
  await assert.rejects(
    finishLinkIdentity(
      c,
      store,
      {
        owner: accountB,
        state: link.state,
        cookieState: link.state,
        code: "x",
      },
      keys,
    ),
  );
  assert.equal(
    await store.command(["GET", store.key("link", link.state)]),
    null,
  );
  await assert.rejects(
    finishLinkIdentity(c, store, {
      owner: accountA, state: link.state, cookieState: link.state, code: "x",
    }, keys),
    LinkStateUnavailable,
  );
  await assert.rejects(
    finishLinkIdentity(c, store, {
      owner: accountA, state: link.state, cookieState: "", code: "x",
    }, keys),
    LinkStateUnavailable,
  );
  await assert.rejects(beginLink(c, store, accountA, "foreign", [...BASE_READ_SCOPES]));
});
test("app-host linking pins its callback while old ten-minute states finish only on their original site and owner", async (t) => {
  const { c, store, keys, oauth } = await setup(t);
  c.connectionOrigin = "https://app.saker.example";
  let expectedRedirect = c.connectionOrigin + "/connect-ai/callback";
  let nonce = "";
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof originalFetch>[0], init?: Parameters<typeof originalFetch>[1]) => {
    if (String(input) !== c.oauthIssuer + "oauth/token") return originalFetch(input, init);
    const body = new URLSearchParams(String(init?.body));
    assert.equal(body.get("redirect_uri"), expectedRedirect);
    const idToken = await new SignJWT({ sub: "immutable-A", nonce, auth_time: Math.floor(Date.now()/1000) }).setProtectedHeader({ alg: "RS256", kid: "oauth" }).setIssuer(c.oauthIssuer).setAudience(c.linkingClientId).setIssuedAt().setExpirationTime("5m").sign(oauth.privateKey);
    return Response.json({ id_token: idToken });
  });
  const appLink = await beginLink(c, store, accountA, "chatgpt", [...BASE_READ_SCOPES]);
  assert.equal(new URL(appLink.url).searchParams.get("redirect_uri"), expectedRedirect);
  const appState = store.unseal<{ nonce: string; redirectUri: string }>(JSON.parse(await store.command(["GET", store.key("link", appLink.state)]) as string));
  nonce = appState.nonce; assert.equal(appState.redirectUri, expectedRedirect);
  const result = await finishLinkIdentity(c, store, { owner: accountA, state: appLink.state, cookieState: appLink.state, code: "test-code", callbackOrigin: c.connectionOrigin }, keys);
  assert.equal(result.redirectUri, expectedRedirect);
  await assert.rejects(finishLinkIdentity(c, store, { owner: accountA, state: appLink.state, cookieState: appLink.state, code: "test-code", callbackOrigin: c.connectionOrigin }, keys), LinkStateUnavailable);
  const legacy = await beginLink({ ...c, connectionOrigin: undefined }, store, accountA, "chatgpt", [...BASE_READ_SCOPES]);
  const legacyState = store.unseal<{ nonce: string; redirectUri?: string }>(JSON.parse(await store.command(["GET", store.key("link", legacy.state)]) as string));
  delete legacyState.redirectUri;
  await store.command(["SET", store.key("link", legacy.state), JSON.stringify(store.seal(legacyState)), "EX", 600]);
  nonce = legacyState.nonce; expectedRedirect = c.origin + "/connect-ai/callback";
  assert.equal((await finishLinkIdentity(c, store, { owner: accountA, state: legacy.state, cookieState: legacy.state, code: "legacy-code", callbackOrigin: c.origin }, keys)).redirectUri, expectedRedirect);
  const wrongHost = await beginLink(c, store, accountA, "chatgpt", [...BASE_READ_SCOPES]);
  await assert.rejects(finishLinkIdentity(c, store, { owner: accountA, state: wrongHost.state, cookieState: wrongHost.state, code: "test", callbackOrigin: c.origin }, keys));
  const wrongOwner = await beginLink(c, store, accountA, "chatgpt", [...BASE_READ_SCOPES]);
  await assert.rejects(finishLinkIdentity(c, store, { owner: accountB, state: wrongOwner.state, cookieState: wrongOwner.state, code: "test", callbackOrigin: c.connectionOrigin }, keys));
});
test("exact disposable Redis backup/restore and key overlap preserve bindings, retirement and duplicate-only receipt recovery", async (t) => {
  const { c, store, owner, keys, token } = await setup(t);
  const applied = preview(); await store.savePreview(owner, applied); assert.equal(await store.approve(owner, applied), true);
  const pending = preview(); await store.savePreview(owner, pending);
  // Applied receipt lives in SQL, not Redis. Its old full Redis preview is already gone.
  await store.command(["DEL", store.key("preview", owner.id + ":" + applied.preview_id)]);
  const retired: Connection = { ...owner, owner: accountB, id: randomUUID(), identity: identityKey(c.oauthIssuer, "retired-restore-fixture") };
  assert.equal(await store.bind(retired), true);
  await store.retireForDeletedAccount(accountB, randomUUID(), retired.id, []);
  const exactKeys = [
    ...[owner, retired].flatMap(connection => [store.key("identity", connection.identity), store.key("binding", identityKey(connection.identity, connection.clientId)), store.key("connection", connection.id)]),
    store.key("preview", owner.id + ":" + pending.preview_id), store.key("approval", owner.id + ":" + applied.preview_id), store.key("content", owner.id),
  ];
  const snapshot: { key: string; type: "string" | "set"; value: string | string[]; expiresAt: number }[] = [];
  for (const key of exactKeys) {
    const type = await store.command(["TYPE", key]);
    assert.ok(type === "string" || type === "set");
    const value = type === "string" ? await store.command(["GET", key]) : await store.command(["SMEMBERS", key]);
    snapshot.push({ key, type: type as "string" | "set", value: value as string | string[], expiresAt: await store.command(["PEXPIRETIME", key]) as number });
  }
  // Only the enumerated fixture keys in setup's fresh random namespace are removed/restored.
  await store.command(["DEL", ...exactKeys]);
  assert.equal(await store.resolve(owner.identity, owner.clientId), null);
  for (const entry of snapshot) {
    if (entry.type === "string") await store.command(["SET", entry.key, entry.value as string]);
    else await store.command(["SADD", entry.key, ...entry.value as string[]]);
    if (entry.expiresAt > 0) await store.command(["PEXPIREAT", entry.key, entry.expiresAt]);
  }
  assert.equal((await store.resolve(owner.identity, owner.clientId))?.owner, accountA);
  assert.equal(await store.bind({ ...owner, id: randomUUID(), owner: accountB }), false);
  assert.equal(await store.resolve(retired.identity, retired.clientId), null);
  assert.equal(await store.bind({ ...retired, id: randomUUID(), owner: accountA }), false);
  assert.equal(await store.approved(owner, applied.preview_id), true);
  assert.equal(await store.approved(owner, pending.preview_id), false);
  assert.equal(await store.preview(owner.id, applied.preview_id), null);
  const encodedPending = await store.get<string>(store.key("preview", owner.id + ":" + pending.preview_id));
  assert.equal(store.unseal<PlanPreview>(encodedPending!).preview_id, pending.preview_id);
  assert.throws(() => new ConnectionStore({ ...c, encryptionKey: randomBytes(32).toString("hex") }).unseal(encodedPending!));

  const oldAssertion = await signDelegation(c, owner.id, applied.preview_id);
  const replacement = await generateKeyPair("ES256", { extractable: true });
  const oldPublic = { kty: "EC" as const, crv: "P-256" as const, x: c.signingJwk.x, y: c.signingJwk.y, kid: c.signingJwk.kid };
  c.previousPublicKeys = [oldPublic];
  c.signingJwk = { ...await exportJWK(replacement.privateKey), kid: "rotated-test" } as ConnectConfig["signingJwk"];
  const overlap = createLocalJWKSet({ keys: [oldPublic, { ...await exportJWK(replacement.publicKey), kid: "rotated-test" }] });
  assert.equal((await jwtVerify(oldAssertion, overlap, { issuer: c.origin + "/connect-ai", audience: c.apiBase })).payload.sub, owner.id);
  await assert.rejects(jwtVerify(oldAssertion, replacement.publicKey));
  // Real website runtime/crypto/client with an explicitly synthetic durable SQL receipt.
  const originalFetch = globalThis.fetch; let receiptRecoveries = 0;
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof originalFetch>[0], init?: Parameters<typeof originalFetch>[1]) => {
    const url = new URL(String(input));
    if (url.origin !== c.apiOrigin) return originalFetch(input, init);
    if (url.pathname === "/.well-known/saker" || url.pathname === "/api/v1/instance") return Response.json({ discovery_version: 1, instance_id: instanceId, canonical_origin: c.apiOrigin, api_base_uri: c.apiBase, supported_api_versions: [1], auth_issuer: c.primaryIssuer, capabilities: ["profile_read_v1", "planner_changes_v1"], minimum_client_version: 1 });
    const claim = await jwtVerify(new Headers(init?.headers).get("authorization")!.slice(7), replacement.publicKey, { issuer: c.origin + "/connect-ai", audience: c.apiBase });
    assert.equal(claim.protectedHeader.kid, "rotated-test"); assert.equal(claim.payload.sub, owner.id);
    if (url.pathname === "/api/v1/me") return Response.json({ id: accountA, instance_id: instanceId, permissions: [...PERMISSIONS] });
    assert.equal(url.pathname, "/api/v1/planner/changes/apply");
    assert.equal(claim.payload.approved_preview_id, applied.preview_id);
    assert.equal(JSON.parse(String(init?.body)).preview_id, applied.preview_id);
    receiptRecoveries++;
    return Response.json({ status: "applied", preview_id: applied.preview_id, duplicate: true, effects: [{ id: workoutId, version: 8, deleted: false }] });
  });
  const runtime = createRuntime(c, store, keys);
  assert.equal((await runtime.deployment.authorize(await token(), AbortSignal.timeout(5000))).subject, accountA);
  await assert.rejects(runtime.deployment.authorize(await token({ sub: "retired-restore-fixture" }), AbortSignal.timeout(5000)));
  const caller = { subject: accountA, connectionId: owner.id, clientId: owner.clientId, instanceId, scopes: ["planner:write" as const], expiresAt: Date.now()/1000+50, apiAccessToken: "unused-fixture" };
  assert.equal((await runtime.deployment.applyApproved!(caller, applied.preview_id, AbortSignal.timeout(5000)))?.status, "applied");
  assert.equal((await runtime.deployment.applyApproved!(caller, applied.preview_id, AbortSignal.timeout(5000)) as { duplicate: boolean }).duplicate, true);
  assert.equal(await runtime.deployment.applyApproved!(caller, pending.preview_id, AbortSignal.timeout(5000)), null);
  assert.equal(receiptRecoveries, 2); // Only exact old receipt reads, no fresh proposal or mutation path.
});
test("actual MCP SDK preview/apply over HTTP requires a stored approval; cross-user/client, retries, stale edits and revoke", async (t) => {
  const { c, store, owner, token, keys, signing } = await setup(t);
  let current = structuredClone(workout);
  let saved: PlanPreview | null = null;
  let applied = false;
  let applyCount = 0;
  let apiRevoked = false;
  const seenClaims: Record<string, unknown>[] = [];
  // Synthetic semantic backend, real signatures/HTTP/client/Redis. Not hosted API acceptance.
  const api = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url!, c.apiOrigin);
      const json = (status: number, value: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      };
      const error = (status: number, code: string) =>
        json(status, {
          error: {
            code,
            failure_kind: "permanent",
            message: "PRIVATE",
            request_id: randomUUID(),
          },
        });
      if (
        url.pathname === "/.well-known/saker" ||
        url.pathname === "/api/v1/instance"
      )
        return json(200, {
          discovery_version: 1,
          instance_id: instanceId,
          canonical_origin: c.apiOrigin,
          api_base_uri: c.apiBase,
          supported_api_versions: [1],
          auth_issuer: c.primaryIssuer,
          capabilities: ["profile_read_v1", "planner_changes_v1"],
          minimum_client_version: 1,
        });
      let claims;
      try {
        claims = (
          await jwtVerify(
            (req.headers.authorization ?? "").slice(7),
            signing.publicKey,
            { issuer: c.origin + "/connect-ai", audience: c.apiBase },
          )
        ).payload;
      } catch {
        return error(401, "invalid_token");
      }
      seenClaims.push(claims);
      if (
        apiRevoked ||
        claims.sub !== owner.id ||
        claims.client_id !== "saker_website"
      )
        return error(401, "revoked");
      if (url.pathname === "/api/v1/me")
        return json(200, {
          id: accountA,
          instance_id: instanceId,
          permissions: PERMISSIONS,
        });
      if (url.pathname === "/api/v1/planner/workouts/" + workoutId)
        return json(200, current);
      let body = "";
      for await (const part of req) body += part.toString();
      const input = body ? JSON.parse(body) : {};
      if (url.pathname === "/api/v1/planner/changes/preview") {
        if (input.actions.some((a: { id: string }) => a.id !== workoutId))
          return error(404, "not_found");
        saved = preview();
        saved.actions = input.actions;
        return json(200, saved);
      }
      if (url.pathname === "/api/v1/planner/changes/apply") {
        if (!saved || input.preview_id !== saved.preview_id)
          return error(404, "not_found");
        if (claims.approved_preview_id !== saved.preview_id)
          return error(403, "approval_required");
        if (!applied && current.version !== 7)
          return error(409, "plan_conflict");
        const duplicate = applied;
        if (!applied) {
          current = { ...current, scheduled_date: "2026-10-07", version: 8 };
          applied = true;
          applyCount++;
        }
        return json(200, {
          status: "applied",
          preview_id: saved.preview_id,
          duplicate,
          effects: [{ id: workoutId, version: 8, deleted: false }],
        });
      }
      return error(404, "not_found");
    })().catch(() => res.writeHead(500).end());
  });
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  c.apiOrigin = "http://127.0.0.1:" + (api.address() as { port: number }).port;
  c.apiBase = c.apiOrigin + "/api/v1";
  const runtime = createRuntime(c, store, keys);
  const endpoint = createEndpoint(runtime.deployment);
  const mcp = createServer((req, res) => {
    void (async () => {
      let body = "";
      for await (const part of req) body += part.toString();
      const response = await endpoint(
        new Request(c.origin + req.url, {
          method: req.method,
          headers: req.headers as Record<string, string>,
          ...(req.method === "POST" ? { body } : {}),
        }),
      );
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    })().catch(() => res.writeHead(500).end());
  });
  mcp.listen(0, "127.0.0.1");
  await once(mcp, "listening");
  t.after(async () => {
    api.closeAllConnections();
    mcp.closeAllConnections();
    await Promise.all([
      new Promise<void>((r) => api.close(() => r())),
      new Promise<void>((r) => mcp.close(() => r())),
    ]);
  });
  const client = new Client({ name: "connect-ai-security", version: "1" });
  t.after(() => client.close());
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(
        "http://127.0.0.1:" + (mcp.address() as { port: number }).port + "/mcp",
      ),
      {
        requestInit: {
          headers: { Authorization: "Bearer " + (await token()) },
        },
      },
    ),
  );
  const result = await client.callTool({
    name: "preview_training_plan_changes",
    arguments: { request_id: randomUUID(), actions: preview().actions },
  });
  assert.equal(result.isError, undefined);
  const p = saved! as PlanPreview;
  assert.ok(
    (
      (result.structuredContent as Record<string, unknown>).review_url as string
    ).startsWith(c.origin + "/connect-ai/review/"),
  );
  let apply = await client.callTool({
    name: "apply_training_plan_changes",
    arguments: { preview_id: p.preview_id },
  });
  assert.equal(
    (apply.structuredContent as Record<string, unknown>).status,
    "approval_required",
  );
  assert.equal(applyCount, 0);
  assert.equal(
    await store.approved({ ...owner, clientId: "inspector" }, p.preview_id),
    false,
  );
  assert.equal(await store.approve({ ...owner, owner: accountB }, p), false);
  assert.equal(await store.approve(owner, p), true);
  const caller = await runtime.deployment.authorize(
    await token(),
    AbortSignal.timeout(5000),
  );
  assert.equal(
    await runtime.deployment.applyApproved!(
      { ...caller, clientId: "inspector" },
      p.preview_id,
      AbortSignal.timeout(5000),
    ).catch(() => "denied"),
    "denied",
  );
  current.version = 9;
  apply = await client.callTool({
    name: "apply_training_plan_changes",
    arguments: { preview_id: p.preview_id },
  });
  assert.equal(apply.isError, true);
  assert.match(JSON.stringify(apply), /data changed/);
  assert.equal(applyCount, 0);
  current.version = 7; // Synthetic backend reset for independent success/retry path.
  apply = await client.callTool({
    name: "apply_training_plan_changes",
    arguments: { preview_id: p.preview_id },
  });
  assert.equal(
    (apply.structuredContent as Record<string, unknown>).status,
    "applied",
  );
  apply = await client.callTool({
    name: "apply_training_plan_changes",
    arguments: { preview_id: p.preview_id },
  });
  assert.equal(
    (apply.structuredContent as Record<string, unknown>).duplicate,
    true,
  );
  assert.equal(applyCount, 1);
  const detail = await client.callTool({
    name: "get_planned_workout",
    arguments: { id: workoutId },
  });
  assert.equal(
    (detail.structuredContent as Record<string, unknown>).scheduled_date,
    "2026-10-07",
  );
  const forbiddenRequest = (bearer: string, name: string, args: unknown) =>
    endpoint(
      new Request(c.origin + "/mcp", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + bearer,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      }),
    );
  assert.equal(
    (
      await forbiddenRequest(
        await token({ scope: "profile:read planner:read" }),
        "apply_training_plan_changes",
        { preview_id: p.preview_id },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await forbiddenRequest(
        await token({ scope: "profile:read planner:read" }),
        "preview_training_plan_changes",
        { request_id: randomUUID(), actions: preview().actions },
      )
    ).status,
    403,
  );
  const forged = await client.callTool({
    name: "apply_training_plan_changes",
    arguments: { preview_id: p.preview_id, approved: true },
  });
  assert.equal(forged.isError, true);
  const foreign = await client.callTool({
    name: "preview_training_plan_changes",
    arguments: {
      request_id: randomUUID(),
      actions: [{ ...preview().actions[0], id: accountB }],
    },
  });
  assert.equal(foreign.isError, true);
  const readOnly = await runtime.deployment.authorize(
    await token({ scope: "profile:read planner:read" }),
    AbortSignal.timeout(5000),
  );
  assert.ok(!readOnly.scopes.includes("planner:write"));
  await assert.rejects(
    runtime.deployment.authorize(
      await token({ azp: "inspector" }),
      AbortSignal.timeout(5000),
    ),
  );
  await assert.rejects(
    runtime.deployment.authorize(
      await token({ sub: "immutable-B" }),
      AbortSignal.timeout(5000),
    ),
  );
  apiRevoked = true;
  await assert.rejects(
    runtime.deployment.authorize(await token(), AbortSignal.timeout(5000)),
  );
  apiRevoked = false;
  await store.revoke(owner.id, accountA);
  await assert.rejects(
    runtime.deployment.authorize(await token(), AbortSignal.timeout(5000)),
  );
  assert.equal(await store.approved(owner, p.preview_id), false);
  assert.ok(seenClaims.every((x) => x.sub === owner.id && !("role" in x)));
  // Every Saker API call carried its own delegation: no jti was ever presented twice.
  const jtis = seenClaims.map((x) => x.jti);
  assert.ok(jtis.length > 3 && jtis.every((jti) => typeof jti === "string"));
  assert.equal(new Set(jtis).size, jtis.length);
});

test("an approval expires with the preview it approves and is refused once the preview is gone", async (t) => {
  const { store, owner } = await setup(t);
  const live = preview();
  await store.savePreview(owner, live);
  assert.equal(await store.approve(owner, live), true);
  const approvalTtl = await store.command(["TTL", store.key("approval", owner.id + ":" + live.preview_id)]) as number;
  const previewTtl = await store.command(["TTL", store.key("preview", owner.id + ":" + live.preview_id)]) as number;
  assert.ok(approvalTtl > 0 && approvalTtl <= previewTtl && approvalTtl <= 900, "approval TTL " + approvalTtl);
  assert.equal(await store.approve(owner, live), true, "approving again is idempotent");
  const gone = preview();
  await store.savePreview(owner, gone);
  await store.command(["DEL", store.key("preview", owner.id + ":" + gone.preview_id)]);
  assert.equal(await store.approve(owner, gone), false);
  assert.equal(await store.approved(owner, gone.preview_id), false);
});
