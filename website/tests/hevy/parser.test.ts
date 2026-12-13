import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFile } from '../../site-pages/csvParsers.ts';

function buildHevyCsv(rows: string[]): string {
  return [
    '"title","start_time","end_time","description","exercise_title","superset_id","exercise_notes","set_index","set_type","weight_lbs","reps","distance_miles","duration_seconds","rpe"',
    ...rows,
  ].join('\n');
}

test('Hevy parser preserves local workout date for wall-clock timestamps', () => {
  const csv = buildHevyCsv([
    '"Evening Lift","4 Mar 2026, 19:36","4 Mar 2026, 20:36","","Bench Press (Barbell)","","",1,"normal",135,8,,,8',
  ]);

  const result = parseFile('workouts.csv', csv);

  assert.equal(result.error, undefined);
  assert.equal(result.source, 'hevy');
  assert.equal(result.workouts?.workouts[0]?.workout_date, '2026-03-04');
  // Hevy exports wall-clock time: its UTC instant depends on the importing user's timezone.
  assert.equal(
    result.workouts?.workouts[0]?.start_time,
    new Date(2026, 2, 4, 19, 36).toISOString(),
  );
});

test('Hevy parser preserves entered units and warns about timed or distance sets', () => {
  const csv = buildHevyCsv([
    '"Conditioning","4 Mar 2026, 07:00","4 Mar 2026, 07:30","","Elliptical Trainer","","",1,"normal",100,,2.25,1800,',
  ]);

  const result = parseFile('workouts.csv', csv);
  const setRow = result.workouts?.exercises[0];

  assert.equal(result.error, undefined);
  assert.equal(setRow?.entered_unit, 'lb');
  assert.equal(setRow?.entered_weight, 100);
  assert.equal(setRow?.distance_unit, 'mi');
  assert.equal(setRow?.distance_value, 2.25);
  assert.ok(
    result.warnings?.some((warning) => warning.includes('preserve those values in set notes')),
  );
});

test('Hevy parser detects malformed CSV rows and reports the row number', () => {
  const csv = [
    '"title","start_time","end_time","description","exercise_title","superset_id","exercise_notes","set_index","set_type","weight_lbs","reps","distance_miles","duration_seconds","rpe"',
    '"Broken","4 Mar 2026, 19:36","4 Mar 2026, 20:36","","Bench Press (Barbell)","","",1,"normal",135,8,,,8',
    '"Broken","4 Mar 2026, 19:36","4 Mar 2026, 20:36","","Bench Press (Barbell)","","",2,"normal",135,8,,',
  ].join('\n');

  const result = parseFile('broken.csv', csv);

  assert.match(result.error ?? '', /Malformed CSV row 3/);
});

test('Hevy parser keeps repeated same-named exercises distinct by order within a workout', () => {
  const csv = buildHevyCsv([
    '"Push Pull","4 Mar 2026, 12:00","4 Mar 2026, 13:00","","Bench Press (Barbell)","","",1,"normal",135,8,,,8',
    '"Push Pull","4 Mar 2026, 12:00","4 Mar 2026, 13:00","","Bent Over Row (Barbell)","","",1,"normal",135,8,,,8',
    '"Push Pull","4 Mar 2026, 12:00","4 Mar 2026, 13:00","","Bench Press (Barbell)","","",1,"normal",155,6,,,9',
  ]);

  const result = parseFile('workouts.csv', csv);
  const workoutExercises = result.workouts?.exercises ?? [];

  assert.equal(result.error, undefined);
  assert.deepEqual(
    workoutExercises.map((row) => [row.exercise_name, row.exercise_order]),
    [
      ['Bench Press (Barbell)', 0],
      ['Bent Over Row (Barbell)', 1],
      ['Bench Press (Barbell)', 2],
    ],
  );
});

test('Hevy parser supports quoted multi-line fields from real Hevy exports', () => {
  const csv = buildHevyCsv([
    '"Legs","19 Jul 2025, 19:15","19 Jul 2025, 20:02","","Deadlift (Smith Machine)",,"Hammer strength starting weight 30lbs\nStanding on 2 plates\nEasing into deadlifting",0,"warmup",135,5,,,',
  ]);

  const result = parseFile('workouts.csv', csv);

  assert.equal(result.error, undefined);
  assert.equal(result.workouts?.exercises[0]?.exercise_notes.includes('Standing on 2 plates'), true);
});
