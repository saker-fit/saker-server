// Daily calories and macros. The resting estimate and the activity factors are
// the ones the Saker app starts from (sakerpro-android
// lib/services/expenditure/expenditure_engine_v1.dart), before it has weight
// and food history to learn from.

export type Sex = "male" | "female" | "unspecified";
export type Activity = "sedentary" | "light" | "moderate" | "high";
export type Goal = "lose" | "lose-slow" | "maintain" | "gain-slow";

export const KG_PER_LB = 0.45359237;
export const CM_PER_INCH = 2.54;
const KCAL_PER_KG = 7700;

const SEX_OFFSET: Record<Sex, number> = { male: 5, female: -161, unspecified: -78 };

export const ACTIVITY_LEVELS: readonly { id: Activity; label: string; detail: string; factor: number }[] = [
  { id: "sedentary", label: "Mostly sitting", detail: "Desk job, little training", factor: 1.2 },
  { id: "light", label: "Lightly active", detail: "On your feet some of the day, or 1 to 3 sessions a week", factor: 1.35 },
  { id: "moderate", label: "Active", detail: "3 to 5 sessions a week", factor: 1.5 },
  { id: "high", label: "Very active", detail: "Hard training most days, or a physical job", factor: 1.7 },
];

export const GOALS: readonly { id: Goal; label: string; kgPerWeek: number }[] = [
  { id: "lose", label: "Lose about 1 lb (0.45 kg) a week", kgPerWeek: -KG_PER_LB },
  { id: "lose-slow", label: "Lose about 0.5 lb (0.2 kg) a week", kgPerWeek: -KG_PER_LB / 2 },
  { id: "maintain", label: "Stay the same", kgPerWeek: 0 },
  { id: "gain-slow", label: "Gain about 0.5 lb (0.2 kg) a week", kgPerWeek: KG_PER_LB / 2 },
];

export type CalorieInput = {
  weightKg: number;
  heightCm: number;
  age: number;
  sex: Sex;
  activity: Activity;
  goal: Goal;
};

export type CalorieResult = {
  resting: number;
  maintenance: number;
  target: number;
  /** The target was held at the lowest amount this page suggests. */
  floored: boolean;
  /** Losing weight was asked for at a body mass index under 18.5, so maintenance is shown instead. */
  underweight: boolean;
  proteinG: number;
  fatG: number;
  carbsG: number;
};

export const ADULT_AGE = 18;

/** The lowest daily target this page suggests to anyone. */
export function lowestTarget(sex: Sex): number {
  return sex === "male" ? 1500 : 1200;
}

const round10 = (value: number) => Math.round(value / 10) * 10;

/** Null when an input is missing or outside what the formula is meant for (adults only). */
export function calorieTarget({ weightKg, heightCm, age, sex, activity, goal }: CalorieInput): CalorieResult | null {
  const inRange =
    weightKg >= 30 && weightKg <= 350 && heightCm >= 120 && heightCm <= 230 && age >= ADULT_AGE && age <= 100;
  if (!inRange) return null;

  const resting = 10 * weightKg + 6.25 * heightCm - 5 * age + SEX_OFFSET[sex];
  const factor = ACTIVITY_LEVELS.find((level) => level.id === activity)!.factor;
  const maintenance = resting * factor;

  const rate = GOALS.find((item) => item.id === goal)!.kgPerWeek;
  const underweight = rate < 0 && weightKg / (heightCm / 100) ** 2 < 18.5;
  const wanted = maintenance + (underweight ? 0 : (rate * KCAL_PER_KG) / 7);
  // Never push a target below the floor, and never raise someone above maintenance to reach it.
  const floor = Math.min(lowestTarget(sex), maintenance);
  const floored = rate < 0 && !underweight && wanted < floor;
  const target = floored ? floor : wanted;

  const proteinG = 1.8 * weightKg;
  const fatG = (target * 0.28) / 9;
  // At a high body weight, protein by weight can crowd out everything else: cap it at 35% of calories.
  const protein = Math.min(proteinG, (target * 0.35) / 4);
  const carbsG = Math.max(0, (target - protein * 4 - fatG * 9) / 4);

  return {
    resting: round10(resting),
    maintenance: round10(maintenance),
    target: round10(target),
    floored,
    underweight,
    proteinG: Math.round(protein),
    fatG: Math.round(fatG),
    carbsG: Math.round(carbsG),
  };
}
