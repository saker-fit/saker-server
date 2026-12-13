import {
  createArenaRouteProjectionForOfficialEvent,
  type ArenaEventWaveRow,
  type ArenaOfficialEventRow
} from "../../lib/arena/officialEventContract";

export const arenaOfficialEventFixtureIds = {
  adminUserId: "22222222-2222-4222-8222-222222222222",
  eventId: "11111111-1111-4111-8111-111111111111",
  waveId: "33333333-3333-4333-8333-333333333333"
} as const;

export const arenaOfficialEventFixtureTimestamps = {
  createdAt: "2026-05-25T00:00:00.000Z",
  registrationOpenAt: "2030-05-01T14:00:00.000Z",
  lobbyOpenAt: "2030-06-01T13:45:00.000Z",
  scheduledStartAt: "2030-06-01T14:00:00.000Z"
} as const;

export const arenaOfficialEventRouteProjectionFixture =
  createArenaRouteProjectionForOfficialEvent({
    createdAt: arenaOfficialEventFixtureTimestamps.createdAt,
    distanceMeters: 5000,
    eventId: arenaOfficialEventFixtureIds.eventId,
    worldId: "saker_coastal_circuit"
  });

export const arenaOfficialEventFixture = {
  id: arenaOfficialEventFixtureIds.eventId,
  owner_user_id: null,
  created_by_user_id: arenaOfficialEventFixtureIds.adminUserId,
  title: "Official Saker 5K",
  description: "Ops-created canonical official Arena 5K fixture.",
  is_official: true,
  world_id: "saker_coastal_circuit",
  route_projection: arenaOfficialEventRouteProjectionFixture,
  distance_meters: 5000,
  target_duration_seconds: null,
  scheduled_start_at: arenaOfficialEventFixtureTimestamps.scheduledStartAt,
  registration_open_at: arenaOfficialEventFixtureTimestamps.registrationOpenAt,
  lobby_open_at: arenaOfficialEventFixtureTimestamps.lobbyOpenAt,
  visibility: "public_listed",
  status: "registration_open",
  max_active_participants: 50,
  max_spectators: 25,
  supported_device_roles: ["bike", "treadmill", "spectator"],
  metadata: {},
  created_at: arenaOfficialEventFixtureTimestamps.createdAt,
  updated_at: arenaOfficialEventFixtureTimestamps.createdAt
} satisfies ArenaOfficialEventRow;

export const arenaOfficialEventWaveFixture = {
  id: arenaOfficialEventFixtureIds.waveId,
  event_id: arenaOfficialEventFixtureIds.eventId,
  label: "Open wave",
  scheduled_start_at: arenaOfficialEventFixtureTimestamps.scheduledStartAt,
  route_projection: null,
  distance_meters: 5000,
  participant_capacity: 50,
  spectator_capacity: 25,
  sort_order: 0,
  metadata: {},
  created_at: arenaOfficialEventFixtureTimestamps.createdAt,
  updated_at: arenaOfficialEventFixtureTimestamps.createdAt
} satisfies ArenaEventWaveRow;

export const arenaOfficialEventFixtureRows = {
  event: arenaOfficialEventFixture,
  waves: [arenaOfficialEventWaveFixture]
} as const;
