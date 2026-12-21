import type {
    BuilderExerciseSelection,
    DistanceUnit,
    NutritionTarget,
    Session,
} from './types.ts';
import { HEVY_EXERCISE_META, HEVY_EXERCISE_RESOLUTION_MAP } from './hevyExerciseMap.ts';
import { buildSessionPresentationModel } from './sessionPresentation.ts';
import type { HevyExerciseMeta } from '../lib/hevy/types.ts';
import { parseStrengthProtocol } from '../lib/plans/strengthProtocol.ts';
import { parseProtocolIntervalLine } from '../lib/plans/intervalProtocol.ts';
import { isWorkingVolumeSetType } from '../lib/plans/setTypes.ts';
import { getSessionTypeMetaFromLabel } from '../lib/templates/sessionTypes.ts';

const DISTANCE_UNITS: DistanceUnit[] = ['mi', 'km', 'm', 'yd'];
const DAY_COUNT_PER_WEEK = 7;
const WORKING_SET_ESTIMATE_PER_EXERCISE = 3;
// Four hard days in a row. Three (a push/pull/legs block, or lift, tempo, lift)
// is ordinary programming and used to flag Saker's own starter plans.
const HARD_DAY_STREAK_THRESHOLD = 4;
const STRENGTH_JUMP_WARNING_THRESHOLD = 8;
const LIGHT_WEEK_PHASES = new Set(['Deload', 'Recovery']);
const CARDIO_TIME_JUMP_WARNING_THRESHOLD = 45;
const PLANNED_MINUTES_JUMP_WARNING_THRESHOLD = 75;
const CALORIE_CHANGE_WARNING_THRESHOLD = 300;

const PUSH_MUSCLES = new Set(['chest', 'shoulders', 'triceps']);
const PULL_MUSCLES = new Set(['upper_back', 'lats', 'biceps', 'forearms', 'traps']);
const LOWER_MUSCLES = new Set(['quadriceps', 'hamstrings', 'glutes', 'calves', 'adductors']);
const CORE_MUSCLES = new Set(['abdominals', 'obliques', 'lower_back', 'core']);
const PULL_NAME_PATTERN = /\b(row|pull|pulldown|chin|curl|shrug|rear delt|dead hang)\b/i;
// Fallbacks by name for rows with no catalog match (signed out, or typed by hand).
const CORE_NAME_PATTERN = /\b(plank|dead ?bug|pallof|crunch|sit-?ups?|hollow|bird ?dog|russian twist|leg raise|ab wheel|wood ?chop|v-?ups?|mountain climbers?)\b/i;
const LEGS_NAME_PATTERN = /\b(squat|lunge|deadlift|rdl|leg press|leg curl|leg extension|calf|hip thrust|glute|step-?ups?|good morning|hamstring|nordic|hack squat|adductor|abductor)\b/i;
const PUSH_NAME_PATTERN = /\b(press|bench|push-?ups?|fly|flye|dips?|raise|pushdown|tricep|triceps|skull ?crusher|pec deck|extension)\b/i;

const OFFICIAL_HEVY_TITLE_BY_SOURCE_ID = new Map<string, string>(
    Object.entries(HEVY_EXERCISE_RESOLUTION_MAP)
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0)
        .map(([title, sourceId]) => [sourceId, title]),
);

interface DistributionTotals {
    upper: number;
    lower: number;
    core: number;
    push: number;
    pull: number;
    legs: number;
}

interface DistributionBuckets {
    upper?: boolean;
    lower?: boolean;
    core?: boolean;
    push?: boolean;
    pull?: boolean;
    legs?: boolean;
}

interface WeekNutritionMetricSummary {
    average: number;
    explicitDays: number;
    delta: number | null;
}

export interface WeekNutritionEnergySummary extends WeekNutritionMetricSummary {
    direction: 'deficit' | 'surplus' | 'maintain';
}

export interface WeekNutritionSummary {
    calories?: WeekNutritionMetricSummary;
    protein?: WeekNutritionMetricSummary;
    carbs?: WeekNutritionMetricSummary;
    fat?: WeekNutritionMetricSummary;
    energyTarget?: WeekNutritionEnergySummary;
    explicitDayCount: number;
    configuredTargetDays: number;
    hasPartialData: boolean;
    partialNote: string | null;
    collapsedChip: string | null;
}

export interface WeekSummaryWarning {
    key: string;
    message: string;
    category: 'training' | 'nutrition';
}

export interface WeekSummary {
    weekNum: number;
    startDay: number;
    endDay: number;
    plannedSessions: number;
    plannedMinutes: number;
    strengthSets: number;
    strengthSetsEstimated: boolean;
    cardioTimeMinutes: number;
    cardioDistance: Partial<Record<DistanceUnit, number>>;
    distribution: DistributionTotals;
    deltas: {
        strengthSets: number | null;
        cardioTimeMinutes: number | null;
        cardioDistance: Partial<Record<DistanceUnit, number>> | null;
        plannedMinutes: number | null;
        nutrition: {
            calories: number | null;
            protein: number | null;
            carbs: number | null;
            fat: number | null;
            energyTarget: number | null;
        };
    };
    nutrition?: WeekNutritionSummary;
    warnings: WeekSummaryWarning[];
    warningCount: number;
}

interface BuildWeekSummariesInput {
    sessions: Session[];
    weekCount: number;
    exerciseSelectionsBySession?: Record<string, BuilderExerciseSelection[]>;
    nutritionTargets?: Record<string, NutritionTarget>;
}

interface StrengthContribution {
    totalWorkingSets: number;
    estimated: boolean;
    distribution: DistributionTotals;
}

interface BaseWeekSummary {
    weekNum: number;
    startDay: number;
    endDay: number;
    plannedSessions: number;
    plannedMinutes: number;
    strengthSets: number;
    strengthSetsEstimated: boolean;
    cardioTimeMinutes: number;
    cardioDistance: Partial<Record<DistanceUnit, number>>;
    distribution: DistributionTotals;
    nutrition?: Omit<WeekNutritionSummary, 'collapsedChip'>;
    warnings: WeekSummaryWarning[];
}

interface NutritionAggregate {
    sum: number;
    explicitDays: number;
}

function createEmptyDistribution(): DistributionTotals {
    return {
        upper: 0,
        lower: 0,
        core: 0,
        push: 0,
        pull: 0,
        legs: 0,
    };
}

function addDistribution(
    target: DistributionTotals,
    buckets: DistributionBuckets | null,
    setCount: number,
): void {
    if (!buckets || setCount <= 0) {
        return;
    }

    if (buckets.upper) target.upper += setCount;
    if (buckets.lower) target.lower += setCount;
    if (buckets.core) target.core += setCount;
    if (buckets.push) target.push += setCount;
    if (buckets.pull) target.pull += setCount;
    if (buckets.legs) target.legs += setCount;
}

function roundToWhole(value: number): number {
    return Math.round(value);
}

function roundDistance(value: number): number {
    const rounded = value >= 10 ? Math.round(value * 10) / 10 : Math.round(value * 100) / 100;
    return Number(rounded.toFixed(2));
}

function stripTrailingZeroes(value: string): string {
    return value.replace(/\.0+$|(\.\d*?)0+$/g, '$1');
}

function formatSignedValue(value: number): string {
    if (value > 0) return `+${value}`;
    if (value < 0) return `${value}`;
    return '0';
}

export function formatNumericStat(value: number, estimated = false): string {
    return `${estimated ? '~' : ''}${value}`;
}

function formatDistanceValue(value: number, unit: DistanceUnit): string {
    if (unit === 'm' || unit === 'yd') {
        return `${Math.round(value)} ${unit}`;
    }
    return `${stripTrailingZeroes(roundDistance(value).toFixed(2))} ${unit}`;
}

export function formatDistanceTotals(
    totals: Partial<Record<DistanceUnit, number>>,
): string {
    const parts = DISTANCE_UNITS
        .filter((unit) => (totals[unit] ?? 0) > 0)
        .map((unit) => formatDistanceValue(totals[unit] ?? 0, unit));
    // Time-based sessions have no distance; a dash reads better than "0".
    return parts.length > 0 ? parts.join(' + ') : '—';
}

export function formatDistanceDelta(
    totals: Partial<Record<DistanceUnit, number>> | null,
): string {
    if (!totals) return '—';

    const parts = DISTANCE_UNITS
        .filter((unit) => totals[unit] != null)
        .map((unit) => {
            const value = totals[unit] ?? 0;
            const absValue = Math.abs(value);
            const rendered = formatDistanceValue(absValue, unit);
            return `${value > 0 ? '+' : value < 0 ? '-' : ''}${rendered}`;
        });

    return parts.length > 0 ? parts.join(' + ') : '—';
}

export function formatDelta(value: number | null, suffix = ''): string {
    if (value == null) return '—';
    return `${formatSignedValue(value)}${suffix}`;
}

export function formatEnergyTargetText(
    energyTarget: Pick<WeekNutritionEnergySummary, 'average' | 'direction'>,
): string {
    const base = `${formatSignedValue(energyTarget.average)} kcal/day`;
    if (energyTarget.direction === 'maintain') {
        return `${base} maintain`;
    }
    return `${base} ${energyTarget.direction}`;
}

function buildEnergyTargetChip(average: number): string {
    if (average < 0) return `Cut: ${average} kcal/day`;
    if (average > 0) return `Fuel: +${average} kcal/day`;
    return 'Maintain';
}

function isStrengthSession(session: Session): boolean {
    return buildSessionPresentationModel(session).workoutFormat === 'strength_lift';
}

function isCardioSession(session: Session): boolean {
    return buildSessionPresentationModel(session).workoutFormat === 'cardio';
}

function isRecoverySession(session: Session): boolean {
    return buildSessionPresentationModel(session).sessionIntent === 'recovery_active';
}

function isHybridSession(session: Session): boolean {
    return buildSessionPresentationModel(session).workoutFormat === 'mixed_conditioning';
}

function isHighIntensityCardio(session: Session): boolean {
    if (!isCardioSession(session)) {
        return false;
    }

    if (/\b(tempo|intervals|hard|max)\b/i.test(session.exercise || session.type)) {
        return true;
    }

    return /\b(Z4|Z5|Hard|Max)\b/i.test(session.protocol || '');
}

function isHardSession(session: Session): boolean {
    return isStrengthSession(session) || isHybridSession(session) || isHighIntensityCardio(session);
}

function countNonEmptyProtocolLines(protocol: string): number {
    return protocol
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .length;
}

function parseProtocolDistanceTotals(protocol: string): Partial<Record<DistanceUnit, number>> {
    const totals: Partial<Record<DistanceUnit, number>> = {};

    for (const rawLine of protocol.split('\n')) {
        const line = rawLine.trim();
        if (!line) continue;

        const intervals = parseProtocolIntervalLine(line);
        if (!intervals) continue;

        for (const interval of intervals) {
            if (interval.distance == null || !interval.distanceUnit) continue;
            const unit = interval.distanceUnit as DistanceUnit;
            totals[unit] = roundDistance((totals[unit] ?? 0) + interval.distance);
        }
    }

    return totals;
}

function parseProtocolTimeMinutes(protocol: string): number {
    let totalSeconds = 0;

    for (const rawLine of protocol.split('\n')) {
        const line = rawLine.trim();
        if (!line) continue;

        const intervals = parseProtocolIntervalLine(line);
        if (!intervals) continue;

        for (const interval of intervals) {
            if (interval.durationSec != null) {
                totalSeconds += interval.durationSec;
            }
        }
    }

    return totalSeconds > 0 ? Math.round(totalSeconds / 60) : 0;
}

function getPlannedSessionMinutes(session: Session): number {
    if (session.duration > 0) {
        return session.duration;
    }

    if (session.sessionSnapshot?.display.defaultDurationMinutes && session.sessionSnapshot.display.defaultDurationMinutes > 0) {
        return session.sessionSnapshot.display.defaultDurationMinutes;
    }

    if (session.sessionSnapshot?.contentType === 'protocol_v1') {
        const minutesFromSnapshot = session.sessionSnapshot.content.steps
            .filter((step) => step.durationType === 'time' && typeof step.durationValue === 'number' && step.durationValue > 0)
            .reduce((sum, step) => sum + Math.round((step.durationValue ?? 0) / 60), 0);
        if (minutesFromSnapshot > 0) {
            return minutesFromSnapshot;
        }
    }

    return parseProtocolTimeMinutes(session.protocol || '');
}

function addDistanceTotals(
    target: Partial<Record<DistanceUnit, number>>,
    source: Partial<Record<DistanceUnit, number>>,
): void {
    for (const unit of DISTANCE_UNITS) {
        const value = source[unit] ?? 0;
        if (value <= 0) continue;
        target[unit] = roundDistance((target[unit] ?? 0) + value);
    }
}

function getCardioTimeMinutes(session: Session): number {
    if (!isCardioSession(session)) {
        return 0;
    }

    if (session.duration > 0) {
        return session.duration;
    }

    if (session.sessionSnapshot?.contentType === 'protocol_v1') {
        const minutesFromSnapshot = session.sessionSnapshot.content.steps
            .filter((step) => step.durationType === 'time' && typeof step.durationValue === 'number' && step.durationValue > 0)
            .reduce((sum, step) => sum + Math.round((step.durationValue ?? 0) / 60), 0);
        if (minutesFromSnapshot > 0) {
            return minutesFromSnapshot;
        }
    }

    return parseProtocolTimeMinutes(session.protocol || '');
}

function getCardioDistanceTotals(session: Session): Partial<Record<DistanceUnit, number>> {
    if (!isCardioSession(session)) {
        return {};
    }

    if (session.sessionSnapshot?.contentType === 'protocol_v1') {
        const totals: Partial<Record<DistanceUnit, number>> = {};
        for (const step of session.sessionSnapshot.content.steps) {
            if (step.durationType !== 'distance' || step.durationValue == null || !step.distanceUnit) {
                continue;
            }
            const unit = step.distanceUnit;
            totals[unit] = roundDistance((totals[unit] ?? 0) + step.durationValue);
        }
        if (Object.keys(totals).length > 0) {
            return totals;
        }
    }

    return parseProtocolDistanceTotals(session.protocol || '');
}

function getStrengthSubtypeBuckets(session: Session): DistributionBuckets | null {
    const subtype = getSessionTypeMetaFromLabel(session.sessionTypeLabel || session.type).contentSubtype.toLowerCase();

    if (subtype.includes('push')) return { upper: true, push: true };
    if (subtype.includes('pull')) return { upper: true, pull: true };
    if (subtype.includes('legs')) return { lower: true, legs: true };
    if (subtype.includes('lower')) return { lower: true, legs: true };
    if (subtype.includes('upper')) return { upper: true };
    if (subtype.includes('core')) return { core: true };
    if (subtype.includes('full_body')) return null;

    return null;
}

function formatEquipmentForHevyTitle(equipment: string | null | undefined): string | null {
    if (!equipment) return null;
    const normalized = equipment.trim().toLowerCase();
    const formatted = normalized
        .split(/[\s_-]+/g)
        .filter(Boolean)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ');
    return formatted || null;
}

function resolveHevyMeta(
    rowName: string,
    selection?: BuilderExerciseSelection,
): HevyExerciseMeta | null {
    if (selection?.sourceType === 'official' && selection.sourceId) {
        const hevyTitle = OFFICIAL_HEVY_TITLE_BY_SOURCE_ID.get(selection.sourceId);
        if (hevyTitle && HEVY_EXERCISE_META[hevyTitle]) {
            return HEVY_EXERCISE_META[hevyTitle];
        }
    }

    const candidates = new Set<string>([
        rowName,
        selection?.displayLabel || '',
        selection?.canonical_name || '',
    ]);

    const equipmentCandidate = formatEquipmentForHevyTitle(selection?.equipment);
    const baseName = selection?.canonical_name || selection?.displayLabel || rowName;
    if (equipmentCandidate && baseName) {
        candidates.add(`${baseName} (${equipmentCandidate})`);
    }

    for (const candidate of candidates) {
        const trimmed = candidate.trim();
        if (!trimmed) continue;
        const meta = HEVY_EXERCISE_META[trimmed];
        if (meta) {
            return meta;
        }
    }

    return null;
}

function classifyFromName(rowName: string): DistributionBuckets | null {
    if (CORE_NAME_PATTERN.test(rowName)) return { core: true };
    if (LEGS_NAME_PATTERN.test(rowName)) return { lower: true, legs: true };
    if (PULL_NAME_PATTERN.test(rowName)) return { upper: true, pull: true };
    if (PUSH_NAME_PATTERN.test(rowName)) return { upper: true, push: true };
    return null;
}

function classifyFromHevyMeta(
    meta: HevyExerciseMeta | null,
    rowName: string,
): DistributionBuckets | null {
    if (!meta) {
        return classifyFromName(rowName);
    }

    const primary = meta.primaryMuscleGroup.trim().toLowerCase();
    if (CORE_MUSCLES.has(primary)) {
        return { core: true };
    }
    if (LOWER_MUSCLES.has(primary)) {
        return { lower: true, legs: true };
    }
    if (PULL_NAME_PATTERN.test(rowName) || PULL_MUSCLES.has(primary)) {
        return { upper: true, pull: true };
    }
    if (PUSH_MUSCLES.has(primary)) {
        return { upper: true, push: true };
    }

    return null;
}

function summarizeStrengthSession(
    session: Session,
    selections: BuilderExerciseSelection[] | undefined,
): StrengthContribution {
    const sessionSubtypeBuckets = getStrengthSubtypeBuckets(session);
    const distribution = createEmptyDistribution();
    let totalWorkingSets = 0;
    let estimated = false;

    if (session.sessionSnapshot?.contentType === 'strength_v1') {
        const blocks = session.sessionSnapshot.content.blocks;
        for (const block of blocks) {
            for (const exercise of block.exercises) {
                const workingSetCount = exercise.workingSets.length;
                totalWorkingSets += workingSetCount;

                const selection = selections?.find((entry) => (
                    entry.sourceType === exercise.exerciseRef.sourceType &&
                    entry.sourceId === exercise.exerciseRef.sourceId
                ));
                const rowBuckets = sessionSubtypeBuckets || classifyFromHevyMeta(
                    resolveHevyMeta(exercise.exerciseSnapshot.displayLabel, selection),
                    exercise.exerciseSnapshot.displayLabel,
                );
                addDistribution(distribution, rowBuckets, workingSetCount);
            }
        }

        return {
            totalWorkingSets,
            estimated,
            distribution,
        };
    }

    const parsed = parseStrengthProtocol(session.protocol || '');
    if (parsed.rows.length > 0) {
        for (const row of parsed.rows) {
            const workingSetCount = row.sets.filter((set) => isWorkingVolumeSetType(set.setType)).length;
            totalWorkingSets += workingSetCount;

            const selection = selections?.find((entry) => entry.lineIndex === row.lineIndex);
            const rowBuckets = sessionSubtypeBuckets || classifyFromHevyMeta(
                resolveHevyMeta(row.name, selection),
                row.name,
            );
            addDistribution(distribution, rowBuckets, workingSetCount);
        }

        return {
            totalWorkingSets,
            estimated,
            distribution,
        };
    }

    const protocolLineCount = countNonEmptyProtocolLines(session.protocol || '');
    const selectionCount = selections?.length ?? 0;
    const exerciseCount = Math.max(protocolLineCount, selectionCount, session.exercise.trim() ? 1 : 0);
    if (exerciseCount === 0) {
        return {
            totalWorkingSets: 0,
            estimated,
            distribution,
        };
    }

    estimated = true;
    if (selectionCount > 0 && !sessionSubtypeBuckets) {
        for (const selection of selections ?? []) {
            const estimatedSets = WORKING_SET_ESTIMATE_PER_EXERCISE;
            totalWorkingSets += estimatedSets;
            const buckets = classifyFromHevyMeta(
                resolveHevyMeta(selection.displayLabel || selection.canonical_name, selection),
                selection.displayLabel || selection.canonical_name,
            );
            addDistribution(distribution, buckets, estimatedSets);
        }

        const unmatchedExercises = Math.max(exerciseCount - selectionCount, 0);
        totalWorkingSets += unmatchedExercises * WORKING_SET_ESTIMATE_PER_EXERCISE;
    } else {
        totalWorkingSets = exerciseCount * WORKING_SET_ESTIMATE_PER_EXERCISE;
        addDistribution(distribution, sessionSubtypeBuckets, totalWorkingSets);
    }

    return {
        totalWorkingSets,
        estimated,
        distribution,
    };
}

function getMaxHardDayStreak(daySessions: Session[][]): number {
    let streak = 0;
    let maxStreak = 0;

    for (const sessions of daySessions) {
        const isHardDay = sessions.some(isHardSession);
        if (isHardDay) {
            streak += 1;
            maxStreak = Math.max(maxStreak, streak);
        } else {
            streak = 0;
        }
    }

    return maxStreak;
}

function hasRecoveryDay(daySessions: Session[][]): boolean {
    return daySessions.some((sessions) => sessions.length === 0 || sessions.every(isRecoverySession));
}

function buildNutritionMetricSummary(
    aggregate: NutritionAggregate,
): WeekNutritionMetricSummary | undefined {
    if (aggregate.explicitDays === 0) {
        return undefined;
    }

    return {
        average: roundToWhole(aggregate.sum / aggregate.explicitDays),
        explicitDays: aggregate.explicitDays,
        delta: null,
    };
}

function buildWeekNutritionSummary(
    weekNum: number,
    nutritionTargets: Record<string, NutritionTarget>,
): Omit<WeekNutritionSummary, 'collapsedChip'> | undefined {
    const startDay = (weekNum - 1) * DAY_COUNT_PER_WEEK + 1;

    const calories: NutritionAggregate = { sum: 0, explicitDays: 0 };
    const protein: NutritionAggregate = { sum: 0, explicitDays: 0 };
    const carbs: NutritionAggregate = { sum: 0, explicitDays: 0 };
    const fat: NutritionAggregate = { sum: 0, explicitDays: 0 };
    const energyTarget: NutritionAggregate = { sum: 0, explicitDays: 0 };
    const explicitDays = new Set<number>();
    let configuredTargetDays = 0;

    for (let dayOffset = 0; dayOffset < DAY_COUNT_PER_WEEK; dayOffset += 1) {
        const target = nutritionTargets[String(startDay + dayOffset)];
        if (!target) continue;

        configuredTargetDays += 1;

        if (target.targetType === 'static') {
            if (target.calories > 0) {
                calories.sum += target.calories;
                calories.explicitDays += 1;
                explicitDays.add(dayOffset);
            }
            if (target.protein > 0) {
                protein.sum += target.protein;
                protein.explicitDays += 1;
                explicitDays.add(dayOffset);
            }
            if (target.carbs > 0) {
                carbs.sum += target.carbs;
                carbs.explicitDays += 1;
                explicitDays.add(dayOffset);
            }
            if (target.fat > 0) {
                fat.sum += target.fat;
                fat.explicitDays += 1;
                explicitDays.add(dayOffset);
            }
            continue;
        }

        energyTarget.sum += target.tdeeOffset;
        energyTarget.explicitDays += 1;
        explicitDays.add(dayOffset);
    }

    const summaryCalories = buildNutritionMetricSummary(calories);
    const summaryProtein = buildNutritionMetricSummary(protein);
    const summaryCarbs = buildNutritionMetricSummary(carbs);
    const summaryFat = buildNutritionMetricSummary(fat);
    const summaryEnergyTarget = energyTarget.explicitDays > 0
        ? {
            average: roundToWhole(energyTarget.sum / energyTarget.explicitDays),
            explicitDays: energyTarget.explicitDays,
            delta: null,
            direction: (
                energyTarget.sum / energyTarget.explicitDays < 0
                    ? 'deficit'
                    : energyTarget.sum / energyTarget.explicitDays > 0
                        ? 'surplus'
                        : 'maintain'
            ) as WeekNutritionEnergySummary['direction'],
        }
        : undefined;

    const hasAnyMetric = Boolean(summaryCalories || summaryProtein || summaryCarbs || summaryFat || summaryEnergyTarget);
    if (!hasAnyMetric) {
        return undefined;
    }

    const metricCoverage = [
        summaryCalories?.explicitDays ?? 0,
        summaryProtein?.explicitDays ?? 0,
        summaryCarbs?.explicitDays ?? 0,
        summaryFat?.explicitDays ?? 0,
        summaryEnergyTarget?.explicitDays ?? 0,
    ].filter((count) => count > 0);

    const maxCoverage = metricCoverage.length > 0 ? Math.max(...metricCoverage) : 0;
    const minCoverage = metricCoverage.length > 0 ? Math.min(...metricCoverage) : 0;
    const explicitDayCount = explicitDays.size;
    const hasPartialData = explicitDayCount < DAY_COUNT_PER_WEEK || maxCoverage !== minCoverage;
    let partialNote: string | null = null;
    if (hasPartialData && explicitDayCount > 0 && explicitDayCount < DAY_COUNT_PER_WEEK) {
        partialNote = `Based on ${explicitDayCount} configured target day${explicitDayCount === 1 ? '' : 's'}; incomplete fields were omitted.`;
    } else if (hasPartialData) {
        partialNote = 'Some nutrition values are based on partial target coverage and incomplete fields were omitted.';
    }

    return {
        calories: summaryCalories,
        protein: summaryProtein,
        carbs: summaryCarbs,
        fat: summaryFat,
        energyTarget: summaryEnergyTarget,
        explicitDayCount,
        configuredTargetDays,
        hasPartialData,
        partialNote,
    };
}

function compareDistanceTotals(
    current: Partial<Record<DistanceUnit, number>>,
    previous: Partial<Record<DistanceUnit, number>>,
): Partial<Record<DistanceUnit, number>> | null {
    const delta: Partial<Record<DistanceUnit, number>> = {};
    let comparable = false;

    for (const unit of DISTANCE_UNITS) {
        if (current[unit] == null || previous[unit] == null) {
            continue;
        }
        delta[unit] = roundDistance((current[unit] ?? 0) - (previous[unit] ?? 0));
        comparable = true;
    }

    return comparable ? delta : null;
}

function buildCollapsedNutritionChip(nutrition?: Omit<WeekNutritionSummary, 'collapsedChip'>): string | null {
    if (!nutrition || nutrition.hasPartialData) {
        return null;
    }

    if (nutrition.calories && nutrition.protein && !nutrition.energyTarget) {
        return `Nutrition: ${nutrition.calories.average} kcal | ${nutrition.protein.average}P`;
    }

    if (nutrition.energyTarget && !nutrition.calories && !nutrition.protein && !nutrition.carbs && !nutrition.fat) {
        return buildEnergyTargetChip(nutrition.energyTarget.average);
    }

    return null;
}

function buildBaseWeekSummary(
    weekNum: number,
    sessions: Session[],
    exerciseSelectionsBySession: Record<string, BuilderExerciseSelection[]>,
    nutritionTargets: Record<string, NutritionTarget>,
): BaseWeekSummary {
    const startDay = (weekNum - 1) * DAY_COUNT_PER_WEEK + 1;
    const endDay = startDay + DAY_COUNT_PER_WEEK - 1;
    const daySessions = Array.from({ length: DAY_COUNT_PER_WEEK }, (_, index) =>
        sessions.filter((session) => session.date === String(startDay + index)),
    );

    const distribution = createEmptyDistribution();
    const cardioDistance: Partial<Record<DistanceUnit, number>> = {};
    let plannedMinutes = 0;
    let strengthSets = 0;
    let strengthSetsEstimated = false;
    let cardioTimeMinutes = 0;

    for (const session of sessions) {
        plannedMinutes += getPlannedSessionMinutes(session);

        if (isStrengthSession(session)) {
            const contribution = summarizeStrengthSession(
                session,
                exerciseSelectionsBySession[session.id],
            );
            strengthSets += contribution.totalWorkingSets;
            strengthSetsEstimated = strengthSetsEstimated || contribution.estimated;
            distribution.upper += contribution.distribution.upper;
            distribution.lower += contribution.distribution.lower;
            distribution.core += contribution.distribution.core;
            distribution.push += contribution.distribution.push;
            distribution.pull += contribution.distribution.pull;
            distribution.legs += contribution.distribution.legs;
        }

        if (isCardioSession(session)) {
            cardioTimeMinutes += getCardioTimeMinutes(session);
            addDistanceTotals(cardioDistance, getCardioDistanceTotals(session));
        }
    }

    const warnings: WeekSummaryWarning[] = [];
    const maxHardDayStreak = getMaxHardDayStreak(daySessions);
    if (maxHardDayStreak >= HARD_DAY_STREAK_THRESHOLD) {
        warnings.push({
            key: `hard-days-${weekNum}`,
            message: 'Too many hard days in a row.',
            category: 'training',
        });
    }

    if (!hasRecoveryDay(daySessions)) {
        warnings.push({
            key: `recovery-${weekNum}`,
            message: 'No rest or recovery day in the week.',
            category: 'training',
        });
    }

    return {
        weekNum,
        startDay,
        endDay,
        plannedSessions: sessions.length,
        plannedMinutes,
        strengthSets,
        strengthSetsEstimated,
        cardioTimeMinutes,
        cardioDistance,
        distribution,
        nutrition: buildWeekNutritionSummary(weekNum, nutritionTargets),
        warnings,
    };
}

function cloneWarnings(warnings: WeekSummaryWarning[]): WeekSummaryWarning[] {
    return warnings.map((warning) => ({ ...warning }));
}

export function buildWeekSummaries(input: BuildWeekSummariesInput): WeekSummary[] {
    const sessionsByWeek = Array.from({ length: input.weekCount }, () => [] as Session[]);
    for (const session of input.sessions) {
        if (session.week < 1 || session.week > input.weekCount) continue;
        sessionsByWeek[session.week - 1].push(session);
    }

    const exerciseSelectionsBySession = input.exerciseSelectionsBySession ?? {};
    const nutritionTargets = input.nutritionTargets ?? {};

    const baseSummaries = sessionsByWeek.map((weekSessions, index) => buildBaseWeekSummary(
        index + 1,
        weekSessions,
        exerciseSelectionsBySession,
        nutritionTargets,
    ));

    // Coming back from a deload or recovery week is not a jump: compare with
    // the last full week before it instead.
    const isLightWeek = (index: number) => {
        const weekSessions = sessionsByWeek[index] ?? [];
        return weekSessions.length > 0 && weekSessions.every((session) => LIGHT_WEEK_PHASES.has(session.phase));
    };

    return baseSummaries.map((summary, index) => {
        const previous = baseSummaries[index - 1];
        let referenceIndex = index - 1;
        while (referenceIndex > 0 && isLightWeek(referenceIndex) && !isLightWeek(index)) referenceIndex -= 1;
        const jumpReference = baseSummaries[referenceIndex];
        const next = baseSummaries[index + 1];
        const warnings = cloneWarnings(summary.warnings);

        const strengthDelta = previous ? summary.strengthSets - previous.strengthSets : null;
        const cardioTimeDelta = previous ? summary.cardioTimeMinutes - previous.cardioTimeMinutes : null;
        const cardioDistanceDelta = previous ? compareDistanceTotals(summary.cardioDistance, previous.cardioDistance) : null;
        const plannedMinutesDelta = previous ? summary.plannedMinutes - previous.plannedMinutes : null;

        const strengthJump = jumpReference ? summary.strengthSets - jumpReference.strengthSets : null;
        const cardioTimeJump = jumpReference ? summary.cardioTimeMinutes - jumpReference.cardioTimeMinutes : null;
        const plannedMinutesJump = jumpReference ? summary.plannedMinutes - jumpReference.plannedMinutes : null;

        if (strengthJump != null && strengthJump > STRENGTH_JUMP_WARNING_THRESHOLD) {
            warnings.push({
                key: `strength-jump-${summary.weekNum}`,
                message: 'Large week-over-week jump in strength sets.',
                category: 'training',
            });
        }

        if (cardioTimeJump != null && cardioTimeJump > CARDIO_TIME_JUMP_WARNING_THRESHOLD) {
            warnings.push({
                key: `cardio-jump-${summary.weekNum}`,
                message: 'Large week-over-week jump in cardio time.',
                category: 'training',
            });
        }

        if (plannedMinutesJump != null && plannedMinutesJump > PLANNED_MINUTES_JUMP_WARNING_THRESHOLD) {
            warnings.push({
                key: `planned-minutes-jump-${summary.weekNum}`,
                message: 'Large week-over-week jump in planned minutes.',
                category: 'training',
            });
        }

        let nutrition: WeekNutritionSummary | undefined;
        if (summary.nutrition) {
            const caloriesDelta = summary.nutrition.calories && previous?.nutrition?.calories
                ? summary.nutrition.calories.average - previous.nutrition.calories.average
                : null;
            const proteinDelta = summary.nutrition.protein && previous?.nutrition?.protein
                ? summary.nutrition.protein.average - previous.nutrition.protein.average
                : null;
            const carbsDelta = summary.nutrition.carbs && previous?.nutrition?.carbs
                ? summary.nutrition.carbs.average - previous.nutrition.carbs.average
                : null;
            const fatDelta = summary.nutrition.fat && previous?.nutrition?.fat
                ? summary.nutrition.fat.average - previous.nutrition.fat.average
                : null;
            const energyTargetDelta = summary.nutrition.energyTarget && previous?.nutrition?.energyTarget
                ? summary.nutrition.energyTarget.average - previous.nutrition.energyTarget.average
                : null;

            if (summary.nutrition.calories && !summary.nutrition.protein) {
                warnings.push({
                    key: `protein-missing-${summary.weekNum}`,
                    message: 'Protein target missing while calories are present.',
                    category: 'nutrition',
                });
            }

            if (caloriesDelta != null && Math.abs(caloriesDelta) >= CALORIE_CHANGE_WARNING_THRESHOLD) {
                warnings.push({
                    key: `calorie-change-${summary.weekNum}`,
                    message: 'Calorie target changed sharply week over week.',
                    category: 'nutrition',
                });
            }

            nutrition = {
                ...summary.nutrition,
                calories: summary.nutrition.calories
                    ? { ...summary.nutrition.calories, delta: caloriesDelta }
                    : undefined,
                protein: summary.nutrition.protein
                    ? { ...summary.nutrition.protein, delta: proteinDelta }
                    : undefined,
                carbs: summary.nutrition.carbs
                    ? { ...summary.nutrition.carbs, delta: carbsDelta }
                    : undefined,
                fat: summary.nutrition.fat
                    ? { ...summary.nutrition.fat, delta: fatDelta }
                    : undefined,
                energyTarget: summary.nutrition.energyTarget
                    ? { ...summary.nutrition.energyTarget, delta: energyTargetDelta }
                    : undefined,
                collapsedChip: buildCollapsedNutritionChip(summary.nutrition),
            };
        } else {
            const adjacentWeekHasNutrition = Boolean(previous?.nutrition || next?.nutrition);
            if (adjacentWeekHasNutrition) {
                warnings.push({
                    key: `nutrition-missing-${summary.weekNum}`,
                    message: 'Nutrition targets missing this week.',
                    category: 'nutrition',
                });
            }
        }

        return {
            weekNum: summary.weekNum,
            startDay: summary.startDay,
            endDay: summary.endDay,
            plannedSessions: summary.plannedSessions,
            plannedMinutes: summary.plannedMinutes,
            strengthSets: summary.strengthSets,
            strengthSetsEstimated: summary.strengthSetsEstimated,
            cardioTimeMinutes: summary.cardioTimeMinutes,
            cardioDistance: summary.cardioDistance,
            distribution: summary.distribution,
            deltas: {
                strengthSets: strengthDelta,
                cardioTimeMinutes: cardioTimeDelta,
                cardioDistance: cardioDistanceDelta,
                plannedMinutes: plannedMinutesDelta,
                nutrition: {
                    calories: nutrition?.calories?.delta ?? null,
                    protein: nutrition?.protein?.delta ?? null,
                    carbs: nutrition?.carbs?.delta ?? null,
                    fat: nutrition?.fat?.delta ?? null,
                    energyTarget: nutrition?.energyTarget?.delta ?? null,
                },
            },
            nutrition,
            warnings,
            warningCount: warnings.length,
        };
    });
}
