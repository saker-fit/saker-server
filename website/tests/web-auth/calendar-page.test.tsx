import React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import SakerCalendarPage from "@/app/(platform)/calendar/_components/SakerCalendarPage";
import { buildCalendarDays } from "@/lib/app-calendar/calendar-data";
import type { CalendarDateRange, CalendarView, SakerCalendarData } from "@/lib/app-calendar/types";

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  move: vi.fn(async (_: unknown, form: FormData) => ({ ok: true, message: "Moved.", date: String(form.get("target_date")) })),
}));

vi.mock("@/app/(platform)/calendar/actions", () => ({
  moveCalendarSessionAction: mocks.move,
  swapCalendarSessionsAction: vi.fn(async () => ({ ok: false, message: "", date: null })),
  markCalendarSessionDoneAction: vi.fn(async () => ({ ok: false, message: "", date: null })),
}));
let searchParams = new URLSearchParams("view=week&date=2026-05-20&selected=2026-05-20");

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: any) =>
    React.createElement("a", { href, ...props }, children),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/calendar",
  useRouter: () => ({
    push: mocks.push,
    replace: mocks.replace,
    refresh: mocks.refresh,
  }),
  useSearchParams: () => searchParams,
}));

function rangeForView(view: CalendarView): CalendarDateRange {
  if (view === "month") return { startDate: "2026-04-27", endDate: "2026-05-31" };
  if (view === "year") return { startDate: "2026-01-01", endDate: "2026-12-31" };
  if (view === "plan") return { startDate: "2026-05-18", endDate: "2026-06-07" };
  return { startDate: "2026-05-18", endDate: "2026-05-24" };
}

function makeCalendarData(view: CalendarView = "week"): SakerCalendarData {
  const visibleRange = rangeForView(view);

  return {
    view,
    anchorDate: "2026-05-20",
    selectedDate: "2026-05-20",
    today: "2026-05-20",
    timezone: "America/Phoenix",
    weightUnit: "lbs",
    visibleRange,
    activePlan: {
      id: 10,
      title: "Summer build",
      description: "Build toward race day.",
      startDate: "2026-05-18",
      endDate: "2026-06-07",
      currentPhase: "Base",
      totalWeeks: 3,
      currentWeek: 1,
      source: "active_plan",
      phaseBlocks: [
        {
          phase: "Base",
          startDate: "2026-05-18",
          endDate: "2026-05-31",
          weeks: 2,
        },
        {
          phase: "Build",
          startDate: "2026-06-01",
          endDate: "2026-06-07",
          weeks: 1,
        },
      ],
    },
    calendarDays: buildCalendarDays({
      range: visibleRange,
      anchorDate: "2026-05-20",
      today: "2026-05-20",
      selectedDate: "2026-05-20",
    }),
    plannedItems: [
      {
        id: "planned:498:2026-05-18",
        plannedWorkoutId: 498,
        date: "2026-05-18",
        title: "Skipped mobility",
        movable: false,
        modality: "mobility",
        status: "skipped",
        durationMinutes: 20,
        summaryLabel: null,
        intensityLabel: null,
        notes: null,
        ctaHref: "/builder",
        ctaLabel: "Open Builder",
        sortOrder: 0,
      },
      {
        id: "planned:499:2026-05-19",
        plannedWorkoutId: 499,
        date: "2026-05-19",
        title: "Missed strength",
        movable: true,
        modality: "strength",
        status: "planned",
        durationMinutes: 45,
        summaryLabel: "45 min lift",
        intensityLabel: null,
        notes: null,
        ctaHref: "/builder",
        ctaLabel: "Open Builder",
        sortOrder: 0,
      },
      {
        id: "planned:500:2026-05-20",
        plannedWorkoutId: 500,
        date: "2026-05-20",
        title: "VO2 bike intervals",
        movable: true,
        modality: "bike",
        status: "planned",
        durationMinutes: 50,
        summaryLabel: "2 x 5 min intervals",
        intensityLabel: "Zone 4",
        notes: "Stay controlled.",
        ctaHref: "/arena?workoutId=500&date=2026-05-20",
        ctaLabel: "Enter Arena",
        sortOrder: 0,
      },
      {
        id: "planned:501:2026-05-22",
        plannedWorkoutId: 501,
        date: "2026-05-22",
        title: "Completed lift",
        movable: false,
        modality: "strength",
        status: "completed",
        durationMinutes: 50,
        summaryLabel: "Completed",
        intensityLabel: null,
        notes: null,
        ctaHref: "/builder",
        ctaLabel: "Open Builder",
        sortOrder: 0,
      },
    ],
    recoveryItems: [
      {
        id: "recovery:700:2026-05-21",
        recoverySessionId: 700,
        date: "2026-05-21",
        title: "Mobility",
        modality: "recovery",
        status: "planned",
        durationMinutes: 20,
        notes: null,
        sortOrder: 0,
      },
    ],
    activityItems: [
      {
        id: "health:900",
        source: "health_activity",
        date: "2026-05-20",
        completedAt: "2026-05-20T14:00:00.000Z",
        title: "Easy run actual",
        modality: "run",
        durationMinutes: 30,
        distanceMeters: 5000,
        caloriesKcal: null,
        avgHrBpm: null,
        maxHrBpm: null,
        elevationGainMeters: null,
        plannedWorkoutId: null,
        planSessionId: null,
        linkedToPlan: false,
      },
    ],
    weightLogs: [
      {
        id: "weight:300",
        date: "2026-05-20",
        loggedAt: "2026-05-20T19:00:00.000Z",
        weightKg: 83.9146,
        displayValue: "185",
        displayUnit: "lbs",
        displayLabel: "185 lbs",
        source: "manual",
      },
    ],
    sourceStatus: {
      activePlan: "loaded",
      plannedItems: "loaded",
      completedActivities: "loaded",
      weightLogs: "loaded",
    },
  };
}

describe("saker calendar page", () => {
  it.each<CalendarView>(["week", "month", "year", "plan"])("renders the %s view", (view) => {
    searchParams = new URLSearchParams(`view=${view}&date=2026-05-20&selected=2026-05-20`);

    render(<SakerCalendarPage data={makeCalendarData(view)} />);

    expect(screen.getAllByText(/Summer build/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/VO2 bike intervals/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/185 lbs/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Easy run actual/i).length).toBeGreaterThan(0);

    if (view === "plan") {
      expect(screen.getByText(/Plan Timeline/i)).toBeInTheDocument();
      expect(screen.getAllByText(/Build/i).length).toBeGreaterThan(0);
    }

    if (view === "year") {
      expect(screen.getByText("January")).toBeInTheDocument();
      expect(screen.getByText("December")).toBeInTheDocument();
    }
  });

  it.each<CalendarView>(["week", "year"])("names what is on a day for screen readers in the %s view", (view) => {
    searchParams = new URLSearchParams(`view=${view}&date=2026-05-20&selected=2026-05-20`);
    render(<SakerCalendarPage data={makeCalendarData(view)} />);

    const name = screen.getByLabelText(/^Select 2026-05-20/).getAttribute("aria-label");
    expect(name).toContain("Select 2026-05-20, today: ");
    expect(name).toContain("VO2 bike intervals, planned");
    expect(name).toContain("Easy run actual, done");
    expect(screen.getByLabelText(/^Select 2026-05-19/)).toHaveAccessibleName(/Missed strength, missed/);
  });

  it("updates the selected day in the URL", () => {
    searchParams = new URLSearchParams("view=week&date=2026-05-20&selected=2026-05-20");
    render(<SakerCalendarPage data={makeCalendarData("week")} />);

    fireEvent.click(screen.getByLabelText(/^Select 2026-05-21/));

    expect(mocks.replace).toHaveBeenCalledWith(
      "/calendar?view=week&date=2026-05-20&selected=2026-05-21",
      { scroll: false },
    );
  });

  it.each<CalendarView>(["week", "month", "plan"])(
    "shows one merged entry for a linked activity in the %s view",
    (view) => {
      searchParams = new URLSearchParams(`view=${view}&date=2026-05-20&selected=2026-05-20`);
      const data = makeCalendarData(view);
      data.activityItems[0] = {
        ...data.activityItems[0],
        plannedWorkoutId: 500,
        linkedToPlan: true,
      };
      data.plannedItems.push({
        ...data.plannedItems[2],
        id: "planned:500:2026-05-21",
        date: "2026-05-21",
        title: "Next VO2 bike intervals",
      });

      const { container } = render(<SakerCalendarPage data={data} />);
      const selectedDay = screen.getByLabelText(/^Select 2026-05-20/);

      expect(within(selectedDay).getAllByText("Easy run actual")).toHaveLength(1);
      expect(within(selectedDay).queryByText("VO2 bike intervals")).not.toBeInTheDocument();
      expect(screen.queryByText("VO2 bike intervals")).not.toBeInTheDocument();
      expect(screen.getAllByText("Next VO2 bike intervals").length).toBeGreaterThan(0);
      expect(screen.queryByText(/1 actual/i)).not.toBeInTheDocument();
      expect(
        container.querySelector('[title="Easy run actual - Linked to plan"]'),
      ).toBeInTheDocument();
      expect(
        container.querySelector(
          '[title="Easy run actual - Linked to plan"] .lucide-footprints',
        ),
      ).toBeInTheDocument();
      expect(
        container.querySelector(
          '[title="Easy run actual - Linked to plan"] .lucide-dumbbell',
        ),
      ).not.toBeInTheDocument();
      expect(within(selectedDay).getAllByLabelText("Linked to plan")).toHaveLength(1);
    },
  );

  it("shows one completion indicator for a linked activity in the year view", () => {
    searchParams = new URLSearchParams("view=year&date=2026-05-20&selected=2026-05-20");
    const data = makeCalendarData("year");
    data.activityItems[0] = {
      ...data.activityItems[0],
      plannedWorkoutId: 500,
      linkedToPlan: true,
    };

    render(<SakerCalendarPage data={data} />);
    const selectedDay = screen.getByLabelText(/^Select 2026-05-20/);

    expect(screen.queryByText("VO2 bike intervals")).not.toBeInTheDocument();
    expect(within(selectedDay).getAllByLabelText("Linked activity")).toHaveLength(1);
    expect(within(selectedDay).queryByLabelText("Unlinked activity")).not.toBeInTheDocument();
  });

  it("renders existing weight logs without the quick-add form", () => {
    searchParams = new URLSearchParams("view=week&date=2026-05-20&selected=2026-05-20");
    render(<SakerCalendarPage data={makeCalendarData("week")} />);

    expect(screen.getAllByText(/185 lbs/i).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText("Weight")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add" })).not.toBeInTheDocument();
  });

  it("derives planned, completed, skipped, and missed display states without marking today missed", () => {
    searchParams = new URLSearchParams("view=week&date=2026-05-20&selected=2026-05-20");
    const { container } = render(<SakerCalendarPage data={makeCalendarData("week")} />);

    expect(container.querySelector('[title="VO2 bike intervals - Planned"]')).toBeInTheDocument();
    expect(container.querySelector('[title="Missed strength - Missed"]')).toBeInTheDocument();
    expect(container.querySelector('[title="Skipped mobility - Skipped"]')).toBeInTheDocument();
    expect(container.querySelector('[title="Completed lift - Completed"]')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText(/^Select 2026-05-19/));

    expect(screen.getAllByText("Missed strength").length).toBeGreaterThan(0);
    expect(screen.getByText("Missed")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /edit in builder/i })).toHaveAttribute("href", "/builder");
  });

  it("hides loaded source diagnostics and warns on source errors", () => {
    searchParams = new URLSearchParams("view=week&date=2026-05-20&selected=2026-05-20");
    const loadedData = makeCalendarData("week");
    render(<SakerCalendarPage data={loadedData} />);

    expect(screen.queryByText(/Plan Loaded/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Planned Loaded/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Actuals Loaded/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Weight Loaded/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Calendar data is partially unavailable/i)).not.toBeInTheDocument();
  });

  it("renders a compact warning when calendar sources fail", () => {
    searchParams = new URLSearchParams("view=week&date=2026-05-20&selected=2026-05-20");
    const data = makeCalendarData("week");
    data.sourceStatus.completedActivities = "error";

    render(<SakerCalendarPage data={data} />);

    expect(screen.getByText(/Calendar data is partially unavailable/i)).toBeInTheDocument();
    expect(screen.getByText(/Completed activity/i)).toBeInTheDocument();
  });

  it("offers move, swap and mark-done for an open session, and nothing for a done one", () => {
    searchParams = new URLSearchParams("view=week&date=2026-05-20&selected=2026-05-20");
    render(<SakerCalendarPage data={makeCalendarData("week")} />);

    // Today's open session: all three, with the other open session in view as a swap choice.
    const move = screen.getByLabelText("Move to");
    expect(move).toHaveValue("2026-05-20");
    const swap = screen.getByLabelText("Swap days with");
    const choices = within(swap).getAllByRole("option").map((option) => option.textContent);
    expect(choices.some((text) => text?.includes("Missed strength"))).toBe(true);
    expect(choices.some((text) => text?.includes("Completed lift") || text?.includes("Skipped mobility"))).toBe(false);
    expect(screen.getByRole("button", { name: "Mark done" })).toBeInTheDocument();

    // Marking done asks first.
    fireEvent.click(screen.getByRole("button", { name: "Mark done" }));
    expect(screen.getByRole("button", { name: "Yes, mark done" })).toBeInTheDocument();
    expect(screen.getByText(/cannot be undone here/)).toBeInTheDocument();

    // A completed session offers no changes.
    fireEvent.click(screen.getByLabelText(/^Select 2026-05-22/));
    expect(screen.queryByLabelText("Move to")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark done" })).not.toBeInTheDocument();
  });

  it("after a move, follows the session, bringing another week into view", async () => {
    searchParams = new URLSearchParams("view=week&date=2026-05-20&selected=2026-05-20");
    mocks.replace.mockClear();
    render(<SakerCalendarPage data={makeCalendarData("week")} />);

    fireEvent.change(screen.getByLabelText("Move to"), { target: { value: "2026-06-02" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Move" }));
    });

    await waitFor(() =>
      expect(mocks.replace).toHaveBeenCalledWith("/calendar?view=week&date=2026-06-02&selected=2026-06-02", { scroll: false }),
    );
    expect(screen.getByText("Moved.")).toBeInTheDocument();
  });

  it("does not offer mark-done before the session's day", () => {
    searchParams = new URLSearchParams("view=week&date=2026-05-20&selected=2026-05-20");
    const data = makeCalendarData("week");
    data.plannedItems[2] = { ...data.plannedItems[2], id: "planned:500:2026-05-23", date: "2026-05-23" };
    data.selectedDate = "2026-05-23";
    render(<SakerCalendarPage data={data} />);

    expect(screen.getByLabelText("Move to")).toHaveValue("2026-05-23");
    expect(screen.queryByRole("button", { name: "Mark done" })).not.toBeInTheDocument();
  });

  it("renders the empty active-plan state", () => {
    const data = makeCalendarData("plan");
    data.activePlan = {
      id: null,
      title: "No active plan",
      description: null,
      startDate: null,
      endDate: null,
      currentPhase: null,
      totalWeeks: null,
      currentWeek: null,
      phaseBlocks: [],
      source: "empty",
    };
    data.plannedItems = [];
    data.recoveryItems = [];

    render(<SakerCalendarPage data={data} />);

    expect(screen.getByText(/No active plan on the calendar/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open Builder/i })).toHaveAttribute("href", "/builder");
  });
});
