import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  arenaOfficialEventFixture,
  arenaOfficialEventFixtureIds,
  arenaOfficialEventFixtureTimestamps,
} from "../../test/fixtures/arenaOfficialEvent.fixture";

const { getArenaWorldIdsMock, runAdminMutationMock } = vi.hoisted(() => ({
  getArenaWorldIdsMock: vi.fn(),
  runAdminMutationMock: vi.fn(),
}));

vi.mock("@/lib/admin/arena-events", () => ({
  getArenaWorldIds: getArenaWorldIdsMock,
}));

vi.mock("@/lib/admin/mutate", () => ({
  runAdminMutation: runAdminMutationMock,
}));

function dateTimeLocal(value: string) {
  return value.slice(0, 16);
}

function eventForm(overrides: Record<string, string | string[]> = {}) {
  const formData = new FormData();
  formData.set("title", arenaOfficialEventFixture.title);
  formData.set("description", arenaOfficialEventFixture.description ?? "");
  formData.set("world_id", arenaOfficialEventFixture.world_id);
  formData.set("distance_meters", String(arenaOfficialEventFixture.distance_meters));
  formData.set("scheduled_start_at", dateTimeLocal(arenaOfficialEventFixture.scheduled_start_at));
  formData.set(
    "registration_open_at",
    dateTimeLocal(arenaOfficialEventFixture.registration_open_at ?? ""),
  );
  formData.set("lobby_open_at", dateTimeLocal(arenaOfficialEventFixture.lobby_open_at ?? ""));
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

function mockArenaEventsSupabase() {
  const insertedPayloads: Record<string, any>[] = [];
  const updatedPayloads: Record<string, any>[] = [];
  const supabase = {
    from: vi.fn(() => ({
      insert: (payload: Record<string, any>) => {
        insertedPayloads.push(payload);
        return {
          select: () => ({
            single: async () => ({ data: { id: payload.id }, error: null }),
          }),
        };
      },
      update: (payload: Record<string, any>) => {
        updatedPayloads.push(payload);
        return {
          eq: (_column: string, id: string) => ({
            select: () => ({
              single: async () => ({ data: { id }, error: null }),
            }),
          }),
        };
      },
    })),
  };

  runAdminMutationMock.mockImplementation(async ({ mutate }) =>
    mutate({ adminUserId: arenaOfficialEventFixtureIds.adminUserId, supabase }),
  );

  return { insertedPayloads, supabase, updatedPayloads };
}

function normalizeDynamicCreatePayload(payload: Record<string, any>) {
  return {
    ...payload,
    id: arenaOfficialEventFixture.id,
    route_projection: {
      ...payload.route_projection,
      createdAt: arenaOfficialEventFixture.route_projection.createdAt,
      eventId: arenaOfficialEventFixture.id,
    },
    created_at: arenaOfficialEventFixture.created_at,
    updated_at: arenaOfficialEventFixture.updated_at,
  };
}

describe("Arena official event ops actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getArenaWorldIdsMock.mockResolvedValue(["saker_city_loop", "saker_coastal_circuit"]);
  });

  it("serializes official event creation with the canonical fixture shape", async () => {
    const { insertedPayloads } = mockArenaEventsSupabase();
    const { createArenaOfficialEventAction } = await import("@/app/ops/arena/events/actions");

    await createArenaOfficialEventAction(eventForm());

    expect(insertedPayloads).toHaveLength(1);
    expect(insertedPayloads[0].id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(new Date(insertedPayloads[0].created_at).getTime()).toBeGreaterThanOrEqual(
      Date.parse(arenaOfficialEventFixtureTimestamps.createdAt),
    );
    expect(normalizeDynamicCreatePayload(insertedPayloads[0])).toEqual(
      arenaOfficialEventFixture,
    );
  });

  it("rejects invalid world ids before insert", async () => {
    const { insertedPayloads } = mockArenaEventsSupabase();
    const { createArenaOfficialEventAction } = await import("@/app/ops/arena/events/actions");

    await expect(
      createArenaOfficialEventAction(eventForm({ world_id: "saker_test_loop" })),
    ).rejects.toThrow(/not approved/);

    expect(insertedPayloads).toHaveLength(0);
  });

  it("rejects non-canonical roles, statuses, and visibilities before insert", async () => {
    const { insertedPayloads } = mockArenaEventsSupabase();
    const { createArenaOfficialEventAction } = await import("@/app/ops/arena/events/actions");

    await expect(
      createArenaOfficialEventAction(eventForm({ supported_device_roles: ["runner"] })),
    ).rejects.toThrow();
    await expect(createArenaOfficialEventAction(eventForm({ status: "published" }))).rejects.toThrow();
    await expect(createArenaOfficialEventAction(eventForm({ visibility: "public" }))).rejects.toThrow();

    expect(insertedPayloads).toHaveLength(0);
  });

  it("lets an admin create a draft and publish it to registration_open", async () => {
    const { insertedPayloads, updatedPayloads } = mockArenaEventsSupabase();
    const {
      createArenaOfficialEventAction,
      publishArenaOfficialEventAction,
    } = await import("@/app/ops/arena/events/actions");

    await createArenaOfficialEventAction(
      eventForm({
        status: "draft",
        visibility: "private",
      }),
    );

    const publishForm = new FormData();
    publishForm.set("id", insertedPayloads[0].id);
    await publishArenaOfficialEventAction(publishForm);

    expect(insertedPayloads[0]).toMatchObject({
      status: "draft",
      visibility: "private",
    });
    expect(updatedPayloads).toEqual([
      {
        status: "registration_open",
        visibility: "public_listed",
      },
    ]);
  });

  it("does not create events when a non-admin fails the admin mutation gate", async () => {
    runAdminMutationMock.mockRejectedValue(new Error("not-found"));
    const { createArenaOfficialEventAction } = await import("@/app/ops/arena/events/actions");

    await expect(createArenaOfficialEventAction(eventForm())).rejects.toThrow("not-found");
  });
});
