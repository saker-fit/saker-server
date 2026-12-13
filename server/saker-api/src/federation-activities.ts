import { createHash } from 'node:crypto';
import { rejectDuplicateKeys } from './publication-review.js';
import {
  maximumFederationPublicationBytes,
  parseFederationPublicationActivity,
  type ValidatedFederationPublicationCommand,
} from './federation-publication-activities.js';
import {
  parseFederationInteractionActivity,
  type ValidatedFederationInteractionCommand,
} from './federation-content-activities.js';

/** A deliberately bounded Saker relationship profile of ActivityPub sections
 * 7.5–7.7 and 7.12, https://www.w3.org/TR/activitypub/ . This is not a general
 * JSON-LD processor. It never fetches contexts, URLs, actors or original objects.
 * Signature verification and current block/opt-in policy precede this boundary. */
export const federationContext = 'https://www.w3.org/ns/activitystreams';
export const maximumRelationshipActivityBytes = 16384;
export interface RelationshipValidationContext {
  /** Trusted output of the transport verifier, never a request body assertion. */
  readonly verifiedActor: string;
  readonly recipientActor: string;
  /** Test-only canonical HTTP loopback origins; empty in ordinary composition. */
  readonly localPeerOrigins?: readonly string[];
}
export interface FederationFollow {
  readonly '@context': typeof federationContext;
  readonly id: string;
  readonly type: 'Follow';
  readonly actor: string;
  readonly object: string;
  readonly to: readonly [string];
}
export interface FederationFollowDecision {
  readonly '@context': typeof federationContext;
  readonly id: string;
  readonly type: 'Accept' | 'Reject' | 'Undo';
  readonly actor: string;
  /** Full immutable original Follow; references require separately authenticated
   * resolution and are intentionally outside this supported profile. */
  readonly object: FederationFollow;
  readonly to: readonly [string];
}
export type FederationRelationshipActivity =
  FederationFollow | FederationFollowDecision;
export interface ValidatedRelationshipCommand {
  readonly activity: FederationRelationshipActivity;
  readonly sha256: string;
  readonly recipientActor: string;
}
const issued = new WeakSet<ValidatedRelationshipCommand>();
const fields = ['@context', 'id', 'type', 'actor', 'object', 'to'];
export class FederationActivityError extends Error {
  constructor(
    readonly code: 'invalid_relationship_activity' | 'relationship_conflict',
  ) {
    super(code);
    this.name = 'FederationActivityError';
  }
}
function invalid(): never {
  throw new FederationActivityError('invalid_relationship_activity');
}
function conflict(): never {
  throw new FederationActivityError('relationship_conflict');
}
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    invalid();
  const result = value as Record<string, unknown>;
  if (
    Object.keys(result).length !== fields.length ||
    fields.some((key) => !Object.hasOwn(result, key))
  )
    invalid();
  return result;
}
function qualified(value: unknown, localPeers: readonly string[]): string {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !/^[\x21-\x7e]+$/.test(value)
  )
    invalid();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    invalid();
  }
  if (
    url.href !== value ||
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== '' ||
    url.pathname === '/' ||
    url.hostname.endsWith('.')
  )
    invalid();
  if (url.protocol === 'https:') return value;
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    !localPeers.includes(url.origin)
  )
    invalid();
  return value;
}
function peers(values: readonly string[]): readonly string[] {
  if (values.length > 2 || new Set(values).size !== values.length) invalid();
  for (const value of values) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      invalid();
    }
    if (
      url.origin !== value ||
      url.protocol !== 'http:' ||
      url.hostname !== '127.0.0.1' ||
      url.port === ''
    )
      invalid();
  }
  return values;
}
function envelope(
  value: unknown,
  localPeers: readonly string[],
): Record<string, unknown> {
  const v = record(value);
  if (v['@context'] !== federationContext) invalid();
  const id = qualified(v.id, localPeers),
    actor = qualified(v.actor, localPeers);
  if (new URL(id).origin !== new URL(actor).origin || id === actor) invalid();
  if (!Array.isArray(v.to) || v.to.length !== 1) invalid();
  qualified(v.to[0], localPeers);
  return v;
}
function follow(
  value: unknown,
  localPeers: readonly string[],
): FederationFollow {
  const v = envelope(value, localPeers);
  if (v.type !== 'Follow') invalid();
  const actor = qualified(v.actor, localPeers),
    target = qualified(v.object, localPeers);
  if (actor === target || v.id === target || (v.to as unknown[])[0] !== target)
    invalid();
  return Object.freeze({
    '@context': federationContext,
    id: v.id as string,
    type: 'Follow',
    actor,
    object: target,
    to: Object.freeze([target] as [string]),
  });
}
export function parseFederationRelationshipActivity(
  bytes: Uint8Array,
  context: RelationshipValidationContext,
): ValidatedRelationshipCommand {
  if (
    bytes.byteLength === 0 ||
    bytes.byteLength > maximumRelationshipActivityBytes ||
    (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191)
  )
    invalid();
  const localPeers = peers(context.localPeerOrigins ?? []);
  const signer = qualified(context.verifiedActor, localPeers),
    recipient = qualified(context.recipientActor, localPeers);
  let value: unknown;
  try {
    const text = new TextDecoder('utf8', { fatal: true }).decode(bytes);
    rejectDuplicateKeys(text);
    value = JSON.parse(text) as unknown;
  } catch {
    invalid();
  }
  const v = envelope(value, localPeers);
  if (v.actor !== signer || (v.to as unknown[])[0] !== recipient) invalid();
  let activity: FederationRelationshipActivity;
  if (v.type === 'Follow') activity = follow(v, localPeers);
  else {
    if (v.type !== 'Accept' && v.type !== 'Reject' && v.type !== 'Undo')
      invalid();
    const original = follow(v.object, localPeers);
    const undo = v.type === 'Undo';
    if (
      signer !== (undo ? original.actor : original.object) ||
      recipient !== (undo ? original.object : original.actor) ||
      v.id === original.id ||
      v.id === original.actor ||
      v.id === original.object
    )
      invalid();
    activity = Object.freeze({
      '@context': federationContext,
      id: v.id as string,
      type: v.type,
      actor: signer,
      object: original,
      to: Object.freeze([recipient] as [string]),
    });
  }
  const command = Object.freeze({
    activity,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    recipientActor: recipient,
  });
  issued.add(command);
  return command;
}
export type FederationRelationshipStatus =
  'pending' | 'accepted' | 'rejected' | 'revoked';
export interface FederationRelationshipState {
  readonly follow: FederationFollow;
  readonly status: FederationRelationshipStatus;
}
export type FederationRelationshipEffect =
  'request' | 'accept' | 'reject' | 'revoke' | 'none';
export interface FederationRelationshipTransition {
  readonly state: FederationRelationshipState;
  readonly effect: FederationRelationshipEffect;
  /** Persist atomically with the effect. Scope dedupe by recipient, actor and
   * activity ID; matching ID with different digest must fail at the store. */
  readonly receipt: Readonly<{
    recipientActor: string;
    actor: string;
    activityId: string;
    sha256: string;
  }>;
}
function sameFollow(a: unknown, b: FederationFollow): boolean {
  if (a === null || typeof a !== 'object' || Array.isArray(a)) return false;
  const v = a as Record<string, unknown>;
  return (
    Object.keys(v).length === fields.length &&
    fields.every((key) => Object.hasOwn(v, key)) &&
    v['@context'] === b['@context'] &&
    v.type === b.type &&
    v.id === b.id &&
    v.actor === b.actor &&
    v.object === b.object &&
    Array.isArray(v.to) &&
    v.to.length === 1 &&
    v.to[0] === b.to[0]
  );
}
/** One retained immutable Follow operation. The persistent store must lock its
 * row and atomically enforce inbox identity/body dedupe, current authorization,
 * effects, notifications and durable outbound jobs. No network or persistence
 * is provided here. Retain revoked/rejected operations; a new follow needs a new
 * ID. An out-of-order Undo may create a tombstone before its Follow arrives. */
export function reduceFederationRelationship(
  previous: FederationRelationshipState | null,
  command: ValidatedRelationshipCommand,
): FederationRelationshipTransition {
  if (!issued.has(command)) invalid();
  const activity = command.activity;
  const original = activity.type === 'Follow' ? activity : activity.object;
  if (
    previous !== null &&
    (!['pending', 'accepted', 'rejected', 'revoked'].includes(
      previous.status,
    ) ||
      !sameFollow(previous.follow, original))
  )
    conflict();
  let status: FederationRelationshipStatus,
    effect: FederationRelationshipEffect = 'none';
  if (activity.type === 'Follow') {
    status = previous?.status ?? 'pending';
    if (previous === null) effect = 'request';
  } else if (activity.type === 'Undo') {
    status = 'revoked';
    if (previous?.status !== 'revoked') effect = 'revoke';
  } else {
    // Never synthesize pending authority from an unsolicited decision.
    if (previous === null) conflict();
    status = previous.status;
    if (status === 'pending') {
      status = activity.type === 'Accept' ? 'accepted' : 'rejected';
      effect = activity.type === 'Accept' ? 'accept' : 'reject';
    }
  }
  return Object.freeze({
    state: Object.freeze({ follow: original, status }),
    effect,
    receipt: Object.freeze({
      recipientActor: command.recipientActor,
      actor: activity.actor,
      activityId: activity.id,
      sha256: command.sha256,
    }),
  });
}

export type ParsedFederationActivity =
  | Readonly<{ kind: 'relationship'; command: ValidatedRelationshipCommand }>
  | Readonly<{
      kind: 'publication';
      command: ValidatedFederationPublicationCommand;
    }>
  | Readonly<{
      kind: 'interaction';
      command: ValidatedFederationInteractionCommand;
    }>;
export interface FederationActivityContext {
  /** Trusted output of the transport verifier, never a request body assertion. */
  readonly verifiedActor: string;
  /** Addressed recipient actor (the inbox owner). */
  readonly recipientActor: string;
  readonly localPeerOrigins?: readonly string[];
  /** Pinned signer instance, when known. Publication bytes must match it. */
  readonly expectedInstanceId?: string;
}
/** Shape dispatch only; each branch keeps its own closed validator and size cap.
 * Relationship envelopes are unchanged (string `@context`); content uses the
 * array context. Unknown shapes are rejected, never coerced into another kind. */
export function parseFederationActivity(
  bytes: Uint8Array,
  context: FederationActivityContext,
): ParsedFederationActivity {
  if (
    bytes.byteLength === 0 ||
    bytes.byteLength > maximumFederationPublicationBytes ||
    (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191)
  )
    invalid();
  let value: unknown;
  try {
    const text = new TextDecoder('utf8', { fatal: true }).decode(bytes);
    rejectDuplicateKeys(text);
    value = JSON.parse(text) as unknown;
  } catch {
    return invalid();
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    invalid();
  const v = value as Record<string, unknown>;
  if (typeof v['@context'] === 'string')
    return Object.freeze({
      kind: 'relationship',
      command: parseFederationRelationshipActivity(bytes, context),
    });
  if (!Array.isArray(v['@context'])) invalid();
  const object = v.object;
  const nested =
    object !== null && typeof object === 'object' && !Array.isArray(object)
      ? (object as Record<string, unknown>)
      : undefined;
  const interaction =
    v.type === 'Like' ||
    v.type === 'Undo' ||
    v.type === 'Flag' ||
    (v.type === 'Create' &&
      nested !== undefined &&
      'saker:comment' in nested) ||
    (v.type === 'Delete' &&
      (typeof object === 'string' ||
        (nested !== undefined && 'inReplyTo' in nested)));
  if (interaction)
    return Object.freeze({
      kind: 'interaction',
      command: parseFederationInteractionActivity(bytes, context),
    });
  if (v.type !== 'Create' && v.type !== 'Update' && v.type !== 'Delete')
    invalid();
  return Object.freeze({
    kind: 'publication',
    command: parseFederationPublicationActivity(bytes, context),
  });
}

export const federationContentReceiptFields = [
  'federation_version',
  'actor_id',
  'activity_id',
  'body_sha256',
  'kind',
  'effect',
] as const;
export type FederationContentEffect =
  | 'created'
  | 'updated'
  | 'deleted'
  | 'liked'
  | 'unliked'
  | 'commented'
  | 'comment_deleted'
  | 'flagged'
  | 'actor_deleted'
  | 'none';
/** Effects a recipient may truthfully report for this exact activity. `none`
 * is an idempotent duplicate or no-op; nothing claims a remote erased data. */
export function federationContentEffects(
  parsed: ParsedFederationActivity,
): readonly FederationContentEffect[] {
  if (parsed.kind === 'relationship') return [];
  if (parsed.kind === 'publication') {
    const type = parsed.command.activity.type;
    return type === 'Create'
      ? ['created', 'none']
      : type === 'Update'
        ? ['updated', 'created', 'none']
        : ['deleted', 'none'];
  }
  const effect: Record<string, FederationContentEffect> = {
    like: 'liked',
    undo_like: 'unliked',
    comment: 'commented',
    delete_comment: 'comment_deleted',
    flag: 'flagged',
    actor_delete: 'actor_deleted',
  };
  const expected = effect[parsed.command.kind];
  return expected === undefined ? [] : [expected, 'none'];
}
/** Exact §2.3 content receipt for this recipient, activity and digest. */
export function isFederationContentReceipt(
  value: unknown,
  parsed: ParsedFederationActivity,
  recipientUuid: string,
): value is Readonly<
  Record<(typeof federationContentReceiptFields)[number], unknown>
> {
  if (
    parsed.kind === 'relationship' ||
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value)
  )
    return false;
  const row = value as Record<string, unknown>;
  return (
    Object.keys(row).length === federationContentReceiptFields.length &&
    federationContentReceiptFields.every((key) => Object.hasOwn(row, key)) &&
    row.federation_version === 1 &&
    row.actor_id === recipientUuid &&
    row.activity_id === parsed.command.activity.id &&
    row.body_sha256 === parsed.command.sha256 &&
    row.kind === 'content' &&
    federationContentEffects(parsed).includes(
      row.effect as FederationContentEffect,
    )
  );
}
