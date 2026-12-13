import type { AuthenticatedPrincipal } from './protocol.js';
/** Explicit current-head reads. A v1 caller never falls through to these RPCs. */
export interface PublicationVersionedRecipientStore {
  listProfilePublicationsV2(
    principal: AuthenticatedPrincipal,
    profileUserId: string,
    limit: number,
    before?: string,
  ): Promise<unknown>;
  readPublicationV2(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown>;
  readPublicationAssetV2(
    principal: AuthenticatedPrincipal,
    postId: string,
    revision: number,
    assetId: string,
  ): Promise<unknown>;
}
