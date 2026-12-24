import type { ParsedWorkouts, WorkoutExerciseRow, WorkoutRow } from "../../site-pages/csvParsers.ts";
import { normalizeRecord, parseDay, parseNumber, type CsvRecord } from "./csv.ts";

/**
 * FitNotes' built-in exercise names, as the names Saker's exercise matching
 * knows. Anything else keeps its own name and is matched or added as a custom
 * exercise like in every other import.
 */
export const FITNOTES_EXERCISE_NAMES: Record<string, string> = {
  "Arnold Dumbbell Press": "Arnold Press (Dumbbell)",
  "Barbell Curl": "Bicep Curl (Barbell)",
  "Barbell Front Squat": "Front Squat",
  "Barbell Glute Bridge": "Hip Thrust (Barbell)",
  "Barbell Row": "Bent Over Row (Barbell)",
  "Barbell Shrug": "Shrug (Barbell)",
  "Barbell Squat": "Squat (Barbell)",
  "Cable Crossover": "Cable Fly Crossovers",
  "Cable Face Pull": "Face Pull",
  "Close Grip Barbell Bench Press": "Bench Press - Close Grip (Barbell)",
  "Deadlift": "Deadlift (Barbell)",
  "Decline Barbell Bench Press": "Decline Bench Press (Barbell)",
  "Dumbbell Concentration Curl": "Concentration Curl",
  "Dumbbell Curl": "Bicep Curl (Dumbbell)",
  "Dumbbell Hammer Curl": "Hammer Curl (Dumbbell)",
  "Dumbbell Preacher Curl": "Preacher Curl (Dumbbell)",
  "EZ-Bar Curl": "EZ Bar Biceps Curl",
  "Flat Barbell Bench Press": "Bench Press (Barbell)",
  "Flat Dumbbell Bench Press": "Bench Press (Dumbbell)",
  "Flat Dumbbell Fly": "Chest Fly (Dumbbell)",
  "Front Dumbbell Raise": "Front Raise (Dumbbell)",
  "Good Morning": "Good Morning (Barbell)",
  "Incline Barbell Bench Press": "Incline Bench Press (Barbell)",
  "Incline Dumbbell Bench Press": "Incline Bench Press (Dumbbell)",
  "Incline Dumbbell Fly": "Incline Chest Fly (Dumbbell)",
  "Lat Pulldown": "Lat Pulldown (Cable)",
  "Lateral Dumbbell Raise": "Lateral Raise (Dumbbell)",
  "Leg Extension Machine": "Leg Extension (Machine)",
  "Leg Press": "Leg Press (Machine)",
  "Lying Leg Curl Machine": "Lying Leg Curl (Machine)",
  "Overhead Press": "Overhead Press (Barbell)",
  "Pendlay Row": "Pendlay Row (Barbell)",
  "Romanian Deadlift": "Romanian Deadlift (Barbell)",
  "Rear Delt Dumbbell Raise": "Rear Delt Reverse Fly (Dumbbell)",
  "Rear Delt Machine Fly": "Rear Delt Reverse Fly (Machine)",
  "Running (Outdoor)": "Running",
  "Running (Treadmill)": "Treadmill",
  "Seated Calf Raise Machine": "Seated Calf Raise",
  "Seated Dumbbell Press": "Seated Overhead Press (Dumbbell)",
  "Seated Leg Curl Machine": "Seated Leg Curl (Machine)",
  "Seated Machine Fly": "Butterfly (Pec Deck)",
  "Smith Machine Overhead Press": "Overhead Press (Smith Machine)",
  "Standing Calf Raise Machine": "Standing Calf Raise (Machine)",
  "Stiff-Legged Deadlift": "Straight Leg Deadlift",
  "T-Bar Row": "T Bar Row",
};

const DISTANCE_KM: Record<string, number> = {
  km: 1,
  kilometers: 1,
  mi: 1.609344,
  miles: 1.609344,
  m: 1e-3,
  meters: 1e-3,
  cm: 1e-5,
  in: 2.54e-5,
  ft: 3.048e-4,
  yd: 9.144e-4,
};

export function isFitNotes(keys: Set<string>): boolean {
  return keys.has("date") && keys.has("exercise") && keys.has("category") && keys.has("reps");
}

/** Seconds from "1:02:03", "12:30" or "45". */
function parseDuration(value: string | undefined): number | null {
  const raw = value?.trim() ?? "";
  if (!/^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(raw)) return null;
  const seconds = raw.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  return seconds > 0 ? seconds : null;
}

type Weight = { value: number; unit: "kg" | "lb" };

function readWeight(row: CsvRecord): Weight | null {
  for (const [unit, keys] of [
    ["kg", ["weight (kg)", "weight (kgs)"]],
    ["lb", ["weight (lbs)", "weight (lb)"]],
  ] as const) {
    for (const key of keys) {
      const value = parseNumber(row[key]);
      if (value !== null) return { value, unit };
    }
  }
  const value = parseNumber(row["weight"]);
  if (value === null) return null;
  return { value, unit: /^(lbs?|pounds?)$/i.test(row["weight unit"]?.trim() ?? "") ? "lb" : "kg" };
}

const KG_PER_LB = 0.45359237;

/** Sets the unit of a file whose weights have none; see `needsWeightUnit`. */
export function withFitNotesWeightUnit(workouts: ParsedWorkouts, unit: "kg" | "lb"): ParsedWorkouts {
  return {
    ...workouts,
    exercises: workouts.exercises.map((set) => ({
      ...set,
      entered_unit: unit,
      weight_kg:
        set.entered_weight === null ? null : unit === "kg" ? set.entered_weight : Number((set.entered_weight * KG_PER_LB).toFixed(3)),
    })),
  };
}

/**
 * FitNotes' CSV export (iPhone and Android): one row per set. It has a day but
 * no start time or workout name, so each day becomes one workout at noon,
 * named after its categories.
 */
export function parseFitNotes(records: CsvRecord[]): ParsedWorkouts & { needsWeightUnit: boolean } {
  const rows = records.map(normalizeRecord);
  const columns = new Set(Object.keys(rows[0] ?? {}));
  const needsWeightUnit =
    columns.has("weight") && !columns.has("weight unit") && rows.some((row) => (parseNumber(row["weight"]) ?? 0) > 0);

  const days = new Map<string, { workout: WorkoutRow; categories: Set<string>; order: number; last: string; sets: number }>();
  const exercises: WorkoutExerciseRow[] = [];
  let unreadable = 0;
  let measured = 0;

  for (const row of rows) {
    const date = parseDay(row["date"]);
    const name = row["exercise"]?.trim().slice(0, 200);
    if (!date || !name) {
      unreadable += 1;
      continue;
    }
    let day = days.get(date);
    if (!day) {
      const [year, month, dayOfMonth] = date.split("-").map(Number) as [number, number, number];
      day = {
        workout: {
          _workout_key: `fitnotes::${date}`,
          workout_name: "",
          workout_date: date,
          start_time: new Date(year, month - 1, dayOfMonth, 12).toISOString(),
          end_time: null,
          duration_min: 0,
          notes: "",
        },
        categories: new Set(),
        order: -1,
        last: "",
        sets: 0,
      };
      days.set(date, day);
    }
    if (row["category"]?.trim()) day.categories.add(row["category"].trim());
    if (day.last !== name) {
      day.order += 1;
      day.last = name;
      day.sets = 0;
    }
    const weight = readWeight(row);
    const distance = parseNumber(row["distance"]);
    const kmPerUnit = DISTANCE_KM[row["distance unit"]?.trim().toLowerCase() ?? ""];
    const km = distance && distance > 0 && kmPerUnit ? distance * kmPerUnit : null;
    const miles = /^mi/i.test(row["distance unit"]?.trim() ?? "");
    const seconds = parseDuration(row["time"]);
    if (km !== null || seconds !== null) measured += 1;
    exercises.push({
      _workout_key: day.workout._workout_key,
      exercise_name: FITNOTES_EXERCISE_NAMES[name] ?? name,
      exercise_notes: "",
      exercise_order: day.order,
      set_order: day.sets++,
      set_type: "normal",
      weight_kg: weight && (weight.unit === "kg" ? weight.value : Number((weight.value * KG_PER_LB).toFixed(3))),
      entered_weight: weight?.value ?? null,
      entered_unit: weight?.unit ?? "kg",
      reps: parseNumber(row["reps"]),
      distance_km: km === null ? null : Number(km.toFixed(4)),
      distance_value: km === null ? null : miles ? distance : Number(km.toFixed(4)),
      distance_unit: km === null ? null : miles ? "mi" : "km",
      duration_seconds: seconds,
      rpe: null,
      notes: (row["notes"] || row["comment"] || "").trim().slice(0, 1000),
    });
  }

  const workouts = [...days.values()].map(({ workout, categories }) => ({
    ...workout,
    workout_name: ([...categories].slice(0, 3).join(", ") || "Workout").slice(0, 200),
  }));
  const warnings: string[] = [];
  if (workouts.length) {
    warnings.push("FitNotes does not export start times, so each day arrives as one workout at noon.");
  }
  if (unreadable) {
    warnings.push(`${unreadable} row${unreadable === 1 ? " has" : "s have"} no exercise or readable date and will be left out.`);
  }
  if (measured) {
    warnings.push(`${measured} set${measured === 1 ? "'s time or distance is" : "s' time or distance are"} kept in the set's notes.`);
  }
  return { workouts, exercises, warnings, needsWeightUnit };
}
