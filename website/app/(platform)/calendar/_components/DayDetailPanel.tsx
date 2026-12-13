"use client";

import Link from "next/link";
import {
  AlertTriangle,
  Activity,
  Bike,
  CalendarDays,
  CheckCircle2,
  Dumbbell,
  Footprints,
  HeartPulse,
  Moon,
  PersonStanding,
  Scale,
  Waves,
  XCircle,
} from "lucide-react";

import {
  formatCalendarDisplayState,
  formatDistanceMeters,
  formatShortDate,
  getCalendarDisplayState,
  type CalendarDisplayState,
} from "@/app/(platform)/calendar/_components/calendar-ui";
import PlannedSessionActions from "@/app/(platform)/calendar/_components/PlannedSessionActions";
import type { CalendarDayBucket } from "@/app/(platform)/calendar/_components/types";
import type { CalendarActionResult } from "@/app/(platform)/calendar/actions";
import type { CalendarPlannedItem } from "@/lib/app-calendar/types";

function formatDuration(minutes: number | null) {
  return minutes != null ? `${minutes} min` : null;
}

function modalityIcon(modality: string) {
  if (modality === "run") return Footprints;
  if (modality === "bike") return Bike;
  if (modality === "swim") return Waves;
  if (modality === "walk") return PersonStanding;
  if (modality === "strength") return Dumbbell;
  if (modality === "mobility" || modality === "recovery") return HeartPulse;
  if (modality === "rest") return Moon;
  return Activity;
}

function stateTone(state: CalendarDisplayState) {
  if (state === "missed") return "border-red-300/20 bg-red-400/10 text-red-100";
  if (state === "skipped") return "border-zinc-400/20 bg-zinc-500/10 text-zinc-300";
  return "border-blue-300/15 bg-blue-400/10 text-blue-100";
}

function stateIcon(state: CalendarDisplayState) {
  if (state === "completed") return CheckCircle2;
  if (state === "missed") return AlertTriangle;
  if (state === "skipped") return XCircle;
  return CalendarDays;
}

export default function DayDetailPanel({
  bucket,
  selectedDate,
  today,
  timezone,
  movableItems,
  onChanged,
}: {
  bucket: CalendarDayBucket;
  selectedDate: string;
  today: string;
  timezone: string;
  /** Every open session in view, for "Swap days with". */
  movableItems: CalendarPlannedItem[];
  onChanged: (result: CalendarActionResult) => void;
}) {
  const latestWeight = bucket.weightLogs[bucket.weightLogs.length - 1];
  const hasOutstandingPlan = bucket.plannedItems.length + bucket.recoveryItems.length > 0;
  const hasLinkedActivity = bucket.activityItems.some((activity) => activity.linkedToPlan);

  return (
    <aside className="space-y-4 rounded-lg border border-white/10 bg-[linear-gradient(180deg,rgba(255,255,255,0.045),rgba(255,255,255,0.02))] p-4 xl:sticky xl:top-24">
      <div>
        <p className="text-sm font-medium text-zinc-400">Selected day</p>
        <h2 className="mt-2 text-2xl font-semibold text-white">{formatShortDate(selectedDate)}</h2>
        <p className="mt-2 text-sm text-zinc-500">Athlete timezone: {timezone}</p>
      </div>

      <section className="rounded-lg border border-amber-300/15 bg-amber-300/10 p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-amber-100/70">Weight</p>
            <p className="mt-1 text-lg font-semibold text-white">
              {latestWeight ? latestWeight.displayLabel : "No log"}
            </p>
          </div>
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-amber-300/10 text-amber-200">
            <Scale className="size-5" aria-hidden="true" />
          </span>
        </div>
        {bucket.weightLogs.length > 1 ? (
          <div className="mt-3 space-y-1 text-sm text-zinc-500">
            {bucket.weightLogs.map((log) => (
              <p key={log.id}>
                {log.displayLabel} · {log.source}
              </p>
            ))}
          </div>
        ) : null}
      </section>

      {hasOutstandingPlan || !hasLinkedActivity ? (
        <section>
          <h3 className="text-base font-semibold text-white">Planned training</h3>
          <div className="mt-3 space-y-2">
          {!hasOutstandingPlan ? (
            <div className="rounded-lg border border-dashed border-white/15 bg-black/20 p-3">
              <p className="text-sm text-zinc-500">No planned sessions.</p>
              <Link
                href="/builder"
                className="mt-3 inline-flex min-h-10 items-center rounded-md border border-white/10 px-3 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]"
              >
                Add in Builder
              </Link>
            </div>
          ) : null}
          {bucket.plannedItems.map((item) => {
            const Icon = modalityIcon(item.modality);
            const displayState = getCalendarDisplayState(item, today);
            const StateIcon = stateIcon(displayState);
            return (
              <article key={item.id} className={`rounded-lg border p-3 ${stateTone(displayState)}`}>
                <div className="flex items-start gap-3">
                  <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-black/20">
                    <Icon className="size-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-3">
                      <h4 className="truncate text-base font-semibold text-white">{item.title}</h4>
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/10 bg-black/20 px-2 py-1 text-sm font-semibold">
                        <StateIcon className="size-3.5" aria-hidden="true" />
                        {formatCalendarDisplayState(displayState)}
                      </span>
                    </div>
                    <p className="mt-1 text-sm text-zinc-400">
                      {[formatDuration(item.durationMinutes), item.summaryLabel, item.intensityLabel]
                        .filter(Boolean)
                        .join(" · ") || "Planned session"}
                    </p>
                    {item.notes ? <p className="mt-2 text-sm leading-5 text-zinc-400">{item.notes}</p> : null}
                    <Link
                      href={item.ctaHref}
                      className="mt-3 inline-flex min-h-10 items-center rounded-md border border-white/10 px-3 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]"
                    >
                      {item.ctaLabel}
                    </Link>
                    <Link
                      href="/builder"
                      className="ml-2 mt-3 inline-flex min-h-10 items-center rounded-md border border-white/10 px-3 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]"
                    >
                      Edit in Builder
                    </Link>
                    {item.movable ? (
                      <PlannedSessionActions
                        item={item}
                        swapCandidates={movableItems.filter(
                          (other) => String(other.plannedWorkoutId) !== String(item.plannedWorkoutId) && other.date !== item.date,
                        )}
                        today={today}
                        onChanged={onChanged}
                      />
                    ) : null}
                  </div>
                </div>
              </article>
            );
          })}
          {bucket.recoveryItems.map((item) => {
            const displayState = getCalendarDisplayState(item, today);
            const StateIcon = stateIcon(displayState);
            return (
              <article key={item.id} className={`rounded-lg border p-3 ${stateTone(displayState)}`}>
                <div className="flex items-start gap-3">
                  <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-black/20">
                    <HeartPulse className="size-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-3">
                      <h4 className="text-base font-semibold text-white">{item.title}</h4>
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/10 bg-black/20 px-2 py-1 text-sm font-semibold">
                        <StateIcon className="size-3.5" aria-hidden="true" />
                        {formatCalendarDisplayState(displayState)}
                      </span>
                    </div>
                    <p className="mt-1 text-sm text-zinc-400">
                      {[formatDuration(item.durationMinutes), "Recovery"].filter(Boolean).join(" · ")}
                    </p>
                    {item.notes ? <p className="mt-2 text-sm leading-5 text-zinc-400">{item.notes}</p> : null}
                    <Link
                      href="/builder"
                      className="mt-3 inline-flex min-h-10 items-center rounded-md border border-white/10 px-3 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]"
                    >
                      Edit in Builder
                    </Link>
                  </div>
                </div>
              </article>
            );
          })}
          </div>
        </section>
      ) : null}

      <section>
        <h3 className="text-base font-semibold text-white">Completed activities</h3>
        <div className="mt-3 space-y-2">
          {bucket.activityItems.length === 0 ? (
            <p className="rounded-lg border border-dashed border-white/15 bg-black/20 p-3 text-sm text-zinc-500">
              No completed activity.
            </p>
          ) : null}
          {bucket.activityItems.map((activity) => {
            const Icon = modalityIcon(activity.modality);
            const distance = formatDistanceMeters(activity.distanceMeters);
            return (
              <article
                key={activity.id}
                className={[
                  "rounded-lg border p-3",
                  activity.linkedToPlan
                    ? "border-emerald-300/20 bg-emerald-400/10"
                    : "border-white/10 bg-black/20",
                ].join(" ")}
              >
                <div className="flex items-start gap-3">
                  <span
                    className={[
                      "grid size-9 shrink-0 place-items-center rounded-lg",
                      activity.linkedToPlan
                        ? "bg-emerald-300/10 text-emerald-200"
                        : "bg-white/[0.06] text-zinc-300",
                    ].join(" ")}
                  >
                    <Icon className="size-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <h4 className="truncate text-base font-semibold text-white">{activity.title}</h4>
                      {activity.linkedToPlan ? (
                        <span className="inline-flex shrink-0 items-center gap-1 text-sm font-semibold text-emerald-200">
                          <CheckCircle2 className="size-4" aria-hidden="true" />
                          Linked
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1 text-sm text-zinc-400">
                      {[formatDuration(activity.durationMinutes), distance, activity.source.replace("_", " ")]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    <Link
                      href={`/activities?activity=${encodeURIComponent(activity.id)}`}
                      className="mt-3 inline-flex min-h-10 items-center rounded-md border border-white/10 px-3 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]"
                    >
                      {activity.linkedToPlan ? "View activity" : "Link to plan"}
                    </Link>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>
    </aside>
  );
}
