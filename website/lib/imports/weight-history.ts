import { addDaysToDateString, getDateStringInTimeZone, getZonedDayStartIso, getZonedInstantIso } from "../plans/planDates.ts";
import type { WeightHistoryRow } from "./nutrition-history.ts";

export const KG_PER_LB = 0.45359237;
/** What the app accepts for a weigh-in. */
export const MIN_WEIGHT_KG = 20;
export const MAX_WEIGHT_KG = 500;

export type WeightInsert = { user_id: string; weight_kg: number; logged_at: string; log_source: string };

export function toKg(value: number, unit: "kg" | "lb"): number {
  return Number((unit === "kg" ? value : value * KG_PER_LB).toFixed(3));
}

/** The days, as instants, that existing weigh-ins must be read for. */
export function weightWindow(rows: WeightHistoryRow[], timeZone: string): { from: string; to: string } | null {
  if (!rows.length) return null;
  const days = rows.map((row) => row.date).sort();
  return {
    from: getZonedDayStartIso(days[0]!, timeZone),
    to: getZonedDayStartIso(addDaysToDateString(days[days.length - 1]!, 1), timeZone),
  };
}

/**
 * One weigh-in per day, the file's last. A day that already has one in Saker
 * is left alone, so importing again adds nothing and never argues with a
 * weight the person typed or their scale sent.
 */
export function planWeightInserts(input: {
  rows: WeightHistoryRow[];
  existing: string[];
  userId: string;
  timeZone: string;
  source: string;
  today: string;
}): { inserts: WeightInsert[]; skipped: number } {
  const taken = new Set(input.existing.map((loggedAt) => getDateStringInTimeZone(new Date(loggedAt), input.timeZone)));
  const byDay = new Map<string, WeightHistoryRow>();
  for (const row of input.rows) byDay.set(row.date, row);
  const inserts: WeightInsert[] = [];
  for (const [date, row] of byDay) {
    const kg = toKg(row.value, row.unit);
    if (taken.has(date) || date > input.today || kg < MIN_WEIGHT_KG || kg > MAX_WEIGHT_KG) continue;
    inserts.push({
      user_id: input.userId,
      weight_kg: kg,
      logged_at: getZonedInstantIso(date, row.time ?? "08:00", input.timeZone),
      log_source: input.source,
    });
  }
  return { inserts, skipped: input.rows.length - inserts.length };
}
