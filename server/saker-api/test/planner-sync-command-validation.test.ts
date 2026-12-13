import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ApiError } from '../src/errors.js';
import {
  validatePlannerCommand,
  type PlannerCommandInput,
  type PlannerEffect,
} from '../src/planner-sync-command-validation.js';

const realCommands = JSON.parse(
  readFileSync(
    new URL('./fixtures/p9b-planner-command-examples.json', import.meta.url),
    'utf8',
  ),
) as PlannerCommandInput[];
void test('every real Dart planner decision satisfies the API command contract', () => {
  assert.equal(realCommands.length, 13);
  const names = new Set<string>();
  for (const command of realCommands) {
    assert.doesNotThrow(() => validatePlannerCommand(command), command.command);
    names.add(command.command);
  }
  assert.equal(names.size, 10);
});

const id = (n: number) =>
  '01994561-1223-7444-8555-' + String(n).padStart(12, '0');
const effect = (
  type: PlannerEffect['entity_type'],
  n: number,
  deleted = false,
  base = 2,
): PlannerEffect => ({
  entity_type: type,
  entity_id: id(n),
  base_version: base,
  change_type: deleted ? 'delete' : 'upsert',
});
const example = (
  name: string,
  payload: Record<string, unknown>,
  effects: readonly PlannerEffect[],
): PlannerCommandInput => {
  const primary = effects[0];
  assert.ok(primary);
  return {
    command: name,
    entity_type: primary.entity_type,
    entity_id: primary.entity_id,
    base_version: primary.base_version,
    payload_version: 1,
    payload: { ...payload, expected_effects: effects },
  };
};
const start = '2026-03-08T01:30:00.123456-05:00';
const end = '2026-03-08T06:35:00.123456Z';
const cases = [
  example(
    'move_planned_workouts',
    { ids: [id(1), id(2)], target_date: '2026-03-09' },
    [effect('planned_workout', 1), effect('planned_workout', 2)],
  ),
  example(
    'swap_planned_workouts',
    {
      id_a: id(1),
      id_b: id(2),
      permanent: false,
      date_a: '2026-03-08',
      date_b: '2026-03-09',
    },
    [effect('planned_workout', 1), effect('planned_workout', 2)],
  ),
  example('set_planned_workout_skipped', { id: id(1), skipped: true }, [
    effect('planned_workout', 1),
    effect('workout', 2),
  ]),
  example(
    'complete_planned_workout',
    {
      requested_id: id(3),
      completed_workout_id: id(2),
      health_activity_id: null,
    },
    [
      effect('planned_workout', 1),
      effect('planned_workout', 3),
      effect('workout', 2),
    ],
  ),
  example('clear_planned_workout_completion', { id: id(1) }, [
    effect('planned_workout', 1),
    effect('workout', 2),
  ]),
  example('delete_planned_workouts', { ids: [id(1)] }, [
    effect('planned_workout', 1, true),
    effect('planned_workout', 3),
    effect('workout', 2),
  ]),
  example('set_planned_recovery_completed', { id: id(1), completed: true }, [
    effect('planned_recovery', 1),
  ]),
  example(
    'log_recovery_session',
    {
      session: {
        id: id(2),
        recovery_type: 'sauna',
        started_at: start,
        ended_at: end,
        source: 'timer_planned',
        notes: null,
        temperature_celsius: 70,
      },
      planned_recovery_session_id: id(1),
    },
    [effect('recovery_session', 2, false, 0), effect('planned_recovery', 1)],
  ),
  example(
    'log_recovery_session',
    { session: null, planned_recovery_session_id: id(1) },
    [effect('planned_recovery', 1)],
  ),
  example(
    'update_recovery_session',
    {
      id: id(2),
      started_at: start,
      ended_at: end,
      notes: 'edited',
      temperature_celsius: null,
    },
    [effect('recovery_session', 2), effect('planned_recovery', 1)],
  ),
  example('delete_recovery_session', { id: id(2) }, [
    effect('recovery_session', 2, true),
    effect('planned_recovery', 1),
  ]),
];
function invalid(action: () => unknown): void {
  assert.throws(
    action,
    (error: unknown) =>
      error instanceof ApiError && error.code === 'invalid_planner_command',
  );
}
for (const [index, command] of cases.entries()) {
  void test('bounded intent ' + String(index) + ': ' + command.command, () => {
    const before = structuredClone(command);
    assert.deepEqual(
      validatePlannerCommand(command),
      command.payload.expected_effects,
    );
    assert.deepEqual(command, before);
    invalid(() =>
      validatePlannerCommand({
        ...command,
        payload: { ...command.payload, user_id: id(999) },
      }),
    );
    invalid(() =>
      validatePlannerCommand({
        ...command,
        payload: { ...command.payload, expected_effects: [] },
      }),
    );
  });
}
function get(name: string): PlannerCommandInput {
  const value = cases.find((c) => c.command === name);
  assert.ok(value);
  return structuredClone(value);
}
void test('effects cannot substitute a workout, cross domains or omit the requested move', () => {
  const source = get('complete_planned_workout');
  const declared = source.payload.expected_effects as PlannerEffect[];
  for (const wrong of [
    declared.filter((e) => e.entity_type !== 'workout'),
    [...declared.slice(0, -1), effect('workout', 999)],
    [...declared, effect('planned_recovery', 999)],
    [...declared, effect('planned_workout', 1)],
    [...declared.slice(0, -1), effect('workout', 2, true)],
  ])
    invalid(() =>
      validatePlannerCommand({
        ...source,
        payload: { ...source.payload, expected_effects: wrong },
      }),
    );
  const move = get('move_planned_workouts');
  invalid(() =>
    validatePlannerCommand({
      ...move,
      payload: { ...move.payload, ids: [id(1), id(999)] },
    }),
  );
});
void test('recovery cannot edit source, accept backwards time, recreate a native UUID or delete its plan', () => {
  const update = get('update_recovery_session');
  invalid(() =>
    validatePlannerCommand({
      ...update,
      payload: { ...update.payload, source: 'manual_unscheduled' },
    }),
  );
  invalid(() =>
    validatePlannerCommand({
      ...update,
      payload: { ...update.payload, ended_at: start },
    }),
  );
  const created = get('log_recovery_session');
  invalid(() =>
    validatePlannerCommand({
      ...created,
      base_version: 2,
      payload: {
        ...created.payload,
        expected_effects: [
          effect('recovery_session', 2),
          effect('planned_recovery', 1),
        ],
      },
    }),
  );
  const deleted = get('delete_recovery_session');
  invalid(() =>
    validatePlannerCommand({
      ...deleted,
      payload: {
        ...deleted.payload,
        expected_effects: [
          effect('recovery_session', 2, true),
          effect('planned_recovery', 1, true),
        ],
      },
    }),
  );
});
