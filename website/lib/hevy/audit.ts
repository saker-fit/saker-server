import {
  buildNormalizedTitleCollisionMap,
  buildProofIndex,
  resolveHevyTitle,
} from './proofIndex.ts';
import type {
  ExerciseCandidate,
  HevyAmbiguousQueueEntry,
  HevyExerciseMeta,
} from './types.ts';

export interface HevyTemplateInput {
  title: string;
  meta: HevyExerciseMeta;
}

export interface HevyAuditSnapshot {
  generatedAt: string;
  catalogSha256: string;
  hevyTitleCount: number;
  catalogExerciseCount: number;
  bucketCounts: {
    unique_direct_match: number;
    ambiguous_exact_match: number;
    catalog_gap: number;
  };
  ambiguousReasonCounts: Record<string, number>;
  normalizedCollisionCount: number;
  currentMapRegressionCount: number;
}

export interface HevyReviewRow {
  title: string;
  bucket: string;
  normalizedTitle: string;
  equipmentToken: string | null;
  candidateIds: string[];
  candidateLabels: string[];
  currentMappedValue: string | null;
  newMappedValue: string | null;
  reason: string | null;
  isCurrentMapRegression: boolean;
}

export interface HevyAuditResult {
  resolutions: Map<string, string | null>;
  ambiguousQueue: HevyAmbiguousQueueEntry[];
  reviewRows: HevyReviewRow[];
  snapshot: HevyAuditSnapshot;
  sentinelIds: string[];
  normalizedCollisions: Map<string, string[]>;
}

export function auditHevyMappings(input: {
  templates: HevyTemplateInput[];
  catalogExercises: ExerciseCandidate[];
  currentResolutionMap: Record<string, string | null>;
  catalogSha256: string;
  generatedAt: string;
}): HevyAuditResult {
  const proofIndex = buildProofIndex(input.catalogExercises);
  const normalizedCollisions = buildNormalizedTitleCollisionMap(
    input.templates.map((template) => template.title),
  );
  const equipmentAllowlist = new Set(
    input.catalogExercises.map((exercise) => exercise.equipment),
  );

  const resolutions = new Map<string, string | null>();
  const ambiguousQueue: HevyAmbiguousQueueEntry[] = [];
  const reviewRows: HevyReviewRow[] = [];

  const bucketCounts = {
    unique_direct_match: 0,
    ambiguous_exact_match: 0,
    catalog_gap: 0,
  };

  const ambiguousReasonCounts: Record<string, number> = {
    normalized_key_collision: 0,
    multiple_proof_candidates: 0,
    multiple_candidates_after_equipment_filter: 0,
  };

  let currentMapRegressionCount = 0;

  for (const template of input.templates) {
    const resolution = resolveHevyTitle(
      template.title,
      proofIndex,
      equipmentAllowlist,
      normalizedCollisions,
    );

    const resolvedId =
      resolution.bucket === 'unique_direct_match'
        ? resolution.filteredCandidates[0]?.id ?? resolution.candidates[0]?.id ?? null
        : null;
    const currentMappedValue =
      Object.prototype.hasOwnProperty.call(input.currentResolutionMap, template.title)
        ? input.currentResolutionMap[template.title]
        : null;
    const isCurrentMapRegression = currentMappedValue !== resolvedId;

    resolutions.set(template.title, resolvedId);
    bucketCounts[resolution.bucket] += 1;

    if (resolution.reason && resolution.reason in ambiguousReasonCounts) {
      ambiguousReasonCounts[resolution.reason] += 1;
    }

    if (isCurrentMapRegression) {
      currentMapRegressionCount += 1;
    }

    if (resolution.bucket === 'ambiguous_exact_match') {
      ambiguousQueue.push({
        title: template.title,
        normalizedTitle: resolution.normalizedTitle,
        currentMappedValue,
        reason: resolution.reason as HevyAmbiguousQueueEntry['reason'],
        candidates:
          resolution.filteredCandidates.length > 0
            ? resolution.filteredCandidates.map((candidate) => ({
                id: candidate.id,
                canonical_name: candidate.canonical_name,
                variation: candidate.variation,
                equipment: candidate.equipment,
              }))
            : resolution.candidates.map((candidate) => ({
                id: candidate.id,
                canonical_name: candidate.canonical_name,
                variation: candidate.variation,
                equipment: candidate.equipment,
              })),
      });
    }

    reviewRows.push({
      title: template.title,
      bucket: resolution.bucket,
      normalizedTitle: resolution.normalizedTitle,
      equipmentToken: resolution.equipmentToken,
      candidateIds: resolution.candidates.map((candidate) => candidate.id),
      candidateLabels: resolution.candidates.map(
        (candidate) =>
          `${candidate.canonical_name} | ${candidate.variation ?? 'Base'} | ${candidate.equipment}`,
      ),
      currentMappedValue,
      newMappedValue: resolvedId,
      reason: resolution.reason,
      isCurrentMapRegression,
    });
  }

  const sentinelIds = Array.from(
    new Set([...resolutions.values()].filter((value): value is string => Boolean(value))),
  ).sort((left, right) => left.localeCompare(right));

  return {
    resolutions,
    ambiguousQueue,
    reviewRows,
    sentinelIds,
    normalizedCollisions,
    snapshot: {
      generatedAt: input.generatedAt,
      catalogSha256: input.catalogSha256,
      hevyTitleCount: input.templates.length,
      catalogExerciseCount: input.catalogExercises.length,
      bucketCounts,
      ambiguousReasonCounts,
      normalizedCollisionCount: normalizedCollisions.size,
      currentMapRegressionCount,
    },
  };
}
