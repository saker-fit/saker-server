import type { PublicationActivityRecipientStore } from './publication-activity-recipient-store.js';
import type { PublicationVersionedRecipientStore } from './publication-versioned-recipient-store.js';
import type { PublicationEditStore } from './publication-edit-store.js';
import type { ActorCardStore } from './actor-card-store.js';
import type {
  PublicationReportStore,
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
  PublicationVersionedCommentStore,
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
import type { AuthenticatedPrincipal } from './protocol.js';
import type { ValidatedPublicationImage } from './publication-media.js';
import type {
  PublicationAudience,
  PublicationMediaManifest,
  ValidatedPublicationReview,
} from './publication-review.js';

export interface PublicationAssetReceipt extends PublicationMediaManifest {
  readonly asset_id: string;
  readonly uploaded: boolean;
}

export interface PublicationReceipt {
  readonly publication_version: 1;
  readonly operation_id: string;
  readonly review_sha256: string;
  readonly actor_id: string;
  readonly post_id: string;
  readonly visibility: PublicationAudience;
  readonly state: 'prepared' | 'published';
  readonly media: readonly PublicationAssetReceipt[];
}

/** Separate server collaboration transaction, never a private workout writer.
 * Implementations must derive ownership from the authenticated principal,
 * allocate actor/object/assets, and durably bind each owner/operation to exact
 * review bytes. Changed retries conflict; commit requires every issued asset
 * and atomically freezes consent. Prepared state creates no visible object/job. */
export interface PublicationStore {
  readonly versionedRecipients?: PublicationVersionedRecipientStore;
  readonly activityRecipients?: PublicationActivityRecipientStore;
  readonly edits?: PublicationEditStore;
  readonly cards?: ActorCardStore;
  readonly reports?: PublicationReportStore;
  readonly versionedReports?: PublicationVersionedReportStore;
  readonly comments?: PublicationCommentStore;
  readonly versionedComments?: PublicationVersionedCommentStore;
  readonly reactions?: PublicationReactionStore;
  readonly versionedReactions?: PublicationVersionedReactionStore;
  readonly notifications?: PublicationNotificationStore;
  readonly versionedNotifications?: PublicationVersionedNotificationStore;
  readonly templates?: RoutineTemplateStore;
  readonly versionedTemplates?: VersionedRoutineTemplateStore;
  readonly recipients?: PublicationRecipientStore;
  readonly withdrawals?: PublicationWithdrawalStore;
  readonly versionedWithdrawals?: PublicationVersionedWithdrawalStore;
  prepare(
    principal: AuthenticatedPrincipal,
    operationId: string,
    review: ValidatedPublicationReview,
  ): Promise<PublicationReceipt>;
  putImage(
    principal: AuthenticatedPrincipal,
    operationId: string,
    index: number,
    image: ValidatedPublicationImage,
  ): Promise<PublicationReceipt>;
  commit(
    principal: AuthenticatedPrincipal,
    operationId: string,
    review: ValidatedPublicationReview,
  ): Promise<PublicationReceipt>;
  status(
    principal: AuthenticatedPrincipal,
    operationId: string,
  ): Promise<PublicationReceipt>;
}
