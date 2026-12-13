import type { AuthenticatedPrincipal } from './protocol.js';
import type { ValidatedPublicationImage } from './publication-media.js';
import type { ValidatedPublicationReview } from './publication-review.js';

/** Exact already reviewed bytes; selectors and expected revision are concurrency
 * inputs, never authority. Every implementation revalidates authenticated owner. */
export interface PublicationEditInput {
  readonly postId: string;
  readonly expectedRevision: number;
  readonly reviewed: ValidatedPublicationReview;
}

/** New immutable operations plus a stable current publication head. Original
 * publication receipts and prior edit ACKs remain replayable without rolling
 * back the current head. Prepared edits are never publicly visible. */
export interface PublicationEditStore {
  currentPublicationHead(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown>;
  preparePublicationEdit(
    principal: AuthenticatedPrincipal,
    operationId: string,
    input: PublicationEditInput,
  ): Promise<unknown>;
  putPublicationEditImage(
    principal: AuthenticatedPrincipal,
    operationId: string,
    index: number,
    image: ValidatedPublicationImage,
  ): Promise<unknown>;
  commitPublicationEdit(
    principal: AuthenticatedPrincipal,
    operationId: string,
    input: PublicationEditInput,
  ): Promise<unknown>;
  publicationEditStatus(
    principal: AuthenticatedPrincipal,
    operationId: string,
  ): Promise<unknown>;
}
