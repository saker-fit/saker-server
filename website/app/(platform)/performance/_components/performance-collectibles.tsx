"use client";

import { useMemo, useRef, useState } from "react";
import { Award, BadgeCheck, CircleDashed, EyeOff, HelpCircle, Lock, MapPin, Pin, ShieldAlert, Smartphone, X } from "lucide-react";

import { useDialogFocus } from "@/components/ui/use-dialog-focus";
import {
  BADGE_CATEGORIES,
  badgeNextTierProgress,
  type DistanceUnit,
  type ProgressionBadge,
  type ProgressionBadges,
  type ProgressionNextBadge,
} from "@/lib/progression/model";

/** A locked hidden badge (the server masks its name and tiers). */
function isMasked(badge: ProgressionBadge) {
  return badge.hidden && badge.tierIndex < 0;
}

function categoryLabel(category: string) {
  return BADGE_CATEGORIES.find((entry) => entry.key === category)?.label ?? titleCase(category);
}
import { personalBestFor, type MedalTheme, type MedalTier, type PassportData, type PassportEntry } from "@/lib/passport/passport-data";

// Rarity colours match the mobile app (lib/models/badges.dart). Static classes:
// this page's CSP does not allow inline style attributes.
const RARITY: Record<string, { label: string; text: string; ring: string; fill: string; rank: number }> = {
  common: { label: "Common", text: "text-slate-300", ring: "ring-slate-400/40", fill: "fill-slate-400", rank: 1 },
  uncommon: { label: "Uncommon", text: "text-green-300", ring: "ring-green-500/40", fill: "fill-green-500", rank: 2 },
  rare: { label: "Rare", text: "text-blue-300", ring: "ring-blue-500/40", fill: "fill-blue-500", rank: 3 },
  epic: { label: "Epic", text: "text-purple-300", ring: "ring-purple-500/40", fill: "fill-purple-500", rank: 4 },
  legendary: { label: "Legendary", text: "text-amber-300", ring: "ring-amber-500/50", fill: "fill-amber-500", rank: 5 },
};
const rarityOf = (value: string | null | undefined) => RARITY[(value ?? "").toLowerCase()] ?? RARITY.common;

const METAL: Record<MedalTier, { label: string; face: string }> = {
  short: { label: "Copper", face: "bg-[radial-gradient(circle_at_35%_30%,#f6c39b,#b8673b_55%,#6b3519)]" },
  half: { label: "Silver", face: "bg-[radial-gradient(circle_at_35%_30%,#f8fafc,#a8b3c2_55%,#56606e)]" },
  marathon: { label: "Gold", face: "bg-[radial-gradient(circle_at_35%_30%,#fff2b3,#e0a526_55%,#7a5208)]" },
  ultra: { label: "Obsidian", face: "bg-[radial-gradient(circle_at_35%_30%,#6b7280,#1f2937_55%,#030712)]" },
  ride: { label: "Steel", face: "bg-[radial-gradient(circle_at_35%_30%,#e2e8f0,#7c8a9c_55%,#334155)]" },
  tri: { label: "Bronze", face: "bg-[radial-gradient(circle_at_35%_30%,#f3c98b,#a86b2d_55%,#5a3510)]" },
};
const THEME_RING: Record<NonNullable<MedalTheme>, string> = {
  thanksgiving: "ring-orange-500/70",
  holiday: "ring-red-500/70",
  newYear: "ring-indigo-400/70",
  veterans: "ring-blue-400/70",
  trail: "ring-green-400/70",
  cycling: "ring-cyan-400/70",
  desert: "ring-orange-400/70",
};

function titleCase(value: string) {
  return value.replace(/[_-]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatNumber(value: number | null, unit: string | null) {
  if (value == null) return "—";
  const rounded = Math.abs(value) >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded.toLocaleString()}${unit ? " " + unit : ""}`;
}

function formatDate(value: string | null) {
  if (!value) return null;
  const parsed = new Date(value.length === 10 ? `${value}T12:00:00.000Z` : value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: value.length === 10 ? "UTC" : undefined }).format(parsed);
}

export function formatRaceTime(seconds: number | null) {
  if (seconds == null) return "—";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = Math.round(seconds % 60);
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`
    : `${minutes}:${String(rest).padStart(2, "0")}`;
}

/** Progress bar drawn with SVG attributes (CSP blocks inline styles). */
function ProgressBar({ value, label }: { value: number; label: string }) {
  const percent = Math.max(0, Math.min(100, Math.round(value * 100)));
  return (
    <svg role="img" aria-label={label} viewBox="0 0 100 4" preserveAspectRatio="none" className="h-1.5 w-full rounded-full bg-white/10">
      <rect x="0" y="0" width={percent} height="4" rx="2" className="fill-blue-400" />
    </svg>
  );
}

function BadgeEmblem({ badge, earned }: { badge: ProgressionBadge; earned: boolean }) {
  const tier = badge.tiers.find((entry) => entry.tierIndex === badge.tierIndex) ?? badge.tiers[0];
  const rarity = rarityOf(tier?.rarity);
  return (
    <span
      className={`grid size-14 shrink-0 place-items-center rounded-2xl ring-2 ${earned ? rarity.ring + " bg-white/[0.06]" : "ring-white/10 bg-white/[0.02] grayscale"}`}
      aria-hidden="true"
    >
      {earned ? (
        <Award className={`size-7 ${rarity.text}`} />
      ) : isMasked(badge) ? (
        <HelpCircle className="size-6 text-zinc-600" />
      ) : (
        <Lock className="size-6 text-zinc-600" />
      )}
    </span>
  );
}

function badgeState(badge: ProgressionBadge) {
  const earned = badge.tiers.filter((tier) => tier.earned);
  const current = earned.at(-1) ?? null;
  const next = badge.tiers.find((tier) => !tier.earned) ?? null;
  return { current, next };
}

function BadgeDetail({ badge, onClose }: { badge: ProgressionBadge; onClose: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  useDialogFocus(true, panel, onClose, false);
  return (
    <div className="fixed inset-0 z-[9998] flex items-end justify-center bg-black/60 p-4 backdrop-blur-sm sm:items-center" onClick={onClose}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="badge-detail-title"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        className="max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto rounded-2xl border border-white/10 bg-[#0f141c] p-5 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <BadgeEmblem badge={badge} earned={badge.tiers.some((tier) => tier.earned)} />
            <div>
              <h3 id="badge-detail-title" className="text-lg font-semibold text-white">
                {badge.name}
              </h3>
              {badge.category ? <p className="text-xs text-zinc-500">{categoryLabel(badge.category)}</p> : null}
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close badge details" className="grid size-11 place-items-center rounded-md text-zinc-400 hover:bg-white/5">
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
        {badge.description ? <p className="mt-4 text-sm leading-6 text-zinc-300">{badge.description}</p> : null}
        {badge.visibility === "private" ? (
          <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-zinc-500">
            <EyeOff className="size-3.5" aria-hidden="true" />
            Only you can see this badge
          </p>
        ) : null}
        {isMasked(badge) ? null : <ol className="mt-4 space-y-2">
          {badge.tiers.map((tier) => {
            const rarity = rarityOf(tier.rarity);
            return (
              <li key={tier.tierIndex} className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5 ${tier.earned ? "border-white/15 bg-white/[0.04]" : "border-white/5"}`}>
                <div className="min-w-0">
                  <p className={`text-sm font-semibold ${tier.earned ? "text-white" : "text-zinc-400"}`}>{tier.title}</p>
                  <p className={`text-xs ${rarity.text}`}>
                    {rarity.label}
                    {tier.threshold != null ? ` · ${formatNumber(tier.threshold, badge.unit)}` : ""}
                  </p>
                </div>
                <p className="shrink-0 text-right text-xs text-zinc-400">
                  {tier.earned ? (
                    <>
                      <BadgeCheck className="mr-1 inline size-3.5 text-emerald-300" aria-hidden="true" />
                      {formatDate(tier.achievedOn ?? tier.earnedAt) ?? "Earned"}
                      {tier.xpPendingEvidence ? <span className="block text-amber-200">XP waits for a device activity</span> : null}
                    </>
                  ) : (
                    "Locked"
                  )}
                </p>
              </li>
            );
          })}
        </ol>}
      </div>
    </div>
  );
}

export function BadgesSection({
  badges,
  nextBadges,
  distanceUnit = "mi",
}: {
  badges: ProgressionBadges | null;
  nextBadges: ProgressionNextBadge[];
  distanceUnit?: DistanceUnit;
}) {
  const [category, setCategory] = useState<string>("all");
  const [open, setOpen] = useState<ProgressionBadge | null>(null);
  const nextByKey = useMemo(() => new Map(nextBadges.map((next) => [next.badgeKey, next])), [nextBadges]);
  const categories = useMemo(
    () => [...new Set((badges?.badges ?? []).map((badge) => badge.category).filter((value): value is string => !!value))],
    [badges],
  );

  if (!badges || badges.badges.length === 0) {
    return (
      <EmptyCollectibles
        title="Badges arrive with the Saker app"
        body="Badges for distances, lifts, streaks and race events are earned from training Saker can see. Once your account has them, they show up here."
      />
    );
  }

  // Earned first (rarest first), then the ones closest to unlocking. No totals: badges are personal milestones.
  const ordered = badges.badges
    .filter((badge) => category === "all" || badge.category === category)
    .map((badge) => {
      const server = badgeNextTierProgress(badge, distanceUnit);
      return {
        badge,
        ...badgeState(badge),
        server,
        progress: nextByKey.get(badge.key)?.progress ?? server?.progress ?? null,
      };
    })
    .sort((left, right) => {
      if (!!left.current !== !!right.current) return left.current ? -1 : 1;
      if (left.current && right.current) return rarityOf(right.current.rarity).rank - rarityOf(left.current.rarity).rank;
      return (right.progress ?? -1) - (left.progress ?? -1);
    });

  return (
    <section aria-labelledby="badges-title" className="space-y-4">
      <div>
        <h2 id="badges-title" className="text-xl font-semibold text-white">
          Badges
        </h2>
        <p className="mt-1 text-sm text-zinc-500">Milestones from your training. Tap a badge to see every tier.</p>
      </div>
      {categories.length > 1 ? (
        <div role="group" aria-label="Badge category" className="flex gap-2 overflow-x-auto pb-1">
          {["all", ...categories].map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={category === value}
              onClick={() => setCategory(value)}
              className={`min-h-11 shrink-0 rounded-full border px-4 text-sm font-semibold ${
                category === value ? "border-blue-400/40 bg-blue-500/15 text-white" : "border-white/10 text-zinc-400 hover:text-white"
              }`}
            >
              {value === "all" ? "All" : categoryLabel(value)}
            </button>
          ))}
        </div>
      ) : null}
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
        {ordered.map(({ badge, current, next, progress, server }) => {
          const nextInfo = nextByKey.get(badge.key);
          const rarity = rarityOf(current?.rarity ?? next?.rarity);
          return (
            <li key={badge.key}>
              <button
                type="button"
                onClick={() => setOpen(badge)}
                className="flex h-full w-full items-start gap-3 rounded-xl border border-white/10 bg-white/[0.03] p-4 text-left hover:border-white/20 hover:bg-white/[0.05]"
              >
                <BadgeEmblem badge={badge} earned={!!current} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-white">{current?.title ?? badge.name}</span>
                  <span className={`block text-xs ${current ? rarity.text : "text-zinc-500"}`}>
                    {current ? rarity.label : "Not earned yet"}
                  </span>
                  {isMasked(badge) ? (
                    <span className="mt-3 block text-xs italic text-zinc-500">{badge.hint ?? badge.description}</span>
                  ) : next ? (
                    <span className="mt-3 block space-y-1.5">
                      <span className="block truncate text-xs text-zinc-400">Next: {next.title}</span>
                      {progress != null && nextInfo ? (
                        <>
                          <ProgressBar value={progress} label={`${Math.round(progress * 100)}% toward ${next.title}`} />
                          <span className="block text-[11px] text-zinc-500">
                            {formatNumber(nextInfo.value, nextInfo.unit)} / {formatNumber(nextInfo.threshold, nextInfo.unit)}
                          </span>
                        </>
                      ) : server ? (
                        <>
                          <ProgressBar value={server.progress} label={`${Math.round(server.progress * 100)}% toward ${next.title}`} />
                          <span className="block text-[11px] text-zinc-500">{server.caption}</span>
                        </>
                      ) : null}
                    </span>
                  ) : (
                    <span className="mt-3 block text-xs text-emerald-300">Every tier earned</span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {open ? <BadgeDetail badge={open} onClose={() => setOpen(null)} /> : null}
    </section>
  );
}

export function Medal({ entry, size = "md" }: { entry: PassportEntry; size?: "sm" | "md" }) {
  const metal = METAL[entry.medal.tier];
  const ring = entry.medal.theme ? THEME_RING[entry.medal.theme] : "ring-white/15";
  const dimension = size === "sm" ? "size-12 text-[10px]" : "size-16 text-xs";
  return (
    <span
      aria-label={`${metal.label} medal, ${entry.medal.label}`}
      role="img"
      className={`grid shrink-0 place-items-center rounded-full ring-4 ${ring} ${metal.face} ${dimension} font-bold tracking-wide text-black/70 shadow-lg shadow-black/40`}
    >
      {entry.medal.label}
    </span>
  );
}

const VERIFICATION: Record<PassportEntry["verification"], { label: string; icon: typeof BadgeCheck; className: string }> = {
  verified: { label: "Officially verified", icon: BadgeCheck, className: "text-emerald-300" },
  activity_matched: { label: "Matched to an activity", icon: BadgeCheck, className: "text-blue-300" },
  self_reported: { label: "Self-reported", icon: CircleDashed, className: "text-zinc-400" },
  rejected: { label: "Not verified", icon: ShieldAlert, className: "text-amber-300" },
};

function formatDistance(meters: number | null, unit: "mi" | "km") {
  if (meters == null) return null;
  const value = unit === "mi" ? meters / 1609.344 : meters / 1000;
  return `${value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${unit}`;
}

function formatPace(seconds: number | null, meters: number | null, unit: "mi" | "km") {
  if (seconds == null || meters == null || meters <= 0) return null;
  const perUnit = seconds / (meters / (unit === "mi" ? 1609.344 : 1000));
  return `${formatRaceTime(Math.round(perUnit))} /${unit}`;
}

export function PassportSection({ passport, distanceUnit }: { passport: PassportData; distanceUnit: "mi" | "km" }) {
  if (passport.status === "unavailable")
    return (
      <EmptyCollectibles
        title="Passport is unavailable right now"
        body="Your race medals couldn't be loaded. Try again shortly; nothing in your Passport has changed."
      />
    );
  if (passport.entries.length === 0)
    return (
      <EmptyCollectibles
        title="No medals yet"
        body="Log races and events in the Saker app's Passport. Your medals, finish times and personal bests show up here."
        showAppLink
      />
    );
  return (
    <section aria-labelledby="passport-title" className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id="passport-title" className="text-xl font-semibold text-white">
            Event Passport
          </h2>
          <p className="mt-1 text-sm text-zinc-500">
            {passport.entries.length} {passport.entries.length === 1 ? "medal" : "medals"} · log and edit races in the Saker app
          </p>
        </div>
      </div>
      <ul className="grid gap-3 lg:grid-cols-2">
        {passport.entries.map((entry) => {
          const verification = VERIFICATION[entry.verification];
          const VerificationIcon = verification.icon;
          const { isPersonalBest, previousDeltaSeconds } = personalBestFor(entry, passport.entries);
          const details = [
            formatDistance(entry.distanceMeters, distanceUnit),
            entry.finishSeconds != null ? formatRaceTime(entry.finishSeconds) : null,
            formatPace(entry.finishSeconds, entry.distanceMeters, distanceUnit),
          ].filter(Boolean);
          return (
            <li key={entry.id} className="flex gap-4 rounded-xl border border-white/10 bg-[linear-gradient(145deg,#131a24,#0c1118)] p-4">
              <Medal entry={entry} />
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-2">
                  <p className="font-semibold text-white">{entry.eventName}</p>
                  {entry.pinned ? <Pin className="size-4 shrink-0 text-amber-300" aria-label="Pinned highlight" /> : null}
                </div>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-zinc-500">
                  {formatDate(entry.date) ?? "No date"}
                  {entry.location ? (
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="size-3" aria-hidden="true" />
                      {entry.location}
                    </span>
                  ) : null}
                </p>
                {details.length ? <p className="mt-2 text-sm text-zinc-200">{details.join(" · ")}</p> : null}
                <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-zinc-400">
                  {entry.place ? <span>Place {entry.place}</span> : null}
                  {entry.bib ? <span>Bib {entry.bib}</span> : null}
                  {isPersonalBest ? <span className="font-semibold text-amber-200">Personal best</span> : null}
                  {previousDeltaSeconds != null && previousDeltaSeconds !== 0 ? (
                    <span className={previousDeltaSeconds < 0 ? "text-emerald-300" : "text-zinc-400"}>
                      {previousDeltaSeconds < 0 ? "−" : "+"}
                      {formatRaceTime(Math.abs(previousDeltaSeconds))} vs last {entry.medal.label}
                    </span>
                  ) : null}
                </p>
                <p className={`mt-2 inline-flex items-center gap-1 text-xs ${verification.className}`}>
                  <VerificationIcon className="size-3.5" aria-hidden="true" />
                  {verification.label}
                </p>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function EmptyCollectibles({ title, body, showAppLink = false }: { title: string; body: string; showAppLink?: boolean }) {
  return (
    <div className="rounded-xl border border-dashed border-white/15 bg-white/[0.02] p-6">
      <p className="font-semibold text-white">{title}</p>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-zinc-400">{body}</p>
      {showAppLink ? (
        <a href="/get-app" className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-md border border-white/10 bg-white/[0.04] px-4 text-sm font-semibold text-white hover:bg-white/10">
          <Smartphone className="size-4" aria-hidden="true" />
          Get the Saker app
        </a>
      ) : null}
    </div>
  );
}
