import type { AuthenticatedPrincipal } from './protocol.js';

export interface PublicationReportInput {
  readonly requestId: string;
  readonly commentId: string | null;
  readonly reason: string;
  readonly note: string | null;
}
/** Private moderation intake. Caller identity/session are always server derived;
 * publication UUIDs never enter legacy post/comment reporting FKs. */
export interface PublicationReportStore {
  submitPublicationReport(
    principal: AuthenticatedPrincipal,
    postId: string,
    input: PublicationReportInput,
  ): Promise<unknown>;
}

export interface PublicationVersionedReportInput extends PublicationReportInput {
  readonly publicationRevision: number;
}
/** Captured-head intake; immutable ACK remains wire1 and exact retry never
 * refreshes the chosen content revision. */
export interface PublicationVersionedReportStore {
  submitPublicationReportV2(
    principal: AuthenticatedPrincipal,
    postId: string,
    input: PublicationVersionedReportInput,
  ): Promise<unknown>;
}
