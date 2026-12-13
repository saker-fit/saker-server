import type { AuthenticatedPrincipal } from './protocol.js';
import type { ValidatedActorCardReview } from './actor-card-review.js';
import type { ValidatedPublicationImage } from './publication-media.js';
export interface ActorCardConsentInput {
  readonly expectedRevision: number;
  readonly review: ValidatedActorCardReview;
}
export interface ActorCardWithdrawalInput {
  readonly requestId: string;
  readonly expectedRevision: number;
  readonly expectedOperationId: string;
}
/** A separate chosen disclosure transaction. Server-derived owner and original
 * session are mandatory; card consent never enables federation or private sync. */
export interface ActorCardStore {
  currentActorCard(principal: AuthenticatedPrincipal): Promise<unknown>;
  prepareActorCard(
    principal: AuthenticatedPrincipal,
    operationId: string,
    input: ActorCardConsentInput,
  ): Promise<unknown>;
  commitActorCard(
    principal: AuthenticatedPrincipal,
    operationId: string,
    input: ActorCardConsentInput,
  ): Promise<unknown>;
  actorCardStatus(
    principal: AuthenticatedPrincipal,
    operationId: string,
  ): Promise<unknown>;
  putActorCardImage(
    principal: AuthenticatedPrincipal,
    operationId: string,
    image: ValidatedPublicationImage,
  ): Promise<unknown>;
  withdrawActorCard(
    principal: AuthenticatedPrincipal,
    input: ActorCardWithdrawalInput,
  ): Promise<unknown>;
  readActorCard(
    principal: AuthenticatedPrincipal,
    actorId: string,
  ): Promise<unknown>;
  readActorCardAsset(
    principal: AuthenticatedPrincipal,
    actorId: string,
    revision: number,
    assetId: string,
  ): Promise<unknown>;
}
