import "server-only";

import { reportDiagnostic } from "@/lib/security/diagnostics";

import { createGuardedAdminClient } from "./client";

/**
 * Races people add themselves (`event_instances`). One tied to a catalog
 * town (`place_id`) waits as "pending" until an admin approves it: approval
 * makes it findable by everyone and lets it into the medal queue. One with no
 * town is private to its creator and approved on save. Duplicates of an
 * approved race stay linked to it and private.
 */
export interface UserRace {
  id: string;
  name: string;
  date: string | null;
  sportKey: string | null;
  distanceMeters: number | null;
  location: string | null;
  place: string | null;
  approvalStatus: string;
  duplicateOf: string | null;
  createdBy: string | null;
  createdAt: string | null;
  /** Sent back with a decision, so it only applies to what the admin read. */
  updatedAt: string;
}

export interface RaceReview {
  pending: UserRace[];
  recent: UserRace[];
  /** Approved races near each pending one's date, offered as merge targets. */
  mergeTargets: Record<string, Array<{ id: string; name: string; date: string | null }>>;
  catalog: { upcoming: number | null; lastImportAt: string | null };
}

type Row = {
  id: string;
  name: string | null;
  date: string | null;
  sport_key: string | null;
  canonical_distance_meters: number | string | null;
  location_string: string | null;
  place_id: string | null;
  approval_status: string | null;
  duplicate_of_event_instance_id: string | null;
  created_by_user_id: string | null;
  created_at: string | null;
  updated_at: string;
};

const COLUMNS =
  "id, name, date, sport_key, canonical_distance_meters, location_string, place_id, approval_status, duplicate_of_event_instance_id, created_by_user_id, created_at, updated_at";

function toRace(row: Row, places: Map<string, string>): UserRace {
  const meters = row.canonical_distance_meters === null ? null : Number(row.canonical_distance_meters);
  return {
    id: row.id,
    name: row.name?.trim() || "Untitled race",
    date: row.date,
    sportKey: row.sport_key,
    distanceMeters: Number.isFinite(meters) ? meters : null,
    location: row.location_string,
    place: row.place_id ? places.get(row.place_id) ?? row.place_id : null,
    approvalStatus: row.approval_status ?? "approved",
    duplicateOf: row.duplicate_of_event_instance_id,
    createdBy: row.created_by_user_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const shiftDate = (date: string, days: number) => new Date(Date.parse(date + "T00:00:00Z") + days * 86_400_000).toISOString().slice(0, 10);

export async function loadRaceReview(): Promise<RaceReview> {
  const supabase = await createGuardedAdminClient();
  const today = new Date().toISOString().slice(0, 10);
  const [pending, recent, upcoming, lastImport] = await Promise.all([
    supabase.from("event_instances").select(COLUMNS).eq("approval_status", "pending").is("duplicate_of_event_instance_id", null).order("created_at", { ascending: true }).limit(100),
    // "private": only the person who added it may see it, so it is not shown here either.
    supabase.from("event_instances").select(COLUMNS).neq("approval_status", "pending").neq("approval_status", "private").order("created_at", { ascending: false }).limit(25),
    supabase.from("race_catalog").select("id", { count: "exact", head: true }).eq("is_published", true).gte("date", today),
    supabase.from("race_catalog").select("imported_at").order("imported_at", { ascending: false, nullsFirst: false }).limit(1),
  ]);
  if (pending.error || recent.error) {
    reportDiagnostic("admin.passport", "failed", pending.error ?? recent.error);
    throw new Error("Races could not be loaded. Please try again.");
  }
  const rows = [...(pending.data ?? []), ...(recent.data ?? [])] as Row[];
  const placeIds = [...new Set(rows.map((row) => row.place_id).filter((id): id is string => !!id))];
  const places = new Map<string, string>();
  if (placeIds.length) {
    const { data } = await supabase.from("race_places").select("id, city, state").in("id", placeIds);
    for (const place of data ?? []) places.set(place.id, [place.city, place.state].filter(Boolean).join(", "));
  }

  const pendingRaces = (pending.data as Row[]).map((row) => toRace(row, places));
  const mergeTargets: RaceReview["mergeTargets"] = {};
  await Promise.all(
    pendingRaces.map(async (race) => {
      if (!race.date) return;
      const { data } = await supabase
        .from("event_instances")
        .select("id, name, date")
        .eq("approval_status", "approved")
        .is("duplicate_of_event_instance_id", null)
        .gte("date", shiftDate(race.date, -3))
        .lte("date", shiftDate(race.date, 3))
        .neq("id", race.id)
        .order("date")
        .limit(20);
      mergeTargets[race.id] = (data ?? []).map((row) => ({ id: row.id, name: row.name ?? "Untitled race", date: row.date }));
    }),
  );

  return {
    pending: pendingRaces,
    recent: (recent.data as Row[]).map((row) => toRace(row, places)),
    mergeTargets,
    catalog: {
      upcoming: upcoming.error ? null : upcoming.count ?? 0,
      lastImportAt: lastImport.error ? null : (lastImport.data?.[0]?.imported_at ?? null),
    },
  };
}

/** "5 km", "21.1 km", "42.2 km". */
export function formatDistance(meters: number | null): string | null {
  if (meters === null || meters <= 0) return null;
  const km = meters / 1000;
  return (km >= 10 ? km.toFixed(1) : km.toFixed(km % 1 === 0 ? 0 : 1)).replace(/\.0$/, "") + " km";
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
