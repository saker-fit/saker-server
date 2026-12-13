import React, { useEffect, useState } from 'react';
import {
    DndContext,
    KeyboardSensor,
    PointerSensor,
    closestCenter,
    useSensor,
    useSensors,
    type DragEndEvent,
    type DraggableAttributes,
    type DraggableSyntheticListeners,
} from '@dnd-kit/core';
import {
    SortableContext,
    arrayMove,
    sortableKeyboardCoordinates,
    useSortable,
    verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Plus, X, Zap, Clock, Ruler, Repeat2, GripVertical } from 'lucide-react';
import type { IntervalEntry, IntervalType, DistanceUnit } from './types';
import { INTERVAL_PRESETS } from './types';
import {
    expandProtocolIntervalEntries,
    formatIntervalDurationSeconds,
    parseProtocolIntervalLineEntries,
    parseProtocolRepeatHeader,
    serializeProtocolInterval,
    serializeProtocolRepeatBlock,
    type ParsedProtocolInterval,
} from '../lib/plans/intervalProtocol.ts';

type IntervalSport = 'run' | 'bike' | 'swim';

type IntervalBuilderItem =
    | { kind: 'step'; interval: IntervalEntry }
    | {
        kind: 'repeat';
        id: string;
        repeatCount: number;
        steps: IntervalEntry[];
        skipLastRecovery: boolean;
    };

interface DragHandleProps {
    attributes: DraggableAttributes;
    listeners: DraggableSyntheticListeners;
}

interface SportPreset {
    label: string;
    intervals: Array<Omit<IntervalEntry, 'id'>>;
}

const SPORT_PRESETS: Record<Exclude<IntervalSport, 'run'>, SportPreset[]> = {
    bike: [
        {
            label: 'Endurance',
            intervals: [
                { type: 'Warmup', durationSec: 600, target: 'Z1' },
                { type: 'Work', durationSec: 2400, target: 'Z2' },
                { type: 'Cooldown', durationSec: 300, target: 'Z1' },
            ],
        },
        {
            label: 'Sweet Spot',
            intervals: [
                { type: 'Warmup', durationSec: 900, target: 'Z2' },
                { type: 'Work', durationSec: 1200, target: '88-94% FTP' },
                { type: 'Recovery', durationSec: 300, target: 'Easy' },
                { type: 'Work', durationSec: 1200, target: '88-94% FTP' },
                { type: 'Cooldown', durationSec: 600, target: 'Z1' },
            ],
        },
        {
            label: 'Threshold',
            intervals: [
                { type: 'Warmup', durationSec: 900, target: 'Z2' },
                { type: 'Work', durationSec: 600, target: '95-100% FTP' },
                { type: 'Recovery', durationSec: 300, target: 'Easy' },
                { type: 'Work', durationSec: 600, target: '95-100% FTP' },
                { type: 'Recovery', durationSec: 300, target: 'Easy' },
                { type: 'Work', durationSec: 600, target: '95-100% FTP' },
                { type: 'Cooldown', durationSec: 600, target: 'Z1' },
            ],
        },
        {
            label: 'VO2',
            intervals: [
                { type: 'Warmup', durationSec: 900, target: 'Z2' },
                { type: 'Work', durationSec: 180, target: '110-120% FTP' },
                { type: 'Recovery', durationSec: 180, target: 'Easy' },
                { type: 'Work', durationSec: 180, target: '110-120% FTP' },
                { type: 'Recovery', durationSec: 180, target: 'Easy' },
                { type: 'Work', durationSec: 180, target: '110-120% FTP' },
                { type: 'Recovery', durationSec: 180, target: 'Easy' },
                { type: 'Work', durationSec: 180, target: '110-120% FTP' },
                { type: 'Cooldown', durationSec: 600, target: 'Z1' },
            ],
        },
        {
            label: '30/30s',
            intervals: [
                { type: 'Warmup', durationSec: 900, target: 'Z2' },
                ...Array.from({ length: 10 }, (_, index) => ({
                    type: index % 2 === 0 ? 'Work' as IntervalType : 'Recovery' as IntervalType,
                    durationSec: 30,
                    target: index % 2 === 0 ? '120% FTP' : 'Easy',
                })),
                { type: 'Cooldown', durationSec: 600, target: 'Z1' },
            ],
        },
        {
            label: 'Recovery Spin',
            intervals: [
                { type: 'Work', durationSec: 1800, target: 'Z1' },
            ],
        },
    ],
    swim: [
        {
            label: 'Aerobic 100s',
            intervals: [
                { type: 'Warmup', distance: 300, distanceUnit: 'yd', target: 'Free' },
                ...Array.from({ length: 8 }, () => ({ type: 'Work' as IntervalType, distance: 100, distanceUnit: 'yd' as DistanceUnit, target: 'Moderate' })),
                { type: 'Cooldown', distance: 200, distanceUnit: 'yd', target: 'Easy' },
            ],
        },
        {
            label: '50s Speed',
            intervals: [
                { type: 'Warmup', distance: 300, distanceUnit: 'yd', target: 'Free' },
                ...Array.from({ length: 12 }, (_, index) => ({
                    type: index % 2 === 0 ? 'Work' as IntervalType : 'Recovery' as IntervalType,
                    distance: index % 2 === 0 ? 50 : undefined,
                    distanceUnit: index % 2 === 0 ? 'yd' as DistanceUnit : undefined,
                    durationSec: index % 2 === 0 ? undefined : 20,
                    target: index % 2 === 0 ? 'Hard' : 'Rest',
                })),
                { type: 'Cooldown', distance: 200, distanceUnit: 'yd', target: 'Easy' },
            ],
        },
        {
            label: '200s Threshold',
            intervals: [
                { type: 'Warmup', distance: 400, distanceUnit: 'yd', target: 'Free' },
                { type: 'Work', distance: 200, distanceUnit: 'yd', target: '1:40/100yd' },
                { type: 'Recovery', durationSec: 30, target: 'Rest' },
                { type: 'Work', distance: 200, distanceUnit: 'yd', target: '1:40/100yd' },
                { type: 'Recovery', durationSec: 30, target: 'Rest' },
                { type: 'Work', distance: 200, distanceUnit: 'yd', target: '1:40/100yd' },
                { type: 'Cooldown', distance: 200, distanceUnit: 'yd', target: 'Easy' },
            ],
        },
        {
            label: 'Drill Mix',
            intervals: [
                { type: 'Warmup', distance: 200, distanceUnit: 'yd', target: 'Easy' },
                { type: 'Work', distance: 200, distanceUnit: 'yd', target: 'Drill' },
                { type: 'Work', distance: 200, distanceUnit: 'yd', target: 'Kick' },
                { type: 'Work', distance: 200, distanceUnit: 'yd', target: 'Pull' },
                { type: 'Cooldown', distance: 200, distanceUnit: 'yd', target: 'Free' },
            ],
        },
    ],
};

// ─── Helpers ────────────────────────────────────────────────────

let _iid = 0;
const iid = () => `int-${Date.now()}-${++_iid}`;

function formatDuration(sec: number): string {
    return formatIntervalDurationSeconds(sec);
}

function parseDuration(str: string): number {
    const parts = str.split(':');
    if (parts.length === 2) return parseInt(parts[0]) * 60 + parseInt(parts[1]);
    return parseInt(str) || 0;
}

function parseCommittedDurationDraft(str: string): number {
    const trimmed = str.trim();
    if (!trimmed) {
        return 0;
    }

    const minuteSecondMatch = trimmed.match(/^(\d+):(\d{1,2})$/);
    if (minuteSecondMatch) {
        return (parseInt(minuteSecondMatch[1], 10) || 0) * 60 + (parseInt(minuteSecondMatch[2], 10) || 0);
    }

    const minuteMatch = trimmed.match(/^(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes)?$/i);
    if (minuteMatch) {
        return Math.round((parseFloat(minuteMatch[1]) || 0) * 60);
    }

    return parseDuration(trimmed);
}

// ─── Target Modes ───────────────────────────────────────────────

type TargetMode = 'zone' | 'pace' | 'effort' | 'powerPercent' | 'watts' | 'cadence' | 'stroke' | 'pace100' | 'none';

const ZONES = ['Z1', 'Z2', 'Z3', 'Z4', 'Z5'] as const;
const EFFORTS = ['Easy', 'Moderate', 'Hard', 'Max'] as const;
const PACE_UNITS = ['/mi', '/km'] as const;
const SWIM_STROKES = ['Free', 'Drill', 'Kick', 'Pull', 'Back', 'Breast', 'Fly', 'Choice', 'Rest'] as const;
const SWIM_PACE_UNITS = ['yd', 'm'] as const;

function parseTarget(
    target: string,
): {
    mode: TargetMode;
    zone?: string;
    paceMin?: string;
    paceMax?: string;
    paceUnit?: string;
    effort?: string;
    numericMin?: string;
    numericMax?: string;
    stroke?: string;
    swimPaceUnit?: string;
} {
    if (!target) return { mode: 'none' };

    // Zone: "Z1" through "Z5"
    const zoneMatch = target.match(/^(Z[1-5])$/i);
    if (zoneMatch) return { mode: 'zone', zone: zoneMatch[1].toUpperCase() };

    // Pace range: "7:00-7:30/mi" or "4:00-4:15/km"
    const paceMatch = target.match(/^(\d+:\d{2})\s*-\s*(\d+:\d{2})(\/mi|\/km)$/);
    if (paceMatch) return { mode: 'pace', paceMin: paceMatch[1], paceMax: paceMatch[2], paceUnit: paceMatch[3] };

    // Single pace: "7:00/mi"
    const singlePace = target.match(/^(\d+:\d{2})(\/mi|\/km)$/);
    if (singlePace) return { mode: 'pace', paceMin: singlePace[1], paceMax: singlePace[1], paceUnit: singlePace[2] };

    // Swim pace: "1:40/100yd" or "1:35-1:45/100m"
    const swimPace = target.match(/^(\d+:\d{2})(?:\s*-\s*(\d+:\d{2}))?\/100(yd|m)$/i);
    if (swimPace) {
        return {
            mode: 'pace100',
            paceMin: swimPace[1],
            paceMax: swimPace[2] || swimPace[1],
            swimPaceUnit: swimPace[3].toLowerCase(),
        };
    }

    // Bike power: "88-94% FTP" or "250w"
    const ftp = target.match(/^(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?%\s*FTP$/i);
    if (ftp) return { mode: 'powerPercent', numericMin: ftp[1], numericMax: ftp[2] || ftp[1] };

    const watts = target.match(/^(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?w$/i);
    if (watts) return { mode: 'watts', numericMin: watts[1], numericMax: watts[2] || watts[1] };

    const cadence = target.match(/^(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?\s*rpm$/i);
    if (cadence) return { mode: 'cadence', numericMin: cadence[1], numericMax: cadence[2] || cadence[1] };

    // Effort: "Easy", "Moderate", "Hard", "Max"
    const effortMatch = EFFORTS.find((e) => e.toLowerCase() === target.toLowerCase());
    if (effortMatch) return { mode: 'effort', effort: effortMatch };

    const strokeMatch = SWIM_STROKES.find((entry) => entry.toLowerCase() === target.toLowerCase());
    if (strokeMatch) return { mode: 'stroke', stroke: strokeMatch };

    return { mode: 'none' };
}

function serializeRange(min?: string, max?: string, suffix = ''): string {
    const left = (min || '').trim();
    const right = (max || '').trim();
    if (!left) return '';
    if (right && right !== left) return `${left}-${right}${suffix}`;
    return `${left}${suffix}`;
}

function serializeTarget(mode: TargetMode, data: {
    zone?: string;
    paceMin?: string;
    paceMax?: string;
    paceUnit?: string;
    effort?: string;
    numericMin?: string;
    numericMax?: string;
    stroke?: string;
    swimPaceUnit?: string;
}): string {
    if (mode === 'zone' && data.zone) return data.zone;
    if (mode === 'pace' && data.paceMin && data.paceUnit) {
        if (data.paceMax && data.paceMax !== data.paceMin) return `${data.paceMin}-${data.paceMax}${data.paceUnit}`;
        return `${data.paceMin}${data.paceUnit}`;
    }
    if (mode === 'effort' && data.effort) return data.effort;
    if (mode === 'powerPercent') return serializeRange(data.numericMin, data.numericMax, '% FTP');
    if (mode === 'watts') return serializeRange(data.numericMin, data.numericMax, 'w');
    if (mode === 'cadence') return serializeRange(data.numericMin, data.numericMax, ' rpm');
    if (mode === 'stroke' && data.stroke) return data.stroke;
    if (mode === 'pace100' && data.paceMin && data.swimPaceUnit) {
        return serializeRange(data.paceMin, data.paceMax, `/100${data.swimPaceUnit}`);
    }
    return '';
}

function createDefaultInterval(sport: IntervalSport, type: IntervalType = 'Work'): IntervalEntry {
    if (sport === 'bike') {
        return {
            id: iid(),
            type,
            durationSec: type === 'Recovery' ? 180 : 300,
            target: type === 'Recovery' ? 'Easy' : 'Z2',
        };
    }

    if (sport === 'swim') {
        return type === 'Recovery'
            ? { id: iid(), type, durationSec: 20, target: 'Rest' }
            : { id: iid(), type, distance: 100, distanceUnit: 'yd', target: type === 'Work' ? 'Free' : 'Easy' };
    }

    return {
        id: iid(),
        type,
        distance: type === 'Recovery' ? undefined : 400,
        distanceUnit: type === 'Recovery' ? undefined : 'm',
        durationSec: type === 'Recovery' ? 120 : undefined,
        target: type === 'Recovery' ? 'Easy' : '',
    };
}

function intervalFromParsed(interval: ParsedProtocolInterval): IntervalEntry {
    return {
        id: iid(),
        type: interval.type as IntervalType,
        distance: interval.distance,
        distanceUnit: interval.distanceUnit as DistanceUnit | undefined,
        durationSec: interval.durationSec,
        target: interval.target,
    };
}

function signatureForInterval(interval: IntervalEntry): string {
    return [
        interval.type,
        interval.durationSec ?? '',
        interval.distance ?? '',
        interval.distanceUnit ?? '',
        interval.target.trim().toLowerCase(),
    ].join('|');
}

function sequencesMatch(items: IntervalBuilderItem[], start: number, signatures: string[]) {
    if (start + signatures.length > items.length) return false;
    return signatures.every((signature, offset) => {
        const item = items[start + offset];
        return item?.kind === 'step' && signatureForInterval(item.interval) === signature;
    });
}

function findRepeatedPattern(items: IntervalBuilderItem[], start: number): {
    repeatCount: number;
    length: number;
    skipLastRecovery: boolean;
} | null {
    const first = items[start];
    if (first?.kind !== 'step' || first.interval.type !== 'Work') {
        return null;
    }

    const second = items[start + 1];
    const firstTwoAreSameStep = second?.kind === 'step'
        && signatureForInterval(second.interval) === signatureForInterval(first.interval);
    const patternLengths = firstTwoAreSameStep ? [1, 2, 3, 4] : [2, 3, 4, 1];

    for (const length of patternLengths) {
        if (start + length > items.length) continue;
        const pattern = items.slice(start, start + length);
        if (pattern.some((item) => item.kind !== 'step')) continue;

        const signatures = pattern.map((item) => signatureForInterval((item as { kind: 'step'; interval: IntervalEntry }).interval));
        let fullRepeats = 1;
        while (sequencesMatch(items, start + (fullRepeats * length), signatures)) {
            fullRepeats += 1;
        }

        const last = pattern[pattern.length - 1];
        if (
            length > 1
            && last?.kind === 'step'
            && last.interval.type === 'Recovery'
            && sequencesMatch(items, start + (fullRepeats * length), signatures.slice(0, -1))
        ) {
            return { repeatCount: fullRepeats + 1, length, skipLastRecovery: true };
        }

        if (fullRepeats >= 2) {
            return { repeatCount: fullRepeats, length, skipLastRecovery: false };
        }

        if (
            length > 1
            && last?.kind === 'step'
            && last.interval.type === 'Recovery'
            && sequencesMatch(items, start + length, signatures.slice(0, -1))
        ) {
            return { repeatCount: 2, length, skipLastRecovery: true };
        }
    }

    return null;
}

function collapseRepeatedStepPatterns(items: IntervalBuilderItem[]): IntervalBuilderItem[] {
    const collapsed: IntervalBuilderItem[] = [];

    for (let index = 0; index < items.length;) {
        const item = items[index];
        if (!item || item.kind !== 'step') {
            if (item) collapsed.push(item);
            index += 1;
            continue;
        }

        const repeated = findRepeatedPattern(items, index);
        if (!repeated) {
            collapsed.push(item);
            index += 1;
            continue;
        }

        const pattern = items.slice(index, index + repeated.length) as Array<{ kind: 'step'; interval: IntervalEntry }>;
        collapsed.push({
            kind: 'repeat',
            id: iid(),
            repeatCount: repeated.repeatCount,
            steps: pattern.map((entry) => ({ ...entry.interval, id: iid() })),
            skipLastRecovery: repeated.skipLastRecovery,
        });
        index += repeated.length * (repeated.skipLastRecovery ? repeated.repeatCount - 1 : repeated.repeatCount)
            + (repeated.skipLastRecovery ? repeated.length - 1 : 0);
    }

    return collapsed;
}

function parseItems(protocol: string): IntervalBuilderItem[] {
    if (!protocol.trim()) return [];
    const items: IntervalBuilderItem[] = [];
    const lines = protocol.split('\n');

    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
        const rawLine = lines[lineIndex];
        const line = rawLine.trim();
        if (!line) continue;

        const repeatHeader = parseProtocolRepeatHeader(line);
        if (repeatHeader) {
            const childSteps: IntervalEntry[] = [];
            let childLineIndex = lineIndex + 1;

            while (childLineIndex < lines.length) {
                const childLine = lines[childLineIndex];
                if (!childLine.trim()) {
                    childLineIndex += 1;
                    continue;
                }
                if (!/^\s+/.test(childLine)) break;

                const childEntries = parseProtocolIntervalLineEntries(childLine.trim());
                if (childEntries) {
                    childSteps.push(...expandProtocolIntervalEntries(childEntries).map(intervalFromParsed));
                } else {
                    childSteps.push({ id: iid(), type: 'Work', target: childLine.trim() });
                }
                childLineIndex += 1;
            }

            if (childSteps.length > 0) {
                items.push({
                    kind: 'repeat',
                    id: iid(),
                    repeatCount: repeatHeader.repeatCount,
                    steps: childSteps,
                    skipLastRecovery: repeatHeader.skipLastRecovery,
                });
                lineIndex = childLineIndex - 1;
                continue;
            }
        }

        const entries = parseProtocolIntervalLineEntries(line);
        if (!entries) {
            items.push({ kind: 'step', interval: { id: iid(), type: 'Work', target: line } });
            continue;
        }

        for (const entry of entries) {
            if (entry.kind === 'repeat') {
                items.push({
                    kind: 'repeat',
                    id: iid(),
                    repeatCount: entry.repeatCount,
                    steps: entry.intervals.map(intervalFromParsed),
                    skipLastRecovery: entry.skipLastRecovery,
                });
            } else {
                items.push({ kind: 'step', interval: intervalFromParsed(entry.interval) });
            }
        }
    }

    return collapseRepeatedStepPatterns(items);
}

function flattenItems(items: IntervalBuilderItem[]): IntervalEntry[] {
    return items.flatMap((item) => {
        if (item.kind === 'step') return [item.interval];

        const intervals: IntervalEntry[] = [];
        const lastStep = item.steps[item.steps.length - 1];
        for (let repeatIndex = 0; repeatIndex < item.repeatCount; repeatIndex += 1) {
            item.steps.forEach((step, stepIndex) => {
                const isSkippedLastRecovery = item.skipLastRecovery
                    && repeatIndex === item.repeatCount - 1
                    && stepIndex === item.steps.length - 1
                    && lastStep?.type === 'Recovery';
                if (!isSkippedLastRecovery) {
                    intervals.push(step);
                }
            });
        }
        return intervals;
    });
}

function serializeItems(items: IntervalBuilderItem[]): string {
    return items
        .map((item) => {
            if (item.kind === 'step') return serializeProtocolInterval(item.interval);
            if (item.steps.length === 0) return '';
            const lastStep = item.steps[item.steps.length - 1];
            return serializeProtocolRepeatBlock({
                repeatCount: item.repeatCount,
                intervals: item.steps,
                skipLastRecovery: item.skipLastRecovery && lastStep?.type === 'Recovery',
            });
        })
        .filter(Boolean)
        .join('\n');
}

function getItemSortableId(item: IntervalBuilderItem): string {
    return item.kind === 'repeat'
        ? `interval-repeat-${item.id}`
        : `interval-step-${item.interval.id}`;
}

// ─── Interval Type Colors ───────────────────────────────────────

const INTERVAL_COLORS: Record<IntervalType, string> = {
    Warmup: '#F59E0B',
    Work: '#22C55E',
    Recovery: '#3B82F6',
    Cooldown: '#8B5CF6',
};

// ─── Target Input Widget ────────────────────────────────────────

interface TargetInputProps {
    value: string;
    onChange: (target: string) => void;
    sport: IntervalSport;
}

const TARGET_MODE_BUTTON_BASE = "h-9 px-3 text-xs font-builder font-medium rounded-lg transition-all cursor-pointer";
const TARGET_TEXT_INPUT_CLASS = "h-10 w-24 rounded-lg border border-builder-border bg-builder-bg px-3 text-center text-sm text-builder-text font-builder tabular-nums outline-none focus:border-builder-accent";
const TARGET_SELECT_CLASS = "h-10 w-24 rounded-lg border border-builder-border bg-builder-bg px-3 text-center text-sm text-builder-text font-builder tabular-nums outline-none focus:border-builder-accent appearance-none cursor-pointer";
const TARGET_UNIT_SELECT_CLASS = "h-10 w-20 rounded-lg border border-builder-border bg-builder-bg px-2 text-center text-sm text-builder-text font-builder tabular-nums outline-none focus:border-builder-accent appearance-none cursor-pointer";
const INTERVAL_VALUE_INPUT_CLASS = "h-10 w-28 rounded-lg border border-builder-border bg-builder-bg px-3 text-center text-sm text-builder-text font-builder tabular-nums outline-none focus:border-builder-accent";
const INTERVAL_SELECT_CLASS = "h-10 rounded-lg border border-builder-border bg-builder-bg px-3 text-center text-sm text-builder-text font-builder tabular-nums outline-none focus:border-builder-accent appearance-none cursor-pointer";

const TargetInput: React.FC<TargetInputProps> = ({ value, onChange, sport }) => {
    const parsed = parseTarget(value);
    const [mode, setMode] = useState<TargetMode>(parsed.mode);
    const [zone, setZone] = useState(parsed.zone || 'Z2');
    const [paceMin, setPaceMin] = useState(parsed.paceMin || '');
    const [paceMax, setPaceMax] = useState(parsed.paceMax || '');
    const [paceUnit, setPaceUnit] = useState(parsed.paceUnit || '/mi');
    const [effort, setEffort] = useState(parsed.effort || 'Easy');
    const [numericMin, setNumericMin] = useState(parsed.numericMin || (sport === 'bike' ? '90' : ''));
    const [numericMax, setNumericMax] = useState(parsed.numericMax || '');
    const [stroke, setStroke] = useState(parsed.stroke || 'Free');
    const [swimPaceUnit, setSwimPaceUnit] = useState(parsed.swimPaceUnit || 'yd');

    const modes: Array<{ mode: TargetMode; label: string }> = sport === 'bike'
        ? [
            { mode: 'zone', label: 'Zone' },
            { mode: 'powerPercent', label: 'FTP%' },
            { mode: 'watts', label: 'Watts' },
            { mode: 'cadence', label: 'RPM' },
            { mode: 'effort', label: 'Effort' },
        ]
        : sport === 'swim'
            ? [
                { mode: 'effort', label: 'Effort' },
                { mode: 'stroke', label: 'Stroke' },
                { mode: 'pace100', label: '/100' },
            ]
            : [
                { mode: 'zone', label: 'Zone' },
                { mode: 'pace', label: 'Pace' },
                { mode: 'effort', label: 'Effort' },
            ];

    const handleModeChange = (newMode: TargetMode) => {
        setMode(newMode);
        if (newMode === 'zone') onChange(serializeTarget('zone', { zone }));
        else if (newMode === 'pace') onChange(serializeTarget('pace', { paceMin: paceMin || '7:00', paceMax: paceMax || '7:30', paceUnit }));
        else if (newMode === 'effort') onChange(serializeTarget('effort', { effort }));
        else if (newMode === 'powerPercent') onChange(serializeTarget('powerPercent', { numericMin: numericMin || '90', numericMax }));
        else if (newMode === 'watts') onChange(serializeTarget('watts', { numericMin: numericMin || '250', numericMax }));
        else if (newMode === 'cadence') onChange(serializeTarget('cadence', { numericMin: numericMin || '90', numericMax }));
        else if (newMode === 'stroke') onChange(serializeTarget('stroke', { stroke }));
        else if (newMode === 'pace100') onChange(serializeTarget('pace100', { paceMin: paceMin || '1:40', paceMax, swimPaceUnit }));
        else onChange('');

        if (newMode === 'pace' && !paceMin) { setPaceMin('7:00'); setPaceMax('7:30'); }
        if (newMode === 'pace100' && !paceMin) { setPaceMin('1:40'); setPaceMax(''); }
        if ((newMode === 'powerPercent' || newMode === 'cadence') && !numericMin) setNumericMin('90');
        if (newMode === 'watts' && !numericMin) setNumericMin('250');
    };

    const updateTarget = (updates: {
        zone?: string;
        paceMin?: string;
        paceMax?: string;
        paceUnit?: string;
        effort?: string;
        numericMin?: string;
        numericMax?: string;
        stroke?: string;
        swimPaceUnit?: string;
    }) => {
        const z = updates.zone ?? zone;
        const pm = updates.paceMin ?? paceMin;
        const px = updates.paceMax ?? paceMax;
        const pu = updates.paceUnit ?? paceUnit;
        const ef = updates.effort ?? effort;
        const nm = updates.numericMin ?? numericMin;
        const nx = updates.numericMax ?? numericMax;
        const st = updates.stroke ?? stroke;
        const spu = updates.swimPaceUnit ?? swimPaceUnit;
        if (updates.zone !== undefined) setZone(z);
        if (updates.paceMin !== undefined) setPaceMin(pm);
        if (updates.paceMax !== undefined) setPaceMax(px);
        if (updates.paceUnit !== undefined) setPaceUnit(pu);
        if (updates.effort !== undefined) setEffort(ef);
        if (updates.numericMin !== undefined) setNumericMin(nm);
        if (updates.numericMax !== undefined) setNumericMax(nx);
        if (updates.stroke !== undefined) setStroke(st);
        if (updates.swimPaceUnit !== undefined) setSwimPaceUnit(spu);
        onChange(serializeTarget(mode, {
            zone: z,
            paceMin: pm,
            paceMax: px,
            paceUnit: pu,
            effort: ef,
            numericMin: nm,
            numericMax: nx,
            stroke: st,
            swimPaceUnit: spu,
        }));
    };

    const active = "bg-builder-accent/20 text-builder-accent border border-builder-accent/30";
    const inactive = "text-builder-muted hover:text-builder-text border border-builder-border hover:border-builder-accent/30";

    return (
        <div className="flex flex-1 flex-wrap items-center gap-2 min-w-0">
            {/* Mode selector */}
            <div className="flex flex-wrap items-center gap-1">
                {modes.map((entry) => (
                    <button
                        key={entry.mode}
                        type="button"
                        onClick={() => handleModeChange(entry.mode)}
                        className={`${TARGET_MODE_BUTTON_BASE} ${mode === entry.mode ? active : inactive}`}
                    >
                        {entry.label}
                    </button>
                ))}
            </div>

            {/* Zone select */}
            {mode === 'zone' && (
                <select
                    value={zone}
                    onChange={(e) => updateTarget({ zone: e.target.value })}
                    className="h-10 w-20 rounded-lg border border-builder-border bg-builder-bg px-3 text-center text-sm text-builder-text font-builder tabular-nums outline-none focus:border-builder-accent appearance-none cursor-pointer"
                    aria-label="Target zone"
                >
                    {ZONES.map((z) => <option key={z} value={z}>{z}</option>)}
                </select>
            )}

            {/* Pace range */}
            {mode === 'pace' && (
                <div className="flex flex-wrap items-center gap-2">
                    <input
                        type="text"
                        value={paceMin}
                        onChange={(e) => updateTarget({ paceMin: e.target.value })}
                        className={TARGET_TEXT_INPUT_CLASS}
                        placeholder="7:00"
                        aria-label="Target pace minimum"
                    />
                    <span className="text-sm text-builder-muted">–</span>
                    <input
                        type="text"
                        value={paceMax}
                        onChange={(e) => updateTarget({ paceMax: e.target.value })}
                        className={TARGET_TEXT_INPUT_CLASS}
                        placeholder="7:30"
                        aria-label="Target pace maximum"
                    />
                    <select
                        value={paceUnit}
                        onChange={(e) => updateTarget({ paceUnit: e.target.value })}
                        className={TARGET_UNIT_SELECT_CLASS}
                        aria-label="Target pace unit"
                    >
                        {PACE_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                    </select>
                </div>
            )}

            {(mode === 'powerPercent' || mode === 'watts' || mode === 'cadence') && (
                <div className="flex flex-wrap items-center gap-2">
                    <input
                        type="text"
                        value={numericMin}
                        onChange={(e) => updateTarget({ numericMin: e.target.value })}
                        className={TARGET_TEXT_INPUT_CLASS}
                        placeholder={mode === 'watts' ? '250' : '90'}
                        aria-label={mode === 'watts' ? 'Target watts minimum' : mode === 'cadence' ? 'Target cadence minimum' : 'Target FTP minimum'}
                    />
                    <span className="text-sm text-builder-muted">–</span>
                    <input
                        type="text"
                        value={numericMax}
                        onChange={(e) => updateTarget({ numericMax: e.target.value })}
                        className={TARGET_TEXT_INPUT_CLASS}
                        placeholder={mode === 'watts' ? '275' : '95'}
                        aria-label={mode === 'watts' ? 'Target watts maximum' : mode === 'cadence' ? 'Target cadence maximum' : 'Target FTP maximum'}
                    />
                    <span className="min-w-14 text-sm text-builder-muted">
                        {mode === 'powerPercent' ? '% FTP' : mode === 'watts' ? 'w' : 'rpm'}
                    </span>
                </div>
            )}

            {mode === 'stroke' && (
                <select
                    value={stroke}
                    onChange={(e) => updateTarget({ stroke: e.target.value })}
                    className="h-10 w-32 rounded-lg border border-builder-border bg-builder-bg px-3 text-center text-sm text-builder-text font-builder outline-none focus:border-builder-accent appearance-none cursor-pointer"
                    aria-label="Target stroke"
                >
                    {SWIM_STROKES.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
                </select>
            )}

            {mode === 'pace100' && (
                <div className="flex flex-wrap items-center gap-2">
                    <input
                        type="text"
                        value={paceMin}
                        onChange={(e) => updateTarget({ paceMin: e.target.value })}
                        className={TARGET_TEXT_INPUT_CLASS}
                        placeholder="1:40"
                        aria-label="Target swim pace minimum"
                    />
                    <span className="text-sm text-builder-muted">–</span>
                    <input
                        type="text"
                        value={paceMax}
                        onChange={(e) => updateTarget({ paceMax: e.target.value })}
                        className={TARGET_TEXT_INPUT_CLASS}
                        placeholder="1:45"
                        aria-label="Target swim pace maximum"
                    />
                    <select
                        value={swimPaceUnit}
                        onChange={(e) => updateTarget({ swimPaceUnit: e.target.value })}
                        className="h-10 w-24 rounded-lg border border-builder-border bg-builder-bg px-2 text-center text-sm text-builder-text font-builder tabular-nums outline-none focus:border-builder-accent appearance-none cursor-pointer"
                        aria-label="Target swim pace unit"
                    >
                        {SWIM_PACE_UNITS.map((unit) => <option key={unit} value={unit}>/100{unit}</option>)}
                    </select>
                </div>
            )}

            {/* Effort select */}
            {mode === 'effort' && (
                <select
                    value={effort}
                    onChange={(e) => updateTarget({ effort: e.target.value })}
                    className={TARGET_SELECT_CLASS}
                    aria-label="Target effort"
                >
                    {EFFORTS.map((e) => <option key={e} value={e}>{e}</option>)}
                </select>
            )}
        </div>
    );
};

// ─── Interval Row ───────────────────────────────────────────────

interface IntervalRowProps {
    interval: IntervalEntry;
    sport: IntervalSport;
    onChange: (id: string, patch: Partial<IntervalEntry>) => void;
    onRemove: (id: string) => void;
    dragHandleProps?: DragHandleProps;
}

const IntervalRow: React.FC<IntervalRowProps> = ({ interval, sport, onChange, onRemove, dragHandleProps }) => {
    const [mode, setMode] = useState<'distance' | 'duration'>(
        interval.distance ? 'distance' : 'duration'
    );
    const [durationDraft, setDurationDraft] = useState(interval.durationSec ? formatDuration(interval.durationSec) : '');
    const [editingDuration, setEditingDuration] = useState(false);
    const color = INTERVAL_COLORS[interval.type];

    useEffect(() => {
        if (!editingDuration) {
            setDurationDraft(interval.durationSec ? formatDuration(interval.durationSec) : '');
        }
    }, [editingDuration, interval.durationSec]);

    const commitDurationDraft = (raw: string) => {
        const seconds = parseCommittedDurationDraft(raw);
        setEditingDuration(false);
        setDurationDraft(seconds > 0 ? formatDuration(seconds) : '');
        onChange(interval.id, {
            durationSec: seconds || undefined,
            distance: undefined,
            distanceUnit: undefined,
        });
    };

    return (
        <div
            className="group flex flex-col gap-2 px-3 py-3 rounded-xl bg-builder-surface/60 border border-builder-border-subtle hover:border-builder-border transition-all"
            style={{ borderLeftColor: color, borderLeftWidth: 3 }}
        >
            {/* Top row: type + distance/duration */}
            <div className="flex flex-wrap items-center gap-2.5">
                {dragHandleProps ? (
                    <button
                        type="button"
                        className="flex h-10 w-10 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 touch-none items-center justify-center rounded-lg border border-builder-border-subtle bg-builder-bg/70 text-builder-muted transition-colors hover:border-builder-accent/40 hover:text-builder-text cursor-grab active:cursor-grabbing"
                        title="Drag to reorder block"
                        aria-label="Drag to reorder block"
                        {...dragHandleProps.attributes}
                        {...dragHandleProps.listeners}
                    >
                        <GripVertical className="h-4 w-4" />
                    </button>
                ) : null}
                <select
                    value={interval.type}
                    onChange={(e) => onChange(interval.id, { type: e.target.value as IntervalType })}
                    className={`${INTERVAL_SELECT_CLASS} w-28`}
                    aria-label="Interval type"
                >
                    <option value="Warmup">Warmup</option>
                    <option value="Work">Work</option>
                    <option value="Recovery">Recovery</option>
                    <option value="Cooldown">Cooldown</option>
                </select>

                <div className="flex h-10 items-center overflow-hidden rounded-lg border border-builder-border">
                    <button
                        type="button"
                        onClick={() => setMode('distance')}
                        className={`flex h-10 w-10 items-center justify-center text-xs cursor-pointer transition-colors ${mode === 'distance' ? 'bg-builder-accent/20 text-builder-accent' : 'text-builder-muted hover:text-builder-text'}`}
                        title="Distance"
                        aria-label="Use distance"
                    >
                        <Ruler className="w-3.5 h-3.5" />
                    </button>
                    <button
                        type="button"
                        onClick={() => setMode('duration')}
                        className={`flex h-10 w-10 items-center justify-center text-xs cursor-pointer transition-colors ${mode === 'duration' ? 'bg-builder-accent/20 text-builder-accent' : 'text-builder-muted hover:text-builder-text'}`}
                        title="Duration"
                        aria-label="Use duration"
                    >
                        <Clock className="w-3.5 h-3.5" />
                    </button>
                </div>

                {mode === 'distance' && (
                    <div className="flex flex-wrap items-center gap-2">
                        <input
                            type="number"
                            min={0}
                            value={interval.distance || ''}
                            onChange={(e) => onChange(interval.id, { distance: parseFloat(e.target.value) || 0, durationSec: undefined })}
                            className={INTERVAL_VALUE_INPUT_CLASS}
                            placeholder="400"
                            aria-label="Interval distance"
                        />
                        <select
                            value={interval.distanceUnit || 'm'}
                            onChange={(e) => onChange(interval.id, { distanceUnit: e.target.value as DistanceUnit })}
                            className={`${INTERVAL_SELECT_CLASS} w-20`}
                            aria-label="Interval distance unit"
                        >
                            <option value="m">m</option>
                            <option value="km">km</option>
                            <option value="mi">mi</option>
                            <option value="yd">yd</option>
                        </select>
                    </div>
                )}

                {mode === 'duration' && (
                    <input
                        type="text"
                        value={editingDuration ? durationDraft : (interval.durationSec ? formatDuration(interval.durationSec) : '')}
                        onFocus={() => {
                            setEditingDuration(true);
                            setDurationDraft(interval.durationSec ? formatDuration(interval.durationSec) : '');
                        }}
                        onChange={(e) => setDurationDraft(e.target.value)}
                        onBlur={(e) => commitDurationDraft(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                                e.preventDefault();
                                commitDurationDraft(durationDraft);
                            } else if (e.key === 'Escape') {
                                setEditingDuration(false);
                                setDurationDraft(interval.durationSec ? formatDuration(interval.durationSec) : '');
                                (e.currentTarget as HTMLInputElement).blur();
                            }
                        }}
                        className={INTERVAL_VALUE_INPUT_CLASS}
                        placeholder="3:00"
                        aria-label="Interval duration"
                    />
                )}

                <div className="flex-1" />

                <button
                    type="button"
                    onClick={() => onRemove(interval.id)}
                    aria-label="Remove interval"
                    className="grid place-items-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 pointer-coarse:min-h-11 pointer-coarse:min-w-11 p-1 rounded-lg hover:bg-red-500/20 transition-opacity cursor-pointer"
                >
                    <X className="w-3.5 h-3.5 text-red-400" />
                </button>
            </div>

            {/* Bottom row: structured target input */}
            <div className="pl-1">
                <TargetInput
                    value={interval.target}
                    sport={sport}
                    onChange={(target) => onChange(interval.id, { target })}
                />
            </div>
        </div>
    );
};

interface RepeatBlockProps {
    block: Extract<IntervalBuilderItem, { kind: 'repeat' }>;
    sport: IntervalSport;
    onRepeatCountChange: (blockId: string, repeatCount: number) => void;
    onSkipLastRecoveryChange: (blockId: string, skipLastRecovery: boolean) => void;
    onIntervalChange: (id: string, patch: Partial<IntervalEntry>) => void;
    onIntervalRemove: (id: string) => void;
    onStepAdd: (blockId: string, type: IntervalType) => void;
    onRemove: (blockId: string) => void;
    dragHandleProps?: DragHandleProps;
}

const RepeatBlock: React.FC<RepeatBlockProps> = ({
    block,
    sport,
    onRepeatCountChange,
    onSkipLastRecoveryChange,
    onIntervalChange,
    onIntervalRemove,
    onStepAdd,
    onRemove,
    dragHandleProps,
}) => {
    const hasRecoverLastStep = block.steps[block.steps.length - 1]?.type === 'Recovery';

    return (
        <div className="rounded-2xl border border-builder-border bg-builder-surface/50 p-3">
            <div className="mb-3 flex flex-wrap items-center gap-2">
                {dragHandleProps ? (
                    <button
                        type="button"
                        className="flex h-10 w-10 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 touch-none items-center justify-center rounded-lg border border-builder-border-subtle bg-builder-bg/70 text-builder-muted transition-colors hover:border-builder-accent/40 hover:text-builder-text cursor-grab active:cursor-grabbing"
                        title="Drag to reorder block"
                        aria-label="Drag to reorder block"
                        {...dragHandleProps.attributes}
                        {...dragHandleProps.listeners}
                    >
                        <GripVertical className="h-4 w-4" />
                    </button>
                ) : null}
                <div className="flex items-center gap-2 text-sm font-builder font-medium text-builder-text">
                    <Repeat2 className="h-4 w-4 text-builder-accent" />
                    <span>Repeat</span>
                </div>
                <div className="flex h-10 items-center overflow-hidden rounded-lg border border-builder-border bg-builder-bg">
                    <input
                        type="number"
                        min={1}
                        max={100}
                        value={block.repeatCount}
                        onChange={(event) => onRepeatCountChange(block.id, Math.max(1, Math.min(100, Number.parseInt(event.target.value, 10) || 1)))}
                        className="h-10 w-20 bg-transparent px-3 text-center text-sm font-builder tabular-nums text-builder-text outline-none"
                        aria-label="Repeat count"
                    />
                    <span className="border-l border-builder-border px-3 text-sm text-builder-muted">times</span>
                </div>
                <div className="flex-1" />
                <button
                    type="button"
                    onClick={() => onRemove(block.id)}
                    className="rounded-lg p-1.5 text-builder-muted transition-colors hover:bg-red-500/20 hover:text-red-400"
                    title="Remove repeat block"
                >
                    <X className="h-4 w-4" />
                </button>
            </div>

            <div className="space-y-1.5 border-l-2 border-builder-accent/50 pl-3">
                {block.steps.map((interval) => (
                    <IntervalRow
                        key={interval.id}
                        interval={interval}
                        sport={sport}
                        onChange={onIntervalChange}
                        onRemove={onIntervalRemove}
                    />
                ))}
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                    type="button"
                    onClick={() => onStepAdd(block.id, 'Work')}
                    className="flex items-center gap-1 rounded-lg border border-dashed border-builder-border px-2.5 py-1.5 text-xs font-builder text-builder-muted transition-colors hover:border-[#22C55E]/50 hover:text-[#22C55E]"
                >
                    <Plus className="h-3.5 w-3.5" /> Work
                </button>
                <button
                    type="button"
                    onClick={() => onStepAdd(block.id, 'Recovery')}
                    className="flex items-center gap-1 rounded-lg border border-dashed border-builder-border px-2.5 py-1.5 text-xs font-builder text-builder-muted transition-colors hover:border-[#3B82F6]/50 hover:text-[#3B82F6]"
                >
                    <Plus className="h-3.5 w-3.5" /> Recovery
                </button>
                {hasRecoverLastStep && (
                    <label className="ml-auto flex cursor-pointer items-center gap-2 text-xs font-builder text-builder-muted">
                        <input
                            type="checkbox"
                            checked={block.skipLastRecovery}
                            onChange={(event) => onSkipLastRecoveryChange(block.id, event.target.checked)}
                            className="h-3.5 w-3.5 accent-builder-accent"
                        />
                        Skip last recovery
                    </label>
                )}
            </div>
        </div>
    );
};

interface SortableIntervalBlockProps {
    item: IntervalBuilderItem;
    sport: IntervalSport;
    onRepeatCountChange: (blockId: string, repeatCount: number) => void;
    onSkipLastRecoveryChange: (blockId: string, skipLastRecovery: boolean) => void;
    onIntervalChange: (id: string, patch: Partial<IntervalEntry>) => void;
    onIntervalRemove: (id: string) => void;
    onStepAdd: (blockId: string, type: IntervalType) => void;
    onRepeatRemove: (blockId: string) => void;
}

const SortableIntervalBlock: React.FC<SortableIntervalBlockProps> = ({
    item,
    sport,
    onRepeatCountChange,
    onSkipLastRecoveryChange,
    onIntervalChange,
    onIntervalRemove,
    onStepAdd,
    onRepeatRemove,
}) => {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
        id: getItemSortableId(item),
    });
    const style = {
        transform: CSS.Transform.toString(transform),
        transition,
    };
    const dragHandleProps = { attributes, listeners };

    return (
        <div
            ref={setNodeRef}
            style={style}
            className={isDragging ? 'relative z-10 opacity-80' : undefined}
        >
            {item.kind === 'repeat' ? (
                <RepeatBlock
                    block={item}
                    sport={sport}
                    onRepeatCountChange={onRepeatCountChange}
                    onSkipLastRecoveryChange={onSkipLastRecoveryChange}
                    onIntervalChange={onIntervalChange}
                    onIntervalRemove={onIntervalRemove}
                    onStepAdd={onStepAdd}
                    onRemove={onRepeatRemove}
                    dragHandleProps={dragHandleProps}
                />
            ) : (
                <IntervalRow
                    interval={item.interval}
                    sport={sport}
                    onChange={onIntervalChange}
                    onRemove={onIntervalRemove}
                    dragHandleProps={dragHandleProps}
                />
            )}
        </div>
    );
};

function getIntervalGraphIntensity(interval: IntervalEntry, sport: IntervalSport): number {
    const target = interval.target.trim();
    const zone = target.match(/^Z([1-5])$/i);
    if (zone) return Number.parseInt(zone[1], 10) / 5;

    const ftp = target.match(/^(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?%\s*FTP$/i);
    if (ftp) {
        const low = Number.parseFloat(ftp[1]);
        const high = ftp[2] ? Number.parseFloat(ftp[2]) : low;
        return Math.min(1, Math.max(0.18, ((low + high) / 2) / 125));
    }

    const effort: Record<string, number> = { easy: 0.28, moderate: 0.52, hard: 0.78, max: 0.95 };
    const effortValue = effort[target.toLowerCase()];
    if (effortValue != null) return effortValue;

    if (sport === 'swim' && /drill|kick|pull|free|choice/i.test(target)) return 0.48;
    if (interval.type === 'Recovery') return 0.22;
    if (interval.type === 'Warmup' || interval.type === 'Cooldown') return 0.36;
    return 0.62;
}

function getIntervalGraphWeight(interval: IntervalEntry): number {
    if (interval.durationSec) return Math.max(20, interval.durationSec);
    if (interval.distance) return Math.max(20, interval.distance);
    return 60;
}

const SportWorkoutGraph: React.FC<{ intervals: IntervalEntry[]; sport: IntervalSport }> = ({ intervals, sport }) => {
    if (sport === 'run' || intervals.length === 0) return null;

    const width = 720;
    const height = 172;
    const padding = 12;
    const graphHeight = height - padding * 2;
    const totalWeight = intervals.reduce((sum, interval) => sum + getIntervalGraphWeight(interval), 0);
    let cursor = padding;
    const segments = intervals.map((interval, index) => {
        const weight = getIntervalGraphWeight(interval);
        const blockWidth = Math.max(8, (weight / totalWeight) * (width - padding * 2));
        const intensity = getIntervalGraphIntensity(interval, sport);
        const blockHeight = Math.max(18, intensity * graphHeight);
        const x = cursor;
        const y = height - padding - blockHeight;
        cursor += blockWidth;

        return {
            key: `${interval.id}:${index}`,
            x,
            y,
            blockWidth,
            blockHeight,
            color: INTERVAL_COLORS[interval.type],
            label: interval.target || interval.type,
        };
    });

    return (
        <div className="rounded-2xl border border-builder-border bg-builder-bg/70 p-3" data-testid={`${sport}-workout-graph`}>
            <div className="relative h-44 w-full">
                <svg
                    viewBox={`0 0 ${width} ${height}`}
                    role="img"
                    aria-label={`${sport} workout profile`}
                    className="absolute inset-0 h-full w-full"
                    preserveAspectRatio="none"
                >
                    <line x1={padding} x2={width - padding} y1={height - padding} y2={height - padding} stroke="rgba(255,255,255,0.16)" />
                    {segments.map((segment) => (
                        <g key={segment.key}>
                            <rect
                                x={segment.x}
                                y={segment.y}
                                width={Math.max(2, segment.blockWidth - 2)}
                                height={segment.blockHeight}
                                rx={4}
                                fill={segment.color}
                                opacity={0.78}
                            />
                        </g>
                    ))}
                </svg>
                {segments.map((segment) => (
                    segment.blockWidth > 54 ? (
                        <span
                            key={`${segment.key}:label`}
                            data-testid={`${sport}-workout-graph-label`}
                            className="pointer-events-none absolute max-w-28 truncate text-[10px] leading-none text-white/80"
                            style={{
                                left: `${((segment.x + 6) / width) * 100}%`,
                                top: `${(Math.max(6, segment.y - 14) / height) * 100}%`,
                            }}
                        >
                            {segment.label}
                        </span>
                    ) : null
                ))}
            </div>
        </div>
    );
};

// ─── Interval Builder (main export) ─────────────────────────────

interface IntervalBuilderProps {
    protocol: string;
    onChange: (protocol: string) => void;
    sport?: IntervalSport;
}

const IntervalBuilder: React.FC<IntervalBuilderProps> = ({ protocol, onChange, sport = 'run' }) => {
    const [items, setItems] = useState<IntervalBuilderItem[]>(() => parseItems(protocol));
    const flattenedIntervals = flattenItems(items);
    const sensors = useSensors(
        useSensor(PointerSensor, {
            activationConstraint: { distance: 6 },
        }),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
    );

    const syncItems = (newItems: IntervalBuilderItem[]) => {
        setItems(newItems);
        onChange(serializeItems(newItems));
    };

    const handleAdd = (type: IntervalType = 'Work') => {
        syncItems([...items, { kind: 'step', interval: createDefaultInterval(sport, type) }]);
    };

    const handleAddRepeat = () => {
        syncItems([
            ...items,
            {
                kind: 'repeat',
                id: iid(),
                repeatCount: sport === 'swim' ? 8 : 4,
                steps: [
                    createDefaultInterval(sport, 'Work'),
                    createDefaultInterval(sport, 'Recovery'),
                ],
                skipLastRecovery: true,
            },
        ]);
    };

    const handlePreset = (preset: typeof INTERVAL_PRESETS[number]) => {
        syncItems([
            ...items,
            {
                kind: 'repeat',
                id: iid(),
                repeatCount: preset.intervals,
                steps: [{
                    id: iid(),
                    type: preset.type,
                    distance: preset.distance,
                    distanceUnit: preset.unit,
                    target: '',
                }],
                skipLastRecovery: false,
            },
        ]);
    };

    const handleSportPreset = (preset: SportPreset) => {
        const presetItems = collapseRepeatedStepPatterns(
            preset.intervals.map((interval) => ({
                kind: 'step' as const,
                interval: { ...interval, id: iid() },
            })),
        );
        syncItems(presetItems);
    };

    const handleChange = (id: string, patch: Partial<IntervalEntry>) => {
        syncItems(items.map((item) => {
            if (item.kind === 'step') {
                return item.interval.id === id
                    ? { ...item, interval: { ...item.interval, ...patch } }
                    : item;
            }

            return {
                ...item,
                steps: item.steps.map((interval) => (
                    interval.id === id ? { ...interval, ...patch } : interval
                )),
            };
        }));
    };

    const handleRemove = (id: string) => {
        const nextItems: IntervalBuilderItem[] = [];
        items.forEach((item) => {
            if (item.kind === 'step') {
                if (item.interval.id !== id) {
                    nextItems.push(item);
                }
                return;
            }

            const nextBlock = {
                ...item,
                steps: item.steps.filter((interval) => interval.id !== id),
            };
            if (nextBlock.steps.length > 0) {
                nextItems.push(nextBlock);
            }
        });
        syncItems(nextItems);
    };

    const handleRepeatCountChange = (blockId: string, repeatCount: number) => {
        syncItems(items.map((item) => (
            item.kind === 'repeat' && item.id === blockId ? { ...item, repeatCount } : item
        )));
    };

    const handleSkipLastRecoveryChange = (blockId: string, skipLastRecovery: boolean) => {
        syncItems(items.map((item) => (
            item.kind === 'repeat' && item.id === blockId ? { ...item, skipLastRecovery } : item
        )));
    };

    const handleRepeatStepAdd = (blockId: string, type: IntervalType) => {
        syncItems(items.map((item) => (
            item.kind === 'repeat' && item.id === blockId
                ? { ...item, steps: [...item.steps, createDefaultInterval(sport, type)] }
                : item
        )));
    };

    const handleRepeatRemove = (blockId: string) => {
        syncItems(items.filter((item) => item.kind !== 'repeat' || item.id !== blockId));
    };

    const handleItemDragEnd = (event: DragEndEvent) => {
        const { active, over } = event;
        if (!over || active.id === over.id) {
            return;
        }

        const fromIndex = items.findIndex((item) => getItemSortableId(item) === active.id);
        const toIndex = items.findIndex((item) => getItemSortableId(item) === over.id);
        if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) {
            return;
        }

        syncItems(arrayMove(items, fromIndex, toIndex));
    };

    return (
        <div className="space-y-3">
            <label className="text-xs font-medium text-builder-muted uppercase tracking-wider font-builder">
                {sport === 'bike' ? 'Bike Blocks' : sport === 'swim' ? 'Swim Sets' : 'Intervals / Laps'}
            </label>

            <SportWorkoutGraph intervals={flattenedIntervals} sport={sport} />

            {/* Quick Presets */}
            <div className="flex flex-wrap gap-1.5">
                {sport === 'run'
                    ? INTERVAL_PRESETS.map((preset) => (
                        <button
                            key={preset.label}
                            type="button"
                            onClick={() => handlePreset(preset)}
                            className="flex items-center gap-1 px-2.5 py-1 rounded-lg border border-builder-border text-xs text-builder-text-secondary font-builder hover:border-builder-accent hover:text-builder-accent transition-all cursor-pointer"
                        >
                            <Zap className="w-3 h-3" />
                            {preset.label}
                        </button>
                    ))
                    : SPORT_PRESETS[sport].map((preset) => (
                        <button
                            key={preset.label}
                            type="button"
                            onClick={() => handleSportPreset(preset)}
                            className="flex items-center gap-1 px-2.5 py-1 rounded-lg border border-builder-border text-xs text-builder-text-secondary font-builder hover:border-builder-accent hover:text-builder-accent transition-all cursor-pointer"
                        >
                            <Zap className="w-3 h-3" />
                            {preset.label}
                        </button>
                    ))}
            </div>

            {/* Interval Rows */}
            {items.length > 0 && (
                <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleItemDragEnd}>
                    <SortableContext
                        items={items.map(getItemSortableId)}
                        strategy={verticalListSortingStrategy}
                    >
                        <div className="space-y-1.5" aria-label="Interval block list">
                            {items.map((item) => (
                                <SortableIntervalBlock
                                    key={getItemSortableId(item)}
                                    item={item}
                                    sport={sport}
                                    onRepeatCountChange={handleRepeatCountChange}
                                    onSkipLastRecoveryChange={handleSkipLastRecoveryChange}
                                    onIntervalChange={handleChange}
                                    onIntervalRemove={handleRemove}
                                    onStepAdd={handleRepeatStepAdd}
                                    onRepeatRemove={handleRepeatRemove}
                                />
                            ))}
                        </div>
                    </SortableContext>
                </DndContext>
            )}

            {/* Add Interval */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                <button
                    type="button"
                    onClick={() => handleAdd('Warmup')}
                    className="flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-builder-border py-2 text-xs font-builder text-builder-muted transition-all hover:border-[#F59E0B]/50 hover:text-[#F59E0B]"
                >
                    <Plus className="w-3.5 h-3.5" /> Warmup
                </button>
                <button
                    type="button"
                    onClick={() => handleAdd('Work')}
                    className="flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-builder-border py-2 text-xs font-builder text-builder-muted transition-all hover:border-[#22C55E]/50 hover:text-[#22C55E]"
                >
                    <Plus className="w-3.5 h-3.5" /> Work
                </button>
                <button
                    type="button"
                    onClick={() => handleAdd('Recovery')}
                    className="flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-builder-border py-2 text-xs font-builder text-builder-muted transition-all hover:border-[#3B82F6]/50 hover:text-[#3B82F6]"
                >
                    <Plus className="w-3.5 h-3.5" /> Recovery
                </button>
                <button
                    type="button"
                    onClick={() => handleAdd('Cooldown')}
                    className="flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-builder-border py-2 text-xs font-builder text-builder-muted transition-all hover:border-[#8B5CF6]/50 hover:text-[#8B5CF6]"
                >
                    <Plus className="w-3.5 h-3.5" /> Cooldown
                </button>
                <button
                    type="button"
                    onClick={handleAddRepeat}
                    className="col-span-2 flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-builder-border py-2 text-xs font-builder text-builder-muted transition-all hover:border-builder-accent/50 hover:text-builder-accent sm:col-span-1"
                >
                    <Repeat2 className="w-3.5 h-3.5" /> Repeat
                </button>
            </div>

            {/* Summary */}
            {flattenedIntervals.length > 0 && (
                <div className="px-3 py-2 rounded-xl bg-builder-surface/40 border border-builder-border-subtle">
                    <p className="text-[10px] text-builder-muted font-builder">
                        {items.length} block{items.length !== 1 ? 's' : ''} · {flattenedIntervals.length} expanded interval{flattenedIntervals.length !== 1 ? 's' : ''} · {flattenedIntervals.filter(i => i.type === 'Work').length} work
                    </p>
                </div>
            )}
        </div>
    );
};

export default IntervalBuilder;
