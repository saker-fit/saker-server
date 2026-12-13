import { ApiError } from './errors.js';
import { nutritionRecordFields } from './nutrition-fields.js';
import type { SyncCommand } from './protocol.js';

export const nutritionEntityTypes = [
  'food_log',
  'fasting_session',
  'recipe',
  'custom_food',
  'library_favorite',
  'nutrition_goal',
  'nutrition_checkin',
  'nutrition_preferences',
  'tdee_day_decision',
] as const;
export function isNutritionEntity(value: string): boolean {
  return (nutritionEntityTypes as readonly string[]).includes(value);
}
type JsonObject = Record<string, unknown>;
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const required: Record<string, readonly string[]> = {
  food_log: [
    'id',
    'food_name',
    'calories',
    'protein_g',
    'carbs_g',
    'fat_g',
    'quantity',
    'quantity_unit',
    'log_source',
    'logged_at',
  ],
  custom_food: ['id', 'food_name', 'calories', 'protein_g', 'carbs_g', 'fat_g'],
  recipe: ['id', 'name', 'servings', 'ingredients'],
  recipe_ingredient: [
    'id',
    'recipe_id',
    'food_name',
    'calories',
    'protein_g',
    'carbs_g',
    'fat_g',
    'quantity',
    'quantity_unit',
    'sort_order',
  ],
  fasting_session: ['id'],
  library_favorite: ['id', 'item_type'],
  nutrition_goal: [
    'id',
    'mode',
    'goal_direction',
    'goal_pace',
    'is_active',
    'checkin_time_local',
    'timezone',
  ],
  nutrition_goal_target: ['id', 'plan_id', 'day_index'],
  nutrition_checkin: [
    'id',
    'plan_id',
    'week_start',
    'week_end',
    'adherence_pct',
    'calorie_adjustment_kcal',
    'applied',
    'summary',
  ],
  nutrition_preferences: ['id', 'follow_builder_plan'],
  tdee_day_decision: ['id', 'excluded_date', 'decision'],
};

/** Validate the original private intent and its complete conditional closure.
 * This grants no public/federation authority and never accepts local aliases. */
export function validateNutritionCommand(
  command: SyncCommand,
  timestamp: (value: unknown) => boolean,
): void {
  if (command.payload_version !== 1 || !isNutritionEntity(command.entity_type))
    fail();
  const payload = object(command.payload);
  exact(payload, ['intent', 'effects']);
  const intent = object(payload.intent);
  const effects = list(payload.effects).map(object);
  if (effects.length < 1 || effects.length > 200) fail();
  const seen = new Set<string>();
  for (const e of effects) {
    exact(e, ['entity_type', 'entity_id', 'base_version']);
    if (
      typeof e.entity_type !== 'string' ||
      !isNutritionEntity(e.entity_type) ||
      !Number.isSafeInteger(e.base_version) ||
      (e.base_version as number) < 0
    )
      fail();
    identity(e.entity_id);
    const key = e.entity_type + ':' + e.entity_id;
    if (seen.has(key)) fail();
    seen.add(key);
  }
  const first = effects[0];
  if (
    first?.entity_type !== command.entity_type ||
    first.entity_id !== command.entity_id ||
    first.base_version !== command.base_version
  )
    fail();
  const declared = new Set<string>();
  const effect = (type: string, id: unknown) => {
    identity(id);
    const key = type + ':' + id;
    if (!seen.has(key) || declared.has(key)) fail();
    declared.add(key);
  };
  const primary = (type: string, id: unknown) => {
    if (command.entity_type !== type || command.entity_id !== id) fail();
    effect(type, id);
  };
  const record = (type: string, value: unknown): JsonObject => {
    const row = object(value),
      spec = nutritionRecordFields[type];
    if (spec === undefined) fail();
    for (const key of required[type] ?? [])
      if (!(key in row) || row[key] === null) fail();
    for (const [key, val] of Object.entries(row)) {
      const kind = spec[key];
      if (kind === undefined) fail();
      if (val === null) continue;
      switch (kind) {
        case 'uuid':
          identity(val);
          break;
        case 'number':
          if (
            typeof val !== 'number' ||
            !Number.isFinite(val) ||
            Math.abs(val) > Number.MAX_SAFE_INTEGER
          )
            fail();
          break;
        case 'boolean':
          if (typeof val !== 'boolean') fail();
          break;
        case 'timestamp':
          if (!timestamp(val)) fail();
          break;
        case 'date':
          date(val);
          break;
        case 'string':
          if (typeof val !== 'string' || val.length > 16384) fail();
          break;
        case 'nutrients':
          for (const [nutrient, amount] of Object.entries(object(val))) {
            if (
              !(nutrient === 'calories' || nutrient.endsWith('_g')) ||
              nutritionRecordFields.food_log?.[nutrient] !== 'number' ||
              typeof amount !== 'number' ||
              !Number.isFinite(amount) ||
              amount < 0
            )
              fail();
          }
          break;
        case 'ingredients':
          for (const child of list(val)) record('recipe_ingredient', child);
          break;
        case 'targets':
          for (const child of list(val)) record('nutrition_goal_target', child);
          break;
        default:
          fail();
      }
    }
    for (const key of [
      'calories',
      'protein_g',
      'carbs_g',
      'fat_g',
      'fiber_g',
      'quantity',
      'servings',
      'goal_hours',
    ]) {
      const val = row[key];
      if (
        typeof val === 'number' &&
        (val < 0 ||
          (['quantity', 'servings', 'goal_hours'].includes(key) && val === 0))
      )
        fail();
    }
    if (
      (typeof row.calories === 'number' && row.calories > 10000) ||
      (typeof row.quantity === 'number' && row.quantity > 1000) ||
      (typeof row.goal_hours === 'number' && row.goal_hours > 168)
    )
      fail();
    for (const key of ['protein_g', 'carbs_g', 'fat_g'])
      if (typeof row[key] === 'number' && row[key] > 1000) fail();
    for (const key of [
      'day_index',
      'sort_order',
      'calorie_adjustment_kcal',
      'checkin_interval_days',
      'calorie_target',
      'prep_time_minutes',
      'cook_time_minutes',
    ])
      if (row[key] != null && !Number.isSafeInteger(row[key])) fail();
    if (
      (typeof row.day_index === 'number' && row.day_index < 0) ||
      (typeof row.checkin_interval_days === 'number' &&
        row.checkin_interval_days <= 0)
    )
      fail();
    if (
      row.food_name !== undefined &&
      (typeof row.food_name !== 'string' ||
        row.food_name.length < 1 ||
        row.food_name.length > 200)
    )
      fail();
    if (type === 'nutrition_goal') {
      if (
        ![
          'manual',
          'coached',
          'collaborative',
          'builder_static',
          'builder_dynamic',
        ].includes(row.mode as string) ||
        !['cut', 'maintain', 'gain'].includes(row.goal_direction as string) ||
        !['conservative', 'moderate', 'aggressive'].includes(
          row.goal_pace as string,
        ) ||
        typeof row.checkin_time_local !== 'string' ||
        !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/.test(
          row.checkin_time_local,
        )
      )
        fail();
    }
    if (
      type === 'tdee_day_decision' &&
      !['include', 'exclude'].includes(row.decision as string)
    )
      fail();
    if (
      type === 'library_favorite' &&
      !(
        (row.item_type === 'recipe' &&
          row.recipe_id != null &&
          row.custom_food_id == null) ||
        (row.item_type === 'custom_food' &&
          row.custom_food_id != null &&
          row.recipe_id == null)
      )
    )
      fail();
    return row;
  };
  const children = (kind: string, value: unknown, parent: unknown) => {
    const ids = new Set<string>();
    for (const child of list(value)) {
      const row = record(kind, child);
      const id = row.id as string;
      if (
        ids.has(id) ||
        row[kind === 'recipe_ingredient' ? 'recipe_id' : 'plan_id'] !== parent
      )
        fail();
      ids.add(id);
    }
  };
  const endFast = (value: unknown) => {
    if (value === null) return;
    const row = record('fasting_session', value);
    if (!timestamp(row.end_time)) fail();
    effect('fasting_session', row.id);
  };
  const roots = (type: string, value: unknown) => {
    for (const id of list(value)) effect(type, id);
  };
  const meal = (value: unknown) => {
    const row = record('food_log', value);
    effect('food_log', row.id);
    return row;
  };
  const goal = (value: unknown) => {
    const row = record('nutrition_goal', value);
    effect('nutrition_goal', row.id);
    return row;
  };
  const prefs = (value: unknown) => {
    if (value === null) return;
    const row = record('nutrition_preferences', value);
    effect('nutrition_preferences', row.id);
  };
  switch (command.command) {
    case 'log_food': {
      exact(intent, ['food', 'apply_fasting', 'end_fast']);
      boolean(intent.apply_fasting);
      const row = meal(intent.food);
      if (command.entity_type !== 'food_log' || command.entity_id !== row.id)
        fail();
      endFast(intent.end_fast);
      break;
    }
    case 'update_food_log': {
      exact(intent, ['food', 'apply_fasting']);
      boolean(intent.apply_fasting);
      const row = record('food_log', intent.food);
      primary('food_log', row.id);
      break;
    }
    case 'delete_food_log':
      exact(intent, ['id']);
      primary('food_log', intent.id);
      break;
    case 'start_fast':
      exact(intent, ['id', 'start_time', 'goal_hours']);
      record('fasting_session', intent);
      if (
        !timestamp(intent.start_time) ||
        typeof intent.goal_hours !== 'number'
      )
        fail();
      primary('fasting_session', intent.id);
      break;
    case 'end_fast':
    case 'update_fasting_session':
      exact(intent, ['id', 'start_time', 'end_time', 'goal_hours']);
      record('fasting_session', intent);
      if (
        !timestamp(intent.start_time) ||
        typeof intent.goal_hours !== 'number' ||
        (command.command === 'end_fast' && intent.end_time === null)
      )
        fail();
      primary('fasting_session', intent.id);
      break;
    case 'delete_fasting_session':
      exact(intent, ['id']);
      primary('fasting_session', intent.id);
      break;
    case 'replace_health_food_logs':
      exact(intent, ['foods', 'deleted', 'end_fast']);
      for (const food of list(intent.foods)) meal(food);
      roots('food_log', intent.deleted);
      endFast(intent.end_fast);
      break;
    case 'ingest_device_foods': {
      exact(intent, [
        'foods',
        'end_fast',
        'apply_fasting',
        'device_identities',
      ]);
      boolean(intent.apply_fasting);
      const foods = list(intent.foods).map(meal);
      const native = list(intent.device_identities).map(object);
      if (native.length !== foods.length) fail();
      const keys = new Set<string>(),
        ids = new Set<string>();
      for (const value of native) {
        exact(value, [
          'food_id',
          'provider',
          'origin',
          'record_id',
          'provenance',
        ]);
        identity(value.food_id);
        if (
          !['health_connect', 'apple_health'].includes(value.provider as string)
        )
          fail();
        for (const key of ['origin', 'record_id'])
          if (
            typeof value[key] !== 'string' ||
            value[key].length < 1 ||
            value[key].length > 512 ||
            value[key] !== value[key].trim()
          )
            fail();
        const key = JSON.stringify([
          value.provider,
          value.origin,
          value.record_id,
        ]);
        if (keys.has(key) || ids.has(value.food_id)) fail();
        keys.add(key);
        ids.add(value.food_id);
        const food = foods.find((r) => r.id === value.food_id);
        if (food?.log_source !== value.provider) fail();
        const provenance = object(value.provenance);
        for (const [key, val] of Object.entries(provenance)) {
          if (
            !['source_name', 'recording_method', 'meal_type'].includes(key) ||
            typeof val !== 'string' ||
            val.length > 512
          )
            fail();
        }
        if (
          provenance.recording_method != null &&
          !['unknown', 'active', 'automatic', 'manual'].includes(
            provenance.recording_method as string,
          )
        )
          fail();
      }
      endFast(intent.end_fast);
      break;
    }
    case 'create_recipe':
    case 'update_recipe': {
      exact(intent, ['recipe']);
      const row = record('recipe', intent.recipe);
      children('recipe_ingredient', row.ingredients, row.id);
      primary('recipe', row.id);
      break;
    }
    case 'delete_recipe':
      exact(intent, ['id', 'favorites']);
      primary('recipe', intent.id);
      roots('library_favorite', intent.favorites);
      break;
    case 'create_custom_food':
    case 'update_custom_food': {
      exact(intent, ['custom_food']);
      const row = record('custom_food', intent.custom_food);
      primary('custom_food', row.id);
      break;
    }
    case 'delete_custom_food':
      exact(intent, ['id', 'clear_food_references', 'favorites']);
      primary('custom_food', intent.id);
      roots('food_log', intent.clear_food_references);
      roots('library_favorite', intent.favorites);
      break;
    case 'set_library_favorite': {
      exact(intent, ['favorite', 'is_favorite']);
      boolean(intent.is_favorite);
      const row = record('library_favorite', intent.favorite);
      primary('library_favorite', row.id);
      break;
    }
    case 'save_nutrition_goal': {
      exact(intent, ['plan', 'targets', 'deactivated', 'preferences']);
      const row = goal(intent.plan);
      if (
        command.entity_type !== 'nutrition_goal' ||
        command.entity_id !== row.id
      )
        fail();
      children('nutrition_goal_target', intent.targets, row.id);
      roots('nutrition_goal', intent.deactivated);
      prefs(intent.preferences);
      break;
    }
    case 'delete_nutrition_goal':
      exact(intent, ['id', 'checkins']);
      primary('nutrition_goal', intent.id);
      roots('nutrition_checkin', intent.checkins);
      break;
    case 'set_nutrition_preferences': {
      exact(intent, ['preferences']);
      const row = record('nutrition_preferences', intent.preferences);
      primary('nutrition_preferences', row.id);
      break;
    }
    case 'decide_effective_tdee':
      exact(intent, ['preferences', 'plan']);
      prefs(intent.preferences);
      if (
        command.entity_type !== 'nutrition_preferences' ||
        object(intent.preferences).id !== command.entity_id
      )
        fail();
      if (intent.plan !== null) goal(intent.plan);
      break;
    case 'record_nutrition_checkin': {
      exact(intent, ['plan', 'targets', 'checkin']);
      const plan = goal(intent.plan);
      const checkin = record('nutrition_checkin', intent.checkin);
      effect('nutrition_checkin', checkin.id);
      if (
        command.entity_type !== 'nutrition_goal' ||
        command.entity_id !== plan.id ||
        checkin.plan_id !== plan.id
      )
        fail();
      children('nutrition_goal_target', intent.targets, plan.id);
      break;
    }
    case 'set_tdee_day_decision': {
      exact(intent, ['decision']);
      const row = record('tdee_day_decision', intent.decision);
      primary('tdee_day_decision', row.id);
      break;
    }
    case 'clear_tdee_day_decision':
      exact(intent, ['id', 'excluded_date']);
      date(intent.excluded_date);
      primary('tdee_day_decision', intent.id);
      break;
    default:
      fail();
  }
  if (declared.size !== seen.size) fail();
}
function object(value: unknown): JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    fail();
  return value as JsonObject;
}
function list(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length > 200) fail();
  return value as unknown[];
}
function exact(value: JsonObject, keys: readonly string[]): void {
  if (
    Object.keys(value).length !== keys.length ||
    keys.some((k) => !(k in value))
  )
    fail();
}
function identity(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !uuid.test(value)) fail();
}
function boolean(value: unknown): void {
  if (typeof value !== 'boolean') fail();
}
function date(value: unknown): void {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail();
  const time = new Date(value + 'T00:00:00Z');
  if (
    !Number.isFinite(time.getTime()) ||
    time.toISOString().slice(0, 10) !== value
  )
    fail();
}
function fail(): never {
  throw new ApiError(
    400,
    'invalid_nutrition_command',
    'permanent_request',
    'The private nutrition command or its conditional effects are invalid.',
  );
}
