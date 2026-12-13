import React from "react";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: any) => React.createElement("a", { href, ...props }, children),
}));

import TrendsPage from "@/app/(platform)/trends/_components/trends-page";
import type { CompletedPlannerActivity } from "@/lib/activities/completedActivities";
import {
  compare,
  comparedPeriods,
  parseTrendRange,
  periodMean,
  planAdherence,
  trainingTotals,
  weeklyMinutes,
} from "@/lib/trends/model";
import type { TrendsData } from "@/lib/trends/trends-data";

const activity = (date: string, extra: Partial<CompletedPlannerActivity> = {}): CompletedPlannerActivity => ({
  id: `health:${date}`,
  source: "health_activity",
  date,
  completedAt: `${date}T10:00:00Z`,
  title: "Run",
  activityType: "running",
  durationMinutes: 30,
  distanceMeters: 5000,
  caloriesKcal: null,
  avgHrBpm: null,
  maxHrBpm: null,
  elevationGainMeters: null,
  plannedWorkoutId: null,
  planSessionId: null,
  details: {} as CompletedPlannerActivity["details"],
  ...extra,
});

describe("trends rules", () => {
  it("compares the last N days with the N days before, without overlap", () => {
    const { current, previous } = comparedPeriods("2026-11-15", 28);
    expect(current).toMatchObject({ start: "2026-10-19", end: "2026-11-15" });
    expect(current.days).toHaveLength(28);
    expect(previous).toMatchObject({ start: "2026-09-21", end: "2026-10-18" });
    expect(parseTrendRange("84")).toBe(84);
    expect(parseTrendRange("7")).toBe(28);
  });

  it("gives a change only when both periods have a value", () => {
    expect(compare(10, 8)).toMatchObject({ change: 2, percent: 25 });
    expect(compare(10, null)).toMatchObject({ change: null, percent: null });
    expect(compare(5, 0)).toMatchObject({ change: 5, percent: null });
  });

  it("counts a duplicate record once and only inside the period", () => {
    const { current } = comparedPeriods("2026-11-15", 28);
    const totals = trainingTotals(
      [
        activity("2026-11-10"),
        activity("2026-11-10", { id: "workout:1", duplicateOf: "health:2026-11-10" }),
        activity("2026-11-12", { source: "logged_workout", title: "Legs", activityType: "", distanceMeters: null }),
        activity("2026-10-01"),
      ],
      current,
    );
    expect(totals.sessions).toBe(2);
    expect(totals.minutes).toBe(60);
    expect(totals.bySport.run).toEqual({ sessions: 1, minutes: 30, distanceKm: 5 });
    expect(totals.bySport.strength.sessions).toBe(1);
  });

  it("puts minutes in weeks that end on the period's last day", () => {
    const { current } = comparedPeriods("2026-11-15", 28);
    const weeks = weeklyMinutes([activity("2026-11-15"), activity("2026-11-09"), activity("2026-10-19")], current);
    // Weeks: Oct 19–25, Oct 26–Nov 1, Nov 2–8, Nov 9–15.
    expect(weeks).toEqual([30, 0, 0, 60]);
  });

  it("counts planned sessions due up to today; skipped is due and not done", () => {
    const { current } = comparedPeriods("2026-11-15", 28);
    const row = (date: string, extra = {}) => ({
      scheduled_date: date,
      is_completed: false,
      is_skipped: false,
      completed_workout_id: null,
      completed_health_activity_id: null,
      ...extra,
    });
    expect(
      planAdherence([row("2026-11-01", { is_completed: true }), row("2026-11-02", { is_skipped: true }), row("2026-11-03"), row("2026-11-20")], current, "2026-11-15"),
    ).toEqual({ due: 3, done: 1 });
    expect(planAdherence([], current, "2026-11-15")).toBeNull();
  });

  it("averages only days in the period that have a value", () => {
    const { current } = comparedPeriods("2026-11-15", 28);
    expect(periodMean([80, null, 82], ["2026-10-01", "2026-11-01", "2026-11-02"], current)).toBe(82);
    expect(periodMean([null], ["2026-11-01"], current)).toBeNull();
  });
});

const baseData = (): TrendsData => ({
  range: 28,
  today: "2026-11-15",
  current: { start: "2026-10-19", end: "2026-11-15" },
  previous: { start: "2026-09-21", end: "2026-10-18" },
  weightUnit: "lb",
  training: {
    sessions: compare(6, 4),
    minutes: compare(240, 200),
    sports: [{ sport: "Running", sessions: compare(3, 2), minutes: compare(120, 90), distanceKm: compare(25, 18) }],
    weekly: { labels: ["2026-10-19", "2026-10-26", "2026-11-02", "2026-11-09"], current: [60, 60, 60, 60], previous: [50, 50, 50, 50] },
  },
  plan: { current: { due: 8, done: 6 }, previous: { due: 8, done: 4 } },
  body: {
    weight: compare(180.4, null),
    weightDays: { current: 5, previous: 0 },
    intake: null,
    intakeDays: { current: 0, previous: 0 },
    sleepHours: compare(7.25, 7),
    restingHr: compare(null, null),
    steps: compare(8000, 7000),
  },
});

describe("trends page", () => {
  it("shows both periods and the change, and a dash where a period has no data", () => {
    render(<TrendsPage data={baseData()} />);
    const training = screen.getByRole("table", { name: /Training, this period/ });
    const sessions = within(training).getByRole("row", { name: /^Sessions/ });
    expect(within(sessions).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["6", "4", "+2 (+50%)"]);

    const body = screen.getByRole("table", { name: /Body averages/ });
    const weight = within(body).getByRole("row", { name: /Weight/ });
    expect(within(weight).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["180.4 lb", "–", "–"]);
    // Nutrition switched off: no calorie row at all.
    expect(within(body).queryByRole("row", { name: /Calories/ })).not.toBeInTheDocument();

    const plan = screen.getByRole("table", { name: /Planned sessions done/ });
    expect(within(plan).getByRole("row", { name: /Done, of those due/ })).toHaveTextContent("75 %50 %+25 %");
  });

  it("keeps the body averages when only the food log could not be read", () => {
    render(<TrendsPage data={{ ...baseData(), body: { ...baseData().body!, intake: "unavailable" } }} />);
    const body = screen.getByRole("table", { name: /Body averages/ });
    expect(within(body).getByRole("row", { name: /Calories eaten/ })).toHaveTextContent("Your food log could not be read just now.");
    expect(within(body).getByRole("row", { name: /Weight/ })).toBeInTheDocument();
  });

  it("says a section could not be loaded instead of showing zeros", () => {
    render(<TrendsPage data={{ ...baseData(), training: null, body: null }} />);
    expect(screen.getAllByText(/could not be loaded just now/)).toHaveLength(2);
    expect(screen.queryByRole("table", { name: /Training/ })).not.toBeInTheDocument();
  });
});
