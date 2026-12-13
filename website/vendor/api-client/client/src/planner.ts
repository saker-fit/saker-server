import {
  array,
  boolean,
  date,
  id,
  nullable,
  number,
  object,
  text,
  timestamp,
  type Decoded,
} from './contracts.js';

const version = (v: unknown): number => {
  const n = number(v);
  if (!Number.isSafeInteger(n) || n < 0)
    throw new TypeError('Invalid revision');
  return n;
};
const effort = (v: unknown): number => {
  const n = number(v);
  if (n < 0 || n > 10) throw new TypeError('Invalid effort');
  return n;
};
export const planSetDecoder = object({
  id,
  set_number: version,
  target_reps: version,
  target_weight_kg: nullable(number),
  target_rpe: nullable(effort),
  // The additive field tolerates older API responses. New writers include it
  // explicitly, while the request validator preserves legacy omitted inputs.
  target_rir: (v: unknown): number | null =>
    v === undefined ? null : nullable(effort)(v),
  set_type: nullable(text),
  target_duration_seconds: nullable(version),
});
export const planExerciseDecoder = object({
  id,
  catalog_exercise_id: nullable(id),
  custom_exercise_id: nullable(id),
  name: text,
  rest_seconds: nullable(version),
  warmup_rest_seconds: nullable(version),
  notes: nullable(text),
  sets: array(planSetDecoder, 100),
});
export const planDetailDecoder = object({
  id,
  version,
  program_id: nullable(id),
  name: text,
  workout_type: text,
  scheduled_date: nullable(date),
  day_of_week: nullable(number),
  duration_minutes: nullable(number),
  notes: nullable(text),
  target_distance_m: nullable(number),
  target_pace_sec_per_km: nullable(number),
  target_hr_zone: nullable(number),
  completed: boolean,
  current: boolean,
  exercises: array(planExerciseDecoder, 100),
});
export type PlanDetail = Decoded<typeof planDetailDecoder>;
export type PlanExercise = Decoded<typeof planExerciseDecoder>;
export const planExerciseSearchDecoder = object({
  items: array(
    object({
      catalog_exercise_id: nullable(id),
      custom_exercise_id: nullable(id),
      name: text,
      equipment: text,
    }),
    20,
  ),
  has_more: boolean,
});
export type PlanExerciseSearch = Decoded<typeof planExerciseSearchDecoder>;
export interface PlanFields {
  name?: string;
  workout_type?: string;
  scheduled_date?: string;
  duration_minutes?: number | null;
  notes?: string | null;
  target_distance_m?: number | null;
  target_pace_sec_per_km?: number | null;
  target_hr_zone?: number | null;
}
interface Target {
  id: string;
  expected_version: number;
}
export type PlanAction =
  | (Target & { action: 'move'; scheduled_date: string })
  | (Target & { action: 'remove' })
  | (Target & {
      action: 'update';
      workout: PlanFields;
      exercises?: PlanExercise[];
    })
  | (Target & {
      action: 'add';
      workout: PlanFields & {
        name: string;
        workout_type: string;
        scheduled_date: string;
        program_id: string | null;
      };
      exercises: PlanExercise[];
    })
  | (Target & { action: 'replace_exercises'; exercises: PlanExercise[] });
export interface PlanPreviewRequest {
  request_id: string;
  actions: PlanAction[];
}
export interface PlanApplyRequest {
  preview_id: string;
}
export interface PlanPreview {
  status: 'preview';
  preview_id: string;
  expires_at: string;
  actions: PlanAction[];
  before: (PlanDetail | null)[];
  after: (PlanDetail | null)[];
}
export interface PlanApplied {
  status: 'applied';
  preview_id: string;
  duplicate: boolean;
  effects: { id: string; version: number; deleted: boolean }[];
}
export type PlanResult =
  PlanPreview | PlanApplied | { status: 'conflict' | 'rejected'; code: string };
function record(v: unknown): Record<string, unknown> {
  if (v === null || typeof v !== 'object' || Array.isArray(v))
    throw new TypeError('Invalid plan');
  return v as Record<string, unknown>;
}
function keys(
  v: Record<string, unknown>,
  allowed: string[],
  required = allowed,
): void {
  if (
    Object.keys(v).some((k) => !allowed.includes(k)) ||
    required.some((k) => !Object.hasOwn(v, k))
  )
    throw new TypeError('Invalid fields');
}
export function validatePlanRequest(action: string, value: unknown): void {
  const r = record(value);
  if (action === 'exercises') {
    keys(r, ['query']);
    const q = text(r.query).trim();
    if (q.length < 2 || q.length > 100)
      throw new TypeError('Invalid exercise query');
    return;
  }
  if (action === 'detail') {
    keys(r, ['id']);
    id(r.id);
    return;
  }
  if (action === 'apply') {
    keys(r, ['preview_id']);
    id(r.preview_id);
    return;
  }
  keys(r, ['request_id', 'actions']);
  id(r.request_id);
  if (
    !Array.isArray(r.actions) ||
    r.actions.length < 1 ||
    r.actions.length > 20 ||
    new TextEncoder().encode(JSON.stringify(r.actions)).length > 65536
  )
    throw new TypeError('Invalid actions');
  const ids = new Set<string>();
  for (const value of r.actions) {
    const a = record(value);
    const target = id(a.id);
    version(a.expected_version);
    if (ids.has(target)) throw new TypeError('Duplicate target');
    ids.add(target);
    const fields = ['action', 'id', 'expected_version'];
    if (a.action === 'move') {
      keys(a, [...fields, 'scheduled_date']);
      date(a.scheduled_date);
    } else if (a.action === 'remove') keys(a, fields);
    else if (a.action === 'add' || a.action === 'update') {
      keys(
        a,
        [...fields, 'workout', 'exercises'],
        [...fields, 'workout', ...(a.action === 'add' ? ['exercises'] : [])],
      );
      const w = record(a.workout);
      keys(
        w,
        [
          'name',
          'workout_type',
          'scheduled_date',
          'duration_minutes',
          'notes',
          'target_distance_m',
          'target_pace_sec_per_km',
          'target_hr_zone',
          ...(a.action === 'add' ? ['program_id'] : []),
        ],
        a.action === 'add'
          ? ['name', 'workout_type', 'scheduled_date', 'program_id']
          : [],
      );
      if (Object.keys(w).length === 0) throw new TypeError('Empty update');
      for (const [k, v] of Object.entries(w)) {
        if (k === 'program_id') nullable(id)(v);
        else if (k === 'scheduled_date') date(v);
        else if (k === 'name' || k === 'workout_type') text(v);
        else if (k === 'notes') nullable(text)(v);
        else nullable(number)(v);
      }
    } else if (a.action === 'replace_exercises')
      keys(a, [...fields, 'exercises']);
    else throw new TypeError('Invalid action');
    if ((a.action === 'add') !== (a.expected_version === 0))
      throw new TypeError('Invalid base');
    if (a.exercises !== undefined) {
      array(planExerciseDecoder, 100)(a.exercises);
      for (const ev of a.exercises as unknown[]) {
        const e = record(ev);
        keys(e, [
          'id',
          'catalog_exercise_id',
          'custom_exercise_id',
          'name',
          'rest_seconds',
          'warmup_rest_seconds',
          'notes',
          'sets',
        ]);
        for (const sv of e.sets as unknown[]) {
          const set = record(sv);
          const required = [
            'id',
            'set_number',
            'target_reps',
            'target_weight_kg',
            'target_rpe',
            'set_type',
            'target_duration_seconds',
          ];
          keys(set, [...required, 'target_rir'], required);
          if (set.target_rpe !== null && set.target_rir != null)
            throw new TypeError('Choose RPE or RIR');
        }
      }
    }
  }
}
export function planResultDecoder(v: unknown): PlanResult {
  const r = record(v);
  if (r.status === 'conflict' || r.status === 'rejected')
    return { status: r.status, code: text(r.code) };
  if (r.status === 'applied')
    return {
      status: 'applied',
      preview_id: id(r.preview_id),
      duplicate: boolean(r.duplicate),
      effects: array(object({ id, version, deleted: boolean }), 20)(r.effects),
    };
  if (r.status !== 'preview') throw new TypeError('Invalid preview');
  validatePlanRequest('preview', {
    request_id: r.preview_id,
    actions: r.actions,
  });
  const before = array(nullable(planDetailDecoder), 20)(r.before),
    after = array(nullable(planDetailDecoder), 20)(r.after);
  if (
    before.length !== (r.actions as unknown[]).length ||
    after.length !== before.length
  )
    throw new TypeError('Incomplete preview');
  return {
    status: 'preview',
    preview_id: id(r.preview_id),
    expires_at: timestamp(r.expires_at),
    actions: structuredClone(r.actions) as PlanAction[],
    before,
    after,
  };
}
