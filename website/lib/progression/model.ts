// Progression (XP / levels / server badges) client model, schema_version 1.
//
// The server is the only source of XP. This module normalises the RPC JSON
// defensively (unknown keys ignored, missing keys defaulted), and holds the
// display helpers. Level math here mirrors the published curve only to label
// thresholds; it never computes a user's XP.
//
// Contract: app repo docs/PROGRESSION_CLIENT_CONTRACT.md (schema_version 1).

export const PROGRESSION_SCHEMA_VERSION = 1;

export const PROGRESSION_TRACKS = ["run", "ride", "strength", "move"] as const;
export type ProgressionTrack = (typeof PROGRESSION_TRACKS)[number];
export type ProgressionLedgerTrack = ProgressionTrack | "general";

export const PROGRESSION_SOURCE_KINDS = [
  "activity",
  "badge_tier",
  "passport_event",
  "personal_record",
  "weekly_consistency",
  "planned_workout",
] as const;
export type ProgressionSourceKind = (typeof PROGRESSION_SOURCE_KINDS)[number];

export type ProgressionEvidenceClass =
  | "verified"
  | "device"
  | "saker_recorded"
  | "edited"
  | "manual";

export type LevelProgress = {
  xp: number;
  level: number;
  levelStartXp: number;
  nextLevelXp: number;
  xpIntoLevel: number;
  xpToNextLevel: number;
  /** 0..1 */
  progress: number;
};

export type ProgressionXpEvent = {
  id: number;
  sourceKind: ProgressionSourceKind | string;
  track: ProgressionLedgerTrack | string;
  xp: number;
  ranked: boolean;
  evidenceClass: ProgressionEvidenceClass | null;
  occurredAt: string;
  localDay: string | null;
  ruleVersion: number | null;
  title: string;
  details: Record<string, unknown>;
};

export type ProgressionNextBadge = {
  badgeKey: string;
  badgeName: string;
  tierIndex: number;
  title: string;
  rarity: string;
  threshold: number | null;
  unit: string | null;
  value: number | null;
  progress: number;
  xp: number;
};

export type ProgressionWeek = {
  weekStart: string | null;
  xp: number;
  rankedXp: number;
  activeDays: number;
  byTrack: Record<ProgressionLedgerTrack, number>;
  bySource: Record<ProgressionSourceKind, number>;
};

export type ProgressionSummaryReady = {
  status: "ready";
  queued: boolean;
  ruleVersion: number | null;
  overall: LevelProgress;
  title: string;
  titleKey: string;
  tracks: Record<ProgressionTrack, LevelProgress>;
  generalXp: number;
  rankedXpWeek: number;
  rankedXp30d: number;
  thisWeek: ProgressionWeek;
  consistency: {
    currentWeekMet: boolean;
    streakWeeks: number;
    restPassesUsed: number;
    minActiveDays: number;
  };
  badges: { earnedTiers: number; totalTiers: number };
  nextBadges: ProgressionNextBadge[];
  recentEvents: ProgressionXpEvent[];
  firstComputedAt: string | null;
  updatedAt: string | null;
  lastComputedAt: string | null;
};

export type ProgressionSummaryPending = {
  status: "pending";
  queued: boolean;
  ruleVersion: number | null;
};

export type ProgressionSummary = ProgressionSummaryReady | ProgressionSummaryPending;

export type ProgressionEventsPage = {
  events: ProgressionXpEvent[];
  nextCursor: { beforeOccurredAt: string; beforeId: number } | null;
};

export type ProgressionBadgeTier = {
  tierIndex: number;
  title: string;
  label: string | null;
  rarity: string;
  threshold: number | null;
  xp: number;
  /** Earned, but the XP waits for a device-recorded activity (distance badges). */
  xpPendingEvidence: boolean;
  earned: boolean;
  earnedAt: string | null;
  achievedOn: string | null;
};

export type ProgressionBadge = {
  key: string;
  name: string;
  description: string | null;
  category: string | null;
  unit: string | null;
  iconName: string | null;
  tierIndex: number;
  tiers: ProgressionBadgeTier[];
  /**
   * Badge collection (criteria version 3) fields. Additive in schema 1; an
   * older server omits them and the defaults describe a version 2 badge.
   */
  kind: string;
  criteriaVersion: number | null;
  /** any | device_for_xp | device_only */
  evidencePolicy: string;
  /** rarity | half | none */
  xpPolicy: string;
  /** public | private (shown to the owner only) */
  visibility: string;
  lowerIsBetter: boolean;
  /** Locked hidden badge: the server masks its name and tiers. */
  hidden: boolean;
  hint: string | null;
  /** Current server value (version 3 badges), in the badge unit. */
  value: number | null;
  details: Record<string, unknown> | null;
};

export type ProgressionBadges = {
  criteriaVersion: number | null;
  badges: ProgressionBadge[];
};

export type ProgressionRules = {
  ruleVersion: number | null;
  activatedAt: string | null;
  config: Record<string, unknown>;
};

// ---------------------------------------------------------------------------
// Primitive readers
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function num(value: unknown, fallback = 0): number {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : fallback;
}

function numOrNull(value: unknown): number | null {
  const parsed = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : null;
}

function int(value: unknown, fallback = 0): number {
  return Math.max(0, Math.trunc(num(value, fallback)));
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function strOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function bool(value: unknown): boolean {
  return value === true;
}

function fraction(value: unknown): number {
  return Math.min(1, Math.max(0, num(value)));
}

// ---------------------------------------------------------------------------
// Level curve (display only)
// ---------------------------------------------------------------------------

/** Cumulative XP needed to reach `level` (rule v1: 50·L·(L−1)). */
export function cumulativeXpForLevel(level: number): number {
  const safe = Math.max(1, Math.trunc(level));
  return 50 * safe * (safe - 1);
}

/** Level for a cumulative XP total under the rule v1 curve. */
export function levelForXp(xp: number): number {
  const safe = Math.max(0, Math.trunc(Number.isFinite(xp) ? xp : 0));
  // Largest L with 50·L·(L−1) ≤ xp.
  let level = Math.max(1, Math.floor((1 + Math.sqrt(1 + safe / 12.5)) / 2));
  while (cumulativeXpForLevel(level + 1) <= safe) level += 1;
  while (level > 1 && cumulativeXpForLevel(level) > safe) level -= 1;
  return level;
}

/** Derive the full level block from an XP total (used only when the server omits fields). */
export function levelProgressFromXp(xp: number): LevelProgress {
  const safe = Math.max(0, Math.trunc(Number.isFinite(xp) ? xp : 0));
  const level = levelForXp(safe);
  const levelStartXp = cumulativeXpForLevel(level);
  const nextLevelXp = cumulativeXpForLevel(level + 1);
  const span = Math.max(1, nextLevelXp - levelStartXp);
  return {
    xp: safe,
    level,
    levelStartXp,
    nextLevelXp,
    xpIntoLevel: safe - levelStartXp,
    xpToNextLevel: nextLevelXp - safe,
    progress: Math.round(((safe - levelStartXp) / span) * 10000) / 10000,
  };
}

const DEFAULT_TITLES: Array<{ minLevel: number; key: string; title: string }> = [
  { minLevel: 1, key: "eyas", title: "Eyas" },
  { minLevel: 10, key: "brancher", title: "Brancher" },
  { minLevel: 20, key: "passager", title: "Passager" },
  { minLevel: 35, key: "haggard", title: "Haggard" },
  { minLevel: 50, key: "gyr", title: "Gyr" },
  { minLevel: 75, key: "saker", title: "Saker" },
];

/** Rank titles from the rule config, falling back to the v1 copy. */
export function rankTitles(config?: Record<string, unknown> | null) {
  const raw = config?.titles;
  if (Array.isArray(raw)) {
    const parsed = raw
      .filter(isRecord)
      .map((entry) => ({
        minLevel: int(entry.min_level, 1) || 1,
        key: str(entry.key),
        title: str(entry.title),
      }))
      .filter((entry) => entry.key && entry.title)
      .sort((a, b) => a.minLevel - b.minLevel);
    if (parsed.length > 0) return parsed;
  }
  return DEFAULT_TITLES;
}

export function titleForLevel(level: number, config?: Record<string, unknown> | null) {
  const titles = rankTitles(config);
  let current = titles[0]!;
  for (const entry of titles) if (level >= entry.minLevel) current = entry;
  return current;
}

// ---------------------------------------------------------------------------
// Normalisers
// ---------------------------------------------------------------------------

function normalizeLevel(raw: unknown, fallbackXp?: unknown): LevelProgress {
  const record = isRecord(raw) ? raw : {};
  const xp = int(record.xp ?? record.total_xp ?? fallbackXp);
  const derived = levelProgressFromXp(xp);
  const level = int(record.level, derived.level) || derived.level;
  const levelStartXp = numOrNull(record.level_start_xp) ?? derived.levelStartXp;
  const nextLevelXp = numOrNull(record.next_level_xp) ?? derived.nextLevelXp;
  return {
    xp,
    level,
    levelStartXp,
    nextLevelXp,
    xpIntoLevel: numOrNull(record.xp_into_level) ?? Math.max(0, xp - levelStartXp),
    xpToNextLevel: numOrNull(record.xp_to_next_level) ?? Math.max(0, nextLevelXp - xp),
    progress:
      record.level_progress != null
        ? fraction(record.level_progress)
        : derived.progress,
  };
}

const EVIDENCE: ReadonlySet<string> = new Set([
  "verified",
  "device",
  "saker_recorded",
  "edited",
  "manual",
]);

export function normalizeXpEvent(raw: unknown): ProgressionXpEvent | null {
  if (!isRecord(raw)) return null;
  const occurredAt = str(raw.occurred_at);
  if (!occurredAt) return null;
  const details = isRecord(raw.details) ? raw.details : {};
  const evidence = str(raw.evidence_class);
  return {
    id: int(raw.id),
    sourceKind: str(raw.source_kind, "activity"),
    track: str(raw.track, "general"),
    xp: Math.trunc(num(raw.xp)),
    ranked: bool(raw.ranked),
    evidenceClass: EVIDENCE.has(evidence) ? (evidence as ProgressionEvidenceClass) : null,
    occurredAt,
    localDay: strOrNull(raw.local_day),
    ruleVersion: numOrNull(raw.rule_version),
    title: str(raw.title) || str(details.title) || "XP",
    details,
  };
}

function normalizeEventList(raw: unknown): ProgressionXpEvent[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(normalizeXpEvent)
    .filter((event): event is ProgressionXpEvent => event !== null);
}

function emptyByTrack(): Record<ProgressionLedgerTrack, number> {
  return { run: 0, ride: 0, strength: 0, move: 0, general: 0 };
}

function emptyBySource(): Record<ProgressionSourceKind, number> {
  return {
    activity: 0,
    badge_tier: 0,
    passport_event: 0,
    personal_record: 0,
    weekly_consistency: 0,
    planned_workout: 0,
  };
}

function normalizeWeek(raw: unknown): ProgressionWeek {
  const record = isRecord(raw) ? raw : {};
  const byTrack = emptyByTrack();
  const bySource = emptyBySource();
  if (isRecord(record.by_track)) {
    for (const key of Object.keys(byTrack) as ProgressionLedgerTrack[]) {
      byTrack[key] = int(record.by_track[key]);
    }
  }
  if (isRecord(record.by_source)) {
    for (const key of Object.keys(bySource) as ProgressionSourceKind[]) {
      bySource[key] = int(record.by_source[key]);
    }
  }
  return {
    weekStart: strOrNull(record.week_start),
    xp: int(record.xp),
    rankedXp: int(record.ranked_xp),
    activeDays: int(record.active_days),
    byTrack,
    bySource,
  };
}

function normalizeNextBadge(raw: unknown): ProgressionNextBadge | null {
  if (!isRecord(raw)) return null;
  const badgeKey = str(raw.badge_key);
  if (!badgeKey) return null;
  return {
    badgeKey,
    badgeName: str(raw.badge_name, badgeKey),
    tierIndex: int(raw.tier_index),
    title: str(raw.title) || str(raw.badge_name, badgeKey),
    rarity: str(raw.rarity, "common"),
    threshold: numOrNull(raw.threshold),
    unit: strOrNull(raw.unit),
    value: numOrNull(raw.value),
    progress: fraction(raw.progress),
    xp: int(raw.xp),
  };
}

/**
 * Normalise `get_my_progression`. Returns null when the payload is not a v1
 * progression object, so callers treat it like an unavailable feature.
 */
export function normalizeProgressionSummary(raw: unknown): ProgressionSummary | null {
  if (!isRecord(raw)) return null;
  if (num(raw.schema_version) !== PROGRESSION_SCHEMA_VERSION) return null;
  const ruleVersion = numOrNull(raw.rule_version);
  const queued = bool(raw.queued);
  if (raw.status !== "ready") {
    return { status: "pending", queued, ruleVersion };
  }
  const overall = normalizeLevel(raw, raw.total_xp ?? raw.xp);
  const rawTracks = isRecord(raw.tracks) ? raw.tracks : {};
  const tracks = Object.fromEntries(
    PROGRESSION_TRACKS.map((track) => [track, normalizeLevel(rawTracks[track])]),
  ) as Record<ProgressionTrack, LevelProgress>;
  const consistency = isRecord(raw.consistency) ? raw.consistency : {};
  const badges = isRecord(raw.badges) ? raw.badges : {};
  const fallbackTitle = titleForLevel(overall.level);
  return {
    status: "ready",
    queued,
    ruleVersion,
    overall,
    title: str(raw.title) || fallbackTitle.title,
    titleKey: str(raw.title_key) || fallbackTitle.key,
    tracks,
    generalXp: int(raw.general_xp),
    rankedXpWeek: int(raw.ranked_xp_week),
    rankedXp30d: int(raw.ranked_xp_30d),
    thisWeek: normalizeWeek(raw.this_week),
    consistency: {
      currentWeekMet: bool(consistency.current_week_met),
      streakWeeks: int(consistency.streak_weeks),
      restPassesUsed: int(consistency.rest_passes_used),
      minActiveDays: int(consistency.min_active_days, 3) || 3,
    },
    badges: {
      earnedTiers: int(badges.earned_tiers),
      totalTiers: int(badges.total_tiers),
    },
    nextBadges: Array.isArray(raw.next_badges)
      ? raw.next_badges
          .map(normalizeNextBadge)
          .filter((badge): badge is ProgressionNextBadge => badge !== null)
      : [],
    recentEvents: normalizeEventList(raw.recent_events),
    firstComputedAt: strOrNull(raw.first_computed_at),
    updatedAt: strOrNull(raw.updated_at),
    lastComputedAt: strOrNull(raw.last_computed_at),
  };
}

export function normalizeXpEventsPage(raw: unknown): ProgressionEventsPage | null {
  if (!isRecord(raw) || num(raw.schema_version) !== PROGRESSION_SCHEMA_VERSION) return null;
  const cursor = isRecord(raw.next_cursor) ? raw.next_cursor : null;
  const beforeOccurredAt = cursor ? str(cursor.before_occurred_at) : "";
  const beforeId = cursor ? numOrNull(cursor.before_id) : null;
  return {
    events: normalizeEventList(raw.events),
    nextCursor:
      beforeOccurredAt && beforeId != null
        ? { beforeOccurredAt, beforeId: Math.trunc(beforeId) }
        : null,
  };
}

export function normalizeBadges(raw: unknown): ProgressionBadges | null {
  if (!isRecord(raw) || num(raw.schema_version) !== PROGRESSION_SCHEMA_VERSION) return null;
  const badges = Array.isArray(raw.badges) ? raw.badges : [];
  return {
    criteriaVersion: numOrNull(raw.criteria_version),
    badges: badges.filter(isRecord).flatMap((badge) => {
      const key = str(badge.key);
      if (!key) return [];
      const tiers = (Array.isArray(badge.tiers) ? badge.tiers : [])
        .filter(isRecord)
        .map((tier) => ({
          tierIndex: int(tier.tier_index),
          title: str(tier.title) || str(tier.label) || key,
          label: strOrNull(tier.label),
          rarity: str(tier.rarity, "common"),
          threshold: numOrNull(tier.threshold),
          xp: int(tier.xp),
          // Older servers omit the field: treat it as granted.
          xpPendingEvidence: bool(tier.earned) && tier.xp_pending_evidence === true,
          earned: bool(tier.earned),
          earnedAt: strOrNull(tier.earned_at),
          achievedOn: strOrNull(tier.achieved_on),
        }))
        .sort((a, b) => a.tierIndex - b.tierIndex);
      const tierIndex = Math.trunc(num(badge.tier_index, -1));
      return [
        {
          key,
          name: str(badge.name, key),
          description: strOrNull(badge.description),
          category: strOrNull(badge.category),
          unit: strOrNull(badge.unit),
          iconName: strOrNull(badge.icon_name),
          tierIndex: Number.isFinite(tierIndex) ? tierIndex : -1,
          tiers,
          kind: str(badge.kind, "progressive"),
          criteriaVersion: numOrNull(badge.criteria_version),
          evidencePolicy: str(badge.evidence_policy, "any"),
          xpPolicy: str(badge.xp_policy, "rarity"),
          visibility: str(badge.visibility, "public"),
          lowerIsBetter: badge.lower_is_better === true,
          hidden: badge.hidden === true,
          hint: strOrNull(badge.hint),
          value: numOrNull(badge.value),
          details: isRecord(badge.details) ? badge.details : null,
        },
      ];
    }),
  };
}

export function normalizeRules(raw: unknown): ProgressionRules | null {
  if (!isRecord(raw) || num(raw.schema_version) !== PROGRESSION_SCHEMA_VERSION) return null;
  return {
    ruleVersion: numOrNull(raw.rule_version),
    activatedAt: strOrNull(raw.activated_at),
    config: isRecord(raw.config) ? raw.config : {},
  };
}

// ---------------------------------------------------------------------------
// Display helpers
// ---------------------------------------------------------------------------

export const TRACK_LABELS: Record<ProgressionLedgerTrack, string> = {
  run: "Run",
  ride: "Ride",
  strength: "Strength",
  move: "Move",
  general: "General",
};

export const SOURCE_LABELS: Record<ProgressionSourceKind, string> = {
  activity: "Training",
  badge_tier: "Badges",
  passport_event: "Event Passport",
  personal_record: "Personal records",
  weekly_consistency: "Weekly consistency",
  planned_workout: "Planned workouts",
};

export const EVIDENCE_LABELS: Record<ProgressionEvidenceClass, string> = {
  verified: "Official",
  device: "Device",
  saker_recorded: "Recorded in Saker",
  edited: "Edited",
  manual: "Manual",
};

const ZERO_REASON_LABELS: Record<string, string> = {
  implausible: "Outside plausibility limits",
  overlap: "Overlaps another activity",
  below_minimum: "Below the minimum duration",
  manual_daily_cap: "Manual daily cap reached",
  daily_cap: "Daily cap reached",
  monthly_cap: "Monthly cap reached",
  weekly_cap: "Weekly cap reached",
};

const CAPPED_BY_LABELS: Record<string, string> = {
  daily_cap: "reduced by the daily cap",
  manual_daily_cap: "reduced by the manual daily cap",
};

const SPORT_LABELS: Record<string, string> = {
  run: "run",
  ride: "ride",
  swim: "swim",
  walk: "walk",
  strength: "strength session",
  cardio: "cardio session",
};

export function trackLabel(track: string) {
  return TRACK_LABELS[track as ProgressionLedgerTrack] ?? "General";
}

export function sourceLabel(kind: string) {
  return SOURCE_LABELS[kind as ProgressionSourceKind] ?? "Other";
}

export function evidenceLabel(evidence: string | null | undefined) {
  return evidence ? (EVIDENCE_LABELS[evidence as ProgressionEvidenceClass] ?? null) : null;
}

export function zeroReasonLabel(reason: unknown) {
  return typeof reason === "string" ? (ZERO_REASON_LABELS[reason] ?? null) : null;
}

export function formatXp(value: number) {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(
    Math.trunc(Number.isFinite(value) ? value : 0),
  );
}

export function formatSignedXp(value: number) {
  const whole = Math.trunc(Number.isFinite(value) ? value : 0);
  return `${whole > 0 ? "+" : ""}${formatXp(whole)} XP`;
}

export type DistanceUnit = "km" | "mi";

export function formatDistanceMeters(meters: number, unit: DistanceUnit) {
  const value = unit === "mi" ? meters / 1609.344 : meters / 1000;
  const rounded = value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${unit}`;
}

export function formatDurationSeconds(totalSeconds: number) {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.round((seconds % 3600) / 60);
  if (hours > 0) return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`;
  return `${Math.max(1, minutes)} min`;
}

/**
 * The itemised description of one ledger line, e.g. "8.4 km run · Device".
 * Built from `details` as the contract asks; never includes internal ids.
 */
export function describeXpEvent(event: ProgressionXpEvent, unit: DistanceUnit = "km") {
  const parts: string[] = [];
  const d = event.details;
  if (event.sourceKind === "activity") {
    const sport = SPORT_LABELS[str(d.sport)] ?? "activity";
    const distance = numOrNull(d.distance_m);
    const duration = numOrNull(d.duration_s);
    const sets = numOrNull(d.sets_counted);
    if (distance != null && distance > 0) parts.push(`${formatDistanceMeters(distance, unit)} ${sport}`);
    else if (sets != null && sets > 0) parts.push(`${Math.trunc(sets)} working ${sets === 1 ? "set" : "sets"}`);
    else if (duration != null && duration > 0) parts.push(`${formatDurationSeconds(duration)} ${sport}`);
    else parts.push(sport.charAt(0).toUpperCase() + sport.slice(1));
    const hrBonus = numOrNull(d.hr_bonus);
    if (hrBonus != null && hrBonus > 0) parts.push(`+${Math.round(hrBonus * 100)}% heart-rate bonus`);
  } else if (event.sourceKind === "badge_tier") {
    const badge = str(d.badge_name);
    const rarity = str(d.rarity);
    if (badge) parts.push(`${badge} badge`);
    if (rarity) parts.push(rarity.charAt(0).toUpperCase() + rarity.slice(1));
  } else if (event.sourceKind === "passport_event") {
    parts.push(d.verification === "activity_matched" ? "Activity-matched event" : "Self-claimed event");
  } else if (event.sourceKind === "personal_record") {
    const value = str(d.display_value);
    if (value) parts.push(`New record: ${value}`);
    else parts.push("New personal record");
  } else if (event.sourceKind === "weekly_consistency") {
    const days = int(d.min_active_days, 3) || 3;
    parts.push(`${days}+ active days in a week`);
  } else if (event.sourceKind === "planned_workout") {
    parts.push("Planned workout completed");
  }
  const evidence = evidenceLabel(event.evidenceClass);
  if (evidence) parts.push(evidence);
  const zero = event.xp === 0 ? zeroReasonLabel(d.zero_reason) : null;
  if (zero) parts.push(zero);
  const capped = typeof d.capped_by === "string" ? CAPPED_BY_LABELS[d.capped_by] : undefined;
  if (event.xp > 0 && capped) parts.push(capped);
  return parts.join(" · ");
}

/** Display for a next-badge progress value in its unit. */
export function formatBadgeMeasure(value: number | null, unit: string | null, distanceUnit: DistanceUnit) {
  if (value == null) return null;
  switch (unit) {
    case "meters":
      return formatDistanceMeters(value, distanceUnit);
    case "seconds":
      return formatDurationSeconds(value);
    case "kg":
    case "kilograms":
      return distanceUnit === "mi"
        ? `${formatXp(Math.round(value * 2.20462))} lb`
        : `${formatXp(Math.round(value))} kg`;
    case "bpm":
      return `${formatXp(value)} bpm`;
    case "steps":
      return `${formatXp(value)} steps`;
    case "nights":
      return `${formatXp(value)} ${Math.round(value) === 1 ? "night" : "nights"}`;
    case "count":
      return formatXp(value);
    case "days":
      return `${formatXp(value)} ${Math.round(value) === 1 ? "day" : "days"}`;
    case "weeks":
      return `${formatXp(value)} ${Math.round(value) === 1 ? "week" : "weeks"}`;
    case "times":
      return `×${formatXp(value)}`;
    default:
      return formatXp(value) + (unit ? ` ${unit.replaceAll("_", " ")}` : "");
  }
}

/**
 * "8.4 km of 10 km" style progress caption for the nearest badge tiers.
 * Resting-HR badges report days under the threshold (lower is better).
 */
export function describeBadgeProgress(badge: ProgressionNextBadge, distanceUnit: DistanceUnit) {
  if (badge.unit === "bpm") {
    const days = Math.round(badge.value ?? 0);
    const threshold = badge.threshold == null ? null : formatXp(badge.threshold);
    return threshold
      ? `${days} of 3 days under ${threshold} bpm`
      : `${days} of 3 days`;
  }
  const value = formatBadgeMeasure(badge.value ?? 0, badge.unit, distanceUnit);
  const target = formatBadgeMeasure(badge.threshold, badge.unit, distanceUnit);
  return target ? `${value} of ${target}` : value;
}

/** 1490 -> "24:50", 12599 -> "3:29:59" (race-time badges). */
export function formatClock(totalSeconds: number) {
  const total = Math.round(totalSeconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** A badge value in its unit; race times as a clock. */
export function formatBadgeValue(badge: ProgressionBadge, value: number | null, distanceUnit: DistanceUnit) {
  if (value == null) return null;
  if (badge.lowerIsBetter && badge.unit === "seconds") return formatClock(value);
  return formatBadgeMeasure(value, badge.unit, distanceUnit);
}

/**
 * Progress toward the next tier of a server-evaluated badge (it reports its
 * value). Null for a maxed badge, a locked hidden badge, or a badge without
 * a value (criteria version 2 badges, older servers).
 */
export function badgeNextTierProgress(
  badge: ProgressionBadge,
  distanceUnit: DistanceUnit,
): { progress: number; caption: string } | null {
  if (badge.hidden && badge.tierIndex < 0) return null;
  const next = badge.tiers.find((tier) => tier.tierIndex === badge.tierIndex + 1);
  if (!next || next.threshold == null || badge.criteriaVersion == null || badge.criteriaVersion < 3) return null;
  const target = formatBadgeValue(badge, next.threshold, distanceUnit);
  if (badge.lowerIsBetter) {
    if (badge.value == null || badge.value <= 0) return { progress: 0, caption: `Goal: under ${target}` };
    return {
      progress: Math.min(1, next.threshold / badge.value),
      caption: `Best ${formatBadgeValue(badge, badge.value, distanceUnit)} · goal under ${target}`,
    };
  }
  const value = badge.value ?? 0;
  return {
    progress: next.threshold > 0 ? Math.min(1, Math.max(0, value / next.threshold)) : 0,
    caption: `${formatBadgeValue(badge, value, distanceUnit)} of ${target}`,
  };
}

/** Badge categories in display order (matches the app's BadgeCategory). */
export const BADGE_CATEGORIES: { key: string; label: string }[] = [
  { key: "running", label: "Running" },
  { key: "cycling", label: "Cycling" },
  { key: "strength", label: "Strength" },
  { key: "recovery", label: "Recovery" },
  { key: "heart", label: "Heart" },
  { key: "steps", label: "Steps" },
  { key: "events", label: "Events" },
  { key: "move", label: "Walk, Hike & Swim" },
  { key: "nutrition", label: "Nutrition" },
  { key: "fasting", label: "Fasting" },
  { key: "body", label: "Body" },
  { key: "plans", label: "Plans & Habits" },
  { key: "fun", label: "Fun" },
];

/**
 * Badges grouped by category in display order; within a group earned badges
 * come first. Unknown categories go last under "Other".
 */
export function groupBadgesByCategory(badges: ProgressionBadge[]) {
  const order = new Map(BADGE_CATEGORIES.map((c, i) => [c.key, i]));
  const groups = new Map<string, ProgressionBadge[]>();
  for (const badge of badges) {
    const key = badge.category && order.has(badge.category) ? badge.category : "other";
    groups.set(key, [...(groups.get(key) ?? []), badge]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (order.get(a) ?? 999) - (order.get(b) ?? 999))
    .map(([key, list]) => ({
      key,
      label: BADGE_CATEGORIES.find((c) => c.key === key)?.label ?? "Other",
      badges: [...list].sort((a, b) => Number(b.tierIndex >= 0) - Number(a.tierIndex >= 0)),
    }));
}

export function percent(progress: number) {
  return Math.round(Math.min(1, Math.max(0, progress)) * 100);
}

// ---------------------------------------------------------------------------
// "How XP works" from the published rule config (display only)
// ---------------------------------------------------------------------------

export type RuleItem = { label: string; value: string; note?: string };
export type RuleSection = { key: string; title: string; items: RuleItem[] };

function path(config: Record<string, unknown>, ...keys: string[]): unknown {
  let current: unknown = config;
  for (const key of keys) {
    if (!isRecord(current)) return undefined;
    current = current[key];
  }
  return current;
}

function roundDisplay(value: number) {
  return Math.round(value * 10) / 10;
}

function perDistance(xpPerKm: number, unit: DistanceUnit) {
  const value = unit === "mi" ? xpPerKm * 1.609344 : xpPerKm;
  return `${formatXpDecimal(roundDisplay(value))} XP per ${unit}`;
}

function formatXpDecimal(value: number) {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(value);
}

function minutes(seconds: number) {
  return `${Math.round(seconds / 60)} min`;
}

/**
 * Turn the rule config into readable sections. Any key the config lacks is
 * skipped, so a later rule version with different keys never breaks the page.
 */
export function describeRules(
  config: Record<string, unknown> | null | undefined,
  unit: DistanceUnit = "km",
): RuleSection[] {
  if (!config) return [];
  const sections: RuleSection[] = [];
  const n = (...keys: string[]) => numOrNull(path(config, ...keys));

  const effort: RuleItem[] = [];
  const run = n("effort", "run_xp_per_km");
  if (run != null) effort.push({ label: "Run", value: perDistance(run, unit) });
  const ride = n("effort", "ride_xp_per_km");
  if (ride != null) effort.push({ label: "Ride", value: perDistance(ride, unit) });
  const swim = n("effort", "swim_xp_per_km");
  if (swim != null) effort.push({ label: "Swim", value: perDistance(swim, unit) });
  const walk = n("effort", "walk_xp_per_km");
  const walkMin = n("effort", "walk_min_seconds");
  if (walk != null) {
    effort.push({
      label: "Walk or hike",
      value: perDistance(walk, unit),
      ...(walkMin != null ? { note: `At least ${minutes(walkMin)}` } : {}),
    });
  }
  const cardio = n("effort", "cardio_xp_per_min");
  const cardioCap = n("effort", "cardio_cap_seconds");
  if (cardio != null) {
    effort.push({
      label: "Other training by time",
      value: `${formatXpDecimal(cardio)} XP per minute`,
      ...(cardioCap != null ? { note: `Up to ${minutes(cardioCap)} per activity` } : {}),
    });
  }
  const perSet = n("effort", "strength_xp_per_set");
  const setCap = n("effort", "strength_set_cap");
  if (perSet != null) {
    effort.push({
      label: "Strength",
      value: `${formatXpDecimal(perSet)} XP per working set`,
      note: `Warm-ups excluded${setCap != null ? ` · up to ${formatXp(setCap)} sets` : ""}`,
    });
  }
  const hr = n("effort", "hr_bonus_max");
  if (hr != null && hr > 0) {
    effort.push({
      label: "Heart-rate bonus",
      value: `Up to +${Math.round(hr * 100)}%`,
      note: "Time in zones 3–5, device heart rate only",
    });
  }
  if (effort.length > 0) sections.push({ key: "effort", title: "Training effort", items: effort });

  const evidence: RuleItem[] = [];
  const multipliers = path(config, "evidence_multiplier");
  if (isRecord(multipliers)) {
    const groups = new Map<number, string[]>();
    for (const key of ["verified", "device", "saker_recorded", "edited", "manual"] as const) {
      const value = numOrNull(multipliers[key]);
      if (value == null) continue;
      groups.set(value, [...(groups.get(value) ?? []), EVIDENCE_LABELS[key]]);
    }
    for (const [value, labels] of [...groups.entries()].sort((a, b) => b[0] - a[0])) {
      evidence.push({ label: labels.join(", "), value: `×${formatXpDecimal(value)}` });
    }
  }
  const manualCap = n("manual_daily_cap_xp");
  if (manualCap != null) evidence.push({ label: "Manual entries", value: `Up to ${formatXp(manualCap)} XP per day` });
  const dailyCap = n("daily_effort_cap_xp");
  if (dailyCap != null) evidence.push({ label: "All training", value: `Up to ${formatXp(dailyCap)} XP per day` });
  const overlap = n("overlap_min_fraction");
  if (overlap != null) {
    evidence.push({ label: "Overlapping activities", value: "Counted once", note: "The higher-XP activity counts" });
  }
  if (evidence.length > 0) sections.push({ key: "evidence", title: "Evidence and limits", items: evidence });

  const milestones: RuleItem[] = [];
  const badgeXp = path(config, "milestones", "badge_tier_xp");
  if (isRecord(badgeXp)) {
    const parts = ["common", "uncommon", "rare", "epic", "legendary"]
      .map((rarity) => {
        const value = numOrNull(badgeXp[rarity]);
        return value == null ? null : `${rarity.charAt(0).toUpperCase()}${rarity.slice(1)} ${formatXp(value)}`;
      })
      .filter((part): part is string => part !== null);
    if (parts.length > 0) milestones.push({ label: "Badge tier", value: parts.join(" · "), note: "Once per tier" });
  }
  const matchedFloor = n("milestones", "passport_matched", "floor_xp");
  if (matchedFloor != null) {
    const perMonth = n("milestones", "passport_matched", "per_month");
    const officialOnly = path(config, "milestones", "passport_matched", "official_events_only") === true;
    const notes = [
      ...(perMonth != null ? [`Up to ${formatXp(perMonth)} per month`] : []),
      ...(officialOnly ? ["catalog events only; an event you created counts as self-claimed"] : []),
    ];
    milestones.push({
      label: "Event Passport, activity-matched",
      value: `Equal to the activity's XP, at least ${formatXp(matchedFloor)}`,
      ...(notes.length > 0 ? { note: notes.join(" · ") } : {}),
    });
  }
  const claimed = n("milestones", "passport_claimed", "xp");
  if (claimed != null) {
    const perMonth = n("milestones", "passport_claimed", "per_month");
    milestones.push({
      label: "Event Passport, self-claimed",
      value: `${formatXp(claimed)} XP`,
      note: `${perMonth != null ? `Up to ${formatXp(perMonth)} per month · ` : ""}not ranked`,
    });
  }
  const pr = n("milestones", "personal_record", "xp");
  if (pr != null) {
    const perWeek = n("milestones", "personal_record", "per_track_per_week");
    milestones.push({
      label: "New all-time personal record",
      value: `${formatXp(pr)} XP`,
      ...(perWeek != null ? { note: `Up to ${formatXp(perWeek)} per discipline per week` } : {}),
    });
  }
  const consistency = n("milestones", "weekly_consistency", "xp");
  if (consistency != null) {
    const days = n("milestones", "weekly_consistency", "min_active_days");
    milestones.push({
      label: "Weekly consistency",
      value: `${formatXp(consistency)} XP`,
      ...(days != null ? { note: `${formatXp(days)} or more active days in a week` } : {}),
    });
  }
  const planned = n("milestones", "planned_workout", "xp");
  if (planned != null) {
    milestones.push({
      label: "Planned workout completed",
      value: `${formatXp(planned)} XP`,
      note: "Linked to a logged session · once per day",
    });
  }
  if (milestones.length > 0) sections.push({ key: "milestones", title: "Milestones", items: milestones });

  const levels: RuleItem[] = [];
  const step = n("curve", "step_xp");
  if (step != null) {
    levels.push({
      label: "Next level",
      value: `${formatXp(step)} × current level XP`,
      note: "Levels never go down",
    });
  }
  const titles = rankTitles(config);
  titles.forEach((entry, index) => {
    const next = titles[index + 1];
    levels.push({
      label: entry.title,
      value: next ? `Levels ${entry.minLevel}–${next.minLevel - 1}` : `Level ${entry.minLevel}+`,
    });
  });
  sections.push({ key: "levels", title: "Levels and titles", items: levels });

  return sections;
}
