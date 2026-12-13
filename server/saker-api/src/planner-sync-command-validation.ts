import { ApiError } from './errors.js';
import {
  assertPlannerFields as fields,
  isPlannerUuid as uuid,
  hasPositivePlannerInterval,
} from './planner-sync-validation.js';

export interface PlannerEffect {
  readonly entity_type:
    'planned_workout' | 'planned_recovery' | 'recovery_session' | 'workout';
  readonly entity_id: string;
  readonly base_version: number;
  readonly change_type: 'upsert' | 'delete';
}
export interface PlannerCommandInput {
  readonly entity_type: string;
  readonly entity_id: string;
  readonly command: string;
  readonly base_version: number;
  readonly payload_version: number;
  readonly payload: Readonly<Record<string, unknown>>;
}
const effectTypes = [
  'planned_workout',
  'planned_recovery',
  'recovery_session',
  'workout',
];
type JsonObject = Record<string, unknown>;

export function readPlannerEffects(
  command: PlannerCommandInput,
): readonly PlannerEffect[] {
  try {
    requireValue(
      command.payload_version === 1 &&
        effectTypes.includes(command.entity_type) &&
        command.entity_type !== 'workout',
    );
    const values = command.payload.expected_effects;
    requireValue(
      Array.isArray(values) && values.length > 0 && values.length <= 1000,
    );
    const identities = new Set<string>();
    let primary = false;
    const effects = values.map((raw: unknown) => {
      const value = object(raw);
      fields(value, {
        entity_type: 'string',
        entity_id: 'uuid',
        base_version: 'base',
        change_type: 'string',
      });
      requireValue(effectTypes.includes(value.entity_type as string));
      requireValue(
        value.change_type === 'upsert' || value.change_type === 'delete',
      );
      if (value.entity_type === 'workout')
        requireValue(
          value.change_type === 'upsert' && Number(value.base_version) > 0,
        );
      const key = String(value.entity_type) + ':' + String(value.entity_id);
      requireValue(!identities.has(key));
      identities.add(key);
      if (
        value.entity_type === command.entity_type &&
        value.entity_id === command.entity_id
      ) {
        requireValue(value.base_version === command.base_version);
        primary = true;
      }
      return Object.freeze({ ...value }) as unknown as PlannerEffect;
    });
    requireValue(primary);
    return Object.freeze(effects);
  } catch {
    invalid();
  }
}

/** Admit typed domain intent, never arbitrary row patches. PostgreSQL also
 * compares the live lineage/dependency set with every declared effect before
 * committing. An extra or newly discovered dependency rolls the action back.
 */
export function validatePlannerCommand(
  command: PlannerCommandInput,
): readonly PlannerEffect[] {
  try {
    const effects = readPlannerEffects(command);
    const root = command.payload;
    const rootFields = (shape: Readonly<Record<string, string>>) =>
      fields(root, { ...shape, expected_effects: 'array' });
    const has = (
      type: string,
      id: unknown,
      change: 'upsert' | 'delete' = 'upsert',
    ) =>
      effects.some(
        (e) =>
          e.entity_type === type &&
          e.entity_id === id &&
          e.change_type === change,
      );
    const primary = (type: string, id: unknown) =>
      requireValue(command.entity_type === type && command.entity_id === id);
    const ids = (value: unknown): readonly string[] => {
      requireValue(
        Array.isArray(value) &&
          value.length > 0 &&
          value.length <= 1000 &&
          value.every(uuid) &&
          new Set(value).size === value.length,
      );
      return value;
    };
    const singlePlanWithBacklink = () => {
      primary('planned_workout', root.id);
      requireValue(has('planned_workout', root.id));
      requireValue(
        effects.filter((e) => e.entity_type === 'planned_workout').length ===
          1 &&
          effects.filter((e) => e.entity_type === 'workout').length <= 1 &&
          effects.every(
            (e) =>
              ['planned_workout', 'workout'].includes(e.entity_type) &&
              e.change_type === 'upsert',
          ),
      );
    };
    switch (command.command) {
      case 'move_planned_workouts': {
        rootFields({ ids: 'array', target_date: 'date' });
        const targets = ids(root.ids);
        requireValue(
          command.entity_type === 'planned_workout' &&
            targets.includes(command.entity_id),
        );
        requireValue(
          effects.length === targets.length &&
            targets.every((id) => has('planned_workout', id)),
        );
        break;
      }
      case 'swap_planned_workouts':
        rootFields({
          id_a: 'uuid',
          id_b: 'uuid',
          permanent: 'boolean',
          date_a: 'date?',
          date_b: 'date?',
        });
        primary('planned_workout', root.id_a);
        requireValue(
          root.id_a !== root.id_b &&
            (root.permanent === true ||
              (root.date_a !== null && root.date_b !== null)),
        );
        requireValue(
          effects.length === 2 &&
            has('planned_workout', root.id_a) &&
            has('planned_workout', root.id_b),
        );
        break;
      case 'set_planned_workout_skipped':
        rootFields({ id: 'uuid', skipped: 'boolean' });
        singlePlanWithBacklink();
        if (root.skipped === false) requireValue(effects.length === 1);
        break;
      case 'clear_planned_workout_completion':
        rootFields({ id: 'uuid' });
        singlePlanWithBacklink();
        break;
      case 'complete_planned_workout': {
        rootFields({
          requested_id: 'uuid',
          completed_workout_id: 'uuid?',
          health_activity_id: 'positive?',
        });
        requireValue(command.entity_type === 'planned_workout');
        requireValue(
          !(
            root.completed_workout_id !== null &&
            root.health_activity_id !== null
          ),
        );
        requireValue(
          effects.every(
            (e) =>
              ['planned_workout', 'workout'].includes(e.entity_type) &&
              e.change_type === 'upsert',
          ),
        );
        const workouts = effects.filter((e) => e.entity_type === 'workout');
        requireValue(
          root.completed_workout_id === null
            ? workouts.length === 0
            : workouts.length === 1 &&
                workouts[0]?.entity_id === root.completed_workout_id,
        );
        break;
      }
      case 'delete_planned_workouts': {
        rootFields({ ids: 'array' });
        const targets = ids(root.ids);
        requireValue(
          command.entity_type === 'planned_workout' &&
            targets.includes(command.entity_id),
        );
        requireValue(
          targets.every((id) => has('planned_workout', id, 'delete')),
        );
        requireValue(
          effects.every(
            (e) =>
              e.entity_type === 'workout' ||
              (e.entity_type === 'planned_workout' &&
                (e.change_type === 'delete'
                  ? targets.includes(e.entity_id)
                  : !targets.includes(e.entity_id))),
          ),
        );
        break;
      }
      case 'set_planned_recovery_completed':
        rootFields({ id: 'uuid', completed: 'boolean' });
        primary('planned_recovery', root.id);
        requireValue(effects.length === 1 && has('planned_recovery', root.id));
        break;
      case 'log_recovery_session': {
        rootFields({
          session: 'object?',
          planned_recovery_session_id: 'uuid?',
        });
        if (root.session === null) {
          requireValue(root.planned_recovery_session_id !== null);
          primary('planned_recovery', root.planned_recovery_session_id);
          requireValue(
            effects.length === 1 &&
              has('planned_recovery', root.planned_recovery_session_id),
          );
        } else {
          const session = object(root.session);
          fields(session, {
            id: 'uuid',
            recovery_type: 'string',
            started_at: 'timestamp',
            ended_at: 'timestamp',
            source: 'string',
            notes: 'string?',
            temperature_celsius: 'number?',
          });
          primary('recovery_session', session.id);
          requireValue(
            hasPositivePlannerInterval(session.started_at, session.ended_at),
          );
          requireValue((session.id as string).charAt(14) === '7');
          requireValue(
            effects.some(
              (e) =>
                e.entity_type === 'recovery_session' &&
                e.entity_id === session.id &&
                e.base_version === 0 &&
                e.change_type === 'upsert',
            ),
          );
          requireValue(
            effects.length ===
              (root.planned_recovery_session_id === null ? 1 : 2),
          );
          if (root.planned_recovery_session_id !== null)
            requireValue(
              has('planned_recovery', root.planned_recovery_session_id),
            );
          requireValue(
            [
              'stretch',
              'foam_roll',
              'sauna',
              'cold_plunge',
              'massage',
              'yoga',
            ].includes(session.recovery_type as string),
          );
          requireValue(
            [
              'timer_planned',
              'timer_manual',
              'manual_planned',
              'manual_unscheduled',
            ].includes(session.source as string),
          );
        }
        break;
      }
      case 'update_recovery_session':
        rootFields({
          id: 'uuid',
          started_at: 'timestamp',
          ended_at: 'timestamp',
          notes: 'string?',
          temperature_celsius: 'number?',
        });
        primary('recovery_session', root.id);
        requireValue(
          hasPositivePlannerInterval(root.started_at, root.ended_at),
        );
        requireValue(
          has('recovery_session', root.id) &&
            effects.filter((e) => e.entity_type === 'recovery_session')
              .length === 1 &&
            effects.filter((e) => e.entity_type === 'planned_recovery')
              .length <= 1 &&
            effects.every(
              (e) =>
                ['recovery_session', 'planned_recovery'].includes(
                  e.entity_type,
                ) && e.change_type === 'upsert',
            ),
        );
        break;
      case 'delete_recovery_session':
        rootFields({ id: 'uuid' });
        primary('recovery_session', root.id);
        requireValue(
          has('recovery_session', root.id, 'delete') &&
            effects.filter((e) => e.entity_type === 'recovery_session')
              .length === 1 &&
            effects.filter((e) => e.entity_type === 'planned_recovery')
              .length <= 1 &&
            effects.every(
              (e) =>
                e.entity_type === 'recovery_session' ||
                (e.entity_type === 'planned_recovery' &&
                  e.change_type === 'upsert'),
            ),
        );
        break;
      default:
        invalid();
    }
    return effects;
  } catch {
    invalid();
  }
}
function object(value: unknown): JsonObject {
  requireValue(
    value !== null && typeof value === 'object' && !Array.isArray(value),
  );
  return value as JsonObject;
}
function requireValue(condition: boolean): asserts condition {
  if (!condition) invalid();
}
function invalid(): never {
  throw new ApiError(
    400,
    'invalid_planner_command',
    'permanent_request',
    'Invalid planner command or effect preconditions.',
  );
}
