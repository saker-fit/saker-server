import { looksLikeStructuredExerciseProtocol } from "../lib/plans/strengthProtocol.ts";
import {
  isWorkoutFormatCardio,
  isWorkoutFormatExerciseBased,
  normalizeSessionClassification,
  sessionTypeSupportsStructuredExercises,
} from "../lib/templates/sessionTypes.ts";
import type { Session } from "./types.ts";

export interface SessionPresentationModel {
  workoutFormat: NonNullable<Session["workoutFormat"]>;
  sessionIntent: NonNullable<Session["sessionIntent"]>;
  editorMode: "exercise" | "interval" | "notes";
  badgeLabel: string | null;
  canSwitchRecoveryFormatToGuidance: boolean;
}

export function buildSessionPresentationModel(
  session: Pick<Session, "type" | "protocol" | "sessionTypeKey" | "sessionTypeLabel" | "workoutFormat" | "sessionIntent" | "sessionSnapshot">,
): SessionPresentationModel {
  const snapshot = session.sessionSnapshot ?? null;
  const supportsStructuredExercises = sessionTypeSupportsStructuredExercises({
    type: session.type,
    sessionTypeKey: session.sessionTypeKey ?? snapshot?.sessionTypeKey,
    sessionTypeLabel: session.sessionTypeLabel ?? snapshot?.sessionTypeLabel,
  });
  const classification = normalizeSessionClassification({
    type: session.type,
    sessionTypeKey: session.sessionTypeKey ?? snapshot?.sessionTypeKey,
    sessionTypeLabel: session.sessionTypeLabel ?? snapshot?.sessionTypeLabel,
    workoutFormat: session.workoutFormat ?? snapshot?.workoutFormat,
    sessionIntent: session.sessionIntent ?? snapshot?.sessionIntent,
    contentType: snapshot?.contentType ?? null,
    hasStructuredExercises: supportsStructuredExercises && (
      snapshot?.contentType === "strength_v1"
      || session.type === "strength"
      || session.type.startsWith("Strength:")
      || looksLikeStructuredExerciseProtocol(session.protocol || "")
    ),
  });
  const editorMode = isWorkoutFormatExerciseBased(classification.workoutFormat)
    ? "exercise"
    : isWorkoutFormatCardio(classification.workoutFormat)
      ? "interval"
      : "notes";

  return {
    workoutFormat: classification.workoutFormat,
    sessionIntent: classification.sessionIntent,
    editorMode,
    badgeLabel: null,
    canSwitchRecoveryFormatToGuidance: !looksLikeStructuredExerciseProtocol(session.protocol || ""),
  };
}
