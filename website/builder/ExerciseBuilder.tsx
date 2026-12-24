import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
    DndContext,
    KeyboardSensor,
    PointerSensor,
    closestCenter,
    useSensor,
    useSensors,
    type DragEndEvent,
} from '@dnd-kit/core';
import {
    SortableContext,
    arrayMove,
    sortableKeyboardCoordinates,
    useSortable,
    verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Search, Plus, X, GripVertical, ChevronDown, ChevronRight, LogIn, AlertTriangle } from 'lucide-react';
import type { ExerciseEffortMode, ExerciseEntry, ExerciseSet } from './types';
import { useAuth } from './useAuth';
import { supabase } from './supabaseClient';
import { useBuilderStore } from './store';
import { usePreferredWeightUnit } from './usePreferredWeightUnit';
import {
    buildBuilderExerciseSelection,
    getSessionExerciseSelections,
    reorderSessionExerciseSelections,
} from './exerciseSelections';
import {
    formatExerciseDisplayLabel,
    formatStableExerciseProtocolLabel,
    loadApprovedExerciseCatalog,
    parseExerciseSearchLabel,
    searchApprovedExerciseOptions,
    type ApprovedExerciseCatalog,
    type ApprovedExerciseOption,
} from '../lib/exercises/approvedCatalog';
import {
    buildDefaultExerciseSet,
    formatDurationInputForDisplay,
    getExerciseSetEffortValue,
    parseExerciseProtocol,
    resolveExerciseEntryPrescriptionType,
    resolveSessionExerciseEffortMode,
    serializeExerciseProtocol,
    type ExercisePrescriptionType,
} from './exerciseProtocol.ts';
import { isDurationOnlyExercise } from './exerciseMetrics.ts';
import {
    DEFAULT_EXERCISE_SET_TYPE,
    EXERCISE_SET_TYPES,
    EXERCISE_SET_TYPE_BADGE_LABELS,
    EXERCISE_SET_TYPE_LABELS,
    isWarmupSetType,
    normalizeExerciseSetType,
    type ExerciseSetType,
} from '../lib/plans/setTypes.ts';
import type { WeightUnit } from '../lib/plans/weightUnits.ts';
import { filterApprovedExerciseOptions } from './exerciseVisibility.ts';

// ─── Searchable Exercise Picker ─────────────────────────────────

interface ExercisePickerProps {
    options: ApprovedExerciseOption[];
    loading: boolean;
    loadError: string;
    onSelect: (option: ApprovedExerciseOption) => void;
    onClose: () => void;
}

function getVisibleOptionKey(option: Pick<ApprovedExerciseOption, 'displayLabel' | 'equipmentLabel'>): string {
    return `${option.displayLabel}::${option.equipmentLabel}`;
}

const ExercisePicker: React.FC<ExercisePickerProps> = ({ options, loading, loadError, onSelect, onClose }) => {
    const [query, setQuery] = useState('');
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => { inputRef.current?.focus(); }, []);

    const displayLabelCounts = useMemo(() => {
        const counts = new Map<string, number>();
        for (const option of options) {
            const key = getVisibleOptionKey(option);
            counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        return counts;
    }, [options]);

    const filtered = useMemo(() => {
        return searchApprovedExerciseOptions(options, query).slice(0, 40);
    }, [options, query]);

    return (
        <div className="absolute left-0 right-0 top-full mt-1 z-50 bg-builder-bg border border-builder-border rounded-2xl shadow-2xl shadow-black/50 overflow-hidden max-h-[320px] flex flex-col">
            <div className="flex items-center gap-2 px-3 py-2.5 border-b border-builder-border">
                <Search className="w-4 h-4 text-builder-muted shrink-0" />
                <input
                    ref={inputRef}
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' && filtered[0]) onSelect(filtered[0]);
                        if (e.key === 'Escape') onClose();
                    }}
                    placeholder="Search official or custom exercises…"
                    className="flex-1 bg-transparent text-sm text-builder-text placeholder-builder-muted font-builder outline-none"
                />
                <button onClick={onClose} className="p-1 rounded-lg hover:bg-builder-surface cursor-pointer">
                    <X className="w-3.5 h-3.5 text-builder-muted" />
                </button>
            </div>

            <div className="flex-1 overflow-y-auto">
                {loading && (
                    <div className="px-4 py-3 text-sm font-builder text-builder-muted">
                        Loading approved exercises…
                    </div>
                )}
                {!loading && loadError && (
                    <div className="px-4 py-3 text-sm font-builder text-red-300">
                        {loadError}
                    </div>
                )}
                {!loading && !loadError && filtered.length === 0 && (
                    <div className="px-4 py-3 text-sm font-builder text-builder-muted">
                        No approved exercises matched this search.
                    </div>
                )}
                {!loading && !loadError && filtered.map((option) => (
                    <button
                        key={`${option.sourceType}:${option.sourceId}`}
                        onClick={() => onSelect(option)}
                        className="w-full px-4 py-2.5 text-left hover:bg-builder-surface-hover transition-colors cursor-pointer"
                    >
                        <div className="text-sm font-builder text-builder-text">
                            {option.displayLabel}
                        </div>
                        {option.equipmentLabel && (
                            <div className="text-[11px] font-builder text-builder-text-secondary">
                                {option.equipmentLabel}
                            </div>
                        )}
                        {(displayLabelCounts.get(getVisibleOptionKey(option)) ?? 0) > 1 && (
                            <div className="text-[11px] font-builder text-builder-muted">
                                {option.deterministicLabel}
                            </div>
                        )}
                        <div className="text-[10px] uppercase tracking-wider font-builder text-builder-muted">
                            {option.sourceType === 'official' ? 'Official Catalog' : 'Your Custom Exercise'}
                        </div>
                    </button>
                ))}
            </div>
        </div>
    );
};

// ─── Single Set Row ─────────────────────────────────────────────

interface SetRowProps {
    dragId: string;
    set: ExerciseSet;
    prescriptionType: ExercisePrescriptionType;
    effortMode: ExerciseEffortMode;
    weightUnit: WeightUnit;
    /** The display label: sequential working-set number or non-working badge */
    label: string;
    onChange: (patch: Partial<ExerciseSet>) => void;
    onRemove: () => void;
}

function getSetTypeInputClasses(setType: ExerciseSetType, toned = false): string {
    switch (setType) {
        case 'warm-up':
            return toned ? 'border-amber-500/30 text-amber-300/80' : 'border-amber-500/30 text-amber-300/60';
        case 'drop set':
            return toned ? 'border-sky-500/30 text-sky-300/80' : 'border-sky-500/30 text-sky-300/70';
        case 'failure':
            return toned ? 'border-rose-500/30 text-rose-300/80' : 'border-rose-500/30 text-rose-300/70';
        default:
            return toned ? 'border-builder-border text-builder-text' : 'border-builder-border text-builder-text-secondary';
    }
}

function getSetTypeBadgeClasses(setType: ExerciseSetType): string {
    switch (setType) {
        case 'warm-up':
            return 'bg-amber-600 text-amber-50';
        case 'drop set':
            return 'bg-sky-700 text-sky-50';
        case 'failure':
            return 'bg-rose-700 text-rose-50';
        default:
            return 'bg-builder-surface-hover text-builder-muted';
    }
}

const SET_VALUE_INPUT_BASE = "h-11 rounded-xl border bg-builder-bg px-3 text-center text-base font-builder font-medium tabular-nums outline-none focus:border-builder-accent";

function formatRestSecondsForInput(totalSeconds: number): string {
    const normalized = Math.max(0, Math.trunc(totalSeconds));
    const minutes = Math.floor(normalized / 60);
    const seconds = normalized % 60;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function parseRestInputToSeconds(raw: string): number | null {
    const trimmed = raw.trim();
    if (!trimmed) {
        return null;
    }

    const match = trimmed.match(/^(\d+):(\d{1,2})$/);
    if (!match) {
        return null;
    }

    const minutes = Number.parseInt(match[1], 10);
    const seconds = Number.parseInt(match[2], 10);
    if (!Number.isFinite(minutes) || !Number.isFinite(seconds) || seconds > 59) {
        return null;
    }

    return (minutes * 60) + seconds;
}

const SetRow: React.FC<SetRowProps> = ({ dragId, set, prescriptionType, effortMode, weightUnit, label, onChange, onRemove }) => {
    const [setTypeMenuOpen, setSetTypeMenuOpen] = useState(false);
    const [timeDraft, setTimeDraft] = useState(set.time);
    const [editingTime, setEditingTime] = useState(false);
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: dragId });
    const setType = normalizeExerciseSetType(set.setType);
    const style = {
        transform: CSS.Transform.toString(transform),
        transition,
    };

    useEffect(() => {
        if (!editingTime) {
            setTimeDraft(set.time);
        }
    }, [editingTime, set.time]);

    const commitTimeDraft = (raw: string) => {
        const formatted = formatDurationInputForDisplay(raw);
        setEditingTime(false);
        setTimeDraft(formatted);
        onChange({ time: formatted });
    };

    return (
    <div
        ref={setNodeRef}
        style={style}
        className={`relative flex flex-wrap items-center gap-2 rounded-2xl px-3 py-2.5 ${isWarmupSetType(setType) ? 'bg-[#2f2613]' : 'bg-builder-bg'} ${setTypeMenuOpen ? 'z-30' : 'z-0'} ${isDragging ? 'shadow-lg shadow-builder-accent/10 ring-1 ring-builder-accent/40' : ''}`}
    >
        <button
            type="button"
            onClick={(event) => event.stopPropagation()}
            className="flex h-8 w-8 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 touch-none items-center justify-center rounded-xl border border-builder-border-subtle bg-builder-bg/70 text-builder-muted transition-colors hover:border-builder-accent/40 hover:text-builder-text cursor-grab active:cursor-grabbing"
            title="Drag to reorder set"
            aria-label="Drag to reorder set"
            {...attributes}
            {...listeners}
        >
            <GripVertical className="h-4 w-4" />
        </button>
        <div className="relative">
            <button
                type="button"
                onClick={() => setSetTypeMenuOpen((open) => !open)}
                className={`flex h-8 min-w-10 items-center justify-center rounded-xl px-2 text-xs font-builder font-semibold cursor-pointer transition-colors ${getSetTypeBadgeClasses(setType)}`}
                title={EXERCISE_SET_TYPE_LABELS[setType]}
                aria-haspopup="menu"
                aria-expanded={setTypeMenuOpen}
                aria-label={`Set type: ${EXERCISE_SET_TYPE_LABELS[setType]}`}
            >
                {label}
            </button>
            {setTypeMenuOpen && (
                <div className="absolute left-0 top-full z-40 mt-2 min-w-36 overflow-hidden rounded-xl border border-builder-border bg-builder-bg shadow-xl shadow-black/30">
                    {EXERCISE_SET_TYPES.map((option) => (
                        <button
                            key={option}
                            type="button"
                            onClick={() => {
                                onChange({ setType: option });
                                setSetTypeMenuOpen(false);
                            }}
                            className={`flex w-full items-center justify-between px-3 py-2 text-left text-sm font-builder transition-colors cursor-pointer ${
                                option === setType
                                    ? 'bg-builder-surface-hover text-builder-text'
                                    : 'text-builder-text-secondary hover:bg-builder-surface-hover hover:text-builder-text'
                            }`}
                            role="menuitem"
                        >
                            <span>{EXERCISE_SET_TYPE_LABELS[option]}</span>
                            <span className="text-xs uppercase text-builder-muted">
                                {option === DEFAULT_EXERCISE_SET_TYPE ? '#' : EXERCISE_SET_TYPE_BADGE_LABELS[option]}
                            </span>
                        </button>
                    ))}
                </div>
            )}
        </div>
        {prescriptionType === 'time' ? (
            <input
                type="text"
                value={editingTime ? timeDraft : set.time}
                onFocus={() => {
                    setEditingTime(true);
                    setTimeDraft(set.time);
                }}
                onChange={(e) => setTimeDraft(e.target.value)}
                onBlur={(e) => commitTimeDraft(e.target.value)}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        commitTimeDraft(timeDraft);
                    } else if (e.key === 'Escape') {
                        setEditingTime(false);
                        setTimeDraft(set.time);
                        (e.currentTarget as HTMLInputElement).blur();
                    }
                }}
                className={`${SET_VALUE_INPUT_BASE} w-32 ${getSetTypeInputClasses(setType, true)}`}
                placeholder="0:45"
                title="Time"
                aria-label="Time (minutes:seconds)"
            />
        ) : (
            <>
                <input
                    type="text"
                    value={set.reps}
                    onChange={(e) => onChange({ reps: e.target.value })}
                    className={`${SET_VALUE_INPUT_BASE} w-28 ${getSetTypeInputClasses(setType, true)}`}
                    placeholder="10"
                    title="Reps"
                    aria-label="Reps"
                />
                <input
                    type="text"
                    value={set.weight}
                    onChange={(e) => onChange({ weight: e.target.value })}
                    className={`${SET_VALUE_INPUT_BASE} w-36 ${getSetTypeInputClasses(setType)}`}
                    placeholder={weightUnit === 'kg' ? '60' : '135'}
                    title={`Weight (${weightUnit})`}
                    aria-label={`Weight (${weightUnit})`}
                />
                {effortMode !== 'off' && (
                    <input
                        type="text"
                        value={getExerciseSetEffortValue(set)}
                        onChange={(e) => onChange({ effort: e.target.value, rpe: undefined })}
                        className={`${SET_VALUE_INPUT_BASE} w-28 ${getSetTypeInputClasses(setType)}`}
                        inputMode="decimal"
                        placeholder={effortMode.toUpperCase()}
                        title={effortMode.toUpperCase()}
                        aria-label={effortMode === 'rir' ? 'Reps in reserve' : 'RPE'}
                    />
                )}
            </>
        )}
        <button
            type="button"
            onClick={onRemove}
            className="ml-auto rounded-xl p-2 hover:bg-red-500/20 cursor-pointer opacity-60 hover:opacity-100"
        >
            <X className="h-4 w-4 text-red-400" />
        </button>
    </div>
    );
};

function convertSetToTime(set: ExerciseSet): ExerciseSet {
    return {
        ...buildDefaultExerciseSet('time'),
        setType: normalizeExerciseSetType(set.setType),
    };
}

// ─── Exercise Card (collapsible) ────────────────────────────────

interface ExerciseCardProps {
    dragId: string;
    entry: ExerciseEntry;
    selection?: ReturnType<typeof getSessionExerciseSelections>[number] | null;
    index: number;
    sessionEffortMode: ExerciseEffortMode;
    weightUnit: WeightUnit;
    onChange: (index: number, patch: Partial<ExerciseEntry>) => void;
    onRemove: (index: number) => void;
}

const ExerciseCard: React.FC<ExerciseCardProps> = ({ dragId, entry, selection, index, sessionEffortMode, weightUnit, onChange, onRemove }) => {
    const [expanded, setExpanded] = useState(true);
    const [restDraft, setRestDraft] = useState(formatRestSecondsForInput(entry.restSeconds));
    const [editingRest, setEditingRest] = useState(false);
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: dragId });
    // Without a catalog match (signed out, or not resolved yet) the row still
    // holds the catalog's full label, such as "Bench Press — Incline — Supine —
    // Neutral — Dumbbell". Show it the way the catalog does: "Incline Bench
    // Press", with the equipment underneath.
    const parsedName = selection ? null : parseExerciseSearchLabel(entry.name);
    const title = selection?.displayLabel || (parsedName && formatExerciseDisplayLabel(parsedName)) || entry.name;
    const subtitle = selection?.equipmentLabel || parsedName?.equipment || '';
    const prescriptionType = resolveExerciseEntryPrescriptionType({ entry, selection });
    const effortMode = prescriptionType === 'time' ? 'off' : sessionEffortMode;
    const durationOnlySelection = isDurationOnlyExercise(selection);
    const hasDurationMetricMismatch = durationOnlySelection && prescriptionType === 'reps';
    const setSensors = useSensors(
        useSensor(PointerSensor, {
            activationConstraint: { distance: 4 },
        }),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
    );
    const style = {
        transform: CSS.Transform.toString(transform),
        transition,
    };

    useEffect(() => {
        if (!editingRest) {
            setRestDraft(formatRestSecondsForInput(entry.restSeconds));
        }
    }, [editingRest, entry.restSeconds]);

    const updateSet = (setIdx: number, patch: Partial<ExerciseSet>) => {
        const newSets = entry.sets.map((s, i) => (i === setIdx ? { ...s, ...patch } : s));
        onChange(index, { sets: newSets });
    };

    const removeSet = (setIdx: number) => {
        if (entry.sets.length <= 1) return;
        onChange(index, { sets: entry.sets.filter((_, i) => i !== setIdx) });
    };

    const addSet = () => {
        const lastSet = entry.sets[entry.sets.length - 1] || buildDefaultExerciseSet(prescriptionType);
        onChange(index, { sets: [...entry.sets, { ...lastSet, setType: DEFAULT_EXERCISE_SET_TYPE }] });
    };

    const reorderSets = (fromIndex: number, toIndex: number) => {
        if (fromIndex === toIndex) {
            return;
        }
        onChange(index, { sets: arrayMove(entry.sets, fromIndex, toIndex) });
    };

    const handleSetDragEnd = (event: DragEndEvent) => {
        const { active, over } = event;
        if (!over || active.id === over.id) {
            return;
        }

        const fromIndex = Number(String(active.id).replace(`${dragId}-set-`, ''));
        const toIndex = Number(String(over.id).replace(`${dragId}-set-`, ''));
        if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex)) {
            return;
        }

        reorderSets(fromIndex, toIndex);
    };

    const fixDurationMetricMismatch = () => {
        onChange(index, {
            prescriptionType: 'time',
            effortMode: 'off',
            sets: entry.sets.map((set) => convertSetToTime(set)),
        });
    };

    const commitRestDraft = (raw: string) => {
        const parsed = parseRestInputToSeconds(raw);
        setEditingRest(false);

        if (parsed == null) {
            setRestDraft(formatRestSecondsForInput(entry.restSeconds));
            return;
        }

        const formatted = formatRestSecondsForInput(parsed);
        setRestDraft(formatted);
        onChange(index, { restSeconds: parsed });
    };

    return (
        <div
            ref={setNodeRef}
            style={style}
            className={`relative overflow-visible rounded-[1.35rem] border bg-builder-surface/70 shadow-sm transition-shadow ${
                isDragging
                    ? 'border-builder-accent/60 shadow-xl shadow-builder-accent/10'
                    : 'border-builder-border-subtle'
            }`}
        >
            {/* Exercise Header */}
            <div className="flex flex-wrap items-start gap-3 px-4 py-3.5 cursor-pointer" onClick={() => setExpanded(!expanded)}>
                <button
                    type="button"
                    onClick={(e) => e.stopPropagation()}
                    className="mt-0.5 flex h-9 w-9 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 touch-none items-center justify-center rounded-xl border border-builder-border-subtle bg-builder-bg/70 text-builder-muted transition-colors hover:border-builder-accent/40 hover:text-builder-text cursor-grab active:cursor-grabbing"
                    title="Drag to reorder exercise"
                    aria-label="Drag to reorder exercise"
                    {...attributes}
                    {...listeners}
                >
                    <GripVertical className="h-4 w-4" />
                </button>
                <button className="mt-1 p-0 cursor-pointer">
                    {expanded
                        ? <ChevronDown className="h-4 w-4 text-builder-muted" />
                        : <ChevronRight className="h-4 w-4 text-builder-muted" />
                    }
                </button>
                <div className="min-w-0 flex-1">
                    <span className="block text-base font-builder font-semibold leading-snug text-builder-text whitespace-normal break-words">
                        {title}
                    </span>
                    {subtitle && (
                        <span className="mt-1 block text-sm font-builder leading-snug text-builder-text-secondary whitespace-normal break-words">
                            {subtitle}
                        </span>
                    )}
                    {expanded && (
                        <input
                            type="text"
                            value={entry.notes}
                            onChange={(e) => onChange(index, { notes: e.target.value })}
                            onClick={(e) => e.stopPropagation()}
                            className="mt-3 h-11 w-full rounded-xl border border-builder-border-subtle bg-builder-bg/35 px-3 text-sm text-builder-text-secondary font-builder outline-none focus:border-builder-accent"
                            placeholder="Exercise notes…"
                        />
                    )}
                </div>
                <div className="flex w-full flex-wrap items-center gap-3 sm:ml-auto sm:w-auto sm:flex-nowrap">
                    <span className="text-xs font-builder font-medium uppercase tracking-[0.18em] text-builder-muted">
                        {entry.sets.length} Sets
                    </span>
                    <label
                        className="flex flex-col gap-1 text-[11px] font-builder font-medium uppercase tracking-[0.18em] text-builder-muted"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <span>Rest</span>
                        <input
                            type="text"
                            value={editingRest ? restDraft : formatRestSecondsForInput(entry.restSeconds)}
                            onFocus={() => {
                                setEditingRest(true);
                                setRestDraft(formatRestSecondsForInput(entry.restSeconds));
                            }}
                            onChange={(e) => {
                                e.stopPropagation();
                                setRestDraft(e.target.value);
                            }}
                            onBlur={(e) => commitRestDraft(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                    e.preventDefault();
                                    commitRestDraft(restDraft);
                                } else if (e.key === 'Escape') {
                                    setEditingRest(false);
                                    setRestDraft(formatRestSecondsForInput(entry.restSeconds));
                                    (e.currentTarget as HTMLInputElement).blur();
                                }
                            }}
                            onClick={(e) => e.stopPropagation()}
                            className="h-11 w-32 rounded-xl border border-builder-border bg-builder-bg px-3 text-center text-base text-builder-text font-builder font-medium tabular-nums normal-case tracking-normal outline-none focus:border-builder-accent"
                            placeholder="02:30"
                            title="Rest (mm:ss)"
                        />
                    </label>
                    <button
                        onClick={(e) => { e.stopPropagation(); onRemove(index); }}
                        className="rounded-xl p-2.5 hover:bg-red-500/20 cursor-pointer"
                    >
                        <X className="h-4 w-4 text-red-400" />
                    </button>
                </div>
            </div>

            {/* Expanded Sets */}
            {expanded && (
                <div className="space-y-3 border-t border-builder-border-subtle/70 px-4 pb-4 pt-3">
                    {hasDurationMetricMismatch && (
                        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3">
                            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                                <div className="flex items-start gap-3">
                                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                                    <p className="text-xs font-builder text-amber-100">
                                        This exercise is duration-only. Convert this row to time or finalization will stay blocked.
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        fixDurationMetricMismatch();
                                    }}
                                    className="rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs font-builder font-semibold text-amber-100 transition-colors hover:bg-amber-400/20"
                                >
                                    Convert To Time
                                </button>
                            </div>
                        </div>
                    )}

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pl-1 text-[11px] text-builder-muted/70 font-builder uppercase tracking-[0.18em]">
                        <span className="w-[5rem]"></span>
                        {prescriptionType === 'time' ? (
                            <span className="w-32 text-center">Time</span>
                        ) : (
                            <>
                                <span className="w-28 text-center">Reps</span>
                                <span className="w-36 text-center">Weight ({weightUnit})</span>
                                {effortMode !== 'off' && (
                                    <span className="w-28 text-center">{effortMode.toUpperCase()}</span>
                                )}
                            </>
                        )}
                    </div>

                    <DndContext sensors={setSensors} collisionDetection={closestCenter} onDragEnd={handleSetDragEnd}>
                        <SortableContext
                            items={entry.sets.map((_, setIndex) => `${dragId}-set-${setIndex}`)}
                            strategy={verticalListSortingStrategy}
                        >
                            <div className="space-y-2">
                                {(() => {
                                    let workingNum = 0;
                                    return entry.sets.map((s, i) => {
                                        const setType = normalizeExerciseSetType(s.setType);
                                        const label = setType === DEFAULT_EXERCISE_SET_TYPE
                                            ? String(++workingNum)
                                            : (EXERCISE_SET_TYPE_BADGE_LABELS[setType] ?? String(++workingNum));
                                        return (
                                            <SetRow
                                                key={`${dragId}-set-${i}`}
                                                dragId={`${dragId}-set-${i}`}
                                                set={s}
                                                prescriptionType={prescriptionType}
                                                effortMode={effortMode}
                                                weightUnit={weightUnit}
                                                label={label}
                                                onChange={(patch) => updateSet(i, patch)}
                                                onRemove={() => removeSet(i)}
                                            />
                                        );
                                    });
                                })()}
                            </div>
                        </SortableContext>
                    </DndContext>

                    <div className="flex flex-col gap-3 pt-1">
                        <button
                            onClick={addSet}
                            className="inline-flex items-center gap-2 rounded-xl border border-builder-accent/30 bg-builder-accent/10 px-3.5 py-2 text-sm font-builder font-medium text-builder-accent transition-colors hover:bg-builder-accent/15 cursor-pointer"
                        >
                            <Plus className="h-4 w-4" /> Add Set
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
};

// ─── Exercise Builder (main export) ─────────────────────────────

interface ExerciseBuilderProps {
    sessionId: string;
    protocol: string;
    onChange: (protocol: string) => void;
    sessionType?: string;
    sessionEffortMode?: ExerciseEffortMode;
}

const ExerciseBuilder: React.FC<ExerciseBuilderProps> = ({ sessionId, protocol, onChange, sessionEffortMode }) => {
    const { user } = useAuth();
    const weightUnit = usePreferredWeightUnit(user?.id);
    const sessionSelections = useBuilderStore((state) =>
        getSessionExerciseSelections(state.exerciseSelectionsBySession, sessionId),
    );
    const setExerciseSelection = useBuilderStore((state) => state.setExerciseSelection);
    const setExerciseSelections = useBuilderStore((state) => state.setExerciseSelections);
    const builderSettings = useBuilderStore((state) => state.builderSettings);
    const [entries, setEntries] = useState<ExerciseEntry[]>(() => parseExerciseProtocol(protocol, weightUnit));
    const [pickerOpen, setPickerOpen] = useState(false);
    const [catalog, setCatalog] = useState<ApprovedExerciseCatalog | null>(null);
    const [catalogOptions, setCatalogOptions] = useState<ApprovedExerciseOption[]>([]);
    const [catalogLoading, setCatalogLoading] = useState(false);
    const [catalogError, setCatalogError] = useState('');
    const sensors = useSensors(
        useSensor(PointerSensor, {
            activationConstraint: { distance: 8 },
        }),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
    );

    useEffect(() => {
        setEntries(parseExerciseProtocol(protocol, weightUnit));
    }, [protocol, weightUnit]);

    useEffect(() => {
        if (!pickerOpen || !user) {
            setCatalog(null);
            setCatalogOptions([]);
            return;
        }

        let cancelled = false;
        setCatalogLoading(true);
        setCatalogError('');

        loadApprovedExerciseCatalog(supabase as any, user.id)
            .then((catalog) => {
                if (!cancelled) {
                    setCatalog(catalog);
                    setCatalogOptions(filterApprovedExerciseOptions(catalog.options, builderSettings));
                }
            })
            .catch((error: any) => {
                if (!cancelled) {
                    setCatalog(null);
                    setCatalogOptions([]);
                    setCatalogError(error?.message || 'Failed to load the approved exercise catalog.');
                }
            })
            .finally(() => {
                if (!cancelled) {
                    setCatalogLoading(false);
                }
            });

        return () => {
            cancelled = true;
        };
    }, [builderSettings, pickerOpen, user]);

    const syncProtocol = (newEntries: ExerciseEntry[]) => {
        const effectiveSessionEffortMode = sessionEffortMode ?? resolveSessionExerciseEffortMode(newEntries);
        const normalizedEntries = newEntries.map((entry) => {
            const prescriptionType = resolveExerciseEntryPrescriptionType({ entry });
            return {
                ...entry,
                effortMode: prescriptionType === 'time' ? 'off' : effectiveSessionEffortMode,
            };
        });

        setEntries(normalizedEntries);
        onChange(serializeExerciseProtocol(normalizedEntries, weightUnit));
    };

    const handleAddExercise = (option: ApprovedExerciseOption) => {
        if (!catalog) {
            return;
        }

        const prescriptionType: ExercisePrescriptionType = isDurationOnlyExercise(option) ? 'time' : 'reps';
        const newEntries = [...entries, {
            name: formatStableExerciseProtocolLabel(catalog, option),
            prescriptionType,
            effortMode: 'off' as const,
            sets: [
                buildDefaultExerciseSet(prescriptionType),
                buildDefaultExerciseSet(prescriptionType),
                buildDefaultExerciseSet(prescriptionType),
            ],
            restSeconds: 90,
            notes: '',
        }];
        syncProtocol(newEntries);
        setExerciseSelection(sessionId, buildBuilderExerciseSelection(newEntries.length - 1, option));
        setPickerOpen(false);
    };

    const handleChange = (index: number, patch: Partial<ExerciseEntry>) => {
        const newEntries = entries.map((e, i) => (i === index ? { ...e, ...patch } : e));
        syncProtocol(newEntries);
    };

    const handleRemove = (index: number) => {
        syncProtocol(entries.filter((_, i) => i !== index));
        setExerciseSelections(
            sessionId,
            sessionSelections
                .filter((selection) => selection.lineIndex !== index)
                .map((selection) => (
                    selection.lineIndex > index
                        ? { ...selection, lineIndex: selection.lineIndex - 1 }
                        : selection
                )),
        );
    };

    const handleDragEnd = (event: DragEndEvent) => {
        const { active, over } = event;
        if (!over || active.id === over.id) {
            return;
        }

        const fromIndex = Number(String(active.id).replace('exercise-', ''));
        const toIndex = Number(String(over.id).replace('exercise-', ''));
        if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex) || fromIndex === toIndex) {
            return;
        }

        const reorderedEntries = arrayMove(entries, fromIndex, toIndex);
        syncProtocol(reorderedEntries);
        setExerciseSelections(
            sessionId,
            reorderSessionExerciseSelections(sessionSelections, entries.length, fromIndex, toIndex),
        );
    };

    return (
        <div className="space-y-3">
            <label className="text-xs font-medium text-builder-muted uppercase tracking-[0.18em] font-builder">
                Exercises
            </label>

            {/* Exercise Cards */}
            {entries.length > 0 && (
                <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                    <SortableContext
                        items={entries.map((_, index) => `exercise-${index}`)}
                        strategy={verticalListSortingStrategy}
                    >
                        <div className="space-y-3">
                            {entries.map((entry, i) => (
                                <ExerciseCard
                                    key={`exercise-${i}`}
                                    dragId={`exercise-${i}`}
                                    entry={entry}
                                    selection={sessionSelections.find((selection) => selection.lineIndex === i) ?? null}
                                    index={i}
                                    sessionEffortMode={sessionEffortMode ?? resolveSessionExerciseEffortMode(entries)}
                                    weightUnit={weightUnit}
                                    onChange={handleChange}
                                    onRemove={handleRemove}
                                />
                            ))}
                        </div>
                    </SortableContext>
                </DndContext>
            )}

            {/* Add Exercise */}
            <div className="relative">
                <button
                    onClick={() => setPickerOpen(!pickerOpen)}
                    disabled={!user}
                    className="w-full flex items-center justify-center gap-2 rounded-2xl border border-dashed border-builder-border px-4 py-3 text-sm font-builder font-medium transition-all disabled:cursor-not-allowed disabled:opacity-60 hover:border-builder-accent hover:text-builder-accent cursor-pointer text-builder-muted"
                >
                    {user ? <Plus className="w-4 h-4" /> : <LogIn className="w-4 h-4" />}
                    <span>{user ? 'Add Approved Exercise' : 'Sign In to Add Approved Exercises'}</span>
                </button>

                {!user && (
                    <p className="mt-2 text-xs font-builder text-builder-muted">
                        Signed-out editing stays local. Sign in to browse the approved exercise catalog.
                    </p>
                )}

                {pickerOpen && user && (
                    <ExercisePicker
                        options={catalogOptions}
                        loading={catalogLoading}
                        loadError={catalogError}
                        onSelect={handleAddExercise}
                        onClose={() => setPickerOpen(false)}
                    />
                )}
            </div>
        </div>
    );
};

export default ExerciseBuilder;
