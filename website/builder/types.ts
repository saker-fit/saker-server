import type { ExerciseMatchIdentity } from '../lib/exercises/approvedCatalog.ts';
import type { ExerciseSetType } from '../lib/plans/setTypes.ts';
import type { SessionSnapshot } from '../lib/templates/snapshots.ts';
import type { GenericWorkoutType, SessionIntent, WorkoutFormat } from '../lib/templates/sessionTypes.ts';
import { GENERIC_WORKOUT_TYPE_LABELS, GENERIC_WORKOUT_TYPES } from '../lib/templates/sessionTypes.ts';

// ─── .saker Schema Types ────────────────────────────────────────

export type SessionDurationMode = 'auto' | 'manual';
export type BuilderExerciseFilterMode = 'all' | 'exclude_equipment' | 'include_only_equipment';

export interface BuilderSettings {
    nutritionEnabled: boolean;
    exerciseFilterMode: BuilderExerciseFilterMode;
    filteredEquipment: string[];
    hiddenExerciseKeys: string[];
}

export interface Session {
    /** Internal UUID — exported only as an internal passthrough for builder hydration */
    id: string;
    /** Relative day number: "1", "2", "15" — Day 1 is the start */
    date: string;
    /** Auto-calculated: Math.ceil(parseInt(date) / 7) */
    week: number;
    /** Training phase: "Base", "Build", "Peak", "Deload", or custom */
    phase: string;
    /** Session type: "Strength: Push", "Cardio: Easy Run", etc. */
    type: string;
    /** Duration in minutes */
    duration: number;
    /** Whether duration is manually entered or derived from session content */
    durationMode?: SessionDurationMode;
    /** Short label: "Push", "Tempo Run", etc. */
    exercise: string;
    /** Multi-line workout prescription (sets/reps) */
    protocol: string;
    /** Coaching cues / context */
    notes: string;
    /** Short searchable labels for template/session display */
    tags?: string[];
    /** Session-wide effort type for rep-based exercise editing */
    effortMode?: ExerciseEffortMode;
    /** Stable builder session type key */
    sessionTypeKey?: string;
    /** Stable builder session type label */
    sessionTypeLabel?: string;
    /** Structural session format used for rendering, editing, and persistence */
    workoutFormat?: WorkoutFormat;
    /** Training intent / session goal kept distinct from structure */
    sessionIntent?: SessionIntent;
    /** Source reusable template definition id */
    sourceTemplateId?: string | null;
    /** Source reusable template version id */
    sourceTemplateVersionId?: string | null;
    /** Source template origin */
    sourceTemplateOrigin?: 'system' | 'user' | null;
    /** Frozen draft snapshot for canonical plan/publish flows */
    sessionSnapshot?: SessionSnapshot | null;
    /** Whether the scheduled content has diverged from its template source */
    isDetached?: boolean;
    detachedFromTemplateAt?: string | null;
    detachedFromTemplateVersionId?: string | null;
}

/** Per-day nutrition targets — static (hardcoded macros) or dynamic (TDEE-based) */
export type NutritionTargetType = 'static' | 'dynamic';

export interface NutritionTarget {
    targetType: NutritionTargetType;
    /** Static fields — used when targetType === 'static' */
    calories: number;
    protein: number;
    carbs: number;
    fat: number;
    /** Dynamic fields — used when targetType === 'dynamic' */
    tdeeOffset: number;        // kcal offset from TDEE (e.g. 0, +500, -300)
    proteinPerLb: number;      // g protein per lb body weight
    carbPercentage: number;    // 0–100, % of remaining cals (after protein) from carbs; UI-side value
}

/** Phase schedule entry — one per phase block in the plan */
export interface PhaseScheduleEntry {
    phase: string;
    weeks: number;
}

/** The exported .saker file shape (Session minus the internal id) */
export interface SakerPlanSession extends Omit<Session, 'id'> {
    /** Internal-only passthrough for builder export/import and device->builder hydration */
    id?: string;
}

export interface SakerPlan {
    name: string;
    description: string;
    sessions: SakerPlanSession[];
    /** Optional phase schedule — auto-derived from session phases */
    phaseSchedule?: PhaseScheduleEntry[];
    /** Optional per-day nutrition targets, keyed by relative day string ("1", "15", etc.) */
    nutritionTargets?: Record<string, NutritionTarget>;
    /** Plan start date (YYYY-MM-DD) — set when loading from Supabase, used to highlight current day */
    startDate?: string;
    /** Internal-only passthrough for device->builder hydration */
    exerciseSelectionsBySession?: Record<string, BuilderExerciseSelection[]>;
}

export interface LoadedDeviceSessionIdentity {
    originalPlanSessionId: number | string;
    originalPlannedWorkoutId?: number | string | null;
}

export interface LoadedDeviceMetadata {
    loadedDeviceProgramId: number | string;
    loadedDeviceRevision?: string;
    loadedDeviceSessionIdentityByImportedSessionId: Record<string, LoadedDeviceSessionIdentity>;
}

// ─── Sidebar Templates ──────────────────────────────────────────

export interface WorkoutTemplate {
    id: string;
    label: string;
    icon: string; // lucide icon name
    color: string; // accent color for the card
    defaults: TemplateDefaults;
    description?: string;
    templateKind?: 'workout' | 'recovery';
    genericWorkoutType?: GenericWorkoutType;
    templateType?: string;
    origin?: 'system' | 'user';
    lifecycleState?: 'active' | 'archived';
    visibilityState?: 'visible' | 'hidden';
    isPinned?: boolean;
    templateId?: string;
    templateVersionId?: string;
    sessionSnapshot?: SessionSnapshot | null;
    contentType?: 'strength_v1' | 'protocol_v1';
    contentSubtype?: string;
    canEditDefaults?: boolean;
}

export interface TemplateDefaults extends Partial<Omit<Session, 'id' | 'date' | 'week'>> {
    genericWorkoutType?: GenericWorkoutType;
}

// ─── Phase & Type Options ───────────────────────────────────────

export const DEFAULT_PHASES = [
    'Base',
    'Build',
    'Peak',
    'Deload',
    'Recovery',
] as const;

/** Generic workout type keys (e.g. "strength", "run") — used as session.type values */
export const TYPE_OPTIONS: readonly string[] = [...GENERIC_WORKOUT_TYPES];

/** Display-friendly labels for the type dropdown */
export const TYPE_OPTION_LABELS: Readonly<Record<string, string>> = GENERIC_WORKOUT_TYPE_LABELS;

export const WORKOUT_TEMPLATES: WorkoutTemplate[] = [
    {
        id: 'tpl-strength',
        label: 'Strength',
        icon: 'Dumbbell',
        color: '#EF4444',
        defaults: {
            genericWorkoutType: 'strength',
            type: 'strength',
            phase: 'Base',
            duration: 60,
            exercise: 'Strength',
            protocol: '',
            notes: '',
            sessionTypeKey: 'strength.full_body',
            sessionTypeLabel: 'Strength: Full Body',
        },
        templateKind: 'workout',
        genericWorkoutType: 'strength',
        templateType: 'strength',
        origin: 'system',
        lifecycleState: 'active',
        visibilityState: 'visible',
        canEditDefaults: true,
    },
    {
        id: 'tpl-run',
        label: 'Run',
        icon: 'Footprints',
        color: '#22C55E',
        defaults: {
            genericWorkoutType: 'run',
            type: 'run',
            phase: 'Base',
            duration: 45,
            exercise: 'Run',
            protocol: '',
            notes: '',
            sessionTypeKey: 'run.easy',
            sessionTypeLabel: 'Cardio: Easy Run',
        },
        templateKind: 'workout',
        genericWorkoutType: 'run',
        templateType: 'run',
        origin: 'system',
        lifecycleState: 'active',
        visibilityState: 'visible',
        canEditDefaults: true,
    },
    {
        id: 'tpl-bike',
        label: 'Bike',
        icon: 'Bike',
        color: '#F59E0B',
        defaults: {
            genericWorkoutType: 'bike',
            type: 'bike',
            phase: 'Base',
            duration: 60,
            exercise: 'Bike',
            protocol: '',
            notes: '',
            sessionTypeKey: 'bike.endurance',
            sessionTypeLabel: 'Cardio: Bike',
        },
        templateKind: 'workout',
        genericWorkoutType: 'bike',
        templateType: 'bike',
        origin: 'system',
        lifecycleState: 'active',
        visibilityState: 'visible',
        canEditDefaults: true,
    },
    {
        id: 'tpl-swim',
        label: 'Swim',
        icon: 'Waves',
        color: '#06B6D4',
        defaults: {
            genericWorkoutType: 'swim',
            type: 'swim',
            phase: 'Base',
            duration: 45,
            exercise: 'Swim',
            protocol: '',
            notes: '',
            sessionTypeKey: 'swim.endurance',
            sessionTypeLabel: 'Cardio: Swim',
        },
        templateKind: 'workout',
        genericWorkoutType: 'swim',
        templateType: 'swim',
        origin: 'system',
        lifecycleState: 'active',
        visibilityState: 'visible',
        canEditDefaults: true,
    },
];

// ─── Strength Exercise Library ──────────────────────────────────

export interface ExerciseSet {
    reps: string;
    weight: string;
    effort?: string;
    /** Legacy alias kept readable for older saved routines/templates. */
    rpe?: string;
    time: string;
    setType?: ExerciseSetType;
}

export type ExerciseEffortMode = 'off' | 'rpe' | 'rir';

export interface ExerciseEntry {
    name: string;
    sets: ExerciseSet[];
    restSeconds: number;
    notes: string;
    prescriptionType?: 'reps' | 'time';
    effortMode?: ExerciseEffortMode;
    exerciseIdentity?: ExerciseMatchIdentity;
}

export type BuilderExerciseSourceType = 'official' | 'user';

export interface BuilderExerciseSelection extends ExerciseMatchIdentity {
    lineIndex: number;
}

// ─── Saved Routines ─────────────────────────────────────────────

export interface SavedRoutine {
    id: string;
    name: string;
    color: string;
    type: string;
    workoutFormat?: WorkoutFormat;
    sessionIntent?: SessionIntent;
    sessionTypeKey?: string;
    sessionTypeLabel?: string;
    duration: number;
    exercises: ExerciseEntry[];
    notes: string;
}

// ─── Cardio Interval Types ──────────────────────────────────────

export type IntervalType = 'Warmup' | 'Work' | 'Recovery' | 'Cooldown';
export type DistanceUnit = 'mi' | 'km' | 'm' | 'yd';

export interface IntervalEntry {
    id: string;
    type: IntervalType;
    distance?: number;
    distanceUnit?: DistanceUnit;
    durationSec?: number;
    target: string;
}

export const INTERVAL_PRESETS = [
    { label: '4 × 400m', intervals: 4, distance: 400, unit: 'm' as DistanceUnit, type: 'Work' as IntervalType },
    { label: '8 × 200m', intervals: 8, distance: 200, unit: 'm' as DistanceUnit, type: 'Work' as IntervalType },
    { label: '6 × 800m', intervals: 6, distance: 800, unit: 'm' as DistanceUnit, type: 'Work' as IntervalType },
    { label: '4 × 1km', intervals: 4, distance: 1, unit: 'km' as DistanceUnit, type: 'Work' as IntervalType },
    { label: '3 × 1mi', intervals: 3, distance: 1, unit: 'mi' as DistanceUnit, type: 'Work' as IntervalType },
] as const;
