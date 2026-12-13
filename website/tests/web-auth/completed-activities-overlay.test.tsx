import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import BuilderCanvas from "@/builder/BuilderCanvas";
import BuilderHeader from "@/builder/BuilderHeader";
import { useBuilderStore } from "@/builder/store";

const authState = vi.hoisted(() => ({
  user: { id: "user-1", email: "user@example.com" } as null | { id: string; email: string },
}));
const fromMock = vi.hoisted(() => vi.fn());
const rpcMock = vi.hoisted(() => vi.fn());

vi.mock("@dnd-kit/core", () => ({
  useDroppable: () => ({
    isOver: false,
    setNodeRef: vi.fn(),
  }),
}));

vi.mock("@/builder/useAuth", () => ({
  useAuth: () => ({
    user: authState.user,
    loading: false,
    signOut: vi.fn(),
    authError: "",
    isConfigured: true,
    signInWithEmail: vi.fn(),
  }),
}));

vi.mock("@/builder/supabaseClient", () => ({
  supabase: {
    from: (...args: any[]) => fromMock(...args),
    rpc: (...args: any[]) => rpcMock(...args),
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: vi.fn(),
    refresh: vi.fn(),
    push: vi.fn(),
  }),
  usePathname: () => "/builder",
  useSearchParams: () => new URLSearchParams(),
}));

type FakeRow = Record<string, any>;

const fakeTables: Record<string, FakeRow[]> = {};

function createQuery(table: string) {
  const filters: Array<{ type: "eq" | "gte" | "in"; column: string; value: any }> = [];
  let orderColumn: string | null = null;
  let orderAscending = true;
  let rowLimit: number | null = null;
  const query: any = {
    select: vi.fn(() => query),
    eq: vi.fn((column: string, value: any) => {
      filters.push({ type: "eq", column, value });
      return query;
    }),
    gte: vi.fn((column: string, value: any) => {
      filters.push({ type: "gte", column, value });
      return query;
    }),
    in: vi.fn((column: string, value: any[]) => {
      filters.push({ type: "in", column, value });
      return query;
    }),
    order: vi.fn((column: string, options?: { ascending?: boolean }) => {
      orderColumn = column;
      orderAscending = options?.ascending !== false;
      return query;
    }),
    limit: vi.fn((value: number) => {
      rowLimit = value;
      return query;
    }),
    maybeSingle: vi.fn(async () => ({ data: null, error: null })),
    then: (resolve: (value: any) => any, reject?: (reason: any) => any) => {
      try {
        return Promise.resolve(resolve(executeQuery()));
      } catch (error) {
        return reject ? Promise.resolve(reject(error)) : Promise.reject(error);
      }
    },
  };

  function executeQuery() {
    let rows = [...(fakeTables[table] ?? [])].filter((row) =>
      filters.every((filter) => {
        if (filter.type === "eq") {
          return row[filter.column] === filter.value;
        }
        if (filter.type === "in") {
          return filter.value.includes(row[filter.column]);
        }
        return String(row[filter.column] ?? "") >= String(filter.value);
      }),
    );

    if (orderColumn) {
      const column = orderColumn;
      const direction = orderAscending ? 1 : -1;
      rows = rows.sort((left, right) =>
        String(left[column] ?? "").localeCompare(String(right[column] ?? "")) * direction,
      );
    }

    if (rowLimit != null) {
      rows = rows.slice(0, rowLimit);
    }

    return { data: rows.map((row) => ({ ...row })), error: null };
  }

  return query;
}

function renderBuilder() {
  return render(
    <>
      <BuilderHeader />
      <BuilderCanvas />
    </>,
  );
}

function seedPlanState() {
  useBuilderStore.setState({
    name: "Plan",
    description: "",
    sessions: [
      {
        id: "planned-strength",
        date: "1",
        week: 1,
        phase: "Base",
        type: "strength",
        duration: 60,
        exercise: "Upper Strength",
        protocol: "",
        notes: "",
        sessionTypeKey: "strength.full_body",
        sessionTypeLabel: "Strength: Full Body",
      },
      {
        id: "planned-run",
        date: "4",
        week: 1,
        phase: "Base",
        type: "run",
        duration: 30,
        exercise: "Scheduled Run",
        protocol: "",
        notes: "",
        sessionTypeKey: "run.easy",
        sessionTypeLabel: "Cardio: Easy Run",
      },
      {
        id: "planned-bike",
        date: "3",
        week: 1,
        phase: "Base",
        type: "bike",
        duration: 45,
        exercise: "Bike Workout",
        protocol: "",
        notes: "",
        sessionTypeKey: "bike.endurance",
        sessionTypeLabel: "Cardio: Bike",
      },
    ],
    weekCount: 1,
    selectedSessionId: null,
    planStartDate: "2026-04-10",
    planTimezone: "UTC",
    loadedDeviceSessionIdentityByBuilderSessionId: {
      "planned-strength": { originalPlanSessionId: 500 },
    },
    completedActivitiesEnabled: false,
    completedActivitiesLoading: false,
    completedActivities: [],
    completedActivityLinksBySessionId: {},
  });
}

describe("completed activities planner overlay", () => {
  beforeEach(() => {
    authState.user = { id: "user-1", email: "user@example.com" };
    useBuilderStore.getState().reset();
    seedPlanState();
    fromMock.mockReset();
    rpcMock.mockReset();
    rpcMock.mockResolvedValue({ data: {}, error: null });
    fromMock.mockImplementation((table: string) => createQuery(table));
    fakeTables.workout_sessions = [
      {
        id: 1,
        user_id: "user-1",
        status: "completed",
        planned_workout_id: 41,
        started_from_plan_session_id: 500,
        started_at: "2026-04-10T14:00:00.000Z",
        completed_at: "2026-04-10T15:00:00.000Z",
        session_type_label: "Strength: Full Body",
        start_snapshot: { display: { name: "Upper Strength" }, sessionTypeLabel: "Strength: Full Body" },
        summary: { calories: 240, avg_hr: 120 },
        execution_data: { blocks: [{ title: "Upper block" }] },
      },
      {
        id: 2,
        user_id: "user-1",
        status: "completed",
        completed_at: "2026-04-09T15:00:00.000Z",
        session_type_label: "Strength: Full Body",
        start_snapshot: { display: { name: "Old Strength" }, sessionTypeLabel: "Strength: Full Body" },
      },
    ];
    fakeTables.workouts = [
      {
        id: "lift-1",
        user_id: "user-1",
        planned_workout_id: 42,
        name: "Lift Log",
        logged_at: "2026-04-10T18:00:00.000Z",
        duration_seconds: 3000,
        notes: "Actual lift notes",
      },
    ];
    fakeTables.planned_workouts = [
      {
        id: 41,
        user_id: "user-1",
        plan_session_id: 500,
      },
      {
        id: 42,
        user_id: "user-1",
        plan_session_id: 501,
        completed_workout_id: "lift-1",
      },
      {
        id: 43,
        user_id: "user-1",
        plan_session_id: 502,
        completed_health_activity_id: "run-1",
      },
    ];
    fakeTables.workout_exercises = [
      {
        id: "exercise-1",
        user_id: "user-1",
        workout_id: "lift-1",
        exercise_id: "bench-press",
        order_index: 0,
        notes: "Paused",
      },
    ];
    fakeTables.exercise_sets = [
      {
        workout_exercise_id: "exercise-1",
        set_number: 1,
        reps: 5,
        weight_kg: 100,
        rpe: 8,
        is_completed: true,
        set_type: "working",
        logged_at: "2026-04-10T18:15:00.000Z",
      },
    ];
    fakeTables.exercises = [
      {
        id: "bench-press",
        canonical_name: "Bench Press",
        variation: "Base",
        equipment: "Barbell",
      },
    ];
    fakeTables.user_exercises = [];
    fakeTables.health_activities = [
      {
        id: "run-1",
        user_id: "user-1",
        activity_type: "run",
        name: "Easy Run",
        start_time: "2026-04-11T13:00:00.000Z",
        duration_seconds: 1800,
        distance_m: 5000,
      },
      {
        id: "sauna-1",
        user_id: "user-1",
        activity_type: "sauna",
        name: "Sauna",
        start_time: "2026-04-11T15:00:00.000Z",
        duration_seconds: 1200,
      },
      {
        id: "old-run",
        user_id: "user-1",
        activity_type: "run",
        name: "Old Run",
        start_time: "2026-04-09T13:00:00.000Z",
      },
    ];
    Element.prototype.scrollIntoView = vi.fn();
  });

  it("shows the completed toggle to signed-in users without a date picker", () => {
    render(<BuilderHeader />);

    expect(screen.getByRole("button", { name: /completed/i })).toBeInTheDocument();
    expect(screen.queryByLabelText(/completed activity start date/i)).not.toBeInTheDocument();
  });

  it("fetches completed activities and renders them on matching planner days", async () => {
    renderBuilder();

    fireEvent.click(screen.getByRole("button", { name: /completed/i }));

    expect(await screen.findByText("Upper Strength")).toBeInTheDocument();
    const plannedUpperLabel = screen.getAllByText("Upper Strength").find((element) =>
      element.closest("[data-session-card]"),
    );
    expect(plannedUpperLabel?.closest("[data-session-card]")?.parentElement).toHaveTextContent("Matched");

    for (const group of await screen.findAllByRole("button", { name: /completed activit/i })) {
      fireEvent.click(group);
    }

    expect(await screen.findByText("Lift Log")).toBeInTheDocument();
    expect(await screen.findByText("Easy Run")).toBeInTheDocument();
    expect(await screen.findByText("Sauna")).toBeInTheDocument();
    expect(screen.getByText("Matched")).toBeInTheDocument();
    expect(screen.getAllByText("Completed").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Missed").length).toBeGreaterThan(0);
    expect(screen.queryByText("Old Strength")).not.toBeInTheDocument();
    expect(screen.queryByText("Old Run")).not.toBeInTheDocument();
    expect(fromMock).toHaveBeenCalledWith("workout_sessions");
    expect(fromMock).toHaveBeenCalledWith("workouts");
    expect(fromMock).toHaveBeenCalledWith("health_activities");
    expect(fromMock).toHaveBeenCalledWith("workout_exercises");
    expect(fromMock).toHaveBeenCalledWith("exercise_sets");
  });

  it("opens completed activities in a view-only actual activity modal", async () => {
    renderBuilder();

    fireEvent.click(screen.getByRole("button", { name: /completed/i }));
    for (const group of await screen.findAllByRole("button", { name: /completed activit/i })) {
      fireEvent.click(group);
    }

    const liftButtons = await screen.findAllByRole("button", { name: /Lift Log/i });
    fireEvent.click(liftButtons.find((button) => button.getAttribute("title")?.includes("View actual")) ?? liftButtons[0]);

    const activityDialog = await screen.findByRole("dialog", { name: /actual activity details/i });
    expect(activityDialog).toBeInTheDocument();
    expect(screen.getByText("Actual Activity")).toBeInTheDocument();
    expect(screen.getByText("View only")).toBeInTheDocument();
    expect(screen.getByText("Bench Press")).toBeInTheDocument();
    expect(screen.getByText(/Set 1 · 5 reps · 100 kg · RPE 8/i)).toBeInTheDocument();
    // Planner session cards have their own delete buttons; the activity view has none.
    expect(within(activityDialog).queryByRole("button", { name: /delete/i })).not.toBeInTheDocument();
  });

  it("matches health activities through planned workout completion links", async () => {
    useBuilderStore.setState((state) => ({
      sessions: state.sessions.map((session) =>
        session.id === "planned-run"
          ? { ...session, date: "2", week: 1 }
          : session,
      ),
      loadedDeviceSessionIdentityByBuilderSessionId: {
        ...state.loadedDeviceSessionIdentityByBuilderSessionId,
        "planned-run": {
          originalPlanSessionId: 502,
          originalPlannedWorkoutId: 43,
        },
      },
    }));

    renderBuilder();

    fireEvent.click(screen.getByRole("button", { name: /completed/i }));

    expect(await screen.findByText("Easy Run")).toBeInTheDocument();
    const plannedRunLabel = screen.getAllByText("Scheduled Run").find((element) =>
      element.closest("[data-session-card]"),
    );
    expect(plannedRunLabel?.closest("[data-session-card]")?.parentElement).toHaveTextContent("Matched");
  });

  it("asks to link matching completed activity when a scheduled session is dragged onto that day", async () => {
    renderBuilder();

    fireEvent.click(screen.getByRole("button", { name: /completed/i }));
    expect(await screen.findByRole("button", { name: /2 completed activities/i })).toBeInTheDocument();

    const dataTransfer = {
      setData: vi.fn(),
      getData: vi.fn(() => "planned-run"),
      effectAllowed: "",
      dropEffect: "",
    };
    fireEvent.dragStart(screen.getByText("Scheduled Run"), { dataTransfer });
    fireEvent.drop(document.querySelector('[data-planner-day="2"]') as Element, { dataTransfer });

    expect(await screen.findByText("Link completed activity?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /link activity/i }));

    expect(useBuilderStore.getState().completedActivityLinksBySessionId["planned-run"]).toBe("health:run-1");
  });

  it("blocks the overlay when there is no loaded plan start date", async () => {
    useBuilderStore.setState({ planStartDate: null });

    render(<BuilderHeader />);

    fireEvent.click(screen.getByRole("button", { name: /completed/i }));

    expect(await screen.findByText("Load a device plan before showing completed activities.")).toBeInTheDocument();
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("labels every loaded plan week with calendar dates derived from its start date", () => {
    useBuilderStore.setState({ weekCount: 2 });

    render(<BuilderCanvas />);

    const dayOne = document.querySelector('[data-plan-date-label="1"]');
    expect(dayOne).toHaveAttribute("datetime", "2026-04-10");
    expect(dayOne).toHaveTextContent("Fri");
    expect(dayOne).toHaveTextContent("Apr 10");

    const dayEight = document.querySelector('[data-plan-date-label="8"]');
    expect(dayEight).toHaveAttribute("datetime", "2026-04-17");
    expect(dayEight).toHaveTextContent("Fri");
    expect(dayEight).toHaveTextContent("Apr 17");
  });

  it("does not show made-up weekday headers for a plan without a start date", () => {
    useBuilderStore.setState({ planStartDate: null });

    render(<BuilderCanvas />);

    expect(document.querySelector("[data-plan-date-label]")).not.toBeInTheDocument();
    expect(screen.queryByText("Mon")).not.toBeInTheDocument();
  });
});
