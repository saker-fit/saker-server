import { describe, expect, it } from "vitest";

import {
  parseArenaEventWaveForm,
  parseArenaOfficialEventForm,
} from "@/lib/validation/arena-events";
import {
  ARENA_OFFICIAL_EVENT_CONTRACT_VERSION,
  ARENA_OFFICIAL_EVENT_STATUSES,
  ARENA_OFFICIAL_EVENT_VISIBILITIES,
  ARENA_SUPPORTED_DEVICE_ROLES,
  ARENA_WORLD_IDS,
  type ArenaEventWaveRow,
  type ArenaOfficialEventRow,
} from "@/lib/arena/officialEventContract";
import {
  arenaOfficialEventFixture,
  arenaOfficialEventFixtureIds,
  arenaOfficialEventFixtureTimestamps,
} from "../../test/fixtures/arenaOfficialEvent.fixture";

function eventForm(overrides: Record<string, string | string[]> = {}) {
  const formData = new FormData();
  formData.set("title", arenaOfficialEventFixture.title);
  formData.set("description", arenaOfficialEventFixture.description ?? "");
  formData.set("world_id", arenaOfficialEventFixture.world_id);
  formData.set("distance_meters", String(arenaOfficialEventFixture.distance_meters));
  formData.set("scheduled_start_at", arenaOfficialEventFixture.scheduled_start_at.slice(0, 16));
  formData.set(
    "registration_open_at",
    arenaOfficialEventFixture.registration_open_at?.slice(0, 16) ?? "",
  );
  formData.set("lobby_open_at", arenaOfficialEventFixture.lobby_open_at?.slice(0, 16) ?? "");
  formData.set("visibility", arenaOfficialEventFixture.visibility);
  formData.set("status", arenaOfficialEventFixture.status);
  formData.set(
    "max_active_participants",
    String(arenaOfficialEventFixture.max_active_participants),
  );
  formData.set("max_spectators", String(arenaOfficialEventFixture.max_spectators));
  arenaOfficialEventFixture.supported_device_roles.forEach((role) => {
    formData.append("supported_device_roles", role);
  });

  for (const [key, value] of Object.entries(overrides)) {
    formData.delete(key);
    if (Array.isArray(value)) {
      value.forEach((entry) => formData.append(key, entry));
    } else {
      formData.set(key, value);
    }
  }

  return formData;
}

describe("Arena official event validation", () => {
  it("snapshots the canonical official event contract constants and row key shape", () => {
    const eventRowKeys: Array<keyof ArenaOfficialEventRow> = [
      "id",
      "owner_user_id",
      "created_by_user_id",
      "title",
      "description",
      "is_official",
      "world_id",
      "route_projection",
      "distance_meters",
      "target_duration_seconds",
      "scheduled_start_at",
      "registration_open_at",
      "lobby_open_at",
      "visibility",
      "status",
      "max_active_participants",
      "max_spectators",
      "supported_device_roles",
      "metadata",
      "created_at",
      "updated_at",
    ];
    const waveRowKeys: Array<keyof ArenaEventWaveRow> = [
      "id",
      "event_id",
      "label",
      "scheduled_start_at",
      "route_projection",
      "distance_meters",
      "participant_capacity",
      "spectator_capacity",
      "sort_order",
      "metadata",
      "created_at",
      "updated_at",
    ];

    expect({
      eventRowKeys,
      version: ARENA_OFFICIAL_EVENT_CONTRACT_VERSION,
      statuses: ARENA_OFFICIAL_EVENT_STATUSES,
      visibilities: ARENA_OFFICIAL_EVENT_VISIBILITIES,
      roles: ARENA_SUPPORTED_DEVICE_ROLES,
      waveRowKeys,
      worlds: ARENA_WORLD_IDS,
    }).toEqual({
      eventRowKeys: [
        "id",
        "owner_user_id",
        "created_by_user_id",
        "title",
        "description",
        "is_official",
        "world_id",
        "route_projection",
        "distance_meters",
        "target_duration_seconds",
        "scheduled_start_at",
        "registration_open_at",
        "lobby_open_at",
        "visibility",
        "status",
        "max_active_participants",
        "max_spectators",
        "supported_device_roles",
        "metadata",
        "created_at",
        "updated_at",
      ],
      version: 1,
      statuses: [
        "draft",
        "scheduled",
        "registration_open",
        "lobby_open",
        "staging",
        "active",
        "finishing",
        "results",
        "closed",
        "cancelled",
      ],
      visibilities: ["private", "invite_code", "friends", "public_listed"],
      roles: ["bike", "treadmill", "spectator"],
      waveRowKeys: [
        "id",
        "event_id",
        "label",
        "scheduled_start_at",
        "route_projection",
        "distance_meters",
        "participant_capacity",
        "spectator_capacity",
        "sort_order",
        "metadata",
        "created_at",
        "updated_at",
      ],
      worlds: ["saker_city_loop", "saker_coastal_circuit"],
    });
  });

  it("accepts the canonical official 5K fixture payload", () => {
    const parsed = parseArenaOfficialEventForm(eventForm(), {
      allowedWorldIds: ["saker_coastal_circuit"],
      createdAt: arenaOfficialEventFixtureTimestamps.createdAt,
      eventId: arenaOfficialEventFixtureIds.eventId,
    });

    expect(parsed).toMatchObject({
      title: arenaOfficialEventFixture.title,
      world_id: arenaOfficialEventFixture.world_id,
      distance_meters: arenaOfficialEventFixture.distance_meters,
      scheduled_start_at: arenaOfficialEventFixture.scheduled_start_at,
      registration_open_at: arenaOfficialEventFixture.registration_open_at,
      lobby_open_at: arenaOfficialEventFixture.lobby_open_at,
      visibility: arenaOfficialEventFixture.visibility,
      status: arenaOfficialEventFixture.status,
      max_active_participants: arenaOfficialEventFixture.max_active_participants,
      max_spectators: arenaOfficialEventFixture.max_spectators,
      supported_device_roles: arenaOfficialEventFixture.supported_device_roles,
    });
    expect(parsed.route_projection).toEqual(arenaOfficialEventFixture.route_projection);
  });

  it("rejects unapproved worlds", () => {
    expect(() =>
      parseArenaOfficialEventForm(eventForm({ world_id: "saker_test_loop" }), {
        allowedWorldIds: ["saker_coastal_circuit"],
      }),
    ).toThrow(/not approved/);
  });

  it("rejects unsafe distance and capacity values", () => {
    expect(() =>
      parseArenaOfficialEventForm(eventForm({ distance_meters: "42" }), {
        allowedWorldIds: ["saker_coastal_circuit"],
      }),
    ).toThrow();

    expect(() =>
      parseArenaOfficialEventForm(eventForm({ max_active_participants: "10001" }), {
        allowedWorldIds: ["saker_coastal_circuit"],
      }),
    ).toThrow();
  });

  it("rejects registration opening after the scheduled start", () => {
    expect(() =>
      parseArenaOfficialEventForm(eventForm({ registration_open_at: "2030-06-02T14:00" }), {
        allowedWorldIds: ["saker_coastal_circuit"],
      }),
    ).toThrow(/Registration open time/);
  });

  it("rejects legacy runner/run role vocabulary in ops-created events", () => {
    expect(() =>
      parseArenaOfficialEventForm(
        eventForm({
          supported_device_roles: [],
          supported_roles: ["runner", "spectator"],
        }),
        {
          allowedWorldIds: ["saker_coastal_circuit"],
        },
      ),
    ).toThrow();
  });

  it("validates wave metadata without accepting arbitrary roles", () => {
    const formData = new FormData();
    formData.set("event_id", "11111111-1111-4111-8111-111111111111");
    formData.set("wave_label", "Elite wave");
    formData.set("wave_scheduled_start_at", "2026-06-01T14:00");
    formData.set("wave_distance_meters", "5000");
    formData.set("wave_participant_capacity", "50");
    formData.set("wave_spectator_capacity", "25");
    formData.set("wave_sort_order", "2");

    expect(parseArenaEventWaveForm(formData)).toMatchObject({
      label: "Elite wave",
      scheduled_start_at: "2026-06-01T14:00:00.000Z",
      participant_capacity: 50,
      spectator_capacity: 25,
      sort_order: 2,
    });

    formData.set("wave_participant_capacity", "0");
    expect(() => parseArenaEventWaveForm(formData)).toThrow();
  });

  it("rejects invalid device roles", () => {
    expect(() =>
      parseArenaOfficialEventForm(eventForm({ supported_device_roles: ["owner"] }), {
        allowedWorldIds: ["saker_coastal_circuit"],
      }),
    ).toThrow();
  });

  it("rejects invalid status and visibility values", () => {
    expect(() =>
      parseArenaOfficialEventForm(eventForm({ status: "bogus" }), {
        allowedWorldIds: ["saker_coastal_circuit"],
      }),
    ).toThrow();

    expect(() =>
      parseArenaOfficialEventForm(eventForm({ visibility: "discoverable" }), {
        allowedWorldIds: ["saker_coastal_circuit"],
      }),
    ).toThrow();
  });
});
