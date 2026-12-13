import test from 'node:test';
import assert from 'node:assert/strict';

process.env.NEXT_PUBLIC_SUPABASE_URL ??= 'http://127.0.0.1:54321';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= 'test-anon-key';

const { useBuilderStore } = await import('../../builder/store.ts');
const { getSupabaseClient } = await import('../../builder/supabaseClient.ts');

const supabaseClient = getSupabaseClient();

class CatalogQuery {
  private start=0;private end=Infinity;
  constructor(private readonly rows: any[]) {}

  select() {
    return this;
  }

  eq() {
    return this;
  }
  order() { return this; }
  range(start:number,end:number) { this.start=start;this.end=Math.min(end+1,start+37);return this; }

  then(resolve: (value: any) => any, reject?: (reason: any) => any) {
    try {
      return Promise.resolve(resolve({ data: this.rows.slice(this.start,this.end), error: null }));
    } catch (error) {
      return reject ? Promise.resolve(reject(error)) : Promise.reject(error);
    }
  }
}

test.afterEach(() => {
  useBuilderStore.getState().reset();
});

test('signed-out local import still validates and loads non-strength plans', async () => {
  const originalGetSession = supabaseClient.auth.getSession;
  supabaseClient.auth.getSession = async () => ({ data: { session: null } }) as any;

  try {
    const result = await useBuilderStore.getState().importSakerJSON(JSON.stringify({
      name: 'Conditioning Block',
      description: 'Local-only conditioning plan',
      sessions: [
        {
          date: '1',
          week: 1,
          phase: 'Base',
          type: 'Recovery: Active',
          duration: 30,
          exercise: 'Active',
          protocol: 'Easy walk\nMobility flow',
          notes: 'Move and recover',
        },
      ],
    }));

    assert.deepEqual(result, { status: 'success' });
    assert.equal(useBuilderStore.getState().name, 'Conditioning Block');
    assert.equal(useBuilderStore.getState().sessions.length, 1);
  } finally {
    supabaseClient.auth.getSession = originalGetSession;
  }
});

test('signed-out strength-plan import loads the draft locally and returns auth_required', async () => {
  const originalGetSession = supabaseClient.auth.getSession;
  supabaseClient.auth.getSession = async () => ({ data: { session: null } }) as any;

  try {
    const result = await useBuilderStore.getState().importSakerJSON(JSON.stringify({
      name: 'Strength Draft',
      description: 'Needs catalog resolution',
      sessions: [
        {
          date: '1',
          week: 1,
          phase: 'Base',
          type: 'Strength: Full Body',
          duration: 60,
          exercise: 'Full Body',
          protocol: 'Bench Press — Base — Barbell: 5 @ bar, 8 @ 185lb RPE 7 [Rest: 120s]',
          notes: 'Draft import',
        },
      ],
    }));

    assert.equal(result.status, 'auth_required');
    assert.equal(useBuilderStore.getState().name, 'Strength Draft');
    assert.equal(useBuilderStore.getState().sessions.length, 1);
    assert.equal(
      useBuilderStore.getState().sessions[0].protocol,
      'Bench Press — Base — Barbell: 5 @ bar, 8 @ 185lb RPE 7 [Rest: 120s]',
    );
  } finally {
    supabaseClient.auth.getSession = originalGetSession;
  }
});

test('signed-out strength-plan import accepts generic type plus explicit subtype metadata', async () => {
  const originalGetSession = supabaseClient.auth.getSession;
  supabaseClient.auth.getSession = async () => ({ data: { session: null } }) as any;

  try {
    const result = await useBuilderStore.getState().importSakerJSON(JSON.stringify({
      name: 'Strength Draft',
      description: 'Uses current AI prompt shape',
      sessions: [
        {
          date: '1',
          week: 1,
          phase: 'Base',
          type: 'strength',
          sessionTypeKey: 'strength.push',
          sessionTypeLabel: 'Strength: Push',
          workout_format: 'strength_lift',
          session_intent: 'strength',
          duration: 60,
          exercise: 'Push',
          protocol: 'Bench Press — Base — Barbell: 5 @ bar (warmup), 8 @ 185lb RPE 7 [Rest: 120s]',
          notes: 'Draft import',
        },
      ],
    }));

    assert.equal(result.status, 'auth_required');
    const session = useBuilderStore.getState().sessions[0];
    assert.equal(session?.type, 'strength');
    assert.equal(session?.sessionTypeKey, 'strength.push');
    assert.equal(session?.sessionTypeLabel, 'Strength: Push');
    assert.equal(session?.workoutFormat, 'strength_lift');
    assert.equal(session?.sessionIntent, 'strength');
  } finally {
    supabaseClient.auth.getSession = originalGetSession;
  }
});

test('import/export preserves AI session tags and generated snapshot tags', async () => {
  const result = await useBuilderStore.getState().importSakerJSON(JSON.stringify({
    name: 'Recovery Run Block',
    description: 'Uses AI prompt tags',
    sessions: [
      {
        date: '1',
        week: 1,
        phase: 'Base',
        type: 'run',
        sessionTypeKey: 'run.easy',
        sessionTypeLabel: 'Cardio: Easy Run',
        workout_format: 'cardio',
        session_intent: 'recovery_active',
        tags: ['Active Recovery', 'Run'],
        duration: 32,
        exercise: 'Recovery Run',
        protocol: 'Warmup: 5:00 @ Easy\nWork: 6 x 0.25mi @ 7:45-8:00/mi with 2:00 @ Easy recovery\nCooldown: 5:00 @ Easy',
        notes: 'Keep this restorative.',
      },
    ],
  }));

  assert.deepEqual(result, { status: 'success' });

  const session = useBuilderStore.getState().sessions[0];
  assert.deepEqual(session?.tags, ['run', 'recovery']);

  const exported = JSON.parse(useBuilderStore.getState().exportSakerJSON());
  assert.deepEqual(exported.sessions[0].tags, ['run', 'recovery']);
  assert.deepEqual(exported.sessions[0].sessionSnapshot.display.tags, ['run', 'recovery']);
});

test('import remaps hidden exercise selections onto new builder session ids', async () => {
  const originalGetSession = supabaseClient.auth.getSession;
  supabaseClient.auth.getSession = async () => ({ data: { session: null } }) as any;

  try {
    const result = await useBuilderStore.getState().importSakerJSON(JSON.stringify({
      name: 'Hydrated Device Draft',
      description: 'Includes internal selection metadata',
      sessions: [
        {
          id: 'device-workout-17',
          date: '1',
          week: 1,
          phase: 'Base',
          type: 'Strength: Full Body',
          duration: 60,
          exercise: 'Full Body',
          protocol: 'Bench Press: 5 @ bar, 8 @ 185lb RPE 7 [Rest: 120s]',
          notes: 'Hydrated import',
        },
      ],
      exerciseSelectionsBySession: {
        'device-workout-17': [
          {
            lineIndex: 0,
            sourceType: 'official',
            sourceId: 'official-bench',
            slug: null,
            displayLabel: 'Bench Press',
            equipmentLabel: 'Barbell',
            deterministicLabel: 'Bench Press — Base — Barbell',
            canonical_name: 'Bench Press',
            variation: 'Base',
            position: null,
            grip: null,
            equipment: 'Barbell',
          },
        ],
      },
    }));

    assert.equal(result.status, 'auth_required');
    const state = useBuilderStore.getState();
    assert.equal(state.sessions.length, 1);
    const importedSelections = state.exerciseSelectionsBySession[state.sessions[0].id];
    assert.equal(importedSelections.length, 1);
    assert.equal(importedSelections[0].sourceId, 'official-bench');
    assert.equal(importedSelections[0].displayLabel, 'Bench Press');
    assert.equal(importedSelections[0].equipmentLabel, 'Barbell');
  } finally {
    supabaseClient.auth.getSession = originalGetSession;
  }
});

test('exportSakerJSON includes exercise selections when a current plan has them', () => {
  useBuilderStore.setState({
    name: 'Exported Strength Draft',
    description: 'Includes hidden lifting selections',
    sessions: [
      {
        id: 'session-1',
        date: '1',
        week: 1,
        phase: 'Base',
        type: 'Strength: Full Body',
        duration: 60,
        exercise: 'Full Body',
        protocol: 'Bench Press (Dumbbell): 5 @ bar, 8 @ 50lb RPE 7 [Rest: 120s]',
        notes: 'Keep the chest up',
      },
    ],
    exerciseSelectionsBySession: {
      'session-1': [
        {
          lineIndex: 0,
          sourceType: 'official',
          sourceId: 'official-bench-dumbbell',
          slug: null,
          displayLabel: 'Bench Press',
          equipmentLabel: 'Dumbbell',
          deterministicLabel: 'Bench Press — Base — Supine — Neutral — Dumbbell',
          canonical_name: 'Bench Press',
          variation: 'Base',
          position: 'Supine',
          grip: 'Neutral',
          equipment: 'Dumbbell',
        },
      ],
    },
  });

  const exported = JSON.parse(useBuilderStore.getState().exportSakerJSON());

  assert.equal(exported.sessions[0]?.id, 'session-1');
  assert.deepEqual(exported.exerciseSelectionsBySession, {
    'session-1': [
      {
        lineIndex: 0,
        sourceType: 'official',
        sourceId: 'official-bench-dumbbell',
        slug: null,
        displayLabel: 'Bench Press',
        equipmentLabel: 'Dumbbell',
        deterministicLabel: 'Bench Press — Base — Supine — Neutral — Dumbbell',
        canonical_name: 'Bench Press',
        variation: 'Base',
        position: 'Supine',
        grip: 'Neutral',
        equipment: 'Dumbbell',
      },
    ],
  });
});

test('import ignores nutrition targets when builder nutrition is disabled and export omits them', async () => {
  useBuilderStore.setState({
    builderSettings: {
      nutritionEnabled: false,
      exerciseFilterMode: 'all',
      filteredEquipment: [],
      hiddenExerciseKeys: [],
    },
  });

  const result = await useBuilderStore.getState().importSakerJSON(JSON.stringify({
    name: 'Nutrition Hidden Draft',
    description: 'Nutrition should be ignored',
    sessions: [
      {
        date: '1',
        week: 1,
        phase: 'Base',
        type: 'rest',
        duration: 20,
        exercise: 'Walk',
        protocol: 'Easy walk',
        notes: '',
      },
    ],
    nutritionTargets: {
      '1': { targetType: 'static', calories: 2200, protein: 180, carbs: 220, fat: 70, tdeeOffset: 0, proteinPerLb: 0, carbPercentage: 0 },
    },
  }));

  assert.deepEqual(result, { status: 'success' });
  assert.deepEqual(useBuilderStore.getState().nutritionTargets, {});

  const exported = JSON.parse(useBuilderStore.getState().exportSakerJSON());
  assert.equal('nutritionTargets' in exported, false);
});

test('import preserves explicit auto duration mode and legacy sessions default to manual', async () => {
  let result = await useBuilderStore.getState().importSakerJSON(JSON.stringify({
    name: 'Auto Duration Draft',
    description: 'Preserves duration mode',
    sessions: [
      {
        date: '1',
        week: 1,
        phase: 'Base',
        type: 'run',
        durationMode: 'auto',
        duration: 0,
        exercise: 'Intervals',
        protocol: 'Work: 1mi @ 8:00/mi',
        notes: '',
      },
    ],
  }));

  assert.deepEqual(result, { status: 'success' });
  assert.equal(useBuilderStore.getState().sessions[0]?.durationMode, 'auto');
  assert.equal(useBuilderStore.getState().sessions[0]?.duration, 8);

  useBuilderStore.getState().reset();

  result = await useBuilderStore.getState().importSakerJSON(JSON.stringify({
    name: 'Legacy Duration Draft',
    description: 'Missing duration mode',
    sessions: [
      {
        date: '1',
        week: 1,
        phase: 'Base',
        type: 'run',
        duration: 30,
        exercise: 'Easy Run',
        protocol: 'Easy run',
        notes: '',
      },
    ],
  }));

  assert.deepEqual(result, { status: 'success' });
  assert.equal(useBuilderStore.getState().sessions[0]?.durationMode, 'manual');

  const exported = JSON.parse(useBuilderStore.getState().exportSakerJSON());
  assert.equal(exported.sessions[0]?.durationMode, 'manual');
});

test('signed-in strength import rewrites ambiguous resolved rows to stable visible labels', async () => {
  const originalGetSession = supabaseClient.auth.getSession;
  const originalFrom = supabaseClient.from;
  supabaseClient.auth.getSession = async () => ({ data: { session: { user: { id: 'user-1' } } } }) as any;
  supabaseClient.from = ((table: string) => {
    if (table === 'exercises') {
      return new CatalogQuery([
        {
          id: 'official-bench-barbell',
          canonical_name: 'Bench Press',
          variation: 'Base',
          position: 'Supine',
          grip: 'Overhand',
          equipment: 'Barbell',
          search_aliases: ['Bench Press (Barbell)'],
        },
        {
          id: 'official-bench-dumbbell',
          canonical_name: 'Bench Press',
          variation: 'Base',
          position: 'Supine',
          grip: 'Neutral',
          equipment: 'Dumbbell',
          search_aliases: ['Bench Press (Dumbbell)'],
        },
      ]) as any;
    }

    if (table === 'user_exercises') {
      return new CatalogQuery([]) as any;
    }

    throw new Error(`Unexpected table lookup in import test: ${table}`);
  }) as any;

  try {
    const result = await useBuilderStore.getState().importSakerJSON(JSON.stringify({
      name: 'Hydrated Strength Draft',
      description: 'Carries hidden selections from an older plan',
      sessions: [
        {
          id: 'legacy-session-1',
          date: '1',
          week: 1,
          phase: 'Base',
          type: 'Strength: Full Body',
          duration: 60,
          exercise: 'Full Body',
          protocol: 'Bench Press: 5 @ bar, 8 @ 50lb RPE 7 [Rest: 120s]',
          notes: 'Hydrated import',
        },
      ],
      exerciseSelectionsBySession: {
        'legacy-session-1': [
          {
            lineIndex: 0,
            sourceType: 'official',
            sourceId: 'official-bench-dumbbell',
            slug: null,
            displayLabel: 'Bench Press',
            equipmentLabel: 'Dumbbell',
            deterministicLabel: 'Bench Press — Base — Supine — Neutral — Dumbbell',
            canonical_name: 'Bench Press',
            variation: 'Base',
            position: 'Supine',
            grip: 'Neutral',
            equipment: 'Dumbbell',
          },
        ],
      },
    }));

    assert.deepEqual(result, { status: 'success' });

    const state = useBuilderStore.getState();
    assert.equal(state.sessions.length, 1);
    assert.equal(
      state.sessions[0].protocol,
      'Bench Press (Dumbbell): 5 @ bar, 8 @ 50lb RPE 7 [Rest: 120s]',
    );
    assert.equal(
      state.exerciseSelectionsBySession[state.sessions[0].id]?.[0]?.sourceId,
      'official-bench-dumbbell',
    );
  } finally {
    supabaseClient.auth.getSession = originalGetSession;
    supabaseClient.from = originalFrom;
  }
});

test('signed-in strength import returns review when a duration-only exercise is written with rep-style sets', async () => {
  const originalGetSession = supabaseClient.auth.getSession;
  const originalFrom = supabaseClient.from;
  supabaseClient.auth.getSession = async () => ({ data: { session: { user: { id: 'user-1' } } } }) as any;
  supabaseClient.from = ((table: string) => {
    if (table === 'exercises') {
      return new CatalogQuery([
        {
          id: 'official-plank',
          canonical_name: 'Plank',
          equipment: 'Bodyweight',
          logged_metrics: ['time'],
        },
      ]) as any;
    }

    if (table === 'user_exercises') {
      return new CatalogQuery([]) as any;
    }

    throw new Error(`Unexpected table lookup in import test: ${table}`);
  }) as any;

  try {
    const result = await useBuilderStore.getState().importSakerJSON(JSON.stringify({
      name: 'AI Draft',
      description: 'Mismatched duration-only row',
      sessions: [
        {
          id: 'ai-session-1',
          date: '1',
          week: 1,
          phase: 'Base',
          type: 'strength',
          sessionTypeKey: 'strength.full_body',
          sessionTypeLabel: 'Strength: Full Body',
          workout_format: 'strength_lift',
          session_intent: 'strength',
          duration: 20,
          exercise: 'Core',
          protocol: 'Plank: 30, 30, 30 [Rest: 30s]',
          notes: 'AI import',
        },
      ],
    }));

    assert.equal(result.status, 'review');
    assert.ok(
      result.issues.some((issue) => issue.kind === 'strength_metric_mismatch' && issue.exerciseName === 'Plank'),
    );
  } finally {
    supabaseClient.auth.getSession = originalGetSession;
    supabaseClient.from = originalFrom;
  }
});
