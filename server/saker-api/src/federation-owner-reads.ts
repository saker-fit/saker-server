import { ApiError } from './errors.js';
import { admittedFederationUri } from './federation-route-support.js';
import { ValidatedActorCardReview } from './actor-card-review.js';
import { parseFederationRelationshipActivity } from './federation-activities.js';

const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function invalid(status = 503): never {
  throw new ApiError(
    status,
    'invalid_federation_owner_read',
    'permanent_request',
    'Federation read unavailable.',
  );
}
function record(value: unknown, keys: readonly string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  if (
    Object.keys(row).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(row, key))
  )
    invalid();
  return row;
}
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function uri(
  value: unknown,
  kind: 'actors' | 'activities',
  origins: readonly string[],
): value is string {
  return admittedFederationUri(value, kind, origins);
}
/** Closed public peer card from pinned discovery state; never private profile. */
export function validateFederationPeerCard(
  value: unknown,
  context: { remoteOrigins: readonly string[]; instanceId: string },
): Record<string, unknown> {
  const c = record(value, [
    'actor_uri',
    'canonical_origin',
    'instance_id',
    'key_epoch',
    'key_sha256',
    'discovery_sha256',
    'handle',
    'display_name',
    'biography',
  ]);
  if (
    !uri(c.actor_uri, 'actors', context.remoteOrigins) ||
    c.canonical_origin !== new URL(c.actor_uri).origin ||
    typeof c.instance_id !== 'string' ||
    !uuid.test(c.instance_id) ||
    c.instance_id === context.instanceId ||
    !positive(c.key_epoch) ||
    typeof c.key_sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(c.key_sha256) ||
    typeof c.discovery_sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(c.discovery_sha256)
  )
    invalid();
  ValidatedActorCardReview.parse(
    Buffer.from(
      JSON.stringify({
        actor_card_version: 1,
        handle: c.handle,
        display_name: c.display_name,
        biography: c.biography,
        avatar: null,
      }),
    ),
  );
  return c;
}
export interface OwnerReadWindow {
  readonly limit: number;
  readonly before: string | null;
  readonly direction?: 'incoming' | 'outgoing';
}
/** Closed query grammar; duplicate keys, foreign origins and unbounded reads fail before storage. */
export function ownerReadWindow(
  rawUrl: string,
  relationships: boolean,
  origins: readonly string[],
): OwnerReadWindow {
  const path = `/api/v1/federation/${relationships ? 'relationships' : 'peers'}`;
  if (rawUrl.split('?')[0] !== path) invalid(400);
  const query = new URL(rawUrl, 'http://owner.invalid').searchParams;
  const keys = [...query.keys()];
  if (
    new Set(keys).size !== keys.length ||
    keys.some(
      (key) =>
        !['limit', 'before', ...(relationships ? ['direction'] : [])].includes(
          key,
        ),
    )
  )
    invalid(400);
  const limit = query.get('limit') ?? '20';
  if (!/^(?:[1-9]|[1-4][0-9]|50)$/.test(limit)) invalid(400);
  const before = query.get('before');
  if (
    before !== null &&
    !uri(before, relationships ? 'activities' : 'actors', origins)
  )
    invalid(400);
  const direction = query.get('direction');
  if (relationships && direction !== 'incoming' && direction !== 'outgoing')
    invalid(400);
  return {
    limit: Number(limit),
    before,
    ...(relationships
      ? { direction: direction as 'incoming' | 'outgoing' }
      : {}),
  };
}
export function validateFederationOwnerRead(
  value: unknown,
  window: OwnerReadWindow,
  context: {
    canonicalOrigin: string;
    instanceId: string;
    origins: readonly string[];
    ownerId: string;
  },
) {
  const relationships = window.direction !== undefined;
  const collection = relationships ? 'relationships' : 'peers';
  const row = record(value, [
    'federation_owner_read_version',
    'actor_id',
    collection,
    'next_before',
    ...(relationships ? ['direction'] : []),
  ]);
  if (
    row.federation_owner_read_version !== 1 ||
    typeof row.actor_id !== 'string' ||
    !uuid.test(row.actor_id) ||
    row.actor_id === context.ownerId ||
    (relationships && row.direction !== window.direction)
  )
    invalid();
  const remoteOrigins = context.origins.filter(
    (origin) => origin !== context.canonicalOrigin,
  );
  const home = `${context.canonicalOrigin}/federation/actors/${row.actor_id}`;
  const card = (value: unknown) =>
    validateFederationPeerCard(value, {
      remoteOrigins,
      instanceId: context.instanceId,
    });
  const items = row[collection];
  if (!Array.isArray(items) || items.length > window.limit) invalid();
  let previous = window.before;
  for (const item of items) {
    let id: string;
    if (!relationships) {
      id = card(item).actor_uri as string;
    } else {
      const r = record(item, [
        'follow_id',
        'original_follow',
        'peer_actor',
        'state',
        'revision',
        'card',
      ]);
      if (
        !uri(r.follow_id, 'activities', context.origins) ||
        !uri(r.peer_actor, 'actors', remoteOrigins) ||
        typeof r.original_follow !== 'string' ||
        !positive(r.revision) ||
        !['pending', 'accepted', 'rejected', 'revoked'].includes(
          r.state as string,
        )
      )
        invalid();
      const outgoing = window.direction === 'outgoing';
      const parsed = parseFederationRelationshipActivity(
        Buffer.from(r.original_follow),
        {
          verifiedActor: outgoing ? home : r.peer_actor,
          recipientActor: outgoing ? r.peer_actor : home,
          localPeerOrigins: context.origins,
        },
      );
      if (
        parsed.activity.type !== 'Follow' ||
        parsed.activity.id !== r.follow_id
      )
        invalid();
      if (r.card !== null && card(r.card).actor_uri !== r.peer_actor) invalid();
      id = r.follow_id;
    }
    if (previous !== null && id >= previous) invalid();
    previous = id;
  }
  if (
    row.next_before !== null &&
    (items.length !== window.limit || row.next_before !== previous)
  )
    invalid();
  return row;
}
