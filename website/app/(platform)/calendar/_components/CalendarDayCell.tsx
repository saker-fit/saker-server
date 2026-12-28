"use client";

import {
  Activity,
  AlertTriangle,
  Bike,
  CheckCircle2,
  Dumbbell,
  Footprints,
  HeartPulse,
  Moon,
  PersonStanding,
  Scale,
  Waves,
  XCircle,
  type LucideIcon,
} from "lucide-react";

import type { CalendarDay, CalendarModality } from "@/lib/app-calendar/types";
import {
  formatCalendarDayLabel,
  formatCalendarDisplayState,
  getCalendarDisplayState,
  weekdayLabels,
  type CalendarDisplayState,
} from "@/app/(platform)/calendar/_components/calendar-ui";
import { DraggableSession, useCalendarDropTarget } from "@/app/(platform)/calendar/_components/CalendarDnd";
import type { CalendarDayBucket } from "@/app/(platform)/calendar/_components/types";

function chipClass(kind: "planned" | "activity" | "weight" | "recovery", state?: CalendarDisplayState) {
  if (state === "missed") return "bg-red-400/15 text-red-100 ring-red-300/20";
  if (state === "skipped") return "bg-zinc-500/15 text-zinc-300 ring-zinc-400/20";
  if (kind === "planned") return "bg-blue-400/15 text-blue-100 ring-blue-300/20";
  if (kind === "activity") return "bg-white/[0.06] text-zinc-200 ring-white/10";
  if (kind === "weight") return "bg-amber-300/15 text-amber-100 ring-amber-200/20";
  return "bg-violet-300/15 text-violet-100 ring-violet-200/20";
}

function modalityIcon(modality: CalendarModality): LucideIcon {
  if (modality === "run") return Footprints;
  if (modality === "bike") return Bike;
  if (modality === "swim") return Waves;
  if (modality === "walk") return PersonStanding;
  if (modality === "strength") return Dumbbell;
  if (modality === "mobility" || modality === "recovery") return HeartPulse;
  if (modality === "rest") return Moon;
  return Activity;
}

function statusIcon(state: CalendarDisplayState) {
  if (state === "missed") return AlertTriangle;
  if (state === "skipped") return XCircle;
  return null;
}

export default function CalendarDayCell({
  bucket,
  compact = false,
  day,
  onSelectDate,
  showWeekday = false,
  today,
}: {
  bucket: CalendarDayBucket;
  compact?: boolean;
  day: CalendarDay;
  onSelectDate: (date: string) => void;
  showWeekday?: boolean;
  today: string;
}) {
  const latestWeight = bucket.weightLogs[bucket.weightLogs.length - 1];
  const plannedCount = bucket.plannedItems.length + bucket.recoveryItems.length;
  const activityCount = bucket.activityItems.length;
  const hasContent = plannedCount > 0 || activityCount > 0 || latestWeight;
  const { setNodeRef, isTarget } = useCalendarDropTarget(day.date);

  return (
    <button
      ref={setNodeRef}
      type="button"
      aria-pressed={day.isSelected}
      aria-label={formatCalendarDayLabel(day, bucket, today)}
      onClick={() => onSelectDate(day.date)}
      className={[
        "flex min-h-28 w-full flex-col rounded-lg border p-3 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]",
        compact ? "min-h-24 p-2" : "",
        day.isSelected
          ? "border-blue-300 bg-blue-500/15 shadow-inner shadow-blue-950/30"
          : "border-white/10 bg-black/20 hover:border-white/20 hover:bg-white/[0.06]",
        day.isOutsideAnchorMonth ? "opacity-55" : "",
        isTarget ? "ring-2 ring-blue-300" : "",
      ].join(" ")}
    >
      <span className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2">
          {showWeekday ? (
            <span className="text-sm font-semibold uppercase text-zinc-500">
              {weekdayLabels[day.weekdayIndex]}
            </span>
          ) : null}
          <span className={["text-sm font-semibold", day.isToday ? "text-blue-200" : "text-zinc-100"].join(" ")}>
            {day.dayOfMonth}
          </span>
        </span>
        {day.isToday ? (
          <span className="rounded-full bg-blue-400/20 px-2 py-0.5 text-sm font-semibold text-blue-100">
            Today
          </span>
        ) : null}
      </span>

      <span className={["mt-3 flex flex-1 flex-col gap-1", compact ? "mt-2" : ""].join(" ")}>
        {bucket.plannedItems.slice(0, compact ? 1 : 2).map((item) => {
          const state = getCalendarDisplayState(item, today);
          const ModalityIcon = modalityIcon(item.modality);
          const StatusIcon = statusIcon(state);
          return (
            <DraggableSession
              key={item.id}
              item={item}
              className={[
                "inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 text-sm font-semibold ring-1",
                chipClass("planned", state),
              ].join(" ")}
              title={`${item.title} - ${formatCalendarDisplayState(state)}`}
            >
              <ModalityIcon className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{item.title}</span>
              {state === "completed" ? (
                <CheckCircle2 className="ml-auto size-3.5 shrink-0 text-emerald-200" aria-hidden="true" />
              ) : StatusIcon ? (
                <StatusIcon className="ml-auto size-3.5 shrink-0" aria-hidden="true" />
              ) : null}
            </DraggableSession>
          );
        })}
        {bucket.recoveryItems.slice(0, compact ? 1 : 2).map((item) => {
          const state = getCalendarDisplayState(item, today);
          const StatusIcon = statusIcon(state);
          return (
            <span
              key={item.id}
              className={[
                "inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 text-sm font-semibold ring-1",
                chipClass("recovery", state),
              ].join(" ")}
              title={`${item.title} - ${formatCalendarDisplayState(state)}`}
            >
              <HeartPulse className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{item.title}</span>
              {state === "completed" ? (
                <CheckCircle2 className="ml-auto size-3.5 shrink-0 text-emerald-200" aria-hidden="true" />
              ) : StatusIcon ? (
                <StatusIcon className="ml-auto size-3.5 shrink-0" aria-hidden="true" />
              ) : null}
            </span>
          );
        })}
        {bucket.activityItems.slice(0, compact ? 1 : 2).map((activity) => {
          const ActivityIcon = modalityIcon(activity.modality);
          return (
            <span
              key={activity.id}
              className={[
                "inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 text-sm font-semibold ring-1",
                activity.linkedToPlan
                  ? "bg-emerald-400/15 text-emerald-100 ring-emerald-300/20"
                  : chipClass("activity"),
              ].join(" ")}
              title={`${activity.title}${activity.linkedToPlan ? " - Linked to plan" : ""}`}
            >
              <ActivityIcon className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{activity.title}</span>
              {activity.linkedToPlan ? (
                <CheckCircle2 className="ml-auto size-3.5 shrink-0" aria-label="Linked to plan" />
              ) : null}
            </span>
          );
        })}
        {activityCount > (compact ? 1 : 2) ? (
          <span className="px-1 text-sm text-zinc-500">
            +{activityCount - (compact ? 1 : 2)} more
          </span>
        ) : null}
        {latestWeight ? (
          <span
            className={[
                "inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-sm font-semibold ring-1",
              chipClass("weight"),
            ].join(" ")}
          >
            <Scale className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{latestWeight.displayLabel}</span>
          </span>
        ) : null}
        {hasContent ? null : (
          <span className="mt-auto text-sm text-zinc-600">Rest day</span>
        )}
      </span>
    </button>
  );
}
