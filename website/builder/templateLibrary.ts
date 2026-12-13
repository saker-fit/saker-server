import { renderSessionSnapshotToProtocol } from "../lib/templates/snapshots.ts";
import { getBundledSystemTemplateLibraryItems } from "../lib/templates/systemTemplates.ts";
import type { TemplateLibraryItem } from "../lib/templates/types.ts";
import type { WorkoutTemplate } from "./types.ts";

export function mapTemplateLibraryItemToWorkoutTemplate(
  template: TemplateLibraryItem,
): WorkoutTemplate {
  return {
    id: `template:${template.templateId}:${template.templateVersionId}`,
    label: template.name,
    icon: template.iconKey || "BookOpen",
    color: template.accentColor || "#3B82F6",
    description: template.description,
    templateKind: template.templateKind,
    genericWorkoutType: template.genericWorkoutType,
    templateType: template.templateType,
    origin: template.origin,
    lifecycleState: template.lifecycleState,
    visibilityState: template.visibilityState,
    isPinned: template.isPinned,
    templateId: template.templateId,
    templateVersionId: template.templateVersionId,
    sessionSnapshot: template.sessionSnapshot,
    contentType: template.contentType,
    contentSubtype: template.contentSubtype,
    canEditDefaults: true,
    defaults: {
      genericWorkoutType: template.genericWorkoutType,
      type: template.sessionTypeLabel,
      phase: template.defaultPhase,
      duration: template.defaultDurationMinutes,
      exercise: template.name,
      protocol: renderSessionSnapshotToProtocol(template.sessionSnapshot),
      notes: template.description || "",
      sessionTypeKey: template.sessionTypeKey,
      sessionTypeLabel: template.sessionTypeLabel,
      workoutFormat: template.sessionSnapshot.workoutFormat,
      sessionIntent: template.sessionSnapshot.sessionIntent,
      sourceTemplateId: template.templateId,
      sourceTemplateVersionId: template.templateVersionId,
      sourceTemplateOrigin: template.origin,
      sessionSnapshot: template.sessionSnapshot,
      isDetached: false,
    },
  };
}

export function getBundledBuilderTemplates(): WorkoutTemplate[] {
  return getBundledSystemTemplateLibraryItems().map(mapTemplateLibraryItemToWorkoutTemplate);
}
