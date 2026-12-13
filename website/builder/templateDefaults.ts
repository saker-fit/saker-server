import {
  buildSessionSnapshotFromCompiledSession,
  normalizeSessionSnapshot,
  renderSessionSnapshotToProtocol,
  type SessionSnapshot,
} from "../lib/templates/snapshots.ts";
import {
  getCompatibleSessionTypeLabels,
  getSessionTypeMetaFromLabel,
  normalizeSessionClassification,
  normalizeLegacySessionType,
  isSessionTypeLabelCompatible,
  type BuilderTemplateKind,
  type TemplateContentType,
} from "../lib/templates/sessionTypes.ts";
import type { Session, WorkoutTemplate } from "./types.ts";

type TemplateDefaults = WorkoutTemplate["defaults"];

interface TemplateCompatibilityContext {
  templateKind: BuilderTemplateKind;
  contentType: TemplateContentType;
}

function getTemplateCompatibilityContext(template: WorkoutTemplate): TemplateCompatibilityContext {
  if (template.templateKind && template.contentType) {
    return {
      templateKind: template.templateKind,
      contentType: template.contentType,
    };
  }

  if (template.sessionSnapshot) {
    const snapshot = normalizeSessionSnapshot(template.sessionSnapshot);
    return {
      templateKind: snapshot.display.templateKind,
      contentType: snapshot.contentType,
    };
  }

  const fallbackLabel = template.defaults.sessionTypeLabel
    || template.defaults.type
    || template.label;
  const sessionTypeMeta = getSessionTypeMetaFromLabel(fallbackLabel);
  return {
    templateKind: template.templateKind || sessionTypeMeta.templateKind,
    contentType: template.contentType || sessionTypeMeta.contentType,
  };
}

function getTemplateBaseDefaults(template: WorkoutTemplate): TemplateDefaults {
  return template.defaults;
}

function getCompatibleSessionTypeLabel(
  template: WorkoutTemplate,
  requestedLabel?: string,
): string {
  const baseDefaults = getTemplateBaseDefaults(template);
  const fallbackLabel = baseDefaults.sessionTypeLabel
    || baseDefaults.type
    || template.sessionSnapshot?.sessionTypeLabel
    || template.label;

  if (!requestedLabel) {
    return fallbackLabel;
  }

  const compatibility = getTemplateCompatibilityContext(template);
  return isSessionTypeLabelCompatible({
    ...compatibility,
    sessionTypeLabel: requestedLabel,
  })
    ? requestedLabel
    : fallbackLabel;
}

function buildProtocolStepRows(protocol: string) {
  return protocol
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((description, index) => ({
      stepOrder: index,
      stepType: index === 0 ? "warmup" as const : "active" as const,
      durationType: "open" as const,
      durationValue: null,
      targetType: "open" as const,
      targetValue: null,
      repeatCount: null,
      repeatGroup: null,
      description,
      notes: "",
    }));
}

export function buildTemplateSessionSnapshot(
  template: WorkoutTemplate,
  defaults: TemplateDefaults,
): SessionSnapshot {
  const sessionTypeLabel = defaults.sessionTypeLabel || defaults.type || template.label;
  const sessionTypeMeta = getSessionTypeMetaFromLabel(sessionTypeLabel);

  if (template.sessionSnapshot) {
    const sourceSnapshot = normalizeSessionSnapshot(template.sessionSnapshot);
    const classification = normalizeSessionClassification({
      type: sessionTypeLabel,
      sessionTypeKey: sessionTypeMeta.key,
      sessionTypeLabel,
      workoutFormat: defaults.workoutFormat ?? sourceSnapshot.workoutFormat,
      sessionIntent: defaults.sessionIntent ?? sourceSnapshot.sessionIntent,
      contentType: sourceSnapshot.contentType,
      hasStructuredExercises: sourceSnapshot.contentType === "strength_v1",
    });
    return normalizeSessionSnapshot({
      ...sourceSnapshot,
      sessionTypeKey: classification.sessionTypeKey,
      sessionTypeLabel: classification.sessionTypeLabel,
      workoutFormat: classification.workoutFormat,
      sessionIntent: classification.sessionIntent,
      contentSubtype: sessionTypeMeta.contentSubtype,
      provenance: {
        ...sourceSnapshot.provenance,
        sourceTemplateId: defaults.sourceTemplateId ?? sourceSnapshot.provenance.sourceTemplateId,
        sourceTemplateVersionId: defaults.sourceTemplateVersionId ?? sourceSnapshot.provenance.sourceTemplateVersionId,
        templateOrigin: defaults.sourceTemplateOrigin ?? sourceSnapshot.provenance.templateOrigin,
        isDetached: defaults.isDetached ?? false,
        detachedFromTemplateVersionId: defaults.detachedFromTemplateVersionId ?? null,
      },
      display: {
        ...sourceSnapshot.display,
        name: defaults.exercise || sourceSnapshot.display.name,
        description: defaults.notes ?? sourceSnapshot.display.description,
        defaultDurationMinutes: defaults.duration ?? sourceSnapshot.display.defaultDurationMinutes,
        phase: defaults.phase || sourceSnapshot.display.phase,
        iconKey: template.icon || sourceSnapshot.display.iconKey,
        accentColor: template.color || sourceSnapshot.display.accentColor,
        templateKind: template.templateKind || sourceSnapshot.display.templateKind,
      },
    });
  }

  return buildSessionSnapshotFromCompiledSession({
    session: {
      type: sessionTypeLabel,
      phase: defaults.phase || "Base",
      duration: defaults.duration || 0,
      exercise: defaults.exercise || template.label,
      notes: defaults.notes || "",
      sessionTypeKey: sessionTypeMeta.key,
      sessionTypeLabel,
      workoutFormat: defaults.workoutFormat,
      sessionIntent: defaults.sessionIntent,
      sourceTemplateId: defaults.sourceTemplateId ?? template.templateId ?? null,
      sourceTemplateVersionId: defaults.sourceTemplateVersionId ?? template.templateVersionId ?? null,
      sourceTemplateOrigin: defaults.sourceTemplateOrigin ?? template.origin ?? null,
      isDetached: defaults.isDetached ?? false,
      detachedFromTemplateVersionId: defaults.detachedFromTemplateVersionId ?? null,
    },
    stepRows: sessionTypeMeta.contentType === "protocol_v1"
      ? buildProtocolStepRows(defaults.protocol || "")
      : [],
    iconKey: template.icon,
    accentColor: template.color,
    templateKind: template.templateKind || sessionTypeMeta.templateKind,
  });
}

export function resolveTemplateDefaults(
  template: WorkoutTemplate,
  overrides?: Partial<TemplateDefaults>,
): TemplateDefaults {
  const baseDefaults = getTemplateBaseDefaults(template);
  const mergedDefaults = { ...baseDefaults, ...(overrides || {}) };
  const requestedSessionTypeLabel = overrides?.sessionTypeLabel
    || overrides?.type
    || mergedDefaults.sessionTypeLabel
    || mergedDefaults.type;
  const sessionTypeLabel = getCompatibleSessionTypeLabel(
    template,
    requestedSessionTypeLabel,
  );
  const sessionTypeMeta = getSessionTypeMetaFromLabel(sessionTypeLabel);
  const genericWorkoutType = mergedDefaults.genericWorkoutType
    ?? template.genericWorkoutType
    ?? sessionTypeMeta.genericWorkoutType;
  const classification = normalizeSessionClassification({
    type: sessionTypeLabel,
    sessionTypeKey: sessionTypeMeta.key,
    sessionTypeLabel,
    workoutFormat: mergedDefaults.workoutFormat ?? template.sessionSnapshot?.workoutFormat,
    sessionIntent: mergedDefaults.sessionIntent ?? template.sessionSnapshot?.sessionIntent,
    contentType: template.sessionSnapshot?.contentType,
    hasStructuredExercises: template.sessionSnapshot?.contentType === "strength_v1",
  });

  const resolvedDefaults: TemplateDefaults = {
    ...mergedDefaults,
    genericWorkoutType,
    type: sessionTypeLabel,
    phase: mergedDefaults.phase
      || template.sessionSnapshot?.display.phase
      || "Base",
    duration: mergedDefaults.duration
      ?? template.sessionSnapshot?.display.defaultDurationMinutes
      ?? 0,
    exercise: mergedDefaults.exercise
      || template.sessionSnapshot?.display.name
      || template.label,
    protocol: mergedDefaults.protocol
      ?? (template.sessionSnapshot
        ? renderSessionSnapshotToProtocol(template.sessionSnapshot)
        : ""),
    notes: mergedDefaults.notes
      ?? template.sessionSnapshot?.display.description
      ?? "",
    sessionTypeKey: classification.sessionTypeKey,
    sessionTypeLabel: classification.sessionTypeLabel,
    workoutFormat: classification.workoutFormat,
    sessionIntent: classification.sessionIntent,
    sourceTemplateId: mergedDefaults.sourceTemplateId
      ?? template.templateId
      ?? template.sessionSnapshot?.provenance.sourceTemplateId
      ?? null,
    sourceTemplateVersionId: mergedDefaults.sourceTemplateVersionId
      ?? template.templateVersionId
      ?? template.sessionSnapshot?.provenance.sourceTemplateVersionId
      ?? null,
    sourceTemplateOrigin: mergedDefaults.sourceTemplateOrigin
      ?? template.origin
      ?? template.sessionSnapshot?.provenance.templateOrigin
      ?? null,
    isDetached: mergedDefaults.isDetached ?? false,
    detachedFromTemplateAt: mergedDefaults.detachedFromTemplateAt ?? null,
    detachedFromTemplateVersionId: mergedDefaults.detachedFromTemplateVersionId ?? null,
  };

  resolvedDefaults.sessionSnapshot = buildTemplateSessionSnapshot(
    template,
    resolvedDefaults,
  );

  return resolvedDefaults;
}

export function getEditableSessionTypeLabelsForTemplate(
  template: WorkoutTemplate,
): string[] {
  return getCompatibleSessionTypeLabels(getTemplateCompatibilityContext(template));
}

export function buildSessionFromTemplate(
  template: WorkoutTemplate,
  date: string,
): Omit<Session, "id" | "week"> {
  const defaults = resolveTemplateDefaults(template);
  const sessionTypeLabel = defaults.sessionTypeLabel || defaults.type || template.label;
  const sessionTypeMeta = getSessionTypeMetaFromLabel(sessionTypeLabel);
  const normalized = normalizeLegacySessionType(sessionTypeLabel);
  const sessionSnapshot = defaults.sessionSnapshot || buildTemplateSessionSnapshot(template, defaults);
  const genericWorkoutType = defaults.genericWorkoutType || normalized.genericType;

  return {
    date,
    phase: defaults.phase || "Base",
    type: genericWorkoutType,
    duration: defaults.duration || 0,
    durationMode: "auto",
    exercise: defaults.exercise || normalized.title || template.label,
    protocol: defaults.protocol || "",
    notes: defaults.notes || "",
    sessionTypeKey: defaults.sessionTypeKey || sessionTypeMeta.key,
    sessionTypeLabel,
    workoutFormat: defaults.workoutFormat,
    sessionIntent: defaults.sessionIntent,
    sourceTemplateId: defaults.sourceTemplateId ?? template.templateId ?? null,
    sourceTemplateVersionId: defaults.sourceTemplateVersionId ?? template.templateVersionId ?? null,
    sourceTemplateOrigin: defaults.sourceTemplateOrigin ?? template.origin ?? null,
    sessionSnapshot,
    isDetached: defaults.isDetached ?? false,
    detachedFromTemplateAt: defaults.detachedFromTemplateAt ?? null,
    detachedFromTemplateVersionId: defaults.detachedFromTemplateVersionId ?? null,
  };
}
