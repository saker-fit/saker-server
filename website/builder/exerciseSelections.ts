import type { ExerciseMatchIdentity } from "../lib/exercises/approvedCatalog.ts";
import type { BuilderExerciseSelection } from "./types.ts";

export const EMPTY_EXERCISE_SELECTIONS: BuilderExerciseSelection[] = [];

export function buildBuilderExerciseSelection(
  lineIndex: number,
  identity: ExerciseMatchIdentity,
): BuilderExerciseSelection {
  return {
    lineIndex,
    sourceType: identity.sourceType,
    sourceId: identity.sourceId,
    slug: identity.slug,
    displayLabel: identity.displayLabel,
    equipmentLabel: identity.equipmentLabel,
    deterministicLabel: identity.deterministicLabel,
    loggedMetrics: [...(identity.loggedMetrics ?? [])],
    canonical_name: identity.canonical_name,
    variation: identity.variation,
    position: identity.position,
    grip: identity.grip,
    equipment: identity.equipment,
  };
}

export function stripSelectionLineIndex(
  selection: BuilderExerciseSelection,
): ExerciseMatchIdentity {
  return {
    sourceType: selection.sourceType,
    sourceId: selection.sourceId,
    slug: selection.slug,
    displayLabel: selection.displayLabel,
    equipmentLabel: selection.equipmentLabel,
    deterministicLabel: selection.deterministicLabel,
    loggedMetrics: [...(selection.loggedMetrics ?? [])],
    canonical_name: selection.canonical_name,
    variation: selection.variation,
    position: selection.position,
    grip: selection.grip,
    equipment: selection.equipment,
  };
}

export function getSessionExerciseSelections(
  selectionsBySession: Record<string, BuilderExerciseSelection[]>,
  sessionId: string,
): BuilderExerciseSelection[] {
  return selectionsBySession[sessionId] ?? EMPTY_EXERCISE_SELECTIONS;
}

export function reorderSessionExerciseSelections(
  selections: BuilderExerciseSelection[],
  totalEntries: number,
  fromIndex: number,
  toIndex: number,
): BuilderExerciseSelection[] {
  const order = Array.from({ length: totalEntries }, (_, index) => index);
  const [movedIndex] = order.splice(fromIndex, 1);
  order.splice(toIndex, 0, movedIndex);

  const nextIndexByPreviousIndex = new Map<number, number>();
  order.forEach((previousIndex, nextIndex) => {
    nextIndexByPreviousIndex.set(previousIndex, nextIndex);
  });

  return selections
    .map((selection) => ({
      ...selection,
      lineIndex: nextIndexByPreviousIndex.get(selection.lineIndex) ?? selection.lineIndex,
    }))
    .sort((left, right) => left.lineIndex - right.lineIndex);
}
