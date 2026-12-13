import test from 'node:test';
import assert from 'node:assert/strict';

const { loadCompletedPlannerActivities } = await import('../../builder/completedActivities.ts');

interface FakeRow {
  id?: number | string;
  [key: string]: any;
}

class FakeQuery {
  private filters: Array<{ type: 'eq' | 'gte' | 'in'; column: string; value: any }> = [];
  private orderColumn: string | null = null;
  private orderAscending = true;
  private rowLimit: number | null = null;

  constructor(private readonly rows: FakeRow[]) {}

  select() {
    return this;
  }

  eq(column: string, value: any) {
    this.filters.push({ type: 'eq', column, value });
    return this;
  }

  gte(column: string, value: any) {
    this.filters.push({ type: 'gte', column, value });
    return this;
  }

  in(column: string, value: any[]) {
    this.filters.push({ type: 'in', column, value });
    return this;
  }

  order(column: string, options?: { ascending?: boolean }) {
    this.orderColumn = column;
    this.orderAscending = options?.ascending !== false;
    return this;
  }

  limit(value: number) {
    this.rowLimit = value;
    return this;
  }

  then(resolve: (value: any) => any, reject?: (reason: any) => any) {
    try {
      return Promise.resolve(resolve(this.execute()));
    } catch (error) {
      return reject ? Promise.resolve(reject(error)) : Promise.reject(error);
    }
  }

  private execute() {
    let matchedRows = this.rows.filter((row) =>
      this.filters.every((filter) => {
        if (filter.type === 'eq') {
          return row[filter.column] === filter.value;
        }
        if (filter.type === 'in') {
          return filter.value.includes(row[filter.column]);
        }
        return String(row[filter.column] ?? '') >= String(filter.value);
      }),
    );

    if (this.orderColumn) {
      const column = this.orderColumn;
      const direction = this.orderAscending ? 1 : -1;
      matchedRows = [...matchedRows].sort((left, right) =>
        String(left[column] ?? '').localeCompare(String(right[column] ?? '')) * direction,
      );
    }

    if (this.rowLimit != null) {
      matchedRows = matchedRows.slice(0, this.rowLimit);
    }

    return { data: matchedRows.map((row) => ({ ...row })), error: null };
  }
}

class FakeSupabase {
  constructor(private readonly tables: Record<string, FakeRow[]>) {}

  from(table: string) {
    return new FakeQuery(this.tables[table] ?? []);
  }
}

test('loadCompletedPlannerActivities normalizes completed workouts and health activities', async () => {
  const client = new FakeSupabase({
    workout_sessions: [
      {
        id: 1,
        user_id: 'user-1',
        status: 'completed',
        planned_workout_id: 41,
        started_from_plan_session_id: 500,
        started_at: '2026-04-10T14:00:00.000Z',
        completed_at: '2026-04-10T15:00:00.000Z',
        session_type_label: 'Strength: Full Body',
        start_snapshot: { display: { name: 'Upper Strength' }, sessionTypeLabel: 'Strength: Full Body' },
        summary: { calories: 240 },
      },
      {
        id: 2,
        user_id: 'user-1',
        status: 'completed',
        completed_at: '2026-04-09T12:00:00.000Z',
        session_type_label: 'Cardio: Bike',
      },
    ],
    workouts: [
      {
        id: 'lift-1',
        user_id: 'user-1',
        planned_workout_id: 42,
        name: 'Push Lift',
        logged_at: '2026-04-12T13:00:00.000Z',
        duration_seconds: 3600,
        notes: 'Felt strong.',
      },
    ],
    planned_workouts: [
      {
        id: 42,
        user_id: 'user-1',
        plan_session_id: 501,
        completed_workout_id: 'lift-1',
      },
      {
        id: 43,
        user_id: 'user-1',
        plan_session_id: 502,
        completed_health_activity_id: 'run-1',
      },
    ],
    workout_exercises: [
      {
        id: 'workout-exercise-1',
        workout_id: 'lift-1',
        user_id: 'user-1',
        exercise_id: 'bench-press',
        order_index: 0,
        notes: 'Paused reps',
      },
    ],
    exercise_sets: [
      {
        workout_exercise_id: 'workout-exercise-1',
        set_number: 1,
        reps: 5,
        weight_kg: 100,
        rpe: 8,
        is_completed: true,
        set_type: 'working',
        logged_at: '2026-04-12T13:10:00.000Z',
      },
    ],
    exercises: [
      {
        id: 'bench-press',
        canonical_name: 'Bench Press',
        variation: 'Base',
        equipment: 'Barbell',
      },
    ],
    health_activities: [
      {
        id: 'run-1',
        user_id: 'user-1',
        activity_type: 'run',
        name: 'Easy Run',
        start_time: '2026-04-11T13:00:00.000Z',
        duration_seconds: 1800,
        distance_m: 5000,
        calories: 350,
        avg_hr: 145,
      },
      {
        id: 'sauna-1',
        user_id: 'user-1',
        activity_type: 'sauna',
        name: 'Sauna',
        start_time: '2026-04-13T13:00:00.000Z',
        duration_seconds: 1200,
      },
      {
        id: 'old-run',
        user_id: 'user-1',
        activity_type: 'run',
        name: 'Old Run',
        start_time: '2026-04-08T13:00:00.000Z',
      },
    ],
  });

  const activities = await loadCompletedPlannerActivities({
    client,
    userId: 'user-1',
    lookbackDate: '2026-04-10',
    timeZone: 'UTC',
  });

  assert.deepEqual(activities.map((activity: any) => activity.id), ['workout:1', 'health:run-1', 'logged-workout:lift-1', 'health:sauna-1']);
  assert.equal(activities[0].title, 'Upper Strength');
  assert.equal(activities[0].durationMinutes, 60);
  assert.equal(activities[0].caloriesKcal, 240);
  assert.equal(activities[0].plannedWorkoutId, 41);
  assert.equal(activities[0].planSessionId, 500);
  assert.equal(activities[1].title, 'Easy Run');
  assert.equal(activities[1].durationMinutes, 30);
  assert.equal(activities[1].distanceMeters, 5000);
  assert.equal(activities[1].avgHrBpm, 145);
  assert.equal(activities[2].source, 'logged_workout');
  assert.equal(activities[2].plannedWorkoutId, 42);
  assert.equal(activities[2].planSessionId, 501);
  assert.equal(activities[2].activityType, 'strength');
  assert.equal(activities[2].details.notes, 'Felt strong.');
  assert.equal(activities[2].details.exercises[0]?.name, 'Bench Press');
  assert.equal(activities[2].details.exercises[0]?.sets[0]?.reps, 5);
  assert.equal(activities[2].details.exercises[0]?.sets[0]?.weightKg, 100);
  assert.equal(activities[3].activityType, 'sauna');
  assert.equal(activities[1].plannedWorkoutId, 43);
  assert.equal(activities[1].planSessionId, 502);
});

test('loadCompletedPlannerActivities filters by local calendar date for both sources', async () => {
  const client = new FakeSupabase({
    workout_sessions: [
      {
        id: 'too-early-workout',
        user_id: 'user-1',
        status: 'completed',
        completed_at: '2026-04-10T06:30:00.000Z',
        session_type_label: 'Strength',
      },
      {
        id: 'included-workout',
        user_id: 'user-1',
        status: 'completed',
        completed_at: '2026-04-10T07:30:00.000Z',
        session_type_label: 'Strength',
      },
    ],
    health_activities: [
      {
        id: 'too-early-health',
        user_id: 'user-1',
        activity_type: 'run',
        start_time: '2026-04-10T06:59:00.000Z',
      },
      {
        id: 'included-health',
        user_id: 'user-1',
        activity_type: 'run',
        start_time: '2026-04-10T07:45:00.000Z',
      },
    ],
  });

  const activities = await loadCompletedPlannerActivities({
    client,
    userId: 'user-1',
    lookbackDate: '2026-04-10',
    timeZone: 'America/Los_Angeles',
  });

  assert.deepEqual(activities.map((activity: any) => activity.id), [
    'workout:included-workout',
    'health:included-health',
  ]);
  assert.deepEqual(activities.map((activity: any) => activity.date), ['2026-04-10', '2026-04-10']);
});
