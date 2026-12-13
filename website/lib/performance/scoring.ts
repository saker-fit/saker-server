import { isWarmupSetType } from "@/lib/activities/completedActivities";
import {
  EVIDENCE_PRIORITY,
  activityEvidence,
  withoutDuplicateActivities,
} from "@/lib/activities/activity-model";
import { conservativeEstimatedOneRepMaxKg } from "@/lib/strength/model";
import type {
  ActivityHistoryItem,
  ActivityHistoryPlanStats,
} from "@/lib/activities/activity-history-data";
import {
  addDaysToDateString,
  diffDateStringsInDays,
} from "@/lib/plans/planDates";
import {
  formatWeightKgForUnit,
  type WeightUnit,
} from "@/lib/plans/weightUnits";
import type {
  AthleteAttribute,
  AthleteRecord,
  AttributeConfidence,
  ConcurrentTrainingFlag,
  EvidenceClass,
  HybridPerformance,
  PersonalTrialPreview,
  PerformanceOverview,
  RaceEstimate,
  RunningBestEffort,
  RunningPerformance,
  SakerAttributeKey,
  StrengthPattern,
  StrengthPatternScore,
  StrengthPerformance,
  TrendPoint,
} from "@/lib/performance/types";

const metersPerMile = 1609.344;
const scoringVersion = "saker-attributes-v1-provisional";

export type PerformanceScoringInput = {
  activities: ActivityHistoryItem[];
  today: string;
  nowIso: string;
  distanceUnit: "mi" | "km";
  weightUnit: WeightUnit;
  bodyweightKg: number | null;
  selectedGoal?: string | null;
  activeBlockName: string | null;
  activeBlockStartedAt: string | null;
  planStats: ActivityHistoryPlanStats;
  previousPlanStats?: ActivityHistoryPlanStats;
  plannedRecoveryCount?: number;
  completedRecoveryCount?: number;
  previousPlannedRecoveryCount?: number;
  previousCompletedRecoveryCount?: number;
  trialPlanAdherence?: {
    currentPercent: number | null;
    baselinePercent: number | null;
    baselinePlannedCount: number;
  };
  excludedActivityIds?: string[];
};

export type PerformanceScoringResult = {
  scoringVersion: string;
  activities: ActivityHistoryItem[];
  attributes: AthleteAttribute[];
  overview: PerformanceOverview;
  running: RunningPerformance;
  strength: StrengthPerformance;
  hybrid: HybridPerformance;
  records: AthleteRecord[];
  trial: PersonalTrialPreview;
};

type AttributeDraft = Omit<AthleteAttribute, "delta90d" | "updatedAt">;

type StrengthObservation = {
  activity: ActivityHistoryItem;
  activityId: string;
  achievedAt: string;
  exerciseName: string;
  pattern: StrengthPattern;
  e1rmKg: number;
  volumeKg: number;
  evidence: EvidenceClass;
};

type RunObservation = {
  activity: ActivityHistoryItem;
  activityId: string;
  date: string;
  achievedAt: string;
  distanceMeters: number;
  durationSeconds: number;
  speedMetersPerSecond: number;
  avgHrBpm: number | null;
  maxSpeedMetersPerSecond: number | null;
  evidence: EvidenceClass;
};

type DerivedEffortObservation = {
  activity: ActivityHistoryItem;
  key: string;
  distanceMeters: number | null;
  durationSeconds: number;
  value: number;
  unit: string;
  achievedAt: string;
  evidence: EvidenceClass;
};


// Estimated 1RM benchmarks per movement pattern, mapped to 0–100. Ratios are
// to bodyweight; kg values apply when no bodyweight is logged. A 2× bodyweight
// bench is far rarer than a 2× deadlift, so one scale for every lift would
// under-rate pressing and pulling.
const STRENGTH_BENCHMARKS: Record<string, { ratio: [number, number]; kg: [number, number] }> = {
  Squat: { ratio: [0.5, 2.5], kg: [30, 220] },
  Hinge: { ratio: [0.6, 3.0], kg: [40, 260] },
  Push: { ratio: [0.35, 1.75], kg: [20, 160] },
  Pull: { ratio: [0.3, 1.5], kg: [20, 140] },
};

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

export function interpolateBenchmark(
  value: number,
  floorValue: number,
  excellentValue: number,
) {
  if (!Number.isFinite(value) || excellentValue <= floorValue) return 0;
  return Math.round(
    clamp((value - floorValue) / (excellentValue - floorValue), 0, 1) * 100,
  );
}

export { conservativeEstimatedOneRepMaxKg };

function finiteNumber(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function positiveNumber(value: unknown) {
  const parsed = finiteNumber(value);
  return parsed != null && parsed > 0 ? parsed : null;
}

function objectValue(
  value: unknown,
  key: string,
): unknown {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)[key]
    : null;
}

function summaryNumber(activity: ActivityHistoryItem, keys: string[]) {
  const summaries = [
    activity.details.executionData,
    activity.details.summary,
  ];
  for (const summary of summaries) {
    for (const key of keys) {
      const value = positiveNumber(objectValue(summary, key));
      if (value != null) return value;
    }
  }
  return null;
}

function derivedEffortObservations(activities: ActivityHistoryItem[]) {
  const observations: DerivedEffortObservation[] = [];
  for (const activity of activities) {
    const rawEfforts = objectValue(
      activity.details.summary,
      "performance_efforts",
    );
    if (!Array.isArray(rawEfforts)) continue;
    for (const rawEffort of rawEfforts) {
      if (!rawEffort || typeof rawEffort !== "object") continue;
      const effort = rawEffort as Record<string, unknown>;
      const key =
        typeof effort.key === "string" ? effort.key.trim().slice(0, 80) : "";
      const durationSeconds = positiveNumber(effort.durationSeconds);
      const value = positiveNumber(effort.value);
      const unit =
        typeof effort.unit === "string" ? effort.unit.trim().slice(0, 20) : "";
      if (!key || durationSeconds == null || value == null || !unit) continue;
      observations.push({
        activity,
        key,
        distanceMeters: positiveNumber(effort.distanceMeters),
        durationSeconds,
        value,
        unit,
        achievedAt: activity.completedAt,
        evidence: evidenceClass(activity),
      });
    }
  }
  return observations;
}

const evidenceClass: (activity: ActivityHistoryItem) => EvidenceClass = activityEvidence;

function evidencePriority(evidence: EvidenceClass) {
  return EVIDENCE_PRIORITY[evidence];
}

/**
 * Two records of the same session (e.g. Health Connect and a FIT upload, or a
 * Saker workout and its Health copy) rarely match to the minute. The shared
 * activity model decides which ones are the same session and which record to
 * keep; scoring uses the kept ones, oldest first.
 */
export function deduplicatePerformanceActivities(
  activities: ActivityHistoryItem[],
) {
  return withoutDuplicateActivities(activities, (activity) => activity.modality);
}

function median(values: number[]) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

export function medianOfBestThree(
  values: number[],
  direction: "higher" | "lower" = "higher",
) {
  const sorted = [...values]
    .filter(Number.isFinite)
    .sort((left, right) =>
      direction === "higher" ? right - left : left - right,
    )
    .slice(0, 3);
  return median(sorted);
}

function medianOfBestThreeDates(
  observations: Array<{ date: string; value: number }>,
  direction: "higher" | "lower" = "higher",
) {
  const bestByDate = new Map<string, number>();
  for (const observation of observations) {
    if (!Number.isFinite(observation.value)) continue;
    const current = bestByDate.get(observation.date);
    if (
      current == null ||
      (direction === "higher"
        ? observation.value > current
        : observation.value < current)
    ) {
      bestByDate.set(observation.date, observation.value);
    }
  }
  if (bestByDate.size < 2) return null;
  return medianOfBestThree([...bestByDate.values()], direction);
}

export function resolveAttributeConfidence(input: {
  evidenceCount: number;
  distinctDates: number;
  coverage: number;
  daysSinceLatest?: number;
  sourceQuality?: number;
  hasEditedOnly?: boolean;
}): AttributeConfidence {
  if (input.evidenceCount < 2 || input.distinctDates < 2) {
    return "insufficient";
  }
  if (
    input.evidenceCount >= 8 &&
    input.distinctDates >= 4 &&
    input.coverage >= 0.75 &&
    (input.daysSinceLatest ?? 0) <= 21 &&
    (input.sourceQuality ?? 1) >= 0.6 &&
    !input.hasEditedOnly
  ) {
    return "high";
  }
  if (
    input.evidenceCount >= 4 &&
    input.distinctDates >= 2 &&
    input.coverage >= 0.5 &&
    (input.daysSinceLatest ?? 0) <= 45 &&
    (input.sourceQuality ?? 1) >= 0.4
  ) {
    return "medium";
  }
  return "low";
}

function scoreOrNull(score: number, confidence: AttributeConfidence) {
  return confidence === "insufficient" ? null : clamp(Math.round(score), 0, 100);
}

function datesForActivities(activities: ActivityHistoryItem[]) {
  return new Set(activities.map((activity) => activity.date)).size;
}

function daysSinceLatestActivity(
  activities: ActivityHistoryItem[],
  asOfDate: string,
) {
  const latest = activities.map((activity) => activity.date).sort().at(-1);
  return latest == null
    ? Number.POSITIVE_INFINITY
    : Math.max(0, diffDateStringsInDays(latest, asOfDate));
}

function activitySourceQuality(activities: ActivityHistoryItem[]) {
  if (activities.length === 0) return 0;
  return (
    activities.reduce(
      (total, activity) =>
        total + evidencePriority(evidenceClass(activity)) / 5,
      0,
    ) / activities.length
  );
}

function activityInWindow(
  activity: ActivityHistoryItem,
  startDate: string,
  endDate: string,
) {
  return activity.date >= startDate && activity.date <= endDate;
}

function movementPattern(
  exerciseName: string,
  explicitPattern?: string | null,
): StrengthPattern {
  const explicit = explicitPattern?.toLowerCase() ?? "";
  const name = exerciseName.toLowerCase();
  if (explicit.includes("squat") || explicit.includes("lunge")) return "Squat";
  if (explicit.includes("hinge")) return "Hinge";
  if (explicit.includes("push")) return "Push";
  if (explicit.includes("pull")) return "Pull";
  if (/\b(squat|lunge|leg press|step[- ]?up)\b/.test(name)) return "Squat";
  if (/\b(deadlift|hinge|good morning|hip thrust|swing)\b/.test(name)) return "Hinge";
  if (/\b(press|push[- ]?up|dip)\b/.test(name)) return "Push";
  if (/\b(row|pull[- ]?up|chin[- ]?up|pulldown)\b/.test(name)) return "Pull";
  return "Other";
}

function strengthObservations(activities: ActivityHistoryItem[]) {
  const observations: StrengthObservation[] = [];
  for (const activity of activities) {
    for (const exercise of activity.details.exercises) {
      const pattern = movementPattern(
        exercise.name,
        (exercise as { movementPattern?: string | null }).movementPattern,
      );
      for (const set of exercise.sets) {
        if (set.isCompleted === false || isWarmupSetType(set.setType)) continue;
        const weightKg = positiveNumber(set.weightKg);
        const reps = positiveNumber(set.reps);
        if (weightKg == null || reps == null) continue;
        const e1rmKg = conservativeEstimatedOneRepMaxKg(weightKg, reps);
        if (e1rmKg == null) continue;
        observations.push({
          activity,
          activityId: activity.id,
          achievedAt: set.loggedAt ?? activity.completedAt,
          exerciseName: exercise.name,
          pattern,
          e1rmKg,
          volumeKg: weightKg * reps,
          evidence: evidenceClass(activity),
        });
      }
    }
  }
  return observations;
}

function runObservations(activities: ActivityHistoryItem[]) {
  return activities
    .filter(
      (activity) =>
        activity.modality === "run" &&
        (activity.distanceMeters ?? 0) > 0 &&
        (activity.durationMinutes ?? 0) > 0,
    )
    .map((activity): RunObservation => {
      const distanceMeters = activity.distanceMeters ?? 0;
      const durationSeconds = (activity.durationMinutes ?? 0) * 60;
      return {
        activity,
        activityId: activity.id,
        date: activity.date,
        achievedAt: activity.completedAt,
        distanceMeters,
        durationSeconds,
        speedMetersPerSecond: distanceMeters / durationSeconds,
        avgHrBpm: activity.avgHrBpm,
        maxSpeedMetersPerSecond: summaryNumber(activity, [
          "max_speed_mps",
          "maxSpeedMps",
          "max_speed",
        ]),
        evidence: evidenceClass(activity),
      };
    });
}

function attributeDraftsForWindow(input: {
  activities: ActivityHistoryItem[];
  bodyweightKg: number | null;
  planStats: ActivityHistoryPlanStats;
  asOfDate: string;
  plannedRecoveryCount?: number;
  completedRecoveryCount?: number;
}): AttributeDraft[] {
  const activities = input.activities;
  const runs = runObservations(activities);
  const derivedEfforts = derivedEffortObservations(activities);
  const strength = strengthObservations(activities);
  const runDates = new Set(runs.map((run) => run.date)).size;
  const strengthDates = new Set(
    strength.map((observation) => observation.activity.date),
  ).size;

  const sustainedSpeedObservations = runs
    .filter((run) => run.distanceMeters >= 1200)
    .map((run) => ({ date: run.date, value: run.speedMetersPerSecond }));
  sustainedSpeedObservations.push(
    ...derivedEfforts
      .filter(
        (effort) =>
          effort.unit === "m/s" &&
          ["1_mile", "5k", "10k"].includes(effort.key),
      )
      .map((effort) => ({
        date: effort.achievedAt.slice(0, 10),
        value: effort.value,
      })),
  );
  const sustainedSpeeds = sustainedSpeedObservations.map(
    (observation) => observation.value,
  );
  const sprintSpeedObservations = runs
    .filter((run) => run.maxSpeedMetersPerSecond != null)
    .map((run) => ({
      date: run.date,
      value: run.maxSpeedMetersPerSecond ?? 0,
    }));
  sprintSpeedObservations.push(
    ...derivedEfforts
      .filter(
        (effort) =>
          effort.unit === "m/s" &&
          ["10s_speed", "30s_speed", "60s_speed"].includes(effort.key),
      )
      .map((effort) => ({
        date: effort.achievedAt.slice(0, 10),
        value: effort.value,
      })),
  );
  const sprintSpeeds = sprintSpeedObservations.map(
    (observation) => observation.value,
  );
  const speedComponents = [
    medianOfBestThreeDates(sustainedSpeedObservations),
    medianOfBestThreeDates(sprintSpeedObservations),
  ].filter((value): value is number => value != null);
  const speedScore = speedComponents.length > 0
    ? speedComponents.reduce(
        (total, value, index) =>
          total +
          interpolateBenchmark(value, index === 0 ? 1.8 : 3, index === 0 ? 5.5 : 10),
        0,
      ) / speedComponents.length
    : 0;
  const speedConfidence = resolveAttributeConfidence({
    evidenceCount: runs.length,
    distinctDates: runDates,
    coverage: speedComponents.length / 2,
    daysSinceLatest: daysSinceLatestActivity(
      runs.map((run) => run.activity),
      input.asOfDate,
    ),
    sourceQuality: activitySourceQuality(runs.map((run) => run.activity)),
    hasEditedOnly:
      runs.length > 0 && runs.every((run) => run.evidence === "edited"),
  });

  const longestRunKm =
    Math.max(0, ...runs.map((run) => run.distanceMeters)) / 1000;
  const totalRunKm =
    runs.reduce((total, run) => total + run.distanceMeters, 0) / 1000;
  const firstRunDate = runs.reduce<string | null>(
    (earliest, run) => (earliest == null || run.date < earliest ? run.date : earliest),
    null,
  );
  const weeksCovered = firstRunDate
    ? Math.max(1, (Date.parse(`${input.asOfDate}T00:00:00.000Z`) - Date.parse(`${firstRunDate}T00:00:00.000Z`)) / (7 * 86_400_000) + 1 / 7)
    : 1;
  const weeklyRunKm = Math.min(100, totalRunKm / weeksCovered);
  const efficiencyObservations = runs
    .filter((run) => (run.avgHrBpm ?? 0) > 0)
    .map((run) => ({
      date: run.date,
      value: run.speedMetersPerSecond / (run.avgHrBpm ?? 1),
    }));
  const efficiency = medianOfBestThreeDates(efficiencyObservations);
  const staminaParts = [
    interpolateBenchmark(longestRunKm, 2, 35) * 0.45,
    interpolateBenchmark(weeklyRunKm, 5, 80) * 0.35,
    ...(efficiency != null
      ? [interpolateBenchmark(efficiency, 0.01, 0.035) * 0.2]
      : []),
  ];
  const staminaWeight = efficiency == null ? 0.8 : 1;
  const staminaScore =
    staminaParts.reduce((total, part) => total + part, 0) / staminaWeight;
  const staminaConfidence = resolveAttributeConfidence({
    evidenceCount: runs.length,
    distinctDates: runDates,
    coverage: efficiency == null ? 0.67 : 1,
    daysSinceLatest: daysSinceLatestActivity(
      runs.map((run) => run.activity),
      input.asOfDate,
    ),
    sourceQuality: activitySourceQuality(runs.map((run) => run.activity)),
    hasEditedOnly:
      runs.length > 0 && runs.every((run) => run.evidence === "edited"),
  });

  const ratedPatterns: StrengthPattern[] = ["Squat", "Hinge", "Push", "Pull"];
  const patternScores = ratedPatterns
    .map((pattern) => {
      const e1rms = strength
        .filter((observation) => observation.pattern === pattern)
        .map((observation) => ({
          date: observation.activity.date,
          value: input.bodyweightKg
            ? observation.e1rmKg / input.bodyweightKg
            : observation.e1rmKg,
        }));
      const representative = medianOfBestThreeDates(e1rms);
      if (representative == null) return null;
      const curve = STRENGTH_BENCHMARKS[pattern] ?? STRENGTH_BENCHMARKS.Squat;
      return {
        pattern,
        score: input.bodyweightKg
          ? interpolateBenchmark(representative, curve.ratio[0], curve.ratio[1])
          : interpolateBenchmark(representative, curve.kg[0], curve.kg[1]),
      };
    })
    .filter(
      (
        value,
      ): value is {
        pattern: StrengthPattern;
        score: number;
      } => value != null,
    );
  const strengthScore =
    patternScores.length > 0
      ? patternScores.reduce((total, pattern) => total + pattern.score, 0) /
        patternScores.length
      : 0;
  const strengthConfidence = resolveAttributeConfidence({
    evidenceCount: strength.length,
    distinctDates: strengthDates,
    coverage: patternScores.length / ratedPatterns.length,
    daysSinceLatest: daysSinceLatestActivity(
      strength.map((observation) => observation.activity),
      input.asOfDate,
    ),
    sourceQuality: activitySourceQuality(
      strength.map((observation) => observation.activity),
    ),
    hasEditedOnly:
      strength.length > 0 &&
      strength.every((observation) => observation.evidence === "edited"),
  });

  const explosiveExerciseNames = new Set(
    activities.flatMap((activity) =>
      activity.details.exercises
        .filter((exercise) =>
          exercise.performanceTags?.includes("explosive"),
        )
        .map((exercise) => exercise.name),
    ),
  );
  const explosiveStrength = strength.filter((observation) =>
    explosiveExerciseNames.has(observation.exerciseName),
  );
  const bestShortSpeed = medianOfBestThreeDates(sprintSpeedObservations);
  const bestExplosiveE1rm = medianOfBestThreeDates(
    explosiveStrength.map((observation) =>
      ({
        date: observation.activity.date,
        value: input.bodyweightKg
          ? observation.e1rmKg / input.bodyweightKg
          : observation.e1rmKg,
      }),
    ),
  );
  const powerComponents = [
    bestShortSpeed == null
      ? null
      : interpolateBenchmark(bestShortSpeed, 3, 10),
    bestExplosiveE1rm == null
      ? null
      : input.bodyweightKg
        ? interpolateBenchmark(bestExplosiveE1rm, 0.2, 1.5)
        : interpolateBenchmark(bestExplosiveE1rm, 15, 120),
  ].filter((value): value is number => value != null);
  const powerActivities = [
    ...runs.filter((run) => run.maxSpeedMetersPerSecond != null).map((run) => run.activity),
    ...derivedEfforts
      .filter((effort) =>
        ["10s_speed", "30s_speed", "60s_speed", "10s_power", "30s_power", "60s_power"]
          .includes(effort.key),
      )
      .map((effort) => effort.activity),
    ...explosiveStrength.map((observation) => observation.activity),
  ];
  const powerConfidence = resolveAttributeConfidence({
    evidenceCount: powerActivities.length,
    distinctDates: datesForActivities(powerActivities),
    coverage: powerComponents.length / 2,
    daysSinceLatest: daysSinceLatestActivity(powerActivities, input.asOfDate),
    sourceQuality: activitySourceQuality(powerActivities),
    hasEditedOnly:
      powerActivities.length > 0 &&
      powerActivities.every((activity) => evidenceClass(activity) === "edited"),
  });
  const powerScore =
    powerComponents.length > 0
      ? powerComponents.reduce((total, value) => total + value, 0) /
        powerComponents.length
      : 0;

  const totalMinutes = activities.reduce(
    (total, activity) => total + (activity.durationMinutes ?? 0),
    0,
  );
  // Sets and minutes from the same strength sessions, so density compares like with like.
  const strengthActivities = activities.filter((activity) => activity.modality === "strength");
  const completedSets = strengthActivities.reduce(
    (total, activity) => total + activity.completedSetCount,
    0,
  );
  const strengthMinutes = strengthActivities
    .filter((activity) => (activity.durationMinutes ?? 0) > 0 && activity.completedSetCount > 0)
    .reduce((total, activity) => total + (activity.durationMinutes ?? 0), 0);
  const setDensity =
    strengthMinutes > 0 ? completedSets / strengthMinutes : null;
  const activeDays = new Set(activities.map((activity) => activity.date)).size;
  const hybridDays = new Set(
    activities
      .filter((activity) => activity.modality === "run")
      .map((activity) => activity.date)
      .filter((date) =>
        activities.some(
          (activity) =>
            activity.date === date && activity.modality === "strength",
        ),
      ),
  ).size;
  const workComponents = [
    setDensity == null ? null : interpolateBenchmark(setDensity, 0.05, 0.4),
    // About 5 training days a week over 90 days (64) is the top of the scale.
    interpolateBenchmark(activeDays, 6, 64),
    hybridDays > 0 ? interpolateBenchmark(hybridDays, 1, 8) : null,
  ].filter((value): value is number => value != null);
  const workConfidence = resolveAttributeConfidence({
    evidenceCount: activities.length,
    distinctDates: activeDays,
    coverage: workComponents.length / 3,
    daysSinceLatest: daysSinceLatestActivity(activities, input.asOfDate),
    sourceQuality: activitySourceQuality(activities),
    hasEditedOnly:
      activities.length > 0 &&
      activities.every((activity) => evidenceClass(activity) === "edited"),
  });
  const workScore =
    workComponents.length > 0
      ? workComponents.reduce((total, value) => total + value, 0) /
        workComponents.length
      : 0;

  const adherence = input.planStats.adherencePercent;
  const recoveryAdherence =
    (input.plannedRecoveryCount ?? 0) > 0
      ? (input.completedRecoveryCount ?? 0) /
        (input.plannedRecoveryCount ?? 1)
      : null;
  const disciplineEvidence =
    input.planStats.plannedCount + (input.plannedRecoveryCount ?? 0);
  const disciplineConfidence = resolveAttributeConfidence({
    evidenceCount: disciplineEvidence,
    distinctDates: Math.min(
      disciplineEvidence,
      Math.max(activeDays, input.planStats.completedCount),
    ),
    coverage:
      adherence == null
        ? 0
        : recoveryAdherence == null
          ? 0.75
          : 1,
  });
  const disciplineScore =
    adherence == null
      ? 0
      : recoveryAdherence == null
        ? adherence
        : adherence * 0.9 + recoveryAdherence * 100 * 0.1;

  const bestPattern = [...patternScores].sort(
    (left, right) => right.score - left.score,
  )[0];
  const weakPattern = [...patternScores].sort(
    (left, right) => left.score - right.score,
  )[0];

  return [
    {
      key: "speed",
      label: "Speed",
      description: "Mile, 5K, short-effort, and pace-duration performance.",
      score: scoreOrNull(speedScore, speedConfidence),
      confidence: speedConfidence,
      strongestArea:
        sprintSpeeds.length > 0 ? "Short-duration speed" : "Sustained pace",
      limiter:
        runs.length < 3 ? "More measured run efforts needed" : "Longer pace coverage",
      evidenceCount: runs.length,
    },
    {
      key: "stamina",
      label: "Stamina",
      description: "Long-run capacity, aerobic volume, and heart-rate durability.",
      score: scoreOrNull(staminaScore, staminaConfidence),
      confidence: staminaConfidence,
      strongestArea:
        longestRunKm >= weeklyRunKm / 2 ? "Long-run capacity" : "Aerobic consistency",
      limiter:
        efficiency == null ? "Heart-rate efficiency data" : "Sustained aerobic volume",
      evidenceCount: runs.length,
    },
    {
      key: "strength",
      label: "Strength",
      description: "Estimated strength across squat, hinge, push, and pull.",
      score: scoreOrNull(strengthScore, strengthConfidence),
      confidence: strengthConfidence,
      strongestArea: bestPattern?.pattern ?? null,
      limiter:
        patternScores.length < 4
          ? "Movement-pattern coverage"
          : weakPattern?.pattern ?? null,
      evidenceCount: strength.length,
    },
    {
      key: "power",
      label: "Power",
      description: "Short-duration running output and explosive lifting.",
      score: scoreOrNull(powerScore, powerConfidence),
      confidence: powerConfidence,
      strongestArea:
        bestShortSpeed != null
          ? "Short-duration running"
          : bestExplosiveE1rm != null
            ? "Explosive lifting"
            : null,
      limiter:
        powerComponents.length < 2 ? "Explosive evidence coverage" : "Repeatable output",
      evidenceCount: powerActivities.length,
    },
    {
      key: "work_capacity",
      label: "Work Capacity",
      description: "Training density, repeated efforts, and hybrid-session output.",
      score: scoreOrNull(workScore, workConfidence),
      confidence: workConfidence,
      strongestArea:
        setDensity != null && setDensity >= 0.2
          ? "Strength-session density"
          : activeDays >= 8
            ? "Training frequency"
            : null,
      limiter:
        totalMinutes <= 0 ? "Session-duration evidence" : "Repeated-effort coverage",
      evidenceCount: activities.length,
    },
    {
      key: "discipline",
      label: "Discipline",
      description: "Plan adherence and consistency without rewarding excess volume.",
      score: scoreOrNull(disciplineScore, disciplineConfidence),
      confidence: disciplineConfidence,
      strongestArea:
        recoveryAdherence != null && recoveryAdherence >= 0.9
          ? "Planned recovery"
          : adherence != null && adherence >= 85
            ? "Plan adherence"
            : "Completed sessions",
      limiter:
        adherence == null ? "A scheduled training plan" : "Consistent plan completion",
      evidenceCount: disciplineEvidence,
    },
  ];
}

function withAttributeDeltas(input: {
  current: AttributeDraft[];
  previous: AttributeDraft[];
  nowIso: string;
}) {
  const previousByKey = new Map(
    input.previous.map((attribute) => [attribute.key, attribute]),
  );
  return input.current.map(
    (attribute): AthleteAttribute => {
      const previous = previousByKey.get(attribute.key);
      return {
        ...attribute,
        delta90d:
          attribute.score != null && previous?.score != null
            ? attribute.score - previous.score
            : null,
        updatedAt: input.nowIso,
      };
    },
  );
}

function startOfWeek(date: Date) {
  const copy = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  const weekday = copy.getUTCDay();
  copy.setUTCDate(copy.getUTCDate() - ((weekday + 6) % 7));
  return copy.toISOString().slice(0, 10);
}

function weekStartForDate(date: string) {
  return startOfWeek(new Date(`${date}T00:00:00.000Z`));
}

function groupedTrend(
  activities: ActivityHistoryItem[],
  value: (activity: ActivityHistoryItem) => number,
  group: "week" | "month",
) {
  const totals = new Map<string, number>();
  for (const activity of activities) {
    const key =
      group === "week" ? weekStartForDate(activity.date) : `${activity.date.slice(0, 7)}-01`;
    totals.set(key, (totals.get(key) ?? 0) + value(activity));
  }
  const keys = [...totals.keys()].sort();
  if (keys.length === 0) return [];
  const filled: TrendPoint[] = [];
  for (let key = keys[0]; key <= keys[keys.length - 1]; key = nextTrendKey(key, group)) {
    filled.push({ date: key, value: Math.round((totals.get(key) ?? 0) * 10) / 10 });
  }
  return filled;
}

function nextTrendKey(key: string, group: "week" | "month") {
  const date = new Date(`${key}T00:00:00.000Z`);
  if (group === "week") date.setUTCDate(date.getUTCDate() + 7);
  else date.setUTCMonth(date.getUTCMonth() + 1, 1);
  return date.toISOString().slice(0, 10);
}

function effortForDistance(
  runs: RunObservation[],
  derivedEfforts: DerivedEffortObservation[],
  derivedKey: string,
  key: RunningBestEffort["key"],
  label: string,
  distanceMeters: number,
  metersPerDisplayUnit: number,
): RunningBestEffort {
  const segment = derivedEfforts
    .filter(
      (effort) =>
        effort.key === derivedKey &&
        effort.durationSeconds > 0 &&
        effort.unit === "m/s",
    )
    .sort((left, right) => left.durationSeconds - right.durationSeconds)[0];
  if (segment) {
    return {
      key,
      label,
      durationSeconds: Math.round(segment.durationSeconds),
      distanceMeters: segment.distanceMeters ?? distanceMeters,
      paceSecondsPerUnit: Math.round(
        segment.durationSeconds /
          ((segment.distanceMeters ?? distanceMeters) / metersPerDisplayUnit),
      ),
      achievedAt: segment.achievedAt,
      evidence: segment.evidence,
      estimated: false,
    };
  }
  const candidates = runs
    .filter((run) => run.distanceMeters >= distanceMeters * 0.95)
    .map((run) => {
      const exact = Math.abs(run.distanceMeters - distanceMeters) / distanceMeters <= 0.03;
      const durationSeconds = exact
        ? run.durationSeconds
        : run.durationSeconds * Math.pow(distanceMeters / run.distanceMeters, 1.06);
      return { run, exact, durationSeconds };
    })
    .sort((left, right) => left.durationSeconds - right.durationSeconds);
  const best = candidates[0];
  return {
    key,
    label,
    durationSeconds: best ? Math.round(best.durationSeconds) : null,
    distanceMeters,
    paceSecondsPerUnit: best
      ? Math.round(best.durationSeconds / (distanceMeters / metersPerDisplayUnit))
      : null,
    achievedAt: best?.run.achievedAt ?? null,
    evidence: best?.run.evidence ?? null,
    estimated: best ? !best.exact : false,
  };
}

function buildRunning(
  activities: ActivityHistoryItem[],
  distanceUnit: "mi" | "km",
) {
  const runs = runObservations(activities);
  const derivedEfforts = derivedEffortObservations(activities);
  const metersPerDisplayUnit = distanceUnit === "mi" ? metersPerMile : 1000;
  const mile = effortForDistance(
    runs,
    derivedEfforts,
    "1_mile",
    "mile",
    "1 mile",
    metersPerMile,
    metersPerDisplayUnit,
  );
  const fiveK = effortForDistance(
    runs,
    derivedEfforts,
    "5k",
    "five_k",
    "5K",
    5000,
    metersPerDisplayUnit,
  );
  const tenK = effortForDistance(
    runs,
    derivedEfforts,
    "10k",
    "ten_k",
    "10K",
    10000,
    metersPerDisplayUnit,
  );
  const shortSegment = [...derivedEfforts]
    .filter(
      (effort) =>
        ["10s_speed", "30s_speed", "60s_speed"].includes(effort.key) &&
        effort.unit === "m/s",
    )
    .sort((left, right) => right.value - left.value)[0];
  const shortRun = [...runs]
    .filter((run) => run.maxSpeedMetersPerSecond != null)
    .sort(
      (left, right) =>
        (right.maxSpeedMetersPerSecond ?? 0) -
        (left.maxSpeedMetersPerSecond ?? 0),
    )[0];
  const longestRun = [...runs].sort(
    (left, right) => right.distanceMeters - left.distanceMeters,
  )[0];
  const short: RunningBestEffort = {
    key: "short",
    label: shortSegment ? "Short effort" : "Top speed",
    durationSeconds: shortSegment?.durationSeconds ?? null,
    distanceMeters: shortSegment
      ? shortSegment.distanceMeters ??
        shortSegment.value * shortSegment.durationSeconds
      : 0,
    paceSecondsPerUnit:
      shortSegment
        ? Math.round(metersPerDisplayUnit / shortSegment.value)
        : shortRun?.maxSpeedMetersPerSecond
        ? Math.round(metersPerDisplayUnit / shortRun.maxSpeedMetersPerSecond)
        : null,
    achievedAt: shortSegment?.achievedAt ?? shortRun?.achievedAt ?? null,
    evidence: shortSegment?.evidence ?? shortRun?.evidence ?? null,
    estimated: shortSegment == null,
  };
  const longest: RunningBestEffort = {
    key: "longest",
    label: "Longest run",
    durationSeconds: longestRun ? Math.round(longestRun.durationSeconds) : null,
    distanceMeters: longestRun?.distanceMeters ?? 0,
    paceSecondsPerUnit:
      longestRun
        ? Math.round(
            longestRun.durationSeconds /
              (longestRun.distanceMeters / metersPerDisplayUnit),
          )
        : null,
    achievedAt: longestRun?.achievedAt ?? null,
    evidence: longestRun?.evidence ?? null,
    estimated: false,
  };
  const sourceEffort = [fiveK, mile, tenK]
    .filter((effort) => effort.durationSeconds != null && !effort.estimated)
    .sort((left, right) => right.distanceMeters - left.distanceMeters)[0];
  const raceDistances = [
    { distanceLabel: "5K", distanceMeters: 5000 },
    { distanceLabel: "10K", distanceMeters: 10000 },
    { distanceLabel: "Half marathon", distanceMeters: 21097.5 },
  ];
  const raceEstimates: RaceEstimate[] = sourceEffort?.durationSeconds
    ? raceDistances
        .filter(
          (target) =>
            Math.abs(target.distanceMeters - sourceEffort.distanceMeters) > 10 &&
            target.distanceMeters <= sourceEffort.distanceMeters * 4,
        )
        .map((target) => ({
          ...target,
          durationSeconds: Math.round(
            (sourceEffort.durationSeconds ?? 0) *
              Math.pow(target.distanceMeters / sourceEffort.distanceMeters, 1.06),
          ),
          sourceLabel: `${sourceEffort.label} using the Riegel formula`,
        }))
    : [];

  const aerobicByWeek = new Map<string, { total: number; count: number }>();
  for (const run of runs.filter((value) => (value.avgHrBpm ?? 0) > 0)) {
    const week = weekStartForDate(run.date);
    const current = aerobicByWeek.get(week) ?? { total: 0, count: 0 };
    current.total += run.speedMetersPerSecond / (run.avgHrBpm ?? 1);
    current.count += 1;
    aerobicByWeek.set(week, current);
  }

  const totalRunDistance = runs.reduce(
    (total, run) => total + run.distanceMeters,
    0,
  );
  const totalRunSeconds = runs.reduce(
    (total, run) => total + run.durationSeconds,
    0,
  );

  const result: RunningPerformance = {
    weeklyDistance: groupedTrend(
      activities.filter((activity) => activity.modality === "run"),
      (activity) => (activity.distanceMeters ?? 0) / metersPerDisplayUnit,
      "week",
    ),
    monthlyDistance: groupedTrend(
      activities.filter((activity) => activity.modality === "run"),
      (activity) => (activity.distanceMeters ?? 0) / metersPerDisplayUnit,
      "month",
    ),
    bestEfforts: [short, mile, fiveK, tenK, longest],
    raceEstimates,
    aerobicEfficiency: [...aerobicByWeek.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([date, value]) => ({
        date,
        value: Math.round((value.total / value.count) * 10000) / 10000,
      })),
    longestRunMeters: longestRun?.distanceMeters ?? null,
    averagePaceSecondsPerUnit:
      totalRunDistance > 0
        ? Math.round(totalRunSeconds / (totalRunDistance / metersPerDisplayUnit))
        : null,
    distanceUnit,
  };
  return result;
}

function buildStrength(input: {
  activities: ActivityHistoryItem[];
  today: string;
  bodyweightKg: number | null;
  weightUnit: WeightUnit;
}) {
  const observations = strengthObservations(input.activities);
  const patterns: StrengthPattern[] = ["Squat", "Hinge", "Push", "Pull"];
  const patternScores = patterns.map((pattern): StrengthPatternScore => {
    const patternObservations = observations.filter(
      (observation) => observation.pattern === pattern,
    );
    const estimatedOneRepMaxKg = medianOfBestThree(
      patternObservations.map((observation) => observation.e1rmKg),
    );
    const lastExposedAt = patternObservations
      .map((observation) => observation.activity.date)
      .sort()
      .at(-1) ?? null;
    const gapDays = lastExposedAt
      ? Math.max(0, diffDateStringsInDays(lastExposedAt, input.today))
      : null;
    return {
      pattern,
      estimatedOneRepMaxKg,
      relativeToBodyweight:
        estimatedOneRepMaxKg != null && input.bodyweightKg
          ? Math.round((estimatedOneRepMaxKg / input.bodyweightKg) * 100) / 100
          : null,
      completedSets: patternObservations.length,
      lastExposedAt,
      gapDays,
    };
  });
  const strengthActivities = input.activities.filter(
    (activity) => activity.modality === "strength",
  );
  const result: StrengthPerformance = {
    patterns: patternScores,
    volumeByWeekKg: groupedTrend(
      strengthActivities,
      (activity) => activity.strengthVolumeKg ?? 0,
      "week",
    ),
    completedSets: strengthActivities.reduce(
      (total, activity) => total + activity.completedSetCount,
      0,
    ),
    estimatedOneRepMaxKg: medianOfBestThree(
      observations.map((observation) => observation.e1rmKg),
    ),
    bodyweightKg: input.bodyweightKg,
    weightUnit: input.weightUnit,
  };
  return result;
}

function daysBetweenActivities(
  left: ActivityHistoryItem,
  right: ActivityHistoryItem,
) {
  return Math.abs(diffDateStringsInDays(left.date, right.date));
}

function buildHybrid(input: {
  activities: ActivityHistoryItem[];
  attributes: AthleteAttribute[];
  selectedGoal?: string | null;
}) {
  const runningMinutes = input.activities
    .filter((activity) => activity.modality === "run")
    .reduce((total, activity) => total + (activity.durationMinutes ?? 0), 0);
  const strengthMinutes = input.activities
    .filter((activity) => activity.modality === "strength")
    .reduce((total, activity) => total + (activity.durationMinutes ?? 0), 0);
  const total = runningMinutes + strengthMinutes;
  const running = input.activities.filter(
    (activity) => activity.modality === "run",
  );
  const strength = input.activities.filter(
    (activity) => activity.modality === "strength",
  );
  const closePairs = running.filter((run) =>
    strength.some((lift) => daysBetweenActivities(run, lift) <= 1),
  ).length;
  const flags: ConcurrentTrainingFlag[] = [];
  // Runs within a day of a lift are normal for hybrid training; flag only when
  // it averages more than twice a week over the 90-day window.
  if (closePairs / (90 / 7) > 2) {
    flags.push({
      id: "dense-concurrent-load",
      title: "Dense concurrent load",
      description:
        "Most weeks had several runs within a day of a strength session. This is a scheduling signal, not a causal interference diagnosis.",
      tone: "watch",
    });
  }
  if (total > 0 && (runningMinutes === 0 || strengthMinutes === 0)) {
    flags.push({
      id: "single-modality-window",
      title: "Single-modality window",
      description:
        "Only one primary modality has eligible evidence in the current rating window.",
      tone: "neutral",
    });
  }
  if (flags.length === 0) {
    flags.push({
      id: "balanced-signal",
      title: "No strong scheduling signal",
      description:
        "The current activity history does not show a repeated close-pair pattern.",
      tone: "neutral",
    });
  }
  const scored = input.attributes
    .filter((attribute) => attribute.score != null)
    .sort((left, right) => (left.score ?? 0) - (right.score ?? 0));
  const weakest = scored[0]?.key ?? null;
  const balance = total > 0 ? (runningMinutes / total) * 100 : null;
  const selectedGoal = input.selectedGoal?.trim() ?? "";
  const normalizedGoal = selectedGoal.toLowerCase();
  const goalAlignmentLabel = (() => {
    if (balance == null) {
      return selectedGoal
        ? `${selectedGoal}: establishing evidence`
        : "Establishing evidence";
    }
    const runningGoal =
      /\b(run|race|marathon|5k|10k|endurance|trail)\b/.test(normalizedGoal);
    const strengthGoal =
      /\b(strength|lift|powerlift|muscle|hypertrophy)\b/.test(normalizedGoal);
    const hybridGoal =
      /\b(hybrid|balanced|balance|concurrent)\b/.test(normalizedGoal) ||
      (runningGoal && strengthGoal);
    if (hybridGoal) {
      return balance >= 35 && balance <= 65
        ? "Aligned with selected hybrid goal"
        : "Selected hybrid goal: exposure is currently imbalanced";
    }
    if (runningGoal) {
      return balance >= 50
        ? "Aligned with selected running goal"
        : "Selected running goal: strength exposure currently leads";
    }
    if (strengthGoal) {
      return balance <= 50
        ? "Aligned with selected strength goal"
        : "Selected strength goal: running exposure currently leads";
    }
    return balance >= 35 && balance <= 65
      ? "Balanced hybrid exposure"
      : balance > 65
        ? "Running-emphasis block"
        : "Strength-emphasis block";
  })();
  const result: HybridPerformance = {
    runningMinutes90d: Math.round(runningMinutes),
    strengthMinutes90d: Math.round(strengthMinutes),
    workCapacityTrend: groupedTrend(
      input.activities,
      (activity) =>
        (activity.durationMinutes ?? 0) +
        activity.completedSetCount * 2,
      "week",
    ),
    weakestAttribute: weakest,
    goalAlignmentLabel,
    balancePercentRunning:
      balance == null ? null : Math.round(balance),
    flags,
  };
  return result;
}

function formatDuration(seconds: number) {
  const rounded = Math.max(0, Math.round(seconds));
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const remainder = rounded % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
  return `${minutes}:${String(remainder).padStart(2, "0")}`;
}

function buildRecords(input: {
  activities: ActivityHistoryItem[];
  today: string;
  activeBlockStartedAt: string | null;
  distanceUnit: "mi" | "km";
  weightUnit: WeightUnit;
  bodyweightKg: number | null;
}) {
  const records: AthleteRecord[] = [];
  const recentBoundary = addDaysToDateString(input.today, -29);
  const scopes: Array<{
    key: AthleteRecord["scope"];
    activities: ActivityHistoryItem[];
  }> = [
    { key: "all_time", activities: input.activities },
    ...(input.activeBlockStartedAt
      ? [{
          key: "current_block" as const,
          activities: input.activities.filter(
            (activity) => activity.date >= input.activeBlockStartedAt!,
          ),
        }]
      : []),
    {
      key: "recent",
      activities: input.activities.filter(
        (activity) => activity.date >= recentBoundary,
      ),
    },
  ];

  for (const scope of scopes) {
    const running = buildRunning(scope.activities, input.distanceUnit);
    const strength = buildStrength({
      activities: scope.activities,
      today: input.today,
      bodyweightKg: input.bodyweightKg,
      weightUnit: input.weightUnit,
    });
    for (const effort of running.bestEfforts) {
      if (
        effort.estimated ||
        effort.durationSeconds == null ||
        !effort.achievedAt
      ) {
        continue;
      }
      const isDistance = effort.key === "longest";
      const isSpeed = effort.key === "short";
      if (isSpeed && effort.paceSecondsPerUnit == null) continue;
      const distance =
        input.distanceUnit === "mi"
          ? effort.distanceMeters / metersPerMile
          : effort.distanceMeters / 1000;
      records.push({
        id: `running:${effort.key}:${scope.key}`,
        scope: scope.key,
        discipline: "running",
        label: isSpeed ? `Fastest ${effort.durationSeconds}s pace` : effort.label,
        value: isDistance
          ? `${distance.toFixed(distance >= 10 ? 0 : 1)} ${input.distanceUnit}`
          : isSpeed
            ? `${formatDuration(effort.paceSecondsPerUnit ?? 0)} /${input.distanceUnit}`
            : formatDuration(effort.durationSeconds),
        rawValue: isDistance ? effort.distanceMeters : isSpeed ? effort.paceSecondsPerUnit ?? 0 : effort.durationSeconds,
        unit: isDistance ? "m" : "s",
        achievedAt: effort.achievedAt,
        evidence: effort.evidence ?? "manual",
        sourceActivityId: null,
        nearRecord: false,
      });
    }
    const observations = strengthObservations(scope.activities);
    for (const pattern of strength.patterns) {
      if (pattern.estimatedOneRepMaxKg == null || !pattern.lastExposedAt) {
        continue;
      }
      const sourceObservation = observations
        .filter((observation) => observation.pattern === pattern.pattern)
        .sort((left, right) => right.e1rmKg - left.e1rmKg)[0];
      const recordE1rmKg =
        sourceObservation?.e1rmKg ?? pattern.estimatedOneRepMaxKg;
      records.push({
        id: `strength:${pattern.pattern.toLowerCase()}:${scope.key}`,
        scope: scope.key,
        discipline: "strength",
        label: `${pattern.pattern} estimated 1RM`,
        value: `${formatWeightKgForUnit(
          recordE1rmKg,
          input.weightUnit,
        )} ${input.weightUnit}`,
        rawValue: recordE1rmKg,
        unit: "kg",
        achievedAt:
          sourceObservation?.achievedAt ??
          `${pattern.lastExposedAt}T12:00:00.000Z`,
        evidence: sourceObservation?.evidence ?? "manual",
        sourceActivityId: sourceObservation?.activityId ?? null,
        nearRecord: false,
      });
    }
    const runCandidates = runObservations(scope.activities);
    for (const target of [
      { key: "mile", label: "1 mile", distanceMeters: metersPerMile },
      { key: "five_k", label: "5K", distanceMeters: 5000 },
      { key: "ten_k", label: "10K", distanceMeters: 10000 },
    ]) {
      const ranked = runCandidates
        .filter(
          (run) =>
            Math.abs(run.distanceMeters - target.distanceMeters) /
              target.distanceMeters <=
            0.03,
        )
        .sort((left, right) => left.durationSeconds - right.durationSeconds);
      const best = ranked[0];
      const near = ranked.find(
        (run, index) =>
          index > 0 &&
          best != null &&
          run.durationSeconds <= best.durationSeconds * 1.03,
      );
      if (!near) continue;
      records.push({
        id: `running:${target.key}:near:${scope.key}`,
        scope: scope.key,
        discipline: "running",
        label: `${target.label} near-record`,
        value: formatDuration(near.durationSeconds),
        rawValue: near.durationSeconds,
        unit: "s",
        achievedAt: near.achievedAt,
        evidence: near.evidence,
        sourceActivityId: near.activityId,
        nearRecord: true,
      });
    }
  }

  return records.sort((left, right) =>
    right.achievedAt.localeCompare(left.achievedAt),
  );
}

function averageWeeklyValue(
  activities: ActivityHistoryItem[],
  value: (activity: ActivityHistoryItem) => number,
) {
  const weekly = groupedTrend(activities, value, "week");
  if (weekly.length === 0) return null;
  return weekly.reduce((total, point) => total + point.value, 0) / weekly.length;
}

function completedSetsForPattern(
  activities: ActivityHistoryItem[],
  pattern: StrengthPattern,
) {
  return activities.reduce(
    (total, activity) =>
      total +
      activity.details.exercises.reduce((exerciseTotal, exercise) => {
        if (
          movementPattern(exercise.name, exercise.movementPattern) !== pattern
        ) {
          return exerciseTotal;
        }
        return (
          exerciseTotal +
          exercise.sets.filter((set) => set.isCompleted !== false).length
        );
      }, 0),
    0,
  );
}

function buildTrial(input: {
  activities: ActivityHistoryItem[];
  today: string;
  planStats: ActivityHistoryPlanStats;
  strength: StrengthPerformance;
  planAdherence?: PerformanceScoringInput["trialPlanAdherence"];
}) {
  const weekStart = weekStartForDate(input.today);
  const weekEnd = addDaysToDateString(weekStart, 6);
  const weekIndex = Math.floor(
    Date.parse(`${weekStart}T00:00:00.000Z`) / (7 * 24 * 60 * 60 * 1000),
  );
  const templates: PersonalTrialPreview["templateKey"][] = [
    "plan_adherence",
    "aerobic_consistency",
    "movement_exposure",
  ];
  const templateKey = templates[Math.abs(weekIndex) % templates.length];
  const currentWeekActivities = input.activities.filter(
    (activity) => activity.date >= weekStart && activity.date <= weekEnd,
  );
  const baselineStart = addDaysToDateString(weekStart, -28);
  const baselineEnd = addDaysToDateString(weekStart, -1);
  const baselineActivities = input.activities.filter(
    (activity) =>
      activity.date >= baselineStart && activity.date <= baselineEnd,
  );

  let title = "";
  let description = "";
  let metricLabel = "";
  let currentValue = 0;
  let baselineValue: number | null = null;
  let targetValue: number | null = null;

  if (templateKey === "plan_adherence") {
    title = "On Plan";
    description =
      "Improve plan completion without earning credit for extra unplanned sessions.";
    metricLabel = "Plan completion";
    // Nothing scheduled yet this week (e.g. Monday) means 0% so far, never
    // the 90-day figure, which could mark the trial complete on day one.
    currentValue =
      input.planAdherence != null
        ? input.planAdherence.currentPercent ?? 0
        : input.planStats.adherencePercent ?? 0;
    if (
      input.planAdherence != null &&
      input.planAdherence.baselinePlannedCount >= 4 &&
      input.planAdherence.baselinePercent != null
    ) {
      baselineValue = input.planAdherence.baselinePercent;
      targetValue = Math.min(100, baselineValue + 5);
    } else if (
      input.planAdherence == null &&
      input.planStats.plannedCount >= 4
    ) {
      baselineValue = currentValue;
      targetValue = Math.min(100, baselineValue + 5);
    }
  } else if (templateKey === "aerobic_consistency") {
    title = "Aerobic Foundation";
    description =
      "Build measured aerobic time against your four-week baseline. Credit is capped at a 10% increase.";
    metricLabel = "Run minutes";
    currentValue = currentWeekActivities
      .filter((activity) => activity.modality === "run")
      .reduce((total, activity) => total + (activity.durationMinutes ?? 0), 0);
    baselineValue = averageWeeklyValue(
      baselineActivities.filter((activity) => activity.modality === "run"),
      (activity) => activity.durationMinutes ?? 0,
    );
    if (baselineValue != null && baselineValue > 0) {
      targetValue = Math.round(baselineValue * 1.1);
    }
  } else {
    const weakestPattern = [...input.strength.patterns]
      .sort((left, right) => left.completedSets - right.completedSets)[0];
    title = "Close the Gap";
    description =
      "Add quality exposure to your least-trained strength pattern, capped at a measured weekly target.";
    metricLabel = `${weakestPattern?.pattern ?? "Movement"} sets`;
    currentValue = weakestPattern
      ? completedSetsForPattern(currentWeekActivities, weakestPattern.pattern)
      : 0;
    const baselineWeeks = new Map<string, ActivityHistoryItem[]>();
    for (const activity of baselineActivities) {
      const week = weekStartForDate(activity.date);
      baselineWeeks.set(week, [
        ...(baselineWeeks.get(week) ?? []),
        activity,
      ]);
    }
    const baselinePatternSets = weakestPattern
      ? [...baselineWeeks.values()].map((weekActivities) =>
          completedSetsForPattern(weekActivities, weakestPattern.pattern),
        )
      : [];
    baselineValue =
      baselinePatternSets.length > 0
        ? baselinePatternSets.reduce((total, value) => total + value, 0) /
          baselinePatternSets.length
        : null;
    if (baselineValue != null && baselineValue > 0) {
      targetValue = Math.max(
        Math.ceil(baselineValue + 1),
        Math.ceil(baselineValue * 1.1),
      );
    }
  }

  const progressPercent =
    targetValue != null && baselineValue != null && targetValue > baselineValue
      ? Math.round(
          clamp(
            (currentValue - baselineValue) / (targetValue - baselineValue),
            0,
            1,
          ) * 100,
        )
      : null;
  const status =
    progressPercent == null
      ? "establishing_baseline"
      : progressPercent >= 100
        ? "complete"
        : "active";
  const result: PersonalTrialPreview = {
    weekStart,
    weekEnd,
    templateKey,
    title,
    description,
    metricLabel,
    currentValue: Math.round(currentValue * 10) / 10,
    baselineValue:
      baselineValue == null ? null : Math.round(baselineValue * 10) / 10,
    targetValue,
    progressPercent,
    status,
    capped: targetValue != null && currentValue > targetValue,
  };
  return result;
}

export function buildPerformanceScoring(
  input: PerformanceScoringInput,
): PerformanceScoringResult {
  const excluded = new Set(input.excludedActivityIds ?? []);
  const eligible = deduplicatePerformanceActivities(
    input.activities.filter(
      (activity) =>
        !activity.performanceExcluded &&
        !excluded.has(activity.id),
    ),
  );
  const currentStart = addDaysToDateString(input.today, -89);
  const previousStart = addDaysToDateString(input.today, -179);
  const previousEnd = addDaysToDateString(currentStart, -1);
  const currentActivities = eligible.filter((activity) =>
    activityInWindow(activity, currentStart, input.today),
  );
  const previousActivities = eligible.filter((activity) =>
    activityInWindow(activity, previousStart, previousEnd),
  );
  const currentDrafts = attributeDraftsForWindow({
    activities: currentActivities,
    bodyweightKg: input.bodyweightKg,
    planStats: input.planStats,
    asOfDate: input.today,
    plannedRecoveryCount: input.plannedRecoveryCount,
    completedRecoveryCount: input.completedRecoveryCount,
  });
  const previousDrafts = attributeDraftsForWindow({
    activities: previousActivities,
    bodyweightKg: input.bodyweightKg,
    asOfDate: previousEnd,
    planStats: input.previousPlanStats ?? {
      ...input.planStats,
      plannedCount: 0,
      completedCount: 0,
      missedCount: 0,
      linkedActivityCount: 0,
      adherencePercent: null,
    },
    plannedRecoveryCount: input.previousPlannedRecoveryCount ?? 0,
    completedRecoveryCount: input.previousCompletedRecoveryCount ?? 0,
  });
  const attributes = withAttributeDeltas({
    current: currentDrafts,
    previous: previousDrafts,
    nowIso: input.nowIso,
  });
  const running = buildRunning(eligible, input.distanceUnit);
  const strength = buildStrength({
    activities: currentActivities,
    today: input.today,
    bodyweightKg: input.bodyweightKg,
    weightUnit: input.weightUnit,
  });
  const hybrid = buildHybrid({
    activities: currentActivities,
    attributes,
    selectedGoal: input.selectedGoal,
  });
  const records = buildRecords({
    activities: eligible,
    today: input.today,
    activeBlockStartedAt: input.activeBlockStartedAt,
    distanceUnit: input.distanceUnit,
    weightUnit: input.weightUnit,
    bodyweightKg: input.bodyweightKg,
  });
  const weekStart = weekStartForDate(input.today);
  const weeklyActivities = eligible.filter(
    (activity) => activity.date >= weekStart && activity.date <= input.today,
  );
  const sortedScoredAttributes = attributes
    .filter((attribute) => attribute.score != null)
    .sort((left, right) => (left.score ?? 0) - (right.score ?? 0));
  const recentImprovements = attributes
    .filter((attribute) => (attribute.delta90d ?? 0) > 0)
    .sort((left, right) => (right.delta90d ?? 0) - (left.delta90d ?? 0))
    .slice(0, 3);
  const overview: PerformanceOverview = {
    activeBlockName: input.activeBlockName,
    activeBlockStartedAt: input.activeBlockStartedAt,
    weeklyDurationMinutes: Math.round(
      weeklyActivities.reduce(
        (total, activity) => total + (activity.durationMinutes ?? 0),
        0,
      ),
    ),
    weeklyRunDistanceMeters: weeklyActivities
      .filter((activity) => activity.modality === "run")
      .reduce((total, activity) => total + (activity.distanceMeters ?? 0), 0),
    weeklyCompletedSets: weeklyActivities.reduce(
      (total, activity) => total + activity.completedSetCount,
      0,
    ),
    planCompletionPercent: input.planStats.adherencePercent,
    recentImprovements,
    currentLimiter:
      sortedScoredAttributes[0]?.limiter ??
      attributes.find((attribute) => attribute.confidence === "insufficient")
        ?.label ??
      null,
  };
  const trial = buildTrial({
    activities: eligible,
    today: input.today,
    planStats: input.planStats,
    strength,
    planAdherence: input.trialPlanAdherence,
  });

  return {
    scoringVersion,
    activities: eligible,
    attributes,
    overview,
    running,
    strength,
    hybrid,
    records,
    trial,
  };
}
