import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dragEndHandlers: Array<((event: { active: { id: string }; over: { id: string } | null }) => void) | undefined> = [];

vi.mock("@dnd-kit/core", () => ({
  DndContext: ({ children, onDragEnd }: { children: any; onDragEnd?: (event: { active: { id: string }; over: { id: string } | null }) => void }) => {
    dragEndHandlers.push(onDragEnd);
    return <div>{children}</div>;
  },
  PointerSensor: function PointerSensor() { return null; },
  KeyboardSensor: function KeyboardSensor() { return null; },
  closestCenter: () => null,
  useSensor: () => ({}),
  useSensors: (...sensors: unknown[]) => sensors,
}));

vi.mock("@dnd-kit/sortable", () => ({
  SortableContext: ({ children }: { children: any }) => <div>{children}</div>,
  arrayMove: <T,>(items: T[], fromIndex: number, toIndex: number) => {
    const next = [...items];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    return next;
  },
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => undefined,
    transform: null,
    transition: null,
    isDragging: false,
  }),
  verticalListSortingStrategy: {},
  sortableKeyboardCoordinates: () => undefined,
}));

vi.mock("@dnd-kit/utilities", () => ({
  CSS: {
    Transform: {
      toString: () => undefined,
    },
  },
}));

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
  usePreferredWeightUnit: () => "kg",
}));

vi.mock("@/builder/store", () => ({
  useBuilderStore: (selector: (state: typeof storeState) => unknown) => selector(storeState),
}));

vi.mock("@/builder/supabaseClient", () => ({
  supabase: {},
}));

describe("ExerciseBuilder set reordering", () => {
  beforeEach(() => {
    dragEndHandlers.length = 0;
    setExerciseSelectionMock.mockReset();
    setExerciseSelectionsMock.mockReset();
  });

  it("reorders sets within an exercise and preserves the serialized set markers", () => {
    const onChange = vi.fn();

    render(
      <ExerciseBuilder
        sessionId="session-1"
        protocol="Bench Press: 5 @ bar (warm-up), 8 @ 60kg, 10 @ 60kg [Rest: 120s]"
        onChange={onChange}
      />,
    );

    act(() => {
      dragEndHandlers.at(-1)?.({
        active: { id: "exercise-0-set-0" },
        over: { id: "exercise-0-set-1" },
      });
    });

    expect(onChange).toHaveBeenLastCalledWith(
      "Bench Press: 8 @ 60kg, 5 @ bar (warm-up), 10 @ 60kg [Rest: 120s]",
    );
  });
});
