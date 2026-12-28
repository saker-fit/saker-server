import "server-only";

import { reportDiagnostic } from "@/lib/security/diagnostics";
import { rpcNotInSnapshot } from "@/lib/supabase/typed";

import { createGuardedAdminClient } from "./client";

/**
 * Following across servers, as `public.admin_federation_servers()` reports it
 * (app migrations 20261221110000 and 20261221130000). `following` (people here
 * who follow someone on that server) is null until 20261221130000 is applied.
 */
export interface FederationServers {
  enabled: boolean;
  clubsEnabled: boolean;
  blocked: Array<{ origin: string; createdAt: string | null }>;
  servers: Array<{ origin: string; following: number | null; people: number }>;
}

const ORIGIN_RE = /^https?:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/;

export function parseFederationServers(raw: unknown): FederationServers | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.enabled !== "boolean" || typeof value.clubs_enabled !== "boolean" || !Array.isArray(value.blocked) || !Array.isArray(value.servers)) return null;
  const blocked: FederationServers["blocked"] = [];
  for (const row of value.blocked as Array<Record<string, unknown>>) {
    if (typeof row?.origin !== "string" || !ORIGIN_RE.test(row.origin)) return null;
    blocked.push({ origin: row.origin, createdAt: typeof row.created_at === "string" ? row.created_at : null });
  }
  const servers: FederationServers["servers"] = [];
  for (const row of value.servers as Array<Record<string, unknown>>) {
    if (typeof row?.origin !== "string" || row.origin.length > 300 || typeof row.people !== "number" || !Number.isInteger(row.people) || row.people < 0) return null;
    let following: number | null = null;
    if (row.following !== undefined) {
      if (typeof row.following !== "number" || !Number.isInteger(row.following) || row.following < 0) return null;
      following = row.following;
    }
    servers.push({ origin: row.origin, following, people: row.people });
  }
  return { enabled: value.enabled, clubsEnabled: value.clubs_enabled, blocked, servers };
}

export async function loadFederationServers(): Promise<FederationServers | "missing" | null> {
  try {
    const { data, error } = await rpcNotInSnapshot(await createGuardedAdminClient(), "admin_federation_servers", {});
    if (error) {
      if (error.code === "PGRST202" || error.code === "42883") return "missing";
      throw error;
    }
    return parseFederationServers(data);
  } catch (error) {
    reportDiagnostic("admin.federation_reports", "failed", error);
    return null;
  }
}

/** "https://fit.example.com" from what an admin types ("fit.example.com", a full URL, a trailing slash). */
export function normalizeOrigin(raw: unknown): string | null {
  let text = String(raw ?? "").trim().toLowerCase();
  if (!text) return null;
  if (!/^https?:\/\//.test(text)) text = "https://" + text;
  try {
    const url = new URL(text);
    const origin = `${url.protocol}//${url.host}`;
    return ORIGIN_RE.test(origin) ? origin : null;
  } catch {
    return null;
  }
}
