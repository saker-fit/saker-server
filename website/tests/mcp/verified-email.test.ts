import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { generateKeyPair, SignJWT } from "jose";
import { verifyExternal } from "../../lib/connect-ai/identity.ts";
import { verifiedEmailClaim, type ConnectConfig } from "../../lib/connect-ai/config.ts";

const c = { origin: "https://site.example.test", oauthIssuer: "https://oauth.example.test/", clients: [{ id: "client", name: "Fixture" }], requireVerifiedEmail: true } as ConnectConfig & { oauthIssuer: string };
test("verified-email gate requires the issuer-signed exact boolean and rejects fake metadata", async () => {
  const keys = await generateKeyPair("RS256");
  const token = (claims: Record<string, unknown>) => new SignJWT({ azp: "client", scope: "profile:read", ...claims })
    .setProtectedHeader({ alg: "RS256" }).setIssuer(c.oauthIssuer).setAudience(c.origin + "/mcp")
    .setSubject("auth0|synthetic").setIssuedAt().setExpirationTime("15m").sign(keys.privateKey);
  for (const value of [false, "true", undefined]) {
    await assert.rejects(verifyExternal(c, await token({ [verifiedEmailClaim(c)]: value, user_metadata: { email_verified: true } }), async () => keys.publicKey), error => (error as { status?: number }).status === 401);
  }
  const identity = await verifyExternal(c, await token({ [verifiedEmailClaim(c)]: true }), async () => keys.publicKey);
  assert.equal(identity.clientId, "client");
  assert.equal("email" in identity, false);
  // Staged rollout preserves older flows until the tested provider Action is active.
  await verifyExternal({ ...c, requireVerifiedEmail: false }, await token({}), async () => keys.publicKey);
});

test("Auth0 Action uses provider email ownership only, scopes itself, and emits no email or identity change", async () => {
  const require = createRequire(import.meta.url);
  const { onExecutePostLogin } = require("../../scripts/auth0/require-verified-email.cjs");
  const denied: string[] = []; const claims: [string, unknown][] = [];
  const api = { access: { deny: (message: string) => denied.push(message) },
    idToken: { setCustomClaim: (key: string, value: unknown) => claims.push([key, value]) },
    accessToken: { setCustomClaim: (key: string, value: unknown) => claims.push([key, value]) } };
  const event = { secrets: { LINK_CLIENT_ID: "link", MCP_RESOURCE: "https://saker.fit/mcp" }, client: { client_id: "link" }, user: { email_verified: false, user_metadata: { email_verified: true } } };
  await onExecutePostLogin(event, api);
  assert.deepEqual(denied, ["saker_email_verification_required"]); assert.equal(claims.length, 0);
  await onExecutePostLogin({ ...event, user: { email_verified: true } }, api);
  assert.deepEqual(claims, [["https://saker.fit/email_verified", true], ["https://saker.fit/email_verified", true]]);
  claims.length = 0;
  await onExecutePostLogin({ ...event, client: { client_id: "unrelated" }, user: { email_verified: true } }, api);
  assert.equal(claims.length, 0);
  await onExecutePostLogin({ ...event, client: { client_id: "mcp-client" }, resource_server: { identifier: "https://saker.fit/mcp" }, user: { email_verified: true } }, api);
  assert.equal(claims.length, 2);
});
