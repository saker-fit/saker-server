import {
  Encoder,
  Profile,
  type ActivityMesg,
  type FileIdMesg,
  type RecordMesg,
  type SessionMesg,
} from "@garmin/fitsdk";
import { describe, expect, it } from "vitest";

import {
  FitActivityImportError,
  deriveFitPerformanceEfforts,
  parseFitActivityBuffer,
  selectBestPlannedWorkoutMatch,
  type ParsedFitActivity,
} from "@/lib/activities/fit-import";

function encodedVirtualRide() {
  const start = new Date("2026-07-18T14:00:00.000Z");
  const end = new Date("2026-07-18T15:00:00.000Z");
  const encoder = new Encoder();

  encoder.onMesg(Profile.MesgNum.FILE_ID, {
    type: "activity",
    manufacturer: "development",
    product: 1,
    productName: "Zwift",
    timeCreated: start,
  } as FileIdMesg);
  encoder.onMesg(Profile.MesgNum.SESSION, {
    messageIndex: 0,
    timestamp: end,
    event: "session",
    eventType: "stop",
    startTime: start,
    sport: "cycling",
    subSport: "virtualActivity",
    totalElapsedTime: 3600,
    totalTimerTime: 3540,
    totalDistance: 32_000,
    totalCalories: 600,
    avgHeartRate: 145,
    maxHeartRate: 177,
    avgPower: 210,
    maxPower: 620,
    totalAscent: 350,
  } as SessionMesg);
  encoder.onMesg(Profile.MesgNum.ACTIVITY, {
    timestamp: end,
    totalTimerTime: 3540,
    numSessions: 1,
    type: "manual",
    event: "activity",
    eventType: "stop",
  } as ActivityMesg);

  return Buffer.from(encoder.close());
}

function importedRun(overrides: Partial<ParsedFitActivity> = {}): ParsedFitActivity {
  return {
    activityType: "run",
    modality: "run",
    name: "Run",
    startTime: "2026-07-18T14:00:00.000Z",
    durationSeconds: 3600,
    distanceMeters: 10_000,
    caloriesKcal: 600,
    avgHrBpm: 145,
    maxHrBpm: 177,
    summary: {},
    ...overrides,
  };
}

describe("FIT activity import", () => {
  it("derives distance and short-duration efforts before record samples are discarded", () => {
    const start = Date.parse("2026-07-18T14:00:00.000Z");
    const records = Array.from({ length: 31 }, (_, index) => ({
      timestamp: new Date(start + index * 10_000),
      distance: index * 40,
      speed: 4,
      power: 250,
    })) as RecordMesg[];

    const efforts = deriveFitPerformanceEfforts(records);

    expect(efforts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "400m",
          durationSeconds: 100,
          value: 4,
          unit: "m/s",
        }),
        expect.objectContaining({
          key: "10s_speed",
          durationSeconds: 10,
          value: 4,
        }),
        expect.objectContaining({
          key: "30s_power",
          durationSeconds: 30,
          value: 250,
          unit: "W",
        }),
      ]),
    );
  });

  it("decodes a valid Zwift-style virtual ride", () => {
    const activity = parseFitActivityBuffer(
      encodedVirtualRide(),
      "morning-zwift.fit",
    );

    expect(activity).toMatchObject({
      activityType: "bike",
      modality: "bike",
      name: "Virtual ride",
      startTime: "2026-07-18T14:00:00.000Z",
      durationSeconds: 3540,
      distanceMeters: 32_000,
      caloriesKcal: 600,
      avgHrBpm: 145,
      maxHrBpm: 177,
    });
    expect(activity.summary).toMatchObject({
      import_source: "fit_upload",
      original_file_name: "morning-zwift.fit",
      sport: "cycling",
      sub_sport: "virtualActivity",
      product_name: "Zwift",
      avg_power_w: 210,
      max_power_w: 620,
      total_ascent_m: 350,
    });
  });

  it("rejects content that only has a .fit-looking filename", () => {
    expect(() =>
      parseFitActivityBuffer(Buffer.from("not a FIT file"), "fake.fit"),
    ).toThrowError(FitActivityImportError);
  });

  it("matches the only compatible same-day planned workout", () => {
    const match = selectBestPlannedWorkoutMatch(importedRun(), [
      {
        id: 41,
        name: "Upper body",
        workout_type: "strength",
      },
      {
        id: 42,
        name: "Easy run",
        workout_type: "running",
      },
    ]);

    expect(match?.id).toBe(42);
  });

  it("uses duration and distance to choose between same-modality plans", () => {
    const match = selectBestPlannedWorkoutMatch(importedRun(), [
      {
        id: 51,
        name: "Long run",
        workout_type: "running",
        duration_minutes: 120,
        target_distance_m: 20_000,
      },
      {
        id: 52,
        name: "Tempo run",
        workout_type: "running",
        duration_minutes: 60,
        target_distance_m: 10_000,
      },
    ]);

    expect(match?.id).toBe(52);
  });

  it("leaves equally plausible plans unlinked", () => {
    const match = selectBestPlannedWorkoutMatch(importedRun(), [
      {
        id: 61,
        name: "Morning run",
        workout_type: "running",
        duration_minutes: 60,
      },
      {
        id: 62,
        name: "Evening run",
        workout_type: "running",
        duration_minutes: 60,
      },
    ]);

    expect(match).toBeNull();
  });
});

it("finds best efforts in a very long recording quickly", () => {
  const records = Array.from({ length: 100_000 }, (_, i) => ({
    timestamp: new Date(1_700_000_000_000 + i * 1000),
    distance: i * 0.00001,
    power: 200,
  }));
  const started = performance.now();
  const efforts = deriveFitPerformanceEfforts(records);
  // The old way compared every sample with every later one and took minutes.
  expect(performance.now() - started).toBeLessThan(3000);
  expect(efforts.find((effort) => effort.key === "60s_power")?.value).toBe(200);
});
