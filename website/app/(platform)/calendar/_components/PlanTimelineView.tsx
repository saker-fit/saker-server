"use client";

import Link from "next/link";
import { CalendarDays, CalendarRange, CheckCircle2, Scale } from "lucide-react";

import type { CalendarActivePlanSummary, CalendarDay } from "@/lib/app-calendar/types";
import CalendarDayCell from "@/app/(platform)/calendar/_components/CalendarDayCell";
import {
  daysBetweenInclusive,
  formatShortDate,
} from "@/app/(platform)/calendar/_components/calendar-ui";
import { createEmptyDayBucket, type CalendarDayBuckets } from "@/app/(platform)/calendar/_components/types";

function chunkWeeks(days: CalendarDay[]) {
  const chunks: CalendarDay[][] = [];
  for (let index = 0; index < days.length; index += 7) {
    chunks.push(days.slice(index, index + 7));
  }
  return chunks;
}

export default function PlanTimelineView({
  activePlan,
  buckets,
  days,
  onSelectDate,
  today,
}: {
  activePlan: CalendarActivePlanSummary;
  buckets: CalendarDayBuckets;
  days: CalendarDay[];
  onSelectDate: (date: string) => void;
  today: string;
}) {
  const weeks = chunkWeeks(days);

  if (activePlan.source === "empty") {
    return (
      <section className="rounded-lg border border-dashed border-white/20 bg-[linear-gradient(135deg,rgba(59,130,246,0.12),rgba(34,197,94,0.06),rgba(255,255,255,0.025))] p-6">
        <p className="text-sm uppercase text-blue-300">Plan Timeline</p>
        <h2 className="mt-3 text-2xl font-semibold text-white">No active plan on the calendar.</h2>
        <p className="mt-3 max-w-2xl text-sm leading-6 text-zinc-400">
          Create or load a plan in Builder to populate the Saker calendar with actual dates.
        </p>
        <Link
          href="/builder"
          className="mt-5 inline-flex min-h-10 items-center rounded-md bg-blue-500 px-4 text-sm font-semibold text-white transition-colors hover:bg-blue-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]"
        >
          Open Builder
        </Link>
      </section>
    );
  }

  return (
    <section className="space-y-4">
      <article className="rounded-lg border border-white/10 bg-[linear-gradient(180deg,rgba(255,255,255,0.045),rgba(255,255,255,0.02))] p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <p className="text-sm uppercase text-blue-300">Plan Timeline</p>
            <h2 className="mt-2 text-2xl font-semibold text-white">{activePlan.title}</h2>
            {activePlan.description ? (
              <p className="mt-2 max-w-3xl text-sm leading-6 text-zinc-400">{activePlan.description}</p>
            ) : null}
          </div>
          <div className="grid gap-2 text-sm text-zinc-300 sm:grid-cols-3 lg:min-w-[26rem]">
            <span className="rounded-lg border border-white/10 bg-black/20 p-3">
              <span className="block text-sm uppercase text-zinc-500">Start</span>
              <span className="mt-1 block font-semibold text-white">
                {activePlan.startDate ? formatShortDate(activePlan.startDate) : "Not set"}
              </span>
            </span>
            <span className="rounded-lg border border-white/10 bg-black/20 p-3">
              <span className="block text-sm uppercase text-zinc-500">End</span>
              <span className="mt-1 block font-semibold text-white">
                {activePlan.endDate ? formatShortDate(activePlan.endDate) : "Not set"}
              </span>
            </span>
            <span className="rounded-lg border border-white/10 bg-black/20 p-3">
              <span className="block text-sm uppercase text-zinc-500">Current</span>
              <span className="mt-1 block font-semibold text-white">
                {activePlan.currentWeek ? `Week ${activePlan.currentWeek}` : activePlan.currentPhase ?? "Outside plan"}
              </span>
            </span>
          </div>
        </div>

        {activePlan.phaseBlocks.length > 0 ? (
          <div className="mt-5 flex flex-wrap gap-2">
            {activePlan.phaseBlocks.map((phase) => (
              <span
                key={`${phase.phase}-${phase.startDate}`}
                className="inline-flex min-h-9 items-center gap-2 rounded-md border border-white/10 bg-white/[0.04] px-3 text-sm text-zinc-200"
              >
                <CalendarRange className="size-4 text-blue-300" aria-hidden="true" />
                <span className="font-semibold text-white">{phase.phase}</span>
                <span className="text-zinc-500">{phase.weeks}w</span>
              </span>
            ))}
          </div>
        ) : null}
      </article>

      <div className="space-y-3">
        {weeks.map((week, index) => {
          const weekBuckets = week.map((day) => buckets[day.date] ?? createEmptyDayBucket());
          const plannedCount = weekBuckets.reduce(
            (total, bucket) => total + bucket.plannedItems.length + bucket.recoveryItems.length,
            0,
          );
          const completedCount = weekBuckets.reduce(
            (total, bucket) =>
              total + bucket.activityItems.length,
            0,
          );
          const weightCount = weekBuckets.reduce((total, bucket) => total + bucket.weightLogs.length, 0);
          const start = week[0]?.date;
          const end = week[week.length - 1]?.date;

          return (
            <article key={`${start}-${end}`} className="rounded-lg border border-white/10 bg-[linear-gradient(180deg,rgba(255,255,255,0.04),rgba(255,255,255,0.018))] p-4">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <div>
                  <p className="text-sm uppercase text-zinc-500">
                    Week {index + 1} {start && end ? `· ${formatShortDate(start)} - ${formatShortDate(end)}` : ""}
                  </p>
                  <h3 className="mt-1 text-lg font-semibold text-white">
                    {start && end ? `${daysBetweenInclusive(start, end)} calendar days` : "Plan week"}
                  </h3>
                </div>
                <div className="flex flex-wrap gap-2 text-sm font-semibold">
                  <span className="inline-flex min-h-8 items-center gap-1 rounded-md bg-blue-400/15 px-2 text-blue-100 ring-1 ring-blue-300/20">
                    <CalendarDays className="size-3.5" aria-hidden="true" />
                    {plannedCount} planned
                  </span>
                  <span className="inline-flex min-h-8 items-center gap-1 rounded-md bg-emerald-400/15 px-2 text-emerald-100 ring-1 ring-emerald-300/20">
                    <CheckCircle2 className="size-3.5" aria-hidden="true" />
                    {completedCount} completed
                  </span>
                  <span className="inline-flex min-h-8 items-center gap-1 rounded-md bg-amber-300/15 px-2 text-amber-100 ring-1 ring-amber-200/20">
                    <Scale className="size-3.5" aria-hidden="true" />
                    {weightCount} weights
                  </span>
                </div>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
                {week.map((day) => (
                  <CalendarDayCell
                    key={day.date}
                    bucket={buckets[day.date] ?? createEmptyDayBucket()}
                    compact
                    day={day}
                    onSelectDate={onSelectDate}
                    showWeekday
                    today={today}
                  />
                ))}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
