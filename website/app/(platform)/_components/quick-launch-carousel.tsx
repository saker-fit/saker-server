import Link from "next/link";
import { Bike, Dumbbell, Footprints, Sparkles } from "lucide-react";

import SuggestedWorkoutCard from "@/app/(platform)/_components/suggested-workout-card";
import type { CtaAction, SuggestedWorkout } from "@/lib/app-hub/types";

function iconForAction(label: string) {
  const normalized = label.toLowerCase();
  if (normalized.includes("ride")) return Bike;
  if (normalized.includes("run")) return Footprints;
  if (normalized.includes("builder") || normalized.includes("strength")) return Dumbbell;
  return Sparkles;
}

function toneForAction(label: string) {
  const normalized = label.toLowerCase();
  if (normalized.includes("ride")) {
    return "border-blue-300/20 bg-blue-400/10 text-blue-100";
  }

  if (normalized.includes("run")) {
    return "border-teal-300/20 bg-teal-400/10 text-teal-100";
  }

  if (normalized.includes("builder") || normalized.includes("strength")) {
    return "border-violet-300/20 bg-violet-400/10 text-violet-100";
  }

  return "border-white/10 bg-white/[0.04] text-white";
}

export default function QuickLaunchCarousel({
  actions,
  suggestions,
}: {
  actions: CtaAction[];
  suggestions: SuggestedWorkout[];
}) {
  const cardioSuggestions = suggestions.filter(
    (suggestion) => suggestion.modality === "bike" || suggestion.modality === "run",
  );

  return (
    <section className="space-y-3">
      <div className="flex items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase text-zinc-500">Quick Launch</p>
          <h2 className="mt-1 text-xl font-semibold text-white">Start from here</h2>
        </div>
        <span className="hidden rounded-md border border-white/10 bg-white/[0.03] px-2 py-1 text-xs text-zinc-500 sm:inline-flex">
          {cardioSuggestions.length} suggested
        </span>
      </div>

      <div
        className="grid gap-3 sm:grid-cols-3"
        aria-label="Quick launch actions"
      >
        {actions.length > 0 ? (
          actions.map((action) => {
            const Icon = iconForAction(action.label);
            return (
              <Link
                key={`${action.href}-${action.label}`}
                href={action.href}
                prefetch={false}
                className={[
                  "group relative flex min-h-14 min-w-0 items-center justify-center gap-2 overflow-hidden rounded-lg border px-4 text-sm font-semibold transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]",
                  toneForAction(action.label),
                ].join(" ")}
              >
                <span
                  className="absolute inset-x-0 bottom-0 h-px bg-gradient-to-r from-transparent via-white/20 to-transparent"
                  aria-hidden="true"
                />
                <Icon className="size-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{action.label}</span>
              </Link>
            );
          })
        ) : (
          <div className="min-h-14 rounded-lg border border-dashed border-white/15 bg-white/[0.03] px-4 py-3 text-sm text-zinc-500 sm:col-span-3">
            No launch actions available.
          </div>
        )}
      </div>

      <div className="pt-1">
        <p className="text-xs uppercase text-zinc-500">Suggestions</p>
        <h3 className="mt-1 text-lg font-semibold text-white">Suggested sessions</h3>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
        {cardioSuggestions.length > 0 ? (
          cardioSuggestions.map((suggestion) => (
            <SuggestedWorkoutCard key={suggestion.id} suggestion={suggestion} />
          ))
        ) : (
          <div className="rounded-lg border border-dashed border-white/15 bg-white/[0.03] p-4 text-sm leading-6 text-zinc-500 sm:col-span-2 2xl:col-span-3">
            Suggested sessions will appear after templates or planner history are available.
          </div>
        )}
      </div>
    </section>
  );
}
