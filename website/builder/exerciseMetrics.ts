import { HEVY_EXERCISE_META, HEVY_EXERCISE_RESOLUTION_MAP } from './hevyExerciseMap.ts';

const DURATION_ONLY_OFFICIAL_SOURCE_IDS = new Set<string>(
    Object.entries(HEVY_EXERCISE_RESOLUTION_MAP)
        .filter(([title]) => HEVY_EXERCISE_META[title]?.type === 'duration')
        .map(([, sourceId]) => sourceId)
        .filter((sourceId): sourceId is string => typeof sourceId === 'string' && sourceId.length > 0),
);

export function isDurationOnlyLoggedMetrics(loggedMetrics?: readonly string[] | null): boolean {
    const normalized = (loggedMetrics ?? [])
        .map((metric) => metric.trim().toLowerCase())
        .filter(Boolean);

    return normalized.length === 1 && normalized[0] === 'time';
}

export function isDurationOnlyExercise(input?: {
    sourceType?: string | null;
    sourceId?: string | null;
    loggedMetrics?: readonly string[] | null;
} | null): boolean {
    if (!input) {
        return false;
    }

    if (isDurationOnlyLoggedMetrics(input.loggedMetrics)) {
        return true;
    }

    return input.sourceType === 'official'
        && typeof input.sourceId === 'string'
        && DURATION_ONLY_OFFICIAL_SOURCE_IDS.has(input.sourceId);
}
