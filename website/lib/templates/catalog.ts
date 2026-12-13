import { readAllRowsResponse, readRowsForIdsResponse } from '../data/pagination.ts';
import { buildSessionSnapshotFromTemplateVersion } from "./snapshots.ts";
import { getBundledSystemTemplateLibraryItems } from "./systemTemplates.ts";
import { getSessionTypeMetaFromLabel } from "./sessionTypes.ts";
import type {
  TemplateDefinitionRecord,
  TemplateLibraryItem,
  TemplateVersionRecord,
  UserTemplatePreferenceRecord,
} from "./types.ts";

function normalizeDefinitionRow(row: any): TemplateDefinitionRecord {
  return {
    id: String(row.id),
    ownerUserId: row.owner_user_id ?? null,
    origin: row.origin,
    lifecycleState: row.lifecycle_state,
    latestVersionId: row.latest_version_id ?? null,
    archivedAt: row.archived_at ?? null,
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

function normalizeVersionRow(row: any): TemplateVersionRecord {
  const fallbackMeta = getSessionTypeMetaFromLabel(row.session_type_label);
  return {
    id: String(row.id),
    templateId: String(row.template_id),
    versionNumber: Number(row.version_number || 1),
    templateKind: row.template_kind,
    genericWorkoutType: row.generic_workout_type ?? fallbackMeta.genericWorkoutType,
    templateType: row.template_type,
    contentType: row.content_type,
    contentSubtype: row.content_subtype,
    sessionTypeKey: row.session_type_key,
    sessionTypeLabel: row.session_type_label,
    name: row.name,
    description: row.description || "",
    defaultPhase: row.default_phase || "Base",
    defaultDurationMinutes: Number(row.default_duration_minutes || 0),
    tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
    iconKey: row.icon_key ?? null,
    accentColor: row.accent_color ?? null,
    content: row.content ?? {},
    createdByUserId: row.created_by_user_id ?? null,
    createdAt: row.created_at ?? null,
    duplicatedFromTemplateId: row.duplicated_from_template_id ?? null,
    duplicatedFromVersionId: row.duplicated_from_version_id ?? null,
  };
}

function normalizePreferenceRow(row: any): UserTemplatePreferenceRecord {
  return {
    templateId: String(row.template_id),
    userId: String(row.user_id),
    isPinned: Boolean(row.is_pinned),
    visibilityState: row.visibility_state ?? "visible",
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

function buildTemplateLibraryItems(input: {
  definitions: TemplateDefinitionRecord[];
  versions: TemplateVersionRecord[];
  preferences: UserTemplatePreferenceRecord[];
}): TemplateLibraryItem[] {
  const versionById = new Map(
    input.versions.map((version) => [version.id, version]),
  );
  const preferenceByTemplateId = new Map(
    input.preferences.map((preference) => [preference.templateId, preference]),
  );

  return input.definitions
    .map((definition) => {
      const latestVersion = definition.latestVersionId
        ? versionById.get(definition.latestVersionId)
        : null;

      if (!latestVersion) {
        return null;
      }

      const preference = preferenceByTemplateId.get(definition.id);
      return {
        templateId: definition.id,
        templateVersionId: latestVersion.id,
        origin: definition.origin,
        lifecycleState: definition.lifecycleState,
        visibilityState: preference?.visibilityState ?? "visible",
        isPinned: preference?.isPinned ?? false,
        templateKind: latestVersion.templateKind,
        genericWorkoutType: latestVersion.genericWorkoutType,
        templateType: latestVersion.templateType,
        contentType: latestVersion.contentType,
        contentSubtype: latestVersion.contentSubtype,
        sessionTypeKey: latestVersion.sessionTypeKey,
        sessionTypeLabel: latestVersion.sessionTypeLabel,
        name: latestVersion.name,
        description: latestVersion.description,
        defaultPhase: latestVersion.defaultPhase,
        defaultDurationMinutes: latestVersion.defaultDurationMinutes,
        tags: latestVersion.tags,
        iconKey: latestVersion.iconKey,
        accentColor: latestVersion.accentColor,
        sessionSnapshot: buildSessionSnapshotFromTemplateVersion({
          templateId: definition.id,
          templateVersionId: latestVersion.id,
          templateOrigin: definition.origin,
          templateKind: latestVersion.templateKind,
          sessionTypeKey: latestVersion.sessionTypeKey,
          sessionTypeLabel: latestVersion.sessionTypeLabel,
          contentType: latestVersion.contentType,
          contentSubtype: latestVersion.contentSubtype,
          name: latestVersion.name,
          description: latestVersion.description,
          defaultDurationMinutes: latestVersion.defaultDurationMinutes,
          defaultPhase: latestVersion.defaultPhase,
          tags: latestVersion.tags,
          iconKey: latestVersion.iconKey,
          accentColor: latestVersion.accentColor,
          content: latestVersion.content,
        }),
      } satisfies TemplateLibraryItem;
    })
    .filter((item): item is TemplateLibraryItem => item != null)
    .sort((left, right) => {
      if (left.isPinned !== right.isPinned) {
        return left.isPinned ? -1 : 1;
      }
      if (left.origin !== right.origin) {
        return left.origin === "user" ? -1 : 1;
      }
      return left.name.localeCompare(right.name);
    });
}

export async function listCanonicalTemplateLibrary(input: {
  client: any;
  userId: string | null;
  includeHidden?: boolean;
  includeArchived?: boolean;
}): Promise<TemplateLibraryItem[]> {
  if (!input.userId) {
    return getBundledSystemTemplateLibraryItems();
  }

  const [systemTemplatesResponse, userTemplatesResponse, preferencesResponse] =
    await Promise.all([
      readAllRowsResponse(() => input.client
        .from("templates")
        .select("*")
        .eq("origin", "system").order("id",{ascending:true})),
      readAllRowsResponse(() => input.client
        .from("templates")
        .select("*")
        .eq("owner_user_id", input.userId).order("id",{ascending:true})),
      readAllRowsResponse(() => input.client
        .from("user_template_preferences")
        .select("*")
        .eq("user_id", input.userId).order("template_id",{ascending:true})),
    ]);

  if (systemTemplatesResponse.error) {
    throw systemTemplatesResponse.error;
  }
  if (userTemplatesResponse.error) {
    throw userTemplatesResponse.error;
  }
  if (preferencesResponse.error) {
    throw preferencesResponse.error;
  }

  const definitions = [
    ...(systemTemplatesResponse.data ?? []),
    ...(userTemplatesResponse.data ?? []),
  ].map(normalizeDefinitionRow);

  const latestVersionIds = Array.from(
    new Set(
      definitions
        .map((definition) => definition.latestVersionId)
        .filter((id): id is string => Boolean(id)),
    ),
  );

  const versionsResponse = latestVersionIds.length === 0
    ? { data: [], error: null }
    : await readRowsForIdsResponse(latestVersionIds,(pageIds)=>input.client
        .from("template_versions")
        .select("*")
        .in("id", pageIds).order('id',{ascending:true}));

  if (versionsResponse.error) {
    throw versionsResponse.error;
  }

  const items = buildTemplateLibraryItems({
    definitions,
    versions: (versionsResponse.data ?? []).map(normalizeVersionRow),
    preferences: (preferencesResponse.data ?? []).map(normalizePreferenceRow),
  });

  return items.filter((item) => {
    if (!input.includeArchived && item.lifecycleState === "archived") {
      return false;
    }
    if (!input.includeHidden && item.visibilityState === "hidden") {
      return false;
    }
    return true;
  });
}

export async function getCanonicalTemplateDetail(input: {
  client: any;
  userId: string | null;
  templateId: string;
  versionId?: string | null;
}): Promise<TemplateLibraryItem | null> {
  const library = await listCanonicalTemplateLibrary({
    client: input.client,
    userId: input.userId,
    includeHidden: true,
    includeArchived: true,
  });

  const base = library.find((item) => item.templateId === input.templateId);
  if (!base) {
    return null;
  }

  if (!input.versionId || input.versionId === base.templateVersionId) {
    return base;
  }

  const versionResponse = await input.client
    .from("template_versions")
    .select("*")
    .eq("id", input.versionId)
    .maybeSingle();

  if(versionResponse.error)throw versionResponse.error;
  if (!versionResponse.data) {
    return null;
  }

  const version = normalizeVersionRow(versionResponse.data);
  if (version.templateId !== input.templateId) {
    return null;
  }

  return {
    ...base,
    templateVersionId: version.id,
    templateKind: version.templateKind,
    templateType: version.templateType,
    contentType: version.contentType,
    contentSubtype: version.contentSubtype,
    sessionTypeKey: version.sessionTypeKey,
    sessionTypeLabel: version.sessionTypeLabel,
    name: version.name,
    description: version.description,
    defaultPhase: version.defaultPhase,
    defaultDurationMinutes: version.defaultDurationMinutes,
    tags: version.tags,
    iconKey: version.iconKey,
    accentColor: version.accentColor,
    sessionSnapshot: buildSessionSnapshotFromTemplateVersion({
      templateId: base.templateId,
      templateVersionId: version.id,
      templateOrigin: base.origin,
      templateKind: version.templateKind,
      sessionTypeKey: version.sessionTypeKey,
      sessionTypeLabel: version.sessionTypeLabel,
      contentType: version.contentType,
      contentSubtype: version.contentSubtype,
      name: version.name,
      description: version.description,
      defaultDurationMinutes: version.defaultDurationMinutes,
      defaultPhase: version.defaultPhase,
      tags: version.tags,
      iconKey: version.iconKey,
      accentColor: version.accentColor,
      content: version.content,
    }),
  };
}
