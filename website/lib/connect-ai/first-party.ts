import "server-only";
import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import { getSupabaseAnonKey, getSupabaseUrl } from "../supabase/env.ts";
import { createSupabaseServerClient } from "../supabase/server.ts";
import { isSakerAccountUser } from "../auth/saker-account.ts";
import { PERMISSIONS, connectionOrigin, type ConnectConfig } from "./config.ts";
import { boundedJson, timeout } from "./http.ts";
import { AccessDenied } from "../mcp/access.ts";
import { getEmailOwnershipStatus } from "../auth/email-ownership";

function rejectAuthFailure(error: unknown): never {
  const value=error as {name?:string;code?:string;status?:number}|null;
  if(value?.status===429 || value?.name==="AuthRetryableFetchError") throw new Error("Saker identity verification is temporarily unavailable.");
  if(value?.name==="AuthSessionMissingError" || value?.code==="auth_session_missing" ||
    (typeof value?.status==="number" && value.status>=400 && value.status<500)) throw new AccessDenied(401);
  throw new Error("Saker identity verification is temporarily unavailable.");
}

export async function firstParty() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if(error)rejectAuthFailure(error);
  if (!isSakerAccountUser(user)) throw new AccessDenied(401);
  // getUser validated the session above; session token never enters a client prop/result.
  const {
    data: { session }, error:sessionError,
  } = await supabase.auth.getSession();
  if(sessionError)rejectAuthFailure(sessionError);
  if (!session || session.user.id !== user.id) throw new AccessDenied(401);
  return { owner: user.id, token: session.access_token };
}
/**
 * The Saker app's own session, sent as `Authorization: Bearer <access token>`.
 * No cookie is read, so a browser cannot ride this path cross-site, and the
 * token is only ever forwarded to Supabase Auth and the user's own RPCs.
 * Tokens minted for third parties (client_id / saker_scopes claims) are refused.
 */
export async function bearerFirstParty(request: Request) {
  const match = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(request.headers.get("authorization") ?? "");
  if (!match || match[1].length > 8192) throw new AccessDenied(401);
  const token = match[1];
  let claims: Record<string, unknown>;
  try { claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")) as Record<string, unknown>; }
  catch { throw new AccessDenied(401); }
  if (typeof claims !== "object" || claims === null || "client_id" in claims || "saker_scopes" in claims) throw new AccessDenied(401);
  const supabase = createClient(getSupabaseUrl(), getSupabaseAnonKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: "Bearer " + token } },
  });
  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error) rejectAuthFailure(error);
  if (!isSakerAccountUser(user)) throw new AccessDenied(401);
  // getUser can accept a still-signed token after sign-out everywhere or a
  // started deletion; the cookie paths check this live fence, so this one does too.
  const access = await supabase.rpc("saker_account_access_allowed");
  if (access.error) throw new Error("Saker identity verification is temporarily unavailable.");
  if (access.data !== true) throw new AccessDenied(401);
  return { owner: user.id, emailOwnership: () => getEmailOwnershipStatus(supabase) };
}
/** A live, caller-derived status; failures are dependency errors, never guest/proof success. */
export async function firstPartyEmailOwnership() {
  return getEmailOwnershipStatus(await createSupabaseServerClient());
}
const connection = z.object({
  id: z.uuid({ version: "v4" }),
  permissions: z.array(z.enum(PERMISSIONS)),
  created_at: z.string(),
  revoked_at: z.string().nullable().optional(),
});
export async function manageConnection(
  c: ConnectConfig,
  token: string,
  method: "GET" | "POST" | "DELETE",
  input?: string | string[],
) {
  const suffix =
    method === "DELETE" ? "/" + z.uuid({ version: "v4" }).parse(input) : "";
  const response = await fetch(c.apiBase + "/ai/connections" + suffix, {
    method,
    headers: {
      Authorization: "Bearer " + token,
      // Bodyless DELETE must not trigger the API JSON parser.
      ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
    },
    ...(method === "POST"
      ? { body: JSON.stringify({ permissions: input }) }
      : {}),
    redirect: "error",
    cache: "no-store",
    signal: timeout(),
  });
  if (response.status === 401 || response.status === 403)
    throw new AccessDenied(response.status);
  const data = await boundedJson(response, 65536);
  if (method === "GET")
    return z.object({ items: z.array(connection).max(100) }).parse(data);
  if (method === "POST") return connection.parse(data);
  return z.object({ revoked: z.literal(true) }).parse(data);
}
export function requireSameOrigin(request: Request, c: ConnectConfig) {
  const origin = connectionOrigin(c);
  if (
    new URL(request.url).origin !== origin ||
    request.headers.get("origin") !== origin ||
    request.headers.get("sec-fetch-site") === "cross-site"
  )
    throw new AccessDenied(403);
}
