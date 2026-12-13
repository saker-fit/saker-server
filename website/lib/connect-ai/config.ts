import { z } from "zod";
import { READ_SCOPES, WRITE_SCOPES } from "../mcp/access.ts";
export const PERMISSIONS = [...READ_SCOPES, ...WRITE_SCOPES] as const;
export type Permission = (typeof PERMISSIONS)[number];
/**
 * Dynamically registered clients are accepted only when every registered
 * redirect URI belongs to one family. Loopback covers desktop and CLI clients.
 */
export const ASSISTANT_FAMILIES = {
  chatgpt: { name: "ChatGPT", hosts: ["chatgpt.com", "chat.openai.com"] },
  claude: { name: "Claude", hosts: ["claude.ai", "claude.com"] },
  local: { name: "Desktop or CLI MCP client", hosts: ["localhost", "127.0.0.1", "[::1]"] },
} as const;
export type AssistantFamily = keyof typeof ASSISTANT_FAMILIES;
export const isAssistantFamily = (v: unknown): v is AssistantFamily =>
  typeof v === "string" && Object.hasOwn(ASSISTANT_FAMILIES, v);
const https = z
  .string()
  .url()
  .refine((v) => {
    const u = new URL(v);
    return (
      u.protocol === "https:" &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash
    );
  });
const schema = z.object({
  origin: https.refine((v) => new URL(v).origin === v),
  connectionOrigin: https.refine((v) => new URL(v).origin === v).optional(),
  requireVerifiedEmail: z.boolean().optional(),
  apiOrigin: https.refine((v) => new URL(v).origin === v),
  apiBase: https.refine((v) => v.endsWith("/api/v1")),
  instanceId: z.uuid(),
  primaryIssuer: https,
  /**
   * Which authorization server MCP clients are sent to. "saker" means this site
   * issues the assistant's tokens after a normal Saker sign-in and consent;
   * "auth0" keeps the separate AI connection identity until it is retired.
   */
  authorizationServer: z.enum(["saker", "auth0"]),
  // Auth0 settings: required while it is the advertised server; optional afterwards,
  // when they only keep already-linked Auth0 connectors working.
  oauthIssuer: https.refine(
    (v) => v.endsWith("/") && new URL(v).pathname === "/",
  ).optional(),
  linkingClientId: z.string().min(1).max(256).optional(),
  linkingClientSecret: z.string().min(1).optional(),
  clients: z
    .array(
      z
        .object({
          id: z.string().min(1).max(256),
          name: z.string().min(1).max(60),
        })
        .strict(),
    )
    .max(10),
  dcr: z
    .object({
      managementDomain: z
        .string()
        .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/)
        .max(253),
      managementClientId: z.string().min(1).max(256),
      managementClientSecret: z.string().min(1),
    })
    .strict()
    .optional(),
  signingJwk: z
    .object({
      kty: z.literal("EC"),
      crv: z.literal("P-256"),
      x: z.string(),
      y: z.string(),
      d: z.string(),
      kid: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    })
    .passthrough(),
  previousPublicKeys: z
    .array(
      z
        .object({
          kty: z.literal("EC"),
          crv: z.literal("P-256"),
          x: z.string(),
          y: z.string(),
          kid: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
        })
        .strict(),
    )
    .max(3)
    .optional(),
  encryptionKey: z.string().regex(/^[a-f0-9]{64}$/),
  redisUrl: https.refine((v) => new URL(v).pathname === "/"),
  redisToken: z.string().min(1),
});
export type ConnectConfig = z.infer<typeof schema>;
export function readConfig(
  env: Record<string, string | undefined>,
): ConnectConfig | null {
  if (env.CONNECT_AI_ENABLED !== "true") return null;
  if (env.CONNECT_AI_REQUIRE_VERIFIED_EMAIL !== undefined && !["true", "false"].includes(env.CONNECT_AI_REQUIRE_VERIFIED_EMAIL)) throw new Error("Invalid identity verification setting");
  const authorizationServer = env.CONNECT_AI_AUTHORIZATION_SERVER || "auth0";
  // Vercel's Upstash integration also creates a rediss:// CONNECT_AI_REDIS_URL.
  // Select the REST URL/token as a pair; never mix providers or use its read-only token.
  const marketplaceRedis =
    env.CONNECT_AI_KV_REST_API_URL !== undefined ||
    env.CONNECT_AI_KV_REST_API_TOKEN !== undefined;
  const c = schema.parse({
    origin: env.CONNECT_AI_ORIGIN,
    connectionOrigin: env.CONNECT_AI_CONNECTION_ORIGIN,
    requireVerifiedEmail: env.CONNECT_AI_REQUIRE_VERIFIED_EMAIL === "true",
    authorizationServer,
    apiOrigin: env.SAKER_API_ORIGIN,
    apiBase: env.SAKER_API_BASE_URI,
    instanceId: env.SAKER_API_INSTANCE_ID,
    primaryIssuer: env.SAKER_PRIMARY_AUTH_ISSUER,
    oauthIssuer: env.CONNECT_AI_OAUTH_ISSUER || undefined,
    linkingClientId: env.CONNECT_AI_LINK_CLIENT_ID || undefined,
    linkingClientSecret: env.CONNECT_AI_LINK_CLIENT_SECRET || undefined,
    clients: JSON.parse(env.CONNECT_AI_CLIENTS_JSON ?? "[]"),
    dcr: readDcr(env),
    signingJwk: JSON.parse(env.CONNECT_AI_SIGNING_JWK ?? "null"),
    previousPublicKeys: JSON.parse(
      env.CONNECT_AI_PREVIOUS_PUBLIC_JWKS_JSON ?? "[]",
    ),
    encryptionKey: env.CONNECT_AI_ENCRYPTION_KEY,
    redisUrl: marketplaceRedis
      ? env.CONNECT_AI_KV_REST_API_URL
      : env.CONNECT_AI_REDIS_URL,
    redisToken: marketplaceRedis
      ? env.CONNECT_AI_KV_REST_API_TOKEN
      : env.CONNECT_AI_REDIS_TOKEN,
  });
  c.connectionOrigin ??= c.origin;
  const auth0 = [c.oauthIssuer, c.linkingClientId, c.linkingClientSecret];
  // Auth0 is all-or-nothing, and mandatory while it is the advertised server.
  if (auth0.some((v) => v !== undefined) && auth0.some((v) => v === undefined))
    throw new Error("Incomplete Auth0 settings");
  if (c.authorizationServer === "auth0" && !c.oauthIssuer)
    throw new Error("Incomplete Auth0 settings");
  if (
    new URL(c.primaryIssuer).origin === c.origin ||
    new URL(c.primaryIssuer).origin === connectionOrigin(c) ||
    new Set(c.clients.map((x) => x.id)).size !== c.clients.length ||
    c.clients.some((x) => x.id === c.linkingClientId || x.id.includes(":")) ||
    (c.oauthIssuer &&
      (new URL(c.primaryIssuer).origin === new URL(c.oauthIssuer).origin ||
        new URL(c.oauthIssuer).origin === connectionOrigin(c) ||
        new URL(c.oauthIssuer).origin === c.origin)) ||
    (c.dcr && (!c.oauthIssuer || c.dcr.managementClientId === c.linkingClientId))
  )
    throw new Error("Invalid identity separation");
  if (c.authorizationServer === "auth0" && !c.clients.length && !c.dcr)
    throw new Error("No AI clients configured");
  return c;
}
function readDcr(env: Record<string, string | undefined>) {
  const values = [
    env.CONNECT_AI_AUTH0_MANAGEMENT_DOMAIN,
    env.CONNECT_AI_AUTH0_MANAGEMENT_CLIENT_ID,
    env.CONNECT_AI_AUTH0_MANAGEMENT_CLIENT_SECRET,
  ];
  if (values.every((v) => v === undefined || v === "")) return undefined;
  // A partial set would silently disable paste-a-URL setup; fail the config instead.
  if (values.some((v) => !v)) throw new Error("Incomplete dynamic client settings");
  return {
    managementDomain: values[0],
    managementClientId: values[1],
    managementClientSecret: values[2],
  };
}
export function configured() {
  try {
    return readConfig(process.env);
  } catch {
    return null;
  }
}
export const delegationIssuer = (c: ConnectConfig) => c.origin + "/connect-ai";
export const resource = (c: ConnectConfig) => c.origin + "/mcp";
export const verifiedEmailClaim = (c: Pick<ConnectConfig, "origin">) => c.origin + "/email_verified";
/** First-party UI/cookie origin only; never changes the MCP resource or delegation issuer. */
export const connectionOrigin = (c: Pick<ConnectConfig, "origin" | "connectionOrigin">) => c.connectionOrigin ?? c.origin;
/**
 * Link targets offered on the consent screen: one pending family per assistant
 * when dynamic registration is enabled, plus every pre-registered client.
 */
export function linkTargets(c: Pick<ConnectConfig, "clients" | "dcr">) {
  const families = c.dcr
    ? (Object.keys(ASSISTANT_FAMILIES) as AssistantFamily[]).map((family) => ({
        id: "pending:" + family,
        family,
        name: ASSISTANT_FAMILIES[family].name,
        hosts: [...ASSISTANT_FAMILIES[family].hosts],
        registered: false,
      }))
    : [];
  return [
    ...families,
    ...c.clients.map((client) => ({
      id: client.id,
      family: (/chatgpt|openai/i.test(client.name)
        ? "chatgpt"
        : /claude/i.test(client.name)
          ? "claude"
          : "local") as AssistantFamily,
      name: client.name,
      hosts: [] as string[],
      registered: true,
    })),
  ];
}
export type LinkTarget = ReturnType<typeof linkTargets>[number];
/** How long a family link waits for its assistant to finish OAuth. */
export const PENDING_LINK_SECONDS = 1800;
export const pendingFamily = (clientId: string): AssistantFamily | null => {
  const family = clientId.startsWith("pending:") ? clientId.slice(8) : "";
  return isAssistantFamily(family) ? family : null;
};
export const isLinkTarget = (c: Pick<ConnectConfig, "clients" | "dcr">, id: string) =>
  linkTargets(c).some((target) => target.id === id);
