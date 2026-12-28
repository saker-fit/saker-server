// One-rep max and plate loading. The one-rep max uses the Epley formula the
// Saker app shows on each exercise (sakerpro-android
// lib/services/local_workout_insights.dart).

export type WeightUnit = "lb" | "kg";

export const MAX_REPS = 15;

/** Epley: weight x (1 + reps / 30). A single is its own max. Null for anything that is not a set. */
export function epleyOneRepMax(weight: number, reps: number): number | null {
  if (!Number.isFinite(weight) || weight <= 0 || !Number.isInteger(reps) || reps < 1 || reps > MAX_REPS) return null;
  return reps === 1 ? weight : weight * (1 + reps / 30);
}

/** Brzycki: weight x 36 / (37 - reps). Shown beside Epley so the spread is visible. */
export function brzyckiOneRepMax(weight: number, reps: number): number | null {
  if (epleyOneRepMax(weight, reps) === null) return null;
  return (weight * 36) / (37 - reps);
}

/** The weight Epley expects for this many reps at a given one-rep max. */
export function weightForReps(oneRepMax: number, reps: number): number {
  return reps === 1 ? oneRepMax : oneRepMax / (1 + reps / 30);
}

export function roundToStep(value: number, step: number): number {
  return Math.round(value / step) * step;
}

export const PLATES: Record<WeightUnit, readonly number[]> = {
  lb: [45, 35, 25, 10, 5, 2.5],
  kg: [25, 20, 15, 10, 5, 2.5, 1.25],
};

export const BARS: Record<WeightUnit, readonly { label: string; weight: number }[]> = {
  lb: [
    { label: "Standard bar, 45 lb", weight: 45 },
    { label: "Lighter bar, 35 lb", weight: 35 },
    { label: "Training bar, 15 lb", weight: 15 },
  ],
  kg: [
    { label: "Men's bar, 20 kg", weight: 20 },
    { label: "Women's bar, 15 kg", weight: 15 },
    { label: "Training bar, 10 kg", weight: 10 },
  ],
};

export const MAX_TOTAL: Record<WeightUnit, number> = { lb: 1500, kg: 700 };

export type PlateStack = { plate: number; count: number }[];
export type PlateLoad = { total: number; perSide: PlateStack };
export type PlateResult = {
  exact: PlateLoad | null;
  /** The closest loads either side, when the target can't be made exactly. */
  lower: PlateLoad | null;
  higher: PlateLoad | null;
};

/** Every plate weight is a multiple of this, in both units. */
const GRAIN = 1.25;

/** Which plates to put on each side of the bar, heaviest first, for a target total. */
export function platesForTotal(target: number, bar: number, available: readonly number[]): PlateResult {
  const none: PlateResult = { exact: null, lower: null, higher: null };
  if (!Number.isFinite(target) || !Number.isFinite(bar) || target < bar || target > 2000) return none;

  const plates = [...available].sort((a, b) => b - a);
  const sizes = plates.map((plate) => Math.round(plate / GRAIN));
  const wanted = (target - bar) / 2 / GRAIN;
  const largest = Math.max(0, ...sizes);
  const limit = Math.ceil(wanted) + largest;

  // reachable[i][n]: the plates from index i on can add up to n.
  const reachable: boolean[][] = Array.from({ length: sizes.length + 1 }, () => new Array<boolean>(limit + 1).fill(false));
  reachable[sizes.length][0] = true;
  for (let i = sizes.length - 1; i >= 0; i -= 1) {
    for (let n = 0; n <= limit; n += 1) {
      reachable[i][n] = reachable[i + 1][n] || (n >= sizes[i] && reachable[i][n - sizes[i]]);
    }
  }

  const load = (units: number): PlateLoad => {
    const perSide: PlateStack = [];
    let left = units;
    for (let i = 0; i < sizes.length; i += 1) {
      // As many of the heaviest plate as still let the rest work out.
      let count = Math.floor(left / sizes[i]);
      while (count > 0 && !reachable[i + 1][left - count * sizes[i]]) count -= 1;
      if (count > 0) perSide.push({ plate: plates[i], count });
      left -= count * sizes[i];
    }
    return { total: bar + units * GRAIN * 2, perSide };
  };

  if (Number.isInteger(wanted) && reachable[0][wanted]) return { ...none, exact: load(wanted) };
  let lower = Math.floor(wanted);
  while (lower > 0 && !reachable[0][lower]) lower -= 1;
  let higher = Math.max(lower + 1, Math.ceil(wanted));
  while (higher <= limit && !reachable[0][higher]) higher += 1;
  return { exact: null, lower: load(lower), higher: higher <= limit ? load(higher) : null };
}
