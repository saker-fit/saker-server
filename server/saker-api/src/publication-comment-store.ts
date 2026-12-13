import type { AuthenticatedPrincipal } from './protocol.js';
export interface PublicationCommentInput {
  readonly requestId: string;
  readonly body: string;
  readonly parentCommentId: string | null;
}
export interface PublicationCommentStore {
  createPublicationComment(
    principal: AuthenticatedPrincipal,
    postId: string,
    input: PublicationCommentInput,
  ): Promise<unknown>;
  deletePublicationComment(
    principal: AuthenticatedPrincipal,
    postId: string,
    commentId: string,
  ): Promise<unknown>;
  readPublicationComment(
    principal: AuthenticatedPrincipal,
    postId: string,
    commentId: string,
  ): Promise<unknown>;
  readPublicationCommentRoot?(
    principal: AuthenticatedPrincipal,
    postId: string,
    commentId: string,
  ): Promise<unknown>;
  listPublicationComments(
    principal: AuthenticatedPrincipal,
    postId: string,
    limit: number,
    before?: string,
  ): Promise<unknown>;
}

export interface PublicationVersionedCommentInput extends PublicationCommentInput {
  readonly publicationRevision: number;
}
/** Explicit current-head reads and captured-revision admissions. Own deletion
 * retains its original collaborator and receipt, including after head erasure. */
export interface PublicationVersionedCommentStore {
  createPublicationCommentV2(
    principal: AuthenticatedPrincipal,
    postId: string,
    input: PublicationVersionedCommentInput,
  ): Promise<unknown>;
  readPublicationCommentV2(
    principal: AuthenticatedPrincipal,
    postId: string,
    revision: number,
    commentId: string,
  ): Promise<unknown>;
  readPublicationCommentRootV2(
    principal: AuthenticatedPrincipal,
    postId: string,
    revision: number,
    commentId: string,
  ): Promise<unknown>;
  listPublicationCommentsV2(
    principal: AuthenticatedPrincipal,
    postId: string,
    revision: number,
    limit: number,
    before?: string,
  ): Promise<unknown>;
}
