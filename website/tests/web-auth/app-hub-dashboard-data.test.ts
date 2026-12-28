import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createAppHubQuickLaunchActions,
  createPlannedWorkoutCta,
} from "@/lib/app-hub/cta";
import { loadAppHubDashboardData } from "@/lib/app-hub/dashboard-data";

type FakeRow = {
  id?: number | string;
  [key: string]: any;
};

type Filter =
  | { type: "eq" | "gte" | "lte"; column: string; value: any }
  | { type: "in"; column: string; value: any[] };

type FakeRpcResult = {
  data?: any;
  error?: Error | null;
};

class FakeQuery {
  private filters: Filter[] = [];
  private orderBy: Array<{ column: string; ascending: boolean }> = [];
  private limitCount: number | null = null;
  private expectMaybeSingle = false;
  private columns = "*";
  private pageStart=0; private pageEnd=Infinity;

  constructor(
    private readonly client: FakeSupabase,
    private readonly table: string,
  ) {}

  select(columns = "*") {
    this.columns = columns;
    return this;
  }

  eq(column: string, value: any) {
    this.filters.push({ type: "eq", column, value });
    return this;
  }

  gte(column: string, value: any) {
    this.filters.push({ type: "gte", column, value });
    return this;
  }

  lte(column: string, value: any) {
    this.filters.push({ type: "lte", column, value });
    return this;
  }

  in(column: string, value: any[]) {
    this.filters.push({ type: "in", column, value });
    return this;
  }

  order(column: string, options?: { ascending?: boolean }) {
    this.orderBy.push({ column, ascending: options?.ascending ?? true });
    return this;
  }

  limit(count: number) {
    this.limitCount = count;
    return this;
  }

  range(start:number,end:number){this.pageStart=start;this.pageEnd=Math.min(end+1,start+37);return this;}

  maybeSingle() {
    this.expectMaybeSingle = true;
    return this;
  }

  then(resolve: (value: any) => any, reject?: (reason: any) => any) {
    try {
      return Promise.resolve(resolve(this.execute()));
    } catch (error) {
      return reject ? Promise.resolve(reject(error)) : Promise.reject(error);
    }
  }

  private execute() {
    const error = this.client.errors[this.table];
    if (error) {
      return { data: null, error };
    }

    let rows = this.client.getTable(this.table).filter((row) =>
      this.filters.every((filter) => {
        if (filter.type === "eq") return row[filter.column] === filter.value;
        if (filter.type === "in") return filter.value.includes(row[filter.column]);
        if (filter.type === "gte") return row[filter.column] >= filter.value;
        return row[filter.column] <= filter.value;
      }),
    );

    if (this.orderBy.length > 0) {
      rows = [...rows].sort((left, right) => {
        for (const { column, ascending } of this.orderBy) {
          const comparison = String(left[column] ?? "").localeCompare(String(right[column] ?? ""));
          if (comparison !== 0) return ascending ? comparison : -comparison;
        }
        return 0;
      });
    }

    if (this.limitCount != null) {
      rows = rows.slice(0, this.limitCount);
    }

    rows=rows.slice(this.pageStart,this.pageEnd);
    // Step rows hold only the columns asked for, as in the database.
    const asked = this.table === "planned_workout_steps" ? this.columns.split(",").map((column) => column.trim()) : null;
    const data = rows.map((row) => (asked ? Object.fromEntries(asked.map((column) => [column, row[column] ?? null])) : { ...row }));
    return this.expectMaybeSingle
      ? { data: data[0] ?? null, error: null }
      : { data, error: null };
  }
}

class FakeSupabase {
  readonly errors: Record<string, Error> = {};
  readonly rpcCalls: string[] = [];
  private readonly rpcResults: Record<string, FakeRpcResult>;
  private readonly tables: Record<string, FakeRow[]>;

  constructor(
    seed: Partial<Record<string, FakeRow[]>>,
    rpcResults: Record<string, FakeRpcResult> = {},
  ) {
    this.rpcResults = rpcResults;
    this.tables = {
      user_profiles: seed.user_profiles ?? [],
      user_settings: seed.user_settings ?? [],
      user_privacy_settings: seed.user_privacy_settings ?? [],
      training_programs: seed.training_programs ?? [],
      planned_workouts: seed.planned_workouts ?? [],
      planned_workout_steps: seed.planned_workout_steps ?? [],
      workout_sessions: seed.workout_sessions ?? [],
      workouts: seed.workouts ?? [],
      health_activities: seed.health_activities ?? [],
      workout_exercises: seed.workout_exercises ?? [],
      exercise_sets: seed.exercise_sets ?? [],
    };
  }

  from(table: string) {
    return new FakeQuery(this, table);
  }

  rpc(functionName: string) {
    this.rpcCalls.push(functionName);
    const result = this.rpcResults[functionName];

    return Promise.resolve({
      data: result?.data ?? [],
      error: result?.error ?? null,
    });
  }

  getTable(table: string) {
    return this.tables[table] ?? [];
  }
}

const user = {
  id: "user-1",
  email: "athlete@saker.fit",
  user_metadata: { full_name: "Test Athlete" },
} as any;

describe("app hub dashboard data", () => {
  beforeEach(() => {
    // These cases cover Arena entry points, which are hidden by default.
    vi.stubEnv("NEXT_PUBLIC_SAKER_ARENA_ENABLED", "true");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("builds Hub-3 CTA deep links for planned and ad hoc starts", () => {
    expect(createPlannedWorkoutCta({
      plannedWorkoutId: "bike 5/7",
      modality: "bike",
      effectiveDate: "2026-05-13",
    })).toEqual({
      label: "Enter Arena",
      href: "/arena?workoutId=bike+5%2F7&date=2026-05-13",
      kind: "primary",
    });
    expect(createPlannedWorkoutCta({ plannedWorkoutId: 42, modality: "run" }).href).toBe(
      "/arena?workoutId=42",
    );
    expect(createPlannedWorkoutCta({ plannedWorkoutId: 43, modality: "strength" })).toEqual({
      label: "Open Builder",
      href: "/builder",
      kind: "primary",
    });
    expect(createPlannedWorkoutCta({ plannedWorkoutId: null, modality: "bike" })).toEqual({
      label: "Free Ride",
      href: "/arena?mode=free_ride",
      kind: "primary",
    });
    expect(createPlannedWorkoutCta({ plannedWorkoutId: null, modality: "run" })).toEqual({
      label: "Free Run",
      href: "/arena?mode=free_run",
      kind: "primary",
    });
    expect(createAppHubQuickLaunchActions().map((action) => action.href)).toEqual([
      "/arena?mode=free_ride",
      "/arena?mode=free_run",
      "/builder",
    ]);
  });

  it("maps live planner, recent activity, and weekly metrics", async () => {
    const client = new FakeSupabase({
      user_profiles: [
        {
          id: "user-1",
          display_name: "Phoenix Athlete",
          timezone: "America/Phoenix",
          unit_system: "imperial",
        },
      ],
      training_programs: [
        { id: 10, user_id: "user-1", is_active: true, updated_at: "2026-05-12" },
      ],
      planned_workouts: [
        {
          id: 500,
          user_id: "user-1",
          program_id: 10,
          name: "VO2 bike intervals",
          workout_type: "cycling",
          scheduled_date: "2026-05-13",
          sort_order: 0,
          duration_minutes: 50,
          notes: "Five controlled repeats.",
          target_hr_zone: 4,
          is_current: true,
          is_completed: false,
          is_skipped: false,
          completed_workout_id: null,
        },
        {
          id: 501,
          user_id: "user-1",
          program_id: 10,
          name: "Mobility reset",
          workout_type: "mobility",
          scheduled_date: "2026-05-12",
          sort_order: 1,
          duration_minutes: 20,
          is_current: true,
          is_completed: false,
          is_skipped: false,
          completed_workout_id: null,
        },
      ],
      planned_workout_steps: [
        {
          id: 1,
          user_id: "user-1",
          planned_workout_id: 500,
          step_order: 0,
          step_type: "warmup",
          duration_type: "time",
          duration_value: 600,
          target_type: "hr_zone",
          target_value: 1,
          description: "Warmup: 10:00 @ Z1",
        },
        {
          id: 2,
          user_id: "user-1",
          planned_workout_id: 500,
          step_order: 1,
          step_type: "active",
          duration_type: "time",
          duration_value: 480,
          target_type: "hr_zone",
          target_value: 4,
          description: "Work: 8:00 @ Z4",
        },
        {
          id: 3,
          user_id: "user-1",
          planned_workout_id: 500,
          step_order: 2,
          step_type: "active",
          duration_type: "time",
          duration_value: 480,
          target_type: "hr_zone",
          target_value: 4,
          description: "Work: 8:00 @ Z4",
        },
        {
          id: 4,
          user_id: "user-1",
          planned_workout_id: 500,
          step_order: 3,
          step_type: "active",
          duration_type: "time",
          duration_value: 480,
          target_type: "hr_zone",
          target_value: 4,
          description: "Work: 8:00 @ Z4",
        },
        {
          id: 5,
          user_id: "user-1",
          planned_workout_id: 500,
          step_order: 4,
          step_type: "active",
          duration_type: "time",
          duration_value: 480,
          target_type: "hr_zone",
          target_value: 4,
          description: "Work: 8:00 @ Z4",
        },
      ],
      workout_sessions: [
        {
          id: 900,
          user_id: "user-1",
          planned_workout_id: 500,
          status: "completed",
          started_at: "2026-05-13T14:00:00.000Z",
          completed_at: "2026-05-13T14:40:00.000Z",
          session_type_key: "bike.vo2",
          session_type_label: "Bike intervals",
          summary: {
            name: "Lunch Ride",
            duration_minutes: 40,
            distance_m: 16093.44,
          },
        },
      ],
      workouts: [
        {
          id: 700,
          user_id: "user-1",
          name: "Lower strength",
          duration_seconds: 3600,
          logged_at: "2026-05-12T16:00:00.000Z",
        },
      ],
      workout_exercises: [{ id: 701, user_id: "user-1", workout_id: 700 }],
      exercise_sets: [
        { workout_exercise_id: 701, reps: 5, weight_kg: 100, is_completed: true },
      ],
      health_activities: [
        {
          id: 800,
          user_id: "user-1",
          activity_type: "running",
          name: "Morning Run",
          start_time: "2026-05-11T14:00:00.000Z",
          duration_seconds: 1800,
          distance_m: 8046.72,
        },
      ],
    });

    const data = await loadAppHubDashboardData({
      user,
      client,
      now: new Date("2026-05-13T16:00:00.000Z"),
    });

    expect(data.plannerObjective.source).toBe("planned_workouts");
    expect(data.plannerObjective.title).toBe("VO2 bike intervals");
    expect(data.plannerObjective.modality).toBe("bike");
    expect(data.plannerObjective.cta.href).toBe("/arena?workoutId=500&date=2026-05-13");
    expect(data.plannerObjective.intensityLabel).toBe("Zone 4");
    expect(data.plannerObjective.summaryLabel).toBe("4 x 8 min intervals");
    expect(data.plannerObjective.notes).toBe("Five controlled repeats.");

    expect(data.recentActivities.map((activity) => activity.title)).toEqual([
      "Lunch Ride",
      "Lower strength",
      "Morning Run",
    ]);
    expect(data.progressSnapshot.source).toBe("live");
    expect(data.progressSnapshot.cyclingMilesWeek).toBeCloseTo(10);
    expect(data.progressSnapshot.runningMilesWeek).toBeCloseTo(5);
    expect(data.progressSnapshot.strengthTonnageWeek).toBe(1102);
    expect(data.progressSnapshot.weeklyCompliancePercent).toBe(50);
  });

  it("falls back to the next upcoming workout within 7 days and prepares start-early actions", async () => {
    const client = new FakeSupabase({
      user_profiles: [
        {
          id: "user-1",
          timezone: "America/Phoenix",
          unit_system: "imperial",
        },
      ],
      training_programs: [
        { id: 10, user_id: "user-1", is_active: true, updated_at: "2026-05-12" },
      ],
      planned_workouts: [
        {
          id: 610,
          user_id: "user-1",
          program_id: 10,
          name: "Finished easy run",
          workout_type: "run",
          scheduled_date: "2026-05-13",
          sort_order: 0,
          duration_minutes: 35,
          is_current: true,
          is_completed: true,
          is_skipped: true,
        },
        {
          id: 611,
          user_id: "user-1",
          program_id: 10,
          name: "Lower strength",
          workout_type: "strength",
          scheduled_date: "2026-05-13",
          sort_order: 1,
          duration_minutes: 45,
          is_current: true,
          is_completed: false,
          is_skipped: true,
        },
        {
          id: 612,
          user_id: "user-1",
          program_id: 10,
          name: "Track repeats",
          workout_type: "run",
          scheduled_date: "2026-05-14",
          sort_order: 0,
          duration_minutes: 35,
          notes: "Stay tall on the back half.",
          is_current: true,
          is_completed: false,
          is_skipped: false,
        },
      ],
      planned_workout_steps: Array.from({ length: 6 }, (_, index) => ({
        id: 700 + index,
        user_id: "user-1",
        planned_workout_id: 612,
        step_order: index,
        step_type: "active",
        duration_type: "distance",
        duration_value: 400,
        distance_unit: "m",
        target_type: "hr_zone",
        target_value: 4,
        description: "Work: 400m @ Z4",
      })),
    });

    const data = await loadAppHubDashboardData({
      user,
      client,
      now: new Date("2026-05-13T16:00:00.000Z"),
    });

    expect(data.plannerObjective.title).toBe("Track repeats");
    expect(data.plannerObjective.dateLabel).toBe("Tomorrow");
    expect(data.plannerObjective.dateRelation).toBe("tomorrow");
    expect(data.plannerObjective.cta.href).toBe("/arena?workoutId=612&date=2026-05-14");
    expect(data.plannerObjective.previewCta).toEqual({
      label: "Preview",
      href: "/arena?workoutId=612&date=2026-05-14",
      kind: "secondary",
    });
    expect(data.plannerObjective.startEarlyCta).toEqual({
      label: "Start Early",
      href: "/arena?workoutId=612&date=2026-05-13",
      kind: "primary",
    });
    expect(data.plannerObjective.summaryLabel).toBe("6 x 400 m intervals");
    expect(data.plannerObjective.notes).toBe("Stay tall on the back half.");
    expect(data.plannerPreview?.today.status).toBe("empty");
    expect(data.plannerPreview?.tomorrow.title).toBe("Track repeats");
  });

  it("returns today's incomplete workouts first and moves completed workouts behind them", async () => {
    const client = new FakeSupabase({
      user_profiles: [
        {
          id: "user-1",
          timezone: "America/Phoenix",
          unit_system: "imperial",
        },
      ],
      training_programs: [
        { id: 10, user_id: "user-1", is_active: true, updated_at: "2026-05-12" },
      ],
      planned_workouts: [
        {
          id: 620,
          user_id: "user-1",
          program_id: 10,
          name: "Finished ride",
          workout_type: "cycling",
          scheduled_date: "2026-05-13",
          sort_order: 0,
          duration_minutes: 45,
          is_current: true,
          is_completed: true,
          is_skipped: false,
        },
        {
          id: 621,
          user_id: "user-1",
          program_id: 10,
          name: "Evening run",
          workout_type: "run",
          scheduled_date: "2026-05-13",
          sort_order: 1,
          duration_minutes: 30,
          is_current: true,
          is_completed: false,
          is_skipped: false,
        },
        {
          id: 622,
          user_id: "user-1",
          program_id: 10,
          name: "Tomorrow ride",
          workout_type: "cycling",
          scheduled_date: "2026-05-14",
          sort_order: 0,
          duration_minutes: 60,
          is_current: true,
          is_completed: false,
          is_skipped: false,
        },
      ],
    });

    const data = await loadAppHubDashboardData({
      user,
      client,
      now: new Date("2026-05-13T16:00:00.000Z"),
    });

    expect(data.plannerObjective.title).toBe("Evening run");
    expect(data.plannerObjectives.map((objective) => objective.title)).toEqual([
      "Evening run",
      "Finished ride",
    ]);
    expect(data.plannerObjectives.map((objective) => objective.cta.href)).toEqual([
      "/arena?workoutId=621&date=2026-05-13",
      "/calendar?date=2026-05-13&selected=2026-05-13",
    ]);
    expect(data.plannerPreview?.today.title).toBe("1 planned, 1 done");
  });

  it("names a repeat block by its count, not by its one listed interval", async () => {
    const step = { user_id: "user-1", planned_workout_id: 500, duration_type: "time" };
    const client = new FakeSupabase({
      user_profiles: [{ id: "user-1", timezone: "UTC" }],
      training_programs: [{ id: 10, user_id: "user-1", name: "First 5K", is_active: true, start_date: "2026-05-18", total_weeks: 8, created_at: "2026-05-18T00:00:00Z" }],
      planned_workouts: [
        { id: 500, user_id: "user-1", program_id: 10, is_current: true, name: "Run-walk", workout_type: "run", scheduled_date: "2026-05-20", sort_order: 0, duration_minutes: 30, is_completed: false, is_skipped: false },
      ],
      planned_workout_steps: [
        { ...step, id: 1, step_order: 0, step_type: "warmup", duration_value: 300 },
        { ...step, id: 2, step_order: 1, step_type: "repeat", duration_type: null, duration_value: null, repeat_count: 8, repeat_group: 1 },
        { ...step, id: 3, step_order: 2, step_type: "active", duration_value: 60, repeat_group: 1 },
        { ...step, id: 4, step_order: 3, step_type: "recovery", duration_value: 90, repeat_group: 1 },
      ],
    });
    const data = await loadAppHubDashboardData({ user, client, now: new Date("2026-05-20T18:00:00.000Z") });
    expect(data.plannerObjective.summaryLabel).toBe("8 x 1 min intervals");
    expect(data.timeZone).toBe("UTC");
  });

  it("shows a completed-today summary before future workouts when all of today is done", async () => {
    const client = new FakeSupabase({
      user_profiles: [
        {
          id: "user-1",
          timezone: "America/Phoenix",
          unit_system: "imperial",
        },
      ],
      training_programs: [
        { id: 10, user_id: "user-1", is_active: true, updated_at: "2026-05-12" },
      ],
      planned_workouts: [
        {
          id: 630,
          user_id: "user-1",
          program_id: 10,
          name: "Easy run",
          workout_type: "run",
          scheduled_date: "2026-05-13",
          sort_order: 0,
          duration_minutes: 30,
          is_current: true,
          is_completed: true,
          is_skipped: false,
        },
        {
          id: 631,
          user_id: "user-1",
          program_id: 10,
          name: "Tomorrow ride",
          workout_type: "cycling",
          scheduled_date: "2026-05-14",
          sort_order: 0,
          duration_minutes: 60,
          is_current: true,
          is_completed: false,
          is_skipped: false,
        },
      ],
    });

    const data = await loadAppHubDashboardData({
      user,
      client,
      now: new Date("2026-05-13T16:00:00.000Z"),
    });

    expect(data.plannerObjective.title).toBe("Easy run complete");
    expect(data.plannerObjective.status).toBe("completed");
    expect(data.plannerObjective.summaryLabel).toBe("1 / 1 done");
    expect(data.plannerObjective.cta.href).toBe("/calendar?date=2026-05-13&selected=2026-05-13");
    expect(data.plannerPreview?.tomorrow.title).toBe("Tomorrow ride");
  });

  it("returns the empty planner prompt when nothing is planned within 7 days", async () => {
    const client = new FakeSupabase({
      user_profiles: [
        {
          id: "user-1",
          timezone: "America/Phoenix",
          unit_system: "imperial",
        },
      ],
      training_programs: [
        { id: 10, user_id: "user-1", is_active: true, updated_at: "2026-05-12" },
      ],
      planned_workouts: [
        {
          id: 640,
          user_id: "user-1",
          program_id: 10,
          name: "Later ride",
          workout_type: "cycling",
          scheduled_date: "2026-05-21",
          sort_order: 0,
          duration_minutes: 60,
          is_current: true,
          is_completed: false,
          is_skipped: false,
        },
      ],
    });

    const data = await loadAppHubDashboardData({
      user,
      client,
      now: new Date("2026-05-13T16:00:00.000Z"),
    });

    expect(data.plannerObjective.source).toBe("empty");
    expect(data.plannerObjective.title).toBe("No session planned");
    expect(data.plannerPreview?.thisWeek.status).toBe("empty");
  });

  it("returns the empty planner prompt when there is no active plan", async () => {
    const data = await loadAppHubDashboardData({
      user,
      client: new FakeSupabase({}),
      now: new Date("2026-05-13T16:00:00.000Z"),
    });

    expect(data.plannerObjective.source).toBe("empty");
    expect(data.plannerObjective.cta.href).toBe("/builder");
  });

  it("reports unavailable planner data without fabricating a workout", async () => {
    const client = new FakeSupabase({
      training_programs: [
        { id: 10, user_id: "user-1", is_active: true, updated_at: "2026-05-12" },
      ],
    });
    client.errors.planned_workouts = new Error("planned_workouts unavailable");

    const data = await loadAppHubDashboardData({
      user,
      client,
      now: new Date("2026-05-13T16:00:00.000Z"),
    });

    expect(data.plannerObjective.source).toBe("empty");
    expect(data.plannerObjective.title).not.toBe("Aerobic base run");
    expect(data.sourceStatus?.planner).toBe("error");
  });

  it("loads persisted privacy settings and applies them to recent activity", async () => {
    const client = new FakeSupabase({
      user_privacy_settings: [
        {
          user_id: "user-1",
          activity_visibility: "friends",
          arena_presence_visible: true,
        },
      ],
      health_activities: [
        {
          id: 800,
          user_id: "user-1",
          activity_type: "running",
          name: "Morning Run",
          start_time: "2026-05-11T14:00:00.000Z",
          duration_seconds: 1800,
          distance_m: 8046.72,
        },
      ],
    });

    const data = await loadAppHubDashboardData({
      user,
      client,
      now: new Date("2026-05-13T16:00:00.000Z"),
    });

    expect(data.privacy).toEqual({
      activityVisibility: "friends",
      arenaPresenceVisible: true,
      source: "settings",
    });
    expect(data.recentActivities).toHaveLength(1);
    expect(data.recentActivities[0]?.visibility).toBe("friends");
    expect(data.friendPresence).toEqual([]);
  });

  it("never asks for friend presence, which production does not provide", async () => {
    const client = new FakeSupabase(
      {
        user_privacy_settings: [
          {
            user_id: "user-1",
            activity_visibility: "private",
            arena_presence_visible: true,
          },
        ],
      },
      {
        list_app_hub_friend_presence: {
          data: [
            {
              friend_user_id: "friend-1",
              display_name: "Riley Runner",
              username: "riley",
              avatar_url: null,
              room_code: "RUN42",
              room_name: "Tempo world",
              world_id: "city-loop",
              room_mode: "public_room",
              room_access: "public",
              device_role: "treadmill",
              visible_since: "2026-05-13T15:55:00.000Z",
            },
          ],
        },
      },
    );

    const data = await loadAppHubDashboardData({
      user,
      client,
      now: new Date("2026-05-13T16:00:00.000Z"),
    });

    // Production has no list_app_hub_friend_presence, so it is never called.
    expect(client.rpcCalls).not.toContain("list_app_hub_friend_presence");
    expect(data.friendPresence).toEqual([]);
  });

  it("does not request friend presence when Arena presence sharing is disabled", async () => {
    const client = new FakeSupabase({
      user_privacy_settings: [
        {
          user_id: "user-1",
          activity_visibility: "private",
          arena_presence_visible: false,
        },
      ],
    });

    const data = await loadAppHubDashboardData({
      user,
      client,
      now: new Date("2026-05-13T16:00:00.000Z"),
    });

    expect(client.rpcCalls).not.toContain("list_app_hub_friend_presence");
    expect(data.friendPresence).toEqual([]);
  });

  it("falls back to private defaults when privacy settings cannot be loaded", async () => {
    const client = new FakeSupabase({
      user_privacy_settings: [
        {
          user_id: "user-1",
          activity_visibility: "public",
          arena_presence_visible: true,
        },
      ],
    });
    client.errors.user_privacy_settings = new Error("settings unavailable");

    const data = await loadAppHubDashboardData({
      user,
      client,
      now: new Date("2026-05-13T16:00:00.000Z"),
    });

    expect(data.privacy).toEqual({
      activityVisibility: "private",
      arenaPresenceVisible: false,
      source: "default",
    });
    expect(data.recentActivities.every((activity) => activity.visibility === "private")).toBe(
      true,
    );
  });
});

describe('dashboard reliability boundaries',()=>{
  it('counts the local Monday week and current plan only, with explicit custom units',async()=>{
    const client=new FakeSupabase({user_profiles:[{id:'user-1',timezone:'America/Phoenix',unit_system:'metric'}],
      user_settings:[{user_id:'user-1',unit_system:'imperial',distance_unit:'km',weight_unit:'lbs'}],
      training_programs:[{id:42,user_id:'user-1',is_active:true},{id:99,user_id:'user-1',is_active:false}],
      planned_workouts:[{id:1,user_id:'user-1',program_id:42,is_current:true,scheduled_date:'2026-10-05',is_completed:true},{id:2,user_id:'user-1',program_id:99,is_current:true,scheduled_date:'2026-10-05',is_completed:false}],
      health_activities:[{id:1,user_id:'user-1',activity_type:'run',name:'Sunday',start_time:'2026-10-05T01:00:00.000Z',distance_m:16093.44},{id:2,user_id:'user-1',activity_type:'run',name:'Monday',start_time:'2026-10-05T07:00:00.000Z',distance_m:1609.344}],
    });
    const data=await loadAppHubDashboardData({user,client,now:new Date('2026-10-06T01:00:00.000Z')});
    expect(data.progressSnapshot.runningMilesWeek).toBeCloseTo(1);
    expect(data.progressSnapshot.weeklyCompliancePercent).toBe(100);
    expect(data.progressSnapshot).toMatchObject({unitSystem:'imperial',distanceUnit:'km',weightUnit:'lbs'});
    expect(data.progressSnapshot.runningDaily?.[0]).toBeCloseTo(1);
    expect(data.recentActivities.map(a=>a.title)).toContain('Sunday');
  });
  it('counts skipped sessions as missed and leaves today’s unfinished sessions out, like Performance',async()=>{
    const client=new FakeSupabase({user_profiles:[{id:'user-1',timezone:'UTC'}],
      training_programs:[{id:42,user_id:'user-1',is_active:true}],
      planned_workouts:[
        {id:1,user_id:'user-1',program_id:42,is_current:true,scheduled_date:'2026-10-05',is_completed:true},
        {id:2,user_id:'user-1',program_id:42,is_current:true,scheduled_date:'2026-10-06',is_completed:false,is_skipped:true},
        {id:3,user_id:'user-1',program_id:42,is_current:true,scheduled_date:'2026-10-07',is_completed:false},
      ],
    });
    const data=await loadAppHubDashboardData({user,client,now:new Date('2026-10-07T12:00:00.000Z')});
    // Monday done, Tuesday skipped (missed), Wednesday still to come today.
    expect(data.progressSnapshot.weeklyCompliancePercent).toBe(50);
    expect(data.suggestedWorkouts).toEqual([]);
    expect(data.progressSnapshot.recentPrs).toEqual([]);
  });
  it('complete planner/activity reads survive a hosted ceiling of37 with1001 rows',async()=>{
    const client=new FakeSupabase({user_profiles:[{id:'user-1',timezone:'UTC'}],training_programs:[{id:42,user_id:'user-1',is_active:true}],
      planned_workouts:Array.from({length:1001},(_,i)=>({id:i+1,user_id:'user-1',program_id:42,is_current:true,scheduled_date:'2026-10-05',name:'Run '+i,workout_type:'run'})),
      // One a minute, so each is its own session and not a second record of another.
      health_activities:Array.from({length:1001},(_,i)=>({id:i+1,user_id:'user-1',activity_type:'run',start_time:new Date(Date.parse('2026-10-05T00:00:00.000Z')+i*60_000).toISOString(),distance_m:1609.344})),
    });
    const data=await loadAppHubDashboardData({user,client,now:new Date('2026-10-05T18:00:00.000Z')});
    expect(data.plannerPreview?.today.count).toBe(1001);expect(data.plannerObjectives).toHaveLength(1001);
    expect(data.progressSnapshot.runningMilesWeek).toBeCloseTo(1001);
  });
  it('lists and counts a session once when a FIT upload and the phone both recorded it',async()=>{
    const client=new FakeSupabase({user_profiles:[{id:'user-1',timezone:'UTC'}],
      health_activities:[
        {id:1,user_id:'user-1',activity_type:'run',name:'Watch run',source:'fit_upload',start_time:'2026-10-05T12:00:00.000Z',duration_seconds:1800,distance_m:5000},
        {id:2,user_id:'user-1',activity_type:'running',name:'Phone run',source:'health_connect',start_time:'2026-10-05T12:02:00.000Z',duration_seconds:1790,distance_m:4950},
        {id:3,user_id:'user-1',activity_type:'run',name:'Evening run',source:'health_connect',start_time:'2026-10-05T17:00:00.000Z',duration_seconds:1200,distance_m:3000},
      ],
    });
    const data=await loadAppHubDashboardData({user,client,now:new Date('2026-10-05T18:00:00.000Z')});
    expect(data.recentActivities.map(a=>a.id)).toEqual(['health:3','health:1']);
    expect(data.progressSnapshot.runningMilesWeek).toBeCloseTo(8000/1609.344);
  });
  it('counts a planned session as done when a linked health activity completed it',async()=>{
    const client=new FakeSupabase({user_profiles:[{id:'user-1',timezone:'UTC'}],
      training_programs:[{id:42,user_id:'user-1',is_active:true}],
      planned_workouts:[
        {id:1,user_id:'user-1',program_id:42,is_current:true,scheduled_date:'2026-10-05',is_completed:false,completed_health_activity_id:7},
        {id:2,user_id:'user-1',program_id:42,is_current:true,scheduled_date:'2026-10-05',is_completed:false},
      ],
      health_activities:[{id:7,user_id:'user-1',activity_type:'run',start_time:'2026-10-05T12:00:00.000Z',duration_seconds:1800,distance_m:5000}],
    });
    const data=await loadAppHubDashboardData({user,client,now:new Date('2026-10-06T18:00:00.000Z')});
    expect(data.progressSnapshot.weeklyCompliancePercent).toBe(50);
  });
  it('total source failure returns unavailable values and no fabricated recent activities',async()=>{
    const client=new FakeSupabase({});for(const table of ['workout_sessions','workouts','health_activities'])client.errors[table]=new Error('offline');
    const data=await loadAppHubDashboardData({user,client,now:new Date('2026-10-05T18:00:00.000Z')});
    expect(data.recentActivities).toEqual([]);expect(data.progressSnapshot.runningMilesWeek).toBeNull();expect(data.progressSnapshot.recentPrs).toEqual([]);
    expect(data.sourceStatus).toMatchObject({activities:'error',progress:'error'});
  });
});

describe("app hub dashboard data with Arena hidden (default)", () => {
  it("routes cardio starts to Calendar or Builder and offers no Arena launch", () => {
    expect(createPlannedWorkoutCta({
      plannedWorkoutId: "bike 5/7",
      modality: "bike",
      effectiveDate: "2026-05-13",
    })).toEqual({
      label: "View in Calendar",
      href: "/calendar?date=2026-05-13",
      kind: "primary",
    });
    expect(createPlannedWorkoutCta({ plannedWorkoutId: null, modality: "run" })).toEqual({
      label: "Open Builder",
      href: "/builder",
      kind: "primary",
    });
    expect(createAppHubQuickLaunchActions().map((action) => action.href)).toEqual(["/builder"]);
  });

  it("skips friend presence and Arena start-early actions, and never links to /arena", async () => {
    const client = new FakeSupabase(
      {
        user_profiles: [{ id: "user-1", timezone: "America/Phoenix", unit_system: "imperial" }],
        user_privacy_settings: [
          { user_id: "user-1", activity_visibility: "private", arena_presence_visible: true },
        ],
        training_programs: [
          { id: 10, user_id: "user-1", is_active: true, updated_at: "2026-05-12" },
        ],
        planned_workouts: [
          {
            id: 612,
            user_id: "user-1",
            program_id: 10,
            name: "Track repeats",
            workout_type: "run",
            scheduled_date: "2026-05-14",
            sort_order: 0,
            duration_minutes: 35,
            is_current: true,
            is_completed: false,
            is_skipped: false,
          },
        ],
      },
      {
        list_app_hub_friend_presence: {
          data: [{ friend_user_id: "friend-1", display_name: "Riley Runner", room_code: "RUN42" }],
        },
      },
    );

    const data = await loadAppHubDashboardData({
      user,
      client,
      now: new Date("2026-05-13T16:00:00.000Z"),
    });

    expect(client.rpcCalls).not.toContain("list_app_hub_friend_presence");
    expect(data.friendPresence).toEqual([]);
    expect(data.plannerObjective.title).toBe("Track repeats");
    expect(data.plannerObjective.cta.href).toBe("/calendar?date=2026-05-14");
    expect(data.plannerObjective.startEarlyCta).toBeNull();
    expect(data.quickLaunchActions.map((action) => action.href)).toEqual(["/builder"]);
    expect(data.suggestedWorkouts).toEqual([]);
    expect(JSON.stringify(data)).not.toContain("/arena");
  });
});
