/**
 * Reading exports whose exact columns vary by app version: columns are found
 * by name, ignoring letter case, extra spaces and a leading byte-order mark.
 */
export type CsvRecord = Record<string, string>;

export function columnKey(header: string): string {
  return header.replace(/^\uFEFF/, "").trim().toLowerCase().replace(/\s+/g, " ").replaceAll("μ", "µ");
}

/** The same record with normalized column names. */
export function normalizeRecord(record: CsvRecord): CsvRecord {
  return Object.fromEntries(Object.entries(record).map(([header, value]) => [columnKey(header), value]));
}

/** A plain number such as "1,234.5"; null for anything else, including an empty cell. */
export function parseNumber(value: string | undefined): number | null {
  const raw = value?.trim().replace(/(\d),(?=\d{3}\b)/g, "$1");
  if (!raw || !/^-?(\d+\.?\d*|\.\d+)$/.test(raw)) return null;
  return Number(raw);
}

/** YYYY-MM-DD from an ISO date or the US form 1/31/2026; null when it is not a real day. */
export function parseDay(value: string | undefined): string | null {
  const raw = value?.trim() ?? "";
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(raw);
  const us = iso ? null : /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
  const parts = iso ? [iso[1], iso[2], iso[3]] : us ? [us[3], us[1], us[2]] : null;
  if (!parts) return null;
  const [year, month, day] = parts.map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 1970 || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

/** 24-hour HH:MM from "08:15", "8:15 AM" or "20:15:30"; null when there is no time. */
export function parseClock(value: string | undefined): string | null {
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]\.?m\.?)?$/i.exec(value?.trim() ?? "");
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const half = match[3]?.[0]?.toLowerCase();
  if (half) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half === "p" ? 12 : 0);
  }
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}
