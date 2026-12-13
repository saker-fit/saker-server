import test from "node:test";
import assert from "node:assert/strict";

import { buildAiPrompt } from "../../builder/aiPrompt.ts";

test("example JSON escapes catalog labels, uses only real metric-compatible movements and honors effort and duration", () => {
  const label = 'Plank "front" — Bodyweight';
  const prompt = buildAiPrompt({ weeks: 2, goal: "Endurance", approvedExerciseLabels: [label], durationOnlyExerciseLabels: [label], preferredEffortMode: "rir" });
  const sample = JSON.parse(prompt.split("Schema:\n")[1]!.split("\n\nCurrent session classification")[0]!);
  assert.equal(sample.phaseSchedule[0].weeks, 2);
  assert.match(sample.sessions[0].protocol, /0:45/);
  assert.doesNotMatch(sample.sessions[0].protocol, /RPE|RIR|Approved Exercise Two/);
  const strengthPrompt = buildAiPrompt({ weeks: 2, goal: "Strength", approvedExerciseLabels: ['Press "A"'], durationOnlyExerciseLabels: [], preferredEffortMode: "rir" });
  const strength = JSON.parse(strengthPrompt.split("Schema:\n")[1]!.split("\n\nCurrent session classification")[0]!);
  assert.match(strength.sessions[0].protocol, /RIR 2/);
  assert.doesNotMatch(strength.sessions[0].protocol, /RPE/);
});

test("ai prompt uses current generic type fields and explicit subtype fields", () => {
  const prompt = buildAiPrompt({
    weeks: 4,
    goal: "Build muscle while keeping cardio",
    approvedExerciseLabels: ["Bench Press - Base - Barbell"],
    durationOnlyExerciseLabels: [],
  });

  assert.match(prompt, /"type": "strength"/);
  assert.match(prompt, /"sessionTypeKey": "strength\.push"/);
  assert.match(prompt, /"sessionTypeLabel": "Strength: Push"/);
  assert.match(prompt, /"tags": \["strength"\]/);
  assert.match(prompt, /Do not put legacy labels like "Strength: Push", "Cardio: Easy Run", or "Recovery: Active" inside "type"\./);
});

test("ai prompt enumerates current bike session keys and forbids legacy ride keys", () => {
  const prompt = buildAiPrompt({
    weeks: 2,
    goal: "Prepare for a bike event",
    approvedExerciseLabels: ["Goblet Squat - Base - Dumbbell"],
    durationOnlyExerciseLabels: [],
  });

  assert.match(prompt, /"type": "bike" \| "sessionTypeKey": "bike\.endurance" \| "sessionTypeLabel": "Cardio: Bike"/);
  assert.match(prompt, /Never use "ride" or "ride\.endurance"\. Use "bike" and "bike\.endurance"\./);
  assert.doesNotMatch(prompt, /"sessionTypeKey": "ride\.endurance"/);
});

test("ai prompt includes duration-only strength rules when catalog labels require time prescriptions", () => {
  const prompt = buildAiPrompt({
    weeks: 4,
    goal: "Build trunk endurance",
    approvedExerciseLabels: ["Plank — Bodyweight", "Bench Press — Base — Barbell"],
    durationOnlyExerciseLabels: ["Plank — Bodyweight"],
    nutritionEnabled: true,
  });

  assert.match(prompt, /Duration-only strength exercise rules:/);
  assert.match(prompt, /- Plank — Bodyweight/);
  assert.match(prompt, /each set must be a time value such as 0:45, 90s, or 5m/i);
  assert.match(prompt, /Do not use reps, weight, or RPE for those exercises\./);
});

test("ai prompt omits nutrition requirements when nutrition is disabled", () => {
  const prompt = buildAiPrompt({
    weeks: 4,
    goal: "Train without meal targets",
    approvedExerciseLabels: ["Bench Press — Base — Barbell"],
    durationOnlyExerciseLabels: [],
    nutritionEnabled: false,
  });

  assert.doesNotMatch(prompt, /"nutritionTargets":/);
  assert.doesNotMatch(prompt, /Include nutritionTargets for every day/);
});

test("ai prompt requires tags and compact Garmin-style repeat guidance", () => {
  const prompt = buildAiPrompt({
    weeks: 4,
    goal: "Rebuild running with strides",
    approvedExerciseLabels: ["Bench Press — Base — Barbell"],
    durationOnlyExerciseLabels: [],
  });

  assert.match(prompt, /Cardio interval lines must start only with Warmup:, Work:, Recovery:, or Cooldown:\./);
  assert.match(prompt, /Do not output cardio labels like Run:, Stride:, or Strides:\./);
  assert.match(prompt, /Prefer compact Garmin-style repeat lines for repeated run work instead of expanding every repeat\./);
  assert.match(prompt, /Work: 6 x 0\.25mi @ 7:45-8:00\/mi with 2:00 @ Easy recovery/);
  assert.match(prompt, /Every session must include a non-empty "tags" array\./);
  assert.match(prompt, /Always include "run" for run sessions, "strength" for strength\/lifting sessions/);
  assert.match(prompt, /Targets after @ must be exactly Z1-Z5/);
  assert.match(prompt, /Put coaching detail such as controlled treadmill or outdoor in notes/);
});

test("ai prompt keeps active recovery guidance-only", () => {
  const prompt = buildAiPrompt({
    weeks: 4,
    goal: "Add active recovery without losing run classification",
    approvedExerciseLabels: ["Bench Press — Base — Barbell"],
    durationOnlyExerciseLabels: [],
  });

  assert.match(prompt, /Easy jogs or easy runs used for active recovery must still use:/);
  assert.match(prompt, /tags including "run"/);
  assert.match(prompt, /Active recovery days must be written as guidance only:/);
  assert.match(prompt, /Do not use "active recovery" as a tag/);
  assert.match(prompt, /short free-text recovery steps, not fake exercise rows or approved lifting exercises/);
  assert.doesNotMatch(prompt, /workout_format": "recovery_exercise/);
});
