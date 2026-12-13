import type { BuilderExerciseSelection, ExerciseEffortMode, Session } from "../../builder/types.ts";
import { buildBuilderExerciseSelection } from "../../builder/exerciseSelections.ts";
import {
  findApprovedExerciseOptionBySource,
  resolveApprovedExerciseName,
  type ApprovedExerciseCatalog,
  type ApprovedExerciseOption,
  type ApprovedExerciseSourceType,
} from "../exercises/approvedCatalog.ts";
import {
  looksLikeStructuredExerciseProtocol,
  parseRepTargetText,
  parseStrengthProtocol,
  type ParsedStrengthRow,
} from "./strengthProtocol.ts";
import { normalizeExerciseSetType, type ExerciseSetType } from "./setTypes.ts";
import { parseWeightTextToKg } from "./weightUnits.ts";
import {
  expandProtocolIntervalEntries,
  parseProtocolIntervalLineEntries,
  parseProtocolRepeatHeader,
  serializeProtocolInterval,
  serializeProtocolRepeatBlock,
  type ParsedProtocolInterval,
  type ParsedProtocolRepeatBlock,
} from "./intervalProtocol.ts";
import {
  getPlannedWorkoutTypeForSession,
  isWorkoutFormatExerciseBased,
  normalizeSessionClassification,
  sessionTypeSupportsStructuredExercises,
} from "../templates/sessionTypes.ts";
import { isValidPlanDateString } from "./planDates.ts";

export interface CompiledPlannedWorkoutSetRow {
  setNumber: number;
  prescriptionType: "reps" | "time";
  effortMode: ExerciseEffortMode;
  targetReps: number;
  /** Top of the rep range, or null for a single target. */
  targetRepsMax: number | null;
  targetWeightKg: number;
  targetRpe: number | null;
  targetRir: number | null;
  timeText: string;
  targetDurationSeconds: number | null;
  setType: ExerciseSetType;
}

export interface CompiledPlannedWorkoutExerciseRow {
  sessionId: string;
  lineIndex: number;
  originalName: string;
  sourceType: ApprovedExerciseSourceType;
  sourceId: string;
  displayLabel: string;
  equipmentLabel: string;
  deterministicLabel: string;
  loggedMetrics?: string[];
  canonical_name: string;
  variation: string | null | undefined;
  position: string | null | undefined;
  grip: string | null | undefined;
  equipment: string | null | undefined;
  orderIndex: number;
  restTimerSeconds: number;
  warmupRestTimerSeconds: number;
  targetSets: number;
  targetReps: number;
  notes: string;
  sets: CompiledPlannedWorkoutSetRow[];
}

export interface CompiledPlannedWorkoutStepRow {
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

export interface CompiledPlanSession {
  sessionId: string;
  workoutType: string;
  displayName: string;
  liftingRows: CompiledPlannedWorkoutExerciseRow[];
  stepRows: CompiledPlannedWorkoutStepRow[];
}

export interface BuilderCompileDraftSession {
  sessionId: string;
  workoutType: string;
  displayName: string;
  parsedLiftingRows: ParsedStrengthRow[];
  stepRows: CompiledPlannedWorkoutStepRow[];
}

export interface BuilderCompileDraft {
  sessions: BuilderCompileDraftSession[];
  hasStrengthSessions: boolean;
}

export interface CompilePlanIssue {
  kind:
    | "plan_invalid"
    | "session_invalid"
    | "strength_parse_error"
    | "strength_metric_mismatch"
    | "lifting_set_invalid_value"
    | "workout_step_invalid_value"
    | "unresolved_not_found"
    | "unresolved_ambiguous"
    | "auth_required_for_resolution";
  sessionId: string;
  sessionType: string;
  sessionLabel: string;
  lineIndex: number | null;
  rawLine: string;
  exerciseName: string | null;
  message: string;
  matches: ApprovedExerciseOption[];
  setNumber?: number;
  field?: string;
  rawValue?: string;
}

export interface ResolvedStrengthExerciseRow {
  orderIndex: number;
  row: ParsedStrengthRow;
  selection: BuilderExerciseSelection;
}

export type CompilePlanResult =
  | {
      status: "ok";
      compiledPlan: { sessions: CompiledPlanSession[] };
      draft: BuilderCompileDraft;
      issues: [];
    }
  | {
      status: "review";
      draft: BuilderCompileDraft;
      issues: CompilePlanIssue[];
    }
  | {
      status: "auth_required";
      draft: BuilderCompileDraft;
      issues: CompilePlanIssue[];
    };

const VALID_STEP_TYPES = ["warmup", "active", "cooldown", "recover", "repeat"] as const;
const VALID_DURATION_TYPES = ["time", "distance", "open"] as const;
const VALID_DISTANCE_UNITS = ["mi", "km", "m", "yd"] as const;
const VALID_TARGET_TYPES = ["hr_zone", "power", "cadence", "pace", "open"] as const;
const MAX_WORKOUT_STEP_TEXT_LENGTH = 1000;
const MAX_REPEAT_COUNT = 100;

function getSessionClassification(session: Session, hasStructuredExercises: boolean) {
  return normalizeSessionClassification({
    type: session.type,
    sessionTypeKey: session.sessionTypeKey,
    sessionTypeLabel: session.sessionTypeLabel,
    workoutFormat: session.workoutFormat,
    sessionIntent: session.sessionIntent,
    contentType: session.sessionSnapshot?.contentType ?? null,
    hasStructuredExercises,
  });
}

function sessionUsesStructuredExerciseFlow(session: Session): boolean {
  if (!sessionTypeSupportsStructuredExercises({
    type: session.type,
    sessionTypeKey: session.sessionTypeKey,
    sessionTypeLabel: session.sessionTypeLabel,
  })) {
    return false;
  }

  if (session.type === "strength" || session.type.startsWith("Strength:")) {
    return true;
  }

  if (isWorkoutFormatExerciseBased(session.workoutFormat || "rest")) {
    return true;
  }

  return looksLikeStructuredExerciseProtocol(session.protocol || "");
}

function parseTargetZone(raw: string): number | null {
  const match = raw.trim().match(/^Z([1-5])$/i);
  return match ? Number.parseInt(match[1], 10) : null;
}

function parseClockSeconds(raw: string): number | null {
  const match = raw.trim().match(/^(\d+):(\d{2})$/);
  if (!match) return null;
  const minutes = Number.parseInt(match[1], 10);
  const seconds = Number.parseInt(match[2], 10);
  return Number.isFinite(minutes) && Number.isFinite(seconds) ? (minutes * 60) + seconds : null;
}

function buildRangeTarget(input: {
  targetType: CompiledPlannedWorkoutStepRow["targetType"];
  rawLow: string;
  rawHigh?: string;
  transform?: (value: string) => number | null;
}): Pick<CompiledPlannedWorkoutStepRow, "targetType" | "targetValue" | "targetLow" | "targetHigh"> | null {
  const transform = input.transform ?? ((value: string) => {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : null;
  });
  const low = transform(input.rawLow);
  const high = input.rawHigh ? transform(input.rawHigh) : low;
  if (low == null || high == null) {
    return null;
  }
  return {
    targetType: input.targetType,
    targetValue: input.rawHigh ? Math.round(((low + high) / 2) * 100) / 100 : low,
    targetLow: input.rawHigh ? Math.min(low, high) : null,
    targetHigh: input.rawHigh ? Math.max(low, high) : null,
  };
}

function parseStructuredTarget(raw: string): Pick<CompiledPlannedWorkoutStepRow, "targetType" | "targetValue" | "targetLow" | "targetHigh"> {
  const target = raw.trim();
  const targetZone = parseTargetZone(target);
  if (targetZone != null) {
    return { targetType: "hr_zone", targetValue: targetZone, targetLow: null, targetHigh: null };
  }

  const powerMatch = target.match(/^(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?\s*(?:%?\s*FTP|w|watts?)$/i);
  if (powerMatch) {
    const parsed = buildRangeTarget({
      targetType: "power",
      rawLow: powerMatch[1],
      rawHigh: powerMatch[2],
    });
    if (parsed) return parsed;
  }

  const cadenceMatch = target.match(/^(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?\s*(?:rpm|cadence)$/i);
  if (cadenceMatch) {
    const parsed = buildRangeTarget({
      targetType: "cadence",
      rawLow: cadenceMatch[1],
      rawHigh: cadenceMatch[2],
    });
    if (parsed) return parsed;
  }

  const paceMatch = target.match(/^(\d+:\d{2})(?:\s*-\s*(\d+:\d{2}))?\s*\/\s*100(?:m|yd)$/i);
  if (paceMatch) {
    const parsed = buildRangeTarget({
      targetType: "pace",
      rawLow: paceMatch[1],
      rawHigh: paceMatch[2],
      transform: parseClockSeconds,
    });
    if (parsed) return parsed;
  }

  return { targetType: "open", targetValue: null, targetLow: null, targetHigh: null };
}

function getStepType(intervalType: ParsedProtocolInterval["type"]): CompiledPlannedWorkoutStepRow["stepType"] {
  const stepTypeMap = {
    Warmup: "warmup",
    Work: "active",
    Recovery: "recover",
    Cooldown: "cooldown",
  } as const;

  return stepTypeMap[intervalType];
}

function buildStepRowFromInterval(
  interval: ParsedProtocolInterval,
  stepOrder: number,
): CompiledPlannedWorkoutStepRow {
  const target = parseStructuredTarget(interval.target);

  if (interval.durationSec != null) {
    return {
      stepOrder,
      stepType: getStepType(interval.type),
      durationType: "time",
      durationValue: interval.durationSec,
      targetType: target.targetType,
      targetValue: target.targetValue,
      targetLow: target.targetLow,
      targetHigh: target.targetHigh,
      repeatCount: null,
      repeatGroup: null,
      description: serializeProtocolInterval(interval),
      notes: "",
    };
  }

  if (interval.distance != null && interval.distanceUnit) {
    return {
      stepOrder,
      stepType: getStepType(interval.type),
      durationType: "distance",
      durationValue: interval.distance,
      distanceUnit: interval.distanceUnit,
      targetType: target.targetType,
      targetValue: target.targetValue,
      targetLow: target.targetLow,
      targetHigh: target.targetHigh,
      repeatCount: null,
      repeatGroup: null,
      description: serializeProtocolInterval(interval),
      notes: "",
    };
  }

  return {
    stepOrder,
    stepType: getStepType(interval.type),
    durationType: "open",
    durationValue: null,
    targetType: "open",
    targetValue: null,
    repeatCount: null,
    repeatGroup: null,
    description: serializeProtocolInterval(interval),
    notes: "",
  };
}

export function compileNonStrengthProtocolToSteps(
  protocol: string,
): CompiledPlannedWorkoutStepRow[] {
  const rows: CompiledPlannedWorkoutStepRow[] = [];
  let nextRepeatGroup = 1;
  const lines = protocol.split("\n");

  const pushRepeatBlock = (block: ParsedProtocolRepeatBlock) => {
    const repeatGroup = nextRepeatGroup;
    nextRepeatGroup += 1;
    rows.push({
      stepOrder: rows.length,
      stepType: "repeat",
      durationType: "open",
      durationValue: null,
      targetType: "open",
      targetValue: null,
      targetLow: null,
      targetHigh: null,
      repeatCount: block.repeatCount,
      repeatGroup,
      description: serializeProtocolRepeatBlock(block).split("\n")[0],
      notes: block.skipLastRecovery ? "skip_last_recovery" : "",
    });

    for (const interval of block.intervals) {
      rows.push({
        ...buildStepRowFromInterval(interval, rows.length),
        repeatGroup,
      });
    }
  };

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const rawLine = lines[lineIndex];
    const line = rawLine.trim();
    if (!line) {
      continue;
    }

    const repeatHeader = parseProtocolRepeatHeader(line);
    if (repeatHeader) {
      const childIntervals: ParsedProtocolInterval[] = [];
      let childLineIndex = lineIndex + 1;

      while (childLineIndex < lines.length) {
        const childLine = lines[childLineIndex];
        if (!childLine.trim()) {
          childLineIndex += 1;
          continue;
        }
        if (!/^\s+/.test(childLine)) {
          break;
        }

        const childEntries = parseProtocolIntervalLineEntries(childLine.trim());
        if (childEntries) {
          childIntervals.push(...expandProtocolIntervalEntries(childEntries));
        }
        childLineIndex += 1;
      }

      if (childIntervals.length > 0) {
        pushRepeatBlock({
          kind: "repeat",
          repeatCount: repeatHeader.repeatCount,
          intervals: childIntervals,
          skipLastRecovery: repeatHeader.skipLastRecovery,
          originalLine: line,
        });
        lineIndex = childLineIndex - 1;
        continue;
      }
    }

    const parsedEntries = parseProtocolIntervalLineEntries(line);
    if (parsedEntries) {
      for (const entry of parsedEntries) {
        if (entry.kind === "repeat") {
          pushRepeatBlock(entry);
        } else {
          rows.push(buildStepRowFromInterval(entry.interval, rows.length));
        }
      }
      continue;
    }

    rows.push({
      stepOrder: rows.length,
      stepType: "active",
      durationType: "open",
      durationValue: null,
      targetType: "open",
      targetValue: null,
      repeatCount: null,
      repeatGroup: null,
      description: line,
      notes: "",
    });
  }

  return rows;
}

function parseWeightToKg(weightText: string): number {
  return parseWeightTextToKg(weightText, "lbs") ?? 0;
}

function parseEffortValue(raw: string): number | null {
  if (!raw.trim()) {
    return null;
  }
  const value = Number.parseFloat(raw.trim().replace(/^(?:RPE|RIR)\s*/i, ""));
  return Number.isFinite(value) ? value : null;
}

function parseStrictIntegerText(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    return null;
  }

  const value = Number.parseInt(trimmed, 10);
  return Number.isFinite(value) ? value : null;
}

function isExactDurationOnlyMetrics(loggedMetrics?: readonly string[] | null): boolean {
  const normalized = (loggedMetrics ?? [])
    .map((metric) => metric.trim().toLowerCase())
    .filter(Boolean);

  return normalized.length === 1 && normalized[0] === "time";
}

function getSessionLabel(session: Session): string {
  return session.exercise || session.type.split(":")[1]?.trim() || session.type;
}

function getSelectionForRow(
  selectionsBySession: Record<string, BuilderExerciseSelection[]>,
  sessionId: string,
  row: ParsedStrengthRow,
): BuilderExerciseSelection | null {
  return (
    selectionsBySession[sessionId]?.find(
      (selection) => selection.lineIndex === row.lineIndex,
    ) ?? null
  );
}

function compileSetRows(row: ParsedStrengthRow): CompiledPlannedWorkoutSetRow[] {
  return row.sets.map((set, index) => ({
    setNumber: index + 1,
    prescriptionType: set.prescriptionType,
    effortMode: set.prescriptionType === "time" ? "off" : set.effortType,
    targetReps: set.prescriptionType === "time" ? 0 : set.reps,
    targetRepsMax: set.prescriptionType === "time" ? null : set.repsMax,
    targetWeightKg: set.prescriptionType === "time" ? 0 : parseWeightToKg(set.weightText),
    targetRpe: set.prescriptionType === "time" || set.effortType !== "rpe"
      ? null
      : parseEffortValue(set.effortText),
    targetRir: set.prescriptionType === "time" || set.effortType !== "rir"
      ? null
      : parseEffortValue(set.effortText),
    timeText: set.prescriptionType === "time" ? set.timeText : "",
    targetDurationSeconds: set.prescriptionType === "time" ? (set.targetDurationSeconds ?? 0) : null,
    setType: normalizeExerciseSetType(set.setType),
  }));
}

function buildResolutionIssue(input: {
  kind: CompilePlanIssue["kind"];
  session: Session;
  sessionLabel: string;
  row: ParsedStrengthRow;
  message: string;
  matches?: ApprovedExerciseOption[];
}): CompilePlanIssue {
  return {
    kind: input.kind,
    sessionId: input.session.id,
    sessionType: input.session.type,
    sessionLabel: input.sessionLabel,
    lineIndex: input.row.lineIndex,
    rawLine: input.row.rawLine,
    exerciseName: input.row.name.trim(),
    message: input.message,
    matches: input.matches ?? [],
  };
}

function buildPlanIssue(input: {
  kind: "plan_invalid" | "session_invalid";
  session?: Session | null;
  message: string;
  rawValue?: string;
  field?: string;
}): CompilePlanIssue {
  const session = input.session ?? null;
  return {
    kind: input.kind,
    sessionId: session?.id ?? "",
    sessionType: session?.type ?? "plan",
    sessionLabel: session ? getSessionLabel(session) : "Plan",
    lineIndex: null,
    rawLine: input.rawValue ?? "",
    exerciseName: null,
    message: input.message,
    matches: [],
    field: input.field,
    rawValue: input.rawValue,
  };
}

function buildLiftingSetIssue(input: {
  session: BuilderCompileDraftSession;
  row: ParsedStrengthRow;
  exercise: CompiledPlannedWorkoutExerciseRow;
  setNumber: number;
  field: string;
  rawValue: string;
  message: string;
}): CompilePlanIssue {
  return {
    kind: "lifting_set_invalid_value",
    sessionId: input.session.sessionId,
    sessionType: input.session.workoutType,
    sessionLabel: input.session.displayName,
    lineIndex: input.row.lineIndex,
    rawLine: input.row.rawLine,
    exerciseName: input.exercise.displayLabel || input.exercise.originalName,
    message: input.message,
    matches: [],
    setNumber: input.setNumber,
    field: input.field,
    rawValue: input.rawValue,
  };
}

function buildWorkoutStepIssue(input: {
  session: BuilderCompileDraftSession;
  step: CompiledPlannedWorkoutStepRow;
  field: string;
  rawValue: string;
  message: string;
}): CompilePlanIssue {
  return {
    kind: "workout_step_invalid_value",
    sessionId: input.session.sessionId,
    sessionType: input.session.workoutType,
    sessionLabel: input.session.displayName,
    lineIndex: null,
    rawLine: input.step.description,
    exerciseName: null,
    message: input.message,
    matches: [],
    field: input.field,
    rawValue: input.rawValue,
  };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isInteger(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isInteger(value);
}

function isValidOption<T extends readonly string[]>(options: T, value: unknown): value is T[number] {
  return typeof value === "string" && (options as readonly string[]).includes(value);
}

export function validateBuilderPlanBasics(input: {
  name?: string | null;
  sessions?: Session[] | null;
  startDate?: string | null;
  requireStartDate?: boolean;
}): CompilePlanIssue[] {
  const sessions = input.sessions ?? [];
  const issues: CompilePlanIssue[] = [];

  if (!input.name || input.name.trim() === "") {
    issues.push(buildPlanIssue({
      kind: "plan_invalid",
      message: "Your plan needs a name before sending to your device.",
      field: "name",
      rawValue: input.name ?? "",
    }));
  }

  if (sessions.length === 0) {
    issues.push(buildPlanIssue({
      kind: "plan_invalid",
      message: "Your plan has no sessions. Add workouts before sending to your device.",
      field: "sessions",
      rawValue: "0",
    }));
  }

  if (input.requireStartDate && !isValidPlanDateString(input.startDate || "")) {
    issues.push(buildPlanIssue({
      kind: "plan_invalid",
      message: "Invalid start date. Please select a valid date.",
      field: "startDate",
      rawValue: input.startDate ?? "",
    }));
  }

  for (const session of sessions) {
    if (Number.isNaN(Number(session.date))) {
      const rawValue = String(session.date).substring(0, 20);
      issues.push(buildPlanIssue({
        kind: "session_invalid",
        session,
        message: `Session has invalid day "${rawValue}". All session days must be numeric day numbers.`,
        field: "date",
        rawValue,
      }));
    }
  }

  return issues;
}

export function validateCompiledPlanForPublish(input: {
  draft: BuilderCompileDraft;
  compiledSessions: CompiledPlanSession[];
}): CompilePlanIssue[] {
  const issues: CompilePlanIssue[] = [];
  const draftSessionById = new Map(input.draft.sessions.map((session) => [session.sessionId, session]));

  for (const compiledSession of input.compiledSessions) {
    const draftSession = draftSessionById.get(compiledSession.sessionId);
    if (!draftSession) {
      continue;
    }

    const parsedRowByLineIndex = new Map(draftSession.parsedLiftingRows.map((row) => [row.lineIndex, row]));
    const seenStepOrders = new Set<number>();

    for (const exercise of compiledSession.liftingRows) {
      const parsedRow = parsedRowByLineIndex.get(exercise.lineIndex);
      if (!parsedRow) {
        continue;
      }

      for (const [setIndex, compiledSet] of exercise.sets.entries()) {
        const parsedSet = parsedRow.sets[setIndex];
        if (!parsedSet) {
          continue;
        }

        if (compiledSet.prescriptionType === "reps") {
          const repsText = parsedSet.repsText.trim();
          const repsValue = parseStrictIntegerText(repsText) ?? parseRepTargetText(repsText)?.min ?? null;
          if (repsValue == null) {
            issues.push(buildLiftingSetIssue({
              session: draftSession,
              row: parsedRow,
              exercise,
              setNumber: compiledSet.setNumber,
              field: "reps",
              rawValue: repsText,
              message: "Reps must be a whole number or a range like 8-12 before this plan can be sent.",
            }));
          } else if (repsValue < 0) {
            issues.push(buildLiftingSetIssue({
              session: draftSession,
              row: parsedRow,
              exercise,
              setNumber: compiledSet.setNumber,
              field: "reps",
              rawValue: repsText,
              message: "Reps cannot be negative before this plan can be sent.",
            }));
          }

          if (parsedSet.effortType === "rpe" || parsedSet.effortType === "rir") {
            const effortText = parsedSet.effortText.trim();
            const effortValue = parseEffortValue(effortText);
            const effortLabel = parsedSet.effortType.toUpperCase();
            if (effortValue == null) {
              issues.push(buildLiftingSetIssue({
                session: draftSession,
                row: parsedRow,
                exercise,
                setNumber: compiledSet.setNumber,
                field: parsedSet.effortType,
                rawValue: effortText,
                message: `${effortLabel} must be a number from 0 to 10 before this plan can be sent.`,
              }));
            } else if (effortValue < 0 || effortValue > 10) {
              issues.push(buildLiftingSetIssue({
                session: draftSession,
                row: parsedRow,
                exercise,
                setNumber: compiledSet.setNumber,
                field: parsedSet.effortType,
                rawValue: effortText,
                message: `${effortLabel} must be between 0 and 10 before this plan can be sent.`,
              }));
            }
          }
        } else {
          const durationSeconds = parsedSet.targetDurationSeconds;
          if (durationSeconds == null || !Number.isFinite(durationSeconds)) {
            issues.push(buildLiftingSetIssue({
              session: draftSession,
              row: parsedRow,
              exercise,
              setNumber: compiledSet.setNumber,
              field: "duration",
              rawValue: parsedSet.timeText,
              message: "Time-based sets need a valid duration before this plan can be sent.",
            }));
          } else if (durationSeconds < 0) {
            issues.push(buildLiftingSetIssue({
              session: draftSession,
              row: parsedRow,
              exercise,
              setNumber: compiledSet.setNumber,
              field: "duration",
              rawValue: parsedSet.timeText,
              message: "Time-based set duration cannot be negative before this plan can be sent.",
            }));
          }
        }
      }
    }

    for (const step of compiledSession.stepRows) {
      const addStepIssue = (field: string, rawValue: unknown, message: string) => {
        issues.push(buildWorkoutStepIssue({
          session: draftSession,
          step,
          field,
          rawValue: rawValue == null ? "" : String(rawValue),
          message,
        }));
      };

      if (!isInteger(step.stepOrder) || step.stepOrder < 0) {
        addStepIssue("step_order", step.stepOrder, "Workout step order must be a whole number starting at 0.");
      } else if (seenStepOrders.has(step.stepOrder)) {
        addStepIssue("step_order", step.stepOrder, "Workout step order must be unique within a session.");
      } else {
        seenStepOrders.add(step.stepOrder);
      }

      if (!isValidOption(VALID_STEP_TYPES, step.stepType)) {
        addStepIssue("step_type", step.stepType, "Workout step type is not supported by device sync.");
      }

      if (!isValidOption(VALID_DURATION_TYPES, step.durationType)) {
        addStepIssue("duration_type", step.durationType, "Workout step duration type is not supported by device sync.");
      }

      if (step.durationType === "time" || step.durationType === "distance") {
        if (!isFiniteNumber(step.durationValue)) {
          addStepIssue("duration_value", step.durationValue, "Workout step duration needs a valid number before this plan can be sent.");
        } else if (step.durationValue <= 0) {
          addStepIssue("duration_value", step.durationValue, "Workout step duration must be greater than zero before this plan can be sent.");
        }
      } else if (step.durationType === "open" && step.durationValue != null) {
        addStepIssue("duration_value", step.durationValue, "Open workout steps cannot include a duration value.");
      }

      if (step.durationType === "distance") {
        if (!isValidOption(VALID_DISTANCE_UNITS, step.distanceUnit)) {
          addStepIssue("distance_unit", step.distanceUnit, "Distance workout steps must use mi, km, m, or yd before this plan can be sent.");
        }
      } else if (step.distanceUnit != null) {
        addStepIssue("distance_unit", step.distanceUnit, "Only distance workout steps can include a distance unit.");
      }

      if (!isValidOption(VALID_TARGET_TYPES, step.targetType)) {
        addStepIssue("target_type", step.targetType, "Workout step target type is not supported by device sync.");
      }

      if (step.targetType === "open") {
        if (step.targetValue != null || step.targetLow != null || step.targetHigh != null) {
          addStepIssue("target_value", [step.targetValue, step.targetLow, step.targetHigh].filter((value) => value != null).join("-"), "Open workout steps cannot include structured target values.");
        }
      } else if (step.targetType === "hr_zone") {
        if (!isInteger(step.targetValue) || step.targetValue < 1 || step.targetValue > 5) {
          addStepIssue("target_value", step.targetValue, "Heart-rate zone targets must be a whole number from 1 to 5.");
        }
        if (step.targetLow != null || step.targetHigh != null) {
          addStepIssue("target_range", `${step.targetLow ?? ""}-${step.targetHigh ?? ""}`, "Heart-rate zone targets cannot include a range.");
        }
      } else if (step.targetType === "power" || step.targetType === "cadence" || step.targetType === "pace") {
        if (!isFiniteNumber(step.targetValue) || step.targetValue <= 0) {
          addStepIssue("target_value", step.targetValue, "Structured workout step targets must be greater than zero.");
        }

        const hasLow = step.targetLow != null;
        const hasHigh = step.targetHigh != null;
        if (hasLow !== hasHigh) {
          addStepIssue("target_range", `${step.targetLow ?? ""}-${step.targetHigh ?? ""}`, "Workout step target ranges need both a low and high value.");
        } else if (hasLow && hasHigh) {
          if (!isFiniteNumber(step.targetLow) || !isFiniteNumber(step.targetHigh) || step.targetLow <= 0 || step.targetHigh <= 0) {
            addStepIssue("target_range", `${step.targetLow}-${step.targetHigh}`, "Workout step target ranges must be greater than zero.");
          } else if (step.targetLow > step.targetHigh) {
            addStepIssue("target_range", `${step.targetLow}-${step.targetHigh}`, "Workout step target range low value cannot be greater than the high value.");
          } else if (isFiniteNumber(step.targetValue) && (step.targetValue < step.targetLow || step.targetValue > step.targetHigh)) {
            addStepIssue("target_value", step.targetValue, "Workout step target value must fall within its low/high range.");
          }
        }
      }

      if (step.stepType === "repeat") {
        if (!isInteger(step.repeatCount) || step.repeatCount < 1 || step.repeatCount > MAX_REPEAT_COUNT) {
          addStepIssue("repeat_count", step.repeatCount, `Repeat blocks must repeat 1 to ${MAX_REPEAT_COUNT} times.`);
        }
      } else if (step.repeatCount != null) {
        addStepIssue("repeat_count", step.repeatCount, "Only repeat header steps can include a repeat count.");
      }

      if (step.repeatGroup != null && (!isInteger(step.repeatGroup) || step.repeatGroup < 1)) {
        addStepIssue("repeat_group", step.repeatGroup, "Repeat group must be a positive whole number.");
      }

      if (typeof step.description !== "string" || step.description.length > MAX_WORKOUT_STEP_TEXT_LENGTH) {
        addStepIssue("description", typeof step.description === "string" ? `${step.description.length} characters` : step.description, `Workout step descriptions must be ${MAX_WORKOUT_STEP_TEXT_LENGTH} characters or fewer.`);
      }

      if (typeof step.notes !== "string" || step.notes.length > MAX_WORKOUT_STEP_TEXT_LENGTH) {
        addStepIssue("notes", typeof step.notes === "string" ? `${step.notes.length} characters` : step.notes, `Workout step notes must be ${MAX_WORKOUT_STEP_TEXT_LENGTH} characters or fewer.`);
      }
    }
  }

  return issues;
}

export function resolveStrengthSessionRows(input: {
  session: Session;
  parsedRows: ParsedStrengthRow[];
  sessionLabel?: string;
  selectionsBySession?: Record<string, BuilderExerciseSelection[]>;
  approvedCatalog?: ApprovedExerciseCatalog | null;
}): {
  resolvedRows: ResolvedStrengthExerciseRow[];
  issues: CompilePlanIssue[];
} {
  const sessionLabel = input.sessionLabel ?? getSessionLabel(input.session);
  const selectionsBySession = input.selectionsBySession ?? {};
  const issues: CompilePlanIssue[] = [];
  const resolvedRows: ResolvedStrengthExerciseRow[] = [];

  if (!input.approvedCatalog) {
    for (const row of input.parsedRows) {
      issues.push(buildResolutionIssue({
        kind: "auth_required_for_resolution",
        session: input.session,
        sessionLabel,
        row,
        message: "Sign in to resolve lifting exercises against your approved catalog.",
      }));
    }
    return { resolvedRows, issues };
  }

  for (const [orderIndex, row] of input.parsedRows.entries()) {
    const selected = getSelectionForRow(selectionsBySession, input.session.id, row);
    const selectedOption = selected
      ? findApprovedExerciseOptionBySource(
          input.approvedCatalog,
          selected.sourceType,
          selected.sourceId,
        )
      : null;

    if (selectedOption) {
      resolvedRows.push({
        orderIndex,
        row,
        selection: buildBuilderExerciseSelection(row.lineIndex, selectedOption),
      });
      continue;
    }

    const resolution = resolveApprovedExerciseName(row.name.trim(), input.approvedCatalog);
    if (resolution.status === "resolved") {
      resolvedRows.push({
        orderIndex,
        row,
        selection: buildBuilderExerciseSelection(row.lineIndex, resolution),
      });
      continue;
    }

    issues.push(buildResolutionIssue({
      kind: resolution.status,
      session: input.session,
      sessionLabel,
      row,
      message:
        resolution.status === "unresolved_ambiguous"
          ? "Exact exercise input matched more than one approved exercise."
          : "Exact exercise input did not match any approved exercise.",
      matches: resolution.matches,
    }));
  }

  return {
    resolvedRows,
    issues,
  };
}

export function compileBuilderPlan(input: {
  sessions: Session[];
  selectionsBySession?: Record<string, BuilderExerciseSelection[]>;
  approvedCatalog?: ApprovedExerciseCatalog | null;
}): CompilePlanResult {
  const selectionsBySession = input.selectionsBySession ?? {};
  const draftSessions: BuilderCompileDraftSession[] = [];
  const compiledSessions: CompiledPlanSession[] = [];
  const issues: CompilePlanIssue[] = [];
  let hasStructuredExerciseSessions = false;

  for (const session of input.sessions) {
    const structuredExerciseFlow = sessionUsesStructuredExerciseFlow(session);
    const parsed = structuredExerciseFlow
      ? parseStrengthProtocol(session.protocol || "")
      : { rows: [], issues: [] };
    const classification = getSessionClassification(
      session,
      structuredExerciseFlow && (parsed?.rows.length ?? 0) > 0,
    );
    const workoutType = getPlannedWorkoutTypeForSession({
      type: session.type,
      sessionTypeKey: classification.sessionTypeKey,
      sessionTypeLabel: classification.sessionTypeLabel,
      workoutFormat: classification.workoutFormat,
      sessionIntent: classification.sessionIntent,
      contentType: session.sessionSnapshot?.contentType ?? null,
      hasStructuredExercises: structuredExerciseFlow && (parsed?.rows.length ?? 0) > 0,
    });
    const displayName = getSessionLabel(session);

    if (!structuredExerciseFlow || !isWorkoutFormatExerciseBased(classification.workoutFormat)) {
      const stepRows = compileNonStrengthProtocolToSteps(session.protocol || "");
      draftSessions.push({
        sessionId: session.id,
        workoutType,
        displayName,
        parsedLiftingRows: [],
        stepRows,
      });
      compiledSessions.push({
        sessionId: session.id,
        workoutType,
        displayName,
        liftingRows: [],
        stepRows,
      });
      continue;
    }

    hasStructuredExerciseSessions = hasStructuredExerciseSessions || (parsed?.rows.length ?? 0) > 0;
    for (const parserIssue of parsed.issues) {
      issues.push({
        kind: "strength_parse_error",
        sessionId: session.id,
        sessionType: session.type,
        sessionLabel: displayName,
        lineIndex: parserIssue.lineIndex,
        rawLine: parserIssue.rawLine,
        exerciseName: null,
        message: parserIssue.message,
        matches: [],
      });
    }

    draftSessions.push({
      sessionId: session.id,
      workoutType,
      displayName,
      parsedLiftingRows: parsed.rows,
      stepRows: [],
    });

    const compiledLiftingRows: CompiledPlannedWorkoutExerciseRow[] = [];
    const resolutionResult = resolveStrengthSessionRows({
      session,
      parsedRows: parsed.rows,
      sessionLabel: displayName,
      selectionsBySession,
      approvedCatalog: input.approvedCatalog,
    });
    issues.push(...resolutionResult.issues);

    for (const resolvedRow of resolutionResult.resolvedRows) {
      if (
        isExactDurationOnlyMetrics(resolvedRow.selection.loggedMetrics)
        && resolvedRow.row.sets.some((set) => set.prescriptionType !== "time")
      ) {
        issues.push(buildResolutionIssue({
          kind: "strength_metric_mismatch",
          session,
          sessionLabel: displayName,
          row: resolvedRow.row,
          message: `${resolvedRow.selection.displayLabel || resolvedRow.row.name.trim()} is duration-only; use time sets such as 0:30 or 30s.`,
        }));
      }

      compiledLiftingRows.push({
        sessionId: session.id,
        lineIndex: resolvedRow.row.lineIndex,
        originalName: resolvedRow.row.name.trim(),
        sourceType: resolvedRow.selection.sourceType,
        sourceId: resolvedRow.selection.sourceId,
        displayLabel: resolvedRow.selection.displayLabel,
        equipmentLabel: resolvedRow.selection.equipmentLabel,
        deterministicLabel: resolvedRow.selection.deterministicLabel,
        loggedMetrics: [...(resolvedRow.selection.loggedMetrics ?? [])],
        canonical_name: resolvedRow.selection.canonical_name,
        variation: resolvedRow.selection.variation,
        position: resolvedRow.selection.position,
        grip: resolvedRow.selection.grip,
        equipment: resolvedRow.selection.equipment,
        orderIndex: resolvedRow.orderIndex,
        restTimerSeconds: resolvedRow.row.restSeconds,
        warmupRestTimerSeconds: 60,
        targetSets: resolvedRow.row.sets.length,
        targetReps: resolvedRow.row.sets[0]?.prescriptionType === "time" ? 0 : (resolvedRow.row.sets[0]?.reps ?? 0),
        notes: resolvedRow.row.notes,
        sets: compileSetRows(resolvedRow.row),
      });
    }

    compiledSessions.push({
      sessionId: session.id,
      workoutType,
      displayName,
      liftingRows: compiledLiftingRows,
      stepRows: [],
    });
  }

  const draft: BuilderCompileDraft = {
    sessions: draftSessions,
    hasStrengthSessions: hasStructuredExerciseSessions,
  };

  if (hasStructuredExerciseSessions && !input.approvedCatalog) {
    return {
      status: "auth_required",
      draft,
      issues,
    };
  }

  if (issues.length > 0) {
    return {
      status: "review",
      draft,
      issues,
    };
  }

  return {
    status: "ok",
    compiledPlan: {
      sessions: compiledSessions,
    },
    draft,
    issues: [],
  };
}
