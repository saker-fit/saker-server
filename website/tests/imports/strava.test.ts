import test from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";

import {
  mapStravaType,
  parseCsv,
  parseStravaActivitiesCsv,
  parseStravaDate,
  stravaDateRange,
} from "../../lib/imports/strava-activities.ts";
import { findZipEntry, listZipEntries, readZipEntry, ZipReadError } from "../../lib/imports/zip-entries.ts";

const HEADER =
  '"Activity ID","Activity Date","Activity Name","Activity Type","Activity Description","Elapsed Time","Distance","Max Heart Rate","Relative Effort","Commute","Activity Private Note","Activity Gear","Filename","Athlete Weight","Bike Weight","Elapsed Time","Moving Time","Distance","Max Speed","Average Speed","Elevation Gain","Elevation Loss","Max Heart Rate","Average Heart Rate","Calories"';

function row(fields: (string | number)[]): string {
  return fields.map((f) => `"${String(f).replace(/"/g, '""')}"`).join(",");
}

const RUN = row([
  "12345678901", "Dec 1, 2026, 6:02:11 AM", "Morning Run", "Run", "", "3720", "10.02", "181", "88", "false", "", "Pegasus 41",
  "activities/13500000001.fit.gz", "", "", "3720.0", "3600.0", "10021.4", "4.9", "2.78", "84.0", "80.0", "181.0", "152.3", "712",
]);
const LIFT = row([
  "12345678902", "Dec 2, 2026, 12:30:00 PM", "Lunch, heavy \"squats\"", "Weight Training", "line one\nline two", "2700", "0", "", "",
  "false", "", "", "", "", "", "2700.0", "", "0.0", "", "", "", "", "", "", "",
]);

test("CSV parser keeps quoted commas, doubled quotes and newlines", () => {
  const rows = parseCsv(`a,b\r\n"x, y","say ""hi""\nthere"\n`);
  assert.deepEqual(rows, [["a", "b"], ["x, y", 'say "hi"\nthere']]);
});

test("Strava dates are read as UTC with AM/PM", () => {
  assert.equal(parseStravaDate("Dec 1, 2026, 6:02:11 AM"), "2026-12-01T06:02:11.000Z");
  assert.equal(parseStravaDate("Dec 2, 2026, 12:30:00 PM"), "2026-12-02T12:30:00.000Z");
  assert.equal(parseStravaDate("Jan 5, 2026, 12:05:00 AM"), "2026-01-05T00:05:00.000Z");
  assert.equal(parseStravaDate("2026-03-04 19:36:00"), "2026-03-04T19:36:00.000Z");
  assert.equal(parseStravaDate("yesterday"), null);
});

test("activity types map to Saker types", () => {
  assert.equal(mapStravaType("Run"), "running");
  assert.equal(mapStravaType("Trail Run"), "running");
  assert.equal(mapStravaType("VirtualRide"), "cycling");
  assert.equal(mapStravaType("Weight Training"), "strength_training");
  assert.equal(mapStravaType("Yoga"), "yoga");
  assert.equal(mapStravaType("Rowing"), "rowing");
  assert.equal(mapStravaType("Stand Up Paddling"), "stand_up_paddling");
  assert.equal(mapStravaType(""), "other");
});

test("a Strava export reads metres, moving time and the precise heart rates", () => {
  const result = parseStravaActivitiesCsv([HEADER, RUN, LIFT].join("\n"));
  assert.deepEqual(result.warnings, []);
  assert.equal(result.activities.length, 2);
  const [run, lift] = result.activities;
  assert.deepEqual(run, {
    stravaId: "12345678901",
    name: "Morning Run",
    activityType: "running",
    startTime: "2026-12-01T06:02:11.000Z",
    durationSeconds: 3600,
    elapsedSeconds: 3720,
    distanceMeters: 10021.4,
    caloriesKcal: 712,
    avgHrBpm: 152,
    maxHrBpm: 181,
    elevationGainMeters: 84,
    gear: "Pegasus 41",
    fileName: "activities/13500000001.fit.gz",
  });
  assert.equal(lift.name, 'Lunch, heavy "squats"');
  assert.equal(lift.activityType, "strength_training");
  assert.equal(lift.durationSeconds, 2700);
  assert.equal(lift.distanceMeters, null);
  assert.equal(lift.avgHrBpm, null);
});

test("rows without an id, date or duration are skipped and duplicates dropped", () => {
  const noDate = row(["99", "someday", "x", "Run", "", "600"]);
  const noTime = row(["98", "Dec 3, 2026, 7:00:00 AM", "x", "Run", "", "0"]);
  const result = parseStravaActivitiesCsv([HEADER, RUN, RUN, noDate, noTime, row(["", "Dec 3, 2026, 7:00:00 AM"])].join("\n"));
  assert.equal(result.activities.length, 1);
  assert.deepEqual(
    result.skipped.map((s) => s.reason),
    ["unreadable date", "no duration", "no activity id"],
  );
});

test("a file that is not activities.csv is refused with a reason", () => {
  const result = parseStravaActivitiesCsv('"title","start_time"\n"Lift","4 Mar 2026"');
  assert.equal(result.activities.length, 0);
  assert.match(result.warnings[0], /Activity ID/);
});

test("an older export with one Distance column reads kilometres and warns", () => {
  const csv = [
    '"Activity ID","Activity Date","Activity Name","Activity Type","Elapsed Time","Distance"',
    row(["5", "Jun 1, 2019, 7:00:00 AM", "Old run", "Run", "1800", "5.25"]),
  ].join("\n");
  const result = parseStravaActivitiesCsv(csv);
  assert.equal(result.activities[0].distanceMeters, 5250);
  assert.match(result.warnings[0], /kilometres/);
});

test("date range covers the earliest and latest activity", () => {
  const result = parseStravaActivitiesCsv([HEADER, LIFT, RUN].join("\n"));
  assert.deepEqual(stravaDateRange(result.activities), { from: "2026-12-01", to: "2026-12-02" });
  assert.equal(stravaDateRange([]), null);
});

function buildZip(files: { name: string; data: Uint8Array; deflate: boolean }[]): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const body = file.deflate ? deflateRawSync(file.data) : Buffer.from(file.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(file.deflate ? 8 : 0, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(file.deflate ? 8 : 0, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(file.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}

test("the ZIP reader finds activities.csv in a folder and inflates it", async () => {
  const csv = new TextEncoder().encode([HEADER, RUN].join("\n"));
  const zip = new Blob([
    buildZip([
      { name: "export_123/profile.csv", data: new TextEncoder().encode("a,b"), deflate: false },
      { name: "export_123/activities.csv", data: csv, deflate: true },
    ]),
  ]);
  const entries = await listZipEntries(zip);
  assert.equal(entries.length, 2);
  const entry = findZipEntry(entries, "Activities.CSV");
  assert.ok(entry);
  const bytes = await readZipEntry(zip, entry, 10_000_000);
  const parsed = parseStravaActivitiesCsv(new TextDecoder().decode(bytes));
  assert.equal(parsed.activities[0].stravaId, "12345678901");
});

test("the ZIP reader refuses non-ZIP files and oversized entries", async () => {
  await assert.rejects(listZipEntries(new Blob(["just text"])), ZipReadError);
  const zip = new Blob([buildZip([{ name: "activities.csv", data: new Uint8Array(100), deflate: false }])]);
  const [entry] = await listZipEntries(zip);
  await assert.rejects(readZipEntry(zip, entry, 10), /larger than/);
});

import {
  overlapsExisting,
  STRAVA_BATCH_SIZE,
  stravaActivityRow,
  validateStravaBatch,
} from "../../lib/imports/strava-activities.ts";

test("batch validation accepts parsed drafts and refuses tampered ones", () => {
  const { activities } = parseStravaActivitiesCsv([HEADER, RUN, LIFT].join("\n"));
  const ok = validateStravaBatch(JSON.parse(JSON.stringify(activities)));
  assert.ok(Array.isArray(ok));
  assert.equal(ok.length, 2);

  assert.equal(typeof validateStravaBatch([]), "string");
  assert.equal(typeof validateStravaBatch(new Array(STRAVA_BATCH_SIZE + 1).fill(activities[0])), "string");
  assert.equal(typeof validateStravaBatch([{ ...activities[0], stravaId: "1; drop" }]), "string");
  assert.equal(typeof validateStravaBatch([{ ...activities[0], avgHrBpm: 900 }]), "string");
  assert.equal(typeof validateStravaBatch([{ ...activities[0], activityType: "Run!" }]), "string");
  assert.equal(typeof validateStravaBatch([{ ...activities[0], startTime: "1990-01-01T00:00:00Z" }]), "string");
});

test("an activity already synced from the phone within three minutes is an overlap", () => {
  const draft = { startTime: "2026-12-01T06:02:11.000Z" };
  const start = Date.parse(draft.startTime);
  assert.equal(overlapsExisting(draft, [start + 170_000]), true);
  assert.equal(overlapsExisting(draft, [start - 179_000]), true);
  assert.equal(overlapsExisting(draft, [start + 200_000]), false);
  assert.equal(overlapsExisting(draft, []), false);
});

test("rows are marked as Strava imports with a stable external id", () => {
  const { activities } = parseStravaActivitiesCsv([HEADER, RUN].join("\n"));
  const rowOut = stravaActivityRow("user-1", activities[0], "2026-12-12T00:00:00.000Z");
  assert.equal(rowOut.external_id, "strava:12345678901");
  assert.equal(rowOut.source, "strava_import");
  assert.equal(rowOut.distance_m, 10021.4);
  assert.equal(rowOut.summary.import.gear, "Pegasus 41");
  // Elevation sits where the activity pages read it, and in the import record.
  assert.equal(rowOut.summary.elevation_gain_m, 84);
  assert.equal(rowOut.summary.import.elevation_gain_m, activities[0].elevationGainMeters);
});

test("review fixes: calories are whole, out-of-range rows are skipped, text keeps whole characters", () => {
  const OLD = row([
    "12345678903", "Jun 1, 1998, 7:00:00 AM", "Old race", "Run", "", "3000", "10", "", "", "false", "", "", "", "", "",
    "3000.0", "3000.0", "10000.0", "", "", "", "", "", "", "",
  ]);
  const FRACTIONAL = row([
    "12345678904", "Dec 3, 2026, 7:00:00 AM", "x".repeat(199) + "\u{1F3C3}", "Run", "", "1800", "5", "", "", "false", "", "", "", "",
    "", "1800.0", "1800.0", "5000.0", "", "", "", "", "", "", "584.6",
  ]);
  const parsed = parseStravaActivitiesCsv([HEADER, OLD, FRACTIONAL].join("\n"));
  assert.equal(parsed.activities.length, 1);
  assert.deepEqual(parsed.skipped, [{ row: 2, reason: "date out of range" }]);
  const a = parsed.activities[0];
  assert.equal(a.caloriesKcal, 585);
  assert.equal(a.name, "x".repeat(199));
  assert.ok(a.name.length <= 200);
});

test("review fixes: a decimal comma is not read as a thousands separator", () => {
  const COMMA = row([
    "12345678905", "Dec 4, 2026, 7:00:00 AM", "Comma", "Run", "", "1800", "10,02", "", "", "false", "", "", "", "", "",
    "1800.0", "1800.0", "10,02", "", "", "", "", "", "", "1,234",
  ]);
  const a = parseStravaActivitiesCsv([HEADER, COMMA].join("\n")).activities[0];
  assert.equal(a.distanceMeters, null);
  assert.equal(a.caloriesKcal, 1234);
});
