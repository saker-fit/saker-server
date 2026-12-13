import type { SakerPlan, NutritionTarget } from './types.ts';

const PREMADE_STRENGTH_LABEL_MAP: Record<string, string> = {
    'Arnold Press': 'Arnold Press — Base — Seated — Dumbbell',
    'Barbell Back Squat': 'Back Squat — Base — Barbell',
    'Barbell Bench Press': 'Bench Press — Base — Supine — Overhand — Barbell',
    'Barbell Curl': 'Barbell Curl — Base — Barbell',
    'Barbell Row': 'Barbell Row — Base — Barbell',
    'Bulgarian Split Squat': 'Squat — Bulgarian Split — Dumbbell',
    'Cable Fly': 'Cable Fly — Base — Cable',
    'Concentration Curl': 'Concentration Curl — Base — Seated — Dumbbell',
    'Conventional Deadlift': 'Deadlift — Conventional — Mixed — Barbell',
    'Dead Bug': 'Dead Bug — Base — Supine — Bodyweight',
    'Dumbbell Bench Press': 'Bench Press — Base — Supine — Neutral — Dumbbell',
    'Dumbbell Row': 'Dumbbell Row — Base — Dumbbell',
    'EZ-Bar Curl': 'EZ Bar Biceps Curl — Base — Barbell',
    'Face Pull': 'Face Pull — Base — Standing — Neutral — Cable',
    'Front Squat': 'Squat — Front — Barbell',
    'Glute Bridge': 'Glute Bridge — Base — Bodyweight',
    'Goblet Squat': 'Squat — Goblet — Dumbbell',
    'Hammer Curl': 'Hammer Curl — Base — Dumbbell',
    'Hip Thrust': 'Hip Thrust — Base — Barbell',
    'Incline Dumbbell Press': 'Bench Press — Incline — Supine — Neutral — Dumbbell',
    'Lat Pulldown': 'Lat Pulldown — Base — Cable',
    'Lateral Raise': 'Lateral Raise — Base — Cable',
    'Leg Curl': 'Lying Leg Curl — Base — Selectorized Machine',
    'Leg Extension': 'Leg Extension — Base — Selectorized Machine',
    'Leg Press': 'Leg Press — Base — Plate-Loaded Machine',
    'Overhead Press': 'Overhead Press — Base — Barbell',
    'Pallof Press': 'Pallof Press — Base — Standing — Cable',
    'Pec Deck': 'Pec Deck — Base — Selectorized Machine',
    'Plank': 'Plank — Base — Prone — Bodyweight',
    'Pull-Up': 'Pull Up — Base — Bodyweight',
    'Reverse Fly': 'Rear Delt Fly — Base — Standing — Dumbbell',
    'Romanian Deadlift': 'Romanian Deadlift — Base — Barbell',
    'Seated Cable Row': 'Seated Row — Base — Seated — Neutral — Cable',
    'Seated Calf Raise': 'Seated Calf Raise — Base — Selectorized Machine',
    'Side Plank': 'Side Plank — Base — Bodyweight',
    'Skull Crusher': 'Skull Crusher — Base — EZ Bar',
    'Standing Calf Raise': 'Standing Calf Raise — Base — Barbell',
    'Step-Up': 'Step Up — Base — Dumbbell',
    'Tricep Pushdown': 'Tricep Pushdown — Base — Cable',
    'Walking Lunge': 'Walking Lunge — Base — Dumbbell',
};

function normalizePremadeStrengthProtocol(protocol: string): string {
    return protocol
        .split('\n')
        .map((line) => {
            const trimmed = line.trim();
            if (!trimmed) return line;
            const colonIndex = trimmed.indexOf(':');
            if (colonIndex <= 0) return line;
            const rawName = trimmed.slice(0, colonIndex).trim();
            const normalizedName = PREMADE_STRENGTH_LABEL_MAP[rawName];
            if (!normalizedName) return line;
            return `${normalizedName}${trimmed.slice(colonIndex)}`;
        })
        .join('\n');
}

// ─── Helper ─────────────────────────────────────────────────────────

/** Build per-day nutrition targets for a plan.
 *  trainingDays = set of relative day numbers that have sessions.
 *  totalDays = total calendar days in the plan.
 *  trainingTarget / restTarget = macros for each type of day.
 */
function buildNutritionTargets(
    trainingDays: Set<number>,
    totalDays: number,
    trainingTarget: NutritionTarget,
    restTarget: NutritionTarget,
): Record<string, NutritionTarget> {
    const targets: Record<string, NutritionTarget> = {};
    for (let d = 1; d <= totalDays; d++) {
        targets[String(d)] = trainingDays.has(d) ? { ...trainingTarget } : { ...restTarget };
    }
    return targets;
}

function s(
    date: number,
    phase: string,
    type: string,
    duration: number,
    exercise: string,
    protocol: string,
    notes: string,
) {
    const normalizedProtocol = type === 'strength' || type.startsWith('Strength:')
        ? normalizePremadeStrengthProtocol(protocol)
        : protocol;

    return {
        date: String(date),
        week: Math.ceil(date / 7),
        phase,
        type,
        duration,
        exercise,
        protocol: normalizedProtocol,
        notes,
    };
}

// ─── 1. The Saker Hybrid Onramp (4 Weeks) ──────────────────────
//
// 3 days Full Body lifting (Mon/Wed/Fri) + 3 runs (Tue easy, Thu tempo, Sat easy)
// All sessions Base phase. Progression: slight load/volume bump each week.

function buildHybridOnramp(): SakerPlan {
    const sessions: SakerPlan['sessions'] = [];

    for (let week = 0; week < 4; week++) {
        const offset = week * 7;
        const wk = week + 1;

        const easyDuration = 25 + week * 5; // 25, 30, 35, 40 min
        const tempoDuration = 25 + week * 3; // 25, 28, 31, 34 min
        const tempoBlockMin = 10 + week * 2;  // 10, 12, 14, 16 min tempo block

        // ─── Day 1 (Mon) — Full Body A — Squat focus ───
        sessions.push(
            s(
                offset + 1,
                'Base',
                'strength',
                55,
                'Full Body A',
                [
                    `Barbell Back Squat: ${3 + week} @ RPE ${7 + Math.min(week, 1)}, ${3 + week} @ RPE ${7 + Math.min(week, 1)}, ${3 + week} @ RPE ${7 + Math.min(week, 1)} [Rest: 120s]`,
                    `Dumbbell Bench Press: ${8 + week} @ RPE 7, ${8 + week} @ RPE 7, ${8 + week} @ RPE 7 [Rest: 90s]`,
                    `Barbell Row: ${8 + week} @ RPE 7, ${8 + week} @ RPE 7, ${8 + week} @ RPE 7 [Rest: 90s]`,
                    `Plank: 30s, 30s, 30s [Rest: 60s] — Hold with neutral spine`,
                ].join('\n'),
                `W${wk} — Full Body A. Focus on bracing and form.`,
            ),
        );

        // ─── Day 2 (Tue) — Easy Run ───
        sessions.push(
            s(
                offset + 2,
                'Base',
                'run',
                easyDuration,
                'Easy Run',
                `Easy Run: ${easyDuration} min :Z2 — Conversational pace. Walk breaks are fine.`,
                `W${wk} — Zone 2 aerobic base. Keep HR in Zone 2.`,
            ),
        );

        // ─── Day 3 (Wed) — Full Body B — Hinge focus ───
        sessions.push(
            s(
                offset + 3,
                'Base',
                'strength',
                55,
                'Full Body B',
                [
                    `Romanian Deadlift: ${8 + week} @ RPE 7, ${8 + week} @ RPE 7, ${8 + week} @ RPE 7 [Rest: 120s]`,
                    `Overhead Press: ${8 + week} @ RPE 7, ${8 + week} @ RPE 7, ${8 + week} @ RPE 7 [Rest: 90s]`,
                    `Lat Pulldown: ${10 + week} @ RPE 7, ${10 + week} @ RPE 7, ${10 + week} @ RPE 7 [Rest: 90s]`,
                    `Dead Bug: 10, 10, 10 [Rest: 60s] — Slow and controlled`,
                ].join('\n'),
                `W${wk} — Full Body B. Hinge pattern day.`,
            ),
        );

        // ─── Day 4 (Thu) — Tempo Run ───
        sessions.push(
            s(
                offset + 4,
                'Base',
                'run',
                tempoDuration,
                'Tempo Run',
                [
                    `Warmup: 8 min easy jog :Z2`,
                    `Tempo: ${tempoBlockMin} min @ :Z3 — Comfortably hard. You can speak in short phrases.`,
                    `Cooldown: ${tempoDuration - tempoBlockMin - 8} min easy jog :Z2`,
                ].join('\n'),
                `W${wk} — Tempo run. Build lactate threshold. Controlled effort, not a race.`,
            ),
        );

        // ─── Day 5 (Fri) — Full Body C — Unilateral focus ───
        sessions.push(
            s(
                offset + 5,
                'Base',
                'strength',
                55,
                'Full Body C',
                [
                    `Bulgarian Split Squat: ${8 + week} @ RPE 7, ${8 + week} @ RPE 7, ${8 + week} @ RPE 7 [Rest: 90s]`,
                    `Incline Dumbbell Press: ${10 + week} @ RPE 7, ${10 + week} @ RPE 7, ${10 + week} @ RPE 7 [Rest: 90s]`,
                    `Seated Cable Row: ${10 + week} @ RPE 7, ${10 + week} @ RPE 7, ${10 + week} @ RPE 7 [Rest: 90s]`,
                    `Pallof Press: 10, 10, 10 [Rest: 60s] — Anti-rotation core work`,
                ].join('\n'),
                `W${wk} — Full Body C. Unilateral emphasis.`,
            ),
        );

        // ─── Day 6 (Sat) — Easy Run (longer) ───
        sessions.push(
            s(
                offset + 6,
                'Base',
                'run',
                easyDuration + 10,
                'Easy Run',
                `Easy Run: ${easyDuration + 10} min :Z2 — Weekend long-ish run. Stay conversational.`,
                `W${wk} — Longer Zone 2 effort to close the week. Walk breaks encouraged.`,
            ),
        );

        // Day 7 (Sun) — REST
    }

    // Build nutrition targets: 6 training days (Mon-Sat), Sun rest
    const trainingDays = new Set<number>();
    for (const sess of sessions) trainingDays.add(parseInt(sess.date));
    const nutritionTargets = buildNutritionTargets(
        trainingDays, 28,
        { targetType: 'dynamic', calories: 0, protein: 0, carbs: 0, fat: 0, tdeeOffset: 200, proteinPerLb: 1, carbPercentage: 55 },
        { targetType: 'dynamic', calories: 0, protein: 0, carbs: 0, fat: 0, tdeeOffset: -200, proteinPerLb: 0.8, carbPercentage: 40 },
    );

    return {
        name: 'Saker Hybrid Onramp',
        description:
            'A 4-week balanced introduction to hybrid training. 3 days of foundational full-body lifting, 2 easy runs, and 1 tempo run per week. Perfect for building consistency and getting comfortable logging both strength and cardio.',
        sessions,
        phaseSchedule: [{ phase: 'Base', weeks: 4 }],
        nutritionTargets,
    };
}

// ─── 2. The Tactical PPL Baseline (8 Weeks) ────────────────────
//
// Rotating PPL/rest cycle: Push, Pull, Legs, Rest, Push, Pull, Legs, Rest
// 8-day cycle mapped across 56 calendar days (8 weeks).
// Z2 cardio finishers 3× per cycle on Push + Legs days.
// Phase: Base W1-4, Build W5-8. Progressive overload via RPE.

function buildTacticalPPL(): SakerPlan {
    const sessions: SakerPlan['sessions'] = [];
    const totalDays = 56; // 8 weeks

    // The 8-day repeating cycle
    const cycle: ('push' | 'pull' | 'legs' | 'rest')[] = [
        'push', 'pull', 'legs', 'rest', 'push', 'pull', 'legs', 'rest',
    ];

    // Track alternating A/B variants
    let pushCount = 0;
    let pullCount = 0;
    let legsCount = 0;

    for (let day = 1; day <= totalDays; day++) {
        const week = Math.ceil(day / 7);
        const phase = week <= 4 ? 'Base' : 'Build';
        const rpeBase = week <= 4 ? 7 : 8;
        const cyclePos = (day - 1) % 8;
        const slot = cycle[cyclePos];

        // Z2 duration progresses: 10-16 min Base, 18-27 min Build
        const weekIdx = week - 1;
        const z2Min = weekIdx < 4 ? 10 + weekIdx * 2 : 18 + (weekIdx - 4) * 3;

        if (slot === 'rest') continue;

        if (slot === 'push') {
            const isA = pushCount % 2 === 0;
            pushCount++;
            if (isA) {
                sessions.push(
                    s(day, phase, 'strength', 65, 'Push A',
                        [
                            `Barbell Bench Press: 5 @ RPE ${rpeBase}, 5 @ RPE ${rpeBase}, 5 @ RPE ${rpeBase}, 5 @ RPE ${rpeBase} [Rest: 180s]`,
                            `Incline Dumbbell Press: 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase} [Rest: 90s]`,
                            `Cable Fly: 12 @ RPE ${rpeBase}, 12 @ RPE ${rpeBase}, 12 @ RPE ${rpeBase} [Rest: 60s]`,
                            `Overhead Press: 8 @ RPE ${rpeBase}, 8 @ RPE ${rpeBase}, 8 @ RPE ${rpeBase} [Rest: 120s]`,
                            `Lateral Raise: 15 @ RPE ${rpeBase}, 15 @ RPE ${rpeBase}, 15 @ RPE ${rpeBase} [Rest: 60s]`,
                            `Tricep Pushdown: 12 @ RPE ${rpeBase}, 12 @ RPE ${rpeBase}, 12 @ RPE ${rpeBase} [Rest: 60s]`,
                        ].join('\n'),
                        `W${week} — Push A. Horizontal press focus. ${phase} phase.`,
                    ),
                );
            } else {
                sessions.push(
                    s(day, phase, 'strength', 60, 'Push B',
                        [
                            `Overhead Press: 5 @ RPE ${rpeBase}, 5 @ RPE ${rpeBase}, 5 @ RPE ${rpeBase}, 5 @ RPE ${rpeBase} [Rest: 180s]`,
                            `Dumbbell Bench Press: 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase} [Rest: 90s]`,
                            `Pec Deck: 12 @ RPE ${rpeBase}, 12 @ RPE ${rpeBase}, 12 @ RPE ${rpeBase} [Rest: 60s]`,
                            `Arnold Press: 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase} [Rest: 90s]`,
                            `Skull Crusher: 12 @ RPE ${rpeBase}, 12 @ RPE ${rpeBase}, 12 @ RPE ${rpeBase} [Rest: 60s]`,
                        ].join('\n'),
                        `W${week} — Push B. Vertical press focus. ${phase} phase.`,
                    ),
                );
            }
            // Z2 finisher on Push days
            sessions.push(
                s(day, phase, 'run', z2Min, 'Zone 2 Finisher',
                    `Easy Cardio: ${z2Min} min :Z2 — Bike, incline walk, or row. Conversational pace.`,
                    `W${week} — Post-lift Zone 2. Keep it easy.`,
                ),
            );
        }

        if (slot === 'pull') {
            const isA = pullCount % 2 === 0;
            pullCount++;
            if (isA) {
                sessions.push(
                    s(day, phase, 'strength', 65, 'Pull A',
                        [
                            `Conventional Deadlift: 5 @ RPE ${rpeBase}, 5 @ RPE ${rpeBase}, 5 @ RPE ${rpeBase} [Rest: 180s]`,
                            `Barbell Row: 8 @ RPE ${rpeBase}, 8 @ RPE ${rpeBase}, 8 @ RPE ${rpeBase} [Rest: 120s]`,
                            `Lat Pulldown: 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase} [Rest: 90s]`,
                            `Face Pull: 15 @ RPE ${rpeBase}, 15 @ RPE ${rpeBase}, 15 @ RPE ${rpeBase} [Rest: 60s]`,
                            `Barbell Curl: 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase} [Rest: 60s]`,
                            `Hammer Curl: 12 @ RPE ${rpeBase}, 12 @ RPE ${rpeBase}, 12 @ RPE ${rpeBase} [Rest: 60s]`,
                        ].join('\n'),
                        `W${week} — Pull A. Deadlift + back volume. ${phase} phase.`,
                    ),
                );
            } else {
                sessions.push(
                    s(day, phase, 'strength', 60, 'Pull B',
                        [
                            `Pull-Up: 8 @ RPE ${rpeBase}, 8 @ RPE ${rpeBase}, 8 @ RPE ${rpeBase} [Rest: 120s] — Add weight if bodyweight is easy`,
                            `Seated Cable Row: 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase} [Rest: 90s]`,
                            `Dumbbell Row: 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase} [Rest: 90s]`,
                            `Reverse Fly: 15 @ RPE ${rpeBase}, 15 @ RPE ${rpeBase}, 15 @ RPE ${rpeBase} [Rest: 60s]`,
                            `EZ-Bar Curl: 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase} [Rest: 60s]`,
                            `Concentration Curl: 12 @ RPE ${rpeBase}, 12 @ RPE ${rpeBase} [Rest: 60s]`,
                        ].join('\n'),
                        `W${week} — Pull B. Pull-up + rowing volume. ${phase} phase.`,
                    ),
                );
            }
        }

        if (slot === 'legs') {
            const isA = legsCount % 2 === 0;
            legsCount++;
            if (isA) {
                sessions.push(
                    s(day, phase, 'strength', 65, 'Legs A',
                        [
                            `Barbell Back Squat: 5 @ RPE ${rpeBase}, 5 @ RPE ${rpeBase}, 5 @ RPE ${rpeBase}, 5 @ RPE ${rpeBase} [Rest: 180s]`,
                            `Leg Press: 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase} [Rest: 120s]`,
                            `Romanian Deadlift: 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase} [Rest: 90s]`,
                            `Leg Curl: 12 @ RPE ${rpeBase}, 12 @ RPE ${rpeBase}, 12 @ RPE ${rpeBase} [Rest: 60s]`,
                            `Standing Calf Raise: 15 @ RPE ${rpeBase}, 15 @ RPE ${rpeBase}, 15 @ RPE ${rpeBase}, 15 @ RPE ${rpeBase} [Rest: 60s]`,
                        ].join('\n'),
                        `W${week} — Legs A. Squat focus + posterior chain. ${phase} phase.`,
                    ),
                );
            } else {
                sessions.push(
                    s(day, phase, 'strength', 60, 'Legs B',
                        [
                            `Front Squat: 8 @ RPE ${rpeBase}, 8 @ RPE ${rpeBase}, 8 @ RPE ${rpeBase} [Rest: 120s]`,
                            `Bulgarian Split Squat: 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase} [Rest: 90s]`,
                            `Leg Extension: 12 @ RPE ${rpeBase}, 12 @ RPE ${rpeBase}, 12 @ RPE ${rpeBase} [Rest: 60s]`,
                            `Leg Curl: 12 @ RPE ${rpeBase}, 12 @ RPE ${rpeBase}, 12 @ RPE ${rpeBase} [Rest: 60s]`,
                            `Hip Thrust: 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase}, 10 @ RPE ${rpeBase} [Rest: 90s]`,
                            `Seated Calf Raise: 15 @ RPE ${rpeBase}, 15 @ RPE ${rpeBase}, 15 @ RPE ${rpeBase}, 15 @ RPE ${rpeBase} [Rest: 60s]`,
                        ].join('\n'),
                        `W${week} — Legs B. Unilateral + hypertrophy focus. ${phase} phase.`,
                    ),
                );
            }
            // Z2 finisher on Legs days
            sessions.push(
                s(day, phase, 'run', z2Min, 'Zone 2 Finisher',
                    `Easy Cardio: ${z2Min} min :Z2 — Bike or incline walk. Flush the legs.`,
                    `W${week} — Post-leg-day Zone 2. Keep it easy.`,
                ),
            );
        }
    }

    // Build nutrition targets: training days vs rest days, slightly higher in Build phase
    const trainingDaysPPL = new Set<number>();
    for (const sess of sessions) trainingDaysPPL.add(parseInt(sess.date));
    const nutritionTargetsPPL: Record<string, NutritionTarget> = {};
    for (let d = 1; d <= 56; d++) {
        const week = Math.ceil(d / 7);
        const isBuild = week > 4;
        if (trainingDaysPPL.has(d)) {
            nutritionTargetsPPL[String(d)] = isBuild
                ? { targetType: 'dynamic', calories: 0, protein: 0, carbs: 0, fat: 0, tdeeOffset: 300, proteinPerLb: 1.1, carbPercentage: 55 }
                : { targetType: 'dynamic', calories: 0, protein: 0, carbs: 0, fat: 0, tdeeOffset: 200, proteinPerLb: 1, carbPercentage: 55 };
        } else {
            nutritionTargetsPPL[String(d)] = isBuild
                ? { targetType: 'dynamic', calories: 0, protein: 0, carbs: 0, fat: 0, tdeeOffset: -100, proteinPerLb: 1, carbPercentage: 40 }
                : { targetType: 'dynamic', calories: 0, protein: 0, carbs: 0, fat: 0, tdeeOffset: -200, proteinPerLb: 0.9, carbPercentage: 40 };
        }
    }

    return {
        name: 'Tactical PPL Baseline',
        description:
            'An 8-week Push/Pull/Legs rotating cycle (3 on, 1 off) with Zone 2 cardio finishers on Push and Legs days. Progressive overload through RPE. Base phase (weeks 1-4) builds volume, Build phase (weeks 5-8) increases intensity.',
        sessions,
        phaseSchedule: [
            { phase: 'Base', weeks: 4 },
            { phase: 'Build', weeks: 4 },
        ],
        nutritionTargets: nutritionTargetsPPL,
    };
}

// ─── 3. The Endurance Engine (8 Weeks) ──────────────────────────
//
// 4 days running (2 easy, 1 interval, 1 long run) + 2 days injury-prevention strength.
// Phase: Base W1-4, Build W5-8. Mileage and intensity progress each block.

function buildEnduranceEngine(): SakerPlan {
    const sessions: SakerPlan['sessions'] = [];

    for (let week = 0; week < 8; week++) {
        const offset = week * 7;
        const wk = week + 1;
        const phase = week < 4 ? 'Base' : 'Build';

        // Weekly mileage / tempo progression
        const easyDuration = week < 4 ? 35 + week * 5 : 45 + (week - 4) * 5; // 35→50→45→60
        const longRunDuration = week < 4 ? 50 + week * 5 : 60 + (week - 4) * 5; // 50→65→60→75
        const intervalReps = week < 4 ? 4 + Math.floor(week / 2) : 5 + Math.floor((week - 4) / 2);

        // Day 1 — Easy Run (Mon)
        sessions.push(
            s(
                offset + 1,
                phase,
                'run',
                easyDuration,
                'Easy Run',
                `Easy Run: ${easyDuration} min :Z2 — Conversational pace. Nasal breathing if possible.`,
                `W${wk} — Aerobic base. Keep it easy. ${phase} phase.`,
            ),
        );

        // Day 2 — Injury Prevention Strength A (Tue)
        sessions.push(
            s(
                offset + 2,
                phase,
                'strength',
                40,
                'Runner Strength A',
                [
                    `Goblet Squat: 12 @ RPE 6, 12 @ RPE 6, 12 @ RPE 6 [Rest: 60s]`,
                    `Romanian Deadlift: 10 @ RPE 7, 10 @ RPE 7, 10 @ RPE 7 [Rest: 90s]`,
                    `Hip Thrust: 12 @ RPE 7, 12 @ RPE 7, 12 @ RPE 7 [Rest: 60s]`,
                    `Standing Calf Raise: 15 @ RPE 7, 15 @ RPE 7, 15 @ RPE 7, 15 @ RPE 7 [Rest: 45s]`,
                    `Side Plank: 30s, 30s, 30s [Rest: 30s] — Each side`,
                    `Dead Bug: 10, 10, 10 [Rest: 30s] — Slow and controlled`,
                ].join('\n'),
                `W${wk} — Runner strength A. Glutes, hamstrings, core stability. Injury prevention focus.`,
            ),
        );

        // Day 3 — Intervals (Wed)
        const intervalDistance = week < 4 ? 400 : 800;
        const intervalUnit = 'm';
        const recoveryTime = week < 4 ? '90s jog' : '2 min jog';
        sessions.push(
            s(
                offset + 3,
                phase,
                'run',
                45,
                'Intervals',
                [
                    `Warmup: 10 min easy jog :Z2`,
                    `${intervalReps} × ${intervalDistance}${intervalUnit} @ :Z4 with ${recoveryTime} recovery`,
                    `Cooldown: 10 min easy jog :Z2`,
                ].join('\n'),
                `W${wk} — Speed work. ${intervalReps}×${intervalDistance}${intervalUnit} repeats. ${phase} phase.`,
            ),
        );

        // Day 4 — Easy Run (Thu)
        sessions.push(
            s(
                offset + 4,
                phase,
                'run',
                easyDuration - 5,
                'Recovery Run',
                `Easy Run: ${easyDuration - 5} min :Z2 — Keep it very easy after yesterday's intervals.`,
                `W${wk} — Recovery run. Shake out the legs. ${phase} phase.`,
            ),
        );

        // Day 5 — Injury Prevention Strength B (Fri)
        sessions.push(
            s(
                offset + 5,
                phase,
                'strength',
                40,
                'Runner Strength B',
                [
                    `Walking Lunge: 10 @ RPE 6, 10 @ RPE 6, 10 @ RPE 6 [Rest: 60s] — Each leg`,
                    `Step-Up: 10 @ RPE 7, 10 @ RPE 7, 10 @ RPE 7 [Rest: 60s] — Each leg`,
                    `Glute Bridge: 15 @ RPE 6, 15 @ RPE 6, 15 @ RPE 6 [Rest: 45s] — Single leg if possible`,
                    `Seated Calf Raise: 15 @ RPE 7, 15 @ RPE 7, 15 @ RPE 7, 15 @ RPE 7 [Rest: 45s]`,
                    `Pallof Press: 10, 10, 10 [Rest: 30s] — Each side`,
                    `Plank: 45s, 45s, 45s [Rest: 30s]`,
                ].join('\n'),
                `W${wk} — Runner strength B. Single-leg stability and ankle resilience.`,
            ),
        );

        // Day 6 — Long Run (Sat)
        sessions.push(
            s(
                offset + 6,
                phase,
                'run',
                longRunDuration,
                'Long Run',
                `Long Run: ${longRunDuration} min :Z2 — Build endurance. Walk breaks are encouraged if needed.`,
                `W${wk} — Long run. Stay in Zone 2. This is your aerobic capstone for the week. ${phase} phase.`,
            ),
        );
    }

    // Build nutrition targets: higher carbs for runners
    const trainingDaysEnd = new Set<number>();
    for (const sess of sessions) trainingDaysEnd.add(parseInt(sess.date));
    const nutritionTargetsEnd = buildNutritionTargets(
        trainingDaysEnd, 56,
        { targetType: 'dynamic', calories: 0, protein: 0, carbs: 0, fat: 0, tdeeOffset: 250, proteinPerLb: 0.9, carbPercentage: 60 },
        { targetType: 'dynamic', calories: 0, protein: 0, carbs: 0, fat: 0, tdeeOffset: -150, proteinPerLb: 0.8, carbPercentage: 45 },
    );

    return {
        name: 'Endurance Engine',
        description:
            'An 8-week runner-focused plan. 4 days of running (easy runs, intervals, and a weekly long run) combined with 2 days of injury-prevention strength training. Base phase builds mileage, Build phase adds intensity.',
        sessions,
        phaseSchedule: [
            { phase: 'Base', weeks: 4 },
            { phase: 'Build', weeks: 4 },
        ],
        nutritionTargets: nutritionTargetsEnd,
    };
}

// ─── Premade Template Metadata ──────────────────────────────────

export interface PremadeTemplate {
    id: string;
    name: string;
    tagline: string;
    description: string;
    weeks: number;
    daysPerWeek: number;
    tags: string[];
    accentColor: string;
    icon: 'hybrid' | 'strength' | 'endurance';
    build: () => SakerPlan;
}

export const PREMADE_TEMPLATES: PremadeTemplate[] = [
    {
        id: 'hybrid-onramp',
        name: 'Saker Hybrid Onramp',
        tagline: 'Lift 3× / Run 3× including tempo work',
        description:
            '3 days full-body lifting + 3 runs per week (2 easy, 1 tempo). A perfect starting point for athletes who want to train both strength and endurance in one plan.',
        weeks: 4,
        daysPerWeek: 6,
        tags: ['Hybrid', 'Full Body', 'Zone 2', 'Tempo', 'Beginner'],
        accentColor: '#3B82F6', // blue
        icon: 'hybrid',
        build: buildHybridOnramp,
    },
    {
        id: 'tactical-ppl',
        name: 'Tactical PPL Baseline',
        tagline: 'PPL / Rest / PPL / Rest rotating cycle',
        description:
            'A rotating Push/Pull/Legs cycle (3 on, 1 off) with Zone 2 cardio finishers on Push and Legs days. Alternating A/B workouts with RPE progression.',
        weeks: 8,
        daysPerWeek: 6,
        tags: ['Strength', 'Hypertrophy', 'PPL', 'Zone 2', 'Rotating'],
        accentColor: '#EF4444', // red
        icon: 'strength',
        build: buildTacticalPPL,
    },
    {
        id: 'endurance-engine',
        name: 'Endurance Engine',
        tagline: 'Runner-focused with injury prevention',
        description:
            '4 days of structured running (easy runs, intervals, long run) paired with 2 days of injury-prevention strength. Built for runners who want to stay healthy.',
        weeks: 8,
        daysPerWeek: 6,
        tags: ['Running', 'Endurance', 'Intervals', 'Injury Prevention'],
        accentColor: '#22C55E', // green
        icon: 'endurance',
        build: buildEnduranceEngine,
    },
];
