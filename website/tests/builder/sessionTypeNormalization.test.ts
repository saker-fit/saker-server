import test from 'node:test';
import assert from 'node:assert/strict';

const {
  normalizeLegacySessionType,
  isGenericWorkoutType,
  getSessionTypeMetaFromLabel,
  GENERIC_WORKOUT_TYPES,
} = await import('../../lib/templates/sessionTypes.ts');

// ─── isGenericWorkoutType ───────────────────────────────────────

test('isGenericWorkoutType accepts all canonical generic types', () => {
  for (const t of GENERIC_WORKOUT_TYPES) {
    assert.ok(isGenericWorkoutType(t), `Expected "${t}" to be a generic workout type`);
  }
});

test('isGenericWorkoutType rejects legacy labels', () => {
  assert.ok(!isGenericWorkoutType('Strength: Push'));
  assert.ok(!isGenericWorkoutType('Cardio: Easy Run'));
  assert.ok(!isGenericWorkoutType('Recovery: Active'));
});

// ─── normalizeLegacySessionType ─────────────────────────────────

test('normalizeLegacySessionType passes through generic types', () => {
  const result = normalizeLegacySessionType('strength');
  assert.equal(result.genericType, 'strength');
  assert.equal(result.title, '');
});

test('normalizeLegacySessionType maps strength labels', () => {
  const push = normalizeLegacySessionType('Strength: Push');
  assert.equal(push.genericType, 'strength');
  assert.equal(push.title, 'Push');
  assert.equal(push.sessionIntent, 'strength');

  const fullBody = normalizeLegacySessionType('Strength: Full Body');
  assert.equal(fullBody.genericType, 'strength');
  assert.equal(fullBody.title, 'Full Body');
});

test('normalizeLegacySessionType maps cardio labels', () => {
  const easyRun = normalizeLegacySessionType('Cardio: Easy Run');
  assert.equal(easyRun.genericType, 'run');
  assert.equal(easyRun.title, 'Easy Run');

  const bike = normalizeLegacySessionType('Cardio: Bike');
  assert.equal(bike.genericType, 'bike');

  const swim = normalizeLegacySessionType('Cardio: Swim');
  assert.equal(swim.genericType, 'swim');
});

test('normalizeLegacySessionType maps hybrid labels', () => {
  const ruck = normalizeLegacySessionType('Hybrid: Ruck');
  assert.equal(ruck.genericType, 'ruck');

  const functional = normalizeLegacySessionType('Hybrid: Functional');
  assert.equal(functional.genericType, 'functional');
});

test('normalizeLegacySessionType maps recovery labels to rest', () => {
  const active = normalizeLegacySessionType('Recovery: Active');
  assert.equal(active.genericType, 'rest');
  assert.equal(active.sessionIntent, 'recovery_active');

  const mobility = normalizeLegacySessionType('Recovery: Mobility');
  assert.equal(mobility.genericType, 'mobility');
});

test('normalizeLegacySessionType handles unknown colon-separated labels', () => {
  const result = normalizeLegacySessionType('Custom: Something');
  assert.equal(result.genericType, 'rest');
  assert.equal(result.title, 'Something');
});

test('normalizeLegacySessionType handles unknown single words', () => {
  const result = normalizeLegacySessionType('Yoga');
  assert.equal(result.genericType, 'rest');
  assert.equal(result.title, 'Yoga');
});

// ─── getSessionTypeMetaFromLabel with generic types ─────────────

test('getSessionTypeMetaFromLabel resolves generic type strings to catalog entries', () => {
  const strengthMeta = getSessionTypeMetaFromLabel('strength');
  assert.equal(strengthMeta.key, 'strength.full_body');
  assert.equal(strengthMeta.genericWorkoutType, 'strength');

  const runMeta = getSessionTypeMetaFromLabel('run');
  assert.equal(runMeta.key, 'run.easy');
  assert.equal(runMeta.genericWorkoutType, 'run');

  const bikeMeta = getSessionTypeMetaFromLabel('bike');
  assert.equal(bikeMeta.key, 'bike.endurance');
  assert.equal(bikeMeta.genericWorkoutType, 'bike');
});

test('getSessionTypeMetaFromLabel still resolves legacy labels', () => {
  const meta = getSessionTypeMetaFromLabel('Strength: Push');
  assert.equal(meta.key, 'strength.push');
  assert.equal(meta.genericWorkoutType, 'strength');
});
