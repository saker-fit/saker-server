import { z } from "zod";

import {
  ARENA_EVENT_ROLES,
  ARENA_EVENT_STATUSES,
  ARENA_EVENT_VISIBILITIES,
  getConfiguredArenaWorldIds,
} from "@/lib/arena/worlds";
import {
  createArenaRouteProjectionForOfficialEvent,
  deriveOfficialEventColumnsFromRouteProjection,
  validateArenaOfficialEventPayload,
} from "@/lib/arena/officialEventContract";

const uuidSchema = z.string().uuid();

const textField = (maxLength: number) =>
  z.preprocess((value) => {
    if (value == null) return null;
    const normalized = String(value).trim();
    return normalized === "" ? null : normalized;
  }, z.string().max(maxLength).nullable());

const integerField = (fieldName: string, schema: z.ZodNumber) =>
  z.preprocess((value) => {
    if (value == null) return null;
    const normalized = String(value).trim();
    if (normalized === "") return null;
    const parsed = Number(normalized);
    if (!Number.isInteger(parsed)) return normalized;
    return parsed;
  }, schema.nullable()).refine((value) => value !== null, `${fieldName} is required`);

const optionalIntegerField = (schema: z.ZodNumber) =>
  z.preprocess((value) => {
    if (value == null) return null;
    const normalized = String(value).trim();
    if (normalized === "") return null;
    const parsed = Number(normalized);
    if (!Number.isInteger(parsed)) return normalized;
    return parsed;
  }, schema.nullable());

function parseUtcDateTimeInput(value: unknown, fieldName: string, required = true) {
  const normalized = String(value ?? "").trim();
  if (!normalized) {
    if (required) {
      throw new Error(`${fieldName} is required`);
    }
    return null;
  }

  const withZone = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(normalized)
    ? `${normalized}:00.000Z`
    : normalized;
  const date = new Date(withZone);

  if (Number.isNaN(date.getTime())) {
    throw new Error(`${fieldName} must be a valid date/time`);
  }

  const year = date.getUTCFullYear();
  if (year < 2020 || year > 2100) {
    throw new Error(`${fieldName} must be between 2020 and 2100`);
  }

  return date.toISOString();
}

function uniqueDeviceRoles(values: FormDataEntryValue[]) {
  return Array.from(
    new Set(
      values
        .map((value) => String(value).trim().toLowerCase())
        .filter(Boolean)
    ),
  );
}

function assertAllowedWorldId(worldId: string, allowedWorldIds: readonly string[]) {
  const allowed = new Set(allowedWorldIds.length > 0 ? allowedWorldIds : getConfiguredArenaWorldIds());
  if (!allowed.has(worldId)) {
    throw new Error(`World is not approved for official Arena events: ${worldId}`);
  }
}

function normalizeStatusFormValue(value: unknown) {
  return String(value ?? "").trim().toLowerCase();
}

function normalizeVisibilityFormValue(value: unknown) {
  return String(value ?? "").trim().toLowerCase();
}

const eventSchema = z.object({
  title: z.string().trim().min(3).max(160),
  description: textField(1000),
  world_id: z.string().trim().min(2).max(80).regex(/^[a-z0-9][a-z0-9_]*$/),
  distance_meters: integerField("Official distance", z.number().int().min(100).max(1_000_000)),
  target_duration_seconds: optionalIntegerField(z.number().int().min(60).max(604_800)),
  scheduled_start_at: z.string(),
  registration_open_at: z.string().nullable(),
  lobby_open_at: z.string().nullable(),
  visibility: z.enum(ARENA_EVENT_VISIBILITIES).default("private"),
  max_active_participants: integerField(
    "Max active participants",
    z.number().int().min(1).max(10_000),
  ),
  max_spectators: integerField("Max spectators", z.number().int().min(0).max(100_000)),
  supported_device_roles: z.array(z.enum(ARENA_EVENT_ROLES)).min(1),
  status: z.enum(ARENA_EVENT_STATUSES).default("draft"),
});

const waveSchema = z.object({
  event_id: uuidSchema,
  label: z.string().trim().min(1).max(120),
  scheduled_start_at: z.string(),
  distance_meters: optionalIntegerField(z.number().int().min(100).max(1_000_000)),
  participant_capacity: integerField("Wave participant capacity", z.number().int().min(1).max(10_000)),
  spectator_capacity: integerField("Wave spectator capacity", z.number().int().min(0).max(100_000)),
  sort_order: optionalIntegerField(z.number().int().min(0).max(10_000)),
});

export function parseArenaEventId(formData: FormData) {
  return uuidSchema.parse(String(formData.get("id") ?? ""));
}

export function parseArenaWaveId(formData: FormData) {
  return uuidSchema.parse(String(formData.get("wave_id") ?? ""));
}

export function parseArenaOfficialEventForm(
  formData: FormData,
  options: {
    allowedWorldIds?: readonly string[];
    createdAt?: string;
    eventId?: string | null;
  } = {},
) {
  const scheduledStartAt = parseUtcDateTimeInput(
    formData.get("scheduled_start_at"),
    "Scheduled start",
  );
  const registrationOpenAt = parseUtcDateTimeInput(
    formData.get("registration_open_at"),
    "Registration open",
    false,
  );
  const lobbyOpenAt = parseUtcDateTimeInput(
    formData.get("lobby_open_at"),
    "Lobby open",
    false,
  );
  const roleValues = formData.getAll("supported_device_roles");
  const compatibilityRoleValues =
    roleValues.length > 0 ? roleValues : formData.getAll("supported_roles");

  const parsed = eventSchema.parse({
    title: formData.get("title"),
    description: formData.get("description"),
    world_id: formData.get("world_id"),
    distance_meters: formData.get("distance_meters"),
    target_duration_seconds: formData.get("target_duration_seconds"),
    scheduled_start_at: scheduledStartAt,
    registration_open_at: registrationOpenAt,
    lobby_open_at: lobbyOpenAt,
    visibility: normalizeVisibilityFormValue(formData.get("visibility") ?? "private"),
    max_active_participants: formData.get("max_active_participants"),
    max_spectators: formData.get("max_spectators"),
    supported_device_roles: uniqueDeviceRoles(compatibilityRoleValues),
    status: normalizeStatusFormValue(formData.get("status") ?? "draft"),
  });

  assertAllowedWorldId(parsed.world_id, options.allowedWorldIds ?? getConfiguredArenaWorldIds());

  if (
    parsed.registration_open_at &&
    new Date(parsed.registration_open_at).getTime() > new Date(parsed.scheduled_start_at).getTime()
  ) {
    throw new Error("Registration open time cannot be after the scheduled start");
  }

  if (
    parsed.lobby_open_at &&
    new Date(parsed.lobby_open_at).getTime() > new Date(parsed.scheduled_start_at).getTime()
  ) {
    throw new Error("Lobby open time cannot be after the scheduled start");
  }

  const routeProjection = createArenaRouteProjectionForOfficialEvent({
    createdAt: options.createdAt,
    distanceMeters: parsed.distance_meters,
    eventId: options.eventId ?? null,
    targetDurationSeconds: parsed.target_duration_seconds,
    worldId: parsed.world_id,
  });
  const derivedColumns = deriveOfficialEventColumnsFromRouteProjection(routeProjection);
  const payload = {
    ...parsed,
    route_projection: routeProjection,
    distance_meters: derivedColumns.distance_meters,
    target_duration_seconds: derivedColumns.target_duration_seconds,
    supported_device_roles: parsed.supported_device_roles,
  };

  return validateArenaOfficialEventPayload(payload);
}

export function parseArenaEventWaveForm(formData: FormData) {
  const parsed = waveSchema.parse({
    event_id: formData.get("event_id"),
    label: formData.get("wave_label") ?? formData.get("wave_title") ?? formData.get("title"),
    scheduled_start_at: parseUtcDateTimeInput(
      formData.get("wave_scheduled_start_at") ?? formData.get("scheduled_start_at"),
      "Wave scheduled start",
    ),
    distance_meters: formData.get("wave_distance_meters") ?? formData.get("distance_meters"),
    participant_capacity:
      formData.get("wave_participant_capacity") ??
      formData.get("wave_capacity") ??
      formData.get("capacity"),
    spectator_capacity:
      formData.get("wave_spectator_capacity") ??
      formData.get("spectator_capacity") ??
      "25",
    sort_order: formData.get("wave_sort_order") ?? "0",
  });

  return {
    event_id: parsed.event_id,
    label: parsed.label,
    scheduled_start_at: parsed.scheduled_start_at,
    route_projection: null,
    distance_meters: parsed.distance_meters,
    participant_capacity: parsed.participant_capacity,
    spectator_capacity: parsed.spectator_capacity,
    sort_order: parsed.sort_order ?? 0,
    metadata: {},
  };
}
