import {
  ARENA_OFFICIAL_EVENT_STATUSES,
  ARENA_OFFICIAL_EVENT_VISIBILITIES,
  ARENA_SUPPORTED_DEVICE_ROLES,
  ARENA_WORLD_IDS,
} from "@/lib/arena/officialEventContract";

export const DEFAULT_ARENA_WORLD_IDS = ARENA_WORLD_IDS;
export const ARENA_EVENT_STATUSES = ARENA_OFFICIAL_EVENT_STATUSES;
export const ARENA_EVENT_VISIBILITIES = ARENA_OFFICIAL_EVENT_VISIBILITIES;
export const ARENA_EVENT_ROLES = ARENA_SUPPORTED_DEVICE_ROLES;
export const ARENA_WAVE_STATUSES = ARENA_OFFICIAL_EVENT_STATUSES;

export type ArenaEventStatus = (typeof ARENA_EVENT_STATUSES)[number];
export type ArenaEventVisibility = (typeof ARENA_EVENT_VISIBILITIES)[number];
export type ArenaEventRole = (typeof ARENA_EVENT_ROLES)[number];
export type ArenaWaveStatus = (typeof ARENA_WAVE_STATUSES)[number];

export function getConfiguredArenaWorldIds() {
  const configured = process.env.SAKER_ARENA_WORLD_IDS?.split(",")
    .map((worldId) => worldId.trim())
    .filter((worldId): worldId is (typeof ARENA_WORLD_IDS)[number] =>
      ARENA_WORLD_IDS.includes(worldId as (typeof ARENA_WORLD_IDS)[number]),
    );

  return Array.from(new Set([...(configured ?? []), ...DEFAULT_ARENA_WORLD_IDS]));
}
