import ConfirmDialog from '@/components/ui/ConfirmDialog';
import React, { useEffect, useMemo, useState, useRef, useId } from 'react';
import { useDialogFocus } from '../components/ui/use-dialog-focus';
import { X, Clipboard, Check, Save, AlertCircle, LogIn, ChevronRight, Bot } from 'lucide-react';
import { TYPE_OPTIONS, TYPE_OPTION_LABELS } from './types';
import type { ExerciseEntry, Session } from './types';
import { useBuilderStore } from './store';
import ExerciseBuilder from './ExerciseBuilder';
import IntervalBuilder from './IntervalBuilder';
import { buildSessionPresentationModel } from './sessionPresentation';
import { GuidanceText } from './GuidanceText';
import { useAuth } from './useAuth';
import { usePreferredWeightUnit } from './usePreferredWeightUnit';
import { supabase } from './supabaseClient';
import {
    EMPTY_EXERCISE_SELECTIONS,
    getSessionExerciseSelections,
    stripSelectionLineIndex,
} from './exerciseSelections';
import {
    buildApprovedExercisePromptList,
    loadApprovedExerciseCatalog,
} from '../lib/exercises/approvedCatalog';
import { isDurationOnlyLoggedMetrics } from './exerciseMetrics.ts';
import { parseStrengthProtocol } from '../lib/plans/strengthProtocol';
import { coerceExerciseSetType } from '../lib/plans/setTypes.ts';
import { normalizeLegacySessionType } from '../lib/templates/sessionTypes';
import { buildAiPrompt } from './aiPrompt';
import { filterApprovedExerciseOptions } from './exerciseVisibility.ts';
import { calculateAutoSessionDuration } from './sessionDuration.ts';
import {
    parseExerciseProtocol,
    resolveExerciseEntryPrescriptionType,
    resolveSessionExerciseEffortMode,
    serializeExerciseProtocol,
} from './exerciseProtocol.ts';

const TYPE_COLORS: Record<string, string> = {
    strength: '#EF4444',
    run: '#22C55E',
    bike: '#F59E0B',
    swim: '#06B6D4',
    ruck: '#A16207',
    walk: '#34D399',
    mobility: '#8B5CF6',
    rest: '#8B5CF6',
    functional: '#F59E0B',
    Strength: '#EF4444',
    Cardio: '#22C55E',
    Hybrid: '#F59E0B',
    Recovery: '#8B5CF6',
};

const SESSION_TYPE_OVERRIDES: Record<string, string> = {
    'Cardio: Bike': '#F59E0B',
    'Cardio: Swim': '#06B6D4',
};

function getSessionColor(type: string): string {
    if (SESSION_TYPE_OVERRIDES[type]) return SESSION_TYPE_OVERRIDES[type];
    if (TYPE_COLORS[type]) return TYPE_COLORS[type];
    const prefix = type.split(':')[0]?.trim() || type;
    return TYPE_COLORS[prefix] || '#3B82F6';
}

function getDefaultSessionTitle(type: string): string {
    const normalized = normalizeLegacySessionType(type);
    return normalized.title || TYPE_OPTION_LABELS[normalized.genericType] || type;
}

function buildDurationOnlyExercisePromptList(options: Array<{ deterministicLabel: string; loggedMetrics?: readonly string[] | null }>): string[] {
    return Array.from(
        new Set(
            options
                .filter((option) => isDurationOnlyLoggedMetrics(option.loggedMetrics))
                .map((option) => option.deterministicLabel),
        ),
    ).sort((left, right) => left.localeCompare(right));
}

function sortSessionsByPlanOrder(sessions: Session[]): Session[] {
    return sessions
        .map((session, index) => ({ session, index }))
        .sort((left, right) => {
            const dayDifference = Number.parseInt(left.session.date, 10) - Number.parseInt(right.session.date, 10);
            if (dayDifference !== 0) {
                return dayDifference;
            }

            return left.index - right.index;
        })
        .map(({ session }) => session);
}

function getEditorModeLabel(mode: 'exercise' | 'interval' | 'notes'): string {
    if (mode === 'exercise') return 'Exercise Prescription';
    if (mode === 'interval') return 'Interval Builder';
    return 'Session Protocol';
}

interface SessionRailProps {
    sessions: Session[];
    selectedSessionId: string;
    onSelect: (id: string) => void;
    mobile?: boolean;
}

const SessionRail: React.FC<SessionRailProps> = ({ sessions, selectedSessionId, onSelect, mobile = false }) => {
    const railClassName = mobile
        ? 'flex gap-2 overflow-x-auto px-4 py-3 sm:px-6'
        : 'flex flex-col gap-2 overflow-y-auto p-3';

    return (
        <div className={railClassName} aria-label="Session list">
            {sessions.map((entry) => {
                const selected = entry.id === selectedSessionId;
                const color = getSessionColor(entry.type);
                const presentation = buildSessionPresentationModel(entry);
                const cardClassName = mobile
                    ? `min-w-[220px] rounded-2xl border px-3 py-3 text-left transition-colors ${
                        selected
                            ? 'border-builder-accent bg-builder-accent/10'
                            : 'border-builder-border bg-builder-surface/50 hover:border-builder-accent/40 hover:bg-builder-surface'
                    }`
                    : `w-full rounded-2xl border px-3 py-3 text-left transition-colors ${
                        selected
                            ? 'border-builder-accent bg-builder-accent/10'
                            : 'border-builder-border bg-builder-surface/40 hover:border-builder-accent/40 hover:bg-builder-surface'
                    }`;

                return (
                    <button
                        key={entry.id}
                        type="button"
                        aria-pressed={selected}
                        aria-current={selected ? 'true' : undefined}
                        onClick={() => onSelect(entry.id)}
                        className={cardClassName}
                    >
                        <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                    <span
                                        className="h-2.5 w-2.5 rounded-full"
                                        style={{ backgroundColor: color }}
                                        aria-hidden="true"
                                    />
                                    <span className="text-[11px] font-semibold uppercase tracking-[0.18em] text-builder-muted">
                                        Day {entry.date}
                                    </span>
                                    {presentation.badgeLabel ? (
                                        <span className="rounded-full bg-builder-accent/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.18em] text-builder-accent">
                                            {presentation.badgeLabel}
                                        </span>
                                    ) : null}
                                </div>
                                <p className="mt-2 truncate text-sm font-semibold text-builder-text">
                                    {entry.exercise}
                                </p>
                                <p className="mt-1 text-xs text-builder-text-secondary">
                                    {TYPE_OPTION_LABELS[normalizeLegacySessionType(entry.type).genericType] || entry.type}
                                    {entry.duration > 0 ? ` · ${entry.duration} min` : ''}
                                </p>
                            </div>
                            {!mobile ? (
                                <ChevronRight
                                    className={`mt-1 h-4 w-4 shrink-0 transition-opacity ${selected ? 'opacity-100 text-builder-accent' : 'opacity-0 text-builder-muted'}`}
                                />
                            ) : null}
                        </div>
                    </button>
                );
            })}
        </div>
    );
};

const SessionEditor: React.FC = () => {
    const selectedSessionId = useBuilderStore((s) => s.selectedSessionId);
    const sessions = useBuilderStore((s) => s.sessions);
    const updateSession = useBuilderStore((s) => s.updateSession);
    const removeSession = useBuilderStore((s) => s.removeSession);
    const moveSession = useBuilderStore((s) => s.moveSession);
    const weekCount = useBuilderStore((s) => s.weekCount);
    const selectSession = useBuilderStore((s) => s.selectSession);
    const copySession = useBuilderStore((s) => s.copySession);
    const pasteToDays = useBuilderStore((s) => s.pasteToDays);
    const saveRoutine = useBuilderStore((s) => s.saveRoutine);
    const clearExerciseSelections = useBuilderStore((s) => s.clearExerciseSelections);
    const durationCapabilities = useBuilderStore((s) => s.durationCapabilities);
    const sessionSelections = useBuilderStore((s) =>
        selectedSessionId
            ? getSessionExerciseSelections(s.exerciseSelectionsBySession, selectedSessionId)
            : EMPTY_EXERCISE_SELECTIONS,
    );
    const { user } = useAuth();
    const weightUnit = usePreferredWeightUnit(user?.id);
    const [showSaveRoutine, setShowSaveRoutine] = useState(false);
    const [routineName, setRoutineName] = useState('');
    const [confirmDelete, setConfirmDelete] = useState(false);

    const orderedSessions = useMemo(() => sortSessionsByPlanOrder(sessions), [sessions]);
    const session = sessions.find((entry) => entry.id === selectedSessionId);
    const autoDuration = useMemo(
        () => (session
            ? calculateAutoSessionDuration(session, durationCapabilities)
            : { minutes: null, isComputed: false, basis: null }),
        [durationCapabilities, session],
    );

    useEffect(() => {
        if (!session) {
            return undefined;
        }

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || confirmDelete) {
                // With the delete confirmation open, Escape only closes it.
                return;
            }

            event.preventDefault();
            selectSession(null);
        };

        document.addEventListener('keydown', handleKeyDown);
        return () => document.removeEventListener('keydown', handleKeyDown);
    }, [confirmDelete, selectSession, session]);

    useEffect(() => {
        setShowSaveRoutine(false);
        setRoutineName('');
        setConfirmDelete(false);
    }, [selectedSessionId]);

    if (!session) return null;

    const applySessionPatch = (patch: Partial<Session>) => {
        updateSession(session.id, patch);
    };

    const handleChange = (field: keyof Session, value: string | number) => {
        const patch: Partial<Session> = { [field]: value } as Partial<Session>;
        if (field === 'type' && typeof value === 'string') {
            const currentTitle = session.exercise.trim();
            const previousAutoTitle = getDefaultSessionTitle(session.type);
            if (!currentTitle || currentTitle === previousAutoTitle) {
                patch.exercise = getDefaultSessionTitle(value);
            }
        }
        applySessionPatch(patch);
    };

    const handleClose = () => selectSession(null);
    const handleDelete = () => removeSession(session.id);

    const handleDuplicate = () => {
        const store = useBuilderStore.getState();
        const previousClipboard = store.clipboard;
        const previousSessionIds = new Set(store.sessions.map((entry) => entry.id));

        copySession(session.id);
        pasteToDays(session.date);

        const nextState = useBuilderStore.getState();
        const duplicatedSession = nextState.sessions.find((entry) => !previousSessionIds.has(entry.id));
        useBuilderStore.setState({ clipboard: previousClipboard });

        if (duplicatedSession) {
            selectSession(duplicatedSession.id);
        }
    };

    const presentation = buildSessionPresentationModel(session);
    const showExerciseBuilder = presentation.editorMode === 'exercise';
    const showIntervalBuilder = presentation.editorMode === 'interval';
    const canSaveAsRoutine = showExerciseBuilder || showIntervalBuilder;
    const parsedStrengthProtocol = showExerciseBuilder ? parseStrengthProtocol(session.protocol) : null;
    const hasStrengthParserIssues = (parsedStrengthProtocol?.issues.length ?? 0) > 0;
    const durationMode = session.durationMode ?? 'manual';
    const parsedExerciseEntries = showExerciseBuilder && !hasStrengthParserIssues
        ? parseExerciseProtocol(session.protocol, weightUnit)
        : [];
    const sessionEffortMode = session.effortMode ?? resolveSessionExerciseEffortMode(parsedExerciseEntries);
    const hasRepBasedExerciseRows = parsedExerciseEntries.some(
        (entry) => resolveExerciseEntryPrescriptionType({ entry }) === 'reps',
    );

    const handleSaveAsRoutine = () => {
        if (!routineName.trim()) return;
        const exercises: ExerciseEntry[] = showExerciseBuilder
            ? (parsedStrengthProtocol?.rows ?? []).map((row) => {
                const selection = sessionSelections.find((entry) => entry.lineIndex === row.lineIndex);
                const prescriptionType: ExerciseEntry['prescriptionType'] = row.sets.some((set) => set.prescriptionType === 'time')
                    ? 'time'
                    : 'reps';
                const effortMode: ExerciseEntry['effortMode'] = prescriptionType === 'time'
                    ? 'off'
                    : sessionEffortMode;
                return {
                    name: row.name,
                    prescriptionType,
                    effortMode,
                    sets: row.sets.map((set) => ({
                        reps: set.prescriptionType === 'time' ? '' : set.repsText,
                        weight: set.prescriptionType === 'time' ? '' : set.weightText,
                        effort: set.prescriptionType === 'time' ? '' : set.effortText,
                        time: set.prescriptionType === 'time' && set.targetDurationSeconds !== 0 ? set.timeText : '',
                        setType: coerceExerciseSetType({ setType: set.setType }),
                    })),
                    restSeconds: row.restSeconds,
                    notes: row.notes,
                    ...(selection ? { exerciseIdentity: stripSelectionLineIndex(selection) } : {}),
                };
            })
            : session.protocol.split('\n').filter(Boolean).map((line) => ({
                name: line.trim(),
                effortMode: 'off' as const,
                sets: [{ reps: '10', weight: '', effort: '', time: '' }],
                restSeconds: 90,
                notes: '',
            }));
        saveRoutine({
            name: routineName.trim(),
            color: getSessionColor(session.type),
            type: session.type,
            workoutFormat: presentation.workoutFormat,
            sessionIntent: presentation.sessionIntent,
            sessionTypeKey: session.sessionTypeKey,
            sessionTypeLabel: session.sessionTypeLabel,
            duration: session.duration,
            exercises,
            notes: session.notes,
        });
        setShowSaveRoutine(false);
        setRoutineName('');
    };

    const handleRawStrengthProtocolChange = (value: string) => {
        clearExerciseSelections(session.id);
        handleChange('protocol', value);
    };

    const handleSessionEffortModeChange = (nextMode: 'off' | 'rpe' | 'rir') => {
        if (nextMode === sessionEffortMode) {
            return;
        }

        const nextEntries = parsedExerciseEntries.map((entry) => {
            const prescriptionType = resolveExerciseEntryPrescriptionType({ entry });
            if (prescriptionType === 'time') {
                return {
                    ...entry,
                    effortMode: 'off' as const,
                };
            }

            return {
                ...entry,
                effortMode: nextMode,
                sets: entry.sets.map((set) => ({
                    ...set,
                    effort: nextMode === 'off' ? '' : (set.effort ?? set.rpe ?? ''),
                    rpe: undefined,
                })),
            };
        });

        applySessionPatch({
            effortMode: nextMode,
            protocol: serializeExerciseProtocol(nextEntries, weightUnit),
        });
    };

    const handleDurationModeChange = (nextDurationMode: 'auto' | 'manual') => {
        applySessionPatch({
            durationMode: nextDurationMode,
        });
    };
    const sessionGenericType = normalizeLegacySessionType(session.type).genericType;
    const intervalSport = sessionGenericType === 'bike' || sessionGenericType === 'swim'
        ? sessionGenericType
        : 'run';
    const isRecoveryGuidance = presentation.sessionIntent === 'recovery_active' && presentation.editorMode === 'notes';

    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-label="Edit Session"
            data-testid="session-editor-shell"
            className="fixed inset-0 z-[140] flex flex-col bg-builder-bg font-builder text-builder-text animate-editor-enter"
        >
            <div className="border-b border-builder-border bg-builder-bg/95 backdrop-blur-sm">
                <div className="flex flex-wrap items-center gap-3 px-4 py-4 sm:px-6">
                    <div className="min-w-0 flex-1">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-builder-muted">
                            Edit Session
                        </p>
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                            <h2 className="text-lg font-semibold text-builder-text">
                                Day {session.date} · Week {session.week}
                            </h2>
                            {presentation.badgeLabel ? (
                                <span className="rounded-full bg-builder-accent/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.18em] text-builder-accent">
                                    {presentation.badgeLabel}
                                </span>
                            ) : null}
                        </div>
                        <p className="mt-1 truncate text-sm text-builder-text-secondary">
                            {session.exercise}
                        </p>
                    </div>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={handleDuplicate}
                            className="inline-flex items-center gap-2 rounded-2xl border border-builder-border bg-builder-surface px-4 py-2.5 text-sm font-medium text-builder-text transition-colors hover:border-builder-accent/40 hover:text-builder-accent"
                        >
                            <Clipboard className="h-4 w-4" />
                            <span>Duplicate</span>
                        </button>
                        <button
                            type="button"
                            onClick={handleClose}
                            className="rounded-2xl bg-builder-accent px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-builder-accent-hover"
                        >
                            Done
                        </button>
                        <button
                            type="button"
                            aria-label="Close editor"
                            onClick={handleClose}
                            className="grid place-items-center rounded-2xl border border-builder-border bg-builder-surface p-2.5 pointer-coarse:min-h-11 pointer-coarse:min-w-11 text-builder-muted transition-colors hover:border-builder-accent/40 hover:text-builder-text"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    </div>
                </div>
            </div>

            <div className="flex min-h-0 flex-1 flex-col lg:grid lg:grid-cols-[280px_minmax(0,1fr)]">
                <aside className="hidden border-r border-builder-border bg-builder-surface/20 lg:flex lg:min-h-0 lg:flex-col">
                    <div className="border-b border-builder-border px-4 py-4">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-builder-muted">
                            Sessions
                        </p>
                        <p className="mt-1 text-sm text-builder-text-secondary">
                            Jump between sessions without leaving edit mode.
                        </p>
                    </div>
                    <SessionRail
                        sessions={orderedSessions}
                        selectedSessionId={session.id}
                        onSelect={selectSession}
                    />
                </aside>

                <div className="flex min-h-0 flex-1 flex-col">
                    <div className="border-b border-builder-border bg-builder-bg/80 lg:hidden">
                        <SessionRail
                            sessions={orderedSessions}
                            selectedSessionId={session.id}
                            onSelect={selectSession}
                            mobile
                        />
                    </div>

                    <div data-testid="session-editor-body" className="min-h-0 flex-1 overflow-y-auto overscroll-contain xl:grid xl:grid-cols-[minmax(0,1fr)_360px] xl:overflow-hidden">
                        <section className="min-h-0 flex flex-col">
                            <div className="border-b border-builder-border px-4 py-4 sm:px-6 xl:px-8">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="rounded-full border border-builder-border bg-builder-surface px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-builder-text-secondary">
                                        {getEditorModeLabel(presentation.editorMode)}
                                    </span>
                                    <span className="rounded-full border border-builder-border bg-builder-surface px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-builder-text-secondary">
                                        {TYPE_OPTION_LABELS[normalizeLegacySessionType(session.type).genericType] || session.type}
                                    </span>
                                    <span className="rounded-full border border-builder-border bg-builder-surface px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-builder-text-secondary">
                                        {durationMode === 'auto' ? 'Auto Duration' : 'Manual Duration'}
                                    </span>
                                </div>
                            </div>

                            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6 xl:px-8 xl:py-6">
                                <div className="space-y-4">
                                    {showExerciseBuilder ? (
                                        <div className="space-y-4">
                                            {hasStrengthParserIssues ? (
                                                <>
                                                    <div className="rounded-3xl border border-amber-500/30 bg-amber-500/10 px-5 py-4">
                                                        <div className="flex items-start gap-3">
                                                            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                                                            <div className="space-y-1">
                                                                <p className="text-sm font-semibold text-builder-text">
                                                                    Fix unsupported structured exercise lines in raw protocol text
                                                                </p>
                                                                <p className="text-xs text-builder-muted">
                                                                    Parsed exercise rows resolve through the approved catalog. Unsupported raw lines must be edited here before the workout can finalize.
                                                                </p>
                                                            </div>
                                                        </div>
                                                        <div className="mt-3 space-y-2">
                                                            {parsedStrengthProtocol?.issues.map((issue) => (
                                                                <div key={`${issue.lineIndex}:${issue.rawLine}`} className="rounded-2xl bg-builder-bg/70 px-3 py-2">
                                                                    <p className="text-xs text-builder-text">{issue.rawLine}</p>
                                                                    <p className="mt-1 text-[11px] text-builder-muted">{issue.message}</p>
                                                                </div>
                                                            ))}
                                                        </div>
                                                    </div>

                                                    <div className="rounded-3xl border border-builder-border bg-builder-surface/30 p-4 sm:p-5">
                                                        <label className="text-xs font-medium uppercase tracking-wider text-builder-muted">
                                                            Raw Exercise Protocol
                                                        </label>
                                                        <textarea
                                                            value={session.protocol}
                                                            onChange={(e) => handleRawStrengthProtocolChange(e.target.value)}
                                                            rows={12}
                                                            className="mt-3 w-full rounded-2xl border border-builder-border bg-builder-surface px-4 py-3 text-base text-builder-text placeholder-builder-muted font-mono outline-none transition-all focus:border-builder-accent resize-none leading-relaxed"
                                                        />
                                                    </div>
                                                </>
                                            ) : (
                                                <div className="rounded-3xl border border-builder-border bg-builder-surface/20 p-2 sm:p-3">
                                                    <ExerciseBuilder
                                                        key={session.id}
                                                        sessionId={session.id}
                                                        protocol={session.protocol}
                                                        onChange={(protocol) => handleChange('protocol', protocol)}
                                                        sessionType={session.type}
                                                        sessionEffortMode={sessionEffortMode}
                                                    />
                                                </div>
                                            )}
                                        </div>
                                    ) : showIntervalBuilder ? (
                                        <div className="rounded-3xl border border-builder-border bg-builder-surface/20 p-4 sm:p-5">
                                            <IntervalBuilder
                                                key={session.id}
                                                protocol={session.protocol}
                                                onChange={(protocol) => handleChange('protocol', protocol)}
                                                sport={intervalSport}
                                            />
                                        </div>
                                    ) : (
                                        <div className="rounded-3xl border border-builder-border bg-builder-surface/30 p-4 sm:p-5">
                                            <label className="text-xs font-medium uppercase tracking-wider text-builder-muted">
                                                {isRecoveryGuidance ? 'Guidance' : 'Protocol'}
                                            </label>
                                            <textarea
                                                value={session.protocol}
                                                onChange={(e) => handleChange('protocol', e.target.value)}
                                                placeholder={isRecoveryGuidance ? "20 min easy walk\nHydrate and downshift\nhttps://example.com/recovery" : "Warmup: 5:00 @ Easy\nWork: 20:00 @ Z2\nCooldown: 5:00 @ Easy"}
                                                rows={14}
                                                className="mt-3 w-full rounded-2xl border border-builder-border bg-builder-surface px-4 py-3 text-base text-builder-text placeholder-builder-muted font-mono outline-none transition-all focus:border-builder-accent resize-none leading-relaxed"
                                            />
                                            {isRecoveryGuidance && session.protocol.trim() ? (
                                                <div className="mt-3 rounded-2xl border border-builder-border bg-builder-bg/60 px-4 py-3">
                                                    <GuidanceText text={session.protocol} />
                                                </div>
                                            ) : null}
                                        </div>
                                    )}
                                </div>
                            </div>
                        </section>

                        <aside className="border-t border-builder-border bg-builder-surface/20 xl:min-h-0 xl:border-l xl:border-t-0">
                            <div className="h-full overflow-y-auto px-4 py-4 sm:px-6 xl:px-5 xl:py-6">
                                <div className="space-y-4">
                                    <div className="rounded-3xl border border-builder-border bg-builder-surface/40 p-4">
                                        <div className="space-y-1.5">
                                            <label className="text-xs font-medium uppercase tracking-wider text-builder-muted">
                                                Title
                                            </label>
                                            <input
                                                type="text"
                                                value={session.exercise}
                                                onChange={(e) => handleChange('exercise', e.target.value)}
                                                className="w-full rounded-2xl border border-builder-border bg-builder-surface px-4 py-3 text-base text-builder-text outline-none transition-all focus:border-builder-accent"
                                                placeholder="Session title"
                                            />
                                        </div>

                                        <div className="mt-4 space-y-1.5">
                                            <label htmlFor="session-editor-day" className="text-xs font-medium uppercase tracking-wider text-builder-muted">
                                                Day
                                            </label>
                                            <select
                                                id="session-editor-day"
                                                value={session.date}
                                                onChange={(e) => moveSession(session.id, e.target.value)}
                                                className="w-full rounded-2xl border border-builder-border bg-builder-surface px-4 py-3 text-base text-builder-text outline-none transition-all focus:border-builder-accent appearance-none cursor-pointer"
                                            >
                                                {Array.from({ length: Math.max(weekCount, 1) * 7 }, (_, index) => {
                                                    const dayNumber = index + 1;
                                                    return (
                                                        <option key={dayNumber} value={String(dayNumber)}>
                                                            Week {Math.ceil(dayNumber / 7)} · Day {dayNumber}
                                                        </option>
                                                    );
                                                })}
                                            </select>
                                        </div>

                                        <div className="mt-4 space-y-1.5">
                                            <label htmlFor="session-editor-type" className="text-xs font-medium uppercase tracking-wider text-builder-muted">
                                                Type
                                            </label>
                                            <select
                                                id="session-editor-type"
                                                value={session.type}
                                                onChange={(e) => handleChange('type', e.target.value)}
                                                className="w-full rounded-2xl border border-builder-border bg-builder-surface px-4 py-3 text-base text-builder-text outline-none transition-all focus:border-builder-accent appearance-none cursor-pointer"
                                            >
                                                <option value="">Select type...</option>
                                                {TYPE_OPTIONS.map((type) => (
                                                    <option key={type} value={type}>{TYPE_OPTION_LABELS[type] || type}</option>
                                                ))}
                                            </select>
                                        </div>
                                    </div>

                                    <div className="rounded-3xl border border-builder-border bg-builder-surface/40 p-4">
                                        <label className="text-xs font-medium uppercase tracking-wider text-builder-muted">
                                            Duration
                                        </label>
                                        <div className="mt-3 grid grid-cols-2 gap-2">
                                            <button
                                                type="button"
                                                onClick={() => handleDurationModeChange('auto')}
                                                className={`rounded-2xl border px-4 py-3 text-base transition-all ${
                                                    durationMode === 'auto'
                                                        ? 'border-builder-accent bg-builder-accent/10 text-builder-accent'
                                                        : 'border-builder-border bg-builder-surface text-builder-text'
                                                }`}
                                            >
                                                Auto
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => handleDurationModeChange('manual')}
                                                className={`rounded-2xl border px-4 py-3 text-base transition-all ${
                                                    durationMode === 'manual'
                                                        ? 'border-builder-accent bg-builder-accent/10 text-builder-accent'
                                                        : 'border-builder-border bg-builder-surface text-builder-text'
                                                }`}
                                            >
                                                Manual
                                            </button>
                                        </div>
                                        {durationMode === 'auto' ? (
                                            <div className="mt-3 rounded-2xl border border-builder-border bg-builder-bg/70 px-4 py-3">
                                                <p className="text-xs font-medium uppercase tracking-wider text-builder-muted">
                                                    Calculated Duration
                                                </p>
                                                {autoDuration.minutes != null ? (
                                                    <>
                                                        <p className="mt-2 text-base text-builder-text">{autoDuration.minutes} min</p>
                                                        <p className="mt-1 text-xs text-builder-muted">
                                                            {autoDuration.basis === 'athlete_capabilities'
                                                                ? 'Estimated from interval zones and your recent activity history.'
                                                                : autoDuration.basis === 'strength_estimate'
                                                                    ? 'Estimated from prescribed sets, reps, and rest.'
                                                                    : 'Calculated from interval times and pace targets.'}
                                                        </p>
                                                    </>
                                                ) : (
                                                    <p className="mt-2 text-sm text-amber-300">
                                                        Duration can&apos;t be estimated yet. Add interval times or distance targets, and sign in with matching activity history for zone-based distances.
                                                    </p>
                                                )}
                                            </div>
                                        ) : (
                                            <input
                                                type="number"
                                                inputMode="numeric"
                                                aria-label="Duration in minutes"
                                                min={0}
                                                value={session.duration}
                                                onChange={(e) => handleChange('duration', Number.parseInt(e.target.value, 10) || 0)}
                                                className="mt-3 w-full rounded-2xl border border-builder-border bg-builder-surface px-4 py-3 text-base text-builder-text outline-none transition-all focus:border-builder-accent"
                                            />
                                        )}
                                    </div>

                                    {showExerciseBuilder && !hasStrengthParserIssues && hasRepBasedExerciseRows ? (
                                        <div className="rounded-3xl border border-builder-border bg-builder-surface/40 p-4">
                                            <label className="text-xs font-medium uppercase tracking-wider text-builder-muted">
                                                Effort Type
                                            </label>
                                            <div className="mt-3 inline-flex rounded-2xl border border-builder-border bg-builder-surface p-1">
                                                {(['off', 'rpe', 'rir'] as const).map((mode) => (
                                                    <button
                                                        key={mode}
                                                        type="button"
                                                        onClick={() => handleSessionEffortModeChange(mode)}
                                                        className={`rounded-xl px-4 py-2 text-sm font-semibold uppercase tracking-[0.14em] transition-colors ${
                                                            sessionEffortMode === mode
                                                                ? 'bg-builder-accent text-white'
                                                                : 'text-builder-text-secondary hover:bg-builder-surface-hover hover:text-builder-text'
                                                        }`}
                                                    >
                                                        {mode === 'off' ? 'OFF' : mode.toUpperCase()}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    ) : null}

                                    <div className="rounded-3xl border border-builder-border bg-builder-surface/40 p-4">
                                        <label className="text-xs font-medium uppercase tracking-wider text-builder-muted">
                                            Notes
                                        </label>
                                        <textarea
                                            value={session.notes}
                                            onChange={(e) => handleChange('notes', e.target.value)}
                                            placeholder="Coaching cues, RPE targets, etc."
                                            rows={6}
                                            className="mt-3 w-full rounded-2xl border border-builder-border bg-builder-surface px-4 py-3 text-base text-builder-text placeholder-builder-muted outline-none transition-all focus:border-builder-accent resize-none"
                                        />
                                    </div>

                                    <div className="rounded-3xl border border-builder-border bg-builder-surface/40 p-4">
                                        <div className="space-y-2">
                                            {canSaveAsRoutine ? (
                                                <>
                                                    {showSaveRoutine ? (
                                                        <div className="rounded-2xl border border-builder-accent/20 bg-builder-accent/5 p-3">
                                                            <input
                                                                type="text"
                                                                value={routineName}
                                                                onChange={(e) => setRoutineName(e.target.value)}
                                                                placeholder="Routine name (e.g. Push Day)"
                                                                className="w-full rounded-xl border border-builder-border bg-builder-bg/40 px-3 py-2 text-base text-builder-text outline-none placeholder-builder-muted focus:border-builder-accent"
                                                                onKeyDown={(e) => {
                                                                    if (e.key === 'Enter') handleSaveAsRoutine();
                                                                    if (e.key === 'Escape') {
                                                                        setShowSaveRoutine(false);
                                                                        setRoutineName('');
                                                                    }
                                                                }}
                                                                autoFocus
                                                            />
                                                            <div className="mt-3 flex items-center gap-2">
                                                                <button
                                                                    type="button"
                                                                    onClick={handleSaveAsRoutine}
                                                                    className="rounded-xl bg-builder-accent px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-builder-accent-hover"
                                                                >
                                                                    Save
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => {
                                                                        setShowSaveRoutine(false);
                                                                        setRoutineName('');
                                                                    }}
                                                                    className="rounded-xl border border-builder-border px-3 py-2 text-sm text-builder-text-secondary transition-colors hover:text-builder-text"
                                                                >
                                                                    Cancel
                                                                </button>
                                                            </div>
                                                        </div>
                                                    ) : (
                                                        <button
                                                            type="button"
                                                            onClick={() => setShowSaveRoutine(true)}
                                                            className="flex w-full items-center justify-center gap-2 rounded-2xl border border-builder-accent/30 py-3 text-base font-medium text-builder-accent transition-all hover:bg-builder-accent/10"
                                                        >
                                                            <Save className="h-4 w-4" />
                                                            Save as Routine
                                                        </button>
                                                    )}
                                                </>
                                            ) : null}

                                            <button
                                                type="button"
                                                onClick={() => setConfirmDelete(true)}
                                                className="w-full rounded-2xl border border-red-500/30 py-3 text-base font-medium text-red-400 transition-all hover:bg-red-500/10"
                                            >
                                                Delete Session
                                            </button>
                                            <ConfirmDialog
                                                open={confirmDelete}
                                                title="Delete session?"
                                                description={`Remove ${session.exercise || 'this session'} from day ${session.date}. This can't be undone.`}
                                                confirmLabel="Delete session"
                                                onConfirm={() => {
                                                    setConfirmDelete(false);
                                                    handleDelete();
                                                }}
                                                onClose={() => setConfirmDelete(false)}
                                            />
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </aside>
                    </div>
                </div>
            </div>
        </div>
    );
};

interface AIModalProps {
    open: boolean;
    onClose: () => void;
    /** Hands a plan request to the Builder's assistant drawer. */
    onAskAssistant?: (prompt: string) => void;
}

/** The request the assistant receives; the athlete sees and can edit it before sending. */
export function buildAssistantPlanRequest(weeks: number, goal: string, effortMode: 'none' | 'rpe' | 'rir'): string {
    const effort = effortMode === 'rpe'
        ? 'Give lifting sets RPE targets.'
        : effortMode === 'rir'
            ? 'Give lifting sets RIR targets.'
            : 'Leave out effort targets.';
    return `Create a new ${weeks}-week training plan for me. My goal: ${goal.trim()}. ${effort} Use exercises from the Saker catalog and propose it as a new plan for me to approve.`;
}

const GOAL_MAX_LENGTH = 200;

const AIModal: React.FC<AIModalProps> = ({ open, onClose, onAskAssistant }) => {
    const { user } = useAuth();
    const builderSettings = useBuilderStore((s) => s.builderSettings);
    const [copied, setCopied] = useState(false);
    const [weeks, setWeeks] = useState(4);
    const [goal, setGoal] = useState('');
    const [approvedExerciseLabels, setApprovedExerciseLabels] = useState<string[]>([]);
    const [durationOnlyExerciseLabels, setDurationOnlyExerciseLabels] = useState<string[]>([]);
    const [loadingCatalog, setLoadingCatalog] = useState(false);
    const [catalogError, setCatalogError] = useState('');
    const [copyError, setCopyError] = useState('');
    const [preferredEffortMode, setPreferredEffortMode] = useState<'none' | 'rpe' | 'rir'>('rpe');
    const dialogPanel = useRef<HTMLDivElement>(null);
    const aiTitleId = useId();
    useDialogFocus(open, dialogPanel, onClose);

    useEffect(() => {
        if (!open || !user) {
            setApprovedExerciseLabels([]);
            setDurationOnlyExerciseLabels([]);
            setCatalogError('');
            setLoadingCatalog(false);
            return;
        }

        let cancelled = false;
        setLoadingCatalog(true);
        setCatalogError('');

        Promise.all([
            loadApprovedExerciseCatalog(supabase as any, user.id),
            supabase.from('user_settings').select('preferred_effort_mode').eq('user_id', user.id).maybeSingle(),
        ]).then(([catalog, preference]) => {
                if (!cancelled) {
                    const mode = preference.data?.preferred_effort_mode;
                    setPreferredEffortMode(mode === 'none' || mode === 'rir' ? mode : 'rpe');
                    const visibleOptions = filterApprovedExerciseOptions(catalog.options, builderSettings);
                    setApprovedExerciseLabels(buildApprovedExercisePromptList(visibleOptions));
                    setDurationOnlyExerciseLabels(buildDurationOnlyExercisePromptList(visibleOptions));
                }
            })
            .catch((error: any) => {
                if (!cancelled) {
                    setCatalogError(error?.message || 'Failed to load your approved exercise list.');
                }
            })
            .finally(() => {
                if (!cancelled) {
                    setLoadingCatalog(false);
                }
            });

        return () => {
            cancelled = true;
        };
    }, [builderSettings, open, user]);

    if (!open) return null;

    const goalFilled = goal.trim().length > 0;
    const catalogReady = !!user && !loadingCatalog && !catalogError && approvedExerciseLabels.length > 0;
    const resolvedPrompt = catalogReady
        ? buildAiPrompt({
            weeks,
            goal: goal.trim(),
            approvedExerciseLabels,
            durationOnlyExerciseLabels,
            nutritionEnabled: builderSettings.nutritionEnabled,
            preferredEffortMode,
        })
        : '';

    const handleCopy = async () => {
        setCopyError('');
        try {
            await navigator.clipboard.writeText(resolvedPrompt);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            setCopyError('Clipboard access is unavailable. Select and copy the prompt below.');
        }
    };

    return (
        <>
            <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] transition-opacity" onClick={onClose} />
            <div className="fixed inset-0 z-[101] flex items-center justify-center p-4">
                <div ref={dialogPanel} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={aiTitleId} className="flex max-h-[calc(100dvh-2rem)] w-full max-w-2xl flex-col bg-builder-bg border border-builder-border rounded-3xl shadow-2xl shadow-black/50 overflow-hidden">
                    <div className="flex items-center justify-between px-6 py-4 border-b border-builder-border">
                        <h2 id={aiTitleId} className="text-base font-semibold text-builder-text font-builder">✨ Generate with AI</h2>
                        {copyError && <p role="status" className="text-sm text-amber-300">{copyError}</p>}
                        <button type="button" aria-label="Close AI prompt" onClick={onClose} className="grid place-items-center p-2 pointer-coarse:min-h-11 pointer-coarse:min-w-11 rounded-xl hover:bg-builder-surface text-builder-muted hover:text-builder-text transition-all cursor-pointer">
                            <X className="w-4 h-4" />
                        </button>
                    </div>
                    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-5 space-y-4">
                        <p className="text-sm text-builder-text-secondary font-builder leading-relaxed">
                            Set how long the plan runs and what it is for.{' '}
                            {onAskAssistant
                                ? 'The Saker assistant drafts it as a new plan you approve. Or copy a prompt for your own ChatGPT or Claude and bring the result back with Import.'
                                : 'Copy the prompt into ChatGPT (or any LLM), then bring the result back with Import.'}
                        </p>

                        <div className="flex flex-col sm:flex-row gap-3">
                            <div className="flex flex-col gap-1.5 sm:w-32 shrink-0">
                                <label className="text-xs font-semibold text-builder-muted font-builder uppercase tracking-wider">Weeks</label>
                                <select
                                    value={weeks}
                                    onChange={(e) => setWeeks(Number(e.target.value))}
                                    className="w-full px-3 py-2 rounded-xl bg-builder-surface border border-builder-border text-sm text-builder-text font-builder focus:outline-none focus:border-builder-accent transition-colors cursor-pointer appearance-none"
                                >
                                    {Array.from({ length: 60 }, (_, i) => i + 1).map((w) => (
                                        <option key={w} value={w}>{w} {w === 1 ? 'week' : 'weeks'}</option>
                                    ))}
                                </select>
                            </div>
                            <div className="flex flex-col gap-1.5 flex-1">
                                <div className="flex items-center justify-between">
                                    <label className="text-xs font-semibold text-builder-muted font-builder uppercase tracking-wider">Goal</label>
                                    <span className={`text-xs font-mono ${goal.length >= GOAL_MAX_LENGTH ? 'text-red-400' : 'text-builder-muted'}`}>
                                        {goal.length}/{GOAL_MAX_LENGTH}
                                    </span>
                                </div>
                                <input
                                    type="text"
                                    value={goal}
                                    onChange={(e) => setGoal(e.target.value.slice(0, GOAL_MAX_LENGTH))}
                                    maxLength={GOAL_MAX_LENGTH}
                                    placeholder="e.g. Build muscle, run a 5K, lose fat…"
                                    className="w-full px-3 py-2 rounded-xl bg-builder-surface border border-builder-border text-sm text-builder-text font-builder placeholder:text-builder-muted/50 focus:outline-none focus:border-builder-accent transition-colors"
                                />
                            </div>
                        </div>

                        <label className="block text-sm text-builder-muted">Effort targets
                            <select value={preferredEffortMode} onChange={(event) => setPreferredEffortMode(event.target.value as 'none' | 'rpe' | 'rir')} className="mt-2 w-full rounded-xl border border-builder-border bg-builder-surface p-2">
                                <option value="none">No effort targets</option><option value="rpe">RPE</option><option value="rir">RIR</option>
                            </select>
                        </label>
                        {!user ? (
                            <div className="rounded-2xl border border-builder-border bg-builder-surface/50 px-4 py-5">
                                <div className="flex items-start gap-3">
                                    <LogIn className="mt-0.5 h-4 w-4 shrink-0 text-builder-accent" />
                                    <div className="space-y-1">
                                        <p className="text-sm font-builder font-semibold text-builder-text">
                                            Sign in to build a plan with AI
                                        </p>
                                        <p className="text-xs font-builder text-builder-muted">
                                            The assistant and the copy-a-prompt option both use your account&apos;s exercise list, so sign in first.
                                        </p>
                                    </div>
                                </div>
                            </div>
                        ) : loadingCatalog ? (
                            <div className="rounded-2xl border border-builder-border bg-builder-surface/50 px-4 py-5 text-sm font-builder text-builder-muted">
                                Loading approved exercise list…
                            </div>
                        ) : catalogError ? (
                            <div className="rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-5 text-sm font-builder text-red-300">
                                {catalogError}
                            </div>
                        ) : (
                            <>
                                <div className="rounded-2xl border border-builder-border bg-builder-surface/50 px-4 py-3">
                                    <p className="text-xs font-builder uppercase tracking-wider text-builder-muted">
                                        Approved Lifting Exercises
                                    </p>
                                    <p className="mt-1 text-sm font-builder text-builder-text-secondary">
                                        {approvedExerciseLabels.length} exact exercise names will be injected into the prompt. The external LLM must use them character-for-character.
                                    </p>
                                </div>
                                <pre className="bg-builder-surface border border-builder-border rounded-2xl p-4 text-xs text-builder-text-secondary font-mono overflow-x-auto max-h-[300px] overflow-y-auto leading-relaxed whitespace-pre-wrap">
                                    {resolvedPrompt}
                                </pre>
                            </>
                        )}
                    </div>
                    <div className="px-6 py-4 border-t border-builder-border flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                        <button
                            onClick={handleCopy}
                            disabled={!goalFilled || !catalogReady}
                            className={`flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl text-sm font-builder font-semibold transition-all ${
                                goalFilled && catalogReady
                                    ? onAskAssistant
                                        ? 'border border-builder-border text-builder-text hover:bg-builder-surface cursor-pointer'
                                        : 'bg-builder-accent hover:bg-builder-accent-hover text-white cursor-pointer'
                                    : 'bg-builder-surface text-builder-muted border border-builder-border cursor-not-allowed'
                            }`}
                        >
                            {copied ? <Check className="w-4 h-4" /> : <Clipboard className="w-4 h-4" />}
                            <span>{copied ? 'Copied!' : 'Copy prompt'}</span>
                        </button>
                        {onAskAssistant ? (
                            <button
                                type="button"
                                onClick={() => onAskAssistant(buildAssistantPlanRequest(weeks, goal, preferredEffortMode))}
                                disabled={!goalFilled || !user}
                                className={`flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl text-sm font-builder font-semibold transition-all ${
                                    goalFilled && user
                                        ? 'bg-builder-accent hover:bg-builder-accent-hover text-white cursor-pointer'
                                        : 'bg-builder-surface text-builder-muted border border-builder-border cursor-not-allowed'
                                }`}
                            >
                                <Bot className="w-4 h-4" />
                                <span>Build with the assistant</span>
                            </button>
                        ) : null}
                    </div>
                </div>
            </div>
        </>
    );
};

export { SessionEditor, AIModal };
