import test from "node:test";
import assert from "node:assert/strict";

import { calculateAutoSessionDuration } from "../../builder/sessionDuration.ts";

function buildSession(overrides: Partial<Parameters<typeof calculateAutoSessionDuration>[0]> = {}) {
  return {
    type: "strength",
    protocol: "",
    sessionSnapshot: null,
    duration: 0,
    durationMode: "auto" as const,
    ...overrides,
  };
}

test("auto duration estimates strength sessions from rep sets and rest", () => {
  const result = calculateAutoSessionDuration(buildSession({
    protocol: "Bench Press: 8 @ 185lb RPE 7, 8 @ 185lb RPE 7 [Rest: 120s]",
  }));

  assert.equal(result.minutes, 4);
  assert.equal(result.isComputed, true);
});

test("auto duration uses exact time prescriptions for duration-only strength rows", () => {
  const result = calculateAutoSessionDuration(buildSession({
    protocol: "Plank: 0:45, 1:30 [Rest: 30s]",
  }));

  assert.equal(result.minutes, 4);
  assert.equal(result.isComputed, true);
});

test("auto duration sums structured timed interval steps exactly", () => {
  const result = calculateAutoSessionDuration(buildSession({
    type: "run",
    protocol: "Warmup: 10:00 @ Z1\nWork: 20:00 @ Z3\nRecovery: 2:00 @ Z1\nCooldown: 10:00 @ Z1",
  }));

  assert.equal(result.minutes, 42);
  assert.equal(result.isComputed, true);
});

test("auto duration sums imported run aliases and expanded stride repeats", () => {
  const result = calculateAutoSessionDuration(buildSession({
    type: "run",
    protocol: [
      "Warmup: 5:00 @ Z1",
      "Run: 16:00 @ Z2 controlled treadmill or outdoor",
      "Strides: 4 x 0:20 relaxed fast with 1:40 easy between",
      "Cooldown: 5:00 @ Z1",
    ].join("\n"),
  }));

  assert.equal(result.minutes, 32);
  assert.equal(result.isComputed, true);
});

test("auto duration sums compact run repeats with recovery targets", () => {
  const result = calculateAutoSessionDuration(buildSession({
    type: "run",
    protocol: [
      "Warmup: 5:00 @ Easy",
      "Work: 6 x 0.25mi @ 7:45-8:00/mi with 2:00 @ Easy recovery",
      "Cooldown: 5:00 @ Easy",
    ].join("\n"),
  }));

  assert.equal(result.minutes, 32);
  assert.equal(result.isComputed, true);
});

test("auto duration expands repeat blocks with skipped final recovery", () => {
  const result = calculateAutoSessionDuration(buildSession({
    type: "run",
    protocol: [
      "Repeat 3x (skip last recovery):",
      "  Work: 1:00 @ Hard",
      "  Recovery: 0:30 @ Easy",
    ].join("\n"),
  }));

  assert.equal(result.minutes, 4);
  assert.equal(result.isComputed, true);
});

test("auto duration derives distance intervals from pace targets", () => {
  const result = calculateAutoSessionDuration(buildSession({
    type: "run",
    protocol: "Work: 1mi @ 8:00/mi\nRecovery: 1km @ 4:00-5:00/km",
  }));

  assert.equal(result.minutes, 13);
  assert.equal(result.isComputed, true);
});

test("auto duration stays unresolved for distance intervals without pace targets", () => {
  const result = calculateAutoSessionDuration(buildSession({
    type: "run",
    protocol: "Work: 800m @ Z4\nRecovery: 400m @ Easy",
  }));

  assert.equal(result.minutes, null);
  assert.equal(result.isComputed, false);
});

test("auto duration estimates zoned run distances from athlete capability", () => {
  const result = calculateAutoSessionDuration(buildSession({
    type: "run",
    protocol: "Warmup: 1km @ Z1\nWork: 4 x 400m @ Z4 with 200m @ Z1 recovery\nCooldown: 1km @ Z1",
  }), {
    runSpeedMetersPerSecond: 3,
    runSampleCount: 5,
    bikeSpeedMetersPerSecond: null,
    bikeSampleCount: 0,
    swimSpeedMetersPerSecond: null,
    swimSampleCount: 0,
  });

  assert.equal(result.minutes, 24);
  assert.equal(result.isComputed, true);
  assert.equal(result.basis, "athlete_capabilities");
});

test("auto duration estimates zoned bike distances from ride capability", () => {
  const result = calculateAutoSessionDuration(buildSession({
    type: "bike",
    protocol: "Work: 10km @ Z4",
  }), {
    runSpeedMetersPerSecond: null,
    runSampleCount: 0,
    bikeSpeedMetersPerSecond: 8,
    bikeSampleCount: 4,
    swimSpeedMetersPerSecond: null,
    swimSampleCount: 0,
  });

  assert.equal(result.minutes, 17);
  assert.equal(result.basis, "athlete_capabilities");
});

test("auto duration supports explicit swim pace targets", () => {
  const result = calculateAutoSessionDuration(buildSession({
    type: "swim",
    protocol: "Work: 400m @ 1:40/100m\nRecovery: 100m @ 2:00/100m",
  }));

  assert.equal(result.minutes, 9);
  assert.equal(result.basis, "interval_times");
});

test("auto duration does not reuse a snapshot display default as a calculation", () => {
  const result = calculateAutoSessionDuration(buildSession({
    duration: 75,
    sessionSnapshot: {
      snapshotVersion: "1",
      sessionTypeKey: "run.easy",
      sessionTypeLabel: "Cardio: Easy Run",
      workoutFormat: "cardio",
      sessionIntent: "general_fitness",
      contentType: "protocol_v1",
      contentSubtype: "easy",
      display: {
        name: "Easy Run",
        description: "",
        defaultDurationMinutes: 75,
        phase: "Base",
        tags: [],
        iconKey: null,
        accentColor: null,
        templateKind: "workout",
      },
      content: { steps: [] },
      provenance: {
        sourceTemplateId: null,
        sourceTemplateVersionId: null,
        templateOrigin: null,
        isDetached: true,
        detachedFromTemplateVersionId: null,
      },
    },
  }));

  assert.equal(result.minutes, null);
  assert.equal(result.isComputed, false);
});

test("auto duration prefers edited protocol content over a stale template snapshot", () => {
  const result = calculateAutoSessionDuration(buildSession({
    type: "run",
    protocol: "Work: 10:00 @ Z2",
    sessionSnapshot: {
      snapshotVersion: "1",
      sessionTypeKey: "run.easy",
      sessionTypeLabel: "Cardio: Easy Run",
      workoutFormat: "cardio",
      sessionIntent: "general_fitness",
      contentType: "protocol_v1",
      contentSubtype: "easy",
      display: {
        name: "Easy Run",
        description: "",
        defaultDurationMinutes: 30,
        phase: "Base",
        tags: [],
        iconKey: null,
        accentColor: null,
        templateKind: "workout",
      },
      content: {
        steps: [{
          id: "step-1",
          stepOrder: 0,
          stepType: "active",
          durationType: "time",
          durationValue: 1800,
          targetType: "hr_zone",
          targetValue: 2,
          repeatCount: null,
          repeatGroup: null,
          description: "Work: 30:00 @ Z2",
          notes: "",
        }],
      },
      provenance: {
        sourceTemplateId: null,
        sourceTemplateVersionId: null,
        templateOrigin: null,
        isDetached: true,
        detachedFromTemplateVersionId: null,
      },
    },
  }));

  assert.equal(result.minutes, 10);
  assert.equal(result.basis, "interval_times");
});

test("auto duration calculates titled legacy cardio lines instead of using their manual value", () => {
  const result = calculateAutoSessionDuration(buildSession({
    duration: 75,
    type: "run",
    protocol: "Easy Run: 45 min :Z2 — Conversational pace.",
  }));

  assert.equal(result.minutes, 45);
  assert.equal(result.basis, "interval_times");
});

test("auto duration calculates legacy unlabeled distance repeats from zones and capability", () => {
  const result = calculateAutoSessionDuration(buildSession({
    duration: 45,
    type: "run",
    protocol: [
      "Warmup: 10 min easy jog :Z2",
      "4 × 400m @ :Z4 with 90s jog recovery",
      "Cooldown: 10 min easy jog :Z2",
    ].join("\n"),
  }), {
    runSpeedMetersPerSecond: 3,
    runSampleCount: 5,
    bikeSpeedMetersPerSecond: null,
    bikeSampleCount: 0,
    swimSpeedMetersPerSecond: null,
    swimSampleCount: 0,
  });

  assert.equal(result.minutes, 32);
  assert.equal(result.basis, "athlete_capabilities");
});
