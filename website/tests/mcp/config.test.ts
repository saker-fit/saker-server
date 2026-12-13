import assert from "node:assert/strict";
import { test } from "node:test";
import { readConfig, connectionOrigin, resource, delegationIssuer } from "../../lib/connect-ai/config.ts";

const env = {
  CONNECT_AI_ENABLED: "true",
  CONNECT_AI_ORIGIN: "https://saker.example",
  SAKER_API_ORIGIN: "https://saker.example",
  SAKER_API_BASE_URI: "https://api.saker.example/api/v1",
  SAKER_API_INSTANCE_ID: "1560006f-fa87-4f53-9a96-4a86d0682287",
  SAKER_PRIMARY_AUTH_ISSUER: "https://primary.example/auth/v1",
  CONNECT_AI_OAUTH_ISSUER: "https://external.example/",
  CONNECT_AI_LINK_CLIENT_ID: "link-client",
  CONNECT_AI_LINK_CLIENT_SECRET: "synthetic-secret",
  CONNECT_AI_CLIENTS_JSON: JSON.stringify([
    { id: "inspector", name: "MCP Inspector" },
  ]),
  CONNECT_AI_SIGNING_JWK: JSON.stringify({
    kty: "EC",
    crv: "P-256",
    x: "x",
    y: "y",
    d: "d",
    kid: "synthetic-key",
  }),
  CONNECT_AI_ENCRYPTION_KEY: "ab".repeat(32),
  CONNECT_AI_REDIS_URL: "https://legacy.example",
  CONNECT_AI_REDIS_TOKEN: "legacy-token",
};

test("Redis configuration uses a complete provider credential pair", () => {
  assert.throws(() => readConfig({ ...env, CONNECT_AI_REQUIRE_VERIFIED_EMAIL: "yes" }));
  assert.equal(readConfig({ ...env, CONNECT_AI_REQUIRE_VERIFIED_EMAIL: "true" })?.requireVerifiedEmail, true);
  assert.equal(readConfig(env)?.redisUrl, "https://legacy.example");
  assert.equal(readConfig(env)?.redisToken, "legacy-token");
  const marketplace = {
    ...env,
    CONNECT_AI_REDIS_URL: "rediss://integration.example:6379",
    CONNECT_AI_KV_REST_API_URL: "https://primary.example",
    CONNECT_AI_KV_REST_API_TOKEN: "write-token",
    CONNECT_AI_KV_REST_API_READ_ONLY_TOKEN: "read-only-token",
  };
  assert.equal(readConfig(marketplace)?.redisUrl, "https://primary.example");
  assert.equal(readConfig(marketplace)?.redisToken, "write-token");
  const { CONNECT_AI_KV_REST_API_TOKEN, ...missingToken } = marketplace;
  assert.throws(() => readConfig(missingToken));
  const { CONNECT_AI_KV_REST_API_URL, ...missingUrl } = marketplace;
  assert.throws(() => readConfig(missingUrl));
  assert.throws(() =>
    readConfig({
      ...marketplace,
      CONNECT_AI_KV_REST_API_URL: "rediss://integration.example:6379",
    }),
  );
  assert.throws(() =>
    readConfig({ ...marketplace, CONNECT_AI_KV_REST_API_TOKEN: "" }),
  );
});
test("optional app connection origin preserves public MCP/issuer and validates exact independent HTTPS origins", () => {
  const old = readConfig(env)!;
  assert.equal(connectionOrigin(old), old.origin);
  assert.equal(old.connectionOrigin, old.origin);
  const app = readConfig({ ...env, CONNECT_AI_CONNECTION_ORIGIN: "https://app.saker.example" })!;
  assert.equal(connectionOrigin(app), "https://app.saker.example");
  assert.equal(resource(app), "https://saker.example/mcp");
  assert.equal(delegationIssuer(app), "https://saker.example/connect-ai");
  for (const origin of ["http://app.saker.example", "https://app.saker.example/path", "https://app.saker.example/", "https://external.example", "https://primary.example", "https://user:password@app.saker.example"]) assert.throws(() => readConfig({ ...env, CONNECT_AI_CONNECTION_ORIGIN: origin }));
});
