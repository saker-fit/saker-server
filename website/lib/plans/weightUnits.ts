export type WeightUnit = "lbs" | "kg";

const KG_PER_LB = 1 / 2.20462;
const BAR_WEIGHT_LBS = 45;

function roundToFour(value: number): number {
  return Number(value.toFixed(4));
}

function stripTrailingZeroes(value: string): string {
  return value.replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1");
}

function isBareNumericWeight(value: string): boolean {
  return /^(\d+(?:\.\d*)?|\.\d+)$/.test(value);
}

function resolveExplicitWeightUnit(value: string): WeightUnit | null {
  const normalized = value.trim().toLowerCase();
  if (normalized.includes("kg")) {
    return "kg";
  }

  if (normalized.includes("lb")) {
    return "lbs";
  }

  return null;
}

export function getProtocolWeightSuffix(unit: WeightUnit): "lb" | "kg" {
  return unit === "kg" ? "kg" : "lb";
}

export function resolveWeightUnitFromProfileUnitSystem(
  unitSystem: string | null | undefined,
): WeightUnit {
  return unitSystem === "metric" ? "kg" : "lbs";
}

export function parseWeightTextToKg(
  weightText: string,
  bareNumberUnit: WeightUnit = "lbs",
): number | null {
  const trimmed = weightText.trim().toLowerCase();
  if (!trimmed) {
    return null;
  }

  if (trimmed === "bar") {
    return roundToFour(BAR_WEIGHT_LBS * KG_PER_LB);
  }

  const value = Number.parseFloat(trimmed.replace(/[^\d.]/g, ""));
  if (!Number.isFinite(value) || value <= 0) {
    return null;
  }

  if (trimmed.includes("kg")) {
    return roundToFour(value);
  }

  if (trimmed.includes("lb")) {
    return roundToFour(value * KG_PER_LB);
  }

  return bareNumberUnit === "kg" ? roundToFour(value) : roundToFour(value * KG_PER_LB);
}

export function formatWeightKgForUnit(weightKg: number, unit: WeightUnit): string {
  if (!Number.isFinite(weightKg) || weightKg <= 0) {
    return "";
  }

  const converted = unit === "kg" ? weightKg : weightKg * 2.20462;
  const rounded = Math.round(converted * 10) / 10;
  return stripTrailingZeroes(rounded.toFixed(1));
}

export function formatWeightTextForDisplay(
  weightText: string,
  displayUnit: WeightUnit,
  bareNumberUnit: WeightUnit = "lbs",
): string {
  const trimmed = weightText.trim();
  if (!trimmed) {
    return "";
  }

  if (trimmed.toLowerCase() === "bar") {
    return "bar";
  }

  const parsedWeightKg = parseWeightTextToKg(trimmed, bareNumberUnit);
  if (parsedWeightKg == null) {
    return trimmed;
  }

  return formatWeightKgForUnit(parsedWeightKg, displayUnit);
}

export function serializeWeightInput(
  weightInput: string,
  outputUnit: WeightUnit,
  bareNumberUnit: WeightUnit = outputUnit,
): string {
  const trimmed = weightInput.trim();
  if (!trimmed) {
    return "";
  }

  if (trimmed.toLowerCase() === "bar") {
    return "bar";
  }

  if (isBareNumericWeight(trimmed)) {
    return `${trimmed}${getProtocolWeightSuffix(outputUnit)}`;
  }

  const explicitUnit = resolveExplicitWeightUnit(trimmed);
  const parsedWeightKg = parseWeightTextToKg(trimmed, explicitUnit ?? bareNumberUnit);
  if (parsedWeightKg == null) {
    return trimmed;
  }

  const unitToSerialize = explicitUnit ?? outputUnit;
  return `${formatWeightKgForUnit(parsedWeightKg, unitToSerialize)}${getProtocolWeightSuffix(unitToSerialize)}`;
}
