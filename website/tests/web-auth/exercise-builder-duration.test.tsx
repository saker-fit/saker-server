import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ExerciseBuilder from "@/builder/ExerciseBuilder";

const setExerciseSelectionMock = vi.fn();
const setExerciseSelectionsMock = vi.fn();

const storeState = {
  exerciseSelectionsBySession: {},
  setExerciseSelection: setExerciseSelectionMock,
  setExerciseSelections: setExerciseSelectionsMock,
};

vi.mock("@/builder/useAuth", () => ({
  useAuth: () => ({ user: null }),
}));

vi.mock("@/builder/usePreferredWeightUnit", () => ({
  usePreferredWeightUnit: () => "lbs",
}));

vi.mock("@/builder/store", () => ({
  useBuilderStore: (selector: (state: typeof storeState) => unknown) => selector(storeState),
}));

vi.mock("@/builder/supabaseClient", () => ({
  supabase: {},
}));

describe("ExerciseBuilder duration support", () => {
  beforeEach(() => {
    setExerciseSelectionMock.mockReset();
    setExerciseSelectionsMock.mockReset();
    storeState.exerciseSelectionsBySession = {};
  });

  it("renders time inputs for duration-based exercise rows instead of reps, weight, and RPE", () => {
    render(
      <ExerciseBuilder
        sessionId="session-1"
        protocol="Plank: 0:45, 1:30 [Rest: 30s]"
        onChange={() => undefined}
      />,
    );

    expect(screen.getAllByTitle("Time")).toHaveLength(2);
    expect(screen.queryAllByTitle("Reps")).toHaveLength(0);
    expect(screen.queryAllByTitle(/Weight/)).toHaveLength(0);
    expect(screen.queryAllByTitle("RPE")).toHaveLength(0);
  });

  it("renders long duration set values in wider readable controls", () => {
    render(
      <ExerciseBuilder
        sessionId="session-1"
        protocol="Plank: 999:59 [Rest: 5999s]"
        onChange={() => undefined}
      />,
    );

    const timeInput = screen.getByTitle("Time");
    expect(timeInput).toHaveValue("999:59");
    expect(timeInput.className).toContain("w-32");
    expect(timeInput.className).toContain("text-base");
    expect(timeInput.className).toContain("tabular-nums");

    expect(screen.getByTitle("Rest (mm:ss)")).toHaveValue("99:59");
  });

  it("normalizes edited time input back into protocol text and keeps duration rows editable", () => {
    const onChange = vi.fn();

    render(
      <ExerciseBuilder
        sessionId="session-1"
        protocol="Plank: 0:45, 1:30 [Rest: 30s]"
        onChange={onChange}
      />,
    );

    const firstTimeInput = screen.getAllByTitle("Time")[0];
    fireEvent.focus(firstTimeInput);
    fireEvent.change(firstTimeInput, { target: { value: "130" } });
    expect(firstTimeInput).toHaveValue("130");
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.blur(firstTimeInput, { target: { value: "130" } });
    fireEvent.click(screen.getByRole("button", { name: /add set/i }));

    expect(onChange).toHaveBeenCalledWith("Plank: 1:30, 1:30 [Rest: 30s]");
    expect(onChange).toHaveBeenLastCalledWith("Plank: 1:30, 1:30, 1:30 [Rest: 30s]");
  });

  it("warns when a duration-only selection is still in reps mode and lets the user convert it to time", () => {
    const onChange = vi.fn();
    storeState.exerciseSelectionsBySession = {
      "session-1": [
        {
          lineIndex: 0,
          sourceType: "official",
          sourceId: "official-plank",
          slug: null,
          displayLabel: "Plank",
          equipmentLabel: "Bodyweight",
          deterministicLabel: "Plank — Bodyweight",
          loggedMetrics: ["time"],
          canonical_name: "Plank",
          variation: null,
          position: null,
          grip: null,
          equipment: "Bodyweight",
        },
      ],
    };

    render(
      <ExerciseBuilder
        sessionId="session-1"
        protocol="Plank: 30, 30, 30 [Rest: 30s]"
        onChange={onChange}
      />,
    );

    expect(screen.getByText(/This exercise is duration-only\./i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Time" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /convert to time/i }));

    expect(onChange).toHaveBeenLastCalledWith("Plank: 0:00, 0:00, 0:00 [Rest: 30s]");
    expect(screen.getAllByTitle("Time")).toHaveLength(3);
    expect(screen.queryAllByTitle("Reps")).toHaveLength(0);
    expect(screen.queryAllByTitle(/Weight/)).toHaveLength(0);
    expect(screen.queryAllByTitle("RPE")).toHaveLength(0);
  });
});
