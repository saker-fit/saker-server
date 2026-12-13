import { createHash, createPublicKey, type KeyObject } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError } from './errors.js';
import {
  isFederationContentReceipt,
  type ParsedFederationActivity,
} from './federation-activities.js';
import {
  buildFederationComment,
  buildFederationCommentDelete,
  buildFederationFlag,
  buildFederationLike,
  buildFederationUndoLike,
  federationReportReasons,
  parseFederationInteractionActivity,
  type FederationInteractionActivity,
  type FederationReportReason,
} from './federation-content-activities.js';
import {
  buildFederationPublicationActivity,
  buildFederationPublicationWithdrawal,
  canonicalFederationInstant,
  federationPublicationKinds,
  maximumFederationPublicationBytes,
  parseFederationPublicationActivity,
  type FederationPublicationActivity,
  type FederationPublicationAudience,
  type FederationPublicationKind,
} from './federation-publication-activities.js';
import {
  passportAttestationKeyId,
  verifyPassportAttestation,
} from './federation-issuer-attestation.js';
import { verifyFederationRequest } from './federation-http-signatures.js';
import { validateFederationPeerCard } from './federation-owner-reads.js';
import {
  admittedFederationUri,
  failure,
  federationOperation as operation,
  federationUuid as uuid,
  integer,
  record,
  responseRecord,
  storeCall,
  strictJson,
} from './federation-route-support.js';
import type {
  FederationStore,
  FederationVerifiedDelivery,
  federationContentCommandKinds,
} from './federation-store.js';
import type { AuthenticatedPrincipal } from './protocol.js';
import {
  isPassportIssuerUri,
  parseWorkoutPublicationReview,
  type WorkoutPublicationReview,
} from './publication-review.js';
import { ValidatedPublicationImage } from './publication-media.js';
import { isOffsetTimestamp } from './validation.js';

export interface FederationContentRouteContext {
  readonly store: FederationStore;
  readonly canonicalOrigin: string;
  readonly instanceId: string;
  readonly origins: readonly string[];
  readonly nowSeconds?: () => number;
  readonly principal: (
    request: FastifyRequest,
  ) => Promise<AuthenticatedPrincipal>;
  readonly routeOptions: {
    readonly bodyLimit: number;
    readonly config: {
      readonly rateLimit: { readonly max: number; readonly timeWindow: string };
    };
  };
}
type ContentCommandKind = (typeof federationContentCommandKinds)[number];
type Validator = (receipt: unknown) => Record<string, unknown>;
const maximumOwnerBodyBytes = 16 * 1024;
const collectionPageSize = 20;
const cursor = /^[\x21-\x7e]{1,512}$/;
const digest = /^[a-f0-9]{64}$/;
const interactionKinds = [
  'like',
  'undo_like',
  'comment',
  'delete_comment',
  'flag',
] as const;
type InteractionKind = (typeof interactionKinds)[number];
const notificationKinds = [
  'remote_like',
  'remote_comment',
  'remote_follow_request',
  'remote_follow_accepted',
  'remote_flag',
  'remote_object_deleted',
];
interface Scope {
  readonly canonicalOrigin: string;
  readonly origins: readonly string[];
  readonly ownerId: string;
}

function isUri(
  value: unknown,
  kind: 'actors' | 'objects' | 'activities' | 'comments',
  origins: readonly string[],
): value is string {
  return admittedFederationUri(value, kind, origins);
}
function mediaRow(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    failure(503);
  return value as Record<string, unknown>;
}
/** Under an admitted origin and not our own. */
function isRemoteUri(
  value: unknown,
  kind: 'actors' | 'objects' | 'activities' | 'comments',
  scope: Scope,
): value is string {
  return (
    isUri(value, kind, scope.origins) &&
    !value.startsWith(`${scope.canonicalOrigin}/`)
  );
}
/** Unicode scalar count (a surrogate pair counts once). */
function scalarLength(text: string): number {
  return text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ' ').length;
}
function remote(scope: Scope): readonly string[] {
  return scope.origins.filter((origin) => origin !== scope.canonicalOrigin);
}
function nullableTimestamp(value: unknown): boolean {
  return value === null || isOffsetTimestamp(value);
}
function nullableCursor(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && cursor.test(value));
}
function requestId(value: unknown, expected?: string): string {
  if (
    typeof value !== 'string' ||
    !operation.test(value) ||
    (expected !== undefined && value !== expected)
  )
    failure();
  return value;
}
function canonicalKey(pem: unknown): { pem: string; sha256: string } {
  if (
    typeof pem !== 'string' ||
    pem.length > 256 ||
    !pem.startsWith('-----BEGIN PUBLIC KEY-----\n')
  )
    failure();
  let key: KeyObject;
  try {
    key = createPublicKey({ key: pem, format: 'pem', type: 'spki' });
  } catch {
    return failure();
  }
  if (
    key.asymmetricKeyType !== 'ed25519' ||
    key.export({ format: 'pem', type: 'spki' }) !== pem
  )
    failure();
  return {
    pem,
    sha256: createHash('sha256')
      .update(key.export({ format: 'der', type: 'spki' }))
      .digest('hex'),
  };
}
function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
/** Closed `limit`/`before` (plus declared extra) query grammar on the raw URL. */
function window(
  rawUrl: string,
  path: string,
  scope: Scope,
  extra: readonly string[] = [],
): { limit: number; before: string | null; query: URLSearchParams } {
  if (rawUrl.split('?')[0] !== path) failure();
  const query = new URL(rawUrl, scope.canonicalOrigin).searchParams;
  const keys = [...query.keys()];
  if (
    new Set(keys).size !== keys.length ||
    keys.some((key) => !['limit', 'before', ...extra].includes(key))
  )
    failure();
  const limit = query.get('limit') ?? '20';
  if (!/^(?:[1-9]|[1-4][0-9]|50)$/.test(limit)) failure();
  const before = query.get('before');
  if (before !== null && !cursor.test(before)) failure();
  return { limit: Number(limit), before, query };
}

// ---- Owner outcome validators (§2.2) ------------------------------------

function publicationOutcome(
  value: unknown,
  scope: Scope,
  expected: {
    requestId: string;
    state: 'published' | 'withdrawn';
    postId?: string;
    revision?: number;
    sha256?: string;
  },
): Record<string, unknown> {
  const row = responseRecord(value, [
    'federation_version',
    'request_id',
    'post_id',
    'object_uri',
    'activity_id',
    'body_sha256',
    'revision',
    'recipients',
    'state',
  ]);
  if (
    row.federation_version !== 1 ||
    row.request_id !== expected.requestId ||
    typeof row.post_id !== 'string' ||
    !uuid.test(row.post_id) ||
    (expected.postId !== undefined && row.post_id !== expected.postId) ||
    row.object_uri !==
      `${scope.canonicalOrigin}/federation/objects/${row.post_id}` ||
    row.activity_id !==
      `${scope.canonicalOrigin}/federation/activities/${expected.requestId}` ||
    typeof row.body_sha256 !== 'string' ||
    !digest.test(row.body_sha256) ||
    (expected.sha256 !== undefined && row.body_sha256 !== expected.sha256) ||
    !integer(row.revision, 1) ||
    (expected.revision !== undefined && row.revision !== expected.revision) ||
    !integer(row.recipients) ||
    row.state !== expected.state
  )
    failure(503);
  return row;
}
function interactionOutcome(
  value: unknown,
  scope: Scope,
  expected: {
    requestId?: string;
    kind?: InteractionKind;
    objectUri?: string;
    sha256?: string;
    commentUri?: string;
  },
): Record<string, unknown> {
  // `comment_uri` is echoed for comment kinds (own `<home>/federation/comments/
  // <request_id>` for a comment, the deleted own comment for delete_comment);
  // other kinds may omit it or carry null.
  const echoed =
    value !== null &&
    typeof value === 'object' &&
    Object.hasOwn(value, 'comment_uri');
  const row = responseRecord(value, [
    'federation_version',
    'request_id',
    'kind',
    'object_uri',
    'activity_id',
    'body_sha256',
    'state',
    ...(echoed ? ['comment_uri'] : []),
  ]);
  const comment = row.kind === 'comment' || row.kind === 'delete_comment';
  if (
    (comment &&
      (!isUri(row.comment_uri, 'comments', [scope.canonicalOrigin]) ||
        (row.kind === 'comment' &&
          row.comment_uri !==
            `${scope.canonicalOrigin}/federation/comments/${String(row.request_id)}`) ||
        (expected.commentUri !== undefined &&
          row.comment_uri !== expected.commentUri))) ||
    (!comment && echoed && row.comment_uri !== null)
  )
    failure(503);
  if (
    row.federation_version !== 1 ||
    typeof row.request_id !== 'string' ||
    !operation.test(row.request_id) ||
    (expected.requestId !== undefined &&
      row.request_id !== expected.requestId) ||
    !interactionKinds.includes(row.kind as InteractionKind) ||
    (expected.kind !== undefined && row.kind !== expected.kind) ||
    !isRemoteUri(row.object_uri, 'objects', scope) ||
    (expected.objectUri !== undefined &&
      row.object_uri !== expected.objectUri) ||
    row.activity_id !==
      `${scope.canonicalOrigin}/federation/activities/${row.request_id}` ||
    typeof row.body_sha256 !== 'string' ||
    !digest.test(row.body_sha256) ||
    (expected.sha256 !== undefined && row.body_sha256 !== expected.sha256) ||
    row.state !== 'queued'
  )
    failure(503);
  return row;
}
function blockOutcome(
  value: unknown,
  input: { requestId: string; actor?: string; blocked?: boolean },
): Record<string, unknown> {
  const row = responseRecord(value, [
    'federation_version',
    'request_id',
    'actor',
    'blocked',
  ]);
  if (
    row.federation_version !== 1 ||
    row.request_id !== input.requestId ||
    typeof row.actor !== 'string' ||
    (input.actor !== undefined && row.actor !== input.actor) ||
    typeof row.blocked !== 'boolean' ||
    (input.blocked !== undefined && row.blocked !== input.blocked)
  )
    failure(503);
  return row;
}
function rotationOutcome(
  value: unknown,
  scope: Scope,
  input: { requestId: string; keyId: string; keySha256: string },
  actorId?: string,
): Record<string, unknown> {
  const row = responseRecord(value, [
    'federation_version',
    'request_id',
    'actor_id',
    'key_id',
    'key_sha256',
    'key_epoch',
  ]);
  if (
    row.federation_version !== 1 ||
    row.request_id !== input.requestId ||
    typeof row.actor_id !== 'string' ||
    !uuid.test(row.actor_id) ||
    row.actor_id === scope.ownerId ||
    (actorId !== undefined && row.actor_id !== actorId) ||
    row.key_id !== input.keyId ||
    (input.keyId !==
      `${scope.canonicalOrigin}/federation/actors/${row.actor_id}#main-key` &&
      !input.keyId.startsWith(
        `${scope.canonicalOrigin}/federation/actors/${row.actor_id}#key-`,
      )) ||
    row.key_sha256 !== input.keySha256 ||
    !integer(row.key_epoch, 2)
  )
    failure(503);
  return row;
}
function eraseOutcome(
  value: unknown,
  scope: Scope,
  id: string,
): Record<string, unknown> {
  const row = responseRecord(value, [
    'federation_version',
    'request_id',
    'actor_id',
    'activity_id',
    'tombstones',
    'recipients',
  ]);
  if (
    row.federation_version !== 1 ||
    row.request_id !== id ||
    typeof row.actor_id !== 'string' ||
    !uuid.test(row.actor_id) ||
    row.actor_id === scope.ownerId ||
    !isUri(row.activity_id, 'activities', [scope.canonicalOrigin]) ||
    !integer(row.tombstones) ||
    !integer(row.recipients)
  )
    failure(503);
  return row;
}
/** `complete` only once no tombstone job of the erasure can still be sent. */
function eraseStatusOutcome(
  value: unknown,
  scope: Scope,
  id: string,
): Record<string, unknown> {
  const row = responseRecord(value, [
    'federation_version',
    'request_id',
    'actor_id',
    'state',
    'pending',
    'delivered',
    'failed',
  ]);
  if (
    row.federation_version !== 1 ||
    row.request_id !== id ||
    typeof row.actor_id !== 'string' ||
    !uuid.test(row.actor_id) ||
    row.actor_id === scope.ownerId ||
    (row.state !== 'pending' && row.state !== 'complete') ||
    !integer(row.pending) ||
    !integer(row.delivered) ||
    !integer(row.failed) ||
    (row.state === 'complete') !== (row.pending === 0)
  )
    failure(503);
  return row;
}
function markOutcome(value: unknown, id: string): Record<string, unknown> {
  const row = responseRecord(value, [
    'federation_version',
    'request_id',
    'marked',
  ]);
  if (
    row.federation_version !== 1 ||
    row.request_id !== id ||
    !integer(row.marked)
  )
    failure(503);
  return row;
}

// ---- Owner read validators -------------------------------------------------

const remoteItemFields = [
  'object_uri',
  'remote_actor',
  'kind',
  'audience',
  'revision',
  'published_at',
  'updated_at',
  'tombstoned_at',
  'issuer_verified',
  'body_text',
  'like_count',
  'comment_count',
  'liked_by_me',
  'card',
];
/** Re-validates stored remote bytes; a tombstoned object never re-exposes its
 * retained audit body to the client. */
function remoteItem(
  value: unknown,
  scope: Scope,
  instanceId: string,
  extra: readonly string[] = [],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    failure(503);
  const present = optional.filter((key) => Object.hasOwn(value, key));
  const row = responseRecord(value, [
    ...remoteItemFields,
    ...extra,
    ...present,
  ]);
  const remoteOrigins = remote(scope);
  if (
    (present.includes('federation_version') && row.federation_version !== 1) ||
    !isUri(row.object_uri, 'objects', remoteOrigins) ||
    !isUri(row.remote_actor, 'actors', remoteOrigins) ||
    new URL(row.object_uri).origin !== new URL(row.remote_actor).origin ||
    !federationPublicationKinds.includes(
      row.kind as FederationPublicationKind,
    ) ||
    (row.audience !== 'public' && row.audience !== 'followers') ||
    !integer(row.revision, 1) ||
    !isOffsetTimestamp(row.published_at) ||
    !nullableTimestamp(row.updated_at) ||
    !nullableTimestamp(row.tombstoned_at) ||
    typeof row.issuer_verified !== 'boolean' ||
    (row.issuer_verified && row.kind !== 'passport_result') ||
    !integer(row.like_count) ||
    !integer(row.comment_count) ||
    typeof row.liked_by_me !== 'boolean'
  )
    failure(503);
  if (row.card !== null) {
    let card: Record<string, unknown>;
    try {
      card = validateFederationPeerCard(row.card, {
        remoteOrigins,
        instanceId,
      });
    } catch {
      return failure(503);
    }
    if (card.actor_uri !== row.remote_actor) failure(503);
  }
  if (row.tombstoned_at !== null) return { ...row, body_text: null };
  if (
    typeof row.body_text !== 'string' ||
    Buffer.byteLength(row.body_text) > maximumFederationPublicationBytes
  )
    failure(503);
  let parsed;
  try {
    parsed = parseFederationPublicationActivity(Buffer.from(row.body_text), {
      verifiedActor: row.remote_actor,
      localPeerOrigins: scope.origins,
    });
  } catch {
    return failure(503);
  }
  if (
    parsed.activity.type === 'Delete' ||
    parsed.objectId !== row.object_uri ||
    parsed.kind !== row.kind ||
    parsed.audience !== row.audience ||
    parsed.objectRevision !== row.revision
  )
    failure(503);
  return row;
}
function page(
  value: unknown,
  scope: Scope,
  limit: number,
  item: (value: unknown) => unknown,
): Record<string, unknown> {
  const row = responseRecord(value, [
    'federation_version',
    'actor_id',
    'items',
    'next_before',
  ]);
  if (
    row.federation_version !== 1 ||
    typeof row.actor_id !== 'string' ||
    !uuid.test(row.actor_id) ||
    row.actor_id === scope.ownerId ||
    !Array.isArray(row.items) ||
    row.items.length > limit ||
    !nullableCursor(row.next_before) ||
    (row.next_before !== null && row.items.length !== limit)
  )
    failure(503);
  return { ...row, items: row.items.map(item) };
}
function interactionRow(value: unknown, scope: Scope): Record<string, unknown> {
  const row = responseRecord(value, [
    'interaction_id',
    'kind',
    'remote_actor',
    'comment_uri',
    'content',
    'created_at',
    'undone_at',
  ]);
  if (
    typeof row.interaction_id !== 'string' ||
    !uuid.test(row.interaction_id) ||
    !interactionKinds.includes(row.kind as InteractionKind) ||
    !isUri(row.remote_actor, 'actors', scope.origins) ||
    (row.comment_uri !== null &&
      !isUri(row.comment_uri, 'comments', scope.origins)) ||
    (row.content !== null &&
      (typeof row.content !== 'string' || scalarLength(row.content) > 2000)) ||
    !isOffsetTimestamp(row.created_at) ||
    !nullableTimestamp(row.undone_at)
  )
    failure(503);
  return row;
}
function objectRead(
  value: unknown,
  scope: Scope,
  instanceId: string,
  objectUri: string,
): Record<string, unknown> {
  const row = remoteItem(
    value,
    scope,
    instanceId,
    ['interactions', 'mine'],
    ['federation_version'],
  );
  if (
    row.object_uri !== objectUri ||
    !Array.isArray(row.interactions) ||
    row.interactions.length > 1000 ||
    !Array.isArray(row.mine) ||
    row.mine.length > 1000
  )
    failure(503);
  return {
    ...row,
    interactions: row.interactions.map((item) => interactionRow(item, scope)),
    mine: row.mine.map((item) =>
      interactionOutcome(item, scope, { objectUri }),
    ),
  };
}
function notificationRow(
  value: unknown,
  scope: Scope,
): Record<string, unknown> {
  const row = responseRecord(value, [
    'notification_id',
    'kind',
    'object_uri',
    'remote_actor',
    'interaction_id',
    'created_at',
    'read_at',
  ]);
  if (
    typeof row.notification_id !== 'string' ||
    !uuid.test(row.notification_id) ||
    !notificationKinds.includes(row.kind as string) ||
    (row.object_uri !== null &&
      !isUri(row.object_uri, 'objects', scope.origins) &&
      !isUri(row.object_uri, 'comments', scope.origins)) ||
    !isRemoteUri(row.remote_actor, 'actors', scope) ||
    (row.interaction_id !== null &&
      (typeof row.interaction_id !== 'string' ||
        !uuid.test(row.interaction_id))) ||
    !isOffsetTimestamp(row.created_at) ||
    !nullableTimestamp(row.read_at)
  )
    failure(503);
  return row;
}
function publicationStatus(
  value: unknown,
  scope: Scope,
  postId: string,
): Record<string, unknown> {
  const row = responseRecord(value, [
    'federation_version',
    'post_id',
    'object_uri',
    'kind',
    'audience',
    'revision',
    'state',
    'body_sha256',
    'delivered',
    'pending',
    'failed',
  ]);
  if (
    row.federation_version !== 1 ||
    row.post_id !== postId ||
    row.object_uri !==
      `${scope.canonicalOrigin}/federation/objects/${postId}` ||
    !federationPublicationKinds.includes(
      row.kind as FederationPublicationKind,
    ) ||
    (row.audience !== 'public' && row.audience !== 'followers') ||
    !integer(row.revision, 1) ||
    (row.state !== 'published' && row.state !== 'withdrawn') ||
    typeof row.body_sha256 !== 'string' ||
    !digest.test(row.body_sha256) ||
    !integer(row.delivered) ||
    !integer(row.pending) ||
    !integer(row.failed)
  )
    failure(503);
  return row;
}
function reportRow(value: unknown, scope: Scope): Record<string, unknown> {
  const row = responseRecord(value, [
    'report_id',
    'recipient_actor',
    'remote_actor',
    'object_uri',
    'reason',
    'note',
    'activity_id',
    'status',
    'created_at',
  ]);
  if (
    typeof row.report_id !== 'string' ||
    !uuid.test(row.report_id) ||
    typeof row.recipient_actor !== 'string' ||
    !uuid.test(row.recipient_actor) ||
    !isRemoteUri(row.remote_actor, 'actors', scope) ||
    (!isUri(row.object_uri, 'objects', scope.origins) &&
      !isUri(row.object_uri, 'comments', scope.origins)) ||
    !federationReportReasons.includes(row.reason as FederationReportReason) ||
    (row.note !== null &&
      (typeof row.note !== 'string' || scalarLength(row.note) > 1000)) ||
    !isRemoteUri(row.activity_id, 'activities', scope) ||
    typeof row.status !== 'string' ||
    !/^[a-z_]{1,32}$/.test(row.status) ||
    !isOffsetTimestamp(row.created_at)
  )
    failure(503);
  return row;
}

// ---- Owner request bodies --------------------------------------------------

interface ConsentBody {
  readonly requestId: string;
  readonly withdraw: boolean;
  readonly audience: FederationPublicationAudience | null;
  /** Null for a withdrawal that lets the server derive the Delete revision. */
  readonly revision: number | null;
  /** SHA-256 of the previewed bytes a publish consent confirms; null for a
   * preview request or a withdrawal. */
  readonly expectedSha256: string | null;
}
const previewSha256 = (value: unknown): value is string =>
  typeof value === 'string' && digest.test(value);
/** Publish: `{request_id, audience, revision, expected_sha256}`, the last
 * being the preview hash the owner reviewed (`binding: 'preview'` omits it
 * for the preview route). Withdraw: `{request_id, withdraw: true}`
 * (server-derived revision) or with an explicit `revision`. */
function consentBody(
  value: unknown,
  expected?: string,
  binding: 'consent' | 'preview' = 'consent',
): ConsentBody {
  if (
    value !== null &&
    typeof value === 'object' &&
    Object.hasOwn(value, 'withdraw')
  ) {
    const explicit = Object.hasOwn(value, 'revision');
    const row = record(
      value,
      explicit
        ? ['request_id', 'withdraw', 'revision']
        : ['request_id', 'withdraw'],
    );
    if (
      row.withdraw !== true ||
      (explicit && (!integer(row.revision, 2) || row.revision > 1_000_000))
    )
      failure();
    return {
      requestId: requestId(row.request_id, expected),
      withdraw: true,
      audience: null,
      revision: explicit ? (row.revision as number) : null,
      expectedSha256: null,
    };
  }
  const bound = binding === 'consent';
  const row = record(
    value,
    bound
      ? ['request_id', 'audience', 'revision', 'expected_sha256']
      : ['request_id', 'audience', 'revision'],
  );
  if (
    (row.audience !== 'public' && row.audience !== 'followers') ||
    !integer(row.revision, 1) ||
    row.revision > 1_000_000 ||
    (bound && !previewSha256(row.expected_sha256))
  )
    failure();
  return {
    requestId: requestId(row.request_id, expected),
    withdraw: false,
    audience: row.audience,
    revision: row.revision,
    expectedSha256: bound ? (row.expected_sha256 as string) : null,
  };
}
interface InteractionBody {
  readonly requestId: string;
  readonly kind: InteractionKind;
  readonly objectUri: string;
  readonly content?: string;
  readonly reason?: FederationReportReason;
  readonly commentUri?: string;
}
function interactionBody(
  value: unknown,
  scope: Scope,
  expected?: string,
): InteractionBody {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    failure();
  const raw = value as Record<string, unknown>;
  const kind = raw.kind as InteractionKind;
  if (!interactionKinds.includes(kind)) failure();
  const base = ['request_id', 'kind', 'object_uri'];
  const keys =
    kind === 'comment'
      ? [...base, 'content']
      : kind === 'delete_comment'
        ? [...base, 'comment_uri']
        : kind === 'flag'
          ? [
              ...base,
              'reason',
              ...['content', 'comment_uri'].filter((key) =>
                Object.hasOwn(raw, key),
              ),
            ]
          : base;
  const row = record(raw, keys);
  if (!isRemoteUri(row.object_uri, 'objects', scope)) failure();
  const body: {
    requestId: string;
    kind: InteractionKind;
    objectUri: string;
    content?: string;
    reason?: FederationReportReason;
    commentUri?: string;
  } = {
    requestId: requestId(row.request_id, expected),
    kind,
    objectUri: row.object_uri,
  };
  if ('content' in row) {
    if (typeof row.content !== 'string') failure();
    body.content = row.content;
  }
  if ('reason' in row) {
    if (!federationReportReasons.includes(row.reason as FederationReportReason))
      failure();
    body.reason = row.reason as FederationReportReason;
  }
  if ('comment_uri' in row) {
    const own = kind === 'delete_comment';
    if (
      !isUri(
        row.comment_uri,
        'comments',
        own ? [scope.canonicalOrigin] : scope.origins,
      )
    )
      failure();
    body.commentUri = row.comment_uri;
  }
  return body;
}
function remoteActorBody(value: unknown, scope: Scope): string {
  if (!isRemoteUri(value, 'actors', scope)) failure();
  return value;
}
function blockBody(value: unknown, scope: Scope, expected?: string) {
  const row = record(value, ['request_id', 'actor', 'blocked']);
  if (typeof row.blocked !== 'boolean') failure();
  return {
    requestId: requestId(row.request_id, expected),
    actor: remoteActorBody(row.actor, scope),
    blocked: row.blocked,
  };
}
function rotateBody(value: unknown, expected?: string) {
  const row = record(value, ['request_id', 'key_id', 'public_key_pem']);
  const key = canonicalKey(row.public_key_pem);
  if (
    typeof row.key_id !== 'string' ||
    !/#(?:main-key|key-[1-9][0-9]{0,5})$/.test(row.key_id) ||
    row.key_id.length > 2048
  )
    failure();
  return {
    requestId: requestId(row.request_id, expected),
    keyId: row.key_id,
    keySha256: key.sha256,
    publicKeyPem: key.pem,
  };
}
function markBody(value: unknown, expected?: string) {
  const row = record(value, ['request_id', 'before']);
  if (!nullableCursor(row.before)) failure();
  return {
    requestId: requestId(row.request_id, expected),
    before: row.before,
  };
}

/** Receipt validator for `commands/<kind>/<request>/resolve`. The body grammar
 * is the original owner route's; values never come from mutable current state. */
export function federationContentCommandResolution(
  kind: ContentCommandKind,
  value: Record<string, unknown>,
  id: string,
  scope: Scope,
): Validator {
  switch (kind) {
    case 'publish':
    case 'withdraw': {
      const body = consentBody(value, id);
      if (body.withdraw !== (kind === 'withdraw')) failure();
      return (receipt) =>
        publicationOutcome(receipt, scope, {
          requestId: id,
          state: body.withdraw ? 'withdrawn' : 'published',
          ...(body.revision === null ? {} : { revision: body.revision }),
        });
    }
    case 'interact': {
      const body = interactionBody(value, scope, id);
      return (receipt) =>
        interactionOutcome(receipt, scope, {
          requestId: id,
          kind: body.kind,
          objectUri: body.objectUri,
          ...(body.kind === 'delete_comment' && body.commentUri !== undefined
            ? { commentUri: body.commentUri }
            : {}),
        });
    }
    case 'block': {
      const body = blockBody(value, scope, id);
      return (receipt) => blockOutcome(receipt, body);
    }
    case 'rotate_key': {
      const body = rotateBody(value, id);
      return (receipt) => rotationOutcome(receipt, scope, body);
    }
    case 'erase': {
      record(value, ['request_id']);
      requestId(value.request_id, id);
      return (receipt) => eraseOutcome(receipt, scope, id);
    }
    case 'mark_notifications': {
      markBody(value, id);
      return (receipt) => markOutcome(receipt, id);
    }
  }
  return failure();
}

/** Inbox content receipt plus pinned passport issuer verification. The store's
 * receipt is returned verbatim; `issuer_verified` is never taken from the wire. */
export async function verifyInboundContent(
  store: FederationStore,
  result: unknown,
  delivery: FederationVerifiedDelivery & { parsed: ParsedFederationActivity },
  recipientUuid: string,
): Promise<unknown> {
  const parsed = delivery.parsed;
  if (!isFederationContentReceipt(result, parsed, recipientUuid)) failure(503);
  if (
    parsed.kind !== 'publication' ||
    parsed.command.kind !== 'passport_result' ||
    parsed.command.activity.type === 'Delete'
  )
    return result;
  const projection =
    parsed.command.activity.object['saker:publication'].projection;
  const keyId = passportAttestationKeyId(projection);
  const lookup = store.issuer?.bind(store),
    mark = store.markIssuerVerified?.bind(store);
  if (keyId === undefined || !lookup || !mark) return result;
  const issuer = await storeCall(() => lookup(keyId));
  const verified =
    issuer !== undefined &&
    verifyPassportAttestation(
      { actor: delivery.signature.actorId, projection },
      issuer,
    );
  await storeCall(() => mark(parsed.command.objectId, keyId, verified));
  return result;
}

function serialize(activity: unknown): string {
  return JSON.stringify(activity, null, 2);
}

/** Registers §3 routes inside the existing synthetic federation scope: same
 * host check, content-type parsers, error handler, auth and rate limits. */
export function registerFederationContentRoutes(
  scope: FastifyInstance,
  context: FederationContentRouteContext,
): void {
  const { store, canonicalOrigin, instanceId, origins, routeOptions } = context;
  const ownerScope = (owner: AuthenticatedPrincipal): Scope => ({
    canonicalOrigin,
    origins,
    ownerId: owner.subject,
  });
  const publicScope: Scope = {
    canonicalOrigin,
    origins,
    ownerId: '00000000-0000-0000-0000-000000000000',
  };
  const required = <K extends keyof FederationStore>(
    name: K,
  ): NonNullable<FederationStore[K]> => {
    const method = store[name];
    if (typeof method !== 'function') failure(503);
    return (method as (...args: unknown[]) => unknown).bind(
      store,
    ) as NonNullable<FederationStore[K]>;
  };
  function jsonBody(request: FastifyRequest): Record<string, unknown> {
    if (request.headers['content-type'] !== 'application/json') failure(415);
    return strictJson(request.body, maximumOwnerBodyBytes);
  }
  function queryless(request: FastifyRequest, path: string): void {
    if (request.raw.url !== path) failure();
  }
  function noBody(request: FastifyRequest): void {
    if (request.body !== undefined) failure();
  }
  // Withdrawal-class commands (withdraw, undo like, delete comment, erase) stay
  // admissible after the owner disables federation; the SQL policy mirrors this.
  async function homeActor(
    owner: AuthenticatedPrincipal,
    allowDisabled = false,
  ): Promise<{ actorId: string; actorUri: string }> {
    const consent = responseRecord(
      await storeCall(() => store.currentConsent(owner)),
      [
        'federation_version',
        'actor_id',
        'actor_uri',
        'enabled',
        'card_revision',
        'consent_epoch',
      ],
    );
    if (
      consent.federation_version !== 1 ||
      typeof consent.actor_id !== 'string' ||
      !uuid.test(consent.actor_id) ||
      consent.actor_id === owner.subject
    )
      failure(503);
    if (consent.enabled !== true && !allowDisabled) failure(409);
    if (
      consent.actor_uri !==
      `${canonicalOrigin}/federation/actors/${consent.actor_id}`
    )
      failure(503);
    return { actorId: consent.actor_id, actorUri: consent.actor_uri };
  }

  // ---- Public ActivityPub reads -------------------------------------------

  for (const kind of ['outbox', 'followers', 'following'] as const) {
    scope.get<{ Params: { actorUuid: string } }>(
      `/federation/actors/:actorUuid/${kind}`,
      routeOptions,
      async (request, reply) => {
        noBody(request);
        const actorUuid = request.params.actorUuid;
        if (!uuid.test(actorUuid)) failure(404);
        const path = `/federation/actors/${actorUuid}/${kind}`;
        const { before, query } = window(
          request.raw.url ?? '',
          path,
          publicScope,
        );
        if (query.has('limit')) failure();
        const collection = required('collection');
        const value = await storeCall(() =>
          collection(actorUuid, kind, collectionPageSize, before),
        );
        if (value === null) failure(404);
        const actor = `${canonicalOrigin}/federation/actors/${actorUuid}`;
        const row = responseRecord(value, [
          'federation_version',
          'kind',
          'actor_uri',
          'items',
          'next_before',
        ]);
        if (
          row.federation_version !== 1 ||
          row.kind !== kind ||
          row.actor_uri !== actor ||
          !Array.isArray(row.items) ||
          row.items.length > collectionPageSize ||
          !nullableCursor(row.next_before)
        )
          failure(503);
        const items = row.items.map((item: unknown) => {
          if (kind !== 'outbox') {
            if (!isUri(item, 'actors', origins)) failure(503);
            return item;
          }
          let parsed;
          try {
            parsed = parseFederationPublicationActivity(
              Buffer.from(JSON.stringify(item)),
              {
                verifiedActor: actor,
                expectedInstanceId: instanceId,
                localPeerOrigins: origins,
              },
            );
          } catch {
            return failure(503);
          }
          if (parsed.audience !== 'public') failure(503);
          return parsed.activity;
        });
        const collectionId = `${actor}/${kind}`;
        void reply.type('application/activity+json');
        return {
          '@context': 'https://www.w3.org/ns/activitystreams',
          id:
            before === null
              ? collectionId
              : `${collectionId}?before=${encodeURIComponent(before)}`,
          type: 'OrderedCollectionPage',
          partOf: collectionId,
          orderedItems: items,
          ...(row.next_before === null
            ? {}
            : {
                next: `${collectionId}?before=${encodeURIComponent(row.next_before)}`,
              }),
        };
      },
    );
  }
  scope.get<{ Params: { postUuid: string } }>(
    '/federation/objects/:postUuid',
    routeOptions,
    async (request, reply) => {
      noBody(request);
      const postUuid = request.params.postUuid;
      if (
        !uuid.test(postUuid) ||
        request.raw.url !== `/federation/objects/${postUuid}`
      )
        failure(404);
      const read = required('publicObject');
      const value = await storeCall(() => read(postUuid));
      if (value === null) failure(404);
      const row = responseRecord(value, [
        'federation_version',
        'post_id',
        'object_uri',
        'body_text',
      ]);
      const objectUri = `${canonicalOrigin}/federation/objects/${postUuid}`;
      if (
        row.federation_version !== 1 ||
        row.post_id !== postUuid ||
        row.object_uri !== objectUri ||
        typeof row.body_text !== 'string'
      )
        failure(503);
      let activity: FederationPublicationActivity;
      try {
        const actor = (JSON.parse(row.body_text) as { actor?: unknown }).actor;
        if (!isUri(actor, 'actors', [canonicalOrigin])) failure(503);
        const parsed = parseFederationPublicationActivity(
          Buffer.from(row.body_text),
          {
            verifiedActor: actor,
            expectedInstanceId: instanceId,
            localPeerOrigins: origins,
          },
        );
        if (parsed.audience !== 'public' || parsed.objectId !== objectUri)
          failure(503);
        activity = parsed.activity;
      } catch {
        return failure(503);
      }
      // Withdrawn objects are not served; the retained audit bytes stay private.
      if (activity.type === 'Delete') failure(404);
      void reply.type('application/activity+json');
      return serialize(activity.object);
    },
  );

  // ---- Published images ----------------------------------------------------

  /** Followers-only needs a signature from an admitted peer: the database then
   * decides per request whether it still follows. Separate from the activity, so a
   * withdrawn or revoked image stops being served without touching delivered bytes. */
  scope.get<{ Params: { postUuid: string; slot: string } }>(
    '/federation/media/:postUuid/:slot',
    routeOptions,
    async (request, reply) => {
      noBody(request);
      const { postUuid, slot } = request.params;
      if (
        !uuid.test(postUuid) ||
        !/^[0-9]$/.test(slot) ||
        request.raw.url !== `/federation/media/${postUuid}/${slot}`
      )
        failure(404);
      const read = required('mediaSource');
      const hints = request.raw.rawHeaders.filter(
        (_, index, all) =>
          index % 2 === 1 &&
          all[index - 1]?.toLowerCase() === 'saker-federation-actor',
      );
      let reader: string | null = null;
      if (hints.length > 1) failure(401);
      const hint = hints[0];
      if (hint !== undefined) {
        if (
          !isUri(hint, 'actors', origins) ||
          hint.startsWith(`${canonicalOrigin}/`)
        )
          failure(401);
        const peerRead = context.store.peer.bind(context.store);
        const peer = await storeCall(() => peerRead(hint));
        if (peer?.actorId !== hint) failure(401);
        const pairs: (readonly [string, string])[] = [];
        for (let index = 0; index < request.raw.rawHeaders.length; index += 2) {
          const name = request.raw.rawHeaders[index],
            value = request.raw.rawHeaders[index + 1];
          if (name !== undefined && value !== undefined)
            pairs.push([name, value]);
        }
        try {
          verifyFederationRequest(
            {
              method: 'GET',
              targetUri: canonicalOrigin + request.raw.url,
              authority: new URL(canonicalOrigin).host,
              headers: pairs,
              rawBody: new Uint8Array(0),
            },
            {
              expectedActorId: hint,
              actorId: peer.actorId,
              keyId: peer.keyId,
              keyOwner: peer.keyOwner,
              publicKey: peer.publicKey,
            },
            context.nowSeconds?.() ?? Math.floor(Date.now() / 1000),
            origins.length === 0 ? undefined : { origins },
          );
        } catch {
          return failure(401);
        }
        reader = hint;
      }
      const row = mediaRow(
        await storeCall(() => read(postUuid, Number(slot), reader)),
      );
      if (row.state === 'gone') failure(410);
      if (row.state === 'signature_required') failure(401);
      if (row.state === 'refused') failure(403);
      if (row.state !== 'available' || typeof row.image_base64 !== 'string')
        failure(503);
      const bytes = Buffer.from(row.image_base64, 'base64');
      if (bytes.toString('base64') !== row.image_base64) failure(503);
      let image: ValidatedPublicationImage;
      try {
        image = ValidatedPublicationImage.parse(bytes);
      } catch {
        return failure(503);
      }
      if (image.manifest.sha256 !== row.sha256) failure(503);
      // A recipient caches under its own expiry; this copy must not outlive a change.
      void reply.type('image/png');
      return reply.send(image.bytes);
    },
  );

  /** The owner's cached copy of a remote image. JSON because the app's captured home
   * client speaks JSON, and the digest travels with the bytes it verifies against. */
  scope.get('/api/v1/federation/media', routeOptions, async (request) => {
    const owner = await context.principal(request);
    noBody(request);
    const query = new URL(request.raw.url ?? '', canonicalOrigin).searchParams;
    const objectUri = query.get('object'),
      slot = query.get('slot');
    if (
      [...query.keys()].length !== 2 ||
      objectUri === null ||
      slot === null ||
      !/^[0-9]$/.test(slot) ||
      !isRemoteUri(objectUri, 'objects', ownerScope(owner))
    )
      failure();
    const read = required('remoteMedia');
    const row = mediaRow(
      await storeCall(() => read(owner, objectUri, Number(slot))),
    );
    if (row.state === 'pending')
      return { federation_version: 1, state: 'pending' };
    if (
      row.state !== 'available' ||
      typeof row.sha256 !== 'string' ||
      !digest.test(row.sha256) ||
      typeof row.image_base64 !== 'string'
    )
      failure(503);
    return {
      federation_version: 1,
      state: 'available',
      sha256: row.sha256,
      image_base64: row.image_base64,
    };
  });

  // ---- Owner publication consent ------------------------------------------

  /** Exact outbound bytes for a consent or preview request. Deterministic:
   * `published` is the committed publication instant, ids and update/delete
   * instants derive from the request UUIDv7. Never reads client projection. */
  async function publicationBytes(
    owner: AuthenticatedPrincipal,
    postId: string,
    body: ConsentBody,
  ): Promise<{ bodyText: string; sha256: string; revision: number }> {
    const { actorUri } = await homeActor(owner, body.withdraw);
    const id = body.requestId;
    let activity: FederationPublicationActivity;
    let revision: number;
    if (body.withdraw) {
      const read = required('publicationStatus');
      const value = await storeCall(() => read(owner, postId));
      if (value === null) failure(404);
      const status = publicationStatus(value, ownerScope(owner), postId);
      // Server-derived Delete revision: one above the published revision, or
      // the stored withdrawal revision when this request already committed.
      revision =
        body.revision ??
        (status.state === 'withdrawn'
          ? (status.revision as number)
          : (status.revision as number) + 1);
      if (revision < 2) failure(409);
      activity = buildFederationPublicationWithdrawal({
        actor: actorUri,
        canonicalOrigin,
        instanceId,
        postId,
        requestId: id,
        kind: status.kind as FederationPublicationKind,
        audience: status.audience as FederationPublicationAudience,
        revision,
      });
    } else {
      const read = required('publicationSource');
      const value = await storeCall(() => read(owner, postId));
      if (value === null) failure(404);
      const source = responseRecord(value, [
        'federation_version',
        'post_id',
        'review_json',
        'review_sha256',
        'published_at',
      ]);
      if (
        source.federation_version !== 1 ||
        source.post_id !== postId ||
        typeof source.review_json !== 'string' ||
        typeof source.review_sha256 !== 'string' ||
        !isOffsetTimestamp(source.published_at)
      )
        failure(503);
      let review: WorkoutPublicationReview;
      try {
        const parsed = parseWorkoutPublicationReview(
          Buffer.from(source.review_json, 'utf8'),
        );
        if (parsed.sha256 !== source.review_sha256) failure(503);
        review = parsed.review;
      } catch {
        return failure(503);
      }
      // A followers-only review never widens to Public; private never leaves.
      if (
        (review.audience !== 'public' && review.audience !== 'followers') ||
        (body.audience === 'public' && review.audience !== 'public')
      )
        failure(409);
      revision = body.revision ?? 1;
      activity = buildFederationPublicationActivity({
        actor: actorUri,
        canonicalOrigin,
        instanceId,
        postId,
        requestId: id,
        review,
        audience: body.audience ?? 'followers',
        revision,
        published: canonicalFederationInstant(Date.parse(source.published_at)),
      });
    }
    const bodyText = serialize(activity);
    try {
      parseFederationPublicationActivity(Buffer.from(bodyText), {
        verifiedActor: actorUri,
        expectedInstanceId: instanceId,
        localPeerOrigins: origins,
      });
    } catch {
      return failure();
    }
    return { bodyText, sha256: sha256(bodyText), revision };
  }
  scope.post<{ Body: Buffer; Params: { postUuid: string } }>(
    '/api/v1/federation/publications/:postUuid/consent',
    routeOptions,
    async (request, reply) => {
      const owner = await context.principal(request);
      const postId = request.params.postUuid;
      if (!uuid.test(postId)) failure();
      queryless(request, `/api/v1/federation/publications/${postId}/consent`);
      const body = consentBody(jsonBody(request));
      const built = await publicationBytes(owner, postId, body);
      // The confirmed bytes must be exactly the previewed bytes: a publication
      // edited after the preview loaded needs a fresh review before it leaves.
      if (!body.withdraw && built.sha256 !== body.expectedSha256)
        throw new ApiError(
          409,
          'publication_changed',
          'permanent_request',
          'The publication changed after it was previewed. Preview it again.',
        );
      const input = {
        requestId: body.requestId,
        postId,
        rawBody: Buffer.from(built.bodyText),
      };
      const call = required(body.withdraw ? 'withdraw' : 'publish');
      const outcome = publicationOutcome(
        await storeCall(() => call(owner, input)),
        ownerScope(owner),
        {
          requestId: body.requestId,
          postId,
          revision: built.revision,
          sha256: built.sha256,
          state: body.withdraw ? 'withdrawn' : 'published',
        },
      );
      void reply.status(202);
      return {
        ...outcome,
        preview: { body_text: built.bodyText, sha256: built.sha256 },
      };
    },
  );
  /** Read-only: the byte-identical Create/Update the consent route would send
   * for the same inputs. Calls no mutating RPC and publishes nothing. */
  scope.post<{ Body: Buffer; Params: { postUuid: string } }>(
    '/api/v1/federation/publications/:postUuid/preview',
    routeOptions,
    async (request) => {
      const owner = await context.principal(request);
      const postId = request.params.postUuid;
      if (!uuid.test(postId)) failure();
      queryless(request, `/api/v1/federation/publications/${postId}/preview`);
      const value = jsonBody(request);
      if (Object.hasOwn(value, 'withdraw')) failure();
      const body = consentBody(value, undefined, 'preview');
      const built = await publicationBytes(owner, postId, body);
      return {
        federation_version: 1,
        request_id: body.requestId,
        post_id: postId,
        audience: body.audience,
        revision: built.revision,
        preview: { body_text: built.bodyText, sha256: built.sha256 },
      };
    },
  );
  scope.get<{ Params: { postUuid: string } }>(
    '/api/v1/federation/publications/:postUuid',
    routeOptions,
    async (request) => {
      const owner = await context.principal(request);
      noBody(request);
      const postId = request.params.postUuid;
      if (!uuid.test(postId)) failure();
      queryless(request, `/api/v1/federation/publications/${postId}`);
      const read = required('publicationStatus');
      const value = await storeCall(() => read(owner, postId));
      if (value === null) failure(404);
      return publicationStatus(value, ownerScope(owner), postId);
    },
  );

  // ---- Owner remote reads --------------------------------------------------

  scope.get('/api/v1/federation/feed', routeOptions, async (request) => {
    const owner = await context.principal(request);
    noBody(request);
    const ownerView = ownerScope(owner);
    const { limit, before } = window(
      request.raw.url ?? '',
      '/api/v1/federation/feed',
      ownerView,
    );
    const read = required('feed');
    return page(
      await storeCall(() => read(owner, limit, before)),
      ownerView,
      limit,
      (item) => remoteItem(item, ownerView, instanceId),
    );
  });
  scope.get('/api/v1/federation/objects', routeOptions, async (request) => {
    const owner = await context.principal(request);
    noBody(request);
    const ownerView = ownerScope(owner);
    const rawUrl = request.raw.url ?? '';
    if (rawUrl.split('?')[0] !== '/api/v1/federation/objects') failure();
    const query = new URL(rawUrl, canonicalOrigin).searchParams;
    const keys = [...query.keys()];
    const objectUri = query.get('uri');
    if (
      keys.length !== 1 ||
      keys[0] !== 'uri' ||
      !isRemoteUri(objectUri, 'objects', ownerView)
    )
      failure();
    const read = required('object');
    const value = await storeCall(() => read(owner, objectUri));
    if (value === null) failure(404);
    return objectRead(value, ownerView, instanceId, objectUri);
  });
  scope.get(
    '/api/v1/federation/notifications',
    routeOptions,
    async (request) => {
      const owner = await context.principal(request);
      noBody(request);
      const ownerView = ownerScope(owner);
      const { limit, before } = window(
        request.raw.url ?? '',
        '/api/v1/federation/notifications',
        ownerView,
      );
      const read = required('notifications');
      return page(
        await storeCall(() => read(owner, limit, before)),
        ownerView,
        limit,
        (item) => notificationRow(item, ownerView),
      );
    },
  );
  scope.post<{ Body: Buffer }>(
    '/api/v1/federation/notifications/read',
    routeOptions,
    async (request) => {
      const owner = await context.principal(request);
      queryless(request, '/api/v1/federation/notifications/read');
      const body = markBody(jsonBody(request));
      const mark = required('markNotifications');
      return markOutcome(
        await storeCall(() => mark(owner, body.requestId, body.before)),
        body.requestId,
      );
    },
  );

  // ---- Owner interactions -------------------------------------------------

  scope.post<{ Body: Buffer }>(
    '/api/v1/federation/interactions',
    routeOptions,
    async (request, reply) => {
      const owner = await context.principal(request);
      queryless(request, '/api/v1/federation/interactions');
      const ownerView = ownerScope(owner);
      const body = interactionBody(jsonBody(request), ownerView);
      const { actorUri } = await homeActor(
        owner,
        body.kind === 'undo_like' || body.kind === 'delete_comment',
      );
      const read = required('object');
      const value = await storeCall(() => read(owner, body.objectUri));
      if (value === null) failure(404);
      const target = objectRead(value, ownerView, instanceId, body.objectUri);
      const author = target.remote_actor as string;
      const base = {
        actor: actorUri,
        canonicalOrigin,
        requestId: body.requestId,
        recipientActor: author,
        objectUri: body.objectUri,
      };
      let activity: FederationInteractionActivity;
      switch (body.kind) {
        case 'like':
          activity = buildFederationLike(base);
          break;
        case 'undo_like': {
          // Deterministic: the newest own Like on this object whose UUIDv7
          // request precedes this Undo; retries rebuild identical bytes.
          const likes = (target.mine as Record<string, unknown>[])
            .filter(
              (item) =>
                item.kind === 'like' &&
                (item.request_id as string) < body.requestId,
            )
            .map((item) => item.request_id as string)
            .sort();
          const likeRequestId = likes.at(-1);
          if (likeRequestId === undefined) return failure(409);
          activity = buildFederationUndoLike({ ...base, likeRequestId });
          break;
        }
        case 'comment':
          activity = buildFederationComment({
            ...base,
            content: body.content ?? '',
          });
          break;
        case 'delete_comment':
          activity = buildFederationCommentDelete({
            ...base,
            commentUri: body.commentUri ?? '',
          });
          break;
        case 'flag':
          activity = buildFederationFlag({
            ...base,
            reportedUri: body.commentUri ?? body.objectUri,
            content: body.content ?? '',
            reason: body.reason ?? 'other',
          });
          break;
      }
      const bodyText = serialize(activity);
      try {
        parseFederationInteractionActivity(Buffer.from(bodyText), {
          verifiedActor: actorUri,
          recipientActor: author,
          localPeerOrigins: origins,
        });
      } catch {
        return failure();
      }
      const digestText = sha256(bodyText);
      const interact = required('interact');
      const outcome = interactionOutcome(
        await storeCall(() =>
          interact(owner, body.requestId, Buffer.from(bodyText)),
        ),
        ownerView,
        {
          requestId: body.requestId,
          kind: body.kind,
          objectUri: body.objectUri,
          sha256: digestText,
          ...(body.kind === 'comment'
            ? {
                commentUri: `${canonicalOrigin}/federation/comments/${body.requestId}`,
              }
            : body.kind === 'delete_comment' && body.commentUri !== undefined
              ? { commentUri: body.commentUri }
              : {}),
        },
      );
      void reply.status(202);
      return {
        ...outcome,
        preview: { body_text: bodyText, sha256: digestText },
      };
    },
  );

  // ---- Owner blocks, keys and erasure --------------------------------------

  scope.get('/api/v1/federation/blocks', routeOptions, async (request) => {
    const owner = await context.principal(request);
    noBody(request);
    queryless(request, '/api/v1/federation/blocks');
    const read = required('blocks');
    const row = responseRecord(await storeCall(() => read(owner)), [
      'federation_version',
      'blocked',
    ]);
    if (
      row.federation_version !== 1 ||
      !Array.isArray(row.blocked) ||
      row.blocked.length > 10_000 ||
      row.blocked.some(
        (actor: unknown) => !isRemoteUri(actor, 'actors', ownerScope(owner)),
      )
    )
      failure(503);
    return row;
  });
  scope.post<{ Body: Buffer }>(
    '/api/v1/federation/blocks',
    routeOptions,
    async (request) => {
      const owner = await context.principal(request);
      queryless(request, '/api/v1/federation/blocks');
      const body = blockBody(jsonBody(request), ownerScope(owner));
      const block = required('block');
      return blockOutcome(await storeCall(() => block(owner, body)), body);
    },
  );
  scope.post<{ Body: Buffer }>(
    '/api/v1/federation/keys/rotate',
    routeOptions,
    async (request) => {
      const owner = await context.principal(request);
      queryless(request, '/api/v1/federation/keys/rotate');
      // Public mode derives every key from the operator's seed, so an owner-chosen
      // key could never sign. Rotating there is an operator procedure, not this route.
      if (origins.length === 0) failure(404);
      const body = rotateBody(jsonBody(request));
      const { actorId, actorUri } = await homeActor(owner, true);
      // Default rotation keeps `<actor>#main-key`; the epoch distinguishes keys.
      if (
        body.keyId !== `${actorUri}#main-key` &&
        !(
          body.keyId.startsWith(`${actorUri}#key-`) &&
          /^[1-9][0-9]{0,5}$/.test(body.keyId.slice(`${actorUri}#key-`.length))
        )
      )
        failure();
      const rotate = required('rotateKey');
      return rotationOutcome(
        await storeCall(() => rotate(owner, body)),
        ownerScope(owner),
        body,
        actorId,
      );
    },
  );
  scope.post<{ Body: Buffer }>(
    '/api/v1/federation/erase',
    routeOptions,
    async (request, reply) => {
      const owner = await context.principal(request);
      queryless(request, '/api/v1/federation/erase');
      const value = record(jsonBody(request), ['request_id']);
      const id = requestId(value.request_id);
      const erase = required('erase');
      const outcome = eraseOutcome(
        await storeCall(() => erase(owner, id)),
        ownerScope(owner),
        id,
      );
      void reply.status(202);
      return outcome;
    },
  );
  /** Tombstone delivery state of an erasure. Account deletion must wait for
   * `complete`: deleting the account removes the signing authority and the
   * queued tombstones with it, which would leave remote copies live. */
  scope.get<{ Params: { requestUuid: string } }>(
    '/api/v1/federation/erase/:requestUuid',
    routeOptions,
    async (request) => {
      const owner = await context.principal(request);
      noBody(request);
      const id = request.params.requestUuid;
      if (!operation.test(id)) failure();
      queryless(request, `/api/v1/federation/erase/${id}`);
      const read = required('eraseStatus');
      return eraseStatusOutcome(
        await storeCall(() => read(owner, id)),
        ownerScope(owner),
        id,
      );
    },
  );

  // ---- Operator moderation (grant checked in SQL) --------------------------

  scope.post<{ Body: Buffer }>(
    '/api/v1/operator/federation/defederate',
    routeOptions,
    async (request) => {
      const operator = await context.principal(request);
      queryless(request, '/api/v1/operator/federation/defederate');
      const row = record(jsonBody(request), [
        'request_id',
        'origin',
        'enabled',
      ]);
      const id = requestId(row.request_id);
      if (typeof row.enabled !== 'boolean' || typeof row.origin !== 'string')
        failure();
      const origin = row.origin;
      let https: boolean;
      try {
        const url = new URL(origin);
        https =
          url.protocol === 'https:' &&
          url.origin === origin &&
          !url.hostname.endsWith('.');
      } catch {
        https = false;
      }
      if (origin === canonicalOrigin || (!https && !origins.includes(origin)))
        failure();
      const input = { requestId: id, origin, enabled: row.enabled };
      const defederate = required('defederate');
      const outcome = responseRecord(
        await storeCall(() => defederate(operator, input)),
        ['federation_version', 'request_id', 'origin', 'defederated'],
      );
      if (
        outcome.federation_version !== 1 ||
        outcome.request_id !== id ||
        outcome.origin !== origin ||
        outcome.defederated !== input.enabled
      )
        failure(503);
      return outcome;
    },
  );
  scope.post<{ Body: Buffer }>(
    '/api/v1/operator/federation/issuers',
    routeOptions,
    async (request) => {
      const operator = await context.principal(request);
      queryless(request, '/api/v1/operator/federation/issuers');
      const row = record(jsonBody(request), [
        'request_id',
        'issuer_uri',
        'key_id',
        'public_key_pem',
        'enabled',
      ]);
      const id = requestId(row.request_id);
      const key = canonicalKey(row.public_key_pem);
      if (
        !isPassportIssuerUri(row.issuer_uri) ||
        typeof row.key_id !== 'string' ||
        !row.key_id.startsWith(`${row.issuer_uri}#key-`) ||
        !/^[1-9][0-9]{0,5}$/.test(
          row.key_id.slice(`${row.issuer_uri}#key-`.length),
        ) ||
        typeof row.enabled !== 'boolean'
      )
        failure();
      const input = {
        requestId: id,
        issuerUri: row.issuer_uri,
        keyId: row.key_id,
        publicKeyPem: key.pem,
        enabled: row.enabled,
      };
      const trust = required('trustIssuer');
      const outcome = responseRecord(
        await storeCall(() => trust(operator, input)),
        [
          'federation_version',
          'request_id',
          'issuer_uri',
          'key_id',
          'key_sha256',
          'enabled',
        ],
      );
      if (
        outcome.federation_version !== 1 ||
        outcome.request_id !== id ||
        outcome.issuer_uri !== input.issuerUri ||
        outcome.key_id !== input.keyId ||
        outcome.key_sha256 !== key.sha256 ||
        outcome.enabled !== input.enabled
      )
        failure(503);
      return outcome;
    },
  );
  scope.get(
    '/api/v1/operator/federation/reports',
    routeOptions,
    async (request) => {
      const operator = await context.principal(request);
      noBody(request);
      const operatorView = ownerScope(operator);
      const { limit, before } = window(
        request.raw.url ?? '',
        '/api/v1/operator/federation/reports',
        operatorView,
      );
      const read = required('remoteReports');
      const row = responseRecord(
        await storeCall(() => read(operator, limit, before)),
        ['federation_version', 'items', 'next_before'],
      );
      if (
        row.federation_version !== 1 ||
        !Array.isArray(row.items) ||
        row.items.length > limit ||
        !nullableCursor(row.next_before) ||
        (row.next_before !== null && row.items.length !== limit)
      )
        failure(503);
      return {
        ...row,
        items: row.items.map((item: unknown) => reportRow(item, operatorView)),
      };
    },
  );
}
