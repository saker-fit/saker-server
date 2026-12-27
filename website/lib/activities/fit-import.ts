import {
  Decoder,
  Stream,
  type FileIdMesg,
  type RecordMesg,
  type SessionMesg,
} from "@garmin/fitsdk";

import { scanFitFile } from "./fit-scan.ts";

export const FIT_ACTIVITY_MAX_BYTES = 4 * 1024 * 1024;
/** More than a whole day at one sample a second. */
const FIT_ACTIVITY_MAX_RECORDS = 100_000;
/**
 * More than ten hours of beats. The decoder turns each one into up to 21, so
 * beyond this the average comes from the session or the records alone.
 */
const FIT_ACTIVITY_MAX_MERGED_BEATS = 100_000;
const TOO_MANY_SAMPLES = "That FIT file has more samples than Saker can read.";

export type FitActivityModality =
  | "run"
  | "bike"
  | "swim"
  | "strength"
  | "mobility"
  | "recovery"
  | "other";

export type ParsedFitActivity = {
  activityType: string;
  modality: FitActivityModality;
  name: string;
  startTime: string;
  durationSeconds: number | null;
  distanceMeters: number | null;
  caloriesKcal: number | null;
  avgHrBpm: number | null;
  maxHrBpm: number | null;
  summary: Record<string, unknown>;
};

export type FitPerformanceEffort = {
  key: string;
  distanceMeters: number | null;
  durationSeconds: number;
  value: number;
  unit: "m/s" | "W";
};

export type PlannedWorkoutMatchCandidate = {
  id?: number | string | null;
  name?: string | null;
  workout_type?: string | null;
  duration_minutes?: number | null;
  target_distance_m?: number | null;
  builder_session_type_key?: string | null;
  builder_session_type_label?: string | null;
  session_snapshot?: Record<string, unknown> | null;
  is_completed?: boolean | null;
  is_skipped?: boolean | null;
  completed_workout_id?: number | string | null;
  completed_health_activity_id?: number | string | null;
};

export class FitActivityImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FitActivityImportError";
  }
}

function safeNumber(value: unknown, min: number, max: number) {
  const numeric = typeof value === "string" ? Number(value) : value;
  return typeof numeric === "number" &&
    Number.isFinite(numeric) &&
    numeric >= min &&
    numeric <= max
    ? numeric
    : null;
}

function sumNumbers(values: unknown[], max: number) {
  const numbers = values
    .map((value) => safeNumber(value, 0, max))
    .filter((value): value is number => value != null);
  if (numbers.length === 0) return null;
  return numbers.reduce((total, value) => total + value, 0);
}

function maxNumber(values: unknown[], min: number, max: number) {
  const numbers = values
    .map((value) => safeNumber(value, min, max))
    .filter((value): value is number => value != null);
  return numbers.length > 0 ? Math.max(...numbers) : null;
}

function asDate(value: unknown) {
  const date =
    value instanceof Date
      ? value
      : typeof value === "string" || typeof value === "number"
        ? new Date(value)
        : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

function safeText(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function titleCase(value: string) {
  return value
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function normalizeSport(input: { sport?: unknown; subSport?: unknown }) {
  const sport = safeText(input.sport).toLowerCase();
  const subSport = safeText(input.subSport).toLowerCase();
  const haystack = `${sport} ${subSport}`;

  if (/(running|treadmill)/.test(haystack)) {
    return {
      activityType: "run",
      modality: "run" as const,
      name: subSport.includes("virtual") ? "Virtual run" : "Run",
    };
  }

  if (/(cycling|bike|indoorcycling|spin)/.test(haystack)) {
    return {
      activityType: "bike",
      modality: "bike" as const,
      name: subSport.includes("virtual") ? "Virtual ride" : "Ride",
    };
  }

  if (/(swimming|lap swimming|openwater)/.test(haystack)) {
    return {
      activityType: "swim",
      modality: "swim" as const,
      name: "Swim",
    };
  }

  if (/(strength|training|lifting)/.test(haystack)) {
    return {
      activityType: "strength",
      modality: "strength" as const,
      name: "Strength workout",
    };
  }

  if (/(yoga|pilates|flexibility)/.test(haystack)) {
    return {
      activityType: "mobility",
      modality: "mobility" as const,
      name: titleCase(sport || subSport || "Mobility"),
    };
  }

  if (sport === "walking") {
    return {
      activityType: "walk",
      modality: "recovery" as const,
      name: "Walk",
    };
  }

  if (sport === "hiking") {
    return {
      activityType: "hike",
      modality: "recovery" as const,
      name: "Hike",
    };
  }

  return {
    activityType: sport || "other",
    modality: "other" as const,
    name: titleCase(sport || subSport || "Activity"),
  };
}

function sessionDurationSeconds(session: SessionMesg) {
  return (
    safeNumber(session.totalTimerTime, 0, 31 * 24 * 60 * 60) ??
    safeNumber(session.totalElapsedTime, 0, 31 * 24 * 60 * 60)
  );
}

function weightedAverageHeartRate(sessions: SessionMesg[]) {
  let weightedTotal = 0;
  let totalWeight = 0;

  for (const session of sessions) {
    const heartRate = safeNumber(session.avgHeartRate, 30, 240);
    if (heartRate == null) continue;
    const weight = sessionDurationSeconds(session) ?? 1;
    weightedTotal += heartRate * weight;
    totalWeight += weight;
  }

  return totalWeight > 0 ? Math.round(weightedTotal / totalWeight) : null;
}

function recordHeartRates(records: RecordMesg[]) {
  return records
    .map((record) => safeNumber(record.heartRate, 30, 240))
    .filter((value): value is number => value != null);
}

function recordFallbackDuration(records: RecordMesg[]) {
  const timestamps = records
    .map((record) => asDate(record.timestamp)?.getTime() ?? null)
    .filter((value): value is number => value != null)
    .sort((left, right) => left - right);
  if (timestamps.length < 2) return null;
  const duration = Math.round(
    (timestamps[timestamps.length - 1] - timestamps[0]) / 1000,
  );
  return duration > 0 ? duration : null;
}

function recordFallbackDistance(records: RecordMesg[]) {
  const distances = records
    .map((record) => safeNumber(record.distance, 0, 10_000_000))
    .filter((value): value is number => value != null);
  return distances.length > 0 ? Math.max(...distances) : null;
}

type FitEffortPoint = {
  elapsedSeconds: number;
  distanceMeters: number | null;
  speedMps: number | null;
  powerWatts: number | null;
};

function interpolate(
  leftX: number,
  leftY: number,
  rightX: number,
  rightY: number,
  targetX: number,
) {
  if (rightX <= leftX) return rightY;
  const ratio = Math.max(0, Math.min(1, (targetX - leftX) / (rightX - leftX)));
  return leftY + (rightY - leftY) * ratio;
}

function effortPoints(records: RecordMesg[]) {
  const timestamped = records
    .map((record) => ({
      timestamp: asDate(record.timestamp)?.getTime() ?? null,
      distanceMeters: safeNumber(record.distance, 0, 10_000_000),
      speedMps:
        safeNumber(record.enhancedSpeed, 0, 200) ??
        safeNumber(record.speed, 0, 200),
      powerWatts: safeNumber(record.power, 0, 10_000),
    }))
    .filter(
      (
        point,
      ): point is {
        timestamp: number;
        distanceMeters: number | null;
        speedMps: number | null;
        powerWatts: number | null;
      } => point.timestamp != null,
    )
    .sort((left, right) => left.timestamp - right.timestamp);
  if (timestamped.length < 2) return [];

  const start = timestamped[0].timestamp;
  let monotonicDistance = 0;
  return timestamped.map((point) => {
    if (point.distanceMeters != null) {
      monotonicDistance = Math.max(monotonicDistance, point.distanceMeters);
    }
    return {
      elapsedSeconds: (point.timestamp - start) / 1000,
      distanceMeters:
        point.distanceMeters == null ? null : monotonicDistance,
      speedMps: point.speedMps,
      powerWatts: point.powerWatts,
    } satisfies FitEffortPoint;
  });
}

// The three searches below move both ends of their window forward only, so a
// file with very many records can't keep the server busy.
function bestDistanceEffort(
  points: FitEffortPoint[],
  targetDistanceMeters: number,
) {
  let bestDuration = Number.POSITIVE_INFINITY;
  let endIndex = 1;
  for (const start of points) {
    if (start.distanceMeters == null) continue;
    const targetDistance = start.distanceMeters + targetDistanceMeters;

    for (; endIndex < points.length; endIndex += 1) {
      const end = points[endIndex];
      const previous = points[endIndex - 1];
      if (
        end.distanceMeters == null ||
        previous.distanceMeters == null ||
        end.distanceMeters < targetDistance
      ) {
        continue;
      }

      const crossingTime = interpolate(
        previous.distanceMeters,
        previous.elapsedSeconds,
        end.distanceMeters,
        end.elapsedSeconds,
        targetDistance,
      );
      const duration = crossingTime - start.elapsedSeconds;
      if (duration > 0) bestDuration = Math.min(bestDuration, duration);
      break;
    }
    if (endIndex >= points.length) break;
  }
  return Number.isFinite(bestDuration) ? bestDuration : null;
}

function bestTimedSpeedEffort(points: FitEffortPoint[], targetSeconds: number) {
  let bestSpeed = 0;
  let endIndex = 1;
  for (const start of points) {
    if (start.distanceMeters == null) continue;
    const targetTime = start.elapsedSeconds + targetSeconds;

    for (; endIndex < points.length; endIndex += 1) {
      const end = points[endIndex];
      const previous = points[endIndex - 1];
      if (
        end.elapsedSeconds < targetTime ||
        end.distanceMeters == null ||
        previous.distanceMeters == null
      ) {
        continue;
      }

      const endDistance = interpolate(
        previous.elapsedSeconds,
        previous.distanceMeters,
        end.elapsedSeconds,
        end.distanceMeters,
        targetTime,
      );
      bestSpeed = Math.max(
        bestSpeed,
        (endDistance - start.distanceMeters) / targetSeconds,
      );
      break;
    }
    if (endIndex >= points.length) break;
  }
  return bestSpeed > 0 ? bestSpeed : null;
}

function bestTimedPowerEffort(points: FitEffortPoint[], targetSeconds: number) {
  let bestPower = 0;
  let total = 0;
  let count = 0;
  let endIndex = 0;
  for (let startIndex = 0; startIndex < points.length - 1; startIndex += 1) {
    const start = points[startIndex];
    for (; endIndex < points.length; endIndex += 1) {
      const point = points[endIndex];
      if (point.elapsedSeconds > start.elapsedSeconds + targetSeconds) break;
      if (point.powerWatts != null) {
        total += point.powerWatts;
        count += 1;
      }
    }
    if (
      count > 1 &&
      points[Math.min(points.length - 1, startIndex + count - 1)].elapsedSeconds -
        start.elapsedSeconds >=
        targetSeconds * 0.8
    ) {
      bestPower = Math.max(bestPower, total / count);
    }
    if (start.powerWatts != null) {
      total -= start.powerWatts;
      count -= 1;
    }
  }
  return bestPower > 0 ? bestPower : null;
}

export function deriveFitPerformanceEfforts(
  records: RecordMesg[],
): FitPerformanceEffort[] {
  const points = effortPoints(records);
  if (points.length < 2) return [];

  const efforts: FitPerformanceEffort[] = [];
  const distances = [
    ["100m", 100],
    ["400m", 400],
    ["1_mile", 1609.344],
    ["5k", 5000],
    ["10k", 10000],
  ] as const;

  for (const [key, distanceMeters] of distances) {
    const duration = bestDistanceEffort(points, distanceMeters);
    if (duration == null) continue;
    efforts.push({
      key,
      distanceMeters,
      durationSeconds: Math.round(duration * 10) / 10,
      value: Math.round((distanceMeters / duration) * 1000) / 1000,
      unit: "m/s",
    });
  }

  for (const durationSeconds of [10, 30, 60] as const) {
    const speed = bestTimedSpeedEffort(points, durationSeconds);
    if (speed != null) {
      efforts.push({
        key: `${durationSeconds}s_speed`,
        distanceMeters: Math.round(speed * durationSeconds * 10) / 10,
        durationSeconds,
        value: Math.round(speed * 1000) / 1000,
        unit: "m/s",
      });
    }

    const power = bestTimedPowerEffort(points, durationSeconds);
    if (power != null) {
      efforts.push({
        key: `${durationSeconds}s_power`,
        distanceMeters: null,
        durationSeconds,
        value: Math.round(power),
        unit: "W",
      });
    }
  }

  return efforts;
}

function sanitizeOriginalFileName(fileName: string) {
  return fileName
    .replace(/[^\w.\- ()]/g, "_")
    .replace(/\s+/g, " ")
    .slice(0, 180);
}

function deviceSummary(fileId: FileIdMesg | undefined) {
  const manufacturer = safeText(fileId?.manufacturer);
  const productName = safeText(fileId?.productName);
  return {
    manufacturer: manufacturer || null,
    product_name: productName || null,
  };
}

export function parseFitActivityBuffer(
  buffer: Buffer,
  originalFileName: string,
): ParsedFitActivity {
  if (buffer.byteLength === 0) {
    throw new FitActivityImportError("Choose a FIT activity file to upload.");
  }

  if (buffer.byteLength > FIT_ACTIVITY_MAX_BYTES) {
    throw new FitActivityImportError("FIT activity files must be 4 MB or smaller.");
  }

  try {
    const stream = Stream.fromBuffer(buffer);
    const decoder = new Decoder(stream);
    if (!decoder.isFIT()) {
      throw new FitActivityImportError("That file is not a valid FIT file.");
    }
    if (!decoder.checkIntegrity()) {
      throw new FitActivityImportError(
        "That FIT file is incomplete or damaged. Export it again and retry.",
      );
    }

    const scan = scanFitFile(buffer);
    if (!scan.withinLimits) throw new FitActivityImportError(TOO_MANY_SAMPLES);

    const { messages, errors, profileVersion } = decoder.read({
      applyScaleAndOffset: true,
      convertDateTimesToDates: true,
      convertTypesToStrings: true,
      expandComponents: true,
      expandSubFields: true,
      includeUnknownData: false,
      mergeHeartRates: scan.heartRateSamples <= FIT_ACTIVITY_MAX_MERGED_BEATS,
    });
    const sessions = messages.sessionMesgs ?? [];
    const records = messages.recordMesgs ?? [];
    if (sessions.length === 0) {
      throw new FitActivityImportError(
        "This FIT file does not contain a completed activity session.",
      );
    }

    if (records.length > FIT_ACTIVITY_MAX_RECORDS) {
      throw new FitActivityImportError(TOO_MANY_SAMPLES);
    }

    const sessionStartTimes = sessions
      .map((session) => asDate(session.startTime))
      .filter((value): value is Date => value != null);
    const recordStartTime = records
      .map((record) => asDate(record.timestamp))
      .filter((value): value is Date => value != null)
      .sort((left, right) => left.getTime() - right.getTime())[0];
    const fileStartTime = asDate(messages.fileIdMesgs?.[0]?.timeCreated);
    const startTime = [...sessionStartTimes].sort(
      (left, right) => left.getTime() - right.getTime(),
    )[0] ?? recordStartTime ?? fileStartTime;
    if (!startTime) {
      throw new FitActivityImportError(
        "The activity start time is missing from this FIT file.",
      );
    }

    const longestSession = [...sessions].sort(
      (left, right) =>
        (sessionDurationSeconds(right) ?? 0) -
        (sessionDurationSeconds(left) ?? 0),
    )[0];
    const normalizedSessions = sessions.map((session) =>
      normalizeSport({ sport: session.sport, subSport: session.subSport }),
    );
    const modalities = new Set(
      normalizedSessions.map((session) => session.modality),
    );
    const primarySport = normalizeSport({
      sport: longestSession?.sport,
      subSport: longestSession?.subSport,
    });
    const sport =
      modalities.size > 1
        ? {
            activityType: "multisport",
            modality: "other" as const,
            name: "Multisport activity",
          }
        : primarySport;

    const durationSeconds =
      sumNumbers(
        sessions.map((session) => sessionDurationSeconds(session)),
        31 * 24 * 60 * 60,
      ) ?? recordFallbackDuration(records);
    const distanceMeters =
      sumNumbers(
        sessions.map((session) => session.totalDistance),
        10_000_000,
      ) ?? recordFallbackDistance(records);
    const caloriesKcal = sumNumbers(
      sessions.map((session) => session.totalCalories),
      1_000_000,
    );
    const recordHr = recordHeartRates(records);
    const avgHrBpm =
      weightedAverageHeartRate(sessions) ??
      (recordHr.length > 0
        ? Math.round(
            recordHr.reduce((total, value) => total + value, 0) /
              recordHr.length,
          )
        : null);
    const maxHrBpm =
      maxNumber(
        sessions.map((session) => session.maxHeartRate),
        30,
        240,
      ) ?? (recordHr.length > 0 ? Math.max(...recordHr) : null);
    const fileId = messages.fileIdMesgs?.[0];
    const device = deviceSummary(fileId);
    const performanceEfforts = deriveFitPerformanceEfforts(records);

    return {
      activityType: sport.activityType,
      modality: sport.modality,
      name: sport.name,
      startTime: startTime.toISOString(),
      durationSeconds:
        durationSeconds != null ? Math.round(durationSeconds) : null,
      distanceMeters:
        distanceMeters != null
          ? Math.round(distanceMeters * 10) / 10
          : null,
      caloriesKcal:
        caloriesKcal != null ? Math.round(caloriesKcal) : null,
      avgHrBpm,
      maxHrBpm,
      summary: {
        import_source: "fit_upload",
        original_file_name: sanitizeOriginalFileName(originalFileName),
        fit_profile_version: `${profileVersion.major}.${profileVersion.minor}`,
        decoder_warning_count: errors.length,
        session_count: sessions.length,
        record_count: records.length,
        sport: safeText(longestSession?.sport) || null,
        sub_sport: safeText(longestSession?.subSport) || null,
        total_elapsed_time_seconds:
          sumNumbers(
            sessions.map((session) => session.totalElapsedTime),
            31 * 24 * 60 * 60,
          ) ?? null,
        total_timer_time_seconds: durationSeconds,
        distance_m: distanceMeters,
        calories: caloriesKcal,
        avg_hr: avgHrBpm,
        max_hr: maxHrBpm,
        avg_speed_mps:
          safeNumber(longestSession?.avgSpeed, 0, 200) ?? null,
        max_speed_mps:
          safeNumber(longestSession?.maxSpeed, 0, 200) ?? null,
        avg_power_w:
          safeNumber(longestSession?.avgPower, 0, 5_000) ?? null,
        max_power_w:
          safeNumber(longestSession?.maxPower, 0, 10_000) ?? null,
        normalized_power_w:
          safeNumber(longestSession?.normalizedPower, 0, 5_000) ?? null,
        total_ascent_m:
          safeNumber(longestSession?.totalAscent, 0, 100_000) ?? null,
        total_descent_m:
          safeNumber(longestSession?.totalDescent, 0, 100_000) ?? null,
        manufacturer: device.manufacturer,
        product_name: device.product_name,
        performance_efforts: performanceEfforts,
      },
    };
  } catch (error) {
    if (error instanceof FitActivityImportError) throw error;
    throw new FitActivityImportError(
      "Saker could not read that FIT file. Export it again and retry.",
    );
  }
}

function textModality(value: string): FitActivityModality {
  const normalized = value.toLowerCase();
  if (/\b(run|running|treadmill)\b/.test(normalized)) return "run";
  if (/\b(bike|ride|cycling|cycle|spin)\b/.test(normalized)) return "bike";
  if (/\b(swim|swimming)\b/.test(normalized)) return "swim";
  if (/\b(strength|lift|lifting|weights?|barbell|dumbbell)\b/.test(normalized)) {
    return "strength";
  }
  if (/\b(mobility|stretch|yoga|pilates)\b/.test(normalized)) return "mobility";
  if (/\b(recovery|walk|walking|rest|hike|hiking)\b/.test(normalized)) {
    return "recovery";
  }
  return "other";
}

function plannedWorkoutModality(candidate: PlannedWorkoutMatchCandidate) {
  const snapshot =
    candidate.session_snapshot &&
    typeof candidate.session_snapshot === "object"
      ? JSON.stringify(candidate.session_snapshot)
      : "";
  return textModality(
    [
      candidate.name,
      candidate.workout_type,
      candidate.builder_session_type_key,
      candidate.builder_session_type_label,
      snapshot,
    ]
      .filter(Boolean)
      .join(" "),
  );
}

function relativeDifference(left: number, right: number) {
  return Math.abs(left - right) / Math.max(left, right, 1);
}

function similarityScore(
  activity: ParsedFitActivity,
  candidate: PlannedWorkoutMatchCandidate,
) {
  const candidateModality = plannedWorkoutModality(candidate);
  let score = candidateModality === activity.modality ? 6 : 1;

  const plannedDurationSeconds =
    safeNumber(candidate.duration_minutes, 0, 31 * 24 * 60) != null
      ? Number(candidate.duration_minutes) * 60
      : null;
  if (
    plannedDurationSeconds != null &&
    activity.durationSeconds != null &&
    activity.durationSeconds > 0
  ) {
    const difference = relativeDifference(
      plannedDurationSeconds,
      activity.durationSeconds,
    );
    score += difference <= 0.2 ? 3 : difference <= 0.4 ? 2 : difference <= 0.6 ? 1 : 0;
  }

  const targetDistance = safeNumber(candidate.target_distance_m, 0, 10_000_000);
  if (
    targetDistance != null &&
    activity.distanceMeters != null &&
    activity.distanceMeters > 0
  ) {
    const difference = relativeDifference(
      targetDistance,
      activity.distanceMeters,
    );
    score += difference <= 0.15 ? 3 : difference <= 0.35 ? 2 : difference <= 0.6 ? 1 : 0;
  }

  return score;
}

export function selectBestPlannedWorkoutMatch(
  activity: ParsedFitActivity,
  candidates: PlannedWorkoutMatchCandidate[],
) {
  const available = candidates.filter(
    (candidate) =>
      candidate.id != null &&
      candidate.is_completed !== true &&
      candidate.is_skipped !== true &&
      candidate.completed_workout_id == null &&
      candidate.completed_health_activity_id == null,
  );
  const compatible = available.filter((candidate) => {
    const modality = plannedWorkoutModality(candidate);
    return modality === "other" || modality === activity.modality;
  });

  if (compatible.length === 1) return compatible[0];
  if (compatible.length === 0) return null;

  const ranked = compatible
    .map((candidate) => ({
      candidate,
      score: similarityScore(activity, candidate),
    }))
    .sort((left, right) => right.score - left.score);
  const best = ranked[0];
  const runnerUp = ranked[1];

  return best.score >= 6 && best.score > runnerUp.score
    ? best.candidate
    : null;
}
