/** The free calculators, in the order the hub lists them. One place for their addresses, titles and copy. */
export const CALCULATORS = [
  {
    slug: "one-rep-max",
    name: "One-rep max calculator",
    title: "One-Rep Max (1RM) Calculator",
    description:
      "Estimate your one-rep max from any set of up to 15 reps, and see the weight to use for 1 to 12 reps. Free, in pounds or kilograms.",
    summary: "Turn a set like 185 for 5 into an estimated max and working weights.",
  },
  {
    slug: "plates",
    name: "Barbell plate calculator",
    title: "Barbell Plate Calculator: What to Load on Each Side",
    description:
      "Enter a target weight and see which plates go on each side of the bar. Works with pound and kilogram plates, any bar, and the plates your gym has.",
    summary: "Enter the weight and see which plates go on each side.",
  },
  {
    slug: "calories",
    name: "Calorie and macro calculator",
    title: "Calorie and Macro Calculator (TDEE)",
    description:
      "Estimate the calories you burn in a day and a daily target for calories, protein, carbs and fat to lose, keep or gain weight.",
    summary: "Estimate the calories you burn in a day, with a target for protein, carbs and fat.",
  },
  {
    slug: "running-pace",
    name: "Running pace calculator",
    title: "Running Pace Calculator with Splits",
    description:
      "Work out pace, finish time or distance from the other two, per mile or per kilometer, with a table of even splits.",
    summary: "Find your pace, finish time or distance, with even splits.",
  },
  {
    slug: "race-time",
    name: "Race time predictor",
    title: "Race Time Predictor: Mile, 5K, 10K, Half and Marathon",
    description:
      "Predict your mile, 5K, 10K, half marathon and marathon times from a recent race or hard run.",
    summary: "Use a recent race to predict your time at other distances.",
  },
] as const;

export type CalculatorSlug = (typeof CALCULATORS)[number]["slug"];

export function calculatorPath(slug: CalculatorSlug) {
  return `/calculators/${slug}`;
}

export function calculator(slug: CalculatorSlug) {
  return CALCULATORS.find((item) => item.slug === slug)!;
}
