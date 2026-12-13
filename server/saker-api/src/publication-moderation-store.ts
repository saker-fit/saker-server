import type { AuthenticatedPrincipal } from './protocol.js';

export type PublicationReportStatus = 'open' | 'under_review' | 'resolved';
export type PublicationTriageAction =
  'mark_under_review' | 'dismiss' | 'no_action';
export interface PublicationReportQueueInput {
  readonly status: PublicationReportStatus;
  readonly limit: number;
  readonly beforeTime: string | null;
  readonly beforeId: string | null;
}
export interface PublicationReportTriageInput {
  readonly requestId: string;
  readonly expectedRevision: number;
  readonly action: PublicationTriageAction;
  readonly note: string | null;
}
/** Separately composed operator control plane. The original verified subject and
 * current session are checked against private operator-custody capabilities on
 * every RPC; this interface never accepts caller-supplied reviewer authority. */
export interface PublicationModerationStore {
  readonly targets?: PublicationTargetModerationStore;
  readonly versioned?: PublicationVersionedModerationStore;
  listPublicationReports(
    principal: AuthenticatedPrincipal,
    input: PublicationReportQueueInput,
  ): Promise<unknown>;
  readPublicationReport(
    principal: AuthenticatedPrincipal,
    reportId: string,
  ): Promise<unknown>;
  triagePublicationReport(
    principal: AuthenticatedPrincipal,
    reportId: string,
    input: PublicationReportTriageInput,
  ): Promise<unknown>;
}

export type PublicationTargetModerationAction = 'hide' | 'restore';
export interface PublicationTargetModerationInput {
  readonly requestId: string;
  readonly expectedReportRevision: number;
  readonly expectedRevision: number;
  readonly action: PublicationTargetModerationAction;
  readonly note: string | null;
}
export interface PublicationTargetModerationStore {
  readPublicationModeration(
    principal: AuthenticatedPrincipal,
    reportId: string,
  ): Promise<unknown>;
  moderatePublicationTarget(
    principal: AuthenticatedPrincipal,
    reportId: string,
    input: PublicationTargetModerationInput,
  ): Promise<unknown>;
}

export interface PublicationVersionedTargetModerationInput extends PublicationTargetModerationInput {
  readonly expectedContentRevision: number;
}
/** Explicit operator v2 boundary. Frozen report detail keeps operator_version1;
 * content, case and target moderation revisions remain independent. */
export interface PublicationVersionedModerationStore {
  readPublicationReportV2(
    principal: AuthenticatedPrincipal,
    reportId: string,
  ): Promise<unknown>;
  readPublicationModerationV2(
    principal: AuthenticatedPrincipal,
    reportId: string,
  ): Promise<unknown>;
  moderatePublicationTargetV2(
    principal: AuthenticatedPrincipal,
    reportId: string,
    input: PublicationVersionedTargetModerationInput,
  ): Promise<unknown>;
}
