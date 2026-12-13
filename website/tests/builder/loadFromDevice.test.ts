import test from 'node:test';
import assert from 'node:assert/strict';

process.env.NEXT_PUBLIC_SUPABASE_URL ??= 'http://127.0.0.1:54321';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= 'test-anon-key';

const { loadPlanFromSupabase, reverseParseStrengthProtocol } = await import('../../builder/loadFromDevice.ts');
const { buildApprovedExerciseCatalog } = await import('../../lib/exercises/approvedCatalog.ts');
const { getCurrentPlanDayIndex } = await import('../../lib/plans/planDates.ts');

interface FakeRow {
  id?: number | string;
  [key: string]: any;
}

class FakeQuery {
  private filters: Array<{ type: 'eq' | 'in'; column: string; value: any }> = [];
  private expectSingle = false;
  private expectMaybeSingle = false;
  private selectedColumns: string | undefined;

  constructor(private readonly client: FakeSupabase, private readonly table: string) {}

  select(columns?: string) {
    this.selectedColumns = columns;
    return this;
  }

  eq(column: string, value: any) {
    this.filters.push({ type: 'eq', column, value });
    return this;
  }

  in(column: string, value: any[]) {
    this.filters.push({ type: 'in', column, value });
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
    const matchedRows = this.client.getTable(this.table)
      .filter((row) =>
        this.filters.every((filter) => (
          filter.type === 'eq'
            ? row[filter.column] === filter.value
            : filter.value.includes(row[filter.column])
        )),
      )
      .map((row) => this.client.hydrateRow(this.table, row, this.selectedColumns));

    if (this.expectSingle || this.expectMaybeSingle) {
      return { data: matchedRows[0] ?? null, error: null };
    }

    return { data: matchedRows, error: null };
  }
}

class FakeSupabase {
  readonly auth = {
    getSession: async () => ({
      data: {
        session: {
          user: { id: 'user-1' },
        },
      },
    }),
  };

  private readonly tables: Record<string, FakeRow[]>;

  constructor(seed: Partial<Record<string, FakeRow[]>>) {
    this.tables = {
      exercises: seed.exercises ?? [],
      user_exercises: seed.user_exercises ?? [],
      training_programs: seed.training_programs ?? [],
      plan_sessions: seed.plan_sessions ?? [],
      planned_workouts: seed.planned_workouts ?? [],
      workout_sessions: seed.workout_sessions ?? [],
      planned_workout_exercises: seed.planned_workout_exercises ?? [],
      planned_workout_sets: seed.planned_workout_sets ?? [],
      planned_workout_steps: seed.planned_workout_steps ?? [],
      nutrition_goal_plans: seed.nutrition_goal_plans ?? [],
      nutrition_goal_targets: seed.nutrition_goal_targets ?? [],
      user_profiles: seed.user_profiles ?? [],
    };
  }

  from(table: string) {
    return new FakeQuery(this, table);
  }

  getTable(table: string) {
    this.tables[table] ??= [];
    return this.tables[table];
  }

  hydrateRow(table: string, row: FakeRow, selectedColumns?: string) {
    if (!row) {
      return row;
    }
    const nextRow = { ...row };
    if (table === 'planned_workout_exercises' && selectedColumns?.includes('planned_workout_sets')) {
      nextRow.planned_workout_sets = this.getTable('planned_workout_sets')
        .filter((setRow) => setRow.planned_workout_exercise_id === row.id)
        .map((setRow) => ({ ...setRow }));
    }
    return nextRow;
  }
}

test('reverseParseStrengthProtocol rehydrates clean display labels from source ids', () => {
  const approvedCatalog = buildApprovedExerciseCatalog({
    officialExercises: [
      {
        id: 'official-decline-bench',
        canonical_name: 'Bench Press',
        variation: 'Decline',
        equipment: 'Barbell',
      },
    ],
    userExercises: [
      {
        id: 'user-row',
        canonical_name: 'Row',
        variation: 'Base',
        position: 'Seated',
        grip: 'Underhand',
        equipment: 'Cable',
      },
    ],
  });

  const protocol = reverseParseStrengthProtocol(
    [
      {
        exercise_id: 'official-decline-bench',
        exercise_name: 'Bench Press — Decline — Barbell',
        rest_timer_seconds: 120,
        planned_workout_sets: [
          { set_number: 1, target_reps: 8, target_weight_kg: 61.234, target_rpe: 7 },
        ],
      },
      {
        user_exercise_id: 'user-row',
        exercise_name: 'Row — Base — Seated — Underhand — Cable',
        rest_timer_seconds: 75,
        planned_workout_sets: [
          { set_number: 1, target_reps: 12, target_weight_kg: 31.751, target_rpe: null },
        ],
      },
    ],
    approvedCatalog,
  );

  assert.equal(
    protocol,
    [
      'Decline Bench Press: 8 @ 135lb RPE 7 [Rest: 120s]',
      'Row: 12 @ 70lb [Rest: 75s]',
    ].join('\n'),
  );
});

test('reverseParseStrengthProtocol falls back to stored exercise_name when no catalog match exists', () => {
  const protocol = reverseParseStrengthProtocol([
    {
      exercise_id: 'missing-official',
      exercise_name: 'Bench Press — Base — Barbell',
      rest_timer_seconds: 90,
      planned_workout_sets: [
        { set_number: 1, target_reps: 5, target_weight_kg: 20.4117, target_rpe: null },
      ],
    },
  ], null);

  assert.equal(
    protocol,
    'Bench Press — Base — Barbell: 5 @ bar [Rest: 90s]',
  );
});

test('reverseParseStrengthProtocol prefers target_duration_seconds when planned sets are time-based', () => {
  const approvedCatalog = buildApprovedExerciseCatalog({
    officialExercises: [
      {
        id: 'official-plank',
        canonical_name: 'Plank',
        equipment: 'Bodyweight',
        logged_metrics: ['time'],
      },
    ],
    userExercises: [],
  });

  const protocol = reverseParseStrengthProtocol([
    {
      exercise_id: 'official-plank',
      exercise_name: 'Plank — Bodyweight',
      rest_timer_seconds: 30,
      planned_workout_sets: [
        { set_number: 1, target_reps: 12, target_weight_kg: 10, target_rpe: 8, target_duration_seconds: 45 },
        { set_number: 2, target_reps: 0, target_weight_kg: 0, target_rpe: null, target_duration_seconds: 90 },
      ],
      notes: 'Stay smooth',
    },
  ], approvedCatalog);

  assert.equal(
    protocol,
    'Plank: 0:45, 1:30 [Rest: 30s] — Stay smooth',
  );
});

test('reverseParseStrengthProtocol restores non-default set type markers from stored set_type values', () => {
  const protocol = reverseParseStrengthProtocol([
    {
      exercise_name: 'Bench Press',
      rest_timer_seconds: 120,
      planned_workout_sets: [
        { set_number: 1, target_reps: 5, target_weight_kg: 20.4117, target_rpe: null, set_type: 'W' },
        { set_number: 2, target_reps: 8, target_weight_kg: 83.9147, target_rpe: 8, set_type: 'D' },
        { set_number: 3, target_reps: 10, target_weight_kg: 61.2347, target_rpe: null, set_type: 'F' },
      ],
    },
  ], null);

  assert.equal(
    protocol,
    'Bench Press: 5 @ bar (warm-up), 8 @ 185lb RPE 8 (drop set), 10 @ 135lb (failure) [Rest: 120s]',
  );
});

test('reverseParseStrengthProtocol restores RIR targets from stored target_rir values', () => {
  const protocol = reverseParseStrengthProtocol([
    {
      exercise_name: 'Bench Press',
      rest_timer_seconds: 120,
      planned_workout_sets: [
        { set_number: 1, target_reps: 5, target_weight_kg: 20.4117, target_rpe: null, target_rir: null },
        { set_number: 2, target_reps: 8, target_weight_kg: 83.9147, target_rpe: null, target_rir: 3 },
      ],
    },
  ], null);

  assert.equal(
    protocol,
    'Bench Press: 5 @ bar, 8 @ 185lb RIR 3 [Rest: 120s]',
  );
});

test('loadPlanFromSupabase prefers stored plan timezone over profile timezone', async () => {
  const client = new FakeSupabase({
    training_programs: [
      { id: 11, user_id: 'user-1', is_active: true, name: 'Imported Plan', description: '', start_date: '2026-03-18', phase_schedule: null },
    ],
    planned_workouts: [
      { id: 21, program_id: 11, scheduled_date: '2026-03-18', workout_type: 'run', name: 'Easy Run', duration_minutes: 45, notes: '', sort_order: 0, is_current: true },
    ],
    planned_workout_steps: [],
    nutrition_goal_plans: [
      { id: 31, user_id: 'user-1', is_active: true, timezone: 'Asia/Tokyo' },
    ],
    user_profiles: [
      { id: 'user-1', timezone: 'America/Los_Angeles' },
    ],
  });

  const loaded = await loadPlanFromSupabase(client as any, { browserTimeZone: 'Europe/London' });

  assert.equal(loaded.effectiveTimezone, 'Asia/Tokyo');
  assert.equal(loaded.plan.startDate, '2026-03-18');
  assert.equal(loaded.plan.sessions[0]?.date, '1');
});

test('loadPlanFromSupabase falls back to profile timezone when no plan timezone exists', async () => {
  const client = new FakeSupabase({
    training_programs: [
      { id: 12, user_id: 'user-1', is_active: true, name: 'Imported Plan', description: '', start_date: '2026-03-17', phase_schedule: null },
    ],
    planned_workouts: [
      { id: 22, program_id: 12, scheduled_date: '2026-03-17', workout_type: 'run', name: 'Easy Run', duration_minutes: 45, notes: '', sort_order: 0, is_current: true },
    ],
    planned_workout_steps: [],
    user_profiles: [
      { id: 'user-1', timezone: 'America/Los_Angeles' },
    ],
  });

  const loaded = await loadPlanFromSupabase(client as any, { browserTimeZone: 'UTC' });

  assert.equal(loaded.effectiveTimezone, 'America/Los_Angeles');
});

test('loaded plan timezone keeps the current day correct after reload near local midnight', async () => {
  const client = new FakeSupabase({
    training_programs: [
      { id: 13, user_id: 'user-1', is_active: true, name: 'Imported Plan', description: '', start_date: '2026-03-17', phase_schedule: null },
    ],
    planned_workouts: [
      { id: 23, program_id: 13, scheduled_date: '2026-03-17', workout_type: 'run', name: 'Easy Run', duration_minutes: 45, notes: '', sort_order: 0, is_current: true },
    ],
    planned_workout_steps: [],
    user_profiles: [
      { id: 'user-1', timezone: 'America/Los_Angeles' },
    ],
  });

  const loaded = await loadPlanFromSupabase(client as any, { browserTimeZone: 'UTC' });
  const currentDay = getCurrentPlanDayIndex({
    startDate: loaded.plan.startDate,
    weekCount: 1,
    now: new Date('2026-03-18T00:30:00Z'),
    timeZone: loaded.effectiveTimezone,
  });

  assert.equal(currentDay, 1);
});

test('loadPlanFromSupabase only rehydrates current planned workouts and returns device identity metadata', async () => {
  const client = new FakeSupabase({
    training_programs: [
      { id: 14, user_id: 'user-1', is_active: true, name: 'Imported Plan', description: '', start_date: '2026-03-20', phase_schedule: null },
    ],
    planned_workouts: [
      {
        id: 24,
        program_id: 14,
        plan_session_id: 901,
        scheduled_date: '2026-03-20',
        workout_type: 'run',
        name: 'Current Easy Run',
        duration_minutes: 45,
        notes: '',
        sort_order: 0,
        is_current: true,
      },
      {
        id: 25,
        program_id: 14,
        plan_session_id: 902,
        scheduled_date: '2026-03-21',
        workout_type: 'run',
        name: 'Superseded Easy Run',
        duration_minutes: 45,
        notes: '',
        sort_order: 1,
        is_current: false,
      },
    ],
    planned_workout_steps: [],
    user_profiles: [
      { id: 'user-1', timezone: 'UTC' },
    ],
  });

  const loaded = await loadPlanFromSupabase(client as any, { browserTimeZone: 'UTC' });

  assert.equal(loaded.plan.sessions.length, 1);
  assert.equal(loaded.plan.sessions[0]?.exercise, 'Current Easy Run');
  assert.equal(loaded.loadedDeviceMetadata.loadedDeviceProgramId, 14);
  assert.deepEqual(loaded.loadedDeviceMetadata.loadedDeviceSessionIdentityByImportedSessionId, {
    'device-workout-24': {
      originalPlanSessionId: 901,
      originalPlannedWorkoutId: 24,
    },
  });
});

// Load Plan used to fail with "Invalid input (at sessions.1.sessionSnapshot)":
// the loader emits no snapshot for a session whose stored one is missing,
// unreadable or of the wrong kind, and the import schema refused that.
async function builderStore() {
  const { useBuilderStore } = await import('../../builder/store.ts');
  const { getSupabaseClient } = await import('../../builder/supabaseClient.ts');
  getSupabaseClient().auth.getSession = async () => ({ data: { session: null } }) as any;
  return useBuilderStore;
}

function runWorkout(id: number, day: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    program_id: 14,
    plan_session_id: 900 + id,
    scheduled_date: day,
    workout_type: 'run',
    name: `Easy Run ${id}`,
    duration_minutes: 45,
    notes: '',
    sort_order: id,
    is_current: true,
    ...extra,
  };
}

test('a device plan whose sessions have no usable snapshot loads into the Builder', async () => {
  const client = new FakeSupabase({
    training_programs: [
      { id: 14, user_id: 'user-1', is_active: true, name: 'Device Plan', description: '', start_date: '2026-03-20', phase_schedule: null },
    ],
    planned_workouts: [
      runWorkout(1, '2026-03-20'),
      // A stored snapshot that does not parse (a step type the web does not know).
      runWorkout(2, '2026-03-21', { session_snapshot: { snapshotVersion: 1, contentType: 'protocol_v1', content: { steps: [{ stepType: 'surge' }] } } }),
      runWorkout(3, '2026-03-22', { session_snapshot: null }),
    ],
    planned_workout_steps: [],
    user_profiles: [{ id: 'user-1', timezone: 'UTC' }],
  });

  const { loadDevicePlanIntoBuilder } = await import('../../builder/devicePlanImport.ts');
  const useBuilderStore = await builderStore();
  try {
    const { loadedPlan, importResult } = await loadDevicePlanIntoBuilder({
      client,
      browserTimeZone: 'UTC',
      importSakerJSON: useBuilderStore.getState().importSakerJSON,
    });

    assert.equal(loadedPlan.plan.sessions.length, 3);
    for (const session of loadedPlan.plan.sessions) {
      assert.equal(session.sessionSnapshot, undefined);
    }
    assert.notEqual(importResult.status, 'error', importResult.status === 'error' ? importResult.error : '');
    const state = useBuilderStore.getState();
    assert.equal(state.sessions.length, 3);
    assert.deepEqual(state.sessions.map((session) => session.exercise), ['Easy Run 1', 'Easy Run 2', 'Easy Run 3']);
  } finally {
    useBuilderStore.getState().reset();
  }
});

test('a plan file with a null session snapshot imports, and exports without the null', async () => {
  const useBuilderStore = await builderStore();
  try {
    const result = await useBuilderStore.getState().importSakerJSON(JSON.stringify({
      name: 'Null Snapshot Plan',
      sessions: [
        { date: '1', week: 1, phase: 'Base', type: 'Cardio: Run', duration: 30, exercise: 'Easy Run', protocol: '30 min easy', sessionSnapshot: null },
        { date: '2', week: 1, phase: 'Base', type: 'Cardio: Run', duration: 40, exercise: 'Long Run', protocol: '40 min easy', sessionSnapshot: null },
      ],
    }));
    assert.notEqual(result.status, 'error', result.status === 'error' ? result.error : '');

    const exported = JSON.parse(useBuilderStore.getState().exportSakerJSON());
    for (const session of exported.sessions) {
      assert.notEqual(session.sessionSnapshot, null);
    }

    useBuilderStore.getState().reset();
    const again = await useBuilderStore.getState().importSakerJSON(JSON.stringify(exported));
    assert.notEqual(again.status, 'error', again.status === 'error' ? again.error : '');
    assert.equal(useBuilderStore.getState().sessions.length, 2);
  } finally {
    useBuilderStore.getState().reset();
  }
});

// The production case behind the Load Plan report: sessions written by the
// backend's AI change functions (sakerpro-android migration 20261107120050).
function backendSnapshot(kind: 'lifting' | 'run') {
  const lifting = kind === 'lifting';
  const set = { setType: 'working set', set_type: null, setOrder: 0, prescriptionType: 'reps', targetReps: 8, repsText: '8', targetWeightKg: 60, weightText: '60kg', timeText: '', targetRpe: null, targetRir: 2, targetDurationSeconds: null, tempo: '', notes: '' };
  return {
    snapshotVersion: '1',
    sessionTypeKey: lifting ? 'strength.custom' : 'run.custom',
    sessionTypeLabel: lifting ? 'Strength' : 'Cardio: Run',
    workoutFormat: lifting ? 'strength' : 'cardio',
    sessionIntent: 'general_fitness',
    contentSubtype: 'custom',
    provenance: { sourceTemplateId: null, sourceTemplateVersionId: null, templateOrigin: null, isDetached: true, detachedFromTemplateVersionId: null },
    display: { name: lifting ? 'Squat Day' : 'Easy Run', description: '', defaultDurationMinutes: 45, phase: 'Base', tags: [], iconKey: null, accentColor: null, templateKind: 'workout' },
    contentType: lifting ? 'strength_v1' : 'protocol_v1',
    content: lifting
      ? { blocks: [{ id: 'main', orderIndex: 0, label: 'Main Block', exercises: [{ id: 'exercise-1', orderIndex: 0, exerciseRef: { sourceType: 'official', sourceId: '12' },
          exerciseSnapshot: { displayLabel: 'Back Squat', deterministicLabel: 'Back Squat', equipmentLabel: '', canonical_name: 'Back Squat', equipment: null, loggedMetrics: [] },
          restSeconds: 90, warmupRestSeconds: 60, notes: '', cues: '', warmupSets: [], workingSets: [set],
          loadPrescription: { type: 'weight_kg', value: 60 }, effortTarget: { type: 'rir', value: 2 } }] }] }
      : { steps: [
          { id: 'step-1', stepOrder: 1, stepType: 'active', durationType: 'time', durationValue: 1200, distanceUnit: null, targetType: 'hr_zone', targetValue: 2, targetLow: null, targetHigh: null, repeatCount: null, repeatGroup: null, description: 'Active: 20:00 @ Z2', notes: '' },
          { id: 'step-2', stepOrder: 2, stepType: 'rest', durationType: 'time', durationValue: 120, distanceUnit: null, targetType: 'open', targetValue: null, targetLow: null, targetHigh: null, repeatCount: null, repeatGroup: null, description: 'Rest: 2:00', notes: '' },
        ] },
  };
}

test('sessions the backend AI functions wrote load as lifting and run, with their snapshots', async () => {
  const client = new FakeSupabase({
    training_programs: [
      { id: 14, user_id: 'user-1', is_active: true, name: 'AI Plan', description: '', start_date: '2026-03-20', phase_schedule: null },
    ],
    planned_workouts: [
      runWorkout(1, '2026-03-20', { session_snapshot: backendSnapshot('run') }),
      { ...runWorkout(2, '2026-03-21', { session_snapshot: backendSnapshot('lifting') }), workout_type: 'lifting', name: 'Squat Day' },
    ],
    planned_workout_steps: [],
    user_profiles: [{ id: 'user-1', timezone: 'UTC' }],
  });

  const { loadDevicePlanIntoBuilder } = await import('../../builder/devicePlanImport.ts');
  const useBuilderStore = await builderStore();
  try {
    const { loadedPlan, importResult } = await loadDevicePlanIntoBuilder({
      client,
      browserTimeZone: 'UTC',
      importSakerJSON: useBuilderStore.getState().importSakerJSON,
    });

    const [run, lift] = loadedPlan.plan.sessions;
    assert.equal(run?.type, 'run');
    assert.equal(run?.sessionSnapshot?.contentType, 'protocol_v1');
    assert.equal(lift?.type, 'strength');
    assert.equal(lift?.workoutFormat, 'strength_lift');
    assert.equal(lift?.sessionSnapshot?.contentType, 'strength_v1');

    assert.notEqual(importResult.status, 'error', importResult.status === 'error' ? importResult.error : '');
    const state = useBuilderStore.getState();
    assert.deepEqual(state.sessions.map((session) => session.workoutFormat), ['cardio', 'strength_lift']);
    assert.ok(state.sessions[1]?.sessionSnapshot, 'the lifting snapshot survives the import');
  } finally {
    useBuilderStore.getState().reset();
  }
});
