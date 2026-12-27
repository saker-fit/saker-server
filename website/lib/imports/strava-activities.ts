/**
 * Parses `activities.csv` from a Strava bulk export ("Download your data"
 * in Strava's account settings) into Saker health-activity drafts.
 *
 * Strava repeats some headers: the first "Elapsed Time", "Distance" and
 * "Max Heart Rate" columns are display values, and later columns of the same
 * name hold the precise ones (Distance in metres). Dates are UTC in the form
 * "Dec 1, 2026, 6:02:11 AM".
 */

export type StravaActivityDraft = {
  /** Strava's activity id, kept as text. */
  stravaId: string;
  name: string;
  activityType: string;
  /** ISO 8601 UTC instant. */
  startTime: string;
  durationSeconds: number;
  elapsedSeconds: number | null;
  distanceMeters: number | null;
  caloriesKcal: number | null;
  avgHrBpm: number | null;
  maxHrBpm: number | null;
  elevationGainMeters: number | null;
  gear: string | null;
  fileName: string | null;
};

export type StravaParseResult = {
  activities: StravaActivityDraft[];
  /** Rows that could not be read, with a short reason. */
  skipped: { row: number; reason: string }[];
  warnings: string[];
};

export const STRAVA_MAX_ACTIVITIES = 20_000;

/** RFC 4180 CSV: quoted fields, doubled quotes, CRLF, newlines in quotes. */
export function parseCsv(raw: string): string[][] {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((value) => value.trim() !== ""));
}

const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

/** Strava export date ("Dec 1, 2026, 6:02:11 AM", UTC) to an ISO instant. */
export function parseStravaDate(value: string): string | null {
  const text = value.trim();
  const match =
    /^([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4}),? (\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?$/.exec(text);
  if (match) {
    const month = MONTHS[match[1].toLowerCase()];
    if (month === undefined) return null;
    let hour = Number(match[4]);
    const meridiem = match[7]?.toUpperCase();
    if (meridiem === "PM" && hour < 12) hour += 12;
    if (meridiem === "AM" && hour === 12) hour = 0;
    const ms = Date.UTC(
      Number(match[3]),
      month,
      Number(match[2]),
      hour,
      Number(match[5]),
      Number(match[6] ?? 0),
    );
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  // ISO-style dates from other locales or tools.
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(text)) {
    const iso = text.replace(" ", "T");
    const ms = Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  return null;
}

/** The names the app and the database use for these activities. */
const TYPE_MAP: Record<string, string> = {
  run: "running",
  trailrun: "running",
  virtualrun: "running",
  ride: "cycling",
  virtualride: "cycling",
  gravelride: "cycling",
  mountainbikeride: "cycling",
  ebikeride: "cycling",
  emountainbikeride: "cycling",
  velomobile: "cycling",
  handcycle: "cycling",
  swim: "swimming",
  walk: "walking",
  hike: "hiking",
  weighttraining: "strength_training",
  crossfit: "strength_training",
};

/** Strava activity type ("Trail Run", "WeightTraining") to Saker's type. */
export function mapStravaType(value: string): string {
  const key = value.toLowerCase().replace(/[^a-z]/g, "");
  if (!key) return "other";
  return TYPE_MAP[key] ?? value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

function number(value: string | undefined): number | null {
  if (value == null) return null;
  let text = value.trim();
  if (!text) return null;
  // Commas are only read as thousands separators ("1,234.5"). Anything else
  // with a comma ("10,02" from a decimal-comma locale) is ambiguous: no value.
  if (text.includes(",")) {
    if (!/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)) return null;
    text = text.replace(/,/g, "");
  }
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

/** Cuts text to at most [max] UTF-16 units without splitting a character. */
export function clip(value: string, max: number): string {
  if (value.length <= max) return value;
  let out = "";
  for (const ch of value) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

/** The value when it is at most [max], else null. */
function atMost(value: number | null, max: number): number | null {
  return value != null && value <= max ? value : null;
}

// Bounds shared with validateStravaBatch, so the parser never hands the
// server an activity it would refuse (one refused activity fails its batch).
const MIN_START_MS = Date.UTC(2000, 0, 1);
const MAX_DURATION_SECONDS = 7 * 24 * 3600;
const MAX_ELAPSED_SECONDS = 30 * 24 * 3600;
const MAX_DISTANCE_METERS = 5_000_000;
const MAX_CALORIES = 100_000;
const MAX_ELEVATION_METERS = 100_000;

function positive(value: number | null): number | null {
  return value != null && value > 0 ? value : null;
}

function roundOrNull(value: number | null): number | null {
  if (value == null) return null;
  const rounded = Math.round(value);
  return rounded > 0 ? rounded : null;
}

function heartRate(value: number | null): number | null {
  return value != null && value >= 25 && value <= 250 ? Math.round(value) : null;
}

export function parseStravaActivitiesCsv(raw: string): StravaParseResult {
  const rows = parseCsv(raw);
  const result: StravaParseResult = { activities: [], skipped: [], warnings: [] };
  if (rows.length === 0) {
    result.warnings.push("The file is empty.");
    return result;
  }

  const header = rows[0].map((h) => h.trim().toLowerCase());
  const columns = new Map<string, number[]>();
  header.forEach((name, index) => {
    const list = columns.get(name) ?? [];
    list.push(index);
    columns.set(name, list);
  });
  const first = (name: string) => columns.get(name)?.[0];
  const last = (name: string) => {
    const list = columns.get(name);
    return list ? list[list.length - 1] : undefined;
  };

  const idCol = first("activity id");
  const dateCol = first("activity date");
  if (idCol === undefined || dateCol === undefined) {
    result.warnings.push(
      "This does not look like Strava's activities.csv. It needs the Activity ID and Activity Date columns.",
    );
    return result;
  }
  const distanceCols = columns.get("distance") ?? [];
  const metresCol = distanceCols.length > 1 ? distanceCols[distanceCols.length - 1] : undefined;
  const displayDistanceCol = distanceCols.length === 1 ? distanceCols[0] : undefined;
  if (displayDistanceCol !== undefined) {
    result.warnings.push(
      "This export has one Distance column, so distances are read as kilometres. Check a few after importing.",
    );
  }
  const elapsedCol = last("elapsed time");
  const movingCol = first("moving time");
  const avgHrCol = first("average heart rate");
  const maxHrCol = last("max heart rate");

  const seen = new Set<string>();
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const cell = (col: number | undefined) => (col === undefined ? undefined : row[col]);
    const stravaId = (cell(idCol) ?? "").trim();
    if (!/^\d{1,20}$/.test(stravaId)) {
      result.skipped.push({ row: r + 1, reason: "no activity id" });
      continue;
    }
    if (seen.has(stravaId)) continue;
    const startTime = parseStravaDate(cell(dateCol) ?? "");
    if (!startTime) {
      result.skipped.push({ row: r + 1, reason: "unreadable date" });
      continue;
    }
    const startMs = Date.parse(startTime);
    if (startMs < MIN_START_MS || startMs > Date.now() + 24 * 3600 * 1000) {
      result.skipped.push({ row: r + 1, reason: "date out of range" });
      continue;
    }
    const elapsed = positive(number(cell(elapsedCol)));
    const moving = positive(number(cell(movingCol)));
    const duration = Math.round(moving ?? elapsed ?? 0);
    if (duration <= 0) {
      result.skipped.push({ row: r + 1, reason: "no duration" });
      continue;
    }
    if (duration > MAX_DURATION_SECONDS) {
      result.skipped.push({ row: r + 1, reason: "longer than a week" });
      continue;
    }
    if (result.activities.length >= STRAVA_MAX_ACTIVITIES) {
      result.warnings.push(
        `Only the first ${STRAVA_MAX_ACTIVITIES.toLocaleString("en-US")} activities are read in one go.`,
      );
      break;
    }
    seen.add(stravaId);

    const metres =
      metresCol !== undefined
        ? positive(number(cell(metresCol)))
        : displayDistanceCol !== undefined
          ? positive((number(cell(displayDistanceCol)) ?? 0) * 1000)
          : null;
    const type = mapStravaType(cell(first("activity type")) ?? "");
    result.activities.push({
      stravaId,
      name: clip((cell(first("activity name")) ?? "").trim() || "Strava activity", 200),
      activityType: type || "other",
      startTime,
      durationSeconds: duration,
      elapsedSeconds: atMost(elapsed == null ? null : Math.round(elapsed), MAX_ELAPSED_SECONDS),
      distanceMeters: atMost(metres == null ? null : Math.round(metres * 10) / 10, MAX_DISTANCE_METERS),
      // health_activities.calories is a whole number.
      caloriesKcal: atMost(roundOrNull(positive(number(cell(first("calories"))))), MAX_CALORIES),
      avgHrBpm: heartRate(number(cell(avgHrCol))),
      maxHrBpm: heartRate(number(cell(maxHrCol))),
      elevationGainMeters: atMost(positive(number(cell(first("elevation gain")))), MAX_ELEVATION_METERS),
      gear: clip((cell(first("activity gear")) ?? "").trim(), 120) || null,
      fileName: clip((cell(first("filename")) ?? "").trim(), 200) || null,
    });
  }
  return result;
}

/** Earliest and latest start dates (YYYY-MM-DD, UTC) for a summary line. */
export function stravaDateRange(activities: StravaActivityDraft[]): { from: string; to: string } | null {
  if (activities.length === 0) return null;
  let min = activities[0].startTime;
  let max = min;
  for (const a of activities) {
    if (a.startTime < min) min = a.startTime;
    if (a.startTime > max) max = a.startTime;
  }
  return { from: min.slice(0, 10), to: max.slice(0, 10) };
}

export const STRAVA_BATCH_SIZE = 250;

function isFiniteOrNull(value: unknown, max: number): value is number | null {
  return value === null || (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max);
}

function isTextOrNull(value: unknown, max: number): value is string | null {
  return value === null || (typeof value === "string" && value.length <= max);
}

/**
 * Checks a batch sent from the browser before it is written. Returns the
 * drafts, or a reason the whole batch was refused.
 */
export function validateStravaBatch(input: unknown): StravaActivityDraft[] | string {
  if (!Array.isArray(input) || input.length === 0) return "Nothing to import.";
  if (input.length > STRAVA_BATCH_SIZE) return "Too many activities in one batch.";
  const drafts: StravaActivityDraft[] = [];
  for (const item of input) {
    if (typeof item !== "object" || item === null) return "An activity could not be read.";
    const a = item as Record<string, unknown>;
    const ok =
      typeof a.stravaId === "string" && /^\d{1,20}$/.test(a.stravaId) &&
      typeof a.name === "string" && a.name.length <= 200 &&
      typeof a.activityType === "string" && /^[a-z0-9_]{1,40}$/.test(a.activityType) &&
      typeof a.startTime === "string" && Number.isFinite(Date.parse(a.startTime)) &&
      typeof a.durationSeconds === "number" && Number.isInteger(a.durationSeconds) &&
      a.durationSeconds > 0 && a.durationSeconds <= 7 * 24 * 3600 &&
      isFiniteOrNull(a.elapsedSeconds, 30 * 24 * 3600) &&
      isFiniteOrNull(a.distanceMeters, 5_000_000) &&
      isFiniteOrNull(a.caloriesKcal, 100_000) &&
      (a.caloriesKcal === null || Number.isInteger(a.caloriesKcal)) &&
      isFiniteOrNull(a.avgHrBpm, 250) &&
      isFiniteOrNull(a.maxHrBpm, 250) &&
      isFiniteOrNull(a.elevationGainMeters, 100_000) &&
      isTextOrNull(a.gear, 120) &&
      isTextOrNull(a.fileName, 200);
    if (!ok) return "An activity in this batch has values Saker cannot accept.";
    const start = Date.parse(a.startTime as string);
    if (start < Date.UTC(2000, 0, 1) || start > Date.now() + 24 * 3600 * 1000) {
      return "An activity in this batch has a date outside the range Saker accepts.";
    }
    drafts.push({
      stravaId: a.stravaId as string,
      name: a.name as string,
      activityType: a.activityType as string,
      startTime: new Date(start).toISOString(),
      durationSeconds: a.durationSeconds as number,
      elapsedSeconds: a.elapsedSeconds as number | null,
      distanceMeters: a.distanceMeters as number | null,
      caloriesKcal: a.caloriesKcal as number | null,
      avgHrBpm: a.avgHrBpm as number | null,
      maxHrBpm: a.maxHrBpm as number | null,
      elevationGainMeters: a.elevationGainMeters as number | null,
      gear: a.gear as string | null,
      fileName: a.fileName as string | null,
    });
  }
  return drafts;
}

/** Seconds two start times may differ by and still be the same activity. */
export const STRAVA_OVERLAP_SECONDS = 180;

/**
 * True when an activity already in Saker from another source (a phone sync,
 * a FIT upload) started within three minutes of [draft]: the same session
 * recorded twice, which the import leaves out.
 */
export function overlapsExisting(
  draft: Pick<StravaActivityDraft, "startTime">,
  existingStarts: readonly number[],
): boolean {
  const start = Date.parse(draft.startTime);
  return existingStarts.some((other) => Math.abs(other - start) <= STRAVA_OVERLAP_SECONDS * 1000);
}

/** The health_activities row for a draft. */
export function stravaActivityRow(userId: string, draft: StravaActivityDraft, importedAt: string) {
  return {
    user_id: userId,
    external_id: `strava:${draft.stravaId}`,
    activity_type: draft.activityType,
    name: draft.name,
    start_time: draft.startTime,
    duration_seconds: draft.durationSeconds,
    distance_m: draft.distanceMeters,
    calories: draft.caloriesKcal,
    avg_hr: draft.avgHrBpm,
    max_hr: draft.maxHrBpm,
    source: "strava_import",
    logged_at: importedAt,
    summary: {
      // The activity pages read elevation from the top level of summary.
      ...(draft.elevationGainMeters != null ? { elevation_gain_m: draft.elevationGainMeters } : {}),
      import: {
        source: "strava",
        strava_activity_id: draft.stravaId,
        elapsed_seconds: draft.elapsedSeconds,
        elevation_gain_m: draft.elevationGainMeters,
        gear: draft.gear,
        original_file: draft.fileName,
        imported_at: importedAt,
      },
    },
  };
}
