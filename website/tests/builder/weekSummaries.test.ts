import test from 'node:test';
import assert from 'node:assert/strict';

import { buildWeekSummaries } from '../../builder/weekSummaries.ts';
import type {
  BuilderExerciseSelection,
  NutritionTarget,
  Session,
} from '../../builder/types.ts';

function session(overrides: Partial<Session>): Session {
  const date = overrides.date ?? '1';
  return {
    id: overrides.id ?? `session-${date}-${overrides.type ?? 'base'}`,
    date,
    week: overrides.week ?? Math.ceil(Number.parseInt(date, 10) / 7),
    phase: overrides.phase ?? 'Base',
    type: overrides.type ?? 'Strength: Full Body',
    duration: overrides.duration ?? 0,
    exercise: overrides.exercise ?? 'Session',
    protocol: overrides.protocol ?? '',
    notes: overrides.notes ?? '',
    sessionTypeKey: overrides.sessionTypeKey,
    sessionTypeLabel: overrides.sessionTypeLabel,
    sourceTemplateId: overrides.sourceTemplateId ?? null,
    sourceTemplateVersionId: overrides.sourceTemplateVersionId ?? null,
    sourceTemplateOrigin: overrides.sourceTemplateOrigin ?? null,
    sessionSnapshot: overrides.sessionSnapshot ?? null,
    isDetached: overrides.isDetached ?? true,
    detachedFromTemplateAt: overrides.detachedFromTemplateAt ?? null,
    detachedFromTemplateVersionId: overrides.detachedFromTemplateVersionId ?? null,
  };
}

function staticTarget(calories: number, protein: number, carbs: number, fat: number): NutritionTarget {
  return {
    targetType: 'static',
    calories,
    protein,
    carbs,
    fat,
    tdeeOffset: 0,
    proteinPerLb: 0,
    carbPercentage: 0,
  };
}

function dynamicTarget(tdeeOffset: number): NutritionTarget {
  return {
    targetType: 'dynamic',
    calories: 0,
    protein: 0,
    carbs: 0,
    fat: 0,
    tdeeOffset,
    proteinPerLb: 1,
    carbPercentage: 50,
  };
}

const BENCH_SELECTION: BuilderExerciseSelection = {
  lineIndex: 0,
  sourceType: 'official',
  sourceId: 'bfa1261d-adbd-41aa-8dbe-93c5e012e57d',
  slug: null,
  displayLabel: 'Bench Press',
  equipmentLabel: 'Barbell',
  deterministicLabel: 'Bench Press | Base | Barbell',
  canonical_name: 'Bench Press',
  variation: 'Base',
  position: 'Supine',
  grip: 'Overhand',
  equipment: 'barbell',
};

test('buildWeekSummaries counts working sets, excludes warmups, and keeps week-one deltas empty', () => {
  const summaries = buildWeekSummaries({
    weekCount: 1,
    sessions: [
      session({
        id: 'strength-push',
        date: '1',
        type: 'Strength: Push',
        exercise: 'Push Day',
        duration: 60,
        protocol: 'Bench Press: 5 (warmup), 5, 5, 5 [Rest: 120s]',
      }),
      session({
        id: 'strength-legs',
        date: '3',
        type: 'Strength: Legs',
        exercise: 'Leg Day',
        duration: 60,
        protocol: 'Squat: 5, 5, 5 [Rest: 120s]',
      }),
      session({
        id: 'easy-run',
        date: '5',
        type: 'Cardio: Easy Run',
        exercise: 'Easy Run',
        duration: 40,
        protocol: 'Warmup: 1km @ Z2',
      }),
    ],
  });

  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].strengthSets, 6);
  assert.equal(summaries[0].strengthSetsEstimated, false);
  assert.deepEqual(summaries[0].distribution, {
    upper: 3,
    lower: 3,
    core: 0,
    push: 3,
    pull: 0,
    legs: 3,
  });
  assert.equal(summaries[0].cardioTimeMinutes, 40);
  assert.equal(summaries[0].plannedMinutes, 160);
  assert.equal(summaries[0].deltas.strengthSets, null);
  assert.equal(summaries[0].deltas.cardioTimeMinutes, null);
  assert.equal(summaries[0].deltas.plannedMinutes, null);
  assert.equal(summaries[0].warnings.length, 0);
});

test('buildWeekSummaries uses conservative estimated strength sets when exact set data is unavailable', () => {
  const summaries = buildWeekSummaries({
    weekCount: 1,
    sessions: [
      session({
        id: 'full-body-estimate',
        date: '1',
        type: 'Strength: Full Body',
        exercise: 'Full Body',
        duration: 55,
        protocol: 'Unstructured lifting block',
      }),
    ],
    exerciseSelectionsBySession: {
      'full-body-estimate': [BENCH_SELECTION],
    },
  });

  assert.equal(summaries[0].strengthSets, 3);
  assert.equal(summaries[0].strengthSetsEstimated, true);
  assert.equal(summaries[0].distribution.upper, 3);
  assert.equal(summaries[0].distribution.push, 3);
});

test('buildWeekSummaries flags hard-day streaks and weeks without recovery days', () => {
  const sessions = Array.from({ length: 7 }, (_, index) => session({
    id: `hard-${index + 1}`,
    date: String(index + 1),
    type: 'Strength: Push',
    exercise: `Hard ${index + 1}`,
    duration: 45,
    protocol: 'Bench Press: 5, 5, 5 [Rest: 90s]',
  }));

  const summaries = buildWeekSummaries({
    weekCount: 1,
    sessions,
  });

  const warningMessages = summaries[0].warnings.map((warning) => warning.message);
  assert.ok(warningMessages.includes('Too many hard days in a row.'));
  assert.ok(warningMessages.includes('No rest or recovery day in the week.'));
});

test('buildWeekSummaries computes training deltas and jump warnings week over week', () => {
  const summaries = buildWeekSummaries({
    weekCount: 2,
    sessions: [
      session({
        id: 'week1-strength',
        date: '1',
        type: 'Strength: Push',
        exercise: 'Push',
        duration: 60,
        protocol: 'Bench Press: 5, 5, 5 [Rest: 90s]',
      }),
      session({
        id: 'week1-cardio',
        date: '3',
        type: 'Cardio: Easy Run',
        exercise: 'Easy Run',
        duration: 20,
        protocol: '',
      }),
      session({
        id: 'week2-strength-a',
        date: '8',
        type: 'Strength: Push',
        exercise: 'Push A',
        duration: 60,
        protocol: 'Bench Press: 5, 5, 5, 5, 5, 5 [Rest: 90s]',
      }),
      session({
        id: 'week2-strength-b',
        date: '9',
        type: 'Strength: Legs',
        exercise: 'Legs B',
        duration: 60,
        protocol: 'Squat: 5, 5, 5, 5, 5, 5 [Rest: 90s]',
      }),
      session({
        id: 'week2-cardio',
        date: '10',
        type: 'Cardio: Intervals',
        exercise: 'Intervals',
        duration: 80,
        protocol: 'Work: 400m @ Z5',
      }),
    ],
  });

  assert.equal(summaries[1].deltas.strengthSets, 9);
  assert.equal(summaries[1].deltas.cardioTimeMinutes, 60);
  assert.equal(summaries[1].deltas.plannedMinutes, 120);

  const warningMessages = summaries[1].warnings.map((warning) => warning.message);
  assert.ok(warningMessages.includes('Large week-over-week jump in strength sets.'));
  assert.ok(warningMessages.includes('Large week-over-week jump in cardio time.'));
  assert.ok(warningMessages.includes('Large week-over-week jump in planned minutes.'));
});

test('buildWeekSummaries counts imported run aliases and expanded stride repeats as cardio time', () => {
  const summaries = buildWeekSummaries({
    weekCount: 1,
    sessions: [
      session({
        id: 'run-rebuild',
        date: '1',
        type: 'run',
        sessionTypeKey: 'run.easy',
        sessionTypeLabel: 'Cardio: Easy Run',
        workoutFormat: 'cardio',
        exercise: 'Run Today',
        duration: 0,
        protocol: [
          'Warmup: 5:00 @ Z1',
          'Run: 16:00 @ Z2 controlled treadmill or outdoor',
          'Strides: 4 x 0:20 relaxed fast with 1:40 easy between',
          'Cooldown: 5:00 @ Z1',
        ].join('\n'),
      }),
    ],
  });

  assert.equal(summaries[0].cardioTimeMinutes, 32);
  assert.equal(summaries[0].plannedMinutes, 32);
});

test('buildWeekSummaries derives static nutrition averages and comparable deltas from day targets', () => {
  const nutritionTargets: Record<string, NutritionTarget> = {};
  for (let day = 1; day <= 7; day += 1) {
    nutritionTargets[String(day)] = staticTarget(2200, 180, 210, 65);
  }
  for (let day = 8; day <= 14; day += 1) {
    nutritionTargets[String(day)] = staticTarget(2500, 200, 260, 75);
  }

  const summaries = buildWeekSummaries({
    weekCount: 2,
    sessions: [],
    nutritionTargets,
  });

  assert.equal(summaries[0].nutrition?.calories?.average, 2200);
  assert.equal(summaries[0].nutrition?.protein?.average, 180);
  assert.equal(summaries[0].nutrition?.collapsedChip, 'Nutrition: 2200 kcal | 180P');
  assert.equal(summaries[1].nutrition?.calories?.delta, 300);
  assert.equal(summaries[1].nutrition?.protein?.delta, 20);
  assert.equal(summaries[1].nutrition?.carbs?.delta, 50);
  assert.equal(summaries[1].nutrition?.fat?.delta, 10);
  assert.ok(
    summaries[1].warnings.some((warning) => warning.message === 'Calorie target changed sharply week over week.'),
  );
});

test('buildWeekSummaries limits dynamic nutrition to explicit energy targets', () => {
  const nutritionTargets: Record<string, NutritionTarget> = {};
  for (let day = 1; day <= 7; day += 1) {
    nutritionTargets[String(day)] = dynamicTarget(-500);
  }

  const summaries = buildWeekSummaries({
    weekCount: 1,
    sessions: [],
    nutritionTargets,
  });

  assert.equal(summaries[0].nutrition?.energyTarget?.average, -500);
  assert.equal(summaries[0].nutrition?.energyTarget?.direction, 'deficit');
  assert.equal(summaries[0].nutrition?.collapsedChip, 'Cut: -500 kcal/day');
  assert.equal(summaries[0].nutrition?.calories, undefined);
  assert.equal(summaries[0].nutrition?.protein, undefined);
  assert.equal(summaries[0].nutrition?.carbs, undefined);
  assert.equal(summaries[0].nutrition?.fat, undefined);
});

test('buildWeekSummaries handles mixed and partial nutrition data conservatively', () => {
  const summaries = buildWeekSummaries({
    weekCount: 1,
    sessions: [],
    nutritionTargets: {
      '1': staticTarget(2200, 0, 210, 65),
      '2': staticTarget(2300, 0, 220, 70),
      '3': dynamicTarget(-200),
    },
  });

  assert.equal(summaries[0].nutrition?.calories?.average, 2250);
  assert.equal(summaries[0].nutrition?.protein, undefined);
  assert.equal(summaries[0].nutrition?.energyTarget?.average, -200);
  assert.equal(summaries[0].nutrition?.collapsedChip, null);
  assert.equal(summaries[0].nutrition?.hasPartialData, true);
  assert.ok(summaries[0].nutrition?.partialNote);
  assert.ok(
    summaries[0].warnings.some((warning) => warning.message === 'Protein target missing while calories are present.'),
  );
});

test('buildWeekSummaries warns when a week is missing nutrition between nutrition weeks', () => {
  const summaries = buildWeekSummaries({
    weekCount: 3,
    sessions: [],
    nutritionTargets: {
      '1': staticTarget(2200, 180, 210, 65),
      '15': staticTarget(2400, 190, 250, 70),
    },
  });

  assert.equal(summaries[1].nutrition, undefined);
  assert.ok(
    summaries[1].warnings.some((warning) => warning.message === 'Nutrition targets missing this week.'),
  );
});
