"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bike,
  CalendarDays,
  CheckCircle2,
  Clock3,
  Dumbbell,
  Footprints,
  Gauge,
  HeartPulse,
  Link2,
  ListFilter,
  Pencil,
  PersonStanding,
  Search,
  ShieldOff,
  TimerReset,
  Unlink,
  UploadCloud,
  Waves,
  X,
  type LucideIcon,
} from "lucide-react";
import { useActionState, useEffect, useMemo, useRef, useState } from "react";

import { activityHref } from "@/lib/activities/activity-model";
import { createPortal, useFormStatus } from "react-dom";

import { isArenaEnabled } from "@/lib/arena/feature.mjs";
import {
  linkActivityToPlanAction,
  setActivityPerformanceExclusionAction,
  uploadFitActivityAction,
  updateHealthActivityAction,
  updateLoggedWorkoutAction,
  type ActivityEditActionResult,
  type ActivityPlanLinkActionResult,
  type FitActivityUploadActionResult,
} from "@/app/(platform)/activities/actions";
import type {
  ActivityHistoryData,
  ActivityHistoryDistanceUnit,
  ActivityHistoryItem,
  ActivityHistoryModality,
  ActivityHistoryPlanFilter,
  ActivityHistoryRange,
  ActivityHistorySourceFilter,
  ActivityHistoryTypeFilter,
} from "@/lib/activities/activity-history-data";

type FilterOption<T extends string> = {
  label: string;
  value: T;
};

const rangeOptions: Array<FilterOption<ActivityHistoryRange>> = [
  { label: "30D", value: "30d" },
  { label: "90D", value: "90d" },
  { label: "365D", value: "365d" },
  { label: "All", value: "all" },
];

const typeOptions: Array<FilterOption<ActivityHistoryTypeFilter>> = [
  { label: "All", value: "all" },
  { label: "Run", value: "run" },
  { label: "Bike", value: "bike" },
  { label: "Swim", value: "swim" },
  { label: "Walk", value: "walk" },
  { label: "Strength", value: "strength" },
  { label: "Mobility", value: "mobility" },
  { label: "Recovery", value: "recovery" },
  { label: "Other", value: "other" },
];

const sourceOptions: Array<FilterOption<ActivityHistorySourceFilter>> = [
  { label: "All sources", value: "all" },
  { label: "Saker workouts", value: "saker_workout" },
  { label: "Logged workouts", value: "logged_workout" },
  { label: "Health activities", value: "health_activity" },
];

const planOptions: Array<FilterOption<ActivityHistoryPlanFilter>> = [
  { label: "All plan states", value: "all" },
  { label: "Plan linked", value: "linked" },
  { label: "Unlinked", value: "unlinked" },
];

const focusRing =
  "focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]";
const activityEditInitialState: ActivityEditActionResult = { ok: false, message: "" };
const activityPlanLinkInitialState: ActivityPlanLinkActionResult = {
  ok: false,
  message: "",
  requiresConfirmation: false,
  plannedWorkoutId: null,
};
const fitUploadInitialState: FitActivityUploadActionResult = {
  ok: false,
  message: "",
  activityId: null,
  activityDate: null,
  duplicate: false,
  planLinked: false,
};

function formatDuration(minutes: number | null | undefined) {
  if (minutes == null || minutes <= 0) return null;
  if (minutes < 60) return `${Math.round(minutes)} min`;
  const hours = Math.floor(minutes / 60);
  const remainder = Math.round(minutes % 60);
  return remainder > 0 ? `${hours}h ${remainder}m` : `${hours}h`;
}

function formatDistance(meters: number | null | undefined, unit: ActivityHistoryDistanceUnit) {
  if (meters == null || meters <= 0) return null;
  const value = unit === "km" ? meters / 1000 : meters / 1609.344;
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${unit}`;
}

function PerformanceEligibilityControl({
  activity,
}: {
  activity: ActivityHistoryItem;
}) {
  const router = useRouter();
  const [state, action, pending] = useActionState(
    setActivityPerformanceExclusionAction,
    activityEditInitialState,
  );

  useEffect(() => {
    if (state.ok) router.refresh();
  }, [router, state.ok]);

  return (
    <form action={action} className="rounded-lg border border-white/10 bg-black/20 p-4">
      <input type="hidden" name="activity_id" value={activity.id} />
      <input
        type="hidden"
        name="excluded"
        value={activity.performanceExcluded ? "false" : "true"}
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="min-w-0">
          <span className="flex items-center gap-2 text-sm font-semibold text-white">
            <ShieldOff className="size-4 text-zinc-400" aria-hidden="true" />
            Performance eligibility
          </span>
          <span className="mt-1 block text-xs leading-5 text-zinc-500">
            {activity.performanceExcluded
              ? "This activity is ignored by attributes, records, and Trials."
              : "This activity can contribute to attributes, records, and Trials."}
          </span>
        </span>
        <button
          type="submit"
          disabled={pending}
          className={`inline-flex min-h-10 items-center rounded-md border border-white/10 px-3 text-sm font-semibold text-white transition-colors hover:bg-white/10 disabled:cursor-wait disabled:opacity-60 ${focusRing}`}
        >
          {pending
            ? "Saving…"
            : activity.performanceExcluded
              ? "Include in Performance"
              : "Exclude from Performance"}
        </button>
      </div>
      {state.message ? (
        <p
          role="status"
          className={`mt-3 text-xs ${state.ok ? "text-emerald-300" : "text-rose-300"}`}
        >
          {state.message}
        </p>
      ) : null}
    </form>
  );
}

function formatWeightKg(weightKg: number | null | undefined, unit: "kg" | "lbs") {
  if (weightKg == null || weightKg <= 0) return null;
  const converted = unit === "kg" ? weightKg : weightKg * 2.20462;
  const rounded = Math.round(converted * 10) / 10;
  return `${rounded.toLocaleString("en-US", {
    maximumFractionDigits: 1,
  })} ${unit}`;
}

function formatElevation(
  meters: number | null | undefined,
  distanceUnit: ActivityHistoryDistanceUnit,
) {
  if (meters == null || meters <= 0) return null;
  const value = distanceUnit === "mi" ? meters * 3.28084 : meters;
  return `${Math.round(value).toLocaleString("en-US")} ${
    distanceUnit === "mi" ? "ft" : "m"
  }`;
}

function formatPace(
  seconds: number | null,
  unit: ActivityHistoryDistanceUnit,
) {
  if (seconds == null || seconds <= 0) return "—";
  const rounded = Math.round(seconds);
  return `${Math.floor(rounded / 60)}:${String(rounded % 60).padStart(2, "0")} /${unit}`;
}

function formatAverageNumber(value: number) {
  return value.toLocaleString("en-US", {
    maximumFractionDigits: 1,
  });
}

function inputNumberValue(value: number | null | undefined) {
  return value == null || value <= 0 ? "" : String(Math.round(value * 10) / 10);
}

function distanceInputValue(meters: number | null | undefined, unit: ActivityHistoryDistanceUnit) {
  if (meters == null || meters <= 0) return "";
  const value = unit === "mi" ? meters / 1609.344 : meters / 1000;
  return String(Math.round(value * 100) / 100);
}

function formatDate(date: string) {
  const [year, month, day] = date.split("-").map((part) => Number.parseInt(part, 10));
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

function formatDateTime(value: string | null | undefined, timeZone: string) {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).format(parsed);
}

function formatSource(value: ActivityHistoryItem["source"]) {
  if (value === "saker_workout") return "Saker workout";
  if (value === "logged_workout") return "Logged workout";
  return "Health activity";
}

function displaySource(activity: ActivityHistoryItem) {
  return activity.details.sourceLabel || formatSource(activity.source);
}

function sourceBadge(activity: ActivityHistoryItem) {
  if (activity.source === "health_activity") {
    if (activity.details.sourceLabel === "FIT upload") {
      return {
        label: "FIT",
        className: "border-cyan-300/20 bg-cyan-400/10 text-cyan-100",
      };
    }
    return {
      label: "Health",
      className: "border-emerald-300/20 bg-emerald-400/10 text-emerald-100",
    };
  }

  if (activity.source === "logged_workout") {
    return {
      label: "Manual",
      className: "border-amber-300/20 bg-amber-300/10 text-amber-100",
    };
  }

  return {
    label: activity.modality === "strength" ? "Builder" : isArenaEnabled() ? "Arena" : "Saker",
    className: "border-blue-300/20 bg-blue-400/10 text-blue-100",
  };
}

function modalityTone(modality: ActivityHistoryModality) {
  if (modality === "run") {
    return {
      icon: "bg-emerald-300/10 text-emerald-200",
      border: "border-l-emerald-300/70",
      chart: "bg-emerald-300/65",
    };
  }

  if (modality === "bike") {
    return {
      icon: "bg-blue-300/10 text-blue-200",
      border: "border-l-blue-300/70",
      chart: "bg-blue-300/65",
    };
  }

  if (modality === "swim") {
    return {
      icon: "bg-cyan-300/10 text-cyan-200",
      border: "border-l-cyan-300/70",
      chart: "bg-cyan-300/65",
    };
  }

  if (modality === "walk") {
    return {
      icon: "bg-amber-300/10 text-amber-200",
      border: "border-l-amber-300/70",
      chart: "bg-amber-300/65",
    };
  }

  if (modality === "strength") {
    return {
      icon: "bg-red-300/10 text-red-200",
      border: "border-l-red-300/70",
      chart: "bg-amber-300/65",
    };
  }

  if (modality === "mobility" || modality === "recovery") {
    return {
      icon: "bg-violet-300/10 text-violet-200",
      border: "border-l-violet-300/70",
      chart: "bg-violet-300/65",
    };
  }

  return {
    icon: "bg-white/[0.06] text-zinc-300",
    border: "border-l-white/25",
    chart: "bg-white/25",
  };
}

function modalityIcon(modality: ActivityHistoryModality): LucideIcon {
  if (modality === "run") return Footprints;
  if (modality === "bike") return Bike;
  if (modality === "swim") return Waves;
  if (modality === "walk") return PersonStanding;
  if (modality === "strength") return Dumbbell;
  if (modality === "mobility" || modality === "recovery") return HeartPulse;
  return Activity;
}

function setParam(params: URLSearchParams, key: string, value: string | null, defaultValue?: string) {
  if (!value || value === defaultValue) {
    params.delete(key);
  } else {
    params.set(key, value);
  }
}

function hrefFromParams(pathname: string, params: URLSearchParams) {
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

function groupActivitiesByDate(activities: ActivityHistoryItem[]) {
  const groups: Array<{ date: string; activities: ActivityHistoryItem[] }> = [];

  for (const activity of activities) {
    const last = groups[groups.length - 1];
    if (last?.date === activity.date) {
      last.activities.push(activity);
    } else {
      groups.push({ date: activity.date, activities: [activity] });
    }
  }

  return groups;
}

function ActivityMetricCard({
  icon: Icon,
  label,
  value,
  tone,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  tone: string;
}) {
  return (
    <div className="relative min-h-28 overflow-hidden rounded-lg border border-white/10 bg-[linear-gradient(180deg,rgba(255,255,255,0.055),rgba(255,255,255,0.025))] p-4">
      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-gradient-to-r from-transparent via-white/20 to-transparent"
        aria-hidden="true"
      />
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-zinc-400">{label}</p>
          <p className="mt-3 break-words text-3xl font-semibold text-white">{value}</p>
        </div>
        <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-black/20">
          <Icon className={`size-5 ${tone}`} aria-hidden="true" />
        </span>
      </div>
    </div>
  );
}

function SegmentControl<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Array<FilterOption<T>>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div>
      <p className="mb-2 text-sm font-medium text-zinc-400">{label}</p>
      <div className="flex flex-wrap gap-1 rounded-lg border border-white/10 bg-black/20 p-1">
        {options.map((option) => {
          const active = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              onClick={() => onChange(option.value)}
              className={[
                "min-h-10 rounded-md px-3 text-sm font-semibold transition-colors",
                focusRing,
                active
                  ? "bg-blue-500 text-white"
                  : "text-zinc-400 hover:bg-white/10 hover:text-white",
              ].join(" ")}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function FilterSelect<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Array<FilterOption<T>>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <label className="block">
      <span className="mb-2 block text-sm font-medium text-zinc-400">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value as T)}
        className={`min-h-10 w-full rounded-md border border-white/10 bg-black/30 px-3 text-sm font-medium text-white ${focusRing}`}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function ActivityFilters({
  data,
  onUpdate,
}: {
  data: ActivityHistoryData;
  onUpdate: (updates: Partial<Record<"range" | "type" | "source" | "plan" | "q", string | null>>) => void;
}) {
  const [query, setQuery] = useState(data.filters.q);

  useEffect(() => {
    setQuery(data.filters.q);
  }, [data.filters.q]);

  return (
    <section className="rounded-lg border border-white/10 bg-[linear-gradient(180deg,rgba(255,255,255,0.045),rgba(255,255,255,0.02))] p-4">
      <div className="flex items-center gap-2 text-sm font-semibold text-white">
        <ListFilter className="size-4 text-blue-300" aria-hidden="true" />
        Filters
      </div>

      <div className="mt-4 grid gap-4 2xl:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
        <SegmentControl
          label="Range"
          options={rangeOptions}
          value={data.filters.range}
          onChange={(range) => onUpdate({ range })}
        />
        <SegmentControl
          label="Type"
          options={typeOptions}
          value={data.filters.type}
          onChange={(type) => onUpdate({ type })}
        />
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.7fr)]">
        <FilterSelect
          label="Source"
          options={sourceOptions}
          value={data.filters.source}
          onChange={(source) => onUpdate({ source })}
        />
        <FilterSelect
          label="Plan"
          options={planOptions}
          value={data.filters.plan}
          onChange={(plan) => onUpdate({ plan })}
        />
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onUpdate({ q: query });
          }}
        >
          <label className="block">
            <span className="mb-2 block text-sm font-medium text-zinc-400">Search</span>
            <span className="flex min-h-10 items-center gap-2 rounded-md border border-white/10 bg-black/30 px-3">
              <Search className="size-4 shrink-0 text-zinc-500" aria-hidden="true" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Title, type, notes, exercise"
                className="min-w-0 flex-1 bg-transparent text-sm text-white outline-none placeholder:text-zinc-600"
              />
              {query ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => {
                    setQuery("");
                    onUpdate({ q: null });
                  }}
                  className={`grid size-7 place-items-center rounded-md text-zinc-500 transition-colors hover:bg-white/10 hover:text-white ${focusRing}`}
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              ) : null}
            </span>
          </label>
        </form>
      </div>
    </section>
  );
}

function TrainingAverages({ data }: { data: ActivityHistoryData }) {
  const planLabel =
    data.planStats.adherencePercent != null
      ? `${data.planStats.adherencePercent}% adherence`
      : data.activePlan.source === "active_plan"
        ? "No completed plan days"
        : "No active plan";
  const periodRows = [
    {
      label: "Activities",
      weekly: formatAverageNumber(data.averages.weekly.activities),
      monthly: formatAverageNumber(data.averages.monthly.activities),
    },
    {
      label: "Training time",
      weekly: formatDuration(data.averages.weekly.durationMinutes) ?? "0 min",
      monthly: formatDuration(data.averages.monthly.durationMinutes) ?? "0 min",
    },
    {
      label: "Distance",
      weekly:
        formatDistance(
          data.averages.weekly.distanceMeters,
          data.profile.distanceUnit,
        ) ?? "0",
      monthly:
        formatDistance(
          data.averages.monthly.distanceMeters,
          data.profile.distanceUnit,
        ) ?? "0",
    },
    {
      label: "Elevation",
      weekly:
        formatElevation(
          data.averages.weekly.elevationGainMeters,
          data.profile.distanceUnit,
        ) ?? "0",
      monthly:
        formatElevation(
          data.averages.monthly.elevationGainMeters,
          data.profile.distanceUnit,
        ) ?? "0",
    },
    {
      label: "Strength volume",
      weekly:
        formatWeightKg(
          data.averages.weekly.strengthVolumeKg,
          data.profile.weightUnit,
        ) ?? "0",
      monthly:
        formatWeightKg(
          data.averages.monthly.strengthVolumeKg,
          data.profile.weightUnit,
        ) ?? "0",
    },
  ];

  return (
    <section className="overflow-hidden rounded-lg border border-white/10 bg-[#10151c]">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/10 px-5 py-4">
        <div>
          <div className="flex items-center gap-2">
            <BarChart3 className="size-5 text-blue-300" aria-hidden="true" />
            <h2 className="text-lg font-semibold text-white">Training averages</h2>
          </div>
          <p className="mt-1 text-sm text-zinc-400">
            Averages across {data.window.label.toLowerCase()}.
          </p>
        </div>
        <div className="rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-right">
          <p className="text-sm font-semibold text-white">{planLabel}</p>
          <p className="mt-0.5 text-sm text-zinc-500">
            Plan adherence through {formatDate(data.planStats.throughDate)}
          </p>
        </div>
      </div>

      <div className="grid xl:grid-cols-[minmax(0,1.45fr)_minmax(22rem,0.55fr)]">
        <div className="overflow-x-auto p-5">
          <div className="min-w-[34rem]">
            <div className="grid grid-cols-[minmax(10rem,1fr)_minmax(8rem,0.7fr)_minmax(8rem,0.7fr)] border-b border-white/10 pb-2 text-sm font-semibold text-zinc-400">
              <span>Metric</span>
              <span>Per week</span>
              <span>Per month</span>
            </div>
            {periodRows.map((row) => (
              <div
                key={row.label}
                className="grid grid-cols-[minmax(10rem,1fr)_minmax(8rem,0.7fr)_minmax(8rem,0.7fr)] border-b border-white/[0.06] py-3 text-sm last:border-0"
              >
                <span className="font-medium text-zinc-300">{row.label}</span>
                <span className="font-semibold text-white">{row.weekly}</span>
                <span className="font-semibold text-white">{row.monthly}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="grid gap-3 border-t border-white/10 p-5 sm:grid-cols-3 xl:grid-cols-1 xl:border-l xl:border-t-0">
          <div className="rounded-lg border border-white/10 bg-black/20 p-4">
            <div className="flex items-center gap-2 text-sm text-zinc-400">
              <TimerReset className="size-4 text-emerald-300" aria-hidden="true" />
              Run pace
            </div>
            <p className="mt-2 text-xl font-semibold text-white">
              {formatPace(
                data.averages.runPaceSecondsPerUnit,
                data.profile.distanceUnit,
              )}
            </p>
          </div>
          <div className="rounded-lg border border-white/10 bg-black/20 p-4">
            <div className="flex items-center gap-2 text-sm text-zinc-400">
              <Gauge className="size-4 text-blue-300" aria-hidden="true" />
              Bike speed
            </div>
            <p className="mt-2 text-xl font-semibold text-white">
              {data.averages.bikeSpeedPerHour != null
                ? `${data.averages.bikeSpeedPerHour.toFixed(1)} ${data.profile.distanceUnit}/h`
                : "—"}
            </p>
          </div>
          <div className="rounded-lg border border-white/10 bg-black/20 p-4">
            <div className="flex items-center gap-2 text-sm text-zinc-400">
              <HeartPulse className="size-4 text-red-300" aria-hidden="true" />
              Average heart rate
            </div>
            <p className="mt-2 text-xl font-semibold text-white">
              {data.averages.averageHeartRateBpm != null
                ? `${data.averages.averageHeartRateBpm} bpm`
                : "—"}
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

function SourceWarningStrip({ data }: { data: ActivityHistoryData }) {
  const failedSources = [
    ["Saker workouts", data.sourceStatus.sakerWorkouts],
    ["Logged workouts", data.sourceStatus.loggedWorkouts],
    ["Health activities", data.sourceStatus.healthActivities],
    ["Active plan", data.sourceStatus.activePlan],
    ["Planned workouts", data.sourceStatus.plannedWorkouts],
  ] as const;
  const labels = failedSources
    .filter(([, status]) => status === "error")
    .map(([label]) => label);

  if (labels.length === 0) return null;

  return (
    <section className="rounded-lg border border-amber-300/20 bg-amber-300/10 p-3">
      <div className="flex items-start gap-2 text-sm text-amber-100">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <p>
          Activity data is partially unavailable:{" "}
          <span className="font-semibold">{labels.join(", ")}</span>.
        </p>
      </div>
    </section>
  );
}

function FitUploadSubmitButton() {
  const { pending } = useFormStatus();

  return (
    <button
      type="submit"
      disabled={pending}
      className={`inline-flex min-h-11 w-full shrink-0 items-center justify-center gap-2 rounded-md bg-blue-500 px-4 text-sm font-semibold text-white transition-colors hover:bg-blue-400 disabled:cursor-wait disabled:opacity-70 ${focusRing}`}
    >
      <UploadCloud className="size-4" aria-hidden="true" />
      {pending ? "Importing..." : "Import activity"}
    </button>
  );
}

function FitActivityUploadDialog() {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [open, setOpen] = useState(false);
  const [topNavActions, setTopNavActions] = useState<HTMLElement | null>(null);
  const [state, action] = useActionState(
    uploadFitActivityAction,
    fitUploadInitialState,
  );

  useEffect(() => {
    setTopNavActions(document.getElementById("platform-top-nav-actions"));
    // The Import & export page links here with ?import=fit to open this dialog.
    if (new URLSearchParams(window.location.search).get("import") === "fit") setOpen(true);
  }, []);

  useEffect(() => {
    if (!state.ok || !state.message) return;
    formRef.current?.reset();
    router.refresh();
  }, [router, state.message, state.ok]);

  useEffect(() => {
    if (!open) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open]);

  return (
    <>
      {topNavActions
        ? createPortal(
            <button
              type="button"
              onClick={() => setOpen(true)}
              className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-blue-500 px-3.5 text-sm font-semibold text-white transition-colors hover:bg-blue-400 ${focusRing}`}
              aria-haspopup="dialog"
              aria-expanded={open}
            >
              <UploadCloud className="size-4" aria-hidden="true" />
              <span>Import</span>
            </button>,
            topNavActions,
          )
        : null}

      {open ? (
        <div
          className="fixed inset-0 z-[70] grid place-items-center bg-black/65 p-4 backdrop-blur-sm"
          role="presentation"
          onClick={() => setOpen(false)}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="fit-import-title"
            className="w-full max-w-lg overflow-hidden rounded-xl border border-white/10 bg-[#0b0f14] shadow-2xl shadow-black/50"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-white/10 px-5 py-4">
              <div>
                <h2 id="fit-import-title" className="text-base font-semibold text-white">
                  Import a FIT activity
                </h2>
                <p className="mt-1 text-sm text-zinc-500">
                  Garmin, Zwift, and other FIT-compatible apps
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className={`grid size-9 shrink-0 place-items-center rounded-lg text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-white ${focusRing}`}
                aria-label="Close FIT import"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>

            <div className="p-5">
              <p id="fit-upload-help" className="text-sm leading-6 text-zinc-400">
                The activity syncs to your Saker account and appears on Activities,
                Calendar, and connected Saker apps. A clear same-day planned workout
                match is linked automatically.
              </p>

              <form ref={formRef} action={action} className="mt-5 space-y-3">
                <label className="block">
                  <span className="mb-2 block text-sm font-semibold text-zinc-200">
                    FIT activity file
                  </span>
                  <input
                    type="file"
                    name="fit_file"
                    accept=".fit,application/octet-stream,application/vnd.ant.fit"
                    aria-describedby="fit-upload-help fit-upload-limit"
                    required
                    className={`min-h-11 w-full rounded-md border border-white/10 bg-black/25 px-3 py-2 text-sm text-zinc-300 file:mr-3 file:rounded-md file:border-0 file:bg-white/10 file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-white ${focusRing}`}
                  />
                </label>
                <p id="fit-upload-limit" className="text-sm text-zinc-500">
                  Maximum file size: 4 MB.
                </p>
                <FitUploadSubmitButton />
              </form>

              <div aria-live="polite" className="mt-3 min-h-5">
                {state.message ? (
                  <p className={`text-sm ${state.ok ? "text-emerald-200" : "text-red-200"}`}>
                    {state.message}
                    {state.activityDate ? (
                      <>
                        {" "}
                        <Link
                          href={`/calendar?selected=${encodeURIComponent(state.activityDate)}&date=${encodeURIComponent(state.activityDate)}`}
                          className={`font-semibold underline decoration-white/30 underline-offset-4 hover:text-white ${focusRing}`}
                        >
                          View on calendar
                        </Link>
                      </>
                    ) : null}
                  </p>
                ) : null}
              </div>
            </div>
          </section>
        </div>
      ) : null}
    </>
  );
}

function ActivityListItem({
  activity,
  data,
  href,
  selected,
}: {
  activity: ActivityHistoryItem;
  data: ActivityHistoryData;
  href: string;
  selected: boolean;
}) {
  const Icon = modalityIcon(activity.modality);
  const tone = modalityTone(activity.modality);
  const badge = sourceBadge(activity);
  const metrics = [
    formatDuration(activity.durationMinutes),
    formatDistance(activity.distanceMeters, data.profile.distanceUnit),
    activity.strengthVolumeKg != null ? formatWeightKg(activity.strengthVolumeKg, data.profile.weightUnit) : null,
    activity.caloriesKcal != null ? `${Math.round(activity.caloriesKcal)} kcal` : null,
    activity.avgHrBpm != null ? `${Math.round(activity.avgHrBpm)} bpm avg` : null,
  ].filter(Boolean);

  return (
    <Link
      href={href}
      scroll={false}
      className={[
        "block rounded-lg border p-4 transition-colors",
        "border-l-4",
        tone.border,
        focusRing,
        selected
          ? "border-blue-300/50 bg-blue-400/10 shadow-inner shadow-blue-950/30"
          : "border-white/10 bg-[linear-gradient(180deg,rgba(255,255,255,0.04),rgba(255,255,255,0.018))] hover:border-white/20 hover:bg-white/[0.06]",
      ].join(" ")}
    >
      <div className="flex items-start gap-3">
        <span className={`grid size-10 shrink-0 place-items-center rounded-lg ${tone.icon}`}>
          <Icon className="size-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="truncate text-base font-semibold text-white">{activity.title}</h3>
              <p className="mt-1 text-sm text-zinc-500">
                {formatDateTime(activity.completedAt, data.profile.timezone) ??
                  formatDate(activity.date)}
              </p>
            </div>
            <span className="rounded-md border border-white/10 px-2 py-1 text-sm capitalize text-zinc-400">
              {activity.modality}
            </span>
          </div>
          <p className="mt-3 text-sm text-zinc-400">
            {metrics.length > 0 ? metrics.join(" · ") : displaySource(activity)}
          </p>
          <div className="mt-3 flex flex-wrap gap-2 text-sm">
            <span className={`rounded-md border px-2 py-1 font-semibold ${badge.className}`}>
              {badge.label}
            </span>
            {activity.linkedToPlan ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-400/10 px-2 py-1 text-emerald-200">
                <Link2 className="size-3" aria-hidden="true" />
                {activity.linkedPlanTitle ?? "Plan linked"}
              </span>
            ) : (
              <span className="rounded-md bg-white/[0.04] px-2 py-1 text-zinc-500">
                Unlinked
              </span>
            )}
            {activity.duplicateOf ? (
              <span className="rounded-md bg-amber-400/10 px-2 py-1 text-amber-200">
                Second record · counted once
              </span>
            ) : null}
          </div>
        </div>
      </div>
    </Link>
  );
}

function ActivityTimeline({
  data,
  pathname,
}: {
  data: ActivityHistoryData;
  pathname: string;
}) {
  const groups = useMemo(() => groupActivitiesByDate(data.activities), [data.activities]);

  function activityHref(activityId: string) {
    const params = new URLSearchParams();
    setParam(params, "range", data.filters.range, "90d");
    setParam(params, "type", data.filters.type, "all");
    setParam(params, "source", data.filters.source, "all");
    setParam(params, "plan", data.filters.plan, "all");
    setParam(params, "q", data.filters.q);
    params.set("activity", activityId);
    return hrefFromParams(pathname, params);
  }

  if (data.activities.length === 0) {
    return <ActivitiesEmptyState data={data} />;
  }

  return (
    <section className="space-y-5">
      {groups.map((group) => (
        <div key={group.date}>
          <div className="mb-2 flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-white">{formatDate(group.date)}</h2>
            <span className="text-sm text-zinc-500">
              {group.activities.length} activit{group.activities.length === 1 ? "y" : "ies"}
            </span>
          </div>
          <div className="space-y-3">
            {group.activities.map((activity) => (
              <ActivityListItem
                key={activity.id}
                activity={activity}
                data={data}
                href={activityHref(activity.id)}
                selected={data.selectedActivity?.id === activity.id}
              />
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}

function ActivitiesEmptyState({ data }: { data: ActivityHistoryData }) {
  const hasActivePlan = data.activePlan.source === "active_plan";
  const arenaEnabled = isArenaEnabled();
  const showArenaLink = arenaEnabled && !hasActivePlan;

  return (
    <section className="rounded-lg border border-dashed border-white/20 bg-[linear-gradient(135deg,rgba(59,130,246,0.12),rgba(20,184,166,0.06),rgba(255,255,255,0.025))] p-6">
      <div className="flex items-center gap-3 text-white">
        <Activity className="size-5 text-blue-300" aria-hidden="true" />
        <h2 className="text-lg font-semibold">No activities found</h2>
      </div>
      <p className="mt-3 max-w-2xl text-sm leading-6 text-zinc-400">
        {hasActivePlan
          ? arenaEnabled
            ? "Completed planned sessions will appear here after Builder, Arena, or device sync creates an activity record."
            : "Completed planned sessions will appear here after the Saker app or device sync creates an activity record."
          : "Synced workouts, imported lifts, and Health Connect activities will appear here as your training history fills in."}
      </p>
      <div className="mt-5 flex flex-wrap gap-3">
        <Link
          href="/builder"
          className={`inline-flex min-h-10 items-center gap-2 rounded-md border border-blue-300/30 bg-blue-500 px-4 text-sm font-semibold text-white shadow-lg shadow-blue-950/30 transition-colors hover:bg-blue-400 ${focusRing}`}
        >
          <Dumbbell className="size-4" aria-hidden="true" />
          Builder
        </Link>
        <Link
          href={showArenaLink ? "/arena" : "/calendar"}
          className={`inline-flex min-h-10 items-center gap-2 rounded-md border border-white/10 px-4 text-sm font-semibold text-white transition-colors hover:bg-white/10 ${focusRing}`}
        >
          {showArenaLink ? (
            <Activity className="size-4" aria-hidden="true" />
          ) : (
            <CalendarDays className="size-4" aria-hidden="true" />
          )}
          {showArenaLink ? "Arena" : "Calendar"}
        </Link>
      </div>
    </section>
  );
}

function DetailMetric({
  label,
  value,
}: {
  label: string;
  value: string | null;
}) {
  if (!value) return null;

  return (
    <div className="rounded-lg border border-white/10 bg-black/20 p-3">
      <p className="text-sm text-zinc-400">{label}</p>
      <p className="mt-1 text-base font-semibold text-white">{value}</p>
    </div>
  );
}

function ActivityEditMessage({ state }: { state: ActivityEditActionResult }) {
  if (!state.message) return null;
  return (
    <p className={`text-sm ${state.ok ? "text-emerald-300" : "text-red-300"}`} role={state.ok ? "status" : "alert"}>
      {state.message}
    </p>
  );
}

function ActivityEditSubmitButton() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className={`inline-flex min-h-10 items-center justify-center rounded-md border border-blue-400/40 bg-blue-500 px-4 text-sm font-semibold text-white transition-colors hover:bg-blue-400 disabled:cursor-wait disabled:opacity-70 ${focusRing}`}
    >
      {pending ? "Saving..." : "Save"}
    </button>
  );
}

function ActivityEditForm({
  activity,
  data,
  onCancel,
}: {
  activity: ActivityHistoryItem;
  data: ActivityHistoryData;
  onCancel: () => void;
}) {
  const router = useRouter();
  const editable = activity.source === "health_activity" || activity.source === "logged_workout";
  const actionFunction =
    activity.source === "logged_workout"
      ? updateLoggedWorkoutAction
      : updateHealthActivityAction;
  const [state, action] = useActionState(
    actionFunction,
    activityEditInitialState,
  );
  const fieldClass = `min-h-10 w-full rounded-md border border-white/10 bg-black/30 px-3 text-sm text-white ${focusRing}`;
  const labelClass = "mb-2 block text-sm font-medium text-zinc-300";

  useEffect(() => {
    if (!state.ok) return;
    router.refresh();
    onCancel();
  }, [onCancel, router, state.ok]);

  if (!editable) return null;

  return (
    <form
      action={action}
      className="rounded-lg border border-blue-300/20 bg-[#0b1624] p-4"
    >
      <input type="hidden" name="activity_id" value={activity.id} />
      <input type="hidden" name="distance_unit" value={data.profile.distanceUnit} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-white">Edit activity</h3>
          <p className="mt-1 text-sm text-zinc-400">
            Correct the details athletes use to understand this session.
          </p>
        </div>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <label>
          <span className={labelClass}>Name</span>
          <input name="name" defaultValue={activity.title} maxLength={120} required className={fieldClass} />
        </label>
        {activity.source === "health_activity" ? (
          <label>
            <span className={labelClass}>Type</span>
            <input name="activity_type" defaultValue={activity.activityType} maxLength={60} required className={fieldClass} />
          </label>
        ) : null}
        <label>
          <span className={labelClass}>Duration (min)</span>
          <input
            name="duration_minutes"
            type="number"
            min={0}
            max={10080}
            step="0.1"
            defaultValue={inputNumberValue(activity.durationMinutes)}
            className={fieldClass}
          />
        </label>
        {activity.source === "health_activity" ? (
          <>
            <label>
              <span className={labelClass}>Distance ({data.profile.distanceUnit})</span>
              <input
                name="distance"
                type="number"
                min={0}
                max={1000}
                step="0.01"
                defaultValue={distanceInputValue(activity.distanceMeters, data.profile.distanceUnit)}
                className={fieldClass}
              />
            </label>
            <label>
              <span className={labelClass}>Calories</span>
              <input
                name="calories"
                type="number"
                min={0}
                max={50000}
                step={1}
                defaultValue={inputNumberValue(activity.caloriesKcal)}
                className={fieldClass}
              />
            </label>
            <label>
              <span className={labelClass}>Average heart rate</span>
              <input
                name="avg_hr"
                type="number"
                min={30}
                max={240}
                step={1}
                defaultValue={inputNumberValue(activity.avgHrBpm)}
                className={fieldClass}
              />
            </label>
            <label>
              <span className={labelClass}>Max heart rate</span>
              <input
                name="max_hr"
                type="number"
                min={30}
                max={240}
                step={1}
                defaultValue={inputNumberValue(activity.maxHrBpm)}
                className={fieldClass}
              />
            </label>
          </>
        ) : null}
        <label className="sm:col-span-2">
          <span className={labelClass}>Notes</span>
          <textarea
            name="notes"
            rows={4}
            maxLength={1000}
            defaultValue={activity.details.notes ?? ""}
            className={`${fieldClass} py-2`}
          />
        </label>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <ActivityEditSubmitButton />
        <button
          type="button"
          onClick={onCancel}
          className={`inline-flex min-h-10 items-center justify-center rounded-md border border-white/10 px-4 text-sm font-semibold text-zinc-200 transition-colors hover:bg-white/10 ${focusRing}`}
        >
          Cancel
        </button>
        <ActivityEditMessage state={state} />
      </div>
    </form>
  );
}

function PlanLinkSubmitButton({
  replacing,
}: {
  replacing: boolean;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className={`inline-flex min-h-10 items-center justify-center rounded-md bg-blue-500 px-4 text-sm font-semibold text-white transition-colors hover:bg-blue-400 disabled:cursor-wait disabled:opacity-70 ${focusRing}`}
    >
      {pending
        ? "Updating..."
        : replacing
          ? "Replace existing link"
          : "Link activity"}
    </button>
  );
}

function PlanLinkDialog({
  activity,
  data,
  open,
  onClose,
}: {
  activity: ActivityHistoryItem;
  data: ActivityHistoryData;
  open: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [selectedPlanId, setSelectedPlanId] = useState(
    activity.planCandidates.find(
      (candidate) => candidate.isLinkedToCurrentActivity,
    )?.plannedWorkoutId.toString() ??
      activity.planCandidates[0]?.plannedWorkoutId.toString() ??
      "",
  );
  const [state, action] = useActionState(
    linkActivityToPlanAction,
    activityPlanLinkInitialState,
  );
  const selectedCandidate =
    activity.planCandidates.find(
      (candidate) =>
        String(candidate.plannedWorkoutId) === selectedPlanId,
    ) ?? null;
  const replacing =
    (selectedCandidate?.linkedActivityId != null &&
      !selectedCandidate.isLinkedToCurrentActivity) ||
    (state.requiresConfirmation &&
      state.plannedWorkoutId === selectedPlanId);

  useEffect(() => {
    if (!state.ok) return;
    router.refresh();
    onClose();
  }, [onClose, router, state.ok]);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[80] grid place-items-center bg-black/70 p-4 backdrop-blur-sm"
      role="presentation"
      onClick={onClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="plan-link-title"
        className="w-full max-w-xl overflow-hidden rounded-xl border border-white/10 bg-[#0b0f14] shadow-2xl shadow-black/60"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-white/10 px-5 py-4">
          <div>
            <h2 id="plan-link-title" className="text-lg font-semibold text-white">
              Link activity to plan
            </h2>
            <p className="mt-1 text-sm text-zinc-400">
              {activity.title} · {formatDate(activity.date)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close plan link"
            className={`grid size-9 place-items-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white ${focusRing}`}
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <form action={action} className="p-5">
          <input type="hidden" name="activity_id" value={activity.id} />
          <input
            type="hidden"
            name="planned_workout_id"
            value={selectedPlanId}
          />
          <input
            type="hidden"
            name="allow_reassign"
            value={replacing ? "true" : "false"}
          />
          <p className="text-sm leading-6 text-zinc-400">
            Plans are ordered by activity type, duration, and distance. Only
            workouts scheduled for this day are shown.
          </p>

          {activity.planCandidates.length > 0 ? (
            <div className="mt-4 space-y-2">
              {activity.planCandidates.map((candidate, index) => {
                const selected =
                  String(candidate.plannedWorkoutId) === selectedPlanId;
                const candidateMetrics = [
                  formatDuration(candidate.durationMinutes),
                  formatDistance(
                    candidate.distanceMeters,
                    data.profile.distanceUnit,
                  ),
                ].filter(Boolean);
                return (
                  <label
                    key={String(candidate.plannedWorkoutId)}
                    className={[
                      "flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors",
                      selected
                        ? "border-blue-300/50 bg-blue-400/10"
                        : "border-white/10 bg-black/20 hover:border-white/20",
                    ].join(" ")}
                  >
                    <input
                      type="radio"
                      name="plan_choice"
                      value={String(candidate.plannedWorkoutId)}
                      checked={selected}
                      onChange={() =>
                        setSelectedPlanId(
                          String(candidate.plannedWorkoutId),
                        )
                      }
                      className="mt-1 size-4 accent-blue-500"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-white">
                          {candidate.title}
                        </span>
                        {index === 0 ? (
                          <span className="rounded-md bg-blue-400/15 px-2 py-0.5 text-sm text-blue-100">
                            Best match
                          </span>
                        ) : null}
                      </span>
                      <span className="mt-1 block text-sm capitalize text-zinc-400">
                        {[candidate.modality, ...candidateMetrics]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                      {candidate.linkedActivityId ? (
                        <span
                          className={`mt-2 block text-sm ${
                            candidate.isLinkedToCurrentActivity
                              ? "text-emerald-300"
                              : "text-amber-200"
                          }`}
                        >
                          {candidate.isLinkedToCurrentActivity
                            ? "Currently linked to this activity"
                            : `Already linked to ${candidate.linkedActivityTitle}`}
                        </span>
                      ) : null}
                    </span>
                  </label>
                );
              })}
            </div>
          ) : (
            <div className="mt-4 rounded-lg border border-dashed border-white/15 bg-black/20 p-4">
              <p className="text-sm text-zinc-300">
                No planned workouts are scheduled for this day.
              </p>
              <Link
                href="/builder"
                className={`mt-3 inline-flex min-h-10 items-center rounded-md border border-white/10 px-3 text-sm font-semibold text-white hover:bg-white/10 ${focusRing}`}
              >
                Open Builder
              </Link>
            </div>
          )}

          {replacing ? (
            <div className="mt-4 rounded-lg border border-amber-300/25 bg-amber-300/10 p-3 text-sm leading-6 text-amber-100">
              <strong>Are you sure?</strong> This plan is already linked to{" "}
              {selectedCandidate?.linkedActivityTitle ?? "another activity"}. Replacing it will leave
              that activity unlinked.
            </div>
          ) : null}

          {state.message ? (
            <p
              className={`mt-3 text-sm ${
                state.ok ? "text-emerald-300" : "text-red-300"
              }`}
              role={state.ok ? "status" : "alert"}
            >
              {state.message}
            </p>
          ) : null}

          <div className="mt-5 flex flex-wrap items-center gap-3">
            {activity.planCandidates.length > 0 ? (
              <PlanLinkSubmitButton replacing={replacing} />
            ) : null}
            <button
              type="button"
              onClick={onClose}
              className={`inline-flex min-h-10 items-center rounded-md border border-white/10 px-4 text-sm font-semibold text-zinc-200 hover:bg-white/10 ${focusRing}`}
            >
              Cancel
            </button>
            {activity.linkedToPlan ? (
              <button
                type="submit"
                name="intent"
                value="unlink"
                className={`ml-auto inline-flex min-h-10 items-center gap-2 rounded-md border border-white/10 px-3 text-sm font-semibold text-zinc-300 hover:bg-white/10 hover:text-white ${focusRing}`}
              >
                <Unlink className="size-4" aria-hidden="true" />
                Remove link
              </button>
            ) : null}
          </div>
        </form>
      </section>
    </div>
  );
}

function ActivityDetailPanel({
  activity,
  data,
  performanceEnabled,
  onClose,
}: {
  activity: ActivityHistoryItem | null;
  data: ActivityHistoryData;
  performanceEnabled: boolean;
  onClose?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [planLinkOpen, setPlanLinkOpen] = useState(false);

  useEffect(() => {
    setEditing(false);
    setPlanLinkOpen(false);
  }, [activity?.id]);

  if (!activity) {
    return (
      <aside className="rounded-lg border border-dashed border-white/15 bg-white/[0.03] p-5">
        <p className="text-sm text-zinc-500">Select an activity to inspect the session.</p>
      </aside>
    );
  }

  const Icon = modalityIcon(activity.modality);
  const badge = sourceBadge(activity);
  const strengthVolume = formatWeightKg(activity.strengthVolumeKg, data.profile.weightUnit);
  const editable =
    activity.source === "health_activity" ||
    activity.source === "logged_workout";

  return (
    <>
    <aside className="max-h-none overflow-visible rounded-lg border border-white/10 bg-[#10151c] xl:max-h-[calc(100vh-7rem)] xl:overflow-y-auto">
      <div className="flex items-start justify-between gap-3 border-b border-white/10 p-5">
        <div className="min-w-0">
          <p className="text-sm uppercase text-blue-300">Activity detail</p>
          <div className="mt-2 flex items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-black/30">
              <Icon className="size-5 text-white" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-xl font-semibold text-white">{activity.title}</h2>
              <p className="mt-1 text-sm text-zinc-500">
                {displaySource(activity)} - {formatDate(activity.date)}
              </p>
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setPlanLinkOpen(true)}
            className={`inline-flex min-h-10 items-center gap-2 rounded-lg border border-white/10 px-3 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 ${focusRing}`}
          >
            <Link2 className="size-4" aria-hidden="true" />
            {activity.linkedToPlan ? "Change plan" : "Link to plan"}
          </button>
          {editable && !editing ? (
            <button
              type="button"
              onClick={() => setEditing(true)}
              className={`inline-flex min-h-10 items-center gap-2 rounded-lg border border-white/10 px-3 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 ${focusRing}`}
            >
              <Pencil className="size-4" aria-hidden="true" />
              Edit
            </button>
          ) : null}
        {onClose ? (
          <button
            type="button"
            aria-label="Close activity detail"
            onClick={onClose}
            className={`grid size-10 shrink-0 place-items-center rounded-lg border border-white/10 text-zinc-400 transition-colors hover:bg-white/10 hover:text-white ${focusRing}`}
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        ) : null}
        </div>
      </div>

      <div className="space-y-5 p-5">
        <div className="flex flex-wrap gap-2 text-sm">
          <span className="rounded-md border border-white/10 bg-black/20 px-2 py-1 capitalize text-zinc-300">
            {activity.modality}
          </span>
          <span className={`rounded-md border px-2 py-1 font-semibold ${badge.className}`}>
            {badge.label}
          </span>
          {activity.linkedToPlan ? (
            <span className="inline-flex items-center gap-1 rounded-md border border-emerald-400/30 bg-emerald-400/10 px-2 py-1 text-emerald-200">
              <CheckCircle2 className="size-3" aria-hidden="true" />
              Plan linked
            </span>
          ) : (
            <span className="rounded-md border border-white/10 bg-black/20 px-2 py-1 text-zinc-500">
              Not linked to plan
            </span>
          )}
        </div>
        {activity.duplicateOf ? (
          <p className="rounded-lg border border-amber-400/20 bg-amber-400/[0.06] px-3 py-2 text-sm leading-6 text-amber-100">
            This is a second record of a session that is already in your list, recorded at the same
            time. It stays here so you can edit it or link it, and it is counted once in your totals,
            calendar and dashboard.
          </p>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <DetailMetric
            label="Completed"
            value={formatDateTime(activity.completedAt, data.profile.timezone)}
          />
          <DetailMetric
            label="Started"
            value={formatDateTime(activity.details.startedAt, data.profile.timezone)}
          />
          <DetailMetric label="Duration" value={formatDuration(activity.durationMinutes)} />
          <DetailMetric label="Distance" value={formatDistance(activity.distanceMeters, data.profile.distanceUnit)} />
          <DetailMetric
            label="Calories"
            value={activity.caloriesKcal != null ? `${Math.round(activity.caloriesKcal)} kcal` : null}
          />
          <DetailMetric
            label="Avg HR"
            value={activity.avgHrBpm != null ? `${Math.round(activity.avgHrBpm)} bpm` : null}
          />
          <DetailMetric
            label="Max HR"
            value={activity.maxHrBpm != null ? `${Math.round(activity.maxHrBpm)} bpm` : null}
          />
          <DetailMetric
            label="Elevation"
            value={formatElevation(
              activity.elevationGainMeters,
              data.profile.distanceUnit,
            )}
          />
          <DetailMetric label="Strength volume" value={strengthVolume} />
        </div>

        {editing ? (
          <ActivityEditForm
            activity={activity}
            data={data}
            onCancel={() => setEditing(false)}
          />
        ) : null}

        {activity.linkedToPlan ? (
          <section className="rounded-lg border border-emerald-400/20 bg-emerald-400/10 p-4">
            <p className="text-sm font-medium text-emerald-200">Plan match</p>
            <p className="mt-2 text-base font-semibold text-emerald-50">
              {activity.linkedPlanTitle ?? "Planned workout"}
            </p>
          </section>
        ) : null}

        {activity.details.notes ? (
          <section className="rounded-lg border border-white/10 bg-black/20 p-4">
            <p className="text-sm uppercase text-zinc-500">Notes</p>
            <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-zinc-300">
              {activity.details.notes}
            </p>
          </section>
        ) : null}

        {performanceEnabled ? (
          <PerformanceEligibilityControl key={activity.id} activity={activity} />
        ) : null}

        {activity.details.exercises.length > 0 ? (
          <section>
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-semibold text-white">Completed exercises</h3>
              <span className="text-sm text-zinc-500">{activity.completedSetCount} sets</span>
            </div>
            {activity.source === "logged_workout" && activityHref(activity.id) ? (
              <Link
                href={activityHref(activity.id) as string}
                prefetch={false}
                className={`mt-3 inline-flex min-h-10 items-center gap-2 rounded-lg border border-white/10 px-3 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 ${focusRing}`}
              >
                <BarChart3 className="size-4" aria-hidden="true" />
                Open the full session
              </Link>
            ) : null}
            <div className="mt-3 space-y-3">
              {activity.details.exercises.map((exercise) => (
                <article key={exercise.id} className="rounded-lg border border-white/10 bg-black/20 p-4">
                  <h4 className="text-sm font-semibold text-white">{exercise.name}</h4>
                  {exercise.notes ? (
                    <p className="mt-1 text-sm text-zinc-500">{exercise.notes}</p>
                  ) : null}
                  {exercise.sets.length > 0 ? (
                    <div className="mt-3 space-y-2">
                      {exercise.sets.map((set, index) => {
                        const setParts = [
                          set.setNumber != null ? `Set ${set.setNumber}` : `Set ${index + 1}`,
                          set.reps != null ? `${set.reps} reps` : null,
                          set.weightKg != null ? formatWeightKg(set.weightKg, data.profile.weightUnit) : null,
                          set.rpe != null ? `RPE ${set.rpe}` : null,
                          set.setType,
                        ].filter(Boolean);

                        return (
                          <div key={`${exercise.id}:${index}`} className="rounded-md bg-white/[0.04] px-3 py-2">
                            <p className="text-sm text-zinc-300">{setParts.join(" - ")}</p>
                            {set.notes ? <p className="mt-1 text-sm text-zinc-500">{set.notes}</p> : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </article>
              ))}
            </div>
          </section>
        ) : null}

        <div className="flex flex-wrap gap-3">
          <Link
            href={activity.calendarHref}
            className={`inline-flex min-h-10 items-center gap-2 rounded-md border border-white/10 px-3 text-sm font-semibold text-white transition-colors hover:bg-white/10 ${focusRing}`}
          >
            <CalendarDays className="size-4" aria-hidden="true" />
            Calendar context
          </Link>
        </div>
      </div>
    </aside>
      {planLinkOpen ? (
        <PlanLinkDialog
          activity={activity}
          data={data}
          open
          onClose={() => setPlanLinkOpen(false)}
        />
      ) : null}
    </>
  );
}

export default function SakerActivitiesPage({
  data,
  performanceEnabled = false,
}: {
  data: ActivityHistoryData;
  performanceEnabled?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname() || "/activities";
  const searchParams = useSearchParams();
  const [mobileDetailOpen, setMobileDetailOpen] = useState(Boolean(data.filters.activity));
  const totalDistance = formatDistance(data.metrics.distanceMeters, data.profile.distanceUnit) ?? "0";
  const totalDuration = formatDuration(data.metrics.durationMinutes) ?? "0 min";

  useEffect(() => {
    setMobileDetailOpen(Boolean(data.filters.activity));
  }, [data.filters.activity]);

  function updateFilters(updates: Partial<Record<"range" | "type" | "source" | "plan" | "q", string | null>>) {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(updates)) {
      const defaultValue =
        key === "range"
          ? "90d"
          : key === "type" || key === "source" || key === "plan"
            ? "all"
            : undefined;
      setParam(params, key, value ?? null, defaultValue);
    }
    params.delete("activity");
    router.replace(hrefFromParams(pathname, params), { scroll: false });
  }

  function closeMobileDetail() {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("activity");
    setMobileDetailOpen(false);
    router.replace(hrefFromParams(pathname, params), { scroll: false });
  }

  return (
    <div className="space-y-5">
      <FitActivityUploadDialog />
      <section className="rounded-lg border border-white/10 bg-[#10151c] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Activity className="size-6 text-blue-300" aria-hidden="true" />
              <h1 className="text-3xl font-semibold tracking-tight text-white">
                Activities
              </h1>
            </div>
            <p className="mt-2 max-w-3xl text-base leading-7 text-zinc-400">
              Review completed training, understand your trends, and connect
              each activity to the work you planned.
            </p>
          </div>
          <div className="rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-sm text-zinc-300">
            <span className="font-semibold text-white">{data.window.label}</span>
            {data.activePlan.source === "active_plan" ? (
              <span className="ml-2 text-zinc-500">· {data.activePlan.title}</span>
            ) : null}
          </div>
        </div>

          <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <ActivityMetricCard
              icon={Activity}
              label="Activities"
              value={String(data.metrics.totalActivities)}
              tone="text-blue-300"
            />
            <ActivityMetricCard
              icon={CalendarDays}
              label="Active days"
              value={String(data.metrics.activeDays)}
              tone="text-emerald-300"
            />
            <ActivityMetricCard
              icon={Clock3}
              label="Training time"
              value={totalDuration}
              tone="text-violet-200"
            />
            <ActivityMetricCard
              icon={BarChart3}
              label="Distance"
              value={totalDistance}
              tone="text-amber-200"
            />
          </div>
      </section>

      <SourceWarningStrip data={data} />
      <TrainingAverages data={data} />
      <ActivityFilters data={data} onUpdate={updateFilters} />

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_460px] 2xl:grid-cols-[minmax(0,1fr)_520px]">
        <ActivityTimeline data={data} pathname={pathname} />
        <div className="hidden xl:sticky xl:top-24 xl:block">
          <ActivityDetailPanel
            activity={data.selectedActivity}
            data={data}
            performanceEnabled={performanceEnabled}
          />
        </div>
      </div>

      {mobileDetailOpen && data.selectedActivity ? (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-[#080b10] p-4 xl:hidden">
          <ActivityDetailPanel
            activity={data.selectedActivity}
            data={data}
            performanceEnabled={performanceEnabled}
            onClose={closeMobileDetail}
          />
        </div>
      ) : null}
    </div>
  );
}
