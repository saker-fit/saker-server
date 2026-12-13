import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  startWorkoutSessionFromPlannedWorkout: vi.fn(),
  getSessionUser: vi.fn(),
  loadPerformancePageData: vi.fn(),
  renderAthleteCardPng: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { getUser: mocks.getUser } }),
}));
vi.mock("@/lib/templates/materialization", () => ({
  startWorkoutSessionFromPlannedWorkout: mocks.startWorkoutSessionFromPlannedWorkout,
}));
vi.mock("@/lib/auth/saker-account", () => ({
  getSakerAccountUser: (user: unknown) => user,
}));
vi.mock("@/lib/auth/session", () => ({ getSessionUser: mocks.getSessionUser }));
vi.mock("@/lib/performance/performance-data", () => ({
  loadPerformancePageData: mocks.loadPerformancePageData,
}));
vi.mock("@/lib/performance/athlete-card-png", () => ({
  renderAthleteCardPng: mocks.renderAthleteCardPng,
}));

const origin = "https://app.saker.fit";

function startRequest(headers: Record<string, string> = { Origin: origin, "Sec-Fetch-Site": "same-origin" }) {
  return new Request(`${origin}/api/builder/planned-workouts/7/start`, { method: "POST", headers });
}

function cardRequest(body: unknown, headers: Record<string, string> = {}) {
  return new Request(`${origin}/api/performance/athlete-card`, {
    method: "POST",
    headers: { Origin: origin, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("planned workout start route", () => {
  it("returns a fixed message instead of database error text", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.startWorkoutSessionFromPlannedWorkout.mockRejectedValue({
      message: 'duplicate key value violates unique constraint "workout_sessions_pkey"',
    });
    const { POST } = await import("@/app/api/builder/planned-workouts/[id]/start/route");

    const response = await POST(startRequest(), { params: Promise.resolve({ id: "7" }) });

    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ error: "Failed to start workout session." });
  });

  it("keeps the not-found message and the origin check", async () => {
    mocks.startWorkoutSessionFromPlannedWorkout.mockRejectedValue(new Error("Planned workout not found."));
    const { POST } = await import("@/app/api/builder/planned-workouts/[id]/start/route");

    const missing = await POST(startRequest(), { params: Promise.resolve({ id: "7" }) });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "Planned workout not found." });

    const foreign = await POST(
      startRequest({ Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" }),
      { params: Promise.resolve({ id: "7" }) },
    );
    expect(foreign.status).toBe(403);
  });

  it("marks the unauthenticated response no-store", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    const { POST } = await import("@/app/api/builder/planned-workouts/[id]/start/route");

    const response = await POST(startRequest(), { params: Promise.resolve({ id: "7" }) });

    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("athlete card export route", () => {
  beforeEach(() => {
    mocks.loadPerformancePageData.mockResolvedValue({});
    mocks.renderAthleteCardPng.mockResolvedValue(Buffer.from([137, 80, 78, 71]));
  });

  it("rejects cross-origin, non-JSON and oversized requests before rendering", async () => {
    mocks.getSessionUser.mockResolvedValue({ id: "user-origin" });
    const { POST } = await import("@/app/api/performance/athlete-card/route");

    const foreign = await POST(cardRequest({}, { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" }));
    expect(foreign.status).toBe(403);

    const formPost = await POST(cardRequest("includeHeartRate=true", { "Content-Type": "application/x-www-form-urlencoded" }));
    expect(formPost.status).toBe(415);

    const huge = await POST(cardRequest({ includeHeartRate: true, padding: "x".repeat(2000) }));
    expect(huge.status).toBe(413);

    expect(mocks.renderAthleteCardPng).not.toHaveBeenCalled();
  });

  it("limits how often one account can render the card", async () => {
    mocks.getSessionUser.mockResolvedValue({ id: "user-burst" });
    const { POST } = await import("@/app/api/performance/athlete-card/route");

    for (let index = 0; index < 5; index += 1) {
      expect((await POST(cardRequest({}))).status).toBe(200);
    }
    const limited = await POST(cardRequest({}));

    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(mocks.renderAthleteCardPng).toHaveBeenCalledTimes(5);
  });
});
