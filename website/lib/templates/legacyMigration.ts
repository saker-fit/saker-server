import type { SavedRoutine } from "../../builder/types.ts";
import {
  getSessionTypeMetaFromLabel,
  isWorkoutFormatExerciseBased,
  normalizeSessionClassification,
  workoutFormatToContentType,
} from "./sessionTypes.ts";
import { parseDurationInputToSeconds, parseRepTargetText } from "../plans/strengthProtocol.ts";
import {
  coerceExerciseSetType,
  formatExerciseSetTypeMarker,
  isWarmupSetType,
  serializeExerciseSetTypeForDevice,
} from "../plans/setTypes.ts";
import type { ProtocolContentSnapshot, StrengthContentSnapshot } from "./snapshots.ts";

export interface LegacyRoutineMigrationIssue {
  routineId: string;
  routineName: string;
  lineIndex: number;
  exerciseName: string;
  code: "missing_exercise_identity";
  message: string;
}

export interface LegacyTemplateDraft {
  template: {
    id: string;
    ownerUserId: string;
    origin: "user";
    lifecycleState: "active";
    latestVersionId: string;
  };
  templateVersion: {
    id: string;
    templateId: string;
    versionNumber: number;
    templateKind: "workout" | "recovery";
    templateType: string;
    contentType: "strength_v1" | "protocol_v1";
    contentSubtype: string;
    sessionTypeKey: string;
    sessionTypeLabel: string;
    name: string;
    description: string;
    defaultPhase: string;
    defaultDurationMinutes: number;
    tags: string[];
    iconKey: string | null;
    accentColor: string | null;
    content: StrengthContentSnapshot | ProtocolContentSnapshot;
  };
  issues: LegacyRoutineMigrationIssue[];
  canAutoPublish: boolean;
}

function parseWeightKg(input: string): number | null {
  const normalized = input.trim().toLowerCase();
  if (!normalized) {
    return null;
  }

  if (normalized === "bar") {
    return 20.4117;
  }

  const poundsMatch = normalized.match(/(\d+(?:\.\d+)?)\s*lb/);
  if (poundsMatch) {
    return Number.parseFloat(poundsMatch[1]) / 2.20462;
  }

  const kilosMatch = normalized.match(/(\d+(?:\.\d+)?)\s*kg/);
  if (kilosMatch) {
    return Number.parseFloat(kilosMatch[1]);
  }

  const rawNumber = Number.parseFloat(normalized);
  return Number.isFinite(rawNumber) ? rawNumber : null;
}

function parseNumberOrNull(input: string): number | null {
  const normalized = input.trim();
  if (!normalized) {
    return null;
  }

  const numeric = Number.parseFloat(normalized);
  return Number.isFinite(numeric) ? numeric : null;
}

function getLegacySetEffortValue(set: { effort?: string; rpe?: string }): string {
  return (set.effort ?? set.rpe ?? "").trim();
}

function getLegacyExerciseEffortMode(exercise: SavedRoutine["exercises"][number]): "off" | "rpe" | "rir" {
  if (exercise.prescriptionType === "time") {
    return "off";
  }

  if (exercise.effortMode === "off" || exercise.effortMode === "rpe" || exercise.effortMode === "rir") {
    return exercise.effortMode;
  }

  return exercise.sets.some((set) => getLegacySetEffortValue(set))
    ? "rpe"
    : "off";
}

function buildStrengthContent(
  routine: SavedRoutine,
): { content: StrengthContentSnapshot; issues: LegacyRoutineMigrationIssue[] } {
  const issues: LegacyRoutineMigrationIssue[] = [];

  const exercises = routine.exercises.flatMap((exercise, lineIndex) => {
    if (!exercise.exerciseIdentity) {
      issues.push({
        routineId: routine.id,
        routineName: routine.name,
        lineIndex,
        exerciseName: exercise.name,
        code: "missing_exercise_identity",
        message: `Exercise "${exercise.name}" is missing a canonical source reference.`,
      });
      return [];
    }

    const effortMode = getLegacyExerciseEffortMode(exercise);
    const firstEffortSet = exercise.sets.find((set) => getLegacySetEffortValue(set));
    const firstEffortValue = firstEffortSet ? parseNumberOrNull(getLegacySetEffortValue(firstEffortSet)) : null;

    return [{
      id: `exercise-${lineIndex}`,
      orderIndex: lineIndex,
      exerciseRef: {
        sourceType: exercise.exerciseIdentity.sourceType,
        sourceId: exercise.exerciseIdentity.sourceId,
      },
      exerciseSnapshot: {
        displayLabel: exercise.exerciseIdentity.displayLabel,
        equipmentLabel: exercise.exerciseIdentity.equipmentLabel,
        deterministicLabel: exercise.exerciseIdentity.deterministicLabel,
        loggedMetrics: [...(exercise.exerciseIdentity.loggedMetrics ?? [])],
        canonical_name: exercise.exerciseIdentity.canonical_name,
        variation: exercise.exerciseIdentity.variation ?? null,
        position: exercise.exerciseIdentity.position ?? null,
        grip: exercise.exerciseIdentity.grip ?? null,
        equipment: exercise.exerciseIdentity.equipment ?? null,
      },
      restSeconds: exercise.restSeconds,
      warmupRestSeconds: exercise.restSeconds,
      notes: exercise.notes || "",
      cues: "",
      loadPrescription: {
        type: "open" as const,
        value: null,
      },
      effortTarget: effortMode === "off"
        ? {
            type: "open" as const,
            value: null,
          }
        : {
            type: effortMode,
            value: firstEffortValue,
          },
      warmupSets: exercise.sets
        .map((set, setOrder) => ({
          setType: coerceExerciseSetType(set),
          set_type: serializeExerciseSetTypeForDevice(coerceExerciseSetType(set)),
          setOrder,
          prescriptionType: exercise.prescriptionType === "time" || Boolean(set.time?.trim()) ? "time" as const : "reps" as const,
          targetReps: exercise.prescriptionType === "time" || Boolean(set.time?.trim()) ? null : parseNumberOrNull(set.reps),
          targetRepsMax: exercise.prescriptionType === "time" || Boolean(set.time?.trim()) ? null : (parseRepTargetText(set.reps ?? "")?.max ?? null),
          repsText: exercise.prescriptionType === "time" || Boolean(set.time?.trim()) ? "" : set.reps,
          targetWeightKg: exercise.prescriptionType === "time" || Boolean(set.time?.trim()) ? null : parseWeightKg(set.weight),
          weightText: exercise.prescriptionType === "time" || Boolean(set.time?.trim()) ? "" : set.weight,
          targetRpe: exercise.prescriptionType === "time" || Boolean(set.time?.trim()) || effortMode !== "rpe"
            ? null
            : parseNumberOrNull(getLegacySetEffortValue(set)),
          timeText: set.time || "",
          targetDurationSeconds: set.time ? parseDurationInputToSeconds(set.time) : null,
          targetRir: exercise.prescriptionType === "time" || Boolean(set.time?.trim()) || effortMode !== "rir"
            ? null
            : parseNumberOrNull(getLegacySetEffortValue(set)),
          targetPercent1rm: null,
          tempo: "",
          notes: "",
        }))
        .filter((set) => isWarmupSetType(set.setType)),
      workingSets: exercise.sets
        .map((set, setOrder) => ({
          setType: coerceExerciseSetType(set),
          set_type: serializeExerciseSetTypeForDevice(coerceExerciseSetType(set)),
          setOrder,
          prescriptionType: exercise.prescriptionType === "time" || Boolean(set.time?.trim()) ? "time" as const : "reps" as const,
          targetReps: exercise.prescriptionType === "time" || Boolean(set.time?.trim()) ? null : parseNumberOrNull(set.reps),
          targetRepsMax: exercise.prescriptionType === "time" || Boolean(set.time?.trim()) ? null : (parseRepTargetText(set.reps ?? "")?.max ?? null),
          repsText: exercise.prescriptionType === "time" || Boolean(set.time?.trim()) ? "" : set.reps,
          targetWeightKg: exercise.prescriptionType === "time" || Boolean(set.time?.trim()) ? null : parseWeightKg(set.weight),
          weightText: exercise.prescriptionType === "time" || Boolean(set.time?.trim()) ? "" : set.weight,
          targetRpe: exercise.prescriptionType === "time" || Boolean(set.time?.trim()) || effortMode !== "rpe"
            ? null
            : parseNumberOrNull(getLegacySetEffortValue(set)),
          timeText: set.time || "",
          targetDurationSeconds: set.time ? parseDurationInputToSeconds(set.time) : null,
          targetRir: exercise.prescriptionType === "time" || Boolean(set.time?.trim()) || effortMode !== "rir"
            ? null
            : parseNumberOrNull(getLegacySetEffortValue(set)),
          targetPercent1rm: null,
          tempo: "",
          notes: "",
        }))
        .filter((set) => !isWarmupSetType(set.setType)),
    }];
  });

  return {
    content: {
      blocks: [{
        id: "main",
        orderIndex: 0,
        label: "Main Block",
        exercises,
      }],
    },
    issues,
  };
}

function formatLegacyExerciseSetGuidance(
  exercise: SavedRoutine["exercises"][number],
  set: SavedRoutine["exercises"][number]["sets"][number],
): string {
  const marker = formatExerciseSetTypeMarker(coerceExerciseSetType(set));
  if (exercise.prescriptionType === "time" || Boolean(set.time?.trim())) {
    return `${set.time?.trim() || "0:00"}${marker}`;
  }

  let part = set.reps?.trim() || "0";
  if (set.weight?.trim()) {
    part += ` @ ${set.weight.trim()}`;
  }

  const effort = getLegacySetEffortValue(set);
  if (effort) {
    part += ` ${getLegacyExerciseEffortMode(exercise) === "rir" ? "RIR" : "RPE"} ${effort}`;
  }

  return `${part}${marker}`;
}

function buildLegacyExerciseGuidanceLines(routine: SavedRoutine): string[] {
  return routine.exercises
    .map((exercise) => {
      const setParts = exercise.sets.map((set) => formatLegacyExerciseSetGuidance(exercise, set));
      let line = `${exercise.name}: ${setParts.join(", ") || "open"}`;
      line += ` [Rest: ${exercise.restSeconds}s]`;
      if (exercise.notes.trim()) {
        line += ` — ${exercise.notes.trim()}`;
      }
      return line;
    })
    .filter(Boolean);
}

function buildProtocolContent(routine: SavedRoutine): ProtocolContentSnapshot {
  const noteLines = routine.notes
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const exerciseLines = buildLegacyExerciseGuidanceLines(routine);
  const sourceLines = exerciseLines.length > 0
    ? [...exerciseLines, ...noteLines]
    : noteLines;

  return {
    steps: sourceLines.map((description, index) => ({
      id: `step-${index}`,
      stepOrder: index,
      stepType: index === 0 ? "warmup" : "active",
      durationType: "open",
      durationValue: null,
      distanceUnit: null,
      targetType: "open",
      targetValue: null,
      repeatCount: null,
      repeatGroup: null,
      description,
      notes: "",
    })),
  };
}

export function migrateSavedRoutineToTemplateDraft(input: {
  routine: SavedRoutine;
  ownerUserId: string;
  templateId?: string;
  templateVersionId?: string;
}): LegacyTemplateDraft {
  const sessionMeta = getSessionTypeMetaFromLabel(input.routine.type);
  const classification = normalizeSessionClassification({
    type: input.routine.type,
    sessionTypeKey: input.routine.sessionTypeKey,
    sessionTypeLabel: input.routine.sessionTypeLabel,
    workoutFormat: input.routine.workoutFormat,
    sessionIntent: input.routine.sessionIntent,
    hasStructuredExercises: input.routine.exercises.length > 0,
  });
  const templateId = input.templateId ?? crypto.randomUUID();
  const templateVersionId = input.templateVersionId ?? crypto.randomUUID();

  const strengthResult = isWorkoutFormatExerciseBased(classification.workoutFormat)
    ? buildStrengthContent(input.routine)
    : null;

  const content = strengthResult
    ? strengthResult.content
    : buildProtocolContent(input.routine);

  return {
    template: {
      id: templateId,
      ownerUserId: input.ownerUserId,
      origin: "user",
      lifecycleState: "active",
      latestVersionId: templateVersionId,
    },
    templateVersion: {
      id: templateVersionId,
      templateId,
      versionNumber: 1,
      templateKind: sessionMeta.templateKind,
      templateType: sessionMeta.templateType,
      contentType: workoutFormatToContentType(classification.workoutFormat),
      contentSubtype: sessionMeta.contentSubtype,
      sessionTypeKey: classification.sessionTypeKey,
      sessionTypeLabel: classification.sessionTypeLabel,
      name: input.routine.name,
      description: input.routine.notes || "",
      defaultPhase: "Base",
      defaultDurationMinutes: input.routine.duration,
      tags: [],
      iconKey: null,
      accentColor: input.routine.color || null,
      content,
    },
    issues: strengthResult?.issues ?? [],
    canAutoPublish: (strengthResult?.issues.length ?? 0) === 0,
  };
}

export function migrateSavedRoutinesToTemplateDrafts(input: {
  routines: SavedRoutine[];
  ownerUserId: string;
}): LegacyTemplateDraft[] {
  return input.routines.map((routine) => migrateSavedRoutineToTemplateDraft({
    routine,
    ownerUserId: input.ownerUserId,
  }));
}
