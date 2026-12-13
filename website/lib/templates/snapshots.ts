import { z } from "zod";
import { formatDurationSeconds, formatRepTarget } from "../plans/strengthProtocol.ts";
import {
  DEFAULT_EXERCISE_SET_TYPE,
  EXERCISE_SET_TYPES,
  formatExerciseSetTypeMarker,
  isWarmupSetType,
  normalizeDeviceExerciseSetType,
  normalizeExerciseSetType,
  serializeExerciseSetTypeForDevice,
  type ExerciseSetType,
} from "../plans/setTypes.ts";

import {
  getSessionTypeMetaFromKey,
  getSessionTypeMetaFromLabel,
  isWorkoutFormatExerciseBased,
  normalizeSessionClassification,
  workoutFormatToContentType,
  type BuilderTemplateKind,
  type SessionIntent,
  type TemplateContentType,
  type WorkoutFormat,
} from "./sessionTypes.ts";

z.config({ jitless: true });

export const templateOriginSchema = z.enum(["system", "user"]);
export const templateVisibilityStateSchema = z.enum(["visible", "hidden"]);
export const workoutFormatSchema = z.enum([
  "strength_lift",
  "recovery_exercise",
  "cardio",
  "mobility",
  "rest",
  "mixed_conditioning",
]);
export const sessionIntentSchema = z.enum([
  "recovery_active",
  "strength",
  "hypertrophy",
  "deload",
  "skill",
  "general_fitness",
]);

/**
 * Values the backend writes into stored snapshots that the web names
 * differently. The AI change functions (backend migration 20261107120050)
 * store workoutFormat "strength" and "mixed" and a step type "rest"; read as
 * the web's "strength_lift", "derive it from the session type" and "recover",
 * so those plans load instead of losing their snapshot.
 */
const STORED_WORKOUT_FORMATS: Record<string, string | undefined> = { strength: "strength_lift", mixed: undefined };
const storedWorkoutFormatSchema = z.preprocess(
  (value) => (typeof value === "string" && Object.hasOwn(STORED_WORKOUT_FORMATS, value) ? STORED_WORKOUT_FORMATS[value] : value),
  workoutFormatSchema.optional(),
);
const STORED_STEP_TYPES: Record<string, string> = { rest: "recover" };

export const exerciseRefSchema = z.object({
  sourceType: z.enum(["official", "user"]),
  sourceId: z.string().min(1).max(200),
});

export const exerciseSnapshotSchema = z.object({
  displayLabel: z.string().min(1).max(200),
  equipmentLabel: z.string().max(200),
  deterministicLabel: z.string().max(200),
  loggedMetrics: z.array(z.string().max(50)).max(10).default([]),
  canonical_name: z.string().max(200),
  variation: z.string().max(200).nullable().optional(),
  position: z.string().max(200).nullable().optional(),
  grip: z.string().max(200).nullable().optional(),
  equipment: z.string().max(200).nullable().optional(),
});

const strengthSetTypeSchema = z.preprocess(
  (value) => normalizeExerciseSetType(typeof value === "string" ? value : undefined),
  z.enum(EXERCISE_SET_TYPES),
);

export const strengthSetSchema = z.object({
  setType: strengthSetTypeSchema.default(DEFAULT_EXERCISE_SET_TYPE),
  set_type: z.preprocess(
    (value) => normalizeDeviceExerciseSetType(typeof value === "string" ? value : undefined),
    z.enum(["W", "D", "F"]).nullable(),
  ).default(null),
  setOrder: z.number().int().min(0).default(0),
  prescriptionType: z.enum(["reps", "time"]).default("reps"),
  targetReps: z.number().int().min(0).nullable().default(null),
  targetRepsMax: z.number().int().min(1).nullable().default(null),
  repsText: z.string().max(50).default(""),
  targetWeightKg: z.number().min(0).nullable().default(null),
  weightText: z.string().max(50).default(""),
  targetRpe: z.number().min(0).max(10).nullable().default(null),
  timeText: z.string().max(50).default(""),
  targetDurationSeconds: z.number().int().min(0).nullable().default(null),
  targetRir: z.number().min(0).max(10).nullable().default(null),
  targetPercent1rm: z.number().min(0).max(300).nullable().default(null),
  tempo: z.string().max(50).default(""),
  notes: z.string().max(500).default(""),
}).transform((set) => ({
  ...set,
  set_type: set.set_type ?? serializeExerciseSetTypeForDevice(set.setType),
}));

export const strengthExerciseSchema = z.object({
  id: z.string().min(1).max(200),
  orderIndex: z.number().int().min(0),
  exerciseRef: exerciseRefSchema,
  exerciseSnapshot: exerciseSnapshotSchema,
  restSeconds: z.number().int().min(0).default(90),
  warmupRestSeconds: z.number().int().min(0).default(90),
  notes: z.string().max(1000).default(""),
  cues: z.string().max(1000).default(""),
  loadPrescription: z.object({
    type: z.enum(["open", "weight_kg", "percent_1rm", "bodyweight"]).default("open"),
    value: z.number().nullable().default(null),
  }).default({ type: "open", value: null }),
  effortTarget: z.object({
    type: z.enum(["open", "rpe", "rir", "percent_1rm"]).default("open"),
    value: z.number().nullable().default(null),
  }).default({ type: "open", value: null }),
  warmupSets: z.array(strengthSetSchema).default([]),
  workingSets: z.array(strengthSetSchema).default([]),
});

export const strengthBlockSchema = z.object({
  id: z.string().min(1).max(200),
  orderIndex: z.number().int().min(0),
  label: z.string().max(200).default("Main Block"),
  exercises: z.array(strengthExerciseSchema).default([]),
});

export const strengthContentSchema = z.object({
  blocks: z.array(strengthBlockSchema).min(1),
});

export const protocolStepSchema = z.object({
  id: z.string().min(1).max(200),
  stepOrder: z.number().int().min(0),
  stepType: z.preprocess(
    (value) => (typeof value === "string" && Object.hasOwn(STORED_STEP_TYPES, value) ? STORED_STEP_TYPES[value] : value),
    z.enum(["warmup", "active", "cooldown", "recover", "repeat"]),
  ),
  durationType: z.enum(["time", "distance", "open"]),
  durationValue: z.number().nullable().default(null),
  distanceUnit: z.enum(["mi", "km", "m", "yd"]).nullable().optional(),
  targetType: z.enum(["hr_zone", "power", "cadence", "pace", "open"]),
  targetValue: z.number().nullable().default(null),
  targetLow: z.number().nullable().optional(),
  targetHigh: z.number().nullable().optional(),
  repeatCount: z.number().int().min(1).nullable().default(null),
  repeatGroup: z.number().int().min(0).nullable().default(null),
  description: z.string().max(1000),
  notes: z.string().max(1000).default(""),
});

export const protocolContentSchema = z.object({
  steps: z.array(protocolStepSchema),
});

export const templateProvenanceSchema = z.object({
  sourceTemplateId: z.string().uuid().nullable().default(null),
  sourceTemplateVersionId: z.string().uuid().nullable().default(null),
  templateOrigin: templateOriginSchema.nullable().default(null),
  isDetached: z.boolean().default(false),
  detachedFromTemplateVersionId: z.string().uuid().nullable().default(null),
});

export const sessionSnapshotDisplaySchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(1000).default(""),
  defaultDurationMinutes: z.number().int().min(0).default(0),
  phase: z.string().max(50).default("Base"),
  tags: z.array(z.string().max(50)).default([]),
  iconKey: z.string().max(100).nullable().default(null),
  accentColor: z.string().max(20).nullable().default(null),
  templateKind: z.enum(["workout", "recovery"]).default("workout"),
});

const baseSessionSnapshotSchema = z.object({
  snapshotVersion: z.literal("1"),
  sessionTypeKey: z.string().min(1).max(100),
  sessionTypeLabel: z.string().min(1).max(100),
  workoutFormat: storedWorkoutFormatSchema,
  sessionIntent: sessionIntentSchema.optional(),
  contentType: z.enum(["strength_v1", "protocol_v1"]),
  contentSubtype: z.string().min(1).max(100),
  provenance: templateProvenanceSchema,
  display: sessionSnapshotDisplaySchema,
});

export const strengthSessionSnapshotSchema = baseSessionSnapshotSchema.extend({
  contentType: z.literal("strength_v1"),
  content: strengthContentSchema,
});

export const protocolSessionSnapshotSchema = baseSessionSnapshotSchema.extend({
  contentType: z.literal("protocol_v1"),
  content: protocolContentSchema,
});

const rawSessionSnapshotSchema = z.union([
  strengthSessionSnapshotSchema,
  protocolSessionSnapshotSchema,
]);

export const sessionSnapshotSchema = rawSessionSnapshotSchema.transform((snapshot) => {
  const classification = normalizeSessionClassification({
    type: snapshot.sessionTypeLabel,
    sessionTypeKey: snapshot.sessionTypeKey,
    sessionTypeLabel: snapshot.sessionTypeLabel,
    workoutFormat: snapshot.workoutFormat,
    sessionIntent: snapshot.sessionIntent,
    contentType: snapshot.contentType,
    hasStructuredExercises: snapshot.contentType === "strength_v1",
  });

  return {
    ...snapshot,
    sessionTypeKey: classification.sessionTypeKey,
    sessionTypeLabel: classification.sessionTypeLabel,
    workoutFormat: classification.workoutFormat,
    sessionIntent: classification.sessionIntent,
  };
});

export type ExerciseRef = z.infer<typeof exerciseRefSchema>;
export type ExerciseSnapshot = z.infer<typeof exerciseSnapshotSchema>;
export type StrengthSetSnapshot = z.infer<typeof strengthSetSchema>;
export type StrengthExerciseSnapshot = z.infer<typeof strengthExerciseSchema>;
export type StrengthBlockSnapshot = z.infer<typeof strengthBlockSchema>;
export type StrengthContentSnapshot = z.infer<typeof strengthContentSchema>;
export type ProtocolStepSnapshot = z.infer<typeof protocolStepSchema>;
export type ProtocolContentSnapshot = z.infer<typeof protocolContentSchema>;
export type TemplateProvenanceSnapshot = z.infer<typeof templateProvenanceSchema>;
export type SessionSnapshot = z.output<typeof sessionSnapshotSchema>;

interface SnapshotSourceSessionLike {
  type: string;
  phase: string;
  duration: number;
  exercise: string;
  notes: string;
  sessionTypeKey?: string;
  sessionTypeLabel?: string;
  workoutFormat?: WorkoutFormat;
  sessionIntent?: SessionIntent;
  sourceTemplateId?: string | null;
  sourceTemplateVersionId?: string | null;
  sourceTemplateOrigin?: "system" | "user" | null;
  isDetached?: boolean;
  detachedFromTemplateVersionId?: string | null;
}

interface SnapshotStrengthRowLike {
  lineIndex: number;
  sourceType: "official" | "user";
  sourceId: string;
  displayLabel: string;
  equipmentLabel: string;
  deterministicLabel: string;
  loggedMetrics?: string[];
  canonical_name: string;
  variation?: string | null;
  position?: string | null;
  grip?: string | null;
  equipment?: string | null;
  orderIndex: number;
  restTimerSeconds: number;
  warmupRestTimerSeconds: number;
  notes: string;
  sets: Array<{
    setNumber: number;
    prescriptionType?: "reps" | "time";
    targetReps: number;
    targetRepsMax?: number | null;
    targetWeightKg: number;
    targetRpe: number | null;
    targetRir?: number | null;
    timeText?: string;
    targetDurationSeconds?: number | null;
    setType: string | null;
  }>;
}

interface SnapshotProtocolRowLike {
  stepOrder: number;
  stepType: "warmup" | "active" | "cooldown" | "recover" | "repeat";
  durationType: "time" | "distance" | "open";
  durationValue: number | null;
  distanceUnit?: "mi" | "km" | "m" | "yd" | null;
  targetType: "hr_zone" | "power" | "cadence" | "pace" | "open";
  targetValue: number | null;
  targetLow?: number | null;
  targetHigh?: number | null;
  repeatCount: number | null;
  repeatGroup: number | null;
  description: string;
  notes: string;
}

export interface CompiledSessionSnapshotInput {
  session: SnapshotSourceSessionLike;
  liftingRows?: SnapshotStrengthRowLike[];
  stepRows?: SnapshotProtocolRowLike[];
  tags?: string[];
  iconKey?: string | null;
  accentColor?: string | null;
  templateKind?: BuilderTemplateKind;
}

export function normalizeSessionSnapshot(input: unknown): SessionSnapshot {
  return sessionSnapshotSchema.parse(input);
}

export interface TemplateVersionSnapshotInput {
  templateId: string;
  templateVersionId: string;
  templateOrigin: "system" | "user";
  templateKind: BuilderTemplateKind;
  sessionTypeKey: string;
  sessionTypeLabel: string;
  contentType: TemplateContentType;
  contentSubtype: string;
  name: string;
  description: string;
  defaultDurationMinutes: number;
  defaultPhase: string;
  tags: string[];
  iconKey: string | null;
  accentColor: string | null;
  content: SessionSnapshot["content"];
  workoutFormat?: WorkoutFormat;
  sessionIntent?: SessionIntent;
  isDetached?: boolean;
  detachedFromTemplateVersionId?: string | null;
}

export function buildSessionSnapshotFromTemplateVersion(
  input: TemplateVersionSnapshotInput,
): SessionSnapshot {
  const classification = normalizeSessionClassification({
    type: input.sessionTypeLabel,
    sessionTypeKey: input.sessionTypeKey,
    sessionTypeLabel: input.sessionTypeLabel,
    workoutFormat: input.workoutFormat,
    sessionIntent: input.sessionIntent,
    contentType: input.contentType,
    hasStructuredExercises: input.contentType === "strength_v1",
  });

  const snapshot = {
    snapshotVersion: "1" as const,
    sessionTypeKey: classification.sessionTypeKey,
    sessionTypeLabel: classification.sessionTypeLabel,
    workoutFormat: classification.workoutFormat,
    sessionIntent: classification.sessionIntent,
    contentType: workoutFormatToContentType(classification.workoutFormat),
    contentSubtype: input.contentSubtype,
    provenance: {
      sourceTemplateId: input.templateId,
      sourceTemplateVersionId: input.templateVersionId,
      templateOrigin: input.templateOrigin,
      isDetached: input.isDetached ?? false,
      detachedFromTemplateVersionId: input.detachedFromTemplateVersionId ?? null,
    },
    display: {
      name: input.name,
      description: input.description,
      defaultDurationMinutes: input.defaultDurationMinutes,
      phase: input.defaultPhase,
      tags: input.tags,
      iconKey: input.iconKey,
      accentColor: input.accentColor,
      templateKind: input.templateKind,
    },
    content: input.content,
  };

  return normalizeSessionSnapshot(snapshot);
}

function convertKgToWeightText(weightKg: number): string {
  if (!weightKg || weightKg <= 0) {
    return "";
  }

  const weightLbs = Math.round(weightKg * 2.20462);
  if (weightLbs <= 50 && weightLbs >= 40) {
    return "bar";
  }

  return `${weightLbs}lb`;
}

function buildStrengthSetSnapshot(
  set: SnapshotStrengthRowLike["sets"][number],
  setOrder: number,
): StrengthSetSnapshot {
  return {
    setType: normalizeExerciseSetType(set.setType),
    set_type: serializeExerciseSetTypeForDevice(set.setType),
    setOrder,
    prescriptionType: set.targetDurationSeconds != null || set.prescriptionType === "time" ? "time" : "reps",
    targetReps: set.targetDurationSeconds != null ? null : (set.targetReps || null),
    targetRepsMax: set.targetDurationSeconds != null || !set.targetReps || !set.targetRepsMax || set.targetRepsMax <= set.targetReps
      ? null
      : set.targetRepsMax,
    repsText: set.targetDurationSeconds != null ? "" : (set.targetReps ? formatRepTarget(set.targetReps, set.targetRepsMax) : ""),
    targetWeightKg: set.targetDurationSeconds != null ? null : (set.targetWeightKg || null),
    weightText: set.targetDurationSeconds != null ? "" : convertKgToWeightText(set.targetWeightKg || 0),
    targetRpe: set.targetDurationSeconds != null ? null : (set.targetRpe ?? null),
    targetRir: set.targetDurationSeconds != null ? null : (set.targetRir ?? null),
    timeText: set.targetDurationSeconds != null
      ? (set.timeText || formatDurationSeconds(set.targetDurationSeconds))
      : "",
    targetDurationSeconds: set.targetDurationSeconds ?? null,
    targetPercent1rm: null,
    tempo: "",
    notes: "",
  };
}

function getOrderedStrengthSets(exercise: StrengthExerciseSnapshot): StrengthSetSnapshot[] {
  return [...exercise.warmupSets, ...exercise.workingSets]
    .sort((left, right) => left.setOrder - right.setOrder);
}

function buildStrengthExerciseSnapshot(row: SnapshotStrengthRowLike): StrengthExerciseSnapshot {
  const warmupSets = row.sets
    .map((set, index) => buildStrengthSetSnapshot(set, index))
    .filter((set) => isWarmupSetType(set.setType));
  const workingSets = row.sets
    .map((set, index) => buildStrengthSetSnapshot(set, index))
    .filter((set) => !isWarmupSetType(set.setType));

  const firstLoadedWorkingSet = workingSets.find(
    (set) => set.prescriptionType !== "time" && set.targetWeightKg != null && set.targetWeightKg > 0,
  );
  const firstEffortWorkingSet = workingSets.find(
    (set) => set.prescriptionType !== "time" && (set.targetRpe != null || set.targetRir != null),
  );

  return {
    id: `exercise-${row.lineIndex}`,
    orderIndex: row.orderIndex,
    exerciseRef: {
      sourceType: row.sourceType,
      sourceId: row.sourceId,
    },
    exerciseSnapshot: {
      displayLabel: row.displayLabel,
      equipmentLabel: row.equipmentLabel,
      deterministicLabel: row.deterministicLabel,
      loggedMetrics: [...(row.loggedMetrics ?? [])],
      canonical_name: row.canonical_name,
      variation: row.variation ?? null,
      position: row.position ?? null,
      grip: row.grip ?? null,
      equipment: row.equipment ?? null,
    },
    restSeconds: row.restTimerSeconds || 90,
    warmupRestSeconds: row.warmupRestTimerSeconds || row.restTimerSeconds || 90,
    notes: row.notes || "",
    cues: "",
    loadPrescription: firstLoadedWorkingSet
      ? { type: "weight_kg", value: firstLoadedWorkingSet.targetWeightKg }
      : { type: "open", value: null },
    effortTarget: firstEffortWorkingSet
      ? {
          type: firstEffortWorkingSet.targetRir != null ? "rir" : "rpe",
          value: firstEffortWorkingSet.targetRir ?? firstEffortWorkingSet.targetRpe,
        }
      : { type: "open", value: null },
    warmupSets,
    workingSets,
  };
}

export function buildSessionSnapshotFromCompiledSession(
  input: CompiledSessionSnapshotInput,
): SessionSnapshot {
  const sessionTypeMeta = input.session.sessionTypeKey
    ? getSessionTypeMetaFromKey(
        input.session.sessionTypeKey,
        input.session.sessionTypeLabel || input.session.type,
      )
    : getSessionTypeMetaFromLabel(input.session.type);
  const classification = normalizeSessionClassification({
    type: input.session.type,
    sessionTypeKey: input.session.sessionTypeKey,
    sessionTypeLabel: input.session.sessionTypeLabel,
    workoutFormat: input.session.workoutFormat,
    sessionIntent: input.session.sessionIntent,
    contentType: input.liftingRows?.length ? "strength_v1" : null,
    hasStructuredExercises: (input.liftingRows?.length ?? 0) > 0,
  });

  const base = {
    snapshotVersion: "1" as const,
    sessionTypeKey: classification.sessionTypeKey,
    sessionTypeLabel: classification.sessionTypeLabel,
    workoutFormat: classification.workoutFormat,
    sessionIntent: classification.sessionIntent,
    contentSubtype: sessionTypeMeta.contentSubtype,
    provenance: {
      sourceTemplateId: input.session.sourceTemplateId ?? null,
      sourceTemplateVersionId: input.session.sourceTemplateVersionId ?? null,
      templateOrigin: input.session.sourceTemplateOrigin ?? null,
      isDetached: input.session.isDetached ?? !(input.session.sourceTemplateId && input.session.sourceTemplateVersionId),
      detachedFromTemplateVersionId: input.session.detachedFromTemplateVersionId ?? null,
    },
    display: {
      name: input.session.exercise || input.session.type,
      description: input.session.notes || "",
      defaultDurationMinutes: input.session.duration || 0,
      phase: input.session.phase || "Base",
      tags: input.tags ?? [],
      iconKey: input.iconKey ?? null,
      accentColor: input.accentColor ?? null,
      templateKind: input.templateKind || sessionTypeMeta.templateKind,
    },
  };

  if (isWorkoutFormatExerciseBased(classification.workoutFormat)) {
    return {
      ...base,
      contentType: "strength_v1",
      content: {
        blocks: [
          {
            id: "main",
            orderIndex: 0,
            label: "Main Block",
            exercises: (input.liftingRows ?? []).map(buildStrengthExerciseSnapshot),
          },
        ],
      },
    };
  }

  const protocolRows = input.stepRows?.length
    ? input.stepRows
    : (input.liftingRows ?? []).map((row, index) => ({
        stepOrder: index,
        stepType: "active" as const,
        durationType: "open" as const,
        durationValue: null,
        distanceUnit: null,
        targetType: "open" as const,
        targetValue: null,
        targetLow: null,
        targetHigh: null,
        repeatCount: null,
        repeatGroup: null,
        description: renderStrengthExerciseToProtocolLine(buildStrengthExerciseSnapshot(row)),
        notes: row.notes || "",
      }));

  return {
    ...base,
    contentType: "protocol_v1",
    content: {
      steps: protocolRows.map((row, index) => ({
        id: `step-${index}`,
        stepOrder: row.stepOrder,
        stepType: row.stepType,
        durationType: row.durationType,
        durationValue: row.durationValue ?? null,
        distanceUnit: row.distanceUnit ?? null,
        targetType: row.targetType,
        targetValue: row.targetValue ?? null,
        targetLow: row.targetLow ?? null,
        targetHigh: row.targetHigh ?? null,
        repeatCount: row.repeatCount ?? null,
        repeatGroup: row.repeatGroup ?? null,
        description: row.description,
        notes: row.notes || "",
      })),
    },
  };
}

function formatStrengthSet(set: StrengthSetSnapshot): string {
  if (set.targetDurationSeconds != null || set.prescriptionType === "time" || set.timeText) {
    return ((set.timeText || formatDurationSeconds(set.targetDurationSeconds ?? 0)).trim() || "0:00")
      + formatExerciseSetTypeMarker(set.setType);
  }

  const reps = set.repsText || (set.targetReps != null ? String(set.targetReps) : "");
  let part = reps || "0";

  if (set.weightText) {
    part += ` @ ${set.weightText}`;
  } else if (set.targetWeightKg != null && set.targetWeightKg > 0) {
    part += ` @ ${convertKgToWeightText(set.targetWeightKg)}`;
  }

  if (set.targetRpe != null) {
    part += ` RPE ${set.targetRpe}`;
  } else if (set.targetRir != null) {
    part += ` RIR ${set.targetRir}`;
  } else if (set.targetPercent1rm != null) {
    part += ` @ ${set.targetPercent1rm}%1RM`;
  }

  return part.trim() + formatExerciseSetTypeMarker(set.setType);
}

function renderStrengthExerciseToProtocolLine(exercise: StrengthExerciseSnapshot): string {
  const setParts = getOrderedStrengthSets(exercise).map(formatStrengthSet);
  let line = `${exercise.exerciseSnapshot.displayLabel}: ${setParts.join(", ")}`;
  line += ` [Rest: ${exercise.restSeconds}s]`;
  if (exercise.notes.trim()) {
    line += ` — ${exercise.notes.trim()}`;
  }
  return line;
}

export function renderSessionSnapshotToProtocol(snapshotInput: unknown): string {
  const snapshot = normalizeSessionSnapshot(snapshotInput);

  if (snapshot.contentType === "protocol_v1") {
    return snapshot.content.steps.map((step) => step.description).join("\n");
  }

  const lines: string[] = [];
  for (const block of snapshot.content.blocks) {
    for (const exercise of block.exercises) {
      lines.push(renderStrengthExerciseToProtocolLine(exercise));
    }
  }

  return lines.join("\n");
}
