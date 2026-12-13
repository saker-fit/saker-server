import type { AuthenticatedPrincipal } from './protocol.js';

/** Server-derived recipient/session; actor/post are opaque publication IDs.
 * Raw responses are validated at the API disclosure boundary. */
export interface RoutineTemplateStore {
  resolveRoutineTemplateActor(
    principal: AuthenticatedPrincipal,
    profileUserId: string,
  ): Promise<unknown>;
  listRoutineTemplates(
    principal: AuthenticatedPrincipal,
    actorId: string,
    limit: number,
    before?: string,
  ): Promise<unknown>;
  readRoutineTemplate(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown>;
}

/** Explicit current-head variant; no unnegotiated replacement of wire-v1. */
export interface VersionedRoutineTemplateStore {
  resolveRoutineTemplateActorV2(
    principal: AuthenticatedPrincipal,
    profileUserId: string,
  ): Promise<unknown>;
  listRoutineTemplatesV2(
    principal: AuthenticatedPrincipal,
    actorId: string,
    limit: number,
    before?: string,
  ): Promise<unknown>;
  readRoutineTemplateV2(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown>;
}
