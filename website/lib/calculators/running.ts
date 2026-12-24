// Running pace and race-time prediction. Distances are metres, times seconds.
// The prediction uses Riegel's formula with the exponent the Saker app uses
// (sakerpro-android lib/helpers/running_performance_prediction.dart).

export const METERS_PER_MILE = 1609.344;
export const RIEGEL_EXPONENT = 1.06;
export const MAX_SECONDS = 100 * 3600;

export type DistanceUnit = "mi" | "km";

export function metersPer(unit: DistanceUnit): number {
  return unit === "mi" ? METERS_PER_MILE : 1000;
}

export const RACE_DISTANCES = [
  { id: "mile", label: "1 mile", meters: METERS_PER_MILE },
  { id: "5k", label: "5K", meters: 5000 },
  { id: "10k", label: "10K", meters: 10000 },
  { id: "half", label: "Half marathon", meters: 21097.5 },
  { id: "marathon", label: "Marathon", meters: 42195 },
] as const;

export type RaceDistanceId = (typeof RACE_DISTANCES)[number]["id"];

export function raceDistance(id: string | null | undefined) {
  return RACE_DISTANCES.find((distance) => distance.id === id) ?? null;
}

/**
 * Reads "25:30" as 25 min 30 s and "1:45:00" as 1 h 45 min. A bare number is
 * minutes. Null when it is not a time.
 */
export function parseTime(text: string): number | null {
  const parts = text.trim().split(":");
  if (parts.length > 3 || parts.some((part) => !/^\d{1,3}$/.test(part))) return null;
  const numbers = parts.map(Number);
  if (numbers.slice(1).some((value) => value > 59)) return null;
  const seconds =
    numbers.length === 1 ? numbers[0] * 60 : numbers.reduce((total, value) => total * 60 + value, 0);
  return seconds > 0 && seconds <= MAX_SECONDS ? seconds : null;
}

/** "25:30" or "1:45:00". */
export function formatTime(seconds: number): string {
  const whole = Math.round(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = String(whole % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** Seconds per mile or per kilometre. */
export function paceFor(meters: number, seconds: number, unit: DistanceUnit): number | null {
  if (!(meters > 0) || !(seconds > 0)) return null;
  return seconds / (meters / metersPer(unit));
}

export function timeFor(meters: number, pace: number, unit: DistanceUnit): number | null {
  if (!(meters > 0) || !(pace > 0)) return null;
  return pace * (meters / metersPer(unit));
}

export function distanceFor(seconds: number, pace: number, unit: DistanceUnit): number | null {
  if (!(seconds > 0) || !(pace > 0)) return null;
  return (seconds / pace) * metersPer(unit);
}

/** Even splits: the running total at each full mile or kilometre, then the finish. */
export function evenSplits(meters: number, seconds: number, unit: DistanceUnit): { label: string; seconds: number }[] {
  const step = metersPer(unit);
  const pace = seconds / meters;
  const splits: { label: string; seconds: number }[] = [];
  const full = Math.floor(meters / step + 1e-6);
  for (let i = 1; i <= full; i += 1) splits.push({ label: `${i} ${unit}`, seconds: i * step * pace });
  if (meters - full * step > 1) splits.push({ label: "Finish", seconds });
  return splits;
}

/** Riegel: T2 = T1 x (D2 / D1) ^ 1.06. */
export function predictTime(fromMeters: number, fromSeconds: number, toMeters: number): number | null {
  if (!(fromMeters > 0) || !(fromSeconds > 0) || !(toMeters > 0)) return null;
  return fromSeconds * (toMeters / fromMeters) ** RIEGEL_EXPONENT;
}
