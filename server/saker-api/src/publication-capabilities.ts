import type { PublicationStore } from './publication-store.js';
import type { PublicationModerationStore } from './publication-moderation-store.js';

/** Public availability only. These bundles never grant user/operator authority.
 * Defaults advertise nothing; a complete explicitly composed graph is required.
 * There is deliberately no federation capability while delivery remains dark. */
export function publicationCapabilities(
  publications?: PublicationStore,
  moderation?: PublicationModerationStore,
): readonly string[] {
  const result: string[] = [];
  const v1 =
    publications !== undefined &&
    [
      publications.cards,
      publications.reports,
      publications.comments,
      publications.reactions,
      publications.notifications,
      publications.templates,
      publications.recipients,
      publications.withdrawals,
    ].every((value) => value !== undefined) &&
    typeof publications.comments?.readPublicationCommentRoot === 'function';
  const v2 =
    v1 &&
    [
      publications.versionedReports,
      publications.versionedComments,
      publications.versionedReactions,
      publications.versionedNotifications,
      publications.versionedTemplates,
      publications.versionedRecipients,
    ].every((value) => value !== undefined);
  if (v1) result.push('publication_graph_v1');
  if (v2) result.push('publication_graph_v2');
  if (
    v2 &&
    typeof publications.activityRecipients
      ?.listProfilePublicationsWithActivities === 'function' &&
    typeof publications.activityRecipients.readPublicationWithActivities ===
      'function'
  )
    result.push('activity_publications_v1');
  if (v2 && publications.edits !== undefined)
    result.push('publication_edits_v1');
  if (moderation?.targets !== undefined) {
    result.push('publication_operator_v1');
    if (moderation.versioned !== undefined)
      result.push('publication_operator_v2');
  }
  return Object.freeze(result);
}
