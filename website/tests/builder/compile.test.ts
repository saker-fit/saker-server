import test from 'node:test';
import assert from 'node:assert/strict';

import type { Session } from '../../builder/types.ts';
import { buildApprovedExerciseCatalog } from '../../lib/exercises/approvedCatalog.ts';
import { compileBuilderPlan, validateCompiledPlanForPublish } from '../../lib/plans/builderCompile.ts';
import { replaceStrengthProtocolLineName } from '../../lib/plans/strengthProtocol.ts';

function buildSession(overrides: Partial<Session>): Session {
  return {
    id: overrides.id ?? 'session-1',
    date: overrides.date ?? '1',
    week: overrides.week ?? 1,
    phase: overrides.phase ?? 'Base',
    type: overrides.type ?? 'Strength: Full Body',
    duration: overrides.duration ?? 60,
    exercise: overrides.exercise ?? 'Full Body',
    protocol: overrides.protocol ?? '',
    notes: overrides.notes ?? '',
  };
}

function buildBenchSelection(sourceType: 'official' | 'user', sourceId: string) {
  return {
    lineIndex: 0,
    sourceType,
    sourceId,
    slug: null,
    displayLabel: 'Bench Press',
    equipmentLabel: 'Barbell',
    deterministicLabel: 'Bench Press — Base — Barbell',
    loggedMetrics: [],
    canonical_name: 'Bench Press',
    variation: 'Base',
    position: null,
    grip: null,
    equipment: 'Barbell',
  };
}

function buildBenchCatalog() {
  return buildApprovedExerciseCatalog({
    officialExercises: [
      {
        id: 'official-bench',
        canonical_name: 'Bench Press',
        variation: 'Base',
        equipment: 'Barbell',
      },
    ],
    userExercises: [],
  });
}

function getPublishIssuesForProtocol(protocol: string) {
  const result = compileBuilderPlan({
    sessions: [
      buildSession({
        id: 'session-publish-validation',
        protocol,
      }),
    ],
    approvedCatalog: buildBenchCatalog(),
  });

  assert.equal(result.status, 'ok');
  return validateCompiledPlanForPublish({
    draft: result.draft,
    compiledSessions: result.compiledPlan.sessions,
  });
}

function getPublishIssuesForWorkoutStep(
  protocol: string,
  mutateSteps: (steps: any[]) => void,
  overrides: Partial<Session> = {},
) {
  const result = compileBuilderPlan({
    sessions: [
      buildSession({
        id: 'session-step-validation',
        type: 'run',
        workoutFormat: 'cardio',
        sessionTypeKey: 'run.easy',
        sessionTypeLabel: 'Cardio: Easy Run',
        exercise: 'Easy Run',
        protocol,
        ...overrides,
      }),
    ],
  });

  assert.equal(result.status, 'ok');
  mutateSteps(result.compiledPlan.sessions[0].stepRows as any[]);
  return validateCompiledPlanForPublish({
    draft: result.draft,
    compiledSessions: result.compiledPlan.sessions,
  });
}

test('compile requires auth-backed catalog resolution for parsed strength rows', () => {
  const result = compileBuilderPlan({
    sessions: [
      buildSession({
        protocol: 'Bench Press — Base — Barbell: 5 @ bar, 8 @ 185lb RPE 7 [Rest: 120s]',
      }),
    ],
  });

  assert.equal(result.status, 'auth_required');
  assert.equal(result.issues[0].kind, 'auth_required_for_resolution');
});

test('compile returns review state when an exact lifting match is not found', () => {
  const approvedCatalog = buildApprovedExerciseCatalog({
    officialExercises: [
      {
        id: 'official-bench',
        canonical_name: 'Bench Press',
        variation: 'Base',
        equipment: 'Barbell',
      },
    ],
    userExercises: [],
  });

  const result = compileBuilderPlan({
    sessions: [
      buildSession({
        protocol: 'Unknown Exercise: 10, 10, 10 [Rest: 60s]',
      }),
    ],
    approvedCatalog,
  });

  assert.equal(result.status, 'review');
  assert.equal(result.issues[0].kind, 'unresolved_not_found');
});

test('selected id-backed lifting rows survive compile without falling back to ambiguous text resolution', () => {
  const approvedCatalog = buildApprovedExerciseCatalog({
    officialExercises: [
      {
        id: 'official-bench',
        canonical_name: 'Bench Press',
        variation: 'Base',
        equipment: 'Barbell',
      },
    ],
    userExercises: [
      {
        id: 'user-bench',
        canonical_name: 'Bench Press',
        variation: 'Base',
        equipment: 'Barbell',
      },
    ],
  });

  const ambiguousWithoutSelection = compileBuilderPlan({
    sessions: [
      buildSession({
        id: 'session-ambiguous',
        protocol: 'Bench Press (Barbell): 5 @ bar, 8 @ 185lb RPE 7 [Rest: 120s]',
      }),
    ],
    approvedCatalog,
  });

  assert.equal(ambiguousWithoutSelection.status, 'review');
  assert.equal(ambiguousWithoutSelection.issues[0].kind, 'unresolved_ambiguous');

  const resolvedWithSelection = compileBuilderPlan({
    sessions: [
      buildSession({
        id: 'session-ambiguous',
        protocol: 'Bench Press: 5 @ bar, 8 @ 185lb RPE 7 [Rest: 120s]',
      }),
    ],
    approvedCatalog,
    selectionsBySession: {
      'session-ambiguous': [
        buildBenchSelection('user', 'user-bench'),
      ],
    },
  });

  assert.equal(resolvedWithSelection.status, 'ok');
  assert.equal(
    resolvedWithSelection.compiledPlan.sessions[0].liftingRows[0].sourceType,
    'user',
  );
  assert.equal(
    resolvedWithSelection.compiledPlan.sessions[0].liftingRows[0].sourceId,
    'user-bench',
  );
});

test('manual replacement preserves order, rest, notes, and set prescriptions', () => {
  const approvedCatalog = buildApprovedExerciseCatalog({
    officialExercises: [
      {
        id: 'official-bench',
        canonical_name: 'Bench Press',
        variation: 'Base',
        equipment: 'Barbell',
      },
    ],
    userExercises: [],
  });

  const replacedProtocol = replaceStrengthProtocolLineName(
    [
      'Unknown Press: 5 @ bar, 8 @ 185lb RPE 7, 8 @ 185lb RPE 7 [Rest: 120s] — keep elbows stacked',
      'Dumbbell Row — Base — Dumbbell: 10 @ 60lb, 10 @ 60lb [Rest: 90s]',
    ].join('\n'),
    0,
    'Bench Press — Base — Barbell',
  );

  const result = compileBuilderPlan({
    sessions: [
      buildSession({
        id: 'session-replaced',
        protocol: replacedProtocol,
      }),
    ],
    approvedCatalog,
    selectionsBySession: {
      'session-replaced': [
        buildBenchSelection('official', 'official-bench'),
      ],
    },
  });

  assert.equal(result.status, 'review');
  assert.equal(result.issues[0].kind, 'unresolved_not_found');

  const resolvedOnlyFirstRow = compileBuilderPlan({
    sessions: [
      buildSession({
        id: 'session-replaced',
        protocol: 'Bench Press (Barbell): 5 @ bar, 8 @ 185lb RPE 7, 8 @ 185lb RPE 7 [Rest: 120s] — keep elbows stacked',
      }),
    ],
    approvedCatalog,
    selectionsBySession: {
      'session-replaced': [
        buildBenchSelection('official', 'official-bench'),
      ],
    },
  });

  assert.equal(resolvedOnlyFirstRow.status, 'ok');
  assert.deepEqual(resolvedOnlyFirstRow.compiledPlan.sessions[0].liftingRows[0], {
    sessionId: 'session-replaced',
    lineIndex: 0,
    originalName: 'Bench Press (Barbell)',
    sourceType: 'official',
    sourceId: 'official-bench',
    displayLabel: 'Bench Press',
    equipmentLabel: 'Barbell',
    deterministicLabel: 'Bench Press — Base — Barbell',
    loggedMetrics: [],
    canonical_name: 'Bench Press',
    variation: 'Base',
    position: null,
    grip: null,
    equipment: 'Barbell',
    orderIndex: 0,
    restTimerSeconds: 120,
    warmupRestTimerSeconds: 60,
    targetSets: 3,
    targetReps: 5,
    notes: 'keep elbows stacked',
    sets: [
      { setNumber: 1, prescriptionType: 'reps', effortMode: 'off', targetReps: 5, targetRepsMax: null, targetWeightKg: 20.4117, targetRpe: null, targetRir: null, timeText: '', targetDurationSeconds: null, setType: 'working set' },
      { setNumber: 2, prescriptionType: 'reps', effortMode: 'rpe', targetReps: 8, targetRepsMax: null, targetWeightKg: 83.9147, targetRpe: 7, targetRir: null, timeText: '', targetDurationSeconds: null, setType: 'working set' },
      { setNumber: 3, prescriptionType: 'reps', effortMode: 'rpe', targetReps: 8, targetRepsMax: null, targetWeightKg: 83.9147, targetRpe: 7, targetRir: null, timeText: '', targetDurationSeconds: null, setType: 'working set' },
    ],
  });
});

test('RIR strength rows compile into targetRir-backed set rows', () => {
  const approvedCatalog = buildApprovedExerciseCatalog({
    officialExercises: [
      {
        id: 'official-bench',
        canonical_name: 'Bench Press',
        variation: 'Base',
        equipment: 'Barbell',
      },
    ],
    userExercises: [],
  });

  const result = compileBuilderPlan({
    sessions: [
      buildSession({
        id: 'session-rir',
        protocol: 'Bench Press: 5 @ bar, 8 @ 185lb RIR 3 [Rest: 120s]',
      }),
    ],
    approvedCatalog,
    selectionsBySession: {
      'session-rir': [
        buildBenchSelection('official', 'official-bench'),
      ],
    },
  });

  assert.equal(result.status, 'ok');
  assert.deepEqual(
    result.compiledPlan.sessions[0].liftingRows[0].sets,
    [
      { setNumber: 1, prescriptionType: 'reps', effortMode: 'off', targetReps: 5, targetRepsMax: null, targetWeightKg: 20.4117, targetRpe: null, targetRir: null, timeText: '', targetDurationSeconds: null, setType: 'working set' },
      { setNumber: 2, prescriptionType: 'reps', effortMode: 'rir', targetReps: 8, targetRepsMax: null, targetWeightKg: 83.9147, targetRpe: null, targetRir: 3, timeText: '', targetDurationSeconds: null, setType: 'working set' },
    ],
  );
});

test('publish validation blocks RPE values outside the device-supported range', () => {
  const issues = getPublishIssuesForProtocol('Bench Press: 8 @ 185lb RPE 11 [Rest: 120s]');

  assert.equal(issues.length, 1);
  assert.equal(issues[0]?.kind, 'lifting_set_invalid_value');
  assert.equal(issues[0]?.field, 'rpe');
  assert.equal(issues[0]?.setNumber, 1);
  assert.equal(issues[0]?.exerciseName, 'Bench Press');
  assert.match(issues[0]?.message || '', /RPE must be between 0 and 10/);
});

test('publish validation blocks RIR values outside the device-supported range', () => {
  const issues = getPublishIssuesForProtocol('Bench Press: 8 @ 185lb RIR 11 [Rest: 120s]');

  assert.equal(issues.length, 1);
  assert.equal(issues[0]?.kind, 'lifting_set_invalid_value');
  assert.equal(issues[0]?.field, 'rir');
  assert.equal(issues[0]?.setNumber, 1);
  assert.match(issues[0]?.message || '', /RIR must be between 0 and 10/);
});

test('publish validation blocks non-numeric effort targets', () => {
  const issues = getPublishIssuesForProtocol('Bench Press: 8 @ 185lb RPE hard [Rest: 120s]');

  assert.equal(issues.length, 1);
  assert.equal(issues[0]?.kind, 'lifting_set_invalid_value');
  assert.equal(issues[0]?.rawValue, 'hard');
  assert.match(issues[0]?.message || '', /RPE must be a number from 0 to 10/);
});

test('publish validation allows valid RPE and RIR targets', () => {
  assert.deepEqual(
    getPublishIssuesForProtocol('Bench Press: 8 @ 185lb RPE 8.5 [Rest: 120s]'),
    [],
  );
  assert.deepEqual(
    getPublishIssuesForProtocol('Bench Press: 8 @ 185lb RIR 3 [Rest: 120s]'),
    [],
  );
});

test('duration-only exercises compile into time-based planned workout sets without collapsing into strength metrics', () => {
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

  const result = compileBuilderPlan({
    sessions: [
      buildSession({
        id: 'session-duration',
        protocol: 'Plank: 0:45, 90s, 5m [Rest: 30s]',
      }),
    ],
    approvedCatalog,
  });

  assert.equal(result.status, 'ok');
  assert.deepEqual(result.compiledPlan.sessions[0].liftingRows[0], {
    sessionId: 'session-duration',
    lineIndex: 0,
    originalName: 'Plank',
    sourceType: 'official',
    sourceId: 'official-plank',
    displayLabel: 'Plank',
    equipmentLabel: 'Bodyweight',
    deterministicLabel: 'Plank — Bodyweight',
    loggedMetrics: ['time'],
    canonical_name: 'Plank',
    variation: null,
    position: null,
    grip: null,
    equipment: 'Bodyweight',
    orderIndex: 0,
    restTimerSeconds: 30,
    warmupRestTimerSeconds: 60,
    targetSets: 3,
    targetReps: 0,
    notes: '',
    sets: [
      { setNumber: 1, prescriptionType: 'time', effortMode: 'off', targetReps: 0, targetRepsMax: null, targetWeightKg: 0, targetRpe: null, targetRir: null, timeText: '0:45', targetDurationSeconds: 45, setType: 'working set' },
      { setNumber: 2, prescriptionType: 'time', effortMode: 'off', targetReps: 0, targetRepsMax: null, targetWeightKg: 0, targetRpe: null, targetRir: null, timeText: '1:30', targetDurationSeconds: 90, setType: 'working set' },
      { setNumber: 3, prescriptionType: 'time', effortMode: 'off', targetReps: 0, targetRepsMax: null, targetWeightKg: 0, targetRpe: null, targetRir: null, timeText: '5:00', targetDurationSeconds: 300, setType: 'working set' },
    ],
  });
});

test('duration-only exercises with rep-style syntax return a blocking metric mismatch review issue', () => {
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

  const result = compileBuilderPlan({
    sessions: [
      buildSession({
        id: 'session-duration-mismatch',
        protocol: 'Plank: 30, 30, 30 [Rest: 30s]',
      }),
    ],
    approvedCatalog,
  });

  assert.equal(result.status, 'review');
  assert.equal(result.issues[0]?.kind, 'strength_metric_mismatch');
  assert.match(result.issues[0]?.message || '', /Plank is duration-only; use time sets such as 0:30 or 30s\./);
});

test('mixed RPE and RIR rows fall back to parse-error review instead of compiling', () => {
  const approvedCatalog = buildApprovedExerciseCatalog({
    officialExercises: [
      {
        id: 'official-bench',
        canonical_name: 'Bench Press',
        variation: 'Base',
        equipment: 'Barbell',
      },
    ],
    userExercises: [],
  });

  const result = compileBuilderPlan({
    sessions: [
      buildSession({
        id: 'session-mixed-effort',
        protocol: 'Bench Press: 5 @ bar RPE 6, 8 @ 185lb RIR 2 [Rest: 120s]',
      }),
    ],
    approvedCatalog,
  });

  assert.equal(result.status, 'review');
  assert.equal(result.issues[0]?.kind, 'strength_parse_error');
  assert.match(result.issues[0]?.message || '', /Mixed RPE and RIR targets/);
});

test('clean display labels compile to deterministic source-backed lifting rows', () => {
  const approvedCatalog = buildApprovedExerciseCatalog({
    officialExercises: [
      {
        id: 'official-decline-bench',
        canonical_name: 'Bench Press',
        variation: 'Decline',
        equipment: 'Barbell',
      },
    ],
    userExercises: [],
  });

  const result = compileBuilderPlan({
    sessions: [
      buildSession({
        id: 'session-clean-display',
        protocol: 'Decline Bench Press (Barbell): 8 @ 135lb, 8 @ 135lb [Rest: 90s]',
      }),
    ],
    approvedCatalog,
  });

  assert.equal(result.status, 'ok');
  assert.equal(
    result.compiledPlan.sessions[0].liftingRows[0].originalName,
    'Decline Bench Press (Barbell)',
  );
  assert.equal(
    result.compiledPlan.sessions[0].liftingRows[0].deterministicLabel,
    'Bench Press — Decline — Barbell',
  );
  assert.equal(
    result.compiledPlan.sessions[0].liftingRows[0].sourceId,
    'official-decline-bench',
  );
});

test('publish validation blocks invalid workout step distance units', () => {
  const issues = getPublishIssuesForWorkoutStep('Work: 400m @ Z2', (steps) => {
    steps[0].distanceUnit = 'ft';
  });

  assert.ok(issues.some((issue) => (
    issue.kind === 'workout_step_invalid_value'
    && issue.field === 'distance_unit'
    && /mi, km, m, or yd/i.test(issue.message)
  )));
});

test('publish validation blocks non-positive workout step duration and distance values', () => {
  const timeIssues = getPublishIssuesForWorkoutStep('Work: 0:00 @ Z2', () => {});
  assert.ok(timeIssues.some((issue) => (
    issue.kind === 'workout_step_invalid_value'
    && issue.field === 'duration_value'
    && /greater than zero/i.test(issue.message)
  )));

  const distanceIssues = getPublishIssuesForWorkoutStep('Work: 400m @ Z2', (steps) => {
    steps[0].durationValue = -400;
  });
  assert.ok(distanceIssues.some((issue) => (
    issue.kind === 'workout_step_invalid_value'
    && issue.field === 'duration_value'
    && /greater than zero/i.test(issue.message)
  )));
});

test('publish validation blocks invalid workout step heart-rate zones', () => {
  const issues = getPublishIssuesForWorkoutStep('Work: 5:00 @ Z2', (steps) => {
    steps[0].targetValue = 6;
  });

  assert.ok(issues.some((issue) => (
    issue.kind === 'workout_step_invalid_value'
    && issue.field === 'target_value'
    && /1 to 5/i.test(issue.message)
  )));
});

test('publish validation blocks invalid workout step target ranges', () => {
  const issues = getPublishIssuesForWorkoutStep('Work: 20:00 @ 88-94% FTP', (steps) => {
    steps[0].targetLow = 110;
    steps[0].targetHigh = 90;
  }, {
    type: 'bike',
    sessionTypeKey: 'bike.endurance',
    sessionTypeLabel: 'Cardio: Bike',
    exercise: 'Bike',
  });

  assert.ok(issues.some((issue) => (
    issue.kind === 'workout_step_invalid_value'
    && issue.field === 'target_range'
    && /low value cannot be greater/i.test(issue.message)
  )));
});

test('publish validation blocks invalid workout step repeat count and group values', () => {
  const issues = getPublishIssuesForWorkoutStep('Work: 6 x 0.25mi @ Easy with 2:00 @ Easy recovery', (steps) => {
    steps[0].repeatCount = 0;
    steps[1].repeatGroup = 0;
  });

  assert.ok(issues.some((issue) => (
    issue.kind === 'workout_step_invalid_value'
    && issue.field === 'repeat_count'
    && /1 to 100/i.test(issue.message)
  )));
  assert.ok(issues.some((issue) => (
    issue.kind === 'workout_step_invalid_value'
    && issue.field === 'repeat_group'
    && /positive whole number/i.test(issue.message)
  )));
});

test('non-strength sessions compile to planned workout steps only', () => {
  const result = compileBuilderPlan({
    sessions: [
      buildSession({
        id: 'session-steps',
        type: 'Hybrid: Functional',
        exercise: 'Functional',
        protocol: 'Farmer carry 5 rounds\nSandbag carry 10 minutes\nCooldown walk',
      }),
    ],
  });

  assert.equal(result.status, 'ok');
  assert.equal(result.compiledPlan.sessions[0].liftingRows.length, 0);
  assert.deepEqual(
    result.compiledPlan.sessions[0].stepRows.map((row) => row.description),
    ['Farmer carry 5 rounds', 'Sandbag carry 10 minutes', 'Cooldown walk'],
  );
});

test('run aliases and repeated strides compile to timed repeat workout steps', () => {
  const result = compileBuilderPlan({
    sessions: [
      buildSession({
        id: 'session-run-intervals',
        type: 'run',
        workoutFormat: 'cardio',
        sessionTypeKey: 'run.easy',
        sessionTypeLabel: 'Cardio: Easy Run',
        exercise: 'Run Today',
        protocol: [
          'Warmup: 5:00 @ Z1',
          'Run: 16:00 @ Z2 controlled treadmill or outdoor',
          'Strides: 4 x 0:20 relaxed fast with 1:40 easy between',
          'Cooldown: 5:00 @ Z1',
        ].join('\n'),
      }),
    ],
  });

  assert.equal(result.status, 'ok');
  const steps = result.compiledPlan.sessions[0].stepRows;
  assert.equal(steps.length, 6);
  assert.deepEqual(
    steps.map((step) => [
      step.stepType,
      step.durationType,
      step.durationValue,
      step.targetType,
      step.targetValue,
      step.repeatCount,
      step.repeatGroup,
    ]),
    [
      ['warmup', 'time', 300, 'hr_zone', 1, null, null],
      ['active', 'time', 960, 'hr_zone', 2, null, null],
      ['repeat', 'open', null, 'open', null, 4, 1],
      ['active', 'time', 20, 'open', null, null, 1],
      ['recover', 'time', 100, 'open', null, null, 1],
      ['cooldown', 'time', 300, 'hr_zone', 1, null, null],
    ],
  );
  assert.equal(steps[1].description, 'Work: 16:00 @ Z2');
  assert.equal(steps[2].notes, 'skip_last_recovery');
});

test('bike and swim protocols never compile as lifting rows', () => {
  const result = compileBuilderPlan({
    sessions: [
      buildSession({
        id: 'session-bike',
        type: 'bike',
        workoutFormat: 'cardio',
        sessionTypeKey: 'bike.endurance',
        sessionTypeLabel: 'Cardio: Bike',
        exercise: 'Bike',
        protocol: 'Bike: 60 min @ Z2',
      }),
      buildSession({
        id: 'session-swim',
        type: 'swim',
        workoutFormat: 'cardio',
        sessionTypeKey: 'swim.endurance',
        sessionTypeLabel: 'Cardio: Swim',
        exercise: 'Swim',
        protocol: 'Swim: 45 min @ Easy',
      }),
    ],
  });

  assert.equal(result.status, 'ok');
  assert.deepEqual(result.compiledPlan.sessions.map((session) => session.workoutType), ['bike', 'swim']);
  assert.deepEqual(result.compiledPlan.sessions.map((session) => session.liftingRows.length), [0, 0]);
  assert.deepEqual(result.compiledPlan.sessions.map((session) => session.stepRows.length), [1, 1]);
});

test('bike power targets persist as structured step target ranges', () => {
  const result = compileBuilderPlan({
    sessions: [
      buildSession({
        id: 'session-bike-power',
        type: 'bike',
        workoutFormat: 'cardio',
        sessionTypeKey: 'bike.endurance',
        sessionTypeLabel: 'Cardio: Bike',
        exercise: 'Sweet Spot',
        protocol: 'Work: 20:00 @ 88-94% FTP',
      }),
    ],
  });

  assert.equal(result.status, 'ok');
  const step = result.compiledPlan.sessions[0]?.stepRows[0];
  assert.equal(step?.targetType, 'power');
  assert.equal(step?.targetValue, 91);
  assert.equal(step?.targetLow, 88);
  assert.equal(step?.targetHigh, 94);
});

test('compact run repeats with recovery targets compile to repeat step groups', () => {
  const result = compileBuilderPlan({
    sessions: [
      buildSession({
        id: 'session-run-garmin-repeat',
        type: 'run',
        workoutFormat: 'cardio',
        sessionTypeKey: 'run.intervals',
        sessionTypeLabel: 'Cardio: Intervals',
        exercise: 'Garmin Style Intervals',
        protocol: [
          'Warmup: 5:00 @ Easy',
          'Work: 6 x 0.25mi @ 7:45-8:00/mi with 2:00 @ Easy recovery',
          'Cooldown: 5:00 @ Easy',
        ].join('\n'),
      }),
    ],
  });

  assert.equal(result.status, 'ok');
  const steps = result.compiledPlan.sessions[0].stepRows;
  assert.equal(steps.length, 5);
  assert.deepEqual(
    steps.map((step) => [
      step.stepType,
      step.durationType,
      step.durationValue,
      step.distanceUnit,
      step.repeatCount,
      step.repeatGroup,
      step.description,
      step.notes,
    ]),
    [
      ['warmup', 'time', 300, undefined, null, null, 'Warmup: 5:00 @ Easy', ''],
      ['repeat', 'open', null, undefined, 6, 1, 'Repeat 6x (skip last recovery):', 'skip_last_recovery'],
      ['active', 'distance', 0.25, 'mi', null, 1, 'Work: 0.25mi @ 7:45-8:00/mi', ''],
      ['recover', 'time', 120, undefined, null, 1, 'Recovery: 2:00 @ Easy', ''],
      ['cooldown', 'time', 300, undefined, null, null, 'Cooldown: 5:00 @ Easy', ''],
    ],
  );
});

test('rep ranges like 8-12 compile into a min and a max', async () => {
  const { parseRepTargetText, parseStrengthProtocol } = await import('../../lib/plans/strengthProtocol.ts');
  assert.deepStrictEqual(parseRepTargetText('8-12'), { min: 8, max: 12 });
  assert.deepStrictEqual(parseRepTargetText('8 to 12'), { min: 8, max: 12 });
  assert.deepStrictEqual(parseRepTargetText('10'), { min: 10, max: null });
  assert.strictEqual(parseRepTargetText('12-8'), null);
  assert.strictEqual(parseRepTargetText('8-8'), null);
  const [row] = parseStrengthProtocol('Bench Press: 8-12 @ 135lb, 5').rows;
  assert.strictEqual(row.sets[0].reps, 8);
  assert.strictEqual(row.sets[0].repsMax, 12);
  assert.strictEqual(row.sets[1].repsMax, null);
});
