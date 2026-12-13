import type { Session } from "./types.ts";
import { normalizeSessionSnapshot } from "../lib/templates/snapshots.ts";
import { parseStrengthProtocol } from "../lib/plans/strengthProtocol.ts";
import {
    expandProtocolIntervalEntries,
    parseProtocolIntervalEntries,
    parseProtocolIntervalLine,
    type ParsedProtocolInterval,
} from "../lib/plans/intervalProtocol.ts";
import { normalizeLegacySessionType } from "../lib/templates/sessionTypes.ts";

export interface SessionDurationCapabilities {
    runSpeedMetersPerSecond: number | null;
    runSampleCount: number;
    bikeSpeedMetersPerSecond: number | null;
    bikeSampleCount: number;
    swimSpeedMetersPerSecond: number | null;
    swimSampleCount: number;
}

export type SessionDurationBasis =
    | "interval_times"
    | "athlete_capabilities"
    | "strength_estimate";

export interface SessionDurationCalculation {
    minutes: number | null;
    isComputed: boolean;
    basis: SessionDurationBasis | null;
}

const ESTIMATED_REP_SECONDS = 5;
const MIN_REP_SET_SECONDS = 20;
const EXERCISE_TRANSITION_SECONDS = 45;

function roundMinutes(seconds: number): number {
    if (seconds <= 0) {
        return 0;
    }

    return Math.max(1, Math.round(seconds / 60));
}

function parsePaceToSeconds(raw: string): number | null {
    const match = raw.trim().match(/^(\d+):(\d{2})$/);
    if (!match) {
        return null;
    }

    return (Number.parseInt(match[1], 10) * 60) + Number.parseInt(match[2], 10);
}

function getDistanceInPaceUnits(
    distanceValue: number,
    distanceUnit: "mi" | "km" | "m" | "yd",
    paceUnit: "/mi" | "/km",
): number {
    if (paceUnit === "/mi") {
        switch (distanceUnit) {
            case "mi":
                return distanceValue;
            case "km":
                return distanceValue / 1.609344;
            case "m":
                return distanceValue / 1609.344;
            case "yd":
                return distanceValue / 1760;
        }
    }

    switch (distanceUnit) {
        case "mi":
            return distanceValue * 1.609344;
        case "km":
            return distanceValue;
        case "m":
            return distanceValue / 1000;
        case "yd":
            return distanceValue / 1093.6132983377078;
    }
}

function parseDistanceWithPaceSeconds(value: string, target: string): number | null {
    const distanceMatch = value.trim().match(/^(\d+(?:\.\d+)?)\s*(mi|km|m|yd)$/i);
    if (!distanceMatch) {
        return null;
    }

    const distanceValue = Number.parseFloat(distanceMatch[1]);
    const distanceUnit = distanceMatch[2].toLowerCase() as "mi" | "km" | "m" | "yd";

    const singlePaceMatch = target.trim().match(/^(\d+:\d{2})(\/mi|\/km)$/i);
    if (singlePaceMatch) {
        const paceSeconds = parsePaceToSeconds(singlePaceMatch[1]);
        if (paceSeconds == null) {
            return null;
        }
        return Math.round(getDistanceInPaceUnits(distanceValue, distanceUnit, singlePaceMatch[2].toLowerCase() as "/mi" | "/km") * paceSeconds);
    }

    const rangePaceMatch = target.trim().match(/^(\d+:\d{2})\s*-\s*(\d+:\d{2})(\/mi|\/km)$/i);
    if (!rangePaceMatch) {
        return null;
    }

    const minPaceSeconds = parsePaceToSeconds(rangePaceMatch[1]);
    const maxPaceSeconds = parsePaceToSeconds(rangePaceMatch[2]);
    if (minPaceSeconds == null || maxPaceSeconds == null) {
        return null;
    }

    const midpointPaceSeconds = (minPaceSeconds + maxPaceSeconds) / 2;
    return Math.round(getDistanceInPaceUnits(distanceValue, distanceUnit, rangePaceMatch[3].toLowerCase() as "/mi" | "/km") * midpointPaceSeconds);
}

function getDistanceMeters(
    distanceValue: number,
    distanceUnit: "mi" | "km" | "m" | "yd",
): number {
    switch (distanceUnit) {
        case "mi":
            return distanceValue * 1609.344;
        case "km":
            return distanceValue * 1000;
        case "m":
            return distanceValue;
        case "yd":
            return distanceValue * 0.9144;
    }
}

function parseDistanceWithSwimPaceSeconds(value: string, target: string): number | null {
    const distanceMatch = value.trim().match(/^(\d+(?:\.\d+)?)\s*(mi|km|m|yd)$/i);
    if (!distanceMatch) {
        return null;
    }

    const paceMatch = target.trim().match(/^(\d+:\d{2})(?:\s*-\s*(\d+:\d{2}))?\/100(m|yd)$/i);
    if (!paceMatch) {
        return null;
    }

    const lowPaceSeconds = parsePaceToSeconds(paceMatch[1]);
    const highPaceSeconds = parsePaceToSeconds(paceMatch[2] ?? paceMatch[1]);
    if (lowPaceSeconds == null || highPaceSeconds == null) {
        return null;
    }

    const distanceMeters = getDistanceMeters(
        Number.parseFloat(distanceMatch[1]),
        distanceMatch[2].toLowerCase() as "mi" | "km" | "m" | "yd",
    );
    const paceUnitMeters = paceMatch[3].toLowerCase() === "yd" ? 91.44 : 100;
    return Math.round((distanceMeters / paceUnitMeters) * ((lowPaceSeconds + highPaceSeconds) / 2));
}

type DurationSport = "run" | "bike" | "swim";

function getDurationSport(type: string): DurationSport {
    const genericType = normalizeLegacySessionType(type).genericType;
    if (genericType === "bike" || genericType === "swim") {
        return genericType;
    }

    return "run";
}

function getCapabilitySpeed(
    sport: DurationSport,
    capabilities?: SessionDurationCapabilities | null,
): number | null {
    if (!capabilities) {
        return null;
    }

    if (sport === "bike") {
        return capabilities.bikeSpeedMetersPerSecond;
    }
    if (sport === "swim") {
        return capabilities.swimSpeedMetersPerSecond;
    }
    return capabilities.runSpeedMetersPerSecond;
}

function getTargetSpeedMultiplier(target: string): number | null {
    const normalized = target.trim().toLowerCase();
    const zoneMatch = normalized.match(/^z([1-5])$/);
    if (zoneMatch) {
        return ({
            1: 0.85,
            2: 1,
            3: 1.1,
            4: 1.2,
            5: 1.3,
        } as const)[Number.parseInt(zoneMatch[1], 10) as 1 | 2 | 3 | 4 | 5];
    }

    switch (normalized) {
        case "easy":
            return 0.9;
        case "moderate":
            return 1;
        case "hard":
            return 1.2;
        case "max":
            return 1.3;
        default:
            return null;
    }
}

function estimateDistanceIntervalSeconds(input: {
    interval: ParsedProtocolInterval;
    sport: DurationSport;
    capabilities?: SessionDurationCapabilities | null;
}): { seconds: number; usedAthleteCapabilities: boolean } | null {
    const { interval, sport } = input;
    if (interval.distance == null || !interval.distanceUnit) {
        return null;
    }

    const serializedDistance = `${interval.distance}${interval.distanceUnit}`;
    const explicitPaceSeconds = sport === "swim"
        ? parseDistanceWithSwimPaceSeconds(serializedDistance, interval.target)
        : parseDistanceWithPaceSeconds(serializedDistance, interval.target);
    if (explicitPaceSeconds != null) {
        return { seconds: explicitPaceSeconds, usedAthleteCapabilities: false };
    }

    const capabilitySpeed = getCapabilitySpeed(sport, input.capabilities);
    const targetMultiplier = getTargetSpeedMultiplier(interval.target);
    if (capabilitySpeed == null || capabilitySpeed <= 0 || targetMultiplier == null) {
        return null;
    }

    return {
        seconds: Math.round(
            getDistanceMeters(interval.distance, interval.distanceUnit)
            / (capabilitySpeed * targetMultiplier),
        ),
        usedAthleteCapabilities: true,
    };
}

function getStrengthRowDurationSeconds(rows: Array<{
    restSeconds: number;
    sets: Array<{ prescriptionType?: "reps" | "time"; targetDurationSeconds?: number | null; reps?: number | null; targetReps?: number | null; repsText?: string }>;
}>): number {
    return rows.reduce((totalSeconds, row) => {
        const setEffortSeconds = row.sets.reduce((setTotal, set) => {
            if (set.prescriptionType === "time" || set.targetDurationSeconds != null) {
                return setTotal + Math.max(0, set.targetDurationSeconds ?? 0);
            }

            const reps = set.reps ?? set.targetReps ?? (Number.parseInt(set.repsText ?? "", 10) || 0);
            return setTotal + Math.max(MIN_REP_SET_SECONDS, reps * ESTIMATED_REP_SECONDS);
        }, 0);

        const restSeconds = Math.max(0, row.restSeconds) * Math.max(0, row.sets.length - 1);
        return totalSeconds + setEffortSeconds + restSeconds + EXERCISE_TRANSITION_SECONDS;
    }, 0);
}

function calculateStrengthDurationFromProtocol(protocol: string): number | null {
    const parsed = parseStrengthProtocol(protocol || "");
    if (parsed.issues.length > 0 || parsed.rows.length === 0) {
        return null;
    }

    return roundMinutes(getStrengthRowDurationSeconds(parsed.rows));
}

function calculateStrengthDurationFromSnapshot(session: Session): number | null {
    if (!session.sessionSnapshot) {
        return null;
    }

    const snapshot = normalizeSessionSnapshot(session.sessionSnapshot);
    if (snapshot.contentType !== "strength_v1") {
        return null;
    }

    const rows = snapshot.content.blocks.flatMap((block) => (
        block.exercises.map((exercise) => ({
            restSeconds: exercise.restSeconds,
            sets: [...exercise.warmupSets, ...exercise.workingSets],
        }))
    ));

    if (rows.length === 0) {
        return null;
    }

    return roundMinutes(getStrengthRowDurationSeconds(rows));
}

function calculateIntervalDurationFromLines(
    lines: string[],
    sport: DurationSport,
    capabilities?: SessionDurationCapabilities | null,
): { minutes: number; usedAthleteCapabilities: boolean } | null {
    const entries = parseProtocolIntervalEntries(lines.join("\n"));
    const intervals = expandProtocolIntervalEntries(entries);
    if (intervals.length === 0) {
        return null;
    }

    let totalSeconds = 0;
    let usedAthleteCapabilities = false;

    for (const interval of intervals) {
        if (interval.distance != null && interval.distanceUnit) {
            const distanceEstimate = estimateDistanceIntervalSeconds({
                interval,
                sport,
                capabilities,
            });
            if (distanceEstimate == null) {
                return null;
            }

            totalSeconds += distanceEstimate.seconds;
            usedAthleteCapabilities ||= distanceEstimate.usedAthleteCapabilities;
            continue;
        }

        if (interval.durationSec != null) {
            totalSeconds += interval.durationSec;
            continue;
        }

        return null;
    }

    if (totalSeconds <= 0) {
        return null;
    }

    return {
        minutes: roundMinutes(totalSeconds),
        usedAthleteCapabilities,
    };
}

function looksLikeStructuredIntervalProtocol(protocol: string): boolean {
    return protocol
        .split("\n")
        .some((line) => parseProtocolIntervalLine(line) != null);
}

function calculateProtocolDurationFromSnapshot(
    session: Session,
    sport: DurationSport,
    capabilities?: SessionDurationCapabilities | null,
): { minutes: number; usedAthleteCapabilities: boolean } | null {
    if (!session.sessionSnapshot) {
        return null;
    }

    const snapshot = normalizeSessionSnapshot(session.sessionSnapshot);
    if (snapshot.contentType !== "protocol_v1") {
        return null;
    }

    return calculateIntervalDurationFromLines(
        snapshot.content.steps.map((step) => step.description),
        sport,
        capabilities,
    );
}

function calculateProtocolDurationFromSession(
    session: Session,
    sport: DurationSport,
    capabilities?: SessionDurationCapabilities | null,
): { minutes: number; usedAthleteCapabilities: boolean } | null {
    return calculateIntervalDurationFromLines(
        (session.protocol || "").split("\n"),
        sport,
        capabilities,
    );
}

export function calculateAutoSessionDuration(
    session: Pick<Session, "type" | "protocol" | "sessionSnapshot" | "duration" | "durationMode">,
    capabilities?: SessionDurationCapabilities | null,
): SessionDurationCalculation {
    const asSession = session as Session;
    const sport = getDurationSport(asSession.type);
    const sessionProtocolDuration = calculateProtocolDurationFromSession(asSession, sport, capabilities);
    if (sessionProtocolDuration != null && looksLikeStructuredIntervalProtocol(asSession.protocol || "")) {
        return {
            minutes: sessionProtocolDuration.minutes,
            isComputed: true,
            basis: sessionProtocolDuration.usedAthleteCapabilities ? "athlete_capabilities" : "interval_times",
        };
    }
    if (sessionProtocolDuration == null && looksLikeStructuredIntervalProtocol(asSession.protocol || "")) {
        return { minutes: null, isComputed: false, basis: null };
    }

    const strengthProtocolMinutes = calculateStrengthDurationFromProtocol(asSession.protocol || "");
    if (strengthProtocolMinutes != null) {
        return { minutes: strengthProtocolMinutes, isComputed: true, basis: "strength_estimate" };
    }

    const snapshotProtocolDuration = calculateProtocolDurationFromSnapshot(asSession, sport, capabilities);
    if (snapshotProtocolDuration != null) {
        return {
            minutes: snapshotProtocolDuration.minutes,
            isComputed: true,
            basis: snapshotProtocolDuration.usedAthleteCapabilities ? "athlete_capabilities" : "interval_times",
        };
    }

    const strengthSnapshotMinutes = calculateStrengthDurationFromSnapshot(asSession);
    if (strengthSnapshotMinutes != null) {
        return { minutes: strengthSnapshotMinutes, isComputed: true, basis: "strength_estimate" };
    }

    return { minutes: null, isComputed: false, basis: null };
}

export function syncSessionDuration(
    session: Session,
    capabilities?: SessionDurationCapabilities | null,
): Session {
    if ((session.durationMode ?? "manual") !== "auto") {
        return session;
    }

    const calculated = calculateAutoSessionDuration(session, capabilities);
    return {
        ...session,
        duration: calculated.minutes ?? 0,
    };
}
