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

// ─── Shared pieces for the starter library ─────────────────────

type PlanSessions = SakerPlan['sessions'];

function dynamicTarget(tdeeOffset: number, proteinPerLb: number, carbPercentage: number): NutritionTarget {
    return { targetType: 'dynamic', calories: 0, protein: 0, carbs: 0, fat: 0, tdeeOffset, proteinPerLb, carbPercentage };
}

function trainingDayTargets(sessions: PlanSessions, totalDays: number, training: NutritionTarget, rest: NutritionTarget) {
    const trainingDays = new Set<number>(sessions.map((session) => parseInt(session.date, 10)));
    return buildNutritionTargets(trainingDays, totalDays, training, rest);
}

/** `n` sets of `reps` at an effort, e.g. sets(3, 8, 7) → "8 @ RPE 7, 8 @ RPE 7, 8 @ RPE 7". */
function sets(n: number, reps: number | string, rpe?: number): string {
    const one = rpe == null ? String(reps) : `${reps} @ RPE ${rpe}`;
    return Array.from({ length: n }, () => one).join(', ');
}

function lift(name: string, n: number, reps: number | string, rpe: number | undefined, restSeconds: number, note?: string): string {
    return `${name}: ${sets(n, reps, rpe)} [Rest: ${restSeconds}s]${note ? ` — ${note}` : ''}`;
}

const RUNNER_STRENGTH = [
    lift('Goblet Squat', 3, 10, 6, 60),
    lift('Romanian Deadlift', 3, 10, 7, 90),
    lift('Step-Up', 3, 8, 7, 60, 'Each leg'),
    lift('Standing Calf Raise', 3, 15, 7, 45),
    'Side Plank: 30s, 30s, 30s [Rest: 30s] — Each side',
    'Dead Bug: 10, 10, 10 [Rest: 30s] — Slow and controlled',
].join('\n');

// ─── 4. First 5K (8 Weeks) ─────────────────────────────────────
//
// Run-walk to a continuous 5K. Tue / Thu / Sat runs, one short strength day.

function buildFirst5K(): SakerPlan {
    const sessions: PlanSessions = [];
    // [work minutes, repeats, walk seconds] per week; weeks 7-8 run continuously.
    const runWalk: [number, number, number][] = [
        [1, 8, 90], [2, 6, 90], [3, 5, 90], [5, 4, 120], [8, 3, 120], [12, 2, 120],
    ];

    for (let week = 0; week < 8; week++) {
        const offset = week * 7;
        const wk = week + 1;
        const phase = week < 3 ? 'Base' : week < 6 ? 'Build' : 'Peak';

        const runDay = (day: number, label: string) => {
            if (week < runWalk.length) {
                const [work, repeats, walk] = runWalk[week];
                const total = 10 + Math.round((repeats * (work * 60 + walk)) / 60);
                sessions.push(s(offset + day, phase, 'run', total, label, [
                    'Warmup: 5 min brisk walk :Z1',
                    `Run-Walk: ${repeats} × ${work} min @ :Z3 with ${walk}s walk recovery`,
                    'Cooldown: 5 min easy walk :Z1',
                ].join('\n'), `W${wk} — Run the run parts at an easy, steady effort. Walking is part of the plan.`));
                return;
            }
            const minutes = week === 6 ? 20 + (day === 6 ? 5 : 0) : 25;
            sessions.push(s(offset + day, phase, 'run', minutes + 10, label, [
                'Warmup: 5 min brisk walk :Z1',
                `Easy Run: ${minutes} min :Z2 — Slow enough to talk.`,
                'Cooldown: 5 min easy walk :Z1',
            ].join('\n'), `W${wk} — Continuous running. Slow down rather than stop.`));
        };

        runDay(2, 'Run-Walk');
        sessions.push(s(offset + 3, phase, 'strength', 25, 'Strength Basics', [
            lift('Goblet Squat', 2, 10, 6, 60),
            lift('Glute Bridge', 2, 12, 6, 45),
            lift('Step-Up', 2, 8, 6, 45, 'Each leg'),
            'Plank: 30s, 30s [Rest: 30s]',
        ].join('\n'), `W${wk} — Short strength day to keep knees and hips happy.`));
        runDay(4, 'Run-Walk');
        if (week === 7) {
            sessions.push(s(offset + 6, phase, 'run', 45, '5K Day', [
                'Warmup: 10 min brisk walk and easy jog :Z1',
                'Run: 5 km :Z3 — Your first 5K. Start slower than you think.',
                'Cooldown: 5 min easy walk :Z1',
            ].join('\n'), 'W8 — Run 5K. Celebrate it.'));
        } else {
            runDay(6, 'Weekend Run-Walk');
        }
    }

    return {
        name: 'First 5K',
        description: 'Eight weeks from run-walk to running a full 5K. Three short runs a week plus one 25-minute strength day. Built for people starting from zero.',
        sessions,
        phaseSchedule: [{ phase: 'Base', weeks: 3 }, { phase: 'Build', weeks: 3 }, { phase: 'Peak', weeks: 2 }],
        nutritionTargets: trainingDayTargets(sessions, 56, dynamicTarget(0, 0.8, 50), dynamicTarget(-200, 0.8, 40)),
    };
}

// ─── 5. 10K Builder (8 Weeks) ──────────────────────────────────

function build10KBuilder(): SakerPlan {
    const sessions: PlanSessions = [];
    for (let week = 0; week < 8; week++) {
        const offset = week * 7;
        const wk = week + 1;
        const taper = week === 7;
        const phase = week < 3 ? 'Base' : week < 6 ? 'Build' : 'Peak';
        const easy = taper ? 25 : 30 + Math.min(week, 5) * 2;
        const long = taper ? 30 : 45 + Math.min(week, 6) * 5;
        const reps = taper ? 3 : 4 + Math.floor(week / 2);

        sessions.push(s(offset + 1, phase, 'run', easy, 'Easy Run', `Easy Run: ${easy} min :Z2 — Conversational pace.`, `W${wk} — Easy aerobic running.`));
        sessions.push(s(offset + 2, phase, 'strength', 35, 'Runner Strength', RUNNER_STRENGTH, `W${wk} — Strength for durable legs and hips.`));
        sessions.push(s(offset + 3, phase, 'run', 45, week < 3 ? 'Hill Repeats' : 'Intervals', [
            'Warmup: 10 min easy jog :Z2',
            week < 3
                ? `${reps} × 1 min @ :Z4 with 2 min easy jog recovery`
                : `${reps} × 800m @ :Z4 with 2 min easy jog recovery`,
            'Cooldown: 10 min easy jog :Z2',
        ].join('\n'), week < 3 ? `W${wk} — Uphill repeats if you have a hill; strong, not all-out.` : `W${wk} — 10K race effort or a touch faster.`));
        sessions.push(s(offset + 5, phase, 'run', easy, 'Easy Run', `Easy Run: ${easy} min :Z2 — Keep it relaxed.`, `W${wk} — Recovery-paced running.`));
        if (taper) {
            sessions.push(s(offset + 6, phase, 'run', 70, '10K Day', [
                'Warmup: 15 min easy jog :Z2',
                'Run: 10 km :Z3 — Even effort. Pick it up in the last 2 km if you feel good.',
                'Cooldown: 10 min easy walk :Z1',
            ].join('\n'), 'W8 — Run your 10K.'));
        } else {
            sessions.push(s(offset + 6, phase, 'run', long, 'Long Run', `Long Run: ${long} min :Z2 — Steady and easy.`, `W${wk} — The week's longest run.`));
        }
    }

    return {
        name: '10K Builder',
        description: 'Eight weeks to a strong 10K for people who already run 20-30 minutes. Four runs a week (easy, intervals, easy, long) plus one strength day, ending with a 10K.',
        sessions,
        phaseSchedule: [{ phase: 'Base', weeks: 3 }, { phase: 'Build', weeks: 3 }, { phase: 'Peak', weeks: 2 }],
        nutritionTargets: trainingDayTargets(sessions, 56, dynamicTarget(200, 0.9, 55), dynamicTarget(-100, 0.8, 45)),
    };
}

// ─── 6. Half Marathon (12 Weeks) ───────────────────────────────

function buildHalfMarathon(): SakerPlan {
    const sessions: PlanSessions = [];
    const longRuns = [60, 65, 70, 60, 80, 85, 90, 75, 100, 110, 80, 0];
    for (let week = 0; week < 12; week++) {
        const offset = week * 7;
        const wk = week + 1;
        const cutback = week === 3 || week === 7 || week >= 10;
        const phase = week === 3 || week === 7 ? 'Recovery' : week < 4 ? 'Base' : week < 8 ? 'Build' : 'Peak';
        const easy = cutback ? 35 : 40 + Math.min(week, 9) * 2;
        const tempoBlock = cutback ? 15 : 15 + Math.min(week, 9) * 2;

        sessions.push(s(offset + 2, phase, 'run', tempoBlock + 20, 'Tempo Run', [
            'Warmup: 10 min easy jog :Z2',
            `Tempo: ${tempoBlock} min @ :Z3 — Comfortably hard, half marathon effort or a little faster.`,
            'Cooldown: 10 min easy jog :Z2',
        ].join('\n'), `W${wk} — Threshold work.${cutback ? ' Lighter week.' : ''}`));
        sessions.push(s(offset + 3, phase, 'strength', 35, 'Runner Strength', RUNNER_STRENGTH, `W${wk} — Keep strength in the plan; drop a set if legs are heavy.`));
        sessions.push(s(offset + 4, phase, 'run', easy, 'Easy Run', `Easy Run: ${easy} min :Z2 — Conversational pace.`, `W${wk} — Easy miles.`));
        if (week === 11) {
            sessions.push(s(offset + 6, phase, 'run', 150, 'Half Marathon', [
                'Warmup: 10 min easy jog :Z2',
                'Run: 21.1 km :Z3 — Even effort. Fuel every 30-40 minutes.',
                'Cooldown: 10 min easy walk :Z1',
            ].join('\n'), 'W12 — Race day. Trust the training.'));
        } else {
            sessions.push(s(offset + 6, phase, 'run', longRuns[week], 'Long Run', `Long Run: ${longRuns[week]} min :Z2 — Practice fuelling on runs over 75 minutes.`, `W${wk} — Long run.${cutback ? ' Cutback week.' : ''}`));
            sessions.push(s(offset + 7, phase, 'run', 25, 'Recovery Run', 'Easy Run: 25 min :Z2 — Very easy. Walk if needed.', `W${wk} — Shake out the long run.`));
        }
    }

    return {
        name: 'Half Marathon',
        description: 'A 12-week half marathon plan with cutback weeks and a two-week taper. Tempo, easy, long and recovery runs plus one strength day. Ends with race day.',
        sessions,
        phaseSchedule: [
            { phase: 'Base', weeks: 3 }, { phase: 'Recovery', weeks: 1 },
            { phase: 'Build', weeks: 3 }, { phase: 'Recovery', weeks: 1 },
            { phase: 'Peak', weeks: 4 },
        ],
        nutritionTargets: trainingDayTargets(sessions, 84, dynamicTarget(250, 0.9, 60), dynamicTarget(-100, 0.8, 45)),
    };
}

// ─── 7. Beginner Strength (8 Weeks, 3 days) ────────────────────

function buildBeginnerStrength(): SakerPlan {
    const sessions: PlanSessions = [];
    for (let week = 0; week < 8; week++) {
        const offset = week * 7;
        const wk = week + 1;
        const phase = week < 4 ? 'Base' : 'Build';
        const reps = 8 + (week % 4); // 8, 9, 10, 11, then add weight and start again at 8
        const rpe = week < 4 ? 7 : 8;
        const workoutA = [
            lift('Goblet Squat', 3, reps, rpe, 90),
            lift('Dumbbell Bench Press', 3, reps, rpe, 90),
            lift('Seated Cable Row', 3, reps, rpe, 90),
            lift('Glute Bridge', 2, 12, rpe, 60),
            'Plank: 30s, 30s, 30s [Rest: 45s]',
        ].join('\n');
        const workoutB = [
            lift('Romanian Deadlift', 3, reps, rpe, 90),
            lift('Overhead Press', 3, reps, rpe, 90),
            lift('Lat Pulldown', 3, reps, rpe, 90),
            lift('Step-Up', 2, 8, rpe, 60, 'Each leg'),
            'Dead Bug: 8, 8, 8 [Rest: 45s]',
        ].join('\n');
        const aFirst = week % 2 === 0;
        const note = `W${wk} — ${reps} reps per set. When every set feels easy, add a little weight.`;
        sessions.push(s(offset + 1, phase, 'strength', 45, aFirst ? 'Full Body A' : 'Full Body B', aFirst ? workoutA : workoutB, note));
        sessions.push(s(offset + 3, phase, 'strength', 45, aFirst ? 'Full Body B' : 'Full Body A', aFirst ? workoutB : workoutA, note));
        sessions.push(s(offset + 5, phase, 'strength', 45, aFirst ? 'Full Body A' : 'Full Body B', aFirst ? workoutA : workoutB, note));
    }

    return {
        name: 'Beginner Strength',
        description: 'Three 45-minute full-body workouts a week for 8 weeks. Machines and dumbbells, simple rep progression, and a note on when to add weight. Made for your first months in a gym.',
        sessions,
        phaseSchedule: [{ phase: 'Base', weeks: 4 }, { phase: 'Build', weeks: 4 }],
        nutritionTargets: trainingDayTargets(sessions, 56, dynamicTarget(150, 0.9, 45), dynamicTarget(0, 0.8, 40)),
    };
}

// ─── 8. Upper / Lower (8 Weeks, 4 days) ────────────────────────

function buildUpperLower(): SakerPlan {
    const sessions: PlanSessions = [];
    for (let week = 0; week < 8; week++) {
        const offset = week * 7;
        const wk = week + 1;
        const deload = week === 3 || week === 7;
        const phase = deload ? 'Deload' : week < 4 ? 'Base' : 'Build';
        const main = deload ? 2 : 3 + (week >= 4 ? 1 : 0);
        const acc = deload ? 2 : 3;
        const rpe = deload ? 6 : week < 4 ? 7 + (week % 4 === 2 ? 1 : 0) : 8;
        const note = deload ? `W${wk} — Deload: fewer sets, lighter effort. Recover for the next block.` : `W${wk} — Leave 2-3 reps in the tank on every set.`;

        sessions.push(s(offset + 1, phase, 'strength', 60, 'Upper A', [
            lift('Barbell Bench Press', main, 6, rpe, 150),
            lift('Barbell Row', main, 8, rpe, 120),
            lift('Overhead Press', acc, 8, rpe, 90),
            lift('Lat Pulldown', acc, 10, rpe, 90),
            lift('Lateral Raise', acc, 12, rpe, 60),
            lift('Hammer Curl', 2, 12, rpe, 60),
            lift('Tricep Pushdown', 2, 12, rpe, 60),
        ].join('\n'), note));
        sessions.push(s(offset + 2, phase, 'strength', 60, 'Lower A', [
            lift('Barbell Back Squat', main, 6, rpe, 180),
            lift('Romanian Deadlift', acc, 8, rpe, 120),
            lift('Walking Lunge', acc, 10, rpe, 90, 'Each leg'),
            lift('Leg Curl', acc, 12, rpe, 60),
            lift('Standing Calf Raise', 3, 12, rpe, 60),
            'Plank: 45s, 45s, 45s [Rest: 45s]',
        ].join('\n'), note));
        sessions.push(s(offset + 4, phase, 'strength', 60, 'Upper B', [
            lift('Incline Dumbbell Press', main, 10, rpe, 120),
            lift('Pull-Up', main, 8, rpe, 120, 'Use assistance if needed'),
            lift('Arnold Press', acc, 10, rpe, 90),
            lift('Seated Cable Row', acc, 12, rpe, 90),
            lift('Cable Fly', 2, 15, rpe, 60),
            lift('Face Pull', 2, 15, rpe, 60),
        ].join('\n'), note));
        sessions.push(s(offset + 5, phase, 'strength', 60, 'Lower B', [
            lift('Conventional Deadlift', main, 5, rpe, 180),
            lift('Leg Press', acc, 10, rpe, 120),
            lift('Bulgarian Split Squat', acc, 10, rpe, 90, 'Each leg'),
            lift('Leg Extension', 2, 15, rpe, 60),
            lift('Seated Calf Raise', 3, 15, rpe, 60),
            'Pallof Press: 10, 10, 10 [Rest: 45s] — Each side',
        ].join('\n'), note));
    }

    return {
        name: 'Upper / Lower Split',
        description: 'Four lifting days a week for 8 weeks: two upper, two lower. Heavy compound lifts first, accessories after, with a deload in weeks 4 and 8. For lifters with a few months of experience.',
        sessions,
        phaseSchedule: [{ phase: 'Base', weeks: 3 }, { phase: 'Deload', weeks: 1 }, { phase: 'Build', weeks: 3 }, { phase: 'Deload', weeks: 1 }],
        nutritionTargets: trainingDayTargets(sessions, 56, dynamicTarget(250, 1, 50), dynamicTarget(100, 1, 40)),
    };
}

// ─── 9. Lean & Fit (6 Weeks): fat loss ─────────────────────────

function buildLeanAndFit(): SakerPlan {
    const sessions: PlanSessions = [];
    for (let week = 0; week < 6; week++) {
        const offset = week * 7;
        const wk = week + 1;
        const phase = week < 3 ? 'Base' : 'Build';
        const cardio = 30 + week * 5;
        const note = `W${wk} — Keep lifting heavy-ish while eating less; it protects muscle.`;
        sessions.push(s(offset + 1, phase, 'strength', 45, 'Full Body A', [
            lift('Goblet Squat', 3, 10, 7, 90),
            lift('Dumbbell Bench Press', 3, 10, 7, 90),
            lift('Dumbbell Row', 3, 10, 7, 60, 'Each arm'),
            lift('Hip Thrust', 3, 12, 7, 60),
            'Plank: 40s, 40s, 40s [Rest: 30s]',
        ].join('\n'), note));
        sessions.push(s(offset + 2, phase, 'bike', cardio, 'Zone 2 Cardio', `Easy Cardio: ${cardio} min :Z2 — Bike, incline walk or rower. You can talk in full sentences.`, `W${wk} — Easy cardio burns energy without hurting recovery.`));
        sessions.push(s(offset + 3, phase, 'strength', 45, 'Full Body B', [
            lift('Romanian Deadlift', 3, 10, 7, 90),
            lift('Overhead Press', 3, 10, 7, 90),
            lift('Lat Pulldown', 3, 12, 7, 60),
            lift('Walking Lunge', 2, 10, 7, 60, 'Each leg'),
            'Dead Bug: 10, 10, 10 [Rest: 30s]',
        ].join('\n'), note));
        sessions.push(s(offset + 4, phase, 'bike', cardio, 'Zone 2 Cardio', `Easy Cardio: ${cardio} min :Z2 — Bike, incline walk or rower.`, `W${wk} — Easy cardio.`));
        sessions.push(s(offset + 5, phase, 'strength', 45, 'Full Body A', [
            lift('Goblet Squat', 3, 10, 7, 90),
            lift('Dumbbell Bench Press', 3, 10, 7, 90),
            lift('Dumbbell Row', 3, 10, 7, 60, 'Each arm'),
            lift('Hip Thrust', 3, 12, 7, 60),
            'Plank: 40s, 40s, 40s [Rest: 30s]',
        ].join('\n'), note));
        sessions.push(s(offset + 6, phase, 'bike', 20, 'Intervals', [
            'Warmup: 5 min easy spin :Z2',
            `${6 + week} × 30s @ :Z5 with 90s easy spin recovery`,
            'Cooldown: 5 min easy spin :Z1',
        ].join('\n'), `W${wk} — Short and sharp. Bike or rower.`));
    }

    return {
        name: 'Lean & Fit',
        description: 'Six weeks of fat loss that keeps your muscle: three full-body lifts, two easy cardio days and one short interval session a week, with a modest calorie deficit.',
        sessions,
        phaseSchedule: [{ phase: 'Base', weeks: 3 }, { phase: 'Build', weeks: 3 }],
        nutritionTargets: trainingDayTargets(sessions, 42, dynamicTarget(-400, 1, 40), dynamicTarget(-500, 1, 35)),
    };
}

// ─── 10. Busy Week (6 Weeks): 3 × 30 minutes ───────────────────

function buildBusyWeek(): SakerPlan {
    const sessions: PlanSessions = [];
    for (let week = 0; week < 6; week++) {
        const offset = week * 7;
        const wk = week + 1;
        const phase = week < 3 ? 'Base' : 'Build';
        const rounds = week < 3 ? 2 : 3;
        const note = `W${wk} — ${rounds} rounds. Move quickly between exercises; rest after each round.`;
        sessions.push(s(offset + 1, phase, 'strength', 30, '30-Min Full Body', [
            lift('Goblet Squat', rounds, 12, 7, 30),
            lift('Dumbbell Bench Press', rounds, 10, 7, 30),
            lift('Dumbbell Row', rounds, 10, 7, 30, 'Each arm'),
            lift('Walking Lunge', rounds, 10, 7, 30, 'Each leg'),
            'Plank: 30s, 30s, 30s [Rest: 30s]',
        ].join('\n'), note));
        sessions.push(s(offset + 3, phase, 'run', 25, 'Quick Cardio', [
            'Warmup: 5 min easy :Z2',
            `${5 + week} × 1 min @ :Z4 with 1 min easy recovery`,
            'Cooldown: 5 min easy :Z1',
        ].join('\n'), `W${wk} — Run, bike or row. Hard but controlled.`));
        sessions.push(s(offset + 5, phase, 'strength', 30, '30-Min Full Body', [
            lift('Romanian Deadlift', rounds, 10, 7, 30),
            lift('Overhead Press', rounds, 10, 7, 30),
            lift('Lat Pulldown', rounds, 12, 7, 30),
            lift('Step-Up', rounds, 10, 7, 30, 'Each leg'),
            'Dead Bug: 10, 10, 10 [Rest: 30s]',
        ].join('\n'), note));
    }

    return {
        name: 'Busy Week',
        description: 'Three 30-minute sessions a week for 6 weeks: two quick full-body circuits and one short interval session. For weeks when time is the limit.',
        sessions,
        phaseSchedule: [{ phase: 'Base', weeks: 3 }, { phase: 'Build', weeks: 3 }],
        nutritionTargets: trainingDayTargets(sessions, 42, dynamicTarget(0, 0.9, 45), dynamicTarget(-100, 0.8, 40)),
    };
}

// ─── 11. Cycling Base (8 Weeks) ────────────────────────────────

function buildCyclingBase(): SakerPlan {
    const sessions: PlanSessions = [];
    for (let week = 0; week < 8; week++) {
        const offset = week * 7;
        const wk = week + 1;
        const recovery = week === 3 || week === 7;
        const phase = recovery ? 'Recovery' : week < 4 ? 'Base' : 'Build';
        const easy = recovery ? 40 : 45 + Math.min(week, 6) * 5;
        const long = recovery ? 60 : 90 + Math.min(week, 6) * 10;
        const reps = recovery ? 2 : week < 4 ? 3 : 4;

        sessions.push(s(offset + 2, phase, 'bike', 60, 'Threshold Ride', [
            'Warmup: 15 min easy spin :Z2',
            `${reps} × 8 min @ :Z4 with 4 min easy spin recovery`,
            'Cooldown: 10 min easy spin :Z1',
        ].join('\n'), `W${wk} — Steady hard efforts, not all-out.`));
        sessions.push(s(offset + 3, phase, 'strength', 35, 'Rider Strength', [
            lift('Leg Press', 3, 10, 7, 90),
            lift('Romanian Deadlift', 3, 10, 7, 90),
            lift('Bulgarian Split Squat', 2, 8, 7, 60, 'Each leg'),
            'Plank: 45s, 45s, 45s [Rest: 30s]',
            'Side Plank: 30s, 30s [Rest: 30s] — Each side',
        ].join('\n'), `W${wk} — Strength for power and a stable back on the bike.`));
        sessions.push(s(offset + 4, phase, 'bike', easy, 'Endurance Ride', `Easy Ride: ${easy} min :Z2 — Smooth, steady pedalling.`, `W${wk} — Aerobic base.`));
        sessions.push(s(offset + 6, phase, 'bike', long, 'Long Ride', `Long Ride: ${long} min :Z2 — Eat and drink every 30 minutes.`, `W${wk} — Long endurance ride.${recovery ? ' Recovery week: shorter.' : ''}`));
    }

    return {
        name: 'Cycling Base',
        description: 'Eight weeks of indoor or outdoor riding: a threshold session, an endurance ride and a long ride each week, plus one strength day and recovery weeks 4 and 8.',
        sessions,
        phaseSchedule: [{ phase: 'Base', weeks: 3 }, { phase: 'Recovery', weeks: 1 }, { phase: 'Build', weeks: 3 }, { phase: 'Recovery', weeks: 1 }],
        nutritionTargets: trainingDayTargets(sessions, 56, dynamicTarget(300, 0.9, 60), dynamicTarget(-100, 0.8, 45)),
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
    /** Filter chip on the start screen. */
    category: PremadeTemplateCategory;
    build: () => SakerPlan;
}

export type PremadeTemplateCategory = 'hybrid' | 'running' | 'strength' | 'cycling' | 'general';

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
        category: 'hybrid',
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
        category: 'strength',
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
        category: 'running',
        build: buildEnduranceEngine,
    },
    {
        id: 'first-5k',
        name: 'First 5K',
        tagline: 'Run-walk to your first 5K',
        description: 'Three short run-walk sessions a week that build to running 5K without stopping, plus one 25-minute strength day.',
        weeks: 8,
        daysPerWeek: 4,
        tags: ['Running', '5K', 'Beginner'],
        accentColor: '#22C55E',
        icon: 'endurance',
        category: 'running',
        build: buildFirst5K,
    },
    {
        id: '10k-builder',
        name: '10K Builder',
        tagline: 'Easy, intervals, long run, strength',
        description: 'For people who already run 20-30 minutes. Four runs a week and one strength day, ending with a 10K.',
        weeks: 8,
        daysPerWeek: 5,
        tags: ['Running', '10K', 'Intermediate'],
        accentColor: '#10B981',
        icon: 'endurance',
        category: 'running',
        build: build10KBuilder,
    },
    {
        id: 'half-marathon',
        name: 'Half Marathon',
        tagline: '12 weeks with cutbacks and a taper',
        description: 'Tempo, easy, long and recovery runs plus one strength day. Cutback weeks keep you fresh; ends with race day.',
        weeks: 12,
        daysPerWeek: 5,
        tags: ['Running', 'Half Marathon', 'Intermediate'],
        accentColor: '#14B8A6',
        icon: 'endurance',
        category: 'running',
        build: buildHalfMarathon,
    },
    {
        id: 'beginner-strength',
        name: 'Beginner Strength',
        tagline: '3 full-body days, 45 minutes each',
        description: 'Machines and dumbbells, simple rep progression and clear notes on when to add weight. Made for your first months in a gym.',
        weeks: 8,
        daysPerWeek: 3,
        tags: ['Strength', 'Full Body', 'Beginner'],
        accentColor: '#F97316',
        icon: 'strength',
        category: 'strength',
        build: buildBeginnerStrength,
    },
    {
        id: 'upper-lower',
        name: 'Upper / Lower Split',
        tagline: '4 lifting days with deloads',
        description: 'Two upper and two lower days a week. Heavy compound lifts first, accessories after, and a deload in weeks 4 and 8.',
        weeks: 8,
        daysPerWeek: 4,
        tags: ['Strength', 'Hypertrophy', 'Intermediate'],
        accentColor: '#EF4444',
        icon: 'strength',
        category: 'strength',
        build: buildUpperLower,
    },
    {
        id: 'lean-and-fit',
        name: 'Lean & Fit',
        tagline: 'Lose fat, keep muscle',
        description: 'Three full-body lifts, two easy cardio days and one short interval session a week, with a modest calorie deficit.',
        weeks: 6,
        daysPerWeek: 6,
        tags: ['Fat Loss', 'Full Body', 'Zone 2'],
        accentColor: '#EAB308',
        icon: 'hybrid',
        category: 'general',
        build: buildLeanAndFit,
    },
    {
        id: 'busy-week',
        name: 'Busy Week',
        tagline: '3 × 30 minutes',
        description: 'Two quick full-body circuits and one short interval session a week. For weeks when time is the limit.',
        weeks: 6,
        daysPerWeek: 3,
        tags: ['Time-Efficient', 'Full Body', 'Intervals'],
        accentColor: '#A855F7',
        icon: 'hybrid',
        category: 'general',
        build: buildBusyWeek,
    },
    {
        id: 'cycling-base',
        name: 'Cycling Base',
        tagline: 'Threshold, endurance and long rides',
        description: 'Three rides a week (threshold, endurance, long) plus one strength day, with recovery weeks 4 and 8.',
        weeks: 8,
        daysPerWeek: 4,
        tags: ['Cycling', 'Endurance', 'Intermediate'],
        accentColor: '#F59E0B',
        icon: 'endurance',
        category: 'cycling',
        build: buildCyclingBase,
    },
];

const targetKey = (target: NutritionTarget) => [target.targetType, target.calories, target.protein, target.carbs, target.fat,
    target.tdeeOffset, target.proteinPerLb, target.carbPercentage].join('|');

/** Whether every calorie target is still one that a starter plan came with, so the person never chose it. */
export function hasOnlyStarterPlanTargets(targets: Record<string, NutritionTarget>): boolean {
    const keys = new Set(Object.values(targets).map(targetKey));
    return keys.size > 0 && PREMADE_TEMPLATES.some((template) => {
        const starter = new Set(Object.values(template.build().nutritionTargets ?? {}).map(targetKey));
        return [...keys].every((key) => starter.has(key));
    });
}
