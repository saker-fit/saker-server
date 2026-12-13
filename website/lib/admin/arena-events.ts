
import { reportDiagnostic } from '../security/diagnostics.ts';
import "server-only";

import { ARENA_WORLD_IDS, type ArenaEventWaveRow as CanonicalArenaEventWaveRow, type ArenaOfficialEventRow as CanonicalArenaOfficialEventRow } from "@/lib/arena/officialEventContract";
import { createGuardedAdminClient } from "./client";
import { opsPageRange } from "./pagination";

type SupabaseAdminClient = Awaited<ReturnType<typeof createGuardedAdminClient>>;

export interface ArenaWorldOption {
  key: string;
  display_name: string;
}

export interface ArenaEventWaveRow {
  id: string;
  event_id: string;
  label: string;
  scheduled_start_at: string;
  route_projection: CanonicalArenaEventWaveRow["route_projection"];
  distance_meters: number | null;
  participant_capacity: number;
  spectator_capacity: number;
  sort_order: number;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface ArenaOfficialEventRow {
  id: string;
  owner_user_id: string | null;
  created_by_user_id: string | null;
  title: string;
  description: string | null;
  is_official: boolean;
  world_id: string;
  route_projection: CanonicalArenaOfficialEventRow["route_projection"];
  distance_meters: number | null;
  target_duration_seconds: number | null;
  scheduled_start_at: string;
  registration_open_at: string | null;
  lobby_open_at: string | null;
  visibility: string;
  status: string;
  max_active_participants: number;
  max_spectators: number;
  supported_device_roles: string[];
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  waves: ArenaEventWaveRow[];
}

const ARENA_EVENT_SELECT =
  "id, owner_user_id, created_by_user_id, title, description, is_official, world_id, route_projection, distance_meters, target_duration_seconds, scheduled_start_at, registration_open_at, lobby_open_at, visibility, status, max_active_participants, max_spectators, supported_device_roles, metadata, created_at, updated_at";

const ARENA_WAVE_SELECT =
  "id, event_id, label, scheduled_start_at, route_projection, distance_meters, participant_capacity, spectator_capacity, sort_order, metadata, created_at, updated_at";

function defaultWorldOptions(): ArenaWorldOption[] {
  return ARENA_WORLD_IDS.map((worldId) => ({
    key: worldId,
    display_name: worldId
      .split("_")
      .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
      .join(" "),
  }));
}

export async function getArenaWorldOptions(client?: SupabaseAdminClient) {
  const supabase = client ?? await createGuardedAdminClient();
  const { data, error } = await supabase
    .from("arena_worlds")
    .select("key, display_name")
    .eq("is_active", true)
    .order("display_name", { ascending: true });

  if (error) {
    if (error.code === "42P01") {
      return defaultWorldOptions();
    }

    reportDiagnostic('admin.arena', 'failed', error);
    throw new Error("Failed to fetch Arena worlds. Please try again.");
  }

  const approvedWorldIds = new Set(ARENA_WORLD_IDS);
  const approvedWorlds = ((data ?? []) as ArenaWorldOption[]).filter((world) =>
    approvedWorldIds.has(world.key as (typeof ARENA_WORLD_IDS)[number]),
  );

  return approvedWorlds.length > 0 ? approvedWorlds : defaultWorldOptions();
}

export async function getArenaWorldIds(client?: SupabaseAdminClient) {
  const worlds = await getArenaWorldOptions(client);
  return worlds.map((world) => world.key);
}

export async function getArenaOfficialEvents(filters: {
  status?: string;
  worldId?: string;
  page?: number;
}) {
  const supabase = await createGuardedAdminClient();
  let query = supabase
    .from("arena_events")
    .select(ARENA_EVENT_SELECT)
    .order("scheduled_start_at", { ascending: false })
    .order("id", { ascending: false })
    .range(...opsPageRange(filters.page));

  if (filters.status) {
    query = query.eq("status", filters.status);
  }

  if (filters.worldId) {
    query = query.eq("world_id", filters.worldId);
  }

  const { data, error } = await query;
  if (error) {
    reportDiagnostic('admin.arena', 'failed', error);
    throw new Error("Failed to fetch Arena events. Please try again.");
  }

  const events = (data ?? []) as unknown as Omit<ArenaOfficialEventRow, "waves">[];
  if (events.length === 0) {
    return [];
  }

  const eventIds = events.map((event) => event.id);
  const { data: waves, error: waveError } = await supabase
    .from("arena_event_waves")
    .select(ARENA_WAVE_SELECT)
    .in("event_id", eventIds)
    .order("scheduled_start_at", { ascending: true });

  if (waveError) {
    reportDiagnostic('admin.arena', 'failed', waveError);
    throw new Error("Failed to fetch Arena event waves. Please try again.");
  }

  const wavesByEvent = new Map<string, ArenaEventWaveRow[]>();
  for (const wave of (waves ?? []) as unknown as ArenaEventWaveRow[]) {
    const existing = wavesByEvent.get(wave.event_id) ?? [];
    existing.push(wave);
    wavesByEvent.set(wave.event_id, existing);
  }

  return events.map((event) => ({
    ...event,
    waves: wavesByEvent.get(event.id) ?? [],
  }));
}
