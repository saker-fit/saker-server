import test from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeDurationInputToProtocolText,
  parseStrengthProtocol,
  replaceStrengthProtocolLineName,
  serializeParsedStrengthRow,
} from '../../lib/plans/strengthProtocol.ts';

test('strength parser emits lifting rows only for supported syntax and reports unsupported raw lines', () => {
  const parsed = parseStrengthProtocol([
    'Bench Press — Base — Barbell: 5 @ bar, 8 @ 185lb RPE 7 [Rest: 120s]',
    'Unsupported free-text line that should not become a lifting row',
    'Barbell Row — Base — Barbell 2x8 + 1x6',
  ].join('\n'));

  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.issues.length, 1);
  assert.equal(
    parsed.issues[0].rawLine,
    'Unsupported free-text line that should not become a lifting row',
  );
  assert.equal(parsed.rows[0].name, 'Bench Press — Base — Barbell');
  assert.equal(parsed.rows[1].name, 'Barbell Row — Base — Barbell');
});

test('manual replacement rewrites only the exercise identity text and preserves programming payload', () => {
  const originalProtocol = [
    'Unknown Press: 5 @ bar, 8 @ 185lb RPE 7, 8 @ 185lb RPE 7 [Rest: 120s] — keep elbows stacked',
    'Dumbbell Row — Base — Dumbbell: 10 @ 60lb, 10 @ 60lb, 10 @ 60lb [Rest: 90s]',
  ].join('\n');

  const updatedProtocol = replaceStrengthProtocolLineName(
    originalProtocol,
    0,
    'Bench Press — Base — Barbell',
  );

  const reparsed = parseStrengthProtocol(updatedProtocol);

  assert.equal(reparsed.rows.length, 2);
  assert.equal(reparsed.rows[0].name, 'Bench Press — Base — Barbell');
  assert.equal(reparsed.rows[0].restSeconds, 120);
  assert.equal(reparsed.rows[0].notes, 'keep elbows stacked');
  assert.deepEqual(
    reparsed.rows[0].sets.map((set) => ({
      repsText: set.repsText,
      weightText: set.weightText,
      effortType: set.effortType,
      effortText: set.effortText,
    })),
    [
      { repsText: '5', weightText: 'bar', effortType: 'off', effortText: '' },
      { repsText: '8', weightText: '185lb', effortType: 'rpe', effortText: '7' },
      { repsText: '8', weightText: '185lb', effortType: 'rpe', effortText: '7' },
    ],
  );
  assert.equal(reparsed.rows[1].name, 'Dumbbell Row — Base — Dumbbell');
});

test('strength parser supports RIR prescriptions and preserves them on serialization', () => {
  const parsed = parseStrengthProtocol('Bench Press: 5 @ bar, 8 @ 185lb RIR 3 [Rest: 120s]');

  assert.equal(parsed.issues.length, 0);
  assert.equal(parsed.rows[0]?.sets[1]?.effortType, 'rir');
  assert.equal(parsed.rows[0]?.sets[1]?.effortText, '3');
  assert.equal(
    serializeParsedStrengthRow(parsed.rows[0]),
    'Bench Press: 5 @ bar, 8 @ 185lb RIR 3 [Rest: 120s]',
  );
});

test('strength parser rejects mixed RPE and RIR targets inside one exercise row', () => {
  const parsed = parseStrengthProtocol('Bench Press: 5 @ bar RPE 6, 8 @ 185lb RIR 2 [Rest: 120s]');

  assert.equal(parsed.rows.length, 0);
  assert.equal(parsed.issues.length, 1);
  assert.match(parsed.issues[0]?.message || '', /Mixed RPE and RIR targets/);
});

test('strength parser supports explicit duration prescriptions and normalizes mobile-style time input', () => {
  const parsed = parseStrengthProtocol([
    'Plank: 0:45, 90s, 5m [Rest: 30s]',
    'Dead Hang: 1:30 (warmup), 1:00 (drop set), 0:30 (failure) [Rest: 45s]',
  ].join('\n'));

  assert.equal(parsed.issues.length, 0);
  assert.equal(parsed.rows.length, 2);
  assert.deepEqual(
    parsed.rows[0].sets.map((set) => ({
      prescriptionType: set.prescriptionType,
      timeText: set.timeText,
      targetDurationSeconds: set.targetDurationSeconds,
    })),
    [
      { prescriptionType: 'time', timeText: '0:45', targetDurationSeconds: 45 },
      { prescriptionType: 'time', timeText: '1:30', targetDurationSeconds: 90 },
      { prescriptionType: 'time', timeText: '5:00', targetDurationSeconds: 300 },
    ],
  );
  assert.equal(parsed.rows[1].sets[0]?.setType, 'warm-up');
  assert.equal(parsed.rows[1].sets[1]?.setType, 'drop set');
  assert.equal(parsed.rows[1].sets[2]?.setType, 'failure');
  assert.equal(
    serializeParsedStrengthRow(parsed.rows[0]),
    'Plank: 0:45, 1:30, 5:00 [Rest: 30s]',
  );
  assert.equal(
    serializeParsedStrengthRow(parsed.rows[1]),
    'Dead Hang: 1:30 (warm-up), 1:00 (drop set), 0:30 (failure) [Rest: 45s]',
  );
  assert.equal(normalizeDurationInputToProtocolText('130'), '1:30');
});
