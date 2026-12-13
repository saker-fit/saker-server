"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, useTransition } from "react";

import { CalendarDragProvider } from "@/app/(platform)/calendar/_components/CalendarDnd";
import CalendarToolbar from "@/app/(platform)/calendar/_components/CalendarToolbar";
import DayDetailPanel from "@/app/(platform)/calendar/_components/DayDetailPanel";
import MonthCalendarView from "@/app/(platform)/calendar/_components/MonthCalendarView";
import PlanTimelineView from "@/app/(platform)/calendar/_components/PlanTimelineView";
import WeekCalendarView from "@/app/(platform)/calendar/_components/WeekCalendarView";
import YearCalendarView from "@/app/(platform)/calendar/_components/YearCalendarView";
import {
  createEmptyDayBucket,
  type CalendarDayBuckets,
} from "@/app/(platform)/calendar/_components/types";
import { moveCalendarSessionAction, type CalendarActionResult } from "@/app/(platform)/calendar/actions";
import type { CalendarPlannedItem, SakerCalendarData } from "@/lib/app-calendar/types";

function plannedWorkoutDateKey(id: number | string, date: string) {
  return `${String(id)}:${date}`;
}

function buildBuckets(data: SakerCalendarData): CalendarDayBuckets {
  const buckets: CalendarDayBuckets = {};
  const linkedPlannedWorkoutDates = new Set(
    data.activityItems.flatMap((activity) =>
      activity.linkedToPlan && activity.plannedWorkoutId != null
        ? [plannedWorkoutDateKey(activity.plannedWorkoutId, activity.date)]
        : [],
    ),
  );

  for (const day of data.calendarDays) {
    buckets[day.date] = createEmptyDayBucket();
  }

  for (const item of data.plannedItems) {
    if (linkedPlannedWorkoutDates.has(plannedWorkoutDateKey(item.plannedWorkoutId, item.date))) continue;
    (buckets[item.date] ??= createEmptyDayBucket()).plannedItems.push(item);
  }

  for (const item of data.recoveryItems) {
    (buckets[item.date] ??= createEmptyDayBucket()).recoveryItems.push(item);
  }

  for (const item of data.activityItems) {
    (buckets[item.date] ??= createEmptyDayBucket()).activityItems.push(item);
  }

  for (const item of data.weightLogs) {
    (buckets[item.date] ??= createEmptyDayBucket()).weightLogs.push(item);
  }

  return buckets;
}

function CalendarSourceWarning({
  sourceStatus,
}: {
  sourceStatus: SakerCalendarData["sourceStatus"];
}) {
  const labels: Record<string, string> = {
    activePlan: "Plan",
    plannedItems: "Planned sessions",
    completedActivities: "Completed activity",
    weightLogs: "Weight logs",
  };
  const failedSources = Object.entries(sourceStatus)
    .filter(([, status]) => status === "error")
    .map(([key]) => labels[key] ?? key);

  if (failedSources.length === 0) return null;

  return (
    <section className="rounded-lg border border-amber-300/20 bg-amber-300/10 p-3">
      <div className="flex items-start gap-2 text-sm text-amber-100">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <p>
          Calendar data is partially unavailable:{" "}
          <span className="font-semibold">{failedSources.join(", ")}</span>.
        </p>
      </div>
    </section>
  );
}

export default function SakerCalendarPage({ data }: { data: SakerCalendarData }) {
  const router = useRouter();
  const pathname = usePathname() || "/calendar";
  const searchParams = useSearchParams();
  const [selectedDate, setSelectedDate] = useState(data.selectedDate);
  const buckets = useMemo(() => buildBuckets(data), [data]);
  const days = useMemo(
    () =>
      data.calendarDays.map((day) => ({
        ...day,
        isSelected: day.date === selectedDate,
      })),
    [data.calendarDays, selectedDate],
  );
  const selectedBucket = buckets[selectedDate] ?? createEmptyDayBucket();
  // Open sessions in view, after the same merge the grid shows (a linked session is not offered).
  const movableItems = useMemo(
    () => Object.values(buckets).flatMap((bucket) => bucket.plannedItems.filter((item) => item.movable)),
    [buckets],
  );
  const [change, setChange] = useState<CalendarActionResult | null>(null);
  const [dragging, startDragMove] = useTransition();

  useEffect(() => {
    setSelectedDate(data.selectedDate);
  }, [data.selectedDate]);

  const selectDate = useCallback(
    (date: string) => {
      setSelectedDate(date);
      const params = new URLSearchParams(searchParams.toString());
      params.set("view", data.view);
      // A day outside the period on screen (a session moved to another week)
      // brings that period into view instead of being dropped by the page.
      const inView = date >= data.visibleRange.startDate && date <= data.visibleRange.endDate;
      params.set("date", inView ? data.anchorDate : date);
      params.set("selected", date);
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [data.anchorDate, data.view, data.visibleRange.endDate, data.visibleRange.startDate, pathname, router, searchParams],
  );

  const onChanged = useCallback(
    (result: CalendarActionResult) => {
      setChange(result);
      if (result.ok && result.date) selectDate(result.date);
    },
    [selectDate],
  );

  function moveByDrag(item: CalendarPlannedItem, date: string) {
    setChange(null);
    startDragMove(async () => {
      const form = new FormData();
      form.set("planned_workout_id", String(item.plannedWorkoutId));
      form.set("target_date", date);
      let result: CalendarActionResult;
      try {
        result = await moveCalendarSessionAction({ ok: false, message: "", date: null }, form);
      } catch {
        result = { ok: false, message: "The change could not be saved. Refresh the calendar and try again.", date: null };
      }
      onChanged(result.ok ? { ...result, message: `${item.title}: ${result.message}` } : result);
    });
  }

  return (
    <div className="space-y-5">
      <CalendarToolbar
        activePlan={data.activePlan}
        anchorDate={data.anchorDate}
        selectedDate={selectedDate}
        today={data.today}
        view={data.view}
        visibleRange={data.visibleRange}
      />

      <CalendarSourceWarning sourceStatus={data.sourceStatus} />

      <p role="status" aria-live="polite" className={change || dragging ? "text-sm" : "sr-only"}>
        {dragging ? (
          <span className="text-zinc-300">Moving the session…</span>
        ) : change ? (
          <span className={change.ok ? "text-emerald-200" : "text-amber-200"}>{change.message}</span>
        ) : null}
      </p>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_400px] 2xl:grid-cols-[minmax(0,1fr)_440px]">
        <div className="min-w-0">
          <CalendarDragProvider onMove={moveByDrag}>
          {data.view === "plan" ? (
            <PlanTimelineView
              activePlan={data.activePlan}
              buckets={buckets}
              days={days}
              onSelectDate={selectDate}
              today={data.today}
            />
          ) : null}
          {data.view === "week" ? (
            <WeekCalendarView
              buckets={buckets}
              days={days}
              onSelectDate={selectDate}
              today={data.today}
            />
          ) : null}
          {data.view === "month" ? (
            <MonthCalendarView
              buckets={buckets}
              days={days}
              onSelectDate={selectDate}
              today={data.today}
            />
          ) : null}
          {data.view === "year" ? (
            <YearCalendarView
              buckets={buckets}
              days={days}
              onSelectDate={selectDate}
              today={data.today}
            />
          ) : null}
          </CalendarDragProvider>
        </div>

        <DayDetailPanel
          bucket={selectedBucket}
          selectedDate={selectedDate}
          today={data.today}
          timezone={data.timezone}
          movableItems={movableItems}
          onChanged={onChanged}
        />
      </div>
    </div>
  );
}
