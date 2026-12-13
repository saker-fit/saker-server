import { ApiError } from './errors.js';
import type { AuthenticatedPrincipal } from './protocol.js';
import type { PublicationEditInput } from './publication-edit-store.js';
import type {
  PublicationAssetReceipt,
  PublicationReceipt,
} from './publication-store.js';
import {
  maximumPublicationMediaBytes,
  type PublicationMediaManifest,
} from './publication-review.js';
export type PublicationEditReceipt = Omit<
  PublicationReceipt,
  'publication_version'
> & {
  readonly publication_edit_version: 1;
  readonly expected_revision: number;
  readonly publication_revision: number | null;
  readonly committed_at: string | null;
};
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function validatePublicationEditReceipt(
  raw: unknown,
  principal: AuthenticatedPrincipal,
  operationId: string,
  input?: PublicationEditInput,
): PublicationEditReceipt {
  const review = input?.reviewed;
  const keys = [
    'publication_edit_version',
    'expected_revision',
    'publication_revision',
    'committed_at',
    'operation_id',
    'review_sha256',
    'actor_id',
    'post_id',
    'visibility',
    'state',
    'media',
  ];
  const value = exactObject(raw, keys);
  if (
    value.publication_edit_version !== 1 ||
    value.operation_id !== operationId ||
    typeof value.review_sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/.test(value.review_sha256) ||
    typeof value.actor_id !== 'string' ||
    !uuid.test(value.actor_id) ||
    typeof value.post_id !== 'string' ||
    !uuid.test(value.post_id) ||
    new Set([value.actor_id, value.post_id, operationId, principal.subject])
      .size !== 4 ||
    (value.visibility !== 'private' &&
      value.visibility !== 'followers' &&
      value.visibility !== 'public') ||
    (value.state !== 'prepared' && value.state !== 'published') ||
    !Array.isArray(value.media) ||
    value.media.length > 10
  )
    invalidResponse();
  if (
    !integer(value.expected_revision, 1, 2147483646) ||
    (value.state === 'published'
      ? value.publication_revision !== value.expected_revision + 1 ||
        !timestamp(value.committed_at)
      : value.publication_revision !== null || value.committed_at !== null) ||
    (input !== undefined &&
      (value.post_id !== input.postId ||
        value.expected_revision !== input.expectedRevision))
  )
    invalidResponse();
  const assets = new Set<string>();
  const mediaReceipts: PublicationAssetReceipt[] = [];
  const rawMedia: readonly unknown[] = value.media;
  for (const rawAsset of rawMedia) {
    const media = exactObject(rawAsset, [
      'asset_id',
      'uploaded',
      'mime_type',
      'width',
      'height',
      'byte_length',
      'sha256',
    ]);
    if (
      typeof media.asset_id !== 'string' ||
      !uuid.test(media.asset_id) ||
      assets.has(media.asset_id) ||
      [value.actor_id, value.post_id, operationId, principal.subject].includes(
        media.asset_id,
      ) ||
      typeof media.uploaded !== 'boolean' ||
      media.mime_type !== 'image/png' ||
      typeof media.width !== 'number' ||
      !Number.isSafeInteger(media.width) ||
      media.width < 1 ||
      media.width > 1200 ||
      typeof media.height !== 'number' ||
      !Number.isSafeInteger(media.height) ||
      media.height < 1 ||
      media.height > 1200 ||
      typeof media.byte_length !== 'number' ||
      !Number.isSafeInteger(media.byte_length) ||
      media.byte_length < 1 ||
      media.byte_length > maximumPublicationMediaBytes ||
      typeof media.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(media.sha256) ||
      (value.state === 'published' && !media.uploaded)
    )
      invalidResponse();
    assets.add(media.asset_id);
    mediaReceipts.push({
      asset_id: media.asset_id,
      uploaded: media.uploaded,
      mime_type: 'image/png',
      width: media.width,
      height: media.height,
      byte_length: media.byte_length,
      sha256: media.sha256,
    });
  }
  if (
    review !== undefined &&
    (value.review_sha256 !== review.sha256 ||
      value.visibility !== review.review.audience ||
      mediaReceipts.length !== review.review.media.length ||
      mediaReceipts.some((asset, index) => {
        const expected = review.review.media[index];
        return expected === undefined || !sameManifest(asset, expected);
      }))
  )
    invalidResponse();
  // Reconstruct only receipt fields, so store prototypes/non-enumerable values
  // cannot add private fields during framework serialization.
  return {
    publication_edit_version: 1,
    expected_revision: value.expected_revision,
    publication_revision: value.publication_revision as number | null,
    committed_at: value.committed_at as string | null,
    operation_id: operationId,
    review_sha256: value.review_sha256,
    actor_id: value.actor_id,
    post_id: value.post_id,
    visibility: value.visibility,
    state: value.state,
    media: mediaReceipts,
  };
}
function exactObject(
  input: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    invalidResponse();
  if (
    Object.keys(input).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(input, key)) ||
    Object.keys(input).some((key) => !keys.includes(key))
  )
    invalidResponse();
  return input as Record<string, unknown>;
}
function sameManifest(
  left: PublicationMediaManifest,
  right: PublicationMediaManifest,
): boolean {
  return (
    left.width === right.width &&
    left.height === right.height &&
    left.byte_length === right.byte_length &&
    left.sha256 === right.sha256
  );
}
function integer(v: unknown, min: number, max: number): v is number {
  return (
    typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max
  );
}
function timestamp(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) &&
    Number.isFinite(Date.parse(v)) &&
    new Date(v).toISOString() === v
  );
}
function invalidResponse(): never {
  throw new ApiError(
    502,
    'publication_edit_response_invalid',
    'retryable_transport',
    'Publication edit response is unavailable.',
  );
}
