import test from 'node:test';
import assert from 'node:assert/strict';

process.env.NEXT_PUBLIC_SUPABASE_URL ??= 'http://127.0.0.1:54321';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= 'test-anon-key';

const { useBuilderStore } = await import('../../builder/store.ts');
const { getSupabaseClient } = await import('../../builder/supabaseClient.ts');
const { buildSessionPresentationModel } = await import('../../builder/sessionPresentation.ts');
const { buildWeekSummaries } = await import('../../builder/weekSummaries.ts');
const {
  buildSessionSnapshotFromCompiledSession,
  renderSessionSnapshotToProtocol,
} = await import('../../lib/templates/snapshots.ts');

const supabaseClient = getSupabaseClient();

function buildRecoveryExerciseSnapshot() {
  return buildSessionSnapshotFromCompiledSession({
    session: {
      type: 'Recovery: Active',
      phase: 'Recovery',
      duration: 25,
      exercise: 'Arm Flush',
      notes: 'Keep it easy',
      sessionTypeKey: 'recovery.active',
      sessionTypeLabel: 'Recovery: Active',
      workoutFormat: 'recovery_exercise',
      sessionIntent: 'recovery_active',
    },
    liftingRows: [
      {
        lineIndex: 0,
        sourceType: 'official',
        sourceId: 'official-bicep-curl',
        displayLabel: 'Bicep Curl',
        equipmentLabel: 'Cable',
        deterministicLabel: 'Bicep Curl — Base — Cable',
        canonical_name: 'Bicep Curl',
        variation: 'Base',
        position: null,
        grip: null,
        equipment: 'Cable',
        orderIndex: 0,
        restTimerSeconds: 45,
        warmupRestTimerSeconds: 45,
        notes: 'Stay easy',
        sets: [
          { setNumber: 1, targetReps: 12, targetWeightKg: 0, targetRpe: null, setType: 'working set' },
          { setNumber: 2, targetReps: 12, targetWeightKg: 0, targetRpe: null, setType: 'working set' },
          { setNumber: 3, targetReps: 12, targetWeightKg: 0, targetRpe: null, setType: 'working set' },
        ],
      },
    ],
  });
}

function buildStrengthSnapshot() {
  return buildSessionSnapshotFromCompiledSession({
    session: {
      type: 'Strength: Full Body',
      phase: 'Base',
      duration: 60,
      exercise: 'Full Body',
      notes: 'Push hard',
      sessionTypeKey: 'strength.full_body',
      sessionTypeLabel: 'Strength: Full Body',
      workoutFormat: 'strength_lift',
      sessionIntent: 'strength',
    },
    liftingRows: [
      {
        lineIndex: 0,
        sourceType: 'official',
        sourceId: 'official-bench',
        displayLabel: 'Bench Press',
        equipmentLabel: 'Barbell',
        deterministicLabel: 'Bench Press — Base — Barbell',
        canonical_name: 'Bench Press',
        variation: 'Base',
        position: 'Supine',
        grip: 'Overhand',
        equipment: 'Barbell',
        orderIndex: 0,
        restTimerSeconds: 120,
        warmupRestTimerSeconds: 60,
        notes: '',
        sets: [
          { setNumber: 1, targetReps: 8, targetWeightKg: 0, targetRpe: 7, setType: 'working set' },
          { setNumber: 2, targetReps: 8, targetWeightKg: 0, targetRpe: 7, setType: 'working set' },
          { setNumber: 3, targetReps: 8, targetWeightKg: 0, targetRpe: 7, setType: 'working set' },
        ],
      },
    ],
  });
}

test.afterEach(() => {
  useBuilderStore.getState().reset();
});

test('active recovery with structured-looking exercises imports as guidance-only recovery', async () => {
  const originalGetSession = supabaseClient.auth.getSession;
  supabaseClient.auth.getSession = async () => ({ data: { session: null } }) as any;

  try {
    const result = await useBuilderStore.getState().importSakerJSON(JSON.stringify({
      name: 'Recovery Block',
      description: 'AI draft',
      sessions: [
        {
          date: '1',
          week: 1,
          phase: 'Recovery',
          type: 'Recovery: Active',
          session_intent: 'recovery_active',
          duration: 30,
          exercise: 'Arm Flush',
          protocol: [
            'Bicep Curl: 12, 12, 12 [Rest: 45s]',
            'Tricep Pushdown: 12, 12, 12 [Rest: 45s]',
          ].join('\n'),
          notes: 'Keep everything light',
        },
      ],
    }));

    assert.deepEqual(result, { status: 'success' });
    const session = useBuilderStore.getState().sessions[0];
    assert.equal(session?.workoutFormat, 'rest');
    assert.equal(session?.sessionIntent, 'recovery_active');
    assert.equal(buildSessionPresentationModel(session!).editorMode, 'notes');
  } finally {
    supabaseClient.auth.getSession = originalGetSession;
  }
});

test('guidance-only active recovery stays note-based and renders with the notes editor path', async () => {
  const originalGetSession = supabaseClient.auth.getSession;
  supabaseClient.auth.getSession = async () => ({ data: { session: null } }) as any;

  try {
    const result = await useBuilderStore.getState().importSakerJSON(JSON.stringify({
      name: 'Recovery Block',
      description: 'Guidance only',
      sessions: [
        {
          date: '1',
          week: 1,
          phase: 'Recovery',
          type: 'Recovery: Active',
          session_intent: 'recovery_active',
          duration: 30,
          exercise: 'Active Recovery',
          protocol: 'Work: 30 min @ Z1\nCooldown: 5 min easy walk',
          notes: 'Move and recover',
        },
      ],
    }));

    assert.deepEqual(result, { status: 'success' });
    const session = useBuilderStore.getState().sessions[0];
    assert.equal(session?.workoutFormat, 'rest');
    assert.equal(buildSessionPresentationModel(session!).editorMode, 'notes');
  } finally {
    supabaseClient.auth.getSession = originalGetSession;
  }
});

test('explicit note-style recovery payloads with exercise-like blocks remain guidance', async () => {
  const result = await useBuilderStore.getState().importSakerJSON(JSON.stringify({
    name: 'Invalid Recovery Draft',
    description: 'Should fail',
    sessions: [
      {
        date: '1',
        week: 1,
        phase: 'Recovery',
        type: 'Recovery: Active',
        workout_format: 'rest',
        session_intent: 'recovery_active',
        duration: 30,
        exercise: 'Active Recovery',
        protocol: 'Bicep Curl: 12, 12, 12 [Rest: 45s]',
        notes: '',
      },
    ],
  }));

  assert.deepEqual(result, { status: 'success' });
  const session = useBuilderStore.getState().sessions[0];
  assert.equal(session?.workoutFormat, 'rest');
  assert.equal(buildSessionPresentationModel(session!).editorMode, 'notes');
});

test('empty recovery_exercise drafts normalize to guidance-only recovery', async () => {
  const originalGetSession = supabaseClient.auth.getSession;
  supabaseClient.auth.getSession = async () => ({ data: { session: null } }) as any;

  try {
    const result = await useBuilderStore.getState().importSakerJSON(JSON.stringify({
      name: 'Recovery Draft',
      description: 'Empty exercise shell',
      sessions: [
        {
          date: '1',
          week: 1,
          phase: 'Recovery',
          type: 'Recovery: Active',
          workout_format: 'recovery_exercise',
          session_intent: 'recovery_active',
          duration: 20,
          exercise: 'Recovery Circuit',
          protocol: '',
          notes: '',
        },
      ],
    }));

    assert.deepEqual(result, { status: 'success' });
    const session = useBuilderStore.getState().sessions[0];
    assert.equal(session?.workoutFormat, 'rest');
    assert.equal(buildSessionPresentationModel(session!).editorMode, 'notes');
  } finally {
    supabaseClient.auth.getSession = originalGetSession;
  }
});

test('legacy recovery exercise snapshots render readable guidance without a badge', () => {
  const snapshot = buildRecoveryExerciseSnapshot();
  const protocol = renderSessionSnapshotToProtocol(snapshot);

  assert.equal(snapshot.workoutFormat, 'rest');
  assert.equal(snapshot.sessionIntent, 'recovery_active');
  assert.match(protocol, /Bicep Curl: 12, 12, 12 \[Rest: 45s\]/);

  const presentation = buildSessionPresentationModel({
    type: 'Recovery: Active',
    protocol,
    sessionTypeKey: 'recovery.active',
    sessionTypeLabel: 'Recovery: Active',
    workoutFormat: snapshot.workoutFormat,
    sessionIntent: snapshot.sessionIntent,
    sessionSnapshot: snapshot,
  } as any);
  assert.equal(presentation.editorMode, 'notes');
  assert.equal(presentation.badgeLabel, null);
});

test('strength and recovery_exercise sessions stay distinct in analytics', () => {
  const strengthSnapshot = buildStrengthSnapshot();
  const recoverySnapshot = buildRecoveryExerciseSnapshot();
  const summaries = buildWeekSummaries({
    sessions: [
      {
        id: 'strength-1',
        date: '1',
        week: 1,
        phase: 'Base',
        type: 'Strength: Full Body',
        duration: 60,
        exercise: 'Full Body',
        protocol: renderSessionSnapshotToProtocol(strengthSnapshot),
        notes: '',
        workoutFormat: 'strength_lift',
        sessionIntent: 'strength',
        sessionSnapshot: strengthSnapshot,
      },
      {
        id: 'recovery-1',
        date: '2',
        week: 1,
        phase: 'Recovery',
        type: 'Recovery: Active',
        duration: 25,
        exercise: 'Arm Flush',
        protocol: renderSessionSnapshotToProtocol(recoverySnapshot),
        notes: '',
        workoutFormat: 'recovery_exercise',
        sessionIntent: 'recovery_active',
        sessionSnapshot: recoverySnapshot,
      },
    ],
    weekCount: 1,
  });

  assert.equal(summaries[0]?.strengthSets, 3);
});
