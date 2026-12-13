import "server-only";

import { getRuntime } from "@/lib/connect-ai/runtime";
import { reportDiagnostic } from "@/lib/security/diagnostics";
import { rpcByName } from "@/lib/supabase/typed";

/**
 * One account's AI assistant connections, for /ops/accounts/<id>.
 *
 * The list and its dates come from the database (`admin_account_ai_connections`,
 * service role only: id, permissions, created and revoked times). The client's
 * display name and redirect host come from the connection store, read by id;
 * nothing secret is read (no tokens, grants or identity values), and nothing is
 * scanned: only the ids the database returned are looked up.
 */
export interface AdminAiConnection {
  id: string;
  permissions: string[];
  createdAt: string;
  revokedAt: string | null;
  /** From the store; null when it could not be read or the client has not claimed the link yet. */
  clientName: string | null;
  clientHost: string | null;
  /** "waiting": the link was made but no assistant has used it yet. */
  status: "connected" | "waiting" | "revoked";
  /** Whether a verified request came in the last hour; null when it could not be checked. Nothing older is recorded. */
  usedInLastHour: boolean | null;
}

export type AdminAiConnections =
  | { state: "ready"; items: AdminAiConnection[]; storeReadable: boolean }
  /** The database function is not on this database yet. */
  | { state: "missing" }
  | { state: "unavailable" };

type Store = {
  connection(id: string): Promise<{ owner: string; revoked: boolean; clientName?: string; clientHost?: string; pendingUntil?: number } | null>;
  verifiedAt(id: string): Promise<string | null>;
};

function parseItems(raw: unknown): Array<Pick<AdminAiConnection, "id" | "permissions" | "createdAt" | "revokedAt">> | null {
  const items = (raw as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return null;
  const parsed = [];
  for (const item of items as Array<Record<string, unknown>>) {
    if (typeof item?.id !== "string" || typeof item.created_at !== "string" || !Array.isArray(item.permissions)) return null;
    if (!(item.revoked_at === null || typeof item.revoked_at === "string")) return null;
    parsed.push({
      id: item.id,
      permissions: item.permissions.filter((permission): permission is string => typeof permission === "string"),
      createdAt: item.created_at,
      revokedAt: item.revoked_at as string | null,
    });
  }
  return parsed;
}

export async function loadAccountAiConnections(admin: unknown, userId: string, store?: Store | null): Promise<AdminAiConnections> {
  let rows: ReturnType<typeof parseItems>;
  try {
    const { data, error } = await rpcByName(admin, "admin_account_ai_connections", { p_user: userId });
    if (error) {
      if (error.code === "PGRST202" || error.code === "42883") return { state: "missing" };
      throw error;
    }
    rows = parseItems(data);
    if (!rows) throw new Error("Unexpected AI connection list shape");
  } catch (error) {
    reportDiagnostic("admin.query", "failed", error);
    return { state: "unavailable" };
  }

  const connectionStore = store === undefined ? (getRuntime()?.store ?? null) : store;
  let storeReadable = connectionStore !== null;
  const items = await Promise.all(
    rows.map(async (row): Promise<AdminAiConnection> => {
      const base = { ...row, clientName: null, clientHost: null, usedInLastHour: null };
      if (row.revokedAt) return { ...base, status: "revoked" };
      if (!connectionStore) return { ...base, status: "connected" };
      try {
        const [record, verified] = await Promise.all([connectionStore.connection(row.id), connectionStore.verifiedAt(row.id)]);
        // A record that is not this account's, or is revoked there, adds nothing.
        const own = record && !record.revoked && record.owner === userId ? record : null;
        return {
          ...base,
          clientName: own?.clientName ?? null,
          clientHost: own?.clientHost ?? null,
          status: own?.pendingUntil ? "waiting" : "connected",
          usedInLastHour: verified !== null,
        };
      } catch (error) {
        reportDiagnostic("admin.query", "failed", error);
        storeReadable = false;
        return { ...base, status: "connected" };
      }
    }),
  );
  return { state: "ready", items, storeReadable };
}
