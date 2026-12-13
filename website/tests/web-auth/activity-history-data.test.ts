import { describe, expect, it } from "vitest";

import {
  loadActivityHistoryData,
  normalizeActivityHistoryFilters,
} from "@/lib/activities/activity-history-data";

type FakeRow = {
  id?: number | string;
  [key: string]: any;
};

type Filter =
  | { type: "eq" | "gte" | "lte"; column: string; value: any }
  | { type: "in"; column: string; value: any[] };

class FakeQuery {
  private filters: Filter[] = [];
  private orderBy: Array<{ column: string; ascending: boolean }> = [];
  private limitCount: number | null = null;

  constructor(
    private readonly client: FakeSupabase,
    private readonly table: string,
  ) {}

  select() {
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

  then(resolve: (value: any) => any, reject?: (reason: any) => any) {
    try {
      return Promise.resolve(resolve(this.execute()));
    } catch (error) {
      return reject ? Promise.resolve(reject(error)) : Promise.reject(error);
    }
  }

  private execute() {
    const tableError = this.client.errors[this.table];
    if (tableError) {
      return { data: null, error: tableError };
    }

    let rows = this.client.getTable(this.table).filter((row) =>
      this.filters.every((filter) => {
        if (filter.type === "eq") return row[filter.column] === filter.value;
        if (filter.type === "in") return filter.value.includes(row[filter.column]);
        if (filter.type === "gte") return String(row[filter.column] ?? "") >= String(filter.value);
        return String(row[filter.column] ?? "") <= String(filter.value);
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

    return { data: rows.map((row) => ({ ...row })), error: null };
  }
}

class FakeSupabase {
  readonly errors: Record<string, Error> = {};
  private readonly tables: Record<string, FakeRow[]>;

  constructor(seed: Partial<Record<string, FakeRow[]>>) {
    this.tables = {
      user_profiles: seed.user_profiles ?? [],
      user_settings: seed.user_settings ?? [],
      training_programs: seed.training_programs ?? [],
      planned_workouts: seed.planned_workouts ?? [],
      workout_sessions: seed.workout_sessions ?? [],
      workouts: seed.workouts ?? [],
      health_activities: seed.health_activities ?? [],
      workout_exercises: seed.workout_exercises ?? [],
      exercise_sets: seed.exercise_sets ?? [],
      exercises: seed.exercises ?? [],
      user_exercises: seed.user_exercises ?? [],
    };
  }

  from(table: string) {
    return new FakeQuery(this, table);
  }

  getTable(table: string) {
    return this.tables[table] ?? [];
  }
}

const user = {
  id: "user-1",
  email: "athlete@saker.fit",
  user_metadata: {},
} as any;

function makeSeed(overrides: Partial<Record<string, FakeRow[]>> = {}) {
  return {
    user_profiles: [
      { id: "user-1", timezone: "UTC", unit_system: "imperial" },
    ],
    user_settings: [
      { user_id: "user-1", distance_unit: "mi", weight_unit: "lbs", unit_system: "imperial" },
    ],
    training_programs: [
      {
        id: 10,
        user_id: "user-1",
        is_active: true,
        name: "Race build",
        start_date: "2026-05-01",
        updated_at: "2026-05-19T12:00:00.000Z",
      },
    ],
    planned_workouts: [
      {
        id: 42,
        user_id: "user-1",
        program_id: 10,
        is_current: true,
        scheduled_date: "2026-05-19",
        is_completed: false,
        is_skipped: false,
        completed_workout_id: "lift-1",
      },
      {
        id: 43,
        user_id: "user-1",
        program_id: 10,
        is_current: true,
        scheduled_date: "2026-05-18",
        is_completed: false,
        is_skipped: false,
        completed_health_activity_id: "run-1",
      },
      {
        id: 44,
        user_id: "user-1",
        program_id: 10,
        is_current: true,
        scheduled_date: "2026-05-17",
        is_completed: false,
        is_skipped: false,
      },
      {
        id: 45,
        user_id: "user-1",
        program_id: 10,
        is_current: true,
        scheduled_date: "2026-05-20",
        is_completed: false,
        is_skipped: false,
      },
    ],
    workout_sessions: [
      {
        id: 1,
        user_id: "user-1",
        status: "completed",
        started_at: "2026-05-20T14:00:00.000Z",
        completed_at: "2026-05-20T15:00:00.000Z",
        session_type_label: "Cardio: Bike",
        start_snapshot: { display: { name: "Tempo ride" } },
        summary: { duration_minutes: 60, distance_meters: 10000, calories: 320 },
      },
    ],
    workouts: [
      {
        id: "lift-1",
        user_id: "user-1",
        planned_workout_id: 42,
        name: "Push lift",
        logged_at: "2026-05-19T14:00:00.000Z",
        duration_seconds: 3600,
        notes: "Bench moved well.",
      },
    ],
    workout_exercises: [
      {
        id: "workout-exercise-1",
        workout_id: "lift-1",
        user_id: "user-1",
        exercise_id: "bench-press",
        order_index: 0,
      },
    ],
    exercise_sets: [
      {
        workout_exercise_id: "workout-exercise-1",
        set_number: 1,
        reps: 5,
        weight_kg: 100,
        rpe: 8,
        is_completed: true,
        set_type: "working",
      },
    ],
    exercises: [
      {
        id: "bench-press",
        canonical_name: "Bench Press",
        variation: "Base",
        equipment: "Barbell",
      },
    ],
    health_activities: [
      {
        id: "run-1",
        user_id: "user-1",
        activity_type: "run",
        name: "Easy run",
        start_time: "2026-05-18T13:00:00.000Z",
        duration_seconds: 1800,
        distance_m: 5000,
        calories: 350,
        avg_hr: 145,
      },
    ],
    ...overrides,
  };
}

describe("activity history data", () => {
  it("loads merged activity history, metrics, strength details, and plan stats", async () => {
    const client = new FakeSupabase(makeSeed());

    const data = await loadActivityHistoryData({
      client,
      user,
      now: new Date("2026-05-20T18:00:00.000Z"),
    });

    expect(data.activePlan).toMatchObject({
      id: 10,
      title: "Race build",
      source: "active_plan",
    });
    expect(data.activities.map((activity) => activity.id)).toEqual([
      "workout:1",
      "logged-workout:lift-1",
      "health:run-1",
    ]);
    expect(data.activities[1]).toMatchObject({
      modality: "strength",
      linkedToPlan: true,
      strengthVolumeKg: 500,
      completedSetCount: 1,
    });
    expect(data.activities[1].details.exercises[0]?.name).toBe("Bench Press");
    expect(data.metrics).toMatchObject({
      totalActivities: 3,
      activeDays: 3,
      durationMinutes: 150,
      linkedActivities: 2,
      unlinkedActivities: 1,
    });
    expect(data.planStats).toMatchObject({
      plannedCount: 3,
      completedCount: 2,
      missedCount: 1,
      adherencePercent: 67,
      throughDate: "2026-05-19",
      source: "loaded",
    });
    expect(data.selectedActivity?.id).toBe("workout:1");
  });

  it("applies modality, source, plan, search, and selected activity filters", async () => {
    const client = new FakeSupabase(makeSeed());

    const strengthData = await loadActivityHistoryData({
      client,
      user,
      filters: { type: "strength", activity: "logged-workout:lift-1" },
      now: new Date("2026-05-20T18:00:00.000Z"),
    });
    expect(strengthData.activities.map((activity) => activity.id)).toEqual(["logged-workout:lift-1"]);
    expect(strengthData.selectedActivity?.id).toBe("logged-workout:lift-1");

    const healthData = await loadActivityHistoryData({
      client,
      user,
      filters: { source: "health_activity" },
      now: new Date("2026-05-20T18:00:00.000Z"),
    });
    expect(healthData.activities.map((activity) => activity.id)).toEqual(["health:run-1"]);

    const linkedData = await loadActivityHistoryData({
      client,
      user,
      filters: { plan: "linked" },
      now: new Date("2026-05-20T18:00:00.000Z"),
    });
    expect(linkedData.activities.map((activity) => activity.id)).toEqual([
      "logged-workout:lift-1",
      "health:run-1",
    ]);

    const searchData = await loadActivityHistoryData({
      client,
      user,
      filters: { q: "bench" },
      now: new Date("2026-05-20T18:00:00.000Z"),
    });
    expect(searchData.activities.map((activity) => activity.id)).toEqual(["logged-workout:lift-1"]);
  });

  it("filters by local calendar date at the range boundary", async () => {
    const client = new FakeSupabase(makeSeed({
      user_profiles: [
        { id: "user-1", timezone: "America/Los_Angeles", unit_system: "imperial" },
      ],
      training_programs: [],
      planned_workouts: [],
      workout_sessions: [],
      workouts: [],
      health_activities: [
        {
          id: "too-early",
          user_id: "user-1",
          activity_type: "run",
          name: "Too early",
          start_time: "2026-03-12T06:30:00.000Z",
        },
        {
          id: "included",
          user_id: "user-1",
          activity_type: "run",
          name: "Included",
          start_time: "2026-03-12T07:30:00.000Z",
        },
      ],
    }));

    const data = await loadActivityHistoryData({
      client,
      user,
      filters: { range: "30d" },
      now: new Date("2026-04-10T18:00:00.000Z"),
    });

    expect(data.window.startDate).toBe("2026-03-12");
    expect(data.activities.map((activity) => activity.id)).toEqual(["health:included"]);
    expect(data.activities[0].date).toBe("2026-03-12");
  });

  it("returns usable data and source status when one activity source fails", async () => {
    const client = new FakeSupabase(makeSeed({
      workouts: [],
      health_activities: [],
    }));
    client.errors.health_activities = new Error("health unavailable");

    const data = await loadActivityHistoryData({
      client,
      user,
      now: new Date("2026-05-20T18:00:00.000Z"),
    });

    expect(data.activities.map((activity) => activity.id)).toEqual(["workout:1"]);
    expect(data.sourceStatus.healthActivities).toBe("error");
    expect(data.sourceStatus.sakerWorkouts).toBe("loaded");
    expect(data.sourceStatus.loggedWorkouts).toBe("empty");
  });

  it("normalizes invalid filters to safe defaults", () => {
    expect(normalizeActivityHistoryFilters({
      range: "7d",
      type: "rowing",
      source: "bad",
      plan: "missed",
      q: "  tempo   ride  ",
      activity: "../bad",
    })).toEqual({
      range: "90d",
      type: "all",
      source: "all",
      plan: "all",
      q: "tempo ride",
      activity: null,
    });
  });
});
