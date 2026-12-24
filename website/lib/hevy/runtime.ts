import {
  computeCatalogSha256,
  toExerciseCandidate,
  type CatalogExerciseRow,
} from './catalogSnapshot.ts';
import {
  buildNormalizedTitleCollisionMap,
  buildProofIndex,
  extractEquipmentToken,
  normalizeTitle,
  resolveHevyTitle,
} from './proofIndex.ts';
import type {
  ExerciseCandidate,
  HevyExerciseMeta,
  HevyImportExercisePayload,
  HevyImportSetPayload,
  HevyImportWorkoutPayload,
  HevyResolutionResult,
  HevyUnresolvedCustomPayload,
} from './types.ts';
import {
  HEVY_EXERCISE_CATALOG_SHA256,
  HEVY_EXERCISE_META,
  HEVY_EXERCISE_RESOLUTION_MAP,
  HEVY_EXERCISE_SENTINEL_UUIDS,
} from '../../builder/hevyExerciseMap.ts';

export type LiveCatalogExerciseRow = CatalogExerciseRow;

export interface HevyCatalogModel {
  exercises: ExerciseCandidate[];
  exerciseIds: Set<string>;
  proofIndex: Map<string, ExerciseCandidate[]>;
  equipmentAllowlist: Set<string>;
  catalogSha256: string;
}

export interface HevyCatalogCompatibility {
  /** False only when none of the mapped exercises exist, e.g. an empty catalog. */
  ok: boolean;
  /** True when the live catalog differs from the one the map was made from. */
  catalogChanged: boolean;
  catalogSha256: string;
  missingSentinelIds: string[];
}

export interface HevyRuntimeResolution {
  status: 'resolved' | 'ambiguous' | 'catalog_gap';
  mappedBy: 'generated_map' | 'proof_index' | null;
  exerciseId: string | null;
  proof: HevyResolutionResult;
}

const HEVY_TITLE_COLLISIONS = buildNormalizedTitleCollisionMap(
  Object.keys(HEVY_EXERCISE_META),
);

function sanitizeText(value: string | null | undefined, maxLength: number): string {
  return (value ?? '').trim().slice(0, maxLength);
}

function formatHevyMetricNote(
  durationSeconds: number | null | undefined,
  distanceValue: number | null | undefined,
  distanceUnit: 'km' | 'mi' | null | undefined,
): string | null {
  const parts: string[] = [];

  if (durationSeconds != null && Number.isFinite(durationSeconds) && durationSeconds > 0) {
    parts.push(`duration ${Math.trunc(durationSeconds)}s`);
  }

  if (
    distanceValue != null &&
    Number.isFinite(distanceValue) &&
    distanceValue > 0 &&
    distanceUnit
  ) {
    const roundedDistance =
      distanceUnit === 'mi'
        ? Number(distanceValue.toFixed(3))
        : Number(distanceValue.toFixed(3));
    parts.push(`distance ${roundedDistance} ${distanceUnit}`);
  }

  if (parts.length === 0) {
    return null;
  }

  return `Hevy import metrics: ${parts.join('; ')}`;
}

function mergeSetNotes(
  baseNotes: string | null | undefined,
  extraNote: string | null,
): string {
  const parts = [sanitizeText(baseNotes, 1000), sanitizeText(extraNote, 1000)].filter(Boolean);
  return sanitizeText(parts.join('\n'), 1000);
}

function mapHevyEquipmentMetaToCatalogEquipment(
  equipment: string | undefined,
  allowedEquipments: Set<string>,
): string {
  const mapped = (() => {
    switch ((equipment ?? '').toLowerCase()) {
      case 'barbell':
        return 'Barbell';
      case 'dumbbell':
        return 'Dumbbell';
      case 'kettlebell':
        return 'Kettlebell';
      case 'machine':
        return 'Selectorized Machine';
      case 'resistance_band':
        return 'Bands';
      case 'none':
        return 'Bodyweight';
      case 'suspension':
        return 'Suspension';
      case 'trap_bar':
      case 'trap bar':
        return 'Trap Bar';
      case 'ez_bar':
      case 'ez bar':
        return 'EZ Bar';
      case 'plate':
        return 'Plate';
      case 'other':
        return 'Other';
      default:
        return 'Other';
    }
  })();

  return allowedEquipments.has(mapped) ? mapped : 'Other';
}

function mapHevyPrimaryMuscleToSaker(muscle: string | undefined): string {
  switch ((muscle ?? '').toLowerCase()) {
    case 'chest':
      return 'Chest';
    case 'lats':
      return 'Lats';
    case 'upper_back':
      return 'Upper Back';
    case 'lower_back':
      return 'Lower Back';
    case 'shoulders':
      return 'Front Delts';
    case 'biceps':
      return 'Biceps';
    case 'triceps':
      return 'Triceps';
    case 'forearms':
      return 'Forearms';
    case 'abdominals':
      return 'Abs';
    case 'quadriceps':
      return 'Quads';
    case 'hamstrings':
      return 'Hamstrings';
    case 'glutes':
      return 'Glutes';
    case 'calves':
      return 'Calves';
    case 'cardio':
      return 'Cardio';
    default:
      return 'Full Body';
  }
}

function mapHevyTypeToMetrics(type: string | undefined): string[] {
  const normalized = (type ?? '').toLowerCase();
  if (normalized === 'duration' || normalized === 'steps_duration' || normalized === 'floors_duration') {
    return ['time'];
  }
  if (normalized === 'distance_duration') {
    return ['time', 'distance'];
  }
  if (normalized === 'short_distance_weight') {
    return ['weight', 'distance'];
  }
  if (normalized === 'reps_only' || normalized === 'bodyweight_assisted') {
    return ['reps'];
  }
  return ['weight', 'reps'];
}

function guessMovementPattern(exerciseName: string): string {
  const lower = exerciseName.toLowerCase();
  if (/(bench|press|push up|dip)/.test(lower)) return 'Horizontal Push';
  if (/(overhead press|shoulder press|handstand push up|push press)/.test(lower)) return 'Vertical Push';
  if (/(row|face pull|meadows row|t bar row)/.test(lower)) return 'Horizontal Pull';
  if (/(pull up|chin up|pulldown|lat pull)/.test(lower)) return 'Vertical Pull';
  if (/(squat|leg press|box jump|jump squat)/.test(lower)) return 'Squat';
  if (/(deadlift|rdl|hinge|good morning|hip thrust|hyperextension)/.test(lower)) return 'Hinge';
  if (/(lunge|step up|split squat)/.test(lower)) return 'Lunge';
  if (/(carry|farmer|yoke)/.test(lower)) return 'Carry';
  if (/(plank|crunch|sit up|oblique|ab|twist|toe touch)/.test(lower)) return 'Core';
  if (/(run|walk|bike|cycling|swim|cardio|jump rope|treadmill|elliptical|stair|rowing)/.test(lower)) {
    return 'Locomotion';
  }
  return 'Isolation';
}

function deriveCustomEquipment(
  title: string,
  meta: HevyExerciseMeta | undefined,
  allowedEquipments: Set<string>,
): string {
  const fromTitle = extractEquipmentToken(title, allowedEquipments);
  if (fromTitle) {
    return fromTitle;
  }
  return mapHevyEquipmentMetaToCatalogEquipment(meta?.equipment, allowedEquipments);
}

export async function createHevyCatalogModel(
  rows: LiveCatalogExerciseRow[],
): Promise<HevyCatalogModel> {
  const exercises = rows.map((row) => toExerciseCandidate(row));
  return {
    exercises,
    exerciseIds: new Set(exercises.map((exercise) => exercise.id)),
    proofIndex: buildProofIndex(exercises),
    equipmentAllowlist: new Set(exercises.map((exercise) => exercise.equipment)),
    catalogSha256: await computeCatalogSha256(exercises),
  };
}

/**
 * Adding or editing exercises must not stop an import. A mapped exercise that no
 * longer exists is handled title by title in classifyHevyExerciseTitle.
 */
export function verifyHevyCatalogCompatibility(
  model: HevyCatalogModel,
): HevyCatalogCompatibility {
  const missingSentinelIds = HEVY_EXERCISE_SENTINEL_UUIDS.filter(
    (exerciseId) => !model.exerciseIds.has(exerciseId),
  );

  return {
    ok: missingSentinelIds.length < HEVY_EXERCISE_SENTINEL_UUIDS.length,
    catalogChanged: model.catalogSha256 !== HEVY_EXERCISE_CATALOG_SHA256,
    catalogSha256: model.catalogSha256,
    missingSentinelIds,
  };
}

export function classifyHevyExerciseTitle(
  title: string,
  model: HevyCatalogModel,
): HevyRuntimeResolution {
  const mappedExerciseId =
    Object.prototype.hasOwnProperty.call(HEVY_EXERCISE_RESOLUTION_MAP, title)
      ? HEVY_EXERCISE_RESOLUTION_MAP[title]
      : null;

  const proof = resolveHevyTitle(
    title,
    model.proofIndex,
    model.equipmentAllowlist,
    HEVY_TITLE_COLLISIONS,
  );

  // Never import to an exercise the live catalog does not have.
  if (mappedExerciseId && model.exerciseIds.has(mappedExerciseId)) {
    return {
      status: 'resolved',
      mappedBy: 'generated_map',
      exerciseId: mappedExerciseId,
      proof,
    };
  }

  if (proof.bucket === 'unique_direct_match') {
    const fallbackExerciseId =
      proof.filteredCandidates[0]?.id ?? proof.candidates[0]?.id ?? null;
    return {
      status: fallbackExerciseId ? 'resolved' : 'catalog_gap',
      mappedBy: fallbackExerciseId ? 'proof_index' : null,
      exerciseId: fallbackExerciseId,
      proof,
    };
  }

  return {
    status: proof.bucket === 'catalog_gap' ? 'catalog_gap' : 'ambiguous',
    mappedBy: null,
    exerciseId: null,
    proof,
  };
}

export function buildHevyUnresolvedCustomPayload(
  rawTitle: string,
  meta: HevyExerciseMeta | undefined,
  model: HevyCatalogModel,
): HevyUnresolvedCustomPayload {
  const equipment = deriveCustomEquipment(rawTitle, meta, model.equipmentAllowlist);
  const canonicalName = sanitizeText(rawTitle, 200) || 'Hevy Exercise';

  return {
    source: 'hevy_unresolved',
    raw_title: sanitizeText(rawTitle, 200),
    normalized_title: normalizeTitle(rawTitle),
    canonical_name: canonicalName,
    equipment,
    logged_metrics: mapHevyTypeToMetrics(meta?.type),
    primary_muscle: mapHevyPrimaryMuscleToSaker(meta?.primaryMuscleGroup),
    secondary_muscles: [],
    movement_pattern: guessMovementPattern(rawTitle),
    plane_of_motion: 'Sagittal',
    laterality: 'Bilateral',
  };
}

export function buildHevyImportSetPayload(input: {
  setNumber: number;
  reps: number | null;
  weightKg: number | null;
  enteredWeight: number | null;
  enteredUnit: 'kg' | 'lb';
  durationSeconds: number | null;
  distanceValue: number | null;
  distanceUnit: 'km' | 'mi' | null;
  rpe: number | null;
  notes: string | null | undefined;
  setType: string | null | undefined;
}): HevyImportSetPayload {
  const normalizedWeightKg = input.weightKg ?? 0;
  const normalizedEnteredWeight =
    input.enteredWeight ?? (input.enteredUnit === 'lb'
      ? Number((normalizedWeightKg / 0.453592).toFixed(2))
      : normalizedWeightKg);
  const hevyMetricNote = formatHevyMetricNote(
    input.durationSeconds,
    input.distanceValue,
    input.distanceUnit,
  );

  return {
    set_number: input.setNumber,
    reps: input.reps ?? 0,
    weight_kg: normalizedWeightKg,
    entered_weight: normalizedEnteredWeight,
    entered_unit: input.enteredUnit,
    rpe: input.rpe,
    is_completed: true,
    notes: mergeSetNotes(input.notes, hevyMetricNote),
    set_type: sanitizeText(input.setType, 50) || null,
  };
}

export function buildHevyImportExercisePayload(input: {
  title: string;
  orderIndex: number;
  notes: string | null | undefined;
  sets: HevyImportSetPayload[];
  meta: HevyExerciseMeta | undefined;
  model: HevyCatalogModel;
}): HevyImportExercisePayload {
  const resolution = classifyHevyExerciseTitle(input.title, input.model);
  if (resolution.status === 'resolved' && resolution.exerciseId) {
    return {
      exercise_name: sanitizeText(input.title, 200),
      order_index: input.orderIndex,
      notes: sanitizeText(input.notes, 1000),
      resolution_status: 'resolved',
      exercise_id: resolution.exerciseId,
      sets: input.sets,
    };
  }

  return {
    exercise_name: sanitizeText(input.title, 200),
    order_index: input.orderIndex,
    notes: sanitizeText(input.notes, 1000),
    resolution_status:
      resolution.status === 'catalog_gap' ? 'catalog_gap' : 'ambiguous',
    unresolved_custom: buildHevyUnresolvedCustomPayload(
      input.title,
      input.meta,
      input.model,
    ),
    sets: input.sets,
  };
}

export function buildHevyImportWorkoutPayload(input: {
  name: string;
  workoutDate: string | null;
  loggedAt: string;
  durationSeconds: number;
  notes: string | null | undefined;
  exercises: HevyImportExercisePayload[];
}): HevyImportWorkoutPayload {
  return {
    source: 'hevy',
    name: sanitizeText(input.name, 200) || 'Workout',
    workout_date: input.workoutDate,
    logged_at: input.loggedAt,
    duration_seconds: Math.max(0, Math.trunc(input.durationSeconds)),
    notes: sanitizeText(input.notes, 2000),
    exercises: input.exercises,
  };
}
