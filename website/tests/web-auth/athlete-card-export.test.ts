import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { renderAthleteCardSvg } from "@/lib/performance/athlete-card-svg";
import type {
  PerformancePageData,
  SakerAttributeKey,
} from "@/lib/performance/types";

const keys: SakerAttributeKey[] = [
  "speed",
  "stamina",
  "strength",
  "power",
  "work_capacity",
  "discipline",
];

function cardData(): PerformancePageData {
  return {
    generatedAt: "2026-07-27T20:00:00.000Z",
    scoringVersion: "saker-attributes-v1-provisional",
    source: "live",
    profile: {
      displayName: "Avery Athlete",
      timezone: "America/Phoenix",
      distanceUnit: "mi",
      weightUnit: "lbs",
    },
    attributes: keys.map((key, index) => ({
      key,
      label: key.replace("_", " "),
      description: "Evidence-backed attribute",
      score: 60 + index,
      delta90d: index - 2,
      confidence: "medium",
      strongestArea: "Consistency",
      limiter: "Evidence coverage",
      evidenceCount: 6,
      updatedAt: "2026-07-27T20:00:00.000Z",
    })),
    overview: {
      activeBlockName: "Hybrid Base",
      activeBlockStartedAt: "2026-06-01",
      weeklyDurationMinutes: 240,
      weeklyRunDistanceMeters: 15000,
      weeklyCompletedSets: 24,
      planCompletionPercent: 90,
      recentImprovements: [],
      currentLimiter: "Power",
    },
    running: {
      weeklyDistance: [],
      monthlyDistance: [],
      bestEfforts: [],
      raceEstimates: [],
      aerobicEfficiency: [],
      longestRunMeters: 12000,
      averagePaceSecondsPerUnit: 480,
      distanceUnit: "mi",
    },
    strength: {
      patterns: [],
      volumeByWeekKg: [],
      completedSets: 24,
      estimatedOneRepMaxKg: 145,
      bodyweightKg: 82.5,
      weightUnit: "lbs",
    },
    hybrid: {
      runningMinutes90d: 600,
      strengthMinutes90d: 500,
      workCapacityTrend: [],
      weakestAttribute: "power",
      goalAlignmentLabel: "Balanced",
      balancePercentRunning: 55,
      flags: [],
    },
    records: [
      {
        id: "running:five_k",
        scope: "recent",
        discipline: "running",
        label: "5K",
        value: "21:42",
        rawValue: 1302,
        unit: "s",
        achievedAt: "2026-07-20T14:00:00.000Z",
        evidence: "device",
        sourceActivityId: "health:10",
        nearRecord: false,
      },
    ],
    trial: {
      weekStart: "2026-07-27",
      weekEnd: "2026-08-02",
      templateKey: "aerobic_consistency",
      title: "Aerobic Foundation",
      description: "Build a baseline.",
      metricLabel: "Run minutes",
      currentValue: 40,
      baselineValue: 50,
      targetValue: 55,
      progressPercent: 0,
      status: "active",
      capped: false,
    },
    activities: [
      {
        avgHrBpm: 147,
      } as PerformancePageData["activities"][number],
    ],
    excludedActivityIds: [],
  };
}

describe("Athlete Card export", () => {
  it("keeps exact performances, heart rate, and bodyweight out by default", () => {
    const svg = renderAthleteCardSvg(cardData(), {
      includeExactPerformances: false,
      includeHeartRate: false,
      includeBodyweight: false,
    });

    expect(svg).not.toContain("21:42");
    expect(svg).not.toContain("147 bpm");
    expect(svg).not.toContain("181.9 lbs");
    expect(svg).toContain("Exact performances, heart rate, and bodyweight were not included.");
    expect(svg).toContain("No overall score");
  });

  it("adds the Saker Level and title only when progression is available", () => {
    const options = {
      includeExactPerformances: false,
      includeHeartRate: false,
      includeBodyweight: false,
    };
    const withLevel = renderAthleteCardSvg(cardData(), options, {
      level: 12,
      title: "Brancher <&>",
    });
    expect(withLevel).toContain("SAKER LEVEL");
    expect(withLevel).toContain(">12</text>");
    expect(withLevel).toContain("Brancher &lt;&amp;&gt;");

    const withoutLevel = renderAthleteCardSvg(cardData(), options, null);
    expect(withoutLevel).not.toContain("SAKER LEVEL");
    expect(withoutLevel).toBe(renderAthleteCardSvg(cardData(), options));
  });

  it("renders a decodable 1200 by 630 PNG", async () => {
    const svg = renderAthleteCardSvg(cardData(), {
      includeExactPerformances: true,
      includeHeartRate: true,
      includeBodyweight: true,
    }, { level: 7, title: "Eyas" });
    const png = await sharp(Buffer.from(svg)).png().toBuffer();
    const metadata = await sharp(png).metadata();

    expect(metadata.format).toBe("png");
    expect(metadata.width).toBe(1200);
    expect(metadata.height).toBe(630);
    expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
  });
});
