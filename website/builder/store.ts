import { create } from 'zustand';
import { z } from 'zod';
import {
    compileBuilderPlan,
    compileNonStrengthProtocolToSteps,
    resolveStrengthSessionRows,
    type CompilePlanIssue,
} from '../lib/plans/builderCompile.ts';
import {
    computePhaseSchedule,
    getWeekPhaseInfoFromSchedule,
    type WeekPhaseInfo,
} from '../lib/plans/phaseSchedule.ts';
import {
    formatStableExerciseProtocolLabel,
    loadApprovedExerciseCatalog,
} from '../lib/exercises/approvedCatalog.ts';
import { supabase } from './supabaseClient.ts';
import { buildBuilderExerciseSelection } from './exerciseSelections.ts';
import { resolveTemplateDefaults } from './templateDefaults.ts';
import { normalizeSessionTags } from './sessionTags.ts';
import {
    parseStrengthProtocol,
    looksLikeStructuredExerciseProtocol,
    replaceStrengthProtocolLineName,
} from '../lib/plans/strengthProtocol.ts';
import { coerceExerciseSetType } from '../lib/plans/setTypes.ts';
import { serializeExerciseProtocol } from './exerciseProtocol.ts';
import {
    buildSessionSnapshotFromCompiledSession,
    normalizeSessionSnapshot,
    renderSessionSnapshotToProtocol,
    sessionSnapshotSchema,
    sessionIntentSchema,
    type SessionSnapshot,
    workoutFormatSchema,
} from '../lib/templates/snapshots.ts';
import {
    getSessionTypeMetaFromLabel,
    isWorkoutFormatExerciseBased,
    normalizeSessionClassification,
    sessionTypeSupportsStructuredExercises,
    validateSessionClassification,
} from '../lib/templates/sessionTypes.ts';
import type {
    Session,
    SakerPlan,
    SavedRoutine,
    ExerciseEntry,
    WorkoutTemplate,
    PhaseScheduleEntry,
    NutritionTarget,
    BuilderExerciseSelection,
    LoadedDeviceSessionIdentity,
    LoadedDeviceMetadata,
    BuilderSettings,
} from './types.ts';
import { DEFAULT_PHASES } from './types.ts';
import {
    syncSessionDuration,
    type SessionDurationCapabilities,
} from './sessionDuration.ts';
import type { CompletedPlannerActivity } from './completedActivities.ts';

z.config({ jitless: true });

// ─── Helpers ────────────────────────────────────────────────────

let _uid = 0;
const uid = () => `session-${Date.now()}-${++_uid}`;
const rid = () => `routine-${Date.now()}-${++_uid}`;

const calcWeek = (date: string): number => Math.ceil(parseInt(date, 10) / 7);

const DETACHING_FIELDS = new Set([
    'phase',
    'type',
    'duration',
    'exercise',
    'protocol',
    'notes',
    'workoutFormat',
    'sessionIntent',
    'tags',
]);

function shouldDetachTemplateSession(patch: Partial<Omit<Session, 'id' | 'week'>>): boolean {
    return Object.keys(patch).some((key) => DETACHING_FIELDS.has(key));
}

function getStructuredExerciseSignal(
    session: Pick<Session, 'type' | 'protocol' | 'sessionTypeKey' | 'sessionTypeLabel' | 'workoutFormat' | 'sessionIntent' | 'sessionSnapshot'>,
): boolean {
    const snapshot = session.sessionSnapshot ? normalizeSessionSnapshot(session.sessionSnapshot) : null;
    const supportsStructuredExercises = sessionTypeSupportsStructuredExercises({
        type: session.type,
        sessionTypeKey: session.sessionTypeKey ?? snapshot?.sessionTypeKey,
        sessionTypeLabel: session.sessionTypeLabel ?? snapshot?.sessionTypeLabel,
    });
    if (!supportsStructuredExercises) {
        return false;
    }

    if (snapshot?.contentType === 'strength_v1') {
        return true;
    }

    if (session.type === 'strength' || session.type.startsWith('Strength:')) {
        return true;
    }

    if (isWorkoutFormatExerciseBased(session.workoutFormat || 'rest')) {
        return true;
    }

    return looksLikeStructuredExerciseProtocol(session.protocol || '');
}

function normalizeSessionClassificationForState(
    session: Pick<Session, 'type' | 'protocol' | 'sessionTypeKey' | 'sessionTypeLabel' | 'workoutFormat' | 'sessionIntent' | 'sessionSnapshot'>,
) {
    const snapshot = session.sessionSnapshot ? normalizeSessionSnapshot(session.sessionSnapshot) : null;
    return normalizeSessionClassification({
        type: session.type,
        sessionTypeKey: session.sessionTypeKey ?? snapshot?.sessionTypeKey,
        sessionTypeLabel: session.sessionTypeLabel ?? snapshot?.sessionTypeLabel,
        workoutFormat: session.workoutFormat ?? snapshot?.workoutFormat,
        sessionIntent: session.sessionIntent ?? snapshot?.sessionIntent,
        contentType: snapshot?.contentType ?? null,
        hasStructuredExercises: getStructuredExerciseSignal(session),
    });
}

function sessionUsesStructuredExerciseEditor(
    session: Pick<Session, 'type' | 'protocol' | 'sessionTypeKey' | 'sessionTypeLabel' | 'workoutFormat' | 'sessionIntent' | 'sessionSnapshot'>,
): boolean {
    return isWorkoutFormatExerciseBased(normalizeSessionClassificationForState(session).workoutFormat);
}

function sessionPatchTouchesClassification(
    patch: Partial<Omit<Session, 'id' | 'week'>>,
): boolean {
    return (
        patch.type !== undefined
        || patch.sessionTypeKey !== undefined
        || patch.sessionTypeLabel !== undefined
        || patch.workoutFormat !== undefined
        || patch.sessionIntent !== undefined
    );
}

function prepareSessionPatchForTransition(
    current: Session,
    patch: Partial<Omit<Session, 'id' | 'week'>>,
): Partial<Omit<Session, 'id' | 'week'>> {
    const nextPatch: Partial<Omit<Session, 'id' | 'week'>> = { ...patch };
    const typeChanged = typeof patch.type === 'string' && patch.type !== current.type;

    if (typeChanged) {
        const nextTypeMeta = getSessionTypeMetaFromLabel(patch.type);
        if (patch.sessionTypeKey === undefined) {
            nextPatch.sessionTypeKey = nextTypeMeta.key;
        }
        if (patch.sessionTypeLabel === undefined) {
            nextPatch.sessionTypeLabel = nextTypeMeta.label;
        }
        if (patch.workoutFormat === undefined) {
            nextPatch.workoutFormat = nextTypeMeta.defaultWorkoutFormat;
        }
        if (patch.sessionIntent === undefined) {
            nextPatch.sessionIntent = nextTypeMeta.sessionIntent;
        }
    }

    if (sessionPatchTouchesClassification(nextPatch) && patch.sessionSnapshot === undefined) {
        nextPatch.sessionSnapshot = null;
    }

    return nextPatch;
}

function normalizeSessionClassificationForTransition(
    session: Pick<Session, 'type' | 'sessionTypeKey' | 'sessionTypeLabel' | 'workoutFormat' | 'sessionIntent' | 'sessionSnapshot'>,
) {
    const snapshot = session.sessionSnapshot ? normalizeSessionSnapshot(session.sessionSnapshot) : null;
    return normalizeSessionClassification({
        type: session.type,
        sessionTypeKey: session.sessionTypeKey ?? snapshot?.sessionTypeKey,
        sessionTypeLabel: session.sessionTypeLabel ?? snapshot?.sessionTypeLabel,
        workoutFormat: session.workoutFormat ?? snapshot?.workoutFormat,
        sessionIntent: session.sessionIntent ?? snapshot?.sessionIntent,
        contentType: snapshot?.contentType ?? null,
        hasStructuredExercises: false,
    });
}

function syncSessionsWithDurationMode(
    sessions: Session[],
    capabilities?: SessionDurationCapabilities | null,
): Session[] {
    return sessions.map((session) => syncSessionDuration(session, capabilities));
}
// ─── Phase Schedule Computation ─────────────────────────────────────────

// ─── Clipboard Shape ────────────────────────────────────────────

interface ClipboardData {
    /** Relative day offsets (0-based) mapped to sessions */
    days: {
        offset: number;
        sessions: Array<{
            session: Omit<Session, 'id' | 'date' | 'week'>;
            exerciseSelections: BuilderExerciseSelection[];
        }>;
        nutritionTarget?: NutritionTarget;
    }[];
}

export type BuilderImportResult =
    | { status: 'success' }
    | { status: 'review'; issues: CompilePlanIssue[] }
    | { status: 'auth_required'; issues: CompilePlanIssue[]; message: string }
    | { status: 'error'; error: string };

// ─── Store Shape ────────────────────────────────────────────────

interface BuilderState {
    workspaceOwner: string | null;
    cleanPlanSignature: string | null;
    localPersistenceError: string | null;
    pendingPublish: {id:string;signature:string} | null;
    setWorkspaceOwner: (owner: string | null) => void;
    setCleanPlanSignature: (signature:string) => void;
    getPublishRequestId: (signature:string) => string;
    recoverLegacyRoutines: (owner:string) => string;
    name: string;
    description: string;
    sessions: Session[];
    weekCount: number;
    selectedSessionId: string | null;
    durationCapabilities: SessionDurationCapabilities | null;

    // Plan start date (YYYY-MM-DD) — set when loading from Supabase
    planStartDate: string | null;
    planTimezone: string | null;
    loadedDeviceProgramId: number | string | null;
    loadedDeviceRevision: string | null;
    loadedDeviceSessionIdentityByBuilderSessionId: Record<string, LoadedDeviceSessionIdentity>;

    // Completed activity planner overlay
    completedActivitiesEnabled: boolean;
    completedActivitiesLoading: boolean;
    completedActivities: CompletedPlannerActivity[];
    completedActivityLinksBySessionId: Record<string, string>;

    // Day selection
    selectedDays: string[];
    isDragSelecting: boolean;

    // Clipboard
    clipboard: ClipboardData | null;

    // Nutrition targets per day
    nutritionTargets: Record<string, NutritionTarget>;

    // Local builder-only settings
    builderSettings: BuilderSettings;

    // Id-backed lifting exercise selections keyed by session
    exerciseSelectionsBySession: Record<string, BuilderExerciseSelection[]>;

    // Custom phases
    customPhases: string[];

    // Custom phase colors
    phaseColors: Record<string, string>;

    // Saved routines
    savedRoutines: SavedRoutine[];

    // Template overrides
    templateOverrides: Record<string, Partial<WorkoutTemplate['defaults']>>;

    // Actions — metadata
    setName: (name: string) => void;
    setDescription: (description: string) => void;
    setDurationCapabilities: (capabilities: SessionDurationCapabilities | null) => void;

    // Actions — sessions
    addSession: (session: Omit<Session, 'id' | 'week'>) => void;
    updateSession: (id: string, patch: Partial<Omit<Session, 'id' | 'week'>>) => void;
    removeSession: (id: string) => void;
    moveSession: (id: string, newDate: string) => void;

    // Actions — copy/paste
    copySelectedDays: () => void;
    copyDay: (day: string) => void;
    copyWeek: (weekNum: number) => void;
    copySession: (id: string) => void;
    pasteToDays: (startDay: string) => void;

    // Actions — weeks
    addWeek: () => void;
    duplicateWeek: (weekNum: number) => void;
    removeWeek: (weekNum: number) => void;
    reorderWeek: (fromWeek: number, direction: 'up' | 'down') => void;

    // Actions — UI
    selectSession: (id: string | null) => void;

    // Actions — day selection
    startDragSelect: (day: string) => void;
    extendDragSelect: (day: string) => void;
    endDragSelect: () => void;
    /** Tap selection for touch screens, where drag-select is not possible. */
    toggleDaySelection: (day: string) => void;
    clearDaySelection: () => void;
    setPhaseForDays: (days: string[], phase: string) => void;
    clearPhaseForDays: (days: string[]) => void;

    // Actions — custom phases
    addCustomPhase: (phase: string) => void;
    removeCustomPhase: (phase: string) => void;
    removePhase: (phase: string) => void;
    getAllPhases: () => string[];
    setPhaseColor: (phase: string, color: string) => void;

    // Actions — nutrition
    setNutritionTarget: (day: string, target: NutritionTarget) => void;
    setNutritionTargetBulk: (days: string[], target: NutritionTarget) => void;
    clearNutritionTarget: (day: string) => void;

    // Actions — builder settings
    setBuilderSettings: (patch: Partial<BuilderSettings>) => void;

    // Actions — catalog-backed exercise selections
    setExerciseSelection: (sessionId: string, selection: BuilderExerciseSelection) => void;
    setExerciseSelections: (sessionId: string, selections: BuilderExerciseSelection[]) => void;
    clearExerciseSelections: (sessionId: string, lineIndex?: number) => void;

    // Actions — routines
    saveRoutine: (routine: Omit<SavedRoutine, 'id'>) => void;
    deleteRoutine: (id: string) => void;
    addSessionFromRoutine: (routineId: string, day: string) => void;

    // Actions — template overrides
    updateTemplateDefaults: (templateId: string, patch: Partial<WorkoutTemplate['defaults']>) => void;
    getTemplateDefaults: (template: WorkoutTemplate) => WorkoutTemplate['defaults'];

    // Actions — phase schedule
    getPhaseSchedule: () => PhaseScheduleEntry[];
    getWeekPhaseInfo: (weekNum: number) => WeekPhaseInfo | null;

    // Actions — plan start date
    setPlanStartDate: (date: string | null) => void;

    // Actions — completed activity overlay
    setCompletedActivitiesEnabled: (enabled: boolean) => void;
    setCompletedActivitiesLoading: (loading: boolean) => void;
    setCompletedActivities: (activities: CompletedPlannerActivity[]) => void;
    linkCompletedActivityToSession: (sessionId: string, activityId: string) => void;
    clearCompletedActivities: () => void;

    // Actions — export / import / reset
    exportSakerJSON: () => string;
    importSakerJSON: (
        jsonStr: string,
        startDate?: string,
        planTimezone?: string | null,
        loadedDeviceMetadata?: LoadedDeviceMetadata | null,
    ) => Promise<BuilderImportResult>;
    reset: () => void;
}

let workspaceOwner: string | null = null;
function storageKey(key: string, owner = workspaceOwner) { return key + ':v2:' + (owner ?? 'guest'); }
function writeStorage(key: string, value: unknown) {
    if (typeof window === 'undefined') return;
    try { localStorage.setItem(storageKey(key), JSON.stringify(value)); }
    catch { useBuilderStore.setState({localPersistenceError:'This browser could not save your draft locally. Export a copy before leaving this page.'}); }
}
const draftSchema = z.object({
    name:z.string().max(200),description:z.string().max(1000),sessions:z.array(z.object({id:z.string(),date:z.string(),week:z.number(),phase:z.string(),type:z.string(),duration:z.number(),exercise:z.string(),protocol:z.string(),notes:z.string()}).passthrough()).max(10000),
    weekCount:z.number().int().min(1).max(200),nutritionTargets:z.record(z.string(),z.any()),exerciseSelectionsBySession:z.record(z.string(),z.array(z.any())),
    planStartDate:z.string().nullable(),planTimezone:z.string().nullable(),loadedDeviceProgramId:z.union([z.number(),z.string()]).nullable(),
    loadedDeviceRevision:z.string().nullable().default(null),loadedDeviceSessionIdentityByBuilderSessionId:z.record(z.string(),z.any()),
    cleanPlanSignature:z.string().nullable(),pendingPublish:z.object({id:z.uuid(),signature:z.string()}).nullable().default(null),
});
function pickDraft(state: BuilderState) {
    return {name:state.name,description:state.description,sessions:state.sessions,weekCount:state.weekCount,nutritionTargets:state.nutritionTargets,
        exerciseSelectionsBySession:state.exerciseSelectionsBySession,planStartDate:state.planStartDate,planTimezone:state.planTimezone,
        loadedDeviceProgramId:state.loadedDeviceProgramId,loadedDeviceRevision:state.loadedDeviceRevision,
        loadedDeviceSessionIdentityByBuilderSessionId:state.loadedDeviceSessionIdentityByBuilderSessionId,
        cleanPlanSignature:state.cleanPlanSignature,pendingPublish:state.pendingPublish};
}
function persistWorkspace(state: BuilderState) {
    if(typeof window==='undefined')return;
    try { localStorage.setItem(storageKey('saker-builder-draft',state.workspaceOwner),JSON.stringify(pickDraft(state))); }
    catch { if(!state.localPersistenceError)useBuilderStore.setState({localPersistenceError:'This browser could not save your draft locally. Export a copy before leaving this page.'}); }
}
function readWorkspace() {
    if(typeof window==='undefined')return null;
    try { const raw=localStorage.getItem(storageKey('saker-builder-draft'));if(!raw || raw.length>10000000)return null;
        const parsed=draftSchema.safeParse(JSON.parse(raw));return parsed.success ? parsed.data as ReturnType<typeof pickDraft> : null; }
    catch { return null; }
}

/**
 * Set when a signed-out visitor chooses Send to Device and is sent to sign in.
 * Session storage only: it survives the sign-in page round trip in this tab.
 */
export const PENDING_GUEST_SEND_KEY = 'saker-builder-send-after-sign-in';
export function markPendingGuestSend() {
    if (typeof window === 'undefined') return;
    try { sessionStorage.setItem(PENDING_GUEST_SEND_KEY, '1'); } catch { /* private mode */ }
}
export function hasPendingGuestSend() {
    if (typeof window === 'undefined') return false;
    try { return sessionStorage.getItem(PENDING_GUEST_SEND_KEY) === '1'; } catch { return false; }
}
export function clearPendingGuestSend() {
    if (typeof window === 'undefined') return;
    try { sessionStorage.removeItem(PENDING_GUEST_SEND_KEY); } catch { /* private mode */ }
}

// ─── Persistence ─────────────────────────────────────────────────

function loadRoutines(legacy=false): SavedRoutine[] {
    if (typeof window === 'undefined') return [];
    try {
        const raw = JSON.parse(localStorage.getItem(legacy?'saker-routines':storageKey('saker-routines')) || '[]');
        if (!Array.isArray(raw)) return [];
        return raw.filter(
            (r: any) =>
                r && typeof r.id === 'string' &&
                typeof r.name === 'string' &&
                Array.isArray(r.exercises)
        );
    } catch { return []; }
}
function saveRoutines(routines: SavedRoutine[]) {
    if (typeof window === 'undefined') return;
    writeStorage('saker-routines', routines);
}
function loadCustomPhases(): string[] {
    if (typeof window === 'undefined') return [];
    try {
        const raw = JSON.parse(localStorage.getItem(storageKey('saker-custom-phases')) || '[]');
        if (!Array.isArray(raw)) return [];
        return raw.filter((p: unknown) => typeof p === 'string' && p.length <= 50);
    } catch { return []; }
}
function saveCustomPhases(phases: string[]) {
    if (typeof window === 'undefined') return;
    writeStorage('saker-custom-phases', phases);
}
function loadPhaseColors(): Record<string, string> {
    if (typeof window === 'undefined') return {};
    try {
        const raw = JSON.parse(localStorage.getItem(storageKey('saker-phase-colors')) || '{}');
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
        const safe: Record<string, string> = {};
        for (const [k, v] of Object.entries(raw)) {
            if (typeof k === 'string' && typeof v === 'string' && k.length <= 50 && v.length <= 20) safe[k] = v;
        }
        return safe;
    } catch { return {}; }
}
function savePhaseColors(colors: Record<string, string>) {
    if (typeof window === 'undefined') return;
    writeStorage('saker-phase-colors', colors);
}
function loadBuilderSettings(): BuilderSettings {
    if (typeof window === 'undefined') {
        return {
            nutritionEnabled: true,
            exerciseFilterMode: 'all',
            filteredEquipment: [],
            hiddenExerciseKeys: [],
        };
    }

    try {
        const raw = JSON.parse(localStorage.getItem(storageKey('saker-builder-settings')) || '{}');
        const nutritionEnabled = raw?.nutritionEnabled !== false;
        const exerciseFilterMode = raw?.exerciseFilterMode === 'exclude_equipment' || raw?.exerciseFilterMode === 'include_only_equipment'
            ? raw.exerciseFilterMode
            : 'all';
        const filteredEquipment = Array.isArray(raw?.filteredEquipment)
            ? raw.filteredEquipment.filter((value: unknown) => typeof value === 'string' && value.trim().length > 0)
            : [];
        const hiddenExerciseKeys = Array.isArray(raw?.hiddenExerciseKeys)
            ? raw.hiddenExerciseKeys.filter((value: unknown) => typeof value === 'string' && value.trim().length > 0)
            : [];

        return {
            nutritionEnabled,
            exerciseFilterMode,
            filteredEquipment,
            hiddenExerciseKeys,
        };
    } catch {
        return {
            nutritionEnabled: true,
            exerciseFilterMode: 'all',
            filteredEquipment: [],
            hiddenExerciseKeys: [],
        };
    }
}
function saveBuilderSettings(settings: BuilderSettings) {
    if (typeof window === 'undefined') return;
    writeStorage('saker-builder-settings', settings);
}
function loadTemplateOverrides(): Record<string, Partial<WorkoutTemplate['defaults']>> {
    if (typeof window === 'undefined') return {};
    try {
        const raw = JSON.parse(localStorage.getItem(storageKey('saker-template-overrides')) || '{}');
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
        const safe: Record<string, Partial<WorkoutTemplate['defaults']>> = {};
        for (const [k, v] of Object.entries(raw)) {
            if (typeof k === 'string' && typeof v === 'object' && v !== null && !Array.isArray(v)) {
                safe[k] = v as Partial<WorkoutTemplate['defaults']>;
            }
        }
        return safe;
    } catch { return {}; }
}
function saveTemplateOverrides(overrides: Record<string, Partial<WorkoutTemplate['defaults']>>) {
    if (typeof window === 'undefined') return;
    writeStorage('saker-template-overrides', overrides);
}

// ─── Serialization helper ───────────────────────────────────────

function serializeExercises(exercises: ExerciseEntry[]): string {
    return serializeExerciseProtocol(exercises);
}

function cloneExerciseSelections(
    selections: BuilderExerciseSelection[] | undefined,
): BuilderExerciseSelection[] {
    return (selections ?? []).map((selection) => ({ ...selection }));
}

function buildDraftSessionSnapshot(
    session: Session,
    exerciseSelections: BuilderExerciseSelection[] | undefined,
): SessionSnapshot | null {
    const classification = normalizeSessionClassificationForState(session);
    if (session.sessionSnapshot) {
        try {
            const snapshot = normalizeSessionSnapshot(session.sessionSnapshot);
            const snapshotIsCompatible = isWorkoutFormatExerciseBased(classification.workoutFormat)
                ? snapshot.contentType === 'strength_v1'
                : snapshot.contentType === 'protocol_v1';
            if (snapshotIsCompatible) {
                return snapshot;
            }
        } catch {
        }
    }

    if (!isWorkoutFormatExerciseBased(classification.workoutFormat)) {
        const stepRows = compileNonStrengthProtocolToSteps(session.protocol || '');

        return buildSessionSnapshotFromCompiledSession({
            session: {
                ...session,
                ...classification,
            },
            stepRows,
            tags: normalizeSessionTags({ ...session, ...classification }),
            templateKind: getSessionTypeMetaFromLabel(session.sessionTypeLabel || session.type).templateKind,
        });
    }

    const parsed = parseStrengthProtocol(session.protocol || '');
    if (parsed.rows.length === 0) {
        if ((session.protocol || '').trim()) {
            return null;
        }
        return buildSessionSnapshotFromCompiledSession({
            session: {
                ...session,
                ...classification,
            },
            liftingRows: [],
            tags: normalizeSessionTags({ ...session, ...classification }),
            templateKind: getSessionTypeMetaFromLabel(session.sessionTypeLabel || session.type).templateKind,
        });
    }

    const selectionsByLine = new Map(
        (exerciseSelections ?? []).map((selection) => [selection.lineIndex, selection]),
    );
    const liftingRows = parsed.rows.flatMap((row, index) => {
        const selection = selectionsByLine.get(row.lineIndex);
        if (!selection) {
            return [];
        }

        return [{
            lineIndex: row.lineIndex,
            sourceType: selection.sourceType,
            sourceId: selection.sourceId,
            displayLabel: selection.displayLabel,
            equipmentLabel: selection.equipmentLabel,
            deterministicLabel: selection.deterministicLabel,
            loggedMetrics: [...(selection.loggedMetrics ?? [])],
            canonical_name: selection.canonical_name,
            variation: selection.variation ?? null,
            position: selection.position ?? null,
            grip: selection.grip ?? null,
            equipment: selection.equipment ?? null,
            orderIndex: index,
            restTimerSeconds: row.restSeconds,
            warmupRestTimerSeconds: row.restSeconds,
            notes: row.notes,
            sets: row.sets.map((set, setIndex) => ({
                setNumber: setIndex + 1,
                prescriptionType: set.prescriptionType,
                targetReps: set.prescriptionType === 'time' ? 0 : parseInt(set.repsText || '0', 10) || 0,
                targetRepsMax: set.prescriptionType === 'time' ? null : set.repsMax,
                targetWeightKg: 0,
                targetRpe: set.prescriptionType === 'time' || set.effortType !== 'rpe'
                    ? null
                    : (set.effortText ? parseFloat(set.effortText.replace(/^RPE\s*/i, '')) || null : null),
                targetRir: set.prescriptionType === 'time' || set.effortType !== 'rir'
                    ? null
                    : (set.effortText ? parseFloat(set.effortText.replace(/^RIR\s*/i, '')) || null : null),
                timeText: set.prescriptionType === 'time' ? set.timeText : '',
                targetDurationSeconds: set.prescriptionType === 'time' ? (set.targetDurationSeconds ?? 0) : null,
                setType: coerceExerciseSetType({ setType: set.setType }),
            })),
        }];
    });

    if (liftingRows.length === 0) {
        return null;
    }

    return buildSessionSnapshotFromCompiledSession({
        session: {
            ...session,
            ...classification,
        },
        liftingRows,
        tags: normalizeSessionTags({ ...session, ...classification }),
        templateKind: getSessionTypeMetaFromLabel(session.sessionTypeLabel || session.type).templateKind,
    });
}

function normalizeResolvedStrengthSessions(input: {
    sessions: Session[];
    selectionsBySession: Record<string, BuilderExerciseSelection[]>;
    approvedCatalog: Awaited<ReturnType<typeof loadApprovedExerciseCatalog>>;
}): {
    sessions: Session[];
    selectionsBySession: Record<string, BuilderExerciseSelection[]>;
} {
    const normalizedSessions = input.sessions.map((session) => ({ ...session }));
    const normalizedSelectionsBySession: Record<string, BuilderExerciseSelection[]> = {};

    for (const session of normalizedSessions) {
        if (!sessionUsesStructuredExerciseEditor(session)) {
            continue;
        }

        const parsed = parseStrengthProtocol(session.protocol || '');
        const resolution = resolveStrengthSessionRows({
            session,
            parsedRows: parsed.rows,
            selectionsBySession: input.selectionsBySession,
            approvedCatalog: input.approvedCatalog,
        });

        let nextProtocol = session.protocol || '';
        for (const resolvedRow of resolution.resolvedRows) {
            nextProtocol = replaceStrengthProtocolLineName(
                nextProtocol,
                resolvedRow.row.lineIndex,
                formatStableExerciseProtocolLabel(
                    input.approvedCatalog,
                    resolvedRow.selection,
                ),
            );
        }

        session.protocol = nextProtocol;

        if (resolution.resolvedRows.length > 0) {
            normalizedSelectionsBySession[session.id] = resolution.resolvedRows
                .map((resolvedRow) => ({ ...resolvedRow.selection }))
                .sort((left, right) => left.lineIndex - right.lineIndex);
        }
    }

    return {
        sessions: normalizedSessions,
        selectionsBySession: normalizedSelectionsBySession,
    };
}

// ─── Copy helpers ───────────────────────────────────────────────

function buildClipboardFromDays(
    days: string[],
    sessions: Session[],
    nutritionTargets: Record<string, NutritionTarget>,
    exerciseSelectionsBySession: Record<string, BuilderExerciseSelection[]>,
): ClipboardData {
    const sortedDays = [...days].sort((a, b) => parseInt(a) - parseInt(b));
    const minDay = parseInt(sortedDays[0]);

    return {
        days: sortedDays.map((day) => {
            const daySessions = sessions.filter((s) => s.date === day);
            return {
                offset: parseInt(day) - minDay,
                sessions: daySessions.map(({ id, date: _date, week: _week, ...rest }) => ({
                    session: rest,
                    exerciseSelections: cloneExerciseSelections(exerciseSelectionsBySession[id]),
                })),
                nutritionTarget: nutritionTargets[day],
            };
        }),
    };
}

// ─── Initial State ──────────────────────────────────────────────

const INITIAL_STATE = {
    workspaceOwner: null as string | null,
    cleanPlanSignature: null as string | null,
    localPersistenceError: null as string | null,
    pendingPublish: null as {id:string;signature:string} | null,
    name: '',
    description: '',
    sessions: [] as Session[],
    weekCount: 1,
    selectedSessionId: null as string | null,
    durationCapabilities: null as SessionDurationCapabilities | null,
    planStartDate: null as string | null,
    planTimezone: null as string | null,
    loadedDeviceProgramId: null as number | string | null,
    loadedDeviceRevision: null as string | null,
    loadedDeviceSessionIdentityByBuilderSessionId: {} as Record<string, LoadedDeviceSessionIdentity>,
    completedActivitiesEnabled: false,
    completedActivitiesLoading: false,
    completedActivities: [] as CompletedPlannerActivity[],
    completedActivityLinksBySessionId: {} as Record<string, string>,
    selectedDays: [] as string[],
    isDragSelecting: false,
    clipboard: null as ClipboardData | null,
    nutritionTargets: {} as Record<string, NutritionTarget>,
    builderSettings: loadBuilderSettings(),
    exerciseSelectionsBySession: {} as Record<string, BuilderExerciseSelection[]>,
    customPhases: loadCustomPhases(),
    phaseColors: loadPhaseColors(),
    savedRoutines: loadRoutines(),
    templateOverrides: loadTemplateOverrides(),
};

// ─── Store ──────────────────────────────────────────────────────

export const useBuilderStore = create<BuilderState>((set, get) => ({
    ...INITIAL_STATE,
    ...(readWorkspace() ?? {}),

    setWorkspaceOwner: (owner) => {
        if (get().workspaceOwner === owner) return;
        persistWorkspace(get());
        const guestDraft = get().workspaceOwner === null && owner !== null && (get().sessions.length > 0 || get().name)
            ? pickDraft(get()) : null;
        workspaceOwner = owner;
        const restored = readWorkspace();
        // A guest who signed in to send the plan they just built keeps that
        // plan, even when the account already has an older saved draft.
        const draft = guestDraft && hasPendingGuestSend() ? guestDraft : (restored ?? guestDraft);
        set({...INITIAL_STATE,workspaceOwner:owner,builderSettings:loadBuilderSettings(),savedRoutines:loadRoutines(),
            customPhases:loadCustomPhases(),phaseColors:loadPhaseColors(),templateOverrides:loadTemplateOverrides(),
            ...(draft ?? {})});
    },
    setCleanPlanSignature: (signature) => set({cleanPlanSignature:signature,pendingPublish:null}),
    getPublishRequestId: (signature) => {
        if (get().pendingPublish?.signature === signature) return get().pendingPublish!.id;
        const id=crypto.randomUUID(); set({pendingPublish:{id,signature}}); return id;
    },
    recoverLegacyRoutines: (owner) => {
        if(!owner || get().workspaceOwner!==owner)return 'Your account changed. Sign in to the intended account before recovering routines.';
        const older=loadRoutines(true).filter(r=>typeof r.type==='string' && typeof r.color==='string' && Number.isFinite(Number(r.duration))
            && r.exercises.every(e=>e && typeof e.name==='string' && Array.isArray(e.sets)));
        const known=new Set(get().savedRoutines.map(r=>r.id));
        const additions=older.filter(r=>!known.has(r.id)).map(r=>({...r,duration:Number(r.duration)}));
        const routines=[...get().savedRoutines,...additions];
        saveRoutines(routines);set({savedRoutines:routines});
        return additions.length ? `Recovered ${additions.length} older routine${additions.length===1?'':'s'} into this account. Original browser data and existing routines were kept.`
            : 'No additional compatible routines were found. Original browser data and current routines were kept.';
    },

    setName: (name) => set({ name }),
    setDescription: (description) => set({ description }),
    setDurationCapabilities: (capabilities) => set((state) => ({
        durationCapabilities: capabilities,
        sessions: syncSessionsWithDurationMode(state.sessions, capabilities),
    })),
    setPlanStartDate: (date) => set({ planStartDate: date }),
    setCompletedActivitiesEnabled: (enabled) => set({ completedActivitiesEnabled: enabled }),
    setCompletedActivitiesLoading: (loading) => set({ completedActivitiesLoading: loading }),
    setCompletedActivities: (activities) => set({ completedActivities: activities }),
    linkCompletedActivityToSession: (sessionId, activityId) => set((state) => ({
        completedActivityLinksBySessionId: {
            ...state.completedActivityLinksBySessionId,
            [sessionId]: activityId,
        },
    })),
    clearCompletedActivities: () => set({ completedActivities: [], completedActivityLinksBySessionId: {} }),

    // Sessions
    addSession: (session) => {
        const id = uid();
        const week = calcWeek(session.date);
        const classification = normalizeSessionClassificationForState({
            ...session,
            sessionSnapshot: session.sessionSnapshot ?? null,
        });
        set((state) => {
            const nextSession = syncSessionDuration({
                ...session,
                id,
                week,
                durationMode: session.durationMode ?? 'auto',
                sessionTypeKey: classification.sessionTypeKey,
                sessionTypeLabel: classification.sessionTypeLabel,
                workoutFormat: classification.workoutFormat,
                sessionIntent: classification.sessionIntent,
                isDetached: session.isDetached ?? !(session.sourceTemplateId && session.sourceTemplateVersionId),
                detachedFromTemplateAt: session.detachedFromTemplateAt ?? null,
                detachedFromTemplateVersionId: session.detachedFromTemplateVersionId ?? null,
                sessionSnapshot: session.sessionSnapshot ?? null,
            }, state.durationCapabilities);

            return {
                sessions: [...state.sessions, nextSession],
            };
        });
    },

    updateSession: (id, patch) => {
        set((state) => {
            const nextSelectionsBySession = { ...state.exerciseSelectionsBySession };

            return {
                sessions: state.sessions.map((s) => {
                    if (s.id !== id) return s;

                    const previousUsesStructuredEditor = sessionUsesStructuredExerciseEditor(s);
                    const preparedPatch = prepareSessionPatchForTransition(s, patch);
                    const transitionTarget = normalizeSessionClassificationForTransition({
                        ...s,
                        ...preparedPatch,
                    });
                    const nextUsesStructuredEditor = isWorkoutFormatExerciseBased(transitionTarget.workoutFormat);
                    const shouldResetIncompatibleProtocol = previousUsesStructuredEditor !== nextUsesStructuredEditor;

                    const updated = syncSessionDuration({
                        ...s,
                        ...preparedPatch,
                        durationMode: preparedPatch.durationMode ?? s.durationMode ?? 'manual',
                        ...(shouldResetIncompatibleProtocol && patch.protocol === undefined ? { protocol: '' } : {}),
                    }, state.durationCapabilities);

                    if (patch.date) updated.week = calcWeek(patch.date);
                    const classification = normalizeSessionClassificationForState(updated);
                    updated.sessionTypeKey = classification.sessionTypeKey;
                    updated.sessionTypeLabel = classification.sessionTypeLabel;
                    updated.workoutFormat = classification.workoutFormat;
                    updated.sessionIntent = classification.sessionIntent;

                    if (!nextUsesStructuredEditor || shouldResetIncompatibleProtocol) {
                        delete nextSelectionsBySession[id];
                    }

                    if (shouldDetachTemplateSession(patch) && patch.sessionSnapshot === undefined) {
                        // A loaded snapshot is a cache of ALL prescribed content/display fields,
                        // including user-authored sessions that have no template provenance.
                        // Recompile it on save instead of silently reusing stale prescriptions.
                        const changesContent=patch.protocol!==undefined || sessionPatchTouchesClassification(patch);
                        updated.sessionSnapshot = s.sessionSnapshot && !changesContent
                            ? {...normalizeSessionSnapshot(s.sessionSnapshot),display:{...normalizeSessionSnapshot(s.sessionSnapshot).display,
                                name:updated.exercise,description:updated.notes,defaultDurationMinutes:updated.duration,phase:updated.phase,tags:normalizeSessionTags(updated)}}
                            : null;
                        if (s.sourceTemplateId) {
                            updated.isDetached = true;
                            updated.detachedFromTemplateAt = new Date().toISOString();
                            updated.detachedFromTemplateVersionId = s.sourceTemplateVersionId ?? null;
                            if(updated.sessionSnapshot) updated.sessionSnapshot={...updated.sessionSnapshot,provenance:{...updated.sessionSnapshot.provenance,
                                isDetached:true,detachedFromTemplateVersionId:s.sourceTemplateVersionId??null}};
                        }
                    } else if (patch.sessionSnapshot) {
                        updated.sessionSnapshot = patch.sessionSnapshot;
                    }
                    return updated;
                }),
                exerciseSelectionsBySession: nextSelectionsBySession,
            };
        });
    },

    removeSession: (id) => {
        set((state) => ({
            sessions: state.sessions.filter((s) => s.id !== id),
            selectedSessionId: state.selectedSessionId === id ? null : state.selectedSessionId,
            exerciseSelectionsBySession: Object.fromEntries(
                Object.entries(state.exerciseSelectionsBySession).filter(([sessionId]) => sessionId !== id),
            ),
            loadedDeviceSessionIdentityByBuilderSessionId: Object.fromEntries(
                Object.entries(state.loadedDeviceSessionIdentityByBuilderSessionId).filter(([sessionId]) => sessionId !== id),
            ),
        }));
    },

    moveSession: (id, newDate) => {
        set((state) => ({
            sessions: state.sessions.map((s) =>
                s.id === id ? { ...s, date: newDate, week: calcWeek(newDate) } : s
            ),
        }));
    },

    // Copy/Paste
    copySelectedDays: () => {
        const { selectedDays, sessions, nutritionTargets, exerciseSelectionsBySession } = get();
        if (selectedDays.length === 0) return;
        set({ clipboard: buildClipboardFromDays(selectedDays, sessions, nutritionTargets, exerciseSelectionsBySession) });
    },

    copyDay: (day) => {
        const { sessions, nutritionTargets, exerciseSelectionsBySession } = get();
        set({ clipboard: buildClipboardFromDays([day], sessions, nutritionTargets, exerciseSelectionsBySession) });
    },

    copyWeek: (weekNum) => {
        const startDay = (weekNum - 1) * 7 + 1;
        const days = Array.from({ length: 7 }, (_, i) => String(startDay + i));
        const { sessions, nutritionTargets, exerciseSelectionsBySession } = get();
        set({ clipboard: buildClipboardFromDays(days, sessions, nutritionTargets, exerciseSelectionsBySession) });
    },

    copySession: (id) => {
        const session = get().sessions.find((s) => s.id === id);
        if (!session) return;
        const { id: _id, date: _date, week: _week, ...rest } = session;
        set({
            clipboard: {
                days: [{
                    offset: 0,
                    sessions: [{
                        session: rest,
                        exerciseSelections: cloneExerciseSelections(get().exerciseSelectionsBySession[id]),
                    }],
                }],
            },
        });
    },

    pasteToDays: (startDay) => {
        const { clipboard } = get();
        if (!clipboard) return;
        const base = parseInt(startDay);
        set((state) => {
            const nextSelectionsBySession = { ...state.exerciseSelectionsBySession };
            const newSessions = clipboard.days.flatMap((d) => {
                const targetDay = String(base + d.offset);
                return d.sessions.map(({ session, exerciseSelections }) => {
                    const newSessionId = uid();
                    if (exerciseSelections.length > 0) {
                        nextSelectionsBySession[newSessionId] = cloneExerciseSelections(exerciseSelections);
                    }
                    return {
                        ...session,
                        id: newSessionId,
                        date: targetDay,
                        week: calcWeek(targetDay),
                    };
                });
            });
            const newNutrition = { ...state.nutritionTargets };
            for (const d of clipboard.days) {
                const targetDay = String(base + d.offset);
                if (d.nutritionTarget) {
                    newNutrition[targetDay] = { ...d.nutritionTarget };
                }
            }
            return {
                sessions: [...state.sessions, ...newSessions],
                nutritionTargets: newNutrition,
                exerciseSelectionsBySession: nextSelectionsBySession,
            };
        });
    },

    // Weeks
    addWeek: () => set((state) => ({ weekCount: Math.min(state.weekCount + 1, 200) })),

    duplicateWeek: (weekNum) => {
        const { sessions, weekCount, nutritionTargets, exerciseSelectionsBySession } = get();
        if (weekCount >= 200) return; // hard ceiling — same as addWeek
        const newWeekNum = weekCount + 1;
        const weekSessions = sessions.filter((s) => s.week === weekNum);
        const nextSelectionsBySession = { ...exerciseSelectionsBySession };
        const newSessions = weekSessions.map((s) => {
            const dayInWeek = ((parseInt(s.date, 10) - 1) % 7) + 1;
            const newDate = String((newWeekNum - 1) * 7 + dayInWeek);
            const newSessionId = uid();
            const clonedSelections = cloneExerciseSelections(exerciseSelectionsBySession[s.id]);
            if (clonedSelections.length > 0) {
                nextSelectionsBySession[newSessionId] = clonedSelections;
            }
            return { ...s, id: newSessionId, date: newDate, week: newWeekNum };
        });
        // Duplicate nutrition targets for the new week
        const newNutrition = { ...nutritionTargets };
        const srcStart = (weekNum - 1) * 7 + 1;
        const dstStart = (newWeekNum - 1) * 7 + 1;
        for (let i = 0; i < 7; i++) {
            const srcDay = String(srcStart + i);
            const dstDay = String(dstStart + i);
            if (nutritionTargets[srcDay]) {
                newNutrition[dstDay] = { ...nutritionTargets[srcDay] };
            }
        }
        set((state) => ({
            weekCount: state.weekCount + 1,
            sessions: [...state.sessions, ...newSessions],
            nutritionTargets: newNutrition,
            exerciseSelectionsBySession: nextSelectionsBySession,
        }));
    },

    removeWeek: (weekNum) => {
        set((state) => {
            const removedSessionIds = state.sessions
                .filter((session) => session.week === weekNum)
                .map((session) => session.id);
            // Clean up nutrition targets for removed week
            const newNutrition = { ...state.nutritionTargets };
            const startDay = (weekNum - 1) * 7 + 1;
            for (let i = 0; i < 7; i++) {
                delete newNutrition[String(startDay + i)];
            }
            const nextSelectionsBySession = { ...state.exerciseSelectionsBySession };
            for (const removedSessionId of removedSessionIds) {
                delete nextSelectionsBySession[removedSessionId];
            }
            return {
                weekCount: Math.max(1, state.weekCount - 1),
                sessions: state.sessions.filter((s) => s.week !== weekNum),
                nutritionTargets: newNutrition,
                exerciseSelectionsBySession: nextSelectionsBySession,
                loadedDeviceSessionIdentityByBuilderSessionId: Object.fromEntries(
                    Object.entries(state.loadedDeviceSessionIdentityByBuilderSessionId).filter(
                        ([sessionId]) => !removedSessionIds.includes(sessionId),
                    ),
                ),
            };
        });
    },

    reorderWeek: (weekNum, direction) => {
        const { weekCount, sessions, nutritionTargets } = get();
        const targetWeek = direction === 'up' ? weekNum - 1 : weekNum + 1;
        if (targetWeek < 1 || targetWeek > weekCount) return;

        const updatedSessions = sessions.map((s) => {
            const dayInWeek = ((parseInt(s.date, 10) - 1) % 7) + 1;
            if (s.week === weekNum) {
                const newDate = String((targetWeek - 1) * 7 + dayInWeek);
                return { ...s, date: newDate, week: targetWeek };
            }
            if (s.week === targetWeek) {
                const newDate = String((weekNum - 1) * 7 + dayInWeek);
                return { ...s, date: newDate, week: weekNum };
            }
            return s;
        });

        // Swap nutrition targets between the two weeks
        const newNutrition = { ...nutritionTargets };
        const srcStart = (weekNum - 1) * 7 + 1;
        const dstStart = (targetWeek - 1) * 7 + 1;
        for (let i = 0; i < 7; i++) {
            const srcKey = String(srcStart + i);
            const dstKey = String(dstStart + i);
            const srcVal = nutritionTargets[srcKey];
            const dstVal = nutritionTargets[dstKey];
            if (srcVal) newNutrition[dstKey] = srcVal; else delete newNutrition[dstKey];
            if (dstVal) newNutrition[srcKey] = dstVal; else delete newNutrition[srcKey];
        }

        set({ sessions: updatedSessions, nutritionTargets: newNutrition });
    },

    // UI
    selectSession: (id) => set({ selectedSessionId: id }),

    // Day selection
    startDragSelect: (day) => set({ isDragSelecting: true, selectedDays: [day] }),

    extendDragSelect: (day) => {
        set((state) => {
            if (!state.isDragSelecting) return state;
            if (state.selectedDays.includes(day)) return state;
            return { selectedDays: [...state.selectedDays, day] };
        });
    },

    endDragSelect: () => set({ isDragSelecting: false }),
    toggleDaySelection: (day) => set((state) => ({
        isDragSelecting: false,
        selectedDays: state.selectedDays.includes(day)
            ? state.selectedDays.filter((entry) => entry !== day)
            : [...state.selectedDays, day],
    })),
    clearDaySelection: () => set({ selectedDays: [], isDragSelecting: false }),

    setPhaseForDays: (days, phase) => {
        set((state) => ({
            sessions: state.sessions.map((s) =>
                days.includes(s.date) ? { ...s, phase } : s
            ),
            selectedDays: [],
            isDragSelecting: false,
        }));
    },

    clearPhaseForDays: (days) => {
        set((state) => ({
            sessions: state.sessions.map((s) =>
                days.includes(s.date) ? { ...s, phase: '' } : s
            ),
        }));
    },

    // Custom phases
    addCustomPhase: (phase) => {
        set((state) => {
            if (state.customPhases.includes(phase)) return state;
            const newPhases = [...state.customPhases, phase];
            saveCustomPhases(newPhases);
            return { customPhases: newPhases };
        });
    },

    removeCustomPhase: (phase) => {
        set((state) => {
            const newPhases = state.customPhases.filter((p) => p !== phase);
            saveCustomPhases(newPhases);
            return { customPhases: newPhases };
        });
    },

    removePhase: (phase) => {
        set((state) => {
            const newCustom = state.customPhases.filter((p) => p !== phase);
            saveCustomPhases(newCustom);
            return {
                customPhases: newCustom,
                sessions: state.sessions.map((s) =>
                    s.phase === phase ? { ...s, phase: '' } : s
                ),
            };
        });
    },

    getAllPhases: () => {
        const { customPhases } = get();
        return [...DEFAULT_PHASES, ...customPhases];
    },

    setPhaseColor: (phase, color) => {
        set((state) => {
            const newColors = { ...state.phaseColors, [phase]: color };
            savePhaseColors(newColors);
            return { phaseColors: newColors };
        });
    },

    // Nutrition targets
    setNutritionTarget: (day, target) => {
        set((state) => ({
            nutritionTargets: { ...state.nutritionTargets, [day]: target },
        }));
    },

    setNutritionTargetBulk: (days, target) => {
        set((state) => {
            const newTargets = { ...state.nutritionTargets };
            for (const day of days) {
                newTargets[day] = { ...target };
            }
            return { nutritionTargets: newTargets };
        });
    },

    clearNutritionTarget: (day) => {
        set((state) => {
            const newTargets = { ...state.nutritionTargets };
            delete newTargets[day];
            return { nutritionTargets: newTargets };
        });
    },

    setBuilderSettings: (patch) => {
        set((state) => {
            const nextSettings: BuilderSettings = {
                ...state.builderSettings,
                ...patch,
                filteredEquipment: patch.filteredEquipment ?? state.builderSettings.filteredEquipment,
                hiddenExerciseKeys: patch.hiddenExerciseKeys ?? state.builderSettings.hiddenExerciseKeys,
            };
            saveBuilderSettings(nextSettings);
            return { builderSettings: nextSettings };
        });
    },

    setExerciseSelection: (sessionId, selection) => {
        set((state) => {
            const existing = state.exerciseSelectionsBySession[sessionId] || [];
            return {
                exerciseSelectionsBySession: {
                    ...state.exerciseSelectionsBySession,
                    [sessionId]: [
                        ...existing.filter((entry) => entry.lineIndex !== selection.lineIndex),
                        selection,
                    ].sort((left, right) => left.lineIndex - right.lineIndex),
                },
            };
        });
    },

    setExerciseSelections: (sessionId, selections) => {
        set((state) => {
            const nextMap = { ...state.exerciseSelectionsBySession };
            if (selections.length === 0) {
                delete nextMap[sessionId];
            } else {
                nextMap[sessionId] = [...selections].sort((left, right) => left.lineIndex - right.lineIndex);
            }
            return { exerciseSelectionsBySession: nextMap };
        });
    },

    clearExerciseSelections: (sessionId, lineIndex) => {
        set((state) => {
            const nextSelections = state.exerciseSelectionsBySession[sessionId] || [];
            const filtered = lineIndex == null
                ? []
                : nextSelections.filter((entry) => entry.lineIndex !== lineIndex);
            const nextMap = { ...state.exerciseSelectionsBySession };

            if (filtered.length === 0) {
                delete nextMap[sessionId];
            } else {
                nextMap[sessionId] = filtered;
            }

            return { exerciseSelectionsBySession: nextMap };
        });
    },

    // Routines
    saveRoutine: (routine) => {
        const id = rid();
        set((state) => {
            const newRoutines = [...state.savedRoutines, { ...routine, id }];
            saveRoutines(newRoutines);
            return { savedRoutines: newRoutines };
        });
    },

    deleteRoutine: (id) => {
        set((state) => {
            const newRoutines = state.savedRoutines.filter((r) => r.id !== id);
            saveRoutines(newRoutines);
            return { savedRoutines: newRoutines };
        });
    },

    addSessionFromRoutine: (routineId, day) => {
        const routine = get().savedRoutines.find((r) => r.id === routineId);
        if (!routine) return;
        const sessionId = uid();
        const classification = normalizeSessionClassification({
            type: routine.type,
            sessionTypeKey: routine.sessionTypeKey,
            sessionTypeLabel: routine.sessionTypeLabel,
            workoutFormat: routine.workoutFormat,
            sessionIntent: routine.sessionIntent,
            hasStructuredExercises: routine.exercises.length > 0,
        });
        const selections = routine.exercises
            .map((exercise, lineIndex) => (
                exercise.exerciseIdentity
                    ? buildBuilderExerciseSelection(lineIndex, exercise.exerciseIdentity)
                    : null
            ))
            .filter((selection): selection is BuilderExerciseSelection => selection != null);

        set((state) => ({
            sessions: [
                ...state.sessions,
                {
                    id: sessionId,
                    date: day,
                    week: calcWeek(day),
                    phase: 'Base',
                    type: routine.type,
                    duration: routine.duration,
                    durationMode: 'manual',
                    exercise: routine.name,
                    protocol: serializeExercises(routine.exercises),
                    notes: routine.notes,
                    sessionTypeKey: classification.sessionTypeKey,
                    sessionTypeLabel: classification.sessionTypeLabel,
                    workoutFormat: classification.workoutFormat,
                    sessionIntent: classification.sessionIntent,
                    sourceTemplateId: null,
                    sourceTemplateVersionId: null,
                    sourceTemplateOrigin: null,
                    sessionSnapshot: null,
                    isDetached: true,
                    detachedFromTemplateAt: null,
                    detachedFromTemplateVersionId: null,
                },
            ],
            exerciseSelectionsBySession: {
                ...state.exerciseSelectionsBySession,
                ...(selections.length > 0 ? { [sessionId]: selections } : {}),
            },
        }));
    },

    // Template overrides
    updateTemplateDefaults: (templateId, patch) => {
        set((state) => {
            const newOverrides = { ...state.templateOverrides, [templateId]: { ...(state.templateOverrides[templateId] || {}), ...patch } };
            saveTemplateOverrides(newOverrides);
            return { templateOverrides: newOverrides };
        });
    },

    getTemplateDefaults: (template) => {
        const overrides = get().templateOverrides[template.id] || {};
        return resolveTemplateDefaults(template, overrides);
    },

    // Phase schedule
    getPhaseSchedule: () => {
        const { sessions, weekCount } = get();
        return computePhaseSchedule(sessions, weekCount);
    },

    getWeekPhaseInfo: (weekNum: number) => {
        const { sessions, weekCount } = get();
        const schedule = computePhaseSchedule(sessions, weekCount);
        return getWeekPhaseInfoFromSchedule(schedule, weekNum, weekCount);
    },

    // Export
    exportSakerJSON: () => {
        const { name, description, sessions, weekCount, nutritionTargets, exerciseSelectionsBySession, builderSettings } = get();
        const phaseSchedule = computePhaseSchedule(sessions, weekCount);
        const plan: SakerPlan = {
            name: name || 'Untitled Plan',
            description: description || 'Training plan created with Saker Builder',
            sessions: sessions.map(({ id: _id, ...rest }) => {
                const s = { id: _id, ...rest };
                s.tags = normalizeSessionTags(s);
                // Auto-populate empty notes
                if (!s.notes) {
                    s.notes = `W${s.week} Day ${s.date} - ${s.exercise || s.type.split(':')[1]?.trim() || s.type}`;
                }
                // Auto-populate empty protocol with exercise label
                if (!s.protocol) {
                    s.protocol = s.exercise || s.type;
                }
                const draftSnapshot = buildDraftSessionSnapshot(
                    { id: _id, ...s } as Session,
                    exerciseSelectionsBySession[_id],
                );
                if (draftSnapshot) {
                    s.sessionSnapshot = draftSnapshot;
                } else if (s.sessionSnapshot == null) {
                    delete s.sessionSnapshot;
                }
                return s;
            }),
            ...(phaseSchedule.length > 0 ? { phaseSchedule } : {}),
            ...(builderSettings.nutritionEnabled && Object.keys(nutritionTargets).length > 0 ? { nutritionTargets } : {}),
            ...(Object.keys(exerciseSelectionsBySession).length > 0 ? { exerciseSelectionsBySession } : {}),
        };
        return JSON.stringify(plan, null, 2);
    },

    // Import
    importSakerJSON: async (
        jsonStr: string,
        startDate?: string,
        planTimezone?: string | null,
        loadedDeviceMetadata?: LoadedDeviceMetadata | null,
    ) => {
        // 1. Parse JSON
        let data: any;
        try {
            data = JSON.parse(jsonStr);
        } catch {
            return { status: 'error', error: 'This file isn\u2019t valid JSON. Make sure you\u2019re importing a .saker file (a JSON file exported from Saker Builder or generated by an AI).' };
        }

        // 2. Validate with Zod schema
        const MAX_WEEKS = 200; // ~3.8 years — hard ceiling

        const SessionSchema = z.object({
            id: z.string().max(200).optional(),
            date: z.union([z.string(), z.number()]).transform(String),
            week: z.union([z.number(), z.string()]).transform(Number).pipe(z.number().int().min(1).max(MAX_WEEKS)),
            phase: z.string().min(1).max(50),
            type: z.string().min(1).max(100),
            duration: z.union([z.number(), z.string()]).transform(Number).pipe(z.number().min(0).max(1440)).default(0),
            durationMode: z.enum(['auto', 'manual']).optional(),
            exercise: z.string().max(200).default(''),
            protocol: z.string().max(10000).default(''),
            notes: z.string().max(5000).default(''),
            tags: z.array(z.string().max(50)).max(20).optional(),
            sessionTypeKey: z.string().max(100).optional(),
            sessionTypeLabel: z.string().max(100).optional(),
            workoutFormat: workoutFormatSchema.optional(),
            sessionIntent: sessionIntentSchema.optional(),
            workout_format: workoutFormatSchema.optional(),
            session_intent: sessionIntentSchema.optional(),
            sourceTemplateId: z.string().uuid().nullable().optional(),
            sourceTemplateVersionId: z.string().uuid().nullable().optional(),
            sourceTemplateOrigin: z.enum(['system', 'user']).nullable().optional(),
            // A session with no snapshot may say so with null (older exports, Load Plan).
            sessionSnapshot: sessionSnapshotSchema.nullable().optional(),
            isDetached: z.boolean().optional(),
            detachedFromTemplateAt: z.string().max(100).nullable().optional(),
            detachedFromTemplateVersionId: z.string().uuid().nullable().optional(),
        }).transform((session) => ({
            ...session,
            workoutFormat: session.workoutFormat ?? session.workout_format,
            sessionIntent: session.sessionIntent ?? session.session_intent,
        }));

        const ExerciseSelectionSchema = z.object({
            lineIndex: z.number().int().min(0).max(200),
            sourceType: z.enum(['official', 'user']),
            sourceId: z.string().min(1).max(200),
            slug: z.string().max(200).nullable().optional(),
            displayLabel: z.string().max(200),
            equipmentLabel: z.string().max(200),
            deterministicLabel: z.string().max(200),
            loggedMetrics: z.array(z.string().max(50)).max(10).optional(),
            canonical_name: z.string().max(200),
            variation: z.string().max(200).nullable().optional(),
            position: z.string().max(200).nullable().optional(),
            grip: z.string().max(200).nullable().optional(),
            equipment: z.string().max(200).nullable().optional(),
        });

        const SakerPlanSchema = z.object({
            name: z.string().min(1, 'Missing plan name.').max(200),
            description: z.string().max(1000).default(''),
            sessions: z.array(SessionSchema).min(1, 'The plan has no sessions.').max(10000, 'Too many sessions (max 10,000).'),
            phaseSchedule: z.array(
                z.object({
                    phase: z.string().max(50),
                    weeks: z.number().int().min(1).max(52),
                })
            ).max(100).optional(),
            nutritionTargets: z.record(
                z.string(),
                z.object({
                    targetType: z.enum(['static', 'dynamic']).default('static'),
                    calories: z.number().min(0).max(99999).default(0),
                    protein: z.number().min(0).max(9999).default(0),
                    carbs: z.number().min(0).max(9999).default(0),
                    fat: z.number().min(0).max(9999).default(0),
                    tdeeOffset: z.number().min(-2000).max(2000).default(0),
                    proteinPerLb: z.number().min(0).max(3).default(0),
                    carbPercentage: z.number().min(0).max(100).default(0),
                })
            ).refine(
                (r) => Object.keys(r).length <= MAX_WEEKS * 7,
                { message: `Too many nutrition targets (max ${200 * 7} days).` }
            ).optional(),
            exerciseSelectionsBySession: z.record(z.string(), z.array(ExerciseSelectionSchema).max(200)).optional(),
        });

        const result = SakerPlanSchema.safeParse(data);
        if (!result.success) {
            const firstIssue = result.error.issues[0];
            const path = firstIssue.path.length > 0 ? ` (at ${firstIssue.path.join('.')})` : '';
            return { status: 'error', error: `${firstIssue.message}${path}` };
        }

        const validated = result.data;
        // 3. Import — assign new IDs and load into state
        const importedSessionIdMap = new Map<string, string>();
        const sessions: Session[] = [];
        for (const [index, s] of validated.sessions.entries()) {
            const nextId = uid();
            if (s.id) {
                importedSessionIdMap.set(s.id, nextId);
            } else {
                importedSessionIdMap.set(`imported-session-${index}`, nextId);
            }

            const sessionSnapshot = s.sessionSnapshot ? normalizeSessionSnapshot(s.sessionSnapshot) : null;
            const supportsStructuredExercises = sessionTypeSupportsStructuredExercises({
                type: s.type || '',
                sessionTypeKey: s.sessionTypeKey || sessionSnapshot?.sessionTypeKey,
                sessionTypeLabel: s.sessionTypeLabel || sessionSnapshot?.sessionTypeLabel,
            });
            const hasStructuredExercises = supportsStructuredExercises && (
                sessionSnapshot?.contentType === 'strength_v1'
                || s.type.startsWith('Strength:')
                || looksLikeStructuredExerciseProtocol(s.protocol || '')
            );
            const validationError = validateSessionClassification({
                type: s.type || '',
                sessionTypeKey: s.sessionTypeKey || sessionSnapshot?.sessionTypeKey,
                sessionTypeLabel: s.sessionTypeLabel || sessionSnapshot?.sessionTypeLabel,
                workoutFormat: s.workoutFormat,
                sessionIntent: s.sessionIntent,
                contentType: sessionSnapshot?.contentType ?? null,
                hasStructuredExercises,
                explicitWorkoutFormat: s.workoutFormat != null,
            });
            if (validationError) {
                return { status: 'error', error: `${validationError} (at sessions.${index})` };
            }

            const classification = normalizeSessionClassification({
                type: s.type || '',
                sessionTypeKey: s.sessionTypeKey || sessionSnapshot?.sessionTypeKey,
                sessionTypeLabel: s.sessionTypeLabel || sessionSnapshot?.sessionTypeLabel,
                workoutFormat: s.workoutFormat ?? sessionSnapshot?.workoutFormat,
                sessionIntent: s.sessionIntent ?? sessionSnapshot?.sessionIntent,
                contentType: sessionSnapshot?.contentType ?? null,
                hasStructuredExercises,
            });
            const sessionSnapshotForState = sessionSnapshot && (
                isWorkoutFormatExerciseBased(classification.workoutFormat)
                    ? sessionSnapshot.contentType === 'strength_v1'
                    : sessionSnapshot.contentType === 'protocol_v1'
            )
                ? sessionSnapshot
                : null;
            const importedProtocol = s.protocol || (sessionSnapshot ? renderSessionSnapshotToProtocol(sessionSnapshot) : '');
            const tags = normalizeSessionTags({
                ...s,
                ...classification,
                tags: s.tags ?? sessionSnapshot?.display.tags,
            });

            sessions.push(syncSessionDuration({
                id: nextId,
                date: String(s.date),
                week: Number(s.week),
                phase: s.phase || 'Base',
                type: s.type || '',
                duration: Number(s.duration) || 0,
                durationMode: s.durationMode ?? 'manual',
                exercise: s.exercise || '',
                protocol: importedProtocol,
                notes: s.notes || '',
                tags,
                sessionTypeKey: classification.sessionTypeKey,
                sessionTypeLabel: classification.sessionTypeLabel,
                workoutFormat: classification.workoutFormat,
                sessionIntent: classification.sessionIntent,
                sourceTemplateId: s.sourceTemplateId ?? null,
                sourceTemplateVersionId: s.sourceTemplateVersionId ?? null,
                sourceTemplateOrigin: s.sourceTemplateOrigin ?? null,
                sessionSnapshot: sessionSnapshotForState,
                isDetached: s.isDetached ?? !(s.sourceTemplateId && s.sourceTemplateVersionId),
                detachedFromTemplateAt: s.detachedFromTemplateAt ?? null,
                detachedFromTemplateVersionId: s.detachedFromTemplateVersionId ?? null,
            }, get().durationCapabilities));
        }

        const importedSelectionsBySession: Record<string, BuilderExerciseSelection[]> = Object.fromEntries(
            Object.entries(validated.exerciseSelectionsBySession || {})
                .map(([importedSessionId, selections]) => {
                    const nextSessionId = importedSessionIdMap.get(importedSessionId);
                    if (!nextSessionId) {
                        return null;
                    }
                    return [
                        nextSessionId,
                        selections
                            .map((selection) => ({ ...selection }))
                            .sort((left, right) => left.lineIndex - right.lineIndex),
                    ];
                })
                .filter((entry): entry is [string, BuilderExerciseSelection[]] => entry != null),
        );
        const loadedDeviceSessionIdentityByBuilderSessionId: Record<string, LoadedDeviceSessionIdentity> = Object.fromEntries(
            Object.entries(loadedDeviceMetadata?.loadedDeviceSessionIdentityByImportedSessionId || {})
                .map(([importedSessionId, identity]) => {
                    const nextSessionId = importedSessionIdMap.get(importedSessionId);
                    if (!nextSessionId) {
                        return null;
                    }
                    return [nextSessionId, { ...identity }];
                })
                .filter((entry): entry is [string, LoadedDeviceSessionIdentity] => entry != null),
        );

        const maxWeek = Math.min(Math.max(1, ...sessions.map((s) => s.week)), 200);

        const builderSettings = get().builderSettings;
        set({
            name: validated.name,
            description: validated.description || '',
            sessions: syncSessionsWithDurationMode(sessions, get().durationCapabilities),
            weekCount: maxWeek,
            selectedSessionId: null,
            planStartDate: startDate || null,
            planTimezone: planTimezone || null,
            loadedDeviceProgramId: loadedDeviceMetadata?.loadedDeviceProgramId ?? null,
            loadedDeviceRevision: loadedDeviceMetadata?.loadedDeviceRevision ?? null,
            loadedDeviceSessionIdentityByBuilderSessionId,
            completedActivityLinksBySessionId: {},
            selectedDays: [],
            isDragSelecting: false,
            clipboard: null,
            nutritionTargets: builderSettings.nutritionEnabled ? (validated.nutritionTargets || {}) : {},
            exerciseSelectionsBySession: importedSelectionsBySession,
        });

        const hasStructuredExerciseSessions = sessions.some((session) => sessionUsesStructuredExerciseEditor(session) && looksLikeStructuredExerciseProtocol(session.protocol || ''));
        if (!hasStructuredExerciseSessions) {
            return { status: 'success' };
        }

        const { data: { session } } = await supabase.auth.getSession();
        if (!session?.user) {
            return {
                status: 'auth_required',
                issues: [],
                message: 'This draft includes structured exercise sessions. Sign in to resolve exercises against your approved catalog before saving.',
            };
        }

        try {
            const approvedCatalog = await loadApprovedExerciseCatalog(supabase as any, session.user.id);
            const normalizedImport = normalizeResolvedStrengthSessions({
                sessions,
                selectionsBySession: importedSelectionsBySession,
                approvedCatalog,
            });

            set({
                sessions: normalizedImport.sessions,
                exerciseSelectionsBySession: normalizedImport.selectionsBySession,
            });

            const compileResult = compileBuilderPlan({
                sessions: normalizedImport.sessions,
                selectionsBySession: normalizedImport.selectionsBySession,
                approvedCatalog,
            });

            if (compileResult.status === 'ok') {
                return { status: 'success' };
            }

            if (compileResult.status === 'review') {
                return {
                    status: 'review',
                    issues: compileResult.issues,
                };
            }

            return {
                status: 'auth_required',
                issues: compileResult.issues,
                message: 'Sign in to resolve lifting exercises against your approved catalog before saving.',
            };
        } catch (error: any) {
            return {
                status: 'error',
                error: error?.message || 'Failed to load the approved exercise catalog for this import.',
            };
        }
    },

    // Reset
    reset: () => set({
        ...INITIAL_STATE,
        workspaceOwner,
        builderSettings: loadBuilderSettings(),
        savedRoutines: loadRoutines(),
        customPhases: loadCustomPhases(),
        templateOverrides: loadTemplateOverrides(),
        completedActivitiesEnabled: false,
        completedActivitiesLoading: false,
        completedActivities: [],
        completedActivityLinksBySessionId: {},
    }),
}));

let persistTimer: ReturnType<typeof setTimeout> | undefined;
useBuilderStore.subscribe((state,previous)=>{
    if(JSON.stringify(pickDraft(state))===JSON.stringify(pickDraft(previous)))return;
    if(persistTimer)clearTimeout(persistTimer);
    persistTimer=setTimeout(()=>persistWorkspace(state),150);
});
export function persistCurrentWorkspace() { persistWorkspace(useBuilderStore.getState()); }
if(typeof window!=='undefined') {
    window.addEventListener('pagehide',persistCurrentWorkspace);
    window.addEventListener('beforeunload',persistCurrentWorkspace);
}
