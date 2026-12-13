import type { ExerciseCandidate } from './types.ts';

export interface CatalogExerciseRow {
  id: string;
  canonical_name: string;
  variation: string | null;
  equipment: string;
  search_aliases: string[] | null;
  movement_pattern?: string | null;
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('');
}

export function toExerciseCandidate(row: CatalogExerciseRow): ExerciseCandidate {
  return {
    id: row.id,
    canonical_name: row.canonical_name,
    variation: row.variation,
    equipment: row.equipment,
    search_aliases: row.search_aliases ?? [],
    movement_pattern: row.movement_pattern ?? null,
  };
}

export function sortExerciseCandidates(
  exercises: ExerciseCandidate[],
): ExerciseCandidate[] {
  return [...exercises].sort((left, right) => {
    if (left.id !== right.id) return left.id.localeCompare(right.id);
    if (left.canonical_name !== right.canonical_name) {
      return left.canonical_name.localeCompare(right.canonical_name);
    }
    if ((left.variation ?? '') !== (right.variation ?? '')) {
      return (left.variation ?? '').localeCompare(right.variation ?? '');
    }
    return left.equipment.localeCompare(right.equipment);
  });
}

export function serializeCatalogForFingerprint(
  exercises: ExerciseCandidate[],
): string {
  const sorted = sortExerciseCandidates(exercises).map((exercise) => ({
    id: exercise.id,
    canonical_name: exercise.canonical_name,
    variation: exercise.variation ?? null,
    equipment: exercise.equipment,
    search_aliases: [...exercise.search_aliases].sort(),
    movement_pattern: exercise.movement_pattern ?? null,
  }));

  return JSON.stringify(sorted);
}

export async function sha256Hex(value: string): Promise<string> {
  const encoded = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return toHex(digest);
}

export async function computeCatalogSha256(
  exercises: ExerciseCandidate[],
): Promise<string> {
  return sha256Hex(serializeCatalogForFingerprint(exercises));
}
