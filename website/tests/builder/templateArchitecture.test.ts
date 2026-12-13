import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";

const { listCanonicalTemplateLibrary } = await import("../../lib/templates/catalog.ts");
const {
  migrateSavedRoutineToTemplateDraft,
} = await import("../../lib/templates/legacyMigration.ts");
const {
  materializePlanSessionToPlannedWorkout,
  startWorkoutSessionFromPlannedWorkout,
} = await import("../../lib/templates/materialization.ts");
const {
  buildSessionSnapshotFromTemplateVersion,
} = await import("../../lib/templates/snapshots.ts");

const migrationPath = new URL(
  "../../supabase/migrations/202603230001_unified_template_architecture.sql",
  import.meta.url,
);

interface FakeRow {
  id?: number | string;
  [key: string]: any;
}

class FakeQuery {
  private action: "select" | "insert" | "update" | "delete" = "select";
  private filters: Array<{ type: "eq" | "in"; column: string; value: any }> = [];
  private expectSingle = false;
  private expectMaybeSingle = false;
  private payload: any = null;
  private selectedColumns: string | undefined;

  constructor(private readonly client: FakeSupabase, private readonly table: string) {}

  select(columns?: string) {
    this.selectedColumns = columns;
    return this;
  }

  insert(payload: any) {
    this.action = "insert";
    this.payload = payload;
    return this;
  }

  update(payload: any) {
    this.action = "update";
    this.payload = payload;
    return this;
  }

  delete() {
    this.action = "delete";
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

  order() {
    return this;
  }

  limit() {
    return this;
  }

  single() {
    this.expectSingle = true;
    return this;
  }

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
    const sourceRows = this.client.getTable(this.table);
    const matchedSourceRows = sourceRows.filter((row) => (
      this.filters.every((filter) => (
        filter.type === "eq"
          ? row[filter.column] === filter.value
          : filter.value.includes(row[filter.column])
      ))
    ));
    const matchedRows = matchedSourceRows.map((row) => this.client.hydrateRow(this.table, row, this.selectedColumns));

    if (this.action === "select") {
      if (this.expectSingle || this.expectMaybeSingle) {
        return { data: matchedRows[0] ?? null, error: null };
      }
      return { data: matchedRows, error: null };
    }

    if (this.action === "insert") {
      const rows = Array.isArray(this.payload) ? this.payload : [this.payload];
      const insertedRows = rows.map((row) => this.client.insertRow(this.table, row));
      return {
        data: this.expectSingle || this.expectMaybeSingle ? insertedRows[0] ?? null : insertedRows,
        error: null,
      };
    }

    if (this.action === "update") {
      for (const row of matchedSourceRows) {
        Object.assign(row, this.payload);
      }
      const hydrated = matchedSourceRows.map((row) => this.client.hydrateRow(this.table, row, this.selectedColumns));
      return {
        data: this.expectSingle || this.expectMaybeSingle ? hydrated[0] ?? null : hydrated,
        error: null,
      };
    }

    this.client.deleteRows(this.table, matchedSourceRows);
    return { data: matchedRows, error: null };
  }
}

class FakeSupabase {
  private readonly tables: Record<string, FakeRow[]>;
  private readonly numericIds = new Map<string, number>();

  constructor(seed: Partial<Record<string, FakeRow[]>>) {
    this.tables = {
      templates: seed.templates ?? [],
      template_versions: seed.template_versions ?? [],
      user_template_preferences: seed.user_template_preferences ?? [],
      planned_workouts: seed.planned_workouts ?? [],
      workout_sessions: seed.workout_sessions ?? [],
      plan_sessions: seed.plan_sessions ?? [],
    };
  }

  from(table: string) {
    return new FakeQuery(this, table);
  }

  getTable(table: string) {
    this.tables[table] ??= [];
    return this.tables[table];
  }

  hydrateRow(_table: string, row: FakeRow, _selectedColumns?: string) {
    if (!row) {
      return row;
    }
    return { ...row };
  }

  insertRow(table: string, row: FakeRow) {
    const nextRow = { ...row };
    if (nextRow.id == null) {
      const nextId = (this.numericIds.get(table) ?? 0) + 1;
      this.numericIds.set(table, nextId);
      nextRow.id = nextId;
    }
    this.getTable(table).push(nextRow);
    return nextRow;
  }

  deleteRows(table: string, rowsToDelete: FakeRow[]) {
    const rowSet = new Set(rowsToDelete);
    this.tables[table] = this.getTable(table).filter((row) => !rowSet.has(row));
  }
}

function buildProtocolSnapshot(input: {
  templateId: string;
  templateVersionId: string;
  templateOrigin?: "system" | "user";
  name?: string;
  sessionTypeKey?: string;
  sessionTypeLabel?: string;
}) {
  return buildSessionSnapshotFromTemplateVersion({
    templateId: input.templateId,
    templateVersionId: input.templateVersionId,
    templateOrigin: input.templateOrigin ?? "system",
    templateKind: "workout",
    sessionTypeKey: input.sessionTypeKey ?? "run.easy",
    sessionTypeLabel: input.sessionTypeLabel ?? "Cardio: Easy Run",
    contentType: "protocol_v1",
    contentSubtype: "easy_run",
    name: input.name ?? "Easy Run",
    description: "",
    defaultDurationMinutes: 45,
    defaultPhase: "Base",
    tags: ["run"],
    iconKey: "Footprints",
    accentColor: "#22C55E",
    content: {
      steps: [{
        id: "step-0",
        stepOrder: 0,
        stepType: "active",
        durationType: "open",
        durationValue: null,
        distanceUnit: null,
        targetType: "open",
        targetValue: null,
        repeatCount: null,
        repeatGroup: null,
        description: "Easy Run: 45 min :Z2",
        notes: "",
      }],
    },
  });
}

const SYSTEM_TEMPLATE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const SYSTEM_TEMPLATE_VERSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const USER_TEMPLATE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
const USER_TEMPLATE_VERSION_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";

test("canonical migration encodes tables, validation, indexes, and immutability guards", () => {
  const sql = fs.readFileSync(migrationPath, "utf8");

  assert.match(sql, /create table if not exists public\.templates/i);
  assert.match(sql, /create table if not exists public\.template_versions/i);
  assert.match(sql, /create table if not exists public\.plan_sessions/i);
  assert.match(sql, /create table if not exists public\.workout_sessions/i);
  assert.match(sql, /create or replace function public\.template_content_is_valid/i);
  assert.match(sql, /create or replace function public\.session_snapshot_is_valid/i);
  assert.match(sql, /create or replace function public\.prevent_template_version_mutation/i);
  assert.match(sql, /create or replace function public\.validate_template_latest_version/i);
  assert.match(sql, /planned_workouts_current_plan_session_uniq/i);
  assert.match(sql, /workout_sessions_planned_workout_uniq/i);
  assert.match(sql, /plan_sessions_source_template_pair_fk/i);
  assert.match(sql, /planned_workouts_source_template_pair_fk/i);
  assert.match(sql, /workout_sessions_source_template_pair_fk/i);
  assert.match(sql, /alter table public\.planned_workouts enable row level security/i);
  assert.match(sql, /drop policy if exists templates_select_visible on public\.templates/i);
  assert.match(sql, /drop policy if exists template_versions_select_readable on public\.template_versions/i);
  assert.match(sql, /drop policy if exists user_template_preferences_own on public\.user_template_preferences/i);
  assert.match(sql, /drop policy if exists plan_sessions_manage_own on public\.plan_sessions/i);
  assert.match(sql, /drop policy if exists workout_sessions_manage_own on public\.workout_sessions/i);
  assert.match(sql, /create policy planned_workouts_select_own/i);
  assert.match(sql, /revoke all on table public\.planned_workouts from authenticated/i);
  assert.match(sql, /grant select on table public\.planned_workouts to authenticated/i);
  assert.match(sql, /latest_version_id\)[\s\S]*null\)/i);
  assert.match(sql, /status = 'completed' and completed_at is not null/i);
  assert.match(sql, /template_versions are immutable/i);
  assert.match(sql, /create policy templates_select_visible/i);
  assert.match(sql, /create policy plan_sessions_manage_own/i);
  assert.ok(
    sql.indexOf("add column if not exists plan_session_id") <
      sql.indexOf("planned_workouts_session_type_key_matches_snapshot_check"),
  );
});

test("canonical template library merges visible system and user templates with preference ordering", async () => {
  const client = new FakeSupabase({
    templates: [
      {
        id: SYSTEM_TEMPLATE_ID,
        owner_user_id: null,
        origin: "system",
        lifecycle_state: "active",
        latest_version_id: SYSTEM_TEMPLATE_VERSION_ID,
      },
      {
        id: USER_TEMPLATE_ID,
        owner_user_id: "user-1",
        origin: "user",
        lifecycle_state: "active",
        latest_version_id: USER_TEMPLATE_VERSION_ID,
      },
    ],
    template_versions: [
      {
        id: SYSTEM_TEMPLATE_VERSION_ID,
        template_id: SYSTEM_TEMPLATE_ID,
        version_number: 1,
        template_kind: "workout",
        generic_workout_type: "run",
        template_type: "run",
        content_type: "protocol_v1",
        content_subtype: "easy_run",
        session_type_key: "run.easy",
        session_type_label: "Cardio: Easy Run",
        name: "System Run",
        description: "",
        default_phase: "Base",
        default_duration_minutes: 45,
        tags: ["run"],
        icon_key: "Footprints",
        accent_color: "#22C55E",
        content: {
          steps: [{
            id: "step-0",
            stepOrder: 0,
            stepType: "active",
            durationType: "open",
            durationValue: null,
            targetType: "open",
            targetValue: null,
            repeatCount: null,
            repeatGroup: null,
            description: "Easy Run",
            notes: "",
          }],
        },
      },
      {
        id: USER_TEMPLATE_VERSION_ID,
        template_id: USER_TEMPLATE_ID,
        version_number: 1,
        template_kind: "recovery",
        template_type: "mobility",
        content_type: "protocol_v1",
        content_subtype: "mobility",
        session_type_key: "recovery.mobility",
        session_type_label: "Recovery: Mobility",
        name: "Mobility Reset",
        description: "",
        default_phase: "Recovery",
        default_duration_minutes: 15,
        tags: ["mobility"],
        icon_key: "Waves",
        accent_color: "#8B5CF6",
        content: {
          steps: [{
            id: "step-0",
            stepOrder: 0,
            stepType: "active",
            durationType: "open",
            durationValue: null,
            targetType: "open",
            targetValue: null,
            repeatCount: null,
            repeatGroup: null,
            description: "Mobility flow",
            notes: "",
          }],
        },
      },
    ],
    user_template_preferences: [
      {
        user_id: "user-1",
        template_id: USER_TEMPLATE_ID,
        is_pinned: true,
        visibility_state: "visible",
      },
      {
        user_id: "user-1",
        template_id: SYSTEM_TEMPLATE_ID,
        is_pinned: false,
        visibility_state: "hidden",
      },
    ],
  });

  const visible = await listCanonicalTemplateLibrary({
    client,
    userId: "user-1",
  });

  assert.equal(visible.length, 1);
  assert.equal(visible[0].templateId, USER_TEMPLATE_ID);
  assert.equal(visible[0].isPinned, true);
  assert.equal(visible[0].genericWorkoutType, "mobility");
  assert.equal(visible[0].sessionSnapshot.sessionTypeKey, "recovery.mobility");

  const withHidden = await listCanonicalTemplateLibrary({
    client,
    userId: "user-1",
    includeHidden: true,
  });

  assert.equal(withHidden.length, 2);
  assert.equal(withHidden[0].templateId, USER_TEMPLATE_ID);
  assert.equal(withHidden[1].templateId, SYSTEM_TEMPLATE_ID);
  assert.equal(withHidden[1].genericWorkoutType, "run");
});

test("saved routine migration preserves live exercise refs and frozen exercise snapshots", () => {
  const migrated = migrateSavedRoutineToTemplateDraft({
    ownerUserId: "user-1",
    templateId: "template-1",
    templateVersionId: "version-1",
    routine: {
      id: "routine-1",
      name: "Push Day",
      color: "#ff0000",
      type: "Strength: Full Body",
      duration: 60,
      notes: "Bench focus",
      exercises: [{
        name: "Bench Press",
        restSeconds: 120,
        notes: "Pause the first rep",
        sets: [
          { reps: "5", weight: "bar", rpe: "", time: "" },
          { reps: "5", weight: "185lb", rpe: "8", time: "" },
        ],
        exerciseIdentity: {
          sourceType: "official",
          sourceId: "official-bench",
          slug: "bench-press",
          displayLabel: "Bench Press",
          equipmentLabel: "Barbell",
          deterministicLabel: "Bench Press — Base — Barbell",
          canonical_name: "Bench Press",
          variation: "Base",
          position: null,
          grip: null,
          equipment: "Barbell",
        },
      }],
    },
  });

  assert.equal(migrated.canAutoPublish, true);
  assert.equal(migrated.issues.length, 0);
  assert.equal(migrated.template.origin, "user");
  assert.equal(migrated.templateVersion.contentType, "strength_v1");

  if (migrated.templateVersion.contentType !== "strength_v1") {
    throw new Error("Expected a strength template draft.");
  }

  const strengthContent = migrated.templateVersion.content as Extract<
    typeof migrated.templateVersion.content,
    { blocks: unknown }
  >;

  assert.equal(strengthContent.blocks[0].exercises[0].exerciseRef.sourceId, "official-bench");
  assert.equal(
    strengthContent.blocks[0].exercises[0].exerciseSnapshot.deterministicLabel,
    "Bench Press — Base — Barbell",
  );
});

test("saved routine migration blocks auto publish when an exercise has no canonical identity", () => {
  const migrated = migrateSavedRoutineToTemplateDraft({
    ownerUserId: "user-1",
    routine: {
      id: "routine-2",
      name: "Mystery Day",
      color: "#000000",
      type: "Strength: Full Body",
      duration: 45,
      notes: "",
      exercises: [{
        name: "Unknown Lift",
        restSeconds: 90,
        notes: "",
        sets: [{ reps: "8", weight: "", rpe: "", time: "" }],
      }],
    },
  });

  assert.equal(migrated.canAutoPublish, false);
  assert.equal(migrated.issues[0]?.code, "missing_exercise_identity");
});

test("saved routine migration converts legacy recovery exercise routines to protocol guidance", () => {
  const migrated = migrateSavedRoutineToTemplateDraft({
    ownerUserId: "user-1",
    routine: {
      id: "routine-3",
      name: "Mobility Flow",
      color: "#00aa88",
      type: "Recovery: Active",
      workoutFormat: "recovery_exercise",
      sessionIntent: "recovery_active",
      duration: 20,
      notes: "Keep it light",
      exercises: [{
        name: "Plank",
        restSeconds: 30,
        notes: "",
        prescriptionType: "time",
        sets: [
          { reps: "", weight: "", rpe: "", time: "0:45" },
          { reps: "", weight: "", rpe: "", time: "1:30" },
        ],
        exerciseIdentity: {
          sourceType: "official",
          sourceId: "official-plank",
          slug: "plank",
          displayLabel: "Plank",
          equipmentLabel: "Bodyweight",
          deterministicLabel: "Plank — Bodyweight",
          loggedMetrics: ["time"],
          canonical_name: "Plank",
          variation: null,
          position: null,
          grip: null,
          equipment: "Bodyweight",
        },
      }],
    },
  });

  assert.equal(migrated.canAutoPublish, true);
  assert.equal(migrated.templateVersion.contentType, "protocol_v1");
  assert.equal(migrated.templateVersion.sessionTypeKey, "recovery.active");

  if (migrated.templateVersion.contentType !== "protocol_v1") {
    throw new Error("Expected a protocol template draft.");
  }

  const protocolContent = migrated.templateVersion.content as Extract<
    typeof migrated.templateVersion.content,
    { steps: unknown }
  >;
  assert.match(protocolContent.steps[0]?.description || "", /Plank/);
});

test('materialization has no independent multi-write fallback',async()=>{
  const snapshot=buildProtocolSnapshot({templateId:SYSTEM_TEMPLATE_ID,templateVersionId:SYSTEM_TEMPLATE_VERSION_ID});
  const row={userId:'user-1',planId:11,planSessionId:5,sortOrder:0,scheduledDate:'2026-03-24',displayName:'Easy Run',durationMinutes:45,notes:'',workoutType:'run',sessionTypeKey:'run.easy',sessionTypeLabel:'Cardio: Easy Run',sourceTemplateId:SYSTEM_TEMPLATE_ID,sourceTemplateVersionId:SYSTEM_TEMPLATE_VERSION_ID,sessionSnapshot:snapshot};
  let writes=0;
  await assert.rejects(materializePlanSessionToPlannedWorkout({client:{from(){writes++;}} as any,row}),/atomic Builder/);
  assert.equal(writes,0);
  const atomic={materializeBuilderPlanSessionAtomic:async(input:typeof row)=>{assert.equal(input.sessionSnapshot,snapshot);return {id:41,action:'superseded' as const};}};
  assert.deepEqual(await materializePlanSessionToPlannedWorkout({client:atomic,row}),{id:41,action:'superseded'});
});

test("starting a workout from a planned workout is idempotent", async () => {
  const snapshot = buildProtocolSnapshot({
    templateId: SYSTEM_TEMPLATE_ID,
    templateVersionId: SYSTEM_TEMPLATE_VERSION_ID,
    name: "Easy Run",
  });

  const client = new FakeSupabase({
    planned_workouts: [{
      id: 99,
      plan_session_id: 7,
      source_template_id: SYSTEM_TEMPLATE_ID,
      source_template_version_id: SYSTEM_TEMPLATE_VERSION_ID,
      builder_session_type_key: "run.easy",
      builder_session_type_label: "Cardio: Easy Run",
      session_snapshot: snapshot,
    }],
  });

  const first = await startWorkoutSessionFromPlannedWorkout({
    client,
    userId: "user-1",
    plannedWorkoutId: 99,
  });
  const second = await startWorkoutSessionFromPlannedWorkout({
    client,
    userId: "user-1",
    plannedWorkoutId: 99,
  });

  assert.equal(first.id, second.id);
  assert.equal(client.getTable("workout_sessions").length, 1);
  assert.deepEqual(client.getTable("workout_sessions")[0].start_snapshot, snapshot);
});

test("starting a workout reuses an existing completed session for the planned workout", async () => {
  const snapshot = buildProtocolSnapshot({
    templateId: SYSTEM_TEMPLATE_ID,
    templateVersionId: SYSTEM_TEMPLATE_VERSION_ID,
    name: "Easy Run",
  });

  const client = new FakeSupabase({
    planned_workouts: [{
      id: 100,
      plan_session_id: 8,
      source_template_id: SYSTEM_TEMPLATE_ID,
      source_template_version_id: SYSTEM_TEMPLATE_VERSION_ID,
      builder_session_type_key: "run.easy",
      builder_session_type_label: "Cardio: Easy Run",
      session_snapshot: snapshot,
    }],
    workout_sessions: [{
      id: 501,
      planned_workout_id: 100,
      user_id: "user-1",
      started_at: "2026-03-26T10:00:00.000Z",
      completed_at: "2026-03-26T11:00:00.000Z",
      status: "completed",
      source_template_id: SYSTEM_TEMPLATE_ID,
      source_template_version_id: SYSTEM_TEMPLATE_VERSION_ID,
      started_from_plan_session_id: 8,
      session_type_key: "run.easy",
      session_type_label: "Cardio: Easy Run",
      start_snapshot: snapshot,
      execution_data: {},
      summary: {},
    }],
  });

  const existing = await startWorkoutSessionFromPlannedWorkout({
    client,
    userId: "user-1",
    plannedWorkoutId: 100,
  });

  assert.equal(existing.id, 501);
  assert.equal(client.getTable("workout_sessions").length, 1);
});

test("starting a workout reuses the existing row after a uniqueness race", async () => {
  const snapshot = buildProtocolSnapshot({
    templateId: SYSTEM_TEMPLATE_ID,
    templateVersionId: SYSTEM_TEMPLATE_VERSION_ID,
    name: "Easy Run",
  });

  const plannedWorkout = {
    id: 101,
    plan_session_id: 9,
    source_template_id: SYSTEM_TEMPLATE_ID,
    source_template_version_id: SYSTEM_TEMPLATE_VERSION_ID,
    builder_session_type_key: "run.easy",
    builder_session_type_label: "Cardio: Easy Run",
    session_snapshot: snapshot,
  };

  const canonicalSession = {
    id: 777,
    planned_workout_id: 101,
    user_id: "user-1",
    started_at: "2026-03-26T10:00:00.000Z",
    completed_at: null,
    status: "in_progress",
    source_template_id: SYSTEM_TEMPLATE_ID,
    source_template_version_id: SYSTEM_TEMPLATE_VERSION_ID,
    started_from_plan_session_id: 9,
    session_type_key: "run.easy",
    session_type_label: "Cardio: Easy Run",
    start_snapshot: snapshot,
    execution_data: {},
    summary: {},
  };

  let workoutSessionSelects = 0;

  const client = {
    from(table: string) {
      const state: { mode: "select" | "insert"; filterValue?: unknown; payload?: unknown } = {
        mode: "select",
      };

      const builder = {
        select() {
          return builder;
        },
        insert(payload: unknown) {
          state.mode = "insert";
          state.payload = payload;
          return builder;
        },
        eq(_column: string, value: unknown) {
          state.filterValue = value;
          return builder;
        },
        maybeSingle() {
          if (table === "planned_workouts") {
            return Promise.resolve({ data: plannedWorkout, error: null });
          }

          if (table === "workout_sessions") {
            workoutSessionSelects += 1;
            return Promise.resolve({
              data: workoutSessionSelects === 1 ? null : canonicalSession,
              error: null,
            });
          }

          return Promise.resolve({ data: null, error: null });
        },
        single() {
          if (table === "workout_sessions" && state.mode === "insert") {
            return Promise.resolve({
              data: null,
              error: { code: "23505", message: "duplicate key value violates unique constraint" },
            });
          }

          return Promise.resolve({ data: null, error: null });
        },
      };

      return builder;
    },
  };

  const session = await startWorkoutSessionFromPlannedWorkout({
    client,
    userId: "user-1",
    plannedWorkoutId: 101,
  });

  assert.equal(session.id, 777);
  assert.equal(workoutSessionSelects, 2);
});
