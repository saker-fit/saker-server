import {
  CrcCalculator,
  Encoder,
  Profile,
  type ActivityMesg,
  type FileIdMesg,
  type HrMesg,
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
import { scanFitFile } from "@/lib/activities/fit-scan";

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

/**
 * A swim or watch-free run: the records have no heart rate, and the chest
 * strap adds its beats afterwards in separate messages of eight.
 */
function encodedChestStrapRun() {
  const start = Date.parse("2026-07-18T14:00:00.000Z");
  const seconds = 1600;
  const encoder = new Encoder();
  encoder.onMesg(Profile.MesgNum.FILE_ID, {
    type: "activity",
    manufacturer: "garmin",
    timeCreated: new Date(start),
  } as FileIdMesg);
  for (let second = 0; second <= seconds; second += 1) {
    encoder.onMesg(Profile.MesgNum.RECORD, {
      timestamp: new Date(start + second * 1000),
      distance: second * 3,
    } as RecordMesg);
  }
  // The first message ties the strap's own clock to real time.
  encoder.onMesg(Profile.MesgNum.HR, {
    timestamp: new Date(start),
    fractionalTimestamp: 0,
    eventTimestamp: [10],
    filteredBpm: [120],
  } as HrMesg);
  for (let second = 1; second < seconds; second += 8) {
    const beats = [0, 1, 2, 3, 4, 5, 6, 7];
    const ticks = beats.map((beat) => ((10 + second + beat) * 1024) & 0xfff);
    encoder.onMesg(Profile.MesgNum.HR, {
      // Two 12-bit times in every three bytes.
      eventTimestamp12: [0, 2, 4, 6].flatMap((beat) => [
        ticks[beat] & 0xff,
        (ticks[beat] >> 8) | ((ticks[beat + 1] & 0xf) << 4),
        ticks[beat + 1] >> 4,
      ]),
      filteredBpm: beats.map((beat) => (second + beat <= seconds / 2 ? 120 : 160)),
    } as HrMesg);
  }
  encoder.onMesg(Profile.MesgNum.SESSION, {
    timestamp: new Date(start + seconds * 1000),
    startTime: new Date(start),
    sport: "running",
    totalElapsedTime: seconds,
    totalTimerTime: seconds,
    totalDistance: seconds * 3,
  } as SessionMesg);
  return Buffer.from(encoder.close());
}

/** A FIT file built byte by byte, for shapes the encoder never makes. */
function rawFit(...parts: Array<number[] | Buffer>) {
  const session = [
    ...define(1, Profile.MesgNum.SESSION, [[2, 4, 0x86], [5, 1, 0], [7, 4, 0x86]]),
    ...[1, 0, 0, 0, 0x40, 1, 0, 0x10, 0, 0],
  ];
  const body = Buffer.concat([session, ...parts].map((part) => Buffer.from(part)));
  const header = Buffer.alloc(14);
  header[0] = 14;
  header[1] = 0x20;
  header.writeUInt16LE(2199, 2);
  header.writeUInt32LE(body.length, 4);
  header.write(".FIT", 8);
  const file = Buffer.concat([header, body, Buffer.alloc(2)]);
  file.writeUInt16LE(CrcCalculator.calculateCRC(file, 0, file.length - 2), file.length - 2);
  return file;
}

function define(local: number, message: number, fields: number[][], developerFields?: number[][]) {
  return [
    0x40 | (developerFields ? 0x20 : 0) | local,
    0, 0, message & 0xff, message >> 8,
    fields.length, ...fields.flat(),
    ...(developerFields ? [developerFields.length, ...developerFields.flat()] : []),
  ];
}

describe("FIT file limits", () => {
  it("reads heart rate from separate chest strap messages", () => {
    const activity = parseFitActivityBuffer(encodedChestStrapRun(), "strap.fit");
    expect(activity.summary).toMatchObject({ record_count: 1601, decoder_warning_count: 0 });
    expect(activity.avgHrBpm).toBe(140);
    expect(activity.maxHrBpm).toBe(160);
  });

  it("counts strap beats without limiting an honest file", () => {
    expect(scanFitFile(encodedChestStrapRun())).toEqual({ withinLimits: true, heartRateSamples: 1601 });
  });

  it("reads a file with too many strap beats without spreading them out", () => {
    const beats = Buffer.alloc(150_000 * 2, Buffer.from([2, 120]));
    const file = rawFit(define(2, Profile.MesgNum.HR, [[6, 1, 2]]), beats);
    expect(scanFitFile(file)).toEqual({ withinLimits: true, heartRateSamples: 150_000 });
    expect(parseFitActivityBuffer(file, "beats.fit")).toMatchObject({ modality: "run", avgHrBpm: null });
  });

  const noBytes = Array.from({ length: 255 }, (_, index) => [index, 0, 2]);
  it.each([
    ["very many tiny messages", () => rawFit(define(2, Profile.MesgNum.HR, []), Buffer.alloc(4_000_000, 2))],
    ["very many messages of an unknown kind", () => rawFit(define(2, 0xff00, []), Buffer.alloc(4_000_000, 2))],
    ["very many fields without content", () => rawFit(define(2, Profile.MesgNum.RECORD, noBytes), Buffer.alloc(90_000, 2))],
    [
      "very many developer fields to look up",
      () =>
        rawFit(
          define(2, Profile.MesgNum.DEVELOPER_DATA_ID, [[3, 1, 2]]),
          [2, 0],
          define(3, Profile.MesgNum.FIELD_DESCRIPTION, [[0, 1, 2], [1, 1, 2], [2, 1, 2]]),
          Buffer.alloc(20_000 * 4, Buffer.from([3, 0, 1, 2])),
          define(4, Profile.MesgNum.RECORD, [], noBytes.map(() => [9, 0, 0])),
          Buffer.alloc(2_000, 4),
        ),
    ],
  ])("refuses %s before decoding", (_name, build) => {
    const file = build();
    const started = performance.now();
    expect(() => parseFitActivityBuffer(file, "big.fit")).toThrowError("more samples than Saker can read");
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
