import type { AuthenticatedPrincipal } from './protocol.js';

/** Explicit v2 opt-in. Existing feeds keep their two-kind projection contract. */
export interface PublicationActivityRecipientStore {
  listProfilePublicationsWithActivities(
    principal: AuthenticatedPrincipal,
    profileUserId: string,
    limit: number,
    before?: string,
  ): Promise<unknown>;
  readPublicationWithActivities(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown>;
}
