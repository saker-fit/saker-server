import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  canonicalFederationInstant,
  federationActivityStreams,
  federationContentContext,
  federationContentOrigins,
  federationPublicAudience,
  federationPublicationVocabulary,
  federationUtc,
  qualifiedFederationUri,
  uuidV7Milliseconds,
  type FederationContentContext,
} from './federation-publication-activities.js';
import { rejectDuplicateKeys } from './publication-review.js';

/** Bounded Saker interaction profile (§1.2): Like, Undo{Like}, comment Create,
 * comment Delete, Flag and account Delete{actor}. This is not a general JSON-LD
 * processor; nothing is fetched and no embedded reference is dereferenced. */
export const maximumFederationInteractionBytes = 16 * 1024;
export const federationReportReasons = [
  'spam',
  'harassment',
  'hate',
  'nudity',
  'violence',
  'self_harm',
  'misinformation',
  'impersonation',
  'other',
] as const;
export type FederationReportReason = (typeof federationReportReasons)[number];
export type FederationInteractionKind =
  'like' | 'undo_like' | 'comment' | 'delete_comment' | 'flag' | 'actor_delete';
export interface FederationLike {
  readonly '@context': FederationContentContext;
  readonly id: string;
  readonly type: 'Like';
  readonly actor: string;
  readonly object: string;
  readonly to: readonly [string];
}
export interface FederationUndoLike {
  readonly '@context': FederationContentContext;
  readonly id: string;
  readonly type: 'Undo';
  readonly actor: string;
  /** Full immutable original Like; never a reference. */
  readonly object: FederationLike;
  readonly to: readonly [string];
}
export interface FederationComment {
  readonly '@context': FederationContentContext;
  readonly id: string;
  readonly type: 'Create';
  readonly actor: string;
  readonly object: Readonly<{
    id: string;
    type: 'Note';
    attributedTo: string;
    inReplyTo: string;
    to: readonly [string];
    published: string;
    /** Plain text; renderers must escape, never interpret as HTML. */
    content: string;
    'saker:comment': Readonly<{ schema_version: 1 }>;
  }>;
  readonly to: readonly [string];
}
export interface FederationCommentDelete {
  readonly '@context': FederationContentContext;
  readonly id: string;
  readonly type: 'Delete';
  readonly actor: string;
  readonly object: Readonly<{
    id: string;
    type: 'Tombstone';
    formerType: 'Note';
    inReplyTo: string;
    deleted: string;
  }>;
  readonly to: readonly [string];
}
export interface FederationFlag {
  readonly '@context': FederationContentContext;
  readonly id: string;
  readonly type: 'Flag';
  readonly actor: string;
  readonly object: readonly [string];
  readonly to: readonly [string];
  readonly content: string;
  readonly 'saker:report': Readonly<{
    schema_version: 1;
    reason: FederationReportReason;
  }>;
}
export interface FederationActorDelete {
  readonly '@context': FederationContentContext;
  readonly id: string;
  readonly type: 'Delete';
  readonly actor: string;
  readonly object: string;
  readonly to: readonly [typeof federationPublicAudience];
}
export type FederationInteractionActivity =
  | FederationLike
  | FederationUndoLike
  | FederationComment
  | FederationCommentDelete
  | FederationFlag
  | FederationActorDelete;
export interface FederationInteractionValidationContext {
  /** Trusted output of the transport verifier, never a body assertion. */
  readonly verifiedActor: string;
  /** The addressed object author (or any recipient for Delete{actor}). */
  readonly recipientActor: string;
  readonly localPeerOrigins?: readonly string[];
}
export interface ValidatedFederationInteractionCommand {
  readonly kind: FederationInteractionKind;
  readonly activity: FederationInteractionActivity;
  readonly bodyText: string;
  readonly sha256: string;
  readonly recipientActor: string;
  /** Target publication object, or null for Delete{actor}. */
  readonly objectUri: string | null;
}
export class FederationInteractionError extends Error {
  constructor() {
    super('invalid_interaction_activity');
    this.name = 'FederationInteractionError';
  }
}
function invalid(): never {
  throw new FederationInteractionError();
}
function guarded<T>(work: () => T): T {
  try {
    return work();
  } catch {
    return invalid();
  }
}
function record(value: unknown, keys: readonly string[]) {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    invalid();
  const row = value as Record<string, unknown>;
  if (
    Object.keys(row).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(row, key))
  )
    invalid();
  return row;
}
function plainText(value: unknown, minimum: number, maximum: number): string {
  if (typeof value !== 'string') invalid();
  let count = 0;
  for (const character of value) {
    const point = character.codePointAt(0);
    if (
      point === undefined ||
      ++count > maximum ||
      (point >= 0xd800 && point <= 0xdfff) ||
      point === 127 ||
      (point < 32 && ![9, 10, 13].includes(point))
    )
      invalid();
  }
  if (count < minimum || (minimum > 0 && !value.trim())) invalid();
  return value;
}
function contentContext(value: unknown): void {
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    value[0] !== federationActivityStreams ||
    record(value[1], ['saker']).saker !== federationPublicationVocabulary
  )
    invalid();
}
function single(value: unknown, expected: string): void {
  if (!Array.isArray(value) || value.length !== 1 || value[0] !== expected)
    invalid();
}
function origin(value: string): string {
  return new URL(value).origin;
}
interface Scope {
  readonly signer: string;
  readonly recipient: string;
  readonly peers: readonly string[];
}
function activityId(value: unknown, scope: Scope): string {
  const id = qualifiedFederationUri(value, 'activities', scope.peers);
  if (origin(id) !== origin(scope.signer)) invalid();
  return id;
}
/** Remote publication object authored by the addressed recipient. */
function targetObject(value: unknown, scope: Scope): string {
  const object = qualifiedFederationUri(value, 'objects', scope.peers);
  if (origin(object) !== origin(scope.recipient)) invalid();
  return object;
}
function like(value: unknown, scope: Scope): FederationLike {
  const v = record(value, ['@context', 'id', 'type', 'actor', 'object', 'to']);
  contentContext(v['@context']);
  if (v.type !== 'Like' || v.actor !== scope.signer) invalid();
  activityId(v.id, scope);
  targetObject(v.object, scope);
  single(v.to, scope.recipient);
  return v as unknown as FederationLike;
}
function freeze(value: unknown): void {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
}

export function parseFederationInteractionActivity(
  bytes: Uint8Array,
  context: FederationInteractionValidationContext,
): ValidatedFederationInteractionCommand {
  if (
    bytes.byteLength === 0 ||
    bytes.byteLength > maximumFederationInteractionBytes ||
    (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191)
  )
    invalid();
  const copy = Buffer.from(bytes);
  const scope = guarded(() => {
    const peers = federationContentOrigins(context.localPeerOrigins ?? []);
    return {
      peers,
      signer: qualifiedFederationUri(context.verifiedActor, 'actors', peers),
      recipient: qualifiedFederationUri(
        context.recipientActor,
        'actors',
        peers,
      ),
    };
  });
  if (scope.signer === scope.recipient) invalid();
  let bodyText: string, raw: unknown;
  try {
    bodyText = new TextDecoder('utf8', { fatal: true }).decode(copy);
    rejectDuplicateKeys(bodyText);
    raw = JSON.parse(bodyText) as unknown;
  } catch {
    return invalid();
  }
  const { kind, objectUri } = guarded(() => classify(raw, scope));
  freeze(raw);
  return Object.freeze({
    kind,
    activity: raw as FederationInteractionActivity,
    bodyText,
    sha256: createHash('sha256').update(copy).digest('hex'),
    recipientActor: scope.recipient,
    objectUri,
  });
}
function classify(
  raw: unknown,
  scope: Scope,
): { kind: FederationInteractionKind; objectUri: string | null } {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) invalid();
  const type = (raw as Record<string, unknown>).type;
  if (type === 'Flag') {
    const v = record(raw, [
      '@context',
      'id',
      'type',
      'actor',
      'object',
      'to',
      'content',
      'saker:report',
    ]);
    contentContext(v['@context']);
    if (v.actor !== scope.signer) invalid();
    activityId(v.id, scope);
    single(v.to, scope.recipient);
    if (!Array.isArray(v.object) || v.object.length !== 1) invalid();
    const reported: unknown = v.object[0];
    let objectUri: string | null = null;
    if (
      typeof reported === 'string' &&
      reported.includes('/federation/comments/')
    )
      qualifiedFederationUri(reported, 'comments', scope.peers);
    else objectUri = targetObject(reported, scope);
    plainText(v.content, 0, 1000);
    const report = record(v['saker:report'], ['schema_version', 'reason']);
    if (
      report.schema_version !== 1 ||
      !federationReportReasons.includes(report.reason as FederationReportReason)
    )
      invalid();
    return { kind: 'flag', objectUri };
  }
  const v = record(raw, ['@context', 'id', 'type', 'actor', 'object', 'to']);
  contentContext(v['@context']);
  if (v.actor !== scope.signer) invalid();
  const id = activityId(v.id, scope);
  if (type === 'Like') {
    const parsed = like(raw, scope);
    return { kind: 'like', objectUri: parsed.object };
  }
  if (type === 'Undo') {
    single(v.to, scope.recipient);
    const original = like(v.object, scope);
    if (original.id === id) invalid();
    return { kind: 'undo_like', objectUri: original.object };
  }
  if (type === 'Delete' && typeof v.object === 'string') {
    if (v.object !== scope.signer) invalid();
    single(v.to, federationPublicAudience);
    return { kind: 'actor_delete', objectUri: null };
  }
  single(v.to, scope.recipient);
  if (type === 'Create') {
    const note = record(v.object, [
      'id',
      'type',
      'attributedTo',
      'inReplyTo',
      'to',
      'published',
      'content',
      'saker:comment',
    ]);
    const comment = qualifiedFederationUri(note.id, 'comments', scope.peers);
    if (
      origin(comment) !== origin(scope.signer) ||
      note.type !== 'Note' ||
      note.attributedTo !== scope.signer ||
      !isDeepStrictEqual(note.to, v.to)
    )
      invalid();
    federationUtc(note.published);
    plainText(note.content, 1, 2000);
    if (record(note['saker:comment'], ['schema_version']).schema_version !== 1)
      invalid();
    return { kind: 'comment', objectUri: targetObject(note.inReplyTo, scope) };
  }
  if (type === 'Delete') {
    const tombstone = record(v.object, [
      'id',
      'type',
      'formerType',
      'inReplyTo',
      'deleted',
    ]);
    const comment = qualifiedFederationUri(
      tombstone.id,
      'comments',
      scope.peers,
    );
    if (
      origin(comment) !== origin(scope.signer) ||
      tombstone.type !== 'Tombstone' ||
      tombstone.formerType !== 'Note'
    )
      invalid();
    federationUtc(tombstone.deleted);
    return {
      kind: 'delete_comment',
      objectUri: targetObject(tombstone.inReplyTo, scope),
    };
  }
  return invalid();
}

/** Server-built interactions. Instants derive from the request UUIDv7 so a
 * retried request rebuilds byte-identical JSON. Serialize with
 * `JSON.stringify(activity, null, 2)`. */
export interface FederationInteractionBuildBase {
  readonly actor: string;
  readonly canonicalOrigin: string;
  readonly requestId: string;
  /** Object author; the single addressed recipient. */
  readonly recipientActor: string;
  readonly objectUri: string;
}
export function buildFederationLike(
  input: FederationInteractionBuildBase,
): FederationLike {
  return {
    '@context': federationContentContext(),
    id: `${input.canonicalOrigin}/federation/activities/${input.requestId}`,
    type: 'Like',
    actor: input.actor,
    object: input.objectUri,
    to: [input.recipientActor],
  };
}
export function buildFederationUndoLike(
  input: FederationInteractionBuildBase & { readonly likeRequestId: string },
): FederationUndoLike {
  if (input.likeRequestId === input.requestId) invalid();
  return {
    '@context': federationContentContext(),
    id: `${input.canonicalOrigin}/federation/activities/${input.requestId}`,
    type: 'Undo',
    actor: input.actor,
    object: buildFederationLike({ ...input, requestId: input.likeRequestId }),
    to: [input.recipientActor],
  };
}
export function buildFederationComment(
  input: FederationInteractionBuildBase & { readonly content: string },
): FederationComment {
  const to: [string] = [input.recipientActor];
  return {
    '@context': federationContentContext(),
    id: `${input.canonicalOrigin}/federation/activities/${input.requestId}`,
    type: 'Create',
    actor: input.actor,
    object: {
      id: `${input.canonicalOrigin}/federation/comments/${input.requestId}`,
      type: 'Note',
      attributedTo: input.actor,
      inReplyTo: input.objectUri,
      to,
      published: canonicalFederationInstant(
        uuidV7Milliseconds(input.requestId),
      ),
      content: input.content,
      'saker:comment': { schema_version: 1 },
    },
    to,
  };
}
export function buildFederationCommentDelete(
  input: FederationInteractionBuildBase & { readonly commentUri: string },
): FederationCommentDelete {
  return {
    '@context': federationContentContext(),
    id: `${input.canonicalOrigin}/federation/activities/${input.requestId}`,
    type: 'Delete',
    actor: input.actor,
    object: {
      id: input.commentUri,
      type: 'Tombstone',
      formerType: 'Note',
      inReplyTo: input.objectUri,
      deleted: canonicalFederationInstant(uuidV7Milliseconds(input.requestId)),
    },
    to: [input.recipientActor],
  };
}
export function buildFederationFlag(
  input: FederationInteractionBuildBase & {
    readonly reportedUri: string;
    readonly content: string;
    readonly reason: FederationReportReason;
  },
): FederationFlag {
  return {
    '@context': federationContentContext(),
    id: `${input.canonicalOrigin}/federation/activities/${input.requestId}`,
    type: 'Flag',
    actor: input.actor,
    object: [input.reportedUri],
    to: [input.recipientActor],
    content: input.content,
    'saker:report': { schema_version: 1, reason: input.reason },
  };
}
