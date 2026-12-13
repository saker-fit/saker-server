"use client";

import {
  DndContext,
  type Announcements,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import type { ReactNode } from "react";

import type { CalendarPlannedItem } from "@/lib/app-calendar/types";

/**
 * Drag a planned session onto another day to move it. Pointer only: the
 * keyboard path is "Move to…" in the day panel, which does the same thing.
 *
 * Nothing is moved on screen with an inline transform (the site's CSP drops
 * authored style attributes); the session dims while dragged and the day under
 * the pointer is outlined, both with classes.
 */
export function CalendarDragProvider({
  children,
  onMove,
}: {
  children: ReactNode;
  onMove: (item: CalendarPlannedItem, date: string) => void;
}) {
  // A short distance before a drag starts, so a click still selects the day.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));

  function onDragEnd(event: DragEndEvent) {
    const item = event.active.data.current?.item as CalendarPlannedItem | undefined;
    const date = event.over?.data.current?.date as string | undefined;
    if (item?.movable && date && date !== item.date) onMove(item, date);
  }

  return (
    <DndContext
      id="calendar-sessions"
      sensors={sensors}
      onDragEnd={onDragEnd}
      accessibility={{ announcements, screenReaderInstructions: { draggable: "" } }}
    >
      {children}
    </DndContext>
  );
}

const titleOf = (data: unknown) => ((data as { item?: CalendarPlannedItem } | undefined)?.item?.title ?? "Session");
const dateOf = (data: unknown) => (data as { date?: string } | undefined)?.date ?? null;

// Plain words instead of the library's internal ids. The result of a drop is
// announced by the page's own status line, so the drop itself says little.
const announcements: Announcements = {
  onDragStart: ({ active }) => `Picked up ${titleOf(active.data.current)}.`,
  onDragOver: ({ over }) => (dateOf(over?.data.current) ? `Over ${dateOf(over?.data.current)}.` : undefined),
  onDragEnd: ({ active, over }) =>
    dateOf(over?.data.current) ? `Dropped ${titleOf(active.data.current)} on ${dateOf(over?.data.current)}.` : `${titleOf(active.data.current)} was not moved.`,
  onDragCancel: ({ active }) => `${titleOf(active.data.current)} was not moved.`,
};

/** A day the session can be dropped on. */
export function useCalendarDropTarget(date: string) {
  const { setNodeRef, isOver, active } = useDroppable({ id: `day:${date}`, data: { date } });
  const dragged = active?.data.current?.item as CalendarPlannedItem | undefined;
  return { setNodeRef, isTarget: isOver && !!dragged && dragged.date !== date };
}

/**
 * A planned session chip that can be dragged when it is open and on a fixed
 * date. Its drag attributes are left off on purpose: the chip sits inside the
 * day's button, so it must not become a second focusable control.
 */
export function DraggableSession({
  item,
  className,
  title,
  children,
}: {
  item: CalendarPlannedItem;
  className: string;
  title: string;
  children: ReactNode;
}) {
  const { setNodeRef, listeners, isDragging } = useDraggable({
    id: `session:${item.id}`,
    data: { item },
    disabled: !item.movable,
  });
  return (
    <span
      ref={setNodeRef}
      {...(item.movable ? listeners : {})}
      title={title}
      // No touch-none: on a phone, touching a session must still scroll the page.
      className={[className, item.movable ? "cursor-grab" : "", isDragging ? "opacity-40" : ""].join(" ")}
    >
      {children}
    </span>
  );
}
