import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

import {
  athleteProfileExportSchema,
  type AthleteProfileExport,
} from "../../lib/athleteProfileExport/schema.ts";
import { buildAthleteProfileExport } from "../../lib/athleteProfileExport/service.ts";

interface FakeRow {
  [key: string]: any;
}

type Filter =
  | { type: "eq"; column: string; value: any }
  | { type: "in"; column: string; value: any[] }
  | { type: "gte"; column: string; value: any };

const AUDITED_TABLE_COLUMNS: Record<string, Set<string>> = {
  user_profiles: new Set(["id", "sex", "unit_system", "height_cm", "manual_goals", "manual_injuries_limitations", "manual_training_schedule_constraints", "manual_equipment_constraints", "manual_coach_notes", "manual_experience_level"]),
  user_settings: new Set(["user_id", "preferred_effort_mode"]),
  weight_logs: new Set(["user_id", "weight_kg", "logged_at"]),
  workouts: new Set(["id", "user_id", "logged_at"]),
  workout_exercises: new Set(["id", "workout_id", "user_id", "exercise_id", "user_exercise_id", "order_index"]),
  exercise_sets: new Set(["workout_exercise_id", "set_number", "reps", "weight_kg", "rpe", "is_completed", "set_type", "logged_at"]),
  exercises: new Set(["id", "canonical_name", "variation", "equipment", "primary_muscle", "movement_pattern"]),
  user_exercises: new Set(["id", "user_id", "canonical_name", "variation", "equipment", "primary_muscle", "movement_pattern"]),
  health_activities: new Set(["user_id", "activity_type", "name", "start_time", "duration_seconds", "distance_m", "calories", "avg_hr", "max_hr", "summary", "manual_overrides"]),
};

AUDITED_TABLE_COLUMNS.user_profiles!.add("timezone");
AUDITED_TABLE_COLUMNS.workouts!.add("workout_date");

class FakeQuery {
  private filters: Filter[] = [];
  private orderBy: { column: string; ascending: boolean } | null = null;
  private rowLimit: number | null = null;
  private rowOffset = 0;
  private rowEnd: number | null = null;
  private expectMaybeSingle = false;
  private selectedColumns: string[] | null = null;

  constructor(private readonly client: FakeSupabase, private readonly table: string) {}

  select(columns?: string) {
    if (columns && columns.trim() !== "*") {
      this.selectedColumns = columns.split(",").map((column) => column.trim()).filter(Boolean);
    }
    return this;
  }

  eq(column: string, value: any) {
    this.filters.push({ type: "eq", column, value });
    return this;
  }

  in(column: string, value: any[]) {
    this.filters.push({ type: "in", column, value });
    return this;
  }

  gte(column: string, value: any) {
    this.filters.push({ type: "gte", column, value });
    return this;
  }

  order(column: string, options?: { ascending?: boolean }) {
    this.orderBy = { column, ascending: options?.ascending !== false };
    return this;
  }

  limit(value: number) {
    this.rowLimit = value;
    return this;
  }

  range(start: number, end: number) { this.rowOffset = start; this.rowEnd = end; return this; }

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
    this.client.queries.push({ table: this.table, filters: [...this.filters] });
    const tableError = this.client.getTableError(this.table);
    if (tableError) {
      return { data: this.expectMaybeSingle ? null : [], error: tableError };
    }

    const auditedColumns = AUDITED_TABLE_COLUMNS[this.table];
    if (auditedColumns && this.selectedColumns) {
      const unknownColumn = this.selectedColumns.find((column) => !auditedColumns.has(column));
      if (unknownColumn) {
        return { data: null, error: new Error(`Column ${this.table}.${unknownColumn} is not in audited schema`) };
      }
    }

    let rows = this.client.getTable(this.table)
      .filter((row) => this.filters.every((filter) => {
        if (filter.type === "eq") {
          return row[filter.column] === filter.value;
        }
        if (filter.type === "in") {
          return filter.value.includes(row[filter.column]);
        }
        return String(row[filter.column] ?? "") >= String(filter.value);
      }))
      .map((row) => ({ ...row }));

    if (this.orderBy) {
      const { column, ascending } = this.orderBy;
      rows = rows.sort((left, right) => (
        ascending
          ? String(left[column] ?? "").localeCompare(String(right[column] ?? ""))
          : String(right[column] ?? "").localeCompare(String(left[column] ?? ""))
      ));
    }

    if (this.rowLimit != null) {
      rows = rows.slice(0, this.rowLimit);
    }

    if (this.rowEnd != null) rows = rows.slice(this.rowOffset, Math.min(this.rowEnd + 1, this.rowOffset + 37));

    if (this.selectedColumns) {
      rows = rows.map((row) => Object.fromEntries(this.selectedColumns!.map((column) => [column, row[column]])));
    }

    if (this.expectMaybeSingle) {
      return { data: rows[0] ?? null, error: null };
    }

    return { data: rows, error: null };
  }
}

class FakeSupabase {
  readonly queries: Array<{ table: string; filters: Filter[] }> = [];
  private readonly tables: Record<string, FakeRow[]>;
  private readonly tableErrors: Partial<Record<string, Error>>;

  constructor(seed: Partial<Record<string, FakeRow[]>> = {}, options: { tableErrors?: Partial<Record<string, Error>> } = {}) {
    this.tables = {
      user_profiles: seed.user_profiles ?? [],
      user_settings: seed.user_settings ?? [],
      weight_logs: seed.weight_logs ?? [],
      workouts: (seed.workouts ?? []).map((row) => ({ ...row, workout_date: row.workout_date ?? row.logged_at?.slice(0, 10) })),
      workout_exercises: seed.workout_exercises ?? [],
      exercise_sets: seed.exercise_sets ?? [],
      exercises: seed.exercises ?? [],
      user_exercises: seed.user_exercises ?? [],
      health_activities: seed.health_activities ?? [],
      planned_workouts: seed.planned_workouts ?? [],
      planned_workout_exercises: seed.planned_workout_exercises ?? [],
      planned_workout_sets: seed.planned_workout_sets ?? [],
    };
    this.tableErrors = options.tableErrors ?? {};
  }

  from(table: string) {
    return new FakeQuery(this, table);
  }

  getTableError(table: string) {
    return this.tableErrors[table] ?? null;
  }

  getTable(table: string) {
    this.tables[table] ??= [];
    return this.tables[table];
  }
}

const NOW = new Date("2026-04-25T12:00:00.000Z");

test("export reads beyond the hosted row cap and uses workout civil dates rather than upload timestamps", async () => {
  const exercise = baseOfficialExercises()[0]!;
  const client = new FakeSupabase({
    user_profiles: [{ id: "user-1", timezone: "America/Los_Angeles" }],
    workouts: [
      { id: "recent", user_id: "user-1", workout_date: "2026-04-25", logged_at: "1999-01-01T00:00:00Z" },
      { id: "backdated", user_id: "user-1", workout_date: "1999-01-01", logged_at: "2026-04-25T12:00:00Z" },
    ],
    workout_exercises: [
      { id: "recent-exercise", workout_id: "recent", user_id: "user-1", exercise_id: exercise.id, order_index: 0 },
      { id: "old-exercise", workout_id: "backdated", user_id: "user-1", exercise_id: exercise.id, order_index: 0 },
    ],
    exercise_sets: [
      ...Array.from({ length: 1101 }, (_, index) => ({ id: index, workout_exercise_id: "recent-exercise", set_number: index + 1,
        reps: 5, weight_kg: 60, rpe: 7, is_completed: true, set_type: "normal" })),
      { id: 9999, workout_exercise_id: "old-exercise", set_number: 1, reps: 99, weight_kg: 999, is_completed: true, set_type: "normal" },
    ],
    exercises: [exercise],
  });
  const result = await buildAthleteProfileExport({ client, userId: "user-1", now: NOW });
  assert.equal(result.lifting.exercises[0]?.exposures[0]?.sets.length, 1101);
  assert.equal(result.lifting.exercises[0]?.exposures[0]?.date, "2026-04-25");
  assert.equal(result.lifting.exercises[0]?.exposures.length, 1);
  assertNoForbiddenExportFields(result);
});
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FORBIDDEN_KEYS = new Set([
  "id",
  "email",
  "phone",
  "auth_user_id",
  "provider_id",
  "refresh_token",
  "access_token",
  "session",
  "device_id",
  "external_id",
  "admin_note",
  "admin_notes",
  "moderation_field",
  "moderation_fields",
  "moderation_status",
  "moderator_note",
  "moderator_notes",
  "deleted_at",
]);

function assertNoForbiddenExportFields(value: unknown, path = "$") {
  if (typeof value === "string") {
    assert.equal(UUID_PATTERN.test(value), false, `${path} contains UUID-looking value ${value}`);
    return;
  }

  if (!value || typeof value !== "object") {
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertNoForbiddenExportFields(entry, `${path}[${index}]`));
    return;
  }

  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    assert.equal(FORBIDDEN_KEYS.has(key.toLowerCase()), false, `${path}.${key} is forbidden`);
    assertNoForbiddenExportFields(entry, `${path}.${key}`);
  }
}

function noteCodes(exportBody: AthleteProfileExport) {
  return new Set(exportBody.data_quality.notes.map((note) => note.code));
}

function baseOfficialExercises() {
  return [
    {
      id: "11111111-1111-4111-8111-111111111111",
      canonical_name: "Bench Press",
      variation: "Base",
      equipment: "Barbell",
      primary_muscle: "Chest",
      movement_pattern: "Horizontal Push",
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      canonical_name: "Back Squat",
      variation: "Base",
      equipment: "Barbell",
      primary_muscle: "Quads",
      movement_pattern: "Squat",
    },
    {
      id: "33333333-3333-4333-8333-333333333333",
      canonical_name: "Seated Row",
      variation: "Base",
      equipment: "Cable",
      primary_muscle: "Upper Back",
      movement_pattern: "Horizontal Pull",
    },
    {
      id: "44444444-4444-4444-8444-444444444444",
      canonical_name: "Curl",
      variation: "Base",
      equipment: "Dumbbell",
      primary_muscle: "Biceps",
      movement_pattern: "Isolation",
    },
  ];
}

test("athlete profile export schema accepts sparse users with required null context", async () => {
  const client = new FakeSupabase();

  const exportBody = await buildAthleteProfileExport({ client, userId: "user-1", now: NOW });

  assert.doesNotThrow(() => athleteProfileExportSchema.parse(exportBody));
  assert.equal(exportBody.profile.sex, null);
  assert.equal(exportBody.profile.height_cm, null);
  assert.equal(exportBody.profile.latest_bodyweight_kg, null);
  assert.deepEqual(exportBody.profile.bodyweight_history, []);
  assert.equal(exportBody.profile.bodyweight_history_is_sparse, true);
  assert.equal(exportBody.builder_preferences.preferred_effort_mode, "none");
  assert.deepEqual(exportBody.manual_context, {
    goals: null,
    injuries_limitations: null,
    training_schedule_constraints: null,
    equipment_constraints: null,
    coach_notes: null,
    experience_level: null,
  });
  assert.deepEqual(exportBody.lifting.exercises, []);
  assert.deepEqual(exportBody.cardio.activities, []);

  const codes = noteCodes(exportBody);
  assert.equal(codes.has("no_recent_bodyweight"), true);
  assert.equal(codes.has("no_completed_lifting_sets"), true);
  assert.equal(codes.has("no_cardio"), true);
  assert.equal(codes.has("missing_height"), true);
  assertNoForbiddenExportFields(exportBody);
});

test("export degrades to safe partial data when optional sections fail", async () => {
  const logs: any[][] = [];
  const originalConsoleError = console.error;
  console.error = (...args: any[]) => {
    logs.push(args);
  };

  try {
    const missingColumnError = Object.assign(
      new Error("column user_profiles.manual_goals does not exist"),
      { code: "42703", hint: "Perhaps you meant to reference another column." },
    );
    const client = new FakeSupabase(
      {
        weight_logs: [
          { id: 1, user_id: "user-1", weight_kg: 82.5, logged_at: "2026-04-20T09:00:00.000Z" },
        ],
      },
      {
        tableErrors: {
          user_profiles: missingColumnError,
          user_settings: Object.assign(
            new Error("column user_settings.preferred_effort_mode does not exist"),
            { code: "42703" },
          ),
          health_activities: Object.assign(
            new Error("relation public.health_activities does not exist"),
            { code: "42P01" },
          ),
        },
      },
    );

    const exportBody = await buildAthleteProfileExport({ client, userId: "user-1", now: NOW });

    assert.doesNotThrow(() => athleteProfileExportSchema.parse(exportBody));
    assert.equal(exportBody.profile.height_cm, null);
    assert.deepEqual(exportBody.manual_context, {
      goals: null,
      injuries_limitations: null,
      training_schedule_constraints: null,
      equipment_constraints: null,
      coach_notes: null,
      experience_level: null,
    });
    assert.equal(exportBody.builder_preferences.preferred_effort_mode, "none");
    assert.equal(exportBody.profile.latest_bodyweight_kg, 82.5);
    assert.deepEqual(exportBody.profile.bodyweight_history, [{ date: "2026-04-20", weight_kg: 82.5 }]);
    assert.deepEqual(exportBody.cardio.activities, []);

    const codes = noteCodes(exportBody);
    assert.equal(codes.has("profile_context_unavailable"), true);
    assert.equal(codes.has("builder_preferences_unavailable"), true);
    assert.equal(codes.has("cardio_export_unavailable"), true);
    assert.equal(codes.has("missing_height"), false);
    assert.equal(codes.has("no_cardio"), false);
    assert.equal(logs.filter((entry) => entry[0] === "[saker-diagnostic]" && entry[1]?.operation === "athlete.export_section").length, 3);
    assert.ok(!JSON.stringify(logs).includes("user_profiles.manual_goals"));
    assertNoForbiddenExportFields(exportBody);
  } finally {
    console.error = originalConsoleError;
  }
});

test("service-level export isolates mixed-owner data and emits no forbidden fields or UUID-looking values", async () => {
  const client = new FakeSupabase({
    user_profiles: [
      {
        id: "user-1",
        sex: "prefer_not_to_say",
        unit_system: "imperial",
        height_cm: 183,
        manual_goals: "Run faster while keeping strength.",
        manual_injuries_limitations: "Sensitive Achilles.",
        manual_training_schedule_constraints: "Weekday mornings only.",
        manual_equipment_constraints: "Hotel gyms on travel weeks.",
        manual_coach_notes: "Keep easy days easy.",
        manual_experience_level: "intermediate",
        email: "private@example.com",
      },
      { id: "user-2", sex: "female", unit_system: "metric" },
    ],
    user_settings: [
      { user_id: "user-1", preferred_effort_mode: "rpe" },
      { user_id: "user-2", preferred_effort_mode: "rir" },
    ],
    weight_logs: [
      { id: 1, user_id: "user-1", weight_kg: 82.5, logged_at: "2026-04-20T09:00:00.000Z" },
      { id: 2, user_id: "user-2", weight_kg: 55.1, logged_at: "2026-04-21T09:00:00.000Z" },
    ],
    workouts: [
      { id: 10, user_id: "user-1", logged_at: "2026-04-18T10:00:00.000Z" },
      { id: 20, user_id: "user-2", logged_at: "2026-04-18T10:00:00.000Z" },
    ],
    workout_exercises: [
      { id: 100, workout_id: 10, user_id: "user-1", exercise_id: "11111111-1111-4111-8111-111111111111", exercise_name: "Bench Press" },
      { id: 200, workout_id: 20, user_id: "user-2", exercise_id: "22222222-2222-4222-8222-222222222222", exercise_name: "Back Squat" },
    ],
    exercise_sets: [
      { id: 1000, workout_exercise_id: 100, set_number: 1, reps: 5, weight_kg: 100, rpe: 8, is_completed: true, set_type: null },
      { id: 2000, workout_exercise_id: 200, set_number: 1, reps: 10, weight_kg: 200, rpe: 10, is_completed: true, set_type: null },
    ],
    exercises: baseOfficialExercises(),
    health_activities: [
      { id: 1, user_id: "user-1", activity_type: "running", name: "Easy Run", start_time: "2026-04-19T08:00:00.000Z", duration_seconds: 1800, distance_m: 5000, calories: 350, avg_hr: 145, max_hr: 168 },
      { id: 2, user_id: "user-2", activity_type: "run", name: "Other Run", start_time: "2026-04-19T08:00:00.000Z", duration_seconds: 3600, distance_m: 10000, calories: 800, avg_hr: 170, max_hr: 190 },
    ],
  });

  const exportBody = await buildAthleteProfileExport({ client, userId: "user-1", now: NOW });

  assert.equal(exportBody.profile.sex, "unknown");
  assert.equal(exportBody.profile.unit_system, "imperial");
  assert.equal(exportBody.profile.height_cm, 183);
  assert.equal(exportBody.profile.latest_bodyweight_kg, 82.5);
  assert.deepEqual(exportBody.profile.bodyweight_history, [{ date: "2026-04-20", weight_kg: 82.5 }]);
  assert.equal(exportBody.builder_preferences.preferred_effort_mode, "rpe");
  assert.deepEqual(exportBody.manual_context, {
    goals: "Run faster while keeping strength.",
    injuries_limitations: "Sensitive Achilles.",
    training_schedule_constraints: "Weekday mornings only.",
    equipment_constraints: "Hotel gyms on travel weeks.",
    coach_notes: "Keep easy days easy.",
    experience_level: "intermediate",
  });
  assert.equal(exportBody.lifting.exercises.length, 1);
  assert.equal(exportBody.lifting.exercises[0]?.name, "Bench Press");
  assert.equal(exportBody.lifting.exercises[0]?.primary_muscle, "Chest");
  assert.equal(exportBody.lifting.exercises[0]?.exposures[0]?.sets[0]?.external_load_kg, 100);
  assert.equal(exportBody.cardio.activities.length, 1);
  assert.equal(exportBody.cardio.activities[0]?.modality, "run");
  assert.equal(exportBody.cardio.activities[0]?.distance_m, 5000);

  assertNoForbiddenExportFields(exportBody);

  const privateQueries = client.queries.filter((query) =>
    ["user_profiles", "user_settings", "weight_logs", "workouts", "workout_exercises", "user_exercises", "health_activities"].includes(query.table),
  );
  assert.ok(privateQueries.length > 0);
  assert.ok(privateQueries.every((query) =>
    query.filters.some((filter) =>
      filter.type === "eq" &&
      (
        (query.table === "user_profiles" && filter.column === "id" && filter.value === "user-1") ||
        (query.table !== "user_profiles" && filter.column === "user_id" && filter.value === "user-1")
      ),
    ),
  ));
});

test("bodyweight history uses the 60-day window, caps newest 20 rows, and exports chronologically", async () => {
  const weightRows = Array.from({ length: 25 }, (_, index) => {
    const day = String(index + 1).padStart(2, "0");
    return {
      id: index + 1,
      user_id: "user-1",
      weight_kg: 80 + index,
      logged_at: `2026-04-${day}T07:00:00.000Z`,
    };
  });

  const client = new FakeSupabase({
    weight_logs: [
      { id: 99, user_id: "user-1", weight_kg: 70, logged_at: "2026-01-01T07:00:00.000Z" },
      ...weightRows,
    ],
  });

  const exportBody = await buildAthleteProfileExport({ client, userId: "user-1", now: NOW });

  assert.equal(exportBody.profile.latest_bodyweight_kg, 104);
  assert.equal(exportBody.profile.bodyweight_history.length, 20);
  assert.equal(exportBody.profile.bodyweight_history[0]?.date, "2026-04-06");
  assert.equal(exportBody.profile.bodyweight_history[19]?.date, "2026-04-25");
  assert.deepEqual(
    exportBody.profile.bodyweight_history.map((row) => row.date),
    [...exportBody.profile.bodyweight_history.map((row) => row.date)].sort(),
  );
});

test("lifting export filters invalid sets, excludes planned-only rows, caps exposures, and includes safe metadata", async () => {
  const workouts = Array.from({ length: 9 }, (_, index) => ({
    id: 100 + index,
    user_id: "user-1",
    logged_at: `2026-04-${String(1 + index).padStart(2, "0")}T10:00:00.000Z`,
  }));
  const workoutExercises = workouts.map((workout, index) => ({
    id: 200 + index,
    workout_id: workout.id,
    user_id: "user-1",
    exercise_id: "11111111-1111-4111-8111-111111111111",
    exercise_name: "Bench Press",
  }));
  const exerciseSets = workoutExercises.flatMap((exercise, index) => [
    { id: 1000 + index * 10, workout_exercise_id: exercise.id, set_number: 1, reps: 5, weight_kg: 60 + index, rpe: 6, is_completed: true, set_type: "W" },
    { id: 1001 + index * 10, workout_exercise_id: exercise.id, set_number: 2, reps: 5, weight_kg: 100 + index, rpe: 8, is_completed: true, set_type: null },
    { id: 1002 + index * 10, workout_exercise_id: exercise.id, set_number: 3, reps: 5, weight_kg: 120 + index, rpe: 9, is_completed: false, set_type: null },
    { id: 1003 + index * 10, workout_exercise_id: exercise.id, set_number: 4, reps: 0, weight_kg: 130 + index, rpe: 9, is_completed: true, set_type: null },
  ]);

  const client = new FakeSupabase({
    workouts,
    workout_exercises: workoutExercises,
    exercise_sets: exerciseSets,
    exercises: baseOfficialExercises(),
    planned_workouts: [{ id: 1, user_id: "user-1", name: "Planned only" }],
    planned_workout_exercises: [{ id: 2, planned_workout_id: 1, user_id: "user-1", exercise_name: "Planned Bench" }],
    planned_workout_sets: [{ id: 3, planned_workout_exercise_id: 2, target_reps: 20, target_weight_kg: 999 }],
  });

  const exportBody = await buildAthleteProfileExport({ client, userId: "user-1", now: NOW });
  const bench = exportBody.lifting.exercises[0];

  assert.equal(bench?.exercise_ref, "exercise_001");
  assert.equal(bench?.name, "Bench Press");
  assert.equal(bench?.movement_pattern, "Horizontal Push");
  assert.equal(bench?.primary_muscle, "Chest");
  assert.equal(bench?.equipment, "Barbell");
  assert.equal(bench?.exposures.length, 8);
  assert.equal(bench?.exposures[0]?.date, "2026-04-02");
  assert.equal(bench?.exposures[7]?.date, "2026-04-09");
  assert.deepEqual(bench?.exposures[0]?.sets, [
    { set_number: 2, reps: 5, external_load_kg: 101, rpe: 8 },
  ]);
  assert.equal(JSON.stringify(exportBody).includes("Planned"), false);
});

test("progression signals cover insufficient_data, up, flat, and inconsistent", async () => {
  const exerciseIds = [
    "11111111-1111-4111-8111-111111111111",
    "22222222-2222-4222-8222-222222222222",
    "33333333-3333-4333-8333-333333333333",
    "44444444-4444-4444-8444-444444444444",
  ];
  const workouts: FakeRow[] = [];
  const workoutExercises: FakeRow[] = [];
  const exerciseSets: FakeRow[] = [];
  let workoutId = 1;
  let workoutExerciseId = 100;
  let setId = 1000;

  function addExposure(exerciseId: string, date: string, reps: number, weightKg: number) {
    const workout = { id: workoutId++, user_id: "user-1", logged_at: `${date}T10:00:00.000Z` };
    const workoutExercise = {
      id: workoutExerciseId++,
      workout_id: workout.id,
      user_id: "user-1",
      exercise_id: exerciseId,
      exercise_name: "Exercise",
    };
    workouts.push(workout);
    workoutExercises.push(workoutExercise);
    exerciseSets.push({
      id: setId++,
      workout_exercise_id: workoutExercise.id,
      set_number: 1,
      reps,
      weight_kg: weightKg,
      rpe: null,
      is_completed: true,
      set_type: null,
    });
  }

  addExposure(exerciseIds[0], "2026-04-01", 5, 100);
  addExposure(exerciseIds[0], "2026-04-08", 5, 100);

  addExposure(exerciseIds[1], "2026-04-01", 5, 100);
  addExposure(exerciseIds[1], "2026-04-08", 5, 100);
  addExposure(exerciseIds[1], "2026-04-15", 5, 110);
  addExposure(exerciseIds[1], "2026-04-22", 5, 110);

  addExposure(exerciseIds[2], "2026-04-01", 10, 60);
  addExposure(exerciseIds[2], "2026-04-08", 10, 60);
  addExposure(exerciseIds[2], "2026-04-15", 10, 61);
  addExposure(exerciseIds[2], "2026-04-22", 10, 61);

  addExposure(exerciseIds[3], "2026-04-01", 12, 20);
  addExposure(exerciseIds[3], "2026-04-08", 8, 30);
  addExposure(exerciseIds[3], "2026-04-15", 5, 10);
  addExposure(exerciseIds[3], "2026-04-22", 5, 40);

  const client = new FakeSupabase({
    workouts,
    workout_exercises: workoutExercises,
    exercise_sets: exerciseSets,
    exercises: baseOfficialExercises(),
  });

  const exportBody = await buildAthleteProfileExport({ client, userId: "user-1", now: NOW });
  const signals = new Map(exportBody.lifting.exercises.map((exercise) => [exercise.name, exercise.progression_signal]));

  assert.equal(signals.get("Bench Press"), "insufficient_data");
  assert.equal(signals.get("Back Squat"), "up");
  assert.equal(signals.get("Seated Row"), "flat");
  assert.equal(signals.get("Curl"), "inconsistent");
});

test("cardio export includes summaries only and converts unavailable zero metrics to null", async () => {
  const client = new FakeSupabase({
    health_activities: [
      { id: 1, user_id: "user-1", activity_type: "run", name: "Run", start_time: "2026-04-10T08:00:00.000Z", duration_seconds: 0, distance_m: 0, calories: 0, avg_hr: 0, max_hr: 0, external_id: "private" },
      {
        id: 2,
        user_id: "user-1",
        activity_type: "cycling",
        name: "Bike",
        start_time: "2026-04-11T08:00:00.000Z",
        duration_seconds: 0,
        distance_m: 0,
        calories: 0,
        avg_hr: 0,
        max_hr: 0,
        summary: {
          durationSeconds: 3600,
          distanceMeters: 25000,
          caloriesKcal: 600,
          heartRate: { averageBpm: 140, maxBpm: 170 },
        },
      },
      { id: 3, user_id: "user-1", activity_type: "yoga", name: "Yoga", start_time: "2026-04-12T08:00:00.000Z", duration_seconds: 1200, distance_m: 0, calories: 50, avg_hr: 90, max_hr: 110 },
      { id: 4, user_id: "user-2", activity_type: "run", name: "Other Run", start_time: "2026-04-13T08:00:00.000Z", duration_seconds: 1200, distance_m: 3000, calories: 200, avg_hr: 150, max_hr: 180 },
    ],
  });

  const exportBody = await buildAthleteProfileExport({ client, userId: "user-1", now: NOW });

  assert.deepEqual(exportBody.cardio.activities, [
    {
      started_at: "2026-04-10T08:00:00.000Z",
      modality: "run",
      duration_seconds: null,
      distance_m: null,
      calories_kcal: null,
      avg_hr_bpm: null,
      max_hr_bpm: null,
    },
    {
      started_at: "2026-04-11T08:00:00.000Z",
      modality: "bike",
      duration_seconds: 3600,
      distance_m: 25000,
      calories_kcal: 600,
      avg_hr_bpm: 140,
      max_hr_bpm: 170,
    },
  ]);
  assert.equal(JSON.stringify(exportBody).includes("external_id"), false);
  assert.equal(JSON.stringify(exportBody).includes("Yoga"), false);
});

test("export service and route do not import the service-role Supabase admin client", () => {
  const paths = [
    "lib/athleteProfileExport/service.ts",
    "app/api/athlete-profile/export/route.ts",
  ].filter((path) => existsSync(path));

  assert.ok(paths.length >= 1);
  for (const path of paths) {
    const source = readFileSync(path, "utf8");
    assert.equal(source.includes("createSupabaseAdminClient"), false, `${path} imports admin client`);
    assert.equal(source.includes("lib/supabase/admin"), false, `${path} imports admin module`);
    assert.equal(source.includes("@/lib/supabase/admin"), false, `${path} imports admin module`);
  }
});

// ---------------------------------------------------------------------------
// Progression (derived, read-only) section
// ---------------------------------------------------------------------------

class FakeSupabaseWithRpc extends FakeSupabase {
  readonly rpcCalls: Array<{ name: string; args: Record<string, unknown> | undefined }> = [];

  constructor(private readonly rpcs: Record<string, (args: Record<string, unknown> | undefined) => { data: unknown; error: unknown }>) {
    super();
  }

  async rpc(name: string, args?: Record<string, unknown>) {
    this.rpcCalls.push({ name, args });
    const handler = this.rpcs[name];
    if (!handler) {
      return { data: null, error: { code: "PGRST202", message: `Could not find the function public.${name}` }, status: 404 };
    }
    return handler(args);
  }
}

const progressionSummary = {
  schema_version: 1, status: "ready", queued: false, rule_version: 1,
  total_xp: 199, xp: 199, level: 2, level_start_xp: 100, next_level_xp: 300,
  xp_into_level: 99, xp_to_next_level: 101, level_progress: 0.495, title: "Eyas", title_key: "eyas",
  tracks: {
    run: { xp: 139, level: 2, level_start_xp: 100, next_level_xp: 300, xp_into_level: 39, xp_to_next_level: 161, level_progress: 0.195 },
    ride: { xp: 0, level: 1, level_start_xp: 0, next_level_xp: 100, xp_into_level: 0, xp_to_next_level: 100, level_progress: 0 },
    strength: { xp: 0, level: 1, level_start_xp: 0, next_level_xp: 100, xp_into_level: 0, xp_to_next_level: 100, level_progress: 0 },
    move: { xp: 10, level: 1, level_start_xp: 0, next_level_xp: 100, xp_into_level: 10, xp_to_next_level: 90, level_progress: 0.1 },
  },
  general_xp: 50,
  updated_at: "2026-04-25T11:00:00+00:00",
};

function xpEvent(id: number, occurredAt: string, extra: Record<string, unknown> = {}) {
  return {
    id, source_kind: "activity", source_ref: `health_activity:${4700 + id}`, track: "run", xp: 50,
    ranked: true, evidence_class: "device", occurred_at: occurredAt, local_day: occurredAt.slice(0, 10),
    rule_version: 1, title: "Run",
    details: { sport: "run", source_type: "health_activity", source_id: String(4700 + id), distance_m: 5000, duration_s: 1500, input_hash: "abc", overlapped_by: "workout:1" },
    ...extra,
  };
}

test("export includes progression as derived read-only data without internal ids", async () => {
  const client = new FakeSupabaseWithRpc({
    get_my_progression: () => ({ data: progressionSummary, error: null }),
    get_my_xp_events: (args) => args?.p_before_id == null
      ? {
          data: {
            schema_version: 1,
            events: [xpEvent(3, "2026-04-24T10:00:00+00:00"), xpEvent(2, "2026-04-20T10:00:00+00:00")],
            next_cursor: { before_occurred_at: "2026-04-20T10:00:00+00:00", before_id: 2 },
          },
          error: null,
        }
      : {
          data: { schema_version: 1, events: [xpEvent(1, "2025-12-01T10:00:00+00:00")], next_cursor: null },
          error: null,
        },
    get_my_badges: () => ({
      data: {
        schema_version: 1, criteria_version: 2,
        badges: [
          { key: "run_5k", name: "5K", tier_index: 0, tiers: [
            { tier_index: 0, title: "5K Finisher", rarity: "common", threshold: 5000, xp: 25, earned: true, earned_at: "2026-04-20T10:00:00+00:00", achieved_on: null },
            { tier_index: 1, title: "Sub-30", rarity: "uncommon", threshold: 1800, xp: 50, earned: false, earned_at: null, achieved_on: null },
          ] },
          { key: "lift", name: "Lift", tier_index: -1, tiers: [
            { tier_index: 0, title: "300", rarity: "rare", threshold: 300, xp: 100, earned: false, earned_at: null, achieved_on: null },
          ] },
        ],
      },
      error: null,
    }),
  });

  const exportBody = await buildAthleteProfileExport({ client, userId: "user-1", now: NOW });

  assert.doesNotThrow(() => athleteProfileExportSchema.parse(exportBody));
  assertNoForbiddenExportFields(exportBody);
  const progression = exportBody.progression;
  assert.ok(progression);
  assert.equal(progression.derived, true);
  assert.equal(progression.read_only, true);
  assert.equal(progression.saker_level?.level, 2);
  assert.equal(progression.saker_level?.title, "Eyas");
  assert.equal(progression.tracks?.run.level, 2);
  // Only rows inside the 84-day training window, newest first, with safe details.
  assert.deepEqual(progression.ledger.map((row) => row.occurred_at), ["2026-04-24T10:00:00+00:00", "2026-04-20T10:00:00+00:00"]);
  assert.equal(progression.ledger_complete, true);
  assert.deepEqual(progression.ledger[0]!.details, { sport: "run", distance_m: 5000, duration_s: 1500 });
  assert.equal(JSON.stringify(progression).includes("4703"), false);
  assert.equal(JSON.stringify(progression).includes("source_ref"), false);
  // Earned tiers only.
  assert.deepEqual(progression.badges.map((badge) => [badge.key, badge.tiers.length]), [["run_5k", 1]]);
  // An older server without xp_pending_evidence exports the XP as granted.
  assert.equal(progression.badges[0]!.tiers[0]!.xp_pending_evidence, false);
  assert.equal(noteCodes(exportBody).has("progression_export_unavailable"), false);
  const ledgerCalls = client.rpcCalls.filter((call) => call.name === "get_my_xp_events");
  assert.equal(ledgerCalls.length, 2);
  assert.equal(ledgerCalls[0]!.args?.p_include_zero, true);
  assert.equal(ledgerCalls[1]!.args?.p_before_id, 2);
});

test("export omits progression without a partial note when the database has no progression RPCs", async () => {
  const missing = new FakeSupabaseWithRpc({});
  const exportBody = await buildAthleteProfileExport({ client: missing, userId: "user-1", now: NOW });
  assert.equal(exportBody.progression, null);
  assert.equal([...noteCodes(exportBody)].some((code) => code.startsWith("progression")), false);

  const noRpc = new FakeSupabase();
  const plain = await buildAthleteProfileExport({ client: noRpc, userId: "user-1", now: NOW });
  assert.equal(plain.progression, null);
});

test("SAKER_PROGRESSION_ENABLED=false keeps progression out of the export without calling its RPCs", async () => {
  const client = new FakeSupabaseWithRpc({
    get_my_progression: () => ({ data: progressionSummary, error: null }),
  });
  const previous = process.env.SAKER_PROGRESSION_ENABLED;
  process.env.SAKER_PROGRESSION_ENABLED = "false";
  try {
    const exportBody = await buildAthleteProfileExport({ client, userId: "user-1", now: NOW });
    assert.equal(exportBody.progression, null);
    assert.equal([...noteCodes(exportBody)].some((code) => code.startsWith("progression")), false);
    assert.equal(client.rpcCalls.some((call) => ["get_my_progression", "get_my_xp_events", "get_my_badges", "get_progression_rules"].includes(call.name)), false);
  } finally {
    if (previous === undefined) delete process.env.SAKER_PROGRESSION_ENABLED;
    else process.env.SAKER_PROGRESSION_ENABLED = previous;
  }
});

test("export marks progression unavailable on other errors and keeps the rest", async () => {
  const failing = new FakeSupabaseWithRpc({
    get_my_progression: () => ({ data: null, error: { code: "XX000", message: "boom" } }),
  });
  const originalError = console.error;
  console.error = () => {};
  try {
    const exportBody = await buildAthleteProfileExport({ client: failing, userId: "user-1", now: NOW });
    assert.equal(exportBody.progression, null);
    assert.equal(noteCodes(exportBody).has("progression_export_unavailable"), true);
    assert.doesNotThrow(() => athleteProfileExportSchema.parse(exportBody));
  } finally {
    console.error = originalError;
  }
});
