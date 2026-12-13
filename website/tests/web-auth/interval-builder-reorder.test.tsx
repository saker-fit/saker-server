import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dragEndHandlers: Array<((event: { active: { id: string }; over: { id: string } | null }) => void) | undefined> = [];
const sortableItemGroups: string[][] = [];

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
  SortableContext: ({ children, items }: { children: any; items: string[] }) => {
    sortableItemGroups.push(items);
    return <div>{children}</div>;
  },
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

import IntervalBuilder from "@/builder/IntervalBuilder";

describe("IntervalBuilder block reordering", () => {
  beforeEach(() => {
    dragEndHandlers.length = 0;
    sortableItemGroups.length = 0;
  });

  it("reorders top-level bike blocks and serializes the new order", () => {
    const onChange = vi.fn();

    render(
      <IntervalBuilder
        sport="bike"
        protocol={[
          "Warmup: 5:00 @ Z1",
          "Work: 10:00 @ 90% FTP",
          "Recovery: 3:00 @ Easy",
        ].join("\n")}
        onChange={onChange}
      />,
    );

    const itemIds = sortableItemGroups.at(-1);
    expect(itemIds).toHaveLength(3);

    act(() => {
      dragEndHandlers.at(-1)?.({
        active: { id: itemIds![0] },
        over: { id: itemIds![2] },
      });
    });

    expect(onChange).toHaveBeenLastCalledWith([
      "Work: 10:00 @ 90% FTP",
      "Recovery: 3:00 @ Easy",
      "Warmup: 5:00 @ Z1",
    ].join("\n"));
  });

  it("reorders repeat blocks within the interval block list", () => {
    const onChange = vi.fn();

    render(
      <IntervalBuilder
        sport="bike"
        protocol={[
          "Warmup: 5:00 @ Z1",
          "Repeat 2x (skip last recovery):",
          "  Work: 5:00 @ 90% FTP",
          "  Recovery: 2:00 @ Easy",
          "Cooldown: 5:00 @ Z1",
        ].join("\n")}
        onChange={onChange}
      />,
    );

    const itemIds = sortableItemGroups.at(-1);
    expect(itemIds).toHaveLength(3);

    act(() => {
      dragEndHandlers.at(-1)?.({
        active: { id: itemIds![1] },
        over: { id: itemIds![0] },
      });
    });

    expect(onChange).toHaveBeenLastCalledWith([
      "Repeat 2x (skip last recovery):",
      "  Work: 5:00 @ 90% FTP",
      "  Recovery: 2:00 @ Easy",
      "Warmup: 5:00 @ Z1",
      "Cooldown: 5:00 @ Z1",
    ].join("\n"));
  });
});
