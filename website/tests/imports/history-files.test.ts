import test from "node:test";
import assert from "node:assert/strict";

import { parseClock, parseDay, parseNumber } from "../../lib/imports/csv.ts";
import { parseFitNotes, withWorkoutWeightUnit } from "../../lib/imports/fitnotes.ts";
import { importBatches, nutritionImportRows } from "../../lib/imports/nutrition-history.ts";
import { planWeightInserts } from "../../lib/imports/weight-history.ts";
import { getZonedInstantIso } from "../../lib/plans/planDates.ts";
import { mergeResults, parseFile } from "../../site-pages/csvParsers.ts";

const SERVINGS = [
  "Day,Time,Group,Food Name,Amount,Energy (kcal),B1 (Thiamine) (mg),B12 (Cobalamin) (µg),Vitamin A (IU),Vitamin D (IU),Sodium (mg),Carbs (g),Fiber (g),Net Carbs (g),Fat (g),Protein (g),Category",
  '2026-03-01,08:15 PM,Dinner,"Rice, White",1.00 cup,205.4,0.26,,120,400,1.6,44.5,0.6,43.9,0.4,4.3,Grains',
  "2026-03-01,,Lunch,Coffee,1 cup,2,,,,,,0,,,0,0.3,Drinks",
  "2026-03-01,,Lunch,Coffee,1 cup,2,,,,,,0,,,0,0.3,Drinks",
  "2026-02-31,,Lunch,Not a day,1 cup,2,,,,,,0,,,0,0.3,Drinks",
].join("\r\n");

const MFP_NUTRITION = [
  "Date,Meal,Calories,Fat (g),Saturated Fat,Polyunsaturated Fat,Monounsaturated Fat,Trans Fat,Cholesterol,Sodium (mg),Potassium,Carbohydrates (g),Fiber,Sugar,Protein (g),Vitamin A,Vitamin C,Calcium,Iron,Note",
  '2026-03-01,Breakfast,"1,050.5",10.2,2,1,1,0,30,500,300,50,5,10,20.5,10,20,15,8,',
].join("\n");
const MFP_WEIGHT = "Date,Weight\n2026-03-01,181.4\n2026-03-02,\n2026-03-03,180.2\n";

const FITNOTES = "Date,Exercise,Category,Weight (kg),Weight (lbs),Reps,Distance,Distance Unit,Time,Notes,Kind\n";

test("dates, times and numbers read only real values", () => {
  assert.equal(parseDay("2026-3-1"), "2026-03-01");
  assert.equal(parseDay("3/1/2026"), "2026-03-01");
  assert.equal(parseDay("2026-02-30"), null);
  assert.equal(parseClock("12:05 AM"), "00:05");
  assert.equal(parseClock("12:05 pm"), "12:05");
  assert.equal(parseClock("25:00"), null);
  assert.equal(parseNumber("1,234.5"), 1234.5);
  assert.equal(parseNumber(""), null);
  assert.equal(parseNumber("1,5"), null);
});

test("Cronometer foods keep their nutrients in grams and leave out what the file does not have", () => {
  const result = parseFile("servings.csv", SERVINGS);
  assert.equal(result.source, "cronometer");
  assert.equal(result.rowCount, 3);
  assert.deepEqual(result.nutrition![0], {
    log_date: "2026-03-01",
    log_time: "20:15",
    food_name: "Rice, White",
    serving_description: "1.00 cup",
    calories: 205.4,
    protein_g: 4.3,
    carbs_g: 44.5,
    fat_g: 0.4,
    b1_thiamine_g: 0.00026,
    vitamin_d_g: 0.00001,
    sodium_g: 0.0016,
    fiber_g: 0.6,
  });
  assert.equal(result.nutrition![1]!.log_time, "12:00");
  assert.equal(result.warnings!.length, 1);
});

test("two equal coffees stay two entries, the same on every import", () => {
  const rows = parseFile("servings.csv", SERVINGS).nutrition!;
  assert.deepEqual(nutritionImportRows(rows).map((row) => row._occurrence), [1, 1, 2]);
  assert.deepEqual(nutritionImportRows(rows), nutritionImportRows(rows));
});

test("Cronometer files without foods say which file to choose", () => {
  const result = parseFile("dailysummary.csv", "Date,Energy (kcal),Protein (g),Carbs (g),Fat (g),Completed\n2026-03-01,2000,100,200,70,true\n");
  assert.equal(result.source, "cronometer");
  assert.match(result.error!, /servings\.csv/);
});

test("Cronometer biometrics give weigh-ins only", () => {
  const result = parseFile(
    "biometrics.csv",
    "Day,Time,Group,Metric,Unit,Amount\n2026-03-01,07:10 AM,,Weight,kg,80.5\n2026-03-01,,,Heart Rate,bpm,60\n2026-03-02,,,Weight,lbs,177\n",
  );
  assert.deepEqual(result.weights, [
    { date: "2026-03-01", time: "07:10", value: 80.5, unit: "kg" },
    { date: "2026-03-02", time: null, value: 177, unit: "lb" },
  ]);
  assert.ok(!result.needsWeightUnit);
});

test("MyFitnessPal meals arrive as one entry each, without its percentages", () => {
  const result = parseFile("Nutrition-Summary.csv", MFP_NUTRITION);
  assert.equal(result.source, "myfitnesspal");
  const [meal] = result.nutrition!;
  assert.equal(meal!.food_name, "Breakfast");
  assert.equal(meal!.log_time, "08:00");
  assert.equal(meal!.calories, 1050.5);
  assert.equal(meal!.sodium_g, 0.5);
  assert.equal(meal!.cholesterol_g, 0.03);
  assert.equal("iron_g" in meal!, false);
  assert.equal("vitamin_a_g" in meal!, false);
});

test("a MyFitnessPal ZIP is one import that names the file it leaves out", () => {
  const merged = mergeResults("export.zip", [
    parseFile("Nutrition-Summary.csv", MFP_NUTRITION),
    parseFile("Measurement-Summary.csv", MFP_WEIGHT),
    parseFile("Exercise-Summary.csv", "Date,Exercise,Type,Exercise Calories,Exercise Minutes,Sets,Reps Per Set,Pounds,Steps,Note\n2026-03-01,Run,Cardio,300,30,,,,,\n"),
  ]);
  assert.equal(merged.error, undefined);
  assert.equal(merged.rowCount, 3);
  assert.equal(merged.needsWeightUnit, true);
  assert.ok(merged.warnings!.some((warning) => warning.startsWith("Exercise-Summary.csv was not imported")));
});

test("a ZIP with several workout or food log files is refused, not half imported", () => {
  const strong = parseFile("a.csv", "Date,Workout Name,Exercise Name,Set Order,Weight (kg),Reps\n2026-03-28 17:29:00,Legs,Squat,1,60,5");
  const macros = parseFile("b.csv", "Date,Food Name,Calories (kcal),Protein (g)\n2026-03-28,Oats,150,5");
  for (const file of [strong, macros]) {
    assert.equal(file.error, undefined);
    assert.match(mergeResults("export.zip", [file, file]).error ?? "", /one by one/);
    assert.equal(mergeResults("export.zip", [file]).error, undefined);
  }
});

test("a ZIP with two apps' files is refused", () => {
  const merged = mergeResults("mixed.zip", [parseFile("a.csv", MFP_NUTRITION), parseFile("b.csv", SERVINGS)]);
  assert.match(merged.error!, /more than one app/);
});

test("MacroFactor, Hevy and Strong files are still recognized", () => {
  assert.equal(parseFile("m.csv", "Date,Time,Food Name,Serving Size,Calories (kcal),Protein (g),Fat (g),Carbs (g)\n2026-03-01,08:00,Egg,1,70,6,5,0\n").source, "macrofactor");
  assert.equal(parseFile("h.csv", "title,start_time,end_time,description,exercise_title,superset_id,exercise_notes,set_index,set_type,weight_kg,reps,distance_km,duration_seconds,rpe\n").source, "hevy");
  assert.equal(parseFile("s.csv", "Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE\n").source, "strong");
});

test("FitNotes days become workouts with exercises in order", () => {
  const result = parseFile(
    "FitNotes_Export.csv",
    "\uFEFF" + FITNOTES +
      "2026-03-01,Flat Barbell Bench Press,Chest,,135,5,,,,Easy,wr\n" +
      "2026-03-01,Flat Barbell Bench Press,Chest,,145,3,,,,,wr\n" +
      "2026-03-01,My Machine,Back,40,,10,,,,,wr\n" +
      "2026-03-01,Flat Barbell Bench Press,Chest,60,,8,,,,,wr\n" +
      "2026-03-03,Running (Outdoor),Cardio,,,,400,m,05:00,,dt\n",
  );
  assert.equal(result.source, "fitnotes");
  const { workouts, exercises } = result.workouts!;
  assert.deepEqual(workouts.map((w) => [w.workout_date, w.workout_name]), [["2026-03-01", "Chest, Back"], ["2026-03-03", "Cardio"]]);
  assert.equal(new Date(workouts[0]!.start_time!).getHours(), 12);
  assert.deepEqual(exercises.map((e) => [e.exercise_name, e.exercise_order, e.set_order]), [
    ["Bench Press (Barbell)", 0, 0],
    ["Bench Press (Barbell)", 0, 1],
    ["My Machine", 1, 0],
    ["Bench Press (Barbell)", 2, 0],
    ["Running", 0, 0],
  ]);
  assert.equal(exercises[0]!.weight_kg, 61.235);
  assert.equal(exercises[0]!.entered_weight, 135);
  assert.equal(exercises[0]!.entered_unit, "lb");
  assert.equal(exercises[4]!.distance_km, 0.4);
  assert.equal(exercises[4]!.duration_seconds, 300);
});

test("FitNotes weights without a unit wait for the person's choice", () => {
  const parsed = parseFitNotes([{ Date: "2026-03-01", Exercise: "Deadlift", Category: "Back", Weight: "225", Reps: "5" }]);
  assert.equal(parsed.needsWeightUnit, true);
  const [set] = withWorkoutWeightUnit(parsed, "lb").exercises;
  assert.equal(set!.weight_kg, 102.058);
  assert.equal(set!.entered_unit, "lb");
});

test("weigh-ins fill empty days only, at the right local time across clock changes", () => {
  assert.equal(getZonedInstantIso("2026-03-08", "08:00", "America/New_York"), "2026-03-08T12:00:00.000Z");
  assert.equal(getZonedInstantIso("2026-03-07", "08:00", "America/New_York"), "2026-03-07T13:00:00.000Z");
  assert.equal(getZonedInstantIso("2026-03-08", "02:30", "America/New_York"), "2026-03-08T07:30:00.000Z");
  const plan = planWeightInserts({
    rows: [
      { date: "2026-03-01", time: null, value: 180, unit: "lb" },
      { date: "2026-03-02", time: null, value: 181, unit: "lb" },
      { date: "2026-03-02", time: "21:00", value: 80, unit: "kg" },
      { date: "2026-03-05", time: null, value: 180, unit: "lb" },
      { date: "2026-03-06", time: null, value: 0, unit: "lb" },
    ],
    existing: ["2026-03-02T04:30:00.000Z"],
    userId: "me",
    timeZone: "America/New_York",
    source: "myfitnesspal_import",
    today: "2026-03-04",
  });
  assert.deepEqual(plan.inserts, [
    { user_id: "me", weight_kg: 80, logged_at: "2026-03-03T02:00:00.000Z", log_source: "myfitnesspal_import" },
  ]);
  assert.equal(plan.skipped, 4);
});

test("batches respect both limits and lose nothing", () => {
  const rows = Array.from({ length: 1201 }, (_, index) => ({ index }));
  assert.deepEqual(importBatches(rows).map((batch) => batch.length), [500, 500, 201]);
  assert.deepEqual(importBatches(rows, 500, 100).flat(), rows);
});
