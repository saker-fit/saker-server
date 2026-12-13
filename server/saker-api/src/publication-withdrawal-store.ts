import type { AuthenticatedPrincipal } from './protocol.js';
export interface PublicationWithdrawalStore {
  withdraw(principal: AuthenticatedPrincipal, postId: string): Promise<unknown>;
  withdrawalStatus(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown>;
}

/** Explicit wire-v2 terminal revision, separate from historical wire-v1 ACKs. */
export interface PublicationVersionedWithdrawalStore {
  withdrawV2(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown>;
  withdrawalStatusV2(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown>;
}
