import test from 'node:test';
import assert from 'node:assert/strict';

process.env.NEXT_PUBLIC_SUPABASE_URL ??= 'http://127.0.0.1:54321';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= 'test-anon-key';

const { useBuilderStore } = await import('../../builder/store.ts');
const { buildSessionPresentationModel } = await import('../../builder/sessionPresentation.ts');
const { buildSessionSnapshotFromCompiledSession } = await import('../../lib/templates/snapshots.ts');

function buildSelection(lineIndex: number) {
  return {
    lineIndex,
    sourceType: 'official' as const,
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
  };
}

function buildStrengthSnapshot() {
  return buildSessionSnapshotFromCompiledSession({
    session: {
      type: 'Strength: Full Body',
      phase: 'Base',
      duration: 60,
      exercise: 'Full Body',
      notes: '',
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
          { setNumber: 1, targetReps: 5, targetWeightKg: 0, targetRpe: null, setType: 'working set' },
        ],
      },
    ],
  });
}

test.afterEach(() => {
  useBuilderStore.getState().reset();
});

test('copy/paste preserves exercise selections on cloned sessions', () => {
  useBuilderStore.setState({
    sessions: [
      {
        id: 'session-1',
        date: '1',
        week: 1,
        phase: 'Base',
        type: 'Strength: Full Body',
        duration: 60,
        exercise: 'Full Body',
        protocol: 'Bench Press: 5 @ bar [Rest: 120s]',
        notes: '',
      },
    ],
    exerciseSelectionsBySession: {
      'session-1': [buildSelection(0)],
    },
  });

  useBuilderStore.getState().copySession('session-1');
  useBuilderStore.getState().pasteToDays('3');

  const state = useBuilderStore.getState();
  const pastedSession = state.sessions.find((session) => session.id !== 'session-1');
  assert.ok(pastedSession);
  assert.equal(pastedSession.date, '3');
  assert.equal(state.exerciseSelectionsBySession[pastedSession.id][0].sourceId, 'official-bench');
  assert.equal(state.exerciseSelectionsBySession[pastedSession.id][0].displayLabel, 'Bench Press');
});

test('duplicateWeek clones exercise selections onto the new week sessions', () => {
  useBuilderStore.setState({
    weekCount: 1,
    sessions: [
      {
        id: 'session-1',
        date: '1',
        week: 1,
        phase: 'Base',
        type: 'Strength: Full Body',
        duration: 60,
        exercise: 'Full Body',
        protocol: 'Bench Press: 5 @ bar [Rest: 120s]',
        notes: '',
      },
    ],
    exerciseSelectionsBySession: {
      'session-1': [buildSelection(0)],
    },
  });

  useBuilderStore.getState().duplicateWeek(1);

  const state = useBuilderStore.getState();
  const duplicatedSession = state.sessions.find((session) => session.week === 2);
  assert.ok(duplicatedSession);
  assert.equal(state.exerciseSelectionsBySession[duplicatedSession.id][0].equipmentLabel, 'Barbell');
});

test('removeWeek clears exercise selections for deleted sessions', () => {
  useBuilderStore.setState({
    weekCount: 1,
    sessions: [
      {
        id: 'session-1',
        date: '1',
        week: 1,
        phase: 'Base',
        type: 'Strength: Full Body',
        duration: 60,
        exercise: 'Full Body',
        protocol: 'Bench Press: 5 @ bar [Rest: 120s]',
        notes: '',
      },
    ],
    exerciseSelectionsBySession: {
      'session-1': [buildSelection(0)],
    },
  });

  useBuilderStore.getState().removeWeek(1);

  const state = useBuilderStore.getState();
  assert.equal(state.sessions.length, 0);
  assert.equal('session-1' in state.exerciseSelectionsBySession, false);
});

test('addSessionFromRoutine rehydrates routine exercise identities into session selections', () => {
  useBuilderStore.setState({
    savedRoutines: [
      {
        id: 'routine-1',
        name: 'Push Day',
        color: '#ff0000',
        type: 'Strength: Full Body',
        duration: 60,
        exercises: [
          {
            name: 'Bench Press',
            sets: [{ reps: '5', weight: 'bar', rpe: '', time: '' }],
            restSeconds: 120,
            notes: '',
            exerciseIdentity: {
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
          },
        ],
        notes: 'Routine notes',
      },
    ],
  });

  useBuilderStore.getState().addSessionFromRoutine('routine-1', '2');

  const state = useBuilderStore.getState();
  assert.equal(state.sessions.length, 1);
  const newSession = state.sessions[0];
  assert.equal(newSession.protocol, 'Bench Press: 5 @ bar [Rest: 120s]');
  assert.equal(state.exerciseSelectionsBySession[newSession.id][0].sourceId, 'official-bench');
});

test('changing a strength session to run resets incompatible protocol, classification, and selections', () => {
  useBuilderStore.setState({
    sessions: [
      {
        id: 'session-1',
        date: '1',
        week: 1,
        phase: 'Base',
        type: 'Strength: Full Body',
        duration: 60,
        exercise: 'Full Body',
        protocol: 'Bench Press: 5 @ bar [Rest: 120s]',
        notes: '',
        sessionTypeKey: 'strength.full_body',
        sessionTypeLabel: 'Strength: Full Body',
        workoutFormat: 'strength_lift',
        sessionIntent: 'strength',
        sessionSnapshot: buildStrengthSnapshot(),
      },
    ],
    exerciseSelectionsBySession: {
      'session-1': [buildSelection(0)],
    },
  });

  useBuilderStore.getState().updateSession('session-1', { type: 'run' });

  const state = useBuilderStore.getState();
  const session = state.sessions[0];
  assert.equal(session.sessionTypeKey, 'run.easy');
  assert.equal(session.sessionTypeLabel, 'Cardio: Easy Run');
  assert.equal(session.workoutFormat, 'cardio');
  assert.equal(session.sessionIntent, 'general_fitness');
  assert.equal(session.protocol, '');
  assert.equal(session.sessionSnapshot, null);
  assert.equal('session-1' in state.exerciseSelectionsBySession, false);
  assert.equal(buildSessionPresentationModel(session).editorMode, 'interval');
});

test('changing a strength session to mobility does not keep stale exercise mode alive', () => {
  useBuilderStore.setState({
    sessions: [
      {
        id: 'session-1',
        date: '1',
        week: 1,
        phase: 'Base',
        type: 'Strength: Full Body',
        duration: 60,
        exercise: 'Full Body',
        protocol: 'Bench Press: 5 @ bar [Rest: 120s]',
        notes: '',
        sessionTypeKey: 'strength.full_body',
        sessionTypeLabel: 'Strength: Full Body',
        workoutFormat: 'strength_lift',
        sessionIntent: 'strength',
        sessionSnapshot: buildStrengthSnapshot(),
      },
    ],
    exerciseSelectionsBySession: {
      'session-1': [buildSelection(0)],
    },
  });

  useBuilderStore.getState().updateSession('session-1', { type: 'mobility' });

  const state = useBuilderStore.getState();
  const session = state.sessions[0];
  assert.equal(session.sessionTypeKey, 'recovery.mobility');
  assert.equal(session.sessionTypeLabel, 'Recovery: Mobility');
  assert.equal(session.workoutFormat, 'mobility');
  assert.equal(session.sessionIntent, 'recovery_active');
  assert.equal(session.protocol, '');
  assert.equal('session-1' in state.exerciseSelectionsBySession, false);
  assert.equal(buildSessionPresentationModel(session).editorMode, 'notes');
});
