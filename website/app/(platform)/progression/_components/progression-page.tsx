import {
  Activity,
  Award,
  Bike,
  CalendarCheck2,
  ChevronLeft,
  ChevronRight,
  Dumbbell,
  Footprints,
  EyeOff,
  HelpCircle,
  Info,
  Layers,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Target,
  Trophy,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";

import {
  PROGRESSION_SOURCE_KINDS,
  PROGRESSION_TRACKS,
  badgeNextTierProgress,
  describeBadgeProgress,
  describeRules,
  describeXpEvent,
  formatSignedXp,
  formatXp,
  groupBadgesByCategory,
  percent,
  sourceLabel,
  trackLabel,
  type DistanceUnit,
  type LevelProgress,
  type ProgressionBadge,
  type ProgressionBadges,
  type ProgressionEventsPage,
  type ProgressionLedgerTrack,
  type ProgressionRules,
  type ProgressionSummaryReady,
  type ProgressionTrack,
  type ProgressionXpEvent,
} from "@/lib/progression/model";
import type {
  ProgressionLedgerView,
  ProgressionPageData,
} from "@/lib/progression/progression-data";
import ProgressFill from "@/components/ui/ProgressFill";

const trackStyles: Record<
  ProgressionLedgerTrack,
  { icon: LucideIcon; text: string; bar: string; chip: string; hint: string }
> = {
  run: {
    icon: Footprints,
    text: "text-teal-300",
    bar: "bg-teal-300/80",
    chip: "border-teal-300/20 bg-teal-300/10 text-teal-200",
    hint: "Runs",
  },
  ride: {
    icon: Bike,
    text: "text-blue-300",
    bar: "bg-blue-300/80",
    chip: "border-blue-300/20 bg-blue-300/10 text-blue-200",
    hint: "Rides",
  },
  strength: {
    icon: Dumbbell,
    text: "text-amber-300",
    bar: "bg-amber-300/80",
    chip: "border-amber-300/20 bg-amber-300/10 text-amber-200",
    hint: "Working sets",
  },
  move: {
    icon: Activity,
    text: "text-violet-300",
    bar: "bg-violet-300/80",
    chip: "border-violet-300/20 bg-violet-300/10 text-violet-200",
    hint: "Walks, hikes, swims, other cardio",
  },
  general: {
    icon: Sparkles,
    text: "text-zinc-300",
    bar: "bg-zinc-300/70",
    chip: "border-white/10 bg-white/[0.05] text-zinc-300",
    hint: "Badges, consistency, plans",
  },
};

const rarityStyles: Record<string, string> = {
  common: "border-zinc-400/25 bg-zinc-400/10 text-zinc-200",
  uncommon: "border-emerald-300/25 bg-emerald-300/10 text-emerald-200",
  rare: "border-blue-300/25 bg-blue-300/10 text-blue-200",
  epic: "border-violet-300/25 bg-violet-300/10 text-violet-200",
  legendary: "border-amber-300/30 bg-amber-300/10 text-amber-200",
};

function rarityClass(rarity: string) {
  return rarityStyles[rarity] ?? rarityStyles.common!;
}

function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function formatDay(value: string | null) {
  if (!value) return "";
  const parsed = new Date(value.length === 10 ? `${value}T12:00:00.000Z` : value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(parsed);
}

function ProgressBar({
  value,
  label,
  tone = "bg-blue-400",
  size = "md",
}: {
  value: number;
  label: string;
  tone?: string;
  size?: "sm" | "md" | "lg";
}) {
  const pct = percent(value);
  const height = size === "lg" ? "h-3" : size === "sm" ? "h-1.5" : "h-2";
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      className={`${height} w-full overflow-hidden rounded-full bg-white/[0.07]`}
    >
      <ProgressFill
        percent={pct}
        className={`h-full rounded-full ${tone} transition-[width] duration-500 motion-reduce:transition-none`}
      />
    </div>
  );
}

function SectionHeading({
  eyebrow,
  title,
  aside,
  id,
}: {
  eyebrow: string;
  title: string;
  aside?: React.ReactNode;
  id: string;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="text-xs uppercase tracking-[0.2em] text-zinc-500">{eyebrow}</p>
        <h2 id={id} className="mt-1 text-xl font-semibold text-white">
          {title}
        </h2>
      </div>
      {aside}
    </div>
  );
}

function Notice({
  icon: Icon = Info,
  title,
  children,
}: {
  icon?: LucideIcon;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-dashed border-white/15 bg-white/[0.025] p-5">
      <div className="flex items-start gap-3">
        <Icon className="mt-0.5 size-5 shrink-0 text-zinc-400" aria-hidden="true" />
        <div>
          <h2 className="font-semibold text-white">{title}</h2>
          <div className="mt-1 text-sm leading-6 text-zinc-400">{children}</div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Hero
// ---------------------------------------------------------------------------

function LevelRing({ level, progress }: { level: number; progress: number }) {
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const filled = circumference * Math.min(1, Math.max(0, progress));
  return (
    <div className="relative grid size-36 shrink-0 place-items-center">
      <svg viewBox="0 0 120 120" className="absolute inset-0 size-full" aria-hidden="true">
        <circle cx={60} cy={60} r={radius} fill="none" stroke="white" strokeOpacity={0.08} strokeWidth={9} />
        <circle
          cx={60}
          cy={60}
          r={radius}
          fill="none"
          stroke="url(#progression-ring)"
          strokeWidth={9}
          strokeLinecap="round"
          strokeDasharray={`${filled} ${circumference}`}
          transform="rotate(-90 60 60)"
        />
        <defs>
          <linearGradient id="progression-ring" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#60a5fa" />
            <stop offset="1" stopColor="#fbbf24" />
          </linearGradient>
        </defs>
      </svg>
      <div className="text-center">
        <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-zinc-400">Level</p>
        <p className="text-5xl font-semibold tabular-nums text-white">{level}</p>
      </div>
    </div>
  );
}

function Hero({ summary }: { summary: ProgressionSummaryReady }) {
  const overall = summary.overall;
  const nextLevel = overall.level + 1;
  return (
    <section
      aria-labelledby="saker-level-heading"
      className="overflow-hidden rounded-xl border border-blue-300/20 bg-[radial-gradient(circle_at_top_right,rgba(251,191,36,0.14),transparent_40%),radial-gradient(circle_at_bottom_left,rgba(59,130,246,0.16),transparent_45%),linear-gradient(145deg,#111923,#0c1118)] p-5 shadow-xl shadow-black/20 sm:p-6"
    >
      <div className="flex flex-col gap-6 md:flex-row md:items-center">
        <LevelRing level={overall.level} progress={overall.progress} />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold uppercase tracking-[0.24em] text-blue-300">Saker Level</p>
          <h2 id="saker-level-heading" className="mt-2 text-3xl font-semibold text-white sm:text-4xl">
            <span className="sr-only">{`Level ${overall.level}, ${summary.title}`}</span>
            <span aria-hidden="true">{summary.title}</span>
          </h2>
          <p className="mt-1 text-sm text-zinc-400">
            {formatXp(overall.xp)} XP earned in total
          </p>
          <div className="mt-5 max-w-2xl">
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2 text-sm">
              <span className="font-medium text-zinc-200">
                {formatXp(overall.xpIntoLevel)} / {formatXp(overall.nextLevelXp - overall.levelStartXp)} XP
              </span>
              <span className="text-zinc-400">
                {formatXp(overall.xpToNextLevel)} XP to level {nextLevel}
              </span>
            </div>
            <ProgressBar
              value={overall.progress}
              size="lg"
              tone="bg-gradient-to-r from-blue-400 to-amber-300"
              label={`Progress to level ${nextLevel}`}
            />
          </div>
        </div>
      </div>
      <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-white/10 pt-4 text-xs text-zinc-500">
        <span className="inline-flex items-center gap-1.5">
          <ShieldCheck className="size-3.5 text-emerald-300" aria-hidden="true" />
          Level is accumulated training, not ability. It never goes down.
        </span>
        {summary.updatedAt ? <span>Updated {formatDay(summary.updatedAt)}</span> : null}
        {summary.ruleVersion != null ? <span>Rules v{summary.ruleVersion}</span> : null}
        {summary.queued ? (
          <span className="inline-flex items-center gap-1.5 text-blue-200" role="status">
            <RefreshCw className="size-3.5" aria-hidden="true" />
            Recent training is being added. Check back in a few minutes.
          </span>
        ) : null}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Disciplines and week
// ---------------------------------------------------------------------------

function DisciplineCard({ track, level }: { track: ProgressionTrack; level: LevelProgress }) {
  const style = trackStyles[track];
  const Icon = style.icon;
  return (
    <article className="rounded-lg border border-white/10 bg-[linear-gradient(145deg,rgba(255,255,255,0.055),rgba(255,255,255,0.02))] p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-white/[0.06]">
            <Icon className={`size-4 ${style.text}`} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 className="font-semibold text-white">{trackLabel(track)}</h3>
            <p className="truncate text-xs text-zinc-500">{style.hint}</p>
          </div>
        </div>
        <p className="text-right">
          <span className="block text-[11px] uppercase tracking-[0.16em] text-zinc-500">Level</span>
          <span className="text-3xl font-semibold tabular-nums text-white">{level.level}</span>
        </p>
      </div>
      <div className="mt-4">
        <ProgressBar
          value={level.progress}
          tone={style.bar}
          label={`${trackLabel(track)} progress to level ${level.level + 1}`}
        />
        <div className="mt-2 flex flex-wrap justify-between gap-2 text-xs text-zinc-500">
          <span>{formatXp(level.xp)} XP</span>
          <span>{formatXp(level.xpToNextLevel)} to level {level.level + 1}</span>
        </div>
      </div>
    </article>
  );
}

function ThisWeek({ summary }: { summary: ProgressionSummaryReady }) {
  const week = summary.thisWeek;
  const tracks: ProgressionLedgerTrack[] = [...PROGRESSION_TRACKS, "general"];
  const maxTrack = Math.max(1, ...tracks.map((track) => week.byTrack[track]));
  const sources = PROGRESSION_SOURCE_KINDS.filter((kind) => week.bySource[kind] > 0);
  const consistency = summary.consistency;
  return (
    <section aria-labelledby="this-week-heading" className="space-y-3">
      <SectionHeading
        id="this-week-heading"
        eyebrow={week.weekStart ? `Week of ${formatDay(week.weekStart)}` : "This week"}
        title="This week's XP"
      />
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-1 xl:grid-cols-3">
          <div className="rounded-lg border border-white/10 bg-white/[0.035] p-4">
            <p className="flex items-center gap-2 text-sm text-zinc-400">
              <Sparkles className="size-4 text-blue-300" aria-hidden="true" />
              XP this week
            </p>
            <p className="mt-3 text-2xl font-semibold tabular-nums text-white">{formatXp(week.xp)}</p>
            <p className="mt-1 text-xs text-zinc-500">{formatXp(week.rankedXp)} ranked</p>
          </div>
          <div className="rounded-lg border border-white/10 bg-white/[0.035] p-4">
            <p className="flex items-center gap-2 text-sm text-zinc-400">
              <CalendarCheck2 className="size-4 text-emerald-300" aria-hidden="true" />
              Active days
            </p>
            <p className="mt-3 text-2xl font-semibold tabular-nums text-white">
              {week.activeDays}
              <span className="text-base font-medium text-zinc-500"> / {consistency.minActiveDays}</span>
            </p>
            <p className="mt-1 text-xs text-zinc-500">
              {consistency.currentWeekMet ? "Weekly consistency earned" : `${consistency.minActiveDays} days earns the weekly bonus`}
            </p>
          </div>
          <div className="rounded-lg border border-white/10 bg-white/[0.035] p-4">
            <p className="flex items-center gap-2 text-sm text-zinc-400">
              <Target className="size-4 text-amber-300" aria-hidden="true" />
              Consistent weeks
            </p>
            <p className="mt-3 text-2xl font-semibold tabular-nums text-white">{consistency.streakWeeks}</p>
            <p className="mt-1 text-xs text-zinc-500">
              {consistency.restPassesUsed > 0
                ? `${consistency.restPassesUsed} rest-week ${consistency.restPassesUsed === 1 ? "pass" : "passes"} used`
                : "One rest week every 8 weeks is forgiven"}
            </p>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-white/10 bg-white/[0.035] p-4">
            <h3 className="text-sm font-semibold text-white">By discipline</h3>
            <ul className="mt-3 space-y-3">
              {tracks.map((track) => (
                <li key={track}>
                  <div className="mb-1 flex justify-between text-xs">
                    <span className="text-zinc-300">{trackLabel(track)}</span>
                    <span className="tabular-nums text-zinc-400">{formatXp(week.byTrack[track])} XP</span>
                  </div>
                  <ProgressBar
                    size="sm"
                    value={week.byTrack[track] / maxTrack}
                    tone={trackStyles[track].bar}
                    label={`${trackLabel(track)}: ${formatXp(week.byTrack[track])} XP this week`}
                  />
                </li>
              ))}
            </ul>
          </div>
          <div className="rounded-lg border border-white/10 bg-white/[0.035] p-4">
            <h3 className="text-sm font-semibold text-white">By source</h3>
            {sources.length === 0 ? (
              <p className="mt-3 text-sm leading-6 text-zinc-500">
                No XP yet this week. Training, badges and a consistent week all count.
              </p>
            ) : (
              <dl className="mt-3 divide-y divide-white/5 text-sm">
                {sources.map((kind) => (
                  <div key={kind} className="flex items-center justify-between gap-3 py-2">
                    <dt className="text-zinc-400">{sourceLabel(kind)}</dt>
                    <dd className="font-medium tabular-nums text-white">{formatXp(week.bySource[kind])} XP</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function NextUp({ summary, distanceUnit }: { summary: ProgressionSummaryReady; distanceUnit: DistanceUnit }) {
  if (summary.nextBadges.length === 0) return null;
  return (
    <section aria-labelledby="next-up-heading" className="space-y-3">
      <SectionHeading id="next-up-heading" eyebrow="Next up" title="Closest badge tiers" />
      <ul className="grid gap-3 md:grid-cols-3">
        {summary.nextBadges.map((badge) => (
          <li
            key={`${badge.badgeKey}:${badge.tierIndex}`}
            className="rounded-lg border border-white/10 bg-[linear-gradient(135deg,rgba(251,191,36,0.07),rgba(255,255,255,0.02))] p-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-xs text-zinc-500">{badge.badgeName}</p>
                <h3 className="mt-0.5 font-semibold text-white">{badge.title}</h3>
              </div>
              <span className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-semibold ${rarityClass(badge.rarity)}`}>
                {capitalize(badge.rarity)}
              </span>
            </div>
            <div className="mt-3">
              <ProgressBar
                value={badge.progress}
                tone="bg-amber-300/80"
                label={`${badge.title}: ${percent(badge.progress)}% complete`}
              />
              <div className="mt-2 flex flex-wrap justify-between gap-2 text-xs text-zinc-500">
                <span>{describeBadgeProgress(badge, distanceUnit)}</span>
                <span className="font-medium text-amber-200">+{formatXp(badge.xp)} XP</span>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Ledger
// ---------------------------------------------------------------------------

function ledgerHref(view: { includeZero: boolean; cursor?: { beforeOccurredAt: string; beforeId: number } | null }) {
  const params = new URLSearchParams();
  if (view.includeZero) params.set("zero", "1");
  if (view.cursor) {
    params.set("before", view.cursor.beforeOccurredAt);
    params.set("before_id", String(view.cursor.beforeId));
  }
  const query = params.toString();
  return `/progression${query ? `?${query}` : ""}#xp-ledger`;
}

function LedgerRow({ event, distanceUnit }: { event: ProgressionXpEvent; distanceUnit: DistanceUnit }) {
  const track = (PROGRESSION_TRACKS as readonly string[]).includes(event.track)
    ? (event.track as ProgressionLedgerTrack)
    : "general";
  const style = trackStyles[track];
  const Icon = style.icon;
  const description = describeXpEvent(event, distanceUnit);
  return (
    <li className="flex items-start gap-3 py-3">
      <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-white/[0.05]">
        <Icon className={`size-4 ${style.text}`} aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="font-medium text-white">{event.title}</p>
          <span className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${style.chip}`}>
            {trackLabel(track)}
          </span>
          {event.ranked ? (
            <span className="rounded-md border border-emerald-300/20 bg-emerald-300/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-200">
              Ranked
            </span>
          ) : null}
        </div>
        {description ? <p className="mt-0.5 text-xs leading-5 text-zinc-400">{description}</p> : null}
        <p className="mt-0.5 text-xs text-zinc-600">
          <time dateTime={event.localDay ?? event.occurredAt}>{formatDay(event.localDay ?? event.occurredAt)}</time>
          {" · "}
          {sourceLabel(event.sourceKind)}
        </p>
      </div>
      <p
        className={`shrink-0 text-right text-sm font-semibold tabular-nums ${
          event.xp > 0 ? "text-white" : "text-zinc-500"
        }`}
      >
        {formatSignedXp(event.xp)}
      </p>
    </li>
  );
}

function Ledger({
  ledger,
  view,
  distanceUnit,
}: {
  ledger: ProgressionEventsPage | null;
  view: ProgressionLedgerView;
  distanceUnit: DistanceUnit;
}) {
  return (
    <section aria-labelledby="xp-ledger-heading" id="xp-ledger" className="scroll-mt-6 space-y-3">
      <SectionHeading
        id="xp-ledger-heading"
        eyebrow="Ledger"
        title="Every XP entry, itemised"
        aside={
          <Link
            href={ledgerHref({ includeZero: !view.includeZero })}
            prefetch={false}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.04] px-3 text-xs font-semibold text-zinc-300 hover:bg-white/[0.08] hover:text-white"
          >
            <Layers className="size-3.5" aria-hidden="true" />
            {view.includeZero ? "Hide 0 XP entries" : "Show 0 XP entries"}
          </Link>
        }
      />
      <div className="rounded-lg border border-white/10 bg-white/[0.03] px-4">
        {ledger == null ? (
          <p className="py-5 text-sm text-zinc-500">The ledger could not be loaded right now.</p>
        ) : ledger.events.length === 0 ? (
          <p className="py-5 text-sm text-zinc-500">
            {view.cursor ? "No older entries." : "No XP entries yet. Your next workout will appear here."}
          </p>
        ) : (
          <ol className="divide-y divide-white/5">
            {ledger.events.map((event) => (
              <LedgerRow key={`${event.id}:${event.occurredAt}`} event={event} distanceUnit={distanceUnit} />
            ))}
          </ol>
        )}
      </div>
      {view.includeZero ? (
        <p className="text-xs text-zinc-500">
          0 XP entries explain what did not count: overlaps, caps and activities outside plausibility limits.
        </p>
      ) : null}
      {ledger && (view.cursor || ledger.nextCursor) ? (
        <nav aria-label="Ledger pages" className="flex flex-wrap justify-between gap-2">
          {view.cursor ? (
            <Link
              href={ledgerHref({ includeZero: view.includeZero })}
              prefetch={false}
              className="inline-flex min-h-9 items-center gap-1 rounded-md px-3 text-sm font-semibold text-zinc-300 hover:bg-white/5 hover:text-white"
            >
              <ChevronLeft className="size-4" aria-hidden="true" />
              Newest
            </Link>
          ) : (
            <span />
          )}
          {ledger.nextCursor ? (
            <Link
              href={ledgerHref({ includeZero: view.includeZero, cursor: ledger.nextCursor })}
              prefetch={false}
              className="inline-flex min-h-9 items-center gap-1 rounded-md px-3 text-sm font-semibold text-zinc-300 hover:bg-white/5 hover:text-white"
            >
              Older entries
              <ChevronRight className="size-4" aria-hidden="true" />
            </Link>
          ) : null}
        </nav>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Badges
// ---------------------------------------------------------------------------

function BadgeCard({ badge, distanceUnit }: { badge: ProgressionBadge; distanceUnit: DistanceUnit }) {
  const earned = badge.tiers.filter((tier) => tier.earned);
  const highest = earned.at(-1) ?? null;
  const total = badge.tiers.length;
  const xpPending = earned.some((tier) => tier.xpPendingEvidence);
  const masked = badge.hidden && badge.tierIndex < 0;
  const next = badgeNextTierProgress(badge, distanceUnit);
  const Icon = masked ? HelpCircle : Award;
  return (
    <li
      className={`rounded-lg border p-4 ${
        highest
          ? "border-white/10 bg-[linear-gradient(145deg,rgba(251,191,36,0.06),rgba(255,255,255,0.02))]"
          : "border-white/[0.07] bg-white/[0.02]"
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2">
          <Icon
            className={`mt-0.5 size-5 shrink-0 ${highest ? "text-amber-300" : "text-zinc-600"}`}
            aria-hidden="true"
          />
          <div className="min-w-0">
            <h3 className={`font-semibold ${highest ? "text-white" : "text-zinc-300"}`}>{badge.name}</h3>
            {masked ? (
              <p className="mt-0.5 text-xs italic leading-5 text-zinc-500">{badge.hint ?? badge.description}</p>
            ) : badge.description ? (
              <p className="mt-0.5 line-clamp-2 text-xs leading-5 text-zinc-500">{badge.description}</p>
            ) : null}
          </div>
        </div>
        {masked ? null : (
          <span className="shrink-0 text-xs tabular-nums text-zinc-500">
            {badge.kind === "repeatable" && highest ? `×${highest.label ?? earned.length}` : `${earned.length}/${total}`}
          </span>
        )}
      </div>
      {masked ? null : next ? (
        <>
          <ProgressBar
            size="sm"
            value={next.progress}
            tone="bg-amber-300/80"
            label={`${badge.name}: ${percent(next.progress)}% to the next tier`}
          />
          <p className="mt-1 text-xs text-zinc-500">{next.caption}</p>
        </>
      ) : (
        <ProgressBar
          size="sm"
          value={total > 0 ? earned.length / total : 0}
          tone="bg-amber-300/80"
          label={`${badge.name}: ${earned.length} of ${total} tiers earned`}
        />
      )}
      {masked ? null : (
        <ul className="mt-3 flex flex-wrap gap-1.5" aria-label={`${badge.name} tiers`}>
          {badge.tiers.map((tier) => (
            <li
              key={tier.tierIndex}
              className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                tier.earned ? rarityClass(tier.rarity) : "border-white/10 text-zinc-600"
              }`}
              title={`${tier.title} · ${capitalize(tier.rarity)} · ${
                tier.xpPendingEvidence
                  ? "XP pending a device-recorded activity"
                  : tier.xp > 0
                    ? `${formatXp(tier.xp)} XP`
                    : "Collectible, no XP"
              }${tier.earned && tier.earnedAt ? ` · earned ${formatDay(tier.achievedOn ?? tier.earnedAt)}` : ""}`}
            >
              <span className="sr-only">{tier.earned ? "Earned: " : "Not earned: "}</span>
              {tier.label ?? tier.title}
            </li>
          ))}
        </ul>
      )}
      {xpPending ? (
        <p className="mt-2 text-xs text-zinc-500">XP pending a device-recorded activity</p>
      ) : null}
      {badge.visibility === "private" ? (
        <p className="mt-2 inline-flex items-center gap-1 text-xs text-zinc-500">
          <EyeOff className="size-3" aria-hidden="true" />
          Only you can see this badge
        </p>
      ) : null}
    </li>
  );
}

function Badges({
  badges,
  summary,
  distanceUnit,
}: {
  badges: ProgressionBadges | null;
  summary: ProgressionSummaryReady | null;
  distanceUnit: DistanceUnit;
}) {
  if (!badges || badges.badges.length === 0) return null;
  const earnedTiers = badges.badges.reduce((total, badge) => total + badge.tiers.filter((tier) => tier.earned).length, 0);
  const totalTiers = badges.badges.reduce((total, badge) => total + badge.tiers.length, 0);
  const groups = groupBadgesByCategory(badges.badges);
  return (
    <section aria-labelledby="badges-heading" className="space-y-3">
      <SectionHeading
        id="badges-heading"
        eyebrow="Badges"
        title="Badges and tiers"
        aside={
          <p className="inline-flex items-center gap-1.5 text-xs text-zinc-500">
            <Trophy className="size-3.5 text-amber-300" aria-hidden="true" />
            {summary?.badges.totalTiers ? summary.badges.earnedTiers : earnedTiers} of{" "}
            {summary?.badges.totalTiers || totalTiers} tiers earned
          </p>
        }
      />
      {groups.map((group) => (
        <div key={group.key} className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
            {group.label}
            <span className="sr-only"> badges</span>
          </h3>
          <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" aria-label={`${group.label} badges`}>
            {group.badges.map((badge) => (
              <BadgeCard key={badge.key} badge={badge} distanceUnit={distanceUnit} />
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

// ---------------------------------------------------------------------------
// How XP works
// ---------------------------------------------------------------------------

function HowXpWorks({ rules, distanceUnit }: { rules: ProgressionRules | null; distanceUnit: DistanceUnit }) {
  const sections = describeRules(rules?.config, distanceUnit);
  if (!rules || sections.length === 0) return null;
  return (
    <section aria-labelledby="how-xp-heading" className="space-y-3">
      <SectionHeading
        id="how-xp-heading"
        eyebrow={rules.ruleVersion != null ? `Published rules · version ${rules.ruleVersion}` : "Published rules"}
        title="How XP works"
      />
      <p className="max-w-3xl text-sm leading-6 text-zinc-400">
        XP is calculated by Saker from your recorded training, never typed in. Rules are versioned and
        apply going forward. There are no paid boosts, no daily streaks and nothing you can lose by resting.
      </p>
      <div className="grid gap-3 lg:grid-cols-2">
        {sections.map((section) => (
          <details
            key={section.key}
            open={section.key === "effort"}
            className="group rounded-lg border border-white/10 bg-white/[0.03] p-4 [&_summary::-webkit-details-marker]:hidden"
          >
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-md font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400">
              {section.title}
              <ChevronRight
                className="size-4 text-zinc-500 transition-transform group-open:rotate-90 motion-reduce:transition-none"
                aria-hidden="true"
              />
            </summary>
            <dl className="mt-3 divide-y divide-white/5 text-sm">
              {section.items.map((item) => (
                <div key={`${item.label}:${item.value}`} className="grid gap-1 py-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-4">
                  <dt className="text-zinc-400">
                    {item.label}
                    {item.note ? <span className="block text-xs text-zinc-600">{item.note}</span> : null}
                  </dt>
                  <dd className="font-medium text-zinc-100 sm:text-right">{item.value}</dd>
                </div>
              ))}
            </dl>
          </details>
        ))}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

function PageHeader() {
  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.24em] text-blue-300">Progression</p>
        <h1 className="mt-2 text-3xl font-semibold text-white">Every session counts.</h1>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-zinc-400">
          Your Saker Level, discipline levels, weekly XP and badges, earned from training Saker can see.
        </p>
      </div>
      <div className="flex items-center gap-2 text-xs text-zinc-500">
        <ShieldCheck className="size-4 text-emerald-300" aria-hidden="true" />
        Personal view · XP is never shared
      </div>
    </div>
  );
}

function ReadySections({
  summary,
  ledger,
  badges,
  rules,
  view,
  distanceUnit,
}: {
  summary: ProgressionSummaryReady;
  ledger: ProgressionEventsPage | null;
  badges: ProgressionBadges | null;
  rules: ProgressionRules | null;
  view: ProgressionLedgerView;
  distanceUnit: DistanceUnit;
}) {
  return (
    <>
      <Hero summary={summary} />
      <section aria-labelledby="disciplines-heading" className="space-y-3">
        <SectionHeading
          id="disciplines-heading"
          eyebrow="Discipline levels"
          title="Run, Ride, Strength, Move"
          aside={
            summary.generalXp > 0 ? (
              <p className="text-xs text-zinc-500">
                +{formatXp(summary.generalXp)} general XP counts toward your Saker Level only
              </p>
            ) : null
          }
        />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {PROGRESSION_TRACKS.map((track) => (
            <DisciplineCard key={track} track={track} level={summary.tracks[track]} />
          ))}
        </div>
      </section>
      <ThisWeek summary={summary} />
      <NextUp summary={summary} distanceUnit={distanceUnit} />
      <Ledger ledger={ledger} view={view} distanceUnit={distanceUnit} />
      <Badges badges={badges} summary={summary} distanceUnit={distanceUnit} />
      <HowXpWorks rules={rules} distanceUnit={distanceUnit} />
    </>
  );
}

export default function ProgressionPage({ data }: { data: ProgressionPageData }) {
  return (
    <main className="mx-auto w-full max-w-[1480px] px-4 py-5 sm:px-6 lg:px-8">
      <PageHeader />
      <div className="mt-6 space-y-8">
        {data.state === "unavailable" ? (
          <Notice title="Progression is not available yet">
            Saker Levels and XP are not switched on for your account yet. Your training, plans and
            badges in the app work as usual, and your history will count once progression is available.
          </Notice>
        ) : data.state === "error" ? (
          <Notice icon={RefreshCw} title="Progression could not be loaded">
            Something went wrong reading your progression. Nothing is lost; try again in a few minutes.
          </Notice>
        ) : data.state === "pending" ? (
          <>
            <Notice icon={Sparkles} title="Your Saker history is being calculated">
              Your level appears once your training history has been processed. This runs automatically
              in the background. Check back soon.
            </Notice>
            <Badges badges={data.badges} summary={null} distanceUnit={data.distanceUnit} />
            <HowXpWorks rules={data.rules} distanceUnit={data.distanceUnit} />
          </>
        ) : data.summary.status === "ready" ? (
          <ReadySections
            summary={data.summary}
            ledger={data.ledger}
            badges={data.badges}
            rules={data.rules}
            view={data.view}
            distanceUnit={data.distanceUnit}
          />
        ) : null}
      </div>
    </main>
  );
}
