import { ApiError } from './errors.js';
import {
  nutritionRecordFields,
  nutritionSyncEntityTypes,
  type NutritionSyncEntityType,
} from './nutrition-sync-fields.js';
import { isOffsetTimestamp } from './validation.js';

export {
  nutritionSyncEntityTypes,
  type NutritionSyncEntityType,
} from './nutrition-sync-fields.js';
export interface NutritionEffect {
  readonly entity_type: NutritionSyncEntityType;
  readonly entity_id: string;
  readonly base_version: number;
  readonly change_type: 'upsert' | 'delete';
}
type ObjectValue = Record<string, unknown>;
type Rules = Readonly<Record<string, string>>;

export function isNutritionEntity(
  value: string,
): value is NutritionSyncEntityType {
  return (nutritionSyncEntityTypes as readonly string[]).includes(value);
}

/** The server independently derives the affected identity set from the typed
 * payload. PostgreSQL additionally checks the live dependency set and versions
 * before any mutation. Neither caller ownership nor legacy bigint IDs are input.
 */
export function validateNutritionCommand(command: {
  readonly entity_type: string;
  readonly entity_id: string;
  readonly command: string;
  readonly base_version: number;
  readonly payload_version: number;
  readonly payload: Readonly<Record<string, unknown>>;
}): readonly NutritionEffect[] {
  requireValue(
    command.payload_version === 1 && isNutritionEntity(command.entity_type),
  );
  const root = asObject(command.payload);
  const declared = readNutritionEffects(command);
  const expected = new Map<string, 'upsert' | 'delete'>();
  const add = (
    type: NutritionSyncEntityType,
    id: unknown,
    change: 'upsert' | 'delete' = 'upsert',
  ) => {
    requireValue(uuid(id));
    const key = `${type}:${id}`;
    requireValue(!expected.has(key));
    expected.set(key, change);
  };
  const primary = (type: NutritionSyncEntityType, id: unknown) => {
    requireValue(command.entity_type === type && id === command.entity_id);
  };
  const rootFields = (rules: Rules, optional: readonly string[] = []) =>
    fields(
      root,
      { ...rules, expected_effects: 'array' },
      Object.keys(rules)
        .filter((k) => !optional.includes(k))
        .concat('expected_effects'),
    );
  const record = (
    type: NutritionSyncEntityType,
    value: unknown,
    change: 'upsert' | 'delete' = 'upsert',
  ) => {
    const data = editable(type, value);
    add(type, data.id, change);
    return data;
  };
  const endFast = () => {
    if (root.end_fast === null) return;
    const value = asObject(root.end_fast);
    fields(value, { id: 'uuid', end_time: 'timestamp', base_version: 'base' });
    add('fasting_session', value.id);
    requireValue(
      declared.some(
        (e) =>
          e.entity_type === 'fasting_session' &&
          e.entity_id === value.id &&
          e.base_version === value.base_version,
      ),
    );
  };
  const refs = (
    field: string,
    type: NutritionSyncEntityType,
    change: 'upsert' | 'delete',
  ) => {
    for (const item of asArray(root[field])) {
      const value = asObject(item);
      fields(value, { id: 'uuid', base_version: 'base' });
      add(type, value.id, change);
      requireValue(
        declared.some(
          (e) =>
            e.entity_type === type &&
            e.entity_id === value.id &&
            e.base_version === value.base_version,
        ),
      );
    }
  };
  switch (command.command) {
    case 'log_food': {
      rootFields({
        apply_fasting: 'boolean',
        food: 'object',
        end_fast: 'object?',
      });
      const food = record('food_log', root.food);
      primary('food_log', food.id);
      endFast();
      requireValue(root.apply_fasting !== false || root.end_fast === null);
      break;
    }
    case 'update_food_log': {
      const {
        expected_effects: ignoredEffects,
        apply_fasting: fasting,
        ...food
      } = root;
      requireValue(typeof fasting === 'boolean');
      primary('food_log', record('food_log', food).id);
      break;
    }
    case 'replace_health_food_logs': {
      rootFields({ foods: 'array', deleted: 'array', end_fast: 'object?' });
      requireValue(
        command.entity_type === 'food_log' ||
          command.entity_type === 'fasting_session',
      );
      for (const food of asArray(root.foods)) record('food_log', food);
      for (const id of asArray(root.deleted)) add('food_log', id, 'delete');
      endFast();
      break;
    }
    case 'start_fast': {
      rootFields({ id: 'uuid', start_time: 'timestamp', goal_hours: 'number' });
      primary('fasting_session', root.id);
      add('fasting_session', root.id);
      break;
    }
    case 'end_fast':
    case 'update_fasting_session': {
      rootFields({
        id: 'uuid',
        start_time: 'timestamp',
        end_time: 'timestamp?',
        goal_hours: 'number',
      });
      primary('fasting_session', root.id);
      add('fasting_session', root.id);
      break;
    }
    case 'create_recipe':
    case 'update_recipe': {
      rootFields({ recipe: 'object' });
      const value = record('recipe', root.recipe);
      primary('recipe', value.id);
      break;
    }
    case 'create_custom_food':
    case 'update_custom_food': {
      rootFields({ custom_food: 'object' });
      const value = record('custom_food', root.custom_food);
      primary('custom_food', value.id);
      break;
    }
    case 'set_library_favorite': {
      rootFields({ favorite: 'object', is_favorite: 'boolean' });
      const value = record(
        'library_favorite',
        root.favorite,
        root.is_favorite ? 'upsert' : 'delete',
      );
      primary('library_favorite', value.id);
      break;
    }
    case 'delete_recipe':
      rootFields({ id: 'uuid', favorites: 'array' });
      primary('recipe', root.id);
      add('recipe', root.id, 'delete');
      refs('favorites', 'library_favorite', 'delete');
      break;
    case 'delete_custom_food':
      rootFields({
        id: 'uuid',
        favorites: 'array',
        clear_food_references: 'array',
      });
      primary('custom_food', root.id);
      add('custom_food', root.id, 'delete');
      refs('favorites', 'library_favorite', 'delete');
      refs('clear_food_references', 'food_log', 'upsert');
      break;
    case 'delete_food_log':
    case 'delete_fasting_session': {
      rootFields({ id: 'uuid' });
      const type =
        command.command === 'delete_food_log' ? 'food_log' : 'fasting_session';
      primary(type, root.id);
      add(type, root.id, 'delete');
      break;
    }
    case 'save_nutrition_goal': {
      rootFields(
        {
          plan: 'object',
          targets: 'array',
          deactivated: 'array',
          preferences: 'object',
        },
        ['preferences'],
      );
      const plan = record('nutrition_goal', root.plan);
      primary('nutrition_goal', plan.id);
      children('nutrition_target', root.targets, plan.id);
      for (const value of asArray(root.deactivated)) {
        const previous = record('nutrition_goal', value);
        requireValue(previous.is_active === false);
      }
      if (root.preferences !== undefined)
        record('nutrition_preferences', root.preferences);
      break;
    }
    case 'record_nutrition_checkin': {
      rootFields({ plan: 'object', targets: 'array', checkin: 'object' });
      const plan = record('nutrition_goal', root.plan);
      primary('nutrition_goal', plan.id);
      children('nutrition_target', root.targets, plan.id);
      const checkin = record('nutrition_checkin', root.checkin);
      requireValue(checkin.plan_id === plan.id);
      break;
    }
    case 'decide_effective_tdee': {
      rootFields({ preferences: 'object', plan: 'object' }, ['plan']);
      const value = record('nutrition_preferences', root.preferences);
      primary('nutrition_preferences', value.id);
      if (root.plan !== undefined) record('nutrition_goal', root.plan);
      break;
    }
    case 'set_nutrition_preferences': {
      rootFields({ preferences: 'object' });
      const value = record('nutrition_preferences', root.preferences);
      primary('nutrition_preferences', value.id);
      break;
    }
    case 'delete_nutrition_goal':
      rootFields({ id: 'uuid', checkins: 'array' });
      primary('nutrition_goal', root.id);
      add('nutrition_goal', root.id, 'delete');
      for (const id of asArray(root.checkins))
        add('nutrition_checkin', id, 'delete');
      break;
    case 'set_tdee_day_decision': {
      rootFields({ decision: 'object' });
      const value = record('tdee_day_decision', root.decision);
      primary('tdee_day_decision', value.id);
      break;
    }
    case 'clear_tdee_day_decision':
      rootFields({ id: 'uuid', excluded_date: 'date' });
      primary('tdee_day_decision', root.id);
      add('tdee_day_decision', root.id, 'delete');
      break;
    default:
      invalid();
  }
  requireValue(expected.size === declared.length);
  for (const effect of declared)
    requireValue(
      expected.get(`${effect.entity_type}:${effect.entity_id}`) ===
        effect.change_type,
    );
  return declared;
}

export function readNutritionEffects(command: {
  readonly entity_type: string;
  readonly entity_id: string;
  readonly base_version: number;
  readonly payload: Readonly<Record<string, unknown>>;
}): readonly NutritionEffect[] {
  const values = asArray(command.payload.expected_effects);
  requireValue(values.length > 0 && values.length <= 1000);
  const seen = new Set<string>();
  let primary = false;
  const result = values.map((item) => {
    const value = asObject(item);
    fields(value, {
      entity_type: 'string',
      entity_id: 'uuid',
      base_version: 'base',
      change_type: 'string',
    });
    requireValue(
      isNutritionEntity(value.entity_type as string) &&
        (value.change_type === 'upsert' || value.change_type === 'delete'),
    );
    const key = `${String(value.entity_type)}:${String(value.entity_id)}`;
    requireValue(!seen.has(key));
    seen.add(key);
    if (
      value.entity_type === command.entity_type &&
      value.entity_id === command.entity_id
    ) {
      requireValue(value.base_version === command.base_version);
      primary = true;
    }
    return Object.freeze(value) as unknown as NutritionEffect;
  });
  requireValue(primary);
  return Object.freeze(result);
}

function editable(type: string, value: unknown): ObjectValue {
  const data = asObject(value);
  const rules = { ...nutritionRecordFields[type] };
  for (const key of ['legacy_id', 'created_at', 'updated_at', 'targets'])
    Reflect.deleteProperty(rules, key);
  if (type === 'library_favorite') rules.barcode = 'null';
  // Optional numeric values may be omitted by a complete model serializer;
  // the database replacement writer treats omission as an explicit null.
  const required = Object.entries(rules)
    .filter(([, r]) => !r.endsWith('?'))
    .map(([key]) => key);
  fields(data, rules, required);
  if (type === 'recipe')
    children('recipe_ingredient', data.ingredients, data.id);
  if (type === 'food_log')
    for (const key of ['nutrition_per_100g', 'serving_nutrition'])
      if (data[key] != null) snapshot(data[key]);
  if (type === 'library_favorite')
    requireValue(
      (data.item_type === 'recipe' &&
        uuid(data.recipe_id) &&
        data.custom_food_id === null) ||
        (data.item_type === 'custom_food' &&
          uuid(data.custom_food_id) &&
          data.recipe_id === null),
    );
  return data;
}
function children(type: string, value: unknown, parent: unknown): void {
  const ids = new Set<string>();
  const positions = new Set<number>();
  for (const item of asArray(value)) {
    const child = editable(type, item);
    const id = child.id as string;
    requireValue(id !== parent && !ids.has(id));
    ids.add(id);
    requireValue(
      child[type === 'recipe_ingredient' ? 'recipe_id' : 'plan_id'] === parent,
    );
    if (type === 'nutrition_target') {
      const day = child.day_index as number;
      requireValue(!positions.has(day));
      positions.add(day);
    }
  }
}
function snapshot(value: unknown): void {
  const names = [
    'calories',
    'protein_g',
    'carbs_g',
    'fat_g',
    'fiber_g',
    'sugar_g',
    'added_sugar_g',
    'iron_g',
    'vitamin_d_g',
    'calcium_g',
    'magnesium_g',
    'potassium_g',
    'vitamin_b12_g',
  ];
  fields(
    asObject(value),
    Object.fromEntries(names.map((k) => [k, 'number?'])),
    [],
  );
}
function asObject(value: unknown): ObjectValue {
  requireValue(
    value !== null && typeof value === 'object' && !Array.isArray(value),
  );
  return value as ObjectValue;
}
function asArray(value: unknown): readonly unknown[] {
  requireValue(Array.isArray(value));
  return value;
}
function uuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      value,
    )
  );
}
function fields(
  value: ObjectValue,
  rules: Rules,
  required: readonly string[] = Object.keys(rules),
): void {
  requireValue(
    required.every((k) => Object.hasOwn(value, k)) &&
      Object.keys(value).every((k) => Object.hasOwn(rules, k)),
  );
  for (const [key, item] of Object.entries(value)) {
    let rule = rules[key];
    requireValue(rule !== undefined);
    if (rule.endsWith('?')) {
      if (item === null) continue;
      rule = rule.slice(0, -1);
    }
    let valid = false;
    switch (rule) {
      case 'string':
        valid = typeof item === 'string';
        break;
      case 'uuid':
        valid = uuid(item);
        break;
      case 'number':
        valid = typeof item === 'number' && Number.isFinite(item);
        break;
      case 'integer':
      case 'positive':
      case 'base':
        valid =
          typeof item === 'number' &&
          Number.isSafeInteger(item) &&
          (rule === 'integer' ||
            (rule === 'positive'
              ? item > 0
              : item >= 0 && item < Number.MAX_SAFE_INTEGER));
        break;
      case 'boolean':
        valid = typeof item === 'boolean';
        break;
      case 'object':
        valid =
          item !== null && typeof item === 'object' && !Array.isArray(item);
        break;
      case 'array':
        valid = Array.isArray(item);
        break;
      case 'null':
        valid = item === null;
        break;
      case 'timestamp':
        valid = isOffsetTimestamp(item);
        break;
      case 'date':
        valid =
          typeof item === 'string' &&
          /^\d{4}-\d{2}-\d{2}$/u.test(item) &&
          isOffsetTimestamp(item + 'T00:00:00Z');
        break;
      case 'time':
        valid =
          typeof item === 'string' &&
          (/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?$/u.test(item) ||
            item === '24:00:00');
        break;
    }
    requireValue(valid);
  }
}
function requireValue(condition: boolean): asserts condition {
  if (!condition) invalid();
}
function invalid(): never {
  throw new ApiError(
    400,
    'invalid_nutrition_command',
    'permanent_request',
    'Invalid nutrition command or effect preconditions.',
  );
}

/** Canonical replies retain complete legacy provenance and nullable values.
 * Missing fields are corrupt evidence, even when omission is valid on input.
 */
export function assertNutritionCanonicalRecord(
  type: NutritionSyncEntityType,
  id: string,
  version: number,
  value: unknown,
): void {
  try {
    const record = asObject(value);
    fields(record, {
      sync_id: 'uuid',
      server_version: 'positive',
      payload_version: 'positive',
      entity_type: 'string',
      data: 'object',
    });
    requireValue(
      record.sync_id === id &&
        record.server_version === version &&
        record.payload_version === 1 &&
        record.entity_type === type,
    );
    const data = asObject(record.data);
    fields(data, recordRules(type));
    requireValue(data.id === id);
    if (type === 'recipe' || type === 'nutrition_goal') {
      const childType =
        type === 'recipe' ? 'recipe_ingredient' : 'nutrition_target';
      const parentKey = type === 'recipe' ? 'recipe_id' : 'plan_id';
      const identities = new Set<string>([id]);
      const legacy = new Set<unknown>();
      const days = new Set<unknown>();
      for (const value of asArray(
        data[type === 'recipe' ? 'ingredients' : 'targets'],
      )) {
        const child = asObject(value);
        fields(child, recordRules(childType));
        requireValue(
          child[parentKey] === id &&
            uuid(child.id) &&
            !identities.has(child.id) &&
            !legacy.has(child.legacy_id),
        );
        identities.add(child.id);
        legacy.add(child.legacy_id);
        if (childType === 'nutrition_target') {
          requireValue(!days.has(child.day_index));
          days.add(child.day_index);
        }
      }
    } else if (type === 'food_log') {
      for (const key of ['nutrition_per_100g', 'serving_nutrition']) {
        if (data[key] !== null) snapshot(data[key]);
      }
    } else if (type === 'fasting_session') {
      requireValue(
        data.legacy_id === id &&
          typeof data.goal_hours === 'number' &&
          data.goal_hours > 0 &&
          data.goal_hours <= 168,
      );
      requireValue(
        data.ended_reason === null ||
          ['manual', 'food_log', 'health_sync'].includes(
            data.ended_reason as string,
          ),
      );
      // SQL and Dart preserve microseconds. Avoid Date.parse's millisecond
      // truncation when checking two endpoints within the same millisecond.
      if (data.end_time !== null)
        requireValue(
          timestampMicros(data.end_time as string) >
            timestampMicros(data.start_time as string),
        );
    } else if (type === 'library_favorite') {
      requireValue(
        (data.item_type === 'recipe' &&
          data.recipe_id !== null &&
          data.custom_food_id === null) ||
          (data.item_type === 'custom_food' &&
            data.custom_food_id !== null &&
            data.recipe_id === null),
      );
    }
  } catch {
    throw new RangeError('Invalid canonical nutrition record.');
  }
}
function timestampMicros(value: string): bigint {
  const fraction = /\.(\d+)(?:[zZ]|[+-]\d{2}:\d{2})$/u.exec(value)?.[1] ?? '';
  return (
    BigInt(Date.parse(value)) * 1000n +
    BigInt(fraction.padEnd(6, '0').slice(3, 6))
  );
}

function recordRules(type: string): Rules {
  const rules = nutritionRecordFields[type];
  requireValue(rules !== undefined);
  return rules;
}
