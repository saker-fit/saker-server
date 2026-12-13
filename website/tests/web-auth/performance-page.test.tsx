import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import PerformancePage from "@/app/(platform)/performance/_components/performance-page";
import type {
  PerformancePageData,
  PerformanceSection,
  SakerAttributeKey,
} from "@/lib/performance/types";

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: any) =>
    React.createElement("a", { href, ...props }, children),
}));

vi.mock(
  "@/app/(platform)/performance/_components/athlete-card-export-button",
  () => ({
    default: () => React.createElement("button", null, "Share Athlete Card"),
  }),
);

const attributeKeys: SakerAttributeKey[] = [
  "speed",
  "stamina",
  "strength",
  "power",
  "work_capacity",
  "discipline",
];

function emptyData(): PerformancePageData {
  return {
    generatedAt: "2026-07-27T20:00:00.000Z",
    scoringVersion: "saker-attributes-v1-provisional",
    source: "empty",
    profile: {
      displayName: "New Athlete",
      timezone: "UTC",
      distanceUnit: "km",
      weightUnit: "kg",
    },
    attributes: attributeKeys.map((key) => ({
      key,
      label: key.replace("_", " "),
      description: "Evidence-backed attribute",
      score: null,
      delta90d: null,
      confidence: "insufficient",
      strongestArea: null,
      limiter: "More evidence needed",
      evidenceCount: 0,
      updatedAt: "2026-07-27T20:00:00.000Z",
    })),
    overview: {
      activeBlockName: null,
      activeBlockStartedAt: null,
      weeklyDurationMinutes: 0,
      weeklyRunDistanceMeters: 0,
      weeklyCompletedSets: 0,
      planCompletionPercent: null,
      recentImprovements: [],
      currentLimiter: "More evidence needed",
    },
    running: {
      weeklyDistance: [],
      monthlyDistance: [],
      bestEfforts: [
        {
          key: "mile",
          label: "1 mile",
          durationSeconds: null,
          distanceMeters: 1609.344,
          paceSecondsPerUnit: null,
          achievedAt: null,
          evidence: null,
          estimated: false,
        },
      ],
      raceEstimates: [],
      aerobicEfficiency: [],
      longestRunMeters: null,
      averagePaceSecondsPerUnit: null,
      distanceUnit: "km",
    },
    strength: {
      patterns: ["Squat", "Hinge", "Push", "Pull"].map((pattern) => ({
        pattern: pattern as "Squat" | "Hinge" | "Push" | "Pull",
        estimatedOneRepMaxKg: null,
        relativeToBodyweight: null,
        completedSets: 0,
        lastExposedAt: null,
        gapDays: null,
      })),
      volumeByWeekKg: [],
      completedSets: 0,
      estimatedOneRepMaxKg: null,
      bodyweightKg: null,
      weightUnit: "kg",
    },
    hybrid: {
      runningMinutes90d: 0,
      strengthMinutes90d: 0,
      workCapacityTrend: [],
      weakestAttribute: null,
      goalAlignmentLabel: "Establishing baseline",
      balancePercentRunning: null,
      flags: [
        {
          id: "non-causal",
          title: "Not enough concurrent-training evidence",
          description: "Flags are descriptive, not causal.",
          tone: "neutral",
        },
      ],
    },
    records: [],
    trial: {
      weekStart: "2026-07-27",
      weekEnd: "2026-08-02",
      templateKey: "plan_adherence",
      title: "On Plan",
      description: "Establish a baseline before an improvement target.",
      metricLabel: "Plan completion",
      currentValue: 0,
      baselineValue: null,
      targetValue: null,
      progressPercent: null,
      status: "establishing_baseline",
      capped: false,
    },
    activities: [],
    excludedActivityIds: [],
  };
}

describe("Performance page routes", () => {
  const cases: Array<[PerformanceSection, RegExp]> = [
    ["overview", /Saker Athlete Card/i],
    ["running", /Estimated race performances/i],
    ["strength", /Strength volume trend/i],
    ["hybrid", /Work-capacity trend/i],
    ["records", /All-time records/i],
    ["challenges", /This week's trial/i],
  ];

  it.each(cases)("renders the %s empty state", (section, expected) => {
    render(<PerformancePage data={emptyData()} section={section} />);
    expect(screen.getByText(expected)).toBeInTheDocument();
  });

  it("shows no numeric rating when confidence is insufficient", () => {
    render(<PerformancePage data={emptyData()} section="overview" />);
    // Each attribute appears once on the Overview (no duplicate compact grid).
    expect(screen.getAllByText("Insufficient data")).toHaveLength(6);
    expect(
      screen.getByText(/There is intentionally no overall athlete score/i),
    ).toBeInTheDocument();
  });

  it("labels Riegel projections as estimates rather than records", () => {
    const data = emptyData();
    data.running.raceEstimates = [
      {
        distanceLabel: "10K",
        distanceMeters: 10000,
        durationSeconds: 3000,
        sourceLabel: "5K using the Riegel formula",
      },
    ];
    render(<PerformancePage data={data} section="running" />);
    expect(screen.getByText("Riegel estimates are projections, never records."))
      .toBeInTheDocument();
    expect(screen.getByText("5K using the Riegel formula")).toBeInTheDocument();
  });
});
