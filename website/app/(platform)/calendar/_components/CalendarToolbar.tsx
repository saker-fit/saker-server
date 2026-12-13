"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  ListChecks,
} from "lucide-react";

import type {
  CalendarActivePlanSummary,
  CalendarDateRange,
  CalendarView,
} from "@/lib/app-calendar/types";
import {
  buildCalendarHref,
  formatMonthTitle,
  formatShortDate,
  shiftAnchorDate,
} from "@/app/(platform)/calendar/_components/calendar-ui";

const viewOptions: Array<{ value: CalendarView; label: string }> = [
  { value: "plan", label: "Plan" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "year", label: "Year" },
];

function rangeLabel(
  view: CalendarView,
  anchorDate: string,
  range: CalendarDateRange,
) {
  if (view === "month") return formatMonthTitle(anchorDate);
  if (view === "year") return anchorDate.slice(0, 4);
  return `${formatShortDate(range.startDate)} – ${formatShortDate(range.endDate)}`;
}

export default function CalendarToolbar({
  activePlan,
  anchorDate,
  selectedDate,
  today,
  view,
  visibleRange,
}: {
  activePlan: CalendarActivePlanSummary;
  anchorDate: string;
  selectedDate: string;
  today: string;
  view: CalendarView;
  visibleRange: CalendarDateRange;
}) {
  const router = useRouter();
  const pathname = usePathname() || "/calendar";
  const previousDate = shiftAnchorDate(view, anchorDate, -1);
  const nextDate = shiftAnchorDate(view, anchorDate, 1);

  function handleDateInput(nextDateValue: string) {
    if (!nextDateValue) return;
    const params = new URLSearchParams({
      view,
      date: nextDateValue,
      selected: nextDateValue,
    });
    router.push(`${pathname}?${params.toString()}`);
  }

  return (
    <section className="rounded-lg border border-white/10 bg-[#10151c] p-5">
      <div className="flex flex-wrap items-start justify-between gap-5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <CalendarDays className="size-6 text-blue-300" aria-hidden="true" />
            <h1 className="text-3xl font-semibold tracking-tight text-white">
              Calendar
            </h1>
          </div>
          <p className="mt-2 max-w-2xl text-base leading-7 text-zinc-400">
            Compare what you planned with what you completed, day by day.
          </p>
        </div>

        <div className="inline-flex min-w-0 rounded-lg border border-white/10 bg-black/25 p-1">
          {viewOptions.map((option) => {
            const active = option.value === view;
            const targetDate =
              option.value === "plan"
                ? activePlan.startDate ?? anchorDate
                : anchorDate;

            return (
              <Link
                key={option.value}
                href={buildCalendarHref({
                  view: option.value,
                  date: targetDate,
                  selected:
                    option.value === "plan"
                      ? activePlan.startDate ?? selectedDate
                      : selectedDate,
                })}
                aria-current={active ? "page" : undefined}
                className={[
                  "inline-flex min-h-10 flex-1 items-center justify-center rounded-md px-3 text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]",
                  active
                    ? "bg-blue-500 text-white"
                    : "text-zinc-400 hover:bg-white/10 hover:text-white",
                ].join(" ")}
              >
                {option.value === "plan" ? (
                  <ListChecks className="mr-2 size-4" aria-hidden="true" />
                ) : null}
                {option.label}
              </Link>
            );
          })}
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-end justify-between gap-4 border-t border-white/10 pt-5">
        <div>
          <p className="text-sm font-medium text-zinc-400">
            {activePlan.source === "active_plan"
              ? activePlan.title
              : "No active plan"}
          </p>
          <h2 className="mt-1 text-2xl font-semibold text-white">
            {rangeLabel(view, anchorDate, visibleRange)}
          </h2>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Link
            href={buildCalendarHref({
              view,
              date: previousDate,
              selected: previousDate,
            })}
            aria-label="Previous calendar range"
            className="grid size-10 place-items-center rounded-md border border-white/10 bg-white/[0.06] text-zinc-200 transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]"
          >
            <ChevronLeft className="size-4" aria-hidden="true" />
          </Link>
          <Link
            href={buildCalendarHref({ view, date: today, selected: today })}
            className="inline-flex min-h-10 items-center rounded-md border border-white/10 bg-white/[0.06] px-3 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]"
          >
            Today
          </Link>
          <Link
            href={buildCalendarHref({
              view,
              date: nextDate,
              selected: nextDate,
            })}
            aria-label="Next calendar range"
            className="grid size-10 place-items-center rounded-md border border-white/10 bg-white/[0.06] text-zinc-200 transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]"
          >
            <ChevronRight className="size-4" aria-hidden="true" />
          </Link>
          <input
            type="date"
            aria-label="Jump to date"
            value={anchorDate}
            onChange={(event) => handleDateInput(event.target.value)}
            className="min-h-10 min-w-40 rounded-md border border-white/10 bg-black/25 px-3 text-sm font-semibold text-zinc-100 [color-scheme:dark] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]"
          />
        </div>
      </div>
    </section>
  );
}
