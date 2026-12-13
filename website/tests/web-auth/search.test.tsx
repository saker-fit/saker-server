import React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  search: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("@/app/(platform)/_components/search-actions", () => ({ searchMyDataAction: mocks.search }));

import CommandPalette from "@/app/(platform)/_components/CommandPalette";
import { containsPattern, normalizeSearchQuery, searchMyData } from "@/lib/search/search-data";

/** A fake client recording each query's filters; rows are served per table. */
function fakeClient(rows: Record<string, Array<Record<string, unknown>>>, failing: string[] = []) {
  const calls: Array<{ table: string; filters: unknown[] }> = [];
  return {
    calls,
    client: {
      from: (table: string) => {
        const filters: unknown[] = [];
        calls.push({ table, filters });
        const chain: any = {
          select: () => chain,
          eq: (...args: unknown[]) => (filters.push(["eq", ...args]), chain),
          ilike: (...args: unknown[]) => (filters.push(["ilike", ...args]), chain),
          in: (column: string, values: unknown[]) => (filters.push(["in", column, values]), chain),
          not: () => chain,
          order: () => chain,
          limit: () => chain,
          then: (resolve: (value: unknown) => void) => {
            if (failing.includes(table)) return resolve({ data: null, error: { message: "down" } });
            const inFilter = filters.find((filter) => (filter as unknown[])[0] === "in") as [string, string, unknown[]] | undefined;
            const data = (rows[table] ?? []).filter((row) => !inFilter || inFilter[2].includes(row[inFilter[1]]));
            resolve({ data, error: null });
          },
        };
        return chain;
      },
    },
  };
}

describe("search data", () => {
  it("accepts 2 to 60 characters and matches % and _ literally", () => {
    expect(normalizeSearchQuery("  a ")).toBeNull();
    expect(normalizeSearchQuery("x".repeat(61))).toBeNull();
    expect(normalizeSearchQuery("  bench   press ")).toBe("bench press");
    expect(containsPattern("50%_off\\")).toBe("%50\\%\\_off\\\\%");
  });

  it("searches only the account's own rows and links each result to its page", async () => {
    const { client, calls } = fakeClient({
      workouts: [{ id: 7, name: "Bench day", logged_at: "2026-11-10T18:00:00Z" }],
      health_activities: [{ id: 9, name: "Bench run", activity_type: "running", start_time: "2026-11-12T07:00:00Z" }],
      // The fake ignores ilike, so this session answers both the name and the type query; it is listed once.
      workout_sessions: [{ id: 12, completed_at: "2026-11-14T06:30:00Z", session_type_label: "Strength: Upper", start_snapshot: { display: { name: "Bench intervals" } } }],
      exercises: [{ id: "AAAAAAAA-0000-4000-8000-000000000001", canonical_name: "Bench Press" }, { id: "bbbbbbbb-0000-4000-8000-000000000002", canonical_name: "Bench Dip" }],
      user_exercises: [],
      workout_exercises: [{ exercise_id: "AAAAAAAA-0000-4000-8000-000000000001" }],
      planned_workouts: [{ id: 3, name: "Bench focus", scheduled_date: "2026-11-20" }],
    });

    const { results, failed } = await searchMyData(client, "me", "bench");

    expect(failed).toEqual([]);
    expect(results).toEqual([
      { kind: "activity", title: "Bench intervals", detail: "Recorded workout · 2026-11-14", href: "/activities/workout/12" },
      { kind: "activity", title: "Bench run", detail: "Activity · 2026-11-12", href: "/activities/health/9" },
      { kind: "activity", title: "Bench day", detail: "Strength workout · 2026-11-10", href: "/activities/logged-workout/7" },
      { kind: "exercise", title: "Bench Press", detail: "Exercise progress", href: "/strength/ex-aaaaaaaa-0000-4000-8000-000000000001" },
      { kind: "planned", title: "Bench focus", detail: "Planned · 2026-11-20", href: "/calendar?view=week&date=2026-11-20&selected=2026-11-20" },
    ]);
    // Every per-person table is filtered by the account; the shared catalogue is not per-person.
    for (const call of calls.filter((item) => item.table !== "exercises")) {
      expect(call.filters, call.table).toContainEqual(["eq", "user_id", "me"]);
    }
  });

  it("reports a kind it could not search instead of returning nothing for it", async () => {
    const { client } = fakeClient({ planned_workouts: [{ id: 3, name: "Tempo", scheduled_date: "2026-11-20" }] }, ["workouts"]);
    const { results, failed } = await searchMyData(client, "me", "tempo");
    expect(failed).toEqual(["activity"]);
    expect(results.map((result) => result.kind)).toEqual(["planned"]);
  });
});

describe("command palette", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.search.mockResolvedValue({ results: [], failed: [], message: null });
  });

  const destinations = [
    { label: "Calendar", href: "/calendar" },
    { label: "Download all my data", href: "/imports#export-all", keywords: "export backup" },
  ];

  it("opens with Ctrl+K, filters pages by name or keyword, and goes there with Enter", () => {
    render(<CommandPalette destinations={destinations} />);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });

    const input = screen.getByRole("combobox", { name: "Search pages and your data" });
    fireEvent.change(input, { target: { value: "backup" } });
    const options = within(screen.getByRole("listbox")).getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual(["Download all my data"]);
    expect(options[0]).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(input, { key: "Enter" });
    expect(mocks.push).toHaveBeenCalledWith("/imports#export-all");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("drops the answer to a search the person has already typed past", async () => {
    vi.useFakeTimers();
    let answerOld: (value: unknown) => void = () => undefined;
    mocks.search.mockImplementation((text: string) =>
      text === "cal"
        ? new Promise((resolve) => { answerOld = resolve; })
        : Promise.resolve({ results: [{ kind: "planned", title: "Calendar block", detail: "Planned · 2026-11-20", href: "/calendar" }], failed: [], message: null }),
    );
    render(<CommandPalette destinations={destinations} />);
    fireEvent.click(screen.getByRole("button", { name: /Search/ }));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "cal" } });
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "calendar" } });
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    // The older search answers last; its result must not replace the newer one.
    await act(async () => {
      answerOld({ results: [{ kind: "activity", title: "Cal run", detail: "Activity", href: "/activities/health/1" }], failed: [], message: null });
    });
    vi.useRealTimers();

    await waitFor(() => expect(screen.getByRole("option", { name: /Calendar block/ })).toBeInTheDocument());
    expect(screen.queryByRole("option", { name: /Cal run/ })).not.toBeInTheDocument();
  });

  it("adds your own matches from the server and says when a kind could not be searched", async () => {
    vi.useFakeTimers();
    mocks.search.mockResolvedValue({
      results: [{ kind: "activity", title: "Calendar run", detail: "Activity · 2026-11-12", href: "/activities/health/9" }],
      failed: ["exercise"],
      message: null,
    });
    render(<CommandPalette destinations={destinations} />);
    fireEvent.click(screen.getByRole("button", { name: /Search/ }));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "calendar" } });
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    vi.useRealTimers();

    await waitFor(() => expect(screen.getByRole("option", { name: /Calendar run/ })).toBeInTheDocument());
    expect(mocks.search).toHaveBeenCalledWith("calendar");
    expect(screen.getByRole("group", { name: "Activities" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Exercises could not be searched just now.");

    fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(mocks.push).toHaveBeenCalledWith("/activities/health/9");
  });
});
