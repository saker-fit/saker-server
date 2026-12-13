import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createSupabaseServerClientMock = vi.hoisted(() => vi.fn());
const buildAthleteProfileExportMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: createSupabaseServerClientMock,
}));

vi.mock("@/lib/athleteProfileExport/service", () => ({
  buildAthleteProfileExport: buildAthleteProfileExportMock,
}));

import { POST } from "@/app/api/athlete-profile/export/route";

function createRequest(init: RequestInit = {}, url = "https://saker.fit/api/athlete-profile/export") {
  return new Request(url, {
    method: "POST",
    ...init,
  });
}

function createClient(user: { id: string } | null) {
  return {
    auth: {
      getUser: vi.fn().mockResolvedValue({
        data: { user },
        error: null,
      }),
    },
  };
}

function minimalExport() {
  return {
    schema_version: "athlete_profile_export.v1",
    generated_at: "2026-04-25T12:00:00.000Z",
    windows: { bodyweight_days: 60, training_days: 84 },
    profile: {
      sex: null,
      height_cm: null,
      unit_system: null,
      latest_bodyweight_kg: null,
      bodyweight_history: [],
      bodyweight_history_is_sparse: true,
    },
    builder_preferences: { preferred_effort_mode: "none" },
    manual_context: {
      goals: null,
      injuries_limitations: null,
      training_schedule_constraints: null,
      equipment_constraints: null,
      coach_notes: null,
      experience_level: null,
    },
    lifting: { exercises: [] },
    cardio: { activities: [] },
    data_quality: { notes: [] },
  };
}

describe("athlete profile export API", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-25T12:00:00.000Z"));
    createSupabaseServerClientMock.mockReset();
    buildAthleteProfileExportMock.mockReset();
    buildAthleteProfileExportMock.mockResolvedValue(minimalExport());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("limits how often one account can export", async () => {
    const userId = "11111111-1111-4111-8111-1111111111aa";
    createSupabaseServerClientMock.mockResolvedValue(createClient({ id: userId }));
    const send = () => POST(createRequest({ headers: { origin: "https://saker.fit" } }));

    for (let i = 0; i < 5; i++) expect((await send()).status).toBe(200);
    const blocked = await send();
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(blocked.headers.get("Cache-Control")).toBe("private, no-store");
    expect(buildAthleteProfileExportMock).toHaveBeenCalledTimes(5);
  });

  it("returns 401 for unauthenticated requests", async () => {
    createSupabaseServerClientMock.mockResolvedValue(createClient(null));

    const response = await POST(createRequest());

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Authentication required." });
    expect(buildAthleteProfileExportMock).not.toHaveBeenCalled();
  });

  it("rejects cross-origin and same-site browser POSTs", async () => {
    const crossOrigin = await POST(createRequest({
      headers: { Origin: "https://evil.example" },
    }));
    expect(crossOrigin.status).toBe(403);
    expect(await crossOrigin.json()).toEqual({ error: "Forbidden" });

    const sameSite = await POST(createRequest({
      headers: { "Sec-Fetch-Site": "same-site" },
    }));
    expect(sameSite.status).toBe(403);
    expect(await sameSite.json()).toEqual({ error: "Forbidden" });
    expect(createSupabaseServerClientMock).not.toHaveBeenCalled();
  });

  it("allows same-origin POSTs with empty bodies and returns attachment JSON", async () => {
    const client = createClient({ id: "user-1" });
    createSupabaseServerClientMock.mockResolvedValue(client);

    const response = await POST(createRequest({
      headers: {
        Origin: "https://saker.fit",
        "Sec-Fetch-Site": "same-origin",
      },
    }));

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("Content-Disposition")).toBe('attachment; filename="saker-athlete-profile-2026-04-25.json"');
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual(minimalExport());
    expect(buildAthleteProfileExportMock).toHaveBeenCalledWith({
      client,
      userId: "user-1",
      now: new Date("2026-04-25T12:00:00.000Z"),
    });
  });

  it("rejects forbidden subject identifiers in query params or JSON bodies", async () => {
    const queryResponse = await POST(createRequest(
      {},
      "https://saker.fit/api/athlete-profile/export?userId=user-2",
    ));
    expect(queryResponse.status).toBe(400);
    expect(await queryResponse.json()).toEqual({ error: "Invalid export request." });

    const bodyResponse = await POST(createRequest({
      body: JSON.stringify({ athleteId: "athlete-2" }),
      headers: { "Content-Type": "application/json" },
    }));
    expect(bodyResponse.status).toBe(400);
    expect(await bodyResponse.json()).toEqual({ error: "Invalid export request." });
    expect(createSupabaseServerClientMock).not.toHaveBeenCalled();
  });

  it("rejects invalid JSON and non-object bodies", async () => {
    const invalidJson = await POST(createRequest({
      body: "{",
      headers: { "Content-Type": "application/json" },
    }));
    expect(invalidJson.status).toBe(400);

    const arrayBody = await POST(createRequest({
      body: "[]",
      headers: { "Content-Type": "application/json" },
    }));
    expect(arrayBody.status).toBe(400);
  });

  it("refuses oversized bodies before authenticating or buffering them", async () => {
    const response = await POST(createRequest({
      body: JSON.stringify({ padding: "x".repeat(5000) }),
      headers: { "Content-Type": "application/json" },
    }));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid export request." });
    expect(createSupabaseServerClientMock).not.toHaveBeenCalled();
  });

  it("returns a generic 500 without exposing export internals", async () => {
    createSupabaseServerClientMock.mockResolvedValue(createClient({ id: "user-1" }));
    buildAthleteProfileExportMock.mockRejectedValue(new Error("database table leaked detail"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await POST(createRequest());

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Unable to export athlete profile right now." });
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(errorSpy).toHaveBeenCalledWith("[saker-diagnostic]", expect.objectContaining({operation:"athlete.export",outcome:"failed",machine_class:"unknown"}));
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain("database table leaked detail");

    errorSpy.mockRestore();
  });
});
