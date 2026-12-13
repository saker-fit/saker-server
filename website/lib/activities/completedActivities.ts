import { readAllRowsResponse, readRowsForIdsResponse } from "../data/pagination.ts";
import {
    addDaysToDateString,
    getDateStringInTimeZone,
    resolveEffectivePlanTimeZone,
} from '../plans/planDates.ts';
import { activityId, findDuplicateActivities } from './activity-model.ts';

export type CompletedPlannerActivitySource = 'saker_workout' | 'health_activity' | 'logged_workout';

export interface CompletedPlannerActivitySetDetail {
    setNumber: number | null;
    reps: number | null;
    weightKg: number | null;
    rpe: number | null;
    setType: string | null;
    isCompleted: boolean | null;
    loggedAt: string | null;
    notes: string | null;
    /** For timed or distance sets (a plank, a carry). */
    timeSeconds?: number | null;
    distanceMeters?: number | null;
}

export interface CompletedPlannerActivityExerciseDetail {
    id: string;
    name: string;
    /** Which exercise this is, so the same lift can be followed across sessions. */
    exerciseRef?: { kind: 'official' | 'custom'; id: string } | null;
    primaryMuscle?: string | null;
    secondaryMuscles?: string[];
    equipment?: string | null;
    movementPattern?: string | null;
    performanceTags?: string[];
    notes: string | null;
    sets: CompletedPlannerActivitySetDetail[];
}

export interface CompletedPlannerActivityDetails {
    sourceLabel: string;
    /** Raw source column (e.g. "manual", "health_connect", "fit_upload") when known. */
    rawSource?: string | null;
    startedAt: string | null;
    notes: string | null;
    summary: Record<string, unknown> | null;
    executionData: Record<string, unknown> | null;
    exercises: CompletedPlannerActivityExerciseDetail[];
}

export interface CompletedPlannerActivity {
    id: string;
    source: CompletedPlannerActivitySource;
    date: string;
    completedAt: string;
    title: string;
    activityType: string;
    durationMinutes: number | null;
    distanceMeters: number | null;
    caloriesKcal: number | null;
    avgHrBpm: number | null;
    maxHrBpm: number | null;
    elevationGainMeters: number | null;
    plannedWorkoutId: number | string | null;
    planSessionId: number | string | null;
    /** Set when this is a second record of a session already in the list: the ID of the record that is kept. */
    duplicateOf?: string | null;
    details: CompletedPlannerActivityDetails;
}

export type CompletedPlannerActivitySourceStatus = 'loaded' | 'empty' | 'error';

export interface CompletedPlannerActivityLoadResult {
    activities: CompletedPlannerActivity[];
    sourceStatus: {
        sakerWorkouts: CompletedPlannerActivitySourceStatus;
        loggedWorkouts: CompletedPlannerActivitySourceStatus;
        healthActivities: CompletedPlannerActivitySourceStatus;
    };
}

type SupabaseLikeClient = {
    from: (table: string) => any;
};

type WorkoutSessionRow = {
    id?: number | string | null;
    planned_workout_id?: number | string | null;
    started_from_plan_session_id?: number | string | null;
    completed_at?: string | null;
    started_at?: string | null;
    session_type_label?: string | null;
    start_snapshot?: any;
    execution_data?: any;
    summary?: any;
};

type LoggedWorkoutRow = {
    id?: number | string | null;
    planned_workout_id?: number | string | null;
    name?: string | null;
    workout_date?: string | null;
    duration_seconds?: number | null;
    notes?: string | null;
    logged_at?: string | null;
    average_hr?: number | null;
    max_hr?: number | null;
    external_source?: string | null;
};

type WorkoutExerciseRow = {
    id?: number | string | null;
    workout_id?: number | string | null;
    exercise_id?: string | null;
    user_exercise_id?: string | null;
    order_index?: number | null;
    notes?: string | null;
};

type ExerciseSetRow = {
    workout_exercise_id?: number | string | null;
    set_number?: number | null;
    reps?: number | null;
    weight_kg?: number | null;
    rpe?: number | null;
    is_completed?: boolean | null;
    set_type?: string | null;
    logged_at?: string | null;
    notes?: string | null;
    time_seconds?: number | null;
    distance_meters?: number | null;
};

type ExerciseMetadataRow = {
    id?: string | null;
    canonical_name?: string | null;
    variation?: string | null;
    position?: string | null;
    grip?: string | null;
    equipment?: string | null;
    movement_pattern?: string | null;
    performance_tags?: string[] | null;
    primary_muscle?: string | null;
    secondary_muscles?: string[] | null;
};

type HealthActivityRow = {
    id?: number | string | null;
    activity_type?: string | null;
    name?: string | null;
    start_time?: string | null;
    duration_seconds?: number | null;
    distance_m?: number | null;
    calories?: number | null;
    avg_hr?: number | null;
    max_hr?: number | null;
    source?: string | null;
    summary?: any;
    manual_overrides?: any;
};

type PlannedWorkoutLinkRow = {
    id?: number | string | null;
    plan_session_id?: number | string | null;
    completed_workout_id?: number | string | null;
    completed_health_activity_id?: number | string | null;
};

type CompletedActivityPlanIdentity = {
    plannedWorkoutId: number | string | null;
    planSessionId: number | string | null;
};

type PlannedCompletionIdentityMaps = {
    byPlannedWorkoutId: Map<string, CompletedActivityPlanIdentity>;
    byCompletedWorkoutId: Map<string, CompletedActivityPlanIdentity>;
    byCompletedHealthActivityId: Map<string, CompletedActivityPlanIdentity>;
};

function safeText(value: unknown) {
    return typeof value === 'string' ? value.trim() : '';
}

function optionalSafeText(value: unknown) {
    const text = safeText(value);
    return text || null;
}

function finiteNumber(value: unknown) {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null;
    }
    if (typeof value === 'string' && value.trim()) {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
}

function positiveNumberOrNull(value: unknown) {
    const numberValue = finiteNumber(value);
    return numberValue != null && numberValue > 0 ? numberValue : null;
}

function readSummaryNumber(summary: any, keys: string[]) {
    if (!summary || typeof summary !== 'object') return null;
    for (const key of keys) {
        const value = positiveNumberOrNull(summary[key]);
        if (value != null) return value;
    }
    return null;
}

function readNestedSummaryNumber(summary: any, sourceKeys: string[], keys: string[]) {
    if (!summary || typeof summary !== 'object') return null;
    for (const sourceKey of sourceKeys) {
        const source = summary[sourceKey];
        if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
        const value = readSummaryNumber(source, keys);
        if (value != null) return value;
    }
    return null;
}

function readHealthActivityNumber(
    row: HealthActivityRow,
    directValue: unknown,
    keys: string[],
    nestedKeys: string[] = [],
) {
    const nestedSources = ['heart_rate', 'heartRate', 'hr'];
    const sources = [row.manual_overrides, row.summary];
    const overrideValue = readSummaryNumber(row.manual_overrides, keys)
        ?? (nestedKeys.length > 0 ? readNestedSummaryNumber(row.manual_overrides, nestedSources, nestedKeys) : null);
    if (overrideValue != null) return overrideValue;

    const direct = positiveNumberOrNull(directValue);
    if (direct != null) return direct;

    for (const source of sources.slice(1)) {
        const value = readSummaryNumber(source, keys)
            ?? (nestedKeys.length > 0 ? readNestedSummaryNumber(source, nestedSources, nestedKeys) : null);
        if (value != null) return value;
    }

    return null;
}

function objectOrNull(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}

function formatExerciseMetadataName(row: ExerciseMetadataRow | null | undefined) {
    const canonicalName = safeText(row?.canonical_name);
    if (!canonicalName) return '';

    const parts = [
        safeText(row?.variation),
        safeText(row?.position),
        safeText(row?.grip),
    ].filter((part) => part && part.toLowerCase() !== 'base');

    if (parts.length === 0) return canonicalName;

    const prefix = parts.join(' ');
    if (canonicalName.toLowerCase().startsWith(prefix.toLowerCase())) {
        return canonicalName;
    }

    return `${prefix} ${canonicalName}`;
}

function buildLoggedWorkoutExercises(
    workoutId: number | string,
    exerciseRowsByWorkoutId: Map<number | string, WorkoutExerciseRow[]>,
    setsByExerciseId: Map<number | string, ExerciseSetRow[]>,
    exerciseMetadataById: Map<string, ExerciseMetadataRow>,
    userExerciseMetadataById: Map<string, ExerciseMetadataRow>,
): CompletedPlannerActivityExerciseDetail[] {
    const exerciseRows = [...(exerciseRowsByWorkoutId.get(workoutId) ?? [])].sort((left, right) => (
        (left.order_index ?? 0) - (right.order_index ?? 0)
    ));

    return exerciseRows
        .filter((row) => row.id != null)
        .map((row, index) => {
            const exerciseId = row.exercise_id ? String(row.exercise_id) : null;
            const userExerciseId = row.user_exercise_id ? String(row.user_exercise_id) : null;
            const metadata = exerciseId
                ? exerciseMetadataById.get(exerciseId)
                : userExerciseId
                    ? userExerciseMetadataById.get(userExerciseId)
                    : null;
            const name = formatExerciseMetadataName(metadata) || `Exercise ${index + 1}`;
            const setRows = [...(setsByExerciseId.get(row.id as number | string) ?? [])].sort((left, right) => (
                (left.set_number ?? 0) - (right.set_number ?? 0)
            ));

            return {
                id: String(row.id),
                name,
                exerciseRef: exerciseId
                    ? { kind: 'official' as const, id: exerciseId }
                    : userExerciseId
                        ? { kind: 'custom' as const, id: userExerciseId }
                        : null,
                primaryMuscle: optionalSafeText(metadata?.primary_muscle),
                secondaryMuscles: Array.isArray(metadata?.secondary_muscles)
                    ? metadata.secondary_muscles.filter((muscle): muscle is string => typeof muscle === 'string')
                    : [],
                equipment: optionalSafeText(metadata?.equipment),
                movementPattern: optionalSafeText(metadata?.movement_pattern),
                performanceTags: Array.isArray(metadata?.performance_tags)
                    ? metadata.performance_tags.filter((tag): tag is string => typeof tag === 'string')
                    : [],
                notes: optionalSafeText(row.notes),
                sets: setRows.map((setRow) => ({
                    setNumber: finiteNumber(setRow.set_number),
                    reps: finiteNumber(setRow.reps),
                    weightKg: finiteNumber(setRow.weight_kg),
                    rpe: finiteNumber(setRow.rpe),
                    setType: optionalSafeText(setRow.set_type),
                    isCompleted: typeof setRow.is_completed === 'boolean' ? setRow.is_completed : null,
                    loggedAt: normalizeIsoDate(setRow.logged_at),
                    notes: optionalSafeText(setRow.notes),
                    timeSeconds: positiveNumberOrNull(setRow.time_seconds),
                    distanceMeters: positiveNumberOrNull(setRow.distance_meters),
                })),
            };
        });
}

function durationFromStartedCompleted(startedAt: unknown, completedAt: string) {
    const started = typeof startedAt === 'string' ? new Date(startedAt) : null;
    const completed = new Date(completedAt);
    if (!started || Number.isNaN(started.getTime()) || Number.isNaN(completed.getTime())) {
        return null;
    }

    const minutes = Math.round((completed.getTime() - started.getTime()) / 60000);
    return minutes > 0 ? minutes : null;
}

function normalizeIsoDate(value: unknown) {
    if (typeof value !== 'string') return null;
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return null;
    return parsed.toISOString();
}

function calendarDateForIso(value: string, timeZone: string) {
    return getDateStringInTimeZone(new Date(value), timeZone);
}

export function normalizeCompletedWorkoutSession(
    row: WorkoutSessionRow,
    timeZone: string,
    planIdentity: CompletedActivityPlanIdentity | null = null,
): CompletedPlannerActivity | null {
    const completedAt = normalizeIsoDate(row.completed_at);
    if (!completedAt || row.id == null) return null;

    const snapshot = row.start_snapshot && typeof row.start_snapshot === 'object' ? row.start_snapshot : null;
    const display = snapshot?.display && typeof snapshot.display === 'object' ? snapshot.display : null;
    const summary = row.summary && typeof row.summary === 'object' ? row.summary : null;
    const activityType = safeText(row.session_type_label) || safeText(snapshot?.sessionTypeLabel) || 'Workout';
    const title = safeText(display?.name) || safeText(summary?.name) || activityType;
    const summaryDurationSeconds = readSummaryNumber(summary, ['duration_seconds', 'durationSeconds']);
    const summaryDurationMinutes = readSummaryNumber(summary, ['duration_minutes', 'durationMinutes']);
    const durationMinutes = summaryDurationMinutes
        ?? (summaryDurationSeconds != null ? Math.round(summaryDurationSeconds / 60) : null)
        ?? durationFromStartedCompleted(row.started_at, completedAt);

    return {
        id: activityId('saker_workout', row.id),
        source: 'saker_workout',
        date: calendarDateForIso(completedAt, timeZone),
        completedAt,
        title,
        activityType,
        durationMinutes,
        distanceMeters: readSummaryNumber(summary, ['distance_m', 'distanceMeters', 'distance_meters']),
        caloriesKcal: readSummaryNumber(summary, ['calories', 'calories_kcal', 'caloriesKcal']),
        avgHrBpm: readSummaryNumber(summary, ['avg_hr', 'avgHr', 'avg_hr_bpm', 'avgHrBpm']),
        maxHrBpm: readSummaryNumber(summary, ['max_hr', 'maxHr', 'max_hr_bpm', 'maxHrBpm']),
        elevationGainMeters: readSummaryNumber(summary, [
            'elevation_gain_m',
            'elevationGainMeters',
            'total_ascent',
            'totalAscent',
            'ascent_m',
        ]),
        plannedWorkoutId: planIdentity?.plannedWorkoutId ?? row.planned_workout_id ?? null,
        planSessionId: row.started_from_plan_session_id ?? planIdentity?.planSessionId ?? null,
        details: {
            sourceLabel: 'Saker workout',
            startedAt: normalizeIsoDate(row.started_at),
            notes: optionalSafeText(display?.description) || optionalSafeText(summary?.notes),
            summary: objectOrNull(row.summary),
            executionData: objectOrNull(row.execution_data),
            exercises: [],
        },
    };
}

export function normalizeLoggedWorkout(
    row: LoggedWorkoutRow,
    timeZone: string,
    exercises: CompletedPlannerActivityExerciseDetail[] = [],
    planIdentity: CompletedActivityPlanIdentity | null = null,
): CompletedPlannerActivity | null {
    const completedAt = normalizeIsoDate(row.logged_at);
    if (!completedAt || row.id == null) return null;

    const title = safeText(row.name) || 'Workout';
    const durationSeconds = positiveNumberOrNull(row.duration_seconds);
    // A workout logged in the app is stamped with the moment it finished, so it
    // started one duration earlier (unknown without a duration, as in the app).
    // A workout brought in by the history importer keeps the other app's START
    // time in the same column; the import's duplicate check depends on that value.
    const imported = safeText(row.external_source) === 'hevy';
    const startedAt = imported
        ? completedAt
        : durationSeconds != null
            ? new Date(Date.parse(completedAt) - durationSeconds * 1000).toISOString()
            : null;

    return {
        id: activityId('logged_workout', row.id),
        source: 'logged_workout',
        date: calendarDateForIso(completedAt, timeZone),
        completedAt,
        title,
        activityType: 'strength',
        durationMinutes: durationSeconds != null ? Math.round(durationSeconds / 60) : null,
        distanceMeters: null,
        caloriesKcal: null,
        // The app copies heart rate from a watch onto the workout it belongs to.
        avgHrBpm: positiveNumberOrNull(row.average_hr),
        maxHrBpm: positiveNumberOrNull(row.max_hr),
        elevationGainMeters: null,
        plannedWorkoutId: planIdentity?.plannedWorkoutId ?? row.planned_workout_id ?? null,
        planSessionId: planIdentity?.planSessionId ?? null,
        details: {
            sourceLabel: imported ? 'Imported workout' : 'Logged workout',
            rawSource: optionalSafeText(row.external_source),
            startedAt,
            notes: optionalSafeText(row.notes),
            summary: null,
            executionData: null,
            exercises,
        },
    };
}

export function normalizeHealthActivity(
    row: HealthActivityRow,
    timeZone: string,
    planIdentity: CompletedActivityPlanIdentity | null = null,
): CompletedPlannerActivity | null {
    const completedAt = normalizeIsoDate(row.start_time);
    if (!completedAt || row.id == null) return null;

    const activityType = safeText(row.activity_type) || 'Activity';
    const title = safeText(row.name) || activityType;
    const durationSeconds = readHealthActivityNumber(row, row.duration_seconds, ['duration_seconds', 'durationSeconds']);
    const sourceLabel = safeText(row.source) === 'fit_upload' ? 'FIT upload' : 'Health activity';

    return {
        id: activityId('health_activity', row.id),
        source: 'health_activity',
        date: calendarDateForIso(completedAt, timeZone),
        completedAt,
        title,
        activityType,
        durationMinutes: durationSeconds != null ? Math.round(durationSeconds / 60) : null,
        distanceMeters: readHealthActivityNumber(row, row.distance_m, ['distance_m', 'distanceMeters', 'distance_meters']),
        caloriesKcal: readHealthActivityNumber(row, row.calories, ['calories', 'calories_kcal', 'caloriesKcal']),
        avgHrBpm: readHealthActivityNumber(
            row,
            row.avg_hr,
            [
                'avg_hr',
                'avgHr',
                'avg_hr_bpm',
                'avgHrBpm',
                'average_hr',
                'averageHr',
                'average_heart_rate',
                'averageHeartRate',
                'average_bpm',
                'averageBpm',
                'heart_rate_avg',
                'heartRateAverage',
            ],
            ['average', 'avg', 'mean', 'average_bpm', 'avg_bpm', 'averageBpm', 'avgBpm'],
        ),
        maxHrBpm: readHealthActivityNumber(
            row,
            row.max_hr,
            [
                'max_hr',
                'maxHr',
                'max_hr_bpm',
                'maxHrBpm',
                'maximum_hr',
                'maximumHr',
                'max_heart_rate',
                'maxHeartRate',
                'maximum_heart_rate',
                'maximumHeartRate',
                'max_bpm',
                'maxBpm',
            ],
            ['max', 'maximum', 'max_bpm', 'maxBpm'],
        ),
        elevationGainMeters: readHealthActivityNumber(
            row,
            null,
            [
                'elevation_gain_m',
                'elevationGainMeters',
                'total_ascent',
                'totalAscent',
                'ascent_m',
            ],
        ),
        plannedWorkoutId: planIdentity?.plannedWorkoutId ?? null,
        planSessionId: planIdentity?.planSessionId ?? null,
        details: {
            sourceLabel,
            rawSource: optionalSafeText(row.source),
            startedAt: completedAt,
            notes: optionalSafeText(objectOrNull(row.manual_overrides)?.notes),
            summary: objectOrNull(row.summary),
            executionData: objectOrNull(row.manual_overrides),
            exercises: [],
        },
    };
}

export function filterCompletedPlannerActivitiesByLookback(
    activities: CompletedPlannerActivity[],
    lookbackDate: string,
) {
    return activities
        .filter((activity) => activity.date >= lookbackDate)
        .sort((left, right) => left.completedAt.localeCompare(right.completedAt));
}

function sourceStatusFromActivities(input: {
    hasError: boolean;
    activities: CompletedPlannerActivity[];
    source: CompletedPlannerActivitySource;
}): CompletedPlannerActivitySourceStatus {
    if (input.hasError) return 'error';
    return input.activities.some((activity) => activity.source === input.source) ? 'loaded' : 'empty';
}

export async function loadCompletedPlannerActivityResult(input: {
    client: SupabaseLikeClient;
    userId: string;
    lookbackDate: string;
    timeZone?: string | null;
    browserTimeZone?: string | null;
    /** Read only these sources. A source left out is reported as empty. */
    sources?: readonly CompletedPlannerActivitySource[];
}): Promise<CompletedPlannerActivityLoadResult> {
    const wanted = (source: CompletedPlannerActivitySource) => !input.sources || input.sources.includes(source);
    const skipped = Promise.resolve({ data: [] as any[], error: null as unknown });
    const timeZone = resolveEffectivePlanTimeZone({
        planTimeZone: input.timeZone,
        browserTimeZone: input.browserTimeZone,
    }) ?? 'UTC';
    const queryStart = `${addDaysToDateString(input.lookbackDate, -1)}T00:00:00.000Z`;

    const [workoutResponse, loggedWorkoutResponse, healthResponse] = await Promise.all([
        !wanted('saker_workout') ? skipped : readAllRowsResponse(() => input.client
            .from('workout_sessions')
            .select('id, planned_workout_id, started_from_plan_session_id, started_at, completed_at, session_type_label, start_snapshot, execution_data, summary')
            .eq('user_id', input.userId)
            .eq('status', 'completed')
            .gte('completed_at', queryStart)
            .order('completed_at', { ascending: true })
            .order("id", { ascending: true })),
        !wanted('logged_workout') ? skipped : readAllRowsResponse(() => input.client
            .from('workouts')
            .select('id, planned_workout_id, name, workout_date, duration_seconds, notes, logged_at, average_hr, max_hr, external_source')
            .eq('user_id', input.userId)
            .gte('logged_at', queryStart)
            .order('logged_at', { ascending: true })
            .order("id", { ascending: true })),
        !wanted('health_activity') ? skipped : readAllRowsResponse(() => input.client
            .from('health_activities')
            .select('id, activity_type, name, start_time, duration_seconds, distance_m, calories, avg_hr, max_hr, source, summary, manual_overrides')
            .eq('user_id', input.userId)
            .gte('start_time', queryStart)
            .order('start_time', { ascending: true })
            .order("id", { ascending: true })),
    ]);

    if (workoutResponse.error && loggedWorkoutResponse.error && healthResponse.error) {
        throw new Error('Failed to load completed activities.');
    }

    const workoutSessionRows = (workoutResponse.error ? [] : workoutResponse.data ?? []) as WorkoutSessionRow[];
    const loggedWorkoutRows = ((loggedWorkoutResponse.error ? [] : loggedWorkoutResponse.data ?? []) as LoggedWorkoutRow[])
        .filter((row) => row.id != null);
    const healthRows = ((healthResponse.error ? [] : healthResponse.data ?? []) as HealthActivityRow[])
        .filter((row) => row.id != null);

    let loggedWorkoutExercisesByWorkoutId = new Map<number | string, CompletedPlannerActivityExerciseDetail[]>();
    let detailsError=false;
    if (!loggedWorkoutResponse.error) {
        try { loggedWorkoutExercisesByWorkoutId = await loadLoggedWorkoutExerciseDetails({
            client: input.client,
            userId: input.userId,
            workouts: loggedWorkoutRows,
        }); } catch { detailsError=true; }
    }

    const plannedCompletionIdentities = await loadPlannedCompletionIdentities({
        client: input.client,
        userId: input.userId,
        plannedWorkoutIds: [
            ...workoutSessionRows.map((row) => row.planned_workout_id),
            ...loggedWorkoutRows.map((row) => row.planned_workout_id),
        ].filter((id): id is number | string => id != null),
        completedWorkoutIds: loggedWorkoutRows.map((row) => row.id).filter((id): id is number | string => id != null),
        completedHealthActivityIds: healthRows.map((row) => row.id).filter((id): id is number | string => id != null),
    });

    const activities = [
        ...workoutSessionRows
            .map((row) => normalizeCompletedWorkoutSession(
                row,
                timeZone,
                row.planned_workout_id == null
                    ? null
                    : plannedCompletionIdentities.byPlannedWorkoutId.get(String(row.planned_workout_id)) ?? null,
            )),
        ...loggedWorkoutRows
            .map((row) => normalizeLoggedWorkout(
                row,
                timeZone,
                row.id == null ? [] : loggedWorkoutExercisesByWorkoutId.get(row.id) ?? [],
                row.id == null
                    ? null
                    : plannedCompletionIdentities.byCompletedWorkoutId.get(String(row.id))
                        ?? (row.planned_workout_id == null
                            ? null
                            : plannedCompletionIdentities.byPlannedWorkoutId.get(String(row.planned_workout_id)) ?? null),
            )),
        ...healthRows
            .map((row) => normalizeHealthActivity(
                row,
                timeZone,
                row.id == null
                    ? null
                    : plannedCompletionIdentities.byCompletedHealthActivityId.get(String(row.id)) ?? null,
            )),
    ].filter((activity): activity is CompletedPlannerActivity => activity != null);

    const inRange = filterCompletedPlannerActivitiesByLookback(activities, input.lookbackDate);
    // Mark second records of one session; each page decides whether to hide them.
    const duplicateOf = findDuplicateActivities(inRange);
    const filteredActivities = inRange.map((activity) => ({ ...activity, duplicateOf: duplicateOf.get(activity.id) ?? null }));

    return {
        activities: filteredActivities,
        sourceStatus: {
            sakerWorkouts: sourceStatusFromActivities({
                activities: filteredActivities,
                hasError: Boolean(workoutResponse.error),
                source: 'saker_workout',
            }),
            loggedWorkouts: sourceStatusFromActivities({
                activities: filteredActivities,
                hasError: Boolean(loggedWorkoutResponse.error) || detailsError,
                source: 'logged_workout',
            }),
            healthActivities: sourceStatusFromActivities({
                activities: filteredActivities,
                hasError: Boolean(healthResponse.error),
                source: 'health_activity',
            }),
        },
    };
}

export async function loadCompletedPlannerActivities(input: {
    client: SupabaseLikeClient;
    userId: string;
    lookbackDate: string;
    timeZone?: string | null;
    browserTimeZone?: string | null;
}): Promise<CompletedPlannerActivity[]> {
    return (await loadCompletedPlannerActivityResult(input)).activities;
}

function mergePlannedCompletionRows(
    maps: PlannedCompletionIdentityMaps,
    rows: PlannedWorkoutLinkRow[],
) {
    for (const row of rows) {
        if (row.id == null) continue;
        const identity = {
            plannedWorkoutId: row.id,
            planSessionId: row.plan_session_id ?? null,
        };
        maps.byPlannedWorkoutId.set(String(row.id), identity);
        if (row.completed_workout_id != null) {
            maps.byCompletedWorkoutId.set(String(row.completed_workout_id), identity);
        }
        if (row.completed_health_activity_id != null) {
            maps.byCompletedHealthActivityId.set(String(row.completed_health_activity_id), identity);
        }
    }
}

async function loadPlannedCompletionIdentities(input: {
    client: SupabaseLikeClient;
    userId: string;
    plannedWorkoutIds: Array<number | string>;
    completedWorkoutIds: Array<number | string>;
    completedHealthActivityIds: Array<number | string>;
}): Promise<PlannedCompletionIdentityMaps> {
    const maps: PlannedCompletionIdentityMaps = {
        byPlannedWorkoutId: new Map(),
        byCompletedWorkoutId: new Map(),
        byCompletedHealthActivityId: new Map(),
    };

    const queries: Promise<any>[] = [];
    const selectColumns = 'id, plan_session_id, completed_workout_id, completed_health_activity_id';
    const plannedWorkoutIds = uniqueIdentityValues(input.plannedWorkoutIds);
    const completedWorkoutIds = uniqueIdentityValues(input.completedWorkoutIds);
    const completedHealthActivityIds = uniqueIdentityValues(input.completedHealthActivityIds);

    if (plannedWorkoutIds.length > 0) {
        queries.push(readRowsForIdsResponse(plannedWorkoutIds, (pageIds) => input.client
            .from('planned_workouts')
            .select(selectColumns)
            .eq('user_id', input.userId)
            .in('id', pageIds)
            .order("id", { ascending: true })));
    }

    if (completedWorkoutIds.length > 0) {
        queries.push(readRowsForIdsResponse(completedWorkoutIds, (pageIds) => input.client
            .from('planned_workouts')
            .select(selectColumns)
            .eq('user_id', input.userId)
            .in('completed_workout_id', pageIds)
            .order("id", { ascending: true })));
    }

    if (completedHealthActivityIds.length > 0) {
        queries.push(readRowsForIdsResponse(completedHealthActivityIds, (pageIds) => input.client
            .from('planned_workouts')
            .select(selectColumns)
            .eq('user_id', input.userId)
            .in('completed_health_activity_id', pageIds)
            .order("id", { ascending: true })));
    }

    if (queries.length === 0) return maps;

    const responses = await Promise.allSettled(queries);
    for (const response of responses) {
        if (response.status !== 'fulfilled' || response.value?.error) continue;
        mergePlannedCompletionRows(maps, (response.value.data ?? []) as PlannedWorkoutLinkRow[]);
    }

    return maps;
}

function uniqueIdentityValues(values: Array<number | string>) {
    const seen = new Set<string>();
    const unique: Array<number | string> = [];
    for (const value of values) {
        const key = String(value);
        if (seen.has(key)) continue;
        seen.add(key);
        unique.push(value);
    }
    return unique;
}

async function loadLoggedWorkoutExerciseDetails(input: {
    client: SupabaseLikeClient;
    userId: string;
    workouts: LoggedWorkoutRow[];
}): Promise<Map<number | string, CompletedPlannerActivityExerciseDetail[]>> {
    const workoutIds = input.workouts
        .map((row) => row.id)
        .filter((id): id is number | string => id != null);
    if (workoutIds.length === 0) {
        return new Map();
    }

    const exerciseResponse = await readRowsForIdsResponse(workoutIds, (pageIds) => input.client
        .from('workout_exercises')
        .select('id, workout_id, exercise_id, user_exercise_id, order_index, notes')
        .eq('user_id', input.userId)
        .in('workout_id', pageIds)
        .order('order_index', { ascending: true })
        .order("id", { ascending: true }));

    if (exerciseResponse.error) throw exerciseResponse.error;

    const exerciseRows = ((exerciseResponse.data ?? []) as WorkoutExerciseRow[])
        .filter((row) => row.id != null && row.workout_id != null);
    const exerciseIds = exerciseRows.map((row) => row.id).filter((id): id is number | string => id != null);

    let setRows: ExerciseSetRow[] = [];
    if (exerciseIds.length > 0) {
        const setResponse = await readRowsForIdsResponse(exerciseIds, (pageIds) => input.client
            .from('exercise_sets')
            .select('workout_exercise_id, set_number, reps, weight_kg, rpe, is_completed, set_type, logged_at, notes, time_seconds, distance_meters')
            .in('workout_exercise_id', pageIds)
            .eq('is_completed', true)
            .order('set_number', { ascending: true })
            .order("id", { ascending: true }));
        if (setResponse.error) throw setResponse.error;
        if (!setResponse.error) {
            setRows = (setResponse.data ?? []) as ExerciseSetRow[];
        }
    }

    const officialExerciseIds = Array.from(new Set(
        exerciseRows.map((row) => row.exercise_id).filter((id): id is string => !!id),
    ));
    const userExerciseIds = Array.from(new Set(
        exerciseRows.map((row) => row.user_exercise_id).filter((id): id is string => !!id),
    ));

    const [officialMetadata, userMetadata] = await Promise.all([
        loadExerciseMetadata(input.client, 'exercises', officialExerciseIds),
        loadExerciseMetadata(input.client, 'user_exercises', userExerciseIds, input.userId),
    ]);

    const exerciseRowsByWorkoutId = new Map<number | string, WorkoutExerciseRow[]>();
    for (const row of exerciseRows) {
        if (row.workout_id == null) continue;
        exerciseRowsByWorkoutId.set(row.workout_id, [
            ...(exerciseRowsByWorkoutId.get(row.workout_id) ?? []),
            row,
        ]);
    }

    const setsByExerciseId = new Map<number | string, ExerciseSetRow[]>();
    for (const row of setRows) {
        if (row.workout_exercise_id == null) continue;
        setsByExerciseId.set(row.workout_exercise_id, [
            ...(setsByExerciseId.get(row.workout_exercise_id) ?? []),
            row,
        ]);
    }

    return new Map(workoutIds.map((workoutId) => [
        workoutId,
        buildLoggedWorkoutExercises(
            workoutId,
            exerciseRowsByWorkoutId,
            setsByExerciseId,
            officialMetadata,
            userMetadata,
        ),
    ]));
}

async function loadExerciseMetadata(
    client: SupabaseLikeClient,
    table: 'exercises' | 'user_exercises',
    ids: string[],
    userId?: string,
) {
    if (ids.length === 0) {
        return new Map<string, ExerciseMetadataRow>();
    }

    const response = await readRowsForIdsResponse(ids,(pageIds)=>{
        let query=client.from(table).select('id, canonical_name, variation, position, grip, equipment, movement_pattern, performance_tags, primary_muscle, secondary_muscles').in('id',pageIds);
        if(table==='user_exercises' && userId)query=query.eq('user_id',userId);
        return query.order('id',{ascending:true});
    });
    if(response.error)throw response.error;

    return new Map(((response.data ?? []) as ExerciseMetadataRow[])
        .filter((row) => row.id)
        .map((row) => [String(row.id), row]));
}

/** Warm-up sets ("W", "warmup", "warm-up") don't count toward strength scores or volume. */
export function isWarmupSetType(setType: string | null | undefined) {
    return typeof setType === 'string' && /^(w|warm[\s_-]?up)$/i.test(setType.trim());
}
