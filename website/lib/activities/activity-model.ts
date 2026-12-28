/**
 * The one description of a completed activity that every page shares: its ID,
 * its sport, when it happened, and whether it is a second record of a session
 * that is already listed.
 *
 * Pure functions only, with relative `.ts` imports, so the Builder's Node tests
 * can load this file directly.
 */
import type { CompletedPlannerActivity, CompletedPlannerActivitySource } from "./completedActivities.ts";

export type ActivitySport =
  | "run"
  | "bike"
  | "swim"
  | "walk"
  | "strength"
  | "mobility"
  | "recovery"
  | "other";

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** Sport from free text (an activity type, a session label, a title). First match wins. */
export function classifySport(...values: unknown[]): ActivitySport {
  const haystack = values.map(text).join(" ").toLowerCase();
  if (/\b(run|running|treadmill)\b/.test(haystack)) return "run";
  if (/\b(bike|ride|cycling|cycle|spin)\b/.test(haystack)) return "bike";
  if (/\b(swim|swimming)\b/.test(haystack)) return "swim";
  if (/\b(walk|walking|hike|hiking)\b/.test(haystack)) return "walk";
  if (/\b(strength|strength_training|lift|lifting|weights?|barbell|dumbbell)\b/.test(haystack)) return "strength";
  if (/\b(mobility|stretch|yoga)\b/.test(haystack)) return "mobility";
  if (/\b(recovery|rest)\b/.test(haystack)) return "recovery";
  return "other";
}

/** A workout logged set by set in the app is strength, whatever it was named. */
export function activitySport(activity: Pick<CompletedPlannerActivity, "source" | "activityType" | "title">): ActivitySport {
  if (activity.source === "logged_workout") return "strength";
  return classifySport(activity.activityType, activity.title);
}

const ID_PREFIX: Record<CompletedPlannerActivitySource, string> = {
  saker_workout: "workout",
  logged_workout: "logged-workout",
  health_activity: "health",
};
const SOURCE_BY_PREFIX = new Map(
  (Object.entries(ID_PREFIX) as Array<[CompletedPlannerActivitySource, string]>).map(([source, prefix]) => [prefix, source]),
);

/** `workout:12`, `logged-workout:12` or `health:12`. */
export function activityId(source: CompletedPlannerActivitySource, rowId: number | string): string {
  return `${ID_PREFIX[source]}:${rowId}`;
}

export function parseActivityId(value: unknown): { source: CompletedPlannerActivitySource; rowId: string } | null {
  const match = /^([a-z-]+):([A-Za-z0-9_-]{1,64})$/.exec(text(value));
  const source = match ? SOURCE_BY_PREFIX.get(match[1]) : undefined;
  return match && source ? { source, rowId: match[2] } : null;
}

/** The page for one activity. The URL carries the same two parts as the ID. */
export function activityHref(id: string): string | null {
  const parsed = parseActivityId(id);
  return parsed ? `/activities/${ID_PREFIX[parsed.source]}/${encodeURIComponent(parsed.rowId)}` : null;
}

export function activityIdFromRoute(prefix: unknown, rowId: unknown): string | null {
  const source = SOURCE_BY_PREFIX.get(text(prefix));
  return source && parseActivityId(`${ID_PREFIX[source]}:${text(rowId)}`) ? `${ID_PREFIX[source]}:${text(rowId)}` : null;
}

export type ActivityEvidence = "verified" | "device" | "saker_recorded" | "edited" | "manual";

const field = (value: unknown, key: string): unknown =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>)[key] : null;

/** How an activity was recorded. A typed-in entry is not device evidence, whatever its label. */
export function activityEvidence(activity: Pick<CompletedPlannerActivity, "source" | "details">): ActivityEvidence {
  const label = activity.details.sourceLabel.toLowerCase();
  const editSource = String(field(activity.details.executionData, "source") ?? "").toLowerCase();
  if (editSource.includes("edit") || field(activity.details.executionData, "edited_at")) return "edited";
  if (label.includes("official")) return "verified";
  if (String(activity.details.rawSource ?? "").toLowerCase().includes("manual")) return "manual";
  if (label.includes("fit") || label.includes("health") || label.includes("device")) return "device";
  if (activity.source === "saker_workout") return "saker_recorded";
  return "manual";
}

export const EVIDENCE_PRIORITY: Record<ActivityEvidence, number> = {
  verified: 5,
  device: 4,
  saker_recorded: 3,
  edited: 2,
  manual: 1,
};

/**
 * When the activity ran, in epoch milliseconds, or null when its duration is
 * unknown (there is then no interval to compare, as in the app).
 *
 * The loader works out the start where it can: a health activity and an
 * imported workout are stored with their start time, a workout logged in the
 * app with its end time. Without a known start, the stored time is read by
 * source, the way the database's XP engine reads it.
 */
export function activityInterval(
  activity: Pick<CompletedPlannerActivity, "source" | "completedAt" | "durationMinutes"> & {
    details?: Pick<CompletedPlannerActivity["details"], "startedAt">;
  },
): { start: number; end: number; length: number } | null {
  const stamp = Date.parse(activity.completedAt);
  const length = (activity.durationMinutes ?? 0) * 60_000;
  if (!Number.isFinite(stamp) || length <= 0) return null;
  const started = Date.parse(activity.details?.startedAt ?? "");
  if (Number.isFinite(started)) return { start: started, end: started + length, length };
  return activity.source === "health_activity"
    ? { start: stamp, end: stamp + length, length }
    : { start: stamp - length, end: stamp, length };
}

type Comparable = Pick<
  CompletedPlannerActivity,
  "id" | "source" | "date" | "completedAt" | "durationMinutes" | "distanceMeters" | "activityType" | "title" | "details"
>;

function setCount(activity: Comparable) {
  return activity.details.exercises.reduce((total, exercise) => total + exercise.sets.length, 0);
}

function signature(activity: Comparable, sport: string) {
  const duration = activity.durationMinutes == null ? "na" : Math.round(activity.durationMinutes);
  const distance = activity.distanceMeters == null ? "na" : Math.round(activity.distanceMeters / 10) * 10;
  return [activity.date, sport, activity.completedAt.slice(0, 16), duration, distance].join(":");
}

/**
 * Find second records of one session, such as a FIT upload and the phone's
 * health copy of the same ride.
 *
 * Two activities are the same session when their times overlap by at least
 * half of the shorter one (the XP engine's rule) and they are the same sport,
 * or one of them has no recognised sport. The sport condition keeps a walk the
 * phone detected during a gym session as its own activity. When either record
 * has no duration there is no interval to compare, and only then does an exact
 * match on day, sport, minute, duration and distance count. Two records that
 * both have intervals are judged by the overlap alone, so a workout that ended
 * at 10:00 and another that began at 10:00 stay two sessions.
 *
 * The record kept is the one with logged sets, then the better evidence, then
 * the one with a distance. Returns duplicate ID → kept ID.
 */
export function findDuplicateActivities<T extends Comparable>(
  activities: readonly T[],
  sportOf: (activity: T) => string = activitySport,
): Map<string, string> {
  const ranked = activities
    .map((activity) => ({
      activity,
      sport: sportOf(activity),
      interval: activityInterval(activity),
      rank: [setCount(activity) > 0 ? 1 : 0, EVIDENCE_PRIORITY[activityEvidence(activity)], activity.distanceMeters ? 1 : 0],
    }))
    .sort(
      (left, right) =>
        right.rank[0] - left.rank[0] ||
        right.rank[1] - left.rank[1] ||
        right.rank[2] - left.rank[2] ||
        left.activity.id.localeCompare(right.activity.id),
    );

  const duplicateOf = new Map<string, string>();
  const kept: typeof ranked = [];
  const bySignature = new Map<string, (typeof ranked)[number]>();
  for (const entry of ranked) {
    const key = signature(entry.activity, entry.sport);
    const { interval } = entry;
    const sameSignature = bySignature.get(key);
    // The signature is only a stand-in for an interval one of the two does not have.
    if (sameSignature && (!interval || !sameSignature.interval)) {
      duplicateOf.set(entry.activity.id, sameSignature.activity.id);
      continue;
    }
    const overlapping = interval
      ? kept.find((other) => {
          if (!other.interval) return false;
          if (other.sport !== entry.sport && other.sport !== "other" && entry.sport !== "other") return false;
          const overlap = Math.min(interval.end, other.interval.end) - Math.max(interval.start, other.interval.start);
          return overlap >= 0.5 * Math.min(interval.length, other.interval.length);
        })
      : undefined;
    if (overlapping) {
      duplicateOf.set(entry.activity.id, overlapping.activity.id);
      continue;
    }
    if (!bySignature.has(key)) bySignature.set(key, entry);
    kept.push(entry);
  }
  return duplicateOf;
}

/** The activities that are not a second record of another one in the list, oldest first. */
export function withoutDuplicateActivities<T extends Comparable>(
  activities: readonly T[],
  sportOf?: (activity: T) => string,
): T[] {
  const duplicateOf = findDuplicateActivities(activities, sportOf);
  return activities
    .filter((activity) => !duplicateOf.has(activity.id))
    .sort((left, right) => left.completedAt.localeCompare(right.completedAt));
}
