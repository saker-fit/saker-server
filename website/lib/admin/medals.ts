import "server-only";

import { reportDiagnostic } from "@/lib/security/diagnostics";

import { createGuardedAdminClient } from "./client";

/**
 * The medal queue (`public.race_medals`, app migration 20261123110000). One
 * row per race distance; the medal worker on the owner's PC claims queued
 * rows, designs the art and uploads it to the saker-medals bucket.
 */
export interface MedalRow {
  key: string;
  status: string;
  priority: number | null;
  attempts: number;
  neededBy: string | null;
  failureReason: string | null;
  requestedCount: number;
  artKey: string | null;
  /** The race and distance, when the catalog knows the key. */
  label: string | null;
  leaseExpiresAt: string | null;
  /** Claimed by a worker run whose lease ran out: that run stopped. */
  stuck: boolean;
  updatedAt: string | null;
}

export interface MedalQueue {
  waiting: MedalRow[];
  recentReady: MedalRow[];
  counts: Record<string, number>;
}

const COLUMNS = "medal_key, status, priority, attempts, needed_by, failure_reason, requested_count, art_key, lease_expires_at, updated_at";

type Row = {
  medal_key: string;
  status: string;
  priority: number | null;
  attempts: number | null;
  needed_by: string | null;
  failure_reason: string | null;
  requested_count: number | null;
  art_key: string | null;
  lease_expires_at: string | null;
  updated_at: string | null;
};

const toMedal = (row: Row): MedalRow => ({
  key: row.medal_key,
  status: row.status,
  priority: row.priority,
  attempts: row.attempts ?? 0,
  neededBy: row.needed_by,
  failureReason: row.failure_reason,
  requestedCount: row.requested_count ?? 0,
  artKey: row.art_key,
  label: null,
  leaseExpiresAt: row.lease_expires_at,
  stuck: row.status === "claimed" && (!row.lease_expires_at || Date.parse(row.lease_expires_at) < Date.now()),
  updatedAt: row.updated_at,
});

export async function loadMedalQueue(): Promise<MedalQueue> {
  const supabase = await createGuardedAdminClient();
  const statuses = ["queued", "claimed", "failed", "ready", "pulled"] as const;
  const [waiting, ready, ...counts] = await Promise.all([
    supabase.from("race_medals").select(COLUMNS).in("status", ["queued", "claimed", "failed"]).order("priority").order("needed_by", { nullsFirst: false }).limit(200),
    supabase.from("race_medals").select(COLUMNS).eq("status", "ready").order("updated_at", { ascending: false }).limit(24),
    ...statuses.map((status) => supabase.from("race_medals").select("id", { count: "exact", head: true }).eq("status", status)),
  ]);
  if (waiting.error || ready.error) {
    reportDiagnostic("admin.passport", "failed", waiting.error ?? ready.error);
    throw new Error("The medal queue could not be loaded. Please try again.");
  }
  const waitingRows = (waiting.data as Row[]).map(toMedal);
  const readyRows = (ready.data as Row[]).map(toMedal);
  await labelMedals(supabase, [...waitingRows, ...readyRows]);
  return {
    waiting: waitingRows,
    recentReady: readyRows,
    counts: Object.fromEntries(statuses.map((status, index) => [status, counts[index].error ? -1 : counts[index].count ?? 0])),
  };
}

/** Name each medal from the race catalog: "Carlsbad Marathon · Marathon · Jan 17, 2027 · Carlsbad, CA". */
async function labelMedals(supabase: Awaited<ReturnType<typeof createGuardedAdminClient>>, medals: MedalRow[]) {
  const keys = medals.map((medal) => medal.key);
  if (!keys.length) return;
  try {
    const { data: distances } = await supabase.from("race_catalog_distances").select("id, race_id, medal_label, date").in("id", keys);
    const raceIds = [...new Set((distances ?? []).map((row) => row.race_id).filter((id): id is string => !!id))];
    const { data: races } = raceIds.length ? await supabase.from("race_catalog").select("id, name, city, state").in("id", raceIds) : { data: [] };
    const raceById = new Map((races ?? []).map((race) => [race.id, race]));
    const byKey = new Map((distances ?? []).map((row) => [row.id, row]));
    // Races people added: "uei-<event instance id>-<metres>".
    const added = new Map<string, string>();
    const addedIds = [...new Set(keys.map((key) => /^uei-([0-9a-f-]{36})-\d+$/.exec(key)?.[1]).filter((id): id is string => !!id))];
    if (addedIds.length) {
      const { data: instances } = await supabase.from("event_instances").select("id, name, date, location_string").in("id", addedIds);
      for (const row of instances ?? []) added.set(row.id, [row.name, row.date, row.location_string].filter(Boolean).join(" · "));
    }
    for (const medal of medals) {
      const own = /^uei-([0-9a-f-]{36})-(\d+)$/.exec(medal.key);
      if (own && added.has(own[1])) {
        medal.label = `${added.get(own[1])} · ${(Number(own[2]) / 1000).toFixed(1).replace(/\.0$/, "")} km (added by a person)`;
        continue;
      }
      const distance = byKey.get(medal.key);
      if (!distance) continue;
      const race = distance.race_id ? raceById.get(distance.race_id) : undefined;
      const place = race ? [race.city, race.state].filter(Boolean).join(", ") : "";
      medal.label = [race?.name, distance.medal_label, distance.date, place].filter(Boolean).join(" · ") || null;
    }
  } catch (error) {
    reportDiagnostic("admin.passport", "failed", error);
  }
}

/** Where the app downloads designed art from (the saker-medals Worker). */
export function medalImageUrl(artKey: string | null): string | null {
  if (!artKey || !/^medals\/[a-z0-9-]{1,140}\/[0-9a-f]{16}\.webp$/.test(artKey)) return null;
  const host = (process.env.SAKER_MEDALS_HOST ?? "https://saker-medals.sakerfit.workers.dev").replace(/\/$/, "");
  return /^https:\/\/[a-z0-9.-]+$/.test(host) ? `${host}/${artKey}` : null;
}

export const MEDAL_KEY_RE = /^[A-Za-z0-9:_.-]{1,200}$/;
