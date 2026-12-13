import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

import StrengthSessionPage from "@/app/(platform)/activities/_components/strength-session-page";
import ExercisePage from "@/app/(platform)/strength/_components/exercise-page";
import StrengthPage from "@/app/(platform)/strength/_components/strength-page";
import { loadCompletedPlannerActivityResult } from "@/lib/activities/completedActivities";
import {
  conservativeEstimatedOneRepMaxKg,
  exerciseSessionStats,
  parseExerciseKey,
  weeklyTotals,
} from "@/lib/strength/model";
import { loadStrengthHistory } from "@/lib/strength/strength-data";
import { buildExercisePage, buildSessionPage, buildStrengthOverview, parseStrengthRange } from "@/lib/strength/views";

const NOW = new Date("2026-11-14T18:00:00Z");
const userId = "11111111-1111-4111-8111-111111111111";
const BENCH = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PULLUP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PLANK = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

/** A PostgREST-like client: fixed rows per table, with the filters the loader uses. */
function client(tables: Record<string, any[] | Error>) {
  return {
    from(table: string) {
      const source = tables[table];
      let rows = source instanceof Error ? [] : [...(source ?? [])];
      const query: Record<string, any> = {};
      const pass = () => query;
      // No range(): the paging helper then treats each read as complete.
      for (const method of ["select", "gte", "lte", "lt", "order", "limit"]) query[method] = pass;
      query.eq = (column: string, value: unknown) => {
        rows = rows.filter((row) => !(column in row) || row[column] === value);
        return query;
      };
      query.in = (column: string, values: unknown[]) => {
        rows = rows.filter((row) => values.includes(row[column]));
        return query;
      };
      query.then = (resolve: (value: unknown) => unknown) =>
        resolve(source instanceof Error ? { data: null, error: source } : { data: rows, error: null });
      return query;
    },
  };
}

const set = (workoutExerciseId: number, setNumber: number, weightKg: number, reps: number, extra: Record<string, unknown> = {}) => ({
  id: workoutExerciseId * 100 + setNumber,
  workout_exercise_id: workoutExerciseId,
  set_number: setNumber,
  weight_kg: weightKg,
  reps,
  rpe: null,
  is_completed: true,
  set_type: null,
  logged_at: null,
  notes: "",
  ...extra,
});

const tables = {
  user_settings: [{ weight_unit: "kg", unit_system: "metric" }],
  user_profiles: [{ timezone: "UTC", unit_system: "metric" }],
  workouts: [
    { id: 1, user_id: userId, name: "Upper A", duration_seconds: 3600, logged_at: "2026-10-01T18:00:00Z", notes: "", average_hr: 118, max_hr: 151 },
    { id: 2, user_id: userId, name: "Upper B", duration_seconds: 3000, logged_at: "2026-11-01T18:00:00Z", notes: "Felt strong." },
    { id: 3, user_id: userId, name: "Upper A", duration_seconds: 3300, logged_at: "2026-11-12T18:00:00Z", notes: "" },
    { id: 4, user_id: userId, name: "Old session", duration_seconds: 1800, logged_at: "2025-01-10T18:00:00Z", notes: "" },
  ],
  workout_exercises: [
    { id: 11, user_id: userId, workout_id: 1, exercise_id: BENCH, order_index: 0, notes: "" },
    { id: 12, user_id: userId, workout_id: 1, exercise_id: PULLUP, order_index: 1, notes: "" },
    { id: 21, user_id: userId, workout_id: 2, exercise_id: BENCH, order_index: 0, notes: "Paused reps" },
    { id: 31, user_id: userId, workout_id: 3, exercise_id: BENCH, order_index: 0, notes: "" },
    { id: 32, user_id: userId, workout_id: 3, exercise_id: PLANK, order_index: 1, notes: "" },
    { id: 41, user_id: userId, workout_id: 4, exercise_id: BENCH, order_index: 0, notes: "" },
  ],
  exercise_sets: [
    set(11, 1, 60, 5, { set_type: "W" }),
    set(11, 2, 100, 5),
    set(11, 3, 100, 5),
    set(12, 1, 0, 8),
    set(12, 2, 0, 6),
    set(21, 1, 105, 5),
    set(21, 2, 105, 4),
    set(31, 1, 102.5, 5),
    set(31, 2, 100, 12),
    set(32, 1, 0, 0, { time_seconds: 60 }),
    set(41, 1, 80, 5),
  ],
  exercises: [
    { id: BENCH, canonical_name: "Bench Press", equipment: "Barbell", primary_muscle: "Chest", secondary_muscles: ["Triceps"] },
    { id: PULLUP, canonical_name: "Pull-Up", equipment: "Bodyweight", primary_muscle: "Lats", secondary_muscles: [] },
    { id: PLANK, canonical_name: "Plank", equipment: "Bodyweight", primary_muscle: "Abs", secondary_muscles: [] },
  ],
};

const load = () => loadStrengthHistory({ userId, client: client(tables), now: NOW });

describe("strength model", () => {
  it("estimates a one-rep max only from sets of 1 to 10 reps", () => {
    expect(conservativeEstimatedOneRepMaxKg(100, 1)).toBe(100);
    expect(conservativeEstimatedOneRepMaxKg(100, 5)).toBe(112.5);
    expect(conservativeEstimatedOneRepMaxKg(100, 12)).toBeNull();
    expect(conservativeEstimatedOneRepMaxKg(0, 5)).toBeNull();
  });

  it("counts working sets only, and finds the top set and best estimate", () => {
    const base = { rpe: null, isCompleted: true, loggedAt: null, notes: null };
    const stats = exerciseSessionStats([
      { ...base, setNumber: 1, weightKg: 60, reps: 5, setType: "warmup" },
      { ...base, setNumber: 2, weightKg: 100, reps: 5, setType: null },
      { ...base, setNumber: 3, weightKg: 100, reps: 8, setType: null },
      { ...base, setNumber: 4, weightKg: 110, reps: 1, setType: null, isCompleted: false },
    ]);
    expect(stats).toMatchObject({ workingSets: 2, reps: 13, volumeKg: 1300, mostReps: 8, bestE1rmKg: 124.1 });
    expect(stats.topSet).toMatchObject({ weightKg: 100, reps: 8 });
  });

  it("accepts only well-formed exercise keys and ranges", () => {
    expect(parseExerciseKey(`ex-${BENCH.toUpperCase()}`)).toBe(`ex-${BENCH}`);
    expect(parseExerciseKey(`my-${BENCH}`)).toBe(`my-${BENCH}`);
    expect(parseExerciseKey("ex-1")).toBeNull();
    expect(parseExerciseKey(`zz-${BENCH}`)).toBeNull();
    expect(parseStrengthRange("all")).toBe("all");
    expect(parseStrengthRange("7")).toBe("90");
    expect(parseStrengthRange(["all"])).toBe("90");
  });

  it("totals whole weeks that end on the last day", () => {
    const items = [{ day: "2026-11-14", n: 2 }, { day: "2026-11-08", n: 3 }, { day: "2026-11-07", n: 5 }, { day: "2026-10-01", n: 9 }];
    expect(weeklyTotals(items, (item) => item.day, (item) => item.n, "2026-11-14", 2)).toEqual({
      labels: ["2026-11-01", "2026-11-08"],
      values: [5, 5],
    });
  });
});

describe("strength pages", () => {
  it("summarises the range: sets, volume, muscles and each lift", async () => {
    const loaded = await load();
    expect(loaded.state).toBe("ready");
    const overview = buildStrengthOverview(loaded.history, "90");
    // The 2025 session is outside the range; warm-ups are not counted.
    expect(overview).toMatchObject({ sessions: 3, workingSets: 9, exerciseCount: 3, weightUnit: "kg" });
    // 3,657.5 kg, shown to the nearest kilogram.
    expect(overview.volume).toBe(Math.round(100 * 10 + 105 * 9 + 102.5 * 5 + 100 * 12));
    expect(overview.weeks.labels).toHaveLength(13);
    expect(overview.weeks.sets.reduce((sum, value) => sum + value, 0)).toBe(9);
    expect(overview.muscles[0]).toMatchObject({ muscle: "Chest", sets: 6 });
    const bench = overview.exercises[0];
    expect(bench).toMatchObject({ name: "Bench Press", sessions: 3, metric: "weight", lastDate: "2026-11-12" });
    // 105 × 5 is the best estimate; the latest session (102.5 × 5) is 2.8 kg above the first (100 × 5).
    expect(bench.best).toBe(118.1);
    expect(bench.change).toBe(2.8);
    expect(overview.exercises.find((row) => row.name === "Pull-Up")).toMatchObject({ metric: "reps", best: 8, change: null });
    expect(overview.exercises.find((row) => row.name === "Plank")).toMatchObject({ metric: "time", best: 60 });

    render(<StrengthPage data={overview} state="ready" />);
    expect(screen.getByRole("heading", { name: "Your lifting, exercise by exercise" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Bench Press" })).toHaveAttribute("href", `/strength/ex-${BENCH}`);
    expect(screen.getByRole("link", { name: "12 months" })).toHaveAttribute("href", "/strength?range=364");
    expect(screen.getByRole("img", { name: "Chest: 6 working sets, 0.5 a week on average" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Upper B/ })).toHaveAttribute("href", "/activities/logged-workout/2");
  });

  it("follows one exercise across sessions and marks only real bests", async () => {
    const { history } = await load();
    const page = buildExercisePage(history, `ex-${BENCH}`, "all");
    expect(page?.sessions.map((session) => [session.date, session.headline, session.isRecord])).toEqual([
      ["2025-01-10", 90, false], // the first session is a starting point, not a record
      ["2026-10-01", 112.5, true],
      ["2026-11-01", 118.1, true],
      ["2026-11-12", 115.3, false],
    ]);
    // The 12-rep set adds volume but is not used for the estimate.
    expect(page?.sessions[3]).toMatchObject({ volume: 1713, topWeight: 102.5 });
    expect(page?.records.map((record) => record.label)).toEqual(["Estimated 1RM", "Heaviest set", "Most volume in a session"]);
    expect(page?.records[0]).toMatchObject({ value: 118.1, detail: "105 kg × 5", date: "2026-11-01", href: "/activities/logged-workout/2" });
    expect(buildExercisePage(history, `ex-${"d".repeat(8)}-dddd-4ddd-8ddd-${"d".repeat(12)}`, "all")).toBeNull();

    render(<ExercisePage data={page!} />);
    expect(screen.getByRole("heading", { name: "Bench Press" })).toBeInTheDocument();
    expect(screen.getByText("Chest · Barbell · 4 sessions logged")).toBeInTheDocument();
    expect(screen.getByText("Best estimated 1RM")).toBeInTheDocument();
    // The date also appears on the personal-best cards; the history row is the one inside the table.
    const history2026 = screen.getAllByRole("link", { name: "Nov 1, 2026" }).map((link) => link.closest("tr")).find(Boolean) as HTMLElement;
    expect(within(history2026).getByText("105 × 5, 105 × 4")).toBeInTheDocument();
    expect(within(history2026).getByText("Best yet")).toBeInTheDocument();
    expect(screen.getAllByText("Best yet")).toHaveLength(2);
    // Both charts keep their numbers in a table.
    expect(screen.getAllByText("Data table")).toHaveLength(2);
  });

  it("never shows a bar weight as an estimated 1RM", async () => {
    const ROW = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const RAISE = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const loaded = await loadStrengthHistory({
      userId,
      now: NOW,
      client: client({
        ...tables,
        workouts: [
          { id: 1, user_id: userId, name: "A", duration_seconds: 3600, logged_at: "2026-10-01T18:00:00Z" },
          { id: 2, user_id: userId, name: "B", duration_seconds: 3600, logged_at: "2026-10-08T18:00:00Z" },
        ],
        workout_exercises: [
          { id: 11, user_id: userId, workout_id: 1, exercise_id: ROW, order_index: 0, notes: "" },
          { id: 12, user_id: userId, workout_id: 1, exercise_id: RAISE, order_index: 1, notes: "" },
          { id: 21, user_id: userId, workout_id: 2, exercise_id: ROW, order_index: 0, notes: "" },
          { id: 22, user_id: userId, workout_id: 2, exercise_id: RAISE, order_index: 1, notes: "" },
        ],
        // The row goes from 100 × 5 to 100 × 12; the raise is only ever done for 15 or more.
        exercise_sets: [set(11, 1, 100, 5), set(12, 1, 10, 15), set(21, 1, 100, 12), set(22, 1, 12, 15)],
        exercises: [
          { id: ROW, canonical_name: "Barbell Row", equipment: "Barbell", primary_muscle: "Upper Back", secondary_muscles: [] },
          { id: RAISE, canonical_name: "Lateral Raise", equipment: "Dumbbell", primary_muscle: "Side Delts", secondary_muscles: [] },
        ],
      }),
    });
    // More reps at the same weight is not a drop: the second session simply has no estimate.
    const row = buildExercisePage(loaded.history, `ex-${ROW}`, "all");
    expect(row).toMatchObject({ metric: "weight", best: 112.5, latest: null, change: null });
    expect(row?.sessions.map((session) => [session.headline, session.isRecord])).toEqual([[112.5, false], [null, false]]);
    // A lift with no eligible set at all is followed by its heaviest set and says so.
    const raise = buildExercisePage(loaded.history, `ex-${RAISE}`, "all");
    expect(raise).toMatchObject({ metric: "load", best: 12, latest: 12, change: 2 });
    expect(raise?.records.map((record) => record.label)).toEqual(["Heaviest set", "Most volume in a session"]);
    render(<ExercisePage data={raise!} />);
    expect(screen.getByText("Heaviest set by session")).toBeInTheDocument();
    expect(screen.queryByText(/Estimated 1RM by session/)).not.toBeInTheDocument();
  });

  it("shows a bodyweight exercise by reps, without weight columns or a volume chart", async () => {
    const { history } = await load();
    const page = buildExercisePage(history, `ex-${PULLUP}`, "all");
    expect(page).toMatchObject({ metric: "reps", best: 8, latest: 8, change: null });
    expect(page?.records.map((record) => record.label)).toEqual(["Most reps in a set"]);
    render(<ExercisePage data={page!} />);
    expect(screen.getByText("8 reps, 6 reps")).toBeInTheDocument();
    expect(screen.queryByText("Volume by session")).not.toBeInTheDocument();
  });

  it("lays out one session set by set and compares each lift with last time", async () => {
    const loaded = await load();
    const page = buildSessionPage(loaded.history, "logged-workout:3");
    expect(page).toMatchObject({ title: "Upper A", date: "2026-11-12", workingSets: 3, volume: 1713, records: 0 });
    expect(page?.older).toMatchObject({ href: "/activities/logged-workout/2" });
    expect(page?.newer).toBeNull();
    const bench = page!.exercises[0];
    expect(bench.previous).toEqual({ date: "2026-11-01", href: "/activities/logged-workout/2", headline: 118.1, delta: -2.8 });
    expect(bench.sets.map((row) => [row.weight, row.reps, row.estimate, row.isBest])).toEqual([
      [102.5, 5, 115.3, true],
      [100, 12, null, false],
    ]);
    expect(page!.exercises[1]).toMatchObject({ name: "Plank", metric: "time", headline: 60, previous: null });
    expect(buildSessionPage(loaded.history, "logged-workout:999")).toBeNull();

    render(<StrengthSessionPage data={page!} timeZone={loaded.timeZone} />);
    expect(screen.getByRole("heading", { name: "Upper A" })).toBeInTheDocument();
    // Logged at 18:00 after 55 minutes: the app stamps the end, so it started at 17:05.
    expect(screen.getByText("Thursday, November 12, 2026 · started 5:05 PM")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "−2.8 kg vs last time (Nov 1, 2026)" })).toHaveAttribute("href", "/activities/logged-workout/2");
    expect(screen.getByText("First time you logged this exercise")).toBeInTheDocument();
    expect(screen.getByText("No heart rate was recorded")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Bench Press" })).toHaveAttribute("href", `/strength/ex-${BENCH}`);
  });

  it("lists warm-ups without counting them, and shows stored heart rate", async () => {
    const loaded = await load();
    const page = buildSessionPage(loaded.history, "logged-workout:1");
    expect(page).toMatchObject({ workingSets: 4, avgHrBpm: 118, maxHrBpm: 151, records: 1 });
    expect(page!.exercises[0].sets[0]).toMatchObject({ warmUp: true, weight: 60, estimate: null, number: null });
    // The first working set is set 1, whatever number the warm-up took in the app.
    expect(page!.exercises[0].sets.slice(1).map((row) => row.number)).toEqual([1, 2]);
    render(<StrengthSessionPage data={page!} timeZone="UTC" />);
    expect(screen.getByText("Warm-up")).toBeInTheDocument();
    expect(screen.getByText("Peak 151 bpm")).toBeInTheDocument();
    expect(screen.getByText(/One exercise beat every earlier session here/)).toBeInTheDocument();
  });

  it("knows an app workout is stamped with its end and an imported one with its start", async () => {
    const result = await loadCompletedPlannerActivityResult({
      client: client({
        workouts: [
          { id: 1, user_id: userId, name: "App session", duration_seconds: 3600, logged_at: "2026-11-10T11:00:00Z", external_source: "manual" },
          { id: 2, user_id: userId, name: "From Hevy", duration_seconds: 3600, logged_at: "2026-11-11T10:00:00Z", external_source: "hevy" },
          { id: 3, user_id: userId, name: "No duration", duration_seconds: 0, logged_at: "2026-11-12T10:00:00Z", external_source: "manual" },
        ],
        health_activities: [
          // The watch's record of each hour. Both must match their workout, not the hour before or after.
          { id: 7, user_id: userId, activity_type: "other", name: "Workout", start_time: "2026-11-10T10:02:00Z", duration_seconds: 3500 },
          { id: 8, user_id: userId, activity_type: "other", name: "Workout", start_time: "2026-11-11T10:02:00Z", duration_seconds: 3500 },
          { id: 9, user_id: userId, activity_type: "other", name: "Workout", start_time: "2026-11-12T09:30:00Z", duration_seconds: 3600 },
        ],
      }),
      userId,
      lookbackDate: "2026-11-01",
      timeZone: "UTC",
    });
    const byId = new Map(result.activities.map((activity) => [activity.id, activity]));
    expect(byId.get("logged-workout:1")?.details).toMatchObject({ startedAt: "2026-11-10T10:00:00.000Z", sourceLabel: "Logged workout" });
    expect(byId.get("logged-workout:2")?.details).toMatchObject({ startedAt: "2026-11-11T10:00:00.000Z", sourceLabel: "Imported workout" });
    // Without a duration the start is unknown, so nothing is matched against it.
    expect(byId.get("logged-workout:3")?.details.startedAt).toBeNull();
    // With equal evidence the health record is kept here because neither workout has sets in this fixture.
    expect(byId.get("logged-workout:1")?.duplicateOf).toBe("health:7");
    expect(byId.get("logged-workout:2")?.duplicateOf).toBe("health:8");
    expect(byId.get("health:9")?.duplicateOf).toBeNull();
    expect(byId.get("logged-workout:3")?.duplicateOf).toBeNull();
  });

  it("converts to pounds for someone who uses them", async () => {
    const loaded = await loadStrengthHistory({ userId, client: client({ ...tables, user_settings: [{ weight_unit: "lbs" }] }), now: NOW });
    const page = buildExercisePage(loaded.history, `ex-${BENCH}`, "90");
    expect(page?.weightUnit).toBe("lb");
    expect(page?.sessions[0]).toMatchObject({ headline: 248, topWeight: 220.5 });
  });

  it("explains an empty history and a failed read instead of showing zeros", async () => {
    const empty = await loadStrengthHistory({ userId, client: client({ user_settings: [], user_profiles: [] }), now: NOW });
    expect(empty.state).toBe("empty");
    const { unmount } = render(<StrengthPage data={buildStrengthOverview(empty.history, "90")} state="empty" />);
    expect(screen.getByText(/No workouts logged yet/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "bring your history over from Hevy or Strong" })).toHaveAttribute("href", "/migrate");
    unmount();

    // If the sets cannot be read, no numbers are shown at all.
    const failed = await loadStrengthHistory({ userId, client: client({ ...tables, exercise_sets: new Error("boom") }), now: NOW });
    expect(failed.state).toBe("unavailable");
    expect(failed.history.workouts).toEqual([]);
    render(<StrengthPage data={buildStrengthOverview(failed.history, "90")} state="unavailable" />);
    expect(screen.getByText(/could not be loaded just now/)).toBeInTheDocument();
  });
});
