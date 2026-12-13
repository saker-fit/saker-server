import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

import BodyPage from "@/app/(platform)/body/_components/body-page";
import { loadBodyPageData } from "@/lib/body/body-data";

const NOW = new Date("2026-11-14T18:00:00Z");
const userId = "11111111-1111-4111-8111-111111111111";

/** A PostgREST-like client that returns fixed rows per table and records each read. */
function client(tables: Record<string, unknown[] | Error>) {
  const reads: string[] = [];
  return {
    reads,
    from(table: string) {
      reads.push(table);
      const rows = tables[table];
      const result = rows instanceof Error ? { data: null, error: rows } : { data: rows ?? [], error: null };
      const query: Record<string, unknown> = {};
      for (const method of ["select", "eq", "gte", "lte", "lt", "order", "limit"]) query[method] = () => query;
      query.then = (resolve: (value: typeof result) => unknown) => resolve(result);
      return query;
    },
  };
}

const day = (offset: number) => new Date(NOW.getTime() - offset * 86_400_000).toISOString().slice(0, 10);

const full = {
  user_settings: [{ weight_unit: "kg", unit_system: "metric", nutrition_module_enabled: true }],
  user_profiles: [{ timezone: "UTC", unit_system: "metric" }],
  weight_logs: [
    { id: 1, weight_kg: 82, logged_at: day(20) + "T07:00:00Z" },
    { id: 2, weight_kg: 81, logged_at: day(0) + "T07:00:00Z" },
  ],
  food_logs: [
    { id: 1, logged_at: day(1) + "T12:00:00Z", calories: 2400, protein_g: 170, carbs_g: 260, fat_g: 70 },
    { id: 2, logged_at: day(0) + "T12:00:00Z", calories: 2600, protein_g: 190, carbs_g: 280, fat_g: 80 },
  ],
  tdee_history: [
    { id: "a", measured_date: day(20), tdee_kcal: 2900, trend_weight_kg: 82.2, confidence_label: "medium" },
    { id: "b", measured_date: day(0), tdee_kcal: 2950, trend_weight_kg: 81.4, confidence_label: "high" },
  ],
  health_daily_summaries: Array.from({ length: 20 }, (_, index) => ({
    id: index,
    summary_date: day(index),
    steps: 9000,
    resting_hr: index < 7 ? 52 : 56,
    sleep_seconds: 7.5 * 3600,
    hrv_rmssd: 60,
  })),
  nutrition_goal_plans: [{ id: 7, mode: "manual", start_date: day(40), is_active: true }],
  nutrition_goal_preferences: [{ follow_builder_plan: false }],
  nutrition_goal_targets: [{ day_index: 0, calorie_target: 2700, protein_g: 180, carbs_g: 300, fat_g: 75 }],
  weight_goals: [{ target_weight_kg: 80 }],
};

describe("Body page", () => {
  it("shows stored weight, energy and recovery values without recalculating them", async () => {
    const data = await loadBodyPageData({ userId, range: 30, client: client(full), now: NOW });

    expect(data.weight).toMatchObject({ state: "ready", latest: 81.4, change: -0.8, goal: 80 });
    expect(data.energy).toMatchObject({ state: "ready", averageIntake: 2500, loggedDays: 2, totalDays: 30, targetSource: "fixed" });
    expect(data.energy.latestExpenditure).toEqual({ kcal: 2950, confidence: "high", asOf: day(0) });
    expect(data.energy.macros[0]).toEqual({ key: "protein", label: "Protein", average: 180, target: 180 });
    expect(data.recovery.resting).toEqual({ recent: 52, baseline: 56, delta: -4 });

    render(<BodyPage data={data} />);
    expect(screen.getByRole("heading", { name: "Weight, energy and recovery" })).toBeInTheDocument();
    expect(screen.getByText("Trend weight").parentElement).toHaveTextContent("81.4kg");
    expect(screen.getByText("−0.8 kg over 30 days")).toBeInTheDocument();
    expect(screen.getByText("Logged on 2 of 30 days")).toBeInTheDocument();
    expect(screen.getByText(/high confidence/)).toBeInTheDocument();
    expect(screen.getByText("Last 7 days · −4 bpm vs your earlier average")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "30 days" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "12 months" })).toHaveAttribute("href", "/body?range=364");
    // Every chart has its numbers in a table as well as in the plot.
    expect(screen.getAllByText("Data table").length).toBe(5);
    expect(screen.getByText("Current target")).toBeInTheDocument();
    expect(screen.getByText(/current target applied to every day shown/)).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /Protein: 180 g a day on average, 100% of the 180 g target/ })).toBeInTheDocument();
  });

  it("takes the newest expenditure estimate whatever order rows arrive in, and words a zero change plainly", async () => {
    const data = await loadBodyPageData({
      userId,
      range: 30,
      client: client({
        ...full,
        tdee_history: [...full.tdee_history].reverse(),
        health_daily_summaries: full.health_daily_summaries.map((row) => ({ ...row, resting_hr: 55 })),
      }),
      now: NOW,
    });
    expect(data.energy.latestExpenditure).toMatchObject({ kcal: 2950, asOf: day(0) });
    render(<BodyPage data={data} />);
    expect(screen.getAllByText("Last 7 days · about the same as your earlier average").length).toBeGreaterThan(0);
  });

  it("labels the headline by what it really is, and claims a change only within one series", async () => {
    // One stored trend value: it is the headline, it is called trend weight, and no change is claimed.
    const oneTrend = await loadBodyPageData({
      userId,
      range: 30,
      client: client({ ...full, tdee_history: [full.tdee_history[1]] }),
      now: NOW,
    });
    expect(oneTrend.weight).toMatchObject({ latest: 81.4, latestIsTrend: true, change: null });

    // No trend at all: the headline is the latest weigh-in and is not called a trend.
    const noTrend = await loadBodyPageData({ userId, range: 30, client: client({ ...full, tdee_history: [] }), now: NOW });
    expect(noTrend.weight).toMatchObject({ latest: 81, latestIsTrend: false, change: -1 });
    render(<BodyPage data={noTrend} />);
    // "Weight" is also the chart card's eyebrow; the tile is the one that holds the figure.
    expect(screen.getAllByText("Weight").some((label) => label.parentElement?.textContent?.includes("81kg"))).toBe(true);
    expect(screen.queryByText("Trend weight")).not.toBeInTheDocument();
  });

  it("draws no target when two plans are active and the preference could not be read", async () => {
    const data = await loadBodyPageData({
      userId,
      range: 30,
      client: client({
        ...full,
        nutrition_goal_plans: [
          { id: 7, mode: "manual", start_date: day(40), is_active: true },
          { id: 9, mode: "builder_dynamic", start_date: day(40), is_active: true },
        ],
        nutrition_goal_preferences: new Error("boom"),
      }),
      now: NOW,
    });
    expect(data.energy.targetSource).toBe("none");
    expect(data.energy.target.every((value) => value === null)).toBe(true);
    expect(data.energy.macros.every((macro) => macro.target === null)).toBe(true);
  });

  it("reads a value from a chart with the keyboard", async () => {
    const data = await loadBodyPageData({ userId, range: 30, client: client(full), now: NOW });
    render(<BodyPage data={data} />);
    const chart = screen.getByRole("group", { name: /^Weight in kg/ });
    fireEvent.keyDown(chart, { key: "End" });
    const readout = chart.previousElementSibling as HTMLElement;
    expect(within(readout).getByText("81.4 kg")).toBeInTheDocument();
    expect(within(readout).getByText("81 kg")).toBeInTheDocument();
    fireEvent.keyDown(chart, { key: "Escape" });
    expect(within(readout).getByText(/Point at the chart/)).toBeInTheDocument();
  });

  it("does not read or show nutrition when the person turned it off", async () => {
    const fake = client({ ...full, user_settings: [{ weight_unit: "lb", nutrition_module_enabled: false }] });
    const data = await loadBodyPageData({ userId, range: 30, client: fake, now: NOW });
    expect(fake.reads).not.toContain("food_logs");
    expect(fake.reads).not.toContain("nutrition_goal_plans");
    expect(data.energy.state).toBe("off");
    expect(data.weightUnit).toBe("lb");
    render(<BodyPage data={data} />);
    expect(screen.getByText(/Food logging is turned off in your Saker app settings/)).toBeInTheDocument();
    // What the app already stored about expenditure is still shown.
    expect(data.energy.latestExpenditure).toMatchObject({ kcal: 2950 });
    expect(screen.getByRole("img", { name: "Expenditure in kilocalories a day" })).toBeInTheDocument();
  });

  it("treats food logging being off the same way, even with the nutrition module on", async () => {
    const fake = client({ ...full, user_settings: [{ weight_unit: "kg", nutrition_module_enabled: true, food_logging_enabled: false }] });
    const data = await loadBodyPageData({ userId, range: 30, client: fake, now: NOW });
    expect(fake.reads).not.toContain("food_logs");
    expect(fake.reads).not.toContain("nutrition_goal_plans");
    expect(data.energy.state).toBe("off");
    expect(data.weight.state).toBe("ready");
  });

  it("keeps the rest of the page when one section fails, and explains empty ranges", async () => {
    const failing = await loadBodyPageData({
      userId,
      range: 30,
      client: client({ ...full, health_daily_summaries: new Error("boom") }),
      now: NOW,
    });
    expect(failing.recovery.state).toBe("unavailable");
    expect(failing.weight.state).toBe("ready");

    const empty = await loadBodyPageData({
      userId,
      range: 90,
      client: client({ user_settings: full.user_settings, user_profiles: full.user_profiles }),
      now: NOW,
    });
    expect(empty).toMatchObject({ weight: { state: "empty" }, energy: { state: "empty", targetSource: "none" }, recovery: { state: "empty" } });
    render(<BodyPage data={empty} />);
    expect(screen.getByText(/No weigh-ins in this range/)).toBeInTheDocument();
    expect(screen.getByText(/No food logged in this range/)).toBeInTheDocument();
  });

  it("uses weekly averages for the 12-month range and draws no target for a Builder-following plan", async () => {
    const data = await loadBodyPageData({
      userId,
      range: 364,
      client: client({
        ...full,
        nutrition_goal_plans: [{ id: 9, mode: "builder_dynamic", start_date: day(40), is_active: true }],
        nutrition_goal_preferences: [{ follow_builder_plan: true }],
      }),
      now: NOW,
    });
    expect(data.bucket).toBe("week");
    expect(data.labels).toHaveLength(52);
    expect(data.energy.targetSource).toBe("in_app");
    expect(data.energy.target.every((value) => value === null)).toBe(true);
    render(<BodyPage data={data} />);
    expect(screen.getByText(/worked out in the app, so it is not drawn here/)).toBeInTheDocument();
  });
});
