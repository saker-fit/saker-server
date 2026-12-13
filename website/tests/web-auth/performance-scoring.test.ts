import { describe, expect, it } from "vitest";

import type {
  ActivityHistoryItem,
  ActivityHistoryPlanStats,
} from "@/lib/activities/activity-history-data";
import {
  buildPerformanceScoring,
  conservativeEstimatedOneRepMaxKg,
  deduplicatePerformanceActivities,
  interpolateBenchmark,
  medianOfBestThree,
  resolveAttributeConfidence,
} from "@/lib/performance/scoring";

function activity(
  id: string,
  date: string,
  overrides: Partial<ActivityHistoryItem> = {},
): ActivityHistoryItem {
  return {
    id,
    source: "health_activity",
    date,
    completedAt: `${date}T14:00:00.000Z`,
    title: "Measured run",
    activityType: "run",
    durationMinutes: 30,
    distanceMeters: 5000,
    caloriesKcal: 300,
    avgHrBpm: 145,
    maxHrBpm: 170,
    elevationGainMeters: 20,
    plannedWorkoutId: null,
    planSessionId: null,
    modality: "run",
    linkedToPlan: false,
    performanceExcluded: false,
    calendarHref: `/calendar?date=${date}`,
    strengthVolumeKg: null,
    completedSetCount: 0,
    linkedPlanTitle: null,
    planCandidates: [],
    details: {
      sourceLabel: "FIT device import",
      startedAt: `${date}T13:30:00.000Z`,
      notes: null,
      summary: { max_speed_mps: 6 },
      executionData: null,
      exercises: [],
    },
    ...overrides,
  };
}

function planStats(overrides: Partial<ActivityHistoryPlanStats> = {}): ActivityHistoryPlanStats {
  return {
    plannedCount: 4,
    completedCount: 4,
    missedCount: 0,
    linkedActivityCount: 4,
    adherencePercent: 100,
    throughDate: "2026-07-27",
    source: "loaded",
    ...overrides,
  };
}

function score(
  activities: ActivityHistoryItem[],
  plans = planStats(),
) {
  return buildPerformanceScoring({
    activities,
    today: "2026-07-27",
    nowIso: "2026-07-27T20:00:00.000Z",
    distanceUnit: "mi",
    weightUnit: "lbs",
    bodyweightKg: 80,
    activeBlockName: "Hybrid base",
    activeBlockStartedAt: "2026-06-01",
    planStats: plans,
  });
}

describe("Performance scoring primitives", () => {
  it("uses the conservative result of bounded Epley and Brzycki e1RM estimates", () => {
    expect(conservativeEstimatedOneRepMaxKg(100, 5)).toBe(112.5);
    expect(conservativeEstimatedOneRepMaxKg(100, 11)).toBeNull();
    expect(conservativeEstimatedOneRepMaxKg(0, 5)).toBeNull();
  });

  it("interpolates benchmark curves and aggregates the best three without a one-off maximum", () => {
    expect(interpolateBenchmark(15, 10, 20)).toBe(50);
    expect(interpolateBenchmark(30, 10, 20)).toBe(100);
    expect(medianOfBestThree([20, 30, 100, 10])).toBe(30);
    expect(medianOfBestThree([20, 30, 100, 10], "lower")).toBe(20);
  });

  it("requires repeat evidence from at least two dates before showing a number", () => {
    expect(
      resolveAttributeConfidence({
        evidenceCount: 10,
        distinctDates: 1,
        coverage: 1,
      }),
    ).toBe("insufficient");
    expect(
      resolveAttributeConfidence({
        evidenceCount: 8,
        distinctDates: 4,
        coverage: 0.75,
      }),
    ).toBe("high");
  });
});

describe("Performance safeguards", () => {
  it("uses evidence precedence when two imports describe the same activity", () => {
    const manual = activity("logged-workout:1", "2026-07-01", {
      source: "logged_workout",
      details: {
        ...activity("seed", "2026-07-01").details,
        sourceLabel: "Manual workout",
      },
    });
    const device = activity("health:2", "2026-07-01");

    expect(deduplicatePerformanceActivities([manual, device])).toEqual([device]);
  });

  it("removes explicitly excluded activities from attributes and records", () => {
    const excluded = activity("health:1", "2026-07-12", {
      performanceExcluded: true,
    });
    const included = activity("health:2", "2026-07-18");

    const result = score([excluded, included]);
    expect(result.activities.map((item) => item.id)).toEqual(["health:2"]);
    expect(result.attributes.find((item) => item.key === "speed")?.score).toBeNull();
  });

  it("does not let seven unplanned workouts outperform completing four planned sessions", () => {
    const planned = Array.from({ length: 4 }, (_, index) =>
      activity(`health:${index + 1}`, `2026-07-${String(index + 1).padStart(2, "0")}`, {
        linkedToPlan: true,
        plannedWorkoutId: index + 1,
      }),
    );
    const unplanned = Array.from({ length: 7 }, (_, index) =>
      activity(`health:${index + 20}`, `2026-07-${String(index + 10).padStart(2, "0")}`),
    );

    const completedScore = score(planned).attributes.find(
      (item) => item.key === "discipline",
    )?.score;
    const unplannedScore = score(
      unplanned,
      planStats({
        completedCount: 0,
        missedCount: 4,
        linkedActivityCount: 0,
        adherencePercent: 0,
      }),
    ).attributes.find((item) => item.key === "discipline")?.score;

    expect(completedScore).not.toBeNull();
    expect(unplannedScore).not.toBeNull();
    expect(completedScore).toBeGreaterThan(unplannedScore ?? 0);
  });

  it("maps strength movement patterns, flags 21-day gaps, and labels source evidence", () => {
    const strength = activity("workout:7", "2026-06-01", {
      source: "saker_workout",
      title: "Lower strength",
      activityType: "strength",
      modality: "strength",
      distanceMeters: null,
      durationMinutes: 45,
      completedSetCount: 2,
      details: {
        sourceLabel: "Saker workout",
        startedAt: "2026-06-01T13:15:00.000Z",
        notes: null,
        summary: {},
        executionData: null,
        exercises: [
          {
            id: "exercise-1",
            name: "Romanian deadlift",
            movementPattern: "hinge",
            notes: null,
            sets: [
              {
                setNumber: 1,
                reps: 5,
                weightKg: 100,
                rpe: 8,
                setType: "working",
                isCompleted: true,
                loggedAt: "2026-06-01T14:00:00.000Z",
                notes: null,
              },
              {
                setNumber: 2,
                reps: 5,
                weightKg: 102,
                rpe: 9,
                setType: "working",
                isCompleted: true,
                loggedAt: "2026-06-01T14:05:00.000Z",
                notes: null,
              },
            ],
          },
        ],
      },
    });

    const result = score([strength]);
    const hinge = result.strength.patterns.find((item) => item.pattern === "Hinge");
    const record = result.records.find(
      (item) => item.id === "strength:hinge:all_time",
    );

    expect(hinge?.estimatedOneRepMaxKg).toBeGreaterThan(100);
    expect(hinge?.gapDays).toBeGreaterThan(21);
    expect(record?.evidence).toBe("saker_recorded");
    expect(record?.value).toMatch(/lbs$/);
  });

  it("computes current-block records independently and never promotes Riegel estimates", () => {
    const result = score([
      activity("health:old-pr", "2026-01-10", {
        durationMinutes: 20,
        distanceMeters: 5000,
      }),
      activity("health:block-best", "2026-07-10", {
        durationMinutes: 25,
        distanceMeters: 5000,
      }),
    ]);

    expect(
      result.records.find((item) => item.id === "running:five_k:all_time")
        ?.rawValue,
    ).toBe(1200);
    expect(
      result.records.find(
        (item) => item.id === "running:five_k:current_block",
      )?.rawValue,
    ).toBe(1500);
    expect(
      result.records.some((item) => item.id.startsWith("running:mile:")),
    ).toBe(false);
  });

  it("computes personal progress under the same scoring version", () => {
    const prior = [
      activity("health:prior-1", "2026-02-15", {
        durationMinutes: 40,
        distanceMeters: 5000,
      }),
      activity("health:prior-2", "2026-03-01", {
        durationMinutes: 38,
        distanceMeters: 5000,
      }),
    ];
    const current = [
      activity("health:current-1", "2026-06-15", {
        durationMinutes: 30,
        distanceMeters: 5000,
      }),
      activity("health:current-2", "2026-07-01", {
        durationMinutes: 29,
        distanceMeters: 5000,
      }),
    ];

    const result = score([...prior, ...current]);
    expect(result.scoringVersion).toBe("saker-attributes-v1-provisional");
    expect(result.attributes.find((item) => item.key === "speed")?.delta90d)
      .toBeGreaterThan(0);
  });

  it("compares Discipline with the preceding 90-day plan window", () => {
    const result = buildPerformanceScoring({
      activities: [],
      today: "2026-08-03",
      nowIso: "2026-08-03T20:00:00.000Z",
      distanceUnit: "mi",
      weightUnit: "lbs",
      bodyweightKg: null,
      activeBlockName: "Hybrid base",
      activeBlockStartedAt: "2026-06-01",
      planStats: planStats({
        plannedCount: 4,
        completedCount: 4,
        adherencePercent: 100,
      }),
      previousPlanStats: planStats({
        plannedCount: 4,
        completedCount: 2,
        missedCount: 2,
        linkedActivityCount: 2,
        adherencePercent: 50,
      }),
      trialPlanAdherence: {
        currentPercent: 75,
        baselinePercent: 60,
        baselinePlannedCount: 8,
      },
    });

    expect(result.attributes.find((item) => item.key === "discipline")?.delta90d)
      .toBe(50);
    expect(result.trial.templateKey).toBe("plan_adherence");
    expect(result.trial.baselineValue).toBe(60);
    expect(result.trial.targetValue).toBe(65);
    expect(result.trial.currentValue).toBe(75);
  });

  it("uses FIT-derived pace-duration segments as recorded efforts", () => {
    const first = activity("health:segment-1", "2026-07-10", {
      durationMinutes: 60,
      distanceMeters: 10000,
      details: {
        ...activity("seed", "2026-07-10").details,
        summary: {
          performance_efforts: [
            {
              key: "5k",
              distanceMeters: 5000,
              durationSeconds: 1200,
              value: 4.167,
              unit: "m/s",
            },
          ],
        },
      },
    });
    const second = activity("health:segment-2", "2026-07-17");

    const result = score([first, second]);
    const fiveK = result.running.bestEfforts.find(
      (effort) => effort.key === "five_k",
    );

    expect(fiveK?.durationSeconds).toBe(1200);
    expect(fiveK?.estimated).toBe(false);
    expect(fiveK?.evidence).toBe("device");
  });
});

describe("Performance calculation fixes (site review WS6)", () => {
  it("keeps empty weeks in running trends instead of skipping them", () => {
    const result = score([activity("a", "2026-06-01"), activity("b", "2026-06-29")]);
    const weeks = result.running.weeklyDistance.map((point) => point.date);
    expect(weeks).toEqual(["2026-06-01", "2026-06-08", "2026-06-15", "2026-06-22", "2026-06-29"]);
    expect(result.running.weeklyDistance.filter((point) => point.value === 0)).toHaveLength(3);
  });

  it("reports top speed as a pace, never an invented 30-second effort", () => {
    const result = score([activity("a", "2026-07-20"), activity("b", "2026-07-22")]);
    const short = result.running.bestEfforts.find((effort) => effort.key === "short");
    expect(short).toMatchObject({ label: "Top speed", durationSeconds: null, distanceMeters: 0 });
    expect(short?.paceSecondsPerUnit).toBe(Math.round(1609.344 / 6));
  });

  it("projects race estimates from the longest recorded effort and not beyond 4x its distance", () => {
    const tenK = activity("tenk", "2026-07-20", { distanceMeters: 10000, durationMinutes: 50 });
    const fiveK = activity("fivek", "2026-07-22", { distanceMeters: 5000, durationMinutes: 22 });
    const result = score([tenK, fiveK]);
    expect(result.running.raceEstimates.every((estimate) => estimate.sourceLabel.startsWith("10K"))).toBe(true);
    expect(result.running.raceEstimates.map((estimate) => estimate.distanceLabel)).toEqual(["5K", "Half marathon"]);
  });

  it("treats overlapping Health and FIT copies of one run as a single activity", () => {
    const fit = activity("fit", "2026-07-20", { completedAt: "2026-07-20T14:00:00.000Z", durationMinutes: 30 });
    const health = activity("health", "2026-07-20", {
      completedAt: "2026-07-20T14:03:00.000Z",
      durationMinutes: 31,
      distanceMeters: 5120,
      details: { ...fit.details, sourceLabel: "Health activity" },
    });
    // A start time that belongs to this later session, not the helper default of 13:30.
    const later = activity("later", "2026-07-20", {
      completedAt: "2026-07-20T19:00:00.000Z",
      details: { ...fit.details, startedAt: "2026-07-20T18:15:00.000Z" },
    });
    const kept = deduplicatePerformanceActivities([health, fit, later]);
    expect(kept).toHaveLength(2);
    expect(kept.map((entry) => entry.id)).toContain("later");
  });

  it("ignores warm-up sets for estimated 1RM", () => {
    const set = (setNumber: number, weightKg: number, setType: string | null) => ({
      setNumber, reps: 5, weightKg, rpe: null, isCompleted: true, setType, loggedAt: null, notes: null,
    });
    const lift = (id: string, date: string) =>
      activity(id, date, {
        modality: "strength",
        activityType: "strength",
        distanceMeters: null,
        details: {
          sourceLabel: "Saker workout",
          startedAt: null,
          notes: null,
          summary: null,
          executionData: null,
          // A heavy set marked as warm-up must not count; the working sets are 100 kg.
          exercises: [{ name: "Back Squat", sets: [set(1, 200, "W"), set(2, 100, null), set(3, 100, null)] }] as never,
        },
      });
    const result = score([lift("a", "2026-07-20"), lift("b", "2026-07-22")]);
    const squat = result.strength.patterns.find((pattern) => pattern.pattern === "Squat");
    expect(squat?.estimatedOneRepMaxKg).not.toBeNull();
    expect(squat?.estimatedOneRepMaxKg).toBeLessThan(120);
  });
});
