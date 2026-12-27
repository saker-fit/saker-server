import { describe, expect, it } from "vitest";

import {
  activityEvidence,
  activityHref,
  activityId,
  activityIdFromRoute,
  activityInterval,
  activitySport,
  classifySport,
  findDuplicateActivities,
  parseActivityId,
  withoutDuplicateActivities,
} from "@/lib/activities/activity-model";
import type { CompletedPlannerActivity } from "@/lib/activities/completedActivities";

function activity(id: string, overrides: Partial<CompletedPlannerActivity> = {}): CompletedPlannerActivity {
  const source = id.startsWith("health") ? "health_activity" : id.startsWith("logged") ? "logged_workout" : "saker_workout";
  return {
    id,
    source,
    date: "2026-11-10",
    completedAt: "2026-11-10T10:00:00.000Z",
    title: "Run",
    activityType: "running",
    durationMinutes: 60,
    distanceMeters: null,
    caloriesKcal: null,
    avgHrBpm: null,
    maxHrBpm: null,
    elevationGainMeters: null,
    plannedWorkoutId: null,
    planSessionId: null,
    ...overrides,
    details: {
      sourceLabel: source === "health_activity" ? "Health activity" : source === "logged_workout" ? "Logged workout" : "Saker workout",
      startedAt: null,
      notes: null,
      summary: null,
      executionData: null,
      exercises: [],
      ...overrides.details,
    },
  };
}

const set = { setNumber: 1, reps: 5, weightKg: 100, rpe: null, setType: null, isCompleted: true, loggedAt: null, notes: null };

describe("activity model", () => {
  it("classifies sport the same way for every page", () => {
    expect(classifySport("running")).toBe("run");
    expect(classifySport("Bike intervals")).toBe("bike");
    expect(classifySport("hiking")).toBe("walk");
    expect(classifySport("yoga")).toBe("mobility");
    expect(classifySport("strength_training", "Leg day")).toBe("strength");
    expect(classifySport("sauna")).toBe("other");
    // A workout logged set by set is strength whatever it is called.
    expect(activitySport(activity("logged-workout:1", { title: "Morning run prep", activityType: "strength" }))).toBe("strength");
    expect(activitySport(activity("health:1", { activityType: "swimming", title: "" }))).toBe("swim");
  });

  it("has one ID grammar that also makes the page address", () => {
    expect(activityId("logged_workout", 12)).toBe("logged-workout:12");
    expect(parseActivityId("health:run-1")).toEqual({ source: "health_activity", rowId: "run-1" });
    expect(parseActivityId("workout:7")).toEqual({ source: "saker_workout", rowId: "7" });
    expect(parseActivityId("weight:7")).toBeNull();
    expect(parseActivityId("health:../x")).toBeNull();
    expect(activityHref("logged-workout:12")).toBe("/activities/logged-workout/12");
    expect(activityIdFromRoute("logged-workout", "12")).toBe("logged-workout:12");
    expect(activityIdFromRoute("logged-workout", "1/2")).toBeNull();
    expect(activityIdFromRoute("food", "12")).toBeNull();
  });

  it("reads a health activity's time as its start and a Saker workout's as its end", () => {
    const start = Date.parse("2026-11-10T10:00:00.000Z");
    expect(activityInterval(activity("health:1"))).toEqual({ start, end: start + 3_600_000, length: 3_600_000 });
    expect(activityInterval(activity("logged-workout:1"))).toEqual({ start: start - 3_600_000, end: start, length: 3_600_000 });
    expect(activityInterval(activity("health:1", { durationMinutes: null }))).toBeNull();
    // A start the loader worked out wins: an imported workout keeps the other app's start time.
    const imported = activity("logged-workout:2", { details: { ...activity("x").details, startedAt: "2026-11-10T10:00:00.000Z" } });
    expect(activityInterval(imported)).toEqual({ start, end: start + 3_600_000, length: 3_600_000 });
  });

  it("treats two records of one session as one, and keeps the better record", () => {
    const fit = activity("health:1", { details: { ...activity("x").details, sourceLabel: "FIT upload" }, distanceMeters: 10000 });
    const phone = activity("health:2", { completedAt: "2026-11-10T10:03:00.000Z", durationMinutes: 58 });
    const evening = activity("health:3", { completedAt: "2026-11-10T18:00:00.000Z" });
    expect(findDuplicateActivities([phone, fit, evening])).toEqual(new Map([["health:2", "health:1"]]));
    expect(withoutDuplicateActivities([evening, phone, fit]).map((entry) => entry.id)).toEqual(["health:1", "health:3"]);
  });

  it("keeps the workout with logged sets over the watch's copy of the same hour", () => {
    // The workout ended at 11:00 after an hour; the watch recorded 10:00 to 11:00 as "other".
    const logged = activity("logged-workout:1", {
      completedAt: "2026-11-10T11:00:00.000Z",
      activityType: "strength",
      title: "Upper",
      details: { ...activity("x").details, sourceLabel: "Logged workout", exercises: [{ id: "1", name: "Bench", notes: null, sets: [set] }] },
    });
    const watch = activity("health:9", { activityType: "other", title: "Workout" });
    expect(findDuplicateActivities([watch, logged])).toEqual(new Map([["health:9", "logged-workout:1"]]));
  });

  it("does not merge different sports that overlap, or sessions that only touch", () => {
    const lift = activity("logged-workout:1", { completedAt: "2026-11-10T11:00:00.000Z", activityType: "strength", title: "Upper" });
    const walk = activity("health:2", { activityType: "walking", title: "Walk" });
    expect(findDuplicateActivities([lift, walk]).size).toBe(0);
    // Back to back: a run 10:00–11:00 and another 10:50–11:50 overlap by 10 minutes, less than half.
    const second = activity("health:3", { completedAt: "2026-11-10T10:50:00.000Z" });
    expect(findDuplicateActivities([activity("health:1"), second]).size).toBe(0);
  });

  it("keeps two sessions that touch, even when everything else about them matches", () => {
    // A lift that ended at 10:00 and a watch-recorded strength session that began at 10:00:
    // same sport, minute, duration and distance, and no overlap at all.
    const lift = activity("logged-workout:1", { activityType: "strength", title: "Lift" });
    const watch = activity("health:2", { activityType: "strength", title: "Lift" });
    expect(findDuplicateActivities([lift, watch]).size).toBe(0);
    // If one of them has no duration, the exact match is all there is to go on.
    const noDuration = activity("health:3", { activityType: "strength", title: "Lift", durationMinutes: null });
    const sameNoDuration = activity("health:4", { activityType: "strength", title: "Lift", durationMinutes: null });
    expect(findDuplicateActivities([noDuration, sameNoDuration])).toEqual(new Map([["health:4", "health:3"]]));
  });

  it("without durations, only an exact match counts", () => {
    const first = activity("health:1", { durationMinutes: null, distanceMeters: 5000 });
    const same = activity("health:2", { durationMinutes: null, distanceMeters: 5002 });
    const later = activity("health:3", { durationMinutes: null, distanceMeters: 5000, completedAt: "2026-11-10T10:01:00.000Z" });
    expect(findDuplicateActivities([first, same, later])).toEqual(new Map([["health:2", "health:1"]]));
  });

  it("does not call a typed-in entry device evidence", () => {
    expect(activityEvidence(activity("health:1"))).toBe("device");
    expect(activityEvidence(activity("health:1", { details: { ...activity("x").details, sourceLabel: "Health activity", rawSource: "manual" } }))).toBe("manual");
    expect(activityEvidence(activity("workout:1"))).toBe("saker_recorded");
    expect(activityEvidence(activity("logged-workout:1"))).toBe("manual");
  });
});
