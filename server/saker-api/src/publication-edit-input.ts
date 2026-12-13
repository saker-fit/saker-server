import { ApiError } from './errors.js';
import {
  maximumPublicationReviewBytes,
  parseWorkoutPublicationReview,
  rejectDuplicateKeys,
} from './publication-review.js';
import type { PublicationEditInput } from './publication-edit-store.js';

// A valid nested review may use JSON's six-byte Unicode escapes. Bound the
// transport envelope independently; the decoded reviewed bytes stay <=256KiB.
export const maximumPublicationEditRequestBytes =
  maximumPublicationReviewBytes * 6 + 4096;
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A detached exact-review parser only. It neither reloads a private workout nor
 * authorizes an edit; current ownership, kind and head CAS are DB transactions. */
export function parsePublicationEditInput(
  bytes: Uint8Array,
): PublicationEditInput {
  if (
    bytes.byteLength === 0 ||
    bytes.byteLength > maximumPublicationEditRequestBytes ||
    (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191)
  )
    invalid();
  let raw: unknown;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    raw = JSON.parse(text) as unknown;
    rejectDuplicateKeys(text);
  } catch {
    invalid();
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) invalid();
  const value = raw as Record<string, unknown>;
  if (
    Object.keys(value).length !== 4 ||
    ![
      'publication_edit_version',
      'post_id',
      'expected_revision',
      'review_json',
    ].every((k) => Object.hasOwn(value, k)) ||
    value.publication_edit_version !== 1 ||
    typeof value.post_id !== 'string' ||
    !uuid.test(value.post_id) ||
    !Number.isSafeInteger(value.expected_revision) ||
    (value.expected_revision as number) < 1 ||
    (value.expected_revision as number) > 2147483646 ||
    typeof value.review_json !== 'string' ||
    /[\uD800-\uDFFF]/u.test(value.review_json)
  )
    invalid();
  const reviewed = parseWorkoutPublicationReview(
    Buffer.from(value.review_json, 'utf8'),
  );
  return Object.freeze({
    postId: value.post_id,
    expectedRevision: value.expected_revision as number,
    reviewed,
  });
}
function invalid(): never {
  throw new ApiError(
    400,
    'invalid_publication_edit',
    'permanent_request',
    'The publication edit is invalid or unsupported.',
  );
}
