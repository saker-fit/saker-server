import type { ExerciseCandidate, HevyResolutionResult } from './types.ts';
import { findCuratedHevyCandidate } from './manualResolution.ts';

const CURLY_SINGLE_QUOTES = /[\u2018\u2019\u201A\u201B]/g;
const CURLY_DOUBLE_QUOTES = /[\u201C\u201D\u201E\u201F]/g;
const DASH_VARIANTS = /[\u2010\u2011\u2012\u2013\u2014\u2015]/g;

const EQUIPMENT_TOKEN_RULES: Array<{ pattern: RegExp; equipment: string }> = [
  { pattern: /\bmachine plates\b/i, equipment: 'Plate-Loaded Machine' },
  { pattern: /\bsmith(?: machine)?\b/i, equipment: 'Smith Machine' },
  { pattern: /\btrap bar\b/i, equipment: 'Trap Bar' },
  { pattern: /\bez bar\b/i, equipment: 'EZ Bar' },
  { pattern: /\bbarbell\b/i, equipment: 'Barbell' },
  { pattern: /\bdumbbell\b/i, equipment: 'Dumbbell' },
  { pattern: /\bkettlebell\b/i, equipment: 'Kettlebell' },
  { pattern: /\bcable\b/i, equipment: 'Cable' },
  { pattern: /\bbands?\b/i, equipment: 'Bands' },
  { pattern: /\bsuspension\b/i, equipment: 'Suspension' },
];

const COMPOUND_MOVEMENT_PATTERNS = new Set([
  'Horizontal Push',
  'Vertical Push',
  'Horizontal Pull',
  'Vertical Pull',
  'Squat',
  'Hinge',
  'Lunge',
  'Carry',
]);

function dedupeCandidates(candidates: ExerciseCandidate[]): ExerciseCandidate[] {
  return Array.from(new Map(candidates.map((candidate) => [candidate.id, candidate])).values());
}

function inferImplicitEquipmentToken(
  candidates: ExerciseCandidate[],
  explicitEquipmentToken: string | null,
  allowedEquipments: Iterable<string>,
): string | null {
  if (explicitEquipmentToken) {
    return explicitEquipmentToken;
  }

  const allowedSet = new Set(allowedEquipments);
  if (!allowedSet.has('Barbell')) {
    return null;
  }

  const hasBarbellCandidate = candidates.some(
    (candidate) => candidate.equipment === 'Barbell',
  );
  if (!hasBarbellCandidate) {
    return null;
  }

  const isCompoundMovement = candidates.some((candidate) =>
    COMPOUND_MOVEMENT_PATTERNS.has(candidate.movement_pattern ?? ''),
  );

  return isCompoundMovement ? 'Barbell' : null;
}

export function normalizeTitle(value: string): string {
  return value
    .normalize('NFKC')
    .replace(CURLY_SINGLE_QUOTES, "'")
    .replace(CURLY_DOUBLE_QUOTES, '"')
    .replace(DASH_VARIANTS, '-')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function buildProofIndex(exercises: ExerciseCandidate[]): Map<string, ExerciseCandidate[]> {
  const proofIndex = new Map<string, ExerciseCandidate[]>();

  for (const exercise of exercises) {
    const titles = [exercise.canonical_name, ...exercise.search_aliases].filter(Boolean);

    for (const title of titles) {
      const normalizedTitle = normalizeTitle(title);
      const existing = proofIndex.get(normalizedTitle) ?? [];
      existing.push(exercise);
      proofIndex.set(normalizedTitle, dedupeCandidates(existing));
    }
  }

  return proofIndex;
}

export function buildNormalizedTitleCollisionMap(
  rawTitles: string[],
): Map<string, string[]> {
  const collisions = new Map<string, string[]>();

  for (const rawTitle of rawTitles) {
    const normalizedTitle = normalizeTitle(rawTitle);
    const bucket = collisions.get(normalizedTitle) ?? [];
    bucket.push(rawTitle);
    collisions.set(normalizedTitle, bucket);
  }

  for (const [normalizedTitle, bucket] of collisions.entries()) {
    const uniqueTitles = Array.from(new Set(bucket));
    if (uniqueTitles.length <= 1) {
      collisions.delete(normalizedTitle);
      continue;
    }
    collisions.set(normalizedTitle, uniqueTitles.sort());
  }

  return collisions;
}

export function extractEquipmentToken(
  title: string,
  allowedEquipments: Iterable<string>,
): string | null {
  const allowedSet = new Set(allowedEquipments);
  const matches = Array.from(
    new Set(
      EQUIPMENT_TOKEN_RULES
        .filter(({ pattern }) => pattern.test(title))
        .map(({ equipment }) => equipment)
        .filter((equipment) => allowedSet.has(equipment)),
    ),
  );

  if (matches.length !== 1) {
    return null;
  }

  return matches[0];
}

export function resolveHevyTitle(
  title: string,
  proofIndex: Map<string, ExerciseCandidate[]>,
  allowedEquipments: Iterable<string>,
  normalizedTitleCollisions: Map<string, string[]>,
): HevyResolutionResult {
  const normalizedTitle = normalizeTitle(title);
  const collisionTitles = normalizedTitleCollisions.get(normalizedTitle) ?? [];

  if (collisionTitles.length > 1) {
    return {
      title,
      normalizedTitle,
      bucket: 'ambiguous_exact_match',
      candidates: [],
      filteredCandidates: [],
      equipmentToken: null,
      reason: 'normalized_key_collision',
      collisionTitles,
    };
  }

  const candidates = dedupeCandidates(proofIndex.get(normalizedTitle) ?? []);
  if (candidates.length === 0) {
    return {
      title,
      normalizedTitle,
      bucket: 'catalog_gap',
      candidates: [],
      filteredCandidates: [],
      equipmentToken: null,
      reason: 'no_proof_candidates',
      collisionTitles,
    };
  }

  const explicitEquipmentToken = extractEquipmentToken(title, allowedEquipments);
  const curatedCandidate =
    candidates.length > 1 ? findCuratedHevyCandidate(title, candidates) : null;
  if (curatedCandidate) {
    return {
      title,
      normalizedTitle,
      bucket: 'unique_direct_match',
      candidates,
      filteredCandidates: [curatedCandidate],
      equipmentToken: explicitEquipmentToken,
      reason: null,
      collisionTitles,
    };
  }

  if (candidates.length === 1) {
    return {
      title,
      normalizedTitle,
      bucket: 'unique_direct_match',
      candidates,
      filteredCandidates: candidates,
      equipmentToken: explicitEquipmentToken,
      reason: null,
      collisionTitles,
    };
  }

  const equipmentToken = inferImplicitEquipmentToken(
    candidates,
    explicitEquipmentToken,
    allowedEquipments,
  );
  if (!equipmentToken) {
    return {
      title,
      normalizedTitle,
      bucket: 'ambiguous_exact_match',
      candidates,
      filteredCandidates: candidates,
      equipmentToken: explicitEquipmentToken,
      reason: 'multiple_proof_candidates',
      collisionTitles,
    };
  }

  const filteredCandidates = candidates.filter(
    (candidate) => candidate.equipment === equipmentToken,
  );

  if (filteredCandidates.length === 1) {
    return {
      title,
      normalizedTitle,
      bucket: 'unique_direct_match',
      candidates,
      filteredCandidates,
      equipmentToken,
      reason: null,
      collisionTitles,
    };
  }

  return {
    title,
    normalizedTitle,
    bucket: 'ambiguous_exact_match',
    candidates,
    filteredCandidates,
    equipmentToken,
    reason:
      filteredCandidates.length > 1
        ? 'multiple_candidates_after_equipment_filter'
        : 'multiple_proof_candidates',
    collisionTitles,
  };
}
