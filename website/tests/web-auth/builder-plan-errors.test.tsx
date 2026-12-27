import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import BuilderHeader from "@/builder/BuilderHeader";
import { PREMADE_TEMPLATES } from "@/builder/premadeTemplates";
import { useBuilderStore } from "@/builder/store";
import { buildApprovedExerciseCatalog } from "@/lib/exercises/approvedCatalog";

const loadApprovedExerciseCatalogMock = vi.hoisted(() => vi.fn());
const fetchMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/exercises/approvedCatalog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/exercises/approvedCatalog")>();
  return {
    ...actual,
    loadApprovedExerciseCatalog: loadApprovedExerciseCatalogMock,
  };
});

vi.mock("@/builder/useAuth", () => ({
  useAuth: () => ({
    user: { id: "user-1", email: "user@example.com" },
    loading: false,
    signOut: vi.fn(),
    authError: "",
    isConfigured: true,
    signInWithEmail: vi.fn(),
  }),
}));

vi.mock("@/builder/supabaseClient", () => ({
  supabase: {
    from: vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    })),
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: vi.fn(),
    refresh: vi.fn(),
  }),
  usePathname: () => "/builder",
  useSearchParams: () => new URLSearchParams(),
}));

function seedInvalidRpePlan() {
  useBuilderStore.setState({
    name: "Invalid Strength Plan",
    description: "Validation test",
    sessions: [
      {
        id: "session-1",
        date: "1",
        week: 1,
        phase: "Base",
        type: "Strength: Full Body",
        duration: 60,
        exercise: "Full Body",
        protocol: "Bench Press: 8 @ 185lb RPE 11 [Rest: 120s]",
        notes: "",
      },
    ],
    weekCount: 1,
    selectedSessionId: null,
    exerciseSelectionsBySession: {},
    loadedDeviceProgramId: null,
  });
}

function seedInvalidWorkoutStepPlan() {
  useBuilderStore.setState({
    name: "Invalid Run Plan",
    description: "Validation test",
    sessions: [
      {
        id: "session-run",
        date: "1",
        week: 1,
        phase: "Base",
        type: "run",
        workoutFormat: "cardio",
        sessionIntent: "general_fitness",
        sessionTypeKey: "run.easy",
        sessionTypeLabel: "Cardio: Easy Run",
        duration: 45,
        exercise: "Easy Run",
        protocol: "Work: 0:00 @ Z2",
        notes: "",
      },
    ],
    weekCount: 1,
    selectedSessionId: null,
    exerciseSelectionsBySession: {},
    loadedDeviceProgramId: null,
  });
}

describe("Builder plan error review", () => {
  beforeEach(() => {
    useBuilderStore.getState().reset();
    seedInvalidRpePlan();
    loadApprovedExerciseCatalogMock.mockReset();
    loadApprovedExerciseCatalogMock.mockResolvedValue(buildApprovedExerciseCatalog({
      officialExercises: [
        {
          id: "official-bench",
          canonical_name: "Bench Press",
          variation: "Base",
          equipment: "Barbell",
        },
      ],
      userExercises: [],
    }));
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  it("opens current plan errors from the header and can jump to the affected session", async () => {
    render(<BuilderHeader />);

    fireEvent.click(screen.getByRole("button", { name: /errors/i }));

    expect(await screen.findByText("Current Plan Errors")).toBeInTheDocument();
    expect(screen.getByText(/RPE must be between 0 and 10/i)).toBeInTheDocument();
    expect(screen.getByText(/Bench Press .* Set 1/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /open session/i }));

    await waitFor(() => {
      expect(useBuilderStore.getState().selectedSessionId).toBe("session-1");
    });
  });

  it("shows current plan errors instead of publishing when send is clicked", async () => {
    render(<BuilderHeader />);

    fireEvent.click(screen.getByRole("button", { name: /send to device/i }));

    expect(await screen.findByText("Current Plan Errors")).toBeInTheDocument();
    expect(screen.getByText(/RPE must be between 0 and 10/i)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows workout step errors instead of publishing when send is clicked", async () => {
    useBuilderStore.getState().reset();
    seedInvalidWorkoutStepPlan();

    render(<BuilderHeader />);

    fireEvent.click(screen.getByRole("button", { name: /send to device/i }));

    expect(await screen.findByText("Current Plan Errors")).toBeInTheDocument();
    expect(screen.getByText("Workout Step Issues")).toBeInTheDocument();
    expect(screen.getByText(/duration must be greater than zero/i)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not apply a publish response to a workspace another account switched to", async () => {
    useBuilderStore.getState().reset();
    useBuilderStore.getState().setWorkspaceOwner("user-1");
    seedInvalidRpePlan();
    useBuilderStore.setState({
      sessions: useBuilderStore.getState().sessions.map((session) => ({
        ...session,
        protocol: "Bench Press: 8 @ 185lb RPE 8 [Rest: 120s]",
      })),
    });
    let respond!: (value: unknown) => void;
    fetchMock.mockImplementation(() => new Promise((resolve) => { respond = resolve; }));

    render(<BuilderHeader />);
    fireEvent.click(screen.getByRole("button", { name: /send to device/i }));
    fireEvent.click(await screen.findByRole("button", { name: /send to mobile app/i }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    useBuilderStore.getState().setWorkspaceOwner("user-2");
    useBuilderStore.setState({ name: "Second account draft" });
    respond({
      ok: true,
      json: async () => ({ status: "saved", programId: 41, revision: 3, sessionIdentityByClientId: { "session-1": "plan-1" } }),
    });

    expect(await screen.findByText(/your account changed while this plan was sending/i)).toBeInTheDocument();
    const state = useBuilderStore.getState();
    expect(state.workspaceOwner).toBe("user-2");
    expect(state.name).toBe("Second account draft");
    expect(state.loadedDeviceProgramId).toBeNull();
    expect(state.loadedDeviceRevision ?? null).toBeNull();
  });

  it("leaves the person's calorie goal alone when a starter plan is sent, unless they tick the box", async () => {
    const starter = PREMADE_TEMPLATES[0]!.build().nutritionTargets!;
    useBuilderStore.setState({
      nutritionTargets: starter,
      sessions: useBuilderStore.getState().sessions.map((session) => ({ ...session, protocol: "Bench Press: 8 @ 185lb RPE 8 [Rest: 120s]" })),
    });
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({ error: "Not now." }) });
    render(<BuilderHeader />);
    fireEvent.click(screen.getByRole("button", { name: /send to device/i }));
    const box = await screen.findByRole("checkbox", { name: /also replace my calorie targets/i });
    expect(box).not.toBeChecked();
    const send = screen.getByRole("button", { name: /send to mobile app/i });
    fireEvent.click(send);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).not.toHaveProperty("nutritionTargets");

    await waitFor(() => expect(box).toBeEnabled());
    fireEvent.click(box);
    fireEvent.click(send);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body).nutritionTargets).toEqual(starter);
  });

  it("sends calorie targets the person set themselves", async () => {
    const own = { ...Object.values(PREMADE_TEMPLATES[0]!.build().nutritionTargets!)[0]!, tdeeOffset: -137 };
    useBuilderStore.setState({
      nutritionTargets: { "1": own },
      sessions: useBuilderStore.getState().sessions.map((session) => ({ ...session, protocol: "Bench Press: 8 @ 185lb RPE 8 [Rest: 120s]" })),
    });
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({ error: "Not now." }) });
    render(<BuilderHeader />);
    fireEvent.click(screen.getByRole("button", { name: /send to device/i }));
    expect(await screen.findByRole("checkbox", { name: /also replace my calorie targets/i })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /send to mobile app/i }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).nutritionTargets).toEqual({ "1": own });
  });
});
