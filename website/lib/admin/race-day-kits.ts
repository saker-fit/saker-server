import "server-only";

import { reportDiagnostic } from "@/lib/security/diagnostics";
import { rpcNotInSnapshot } from "@/lib/supabase/typed";

import { createGuardedAdminClient } from "./client";

/** A finish-line QR code an organizer asked for in the app. It works only once approved here. */
export interface RaceDayKit {
  id: string;
  hostId: string;
  organizer: string;
  note: string | null;
  expectedFinishers: number;
  status: "pending" | "approved" | "rejected" | "closed";
  claims: number;
  createdAt: string | null;
  /** Null when the race was unlisted or removed since. */
  race: { name: string; date: string; place: string; url: string | null; distances: number; waiting: boolean } | null;
}

const STATUSES = new Set(["pending", "approved", "rejected", "closed"]);

function parseKit(value: unknown): RaceDayKit | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || typeof row.host_id !== "string" || !STATUSES.has(String(row.status))) return null;
  const race = row.race && typeof row.race === "object" ? (row.race as Record<string, unknown>) : null;
  return {
    id: row.id,
    hostId: row.host_id,
    organizer: String(row.organizer ?? ""),
    note: typeof row.note === "string" ? row.note : null,
    expectedFinishers: Number(row.expected_finishers) || 0,
    status: row.status as RaceDayKit["status"],
    claims: Number(row.claims) || 0,
    createdAt: typeof row.created_at === "string" ? row.created_at : null,
    race: race
      ? {
          name: String(race.name ?? "Untitled race"),
          date: String(race.date ?? ""),
          place: [race.city, race.state].filter(Boolean).join(", "),
          url: typeof race.url === "string" && /^https?:\/\//.test(race.url) ? race.url : null,
          distances: Array.isArray(race.events) ? race.events.length : 0,
          waiting: race.approval_status === "pending",
        }
      : null,
  };
}

/** Null when this database does not have app migration 20261223060000 yet, or the read failed. */
export async function loadRaceDayKits(): Promise<RaceDayKit[] | null> {
  const { data, error } = await rpcNotInSnapshot(await createGuardedAdminClient(), "admin_race_day_kits", {});
  if (error) {
    if (error.code !== "PGRST202" && error.code !== "42883") reportDiagnostic("admin.passport", "failed", error);
    return null;
  }
  return Array.isArray(data) ? data.map(parseKit).filter((kit): kit is RaceDayKit => kit !== null) : [];
}
