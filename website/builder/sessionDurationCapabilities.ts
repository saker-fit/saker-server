import type { SessionDurationCapabilities } from "./sessionDuration.ts";

export interface DurationCapabilityActivity {
    date: string;
    modality: string;
    durationMinutes: number | null;
    distanceMeters: number | null;
    performanceExcluded?: boolean;
}

const MAX_RECENT_SAMPLES = 20;

function median(values: number[]): number | null {
    if (values.length === 0) {
        return null;
    }

    const sorted = [...values].sort((left, right) => left - right);
    const midpoint = Math.floor(sorted.length / 2);
    if (sorted.length % 2 === 0) {
        return (sorted[midpoint - 1] + sorted[midpoint]) / 2;
    }

    return sorted[midpoint];
}

function getRecentSpeeds(
    activities: DurationCapabilityActivity[],
    modality: "run" | "bike" | "swim",
    minimumMetersPerSecond: number,
    maximumMetersPerSecond: number,
): number[] {
    return activities
        .filter((activity) => (
            activity.modality === modality
            && activity.performanceExcluded !== true
            && activity.durationMinutes != null
            && activity.durationMinutes > 0
            && activity.distanceMeters != null
            && activity.distanceMeters > 0
        ))
        .sort((left, right) => right.date.localeCompare(left.date))
        .map((activity) => (activity.distanceMeters ?? 0) / ((activity.durationMinutes ?? 0) * 60))
        .filter((speed) => speed >= minimumMetersPerSecond && speed <= maximumMetersPerSecond)
        .slice(0, MAX_RECENT_SAMPLES);
}

export function deriveSessionDurationCapabilities(
    activities: DurationCapabilityActivity[],
): SessionDurationCapabilities {
    const runSpeeds = getRecentSpeeds(activities, "run", 0.8, 8.5);
    const bikeSpeeds = getRecentSpeeds(activities, "bike", 2, 25);
    const swimSpeeds = getRecentSpeeds(activities, "swim", 0.25, 3);

    return {
        runSpeedMetersPerSecond: median(runSpeeds),
        runSampleCount: runSpeeds.length,
        bikeSpeedMetersPerSecond: median(bikeSpeeds),
        bikeSampleCount: bikeSpeeds.length,
        swimSpeedMetersPerSecond: median(swimSpeeds),
        swimSampleCount: swimSpeeds.length,
    };
}
