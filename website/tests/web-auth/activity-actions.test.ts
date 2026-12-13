import { beforeEach, describe, expect, it, vi } from "vitest";

const revalidatePath = vi.fn();
const getSessionUser = vi.fn();
const createSupabaseServerClient = vi.fn();
const fitMocks = vi.hoisted(() => ({
  parseFitActivityBuffer: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath,
}));

vi.mock("@/lib/auth/session", () => ({
  getSessionUser,
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient,
}));

vi.mock("@/lib/activities/fit-import", async () => {
  const actual = await vi.importActual<typeof import("@/lib/activities/fit-import")>(
    "@/lib/activities/fit-import",
  );
  return {
    ...actual,
    parseFitActivityBuffer: fitMocks.parseFitActivityBuffer,
  };
});

const initialState = { ok: false, message: "" };
const user = { id: "user-1", email: "athlete@saker.fit" };

function activityForm(overrides: Record<string, string> = {}) {
  const formData = new FormData();
  formData.set("activity_id", overrides.activity_id ?? "health:run-1");
  formData.set("name", overrides.name ?? "Easy run");
  formData.set("activity_type", overrides.activity_type ?? "run");
  formData.set("duration_minutes", overrides.duration_minutes ?? "31.5");
  formData.set("distance", overrides.distance ?? "3.1");
  formData.set("distance_unit", overrides.distance_unit ?? "mi");
  formData.set("calories", overrides.calories ?? "350");
  formData.set("avg_hr", overrides.avg_hr ?? "145");
  formData.set("max_hr", overrides.max_hr ?? "172");
  return formData;
}

function mockHealthActivityClient({
  data = { id: "run-1" },
  error = null,
}: {
  data?: unknown;
  error?: unknown;
} = {}) {
  const maybeSingle = vi.fn(async () => ({ data, error }));
  const select = vi.fn(() => ({ maybeSingle }));
  const userEq = vi.fn(() => ({ select }));
  const idEq = vi.fn(() => ({ eq: userEq }));
  const update = vi.fn(() => ({ eq: idEq }));
  const from = vi.fn(() => ({ update }));

  createSupabaseServerClient.mockResolvedValue({ from });

  return {
    from,
    update,
    idEq,
    userEq,
    select,
    maybeSingle,
  };
}

function queryChain(input: {
  list?: unknown[];
  single?: unknown;
  error?: unknown;
}) {
  const result = {
    data: input.list ?? [],
    error: input.error ?? null,
  };
  const query: Record<string, any> = {};
  for (const method of ["select", "eq", "order", "limit"]) {
    query[method] = vi.fn(() => query);
  }
  query.maybeSingle = vi.fn(async () => ({
    data: input.single ?? null,
    error: input.error ?? null,
  }));
  query.single = vi.fn(async () => ({
    data: input.single ?? null,
    error: input.error ?? null,
  }));
  query.then = (
    resolve: (value: typeof result) => unknown,
    reject?: (reason: unknown) => unknown,
  ) => Promise.resolve(result).then(resolve, reject);
  return query;
}

function mockFitUploadClient() {
  const duplicateQuery = queryChain({ single: null });
  const insertedQuery = queryChain({ single: { id: 77 } });
  const profileQuery = queryChain({
    single: { timezone: "America/Phoenix" },
  });
  const activeProgramQuery = queryChain({ single: { id: 10 } });
  const plannedQuery = queryChain({
    list: [
      {
        id: 42,
        name: "Tempo ride",
        workout_type: "cycling",
        duration_minutes: 60,
        target_distance_m: 32_000,
        is_completed: false,
        is_skipped: false,
        completed_workout_id: null,
        completed_health_activity_id: null,
      },
    ],
  });
  const insert = vi.fn(() => insertedQuery);
  const healthRoot = {
    ...duplicateQuery,
    insert,
  };
  const from = vi.fn((table: string) => {
    if (table === "health_activities") return healthRoot;
    if (table === "user_profiles") return profileQuery;
    if (table === "training_programs") return activeProgramQuery;
    if (table === "planned_workouts") return plannedQuery;
    throw new Error(`Unexpected table ${table}`);
  });
  const rpc = vi.fn(async () => ({
    data: { planned_workout_id: 42, is_completed: true },
    error: null,
  }));

  createSupabaseServerClient.mockResolvedValue({ from, rpc });
  return { from, insert, rpc };
}

describe("activity actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSessionUser.mockResolvedValue(user);
    fitMocks.parseFitActivityBuffer.mockReturnValue({
      activityType: "bike",
      modality: "bike",
      name: "Virtual ride",
      startTime: "2026-07-18T14:00:00.000Z",
      durationSeconds: 3540,
      distanceMeters: 32_000,
      caloriesKcal: 600,
      avgHrBpm: 145,
      maxHrBpm: 177,
      summary: {
        import_source: "fit_upload",
        sport: "cycling",
        sub_sport: "virtualActivity",
      },
    });
  });

  it("updates an owned health activity with corrected metrics", async () => {
    const { update, idEq, userEq } = mockHealthActivityClient();

    const { updateHealthActivityAction } = await import("@/app/(platform)/activities/actions");
    const result = await updateHealthActivityAction(initialState, activityForm());

    expect(result).toEqual({ ok: true, message: "Activity saved." });
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Easy run",
        activity_type: "run",
        duration_seconds: 1890,
        distance_m: 4989,
        calories: 350,
        avg_hr: 145,
        max_hr: 172,
        manual_overrides: expect.objectContaining({
          source: "web_activity_edit",
          duration_seconds: 1890,
          distance_m: 4989,
          calories: 350,
          avg_hr: 145,
          max_hr: 172,
        }),
      }),
    );
    expect(idEq).toHaveBeenCalledWith("id", "run-1");
    expect(userEq).toHaveBeenCalledWith("user_id", "user-1");
    expect(revalidatePath).toHaveBeenCalledWith("/activities");
    expect(revalidatePath).toHaveBeenCalledWith("/calendar");
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard");
  });

  it("rejects heart-rate edits where average exceeds max", async () => {
    const { updateHealthActivityAction } = await import("@/app/(platform)/activities/actions");
    const result = await updateHealthActivityAction(
      initialState,
      activityForm({ avg_hr: "180", max_hr: "150" }),
    );

    expect(result).toEqual({
      ok: false,
      message: "Average heart rate cannot be higher than max heart rate.",
    });
    expect(createSupabaseServerClient).not.toHaveBeenCalled();
  });

  it("updates an owned manually logged workout", async () => {
    const { update, idEq, userEq } = mockHealthActivityClient({
      data: { id: "55" },
    });
    const formData = new FormData();
    formData.set("activity_id", "logged-workout:55");
    formData.set("name", "Updated strength");
    formData.set("duration_minutes", "75");
    formData.set("notes", "Strong final set.");

    const { updateLoggedWorkoutAction } = await import(
      "@/app/(platform)/activities/actions"
    );
    const result = await updateLoggedWorkoutAction(initialState, formData);

    expect(result).toEqual({ ok: true, message: "Activity saved." });
    expect(update).toHaveBeenCalledWith({
      name: "Updated strength",
      notes: "Strong final set.",
      duration_seconds: 4500,
    });
    expect(idEq).toHaveBeenCalledWith("id", "55");
    expect(userEq).toHaveBeenCalledWith("user_id", "user-1");
  });

  it("requires confirmation before replacing an occupied plan link", async () => {
    const rpc = vi.fn(async () => ({
      data: {
        linked: false,
        requires_confirmation: true,
        planned_workout_id: 42,
      },
      error: null,
    }));
    createSupabaseServerClient.mockResolvedValue({ rpc });
    const formData = new FormData();
    formData.set("activity_id", "health:77");
    formData.set("planned_workout_id", "42");
    formData.set("allow_reassign", "false");

    const { linkActivityToPlanAction } = await import(
      "@/app/(platform)/activities/actions"
    );
    const result = await linkActivityToPlanAction(
      {
        ok: false,
        message: "",
        requiresConfirmation: false,
        plannedWorkoutId: null,
      },
      formData,
    );

    expect(result).toEqual({
      ok: false,
      message: "That planned workout is already linked to another activity.",
      requiresConfirmation: true,
      plannedWorkoutId: "42",
    });
    expect(rpc).toHaveBeenCalledWith(
      "link_completed_activity_to_plan",
      {
        p_activity_source: "health_activity",
        p_activity_id: "77",
        p_planned_workout_id: "42",
        p_allow_reassign: false,
      },
    );
  });

  it("imports an owned FIT activity and links its planned workout", async () => {
    const { insert, rpc } = mockFitUploadClient();
    const formData = new FormData();
    const file = new File(["encoded-fit"], "zwift-ride.fit", {
      type: "application/octet-stream",
    });
    Object.defineProperty(file, "arrayBuffer", {
      value: vi.fn(async () => new TextEncoder().encode("encoded-fit").buffer),
    });
    formData.set("fit_file", file);

    const { uploadFitActivityAction } = await import(
      "@/app/(platform)/activities/actions"
    );
    const result = await uploadFitActivityAction(
      {
        ok: false,
        message: "",
        activityId: null,
        activityDate: null,
        duplicate: false,
        planLinked: false,
      },
      formData,
    );

    expect(result).toMatchObject({
      ok: true,
      activityId: "health:77",
      activityDate: "2026-07-18",
      duplicate: false,
      planLinked: true,
      message: "Virtual ride imported and linked to Tempo ride.",
    });
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: "user-1",
        activity_type: "bike",
        name: "Virtual ride",
        source: "fit_upload",
        fit_file_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
        summary: expect.objectContaining({
          import_source: "fit_upload",
          uploaded_at: expect.any(String),
        }),
      }),
    );
    expect(rpc).toHaveBeenCalledWith("link_completed_activity_to_plan", {
      p_activity_source: "health_activity",
      p_activity_id: 77,
      p_planned_workout_id: 42,
      p_allow_reassign: false,
    });
    expect(revalidatePath).toHaveBeenCalledWith("/activities");
    expect(revalidatePath).toHaveBeenCalledWith("/calendar");
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard");
    expect(revalidatePath).toHaveBeenCalledWith("/builder");
  });
});
