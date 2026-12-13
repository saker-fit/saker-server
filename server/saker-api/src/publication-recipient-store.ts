import type { AuthenticatedPrincipal } from './protocol.js';

/** Recipient identity/session are server derived. Selectors never authorize a
 * legacy post, private fitness row, source attachment or owner operation. */
export interface PublicationRecipientStore {
  listProfilePublications(
    principal: AuthenticatedPrincipal,
    profileUserId: string,
    limit: number,
    before?: string,
  ): Promise<unknown>;
  readPublication(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown>;
  readPublicationAsset(
    principal: AuthenticatedPrincipal,
    postId: string,
    assetId: string,
  ): Promise<unknown>;
}
