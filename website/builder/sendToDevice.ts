import { loadApprovedExerciseCatalog } from '../lib/exercises/approvedCatalog.ts';
import {
    compileBuilderPlan,
    type CompiledPlanSession,
    type CompilePlanIssue,
    validateBuilderPlanBasics,
    validateCompiledPlanForPublish,
} from '../lib/plans/builderCompile.ts';
import { computePhaseSchedule } from '../lib/plans/phaseSchedule.ts';
import { serializeExerciseSetTypeForDevice } from '../lib/plans/setTypes.ts';
import {
    buildSessionSnapshotFromCompiledSession,
    normalizeSessionSnapshot,
    type SessionSnapshot,
} from '../lib/templates/snapshots.ts';
import { renderSessionSnapshotToProtocol } from '../lib/templates/snapshots.ts';
import { normalizeSessionTags } from './sessionTags.ts';
import type {
    BuilderExerciseSelection,
    Session,
    NutritionTarget,
    LoadedDeviceSessionIdentity,
} from './types.ts';

type PublishMode = 'create_new' | 'update_current';

interface PlanPayload {
    name: string;
    description: string;
    sessions: Session[];
    weekCount: number;
    startDate?: string;
    nutritionTargets?: Record<string, NutritionTarget>;
    exerciseSelectionsBySession?: Record<string, BuilderExerciseSelection[]>;
    publishMode?: PublishMode;
    loadedDeviceProgramId?: number | string;
    loadedDeviceRevision?: string;
    requestId?: string;
    loadedDeviceSessionIdentityByBuilderSessionId?: Record<string, LoadedDeviceSessionIdentity>;
}

export type GenericExerciseCache = Map<string, { exercise_id?: string; user_exercise_id?: string }>;

export type SendPlanToDeviceResult =
    | { status: 'saved'; programId?: number | string; revision?: string; sessionIdentityByClientId?: Record<string, LoadedDeviceSessionIdentity> }
    | { status: 'review'; issues: CompilePlanIssue[] }
    | { status: 'auth_required'; issues: CompilePlanIssue[]; message: string }
    | { status: 'update_current_blocked'; message: string };

interface CanonicalPlanSessionInsertRow {
    plan_id: number | string;
    relative_day: number;
    week_index: number;
    phase: string;
    scheduled_label: string;
    source_template_id: string | null;
    source_template_version_id: string | null;
    session_type_key: string;
    session_type_label: string;
    session_snapshot: SessionSnapshot;
    is_detached: boolean;
    detached_from_template_at: string | null;
    detached_from_template_version_id: string | null;
}

interface PlanSessionWriteEntry {
    clientSessionId: string;
    sortOrder: number;
    row: CanonicalPlanSessionInsertRow;
    compiledSession: CompiledPlanSession;
    sessionRow: Session;
    snapshot: SessionSnapshot;
}

interface ActiveProgramRow {
    id: number | string;
    start_date: string;
}

type UpdateCurrentValidationResult =
    | {
        status: 'ok';
        activeProgram: ActiveProgramRow;
        reusablePlanSessionIdBySessionId: Map<string, number | string>;
    }
    | {
        status: 'blocked';
        message: string;
    };

const MAX_SESSIONS = 10000;
const MAX_WEEKS = 200;
const MAX_NUTRITION_TARGETS = MAX_WEEKS * 7;

async function resolveSupabaseClient(explicitClient?: any) {
    if (explicitClient) {
        return explicitClient;
    }

    const { supabase } = await import('./supabaseClient.ts');
    return supabase;
}

function clamp(val: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, val));
}

function getFirstHrZone(stepRows: Array<{ targetType: string; targetValue: number | null }>): number | null {
    const match = stepRows.find((row) => row.targetType === 'hr_zone' && row.targetValue != null);
    return match?.targetValue ?? null;
}

async function resolveCurrentUserId(activeClient: any, explicitUserId?: string | null) {
    if (explicitUserId) {
        return explicitUserId;
    }

    const { data: { session } } = await activeClient.auth.getSession();
    return session?.user?.id ?? null;
}

async function loadActiveProgram(activeClient: any, currentUserId: string): Promise<ActiveProgramRow | null> {
    const { data: activeProgram, error } = await activeClient
        .from('training_programs')
        .select('id, start_date')
        .eq('user_id', currentUserId)
        .eq('is_active', true)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

    if (error) {
        throw new Error('Failed to verify the current plan on your device.');
    }

    if (!activeProgram) {
        return null;
    }

    return {
        id: activeProgram.id,
        start_date: activeProgram.start_date,
    };
}

async function validateUpdateCurrentRequest(input: {
    client: any;
    currentUserId: string;
    plan: PlanPayload;
}): Promise<UpdateCurrentValidationResult> {
    if (input.plan.loadedDeviceProgramId == null) {
        return {
            status: 'blocked',
            message: 'This builder draft is no longer tied to the current device plan. Reload the plan or send it as new.',
        };
    }

    const activeProgram = await loadActiveProgram(input.client, input.currentUserId);
    if (!activeProgram || String(activeProgram.id) !== String(input.plan.loadedDeviceProgramId)) {
        return {
            status: 'blocked',
            message: 'Your current device plan changed before the update could be confirmed. Reload it or send this draft as a new plan.',
        };
    }

    const loadedIdentityMap = input.plan.loadedDeviceSessionIdentityByBuilderSessionId || {};
    const reusableEntries = input.plan.sessions
        .map((session) => {
            const identity = loadedIdentityMap[session.id];
            if (!identity) {
                return null;
            }
            return [session.id, identity.originalPlanSessionId] as const;
        })
        .filter((entry): entry is readonly [string, number | string] => entry != null);

    const reusablePlanSessionIds = reusableEntries.map(([, originalPlanSessionId]) => originalPlanSessionId);
    const distinctPlanSessionIds = Array.from(new Set(reusablePlanSessionIds));
    if (distinctPlanSessionIds.length !== reusablePlanSessionIds.length) {
        return {
            status: 'blocked',
            message: 'This loaded draft can no longer be mapped safely to the current device plan. Reload it or send it as a new plan.',
        };
    }

    if (distinctPlanSessionIds.length === 0) {
        return {
            status: 'ok',
            activeProgram,
            reusablePlanSessionIdBySessionId: new Map(),
        };
    }

    const { data: existingPlanSessions, error: planSessionError } = await input.client
        .from('plan_sessions')
        .select('id')
        .eq('plan_id', activeProgram.id)
        .in('id', distinctPlanSessionIds);

    if (planSessionError) {
        throw new Error('Failed to verify the loaded device sessions.');
    }

    if ((existingPlanSessions?.length ?? 0) !== distinctPlanSessionIds.length) {
        return {
            status: 'blocked',
            message: 'This loaded draft references device sessions that are no longer safe to update. Reload it or send it as a new plan.',
        };
    }

    return {
        status: 'ok',
        activeProgram,
        reusablePlanSessionIdBySessionId: new Map(reusableEntries),
    };
}

function buildPlanSessionWriteEntries(input: {
    sessions: Session[];
    compiledSessions: CompiledPlanSession[];
    planId: number | string;
}): PlanSessionWriteEntry[] {
    const sessionById = new Map(input.sessions.map((sessionRow) => [sessionRow.id, sessionRow]));

    return input.compiledSessions.map<PlanSessionWriteEntry | null>((compiledSession, sessionIndex) => {
        const sessionRow = sessionById.get(compiledSession.sessionId);
        if (!sessionRow) {
            return null;
        }

        let reusableSnapshot: SessionSnapshot | null = null;
        if (sessionRow.sessionSnapshot) {
            const normalizedSnapshot = normalizeSessionSnapshot(sessionRow.sessionSnapshot);
            const snapshotIsCompatible = compiledSession.liftingRows.length > 0
                ? normalizedSnapshot.contentType === 'strength_v1'
                : normalizedSnapshot.contentType === 'protocol_v1';
            reusableSnapshot = snapshotIsCompatible
                && normalizedSnapshot.display.name === sessionRow.exercise
                && normalizedSnapshot.display.description === (sessionRow.notes || '')
                && normalizedSnapshot.display.defaultDurationMinutes === sessionRow.duration
                && renderSessionSnapshotToProtocol(normalizedSnapshot).trim() === sessionRow.protocol.trim()
                ? normalizedSnapshot : null;
        }

        const snapshot = reusableSnapshot
            ?? buildSessionSnapshotFromCompiledSession({
                session: sessionRow,
                liftingRows: compiledSession.liftingRows,
                stepRows: compiledSession.stepRows,
                tags: normalizeSessionTags(sessionRow),
            });
        const detachedFromTemplateAt = sessionRow.detachedFromTemplateAt
            ?? ((sessionRow.isDetached ?? snapshot.provenance.isDetached) ? new Date().toISOString() : null);

        return {
            clientSessionId: compiledSession.sessionId,
            sortOrder: sessionIndex,
            row: {
                plan_id: input.planId,
                relative_day: Number(sessionRow.date),
                week_index: sessionRow.week,
                phase: sessionRow.phase,
                scheduled_label: sessionRow.exercise.substring(0, 200),
                source_template_id: sessionRow.sourceTemplateId ?? snapshot.provenance.sourceTemplateId,
                source_template_version_id: sessionRow.sourceTemplateVersionId ?? snapshot.provenance.sourceTemplateVersionId,
                session_type_key: sessionRow.sessionTypeKey || snapshot.sessionTypeKey,
                session_type_label: sessionRow.sessionTypeLabel || snapshot.sessionTypeLabel,
                session_snapshot: snapshot,
                is_detached: sessionRow.isDetached ?? snapshot.provenance.isDetached,
                detached_from_template_at: detachedFromTemplateAt,
                detached_from_template_version_id: sessionRow.detachedFromTemplateVersionId ?? snapshot.provenance.detachedFromTemplateVersionId,
            },
            compiledSession,
            sessionRow,
            snapshot,
        };
    }).filter((entry): entry is PlanSessionWriteEntry => entry != null);
}

export async function buildExerciseCache(client?: any, currentUserId?: string): Promise<GenericExerciseCache> {
    const activeClient = await resolveSupabaseClient(client);
    const resolvedUserId = await resolveCurrentUserId(activeClient, currentUserId);

    if (!resolvedUserId) {
        throw new Error('You must be signed in to load the approved exercise catalog.');
    }

    const approvedCatalog = await loadApprovedExerciseCatalog(activeClient, resolvedUserId);
    const cache: GenericExerciseCache = new Map();

    for (const [exactKey, entries] of approvedCatalog.exactMatchIndex.entries()) {
        const distinctMatches = Array.from(
            new Map(
                entries.map((entry) => [
                    `${entry.option.sourceType}:${entry.option.sourceId}`,
                    entry.option,
                ]),
            ).values(),
        );

        if (distinctMatches.length !== 1) {
            continue;
        }

        const option = distinctMatches[0];
        cache.set(exactKey, option.sourceType === 'official'
            ? { exercise_id: option.sourceId }
            : { user_exercise_id: option.sourceId });
    }

    return cache;
}

export function resolveExerciseId(
    exerciseName: string,
    exerciseCache: GenericExerciseCache | null,
): { exercise_id?: string; user_exercise_id?: string } {
    return exerciseCache?.get(exerciseName.trim()) ?? {};
}

export async function sendPlanToDevice(
    plan: PlanPayload,
    client?: any,
    options: { currentUserId?: string } = {},
): Promise<SendPlanToDeviceResult> {
    const activeClient = await resolveSupabaseClient(client);
    const { name, description, sessions } = plan;
    const publishMode: PublishMode = plan.publishMode === 'update_current' ? 'update_current' : 'create_new';

    const basicIssues = validateBuilderPlanBasics({
        name,
        sessions,
        startDate: plan.startDate,
        requireStartDate: publishMode === 'create_new',
    });
    if (basicIssues.length > 0) {
        return {
            status: 'review',
            issues: basicIssues,
        };
    }

    if (sessions.length > MAX_SESSIONS) {
        throw new Error(`Too many sessions (${sessions.length}). Maximum is ${MAX_SESSIONS}.`);
    }

    if (plan.nutritionTargets && Object.keys(plan.nutritionTargets).length > MAX_NUTRITION_TARGETS) {
        throw new Error(`Too many nutrition targets. Maximum is ${MAX_NUTRITION_TARGETS} days.`);
    }

    const currentUserId = await resolveCurrentUserId(activeClient, options.currentUserId ?? null);
    if (!currentUserId) {
        return {
            status: 'auth_required',
            issues: [],
            message: 'You must be signed in to resolve structured exercise sessions and send this plan to your device.',
        };
    }

    let updateCurrentValidation: UpdateCurrentValidationResult | null = null;
    if (publishMode === 'update_current') {
        updateCurrentValidation = await validateUpdateCurrentRequest({
            client: activeClient,
            currentUserId,
            plan,
        });

        if (updateCurrentValidation.status === 'blocked') {
            return {
                status: 'update_current_blocked',
                message: updateCurrentValidation.message,
            };
        }
    }

    const approvedCatalog = await loadApprovedExerciseCatalog(activeClient, currentUserId);
    const compileResult = compileBuilderPlan({
        sessions,
        selectionsBySession: plan.exerciseSelectionsBySession,
        approvedCatalog,
    });

    if (compileResult.status === 'review') {
        return {
            status: 'review',
            issues: compileResult.issues,
        };
    }

    if (compileResult.status === 'auth_required') {
        return {
            status: 'auth_required',
            issues: compileResult.issues,
            message: 'You must be signed in to resolve structured exercise sessions and send this plan to your device.',
        };
    }

    const publishIssues = validateCompiledPlanForPublish({
        draft: compileResult.draft,
        compiledSessions: compileResult.compiledPlan.sessions,
    });
    if (publishIssues.length > 0) {
        return {
            status: 'review',
            issues: publishIssues,
        };
    }

    if (typeof activeClient.rpc !== 'function') {
        throw new Error('Atomic plan publishing is unavailable. Please retry after the service is updated.');
    }
    const entries = buildPlanSessionWriteEntries({sessions,compiledSessions:compileResult.compiledPlan.sessions,planId:0});
    const payload = {
        mode: publishMode,
        name, description: description || '',
        start_date: plan.startDate ?? null,
        phase_schedule: computePhaseSchedule(sessions, clamp(plan.weekCount || 1, 1, MAX_WEEKS)),
        loaded_program_id: plan.loadedDeviceProgramId ?? null,
        expected_revision: plan.loadedDeviceRevision ?? null,
        sessions: entries.map((entry) => ({
            client_id: entry.clientSessionId,
            plan_session_id: plan.loadedDeviceSessionIdentityByBuilderSessionId?.[entry.clientSessionId]?.originalPlanSessionId ?? null,
            relative_day: Number(entry.sessionRow.date), week_index: entry.sessionRow.week,
            phase: entry.sessionRow.phase, scheduled_label: entry.sessionRow.exercise.substring(0,200),
            snapshot: entry.snapshot,
            workout: {name:entry.compiledSession.displayName,workout_type:entry.compiledSession.workoutType,
                duration_minutes: entry.sessionRow.duration || null,notes:(entry.sessionRow.notes || '').substring(0,1000),
                target_hr_zone:['run','bike','swim'].includes(entry.compiledSession.workoutType) ? getFirstHrZone(entry.compiledSession.stepRows) : null},
            steps: entry.compiledSession.stepRows.map((step) => ({step_order:step.stepOrder,step_type:step.stepType,duration_type:step.durationType,
                duration_value:step.durationValue,distance_unit:step.distanceUnit ?? null,target_type:step.targetType,target_value:step.targetValue,
                target_low:step.targetLow ?? null,target_high:step.targetHigh ?? null,repeat_count:step.repeatCount,repeat_group:step.repeatGroup,
                description:step.description,notes:step.notes || null})),
            exercises: entry.compiledSession.liftingRows.map((exercise,index) => {
                const frozen=entry.snapshot.contentType==='strength_v1'
                    ? entry.snapshot.content.blocks.flatMap(block=>block.exercises)[index] : undefined;
                const sameSource=frozen?.exerciseRef.sourceType===exercise.sourceType && frozen?.exerciseRef.sourceId===exercise.sourceId;
                const sets=sameSource ? [...frozen.warmupSets,...frozen.workingSets].sort((a,b)=>a.setOrder-b.setOrder) : null;
                return {
                    exercise_id: exercise.sourceType === 'official' ? exercise.sourceId : null,
                    user_exercise_id: exercise.sourceType === 'user' ? exercise.sourceId : null,
                    exercise_name: exercise.displayLabel,order_index:exercise.orderIndex,target_sets:exercise.targetSets,target_reps:exercise.targetReps,
                    rest_timer_seconds:sameSource?frozen.restSeconds:exercise.restTimerSeconds,
                    warmup_rest_timer_seconds:sameSource?frozen.warmupRestSeconds:exercise.warmupRestTimerSeconds,
                    notes:exercise.notes || '',
                    // Rendered lb strings are rounded for people. A compatible
                    // frozen snapshot retains the exact canonical SI numbers;
                    // reparsing its display text must never change the dose.
                    sets:exercise.sets.map((set,index) => ({set_number:set.setNumber,
                        target_reps:sets?.[index]?.targetReps ?? set.targetReps,
                        target_reps_max:sets ? sets[index]?.targetRepsMax ?? null : set.targetRepsMax ?? null,
                        target_weight_kg:sets?.[index]?.targetWeightKg ?? set.targetWeightKg,
                        target_rpe:sets ? sets[index]?.targetRpe ?? null : set.targetRpe,
                        target_rir:sets ? sets[index]?.targetRir ?? null : set.targetRir,
                        target_duration_seconds:sets ? sets[index]?.targetDurationSeconds ?? null : set.targetDurationSeconds,
                        set_type:serializeExerciseSetTypeForDevice(sets?.[index]?.setType ?? set.setType)})),
                };
            }),
        })),
        // Omitted nutrition preserves existing independent nutrition plans. Empty
        // enabled nutrition explicitly clears previous Builder-owned goals.
        nutrition_targets: plan.nutritionTargets == null ? null : Object.entries(plan.nutritionTargets).map(([day,target]) => ({
            day_index:Number(day)-1,
            calorie_target:target.targetType === 'static' ? (target.calories || null) : null,
            protein_g:target.targetType === 'static' ? target.protein : null,
            carbs_g:target.targetType === 'static' ? target.carbs : null,
            fat_g:target.targetType === 'static' ? target.fat : null,
            tdee_offset_kcal:target.targetType === 'dynamic' ? target.tdeeOffset : null,
            protein_multiplier_bw:target.targetType === 'dynamic' ? target.proteinPerLb : null,
            carb_percentage:target.targetType === 'dynamic' ? target.carbPercentage/100 : null,
        })),
    };
    const { data, error } = await activeClient.rpc('publish_builder_plan', {
        p_request_id: plan.requestId ?? crypto.randomUUID(), p_payload: payload,
    });
    if (error) {
        if (error.code === '40001') return {status:'update_current_blocked',message:'Your plan changed before this update. Reload it and review your changes.'};
        throw new Error('The save could not be confirmed. Your draft has been kept. Retry the same request to confirm the result.');
    }
    if (!data || data.status !== 'saved') throw new Error('Plan publishing did not return a confirmed save. Retry the same request.');
    return data as SendPlanToDeviceResult;
}
