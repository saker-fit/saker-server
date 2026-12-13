import type { AuthenticatedPrincipal } from './protocol.js';
export interface PublicationReactionStore {
  likePublication(
    principal: AuthenticatedPrincipal,
    postId: string,
    requestId: string,
    commentId: string | null,
  ): Promise<unknown>;
  unlikePublication(
    principal: AuthenticatedPrincipal,
    postId: string,
    reactionId: string,
  ): Promise<unknown>;
  readPublicationEngagement(
    principal: AuthenticatedPrincipal,
    postId: string,
    commentId: string | null,
  ): Promise<unknown>;
}
export interface PublicationNotificationStore {
  listPublicationNotifications(
    principal: AuthenticatedPrincipal,
    limit: number,
    before?: string,
  ): Promise<unknown>;
  countPublicationNotifications(
    principal: AuthenticatedPrincipal,
  ): Promise<unknown>;
  markPublicationNotificationRead(
    principal: AuthenticatedPrincipal,
    notificationId: string,
  ): Promise<unknown>;
}

export interface PublicationVersionedReactionStore {
  likePublicationV2(
    principal: AuthenticatedPrincipal,
    postId: string,
    revision: number,
    requestId: string,
    commentId: string | null,
  ): Promise<unknown>;
  readPublicationEngagementV2(
    principal: AuthenticatedPrincipal,
    postId: string,
    revision: number,
    commentId: string | null,
  ): Promise<unknown>;
}
/** Versioned qualified pointers; each destination still needs a fresh head read. */
export interface PublicationVersionedNotificationStore {
  listPublicationNotificationsV2(
    principal: AuthenticatedPrincipal,
    limit: number,
    before?: string,
  ): Promise<unknown>;
  countPublicationNotificationsV2(
    principal: AuthenticatedPrincipal,
  ): Promise<unknown>;
  markPublicationNotificationReadV2(
    principal: AuthenticatedPrincipal,
    notificationId: string,
  ): Promise<unknown>;
}
