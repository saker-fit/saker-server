import {
  Activity,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  CircleGauge,
  Clock3,
  Dumbbell,
  Footprints,
  Gauge,
  HeartPulse,
  Medal,
  ShieldCheck,
  Sparkles,
  Target,
  TimerReset,
  TrendingUp,
  Trophy,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";

import AthleteCardExportButton from "@/app/(platform)/performance/_components/athlete-card-export-button";
import {
  BadgesSection,
  Medal as PassportMedal,
  PassportSection,
} from "@/app/(platform)/performance/_components/performance-collectibles";
import type { ProgressionBadges, ProgressionNextBadge } from "@/lib/progression/model";
import { pinnedMedals, type PassportData } from "@/lib/passport/passport-data";
import type { AthleteCardProgression } from "@/lib/performance/athlete-card-svg";
import type {
  AthleteAttribute,
  AttributeConfidence,
  EvidenceClass,
  PerformancePageData,
  PerformanceSection,
  SakerAttributeKey,
  TrendPoint,
} from "@/lib/performance/types";

const sections: Array<{
  key: PerformanceSection;
  label: string;
  href: string;
}> = [
  { key: "overview", label: "Overview", href: "/performance" },
  { key: "running", label: "Running", href: "/performance/running" },
  { key: "strength", label: "Strength", href: "/performance/strength" },
  { key: "hybrid", label: "Hybrid", href: "/performance/hybrid" },
  { key: "records", label: "Records", href: "/performance/records" },
  { key: "badges", label: "Badges", href: "/performance/badges" },
  { key: "passport", label: "Passport", href: "/performance/passport" },
];

export type PerformanceCollectibles = {
  badges: ProgressionBadges | null;
  nextBadges: ProgressionNextBadge[];
  passport: PassportData | null;
};

const attributeIcons: Record<SakerAttributeKey, LucideIcon> = {
  speed: Gauge,
  stamina: HeartPulse,
  strength: Dumbbell,
  power: Sparkles,
  work_capacity: Activity,
  discipline: ShieldCheck,
};

const confidenceStyles: Record<AttributeConfidence, string> = {
  insufficient: "border-white/10 bg-white/[0.04] text-zinc-500",
  low: "border-amber-300/20 bg-amber-300/10 text-amber-200",
  medium: "border-blue-300/20 bg-blue-300/10 text-blue-200",
  high: "border-emerald-300/20 bg-emerald-300/10 text-emerald-200",
};

function formatDuration(totalSeconds: number | null) {
  if (totalSeconds == null) return "—";
  const seconds = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
    : `${minutes}:${String(remainder).padStart(2, "0")}`;
}

function formatPace(seconds: number | null, unit: "mi" | "km") {
  if (seconds == null) return "—";
  return `${formatDuration(seconds)} /${unit}`;
}

function formatDistance(meters: number, unit: "mi" | "km") {
  const value = unit === "mi" ? meters / 1609.344 : meters / 1000;
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${unit}`;
}

function formatDate(value: string | null, timeZone = "UTC") {
  if (!value) return "No date";
  const dateOnly = value.length === 10;
  const parsed = new Date(dateOnly ? `${value}T12:00:00.000Z` : value);
  if (Number.isNaN(parsed.getTime())) return value;
  let zone = dateOnly ? "UTC" : timeZone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
  } catch {
    zone = "UTC";
  }
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: zone,
  }).format(parsed);
}

function AttributeDelta({ value }: { value: number | null }) {
  if (value == null || value === 0) {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-zinc-500">
        <ArrowRight className="size-3.5" aria-hidden="true" />
        {value === 0 ? "No change over 90 days" : "No 90-day comparison"}
      </span>
    );
  }
  const positive = value > 0;
  const Icon = positive ? ArrowUpRight : ArrowDownRight;
  return (
    <span
      className={`inline-flex items-center gap-1 text-xs font-semibold ${
        positive ? "text-emerald-300" : "text-amber-200"
      }`}
    >
      <Icon className="size-3.5" aria-hidden="true" />
      {positive ? "+" : ""}
      {value} over 90 days
    </span>
  );
}

function AttributeCard({
  attribute,
  compact = false,
}: {
  attribute: AthleteAttribute;
  compact?: boolean;
}) {
  const Icon = attributeIcons[attribute.key];
  return (
    <article
      className={`rounded-lg border border-white/10 bg-[linear-gradient(145deg,rgba(59,130,246,0.08),rgba(255,255,255,0.025))] ${
        compact ? "p-3" : "p-4"
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-blue-400/10 text-blue-200">
            <Icon className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 className="font-semibold text-white">{attribute.label}</h3>
            {!compact ? (
              <p className="mt-0.5 line-clamp-2 text-xs leading-5 text-zinc-500">
                {attribute.description}
              </p>
            ) : null}
          </div>
        </div>
        <span className="text-3xl font-semibold tabular-nums text-white">
          {attribute.score ?? "—"}
        </span>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span
          className={`rounded-md border px-2 py-1 text-[11px] font-semibold capitalize ${confidenceStyles[attribute.confidence]}`}
        >
          {attribute.confidence === "insufficient"
            ? "Insufficient data"
            : `${attribute.confidence} confidence`}
        </span>
        <AttributeDelta value={attribute.delta90d} />
      </div>
      {!compact ? (
        <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
          <div>
            <dt className="text-zinc-500">Strongest area</dt>
            <dd className="mt-0.5 text-zinc-200">
              {attribute.strongestArea ?? "Establishing"}
            </dd>
          </div>
          <div>
            <dt className="text-zinc-500">Limiter</dt>
            <dd className="mt-0.5 text-zinc-200">
              {attribute.limiter ?? "No clear limiter"}
            </dd>
          </div>
        </dl>
      ) : null}
    </article>
  );
}

function MiniTrend({
  points,
  suffix = "",
}: {
  points: TrendPoint[];
  suffix?: string;
}) {
  const visible = points.slice(-12);
  const peak = Math.max(0, ...visible.map((point) => point.value));
  const maximum = peak > 0 ? peak : 1;
  if (visible.length === 0) {
    return (
      <div className="grid h-24 place-items-center rounded-lg border border-dashed border-white/10 text-xs text-zinc-600">
        No trend yet
      </div>
    );
  }
  return (
    <div className="flex h-24 items-end gap-1 rounded-lg border border-white/10 bg-black/20 px-3 pb-3 pt-5">
      {visible.map((point) => (
        <svg
          key={point.date}
          aria-label={`${formatDate(point.date)}: ${point.value}${suffix}`}
          className="h-full min-w-0 flex-1 text-blue-400/70"
          viewBox="0 0 10 100" preserveAspectRatio="none"
        ><rect x="0" y={100 - (point.value > 0 ? Math.max(5, (point.value / maximum) * 100) : 2)} width="10" height={point.value > 0 ? Math.max(5, (point.value / maximum) * 100) : 2} fill="currentColor" rx="1" opacity={point.value > 0 ? 1 : 0.35} /></svg>
      ))}
    </div>
  );
}

function MetricCard({
  icon: Icon,
  label,
  value,
  caption,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  caption: string;
}) {
  return (
    <div className="rounded-lg border border-white/10 bg-white/[0.035] p-4">
      <div className="flex items-center gap-2 text-sm text-zinc-400">
        <Icon className="size-4 text-blue-300" aria-hidden="true" />
        {label}
      </div>
      <p className="mt-3 text-2xl font-semibold text-white">{value}</p>
      <p className="mt-1 text-xs text-zinc-500">{caption}</p>
    </div>
  );
}

function EmptyNotice({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-white/15 bg-white/[0.025] p-5 text-sm leading-6 text-zinc-400">
      {children}
    </div>
  );
}

function OverviewCollectibles({ collectibles }: { collectibles: PerformanceCollectibles | null }) {
  if (!collectibles) return null;
  const pinned = collectibles.passport?.status === "loaded" ? pinnedMedals(collectibles.passport.entries) : [];
  const next = collectibles.nextBadges.slice(0, 3);
  if (pinned.length === 0 && next.length === 0) return null;
  return (
    <section className="grid gap-3 lg:grid-cols-2">
      {next.length ? (
        <div className="rounded-lg border border-white/10 bg-white/[0.03] p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-semibold text-white">Next badges</h2>
            <Link href="/performance/badges" prefetch={false} className="text-xs font-semibold text-blue-300 hover:text-blue-200">
              All badges
            </Link>
          </div>
          <ul className="mt-3 space-y-3">
            {next.map((badge) => (
              <li key={badge.badgeKey + badge.tierIndex}>
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="truncate text-zinc-200">{badge.title}</span>
                  <span className="shrink-0 text-xs text-zinc-500">{Math.round(badge.progress * 100)}%</span>
                </div>
                <svg role="img" aria-label={`${Math.round(badge.progress * 100)}% toward ${badge.title}`} viewBox="0 0 100 4" preserveAspectRatio="none" className="mt-1.5 h-1.5 w-full rounded-full bg-white/10">
                  <rect x="0" y="0" width={Math.max(0, Math.min(100, Math.round(badge.progress * 100)))} height="4" rx="2" className="fill-blue-400" />
                </svg>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {pinned.length ? (
        <div className="rounded-lg border border-white/10 bg-white/[0.03] p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-semibold text-white">Pinned medals</h2>
            <Link href="/performance/passport" prefetch={false} className="text-xs font-semibold text-blue-300 hover:text-blue-200">
              Passport
            </Link>
          </div>
          <ul className="mt-3 flex flex-wrap gap-4">
            {pinned.map((entry) => (
              <li key={entry.id} className="flex items-center gap-3">
                <PassportMedal entry={entry} size="sm" />
                <span className="min-w-0 text-sm">
                  <span className="block max-w-[12rem] truncate text-zinc-200">{entry.eventName}</span>
                  <span className="block text-xs text-zinc-500">{entry.date ? formatDate(entry.date) : ""}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function OverviewSection({
  data,
  progression,
  collectibles,
}: {
  data: PerformancePageData;
  progression: AthleteCardProgression;
  collectibles: PerformanceCollectibles | null;
}) {
  return (
    <div className="space-y-6">
      <section className="overflow-hidden rounded-xl border border-blue-300/20 bg-[radial-gradient(circle_at_top_right,rgba(59,130,246,0.2),transparent_42%),linear-gradient(145deg,#111923,#0c1118)] p-5 shadow-xl shadow-black/20">
        <div className="flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.24em] text-blue-300">
              Saker Athlete Card
            </p>
            <h2 className="mt-2 text-3xl font-semibold text-white">
              {data.profile.displayName}
            </h2>
            {progression ? (
              <Link
                href="/progression"
                prefetch={false}
                className="mt-2 inline-flex items-center gap-2 rounded-md border border-amber-300/25 bg-amber-300/10 px-2.5 py-1 text-xs font-semibold text-amber-100 hover:bg-amber-300/15"
              >
                <Trophy className="size-3.5 text-amber-300" aria-hidden="true" />
                Saker Level {progression.level} · {progression.title}
              </Link>
            ) : null}
            <p className="mt-2 max-w-2xl text-sm leading-6 text-zinc-400">
              Six independent ratings built from eligible training evidence.
              There is intentionally no overall athlete score.
            </p>
          </div>
          <AthleteCardExportButton levelAvailable={progression != null} />
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-white/10 pt-4 text-xs text-zinc-500">
          <span>Updated {formatDate(data.generatedAt, data.profile.timezone)}</span>
          <span>Personal progress only</span>
        </div>
      </section>

      <OverviewCollectibles collectibles={collectibles} />

      <section>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-zinc-500">
              Saker Attributes
            </p>
            <h2 className="mt-1 text-xl font-semibold text-white">
              Current 90-day profile
            </h2>
          </div>
          <p className="text-xs text-zinc-500">
            Confidence reflects evidence coverage, not athletic ability.
          </p>
        </div>
        <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {data.attributes.map((attribute) => (
            <AttributeCard key={attribute.key} attribute={attribute} />
          ))}
        </div>
      </section>

      <section>
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-zinc-500">
            Current block
          </p>
          <h2 className="mt-1 text-xl font-semibold text-white">
            {data.overview.activeBlockName ?? "No active training block"}
          </h2>
          {data.overview.activeBlockStartedAt ? (
            <p className="mt-1 text-sm text-zinc-500">
              Started {formatDate(data.overview.activeBlockStartedAt)}
            </p>
          ) : null}
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard
            icon={Clock3}
            label="Weekly workload"
            value={`${data.overview.weeklyDurationMinutes} min`}
            caption="Eligible training duration"
          />
          <MetricCard
            icon={Footprints}
            label="Running"
            value={formatDistance(
              data.overview.weeklyRunDistanceMeters,
              data.profile.distanceUnit,
            )}
            caption="This week"
          />
          <MetricCard
            icon={Dumbbell}
            label="Strength"
            value={`${data.overview.weeklyCompletedSets} sets`}
            caption="Completed quality sets"
          />
          <MetricCard
            icon={Target}
            label="Plan completion"
            value={
              data.overview.planCompletionPercent == null
                ? "—"
                : `${data.overview.planCompletionPercent}%`
            }
            caption="Unplanned sessions earn no Discipline credit"
          />
        </div>
      </section>

      <section className="grid gap-3 lg:grid-cols-2">
        <div className="rounded-lg border border-white/10 bg-white/[0.03] p-4">
          <h3 className="flex items-center gap-2 font-semibold text-white">
            <TrendingUp className="size-4 text-emerald-300" aria-hidden="true" />
            Recent improvements
          </h3>
          <div className="mt-3 space-y-2">
            {data.overview.recentImprovements.length > 0 ? (
              data.overview.recentImprovements.map((attribute) => (
                <div
                  key={attribute.key}
                  className="flex items-center justify-between rounded-lg bg-black/20 px-3 py-2 text-sm"
                >
                  <span className="text-zinc-300">{attribute.label}</span>
                  <span className="font-semibold text-emerald-300">
                    +{attribute.delta90d}
                  </span>
                </div>
              ))
            ) : (
              <p className="text-sm leading-6 text-zinc-500">
                Complete enough eligible sessions across two 90-day windows to
                unlock personal-progress comparisons.
              </p>
            )}
          </div>
        </div>
        <div className="rounded-lg border border-amber-300/15 bg-amber-300/[0.06] p-4">
          <h3 className="flex items-center gap-2 font-semibold text-white">
            <CircleGauge className="size-4 text-amber-200" aria-hidden="true" />
            Current limiter
          </h3>
          <p className="mt-3 text-lg font-semibold text-amber-100">
            {data.overview.currentLimiter ?? "No clear limiter yet"}
          </p>
          <p className="mt-2 text-sm leading-6 text-zinc-400">
            Limiters are analysis prompts, not medical or coaching diagnoses.
          </p>
        </div>
      </section>
    </div>
  );
}

function RunningSection({ data }: { data: PerformancePageData }) {
  return (
    <div className="space-y-6">
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {data.running.bestEfforts.map((effort) => (
          <div
            key={effort.key}
            className="rounded-lg border border-white/10 bg-white/[0.03] p-4"
          >
            <p className="text-xs uppercase tracking-[0.14em] text-zinc-500">
              {effort.label}
            </p>
            <p className="mt-3 text-2xl font-semibold text-white">
              {effort.key === "longest"
                ? effort.achievedAt
                  ? formatDistance(
                      effort.distanceMeters,
                      data.profile.distanceUnit,
                    )
                  : "—"
                : effort.key === "short"
                  ? formatPace(effort.paceSecondsPerUnit, data.profile.distanceUnit)
                  : formatDuration(effort.durationSeconds)}
            </p>
            <p className="mt-1 text-xs text-zinc-500">
              {effort.key === "short"
                ? effort.durationSeconds
                  ? `Fastest ${effort.durationSeconds}s pace`
                  : "Top recorded speed"
                : effort.estimated
                  ? "Estimated from eligible activity"
                  : "Recorded effort"}
            </p>
            {effort.achievedAt ? (
              <p className="mt-2 text-xs text-zinc-600">
                {formatDate(effort.achievedAt, data.profile.timezone)}
              </p>
            ) : null}
          </div>
        ))}
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-lg border border-white/10 bg-white/[0.03] p-4">
          <h2 className="font-semibold text-white">Weekly mileage</h2>
          <p className="mt-1 text-sm text-zinc-500">
            Eligible running distance by week
          </p>
          <div className="mt-4">
            <MiniTrend
              points={data.running.weeklyDistance}
              suffix={` ${data.profile.distanceUnit}`}
            />
          </div>
        </div>
        <div className="rounded-lg border border-white/10 bg-white/[0.03] p-4">
          <h2 className="font-semibold text-white">Aerobic efficiency</h2>
          <p className="mt-1 text-sm text-zinc-500">
            Speed-to-heart-rate signal; only measured activities contribute
          </p>
          <div className="mt-4">
            <MiniTrend points={data.running.aerobicEfficiency} />
          </div>
        </div>
      </section>

      <section className="rounded-lg border border-white/10 bg-white/[0.03] p-4">
        <div className="flex items-center gap-2">
          <TimerReset className="size-4 text-blue-300" aria-hidden="true" />
          <h2 className="font-semibold text-white">Estimated race performances</h2>
        </div>
        <p className="mt-1 text-sm text-zinc-500">
          Riegel estimates are projections, never records.
        </p>
        {data.running.raceEstimates.length > 0 ? (
          <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {data.running.raceEstimates.map((estimate) => (
              <div
                key={estimate.distanceLabel}
                className="rounded-lg border border-blue-300/15 bg-blue-300/[0.06] p-4"
              >
                <p className="text-sm text-blue-200">{estimate.distanceLabel}</p>
                <p className="mt-2 text-2xl font-semibold text-white">
                  {formatDuration(estimate.durationSeconds)}
                </p>
                <p className="mt-1 text-xs text-zinc-500">
                  {estimate.sourceLabel}
                </p>
              </div>
            ))}
          </div>
        ) : (
          <div className="mt-4">
            <EmptyNotice>
              Record an eligible mile, 5K, or 10K effort to unlock projections.
            </EmptyNotice>
          </div>
        )}
      </section>

      <div className="grid gap-3 sm:grid-cols-2">
        <MetricCard
          icon={Footprints}
          label="Longest run"
          value={
            data.running.longestRunMeters == null
              ? "—"
              : formatDistance(
                  data.running.longestRunMeters,
                  data.profile.distanceUnit,
                )
          }
          caption="Longest eligible activity"
        />
        <MetricCard
          icon={Gauge}
          label="Average pace"
          value={formatPace(
            data.running.averagePaceSecondsPerUnit,
            data.profile.distanceUnit,
          )}
          caption="Distance-weighted across eligible runs"
        />
      </div>
    </div>
  );
}

function StrengthSection({ data }: { data: PerformancePageData }) {
  const unit = data.profile.weightUnit;
  const factor = unit === "kg" ? 1 : 2.20462;
  return (
    <div className="space-y-6">
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {data.strength.patterns.map((pattern) => (
          <div
            key={pattern.pattern}
            className="rounded-lg border border-white/10 bg-white/[0.03] p-4"
          >
            <div className="flex items-center justify-between gap-3">
              <p className="font-semibold text-white">{pattern.pattern}</p>
              {pattern.gapDays != null && pattern.gapDays >= 21 ? (
                <span className="rounded-md bg-amber-300/10 px-2 py-1 text-xs text-amber-200">
                  {pattern.gapDays}d gap
                </span>
              ) : null}
            </div>
            <p className="mt-3 text-2xl font-semibold text-white">
              {pattern.estimatedOneRepMaxKg == null
                ? "—"
                : `${Math.round(pattern.estimatedOneRepMaxKg * factor)} ${unit}`}
            </p>
            <p className="mt-1 text-xs text-zinc-500">Conservative estimated 1RM</p>
            <div className="mt-3 flex items-center justify-between text-xs text-zinc-500">
              <span>{pattern.completedSets} qualifying sets</span>
              <span>
                {pattern.relativeToBodyweight == null
                  ? "No bodyweight ratio"
                  : `${pattern.relativeToBodyweight}× BW`}
              </span>
            </div>
          </div>
        ))}
      </section>

      <section className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(18rem,0.6fr)]">
        <div className="rounded-lg border border-white/10 bg-white/[0.03] p-4">
          <h2 className="font-semibold text-white">Strength volume trend</h2>
          <p className="mt-1 text-sm text-zinc-500">
            Completed set volume by week
          </p>
          <div className="mt-4">
            <MiniTrend
              points={data.strength.volumeByWeekKg.map((point) => ({ ...point, value: Math.round(point.value * factor) }))}
              suffix={` ${unit}`}
            />
          </div>
        </div>
        <div className="grid gap-3">
          <MetricCard
            icon={Dumbbell}
            label="Completed sets"
            value={String(data.strength.completedSets)}
            caption="Current 90-day window"
          />
          <MetricCard
            icon={Trophy}
            label="Top estimated 1RM"
            value={
              data.strength.estimatedOneRepMaxKg == null
                ? "—"
                : `${Math.round(data.strength.estimatedOneRepMaxKg * factor)} ${unit}`
            }
            caption="Median of top qualifying observations"
          />
        </div>
      </section>

      <EmptyNotice>
        Estimated 1RM uses the lower of the Epley and Brzycki formulas for
        completed sets of 1–10 reps. Bodyweight movements without effective
        resistance are not assigned a precise load.
      </EmptyNotice>
    </div>
  );
}

function HybridSection({ data }: { data: PerformancePageData }) {
  return (
    <div className="space-y-6">
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          icon={Footprints}
          label="Running exposure"
          value={`${data.hybrid.runningMinutes90d} min`}
          caption="Current 90-day window"
        />
        <MetricCard
          icon={Dumbbell}
          label="Strength exposure"
          value={`${data.hybrid.strengthMinutes90d} min`}
          caption="Current 90-day window"
        />
        <MetricCard
          icon={BarChart3}
          label="Run / strength balance"
          value={
            data.hybrid.balancePercentRunning == null
              ? "—"
              : `${data.hybrid.balancePercentRunning} / ${100 - data.hybrid.balancePercentRunning}`
          }
          caption="Share of recorded training minutes"
        />
        <MetricCard
          icon={Target}
          label="Goal alignment"
          value={data.hybrid.goalAlignmentLabel}
          caption="Exposure description, not a readiness diagnosis"
        />
      </section>

      <section className="rounded-lg border border-white/10 bg-white/[0.03] p-4">
        <h2 className="font-semibold text-white">Work-capacity trend</h2>
        <p className="mt-1 text-sm text-zinc-500">
          Duration plus completed-set density by week
        </p>
        <div className="mt-4">
          <MiniTrend points={data.hybrid.workCapacityTrend} />
        </div>
      </section>

      <section className="grid gap-3 lg:grid-cols-2">
        {data.hybrid.flags.map((flag) => (
          <div
            key={flag.id}
            className={`rounded-lg border p-4 ${
              flag.tone === "watch"
                ? "border-amber-300/20 bg-amber-300/[0.06]"
                : "border-white/10 bg-white/[0.03]"
            }`}
          >
            <h3 className="font-semibold text-white">{flag.title}</h3>
            <p className="mt-2 text-sm leading-6 text-zinc-400">
              {flag.description}
            </p>
          </div>
        ))}
      </section>

      <div className="rounded-lg border border-blue-300/15 bg-blue-300/[0.06] p-4">
        <p className="text-sm text-blue-100">
          Weakest measured attribute:{" "}
          <strong className="capitalize">
            {data.hybrid.weakestAttribute?.replace("_", " ") ?? "Establishing"}
          </strong>
        </p>
      </div>
    </div>
  );
}

function evidenceStyle(evidence: EvidenceClass) {
  return {
    verified: "border-emerald-300/25 bg-emerald-300/10 text-emerald-200",
    device: "border-blue-300/25 bg-blue-300/10 text-blue-200",
    saker_recorded: "border-violet-300/25 bg-violet-300/10 text-violet-200",
    manual: "border-white/10 bg-white/[0.04] text-zinc-400",
    edited: "border-amber-300/25 bg-amber-300/10 text-amber-200",
  }[evidence];
}

function evidenceLabel(evidence: EvidenceClass) {
  return {
    verified: "Verified",
    device: "Device",
    saker_recorded: "Saker-recorded",
    manual: "Manual",
    edited: "Edited",
  }[evidence];
}

function RecordsSection({ data }: { data: PerformancePageData }) {
  const groups = [
    { scope: "recent", label: "Recent achievements" },
    { scope: "current_block", label: "Current-block records" },
    { scope: "all_time", label: "All-time records" },
  ] as const;
  return (
    <div className="space-y-6">
      {groups.map((group) => {
        const records = data.records.filter((record) => record.scope === group.scope);
        return (
          <section key={group.scope}>
            <div className="flex items-center gap-2">
              <Medal className="size-4 text-amber-300" aria-hidden="true" />
              <h2 className="text-lg font-semibold text-white">{group.label}</h2>
            </div>
            {records.length > 0 ? (
              <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {records.map((record) => (
                  <article
                    key={record.id}
                    className="rounded-lg border border-white/10 bg-white/[0.03] p-4"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-sm text-zinc-400">{record.label}</p>
                        <p className="mt-2 text-2xl font-semibold text-white">
                          {record.value}
                        </p>
                      </div>
                      <span
                        className={`rounded-md border px-2 py-1 text-[11px] font-semibold capitalize ${evidenceStyle(record.evidence)}`}
                      >
                        {evidenceLabel(record.evidence)}
                      </span>
                    </div>
                    <p className="mt-3 text-xs text-zinc-600">
                      {formatDate(record.achievedAt, data.profile.timezone)}
                    </p>
                    {record.nearRecord ? (
                      <p className="mt-2 text-xs font-semibold text-amber-200">
                        Within 3% of the current record
                      </p>
                    ) : null}
                  </article>
                ))}
              </div>
            ) : (
              <div className="mt-3">
                <EmptyNotice>No eligible records in this scope yet.</EmptyNotice>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

function ChallengesSection({ data }: { data: PerformancePageData }) {
  const trial = data.trial;
  return (
    <div className="space-y-6">
      <section className="overflow-hidden rounded-xl border border-violet-300/20 bg-[radial-gradient(circle_at_top_right,rgba(139,92,246,0.22),transparent_40%),linear-gradient(145deg,#151222,#0d1018)] p-5">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.24em] text-violet-300">
              This week's trial
            </p>
            <h2 className="mt-2 text-3xl font-semibold text-white">{trial.title}</h2>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-zinc-400">
              {trial.description}
            </p>
            <p className="mt-3 text-xs text-zinc-500">
              {formatDate(trial.weekStart)} – {formatDate(trial.weekEnd)}
            </p>
          </div>
          <span
            className={`rounded-lg border px-3 py-2 text-sm font-semibold ${
              trial.status === "complete"
                ? "border-emerald-300/25 bg-emerald-300/10 text-emerald-200"
                : trial.status === "active"
                  ? "border-violet-300/25 bg-violet-300/10 text-violet-200"
                  : "border-white/10 bg-white/[0.04] text-zinc-400"
            }`}
          >
            {trial.status === "establishing_baseline"
              ? "Establishing baseline"
              : trial.status === "complete"
                ? "Trial complete"
                : "Active"}
          </span>
        </div>

        <div className="mt-6 grid gap-3 sm:grid-cols-3">
          <MetricCard
            icon={Activity}
            label="Current"
            value={String(trial.currentValue)}
            caption={trial.metricLabel}
          />
          <MetricCard
            icon={BarChart3}
            label="Baseline"
            value={trial.baselineValue == null ? "—" : String(trial.baselineValue)}
            caption="Previous four-week signal"
          />
          <MetricCard
            icon={Target}
            label="Target"
            value={trial.targetValue == null ? "—" : String(trial.targetValue)}
            caption={trial.capped ? "Contribution cap reached" : "Measured target"}
          />
        </div>

        <div className="mt-5">
          <div className="flex items-center justify-between text-xs text-zinc-500">
            <span>Progress</span>
            <span>{trial.progressPercent == null ? "—" : `${trial.progressPercent}%`}</span>
          </div>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-white/10">
            <svg className="h-full w-full text-violet-400" viewBox="0 0 100 2" preserveAspectRatio="none" aria-hidden="true">
              <rect height="2" width={Math.max(0, Math.min(100, trial.progressPercent ?? 0))} rx="1" fill="currentColor" />
            </svg>
          </div>
        </div>
      </section>

      <p className="text-xs leading-5 text-zinc-500">
        Each week rotates between plan completion, aerobic time and your least-trained
        lift pattern. Targets compare only with your own recent baseline.
      </p>
    </div>
  );
}

function SectionContent({
  data,
  section,
  progression,
  collectibles,
}: {
  data: PerformancePageData;
  section: PerformanceSection;
  progression: AthleteCardProgression;
  collectibles: PerformanceCollectibles | null;
}) {
  if (section === "running") return <RunningSection data={data} />;
  if (section === "strength") return <StrengthSection data={data} />;
  if (section === "hybrid") return <HybridSection data={data} />;
  if (section === "records") return <RecordsSection data={data} />;
  if (section === "challenges") return <ChallengesSection data={data} />;
  if (section === "badges")
    return (
      <BadgesSection
        badges={collectibles?.badges ?? null}
        nextBadges={collectibles?.nextBadges ?? []}
        distanceUnit={data.profile.distanceUnit === "mi" ? "mi" : "km"}
      />
    );
  if (section === "passport")
    return (
      <PassportSection
        passport={collectibles?.passport ?? { status: "unavailable" }}
        distanceUnit={data.profile.distanceUnit === "mi" ? "mi" : "km"}
      />
    );
  return (
    <div className="space-y-6">
      <OverviewSection data={data} progression={progression} collectibles={collectibles} />
      <ChallengesSection data={data} />
    </div>
  );
}

export default function PerformancePage({
  data,
  section,
  progression = null,
  collectibles = null,
}: {
  data: PerformancePageData;
  section: PerformanceSection;
  progression?: AthleteCardProgression;
  collectibles?: PerformanceCollectibles | null;
}) {
  return (
    <main className="mx-auto w-full max-w-[1480px] px-4 py-5 sm:px-6 lg:px-8">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.24em] text-blue-300">
            Performance
          </p>
          <h1 className="mt-2 text-3xl font-semibold text-white">
            Train normally. Build your athlete.
          </h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-zinc-400">
            Saker Attributes, running, strength, records, badges and race medals
            from the training Saker can see.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs text-zinc-500">
          <ShieldCheck className="size-4 text-emerald-300" aria-hidden="true" />
          Personal view · private by default
        </div>
      </div>

      <nav
        className="sticky top-16 z-10 mt-6 flex gap-1 overflow-x-auto rounded-lg border border-white/10 bg-[#0b0f14]/95 p-1 backdrop-blur"
        aria-label="Performance sections"
      >
        {sections.map((item) => (
          <Link
            key={item.key}
            href={item.href}
            prefetch={false}
            aria-current={section === item.key ? "page" : undefined}
            className={`min-h-11 shrink-0 rounded-md px-3 py-2 text-sm font-semibold transition-colors ${
              section === item.key
                ? "bg-blue-500/15 text-white ring-1 ring-blue-400/30"
                : "text-zinc-500 hover:bg-white/5 hover:text-zinc-200"
            }`}
          >
            {item.label}
          </Link>
        ))}
      </nav>

      {data.source === "empty" ? (
        <div className="mt-5">
          <EmptyNotice>
            Complete or import training to populate Performance. The page will
            keep precise scores hidden until each attribute has enough evidence.
          </EmptyNotice>
        </div>
      ) : null}

      <div className="mt-6">
        <SectionContent data={data} section={section} progression={progression} collectibles={collectibles} />
      </div>
    </main>
  );
}
