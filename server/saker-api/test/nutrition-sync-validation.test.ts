import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ApiError } from '../src/errors.js';
import {
  validateNutritionCommand,
  type NutritionEffect,
} from '../src/nutrition-sync-validation.js';

// Captured from the real Drift repositories and canonical identity projection.
// These examples include secondary effects, retained nulls and stable children.
const examples = JSON.parse(
  readFileSync(
    new URL('./fixtures/p9a-nutrition-command-examples.json', import.meta.url),
    'utf8',
  ),
) as Parameters<typeof validateNutritionCommand>[0][];
const clone = (name: string) =>
  structuredClone(present(examples.find((c) => c.command === name)));
const invalid = (action: () => unknown) =>
  assert.throws(
    action,
    (error: unknown) =>
      error instanceof ApiError && error.code === 'invalid_nutrition_command',
  );

for (const [index, example] of examples.entries()) {
  void test(`actual Drift ${example.command} example ${String(index)} is accepted without mutation`, () => {
    const before = structuredClone(example);
    const result = validateNutritionCommand(example);
    assert.deepEqual(example, before);
    assert.deepEqual(result, example.payload.expected_effects);
  });
}
void test('removing or adding secondary effects cannot change the atomic mutation set', () => {
  for (const name of [
    'delete_custom_food',
    'save_nutrition_goal',
    'record_nutrition_checkin',
  ]) {
    const command = clone(name);
    const effects = command.payload.expected_effects as NutritionEffect[];
    assert.ok(effects.length > 1);
    effects.pop();
    invalid(() => validateNutritionCommand(command));
    const extra = clone(name);
    (extra.payload.expected_effects as NutritionEffect[]).push({
      entity_type: 'food_log',
      entity_id: '11111111-2222-4333-8444-555555555999',
      base_version: 0,
      change_type: 'delete',
    });
    invalid(() => validateNutritionCommand(extra));
  }
});
void test('a delete-custom-food command must preserve dependent meals', () => {
  const command = clone('delete_custom_food');
  const effects = command.payload.expected_effects as {
    entity_type: string;
    change_type: string;
  }[];
  const meal = present(effects.find((e) => e.entity_type === 'food_log'));
  assert.equal(meal.change_type, 'upsert');
  meal.change_type = 'delete';
  invalid(() => validateNutritionCommand(command));
});
void test('secondary reference versions are checked against the frozen effect manifest', () => {
  const command = clone('delete_custom_food');
  present(
    (command.payload.clear_food_references as { base_version: number }[])[0],
  ).base_version = 99;
  invalid(() => validateNutritionCommand(command));
});
void test('legacy IDs and ownership never enter editable recipe children', () => {
  for (const key of ['user_id', 'legacy_id', 'local_id', 'server_version']) {
    const command = clone('create_recipe');
    const children = (
      command.payload.recipe as { ingredients: Record<string, unknown>[] }
    ).ingredients;
    present(children[0])[key] = key.includes('id')
      ? '11111111-2222-4333-8444-555555555999'
      : 1;
    invalid(() => validateNutritionCommand(command));
  }
});
void test('recipe children cannot be borrowed from a different aggregate', () => {
  const command = clone('create_recipe');
  const children = (
    command.payload.recipe as { ingredients: Record<string, unknown>[] }
  ).ingredients;
  present(children[0]).recipe_id = '11111111-2222-4333-8444-555555555999';
  invalid(() => validateNutritionCommand(command));
});
void test('derived TDEE presentation is excluded from canonical preferences', () => {
  const command = clone('decide_effective_tdee');
  (command.payload.preferences as Record<string, unknown>).latest_tdee_kcal =
    2200;
  invalid(() => validateNutritionCommand(command));
});
void test('wrong primary identities and unsupported commands fail closed', () => {
  const command = clone('log_food');
  invalid(() =>
    validateNutritionCommand({
      ...command,
      entity_id: '11111111-2222-4333-8444-555555555999',
    }),
  );
  invalid(() =>
    validateNutritionCommand({ ...command, command: 'bulk_delete_nutrition' }),
  );
  invalid(() => validateNutritionCommand({ ...command, payload_version: 2 }));
});

function present<T>(value: T | undefined): T {
  assert.ok(value !== undefined);
  return value;
}
