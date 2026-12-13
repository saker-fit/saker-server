import test from 'node:test';
import assert from 'node:assert/strict';

const { normalizeSessionSnapshot } = await import('../../lib/templates/snapshots.ts');

// Snapshots shaped exactly as the backend's AI change functions store them
// (sakerpro-android migration 20261107120050, private.saker_change_session_*).
// Before the web read these values, Load Plan dropped every such snapshot and
// the import then failed with "Invalid input (at sessions.N.sessionSnapshot)".
function stored(workoutFormat: string, contentType: 'strength_v1' | 'protocol_v1', content: unknown, sessionTypeKey = 'strength.custom') {
  return {
    snapshotVersion: '1',
    sessionTypeKey,
    sessionTypeLabel: sessionTypeKey === 'strength.custom' ? 'Strength' : 'Workout',
    workoutFormat,
    sessionIntent: 'general_fitness',
    contentSubtype: 'custom',
    provenance: { sourceTemplateId: null, sourceTemplateVersionId: null, templateOrigin: null, isDetached: true, detachedFromTemplateVersionId: null },
    display: { name: 'Session', description: '', defaultDurationMinutes: 45, phase: 'Base', tags: [], iconKey: null, accentColor: null, templateKind: 'workout' },
    contentType,
    content,
  };
}

function set(kind: string) {
  return {
    setType: kind, set_type: kind === 'warm-up' ? 'W' : null, setOrder: 0, prescriptionType: 'reps', targetReps: 8, repsText: '8',
    targetWeightKg: 60, weightText: '60kg', timeText: '', targetRpe: null, targetRir: 2, targetDurationSeconds: null, tempo: '', notes: '',
  };
}

const liftContent = {
  blocks: [{
    id: 'main', orderIndex: 0, label: 'Main Block',
    exercises: [{
      id: 'exercise-1', orderIndex: 0, exerciseRef: { sourceType: 'official', sourceId: '12' },
      exerciseSnapshot: { displayLabel: 'Back Squat', deterministicLabel: 'Back Squat', equipmentLabel: '', canonical_name: 'Back Squat', equipment: null, loggedMetrics: [] },
      restSeconds: 90, warmupRestSeconds: 60, notes: '', cues: '',
      warmupSets: [set('warm-up')], workingSets: [set('working set'), set('drop set'), set('failure')],
      loadPrescription: { type: 'weight_kg', value: 60 }, effortTarget: { type: 'rir', value: 2 },
    }],
  }],
};

function step(stepType: string) {
  return {
    id: 'step-1', stepOrder: 1, stepType, durationType: 'time', durationValue: 600, distanceUnit: null, targetType: 'hr_zone',
    targetValue: 2, targetLow: null, targetHigh: null, repeatCount: null, repeatGroup: null, description: 'Rest: 10:00', notes: '',
  };
}

test('a stored lifting snapshot with workoutFormat "strength" reads as strength_lift', () => {
  const snapshot = normalizeSessionSnapshot(stored('strength', 'strength_v1', liftContent));
  assert.equal(snapshot.workoutFormat, 'strength_lift');
  assert.equal(snapshot.contentType, 'strength_v1');
});

test('a stored step of type "rest" reads as a recover step', () => {
  const snapshot = normalizeSessionSnapshot(stored('cardio', 'protocol_v1', { steps: [step('rest')] }, 'run.custom'));
  assert.equal(snapshot.contentType, 'protocol_v1');
  assert.equal(snapshot.contentType === 'protocol_v1' && snapshot.content.steps[0]?.stepType, 'recover');
});

test('a stored workoutFormat "mixed" is derived from the session type instead', () => {
  // The backend writes "mixed" for kinds other than lifting, run, bike and swim.
  const snapshot = normalizeSessionSnapshot(stored('mixed', 'protocol_v1', { steps: [step('active')] }, 'other.custom'));
  assert.equal(snapshot.workoutFormat, 'mixed_conditioning');
});

test('values the web does not know are still refused', () => {
  assert.throws(() => normalizeSessionSnapshot(stored('juggling', 'protocol_v1', { steps: [step('active')] }, 'run.custom')));
  assert.throws(() => normalizeSessionSnapshot(stored('cardio', 'protocol_v1', { steps: [step('surge')] }, 'run.custom')));
});
