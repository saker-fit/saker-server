import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionEditor } from "@/builder/SessionEditor";
import { useBuilderStore } from "@/builder/store";
import type { Session } from "@/builder/types";

vi.mock("@/builder/ExerciseBuilder", () => ({
  default: ({ protocol, sessionEffortMode }: { protocol: string; sessionEffortMode?: string }) => (
    <div data-testid="exercise-builder" data-effort-mode={sessionEffortMode}>{protocol}</div>
  ),
}));

vi.mock("@/builder/IntervalBuilder", () => ({
  default: () => <div data-testid="interval-builder" />,
}));

vi.mock("@/builder/useAuth", () => ({
  useAuth: () => ({
    user: null,
    loading: false,
    signInWithEmail: vi.fn(),
    signOut: vi.fn(),
    authError: null,
    isConfigured: false,
  }),
}));

vi.mock("@/builder/usePreferredWeightUnit", () => ({
  usePreferredWeightUnit: () => "lbs",
}));

vi.mock("@/builder/supabaseClient", () => ({
  supabase: {},
}));

const buildSession = (overrides?: Partial<Session>): Session => ({
  id: "session-1",
  date: "1",
  week: 1,
  phase: "Base",
  type: "strength",
  duration: 60,
  exercise: "Strength",
  protocol: "",
  notes: "",
  sessionTypeKey: "strength.full_body",
  sessionTypeLabel: "Strength: Full Body",
  workoutFormat: "strength_lift",
  sessionIntent: "strength",
  ...overrides,
});

describe("session editor title editing", () => {
  afterEach(() => {
    useBuilderStore.getState().reset();
  });

  function renderEditor({
    sessions = [buildSession()],
    selectedSessionId = "session-1",
  }: {
    sessions?: Session[];
    selectedSessionId?: string | null;
  } = {}) {
    useBuilderStore.setState({
      sessions,
      selectedSessionId,
    });

    return render(<SessionEditor />);
  }

  it("renders as a full-window editor shell and lets the user edit the session title", () => {
    renderEditor();

    expect(screen.getByRole("dialog", { name: "Edit Session" })).toBeInTheDocument();
    expect(screen.getByTestId("session-editor-shell")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();

    const titleInput = screen.getByPlaceholderText("Session title");
    fireEvent.change(titleInput, { target: { value: "Custom Full Body A" } });

    expect(screen.getByDisplayValue("Custom Full Body A")).toBeInTheDocument();
    expect(useBuilderStore.getState().sessions[0]?.exercise).toBe("Custom Full Body A");
  });

  it("preserves live edits while switching between sessions from the rail", () => {
    renderEditor({
      sessions: [
        buildSession(),
        buildSession({
          id: "session-2",
          date: "2",
          exercise: "Easy Run",
          type: "run",
          duration: 45,
          workoutFormat: "cardio",
          sessionIntent: "general_fitness",
          sessionTypeKey: "run.easy",
          sessionTypeLabel: "Cardio: Easy Run",
        }),
      ],
    });

    fireEvent.change(screen.getByPlaceholderText("Session title"), {
      target: { value: "Custom Full Body A" },
    });

    fireEvent.click(screen.getAllByRole("button", { name: /Day 2/i })[0]);

    expect(screen.getByDisplayValue("Easy Run")).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("button", { name: /Day 1/i })[0]);

    expect(screen.getByDisplayValue("Custom Full Body A")).toBeInTheDocument();
    expect(useBuilderStore.getState().sessions[0]?.exercise).toBe("Custom Full Body A");
  });

  it("does not close from outer clicks and only closes through explicit controls", () => {
    renderEditor();

    fireEvent.click(screen.getByTestId("session-editor-shell"));

    expect(useBuilderStore.getState().selectedSessionId).toBe("session-1");
    expect(screen.getByRole("dialog", { name: "Edit Session" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Done" }));

    expect(useBuilderStore.getState().selectedSessionId).toBeNull();
  });

  it("closes on escape", () => {
    renderEditor();

    fireEvent.keyDown(document, { key: "Escape" });

    expect(useBuilderStore.getState().selectedSessionId).toBeNull();
  });

  it("preserves a custom title when the type changes", () => {
    renderEditor({
      sessions: [buildSession({ exercise: "Custom Push A" })],
    });

    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "run" } });

    const session = useBuilderStore.getState().sessions[0];
    expect(session?.type).toBe("run");
    expect(session?.exercise).toBe("Custom Push A");
  });

  it("auto-updates the title when it still matches the previous default", () => {
    renderEditor({
      sessions: [buildSession({ exercise: "Strength" })],
    });

    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "run" } });

    const session = useBuilderStore.getState().sessions[0];
    expect(session?.type).toBe("run");
    expect(session?.exercise).toBe("Run");
  });

  it("keeps active recovery guidance-only with no exercise session mode", () => {
    renderEditor({
      sessions: [buildSession({
        type: "rest",
        exercise: "Active Recovery",
        protocol: "Work: 30 min @ Z1\nhttps://example.com/recovery",
        sessionTypeKey: "recovery.active",
        sessionTypeLabel: "Recovery: Active",
        workoutFormat: "rest",
        sessionIntent: "recovery_active",
      })],
    });

    const session = useBuilderStore.getState().sessions[0];
    expect(session?.workoutFormat).toBe("rest");
    expect(screen.queryByRole("button", { name: "Exercise Session" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("exercise-builder")).not.toBeInTheDocument();
    expect(screen.getByText("Guidance")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "https://example.com/recovery" })).toHaveAttribute(
      "href",
      "https://example.com/recovery",
    );
  });

  it("shows calculated auto duration and allows switching to manual input", () => {
    renderEditor({
      sessions: [buildSession({
        duration: 0,
        durationMode: "auto",
        protocol: "Work: 1mi @ 8:00/mi",
        type: "run",
        workoutFormat: "cardio",
        sessionIntent: "general_fitness",
        sessionTypeKey: "run.easy",
        sessionTypeLabel: "Cardio: Easy Run",
      })],
    });

    expect(screen.getByText("Calculated Duration")).toBeInTheDocument();
    expect(screen.getByText("8 min")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Manual" }));

    expect(useBuilderStore.getState().sessions[0]?.durationMode).toBe("manual");
    expect(screen.getByRole("spinbutton")).toBeInTheDocument();
  });

  it("applies the effort type at the session level for structured exercise editing", () => {
    renderEditor({
      sessions: [buildSession({
        protocol: "Bench Press: 8 @ 185lb RPE 7\nIncline Press: 10 @ 135lb RPE 8 [Rest: 90s]",
      })],
    });

    expect(screen.getByRole("button", { name: "RPE" })).toBeInTheDocument();
    expect(screen.getByTestId("exercise-builder")).toHaveAttribute("data-effort-mode", "rpe");

    fireEvent.click(screen.getByRole("button", { name: "RIR" }));

    expect(useBuilderStore.getState().sessions[0]?.protocol).toBe(
      "Bench Press: 8 @ 185lb RIR 7 [Rest: 90s]\nIncline Press: 10 @ 135lb RIR 8 [Rest: 90s]",
    );
    expect(useBuilderStore.getState().sessions[0]?.effortMode).toBe("rir");

    fireEvent.click(screen.getByRole("button", { name: "OFF" }));
    expect(useBuilderStore.getState().sessions[0]?.effortMode).toBe("off");

    fireEvent.click(screen.getByRole("button", { name: "RPE" }));
    expect(useBuilderStore.getState().sessions[0]?.effortMode).toBe("rpe");
  });
});
