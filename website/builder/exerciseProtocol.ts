import {
    formatDurationSeconds,
    normalizeDurationInputToProtocolText,
    parseDurationInputToSeconds,
    parseStrengthProtocol,
} from '../lib/plans/strengthProtocol.ts';
import {
    formatWeightTextForDisplay,
    serializeWeightInput,
    type WeightUnit,
} from '../lib/plans/weightUnits.ts';
import {
    DEFAULT_EXERCISE_SET_TYPE,
    coerceExerciseSetType,
    formatExerciseSetTypeMarker,
} from '../lib/plans/setTypes.ts';
import { isDurationOnlyExercise } from './exerciseMetrics.ts';
import type { ExerciseEffortMode, ExerciseEntry, ExerciseSet } from './types.ts';

export type ExercisePrescriptionType = 'reps' | 'time';

export function buildDefaultExerciseSet(
    prescriptionType: ExercisePrescriptionType = 'reps',
): ExerciseSet {
    return {
        reps: prescriptionType === 'reps' ? '10' : '',
        weight: '',
        effort: '',
        time: '',
        setType: DEFAULT_EXERCISE_SET_TYPE,
    };
}

export function getExerciseSetEffortValue(
    set: Pick<ExerciseSet, 'effort' | 'rpe'>,
): string {
    return (set.effort ?? set.rpe ?? '').trim();
}

export function resolveExerciseEntryEffortMode(
    entry: Pick<ExerciseEntry, 'prescriptionType' | 'sets' | 'effortMode'>,
): ExerciseEffortMode {
    if (entry.prescriptionType === 'time') {
        return 'off';
    }

    if (entry.effortMode === 'off' || entry.effortMode === 'rpe' || entry.effortMode === 'rir') {
        return entry.effortMode;
    }

    return entry.sets.some((set) => getExerciseSetEffortValue(set))
        ? 'rpe'
        : 'off';
}

export function resolveSessionExerciseEffortMode(
    entries: Array<Pick<ExerciseEntry, 'prescriptionType' | 'sets' | 'effortMode'>>,
): ExerciseEffortMode {
    for (const entry of entries) {
        const mode = resolveExerciseEntryEffortMode(entry);
        if (mode !== 'off') {
            return mode;
        }
    }

    return 'off';
}

export function resolveExerciseEntryPrescriptionType(input: {
    entry: Pick<ExerciseEntry, 'prescriptionType' | 'sets' | 'exerciseIdentity'>;
    selection?: {
        sourceType?: string | null;
        sourceId?: string | null;
        loggedMetrics?: readonly string[] | null;
    } | null;
}): ExercisePrescriptionType {
    if (input.entry.prescriptionType === 'time' || input.entry.prescriptionType === 'reps') {
        return input.entry.prescriptionType;
    }

    if (input.entry.sets.some((set) => (set.time ?? '').trim().length > 0)) {
        return 'time';
    }

    if (isDurationOnlyExercise(input.entry.exerciseIdentity ?? input.selection ?? null)) {
        return 'time';
    }

    return 'reps';
}

export function parseExerciseProtocol(
    protocol: string,
    weightUnit: WeightUnit = 'lbs',
): ExerciseEntry[] {
    return parseStrengthProtocol(protocol).rows.map((row) => {
        const prescriptionType: ExercisePrescriptionType = row.sets.some((set) => set.prescriptionType === 'time')
            ? 'time'
            : 'reps';

        return {
            name: row.name,
            prescriptionType,
            effortMode: prescriptionType === 'time'
                ? 'off'
                : row.sets.some((set) => set.effortType === 'rir')
                    ? 'rir'
                    : row.sets.some((set) => set.effortType === 'rpe')
                        ? 'rpe'
                        : 'off',
            sets: row.sets.map((set) => ({
                reps: set.prescriptionType === 'time' ? '' : set.repsText,
                weight: set.prescriptionType === 'time'
                    ? ''
                    : formatWeightTextForDisplay(set.weightText, weightUnit, 'lbs'),
                effort: set.prescriptionType === 'time' ? '' : set.effortText,
                time: set.prescriptionType === 'time'
                    ? (set.targetDurationSeconds === 0 ? '' : set.timeText)
                    : '',
                setType: coerceExerciseSetType({ setType: set.setType }),
            })),
            restSeconds: row.restSeconds,
            notes: row.notes,
        };
    });
}

export function serializeExerciseProtocol(
    entries: ExerciseEntry[],
    weightUnit: WeightUnit = 'lbs',
): string {
    return entries.map((entry) => {
        const prescriptionType = resolveExerciseEntryPrescriptionType({ entry });
        const effortMode = prescriptionType === 'time' ? 'off' : resolveExerciseEntryEffortMode(entry);
        const setsStr = entry.sets.map((set) => {
            if (prescriptionType === 'time') {
                const normalizedTime = normalizeDurationInputToProtocolText(set.time ?? '') ?? '0:00';
                let part = normalizedTime;
                part += formatExerciseSetTypeMarker(set.setType);
                return part;
            }

            let part = set.reps || '10';
            const serializedWeight = serializeWeightInput(set.weight, weightUnit);
            if (serializedWeight) part += ` @ ${serializedWeight}`;
            const effortValue = getExerciseSetEffortValue(set).replace(/^(?:RPE|RIR)\s*/i, '');
            if (effortMode !== 'off' && effortValue) {
                part += ` ${effortMode.toUpperCase()} ${effortValue}`;
            }
            part += formatExerciseSetTypeMarker(set.setType);
            return part;
        }).join(', ');

        let line = `${entry.name}: ${setsStr}`;
        line += ` [Rest: ${entry.restSeconds}s]`;
        if (entry.notes) line += ' \u2014 ' + entry.notes;
        return line;
    }).join('\n');
}

export function formatDurationInputForDisplay(raw: string): string {
    const seconds = parseDurationInputToSeconds(raw);
    if (seconds == null || seconds <= 0) {
        return '';
    }

    return formatDurationSeconds(seconds);
}

export function formatSecondsForExerciseInput(seconds: number | null | undefined): string {
    if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) {
        return '';
    }

    return formatDurationSeconds(seconds);
}
