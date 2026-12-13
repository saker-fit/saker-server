export const EXERCISE_SET_TYPES = [
  "working set",
  "warm-up",
  "drop set",
  "failure",
] as const;

export type ExerciseSetType = (typeof EXERCISE_SET_TYPES)[number];
export type DeviceExerciseSetType = "W" | "D" | "F" | null;

export const DEFAULT_EXERCISE_SET_TYPE: ExerciseSetType = "working set";

export const EXERCISE_SET_TYPE_LABELS: Readonly<Record<ExerciseSetType, string>> = {
  "working set": "Working Set",
  "warm-up": "Warm-up",
  "drop set": "Drop Set",
  "failure": "Failure",
};

export const EXERCISE_SET_TYPE_BADGE_LABELS: Readonly<Partial<Record<ExerciseSetType, string>>> = {
  "warm-up": "W",
  "drop set": "D",
  "failure": "F",
};

function normalizeSetTypeToken(value: string): string {
  return value.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
}

export function normalizeExerciseSetType(value: string | null | undefined): ExerciseSetType {
  const normalized = normalizeSetTypeToken(value ?? "");

  switch (normalized) {
    case "":
    case "null":
    case "working":
    case "work":
    case "working set":
    case "normal":
      return "working set";
    case "w":
    case "warmup":
    case "warm up":
    case "warm-up":
    case "warmup set":
    case "warm up set":
      return "warm-up";
    case "d":
    case "drop":
    case "dropset":
    case "drop set":
      return "drop set";
    case "f":
    case "failure":
    case "to failure":
      return "failure";
    default:
      return DEFAULT_EXERCISE_SET_TYPE;
  }
}

export function coerceExerciseSetType(input: {
  setType?: string | null;
  isWarmup?: boolean | null | undefined;
}): ExerciseSetType {
  if (typeof input.setType === "string" && input.setType.trim()) {
    return normalizeExerciseSetType(input.setType);
  }
  if (input.isWarmup) {
    return "warm-up";
  }
  return DEFAULT_EXERCISE_SET_TYPE;
}

export function isWarmupSetType(setType: string | null | undefined): boolean {
  return normalizeExerciseSetType(setType) === "warm-up";
}

export function isWorkingVolumeSetType(setType: string | null | undefined): boolean {
  return normalizeExerciseSetType(setType) !== "warm-up";
}

export function formatExerciseSetTypeMarker(setType: string | null | undefined): string {
  const normalized = normalizeExerciseSetType(setType);
  return normalized === "working set" ? "" : ` (${normalized})`;
}

export function serializeExerciseSetTypeForDevice(
  setType: string | null | undefined,
): DeviceExerciseSetType {
  switch (normalizeExerciseSetType(setType)) {
    case "warm-up":
      return "W";
    case "drop set":
      return "D";
    case "failure":
      return "F";
    case "working set":
    default:
      return null;
  }
}

export function normalizeDeviceExerciseSetType(
  setType: string | null | undefined,
): DeviceExerciseSetType {
  return serializeExerciseSetTypeForDevice(setType);
}
