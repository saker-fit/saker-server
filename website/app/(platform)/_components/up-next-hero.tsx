"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  Bike,
  CalendarClock,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Dumbbell,
  Footprints,
  Sparkles,
} from "lucide-react";

import EmptyStatePlannerPrompt from "@/app/(platform)/_components/empty-state-planner-prompt";
import type {
  PlannerObjective,
  PlannerPreview,
  PlannerPreviewBucket,
  WorkoutModality,
} from "@/lib/app-hub/types";

function modalityIcon(modality: WorkoutModality) {
  if (modality === "bike") return Bike;
  if (modality === "strength") return Dumbbell;
  if (modality === "run") return Footprints;
  return Sparkles;
}

function formatDate(value: string | null) {
  if (!value) return "Today";
  const dateOnlyMatch = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const date = dateOnlyMatch
    ? new Date(
        Date.UTC(
          Number(dateOnlyMatch[1]),
          Number(dateOnlyMatch[2]) - 1,
          Number(dateOnlyMatch[3]),
        ),
      )
    : new Date(value);

  return new Intl.DateTimeFormat("en", {
    weekday: "long",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}

function modalityLabel(modality: WorkoutModality) {
  if (modality === "bike") return "Bike";
  if (modality === "run") return "Run";
  if (modality === "strength") return "Strength";
  if (modality === "mobility") return "Mobility";
  if (modality === "recovery") return "Recovery";
  if (modality === "rest") return "Rest";
  return null;
}

function heroLabel(objective: PlannerObjective) {
  if (objective.status === "completed" && objective.dateRelation === "today") {
    return "Today Complete";
  }

  if (objective.dateRelation === "today") return "Up Next Today";
  if (objective.dateRelation === "tomorrow") return "Next Up Tomorrow";
  if (objective.dateRelation === "this_week") return "Upcoming";
  return "Next Up";
}

function ctaClass(kind: "primary" | "secondary") {
  const base =
    "inline-flex min-h-12 shrink-0 items-center justify-center gap-2 rounded-md px-5 text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]";

  if (kind === "secondary") {
    return `${base} border border-white/10 bg-white/[0.06] text-zinc-100 hover:bg-white/10`;
  }

  return `${base} border border-blue-300/30 bg-blue-500 text-white shadow-lg shadow-blue-950/30 hover:bg-blue-400`;
}

function bucketStatusText(bucket: PlannerPreviewBucket) {
  if (bucket.status === "completed") return "Complete";
  if (bucket.status === "empty") return "None";
  return bucket.count === 1 ? "1 session" : `${bucket.count} sessions`;
}

function bucketTone(bucket: PlannerPreviewBucket) {
  if (bucket.status === "completed") {
    return {
      card: "border-emerald-300/20 bg-emerald-300/10",
      badge: "bg-emerald-300/15 text-emerald-100",
      dot: "bg-emerald-300",
    };
  }

  if (bucket.status === "planned") {
    return {
      card: "border-blue-300/20 bg-blue-400/10",
      badge: "bg-blue-300/15 text-blue-100",
      dot: "bg-blue-300",
    };
  }

  return {
    card: "border-white/10 bg-black/20",
    badge: "bg-white/[0.06] text-zinc-400",
    dot: "bg-zinc-600",
  };
}

function PlannerRailTile({ bucket }: { bucket: PlannerPreviewBucket }) {
  const tone = bucketTone(bucket);
  const content = (
    <span className="flex min-w-0 items-center gap-3">
      <span className={`size-2 shrink-0 rounded-full ${tone.dot}`} aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <span className="block text-[11px] font-semibold uppercase text-zinc-400">
          {bucket.label}
        </span>
        <span className="mt-0.5 block truncate text-sm font-semibold text-white">
          {bucket.title}
        </span>
      </span>
      <span
        className={`shrink-0 rounded-md px-2 py-1 text-xs font-semibold ${tone.badge}`}
      >
        {bucketStatusText(bucket)}
      </span>
    </span>
  );
  const className = [
    "block min-w-0 rounded-md border px-3 py-2 transition-colors",
    tone.card,
    bucket.href ? "hover:border-white/20 hover:bg-white/[0.07]" : "",
  ].join(" ");

  if (!bucket.href) {
    return <div className={className}>{content}</div>;
  }

  return (
    <Link
      href={bucket.href}
      prefetch={false}
      className={`${className} focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]`}
    >
      {content}
    </Link>
  );
}

function PlannerRail({ preview }: { preview?: PlannerPreview }) {
  if (!preview) return null;

  const buckets = [preview.today, preview.tomorrow, preview.thisWeek];

  return (
    <div className="rounded-lg border border-white/10 bg-black/25 p-3 shadow-inner shadow-black/20">
      <div className="flex items-center gap-2 text-xs font-semibold uppercase text-blue-100/80">
        <CalendarDays className="size-4 text-blue-200" aria-hidden="true" />
        Schedule
      </div>
      <div className="mt-2 grid gap-2 lg:grid-cols-3">
        {buckets.map((bucket) => (
          <PlannerRailTile key={bucket.label} bucket={bucket} />
        ))}
      </div>
    </div>
  );
}

export default function UpNextHero({
  objective,
  objectives,
  plannerPreview,
}: {
  objective: PlannerObjective;
  objectives?: PlannerObjective[];
  plannerPreview?: PlannerPreview;
}) {
  const availableObjectives = useMemo(
    () => (objectives && objectives.length > 0 ? objectives : [objective]),
    [objective, objectives],
  );
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [startEarlyPromptOpen, setStartEarlyPromptOpen] = useState(false);

  useEffect(() => {
    if (selectedIndex >= availableObjectives.length) {
      setSelectedIndex(0);
    }
  }, [availableObjectives.length, selectedIndex]);

  const selectedObjective = availableObjectives[selectedIndex] ?? objective;
  const hasMultipleObjectives = availableObjectives.length > 1;

  useEffect(() => {
    setStartEarlyPromptOpen(false);
  }, [selectedObjective.id]);

  if (selectedObjective.source === "empty") {
    return <EmptyStatePlannerPrompt action={selectedObjective.cta} />;
  }

  const Icon = modalityIcon(selectedObjective.modality);
  const selectedDateLabel =
    selectedObjective.dateLabel ?? formatDate(selectedObjective.scheduledDate);
  const details = [
    selectedDateLabel,
    modalityLabel(selectedObjective.modality),
    selectedObjective.durationMinutes ? `${selectedObjective.durationMinutes} min` : null,
    selectedObjective.intensityLabel,
  ].filter((detail): detail is string => Boolean(detail));
  const scheduledDateText = selectedObjective.dateLabel
    ? selectedObjective.dateLabel.toLowerCase()
    : "its scheduled date";
  const previousObjective = () => {
    setSelectedIndex((index) =>
      index === 0 ? availableObjectives.length - 1 : index - 1,
    );
  };
  const nextObjective = () => {
    setSelectedIndex((index) => (index + 1) % availableObjectives.length);
  };

  return (
    <section className="relative overflow-hidden rounded-lg border border-blue-300/20 bg-[#09111c] shadow-2xl shadow-black/30">
      <div
        className="pointer-events-none absolute inset-0 bg-[linear-gradient(135deg,rgba(37,99,235,0.28),rgba(20,184,166,0.12)_46%,rgba(255,255,255,0.03))]"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute inset-0 opacity-25 [background-image:linear-gradient(135deg,rgba(255,255,255,0.08)_1px,transparent_1px)] [background-size:28px_28px]"
        aria-hidden="true"
      />
      <div className="relative flex min-h-[300px] flex-col gap-4 p-5 sm:p-6">
        <div className="flex min-w-0 flex-col justify-between gap-7">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-sm text-blue-100">
              <span className="inline-flex min-h-8 items-center gap-2 rounded-md border border-blue-200/20 bg-blue-400/15 px-3 text-sm font-semibold text-white">
                <Icon className="size-4" aria-hidden="true" />
                {heroLabel(selectedObjective)}
              </span>
              {details.map((detail, index) => (
                <span
                  key={`${detail}-${index}`}
                  className="inline-flex min-h-8 items-center rounded-md border border-white/10 bg-black/20 px-3 text-xs font-semibold text-blue-50/80"
                >
                  {detail}
                </span>
              ))}
              {hasMultipleObjectives ? (
                <span className="inline-flex min-h-8 items-center gap-1 rounded-md border border-white/10 bg-black/25 p-1">
                  <button
                    type="button"
                    className="inline-flex size-7 items-center justify-center rounded-md text-blue-50 transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-200"
                    aria-label="Previous today's activity"
                    onClick={previousObjective}
                  >
                    <ChevronLeft className="size-4" aria-hidden="true" />
                  </button>
                  <span
                    className="min-w-10 text-center text-xs font-semibold text-blue-50"
                    aria-live="polite"
                  >
                    {selectedIndex + 1} / {availableObjectives.length}
                  </span>
                  <button
                    type="button"
                    className="inline-flex size-7 items-center justify-center rounded-md text-blue-50 transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-200"
                    aria-label="Next today's activity"
                    onClick={nextObjective}
                  >
                    <ChevronRight className="size-4" aria-hidden="true" />
                  </button>
                </span>
              ) : null}
            </div>

            <h2 className="mt-7 max-w-4xl break-words text-4xl font-semibold tracking-normal text-white sm:text-5xl lg:text-6xl">
              {selectedObjective.title}
            </h2>
            {selectedObjective.description ? (
              <p className="mt-4 max-w-2xl text-base leading-7 text-blue-50/80">
                {selectedObjective.description}
              </p>
            ) : null}
            {selectedObjective.notes &&
            selectedObjective.notes !== selectedObjective.description ? (
              <p className="mt-2 max-w-2xl text-sm leading-6 text-blue-50/65">
                {selectedObjective.notes}
              </p>
            ) : null}
          </div>

          <div className="flex flex-col gap-3 border-t border-white/10 pt-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="min-w-0">
              {selectedObjective.summaryLabel ? (
                <p className="inline-flex max-w-full items-center gap-2 rounded-md border border-emerald-300/20 bg-emerald-300/10 px-3 py-1.5 text-sm font-semibold text-emerald-50">
                  <Clock3 className="size-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">{selectedObjective.summaryLabel}</span>
                </p>
              ) : (
                <p className="text-sm text-blue-50/65">Ready when you are.</p>
              )}
            </div>

            {selectedObjective.startEarlyCta ? (
              <div className="flex w-full shrink-0 flex-col gap-2 sm:w-auto sm:flex-row">
                <button
                  type="button"
                  className={`${ctaClass("primary")} w-full sm:w-auto`}
                  onClick={() => setStartEarlyPromptOpen(true)}
                >
                  {selectedObjective.startEarlyCta.label}
                  <ArrowRight className="size-4" aria-hidden="true" />
                </button>
              </div>
            ) : (
              <Link
                href={selectedObjective.cta.href}
                prefetch={false}
                className={`${ctaClass(selectedObjective.cta.kind)} w-full sm:w-auto`}
              >
                {selectedObjective.cta.label}
                <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
            )}
          </div>
        </div>

        <PlannerRail preview={plannerPreview} />
      </div>
      {startEarlyPromptOpen && selectedObjective.startEarlyCta ? (
        <div
          className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
          role="presentation"
          onClick={() => setStartEarlyPromptOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-lg border border-white/10 bg-[#101821] p-6 shadow-2xl shadow-black/40"
            role="dialog"
            aria-modal="true"
            aria-labelledby="start-early-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <span className="mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-md bg-blue-500/15 text-blue-100">
                <CalendarClock className="size-5" aria-hidden="true" />
              </span>
              <div>
                <h3 id="start-early-title" className="text-lg font-semibold text-white">
                  Start early?
                </h3>
                <p className="mt-2 text-sm leading-6 text-zinc-300">
                  This workout is scheduled for {scheduledDateText}. Starting now will log it
                  against today unless you choose otherwise.
                </p>
              </div>
            </div>
            <div className="mt-6 grid gap-2 sm:grid-cols-3">
              <Link
                href={selectedObjective.startEarlyCta.href}
                prefetch={false}
                className={`${ctaClass("primary")} min-h-11 px-3`}
              >
                Start now
              </Link>
              <Link
                href={selectedObjective.cta.href}
                prefetch={false}
                className={`${ctaClass("secondary")} min-h-11 px-3 text-center`}
              >
                Keep scheduled date
              </Link>
              <button
                type="button"
                className={`${ctaClass("secondary")} min-h-11 px-3`}
                onClick={() => setStartEarlyPromptOpen(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
