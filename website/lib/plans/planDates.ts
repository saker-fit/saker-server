import { Temporal } from '@js-temporal/polyfill';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

interface ParsedDateParts {
  year: number;
  month: number;
  day: number;
}

const dateFormatterCache = new Map<string, Intl.DateTimeFormat>();

function padDatePart(value: number) {
  return String(value).padStart(2, "0");
}

function buildDateString(parts: ParsedDateParts) {
  return `${String(parts.year).padStart(4, "0")}-${padDatePart(parts.month)}-${padDatePart(parts.day)}`;
}

function getDateFormatter(timeZone: string) {
  let formatter = dateFormatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    dateFormatterCache.set(timeZone, formatter);
  }
  return formatter;
}

function parseDateParts(dateString: string): ParsedDateParts {
  if (!DATE_RE.test(dateString)) {
    throw new Error(`Invalid date string: ${dateString}`);
  }

  const [year, month, day] = dateString.split("-").map((part) => Number.parseInt(part, 10));
  const candidate = new Date(Date.UTC(year, month - 1, day));
  const normalized = buildDateString({
    year: candidate.getUTCFullYear(),
    month: candidate.getUTCMonth() + 1,
    day: candidate.getUTCDate(),
  });

  if (normalized !== dateString) {
    throw new Error(`Invalid calendar date: ${dateString}`);
  }

  return { year, month, day };
}

export function isValidPlanDateString(value: unknown): value is string {
  if (typeof value !== "string") return false;

  try {
    parseDateParts(value);
    return true;
  } catch {
    return false;
  }
}

export function normalizeTimeZone(value: unknown) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  if (!normalized) return null;

  try {
    new Intl.DateTimeFormat("en-US", { timeZone: normalized }).format(new Date(0));
    return normalized;
  } catch {
    return null;
  }
}

export function getBrowserTimeZone() {
  return normalizeTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
}

export function resolveEffectivePlanTimeZone(params: {
  planTimeZone?: unknown;
  accountTimeZone?: unknown;
  browserTimeZone?: unknown;
}) {
  return (
    normalizeTimeZone(params.planTimeZone) ??
    normalizeTimeZone(params.accountTimeZone) ??
    normalizeTimeZone(params.browserTimeZone) ??
    getBrowserTimeZone()
  );
}

export function getLocalDateString(date: Date) {
  return `${date.getFullYear()}-${padDatePart(date.getMonth() + 1)}-${padDatePart(date.getDate())}`;
}

export function getDateStringInTimeZone(date: Date, timeZone: string) {
  const formatter = getDateFormatter(timeZone);
  const parts = formatter.formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value ?? "";
  const month = parts.find((part) => part.type === "month")?.value ?? "";
  const day = parts.find((part) => part.type === "day")?.value ?? "";

  if (!year || !month || !day) {
    throw new Error(`Unable to format date in timezone ${timeZone}`);
  }

  return `${year}-${month}-${day}`;
}

export function getCurrentDateString(params: {
  now?: Date;
  timeZone?: string | null;
  browserTimeZone?: string | null;
} = {}) {
  const now = params.now ?? new Date();
  const effectiveTimeZone = resolveEffectivePlanTimeZone({
    planTimeZone: params.timeZone,
    browserTimeZone: params.browserTimeZone,
  });

  return effectiveTimeZone ? getDateStringInTimeZone(now, effectiveTimeZone) : getLocalDateString(now);
}

export function diffDateStringsInDays(startDate: string, endDate: string) {
  const start = parseDateParts(startDate);
  const end = parseDateParts(endDate);
  const startUtc = Date.UTC(start.year, start.month - 1, start.day);
  const endUtc = Date.UTC(end.year, end.month - 1, end.day);
  return Math.round((endUtc - startUtc) / (24 * 60 * 60 * 1000));
}

export function addDaysToDateString(dateString: string, days: number) {
  const parsed = parseDateParts(dateString);
  const shifted = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day + days));
  return buildDateString({
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  });
}

export function getPlanWeekday(dateString: string) {
  const parsed = parseDateParts(dateString);
  const day = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day)).getUTCDay() - 1;
  return day < 0 ? 6 : day;
}

/** Civil midnight converted to an instant, including DST/offset transitions. */
export function getZonedDayStartIso(dateString:string,timeZone:string):string {
  const parts=parseDateParts(dateString);
  return new Date(Temporal.ZonedDateTime.from({timeZone,year:parts.year,month:parts.month,day:parts.day,hour:0}).epochMilliseconds).toISOString();
}

/** The instant of a wall-clock time (HH:MM) on a civil day; a time a clock change skips moves forward. */
export function getZonedInstantIso(dateString: string, time: string, timeZone: string): string {
  const { year, month, day } = parseDateParts(dateString);
  const [hour, minute] = time.split(":").map(Number);
  return new Date(Temporal.ZonedDateTime.from({ timeZone, year, month, day, hour, minute }).epochMilliseconds).toISOString();
}

export function isSameCalendarDateInTimeZone(left: Date, right: Date, timeZone: string) {
  return getDateStringInTimeZone(left, timeZone) === getDateStringInTimeZone(right, timeZone);
}

export function getCurrentPlanDayIndex(params: {
  startDate?: string | null;
  weekCount: number;
  now?: Date;
  timeZone?: string | null;
  browserTimeZone?: string | null;
}) {
  const { startDate, weekCount } = params;
  if (!startDate || !isValidPlanDateString(startDate)) return null;

  const today = getCurrentDateString({
    now: params.now,
    timeZone: params.timeZone,
    browserTimeZone: params.browserTimeZone,
  });
  const dayIndex = diffDateStringsInDays(startDate, today) + 1;
  const totalDays = weekCount * 7;

  if (dayIndex < 1 || dayIndex > totalDays) {
    return null;
  }

  return dayIndex;
}

/*
PR summary / root-cause note:
- BuilderHeader.handleLoadPlan hydrated a saved plan into builder state, then BuilderCanvas chose
  "today" with new Date().toISOString().slice(0, 10). That uses UTC date rollover, so users west
  of UTC could see tomorrow highlighted before their plan/account timezone reached the next day.
- sendToDevice.resolveDate also converted local midnight through toISOString(), which can save
  scheduled_date one day early for east-of-UTC users. Reloading that shifted date then produced the
  wrong relative day index in loadPlanFromSupabase.
*/
