export type BuilderTemplateKind = "workout" | "recovery";
export type TemplateContentType = "strength_v1" | "protocol_v1";
export type WorkoutFormat =
  | "strength_lift"
  | "recovery_exercise"
  | "cardio"
  | "mobility"
  | "rest"
  | "mixed_conditioning";
export type SessionIntent =
  | "recovery_active"
  | "strength"
  | "hypertrophy"
  | "deload"
  | "skill"
  | "general_fitness";

// ─── Generic Workout Type (coarse activity family) ──────────────

export type GenericWorkoutType =
  | "strength"
  | "run"
  | "bike"
  | "swim"
  | "ruck"
  | "walk"
  | "mobility"
  | "rest"
  | "functional";

export const GENERIC_WORKOUT_TYPES: readonly GenericWorkoutType[] = [
  "strength",
  "run",
  "bike",
  "swim",
  "ruck",
  "walk",
  "mobility",
  "rest",
  "functional",
] as const;

export const GENERIC_WORKOUT_TYPE_LABELS: Readonly<Record<GenericWorkoutType, string>> = {
  strength: "Strength",
  run: "Run",
  bike: "Bike",
  swim: "Swim",
  ruck: "Ruck",
  walk: "Walk",
  mobility: "Mobility",
  rest: "Rest",
  functional: "Functional",
};

const GENERIC_WORKOUT_TYPE_SET: ReadonlySet<string> = new Set(GENERIC_WORKOUT_TYPES);

export function isGenericWorkoutType(value: string): value is GenericWorkoutType {
  return GENERIC_WORKOUT_TYPE_SET.has(value);
}

// ─── Builder Session Type Catalog ───────────────────────────────

export interface BuilderSessionTypeMeta {
  key: string;
  label: string;
  genericWorkoutType: GenericWorkoutType;
  templateKind: BuilderTemplateKind;
  templateType: string;
  contentType: TemplateContentType;
  contentSubtype: string;
  defaultWorkoutFormat: WorkoutFormat;
  sessionIntent: SessionIntent;
  supportsStructuredExercises: boolean;
  deviceWorkoutType: "lifting" | "recovery_exercise" | "run" | "bike" | "swim" | "other";
}

export const BUILDER_SESSION_TYPE_CATALOG: BuilderSessionTypeMeta[] = [
  {
    key: "strength.push",
    label: "Strength: Push",
    genericWorkoutType: "strength",
    templateKind: "workout",
    templateType: "strength",
    contentType: "strength_v1",
    contentSubtype: "push",
    defaultWorkoutFormat: "strength_lift",
    sessionIntent: "strength",
    supportsStructuredExercises: true,
    deviceWorkoutType: "lifting",
  },
  {
    key: "strength.pull",
    label: "Strength: Pull",
    genericWorkoutType: "strength",
    templateKind: "workout",
    templateType: "strength",
    contentType: "strength_v1",
    contentSubtype: "pull",
    defaultWorkoutFormat: "strength_lift",
    sessionIntent: "strength",
    supportsStructuredExercises: true,
    deviceWorkoutType: "lifting",
  },
  {
    key: "strength.legs",
    label: "Strength: Legs",
    genericWorkoutType: "strength",
    templateKind: "workout",
    templateType: "strength",
    contentType: "strength_v1",
    contentSubtype: "legs",
    defaultWorkoutFormat: "strength_lift",
    sessionIntent: "strength",
    supportsStructuredExercises: true,
    deviceWorkoutType: "lifting",
  },
  {
    key: "strength.upper",
    label: "Strength: Upper",
    genericWorkoutType: "strength",
    templateKind: "workout",
    templateType: "strength",
    contentType: "strength_v1",
    contentSubtype: "upper",
    defaultWorkoutFormat: "strength_lift",
    sessionIntent: "strength",
    supportsStructuredExercises: true,
    deviceWorkoutType: "lifting",
  },
  {
    key: "strength.lower",
    label: "Strength: Lower",
    genericWorkoutType: "strength",
    templateKind: "workout",
    templateType: "strength",
    contentType: "strength_v1",
    contentSubtype: "lower",
    defaultWorkoutFormat: "strength_lift",
    sessionIntent: "strength",
    supportsStructuredExercises: true,
    deviceWorkoutType: "lifting",
  },
  {
    key: "strength.full_body",
    label: "Strength: Full Body",
    genericWorkoutType: "strength",
    templateKind: "workout",
    templateType: "strength",
    contentType: "strength_v1",
    contentSubtype: "full_body",
    defaultWorkoutFormat: "strength_lift",
    sessionIntent: "strength",
    supportsStructuredExercises: true,
    deviceWorkoutType: "lifting",
  },
  {
    key: "run.easy",
    label: "Cardio: Easy Run",
    genericWorkoutType: "run",
    templateKind: "workout",
    templateType: "run",
    contentType: "protocol_v1",
    contentSubtype: "easy_run",
    defaultWorkoutFormat: "cardio",
    sessionIntent: "general_fitness",
    supportsStructuredExercises: false,
    deviceWorkoutType: "run",
  },
  {
    key: "run.tempo",
    label: "Cardio: Tempo Run",
    genericWorkoutType: "run",
    templateKind: "workout",
    templateType: "run",
    contentType: "protocol_v1",
    contentSubtype: "tempo_run",
    defaultWorkoutFormat: "cardio",
    sessionIntent: "general_fitness",
    supportsStructuredExercises: false,
    deviceWorkoutType: "run",
  },
  {
    key: "run.long",
    label: "Cardio: Long Run",
    genericWorkoutType: "run",
    templateKind: "workout",
    templateType: "run",
    contentType: "protocol_v1",
    contentSubtype: "long_run",
    defaultWorkoutFormat: "cardio",
    sessionIntent: "general_fitness",
    supportsStructuredExercises: false,
    deviceWorkoutType: "run",
  },
  {
    key: "run.intervals",
    label: "Cardio: Intervals",
    genericWorkoutType: "run",
    templateKind: "workout",
    templateType: "run",
    contentType: "protocol_v1",
    contentSubtype: "intervals",
    defaultWorkoutFormat: "cardio",
    sessionIntent: "general_fitness",
    supportsStructuredExercises: false,
    deviceWorkoutType: "run",
  },
  {
    key: "bike.endurance",
    label: "Cardio: Bike",
    genericWorkoutType: "bike",
    templateKind: "workout",
    templateType: "bike",
    contentType: "protocol_v1",
    contentSubtype: "bike",
    defaultWorkoutFormat: "cardio",
    sessionIntent: "general_fitness",
    supportsStructuredExercises: false,
    deviceWorkoutType: "bike",
  },
  {
    key: "swim.endurance",
    label: "Cardio: Swim",
    genericWorkoutType: "swim",
    templateKind: "workout",
    templateType: "swim",
    contentType: "protocol_v1",
    contentSubtype: "swim",
    defaultWorkoutFormat: "cardio",
    sessionIntent: "general_fitness",
    supportsStructuredExercises: false,
    deviceWorkoutType: "swim",
  },
  {
    key: "hybrid.ruck",
    label: "Hybrid: Ruck",
    genericWorkoutType: "ruck",
    templateKind: "workout",
    templateType: "hybrid",
    contentType: "protocol_v1",
    contentSubtype: "ruck",
    defaultWorkoutFormat: "mixed_conditioning",
    sessionIntent: "general_fitness",
    supportsStructuredExercises: false,
    deviceWorkoutType: "other",
  },
  {
    key: "hybrid.functional",
    label: "Hybrid: Functional",
    genericWorkoutType: "functional",
    templateKind: "workout",
    templateType: "hybrid",
    contentType: "protocol_v1",
    contentSubtype: "functional",
    defaultWorkoutFormat: "mixed_conditioning",
    sessionIntent: "general_fitness",
    supportsStructuredExercises: false,
    deviceWorkoutType: "other",
  },
  {
    key: "recovery.mobility",
    label: "Recovery: Mobility",
    genericWorkoutType: "mobility",
    templateKind: "recovery",
    templateType: "mobility",
    contentType: "protocol_v1",
    contentSubtype: "mobility",
    defaultWorkoutFormat: "mobility",
    sessionIntent: "recovery_active",
    supportsStructuredExercises: false,
    deviceWorkoutType: "other",
  },
  {
    key: "recovery.activation",
    label: "Recovery: Activation",
    genericWorkoutType: "rest",
    templateKind: "recovery",
    templateType: "activation",
    contentType: "protocol_v1",
    contentSubtype: "activation",
    defaultWorkoutFormat: "rest",
    sessionIntent: "recovery_active",
    supportsStructuredExercises: false,
    deviceWorkoutType: "other",
  },
  {
    key: "recovery.active",
    label: "Recovery: Active",
    genericWorkoutType: "rest",
    templateKind: "recovery",
    templateType: "active_recovery",
    contentType: "protocol_v1",
    contentSubtype: "active_recovery",
    defaultWorkoutFormat: "rest",
    sessionIntent: "recovery_active",
    supportsStructuredExercises: false,
    deviceWorkoutType: "other",
  },
  {
    key: "recovery.breathwork",
    label: "Recovery: Breathwork",
    genericWorkoutType: "rest",
    templateKind: "recovery",
    templateType: "breathwork",
    contentType: "protocol_v1",
    contentSubtype: "breathwork",
    defaultWorkoutFormat: "rest",
    sessionIntent: "recovery_active",
    supportsStructuredExercises: false,
    deviceWorkoutType: "other",
  },
  {
    key: "recovery.heat",
    label: "Recovery: Heat",
    genericWorkoutType: "rest",
    templateKind: "recovery",
    templateType: "heat",
    contentType: "protocol_v1",
    contentSubtype: "heat",
    defaultWorkoutFormat: "rest",
    sessionIntent: "recovery_active",
    supportsStructuredExercises: false,
    deviceWorkoutType: "other",
  },
  {
    key: "recovery.compression",
    label: "Recovery: Compression",
    genericWorkoutType: "rest",
    templateKind: "recovery",
    templateType: "compression",
    contentType: "protocol_v1",
    contentSubtype: "compression",
    defaultWorkoutFormat: "rest",
    sessionIntent: "recovery_active",
    supportsStructuredExercises: false,
    deviceWorkoutType: "other",
  },
  {
    key: "recovery.soft_tissue",
    label: "Recovery: Soft Tissue",
    genericWorkoutType: "rest",
    templateKind: "recovery",
    templateType: "soft_tissue",
    contentType: "protocol_v1",
    contentSubtype: "soft_tissue",
    defaultWorkoutFormat: "rest",
    sessionIntent: "recovery_active",
    supportsStructuredExercises: false,
    deviceWorkoutType: "other",
  },
];

const SESSION_TYPE_BY_LABEL = new Map(
  BUILDER_SESSION_TYPE_CATALOG.map((entry) => [entry.label, entry]),
);

const SESSION_TYPE_BY_KEY = new Map(
  BUILDER_SESSION_TYPE_CATALOG.map((entry) => [entry.key, entry]),
);

SESSION_TYPE_BY_KEY.set("ride.endurance", SESSION_TYPE_BY_KEY.get("bike.endurance")!);

// ─── Generic Type Default Catalog Entries ───────────────────────
// When a generic type string (e.g. "strength") is passed to getSessionTypeMetaFromLabel,
// resolve to a sensible default catalog entry.

const DEFAULT_CATALOG_KEY_FOR_GENERIC_TYPE: Readonly<Record<GenericWorkoutType, string>> = {
  strength: "strength.full_body",
  run: "run.easy",
  bike: "bike.endurance",
  swim: "swim.endurance",
  ruck: "hybrid.ruck",
  walk: "hybrid.ruck",          // closest structural match; no walk-specific catalog entry
  mobility: "recovery.mobility",
  rest: "recovery.active",
  functional: "hybrid.functional",
};

// ─── Legacy title normalization overrides ────────────────────────
// Map specific contentSubtype values to friendlier display titles.
const LEGACY_TITLE_OVERRIDES: Readonly<Record<string, string>> = {
  upper: "Upper Body",
  lower: "Lower Body",
  full_body: "Full Body",
  easy_run: "Easy Run",
  tempo_run: "Tempo Run",
  long_run: "Long Run",
  active_recovery: "Active Recovery",
  soft_tissue: "Soft Tissue",
};

// ─── Legacy Normalization ───────────────────────────────────────

export interface NormalizedLegacySessionType {
  genericType: GenericWorkoutType;
  title: string;
  /** Advisory only — authoritative sessionIntent comes from normalizeSessionClassification */
  sessionIntent: SessionIntent;
}

/**
 * Normalize a legacy session type label (e.g. "Strength: Push") or a generic type
 * string (e.g. "strength") into a coarse activity family + display title.
 *
 * This function does NOT set workoutFormat. Structural classification continues to
 * be resolved exclusively by normalizeSessionClassification from stored/inferred values.
 */
export function normalizeLegacySessionType(legacyType: string): NormalizedLegacySessionType {
  // Already a generic type — pass through
  if (isGenericWorkoutType(legacyType)) {
    return { genericType: legacyType, title: "", sessionIntent: "general_fitness" };
  }

  // Exact catalog match
  const catalogEntry = SESSION_TYPE_BY_LABEL.get(legacyType);
  if (catalogEntry) {
    const title = LEGACY_TITLE_OVERRIDES[catalogEntry.contentSubtype]
      ?? catalogEntry.contentSubtype.charAt(0).toUpperCase() + catalogEntry.contentSubtype.slice(1);
    return {
      genericType: catalogEntry.genericWorkoutType,
      title,
      sessionIntent: catalogEntry.sessionIntent,
    };
  }

  // Fallback: split on colon
  const colonIndex = legacyType.indexOf(":");
  if (colonIndex !== -1) {
    const prefix = legacyType.slice(0, colonIndex).trim().toLowerCase();
    const subtype = legacyType.slice(colonIndex + 1).trim();

    const prefixToGeneric: Record<string, GenericWorkoutType> = {
      strength: "strength",
      cardio: "run",
      hybrid: "functional",
      recovery: "rest",
      mobility: "mobility",
      run: "run",
      bike: "bike",
      swim: "swim",
      ruck: "ruck",
      walk: "walk",
      rest: "rest",
      functional: "functional",
    };

    const genericType = prefixToGeneric[prefix] ?? "rest";
    const sessionIntent: SessionIntent = prefix === "recovery" ? "recovery_active"
      : prefix === "strength" ? "strength"
      : "general_fitness";

    return { genericType, title: subtype || legacyType, sessionIntent };
  }

  // Single word that's not a known generic type — treat as title, infer type
  return { genericType: "rest", title: legacyType, sessionIntent: "general_fitness" };
}

function slugifySessionPart(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "") || "custom";
}

export function getSessionTypeMetaFromLabel(label: string): BuilderSessionTypeMeta {
  const exact = SESSION_TYPE_BY_LABEL.get(label);
  if (exact) {
    return exact;
  }

  // Handle bare generic type strings (e.g. "strength", "run")
  if (isGenericWorkoutType(label)) {
    const defaultKey = DEFAULT_CATALOG_KEY_FOR_GENERIC_TYPE[label];
    const catalogEntry = SESSION_TYPE_BY_KEY.get(defaultKey);
    if (catalogEntry) {
      return catalogEntry;
    }
  }

  const [prefixRaw, subtypeRaw] = label.split(":");
  const prefix = prefixRaw?.trim() || "Workout";
  const subtype = subtypeRaw?.trim() || prefix;
  const normalizedPrefix = slugifySessionPart(prefix);
  const normalizedSubtype = slugifySessionPart(subtype);

  return {
    key: `${normalizedPrefix}.${normalizedSubtype}`,
    label,
    templateKind: normalizedPrefix === "recovery" ? "recovery" : "workout",
    templateType: normalizedPrefix,
    contentType: normalizedPrefix === "strength" ? "strength_v1" : "protocol_v1",
    contentSubtype: normalizedSubtype,
    defaultWorkoutFormat: normalizedPrefix === "strength"
      ? "strength_lift"
      : normalizedPrefix === "recovery"
        ? "rest"
        : normalizedPrefix === "cardio"
          ? "cardio"
          : "mixed_conditioning",
    sessionIntent: normalizedPrefix === "strength" ? "strength" : normalizedPrefix === "recovery" ? "recovery_active" : "general_fitness",
    supportsStructuredExercises: normalizedPrefix === "strength",
    deviceWorkoutType: normalizedPrefix === "strength"
      ? "lifting"
      : normalizedSubtype.includes("run")
        ? "run"
        : normalizedSubtype.includes("bike")
          ? "bike"
          : normalizedSubtype.includes("swim")
            ? "swim"
            : "other",
    genericWorkoutType: ((): GenericWorkoutType => {
      const map: Record<string, GenericWorkoutType> = {
        strength: "strength", cardio: "run", recovery: "rest",
        mobility: "mobility", hybrid: "functional",
        run: "run", bike: "bike", swim: "swim", ruck: "ruck", walk: "walk",
      };
      return map[normalizedPrefix] ?? "rest";
    })(),
  };
}

export function getSessionTypeMetaFromKey(key: string, fallbackLabel?: string): BuilderSessionTypeMeta {
  const exact = SESSION_TYPE_BY_KEY.get(key);
  if (exact) {
    return exact;
  }

  return getSessionTypeMetaFromLabel(fallbackLabel || key);
}

export const BUILDER_SESSION_TYPE_LABELS = BUILDER_SESSION_TYPE_CATALOG.map(
  (entry) => entry.label,
);

interface SessionTypeCompatibilityInput {
  templateKind: BuilderTemplateKind;
  contentType: TemplateContentType;
}

function isSessionTypeMetaCompatible(
  sessionTypeMeta: BuilderSessionTypeMeta,
  input: SessionTypeCompatibilityInput,
): boolean {
  if (input.contentType === "strength_v1") {
    return (
      sessionTypeMeta.templateKind === input.templateKind
      && sessionTypeMeta.supportsStructuredExercises
    );
  }

  if (input.templateKind === "recovery") {
    return (
      sessionTypeMeta.templateKind === "recovery"
      && sessionTypeMeta.contentType === "protocol_v1"
    );
  }

  return (
    sessionTypeMeta.templateKind === "workout"
    && sessionTypeMeta.contentType === "protocol_v1"
  );
}

export function getCompatibleSessionTypeMetas(
  input: SessionTypeCompatibilityInput,
): BuilderSessionTypeMeta[] {
  return BUILDER_SESSION_TYPE_CATALOG.filter((entry) => (
    isSessionTypeMetaCompatible(entry, input)
  ));
}

export function getCompatibleSessionTypeLabels(
  input: SessionTypeCompatibilityInput,
): string[] {
  return getCompatibleSessionTypeMetas(input).map((entry) => entry.label);
}

export function isSessionTypeLabelCompatible(input: SessionTypeCompatibilityInput & {
  sessionTypeLabel: string;
}): boolean {
  const sessionTypeMeta = getSessionTypeMetaFromLabel(input.sessionTypeLabel);
  return isSessionTypeMetaCompatible(sessionTypeMeta, input);
}

export function isWorkoutFormatExerciseBased(workoutFormat: WorkoutFormat): boolean {
  return workoutFormat === "strength_lift";
}

export function isWorkoutFormatCardio(workoutFormat: WorkoutFormat): boolean {
  return workoutFormat === "cardio";
}

export function workoutFormatToContentType(workoutFormat: WorkoutFormat): TemplateContentType {
  return isWorkoutFormatExerciseBased(workoutFormat) ? "strength_v1" : "protocol_v1";
}

interface SessionClassificationInput {
  type: string;
  sessionTypeKey?: string | null;
  sessionTypeLabel?: string | null;
  workoutFormat?: WorkoutFormat | null;
  sessionIntent?: SessionIntent | null;
  contentType?: TemplateContentType | null;
  hasStructuredExercises?: boolean;
}

export interface NormalizedSessionClassification {
  sessionTypeKey: string;
  sessionTypeLabel: string;
  workoutFormat: WorkoutFormat;
  sessionIntent: SessionIntent;
}

export function sessionTypeSupportsStructuredExercises(input: {
  type: string;
  sessionTypeKey?: string | null;
  sessionTypeLabel?: string | null;
}): boolean {
  const fallbackLabel = input.sessionTypeLabel || input.type;
  const sessionTypeMeta = input.sessionTypeKey
    ? getSessionTypeMetaFromKey(input.sessionTypeKey, fallbackLabel)
    : getSessionTypeMetaFromLabel(fallbackLabel);

  return (
    sessionTypeMeta.genericWorkoutType === "strength"
    && sessionTypeMeta.supportsStructuredExercises
  );
}

export function normalizeSessionClassification(
  input: SessionClassificationInput,
): NormalizedSessionClassification {
  const fallbackLabel = input.sessionTypeLabel || input.type;
  const sessionTypeMeta = input.sessionTypeKey
    ? getSessionTypeMetaFromKey(input.sessionTypeKey, fallbackLabel)
    : getSessionTypeMetaFromLabel(fallbackLabel);
  const sessionIntent = input.sessionIntent ?? sessionTypeMeta.sessionIntent;
  const supportsStructuredExercises = sessionTypeSupportsStructuredExercises({
    type: input.type,
    sessionTypeKey: input.sessionTypeKey,
    sessionTypeLabel: input.sessionTypeLabel,
  });
  const hasStructuredExercises = Boolean(input.hasStructuredExercises)
    || input.contentType === "strength_v1";

  let workoutFormat = input.workoutFormat ?? sessionTypeMeta.defaultWorkoutFormat;
  if (workoutFormat === "recovery_exercise") {
    workoutFormat = supportsStructuredExercises ? "strength_lift" : sessionTypeMeta.defaultWorkoutFormat;
  }
  if (!supportsStructuredExercises && workoutFormat === "strength_lift") {
    workoutFormat = sessionTypeMeta.defaultWorkoutFormat;
  }
  if (
    supportsStructuredExercises
    && !isWorkoutFormatExerciseBased(workoutFormat)
    && hasStructuredExercises
  ) {
    workoutFormat = "strength_lift";
  }

  return {
    sessionTypeKey: input.sessionTypeKey || sessionTypeMeta.key,
    sessionTypeLabel: fallbackLabel || sessionTypeMeta.label,
    workoutFormat,
    sessionIntent,
  };
}

export function validateSessionClassification(input: SessionClassificationInput & {
  explicitWorkoutFormat?: boolean;
}): string | null {
  const normalized = normalizeSessionClassification(input);
  const hasStructuredExercises = Boolean(input.hasStructuredExercises)
    || input.contentType === "strength_v1";

  if (
    input.explicitWorkoutFormat
    && hasStructuredExercises
    && input.workoutFormat
    && !isWorkoutFormatExerciseBased(input.workoutFormat)
    && sessionTypeSupportsStructuredExercises(input)
  ) {
    return "Strength sessions with structured exercise blocks must use workoutFormat strength_lift.";
  }

  if (
    normalized.workoutFormat === "recovery_exercise"
    && normalized.sessionIntent !== "recovery_active"
  ) {
    return "Recovery exercise sessions must use the recovery_active session intent.";
  }

  return null;
}

export function getPlannedWorkoutTypeForSession(input: SessionClassificationInput): BuilderSessionTypeMeta["deviceWorkoutType"] {
  const sessionTypeMeta = input.sessionTypeKey
    ? getSessionTypeMetaFromKey(input.sessionTypeKey, input.sessionTypeLabel || input.type)
    : getSessionTypeMetaFromLabel(input.sessionTypeLabel || input.type);
  const classification = normalizeSessionClassification(input);

  if (classification.workoutFormat === "strength_lift") {
    return "lifting";
  }

  if (classification.workoutFormat === "recovery_exercise") {
    return "recovery_exercise";
  }

  return sessionTypeMeta.deviceWorkoutType;
}
