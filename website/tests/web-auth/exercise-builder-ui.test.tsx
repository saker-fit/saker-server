import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ExerciseBuilder from "@/builder/ExerciseBuilder";

const setExerciseSelectionMock = vi.fn();
const setExerciseSelectionsMock = vi.fn();
const preferredWeightUnitMock = vi.fn<() => "kg" | "lbs">();

const storeState = {
  exerciseSelectionsBySession: {},
  setExerciseSelection: setExerciseSelectionMock,
  setExerciseSelections: setExerciseSelectionsMock,
};

vi.mock("@/builder/useAuth", () => ({
  useAuth: () => ({ user: null }),
}));

vi.mock("@/builder/usePreferredWeightUnit", () => ({
  usePreferredWeightUnit: () => preferredWeightUnitMock(),
}));

vi.mock("@/builder/store", () => ({
  useBuilderStore: (selector: (state: typeof storeState) => unknown) => selector(storeState),
}));

vi.mock("@/builder/supabaseClient", () => ({
  supabase: {},
}));

describe("ExerciseBuilder UI refresh", () => {
  beforeEach(() => {
    setExerciseSelectionMock.mockReset();
    setExerciseSelectionsMock.mockReset();
    preferredWeightUnitMock.mockReset();
    preferredWeightUnitMock.mockReturnValue("kg");
  });

  it("renders the weight column label using the preferred unit", () => {
    const { rerender } = render(
      <ExerciseBuilder
        sessionId="session-1"
        protocol="Bench Press: 8 @ 60kg [Rest: 120s]"
        onChange={() => undefined}
      />,
    );

    expect(screen.getByText("Weight (kg)")).toBeInTheDocument();

    preferredWeightUnitMock.mockReturnValue("lbs");

    rerender(
      <ExerciseBuilder
        sessionId="session-1"
        protocol="Bench Press: 8 @ 60kg [Rest: 120s]"
        onChange={() => undefined}
      />,
    );

    expect(screen.getByText("Weight (lbs)")).toBeInTheDocument();
  });

  it("renders full exercise names in the editor without truncate styling", () => {
    render(
      <ExerciseBuilder
        sessionId="session-1"
        protocol="Rear Foot Elevated Split Squat With Long Descriptive Name: 8 @ 60kg [Rest: 120s]"
        onChange={() => undefined}
      />,
    );

    const title = screen.getByText("Rear Foot Elevated Split Squat With Long Descriptive Name");
    expect(title).toBeInTheDocument();
    expect(title.className).not.toContain("truncate");
  });

  it("opens the set type picker from the set badge and serializes selected markers", () => {
    const handleChange = vi.fn();

    render(
      <ExerciseBuilder
        sessionId="session-1"
        protocol="Bench Press: 8 @ 60kg [Rest: 120s]"
        onChange={handleChange}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Set type: Working Set" }));

    expect(screen.getByRole("menuitem", { name: /Warm-up/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Drop Set/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Failure/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("menuitem", { name: /Drop Set/i }));

    expect(handleChange).toHaveBeenLastCalledWith(
      "Bench Press: 8 @ 60kg (drop set) [Rest: 120s]",
    );
  });

  it("defaults newly added sets to working set even when the previous set is non-working", () => {
    const handleChange = vi.fn();

    render(
      <ExerciseBuilder
        sessionId="session-1"
        protocol="Bench Press: 8 @ 60kg (warm-up) [Rest: 120s]"
        onChange={handleChange}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /add set/i }));

    expect(handleChange).toHaveBeenLastCalledWith(
      "Bench Press: 8 @ 60kg (warm-up), 8 @ 60kg [Rest: 120s]",
    );
  });

  it("renders per-set effort inputs for rep exercises when the session effort mode is enabled", () => {
    const handleChange = vi.fn();

    render(
      <ExerciseBuilder
        sessionId="session-1"
        protocol="Bench Press: 8 @ 60kg RPE 7 [Rest: 120s]"
        onChange={handleChange}
        sessionEffortMode="rpe"
      />,
    );

    expect(screen.getAllByTitle("RPE")).toHaveLength(1);
    fireEvent.change(screen.getByTitle("RPE"), { target: { value: "8.5" } });
    expect(handleChange).toHaveBeenLastCalledWith("Bench Press: 8 @ 60kg RPE 8.5 [Rest: 120s]");
  });

  it("renders exercise notes above the set column headers", () => {
    render(
      <ExerciseBuilder
        sessionId="session-1"
        protocol="Bench Press: 8 @ 60kg [Rest: 120s] — Pause the first rep"
        onChange={() => undefined}
      />,
    );

    const notesInput = screen.getByDisplayValue("Pause the first rep");
    const repsHeader = screen.getByText("Reps");
    expect(notesInput.compareDocumentPosition(repsHeader) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("renders rest in minutes and seconds format", () => {
    render(
      <ExerciseBuilder
        sessionId="session-1"
        protocol="Bench Press: 8 @ 60kg [Rest: 150s]"
        onChange={() => undefined}
      />,
    );

    expect(screen.getByTitle("Rest (mm:ss)")).toHaveValue("02:30");
  });

  it("renders long reps, weight, effort, and rest values in readable controls", () => {
    render(
      <ExerciseBuilder
        sessionId="session-1"
        protocol="Deadlift: 123456 @ 1234.5kg RPE 10.5 [Rest: 5999s]"
        onChange={() => undefined}
        sessionEffortMode="rpe"
      />,
    );

    const repsInput = screen.getByTitle("Reps");
    expect(repsInput).toHaveValue("123456");
    expect(repsInput.className).toContain("w-28");
    expect(repsInput.className).toContain("text-base");
    expect(repsInput.className).toContain("tabular-nums");

    const weightInput = screen.getByTitle("Weight (kg)");
    expect(weightInput).toHaveValue("1234.5");
    expect(weightInput.className).toContain("w-36");
    expect(weightInput.className).toContain("text-base");
    expect(weightInput.className).toContain("tabular-nums");

    const effortInput = screen.getByTitle("RPE");
    expect(effortInput).toHaveValue("10.5");
    expect(effortInput.className).toContain("w-28");

    const restInput = screen.getByTitle("Rest (mm:ss)");
    expect(restInput).toHaveValue("99:59");
    expect(restInput.className).toContain("w-32");
    expect(restInput.className).toContain("tabular-nums");
  });
});
