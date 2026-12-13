const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

interface LocalDateTimeParts {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
}

const offsetFormatterCache = new Map<string, Intl.DateTimeFormat>();
const localPartsFormatterCache = new Map<string, Intl.DateTimeFormat>();
const localDisplayFormatterCache = new Map<string, Intl.DateTimeFormat>();
const utcDisplayFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

function normalizeNullableText(value: unknown) {
  if (value == null) return null;
  const normalized = String(value).trim();
  return normalized === "" ? null : normalized;
}

function parseOffsetMinutes(label: string) {
  if (label === "GMT" || label === "UTC") return 0;

  const match = label.match(/^(?:GMT|UTC)([+-])(\d{1,2})(?::?(\d{2}))?$/);
  if (!match) return null;

  const sign = match[1] === "-" ? -1 : 1;
  const hours = Number.parseInt(match[2], 10);
  const minutes = Number.parseInt(match[3] ?? "0", 10);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;

  return sign * (hours * 60 + minutes);
}

function getOffsetFormatter(timeZone: string) {
  let formatter = offsetFormatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZoneName: "shortOffset",
    });
    offsetFormatterCache.set(timeZone, formatter);
  }
  return formatter;
}

function getLocalPartsFormatter(timeZone: string) {
  let formatter = localPartsFormatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    localPartsFormatterCache.set(timeZone, formatter);
  }
  return formatter;
}

function getLocalDisplayFormatter(timeZone: string) {
  let formatter = localDisplayFormatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    });
    localDisplayFormatterCache.set(timeZone, formatter);
  }
  return formatter;
}

function extractLocalParts(date: Date, timeZone: string): LocalDateTimeParts {
  const parts = getLocalPartsFormatter(timeZone).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";

  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
  };
}

function extractOffsetMinutes(instantMs: number, timeZone: string) {
  const parts = getOffsetFormatter(timeZone).formatToParts(new Date(instantMs));
  const label = parts.find((part) => part.type === "timeZoneName")?.value ?? "";
  const offsetMinutes = parseOffsetMinutes(label);

  if (offsetMinutes == null) {
    throw new Error(`Could not resolve timezone offset for ${timeZone}.`);
  }

  return offsetMinutes;
}

function collectNearbyOffsets(
  timeZone: string,
  year: number,
  month: number,
  day: number,
  naiveUtcMs: number,
) {
  const probes = [
    naiveUtcMs - DAY_MS * 2,
    naiveUtcMs - DAY_MS,
    Date.UTC(year, month - 1, day, 0, 0),
    Date.UTC(year, month - 1, day, 6, 0),
    Date.UTC(year, month - 1, day, 12, 0),
    Date.UTC(year, month - 1, day, 18, 0),
    Date.UTC(year, month - 1, day, 23, 59),
    naiveUtcMs,
    naiveUtcMs + DAY_MS,
    naiveUtcMs + DAY_MS * 2,
  ];

  const offsets = new Set<number>();
  for (const probe of probes) {
    offsets.add(extractOffsetMinutes(probe, timeZone));
  }

  return [...offsets];
}

function sameLocalParts(a: LocalDateTimeParts, b: LocalDateTimeParts) {
  return (
    a.year === b.year &&
    a.month === b.month &&
    a.day === b.day &&
    a.hour === b.hour &&
    a.minute === b.minute
  );
}

export function isValidTimeZone(value: unknown) {
  const timeZone = normalizeNullableText(value);
  if (!timeZone) return false;

  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

export function validateLatitude(value: number | null) {
  if (value == null) return null;
  if (value < -90 || value > 90) {
    throw new Error("Latitude must be between -90 and 90.");
  }
  return value;
}

export function validateLongitude(value: number | null) {
  if (value == null) return null;
  if (value < -180 || value > 180) {
    throw new Error("Longitude must be between -180 and 180.");
  }
  return value;
}

export function deriveStartAtUtc(params: {
  date?: string | null;
  localStartTime?: string | null;
  timezoneName?: string | null;
}) {
  const date = normalizeNullableText(params.date);
  const localStartTime = normalizeNullableText(params.localStartTime);
  const timezoneName = normalizeNullableText(params.timezoneName);

  if (!localStartTime) return null;

  if (!date || !DATE_RE.test(date)) {
    throw new Error("Date is required when a local start time is provided.");
  }

  if (!timezoneName) {
    throw new Error("Timezone is required when a local start time is provided.");
  }

  if (!isValidTimeZone(timezoneName)) {
    throw new Error(`Timezone must be a valid IANA zone: ${timezoneName}`);
  }

  const timeMatch = localStartTime.match(TIME_RE);
  if (!timeMatch) {
    throw new Error("Local start time must use HH:MM (24-hour) format.");
  }

  const [year, month, day] = date.split("-").map((part) => Number.parseInt(part, 10));
  const hours = Number.parseInt(timeMatch[1], 10);
  const minutes = Number.parseInt(timeMatch[2], 10);
  const targetParts: LocalDateTimeParts = {
    year: String(year).padStart(4, "0"),
    month: String(month).padStart(2, "0"),
    day: String(day).padStart(2, "0"),
    hour: String(hours).padStart(2, "0"),
    minute: String(minutes).padStart(2, "0"),
  };

  const naiveUtcMs = Date.UTC(year, month - 1, day, hours, minutes);
  const offsets = collectNearbyOffsets(timezoneName, year, month, day, naiveUtcMs);
  const matches: number[] = [];

  for (const offsetMinutes of offsets) {
    const candidateMs = naiveUtcMs - offsetMinutes * 60 * 1000;
    const candidateParts = extractLocalParts(new Date(candidateMs), timezoneName);
    if (sameLocalParts(candidateParts, targetParts) && !matches.includes(candidateMs)) {
      matches.push(candidateMs);
    }
  }

  if (matches.length === 1) {
    return new Date(matches[0]).toISOString();
  }

  if (matches.length > 1) {
    throw new Error(
      `Local start time ${date} ${localStartTime} is ambiguous in ${timezoneName}. Choose a different time.`,
    );
  }

  throw new Error(
    `Local start time ${date} ${localStartTime} does not exist in ${timezoneName}. Choose a different time.`,
  );
}

export function getEventStartFormValues(params: {
  date?: string | null;
  startAtUtc?: string | null;
  timezoneName?: string | null;
}) {
  const storedDate = normalizeNullableText(params.date);
  const startAtUtc = normalizeNullableText(params.startAtUtc);
  const timezoneName = normalizeNullableText(params.timezoneName);

  if (!startAtUtc || !timezoneName || !isValidTimeZone(timezoneName)) {
    return {
      localDate: storedDate,
      localStartTime: "",
    };
  }

  const date = new Date(startAtUtc);
  if (Number.isNaN(date.getTime())) {
    return {
      localDate: storedDate,
      localStartTime: "",
    };
  }

  const localParts = extractLocalParts(date, timezoneName);

  return {
    localDate: storedDate ?? `${localParts.year}-${localParts.month}-${localParts.day}`,
    localStartTime: `${localParts.hour}:${localParts.minute}`,
  };
}

export function formatEventStartSummary(params: {
  date?: string | null;
  startAtUtc?: string | null;
  timezoneName?: string | null;
}) {
  const eventDate = normalizeNullableText(params.date);
  const startAtUtc = normalizeNullableText(params.startAtUtc);
  const timezoneName = normalizeNullableText(params.timezoneName);

  const summary = {
    dateText: eventDate,
    localStartText: null as string | null,
    utcStartText: null as string | null,
  };

  if (!startAtUtc) {
    return summary;
  }

  const date = new Date(startAtUtc);
  if (Number.isNaN(date.getTime())) {
    return summary;
  }

  summary.utcStartText = utcDisplayFormatter.format(date);

  if (timezoneName && isValidTimeZone(timezoneName)) {
    summary.localStartText = getLocalDisplayFormatter(timezoneName).format(date);
  }

  return summary;
}
