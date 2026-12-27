import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  loadSakerCalendarData,
  resolveCalendarWindow,
} from "@/lib/app-calendar/calendar-data";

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
  private expectMaybeSingle = false;
  private columns = "*";
  private pageStart=0;private pageEnd=Infinity;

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
    if(this.client.errors[this.table])return {data:null,error:this.client.errors[this.table]};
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
  readonly errors:Record<string,Error>={};
  private readonly tables: Record<string, FakeRow[]>;

  constructor(seed: Partial<Record<string, FakeRow[]>>) {
    this.tables = {
      user_profiles: seed.user_profiles ?? [],
      user_settings: seed.user_settings ?? [],
      training_programs: seed.training_programs ?? [],
      planned_workouts: seed.planned_workouts ?? [],
      planned_recovery_sessions: seed.planned_recovery_sessions ?? [],
      plan_sessions: seed.plan_sessions ?? [],
      planned_workout_steps: seed.planned_workout_steps ?? [],
      workout_sessions: seed.workout_sessions ?? [],
      workouts: seed.workouts ?? [],
      health_activities: seed.health_activities ?? [],
      workout_exercises: seed.workout_exercises ?? [],
      exercise_sets: seed.exercise_sets ?? [],
      weight_logs: seed.weight_logs ?? [],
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

describe("saker calendar data", () => {
  beforeEach(() => {
    // These cases cover Arena entry points, which are hidden by default.
    vi.stubEnv("NEXT_PUBLIC_SAKER_ARENA_ENABLED", "true");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("generates week, month, year, and plan date ranges", () => {
    expect(resolveCalendarWindow({ view: "week", anchorDate: "2026-05-20" })).toEqual({
      startDate: "2026-05-18",
      endDate: "2026-05-24",
    });
    expect(resolveCalendarWindow({ view: "month", anchorDate: "2026-05-20" })).toEqual({
      startDate: "2026-04-27",
      endDate: "2026-05-31",
    });
    expect(resolveCalendarWindow({ view: "year", anchorDate: "2026-05-20" })).toEqual({
      startDate: "2026-01-01",
      endDate: "2026-12-31",
    });
    expect(resolveCalendarWindow({
      view: "plan",
      anchorDate: "2026-05-20",
      planStartDate: "2026-05-18",
      planEndDate: "2026-06-07",
    })).toEqual({
      startDate: "2026-05-18",
      endDate: "2026-06-07",
    });
  });

  it("maps active plan dates, planned work, activities, and weight logs", async () => {
    const client = new FakeSupabase({
      user_profiles: [
        { id: "user-1", timezone: "America/Phoenix", unit_system: "imperial" },
      ],
      user_settings: [
        { user_id: "user-1", weight_unit: "lbs", unit_system: "imperial" },
      ],
      training_programs: [
        {
          id: 10,
          user_id: "user-1",
          name: "Summer build",
          description: "Build toward race day.",
          is_active: true,
          start_date: "2026-05-18",
          phase_schedule: [
            { phase: "Base", weeks: 2 },
            { phase: "Build", weeks: 1 },
          ],
          updated_at: "2026-05-19T12:00:00.000Z",
        },
      ],
      planned_workouts: [
        {
          id: 500,
          user_id: "user-1",
          program_id: 10,
          is_current: true,
          name: "VO2 bike intervals",
          workout_type: "cycling",
          scheduled_date: "2026-05-20",
          sort_order: 0,
          duration_minutes: 50,
          target_hr_zone: 4,
          is_completed: false,
          is_skipped: false,
        },
      ],
      planned_workout_steps: [
        {
          planned_workout_id: 500,
          user_id: "user-1",
          step_order: 1,
          step_type: "active",
          duration_type: "time",
          duration_value: 300,
        },
        {
          planned_workout_id: 500,
          user_id: "user-1",
          step_order: 2,
          step_type: "active",
          duration_type: "time",
          duration_value: 300,
        },
      ],
      planned_recovery_sessions: [
        {
          id: 700,
          user_id: "user-1",
          program_id: 10,
          scheduled_date: "2026-05-21",
          sort_order: 0,
          recovery_type: "Mobility",
          duration_minutes: 20,
          is_completed: false,
        },
      ],
      plan_sessions: [
        { plan_id: 10, relative_day: 1, week_index: 1, phase: "Base" },
        { plan_id: 10, relative_day: 21, week_index: 3, phase: "Build" },
      ],
      health_activities: [
        {
          id: 900,
          user_id: "user-1",
          activity_type: "run",
          name: "Easy run actual",
          start_time: "2026-05-20T14:00:00.000Z",
          duration_seconds: 1800,
          distance_m: 5000,
        },
      ],
      weight_logs: [
        {
          id: 300,
          user_id: "user-1",
          weight_kg: 83.9146,
          logged_at: "2026-05-21T06:30:00.000Z",
          log_source: "manual",
        },
      ],
    });

    const data = await loadSakerCalendarData({
      user,
      client,
      view: "week",
      anchorDate: "2026-05-20",
      selectedDate: "2026-05-20",
      now: new Date("2026-05-20T18:00:00.000Z"),
    });

    expect(data.visibleRange).toEqual({ startDate: "2026-05-18", endDate: "2026-05-24" });
    expect(data.activePlan).toMatchObject({
      title: "Summer build",
      startDate: "2026-05-18",
      endDate: "2026-06-07",
      totalWeeks: 3,
      currentWeek: 1,
    });
    expect(data.plannedItems[0]).toMatchObject({
      title: "VO2 bike intervals",
      date: "2026-05-20",
      summaryLabel: "2 x 5 min intervals",
      ctaHref: "/arena?workoutId=500&date=2026-05-20",
    });
    expect(data.recoveryItems[0]).toMatchObject({
      title: "Mobility",
      date: "2026-05-21",
    });
    expect(data.activityItems[0]).toMatchObject({
      title: "Easy run actual",
      date: "2026-05-20",
      modality: "run",
    });
    expect(data.weightLogs[0]).toMatchObject({
      date: "2026-05-20",
      displayLabel: "185 lbs",
    });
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
    const data = await loadSakerCalendarData({ user, client, view: "week", anchorDate: "2026-05-20", selectedDate: "2026-05-20", now: new Date("2026-05-20T18:00:00.000Z") });
    expect(data.plannedItems[0]?.summaryLabel).toBe("8 x 1 min intervals");
  });

  it("keeps the manual weight when Health Connect mirrors the same displayed weight on the same day", async () => {
    const client = new FakeSupabase({
      user_profiles: [
        { id: "user-1", timezone: "America/Phoenix", unit_system: "imperial" },
      ],
      user_settings: [
        { user_id: "user-1", weight_unit: "lbs", unit_system: "imperial" },
      ],
      weight_logs: [
        {
          id: 300,
          user_id: "user-1",
          weight_kg: 83.9146,
          logged_at: "2026-05-20T19:00:00.000Z",
          log_source: "manual",
        },
        {
          id: 301,
          user_id: "user-1",
          weight_kg: 83.9146,
          logged_at: "2026-05-21T01:00:00.000Z",
          log_source: "health_connect",
        },
      ],
    });

    const data = await loadSakerCalendarData({
      user,
      client,
      view: "week",
      anchorDate: "2026-05-20",
      now: new Date("2026-05-20T18:00:00.000Z"),
    });

    expect(data.weightLogs).toHaveLength(1);
    expect(data.weightLogs[0]).toMatchObject({
      id: "weight:300",
      date: "2026-05-20",
      displayLabel: "185 lbs",
      source: "manual",
    });
  });

  it("keeps same-day manual and Health Connect weights when the displayed weights differ", async () => {
    const client = new FakeSupabase({
      user_profiles: [
        { id: "user-1", timezone: "America/Phoenix", unit_system: "imperial" },
      ],
      user_settings: [
        { user_id: "user-1", weight_unit: "lbs", unit_system: "imperial" },
      ],
      weight_logs: [
        {
          id: 300,
          user_id: "user-1",
          weight_kg: 83.9146,
          logged_at: "2026-05-20T19:00:00.000Z",
          log_source: "manual",
        },
        {
          id: 301,
          user_id: "user-1",
          weight_kg: 84.3682,
          logged_at: "2026-05-21T01:00:00.000Z",
          log_source: "health_connect",
        },
      ],
    });

    const data = await loadSakerCalendarData({
      user,
      client,
      view: "week",
      anchorDate: "2026-05-20",
      now: new Date("2026-05-20T18:00:00.000Z"),
    });

    expect(data.weightLogs).toHaveLength(2);
    expect(data.weightLogs.map((log) => log.displayLabel)).toEqual(["185 lbs", "186 lbs"]);
  });

  it("renders Health Connect-only weights normally", async () => {
    const client = new FakeSupabase({
      user_profiles: [
        { id: "user-1", timezone: "America/Phoenix", unit_system: "imperial" },
      ],
      user_settings: [
        { user_id: "user-1", weight_unit: "lbs", unit_system: "imperial" },
      ],
      weight_logs: [
        {
          id: 301,
          user_id: "user-1",
          weight_kg: 83.9146,
          logged_at: "2026-05-21T01:00:00.000Z",
          log_source: "health_connect",
        },
      ],
    });

    const data = await loadSakerCalendarData({
      user,
      client,
      view: "week",
      anchorDate: "2026-05-20",
      now: new Date("2026-05-20T18:00:00.000Z"),
    });

    expect(data.weightLogs).toHaveLength(1);
    expect(data.weightLogs[0]).toMatchObject({
      id: "weight:301",
      date: "2026-05-20",
      displayLabel: "185 lbs",
      source: "health_connect",
    });
  });

  it("falls back to scheduled dates for active plan bounds when start date is missing", async () => {
    const client = new FakeSupabase({
      user_profiles: [
        { id: "user-1", timezone: "America/Phoenix", unit_system: "imperial" },
      ],
      training_programs: [
        { id: 11, user_id: "user-1", name: "Fallback plan", is_active: true },
      ],
      planned_workouts: [
        {
          id: 501,
          user_id: "user-1",
          program_id: 11,
          is_current: true,
          name: "Strength",
          workout_type: "strength",
          scheduled_date: "2026-06-01",
        },
      ],
    });

    const data = await loadSakerCalendarData({
      user,
      client,
      view: "plan",
      anchorDate: "2026-06-01",
      now: new Date("2026-05-20T18:00:00.000Z"),
    });

    expect(data.activePlan).toMatchObject({
      title: "Fallback plan",
      startDate: "2026-06-01",
      endDate: "2026-06-01",
    });
    expect(data.visibleRange).toEqual({ startDate: "2026-06-01", endDate: "2026-06-01" });
  });
});

it('calendar distinguishes returned database errors from an empty account',async()=>{
  const client=new FakeSupabase({});client.errors.training_programs=new Error('offline');
  const data=await loadSakerCalendarData({user,client,now:new Date('2026-10-05T18:00:00.000Z')});
  expect(data.sourceStatus.activePlan).toBe('error');
});
it('calendar keeps successful planned rows while reporting a failed recovery source',async()=>{
  const client=new FakeSupabase({training_programs:[{id:42,user_id:'user-1',is_active:true,start_date:'2026-10-05'}],planned_workouts:[{id:1,user_id:'user-1',program_id:42,is_current:true,name:'Run',workout_type:'run',scheduled_date:'2026-10-05'}]});
  client.errors.planned_recovery_sessions=new Error('offline');
  const data=await loadSakerCalendarData({user,client,anchorDate:'2026-10-05',now:new Date('2026-10-05T18:00:00.000Z')});
  expect(data.plannedItems).toHaveLength(1);expect(data.sourceStatus.plannedItems).toBe('error');
});

describe("saker calendar data with Arena hidden (default)", () => {
  it("sends planned cardio to Builder instead of Arena", async () => {
    const client = new FakeSupabase({
      user_profiles: [{ id: "user-1", timezone: "America/Phoenix", unit_system: "imperial" }],
      training_programs: [
        {
          id: 10,
          user_id: "user-1",
          name: "Summer build",
          is_active: true,
          start_date: "2026-05-18",
          updated_at: "2026-05-19T12:00:00.000Z",
        },
      ],
      planned_workouts: [
        {
          id: 500,
          user_id: "user-1",
          program_id: 10,
          is_current: true,
          name: "VO2 bike intervals",
          workout_type: "cycling",
          scheduled_date: "2026-05-20",
          sort_order: 0,
          duration_minutes: 50,
          is_completed: false,
          is_skipped: false,
        },
      ],
    });

    const data = await loadSakerCalendarData({
      user,
      client,
      view: "week",
      anchorDate: "2026-05-20",
      selectedDate: "2026-05-20",
      now: new Date("2026-05-20T18:00:00.000Z"),
    });

    expect(data.plannedItems[0]).toMatchObject({
      title: "VO2 bike intervals",
      ctaHref: "/builder",
      ctaLabel: "Open Builder",
    });
    expect(JSON.stringify(data)).not.toContain("/arena");
  });
});
