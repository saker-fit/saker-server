export const ARENA_OFFICIAL_EVENT_CONTRACT_VERSION = 1 as const;

export const ARENA_OFFICIAL_EVENT_STATUSES = [
  "draft",
  "scheduled",
  "registration_open",
  "lobby_open",
  "staging",
  "active",
  "finishing",
  "results",
  "closed",
  "cancelled"
] as const;

export const ARENA_OFFICIAL_EVENT_VISIBILITIES = [
  "private",
  "invite_code",
  "friends",
  "public_listed"
] as const;

export const ARENA_SUPPORTED_DEVICE_ROLES = ["bike", "treadmill", "spectator"] as const;

export const ARENA_WORLD_IDS = ["saker_city_loop", "saker_coastal_circuit"] as const;

type ArenaWorldId = (typeof ARENA_WORLD_IDS)[number];

export type ArenaOfficialEventStatus = (typeof ARENA_OFFICIAL_EVENT_STATUSES)[number];
export type ArenaOfficialEventVisibility = (typeof ARENA_OFFICIAL_EVENT_VISIBILITIES)[number];
export type ArenaSupportedDeviceRole = (typeof ARENA_SUPPORTED_DEVICE_ROLES)[number];

export type ArenaSessionTargetType =
  | "free"
  | "distance"
  | "duration"
  | "workout_plan"
  | "event_fixed";
export type ArenaLapPolicy =
  | "single"
  | "repeat_loop"
  | "partial_finish"
  | "out_and_back"
  | "endless";
export type ArenaFinishPolicy =
  | "world_finish"
  | "projected_finish"
  | "time_expired"
  | "workout_complete"
  | "manual_stop";
export type ArenaGradePolicy =
  | "world_grade"
  | "workout_grade_overlay"
  | "flat_treadmill_safe";

export interface ArenaRouteProjection {
  schemaVersion: 1;
  worldId: string;
  routeId: string;
  targetType: ArenaSessionTargetType;
  targetDistanceMeters?: number;
  targetDurationSeconds?: number;
  plannedWorkoutId?: string | null;
  eventId?: string | null;
  lapPolicy: ArenaLapPolicy;
  finishPolicy: ArenaFinishPolicy;
  gradePolicy: ArenaGradePolicy;
  projectedFinishDistanceMeters?: number | null;
  projectedLapCount?: number | null;
  projectedRemainderMeters?: number | null;
  createdAt: string;
  warnings?: string[];
}

export interface ArenaOfficialEventRow {
  id: string;
  owner_user_id: string | null;
  created_by_user_id: string | null;
  title: string;
  description: string | null;
  is_official: boolean;
  world_id: string;
  route_projection: ArenaRouteProjection;
  distance_meters: number | null;
  target_duration_seconds: number | null;
  scheduled_start_at: string;
  registration_open_at: string | null;
  lobby_open_at: string | null;
  visibility: ArenaOfficialEventVisibility;
  status: ArenaOfficialEventStatus;
  max_active_participants: number;
  max_spectators: number;
  supported_device_roles: ArenaSupportedDeviceRole[];
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface ArenaEventWaveRow {
  id: string;
  event_id: string;
  label: string;
  scheduled_start_at: string;
  route_projection: ArenaRouteProjection | null;
  distance_meters: number | null;
  participant_capacity: number;
  spectator_capacity: number;
  sort_order: number;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

interface ArenaOfficialEventProjectionInput {
  createdAt?: string | null;
  distanceMeters?: number | null;
  eventId?: string | null;
  targetDurationSeconds?: number | null;
  worldId: string;
}

const defaultCreatedAt = "1970-01-01T00:00:00.000Z";
const metersEpsilon = 0.001;

const arenaWorldRegistry: Record<
  ArenaWorldId,
  { distanceMeters: number; loop: boolean; routeId: string }
> = {
  saker_city_loop: {
    distanceMeters: 1700,
    loop: true,
    routeId: "saker-city-loop"
  },
  saker_coastal_circuit: {
    distanceMeters: 5000,
    loop: true,
    routeId: "saker-coastal-circuit"
  }
};

const statusAliases: Record<string, ArenaOfficialEventStatus> = {
  countdown: "staging",
  live: "active",
  open: "registration_open",
  published: "scheduled",
  complete: "results",
  completed: "results",
  finished: "results",
  archived: "closed"
};

const visibilityAliases: Record<string, ArenaOfficialEventVisibility> = {
  code: "invite_code",
  invite: "invite_code",
  listed: "public_listed",
  public: "public_listed",
  unlisted: "invite_code"
};

const deviceRoleAliases: Record<string, ArenaSupportedDeviceRole> = {
  bike: "bike",
  rider: "bike",
  ride: "bike",
  treadmill: "treadmill",
  runner: "treadmill",
  run: "treadmill",
  spectator: "spectator"
};

export function normalizeArenaOfficialEventRow(value: unknown): ArenaOfficialEventRow | null {
  if (!isObjectRecord(value)) {
    return null;
  }

  const routeProjection = normalizeArenaOfficialRouteProjection(value.route_projection);
  if (!routeProjection) {
    return null;
  }

  const derived = deriveOfficialEventColumnsFromRouteProjection(routeProjection);
  const worldId = normalizeArenaWorldId(readString(value.world_id) ?? routeProjection.worldId);

  if (!worldId) {
    return null;
  }

  return {
    id: readString(value.id) ?? "",
    owner_user_id: readNullableString(value.owner_user_id),
    created_by_user_id: readNullableString(value.created_by_user_id),
    title: normalizeTitle(value.title),
    description: readNullableString(value.description),
    is_official: value.is_official !== false,
    world_id: worldId,
    route_projection: {
      ...routeProjection,
      worldId,
      routeId: arenaWorldRegistry[worldId].routeId
    },
    distance_meters:
      readPositiveInteger(value.distance_meters) ?? derived.distance_meters,
    target_duration_seconds:
      readPositiveInteger(value.target_duration_seconds) ??
      derived.target_duration_seconds,
    scheduled_start_at:
      readIsoString(value.scheduled_start_at) ?? new Date(0).toISOString(),
    registration_open_at: readIsoString(value.registration_open_at),
    lobby_open_at: readIsoString(value.lobby_open_at),
    visibility: normalizeArenaOfficialEventVisibility(value.visibility),
    status: normalizeArenaOfficialEventStatus(value.status),
    max_active_participants:
      readPositiveInteger(value.max_active_participants ?? value.max_participants) ?? 50,
    max_spectators: readNonNegativeInteger(value.max_spectators) ?? 25,
    supported_device_roles: normalizeArenaSupportedDeviceRoles(
      value.supported_device_roles ?? value.supported_roles
    ),
    metadata: isObjectRecord(value.metadata) ? value.metadata : {},
    created_at: readIsoString(value.created_at) ?? new Date(0).toISOString(),
    updated_at: readIsoString(value.updated_at) ?? new Date(0).toISOString()
  };
}

export function validateArenaOfficialEventPayload<T extends Record<string, unknown>>(
  payload: T
): T {
  if (!isObjectRecord(payload)) {
    throw new Error("Official Arena event payload must be an object.");
  }

  if (!normalizeArenaWorldId(readString(payload.world_id))) {
    throw new Error("Official Arena event world_id is not event-capable.");
  }

  if (!normalizeArenaOfficialRouteProjection(payload.route_projection)) {
    throw new Error("Official Arena event route_projection is required.");
  }

  const rawStatus = readString(payload.status)?.toLowerCase() ?? "";
  const normalizedStatus = statusAliases[rawStatus] ?? rawStatus;
  if (
    !ARENA_OFFICIAL_EVENT_STATUSES.includes(
      normalizedStatus as ArenaOfficialEventStatus
    )
  ) {
    throw new Error("Official Arena event status is invalid.");
  }

  const rawVisibility = readString(payload.visibility)?.toLowerCase() ?? "";
  const normalizedVisibility = visibilityAliases[rawVisibility] ?? rawVisibility;
  if (
    !ARENA_OFFICIAL_EVENT_VISIBILITIES.includes(
      normalizedVisibility as ArenaOfficialEventVisibility
    )
  ) {
    throw new Error("Official Arena event visibility is invalid.");
  }

  const rawRoles = payload.supported_device_roles ?? payload.supported_roles;
  if (!Array.isArray(rawRoles) || rawRoles.length === 0) {
    throw new Error("Official Arena event requires at least one supported device role.");
  }

  for (const role of rawRoles) {
    if (!normalizeArenaSupportedDeviceRole(role)) {
      throw new Error("Official Arena event device role is invalid.");
    }
  }

  return payload;
}

export function createArenaRouteProjectionForOfficialEvent(
  input: ArenaOfficialEventProjectionInput
): ArenaRouteProjection {
  const worldId = normalizeArenaWorldId(input.worldId) ?? "saker_city_loop";
  const world = arenaWorldRegistry[worldId];
  const distanceMeters = readPositiveNumber(input.distanceMeters);
  const targetDurationSeconds = readPositiveInteger(input.targetDurationSeconds);
  const createdAt = readIsoString(input.createdAt) ?? defaultCreatedAt;

  if (!distanceMeters && targetDurationSeconds) {
    return {
      schemaVersion: 1,
      worldId,
      routeId: world.routeId,
      targetType: "duration",
      targetDurationSeconds,
      eventId: input.eventId ?? null,
      lapPolicy: "endless",
      finishPolicy: "time_expired",
      gradePolicy: "world_grade",
      projectedFinishDistanceMeters: null,
      projectedLapCount: null,
      projectedRemainderMeters: null,
      createdAt
    };
  }

  const resolvedDistance = resolveProjectedDistance(world, distanceMeters ?? world.distanceMeters);

  return {
    schemaVersion: 1,
    worldId,
    routeId: world.routeId,
    targetType: "event_fixed",
    targetDistanceMeters: resolvedDistance.targetDistanceMeters,
    ...(targetDurationSeconds ? { targetDurationSeconds } : {}),
    eventId: input.eventId ?? null,
    lapPolicy: resolvedDistance.lapPolicy,
    finishPolicy: "projected_finish",
    gradePolicy: "world_grade",
    projectedFinishDistanceMeters: resolvedDistance.projectedFinishDistanceMeters,
    projectedLapCount: resolvedDistance.projectedLapCount,
    projectedRemainderMeters: resolvedDistance.projectedRemainderMeters,
    createdAt
  };
}

export function deriveOfficialEventColumnsFromRouteProjection(
  routeProjection: ArenaRouteProjection
): {
  distance_meters: number | null;
  target_duration_seconds: number | null;
} {
  return {
    distance_meters:
      readPositiveInteger(routeProjection.projectedFinishDistanceMeters) ??
      readPositiveInteger(routeProjection.targetDistanceMeters),
    target_duration_seconds: readPositiveInteger(routeProjection.targetDurationSeconds)
  };
}

export function normalizeArenaOfficialEventStatus(
  value: unknown
): ArenaOfficialEventStatus {
  const normalized = readString(value)?.toLowerCase() ?? "";
  const aliased = statusAliases[normalized] ?? normalized;

  return ARENA_OFFICIAL_EVENT_STATUSES.includes(aliased as ArenaOfficialEventStatus)
    ? (aliased as ArenaOfficialEventStatus)
    : "scheduled";
}

export function normalizeArenaOfficialEventVisibility(
  value: unknown
): ArenaOfficialEventVisibility {
  const normalized = readString(value)?.toLowerCase() ?? "";
  const aliased = visibilityAliases[normalized] ?? normalized;

  return ARENA_OFFICIAL_EVENT_VISIBILITIES.includes(
    aliased as ArenaOfficialEventVisibility
  )
    ? (aliased as ArenaOfficialEventVisibility)
    : "private";
}

export function normalizeArenaSupportedDeviceRole(
  value: unknown
): ArenaSupportedDeviceRole | null {
  const normalized = readString(value)?.toLowerCase() ?? "";

  return deviceRoleAliases[normalized] ?? null;
}

export function normalizeArenaSupportedDeviceRoles(
  value: unknown
): ArenaSupportedDeviceRole[] {
  const roles = Array.isArray(value)
    ? value.flatMap((role) => {
        const normalized = normalizeArenaSupportedDeviceRole(role);
        return normalized ? [normalized] : [];
      })
    : [];
  const uniqueRoles = Array.from(new Set(roles));

  return uniqueRoles.length > 0 ? uniqueRoles : [...ARENA_SUPPORTED_DEVICE_ROLES];
}

function normalizeArenaOfficialRouteProjection(value: unknown): ArenaRouteProjection | null {
  if (!isObjectRecord(value) || value.schemaVersion !== 1) {
    return null;
  }

  const worldId = normalizeArenaWorldId(readString(value.worldId));
  if (!worldId) {
    return null;
  }

  const world = arenaWorldRegistry[worldId];
  const targetType = readString(value.targetType);
  const eventId = readNullableString(value.eventId);
  const createdAt = readIsoString(value.createdAt) ?? defaultCreatedAt;

  if (targetType === "duration") {
    return createArenaRouteProjectionForOfficialEvent({
      createdAt,
      eventId,
      targetDurationSeconds: readPositiveInteger(value.targetDurationSeconds),
      worldId
    });
  }

  if (targetType === "event_fixed" || targetType === "distance") {
    return createArenaRouteProjectionForOfficialEvent({
      createdAt,
      distanceMeters:
        readPositiveNumber(value.targetDistanceMeters) ??
        readPositiveNumber(value.projectedFinishDistanceMeters) ??
        world.distanceMeters,
      eventId,
      targetDurationSeconds: readPositiveInteger(value.targetDurationSeconds),
      worldId
    });
  }

  return null;
}

function normalizeArenaWorldId(value: unknown): ArenaWorldId | null {
  const normalized = readString(value);

  return ARENA_WORLD_IDS.includes(normalized as ArenaWorldId)
    ? (normalized as ArenaWorldId)
    : null;
}

function resolveProjectedDistance(
  world: { distanceMeters: number; loop: boolean },
  distanceMeters: number
): {
  lapPolicy: ArenaRouteProjection["lapPolicy"];
  projectedFinishDistanceMeters: number;
  projectedLapCount: number;
  projectedRemainderMeters: number;
  targetDistanceMeters: number;
} {
  const targetDistanceMeters =
    Number.isFinite(distanceMeters) && distanceMeters > 0
      ? distanceMeters
      : world.distanceMeters;
  const projectedFinishDistanceMeters = Math.max(0, targetDistanceMeters);
  const lapPolicy = getLapPolicy(projectedFinishDistanceMeters, world);
  const { projectedLapCount, projectedRemainderMeters } = getLapProjection(
    projectedFinishDistanceMeters,
    world.distanceMeters
  );

  return {
    lapPolicy,
    projectedFinishDistanceMeters,
    projectedLapCount,
    projectedRemainderMeters,
    targetDistanceMeters
  };
}

function getLapPolicy(
  distanceMeters: number,
  world: { distanceMeters: number; loop: boolean }
): ArenaRouteProjection["lapPolicy"] {
  if (!world.loop) {
    return "single";
  }

  if (distanceMeters < world.distanceMeters - metersEpsilon) {
    return "partial_finish";
  }

  if (distanceMeters > world.distanceMeters + metersEpsilon) {
    return "repeat_loop";
  }

  return "single";
}

function getLapProjection(
  distanceMeters: number,
  worldDistanceMeters: number
): {
  projectedLapCount: number;
  projectedRemainderMeters: number;
} {
  if (distanceMeters <= 0) {
    return {
      projectedLapCount: 0,
      projectedRemainderMeters: 0
    };
  }

  const rawLapCount = Math.floor(distanceMeters / worldDistanceMeters);
  const remainder = distanceMeters % worldDistanceMeters;
  const exactLap =
    remainder <= metersEpsilon || worldDistanceMeters - remainder <= metersEpsilon;

  return {
    projectedLapCount: exactLap
      ? Math.max(1, Math.round(distanceMeters / worldDistanceMeters))
      : rawLapCount,
    projectedRemainderMeters: exactLap ? 0 : remainder
  };
}

function normalizeTitle(value: unknown): string {
  const title = readString(value);

  return title ? title.slice(0, 160) : "Saker Arena Event";
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function readNullableString(value: unknown): string | null {
  return readString(value);
}

function readIsoString(value: unknown): string | null {
  const raw = readString(value);
  if (!raw) {
    return null;
  }

  const timestampMs = Date.parse(raw);

  return Number.isFinite(timestampMs) ? new Date(timestampMs).toISOString() : null;
}

function readPositiveInteger(value: unknown): number | null {
  const parsed = readPositiveNumber(value);

  return parsed === null ? null : Math.max(1, Math.round(parsed));
}

function readNonNegativeInteger(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number(value);

  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : null;
}

function readPositiveNumber(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number(value);

  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
