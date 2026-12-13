import type { User } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => {
    throw new Error("tests always inject a client");
  }),
}));

import {
  loadAthleteCardProgression,
  loadProgressionPageData,
} from "@/lib/progression/progression-data";
import {
  allReady,
  fakeProgressionClient,
} from "./progression-fixtures";

const user = { id: "user-1" } as User;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("loadProgressionPageData", () => {
  it("is unavailable, not an error, when the database has no progression RPCs", async () => {
    const client = fakeProgressionClient({});
    await expect(loadProgressionPageData({ user, client })).resolves.toEqual({ state: "unavailable" });
    expect(console.error).not.toHaveBeenCalled();
  });

  it("is unavailable when the client cannot call RPCs or the call throws a missing error", async () => {
    await expect(loadProgressionPageData({ user, client: {} })).resolves.toEqual({ state: "unavailable" });
    const throwing = {
      rpc: async () => {
        throw { code: "42883", message: "function public.get_my_progression(integer) does not exist" };
      },
    };
    await expect(loadProgressionPageData({ user, client: throwing })).resolves.toEqual({ state: "unavailable" });
  });

  it("reports an error state, without throwing, on other failures", async () => {
    const client = fakeProgressionClient({
      get_my_progression: { error: { code: "XX000", message: "boom" }, status: 500 },
    });
    await expect(loadProgressionPageData({ user, client })).resolves.toEqual({ state: "error" });
    const rejecting = { rpc: async () => { throw new TypeError("fetch failed"); } };
    await expect(loadProgressionPageData({ user, client: rejecting })).resolves.toEqual({ state: "error" });
  });

  it("loads every section as the signed-in user", async () => {
    const client = fakeProgressionClient(allReady);
    const data = await loadProgressionPageData({ user, client });
    expect(data.state).toBe("ready");
    if (data.state !== "ready") return;
    expect(data.summary.status).toBe("ready");
    expect(data.ledger?.events).toHaveLength(2);
    expect(data.badges?.badges).toHaveLength(2);
    expect(data.rules?.ruleVersion).toBe(1);
    expect(data.distanceUnit).toBe("km");
    expect(client.calls.map((call) => call.name).sort()).toEqual([
      "get_my_badges",
      "get_my_progression",
      "get_my_xp_events",
      "get_progression_rules",
    ]);
    expect(client.calls.find((call) => call.name === "get_my_xp_events")?.args).toEqual({
      p_before_occurred_at: null,
      p_before_id: null,
      p_limit: 50,
      p_include_zero: false,
    });
  });

  it("passes both cursor values and the 0 XP toggle", async () => {
    const client = fakeProgressionClient(allReady);
    await loadProgressionPageData({
      user,
      client,
      view: { includeZero: true, cursor: { beforeOccurredAt: "2026-11-10T08:00:00+00:00", beforeId: 1200 } },
    });
    expect(client.calls.find((call) => call.name === "get_my_xp_events")?.args).toEqual({
      p_before_occurred_at: "2026-11-10T08:00:00+00:00",
      p_before_id: 1200,
      p_limit: 50,
      p_include_zero: true,
    });
  });

  it("degrades optional sections independently", async () => {
    const client = fakeProgressionClient({
      get_my_progression: allReady.get_my_progression,
      get_my_xp_events: { error: { code: "XX000", message: "boom" }, status: 500 },
      // get_my_badges and get_progression_rules missing (older partial deploy)
    });
    const data = await loadProgressionPageData({ user, client });
    expect(data.state).toBe("ready");
    if (data.state !== "ready") return;
    expect(data.ledger).toBeNull();
    expect(data.badges).toBeNull();
    expect(data.rules).toBeNull();
  });

  it("shows pending before the first recompute", async () => {
    const client = fakeProgressionClient({
      ...allReady,
      get_my_progression: { data: { schema_version: 1, status: "pending", queued: true, rule_version: 1 } },
    });
    const data = await loadProgressionPageData({ user, client });
    expect(data.state).toBe("pending");
  });
});

describe("loadAthleteCardProgression", () => {
  it("returns level and title when ready", async () => {
    await expect(loadAthleteCardProgression(fakeProgressionClient(allReady))).resolves.toEqual({ level: 2, title: "Eyas" });
  });

  it("returns null when missing, pending or failing", async () => {
    await expect(loadAthleteCardProgression(fakeProgressionClient({}))).resolves.toBeNull();
    await expect(
      loadAthleteCardProgression(fakeProgressionClient({ get_my_progression: { data: { schema_version: 1, status: "pending" } } })),
    ).resolves.toBeNull();
    await expect(
      loadAthleteCardProgression(fakeProgressionClient({ get_my_progression: { error: { code: "XX000" }, status: 500 } })),
    ).resolves.toBeNull();
  });
});
