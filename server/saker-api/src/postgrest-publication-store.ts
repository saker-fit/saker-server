import type { PublicationActivityRecipientStore } from './publication-activity-recipient-store.js';
import type { PublicationVersionedRecipientStore } from './publication-versioned-recipient-store.js';
import type {
  PublicationEditInput,
  PublicationEditStore,
} from './publication-edit-store.js';
import type {
  ActorCardStore,
  ActorCardConsentInput,
  ActorCardWithdrawalInput,
} from './actor-card-store.js';
import type {
  PublicationModerationStore,
  PublicationReportQueueInput,
  PublicationReportTriageInput,
  PublicationTargetModerationStore,
  PublicationTargetModerationInput,
  PublicationVersionedModerationStore,
  PublicationVersionedTargetModerationInput,
} from './publication-moderation-store.js';
import type {
  PublicationReportInput,
  PublicationReportStore,
  PublicationVersionedReportInput,
  PublicationVersionedReportStore,
} from './publication-report-store.js';
import type {
  PublicationReactionStore,
  PublicationNotificationStore,
  PublicationVersionedReactionStore,
  PublicationVersionedNotificationStore,
} from './publication-engagement-store.js';
import type {
  PublicationCommentStore,
  PublicationCommentInput,
  PublicationVersionedCommentStore,
  PublicationVersionedCommentInput,
} from './publication-comment-store.js';
import type {
  PublicationWithdrawalStore,
  PublicationVersionedWithdrawalStore,
} from './publication-withdrawal-store.js';
import type { PublicationRecipientStore } from './publication-recipient-store.js';
import type {
  RoutineTemplateStore,
  VersionedRoutineTemplateStore,
} from './routine-template-store.js';
import { decodeJwt } from 'jose';

import { ApiError, authenticationRequired } from './errors.js';
import {
  PostgrestRpcClient,
  type PostgrestRpcClientOptions,
  type PostgrestRpc,
} from './postgrest-rpc.js';
import type { AuthenticatedPrincipal } from './protocol.js';
import type { ValidatedPublicationImage } from './publication-media.js';
import type { ValidatedPublicationReview } from './publication-review.js';
import type {
  PublicationReceipt,
  PublicationStore,
} from './publication-store.js';

/** Explicit server-only construction, never the production default or a client
 * Supabase credential. The database executor has no direct table privileges. */
type PublicationExecutorOptions = Omit<
  PostgrestRpcClientOptions,
  'mapDomainError'
> & {
  readonly executorToken: string;
};
export function createPostgrestPublicationStore(
  options: PublicationExecutorOptions,
): PublicationStore {
  return createExecutorPublicationStore(options);
}
export function createPostgrestPublicationModerationStore(
  options: PublicationExecutorOptions,
): PublicationModerationStore {
  return createExecutorPublicationStore(options);
}
function createExecutorPublicationStore(
  options: PublicationExecutorOptions,
): PostgrestPublicationStore {
  return new PostgrestPublicationStore(
    new PostgrestRpcClient({
      ...options,
      mapDomainError: publicationDatabaseError,
    }),
    options.executorToken,
    new PostgrestRpcClient({
      ...options,
      maximumResponseBytes: 12 * 1024 * 1024,
      mapDomainError: publicationDatabaseError,
    }),
  );
}

export class PostgrestPublicationStore
  implements
    PublicationStore,
    PublicationEditStore,
    PublicationVersionedRecipientStore,
    PublicationActivityRecipientStore,
    ActorCardStore,
    PublicationModerationStore,
    PublicationTargetModerationStore,
    PublicationReportStore,
    RoutineTemplateStore,
    PublicationRecipientStore,
    PublicationWithdrawalStore,
    PublicationCommentStore,
    PublicationReactionStore,
    PublicationNotificationStore
{
  public readonly activityRecipients: PublicationActivityRecipientStore = this;
  public readonly versionedRecipients: PublicationVersionedRecipientStore =
    this;
  public readonly versionedWithdrawals: PublicationVersionedWithdrawalStore =
    this;
  public readonly versionedTemplates: VersionedRoutineTemplateStore = this;
  public readonly versionedComments: PublicationVersionedCommentStore = this;
  public readonly versionedReactions: PublicationVersionedReactionStore = this;
  public readonly versionedNotifications: PublicationVersionedNotificationStore =
    this;
  public readonly versionedReports: PublicationVersionedReportStore = this;
  public readonly edits: PublicationEditStore = this;
  public readonly cards: ActorCardStore = this;
  public readonly targets: PublicationTargetModerationStore = this;
  public readonly versioned: PublicationVersionedModerationStore = this;
  public readonly reports: PublicationReportStore = this;
  public readonly reactions: PublicationReactionStore = this;
  public readonly notifications: PublicationNotificationStore = this;
  public readonly comments: PublicationCommentStore = this;
  public readonly templates: RoutineTemplateStore = this;
  public readonly recipients: PublicationRecipientStore = this;
  public readonly withdrawals: PublicationWithdrawalStore = this;
  readonly #assetRpc: PostgrestRpc;
  readonly #rpc: PostgrestRpc;
  readonly #executorToken: string;
  public constructor(
    rpc: PostgrestRpc,
    executorToken: string,
    assetRpc: PostgrestRpc = rpc,
  ) {
    let role: unknown, subject: unknown;
    try {
      const claims = decodeJwt(executorToken);
      role = claims.role;
      subject = claims.sub;
    } catch {
      throw new Error('Invalid publication executor credential.');
    }
    // This is a configuration guard, not JWT authentication. PostgREST verifies
    // the signature/expiry and role before any database effect.
    if (
      role !== 'saker_publication_executor' ||
      subject !== undefined ||
      /\s/.test(executorToken)
    )
      throw new Error('Invalid publication executor credential.');
    this.#rpc = rpc;
    this.#assetRpc = assetRpc;
    this.#executorToken = executorToken;
  }
  public listProfilePublicationsWithActivities(
    principal: AuthenticatedPrincipal,
    profileUserId: string,
    limit: number,
    before?: string,
  ): Promise<unknown> {
    return this.templateCall('saker_activity_publications', principal, {
      p_profile: profileUserId,
      p_limit: limit,
      p_before: before ?? null,
    });
  }
  public readPublicationWithActivities(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown> {
    return this.readPublicationV2(principal, postId);
  }
  public listProfilePublicationsV2(
    principal: AuthenticatedPrincipal,
    profileUserId: string,
    limit: number,
    before?: string,
  ): Promise<unknown> {
    return this.templateCall('saker_profile_publications_v2', principal, {
      p_profile: profileUserId,
      p_limit: limit,
      p_before: before ?? null,
    });
  }
  public readPublicationV2(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_read_v2', principal, {
      p_post: postId,
    });
  }
  public readPublicationAssetV2(
    principal: AuthenticatedPrincipal,
    postId: string,
    revision: number,
    assetId: string,
  ): Promise<unknown> {
    if (principal.sessionId === undefined)
      throw authenticationRequired('publication_session_required');
    return this.#assetRpc.callAuthenticated(
      'saker_publication_asset_read_v2',
      this.#executorToken,
      {
        p_owner: principal.subject,
        p_session: principal.sessionId,
        p_post: postId,
        p_revision: revision,
        p_asset: assetId,
      },
    );
  }
  public currentPublicationHead(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown> {
    return this.editCall('saker_publication_edit_head', principal, {
      p_post: postId,
    });
  }
  public preparePublicationEdit(
    principal: AuthenticatedPrincipal,
    operationId: string,
    input: PublicationEditInput,
  ): Promise<unknown> {
    return this.editCall('saker_publication_edit_prepare', principal, {
      p_operation: operationId,
      p_post: input.postId,
      p_expected: input.expectedRevision,
      p_review: input.reviewed.reviewJson,
    });
  }
  public putPublicationEditImage(
    principal: AuthenticatedPrincipal,
    operationId: string,
    index: number,
    image: ValidatedPublicationImage,
  ): Promise<unknown> {
    return this.editCall('saker_publication_edit_put_image', principal, {
      p_operation: operationId,
      p_index: index,
      p_image_hex: image.bytes.toString('hex'),
    });
  }
  public commitPublicationEdit(
    principal: AuthenticatedPrincipal,
    operationId: string,
    input: PublicationEditInput,
  ): Promise<unknown> {
    return this.editCall('saker_publication_edit_commit', principal, {
      p_operation: operationId,
      p_post: input.postId,
      p_expected: input.expectedRevision,
      p_review: input.reviewed.reviewJson,
    });
  }
  public publicationEditStatus(
    principal: AuthenticatedPrincipal,
    operationId: string,
  ): Promise<unknown> {
    return this.editCall('saker_publication_edit_status', principal, {
      p_operation: operationId,
    });
  }
  public prepare(
    principal: AuthenticatedPrincipal,
    operationId: string,
    review: ValidatedPublicationReview,
  ): Promise<PublicationReceipt> {
    return this.call('saker_publication_prepare', principal, operationId, {
      p_review: review.reviewJson,
    });
  }
  public putImage(
    principal: AuthenticatedPrincipal,
    operationId: string,
    index: number,
    image: ValidatedPublicationImage,
  ): Promise<PublicationReceipt> {
    return this.call('saker_publication_put_image', principal, operationId, {
      p_index: index,
      p_image_hex: image.bytes.toString('hex'),
    });
  }
  public commit(
    principal: AuthenticatedPrincipal,
    operationId: string,
    review: ValidatedPublicationReview,
  ): Promise<PublicationReceipt> {
    return this.call('saker_publication_commit', principal, operationId, {
      p_review: review.reviewJson,
    });
  }
  public status(
    principal: AuthenticatedPrincipal,
    operationId: string,
  ): Promise<PublicationReceipt> {
    return this.call('saker_publication_status', principal, operationId, {});
  }
  public resolveRoutineTemplateActor(
    principal: AuthenticatedPrincipal,
    profileUserId: string,
  ): Promise<unknown> {
    return this.templateCall('saker_routine_template_actor', principal, {
      p_profile: profileUserId,
    });
  }
  public listRoutineTemplates(
    principal: AuthenticatedPrincipal,
    actorId: string,
    limit: number,
    before?: string,
  ): Promise<unknown> {
    return this.templateCall('saker_routine_templates', principal, {
      p_actor: actorId,
      p_limit: limit,
      p_before: before ?? null,
    });
  }
  public readRoutineTemplate(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown> {
    return this.templateCall('saker_routine_template', principal, {
      p_post: postId,
    });
  }
  public listProfilePublications(
    principal: AuthenticatedPrincipal,
    profileUserId: string,
    limit: number,
    before?: string,
  ): Promise<unknown> {
    return this.templateCall('saker_profile_publications', principal, {
      p_profile: profileUserId,
      p_limit: limit,
      p_before: before ?? null,
    });
  }
  public readPublication(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_read', principal, {
      p_post: postId,
    });
  }
  public readPublicationAsset(
    principal: AuthenticatedPrincipal,
    postId: string,
    assetId: string,
  ): Promise<unknown> {
    if (principal.sessionId === undefined)
      throw authenticationRequired('publication_session_required');
    // Only the separate bounded media transport admits an eight MiB asset's
    // base64 envelope. Normal metadata/owner/template RPC limits stay unchanged.
    return this.#assetRpc.callAuthenticated(
      'saker_publication_asset_read',
      this.#executorToken,
      {
        p_owner: principal.subject,
        p_session: principal.sessionId,
        p_post: postId,
        p_asset: assetId,
      },
    );
  }
  public resolveRoutineTemplateActorV2(
    principal: AuthenticatedPrincipal,
    profileUserId: string,
  ): Promise<unknown> {
    return this.templateCall('saker_routine_template_actor_v2', principal, {
      p_profile: profileUserId,
    });
  }
  public listRoutineTemplatesV2(
    principal: AuthenticatedPrincipal,
    actorId: string,
    limit: number,
    before?: string,
  ): Promise<unknown> {
    return this.templateCall('saker_routine_templates_v2', principal, {
      p_actor: actorId,
      p_limit: limit,
      p_before: before ?? null,
    });
  }
  public readRoutineTemplateV2(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown> {
    return this.templateCall('saker_routine_template_v2', principal, {
      p_post: postId,
    });
  }
  public createPublicationCommentV2(
    principal: AuthenticatedPrincipal,
    postId: string,
    input: PublicationVersionedCommentInput,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_comment_create_v2', principal, {
      p_post: postId,
      p_expected: input.publicationRevision,
      p_request: input.requestId,
      p_body: input.body,
      p_parent: input.parentCommentId,
    });
  }
  public readPublicationCommentV2(
    principal: AuthenticatedPrincipal,
    postId: string,
    revision: number,
    commentId: string,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_comment_read_v2', principal, {
      p_post: postId,
      p_revision: revision,
      p_comment: commentId,
    });
  }
  public readPublicationCommentRootV2(
    principal: AuthenticatedPrincipal,
    postId: string,
    revision: number,
    commentId: string,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_comment_root_v2', principal, {
      p_post: postId,
      p_revision: revision,
      p_comment: commentId,
    });
  }
  public listPublicationCommentsV2(
    principal: AuthenticatedPrincipal,
    postId: string,
    revision: number,
    limit: number,
    before?: string,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_comments_v2', principal, {
      p_post: postId,
      p_revision: revision,
      p_limit: limit,
      p_before: before ?? null,
    });
  }
  public likePublicationV2(
    principal: AuthenticatedPrincipal,
    postId: string,
    revision: number,
    requestId: string,
    commentId: string | null,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_like_v2', principal, {
      p_post: postId,
      p_expected: revision,
      p_request: requestId,
      p_comment: commentId,
    });
  }
  public readPublicationEngagementV2(
    principal: AuthenticatedPrincipal,
    postId: string,
    revision: number,
    commentId: string | null,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_engagement_v2', principal, {
      p_post: postId,
      p_revision: revision,
      p_comment: commentId,
    });
  }
  public listPublicationNotificationsV2(
    principal: AuthenticatedPrincipal,
    limit: number,
    before?: string,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_notifications_v2', principal, {
      p_limit: limit,
      p_before: before ?? null,
    });
  }
  public countPublicationNotificationsV2(
    principal: AuthenticatedPrincipal,
  ): Promise<unknown> {
    return this.templateCall(
      'saker_publication_notification_count_v2',
      principal,
      {},
    );
  }
  public markPublicationNotificationReadV2(
    principal: AuthenticatedPrincipal,
    notificationId: string,
  ): Promise<unknown> {
    return this.templateCall(
      'saker_publication_notification_read_v2',
      principal,
      { p_notification: notificationId },
    );
  }
  public submitPublicationReportV2(
    principal: AuthenticatedPrincipal,
    postId: string,
    input: PublicationVersionedReportInput,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_report_v2', principal, {
      p_post: postId,
      p_expected: input.publicationRevision,
      p_request: input.requestId,
      p_comment: input.commentId,
      p_reason: input.reason,
      p_note: input.note,
    });
  }
  public readPublicationReportV2(
    principal: AuthenticatedPrincipal,
    reportId: string,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_report_detail', principal, {
      p_report: reportId,
    });
  }
  public readPublicationModerationV2(
    principal: AuthenticatedPrincipal,
    reportId: string,
  ): Promise<unknown> {
    return this.templateCall(
      'saker_publication_report_moderation_v2',
      principal,
      { p_report: reportId },
    );
  }
  public moderatePublicationTargetV2(
    principal: AuthenticatedPrincipal,
    reportId: string,
    input: PublicationVersionedTargetModerationInput,
  ): Promise<unknown> {
    return this.templateCall(
      'saker_publication_report_moderate_v2',
      principal,
      {
        p_report: reportId,
        p_request: input.requestId,
        p_expected_report_revision: input.expectedReportRevision,
        p_expected_revision: input.expectedRevision,
        p_expected_content_revision: input.expectedContentRevision,
        p_action: input.action,
        p_note: input.note,
      },
    );
  }
  public withdrawV2(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_withdraw_v2', principal, {
      p_post: postId,
    });
  }
  public withdrawalStatusV2(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown> {
    return this.templateCall(
      'saker_publication_withdrawal_status_v2',
      principal,
      { p_post: postId },
    );
  }
  public withdraw(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_withdraw', principal, {
      p_post: postId,
    });
  }
  public withdrawalStatus(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_withdrawal_status', principal, {
      p_post: postId,
    });
  }
  public createPublicationComment(
    principal: AuthenticatedPrincipal,
    postId: string,
    input: PublicationCommentInput,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_comment_create', principal, {
      p_post: postId,
      p_request: input.requestId,
      p_body: input.body,
      p_parent: input.parentCommentId,
    });
  }
  public deletePublicationComment(
    principal: AuthenticatedPrincipal,
    postId: string,
    commentId: string,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_comment_delete', principal, {
      p_post: postId,
      p_comment: commentId,
    });
  }
  public readPublicationComment(
    principal: AuthenticatedPrincipal,
    postId: string,
    commentId: string,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_comment_read', principal, {
      p_post: postId,
      p_comment: commentId,
    });
  }
  public readPublicationCommentRoot(
    principal: AuthenticatedPrincipal,
    postId: string,
    commentId: string,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_comment_root', principal, {
      p_post: postId,
      p_comment: commentId,
    });
  }
  public listPublicationComments(
    principal: AuthenticatedPrincipal,
    postId: string,
    limit: number,
    before?: string,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_comments', principal, {
      p_post: postId,
      p_limit: limit,
      p_before: before ?? null,
    });
  }
  public likePublication(
    principal: AuthenticatedPrincipal,
    postId: string,
    requestId: string,
    commentId: string | null,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_like', principal, {
      p_post: postId,
      p_request: requestId,
      p_comment: commentId,
    });
  }
  public unlikePublication(
    principal: AuthenticatedPrincipal,
    postId: string,
    reactionId: string,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_unlike', principal, {
      p_post: postId,
      p_reaction: reactionId,
    });
  }
  public readPublicationEngagement(
    principal: AuthenticatedPrincipal,
    postId: string,
    commentId: string | null,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_engagement', principal, {
      p_post: postId,
      p_comment: commentId,
    });
  }
  public listPublicationNotifications(
    principal: AuthenticatedPrincipal,
    limit: number,
    before?: string,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_notifications', principal, {
      p_limit: limit,
      p_before: before ?? null,
    });
  }
  public countPublicationNotifications(
    principal: AuthenticatedPrincipal,
  ): Promise<unknown> {
    return this.templateCall(
      'saker_publication_notification_count',
      principal,
      {},
    );
  }
  public markPublicationNotificationRead(
    principal: AuthenticatedPrincipal,
    notificationId: string,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_notification_read', principal, {
      p_notification: notificationId,
    });
  }
  public submitPublicationReport(
    principal: AuthenticatedPrincipal,
    postId: string,
    input: PublicationReportInput,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_report', principal, {
      p_post: postId,
      p_request: input.requestId,
      p_comment: input.commentId,
      p_reason: input.reason,
      p_note: input.note,
    });
  }
  public listPublicationReports(
    principal: AuthenticatedPrincipal,
    input: PublicationReportQueueInput,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_report_queue', principal, {
      p_status: input.status,
      p_limit: input.limit,
      p_before_time: input.beforeTime,
      p_before_id: input.beforeId,
    });
  }
  public readPublicationReport(
    principal: AuthenticatedPrincipal,
    reportId: string,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_report_detail', principal, {
      p_report: reportId,
    });
  }
  public triagePublicationReport(
    principal: AuthenticatedPrincipal,
    reportId: string,
    input: PublicationReportTriageInput,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_report_triage', principal, {
      p_report: reportId,
      p_request: input.requestId,
      p_expected_revision: input.expectedRevision,
      p_action: input.action,
      p_note: input.note,
    });
  }
  public readPublicationModeration(
    principal: AuthenticatedPrincipal,
    reportId: string,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_report_moderation', principal, {
      p_report: reportId,
    });
  }
  public moderatePublicationTarget(
    principal: AuthenticatedPrincipal,
    reportId: string,
    input: PublicationTargetModerationInput,
  ): Promise<unknown> {
    return this.templateCall('saker_publication_report_moderate', principal, {
      p_report: reportId,
      p_request: input.requestId,
      p_expected_report_revision: input.expectedReportRevision,
      p_expected_revision: input.expectedRevision,
      p_action: input.action,
      p_note: input.note,
    });
  }
  public currentActorCard(principal: AuthenticatedPrincipal): Promise<unknown> {
    return this.templateCall('saker_actor_card_current', principal, {});
  }
  public prepareActorCard(
    principal: AuthenticatedPrincipal,
    operationId: string,
    input: ActorCardConsentInput,
  ): Promise<unknown> {
    return this.templateCall('saker_actor_card_prepare', principal, {
      p_operation: operationId,
      p_expected_revision: input.expectedRevision,
      p_review: input.review.text,
    });
  }
  public commitActorCard(
    principal: AuthenticatedPrincipal,
    operationId: string,
    input: ActorCardConsentInput,
  ): Promise<unknown> {
    return this.templateCall('saker_actor_card_commit', principal, {
      p_operation: operationId,
      p_expected_revision: input.expectedRevision,
      p_review: input.review.text,
    });
  }
  public actorCardStatus(
    principal: AuthenticatedPrincipal,
    operationId: string,
  ): Promise<unknown> {
    return this.templateCall('saker_actor_card_status', principal, {
      p_operation: operationId,
    });
  }
  public putActorCardImage(
    principal: AuthenticatedPrincipal,
    operationId: string,
    image: ValidatedPublicationImage,
  ): Promise<unknown> {
    return this.templateCall('saker_actor_card_put_image', principal, {
      p_operation: operationId,
      p_image_hex: image.bytes.toString('hex'),
    });
  }
  public withdrawActorCard(
    principal: AuthenticatedPrincipal,
    input: ActorCardWithdrawalInput,
  ): Promise<unknown> {
    return this.templateCall('saker_actor_card_withdraw', principal, {
      p_request: input.requestId,
      p_expected_revision: input.expectedRevision,
      p_expected_operation: input.expectedOperationId,
    });
  }
  public readActorCard(
    principal: AuthenticatedPrincipal,
    actorId: string,
  ): Promise<unknown> {
    return this.templateCall('saker_actor_card_read', principal, {
      p_actor: actorId,
    });
  }
  public readActorCardAsset(
    principal: AuthenticatedPrincipal,
    actorId: string,
    revision: number,
    assetId: string,
  ): Promise<unknown> {
    if (principal.sessionId === undefined)
      throw authenticationRequired('publication_session_required');
    return this.#assetRpc.callAuthenticated(
      'saker_actor_card_asset_read',
      this.#executorToken,
      {
        p_owner: principal.subject,
        p_session: principal.sessionId,
        p_actor: actorId,
        p_revision: revision,
        p_asset: assetId,
      },
    );
  }
  private async editCall(
    name: string,
    principal: AuthenticatedPrincipal,
    extra: Readonly<Record<string, unknown>>,
  ): Promise<unknown> {
    try {
      return await this.templateCall(name, principal, extra);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'publication_conflict')
        throw new ApiError(
          409,
          'publication_edit_conflict',
          'permanent_request',
          'The publication edit conflicts with the original review or current revision.',
        );
      throw error;
    }
  }
  private templateCall(
    name: string,
    principal: AuthenticatedPrincipal,
    extra: Readonly<Record<string, unknown>>,
  ): Promise<unknown> {
    if (principal.sessionId === undefined)
      throw authenticationRequired('publication_session_required');
    return this.#rpc.callAuthenticated(name, this.#executorToken, {
      p_owner: principal.subject,
      p_session: principal.sessionId,
      ...extra,
    });
  }
  private call(
    name: string,
    principal: AuthenticatedPrincipal,
    operationId: string,
    extra: Readonly<Record<string, unknown>>,
  ): Promise<PublicationReceipt> {
    if (principal.sessionId === undefined)
      throw authenticationRequired('publication_session_required');
    return this.#rpc.callAuthenticated<PublicationReceipt>(
      name,
      this.#executorToken,
      {
        p_owner: principal.subject,
        p_session: principal.sessionId,
        p_operation: operationId,
        ...extra,
      },
    );
  }
}
function publicationDatabaseError(
  code: string | undefined,
): ApiError | undefined {
  switch (code) {
    case 'P4002':
      return new ApiError(
        409,
        'actor_card_revision_conflict',
        'permanent_request',
        'The actor card command conflicts with the original review or current revision.',
      );
    case 'P4001':
      return new ApiError(
        409,
        'operator_revision_conflict',
        'permanent_request',
        'The report changed. Reload its current state before choosing a new action.',
      );
    case 'P4003':
      return new ApiError(
        403,
        'operator_access_refused',
        'permanent_request',
        'Operator capability is required.',
      );
    case '40P01':
    case '40001':
      return new ApiError(
        503,
        'publication_transaction_retry',
        'retryable_transport',
        'The publication transaction must be retried.',
      );
    case '23505':
      return new ApiError(
        409,
        'publication_conflict',
        'permanent_request',
        'The publication operation is incomplete or conflicts with the original review.',
      );
    case 'P0002':
      return new ApiError(
        404,
        'publication_unavailable',
        'permanent_request',
        'The publication is unavailable.',
      );
    case '54000':
      return new ApiError(
        429,
        'publication_quota_exceeded',
        'rate_limited',
        'The publication quota is exhausted.',
        { retryAfterSeconds: 300 },
      );
    case '22023':
      return new ApiError(
        400,
        'invalid_publication_request',
        'permanent_request',
        'The publication request is invalid.',
      );
    case '42501':
      return authenticationRequired(
        'publication_session_unavailable',
        'The publication session is unavailable.',
      );
    default:
      return undefined;
  }
}
