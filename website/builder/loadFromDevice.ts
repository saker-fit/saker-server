import { readAllRowsResponse, readRowsForIdsResponse } from "../lib/data/pagination.ts";
import { reportClientError } from "../lib/security/client-error-report.ts";
import { supabase } from './supabaseClient.ts';
import { buildBuilderExerciseSelection } from './exerciseSelections.ts';
import {
    findApprovedExerciseOptionBySource,
    formatStableExerciseProtocolLabel,
    loadApprovedExerciseCatalog,
    type ApprovedExerciseCatalog,
} from '../lib/exercises/approvedCatalog.ts';
import {
    diffDateStringsInDays,
    resolveEffectivePlanTimeZone,
} from '../lib/plans/planDates.ts';
import {
    normalizeSessionSnapshot,
    renderSessionSnapshotToProtocol,
} from '../lib/templates/snapshots.ts';
import { normalizeSessionClassification, normalizeLegacySessionType } from '../lib/templates/sessionTypes.ts';
import { formatExerciseSetTypeMarker, normalizeExerciseSetType } from '../lib/plans/setTypes.ts';
import { replaceStrengthProtocolLineName } from '../lib/plans/strengthProtocol.ts';
import { formatDurationSeconds, formatRepTarget } from '../lib/plans/strengthProtocol.ts';
import type {
    BuilderExerciseSelection,
    SakerPlan,
    NutritionTarget,
    LoadedDeviceMetadata,
} from './types';

export interface LoadedPlanFromSupabaseResult {
    plan: SakerPlan;
    effectiveTimezone: string | null;
    loadedDeviceMetadata: LoadedDeviceMetadata;
}

/**
 * Load the user's currently active plan from Supabase and reconstruct
 * a full SakerPlan object (sessions, protocols, nutrition targets).
 *
 * Every Supabase query is explicitly scoped by user_id for defense-in-depth,
 * even though RLS should enforce this server-side.
 */
function buildStrengthProtocolFromExercises(
    exercises: any[],
    approvedCatalog?: ApprovedExerciseCatalog | null,
): { protocol: string; selections: BuilderExerciseSelection[] } {
    if (!exercises || exercises.length === 0) {
        return { protocol: '', selections: [] };
    }

    const lines: string[] = [];
    const selections: BuilderExerciseSelection[] = [];

    for (const [lineIndex, ex] of exercises.entries()) {
        let name = ex.exercise_name || 'Exercise';

        if (approvedCatalog) {
            const option = ex.exercise_id
                ? findApprovedExerciseOptionBySource(approvedCatalog, 'official', String(ex.exercise_id))
                : ex.user_exercise_id
                    ? findApprovedExerciseOptionBySource(approvedCatalog, 'user', String(ex.user_exercise_id))
                    : null;

            if (option) {
                name = formatStableExerciseProtocolLabel(approvedCatalog, option);
                selections.push(buildBuilderExerciseSelection(lineIndex, option));
            }
        }

        const restSeconds = ex.rest_timer_seconds || 90;
        const sets: any[] = (ex.planned_workout_sets || [])
            .sort((a: any, b: any) => (a.set_number || 0) - (b.set_number || 0));

        if (sets.length === 0) {
            const targetSets = ex.target_sets || 3;
            const targetReps = ex.target_reps || 10;
            const setsStr = Array.from({ length: targetSets }, () => String(targetReps)).join(', ');
            lines.push(`${name}: ${setsStr} [Rest: ${restSeconds}s]`);
            continue;
        }

        const setParts: string[] = sets.map((s: any) => {
            const durationSeconds = s.target_duration_seconds;
            const weightKg = s.target_weight_kg || 0;
            const rpe = s.target_rpe;
            const rir = s.target_rir;
            const setType = normalizeExerciseSetType(s.set_type);

            let part = durationSeconds != null
                ? formatDurationSeconds(durationSeconds)
                : formatRepTarget(s.target_reps || 10, s.target_reps_max);
            if (durationSeconds == null && weightKg > 0) {
                const weightLbs = Math.round(weightKg * 2.20462);
                if (weightLbs <= 50 && weightLbs >= 40) {
                    part += ' @ bar';
                } else {
                    part += ` @ ${weightLbs}lb`;
                }
            }

            if (durationSeconds == null && rir != null && rir >= 0) {
                part += ` RIR ${rir}`;
            } else if (durationSeconds == null && rpe != null && rpe >= 0) {
                part += ` RPE ${rpe}`;
            }

            return part + formatExerciseSetTypeMarker(setType);
        });

        let line = `${name}: ${setParts.join(', ')} [Rest: ${restSeconds}s]`;
        if (ex.notes && ex.notes.trim()) {
            line += ` — ${ex.notes.trim()}`;
        }

        lines.push(line);
    }

    return {
        protocol: lines.join('\n'),
        selections,
    };
}

/** Workout types whose row says for certain what kind of session it is. */
const ROW_TYPED_WORKOUTS = new Set(['lifting', 'run', 'bike', 'swim']);

/**
 * Stored session snapshots the web could not use. The plan still loads from
 * its rows; the first problem of a load is sent to /api/diagnostics with where
 * the shape drifted (field names and indexes only, e.g.
 * "content_steps_0_stepType"), never the values. One per load, because the
 * page's error reports are capped and real crashes must still get through.
 */
function snapshotProblemReporter(): (kind: 'invalid' | 'mismatch', error?: unknown) => void {
    let reported = false;
    return (kind, error) => {
        if (reported) return;
        reported = true;
        const issue = (error as { issues?: Array<{ path?: unknown }> } | null)?.issues?.[0];
        const where = Array.isArray(issue?.path)
            ? issue.path.map(String).join('_').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64)
            : '';
        const name = kind === 'mismatch' ? 'SessionSnapshotMismatch' : issue ? 'SessionSnapshotInvalid' : 'SessionSnapshotUnreadable';
        reportClientError('error', { name, digest: where || undefined });
    };
}

export async function loadPlanFromSupabase(
    client: any = supabase,
    options: { browserTimeZone?: string | null } = {},
): Promise<LoadedPlanFromSupabaseResult> {
    // ── Auth ──────────────────────────────────────────────────────
    const { data: { session } } = await client.auth.getSession();
    if (!session?.user) throw new Error('You must be signed in to load a plan.');
    const userId = session.user.id;

    // ── 1. Fetch active training program ──────────────────────────
    const { data: initialProgram, error: progErr } = await client
        .from('training_programs')
        .select('*')
        .eq('user_id', userId)
        .eq('is_active', true)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

    if (progErr) throw new Error('Failed to fetch your plan. Please try again.');
    if (!initialProgram) throw new Error('No active training plan found on your account. Create and send a plan first.');
    let program = initialProgram;
    let revision: string | undefined;
    if (typeof client.rpc === 'function') {
        const response = await client.rpc('get_builder_plan_revision',{p_plan_id:program.id});
        if(response.error || !response.data?.revision) throw new Error('Could not verify the current plan. Please try again.');
        program=response.data.program;
        revision=response.data.revision;
    }

    const programId = program.id;
    const startDate = program.start_date; // YYYY-MM-DD

    // ── 2. Fetch all planned workouts ─────────────────────────────
    const { data: workouts, error: wkErr } = await readAllRowsResponse(() => client
        .from('planned_workouts')
        .select('*')
        .eq('program_id', programId)
        .eq('is_current', true)
        .order('sort_order', { ascending: true })
        .order("id", { ascending: true }));

    if (wkErr) throw new Error('Failed to fetch workouts. Please try again.');
    if (!workouts || workouts.length === 0) throw new Error('Your active plan has no workouts.');

    let approvedCatalog: ApprovedExerciseCatalog | null = null;
    if (workouts.some((workout) => workout.workout_type === 'lifting')) {
        try {
            approvedCatalog = await loadApprovedExerciseCatalog(client as any, userId);
        } catch {
            approvedCatalog = null;
        }
    }

    // ── 3. Fetch exercises + sets for lifting workouts ────────────
    const workoutIds = workouts.map(w => w.id);

    const { data: allExercises, error: exercisesError } = await readRowsForIdsResponse(workoutIds, (pageIds) => client
        .from('planned_workout_exercises')
        .select('*, planned_workout_sets(*)')
        .in('planned_workout_id', pageIds)
        .order('order_index', { ascending: true })
        .order("id", { ascending: true }));
    if (exercisesError) throw new Error('Could not load the complete exercise prescriptions. Please retry.');

    // Group exercises by workout ID
    const exercisesByWorkout = new Map<number, any[]>();
    if (allExercises) {
        for (const ex of allExercises) {
            const list = exercisesByWorkout.get(ex.planned_workout_id) || [];
            list.push(ex);
            exercisesByWorkout.set(ex.planned_workout_id, list);
        }
    }

    // ── 4. Fetch cardio steps for run/bike/swim workouts ──────────
    const { data: allSteps, error: stepsError } = await readRowsForIdsResponse(workoutIds, (pageIds) => client
        .from('planned_workout_steps')
        .select('*')
        .in('planned_workout_id', pageIds)
        .order('step_order', { ascending: true })
        .order("id", { ascending: true }));
    if (stepsError) throw new Error('Could not load the complete interval prescriptions. Please retry.');

    // Group steps by workout ID
    const stepsByWorkout = new Map<number, any[]>();
    if (allSteps) {
        for (const step of allSteps) {
            const list = stepsByWorkout.get(step.planned_workout_id) || [];
            list.push(step);
            stepsByWorkout.set(step.planned_workout_id, list);
        }
    }

    // ── 5. Reconstruct sessions ───────────────────────────────────
    const sessions: SakerPlan['sessions'] = [];
    const exerciseSelectionsBySession: Record<string, BuilderExerciseSelection[]> = {};
    const loadedDeviceSessionIdentityByImportedSessionId: LoadedDeviceMetadata['loadedDeviceSessionIdentityByImportedSessionId'] = {};

    const reportSnapshotProblem = snapshotProblemReporter();
    for (const workout of workouts) {
        const internalSessionId = `device-workout-${workout.id}`;
        if (workout.plan_session_id != null) {
            loadedDeviceSessionIdentityByImportedSessionId[internalSessionId] = {
                originalPlanSessionId: workout.plan_session_id,
                originalPlannedWorkoutId: workout.id,
            };
        }
        // Calculate relative day from scheduled_date and start_date
        const relativeDay = diffDateStringsInDays(startDate, workout.scheduled_date) + 1;
        const week = Math.ceil(relativeDay / 7);

        // Detect phase from phase_schedule if available
        const phase = resolvePhase(program.phase_schedule, week) || 'Base';

        let sessionSnapshot = null;
        const resolved = resolveSessionType(workout.workout_type, workout.name);
        let sessionType = resolved.type;
        let sessionExercise = resolved.exercise;
        let protocol = '';

        if (workout.session_snapshot) {
            try {
                sessionSnapshot = normalizeSessionSnapshot(workout.session_snapshot);
                const snapshotLabel = workout.builder_session_type_label || sessionSnapshot.sessionTypeLabel;
                // Normalize legacy label from snapshot to generic type
                const snapshotNormalized = normalizeLegacySessionType(snapshotLabel);
                // A label the web does not know (the backend's AI changes write
                // "Strength" or "Workout") normalizes to rest; the row's own
                // workout type then says what the session is.
                const labelUnknown = snapshotNormalized.genericType === 'rest' && ROW_TYPED_WORKOUTS.has(workout.workout_type);
                if (!labelUnknown) {
                    sessionType = snapshotNormalized.genericType;
                    if (snapshotNormalized.title) sessionExercise = snapshotNormalized.title;
                }
                if (sessionSnapshot.sessionIntent === 'recovery_active' && sessionSnapshot.workoutFormat === 'recovery_exercise') {
                    sessionType = snapshotLabel || 'Recovery: Active';
                }
                protocol = renderSessionSnapshotToProtocol(sessionSnapshot);
                if (sessionSnapshot.contentType === 'strength_v1' && sessionSnapshot.workoutFormat === 'strength_lift') {
                    let lineIndex = 0;
                    const selections = sessionSnapshot.content.blocks.flatMap((block) =>
                        block.exercises.map((exercise) => {
                            const option = approvedCatalog
                                ? findApprovedExerciseOptionBySource(
                                    approvedCatalog,
                                    exercise.exerciseRef.sourceType,
                                    String(exercise.exerciseRef.sourceId),
                                )
                                : null;
                            const selection = buildBuilderExerciseSelection(lineIndex, option ?? {
                                ...exercise.exerciseRef,
                                slug: null,
                                loggedMetrics: [...(exercise.exerciseSnapshot.loggedMetrics ?? [])],
                                ...exercise.exerciseSnapshot,
                            });
                            const stableLabel = option && approvedCatalog
                                ? formatStableExerciseProtocolLabel(approvedCatalog, option)
                                : exercise.exerciseSnapshot.deterministicLabel || exercise.exerciseSnapshot.displayLabel;
                            protocol = replaceStrengthProtocolLineName(protocol, lineIndex, stableLabel);
                            lineIndex += 1;
                            return selection;
                        }),
                    );
                    if (selections.length > 0) {
                        exerciseSelectionsBySession[internalSessionId] = selections;
                    }
                }
            } catch (error) {
                // The plan still loads from its rows; the drift is reported so it can be fixed.
                reportSnapshotProblem('invalid', error);
                sessionSnapshot = null;
            }
        }

        if (!sessionSnapshot) {
            if (workout.workout_type === 'lifting' || workout.workout_type === 'recovery_exercise') {
                const exercises = exercisesByWorkout.get(workout.id) || [];
                const hydrated = buildStrengthProtocolFromExercises(
                    exercises,
                    workout.workout_type === 'lifting' ? approvedCatalog : null,
                );
                protocol = hydrated.protocol;
                if (workout.workout_type === 'lifting' && hydrated.selections.length > 0) {
                    exerciseSelectionsBySession[internalSessionId] = hydrated.selections;
                }
            } else {
                const steps = stepsByWorkout.get(workout.id) || [];
                protocol = reverseParseCardioProtocol(steps);
            }

            if (!protocol && workout.notes) {
                protocol = workout.notes;
            }
        }

        const classification = normalizeSessionClassification({
            type: sessionType,
            sessionTypeKey: workout.builder_session_type_key || sessionSnapshot?.sessionTypeKey,
            sessionTypeLabel: workout.builder_session_type_label
                || sessionSnapshot?.sessionTypeLabel
                || (workout.workout_type === 'recovery_exercise' ? 'Recovery: Active' : sessionType),
            workoutFormat: sessionSnapshot?.workoutFormat,
            sessionIntent: sessionSnapshot?.sessionIntent,
            contentType: sessionSnapshot?.contentType ?? (workout.workout_type === 'lifting' ? 'strength_v1' : null),
            hasStructuredExercises: sessionSnapshot?.workoutFormat === 'strength_lift' || workout.workout_type === 'lifting',
        });
        const sessionSnapshotForState = sessionSnapshot && (
            classification.workoutFormat === 'strength_lift'
                ? sessionSnapshot.contentType === 'strength_v1'
                : sessionSnapshot.contentType === 'protocol_v1'
        )
            ? sessionSnapshot
            : undefined;
        if (sessionSnapshot && !sessionSnapshotForState) {
            reportSnapshotProblem('mismatch');
        }

        sessions.push({
            id: internalSessionId,
            date: String(relativeDay),
            week,
            phase,
            type: sessionType,
            duration: workout.duration_minutes || 0,
            exercise: sessionSnapshot?.display.name || workout.name || sessionExercise,
            protocol,
            notes: sessionSnapshotForState?.display.description || workout.notes || '',
            sessionTypeKey: classification.sessionTypeKey,
            sessionTypeLabel: classification.sessionTypeLabel,
            workoutFormat: classification.workoutFormat,
            sessionIntent: classification.sessionIntent,
            sourceTemplateId: workout.source_template_id ?? sessionSnapshotForState?.provenance.sourceTemplateId ?? null,
            sourceTemplateVersionId: workout.source_template_version_id ?? sessionSnapshotForState?.provenance.sourceTemplateVersionId ?? null,
            sourceTemplateOrigin: sessionSnapshotForState?.provenance.templateOrigin ?? null,
            sessionSnapshot: sessionSnapshotForState,
            isDetached: sessionSnapshotForState?.provenance.isDetached ?? !(workout.source_template_id && workout.source_template_version_id),
            detachedFromTemplateAt: null,
            detachedFromTemplateVersionId: sessionSnapshotForState?.provenance.detachedFromTemplateVersionId ?? null,
        });
    }

    // ── 6. Fetch nutrition targets ────────────────────────────────
    const nutritionTargets: Record<string, NutritionTarget> = {};

    // Find the active nutrition plan for this user
    const { data: nutritionPlan } = await client
        .from('nutrition_goal_plans')
        .select('id, timezone')
        .eq('user_id', userId)
        .eq('is_active', true)
        .maybeSingle();

    const { data: userProfile } = await client
        .from('user_profiles')
        .select('timezone')
        .eq('id', userId)
        .maybeSingle();

    if (nutritionPlan) {
        const { data: targets, error: targetsError } = await readAllRowsResponse(() => client
            .from('nutrition_goal_targets')
            .select('*')
            .eq('plan_id', nutritionPlan.id)
            .eq('user_id', userId)
            .order("id", { ascending: true }));
        if (targetsError) throw new Error('Could not load your nutrition targets. Please retry.');

        if (targets) {
            for (const t of targets) {
                if (t.day_index != null) {
                    // DB day_index is 0-indexed; builder days are 1-indexed
                    const dayKey = String(t.day_index + 1);
                    // Detect dynamic: Flutter uses null-checks on tdee_offset_kcal
                    const isDynamic = t.tdee_offset_kcal != null;
                    if (isDynamic) {
                        nutritionTargets[dayKey] = {
                            targetType: 'dynamic',
                            calories: 0, protein: 0, carbs: 0, fat: 0,
                            tdeeOffset: t.tdee_offset_kcal ?? 0,
                            proteinPerLb: t.protein_multiplier_bw ?? 1,
                            carbPercentage: Math.round((t.carb_percentage ?? 0.5) * 100), // DB 0–1 → UI 0–100
                        };
                    } else {
                        nutritionTargets[dayKey] = {
                            targetType: 'static',
                            calories: t.calorie_target || 0,
                            protein: t.protein_g || 0,
                            carbs: t.carbs_g || 0,
                            fat: t.fat_g || 0,
                            tdeeOffset: 0, proteinPerLb: 0, carbPercentage: 0,
                        };
                    }
                }
            }
        }
    }

    // ── 7. Assemble SakerPlan ─────────────────────────────────────
    const plan: SakerPlan = {
        name: program.name || 'Imported Plan',
        description: program.description || '',
        sessions,
        ...(program.phase_schedule ? { phaseSchedule: program.phase_schedule } : {}),
        ...(Object.keys(nutritionTargets).length > 0 ? { nutritionTargets } : {}),
        startDate,
        ...(Object.keys(exerciseSelectionsBySession).length > 0 ? { exerciseSelectionsBySession } : {}),
    };

    if(revision) {
        const latest=await client.rpc('get_builder_plan_revision',{p_plan_id:programId});
        if(latest.error || latest.data?.revision !== revision) throw new Error('Your plan changed while loading. Please load it again.');
    }
    return {
        plan,
        effectiveTimezone: resolveEffectivePlanTimeZone({
            planTimeZone: nutritionPlan?.timezone,
            accountTimeZone: userProfile?.timezone,
            browserTimeZone: options.browserTimeZone,
        }),
        loadedDeviceMetadata: {
            loadedDeviceProgramId: programId,
            loadedDeviceRevision: revision,
            loadedDeviceSessionIdentityByImportedSessionId,
        },
    };
}

/** Resolve phase name from phase_schedule array and week number */
function resolvePhase(phaseSchedule: { phase: string; weeks: number }[] | null, weekNum: number): string | null {
    if (!phaseSchedule || !Array.isArray(phaseSchedule)) return null;
    let cumulative = 0;
    for (const entry of phaseSchedule) {
        cumulative += entry.weeks;
        if (weekNum <= cumulative) return entry.phase;
    }
    // Past the schedule — use the last phase
    return phaseSchedule.length > 0 ? phaseSchedule[phaseSchedule.length - 1].phase : null;
}

/** Map workout_type + name back to a generic session type and exercise title */
function resolveSessionType(workoutType: string, workoutName: string): { type: string; exercise: string } {
    const nameLower = (workoutName || '').toLowerCase();

    if (workoutType === 'lifting') {
        let exercise = 'Full Body';
        if (nameLower.includes('push')) exercise = 'Push';
        else if (nameLower.includes('pull')) exercise = 'Pull';
        else if (nameLower.includes('leg')) exercise = 'Legs';
        else if (nameLower.includes('upper')) exercise = 'Upper Body';
        else if (nameLower.includes('lower')) exercise = 'Lower Body';
        else if (nameLower.includes('full body') || nameLower.includes('full-body')) exercise = 'Full Body';
        return { type: 'strength', exercise };
    }
    if (workoutType === 'recovery_exercise') {
        return { type: 'rest', exercise: 'Active Recovery' };
    }
    if (workoutType === 'run') {
        let exercise = 'Easy Run';
        if (nameLower.includes('tempo')) exercise = 'Tempo Run';
        else if (nameLower.includes('long')) exercise = 'Long Run';
        else if (nameLower.includes('interval') || nameLower.includes('speed')) exercise = 'Intervals';
        return { type: 'run', exercise };
    }
    if (workoutType === 'bike') return { type: 'bike', exercise: 'Bike' };
    if (workoutType === 'swim') return { type: 'swim', exercise: 'Swim' };

    // Fallbacks
    if (nameLower.includes('ruck')) return { type: 'ruck', exercise: 'Ruck' };
    if (nameLower.includes('functional')) return { type: 'functional', exercise: 'Functional' };
    if (nameLower.includes('mobility')) return { type: 'mobility', exercise: 'Mobility' };
    if (nameLower.includes('recovery') || nameLower.includes('active')) return { type: 'rest', exercise: 'Active Recovery' };

    return { type: 'strength', exercise: 'Full Body' };
}

// ─── Reverse Protocol Parsers ───────────────────────────────────

/**
 * Reconstruct the builder's strength protocol string from database rows.
 *
 * Input: array of planned_workout_exercises, each with nested planned_workout_sets.
 * Output: multi-line protocol string matching the builder format:
 *   ExerciseName: set1, set2, set3 [Rest: Xs] — notes
 *
 * Edge cases handled:
 * - Bodyweight / zero-weight exercises → reps only (no "@ weight")
 * - RPE/RIR values → appended as "RPE X" or "RIR X"
 * - Weight in kg → converted back to lbs
 * - Single sets → still uses standard format
 * - Exercise notes → appended after em dash
 */
export function reverseParseStrengthProtocol(
    exercises: any[],
    approvedCatalog?: ApprovedExerciseCatalog | null,
): string {
    return buildStrengthProtocolFromExercises(exercises, approvedCatalog).protocol;
}

/**
 * Reconstruct the builder's cardio protocol string from database step rows.
 *
 * Input: array of planned_workout_steps, sorted by step_order.
 * Output: multi-line protocol string matching the builder format:
 *   StepType: duration @ target
 *
 * Edge cases:
 * - Repeat groups: emit a repeat header and indent child steps
 * - Time-based: convert seconds back to M:SS or "Xm" format
 * - Distance-based: use description if available
 * - Zone targets: emit as :ZN
 */
export function reverseParseCardioProtocol(steps: any[]): string {
    if (!steps || steps.length === 0) return '';

    const lines: string[] = [];
    const emittedRepeatGroups = new Set<number | string>();

    const formatStepLine = (step: any): string => {
        // Map step_type to display label
        const typeMap: Record<string, string> = {
            warmup: 'Warmup',
            active: 'Work',
            cooldown: 'Cooldown',
            recover: 'Recovery',
        };
        const label = typeMap[step.step_type] || 'Work';

        if (step.description && typeof step.description === 'string' && step.description.includes(':')) {
            return step.description;
        }

        if (
            step.duration_type === 'open' &&
            step.target_type === 'open' &&
            step.description &&
            typeof step.description === 'string'
        ) {
            return step.description;
        }

        // Duration
        let durationStr = '';
        if (step.duration_value && step.duration_type === 'time') {
            const totalSec = step.duration_value;
            if (totalSec >= 60) {
                const min = Math.floor(totalSec / 60);
                const sec = totalSec % 60;
                durationStr = sec > 0 ? `${min}:${String(sec).padStart(2, '0')}` : `${min}:00`;
            } else {
                durationStr = `0:${String(totalSec).padStart(2, '0')}`;
            }
        } else if (step.description) {
            // Try to extract distance from description (e.g., "400m")
            const distMatch = step.description.match(/(\d+(?:\.\d+)?)\s*(m|km|mi|yd)\b/i);
            if (distMatch) {
                durationStr = `${distMatch[1]}${distMatch[2]}`;
            }
        }

        // Target
        let targetStr = '';
        if (step.target_type === 'hr_zone' && step.target_value) {
            targetStr = `Z${step.target_value}`;
        } else if (step.target_type === 'pace' && step.target_value) {
            targetStr = step.target_value;
        }

        // Build line
        let line = label;
        if (durationStr && targetStr) {
            line += `: ${durationStr} @ ${targetStr}`;
        } else if (durationStr) {
            line += `: ${durationStr}`;
        } else if (targetStr) {
            line += `: @ ${targetStr}`;
        } else if (step.description) {
            line += `: ${step.description}`;
        }

        return line;
    };

    for (const step of steps) {
        if (step.step_type === 'repeat') {
            const repeatGroup = step.repeat_group;
            if (repeatGroup == null || emittedRepeatGroups.has(repeatGroup)) {
                continue;
            }

            const repeatCount = Number.parseInt(String(step.repeat_count ?? '1'), 10) || 1;
            const skipLastRecovery = /skip_last_recovery/i.test(String(step.notes ?? ''))
                || /skip\s+last\s+recover/i.test(String(step.description ?? ''));
            const children = steps.filter((candidate) => (
                candidate.step_type !== 'repeat' && candidate.repeat_group === repeatGroup
            ));

            if (children.length > 0) {
                const skipLabel = skipLastRecovery ? ' (skip last recovery)' : '';
                lines.push(`Repeat ${repeatCount}x${skipLabel}:`);
                children.forEach((child) => lines.push(`  ${formatStepLine(child)}`));
                emittedRepeatGroups.add(repeatGroup);
            }
            continue;
        }

        if (step.repeat_group != null && emittedRepeatGroups.has(step.repeat_group)) {
            continue;
        }

        lines.push(formatStepLine(step));
    }

    return lines.join('\n');
}
