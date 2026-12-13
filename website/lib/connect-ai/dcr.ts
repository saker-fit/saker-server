import { createHash } from "node:crypto";
import { z } from "zod";
import { ASSISTANT_FAMILIES, type AssistantFamily, type ConnectConfig } from "./config.ts";
import { boundedJson, timeout } from "./http.ts";
import type { ConnectionStore } from "./store.ts";
import { RequestRateLimited } from "../mcp/access.ts";
import { STANDARD_CALLBACKS } from "./redirect-trust.ts";

/** What Saker shows and binds for a dynamically registered assistant client. */
export interface RegisteredClient {
  readonly family: AssistantFamily;
  readonly name: string;
  readonly host: string;
}
export type ClientLookup = (clientId: string, identity: string) => Promise<RegisteredClient | null>;
export class LookupRateLimited extends RequestRateLimited {}

const LOOPBACK = new Set<string>(ASSISTANT_FAMILIES.local.hosts);

/**
 * Accept only when every registered redirect URI belongs to one assistant
 * family: for hosted assistants, exactly one of the standard connector
 * callbacks (never another path on the same host, which could be a custom GPT
 * or other third-party tool); for local clients, a loopback address on any
 * port (RFC 8252 section 7.3). Any foreign, malformed or mixed URI rejects the
 * whole client.
 */
export function classifyRedirects(callbacks: readonly string[]): { family: AssistantFamily; host: string } | null {
  if (!callbacks.length || callbacks.length > 20) return null;
  let family: AssistantFamily | null = null;
  let host = "";
  for (const raw of callbacks) {
    let url: URL;
    try { url = new URL(raw); } catch { return null; }
    if (url.username || url.password || url.hash) return null;
    const hostname = url.hostname.toLowerCase();
    let found: AssistantFamily | null = null;
    if (LOOPBACK.has(hostname)) {
      if (url.protocol === "http:" || url.protocol === "https:") found = "local";
    } else if (url.protocol === "https:" && !url.port) {
      for (const name of ["chatgpt", "claude"] as const)
        if (
          (ASSISTANT_FAMILIES[name].hosts as readonly string[]).includes(hostname) &&
          STANDARD_CALLBACKS[name].includes(raw)
        )
          found = name;
    }
    if (!found || (family && family !== found)) return null;
    family = found;
    host ||= found === "local" ? "localhost" : hostname;
  }
  return family ? { family, host } : null;
}

const managementClient = z.object({
  client_id: z.string(),
  name: z.string().max(512).optional(),
  callbacks: z.array(z.string().max(2048)).max(100).optional(),
  is_first_party: z.boolean().optional(),
  app_type: z.string().max(64).optional(),
});
const cached = z.union([
  z.strictObject({ rejected: z.literal(true) }),
  z.strictObject({
    family: z.enum(Object.keys(ASSISTANT_FAMILIES) as [AssistantFamily, ...AssistantFamily[]]),
    name: z.string().max(80),
    host: z.string().max(253),
  }),
]);

export function displayName(value: string | undefined) {
  // Registered names are client-controlled; keep them short and printable.
  const clean = (value ?? "").replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, "").trim();
  return clean.slice(0, 80) || "MCP client";
}

/**
 * Looks clients up through the Auth0 Management API with client credentials,
 * caching decisions briefly in Redis. Failures throw (a 503 to the caller), so a
 * Management API outage is never reported as an invalid token.
 */
export function createClientLookup(
  c: ConnectConfig,
  store: ConnectionStore,
  fetcher: typeof fetch = fetch,
): ClientLookup | undefined {
  const dcr = c.dcr;
  if (!dcr) return undefined;
  const base = "https://" + dcr.managementDomain;
  let token: { value: string; expires: number } | null = null;
  async function managementToken() {
    if (token && token.expires > Date.now()) return token.value;
    const response = await fetcher(base + "/oauth/token", {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: timeout(),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "client_credentials",
        client_id: dcr!.managementClientId,
        client_secret: dcr!.managementClientSecret,
        audience: base + "/api/v2/",
      }),
    });
    const body = z
      .object({ access_token: z.string().min(1).max(16384), expires_in: z.number().int().positive() })
      .parse(await boundedJson(response, 32768));
    // Process memory only; the Management credential never enters Redis.
    token = { value: body.access_token, expires: Date.now() + Math.max(0, body.expires_in - 60) * 1000 };
    return token.value;
  }
  return async (clientId, identity) => {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(clientId)) return null;
    const key = store.key("dcr-client", createHash("sha256").update(clientId).digest("hex"));
    const hit = await store.get<unknown>(key);
    if (hit !== null) {
      const decision = cached.parse(hit);
      return "rejected" in decision ? null : decision;
    }
    // Registration is open, so each verified identity may only force a few uncached lookups.
    if (!(await store.rateLimit("dcr-lookup:" + identity))) throw new LookupRateLimited();
    const fields = "client_id,name,callbacks,is_first_party,app_type";
    const request = () => managementToken().then((access) => fetcher(
      base + "/api/v2/clients/" + encodeURIComponent(clientId) + "?fields=" + fields + "&include_fields=true",
      { headers: { Authorization: "Bearer " + access }, redirect: "error", cache: "no-store", signal: timeout() },
    ));
    let decision: RegisteredClient | null = null;
    try {
      let response = await request();
      if (response.status === 401) {
        token = null;
        response = await request();
      }
      if (response.status === 404) {
        void response.body?.cancel().catch(() => {});
      } else {
        const client = managementClient.parse(await boundedJson(response, 65536));
        const redirects = client.client_id === clientId &&
          client.is_first_party !== true &&
          client.app_type !== "non_interactive"
          ? classifyRedirects(client.callbacks ?? [])
          : null;
        if (redirects) decision = { ...redirects, name: displayName(client.name) };
      }
    } catch {
      // Provider payloads and network details never leave this function.
      throw new Error("Client registry unavailable");
    }
    await store.command(["SET", key, JSON.stringify(decision ?? { rejected: true }), "EX", decision ? 300 : 60]);
    return decision;
  };
}
