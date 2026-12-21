import React, { useCallback, useState, useRef, useEffect, useMemo } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { Plus, Trash2, X, Copy, CopyPlus, ClipboardPaste, ChevronUp, ChevronDown, Crosshair, Apple, Palette } from 'lucide-react';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { useBuilderStore } from './store';
import { supabase } from './supabaseClient';
import { buildSessionPresentationModel } from './sessionPresentation';
import { DEFAULT_PHASES } from './types';
import type { DistanceUnit, LoadedDeviceSessionIdentity, Session, NutritionTarget } from './types';
import { addDaysToDateString, diffDateStringsInDays, getCurrentDateString, getCurrentPlanDayIndex } from '../lib/plans/planDates.ts';
import type { CompletedPlannerActivity } from './completedActivities';
import {
    buildWeekSummaries,
    formatDelta,
    formatDistanceDelta,
    formatDistanceTotals,
    formatEnergyTargetText,
    type WeekSummary,
} from './weekSummaries.ts';
import { parseProtocolIntervals } from '../lib/plans/intervalProtocol.ts';

function isCoarsePointer() {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        && window.matchMedia('(pointer: coarse)').matches;
}

// Keeps a bottom-fixed bar above the on-screen keyboard on iPad and phones.
function useKeyboardBottomInset() {
    const [inset, setInset] = useState(0);
    useEffect(() => {
        const viewport = typeof window !== 'undefined' ? window.visualViewport : null;
        if (!viewport) return undefined;
        const update = () => {
            setInset(Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop)));
        };
        update();
        viewport.addEventListener('resize', update);
        viewport.addEventListener('scroll', update);
        return () => {
            viewport.removeEventListener('resize', update);
            viewport.removeEventListener('scroll', update);
        };
    }, []);
    return inset;
}

// ─── Type Colors ────────────────────────────────────────────────

const TYPE_COLORS: Record<string, string> = {
    // Generic types
    'strength': '#EF4444',
    'run': '#22C55E',
    'bike': '#F59E0B',
    'swim': '#06B6D4',
    'ruck': '#A16207',
    'walk': '#34D399',
    'mobility': '#8B5CF6',
    'rest': '#8B5CF6',
    'functional': '#F59E0B',
    // Legacy prefixes (backward compat)
    'Strength': '#EF4444',
    'Cardio': '#22C55E',
    'Hybrid': '#F59E0B',
    'Recovery': '#8B5CF6',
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

// ─── Phase Colors ───────────────────────────────────────────────

const DEFAULT_PHASE_COLORS: Record<string, string> = {
    'Base': '#3B82F6',
    'Build': '#F59E0B',
    'Peak': '#EF4444',
    'Deload': '#22C55E',
    'Taper': '#14B8A6',
    'Race': '#F43F5E',
    'Transition': '#A78BFA',
    'Recovery': '#34D399',
    'Speed': '#F97316',
    'Strength': '#DC2626',
    'Endurance': '#0EA5E9',
    'Prep': '#6366F1',
};

function getPhaseColor(phase: string, overrides?: Record<string, string>): string {
    return overrides?.[phase] || DEFAULT_PHASE_COLORS[phase] || '#8B5CF6';
}

function formatCompletedActivityDistance(distanceMeters: number | null) {
    if (distanceMeters == null) return null;
    if (distanceMeters >= 1609) {
        return `${(distanceMeters / 1609.344).toFixed(1)} mi`;
    }
    return `${Math.round(distanceMeters)} m`;
}

function formatCompletedActivityMeta(activity: CompletedPlannerActivity) {
    const parts = [
        activity.durationMinutes != null ? `${activity.durationMinutes} min` : null,
        formatCompletedActivityDistance(activity.distanceMeters),
        activity.caloriesKcal != null ? `${Math.round(activity.caloriesKcal)} kcal` : null,
    ].filter(Boolean);

    return parts.join(' · ');
}

function formatCompletedActivityDateTime(value: string | null | undefined) {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return date.toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
    });
}

function formatCompletedActivityWeight(weightKg: number | null) {
    if (weightKg == null) return null;
    return `${Math.round(weightKg * 10) / 10} kg`;
}

function formatCompletedSetLine(set: CompletedPlannerActivity['details']['exercises'][number]['sets'][number]) {
    const parts = [
        set.setNumber != null ? `Set ${set.setNumber}` : 'Set',
        set.reps != null ? `${set.reps} reps` : null,
        formatCompletedActivityWeight(set.weightKg),
        set.rpe != null ? `RPE ${set.rpe}` : null,
        set.setType ? set.setType : null,
    ].filter(Boolean);

    return parts.join(' · ');
}

function normalizeActivityKind(value: string | null | undefined) {
    const text = String(value ?? '').toLowerCase();
    if (/\b(sauna|heat)\b/.test(text)) return 'sauna';
    if (/\b(strength|lifting|lift|weights?|bench|squat|deadlift|push|pull|legs?)\b/.test(text)) return 'strength';
    if (/\b(run|running|jog|treadmill)\b/.test(text)) return 'run';
    if (/\b(cycling|cycle|bike|bicycle|ride)\b/.test(text)) return 'bike';
    if (/\bswim/.test(text)) return 'swim';
    if (/\bruck\b/.test(text)) return 'ruck';
    if (/\bwalk/.test(text)) return 'walk';
    if (/\b(row|rowing|erg)\b/.test(text)) return 'row';
    if (/\bmobility|stretch|yoga|recovery\b/.test(text)) return 'mobility';
    return text.trim() || 'activity';
}

function getSessionActivityKind(session: Session) {
    return normalizeActivityKind([
        session.sessionTypeKey,
        session.sessionTypeLabel,
        session.type,
        session.exercise,
    ].filter(Boolean).join(' '));
}

function getCompletedActivityKind(activity: CompletedPlannerActivity) {
    if (activity.source === 'logged_workout') return 'strength';
    return normalizeActivityKind(`${activity.activityType} ${activity.title}`);
}

function identityValuesEqual(left: number | string | null | undefined, right: number | string | null | undefined) {
    return left != null && right != null && String(left) === String(right);
}

function activityMatchesLoadedIdentity(
    activity: CompletedPlannerActivity,
    loadedIdentity: LoadedDeviceSessionIdentity | undefined,
) {
    if (!loadedIdentity) return false;
    if (identityValuesEqual(activity.plannedWorkoutId, loadedIdentity.originalPlannedWorkoutId)) return true;
    return identityValuesEqual(activity.planSessionId, loadedIdentity.originalPlanSessionId);
}

function activityDurationCanMatchSession(session: Session, activity: CompletedPlannerActivity) {
    if (!session.duration || !activity.durationMinutes) return true;
    const tolerance = Math.max(15, Math.round(session.duration * 0.4));
    return Math.abs(session.duration - activity.durationMinutes) <= tolerance;
}

function activityMatchesSession(session: Session, activity: CompletedPlannerActivity) {
    const sessionKind = getSessionActivityKind(session);
    const activityKind = getCompletedActivityKind(activity);
    if (sessionKind === activityKind) return activityDurationCanMatchSession(session, activity);
    if (sessionKind === 'strength' && activity.source === 'logged_workout') return activityDurationCanMatchSession(session, activity);
    if (sessionKind === 'mobility' && activityKind === 'yoga') return activityDurationCanMatchSession(session, activity);
    return false;
}

function numericActivityDatabaseId(activity: CompletedPlannerActivity) {
    const [, rawId] = activity.id.split(':');
    if (!rawId || !/^\d+$/.test(rawId)) return null;
    return Number(rawId);
}

function buildCompletedActivityRpcPayload(
    plannedWorkoutId: number | string | null | undefined,
    activity: CompletedPlannerActivity,
) {
    const numericPlannedWorkoutId = Number(plannedWorkoutId);
    if (!Number.isSafeInteger(numericPlannedWorkoutId) || numericPlannedWorkoutId <= 0) return null;

    const activityId = numericActivityDatabaseId(activity);
    if (activityId == null) return null;

    if (activity.source === 'health_activity') {
        return {
            p_planned_workout_id: numericPlannedWorkoutId,
            p_completed_workout_id: null,
            p_completed_health_activity_id: activityId,
        };
    }

    if (activity.source === 'logged_workout') {
        return {
            p_planned_workout_id: numericPlannedWorkoutId,
            p_completed_workout_id: activityId,
            p_completed_health_activity_id: null,
        };
    }

    return null;
}

// ─── Phase Color Picker Palette ─────────────────────────────────

const COLOR_PALETTE = [
    '#EF4444', '#F97316', '#F59E0B', '#EAB308',
    '#22C55E', '#14B8A6', '#06B6D4', '#0EA5E9',
    '#3B82F6', '#6366F1', '#8B5CF6', '#A78BFA',
    '#D946EF', '#EC4899', '#F43F5E', '#DC2626',
    '#34D399', '#FB923C', '#FBBF24', '#A3E635',
];

interface PhaseColorPickerProps {
    phase: string;
    currentColor: string;
    x: number;
    y: number;
    onSelect: (color: string) => void;
    onClose: () => void;
}

const PhaseColorPicker: React.FC<PhaseColorPickerProps> = ({ phase, currentColor, x, y, onSelect, onClose }) => {
    const ref = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const handler = (e: PointerEvent) => {
            if (ref.current && !ref.current.contains(e.target as Node)) onClose();
        };
        document.addEventListener('pointerdown', handler);
        return () => document.removeEventListener('pointerdown', handler);
    }, [onClose]);

    // Clamp position so it doesn't go off-screen (swatches are larger on touch)
    const coarse = isCoarsePointer();
    const popW = coarse ? 248 : 168;
    const popH = coarse ? 230 : 140;
    const left = Math.max(8, Math.min(x, window.innerWidth - popW - 8));
    const top = Math.max(8, Math.min(y - popH - 4, window.innerHeight - popH - 8));

    return (
        <div
            ref={ref}
            className="fixed z-[300] bg-builder-bg border border-builder-border rounded-xl shadow-2xl shadow-black/50 p-2.5 space-y-2"
            style={{ left, top }}
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
        >
            <div className="text-[10px] font-builder font-semibold text-builder-muted uppercase tracking-wider">{phase} Color</div>
            <div className="grid grid-cols-5 gap-1.5">
                {COLOR_PALETTE.map((c) => (
                    <button
                        key={c}
                        type="button"
                        aria-label={`Set ${phase} color to ${c}`}
                        aria-pressed={c === currentColor}
                        onClick={() => { onSelect(c); onClose(); }}
                        className={`w-6 h-6 pointer-coarse:w-9 pointer-coarse:h-9 rounded-lg cursor-pointer transition-all pointer-fine:hover:scale-110 ${c === currentColor ? 'ring-2 ring-white ring-offset-1 ring-offset-builder-bg' : ''}`}
                        style={{ backgroundColor: c }}
                    />
                ))}
            </div>
        </div>
    );
};

// ─── Context Menu ───────────────────────────────────────────────

interface ContextMenuProps {
    x: number;
    y: number;
    day: string;
    hasSessions: boolean;
    hasClipboard: boolean;
    onClose: () => void;
}

const ContextMenu: React.FC<ContextMenuProps> = ({ x, y, day, hasSessions, hasClipboard, onClose }) => {
    const copyDay = useBuilderStore((s) => s.copyDay);
    const pasteToDays = useBuilderStore((s) => s.pasteToDays);
    const menuRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const handler = (e: PointerEvent) => {
            if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose();
        };
        document.addEventListener('pointerdown', handler);
        return () => document.removeEventListener('pointerdown', handler);
    }, [onClose]);

    const menuW = 180;
    const menuH = 104;
    const left = typeof window === 'undefined' ? x : Math.max(8, Math.min(x, window.innerWidth - menuW - 8));
    const top = typeof window === 'undefined' ? y : Math.max(8, Math.min(y, window.innerHeight - menuH - 8));

    return (
        <div
            ref={menuRef}
            className="fixed z-[200] bg-builder-bg border border-builder-border rounded-xl shadow-2xl shadow-black/50 py-1 min-w-[160px]"
            style={{ left, top }}
            onPointerDown={(e) => e.stopPropagation()}
        >
            {hasSessions && (
                <button
                    onClick={() => { copyDay(day); onClose(); }}
                    className="w-full flex items-center gap-2 px-3 py-2 text-sm font-builder text-builder-text hover:bg-builder-surface cursor-pointer"
                >
                    <Copy className="w-3.5 h-3.5 text-builder-muted" />
                    Copy Day
                </button>
            )}
            {hasClipboard && (
                <button
                    onClick={() => { pasteToDays(day); onClose(); }}
                    className="w-full flex items-center gap-2 px-3 py-2 text-sm font-builder text-builder-text hover:bg-builder-surface cursor-pointer"
                >
                    <ClipboardPaste className="w-3.5 h-3.5 text-builder-muted" />
                    Paste Here
                </button>
            )}
            {!hasSessions && !hasClipboard && (
                <div className="px-3 py-2 text-xs text-builder-muted font-builder">No actions</div>
            )}
        </div>
    );
};

// ─── Nutrition Popover ──────────────────────────────────────────

interface NutritionPopoverProps {
    day: string;
    weekNum: number;
    target?: NutritionTarget;
    onClose: () => void;
    anchorRef: React.RefObject<HTMLElement | null>;
}

const NutritionPopover: React.FC<NutritionPopoverProps> = ({ day, weekNum, target, onClose, anchorRef }) => {
    const setNutritionTarget = useBuilderStore((s) => s.setNutritionTarget);
    const setNutritionTargetBulk = useBuilderStore((s) => s.setNutritionTargetBulk);
    const clearNutritionTarget = useBuilderStore((s) => s.clearNutritionTarget);

    const [mode, setMode] = useState<'static' | 'dynamic'>(target?.targetType ?? 'static');

    // Static fields
    const [cal, setCal] = useState(String(target?.calories ?? ''));
    const [pro, setPro] = useState(String(target?.protein ?? ''));
    const [carb, setCarb] = useState(String(target?.carbs ?? ''));
    const [fatVal, setFatVal] = useState(String(target?.fat ?? ''));

    // Dynamic fields
    const [tdeeOffset, setTdeeOffset] = useState(String(target?.tdeeOffset ?? '0'));
    const [proteinPerLb, setProteinPerLb] = useState(String(target?.proteinPerLb ?? '1'));
    const [carbPct, setCarbPct] = useState(target?.carbPercentage ?? 50);

    const popRef = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

    // Position the popover above the anchor using fixed coordinates
    useEffect(() => {
        if (!anchorRef.current) return;
        const updatePos = () => {
            const rect = anchorRef.current!.getBoundingClientRect();
            const popW = 256; // w-64 = 16rem = 256px
            let left = rect.left + rect.width / 2 - popW / 2;
            // Clamp so it doesn't go off-screen right or left
            left = Math.max(8, Math.min(left, window.innerWidth - popW - 8));
            setPos({ top: rect.top, left });
        };
        updatePos();
        window.addEventListener('scroll', updatePos, true);
        window.addEventListener('resize', updatePos);
        return () => {
            window.removeEventListener('scroll', updatePos, true);
            window.removeEventListener('resize', updatePos);
        };
    }, [anchorRef]);

    useEffect(() => {
        const handler = (e: PointerEvent) => {
            if (popRef.current && !popRef.current.contains(e.target as Node) &&
                anchorRef.current && !anchorRef.current.contains(e.target as Node)) {
                onClose();
            }
        };
        document.addEventListener('pointerdown', handler);
        return () => document.removeEventListener('pointerdown', handler);
    }, [onClose, anchorRef]);

    const buildTarget = (): NutritionTarget => {
        if (mode === 'dynamic') {
            return {
                targetType: 'dynamic',
                calories: 0, protein: 0, carbs: 0, fat: 0,
                tdeeOffset: parseInt(tdeeOffset) || 0,
                proteinPerLb: parseFloat(proteinPerLb) || 1,
                carbPercentage: carbPct,
            };
        }
        return {
            targetType: 'static',
            calories: parseInt(cal) || 0,
            protein: parseInt(pro) || 0,
            carbs: parseInt(carb) || 0,
            fat: parseInt(fatVal) || 0,
            tdeeOffset: 0, proteinPerLb: 0, carbPercentage: 0,
        };
    };

    const apply = () => {
        const t = buildTarget();
        if (t.targetType === 'static' && t.calories === 0 && t.protein === 0 && t.carbs === 0 && t.fat === 0) {
            clearNutritionTarget(day);
        } else {
            setNutritionTarget(day, t);
        }
        onClose();
    };

    const applyToWeek = () => {
        const startDay = (weekNum - 1) * 7 + 1;
        const days = Array.from({ length: 7 }, (_, i) => String(startDay + i));
        setNutritionTargetBulk(days, buildTarget());
        onClose();
    };

    const inputCls = 'w-full bg-builder-surface border border-builder-border rounded-lg px-2 py-1.5 text-sm text-builder-text font-builder outline-none focus:border-builder-accent transition-colors';

    if (!pos) return null;

    return (
        <div
            ref={popRef}
            className="fixed z-[200] w-64 bg-builder-bg border border-builder-border rounded-xl shadow-2xl shadow-black/50 p-3.5 space-y-2.5 overflow-hidden"
            style={{ top: pos.top, left: pos.left, transform: 'translateY(-100%) translateY(-4px)' }}
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
        >
            <div className="text-xs font-builder font-semibold text-builder-muted uppercase tracking-wider">Day {day} Nutrition</div>

            {/* Static / Dynamic Toggle */}
            <div className="flex rounded-lg border border-builder-border overflow-hidden">
                <button
                    onClick={() => setMode('static')}
                    className={`flex-1 py-1.5 text-xs font-builder font-semibold transition-colors cursor-pointer ${mode === 'static' ? 'bg-builder-accent text-white' : 'bg-builder-surface text-builder-muted hover:text-builder-text'}`}
                >
                    Static
                </button>
                <button
                    onClick={() => setMode('dynamic')}
                    className={`flex-1 py-1.5 text-xs font-builder font-semibold transition-colors cursor-pointer ${mode === 'dynamic' ? 'bg-builder-accent text-white' : 'bg-builder-surface text-builder-muted hover:text-builder-text'}`}
                >
                    Dynamic
                </button>
            </div>

            {mode === 'static' ? (
                <div className="grid grid-cols-2 gap-2">
                    <div>
                        <label className="text-[11px] text-builder-muted font-builder">Calories</label>
                        <input type="number" inputMode="numeric" value={cal} onChange={(e) => setCal(e.target.value)} placeholder="2500" className={inputCls} />
                    </div>
                    <div>
                        <label className="text-[11px] text-builder-muted font-builder">Protein</label>
                        <input type="number" inputMode="numeric" value={pro} onChange={(e) => setPro(e.target.value)} placeholder="180" className={inputCls} />
                    </div>
                    <div>
                        <label className="text-[11px] text-builder-muted font-builder">Carbs</label>
                        <input type="number" inputMode="numeric" value={carb} onChange={(e) => setCarb(e.target.value)} placeholder="250" className={inputCls} />
                    </div>
                    <div>
                        <label className="text-[11px] text-builder-muted font-builder">Fat</label>
                        <input type="number" inputMode="numeric" value={fatVal} onChange={(e) => setFatVal(e.target.value)} placeholder="65" className={inputCls} />
                    </div>
                </div>
            ) : (
                <div className="space-y-2.5">
                    <div className="grid grid-cols-2 gap-2">
                        <div>
                            <label className="text-[11px] text-builder-muted font-builder">TDEE Offset (kcal)</label>
                            <input type="number" value={tdeeOffset} onChange={(e) => setTdeeOffset(e.target.value)} placeholder="0" className={inputCls} />
                        </div>
                        <div>
                            <label className="text-[11px] text-builder-muted font-builder">Protein (g/lb)</label>
                            <input type="number" inputMode="decimal" step="0.1" value={proteinPerLb} onChange={(e) => setProteinPerLb(e.target.value)} placeholder="1.0" className={inputCls} />
                        </div>
                    </div>
                    <div className="min-w-0">
                        <label className="text-[11px] text-builder-muted font-builder">Carb / Fat Split</label>
                        <div className="flex items-center gap-1.5 mt-1">
                            <span className="text-[11px] font-builder text-orange-400 w-9 text-right shrink-0">{carbPct}%c</span>
                            <input
                                type="range"
                                min={0} max={100} step={5}
                                value={carbPct}
                                onChange={(e) => setCarbPct(parseInt(e.target.value))}
                                className="min-w-0 flex-1 accent-builder-accent h-1.5"
                            />
                            <span className="text-[11px] font-builder text-yellow-400 w-9 shrink-0">{100 - carbPct}%f</span>
                        </div>
                    </div>
                </div>
            )}

            <div className="flex gap-2">
                <button onClick={apply} className="flex-1 py-2 rounded-lg bg-builder-accent text-white text-xs font-builder font-semibold cursor-pointer hover:bg-builder-accent-hover transition-colors">Set Day</button>
                <button onClick={applyToWeek} className="flex-1 py-2 rounded-lg border border-builder-accent/40 text-builder-accent text-xs font-builder font-semibold cursor-pointer hover:bg-builder-accent/10 transition-colors">Set Week</button>
            </div>
        </div>
    );
};

// ─── Day Cell (Droppable + Selectable) ──────────────────────────

interface DayCellProps {
    day: number;
    weekNum: number;
    sessions: Session[];
    completedActivities: CompletedPlannerActivity[];
    matchedActivityIds: Set<string>;
    linkedActivityBySessionId: Record<string, CompletedPlannerActivity>;
    showMissedTags: boolean;
    isToday: boolean;
    /** Calendar date for this day; shown in the day header on phones, where the dates row is hidden. */
    planDate?: { dateString: string; weekday: string; monthDay: string; fullDate: string } | null;
    nutritionEnabled: boolean;
    openNutritionDay: string | null;
    setOpenNutritionDay: (day: string | null) => void;
    onRequestActivityLink: (session: Session, activity: CompletedPlannerActivity) => void;
    onOpenActivityDetail: (activity: CompletedPlannerActivity) => void;
}

interface CompletedActivityInlineDisclosureProps {
    activity: CompletedPlannerActivity;
    isMatched: boolean;
    onOpen: (activity: CompletedPlannerActivity) => void;
}

const CompletedActivityInlineDisclosure: React.FC<CompletedActivityInlineDisclosureProps> = ({
    activity,
    isMatched,
    onOpen,
}) => {
    const [expanded, setExpanded] = useState(false);
    const meta = formatCompletedActivityMeta(activity);

    return (
        <div
            data-completed-activity
            className="rounded-xl border border-cyan-300/25 bg-cyan-400/10 text-cyan-50"
        >
            <div className="flex items-stretch gap-1">
                <button
                    type="button"
                    onClick={(event) => {
                        event.stopPropagation();
                        onOpen(activity);
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    className="min-w-0 flex-1 px-2.5 py-2 text-left transition-colors hover:bg-cyan-300/10"
                    title={`View actual activity: ${activity.title}`}
                >
                    <div className="flex min-w-0 items-center gap-2">
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-cyan-200" />
                        <span className="min-w-0 flex-1 truncate text-sm font-builder font-semibold">
                            {activity.title}
                        </span>
                        {isMatched ? (
                            <span className="shrink-0 rounded-md border border-emerald-300/35 bg-emerald-300/15 px-1.5 py-0.5 text-xs font-builder font-semibold uppercase tracking-[0.08em] text-emerald-50">
                                Matched
                            </span>
                        ) : null}
                    </div>
                    {meta ? (
                        <div className="mt-0.5 truncate pl-4 text-xs font-builder text-cyan-50/75">
                            {meta}
                        </div>
                    ) : null}
                </button>
                <button
                    type="button"
                    aria-label={`Toggle actual activity details for ${activity.title}`}
                    aria-expanded={expanded}
                    onClick={(event) => {
                        event.stopPropagation();
                        setExpanded((current) => !current);
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    className="flex w-8 shrink-0 items-center justify-center rounded-r-xl text-cyan-100/70 transition-colors hover:bg-cyan-300/10 hover:text-cyan-50"
                >
                    <ChevronDown className={`h-4 w-4 transition-transform ${expanded ? 'rotate-180' : ''}`} />
                </button>
            </div>
            {expanded ? (
                <div className="border-t border-cyan-300/15 px-2.5 py-2 text-xs font-builder text-cyan-50/80">
                    <div className="flex flex-wrap gap-x-3 gap-y-1">
                        <span>{activity.details.sourceLabel}</span>
                        {formatCompletedActivityDateTime(activity.completedAt) ? (
                            <span>{formatCompletedActivityDateTime(activity.completedAt)}</span>
                        ) : null}
                        {activity.avgHrBpm != null ? <span>Avg HR {Math.round(activity.avgHrBpm)}</span> : null}
                        {activity.maxHrBpm != null ? <span>Max HR {Math.round(activity.maxHrBpm)}</span> : null}
                    </div>
                    <button
                        type="button"
                        onClick={(event) => {
                            event.stopPropagation();
                            onOpen(activity);
                        }}
                        className="mt-2 rounded-lg border border-cyan-300/20 px-2 py-1 text-xs font-builder font-semibold text-cyan-50 transition-colors hover:bg-cyan-300/10"
                    >
                        View actual activity
                    </button>
                </div>
            ) : null}
        </div>
    );
};

const CompletedActivityGroupDisclosure: React.FC<{
    activities: CompletedPlannerActivity[];
    matchedActivityIds: Set<string>;
    onOpen: (activity: CompletedPlannerActivity) => void;
}> = ({ activities, matchedActivityIds, onOpen }) => {
    const [expanded, setExpanded] = useState(false);
    if (activities.length === 0) return null;

    return (
        <div
            data-completed-activity
            className="rounded-xl border border-cyan-400/20 bg-cyan-400/10"
        >
            <button
                type="button"
                aria-expanded={expanded}
                onClick={(event) => {
                    event.stopPropagation();
                    setExpanded((current) => !current);
                }}
                onMouseDown={(event) => event.stopPropagation()}
                className="flex w-full items-center gap-2 px-2.5 py-2 text-left text-cyan-50 transition-colors hover:bg-cyan-300/10"
            >
                <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-cyan-300" />
                <span className="min-w-0 flex-1 truncate text-sm font-builder font-semibold">
                    {activities.length === 1 ? 'Completed activity' : `${activities.length} completed activities`}
                </span>
                <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`} />
            </button>
            {expanded ? (
                <div className="space-y-1.5 border-t border-cyan-300/15 p-1.5">
                    {activities.map((activity) => (
                        <CompletedActivityInlineDisclosure
                            key={activity.id}
                            activity={activity}
                            isMatched={matchedActivityIds.has(activity.id)}
                            onOpen={onOpen}
                        />
                    ))}
                </div>
            ) : null}
        </div>
    );
};

const CompletedActivityModal: React.FC<{
    activity: CompletedPlannerActivity | null;
    onClose: () => void;
}> = ({ activity, onClose }) => {
    useEffect(() => {
        if (!activity) return undefined;
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                onClose();
            }
        };
        document.addEventListener('keydown', handleKeyDown);
        return () => document.removeEventListener('keydown', handleKeyDown);
    }, [activity, onClose]);

    if (!activity) return null;

    const metricRows = [
        ['Source', activity.details.sourceLabel],
        ['Completed', formatCompletedActivityDateTime(activity.completedAt)],
        ['Started', formatCompletedActivityDateTime(activity.details.startedAt)],
        ['Duration', activity.durationMinutes != null ? `${activity.durationMinutes} min` : null],
        ['Distance', formatCompletedActivityDistance(activity.distanceMeters)],
        ['Calories', activity.caloriesKcal != null ? `${Math.round(activity.caloriesKcal)} kcal` : null],
        ['Avg HR', activity.avgHrBpm != null ? `${Math.round(activity.avgHrBpm)} bpm` : null],
        ['Max HR', activity.maxHrBpm != null ? `${Math.round(activity.maxHrBpm)} bpm` : null],
    ].filter((row): row is [string, string] => Boolean(row[1]));
    const summaryEntries = activity.details.summary ? Object.entries(activity.details.summary) : [];
    const executionEntries = activity.details.executionData ? Object.entries(activity.details.executionData) : [];

    return (
        <div
            className="fixed inset-0 z-[180] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            aria-label="Actual activity details"
            onClick={onClose}
        >
            <div
                className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-builder-border bg-builder-bg shadow-2xl shadow-black/60"
                onClick={(event) => event.stopPropagation()}
            >
                <div className="flex items-start justify-between gap-4 border-b border-builder-border px-5 py-4">
                    <div className="min-w-0">
                        <p className="text-xs font-builder font-semibold uppercase tracking-[0.18em] text-builder-muted">
                            Actual Activity
                        </p>
                        <h2 className="mt-1 truncate text-xl font-builder font-semibold text-builder-text">
                            {activity.title}
                        </h2>
                        <p className="mt-1 text-sm font-builder text-builder-text-secondary">
                            View only
                        </p>
                    </div>
                    <button
                        type="button"
                        aria-label="Close actual activity details"
                        onClick={onClose}
                        className="rounded-xl border border-builder-border bg-builder-surface p-2 text-builder-muted transition-colors hover:border-builder-accent/40 hover:text-builder-text"
                    >
                        <X className="h-4 w-4" />
                    </button>
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        {metricRows.map(([label, value]) => (
                            <div key={label} className="rounded-xl border border-builder-border bg-builder-surface/50 px-3 py-3">
                                <p className="text-[11px] font-builder font-semibold uppercase tracking-[0.16em] text-builder-muted">
                                    {label}
                                </p>
                                <p className="mt-1 text-sm font-builder font-semibold text-builder-text">
                                    {value}
                                </p>
                            </div>
                        ))}
                    </div>

                    {activity.details.notes ? (
                        <div className="mt-4 rounded-xl border border-builder-border bg-builder-surface/40 px-4 py-3">
                            <p className="text-[11px] font-builder font-semibold uppercase tracking-[0.16em] text-builder-muted">
                                Notes
                            </p>
                            <p className="mt-2 whitespace-pre-wrap text-sm font-builder text-builder-text-secondary">
                                {activity.details.notes}
                            </p>
                        </div>
                    ) : null}

                    {activity.details.exercises.length > 0 ? (
                        <div className="mt-4 space-y-3">
                            <p className="text-[11px] font-builder font-semibold uppercase tracking-[0.16em] text-builder-muted">
                                Completed Exercises
                            </p>
                            {activity.details.exercises.map((exercise) => (
                                <div key={exercise.id} className="rounded-xl border border-builder-border bg-builder-surface/40 px-4 py-3">
                                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                                        <h3 className="text-sm font-builder font-semibold text-builder-text">
                                            {exercise.name}
                                        </h3>
                                        {exercise.sets.length > 0 ? (
                                            <span className="text-xs font-builder text-builder-muted">
                                                {exercise.sets.length} set{exercise.sets.length === 1 ? '' : 's'}
                                            </span>
                                        ) : null}
                                    </div>
                                    {exercise.notes ? (
                                        <p className="mt-1 text-xs font-builder text-builder-muted">{exercise.notes}</p>
                                    ) : null}
                                    {exercise.sets.length > 0 ? (
                                        <div className="mt-3 space-y-1.5">
                                            {exercise.sets.map((set, index) => (
                                                <div key={`${exercise.id}:${index}`} className="rounded-lg bg-builder-bg/70 px-3 py-2">
                                                    <p className="text-sm font-builder text-builder-text-secondary">
                                                        {formatCompletedSetLine(set)}
                                                    </p>
                                                    {set.notes ? (
                                                        <p className="mt-1 text-xs font-builder text-builder-muted">{set.notes}</p>
                                                    ) : null}
                                                </div>
                                            ))}
                                        </div>
                                    ) : null}
                                </div>
                            ))}
                        </div>
                    ) : null}

                    {summaryEntries.length > 0 ? (
                        <div className="mt-4 rounded-xl border border-builder-border bg-builder-surface/40 px-4 py-3">
                            <p className="text-[11px] font-builder font-semibold uppercase tracking-[0.16em] text-builder-muted">
                                Summary
                            </p>
                            <pre className="mt-2 max-h-52 overflow-auto whitespace-pre-wrap rounded-lg bg-builder-bg/70 p-3 text-xs font-mono text-builder-text-secondary">
                                {JSON.stringify(activity.details.summary, null, 2)}
                            </pre>
                        </div>
                    ) : null}

                    {executionEntries.length > 0 ? (
                        <div className="mt-4 rounded-xl border border-builder-border bg-builder-surface/40 px-4 py-3">
                            <p className="text-[11px] font-builder font-semibold uppercase tracking-[0.16em] text-builder-muted">
                                Execution Data
                            </p>
                            <pre className="mt-2 max-h-52 overflow-auto whitespace-pre-wrap rounded-lg bg-builder-bg/70 p-3 text-xs font-mono text-builder-text-secondary">
                                {JSON.stringify(activity.details.executionData, null, 2)}
                            </pre>
                        </div>
                    ) : null}
                </div>
            </div>
        </div>
    );
};

const DayCell: React.FC<DayCellProps> = ({
    day,
    weekNum,
    sessions,
    completedActivities,
    matchedActivityIds,
    linkedActivityBySessionId,
    showMissedTags,
    isToday,
    planDate,
    nutritionEnabled,
    openNutritionDay,
    setOpenNutritionDay,
    onRequestActivityLink,
    onOpenActivityDetail,
}) => {
    const selectSession = useBuilderStore((s) => s.selectSession);
    const removeSession = useBuilderStore((s) => s.removeSession);
    const moveSession = useBuilderStore((s) => s.moveSession);
    const selectedDays = useBuilderStore((s) => s.selectedDays);
    const startDragSelect = useBuilderStore((s) => s.startDragSelect);
    const extendDragSelect = useBuilderStore((s) => s.extendDragSelect);
    const toggleDaySelection = useBuilderStore((s) => s.toggleDaySelection);
    const isDragSelecting = useBuilderStore((s) => s.isDragSelecting);
    const clipboard = useBuilderStore((s) => s.clipboard);
    const nutritionTargets = useBuilderStore((s) => s.nutritionTargets);
    const phaseColors = useBuilderStore((s) => s.phaseColors);
    const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
    const [pendingDelete, setPendingDelete] = useState<Session | null>(null);
    // Touch taps also fire compatibility mouse events; remember the real input.
    const lastPointerTypeRef = useRef<string>('mouse');
    const nutritionRef = useRef<HTMLDivElement>(null);
    const nutritionPopover = openNutritionDay === String(day);

    const dayStr = String(day);
    const isSelected = selectedDays.includes(dayStr);
    const dayNutrition = nutritionTargets[dayStr];

    // Get day-level phase from first session (all sessions on a day share the same phase)
    const dayPhase = sessions.length > 0 ? sessions[0].phase : undefined;
    const phaseColor = dayPhase ? getPhaseColor(dayPhase, phaseColors) : undefined;

    const { isOver, setNodeRef } = useDroppable({
        id: `day-${day}`,
        data: { day: dayStr, weekNum },
    });

    const handlePointerDown = useCallback((e: React.PointerEvent) => {
        lastPointerTypeRef.current = e.pointerType;
    }, []);

    const handleMouseDown = useCallback((e: React.MouseEvent) => {
        if (lastPointerTypeRef.current !== 'mouse') return;
        if (e.button !== 0) return;
        if ((e.target as HTMLElement).closest('[data-session-card], [data-completed-activity], button')) return;
        e.preventDefault();
        startDragSelect(dayStr);
    }, [dayStr, startDragSelect]);

    const handleMouseEnter = useCallback(() => {
        if (lastPointerTypeRef.current !== 'mouse') return;
        if (isDragSelecting) extendDragSelect(dayStr);
    }, [isDragSelecting, dayStr, extendDragSelect]);

    // Touch and pen: tap a day to add it to (or remove it from) the selection.
    const handleClick = useCallback((e: React.MouseEvent) => {
        if (lastPointerTypeRef.current === 'mouse') return;
        if ((e.target as HTMLElement).closest('[data-session-card], [data-completed-activity], button')) return;
        toggleDaySelection(dayStr);
    }, [dayStr, toggleDaySelection]);

    const handleContextMenu = useCallback((e: React.MouseEvent) => {
        e.preventDefault();
        setContextMenu({ x: e.clientX, y: e.clientY });
    }, []);

    const handleSessionDragStart = useCallback((e: React.DragEvent, sessionId: string) => {
        e.dataTransfer.setData('session-id', sessionId);
        e.dataTransfer.effectAllowed = 'move';
    }, []);

    const handleDrop = useCallback((e: React.DragEvent) => {
        e.preventDefault();
        const sessionId = e.dataTransfer.getData('session-id');
        if (!sessionId) return;

        const session = useBuilderStore.getState().sessions.find((entry) => entry.id === sessionId);
        moveSession(sessionId, dayStr);

        if (!session || linkedActivityBySessionId[sessionId]) return;
        const linkCandidate = completedActivities.find((activity) => (
            !matchedActivityIds.has(activity.id) && activityMatchesSession(session, activity)
        ));
        if (linkCandidate) {
            onRequestActivityLink({ ...session, date: dayStr, week: weekNum }, linkCandidate);
        }
    }, [completedActivities, dayStr, linkedActivityBySessionId, matchedActivityIds, moveSession, onRequestActivityLink, weekNum]);

    const handleDragOver = useCallback((e: React.DragEvent) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
    }, []);

    const unmatchedCompletedActivities = completedActivities.filter((activity) => !matchedActivityIds.has(activity.id));

    return (
        <>
        <div
            ref={setNodeRef}
            data-planner-day={day}
            onPointerDown={handlePointerDown}
            onMouseDown={handleMouseDown}
            onMouseEnter={handleMouseEnter}
            onClick={handleClick}
            onContextMenu={handleContextMenu}
            onDrop={handleDrop}
            onDragOver={handleDragOver}
            className={`
                min-h-[72px] sm:min-h-[120px] rounded-2xl border-2 transition-all duration-200 p-2 flex flex-col select-none
                ${isSelected
                    ? 'border-builder-accent bg-builder-accent/10 ring-1 ring-builder-accent/30'
                    : isOver
                        ? 'border-builder-accent bg-builder-accent/10 shadow-lg shadow-builder-accent/5'
                        : isToday
                            ? 'border-cyan-400 bg-cyan-400/5 ring-2 ring-cyan-400/30 shadow-lg shadow-cyan-400/10'
                            : 'border-builder-border-subtle bg-builder-surface/50 hover:border-builder-border hover:bg-builder-surface'
                }
            `}
        >
            {/* Day Header — Number + Phase Badge */}
            <div className="mb-2 px-1">
                <div className="flex min-w-0 items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                        <span className={`shrink-0 text-xs font-builder font-semibold ${isToday ? 'text-cyan-400' : isSelected || isOver ? 'text-builder-accent' : 'text-builder-muted'}`}>
                            D{day}
                        </span>
                        {planDate ? (
                            <time
                                dateTime={planDate.dateString}
                                title={planDate.fullDate}
                                data-phone-plan-date={day}
                                className="shrink-0 text-xs font-builder font-medium text-builder-text-secondary sm:hidden"
                            >
                                {planDate.weekday}, {planDate.monthDay}
                            </time>
                        ) : null}
                        {isToday && (
                            <span className="shrink-0 rounded-full bg-cyan-400/20 px-1.5 py-0.5 text-[11px] font-builder font-medium text-cyan-400">
                                Today
                            </span>
                        )}
                        {!isToday && dayPhase && phaseColor && (
                            <span
                                className="min-w-0 truncate whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-builder font-medium"
                                style={{ backgroundColor: `${phaseColor}20`, color: phaseColor }}
                                title={dayPhase}
                            >
                                {dayPhase}
                            </span>
                        )}
                    </div>
                    {sessions.length > 0 && (
                        <span className="shrink-0 text-[11px] font-builder text-builder-muted/60">
                            {sessions.length}
                        </span>
                    )}
                </div>
                {isToday && dayPhase && phaseColor && (
                    <div className="mt-1 flex min-w-0">
                        <span
                            className="max-w-full truncate whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-builder font-medium"
                            style={{ backgroundColor: `${phaseColor}20`, color: phaseColor }}
                            title={dayPhase}
                        >
                            {dayPhase}
                        </span>
                    </div>
                )}
            </div>

            {/* Session Cards — no phase badge per card */}
            <div className="flex flex-col gap-1.5 flex-1">
                {sessions.map((session) => {
                    const color = getSessionColor(session.type);
                    const presentation = buildSessionPresentationModel(session);
                    const linkedActivity = linkedActivityBySessionId[session.id];
                    const isMissed = showMissedTags && !linkedActivity;
                    return (
                        <div key={session.id} className="flex flex-col gap-1">
                            <div
                                data-session-card
                                draggable
                                onDragStart={(e) => handleSessionDragStart(e, session.id)}
                                onClick={() => selectSession(session.id)}
                                className="group relative flex items-center gap-2 px-2.5 py-2 rounded-xl cursor-grab active:cursor-grabbing transition-all duration-150 pointer-fine:hover:scale-[1.02]"
                                style={{ backgroundColor: `${color}12`, borderLeft: `3px solid ${color}` }}
                            >
                                <div className="flex flex-col min-w-0 flex-1">
                                    <div className="mb-0.5 flex flex-wrap items-center gap-1">
                                        {presentation.badgeLabel && (
                                            <span className="text-xs font-builder font-semibold uppercase tracking-[0.12em] text-builder-muted">
                                                {presentation.badgeLabel}
                                            </span>
                                        )}
                                        {linkedActivity ? (
                                            <span className="rounded-md border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-0.5 text-xs font-builder font-semibold uppercase tracking-[0.08em] text-emerald-200">
                                                Completed
                                            </span>
                                        ) : null}
                                        {isMissed ? (
                                            <span className="rounded-md border border-red-400/30 bg-red-400/10 px-1.5 py-0.5 text-xs font-builder font-semibold uppercase tracking-[0.08em] text-red-200">
                                                Missed
                                            </span>
                                        ) : null}
                                    </div>
                                    <span className="text-sm font-semibold font-builder truncate" style={{ color }}>
                                        {session.exercise}
                                    </span>
                                    {session.duration > 0 && (
                                        <span className="text-xs text-builder-muted font-builder">{session.duration} min</span>
                                    )}
                                </div>
                                <button
                                    type="button"
                                    aria-label={`Delete ${session.exercise || 'session'}`}
                                    onClick={(e) => { e.stopPropagation(); setPendingDelete(session); }}
                                    onPointerDown={(e) => e.stopPropagation()}
                                    className="grid shrink-0 place-items-center rounded-lg p-1 opacity-0 transition-opacity hover:bg-red-500/20 focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:hidden cursor-pointer"
                                >
                                    <Trash2 className="w-3 h-3 text-red-400" />
                                </button>
                            </div>
                            {linkedActivity ? (
                                <CompletedActivityInlineDisclosure
                                    activity={linkedActivity}
                                    isMatched
                                    onOpen={onOpenActivityDetail}
                                />
                            ) : null}
                        </div>
                    );
                })}

                {unmatchedCompletedActivities.length > 0 ? (
                    <CompletedActivityGroupDisclosure
                        activities={unmatchedCompletedActivities}
                        matchedActivityIds={matchedActivityIds}
                        onOpen={onOpenActivityDetail}
                    />
                ) : null}
            </div>

            {/* Drop indicator */}
            {isOver && sessions.length === 0 && (
                <div className="flex-1 flex items-center justify-center">
                    <div className="flex items-center gap-1 text-builder-accent text-xs font-builder animate-pulse">
                        <Plus className="w-3.5 h-3.5" />
                        <span>Drop here</span>
                    </div>
                </div>
            )}

            {nutritionEnabled ? (
                <div className="relative" ref={nutritionRef}>
                    {dayNutrition ? (
                        <button
                            onClick={(e) => { e.stopPropagation(); setOpenNutritionDay(nutritionPopover ? null : String(day)); }}
                            onMouseDown={(e) => e.stopPropagation()}
                            className="w-full mt-1.5 px-2 py-1.5 rounded-lg bg-orange-500/10 hover:bg-orange-500/15 transition-colors cursor-pointer text-left"
                        >
                            <div className="truncate text-xs font-builder font-semibold text-orange-300">
                                {dayNutrition.targetType === 'dynamic'
                                    ? `TDEE${dayNutrition.tdeeOffset >= 0 ? '+' : ''}${dayNutrition.tdeeOffset} · ${dayNutrition.proteinPerLb}g/lb · ${dayNutrition.carbPercentage}c/${100 - dayNutrition.carbPercentage}f`
                                    : `${dayNutrition.calories} kcal · ${dayNutrition.protein}p ${dayNutrition.carbs}c ${dayNutrition.fat}f`
                                }
                            </div>
                        </button>
                    ) : (
                        <button
                            type="button"
                            aria-label={`Add nutrition target for day ${day}`}
                            onClick={(e) => { e.stopPropagation(); setOpenNutritionDay(nutritionPopover ? null : String(day)); }}
                            onMouseDown={(e) => e.stopPropagation()}
                            className="w-full mt-1.5 px-1.5 py-0.5 rounded-lg opacity-0 hover:opacity-100 focus-visible:opacity-100 pointer-coarse:min-h-9 pointer-coarse:opacity-100 transition-opacity cursor-pointer"
                        >
                            <div className="text-[10px] pointer-coarse:text-xs font-builder text-builder-muted/40 pointer-coarse:text-builder-muted/70 flex items-center gap-0.5">
                                <Apple className="w-2.5 h-2.5" />
                                <span>nutrition</span>
                            </div>
                        </button>
                    )}
                    {nutritionPopover && (
                        <NutritionPopover
                            day={dayStr}
                            weekNum={weekNum}
                            target={dayNutrition}
                            onClose={() => setOpenNutritionDay(null)}
                            anchorRef={nutritionRef}
                        />
                    )}
                </div>
            ) : null}

            {/* Context Menu */}
            {contextMenu && (
                <ContextMenu
                    x={contextMenu.x}
                    y={contextMenu.y}
                    day={dayStr}
                    hasSessions={sessions.length > 0}
                    hasClipboard={clipboard !== null}
                    onClose={() => setContextMenu(null)}
                />
            )}
        </div>
        {/* Outside the day cell so its select/drag handlers never see dialog input. */}
        <ConfirmDialog
            open={pendingDelete != null}
            title="Delete session?"
            description={pendingDelete ? `Remove ${pendingDelete.exercise || 'this session'} from day ${day}. This can't be undone.` : ''}
            confirmLabel="Delete session"
            onConfirm={() => {
                if (pendingDelete) removeSession(pendingDelete.id);
                setPendingDelete(null);
            }}
            onClose={() => setPendingDelete(null)}
        />
        </>
    );
};

// ─── Week Row ───────────────────────────────────────────────────

const SUMMARY_DISTANCE_UNITS: DistanceUnit[] = ['mi', 'km', 'm', 'yd'];

function roundSummaryDistance(value: number): number {
    const rounded = value >= 10 ? Math.round(value * 10) / 10 : Math.round(value * 100) / 100;
    return Number(rounded.toFixed(2));
}

function addSummaryDistanceTotals(
    target: Partial<Record<DistanceUnit, number>>,
    source: Partial<Record<DistanceUnit, number>>,
) {
    for (const unit of SUMMARY_DISTANCE_UNITS) {
        const value = source[unit] ?? 0;
        if (value <= 0) continue;
        target[unit] = roundSummaryDistance((target[unit] ?? 0) + value);
    }
}

function getProtocolDistanceTotals(protocol: string): Partial<Record<DistanceUnit, number>> {
    const totals: Partial<Record<DistanceUnit, number>> = {};

    for (const interval of parseProtocolIntervals(protocol || '')) {
        if (interval.distance == null || !interval.distanceUnit) continue;
        const unit = interval.distanceUnit as DistanceUnit;
        totals[unit] = roundSummaryDistance((totals[unit] ?? 0) + interval.distance);
    }

    return totals;
}

function isStrengthSummarySession(session: Session) {
    return buildSessionPresentationModel(session).workoutFormat === 'strength_lift';
}

function isCardioSummarySession(session: Session) {
    return buildSessionPresentationModel(session).workoutFormat === 'cardio';
}

function isRunSummarySession(session: Session) {
    const text = `${session.sessionTypeKey ?? ''} ${session.sessionTypeLabel ?? ''} ${session.type ?? ''} ${session.exercise ?? ''}`.toLowerCase();
    return isCardioSummarySession(session) && /\b(run|running|jog|treadmill)\b/.test(text);
}

function isDemandingSummarySession(session: Session) {
    const presentation = buildSessionPresentationModel(session);
    if (presentation.workoutFormat === 'strength_lift' || presentation.workoutFormat === 'mixed_conditioning') return true;
    return /\b(tempo|interval|hard|max|race|threshold|z4|z5)\b/i.test(`${session.exercise} ${session.protocol} ${session.type}`);
}

function formatSummaryDuration(minutes: number) {
    if (minutes >= 60) {
        const hours = Math.floor(minutes / 60);
        const remainder = minutes % 60;
        return remainder > 0 ? `${hours}h ${remainder}m` : `${hours}h`;
    }

    return `${minutes} min`;
}

interface SummaryStripMetricProps {
    label: string;
    value: string;
    sublabel: string;
    tone?: 'default' | 'strength' | 'cardio' | 'run' | 'intensity' | 'warning' | 'distribution' | 'nutrition';
}

const SummaryStripMetric: React.FC<SummaryStripMetricProps> = ({
    label,
    value,
    sublabel,
    tone = 'default',
}) => {
    const dotClass = {
        default: 'bg-blue-400',
        strength: 'bg-red-400',
        cardio: 'bg-cyan-400',
        run: 'bg-emerald-400',
        intensity: 'bg-purple-400',
        warning: 'bg-amber-400',
        distribution: 'bg-blue-500',
        nutrition: 'bg-orange-400',
    }[tone];

    return (
        <div className="min-w-0 px-3 py-2">
            <div className="flex min-w-0 items-center gap-1.5">
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`} />
                <span className="truncate text-[11px] font-builder font-semibold uppercase tracking-[0.14em] text-builder-muted">
                    {label}
                </span>
            </div>
            <div className="mt-1.5 truncate text-base font-builder font-medium leading-none text-builder-text">
                {value}
            </div>
            <div className="mt-1 truncate text-[11px] font-builder text-builder-muted">
                {sublabel}
            </div>
        </div>
    );
};

interface SummaryMetricCardProps {
    label: string;
    value: string;
    delta?: string | null;
}

const SummaryMetricCard: React.FC<SummaryMetricCardProps> = ({ label, value, delta = null }) => (
    <div className="rounded-2xl border border-builder-border-subtle bg-builder-bg/40 px-3.5 py-3">
        <p className="text-[10px] font-builder uppercase tracking-[0.2em] text-builder-muted">{label}</p>
        <p className="mt-2 text-sm font-builder font-semibold text-builder-text">{value}</p>
        {delta ? (
            <p className="mt-1 text-[11px] font-builder text-builder-muted">{delta}</p>
        ) : null}
    </div>
);

interface NutritionRowProps {
    label: string;
    value: string;
    delta?: string | null;
}

const NutritionRow: React.FC<NutritionRowProps> = ({ label, value, delta = null }) => (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-builder-border-subtle bg-builder-bg/30 px-3 py-2.5">
        <div>
            <p className="text-[10px] font-builder uppercase tracking-[0.18em] text-builder-muted">{label}</p>
            <p className="mt-1 text-sm font-builder font-medium text-builder-text">{value}</p>
        </div>
        {delta ? (
            <span className="text-[11px] font-builder text-builder-muted">{delta}</span>
        ) : null}
    </div>
);

interface WeekRowProps {
    weekNum: number;
    totalWeeks: number;
    planStartDate: string | null;
    daySessions: Session[][];
    completedActivitiesByDay: Record<string, CompletedPlannerActivity[]>;
    matchedActivityIds: Set<string>;
    linkedActivityBySessionId: Record<string, CompletedPlannerActivity>;
    currentTimelineDay: number | null;
    completedActivitiesEnabled: boolean;
    completedActivitiesLoading: boolean;
    weekSummary: WeekSummary;
    isSummaryExpanded: boolean;
    onToggleSummary: () => void;
    currentDay: number | null;
    nutritionEnabled: boolean;
    openNutritionDay: string | null;
    setOpenNutritionDay: (day: string | null) => void;
    onRequestActivityLink: (session: Session, activity: CompletedPlannerActivity) => void;
    onOpenActivityDetail: (activity: CompletedPlannerActivity) => void;
}

const WeekRow: React.FC<WeekRowProps> = ({
    weekNum,
    totalWeeks,
    planStartDate,
    daySessions,
    completedActivitiesByDay,
    matchedActivityIds,
    linkedActivityBySessionId,
    currentTimelineDay,
    completedActivitiesEnabled,
    completedActivitiesLoading,
    weekSummary,
    isSummaryExpanded,
    onToggleSummary,
    currentDay,
    nutritionEnabled,
    openNutritionDay,
    setOpenNutritionDay,
    onRequestActivityLink,
    onOpenActivityDetail,
}) => {
    const removeWeek = useBuilderStore((s) => s.removeWeek);
    const reorderWeek = useBuilderStore((s) => s.reorderWeek);
    const copyWeek = useBuilderStore((s) => s.copyWeek);
    const duplicateWeek = useBuilderStore((s) => s.duplicateWeek);
    const weekCount = useBuilderStore((s) => s.weekCount);
    const getWeekPhaseInfo = useBuilderStore((s) => s.getWeekPhaseInfo);
    const phaseColors = useBuilderStore((s) => s.phaseColors);
    const startDay = (weekNum - 1) * 7 + 1;
    const [confirmRemoveWeek, setConfirmRemoveWeek] = useState(false);

    const phaseInfo = getWeekPhaseInfo(weekNum);
    const phaseColor = phaseInfo ? getPhaseColor(phaseInfo.phase, phaseColors) : undefined;
    const progressPct = phaseInfo ? Math.round((phaseInfo.overallWeek / phaseInfo.totalWeeks) * 100) : 0;
    const planDates = useMemo(() => {
        if (!planStartDate) return null;

        try {
            return Array.from({ length: 7 }, (_, index) => {
                const dateString = addDaysToDateString(planStartDate, startDay + index - 1);
                const date = new Date(`${dateString}T00:00:00.000Z`);

                return {
                    dateString,
                    weekday: date.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }),
                    monthDay: date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
                    fullDate: date.toLocaleDateString('en-US', {
                        weekday: 'long',
                        month: 'long',
                        day: 'numeric',
                        year: 'numeric',
                        timeZone: 'UTC',
                    }),
                };
            });
        } catch {
            return null;
        }
    }, [planStartDate, startDay]);
    const nutrition = weekSummary.nutrition;
    const weekSessions = daySessions.flat();
    const strengthSessionCount = weekSessions.filter(isStrengthSummarySession).length;
    const hardSessionCount = weekSessions.filter(isDemandingSummarySession).length;
    const runDistanceTotals = weekSessions
        .filter(isRunSummarySession)
        .reduce<Partial<Record<DistanceUnit, number>>>((totals, session) => {
            addSummaryDistanceTotals(totals, getProtocolDistanceTotals(session.protocol || ''));
            return totals;
        }, {});
    // A count of demanding sessions (lifts, tempo, intervals), not a load score.
    // Three lifts and a tempo run is a normal week, so High starts at five.
    const intensityLabel = hardSessionCount >= 5 ? 'High' : hardSessionCount >= 2 ? 'Moderate' : 'Low';

    return (
        <div className="group" data-week={weekNum}>
            {/* Week Label */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-3 px-1 sm:flex-nowrap">
                <div className="flex items-center gap-1">
                    <div className="flex flex-col">
                        <button
                            type="button"
                            aria-label={`Move week ${weekNum} up`}
                            onClick={() => reorderWeek(weekNum, 'up')}
                            disabled={weekNum === 1}
                            className={`p-0.5 pointer-coarse:p-2 rounded cursor-pointer transition-opacity ${weekNum === 1 ? 'opacity-20' : 'opacity-50 hover:opacity-100 hover:bg-builder-surface pointer-coarse:opacity-80'}`}
                        >
                            <ChevronUp className="w-3.5 h-3.5 text-builder-muted" />
                        </button>
                        <button
                            type="button"
                            aria-label={`Move week ${weekNum} down`}
                            onClick={() => reorderWeek(weekNum, 'down')}
                            disabled={weekNum === totalWeeks}
                            className={`p-0.5 pointer-coarse:p-2 rounded cursor-pointer transition-opacity ${weekNum === totalWeeks ? 'opacity-20' : 'opacity-50 hover:opacity-100 hover:bg-builder-surface pointer-coarse:opacity-80'}`}
                        >
                            <ChevronDown className="w-3.5 h-3.5 text-builder-muted" />
                        </button>
                    </div>
                    <div className="flex flex-col">
                        <div className="flex items-center gap-2">
                            <h3 className="text-sm font-semibold text-builder-text font-builder">
                                Week {weekNum}
                            </h3>
                            {phaseInfo && phaseColor && (
                                <span
                                    className="text-xs font-builder font-semibold px-2 py-0.5 rounded-lg"
                                    style={{ backgroundColor: `${phaseColor}18`, color: phaseColor }}
                                >
                                    {phaseInfo.phase}: Week {phaseInfo.weekInPhase} of {phaseInfo.phaseWeeks}
                                </span>
                            )}
                        </div>
                        {/* Phase progress bar */}
                        {phaseInfo && phaseColor && (
                            <div className="flex items-center gap-2 mt-1">
                                <div className="h-1 w-32 rounded-full bg-builder-border-subtle overflow-hidden">
                                    <div
                                        className="h-full rounded-full transition-all duration-500"
                                        style={{ width: `${progressPct}%`, backgroundColor: phaseColor }}
                                    />
                                </div>
                                <span className="text-[10px] font-builder text-builder-muted">
                                    {phaseInfo.overallWeek}/{phaseInfo.totalWeeks}
                                </span>
                            </div>
                        )}
                    </div>
                </div>
                {/* Copy / Duplicate Week */}
                <button
                    type="button"
                    onClick={() => copyWeek(weekNum)}
                    className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 pointer-coarse:p-3 transition-opacity p-1.5 rounded-lg hover:bg-builder-surface text-builder-muted hover:text-builder-accent cursor-pointer"
                    title="Copy Week"
                    aria-label={`Copy week ${weekNum}`}
                >
                    <Copy className="w-3.5 h-3.5" />
                </button>
                <button
                    type="button"
                    onClick={() => duplicateWeek(weekNum)}
                    className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 pointer-coarse:p-3 transition-opacity p-1.5 rounded-lg hover:bg-builder-surface text-builder-muted hover:text-builder-accent cursor-pointer"
                    title="Duplicate Week"
                    aria-label={`Duplicate week ${weekNum}`}
                >
                    <CopyPlus className="w-3.5 h-3.5" />
                </button>
                <div className="hidden flex-1 h-px bg-builder-border-subtle sm:block" />
                <span className="text-xs text-builder-muted font-builder max-sm:order-last max-sm:w-full">
                    {planDates
                        ? `${planDates[0].monthDay}, ${planDates[0].dateString.slice(0, 4)} – ${planDates[6].monthDay}, ${planDates[6].dateString.slice(0, 4)}`
                        : `Day ${startDay}–${startDay + 6}`}
                </span>
                {weekCount > 1 && (
                    <button
                        type="button"
                        onClick={() => setConfirmRemoveWeek(true)}
                        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 pointer-coarse:p-3 transition-opacity p-1.5 rounded-lg hover:bg-red-500/20 text-builder-muted hover:text-red-400 cursor-pointer"
                        title="Delete Week"
                        aria-label={`Delete week ${weekNum}`}
                    >
                        <Trash2 className="w-3.5 h-3.5" />
                    </button>
                )}
                <ConfirmDialog
                    open={confirmRemoveWeek}
                    title={`Delete week ${weekNum}?`}
                    description="Every session and nutrition target in this week will be removed, and later weeks move up. This can't be undone."
                    confirmLabel="Delete week"
                    onConfirm={() => {
                        removeWeek(weekNum);
                        setConfirmRemoveWeek(false);
                    }}
                    onClose={() => setConfirmRemoveWeek(false)}
                />
            </div>

            {/* Calendar dates are only shown when this plan has a real start date. */}
            {planDates ? (
                <div className="mb-2 hidden grid-cols-7 gap-2 px-1 sm:grid">
                    {planDates.map((planDate, index) => (
                        <time
                            key={planDate.dateString}
                            dateTime={planDate.dateString}
                            title={planDate.fullDate}
                            data-plan-date-label={startDay + index}
                            className="flex min-w-0 flex-col items-center text-center font-builder"
                        >
                            <span className="text-[11px] font-semibold uppercase tracking-wider text-builder-muted/70">
                                {planDate.weekday}
                            </span>
                            <span className="text-xs font-medium text-builder-text-secondary">
                                {planDate.monthDay}
                            </span>
                        </time>
                    ))}
                </div>
            ) : null}

            {/* 7-Column Grid; on a phone the days stack so session names stay readable */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-7">
                {daySessions.map((sessionsForDay, i) => {
                    const d = startDay + i;
                    return (
                        <DayCell
                            key={d}
                            day={d}
                            weekNum={weekNum}
                            sessions={sessionsForDay}
                            completedActivities={completedActivitiesByDay[String(d)] ?? []}
                            matchedActivityIds={matchedActivityIds}
                            linkedActivityBySessionId={linkedActivityBySessionId}
                            showMissedTags={completedActivitiesEnabled && !completedActivitiesLoading && currentTimelineDay != null && d < currentTimelineDay}
                            isToday={currentDay === d}
                            planDate={planDates?.[i] ?? null}
                            nutritionEnabled={nutritionEnabled}
                            openNutritionDay={openNutritionDay}
                            setOpenNutritionDay={setOpenNutritionDay}
                            onRequestActivityLink={onRequestActivityLink}
                            onOpenActivityDetail={onOpenActivityDetail}
                        />
                    );
                })}
            </div>

            <button
                type="button"
                onClick={onToggleSummary}
                aria-expanded={isSummaryExpanded}
                className="group/summary relative mt-2 w-full overflow-hidden rounded-lg border border-white/10 bg-[#0b0f14]/55 text-left transition-colors hover:border-white/20 hover:bg-[#101722]/75"
            >
                <span className="sr-only">{isSummaryExpanded ? 'Collapse summary' : 'Expand summary'}</span>
                <div className="grid grid-cols-3 divide-x divide-white/10 max-sm:gap-y-2 sm:grid-cols-7">
                    <SummaryStripMetric
                        label="Strength"
                        value={String(strengthSessionCount)}
                        sublabel={`Session${strengthSessionCount === 1 ? '' : 's'}`}
                        tone="strength"
                    />
                    <SummaryStripMetric
                        label="Cardio Time"
                        value={formatSummaryDuration(weekSummary.cardioTimeMinutes)}
                        sublabel="Total"
                        tone="cardio"
                    />
                    <SummaryStripMetric
                        label="Cardio Dist"
                        value={formatDistanceTotals(weekSummary.cardioDistance)}
                        sublabel="Total"
                        tone="cardio"
                    />
                    <SummaryStripMetric
                        label="Run Dist"
                        value={formatDistanceTotals(runDistanceTotals)}
                        sublabel="Total"
                        tone="run"
                    />
                    <SummaryStripMetric
                        label="Intensity"
                        value={intensityLabel}
                        sublabel={`${hardSessionCount} hard session${hardSessionCount === 1 ? '' : 's'}`}
                        tone="intensity"
                    />
                    <SummaryStripMetric
                        label="Warnings"
                        value={String(weekSummary.warningCount)}
                        sublabel="View"
                        tone={weekSummary.warningCount > 0 ? 'warning' : 'default'}
                    />
                    <SummaryStripMetric
                        label={nutritionEnabled && nutrition?.collapsedChip ? 'Nutrition' : 'U/L/Core'}
                        value={nutritionEnabled && nutrition?.collapsedChip
                            ? nutrition.collapsedChip.replace(/^Nutrition:\s*/i, '')
                            : `${weekSummary.distribution.upper}/${weekSummary.distribution.lower}/${weekSummary.distribution.core}`}
                        sublabel={nutritionEnabled && nutrition?.collapsedChip ? 'Target' : 'Status'}
                        tone={nutritionEnabled && nutrition?.collapsedChip ? 'nutrition' : 'distribution'}
                    />
                </div>
                <ChevronDown className={`absolute right-3 top-3 h-4 w-4 text-builder-muted transition-transform group-hover/summary:text-builder-text ${isSummaryExpanded ? 'rotate-180' : ''}`} />
            </button>

            {isSummaryExpanded ? (
                <div className="mt-2 rounded-2xl border border-builder-border bg-builder-surface/25 p-4">
                    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
                        <SummaryMetricCard label="Push" value={String(weekSummary.distribution.push)} />
                        <SummaryMetricCard label="Pull" value={String(weekSummary.distribution.pull)} />
                        <SummaryMetricCard label="Legs" value={String(weekSummary.distribution.legs)} />
                        <SummaryMetricCard label="Core" value={String(weekSummary.distribution.core)} />
                        <SummaryMetricCard label="Planned Sessions" value={String(weekSummary.plannedSessions)} />
                        <SummaryMetricCard label="Planned Minutes" value={`${weekSummary.plannedMinutes} min`} />
                    </div>

                    <div className="mt-4 border-t border-builder-border-subtle pt-4">
                        <p className="text-[10px] font-builder uppercase tracking-[0.2em] text-builder-muted">Week-over-Week</p>
                        <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                            <SummaryMetricCard
                                label="Strength Sets"
                                value={formatDelta(weekSummary.deltas.strengthSets)}
                            />
                            <SummaryMetricCard
                                label="Cardio Time"
                                value={formatDelta(weekSummary.deltas.cardioTimeMinutes, ' min')}
                            />
                            <SummaryMetricCard
                                label="Cardio Distance"
                                value={formatDistanceDelta(weekSummary.deltas.cardioDistance)}
                            />
                            <SummaryMetricCard
                                label="Planned Minutes"
                                value={formatDelta(weekSummary.deltas.plannedMinutes, ' min')}
                            />
                        </div>
                    </div>

                    {nutritionEnabled && nutrition ? (
                        <div className="mt-4 border-t border-builder-border-subtle pt-4">
                            <div className="flex items-center justify-between gap-2">
                                <p className="text-[10px] font-builder uppercase tracking-[0.2em] text-builder-muted">Nutrition Targets</p>
                                {nutrition.configuredTargetDays > 0 ? (
                                    <span className="text-[10px] font-builder uppercase tracking-[0.18em] text-builder-muted">
                                        {nutrition.configuredTargetDays} target day{nutrition.configuredTargetDays === 1 ? '' : 's'}
                                    </span>
                                ) : null}
                            </div>
                            <div className="mt-3 grid gap-2 lg:grid-cols-2">
                                {nutrition.calories ? (
                                    <NutritionRow
                                        label="Calories"
                                        value={`${nutrition.calories.average} avg/day`}
                                        delta={formatDelta(nutrition.calories.delta, ' kcal/day')}
                                    />
                                ) : null}
                                {nutrition.protein ? (
                                    <NutritionRow
                                        label="Protein"
                                        value={`${nutrition.protein.average} g/day`}
                                        delta={formatDelta(nutrition.protein.delta, ' g/day')}
                                    />
                                ) : null}
                                {nutrition.carbs ? (
                                    <NutritionRow
                                        label="Carbs"
                                        value={`${nutrition.carbs.average} g/day`}
                                        delta={formatDelta(nutrition.carbs.delta, ' g/day')}
                                    />
                                ) : null}
                                {nutrition.fat ? (
                                    <NutritionRow
                                        label="Fat"
                                        value={`${nutrition.fat.average} g/day`}
                                        delta={formatDelta(nutrition.fat.delta, ' g/day')}
                                    />
                                ) : null}
                                {nutrition.energyTarget ? (
                                    <NutritionRow
                                        label="Energy Target"
                                        value={formatEnergyTargetText(nutrition.energyTarget)}
                                        delta={formatDelta(nutrition.energyTarget.delta, ' kcal/day')}
                                    />
                                ) : null}
                            </div>
                            {nutrition.partialNote ? (
                                <p className="mt-3 text-xs font-builder text-builder-muted">{nutrition.partialNote}</p>
                            ) : null}
                        </div>
                    ) : null}

                    <div className="mt-4 border-t border-builder-border-subtle pt-4">
                        <p className="text-[10px] font-builder uppercase tracking-[0.2em] text-builder-muted">Warnings</p>
                        {weekSummary.warnings.length > 0 ? (
                            <div className="mt-3 flex flex-col gap-2">
                                {weekSummary.warnings.map((warning) => (
                                    <div
                                        key={warning.key}
                                        className="rounded-xl border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-sm font-builder text-amber-100"
                                    >
                                        {warning.message}
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <p className="mt-3 text-sm font-builder text-builder-muted">No warnings this week.</p>
                        )}
                    </div>
                </div>
            ) : null}
        </div>
    );
};

// ─── Phase Toolbar (floating when days selected) ────────────────

const PhaseToolbar: React.FC = () => {
    const selectedDays = useBuilderStore((s) => s.selectedDays);
    const setPhaseForDays = useBuilderStore((s) => s.setPhaseForDays);
    const clearPhaseForDays = useBuilderStore((s) => s.clearPhaseForDays);
    const clearDaySelection = useBuilderStore((s) => s.clearDaySelection);
    const copySelectedDays = useBuilderStore((s) => s.copySelectedDays);
    const pasteToDays = useBuilderStore((s) => s.pasteToDays);
    const clipboard = useBuilderStore((s) => s.clipboard);
    const customPhases = useBuilderStore((s) => s.customPhases);
    const addCustomPhase = useBuilderStore((s) => s.addCustomPhase);
    const removePhase = useBuilderStore((s) => s.removePhase);
    const phaseColors = useBuilderStore((s) => s.phaseColors);
    const setPhaseColor = useBuilderStore((s) => s.setPhaseColor);
    const setNutritionTargetBulk = useBuilderStore((s) => s.setNutritionTargetBulk);
    const [customInput, setCustomInput] = useState('');
    const [showCustom, setShowCustom] = useState(false);
    const [colorPicker, setColorPicker] = useState<{ phase: string; x: number; y: number } | null>(null);
    const [showNutrition, setShowNutrition] = useState(false);
    const [bulkMode, setBulkMode] = useState<'static' | 'dynamic'>('static');
    const [bulkCal, setBulkCal] = useState('');
    const [bulkPro, setBulkPro] = useState('');
    const [bulkCarb, setBulkCarb] = useState('');
    const [bulkFat, setBulkFat] = useState('');
    const [bulkTdee, setBulkTdee] = useState('');
    const [bulkPplb, setBulkPplb] = useState('');
    const [bulkCarbPct, setBulkCarbPct] = useState('');
    const keyboardInset = useKeyboardBottomInset();

    if (selectedDays.length === 0) return null;

    const allPhases = [...DEFAULT_PHASES, ...customPhases];
    const sortedSelected = [...selectedDays].sort((a, b) => parseInt(a) - parseInt(b));
    const firstDay = sortedSelected[0];

    return (
        <>
        <div
            role="toolbar"
            aria-label="Selected days"
            className="fixed inset-x-0 mx-auto w-fit z-[90] flex max-w-[calc(100vw-1.5rem)] items-center gap-2 overflow-x-auto overscroll-x-contain px-4 py-3 sm:px-5 sm:py-3.5 rounded-2xl bg-builder-bg/95 border border-builder-border shadow-2xl shadow-black/50 backdrop-blur-xl animate-slide-up [&>*]:shrink-0"
            style={{ bottom: `calc(${keyboardInset}px + max(1.5rem, env(safe-area-inset-bottom)))` }}
        >
            <Crosshair className="w-4 h-4 text-builder-accent shrink-0" />
            <span className="whitespace-nowrap text-xs text-builder-text font-builder font-medium mr-1">
                {selectedDays.length} day{selectedDays.length !== 1 ? 's' : ''}
            </span>
            <div className="w-px h-5 bg-builder-border mx-1" />

            {/* Phase buttons */}
            {allPhases.map((phase) => {
                const color = getPhaseColor(phase, phaseColors);
                const openColorPicker = (element: HTMLElement) => {
                    const rect = element.getBoundingClientRect();
                    setColorPicker({ phase, x: rect.left, y: rect.top });
                };
                return (
                    <div
                        key={phase}
                        className="group/phase flex items-center rounded-xl text-xs font-builder font-medium"
                        style={{
                            backgroundColor: `${color}18`,
                            color,
                            border: `1px solid ${color}40`,
                        }}
                    >
                        <button
                            type="button"
                            onClick={() => setPhaseForDays(selectedDays, phase)}
                            onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setColorPicker({ phase, x: e.clientX, y: e.clientY }); }}
                            className="whitespace-nowrap px-2.5 py-1.5 pointer-coarse:min-h-11 pointer-coarse:px-3 cursor-pointer"
                            title={`Set selected days to ${phase} (right-click for color)`}
                        >
                            {phase}
                        </button>
                        <button
                            type="button"
                            aria-label={`Change ${phase} color`}
                            onClick={(e) => openColorPicker(e.currentTarget)}
                            className="grid place-items-center rounded-lg p-1 opacity-0 transition-opacity hover:bg-white/10 focus-visible:opacity-100 group-hover/phase:opacity-100 pointer-coarse:min-h-11 pointer-coarse:min-w-9 pointer-coarse:opacity-100 cursor-pointer"
                        >
                            <Palette className="w-3 h-3" />
                        </button>
                        <button
                            type="button"
                            aria-label={`Remove ${phase} phase`}
                            onClick={() => removePhase(phase)}
                            className="mr-1 grid place-items-center rounded-lg p-1 opacity-0 transition-opacity hover:bg-red-500/30 focus-visible:opacity-100 group-hover/phase:opacity-100 pointer-coarse:min-h-11 pointer-coarse:min-w-9 pointer-coarse:opacity-100 cursor-pointer"
                        >
                            <X className="w-3 h-3" />
                        </button>
                    </div>
                );
            })}


            {/* Add custom phase */}
            {showCustom ? (
                <div className="flex items-center gap-1">
                    <input
                        type="text"
                        value={customInput}
                        onChange={(e) => setCustomInput(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' && customInput.trim()) {
                                addCustomPhase(customInput.trim());
                                setCustomInput('');
                            }
                            if (e.key === 'Escape') { setShowCustom(false); setCustomInput(''); }
                        }}
                        placeholder="Custom…"
                        aria-label="Custom phase name"
                        className="w-24 bg-builder-surface border border-builder-border rounded-lg px-2 py-1 pointer-coarse:min-h-11 pointer-coarse:text-base text-xs text-builder-text font-builder outline-none focus:border-builder-accent"
                    />
                    <button
                        onClick={() => {
                            if (customInput.trim()) {
                                addCustomPhase(customInput.trim());
                                setCustomInput('');
                            }
                        }}
                        disabled={!customInput.trim()}
                        className="px-2 py-1 pointer-coarse:min-h-11 pointer-coarse:px-3 rounded-lg text-xs font-builder font-medium bg-builder-accent text-white cursor-pointer hover:bg-builder-accent-hover transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                    >
                        Add
                    </button>
                </div>
            ) : (
                <button
                    onClick={() => setShowCustom(true)}
                    className="whitespace-nowrap px-2 py-1.5 pointer-coarse:min-h-11 pointer-coarse:px-3 rounded-xl text-xs font-builder text-builder-muted hover:text-builder-text border border-dashed border-builder-border hover:border-builder-accent transition-all cursor-pointer"
                >
                    + Custom
                </button>
            )}

            {/* Separator + Nutrition + Copy/Paste */}
            <div className="w-px h-5 bg-builder-border mx-1" />
            {showNutrition ? (
                <div className="flex items-center gap-1">
                    <button
                        onClick={() => setBulkMode(bulkMode === 'static' ? 'dynamic' : 'static')}
                        className={`px-1.5 py-1 pointer-coarse:min-h-11 pointer-coarse:px-2.5 pointer-coarse:text-xs rounded-lg text-[10px] font-builder font-medium cursor-pointer transition-colors ${bulkMode === 'dynamic' ? 'bg-purple-500/20 text-purple-400' : 'bg-orange-500/20 text-orange-400'}`}
                    >
                        {bulkMode === 'static' ? 'Static' : 'Dyn'}
                    </button>
                    {bulkMode === 'static' ? (
                        <>
                            <input type="number" inputMode="numeric" aria-label="Calories" value={bulkCal} onChange={(e) => setBulkCal(e.target.value)} placeholder="cal" className="w-16 bg-builder-surface border border-builder-border rounded-lg px-2 py-1.5 pointer-coarse:min-h-11 text-sm pointer-coarse:text-base text-builder-text font-builder outline-none focus:border-builder-accent" />
                            <input type="number" inputMode="numeric" aria-label="Protein grams" value={bulkPro} onChange={(e) => setBulkPro(e.target.value)} placeholder="p" className="w-14 bg-builder-surface border border-builder-border rounded-lg px-2 py-1.5 pointer-coarse:min-h-11 text-sm pointer-coarse:text-base text-builder-text font-builder outline-none focus:border-builder-accent" />
                            <input type="number" inputMode="numeric" aria-label="Carb grams" value={bulkCarb} onChange={(e) => setBulkCarb(e.target.value)} placeholder="c" className="w-14 bg-builder-surface border border-builder-border rounded-lg px-2 py-1.5 pointer-coarse:min-h-11 text-sm pointer-coarse:text-base text-builder-text font-builder outline-none focus:border-builder-accent" />
                            <input type="number" inputMode="numeric" aria-label="Fat grams" value={bulkFat} onChange={(e) => setBulkFat(e.target.value)} placeholder="f" className="w-14 bg-builder-surface border border-builder-border rounded-lg px-2 py-1.5 pointer-coarse:min-h-11 text-sm pointer-coarse:text-base text-builder-text font-builder outline-none focus:border-builder-accent" />
                        </>
                    ) : (
                        <>
                            <input type="number" aria-label="Calorie offset from TDEE" value={bulkTdee} onChange={(e) => setBulkTdee(e.target.value)} placeholder="offset" className="w-18 bg-builder-surface border border-builder-border rounded-lg px-2 py-1.5 pointer-coarse:min-h-11 text-sm pointer-coarse:text-base text-builder-text font-builder outline-none focus:border-builder-accent" />
                            <input type="number" inputMode="decimal" step="0.1" aria-label="Protein grams per pound" value={bulkPplb} onChange={(e) => setBulkPplb(e.target.value)} placeholder="g/lb" className="w-16 bg-builder-surface border border-builder-border rounded-lg px-2 py-1.5 pointer-coarse:min-h-11 text-sm pointer-coarse:text-base text-builder-text font-builder outline-none focus:border-builder-accent" />
                            <input type="number" inputMode="numeric" aria-label="Carb percentage" value={bulkCarbPct} onChange={(e) => setBulkCarbPct(e.target.value)} placeholder="c%" className="w-14 bg-builder-surface border border-builder-border rounded-lg px-2 py-1.5 pointer-coarse:min-h-11 text-sm pointer-coarse:text-base text-builder-text font-builder outline-none focus:border-builder-accent" />
                        </>
                    )}
                    <button
                        onClick={() => {
                            const t: NutritionTarget = bulkMode === 'dynamic'
                                ? {
                                    targetType: 'dynamic',
                                    calories: 0, protein: 0, carbs: 0, fat: 0,
                                    tdeeOffset: parseInt(bulkTdee) || 0,
                                    proteinPerLb: parseFloat(bulkPplb) || 1,
                                    carbPercentage: parseInt(bulkCarbPct) || 50,
                                }
                                : {
                                    targetType: 'static',
                                    calories: parseInt(bulkCal) || 0,
                                    protein: parseInt(bulkPro) || 0,
                                    carbs: parseInt(bulkCarb) || 0,
                                    fat: parseInt(bulkFat) || 0,
                                    tdeeOffset: 0, proteinPerLb: 0, carbPercentage: 0,
                                };
                            setNutritionTargetBulk(selectedDays, t);
                            setShowNutrition(false);
                            setBulkCal(''); setBulkPro(''); setBulkCarb(''); setBulkFat('');
                            setBulkTdee(''); setBulkPplb(''); setBulkCarbPct('');
                        }}
                        className="px-2 py-1 pointer-coarse:min-h-11 pointer-coarse:px-3 rounded-lg bg-orange-500 text-white text-xs font-builder font-medium cursor-pointer hover:bg-orange-400 transition-colors"
                    >
                        Set
                    </button>
                    <button type="button" aria-label="Cancel nutrition" onClick={() => { setShowNutrition(false); setBulkCal(''); setBulkPro(''); setBulkCarb(''); setBulkFat(''); setBulkTdee(''); setBulkPplb(''); setBulkCarbPct(''); }} className="grid place-items-center rounded-lg p-1.5 pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer">
                        <X className="w-3.5 h-3.5 text-builder-muted" />
                    </button>
                </div>
            ) : (
                <button
                    onClick={() => setShowNutrition(true)}
                    className="flex items-center gap-1 whitespace-nowrap px-2.5 py-1.5 pointer-coarse:min-h-11 rounded-xl text-xs font-builder font-medium text-orange-400 border border-orange-400/30 bg-orange-400/10 hover:bg-orange-400/20 transition-all cursor-pointer"
                >
                    <Apple className="w-3 h-3" />
                    Nutrition
                </button>
            )}
            <div className="w-px h-5 bg-builder-border mx-1" />
            <button
                type="button"
                onClick={() => { copySelectedDays(); }}
                className="grid place-items-center p-1.5 pointer-coarse:min-h-11 pointer-coarse:min-w-11 rounded-xl hover:bg-builder-surface text-builder-muted hover:text-builder-accent transition-all cursor-pointer"
                title="Copy selected days"
                aria-label="Copy selected days"
            >
                <Copy className="w-4 h-4" />
            </button>
            {clipboard && (
                <button
                    type="button"
                    onClick={() => { pasteToDays(firstDay); clearDaySelection(); }}
                    className="grid place-items-center p-1.5 pointer-coarse:min-h-11 pointer-coarse:min-w-11 rounded-xl hover:bg-builder-surface text-builder-muted hover:text-builder-accent transition-all cursor-pointer"
                    title="Paste here"
                    aria-label={`Paste onto day ${firstDay}`}
                >
                    <ClipboardPaste className="w-4 h-4" />
                </button>
            )}
            <button
                type="button"
                onClick={clearDaySelection}
                className="grid place-items-center p-1.5 pointer-coarse:min-h-11 pointer-coarse:min-w-11 rounded-xl hover:bg-builder-surface text-builder-muted hover:text-builder-text transition-all cursor-pointer"
                aria-label="Clear day selection"
            >
                <X className="w-4 h-4" />
            </button>
        </div>
        {/* Rendered outside the toolbar: its transform and scrolling would
            misplace or clip a fixed-position picker. */}
        {colorPicker && (
            <PhaseColorPicker
                phase={colorPicker.phase}
                currentColor={getPhaseColor(colorPicker.phase, phaseColors)}
                x={colorPicker.x}
                y={colorPicker.y}
                onSelect={(c) => setPhaseColor(colorPicker.phase, c)}
                onClose={() => setColorPicker(null)}
            />
        )}
        </>
    );
};

// ─── Phase Select Hint ──────────────────────────────────────────

const PhaseSelectHint: React.FC = () => {
    const selectedDays = useBuilderStore((s) => s.selectedDays);
    if (selectedDays.length > 0) return null;

    return (
        <div className="flex min-w-0 items-center gap-2 text-[10px] pointer-coarse:text-xs text-builder-muted/70 font-builder">
            <Crosshair className="h-3 w-3 shrink-0" />
            <span className="truncate pointer-coarse:hidden">Click and drag across days to select them, then set a phase, nutrition or copy/paste • Right-click a day to copy/paste</span>
            <span className="hidden truncate pointer-coarse:inline">Tap days to select them, then set a phase, nutrition or copy/paste</span>
        </div>
    );
};

// ─── Main Canvas ────────────────────────────────────────────────

const BuilderCanvas: React.FC = () => {
    const weekCount = useBuilderStore((s) => s.weekCount);
    const sessions = useBuilderStore((s) => s.sessions);
    const nutritionTargets = useBuilderStore((s) => s.nutritionTargets);
    const nutritionEnabled = useBuilderStore((s) => s.builderSettings.nutritionEnabled);
    const exerciseSelectionsBySession = useBuilderStore((s) => s.exerciseSelectionsBySession);
    const addWeek = useBuilderStore((s) => s.addWeek);
    const endDragSelect = useBuilderStore((s) => s.endDragSelect);
    const planStartDate = useBuilderStore((s) => s.planStartDate);
    const planTimezone = useBuilderStore((s) => s.planTimezone);
    const completedActivitiesEnabled = useBuilderStore((s) => s.completedActivitiesEnabled);
    const completedActivitiesLoading = useBuilderStore((s) => s.completedActivitiesLoading);
    const completedActivities = useBuilderStore((s) => s.completedActivities);
    const completedActivityLinksBySessionId = useBuilderStore((s) => s.completedActivityLinksBySessionId);
    const linkCompletedActivityToSession = useBuilderStore((s) => s.linkCompletedActivityToSession);
    const loadedDeviceSessionIdentityByBuilderSessionId = useBuilderStore((s) => s.loadedDeviceSessionIdentityByBuilderSessionId);
    const [openNutritionDay, setOpenNutritionDay] = useState<string | null>(null);
    const [expandedWeekSummaries, setExpandedWeekSummaries] = useState<Record<number, boolean>>({});
    const [pendingActivityLink, setPendingActivityLink] = useState<{ session: Session; activity: CompletedPlannerActivity } | null>(null);
    const [activityLinkSubmitting, setActivityLinkSubmitting] = useState(false);
    const [activityLinkError, setActivityLinkError] = useState<string | null>(null);
    const [selectedCompletedActivity, setSelectedCompletedActivity] = useState<CompletedPlannerActivity | null>(null);
    const scrollContainerRef = useRef<HTMLDivElement>(null);

    // Compute the current day in the plan (1-indexed relative day)
    const currentDay = useMemo(() => {
        return getCurrentPlanDayIndex({
            startDate: planStartDate,
            weekCount,
            now: new Date(),
            timeZone: planTimezone,
        });
    }, [planStartDate, planTimezone, weekCount]);

    const currentTimelineDay = useMemo(() => {
        if (!planStartDate) return null;
        try {
            return diffDateStringsInDays(planStartDate, getCurrentDateString({ timeZone: planTimezone })) + 1;
        } catch {
            return null;
        }
    }, [planStartDate, planTimezone]);

    const sessionsByWeekDay = useMemo(() => {
        const grouped = Array.from({ length: weekCount }, () =>
            Array.from({ length: 7 }, () => [] as Session[]),
        );

        for (const session of sessions) {
            if (!session.date) continue;
            const dayNumber = parseInt(session.date, 10);
            if (!Number.isFinite(dayNumber) || dayNumber < 1) continue;
            const sessionWeek = Math.ceil(dayNumber / 7);
            if (sessionWeek < 1 || sessionWeek > weekCount) continue;
            const dayIndex = (dayNumber - 1) % 7;
            grouped[sessionWeek - 1][dayIndex].push(session);
        }

        return grouped;
    }, [sessions, weekCount]);

    const completedActivitiesByDay = useMemo(() => {
        const grouped: Record<string, CompletedPlannerActivity[]> = {};
        if (!completedActivitiesEnabled || !planStartDate) {
            return grouped;
        }

        const totalDays = weekCount * 7;
        for (const activity of completedActivities) {
            const dayNumber = diffDateStringsInDays(planStartDate, activity.date) + 1;
            if (dayNumber < 1 || dayNumber > totalDays) continue;
            const dayKey = String(dayNumber);
            grouped[dayKey] = [...(grouped[dayKey] ?? []), activity];
        }

        for (const dayActivities of Object.values(grouped)) {
            dayActivities.sort((left, right) => left.completedAt.localeCompare(right.completedAt));
        }

        return grouped;
    }, [completedActivities, completedActivitiesEnabled, planStartDate, weekCount]);

    const completedActivityById = useMemo(() => (
        Object.fromEntries(completedActivities.map((activity) => [activity.id, activity]))
    ), [completedActivities]);

    const linkedActivityBySessionId = useMemo(() => {
        const linked: Record<string, CompletedPlannerActivity> = {};
        if (!completedActivitiesEnabled) return linked;

        for (const session of sessions) {
            const manualActivityId = completedActivityLinksBySessionId[session.id];
            if (manualActivityId && completedActivityById[manualActivityId]) {
                linked[session.id] = completedActivityById[manualActivityId];
                continue;
            }

            const loadedIdentity = loadedDeviceSessionIdentityByBuilderSessionId[session.id];
            if (!loadedIdentity) continue;

            const matchedActivity = completedActivities.find((activity) => activityMatchesLoadedIdentity(activity, loadedIdentity));
            if (matchedActivity) {
                linked[session.id] = matchedActivity;
                continue;
            }

            if (!planStartDate) continue;
            const sameDayCandidates = completedActivities.filter((activity) => {
                const dayNumber = diffDateStringsInDays(planStartDate, activity.date) + 1;
                return String(dayNumber) === String(session.date) && activityMatchesSession(session, activity);
            });
            if (sameDayCandidates.length === 1) {
                linked[session.id] = sameDayCandidates[0];
            }
        }

        return linked;
    }, [
        completedActivities,
        completedActivitiesEnabled,
        completedActivityById,
        completedActivityLinksBySessionId,
        loadedDeviceSessionIdentityByBuilderSessionId,
        planStartDate,
        sessions,
    ]);

    const matchedActivityIds = useMemo(() => (
        new Set(Object.values(linkedActivityBySessionId).map((activity) => activity.id))
    ), [linkedActivityBySessionId]);

    const weekSummaries = useMemo(() => buildWeekSummaries({
        sessions,
        weekCount,
        exerciseSelectionsBySession,
        nutritionTargets: nutritionEnabled ? nutritionTargets : {},
    }), [sessions, weekCount, exerciseSelectionsBySession, nutritionEnabled, nutritionTargets]);

    const toggleWeekSummary = useCallback((weekNum: number) => {
        setExpandedWeekSummaries((current) => ({
            ...current,
            [weekNum]: !(current[weekNum] ?? false),
        }));
    }, []);

    const expandAllWeekSummaries = useCallback(() => {
        setExpandedWeekSummaries(Object.fromEntries(
            Array.from({ length: weekCount }, (_, index) => [index + 1, true]),
        ));
    }, [weekCount]);

    const collapseAllWeekSummaries = useCallback(() => {
        setExpandedWeekSummaries({});
    }, []);

    const handleConfirmActivityLink = useCallback(async () => {
        if (!pendingActivityLink) return;
        const loadedIdentity = loadedDeviceSessionIdentityByBuilderSessionId[pendingActivityLink.session.id];
        const payload = buildCompletedActivityRpcPayload(
            loadedIdentity?.originalPlannedWorkoutId,
            pendingActivityLink.activity,
        );

        if (payload) {
            setActivityLinkSubmitting(true);
            setActivityLinkError(null);
            try {
                const { error } = await supabase.rpc('complete_planned_workout', payload);
                if (error) {
                    setActivityLinkError(error.message || 'Unable to link this activity right now.');
                    return;
                }
            } catch (error: any) {
                setActivityLinkError(error?.message || 'Unable to link this activity right now.');
                return;
            } finally {
                setActivityLinkSubmitting(false);
            }
        }

        linkCompletedActivityToSession(pendingActivityLink.session.id, pendingActivityLink.activity.id);
        setPendingActivityLink(null);
        setActivityLinkError(null);
    }, [linkCompletedActivityToSession, loadedDeviceSessionIdentityByBuilderSessionId, pendingActivityLink]);

    const allSummariesExpanded = useMemo(() => (
        weekCount > 0 && Array.from({ length: weekCount }, (_, index) => expandedWeekSummaries[index + 1] ?? false).every(Boolean)
    ), [expandedWeekSummaries, weekCount]);

    const anySummaryExpanded = useMemo(() => (
        Array.from({ length: weekCount }, (_, index) => expandedWeekSummaries[index + 1] ?? false).some(Boolean)
    ), [expandedWeekSummaries, weekCount]);

    // Auto-scroll to the week containing today when plan is loaded
    useEffect(() => {
        if (currentDay === null) return;
        const currentWeek = Math.ceil(currentDay / 7);
        // Small delay to let the DOM render
        const timer = setTimeout(() => {
            const weekEl = scrollContainerRef.current?.querySelector(`[data-week="${currentWeek}"]`);
            if (weekEl) {
                weekEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
        }, 100);
        return () => clearTimeout(timer);
    }, [currentDay]);

    useEffect(() => {
        if (!nutritionEnabled) {
            setOpenNutritionDay(null);
        }
    }, [nutritionEnabled]);

    return (
        <div
            ref={scrollContainerRef}
            data-builder-planner-scroll=""
            className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain p-3 sm:p-6"
            onMouseUp={endDragSelect}
            onMouseLeave={endDragSelect}
        >
            <div className="mb-4 border-b border-white/10 pb-3 sm:mb-5">
                <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                    <PhaseSelectHint />
                    <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                        <span className="hidden text-[10px] font-builder font-semibold uppercase tracking-[0.18em] text-builder-muted sm:inline">
                            Week summaries
                        </span>
                        <button
                            type="button"
                            onClick={expandAllWeekSummaries}
                            disabled={allSummariesExpanded}
                            className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 pointer-coarse:min-h-11 text-xs font-builder font-semibold text-builder-text transition-colors hover:border-white/20 hover:bg-white/[0.06] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                        >
                            <span className="sm:hidden">Expand weeks</span>
                            <span className="hidden sm:inline">Expand all</span>
                        </button>
                        <button
                            type="button"
                            onClick={collapseAllWeekSummaries}
                            disabled={!anySummaryExpanded}
                            className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 pointer-coarse:min-h-11 text-xs font-builder font-semibold text-builder-text transition-colors hover:border-white/20 hover:bg-white/[0.06] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                        >
                            <span className="sm:hidden">Collapse weeks</span>
                            <span className="hidden sm:inline">Collapse all</span>
                        </button>
                    </div>
                </div>
            </div>

            {/* Week Rows: on a phone the days stack; from sm up, below ~640px of canvas the grid scrolls sideways inside the canvas only */}
            <div className="space-y-8 sm:min-w-[640px]">
                {Array.from({ length: weekCount }, (_, i) => {
                    const weekNum = i + 1;
                    return (
                        <WeekRow
                            key={weekNum}
                            weekNum={weekNum}
                            totalWeeks={weekCount}
                            planStartDate={planStartDate}
                            daySessions={sessionsByWeekDay[i] ?? Array.from({ length: 7 }, () => [] as Session[])}
                            completedActivitiesByDay={completedActivitiesByDay}
                            matchedActivityIds={matchedActivityIds}
                            linkedActivityBySessionId={linkedActivityBySessionId}
                            currentTimelineDay={currentTimelineDay}
                            completedActivitiesEnabled={completedActivitiesEnabled}
                            completedActivitiesLoading={completedActivitiesLoading}
                            weekSummary={weekSummaries[i]}
                            isSummaryExpanded={expandedWeekSummaries[weekNum] ?? false}
                            onToggleSummary={() => toggleWeekSummary(weekNum)}
                            currentDay={currentDay}
                            nutritionEnabled={nutritionEnabled}
                            openNutritionDay={openNutritionDay}
                            setOpenNutritionDay={setOpenNutritionDay}
                            onRequestActivityLink={(session, activity) => {
                                setActivityLinkError(null);
                                setPendingActivityLink({ session, activity });
                            }}
                            onOpenActivityDetail={setSelectedCompletedActivity}
                        />
                    );
                })}
            </div>

            {/* Add Week */}
            <button
                id="add-week-btn"
                onClick={addWeek}
                className="mt-8 mb-24 mx-auto flex items-center gap-2 px-6 py-3 rounded-2xl border border-dashed border-builder-border hover:border-builder-accent bg-builder-surface/30 hover:bg-builder-accent/5 text-builder-muted hover:text-builder-accent text-sm font-builder font-medium transition-all duration-200 cursor-pointer group"
            >
                <Plus className="w-4 h-4 transition-transform duration-200 group-hover:rotate-90" />
                <span>Add Week</span>
            </button>

            <PhaseToolbar />
            <ConfirmDialog
                open={pendingActivityLink != null}
                title="Link completed activity?"
                description={pendingActivityLink
                    ? [
                        `You moved ${pendingActivityLink.session.exercise} onto a day with ${pendingActivityLink.activity.title}. Link them so this planned workout is marked completed in the builder overlay?`,
                        activityLinkError,
                    ].filter(Boolean).join(' ')
                    : ''}
                confirmLabel="Link activity"
                cancelLabel="Leave unlinked"
                pending={activityLinkSubmitting}
                pendingLabel="Linking..."
                onConfirm={handleConfirmActivityLink}
                onClose={() => {
                    if (activityLinkSubmitting) return;
                    setPendingActivityLink(null);
                    setActivityLinkError(null);
                }}
            />
            <CompletedActivityModal
                activity={selectedCompletedActivity}
                onClose={() => setSelectedCompletedActivity(null)}
            />
        </div>
    );
};

export default BuilderCanvas;
