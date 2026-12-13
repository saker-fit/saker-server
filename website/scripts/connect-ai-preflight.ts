import {
  configured,
  resource,
  delegationIssuer,
} from "../lib/connect-ai/config.ts";
import { apiOptions } from "../lib/connect-ai/runtime.ts";
import { SakerClient } from "@saker/api-client";
import { ConnectionStore } from "../lib/connect-ai/store.ts";
import { boundedJson, timeout } from "../lib/connect-ai/http.ts";
const c = configured();
if (!c)
  throw new Error("Connect AI is disabled or server configuration is invalid.");
async function json(url: string) {
  return (await boundedJson(
    await fetch(url, {
      redirect: "error",
      signal: timeout(),
      cache: "no-store",
    }),
  )) as Record<string, unknown>;
}
try {
  const discovery = await new SakerClient({
    ...apiOptions(c),
    accessToken: () => {
      throw new Error("No account token in preflight");
    },
  }).discover();
  for (const name of [
    "profile_read_v1",
    "weight_read_v1",
    "nutrition_summary_v1",
    "workouts_read_v1",
    "planner_read_v1",
    "recovery_read_v1",
    "planner_changes_v1",
  ])
    if (!discovery.capabilities.includes(name))
      throw new Error("Missing backend capability " + name);
  // Auth0 is checked while configured (it may still serve already-linked connectors).
  if (c.oauthIssuer) {
    const metadata = await json(
      c.oauthIssuer + ".well-known/openid-configuration",
    );
    if (
      metadata.issuer !== c.oauthIssuer ||
      !(
        metadata.code_challenge_methods_supported as string[] | undefined
      )?.includes("S256")
    )
      throw new Error("OAuth issuer/PKCE metadata mismatch");
    for (const name of ["authorization_endpoint", "token_endpoint", "jwks_uri"]) {
      if (
        typeof metadata[name] !== "string" ||
        new URL(metadata[name]).origin !== new URL(c.oauthIssuer).origin
      )
        throw new Error("Unexpected provider endpoint");
    }
  }
  const advertised = c.authorizationServer === "saker" ? c.origin : c.oauthIssuer;
  if (c.authorizationServer === "saker") {
    const own = await json(c.origin + "/.well-known/oauth-authorization-server");
    if (
      own.issuer !== c.origin ||
      own.registration_endpoint !== c.origin + "/oauth/register" ||
      own.token_endpoint !== c.origin + "/oauth/token" ||
      !(own.code_challenge_methods_supported as string[] | undefined)?.includes("S256")
    )
      throw new Error("saker.fit authorization server metadata mismatch");
  }
  if ((await new ConnectionStore(c).command(["PING"])) !== "PONG")
    throw new Error("Connection store unavailable");
  const prm = await json(
    c.origin + "/.well-known/oauth-protected-resource/mcp",
  );
  if (
    prm.resource !== resource(c) ||
    JSON.stringify(prm.authorization_servers) !==
      JSON.stringify([advertised])
  )
    throw new Error("MCP resource discovery mismatch");
  const jwks = await json(c.origin + "/.well-known/saker-delegation-jwks");
  const publicKeys = jwks.keys as Record<string, unknown>[];
  if (
    !Array.isArray(publicKeys) ||
    !publicKeys.some((k) => k.kid === c.signingJwk.kid) ||
    publicKeys.some((k) => "d" in k)
  )
    throw new Error("Invalid public delegation keys");
  console.log(
    "PASS configuration, backend capabilities, provider discovery/S256, Redis and public MCP/JWKS metadata.",
  );
  console.log(
    "Backend issuer must equal " +
      delegationIssuer(c) +
      ". This preflight does not prove user consent, account data, writes, or revocation.",
  );
} catch {
  console.error(
    "Preflight failed. Check the pinned endpoints, capabilities and server configuration; private upstream details suppressed.",
  );
  process.exitCode = 1;
}
