import type { SessionSnapshot } from "./snapshots.ts";
import type { BuilderTemplateKind, GenericWorkoutType, TemplateContentType } from "./sessionTypes.ts";

export type TemplateOrigin = "system" | "user";
export type TemplateLifecycleState = "active" | "archived";
export type TemplateVisibilityState = "visible" | "hidden";

export interface TemplateDefinitionRecord {
  id: string;
  ownerUserId: string | null;
  origin: TemplateOrigin;
  lifecycleState: TemplateLifecycleState;
  latestVersionId: string | null;
  archivedAt: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface TemplateVersionRecord {
  id: string;
  templateId: string;
  versionNumber: number;
  templateKind: BuilderTemplateKind;
  genericWorkoutType: GenericWorkoutType;
  templateType: string;
  contentType: TemplateContentType;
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
  content: SessionSnapshot["content"];
  createdByUserId?: string | null;
  createdAt?: string | null;
  duplicatedFromTemplateId?: string | null;
  duplicatedFromVersionId?: string | null;
}

export interface UserTemplatePreferenceRecord {
  templateId: string;
  userId: string;
  isPinned: boolean;
  visibilityState: TemplateVisibilityState;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface TemplateLibraryItem {
  templateId: string;
  templateVersionId: string;
  origin: TemplateOrigin;
  lifecycleState: TemplateLifecycleState;
  visibilityState: TemplateVisibilityState;
  isPinned: boolean;
  templateKind: BuilderTemplateKind;
  genericWorkoutType: GenericWorkoutType;
  templateType: string;
  contentType: TemplateContentType;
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
  sessionSnapshot: SessionSnapshot;
}
