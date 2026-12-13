import test from "node:test";
import assert from "node:assert/strict";

import { deriveSessionDurationCapabilities } from "../../builder/sessionDurationCapabilities.ts";
import { useBuilderStore } from "../../builder/store.ts";

test("duration capabilities use recent median sport speeds and ignore excluded activities", () => {
  const capabilities = deriveSessionDurationCapabilities([
    { date: "2026-07-03", modality: "run", durationMinutes: 30, distanceMeters: 6000 },
    { date: "2026-07-02", modality: "run", durationMinutes: 30, distanceMeters: 5400 },
    { date: "2026-07-01", modality: "run", durationMinutes: 10, distanceMeters: 5000, performanceExcluded: true },
    { date: "2026-07-03", modality: "bike", durationMinutes: 60, distanceMeters: 36000 },
    { date: "2026-07-03", modality: "swim", durationMinutes: 30, distanceMeters: 1500 },
  ]);

  assert.equal(capabilities.runSpeedMetersPerSecond, 3.166666666666667);
  assert.equal(capabilities.runSampleCount, 2);
  assert.equal(capabilities.bikeSpeedMetersPerSecond, 10);
  assert.equal(capabilities.bikeSampleCount, 1);
  assert.equal(capabilities.swimSpeedMetersPerSecond, 0.8333333333333334);
  assert.equal(capabilities.swimSampleCount, 1);
});

test("loading athlete capabilities resynchronizes auto-duration sessions", () => {
  useBuilderStore.getState().reset();
  useBuilderStore.getState().addSession({
    date: "1",
    phase: "Base",
    type: "run",
    duration: 73,
    durationMode: "auto",
    exercise: "Intervals",
    protocol: "Work: 1km @ Z2",
    notes: "",
  });

  assert.equal(useBuilderStore.getState().sessions[0]?.duration, 0);

  useBuilderStore.getState().setDurationCapabilities({
    runSpeedMetersPerSecond: 1000 / 360,
    runSampleCount: 3,
    bikeSpeedMetersPerSecond: null,
    bikeSampleCount: 0,
    swimSpeedMetersPerSecond: null,
    swimSampleCount: 0,
  });

  assert.equal(useBuilderStore.getState().sessions[0]?.duration, 6);
  useBuilderStore.getState().reset();
});
