import Link from "next/link";
import {
  ArrowRight,
  Bike,
  Dumbbell,
  Footprints,
  HeartPulse,
  Sparkles,
} from "lucide-react";

import type { SuggestedWorkout, WorkoutModality } from "@/lib/app-hub/types";

function modalityIcon(modality: WorkoutModality) {
  if (modality === "bike") return Bike;
  if (modality === "strength") return Dumbbell;
  if (modality === "run") return Footprints;
  return Sparkles;
}

function modalityTone(modality: WorkoutModality) {
  if (modality === "bike") {
    return {
      card: "border-blue-300/15 bg-[linear-gradient(135deg,rgba(59,130,246,0.14),rgba(255,255,255,0.025))]",
      icon: "bg-blue-300/12 text-blue-200",
      visual: "bg-blue-300/60",
    };
  }

  if (modality === "run") {
    return {
      card: "border-teal-300/15 bg-[linear-gradient(135deg,rgba(45,212,191,0.13),rgba(255,255,255,0.025))]",
      icon: "bg-teal-300/12 text-teal-200",
      visual: "bg-teal-300/60",
    };
  }

  if (modality === "strength") {
    return {
      card: "border-amber-300/15 bg-[linear-gradient(135deg,rgba(251,191,36,0.12),rgba(255,255,255,0.025))]",
      icon: "bg-amber-300/12 text-amber-200",
      visual: "bg-amber-300/60",
    };
  }

  if (modality === "mobility" || modality === "recovery") {
    return {
      card: "border-violet-300/15 bg-[linear-gradient(135deg,rgba(167,139,250,0.12),rgba(255,255,255,0.025))]",
      icon: "bg-violet-300/12 text-violet-200",
      visual: "bg-violet-300/60",
    };
  }

  return {
    card: "border-white/10 bg-white/[0.03]",
    icon: "bg-white/5 text-blue-200",
    visual: "bg-white/25",
  };
}

function deterministicSeed(suggestion: SuggestedWorkout) {
  return [...`${suggestion.id}:${suggestion.title}`].reduce(
    (total, char) => total + char.charCodeAt(0),
    suggestion.durationMinutes ?? 0,
  );
}

function RunPreview({ seed }: { seed: number }) {
  const points = [42, 34, 36 + (seed % 9), 19, 24, 13, 28, 18]
    .map((y, index) => `${index * 14},${y}`)
    .join(" ");

  return (
    <svg
      aria-hidden="true"
      className="h-full min-h-20 w-full opacity-90"
      data-testid="suggestion-run-profile"
      viewBox="0 0 98 48"
      preserveAspectRatio="none"
    >
      <polyline
        fill="none"
        points={points}
        stroke="rgba(94,234,212,0.75)"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="4"
      />
      <path
        d={`M0 48 L${points.replaceAll(" ", " L")} L98 48 Z`}
        fill="rgba(45,212,191,0.12)"
      />
    </svg>
  );
}

function BikePreview({ seed }: { seed: number }) {
  const blocks = [2, 3, 4, 3, 5, 4, 2, 3].map((zone, index) => (
    <rect
      key={`${zone}-${index}`}
      x={index*12} y={80-(38+((seed+index*11)%28))} width={10} height={38+((seed+index*11)%28)} rx={2}
      className={[
        "",
        zone >= 5
          ? "fill-yellow-300/70"
          : zone >= 4
            ? "fill-blue-300/70"
            : "fill-blue-300/35",
      ].join(" ")}
    />
  ));

  return (
    <svg viewBox="0 0 96 80" preserveAspectRatio="none"
      aria-hidden="true"
      className="flex h-20 w-full items-end gap-1 opacity-90"
      data-testid="suggestion-bike-blocks"
    >
      {blocks}
    </svg>
  );
}

function StrengthPreview({ seed }: { seed: number }) {
  const groups = ["Push", "Pull", "Legs", "Core"];

  return (
    <div
      aria-hidden="true"
      className="grid h-20 w-full grid-cols-4 items-end gap-1.5 opacity-90"
      data-testid="suggestion-strength-bars"
    >
      {groups.map((group, index) => (
        <span key={group} className="flex min-w-0 flex-col items-center gap-1">
          <svg viewBox="0 0 20 52" className="h-14 w-full" preserveAspectRatio="none">
            <rect x={0} y={52-(18+((seed+index*17)%34))} width={20} height={18+((seed+index*17)%34)} rx={2} className="fill-amber-300/65" />
          </svg>
          <span className="max-w-full truncate text-[9px] font-semibold uppercase text-amber-100/70">
            {group}
          </span>
        </span>
      ))}
    </div>
  );
}

function RecoveryPreview({ durationMinutes }: { durationMinutes: number | null }) {
  const zones = ["Hips", "T-spine", "Calves"];

  return (
    <div
      aria-hidden="true"
      className="flex h-20 w-full items-end justify-between gap-2 opacity-90"
      data-testid="suggestion-recovery-icons"
    >
      {zones.map((zone) => (
        <span
          key={zone}
          className="flex flex-1 flex-col items-center gap-1 rounded-md border border-violet-200/15 bg-violet-300/10 px-1.5 py-2"
        >
          <HeartPulse className="size-4 text-violet-200" />
          <span className="max-w-full truncate text-[9px] font-semibold uppercase text-violet-100/70">
            {zone}
          </span>
        </span>
      ))}
      <span className="rounded-md border border-violet-200/15 bg-violet-300/15 px-2 py-1 text-[10px] font-semibold text-violet-100">
        {durationMinutes ? `${durationMinutes}m` : "Open"}
      </span>
    </div>
  );
}

function SuggestedWorkoutVisual({ suggestion }: { suggestion: SuggestedWorkout }) {
  const seed = deterministicSeed(suggestion);

  if (suggestion.modality === "run") return <RunPreview seed={seed} />;
  if (suggestion.modality === "bike") return <BikePreview seed={seed} />;
  if (suggestion.modality === "strength") return <StrengthPreview seed={seed} />;
  if (suggestion.modality === "mobility" || suggestion.modality === "recovery") {
    return <RecoveryPreview durationMinutes={suggestion.durationMinutes} />;
  }

  return (
    <div className="flex h-20 w-full items-end gap-1 opacity-75" aria-hidden="true">
      {["h-4", "h-6", "h-5", "h-8", "h-10", "h-7", "h-12", "h-9"].map(
        (height, index) => (
          <span
            key={`${height}-${index}`}
            className={`w-full rounded-t-sm ${height} bg-white/15`}
          />
        ),
      )}
    </div>
  );
}

export default function SuggestedWorkoutCard({
  suggestion,
}: {
  suggestion: SuggestedWorkout;
}) {
  const Icon = modalityIcon(suggestion.modality);
  const tone = modalityTone(suggestion.modality);
  const durationLabel = suggestion.durationMinutes
    ? `${suggestion.durationMinutes} min`
    : "Open duration";

  return (
    <Link
      href={suggestion.href}
      prefetch={false}
      className={[
        "group relative flex min-h-40 flex-col overflow-hidden rounded-lg border p-4 transition-colors hover:bg-white/[0.07] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]",
        tone.card,
      ].join(" ")}
    >
      <div className="relative flex items-start justify-between gap-3">
        <div className={`grid size-10 place-items-center rounded-lg ${tone.icon}`}>
          <Icon className="size-5" aria-hidden="true" />
        </div>
        <ArrowRight
          className="size-4 text-zinc-500 transition-colors group-hover:text-white"
          aria-hidden="true"
        />
      </div>
      <div className="relative mt-4 grid flex-1 grid-cols-[minmax(0,0.9fr)_minmax(7.5rem,1fr)] items-end gap-4">
        <div className="min-w-0 self-start">
          <h3 className="break-words text-base font-semibold text-white">{suggestion.title}</h3>
          <p className="mt-1 text-sm text-zinc-400">{durationLabel}</p>
        </div>
        <div className="min-w-0 overflow-hidden">
          <SuggestedWorkoutVisual suggestion={suggestion} />
        </div>
      </div>
    </Link>
  );
}
