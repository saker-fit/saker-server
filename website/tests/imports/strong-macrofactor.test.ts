import test from "node:test";
import assert from "node:assert/strict";

import { macroFactorImportRows } from "../../lib/imports/macrofactor-payload.ts";
import { withWorkoutWeightUnit } from "../../lib/imports/fitnotes.ts";
import { parseFile } from "../../site-pages/csvParsers.ts";

const STRONG = [
  "Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE",
  '2026-03-28 17:29:00,"Legs",1h 5m,"Squat (Barbell)",W,95,5,0,0,,,',
  '2026-03-28 17:29:00,"Legs",1h 5m,"Squat (Barbell)",1,225.0,5,0,0,"deep","felt good",8',
  '2026-03-28 17:29:00,"Legs",1h 5m,"Squat (Barbell)",Rest Timer,0,0,0,120,,,',
  '2026-03-28 17:29:00,"Legs",1h 5m,"Leg Press",1,300,10,0,0,,,',
].join("\n");

test("Strong without a unit asks for one and keeps warm-ups, order and duration", () => {
  const result = parseFile("strong.csv", STRONG);
  assert.equal(result.source, "strong");
  assert.equal(result.needsWeightUnit, true);
  const [workout] = result.workouts!.workouts;
  assert.equal(workout!.duration_min, 65);
  assert.equal(workout!.workout_date, "2026-03-28");
  assert.equal(workout!.notes, "felt good");
  assert.deepEqual(
    result.workouts!.exercises.map((set) => [set.exercise_name, set.exercise_order, set.set_order, set.set_type]),
    [["Squat (Barbell)", 0, 0, "W"], ["Squat (Barbell)", 0, 1, "normal"], ["Leg Press", 1, 0, "normal"]],
  );
  const pounds = withWorkoutWeightUnit(result.workouts!, "lb").exercises[1]!;
  assert.deepEqual([pounds.weight_kg, pounds.entered_weight, pounds.entered_unit], [102.058, 225, "lb"]);
});

test("Strong files with a Set Type column keep it", () => {
  const result = parseFile("strong.csv", [
    "Date,Workout Name,Exercise Name,Set Order,Set Type,Weight (kg),Reps",
    ...["Warm-up", "Normal", "Drop Set", "failure", ""].map((type, i) => `2026-03-28 17:29:00,Legs,Squat,${i + 1},${type},60,5`),
  ].join("\n"));
  assert.deepEqual(result.workouts!.exercises.map((set) => set.set_type), ["W", "normal", "D", "F", "normal"]);
});

test("Strong files that name their unit are read as written", () => {
  const semicolons = parseFile("strong.csv", [
    "Workout #;Date;Workout Name;Duration (sec);Exercise Name;Set Order;Weight (lbs);Reps;RPE;Distance (meters);Seconds;Notes;Workout Notes",
    "1;2026-03-28 17:29:00;Mixed;3900;Rowing (Machine);1;0;0;;2000;480;;",
    "1;2026-03-28 17:29:00;Mixed;3900;Bench Press (Barbell);1;182,5;5;;0;0;;",
    "1;2026-03-28 17:29:00;Mixed;3900;Bench Press (Barbell);2;134,482;5;;0;0;;",
  ].join("\n"));
  assert.equal(semicolons.needsWeightUnit, false);
  const [row, bench, decimals] = semicolons.workouts!.exercises;
  assert.deepEqual([row!.distance_km, row!.duration_seconds], [2, 480]);
  assert.deepEqual([bench!.entered_weight, bench!.entered_unit], [182.5, "lb"]);
  assert.equal(decimals!.entered_weight, 134.482);

  const columns = parseFile("strong.csv", [
    "Date,Workout Name,Exercise Name,Set Order,Weight,Weight Unit,Reps,RPE,Distance,Distance Unit,Seconds,Notes,Workout Notes,Workout Duration",
    "2026-03-28 17:29:00,A,Bench Press (Barbell),1,100,kg,5,,,,0,,,58m",
    "2026-03-28 17:29:00,A,Bench Press (Barbell),2,225,lbs,5,,,,0,,,58m",
  ].join("\n"));
  assert.deepEqual(columns.workouts!.exercises.map((set) => set.entered_unit), ["kg", "lb"]);
});

test("Hevy set types use Saker's labels, so warm-ups are not counted as working sets", () => {
  const result = parseFile("hevy.csv", [
    "title,start_time,end_time,description,exercise_title,superset_id,exercise_notes,set_index,set_type,weight_kg,reps,distance_km,duration_seconds,rpe",
    ...["warmup", "normal", "dropset", "failure"].map((type, index) =>
      `Push,"28 Mar 2026, 17:29","28 Mar 2026, 18:31",,Bench Press (Barbell),,,${index},${type},60,5,,,`),
  ].join("\n"));
  assert.deepEqual(result.workouts!.exercises.map((set) => set.set_type), ["W", "normal", "D", "F"]);
});

test("MacroFactor's own columns and Excel dates are read, with every field the server requires", () => {
  const result = parseFile("macrofactor.csv", [
    "Date,Food Name,Serving Size,Serving Qty,Calories (kcal),Protein (g),Fat (g),Carbs (g)",
    "46109,Oats,cup,1.5,310,12,6,52",
  ].join("\n"));
  assert.deepEqual(macroFactorImportRows(result.foodLogs!), [{
    log_date: "2026-03-28", meal_name: "Meal", food_name: "Oats", calories: 310, protein_g: 12, carbs_g: 52, fat_g: 6,
    serving_size_g: null, quantity: 1, quantity_unit: "1.5 cup", _occurrence: 1,
  }]);
  const totals = parseFile("macrofactor.csv", "Date,Calories (kcal),Fat (g),Carbs (g),Protein (g)\n2026-03-28,2200,70,220,170\n2026-03-29,0,0,0,0");
  assert.deepEqual(totals.foodLogs!.map((row) => [row.food_name, row.calories]), [["Day total from MacroFactor", 2200]]);
});
