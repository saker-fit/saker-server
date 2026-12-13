import {
  findApprovedExerciseOptionBySource,
  findUniqueStructuredOfficialExerciseMatch,
  type ApprovedExerciseCatalog,
} from "../lib/exercises/approvedCatalog.ts";
import { parseStrengthProtocol } from "../lib/plans/strengthProtocol.ts";
import { buildBuilderExerciseSelection } from "./exerciseSelections.ts";
import type { BuilderExerciseSelection, Session } from "./types.ts";

function getExactOfficialMatchIds(
  approvedCatalog: ApprovedExerciseCatalog,
  deterministicLabel: string,
): string[] {
  const entries = approvedCatalog.exactMatchIndex.get(deterministicLabel.trim()) ?? [];

  return Array.from(
    new Set(
      entries
        .filter(
          (entry) =>
            entry.option.sourceType === "official" &&
            (
              entry.matchedBy === "deterministic_label" ||
              entry.matchedBy === "display_label"
            ),
        )
        .map((entry) => entry.option.sourceId),
    ),
  );
}

function getUniqueOfficialMatch(
  approvedCatalog: ApprovedExerciseCatalog,
  deterministicLabel: string,
): BuilderExerciseSelection | null {
  const exactOfficialMatchIds = getExactOfficialMatchIds(approvedCatalog, deterministicLabel);

  if (exactOfficialMatchIds.length === 1) {
    const exactOption = findApprovedExerciseOptionBySource(
      approvedCatalog,
      "official",
      exactOfficialMatchIds[0],
    );

    if (!exactOption) {
      return null;
    }

    return buildBuilderExerciseSelection(0, exactOption);
  }

  if (exactOfficialMatchIds.length > 1) {
    return null;
  }

  const structuredMatch = findUniqueStructuredOfficialExerciseMatch(
    approvedCatalog,
    deterministicLabel,
  );

  if (!structuredMatch) {
    return null;
  }

  return buildBuilderExerciseSelection(0, structuredMatch);
}

export function buildPremadeOfficialSelections(
  sessions: Session[],
  approvedCatalog: ApprovedExerciseCatalog,
): Record<string, BuilderExerciseSelection[]> {
  const selectionsBySession: Record<string, BuilderExerciseSelection[]> = {};

  for (const session of sessions) {
    if (session.type !== "strength" && !session.type.startsWith("Strength:")) {
      continue;
    }

    const parsed = parseStrengthProtocol(session.protocol || "");
    const selections: BuilderExerciseSelection[] = [];

    for (const row of parsed.rows) {
      const officialMatch = getUniqueOfficialMatch(approvedCatalog, row.name);
      if (!officialMatch) {
        continue;
      }

      selections.push({
        ...officialMatch,
        lineIndex: row.lineIndex,
      });
    }

    if (selections.length > 0) {
      selectionsBySession[session.id] = selections;
    }
  }

  return selectionsBySession;
}
