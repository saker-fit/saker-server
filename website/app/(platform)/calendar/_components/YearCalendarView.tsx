"use client";

import { Activity, AlertTriangle, CalendarDays, CheckCircle2, Scale } from "lucide-react";

import type { CalendarDay } from "@/lib/app-calendar/types";
import {
  formatCalendarDayLabel,
  getCalendarDisplayState,
  weekdayLabels,
} from "@/app/(platform)/calendar/_components/calendar-ui";
import { createEmptyDayBucket, type CalendarDayBuckets } from "@/app/(platform)/calendar/_components/types";

const monthNames = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function groupDaysByMonth(days: CalendarDay[]) {
  const grouped = new Map<string, CalendarDay[]>();
  for (const day of days) {
    const monthKey = day.date.slice(0, 7);
    grouped.set(monthKey, [...(grouped.get(monthKey) ?? []), day]);
  }
  return grouped;
}

export default function YearCalendarView({
  buckets,
  days,
  onSelectDate,
  today,
}: {
  buckets: CalendarDayBuckets;
  days: CalendarDay[];
  onSelectDate: (date: string) => void;
  today: string;
}) {
  const grouped = groupDaysByMonth(days);
  const year = days[0]?.date.slice(0, 4) ?? today.slice(0, 4);
  const months = Array.from({ length: 12 }, (_, monthIndex) => {
    const month = String(monthIndex + 1).padStart(2, "0");
    return {
      key: `${year}-${month}`,
      label: monthNames[monthIndex],
      days: grouped.get(`${year}-${month}`) ?? [],
    };
  });

  return (
    <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {months.map((month) => (
        <article key={month.key} className="rounded-lg border border-white/10 bg-[linear-gradient(180deg,rgba(255,255,255,0.04),rgba(255,255,255,0.018))] p-4">
          <h3 className="text-sm font-semibold text-white">{month.label}</h3>
          <div className="mt-3 grid grid-cols-7 gap-1 text-center text-sm font-semibold uppercase text-zinc-600">
            {weekdayLabels.map((label) => (
              <span key={label}>{label.slice(0, 1)}</span>
            ))}
          </div>
          <div className="mt-2 grid grid-cols-7 gap-1">
            {Array.from({ length: month.days[0]?.weekdayIndex ?? 0 }, (_, index) => (
              <span key={`blank-${month.key}-${index}`} className="aspect-square min-h-9" />
            ))}
            {month.days.map((day) => {
              const bucket = buckets[day.date] ?? createEmptyDayBucket();
              const hasPlan = bucket.plannedItems.length + bucket.recoveryItems.length > 0;
              const planStates = [
                ...bucket.plannedItems,
                ...bucket.recoveryItems,
              ].map((item) => getCalendarDisplayState(item, today));
              const hasMissed = planStates.includes("missed");
              const hasCompletedPlan = planStates.includes("completed");
              const hasLinkedActivity = bucket.activityItems.some((activity) => activity.linkedToPlan);
              const hasUnlinkedActivity = bucket.activityItems.some((activity) => !activity.linkedToPlan);
              const hasWeight = bucket.weightLogs.length > 0;

              return (
                <button
                  key={day.date}
                  type="button"
                  aria-label={formatCalendarDayLabel(day, bucket, today)}
                  aria-pressed={day.isSelected}
                  onClick={() => onSelectDate(day.date)}
                  className={[
                    "flex aspect-square min-h-10 flex-col items-center justify-center rounded-md border text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]",
                    day.isSelected
                      ? "border-blue-300 bg-blue-500/15 text-white"
                      : "border-white/10 bg-black/20 text-zinc-300 hover:bg-white/10",
                    day.isToday ? "text-blue-100" : "",
                  ].join(" ")}
                >
                  <span>{day.dayOfMonth}</span>
                  <span className="mt-1 flex min-h-2 items-center gap-0.5">
                    {hasMissed ? (
                      <AlertTriangle className="size-2.5 text-red-200" aria-hidden="true" />
                    ) : hasCompletedPlan ? (
                      <CheckCircle2 className="size-2.5 text-emerald-200" aria-hidden="true" />
                    ) : hasPlan ? (
                      <CalendarDays className="size-2.5 text-blue-200" aria-hidden="true" />
                    ) : null}
                    {hasLinkedActivity ? (
                      <CheckCircle2 className="size-2.5 text-emerald-200" aria-label="Linked activity" />
                    ) : null}
                    {hasUnlinkedActivity ? (
                      <Activity className="size-2.5 text-zinc-300" aria-label="Unlinked activity" />
                    ) : null}
                    {hasWeight ? <Scale className="size-2.5 text-amber-200" aria-hidden="true" /> : null}
                  </span>
                </button>
              );
            })}
          </div>
        </article>
      ))}
    </section>
  );
}
