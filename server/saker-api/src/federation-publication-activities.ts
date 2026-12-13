import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  isPublicationCalendarDate,
  parseWorkoutPublicationReview,
  rejectDuplicateKeys,
  type WorkoutPublicationReview,
  type PublicationMediaManifest,
} from './publication-review.js';

export const maximumFederationPublicationBytes = 256 * 1024;
export const federationPublicAudience =
  'https://www.w3.org/ns/activitystreams#Public';
export const federationActivityStreams =
  'https://www.w3.org/ns/activitystreams';
export const federationPublicationVocabulary =
  'https://saker.fit/ns/publication/v1#';
export const federationPublicationKinds = [
  'workout_summary',
  'activity_summary',
  'routine_template',
  'comparison_summary',
  'passport_result',
] as const;
export type FederationPublicationKind =
  (typeof federationPublicationKinds)[number];
export type FederationPublicationAudience = 'public' | 'followers';
const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
export type FederationContentContext = readonly [
  typeof federationActivityStreams,
  Readonly<{ saker: typeof federationPublicationVocabulary }>,
];
export function federationContentContext(): FederationContentContext {
  return [
    federationActivityStreams,
    { saker: federationPublicationVocabulary },
  ];
}
/** Exactly `[Public]` or `[<actor>/followers]`; never an expanded identity list. */
export type FederationPublicationAddress = readonly [string];
export interface FederationPublicationMetadata {
  readonly schema_version: 1;
  readonly kind: FederationPublicationKind;
  readonly revision: number;
  readonly instance_id: string;
}
export interface FederationPublicationNoteMetadata extends FederationPublicationMetadata {
  readonly projection: Readonly<Record<string, unknown>>;
  readonly local_date: string;
  readonly metrics_version: 1;
}
export interface FederationPublicationNote {
  readonly id: string;
  readonly type: 'Note';
  readonly attributedTo: string;
  readonly to: FederationPublicationAddress;
  readonly published: string;
  readonly updated?: string;
  /** Independently authored, reviewed plain text. Never interpret as HTML. */
  readonly content: string;
  readonly 'saker:publication': FederationPublicationNoteMetadata;
  /** The reviewed manifest in order; absent, never empty, when there is none. */
  readonly attachment?: readonly FederationPublicationImage[];
}
export interface FederationPublicationImage {
  readonly type: 'Image';
  readonly mediaType: 'image/png';
  readonly url: string;
  readonly 'saker:sha256': string;
  readonly width: number;
  readonly height: number;
  readonly 'saker:byteLength': number;
}
export interface FederationPublicationTombstone {
  readonly id: string;
  readonly type: 'Tombstone';
  readonly formerType: 'Note';
  readonly attributedTo: string;
  readonly to: FederationPublicationAddress;
  readonly deleted: string;
  readonly 'saker:publication': FederationPublicationMetadata;
}
interface PublicationEnvelope {
  readonly '@context': FederationContentContext;
  readonly id: string;
  readonly actor: string;
  readonly to: FederationPublicationAddress;
  readonly cc?: readonly [string];
}
export type FederationPublicationActivity =
  | (PublicationEnvelope & {
      readonly type: 'Create' | 'Update';
      readonly object: FederationPublicationNote;
    })
  | (PublicationEnvelope & {
      readonly type: 'Delete';
      readonly object: FederationPublicationTombstone;
    });
export interface FederationPublicationValidationContext {
  /** Established signer from authenticated key resolution. */
  readonly verifiedActor: string;
  /** Established instance of the signer, when the caller has pinned one. */
  readonly expectedInstanceId?: string;
  /** Not serialized: identical public bytes serve separate recipient effects.
   * Absent only while the home server validates its own outbound bytes. */
  readonly recipientActor?: string;
  /** Empty normally; exactly two reserved HTTP loopback origins for owned QA. */
  readonly localPeerOrigins?: readonly string[];
}
export interface ValidatedFederationPublicationCommand {
  readonly activity: FederationPublicationActivity;
  /** Exact accepted UTF-8 bytes as immutable text; never rewritten. */
  readonly bodyText: string;
  readonly sha256: string;
  readonly recipientActor: string | null;
  readonly objectId: string;
  readonly objectRevision: number;
  readonly instanceId: string;
  readonly kind: FederationPublicationKind;
  readonly audience: FederationPublicationAudience;
}
const issued = new WeakMap<
  ValidatedFederationPublicationCommand,
  WorkoutPublicationReview | null
>();
export class FederationPublicationError extends Error {
  constructor(
    readonly code:
      'invalid_publication_activity' | 'publication_authorization_mismatch',
  ) {
    super(code);
    this.name = 'FederationPublicationError';
  }
}
function invalid(): never {
  throw new FederationPublicationError('invalid_publication_activity');
}
function unauthorized(): never {
  throw new FederationPublicationError('publication_authorization_mismatch');
}
function record(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
) {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    invalid();
  const row = value as Record<string, unknown>;
  if (
    required.some((key) => !Object.hasOwn(row, key)) ||
    Object.keys(row).some(
      (key) => !required.includes(key) && !optional.includes(key),
    )
  )
    invalid();
  return row;
}
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function literalTrue(value: unknown): value is true {
  return value === true;
}
/** Shared closed reserved-loopback policy for content activities. */
export function federationContentOrigins(
  values: readonly string[],
): readonly string[] {
  if (
    (values.length !== 0 && values.length !== 2) ||
    new Set(values).size !== values.length
  )
    invalid();
  for (const value of values) {
    if (!/^http:\/\/127\.0\.0\.1:[0-9]{5}$/.test(value)) invalid();
    const port = Number(value.slice(value.lastIndexOf(':') + 1));
    if (port < 57000 || port > 59999) invalid();
  }
  return Object.freeze([...values]);
}
/** `<origin>/federation/<kind>/<uuid>` with HTTPS, or a reserved loopback peer. */
export function qualifiedFederationUri(
  value: unknown,
  kind: 'actors' | 'objects' | 'activities' | 'comments',
  peers: readonly string[],
): string {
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
    return invalid();
  }
  if (
    url.href !== value ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.hostname.endsWith('.') ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && peers.includes(url.origin))) ||
    !url.pathname.startsWith(`/federation/${kind}/`) ||
    !uuid.test(url.pathname.slice(`/federation/${kind}/`.length))
  )
    invalid();
  return value;
}
/** Strict canonical UTC instant: whole seconds or exactly milliseconds, `Z`. */
export function federationUtc(value: unknown): number {
  if (
    typeof value !== 'string' ||
    !/^(?!0000)[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{3})?Z$/.test(
      value,
    )
  )
    invalid();
  const parsed = new Date(value);
  if (
    !Number.isFinite(parsed.getTime()) ||
    (value.includes('.')
      ? parsed.toISOString()
      : parsed.toISOString().replace('.000Z', 'Z')) !== value
  )
    invalid();
  return parsed.getTime();
}
/** Canonical whole-second UTC text used by every server-built activity. */
export function canonicalFederationInstant(milliseconds: number): string {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) invalid();
  return new Date(Math.floor(milliseconds / 1000) * 1000)
    .toISOString()
    .replace('.000Z', 'Z');
}
/** UUIDv7 embeds a 48-bit Unix millisecond timestamp. Deterministic retries of
 * the same request therefore rebuild identical bytes without reading a clock. */
export function uuidV7Milliseconds(value: string): number {
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      value,
    )
  )
    invalid();
  return Number.parseInt(value.slice(0, 8) + value.slice(9, 13), 16);
}
function freeze(value: unknown): void {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
}
function address(
  value: unknown,
  signer: string,
): FederationPublicationAudience {
  if (!Array.isArray(value) || value.length !== 1) invalid();
  if (value[0] === federationPublicAudience) return 'public';
  if (value[0] === `${signer}/followers`) return 'followers';
  return invalid();
}
export function federationPublicationAddress(
  actor: string,
  audience: FederationPublicationAudience,
): FederationPublicationAddress {
  return [
    audience === 'public' ? federationPublicAudience : `${actor}/followers`,
  ];
}
function kind(value: unknown): FederationPublicationKind {
  if (!federationPublicationKinds.includes(value as FederationPublicationKind))
    invalid();
  return value as FederationPublicationKind;
}
/** Wire `local_date`: the projection's own local date when present; otherwise
 * the comparison window end, passport event date, or the UTC publish date. */
export function federationPublicationLocalDate(
  projection: Readonly<Record<string, unknown>>,
  published: string,
): string {
  if (typeof projection.local_date === 'string') return projection.local_date;
  if (projection.kind === 'comparison_summary') {
    const window = projection.window as Record<string, unknown> | undefined;
    if (typeof window?.end === 'string') return window.end;
  }
  if (projection.kind === 'passport_result') {
    const event = projection.event as Record<string, unknown> | undefined;
    if (typeof event?.date === 'string') return event.date;
  }
  return published.slice(0, 10);
}

/** Bounded profile for the five reviewed publication kinds; images travel as
 * digest-bound attachments and are fetched separately. No
 * context dereferencing, HTML rendering, remote fetch, consent inference,
 * official verification or private row hydration. Incoming bytes assert the
 * established peer's publication; they cannot prove its user's confirmation.
 *
 * Revision rules: Create is always revision 1 and has no `updated`; Update is
 * revision >= 2 and carries `updated >= published`; Delete is revision >= 2.
 * Persistent callers MUST atomically dedupe (actor, activity ID, exact digest),
 * reject revisions <= the stored revision, conflict on same-revision different
 * bytes and keep tombstones terminal. IDs come from public publication state. */
/** The review manifest an activity's attachments claim. Each URL must be this
 * object's own image at its own slot, so a sender can't aim a recipient's fetch
 * anywhere else. A Passport result carries no images: its evidence stays private. */
function attachedManifest(
  value: unknown,
  objectId: string,
  kind: unknown,
): PublicationMediaManifest[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > 10 ||
    kind === 'passport_result'
  )
    invalid();
  const url = new URL(objectId);
  const post = url.pathname.slice('/federation/objects/'.length);
  return value.map((raw: unknown, slot) => {
    const image = record(raw, [
      'type',
      'mediaType',
      'url',
      'saker:sha256',
      'width',
      'height',
      'saker:byteLength',
    ]);
    if (
      image.type !== 'Image' ||
      image.mediaType !== 'image/png' ||
      image.url !== `${url.origin}/federation/media/${post}/${String(slot)}`
    )
      invalid();
    return {
      mime_type: 'image/png' as const,
      width: image.width as number,
      height: image.height as number,
      byte_length: image['saker:byteLength'] as number,
      sha256: image['saker:sha256'] as string,
    };
  });
}

export function parseFederationPublicationActivity(
  bytes: Uint8Array,
  context: FederationPublicationValidationContext,
): ValidatedFederationPublicationCommand {
  if (
    bytes.byteLength === 0 ||
    bytes.byteLength > maximumFederationPublicationBytes ||
    (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191)
  )
    invalid();
  const copy = Buffer.from(bytes),
    peers = federationContentOrigins(context.localPeerOrigins ?? []);
  const signer = qualifiedFederationUri(context.verifiedActor, 'actors', peers);
  const recipient =
    context.recipientActor === undefined
      ? null
      : qualifiedFederationUri(context.recipientActor, 'actors', peers);
  if (
    signer === recipient ||
    (context.expectedInstanceId !== undefined &&
      !uuid.test(context.expectedInstanceId))
  )
    invalid();
  let bodyText: string, raw: unknown;
  try {
    bodyText = new TextDecoder('utf8', { fatal: true }).decode(copy);
    rejectDuplicateKeys(bodyText);
    raw = JSON.parse(bodyText) as unknown;
  } catch {
    return invalid();
  }
  const envelope = record(
    raw,
    ['@context', 'id', 'type', 'actor', 'to', 'object'],
    ['cc'],
  );
  const vocabulary = envelope['@context'];
  if (
    !Array.isArray(vocabulary) ||
    vocabulary.length !== 2 ||
    vocabulary[0] !== federationActivityStreams ||
    record(vocabulary[1], ['saker']).saker !==
      federationPublicationVocabulary ||
    envelope.actor !== signer ||
    (envelope.type !== 'Create' &&
      envelope.type !== 'Update' &&
      envelope.type !== 'Delete')
  )
    invalid();
  const type = envelope.type;
  const id = qualifiedFederationUri(envelope.id, 'activities', peers);
  const note = type !== 'Delete';
  const object = record(
    envelope.object,
    note
      ? [
          'id',
          'type',
          'attributedTo',
          'to',
          'published',
          'content',
          'saker:publication',
          ...(type === 'Update' ? ['updated'] : []),
        ]
      : [
          'id',
          'type',
          'formerType',
          'attributedTo',
          'to',
          'deleted',
          'saker:publication',
        ],
    note ? ['attachment'] : [],
  );
  const objectId = qualifiedFederationUri(object.id, 'objects', peers),
    origin = new URL(signer).origin;
  if (
    new URL(id).origin !== origin ||
    new URL(objectId).origin !== origin ||
    object.attributedTo !== signer
  )
    invalid();
  const audience = address(envelope.to, signer);
  if (!isDeepStrictEqual(object.to, envelope.to)) invalid();
  if (
    'cc' in envelope &&
    (audience !== 'public' ||
      !Array.isArray(envelope.cc) ||
      envelope.cc.length !== 1 ||
      envelope.cc[0] !== `${signer}/followers`)
  )
    invalid();
  const metadata = record(object['saker:publication'], [
    'schema_version',
    'kind',
    'revision',
    'instance_id',
    ...(note ? ['projection', 'local_date', 'metrics_version'] : []),
  ]);
  const publicationKind = kind(metadata.kind);
  if (
    metadata.schema_version !== 1 ||
    !positive(metadata.revision) ||
    typeof metadata.instance_id !== 'string' ||
    !uuid.test(metadata.instance_id) ||
    (context.expectedInstanceId !== undefined &&
      metadata.instance_id !== context.expectedInstanceId) ||
    (type === 'Create' && metadata.revision !== 1) ||
    (type !== 'Create' && metadata.revision < 2)
  )
    invalid();
  let review: WorkoutPublicationReview | null = null;
  if (note) {
    if (object.type !== 'Note' || metadata.metrics_version !== 1) invalid();
    const published = federationUtc(object.published);
    if (type === 'Update' && federationUtc(object.updated) < published)
      invalid();
    const projection = metadata.projection;
    if (
      projection === null ||
      typeof projection !== 'object' ||
      Array.isArray(projection) ||
      (projection as Record<string, unknown>).kind !== publicationKind ||
      !isPublicationCalendarDate(metadata.local_date) ||
      ('local_date' in projection &&
        (projection as Record<string, unknown>).local_date !==
          metadata.local_date)
    )
      invalid();
    try {
      review = parseWorkoutPublicationReview(
        Buffer.from(
          JSON.stringify({
            publication_version: 1,
            caption: object.content,
            audience,
            projection,
            media: attachedManifest(
              object.attachment,
              objectId,
              publicationKind,
            ),
          }),
        ),
      ).review;
    } catch {
      return invalid();
    }
  } else {
    if (object.type !== 'Tombstone' || object.formerType !== 'Note') invalid();
    federationUtc(object.deleted);
  }
  freeze(raw);
  const command = Object.freeze({
    activity: raw as FederationPublicationActivity,
    bodyText,
    sha256: createHash('sha256').update(copy).digest('hex'),
    recipientActor: recipient,
    objectId,
    objectRevision: metadata.revision,
    instanceId: metadata.instance_id,
    kind: publicationKind,
    audience,
  });
  issued.set(command, review);
  return command;
}

export interface FederationPublicationBuildInput {
  /** Home actor URI from current trusted consent state. */
  readonly actor: string;
  readonly canonicalOrigin: string;
  readonly instanceId: string;
  readonly postId: string;
  /** Owner request UUIDv7; becomes the activity id and the update instant. */
  readonly requestId: string;
  /** The exact committed review, never a client-supplied projection. */
  readonly review: WorkoutPublicationReview;
  readonly audience: FederationPublicationAudience;
  readonly revision: number;
  /** Canonical UTC instant of the committed publication. */
  readonly published: string;
}
/** Builds the §1.1 Create (revision 1) or Update (revision > 1) object graph in
 * fixed key order. Serialize with `JSON.stringify(activity, null, 2)`. */
export function buildFederationPublicationActivity(
  input: FederationPublicationBuildInput,
): FederationPublicationActivity {
  if (!positive(input.revision)) invalid();
  const published = canonicalFederationInstant(federationUtc(input.published));
  const to = federationPublicationAddress(input.actor, input.audience);
  const projection = input.review.projection;
  const update = input.revision > 1;
  const object: FederationPublicationNote = {
    id: `${input.canonicalOrigin}/federation/objects/${input.postId}`,
    type: 'Note',
    attributedTo: input.actor,
    to,
    published,
    ...(update
      ? {
          updated: canonicalFederationInstant(
            Math.max(
              uuidV7Milliseconds(input.requestId),
              federationUtc(published),
            ),
          ),
        }
      : {}),
    content: input.review.caption,
    ...(input.review.media.length === 0
      ? {}
      : {
          attachment: input.review.media.map((image, slot) =>
            Object.freeze({
              type: 'Image' as const,
              mediaType: image.mime_type,
              url: `${input.canonicalOrigin}/federation/media/${input.postId}/${String(slot)}`,
              'saker:sha256': image.sha256,
              width: image.width,
              height: image.height,
              'saker:byteLength': image.byte_length,
            }),
          ),
        }),
    'saker:publication': {
      schema_version: 1,
      kind: kind(projection.kind),
      revision: input.revision,
      instance_id: input.instanceId,
      projection,
      local_date: federationPublicationLocalDate(projection, published),
      metrics_version: 1,
    },
  };
  return {
    '@context': federationContentContext(),
    id: `${input.canonicalOrigin}/federation/activities/${input.requestId}`,
    type: update ? 'Update' : 'Create',
    actor: input.actor,
    to,
    object,
  };
}
export interface FederationWithdrawalBuildInput {
  readonly actor: string;
  readonly canonicalOrigin: string;
  readonly instanceId: string;
  readonly postId: string;
  readonly requestId: string;
  readonly kind: FederationPublicationKind;
  readonly audience: FederationPublicationAudience;
  readonly revision: number;
}
/** Minimal Delete{Tombstone}; `deleted` is the request UUIDv7 instant. */
export function buildFederationPublicationWithdrawal(
  input: FederationWithdrawalBuildInput,
): FederationPublicationActivity {
  if (!positive(input.revision) || input.revision < 2) invalid();
  const to = federationPublicationAddress(input.actor, input.audience);
  return {
    '@context': federationContentContext(),
    id: `${input.canonicalOrigin}/federation/activities/${input.requestId}`,
    type: 'Delete',
    actor: input.actor,
    to,
    object: {
      id: `${input.canonicalOrigin}/federation/objects/${input.postId}`,
      type: 'Tombstone',
      formerType: 'Note',
      attributedTo: input.actor,
      to,
      deleted: canonicalFederationInstant(uuidV7Milliseconds(input.requestId)),
      'saker:publication': {
        schema_version: 1,
        kind: kind(input.kind),
        revision: input.revision,
        instance_id: input.instanceId,
      },
    },
  };
}

interface PublicationAuthorizationBinding {
  readonly actorUri: string;
  readonly objectUri: string;
  readonly activityId: string;
  readonly instanceId: string;
  readonly revision: number;
  readonly consentRevision: number;
  readonly bodySha256: string;
}
export type FederationPublicationAuthorization =
  | (PublicationAuthorizationBinding & {
      readonly kind: 'publication';
      readonly enabled: boolean;
      readonly reviewJson: string;
      readonly reviewSha256: string;
    })
  | (PublicationAuthorizationBinding & {
      readonly kind: 'withdrawal';
      readonly originalRevision: number;
    });

/** Necessary comparisons against a TRUSTED separately committed publication
 * approval, not an authorization mint. The owner/session/consent transaction
 * supplies this binding and rechecks it at each dispatch permit. Actor consent
 * or a client-provided context is never sufficient. Withdrawal authority binds
 * prior publication so disclosure disablement cannot prevent its Delete. A
 * followers-only review can never authorize a Public wire audience. */
export function validateFederationPublicationAuthorization(
  command: ValidatedFederationPublicationCommand,
  authorization: FederationPublicationAuthorization,
): void {
  if (
    !issued.has(command) ||
    authorization.actorUri !== command.activity.actor ||
    authorization.objectUri !== command.objectId ||
    authorization.activityId !== command.activity.id ||
    authorization.instanceId !== command.instanceId ||
    authorization.revision !== command.objectRevision ||
    !positive(authorization.consentRevision) ||
    !digest.test(authorization.bodySha256) ||
    authorization.bodySha256 !== command.sha256
  )
    unauthorized();
  if (command.activity.type === 'Delete') {
    if (
      authorization.kind !== 'withdrawal' ||
      !positive(authorization.originalRevision) ||
      authorization.originalRevision >= command.objectRevision
    )
      unauthorized();
    return;
  }
  if (
    authorization.kind !== 'publication' ||
    !literalTrue(authorization.enabled) ||
    typeof authorization.reviewJson !== 'string' ||
    !digest.test(authorization.reviewSha256)
  )
    unauthorized();
  try {
    const approved = parseWorkoutPublicationReview(
      Buffer.from(authorization.reviewJson),
    );
    const wire = issued.get(command);
    if (
      wire === null ||
      wire === undefined ||
      approved.sha256 !== authorization.reviewSha256 ||
      (approved.review.audience !== 'public' &&
        approved.review.audience !== 'followers') ||
      (command.audience === 'public' &&
        approved.review.audience !== 'public') ||
      !isDeepStrictEqual(approved.review.media, wire.media) ||
      approved.review.projection.kind !== command.kind ||
      approved.review.caption !== wire.caption ||
      !isDeepStrictEqual(approved.review.projection, wire.projection)
    )
      unauthorized();
  } catch {
    return unauthorized();
  }
}
