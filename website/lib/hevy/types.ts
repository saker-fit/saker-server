export interface HevyExerciseMeta {
  type: string;
  primaryMuscleGroup: string;
  equipment: string;
  secondaryMuscleGroups?: string[];
}

export interface ExerciseCandidate {
  id: string;
  canonical_name: string;
  variation: string | null;
  equipment: string;
  search_aliases: string[];
  movement_pattern?: string | null;
}

export type HevyAuditBucket =
  | 'unique_direct_match'
  | 'ambiguous_exact_match'
  | 'catalog_gap';

export type HevyAmbiguousReason =
  | 'normalized_key_collision'
  | 'multiple_proof_candidates'
  | 'multiple_candidates_after_equipment_filter';

export interface HevyResolutionResult {
  title: string;
  normalizedTitle: string;
  bucket: HevyAuditBucket;
  candidates: ExerciseCandidate[];
  filteredCandidates: ExerciseCandidate[];
  equipmentToken: string | null;
  reason: HevyAmbiguousReason | 'no_proof_candidates' | null;
  collisionTitles: string[];
}

export interface HevyAmbiguousQueueEntry {
  title: string;
  normalizedTitle: string;
  currentMappedValue: string | null;
  reason: HevyAmbiguousReason;
  candidates: Array<{
    id: string;
    canonical_name: string;
    variation: string | null;
    equipment: string;
  }>;
}

export interface HevyImportSetPayload {
  set_number: number;
  reps: number;
  weight_kg: number;
  entered_weight: number;
  entered_unit: 'kg' | 'lb';
  rpe: number | null;
  is_completed: boolean;
  notes: string;
  set_type: string | null;
}

export interface HevyUnresolvedCustomPayload {
  source: 'hevy_unresolved';
  raw_title: string;
  normalized_title: string;
  canonical_name: string;
  equipment: string;
  logged_metrics: string[];
  primary_muscle: string;
  secondary_muscles: string[];
  movement_pattern: string;
  plane_of_motion: string;
  laterality: string;
}

export interface HevyImportExercisePayload {
  exercise_name: string;
  order_index: number;
  notes: string;
  resolution_status: 'resolved' | 'ambiguous' | 'catalog_gap';
  exercise_id?: string;
  unresolved_custom?: HevyUnresolvedCustomPayload;
  sets: HevyImportSetPayload[];
}

export interface HevyImportWorkoutPayload {
  source: 'hevy';
  name: string;
  workout_date: string | null;
  logged_at: string;
  duration_seconds: number;
  notes: string;
  external_id?: string | null;
  exercises: HevyImportExercisePayload[];
}

export interface HevyImportWorkoutResult {
  status: 'inserted' | 'skipped_conflict' | 'failed';
  workout_id: number | null;
  resolved_count: number;
  ambiguous_count: number;
  gap_count: number;
  customs_created_or_reused: number;
  sets_inserted: number;
}
