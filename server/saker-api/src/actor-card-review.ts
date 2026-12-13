import { createHash } from 'node:crypto';
import { ApiError } from './errors.js';
import {
  rejectDuplicateKeys,
  type PublicationMediaManifest,
} from './publication-review.js';
const invalid = (): never => {
  throw new ApiError(
    400,
    'invalid_actor_card_review',
    'permanent_request',
    'The actor card review is invalid.',
  );
};
function record(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return invalid();
  const result = value as Record<string, unknown>;
  if (
    Object.keys(result).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(result, key))
  )
    return invalid();
  return result;
}
function chosenText(
  value: unknown,
  maximum: number,
  multiline: boolean,
  empty: boolean,
): value is string {
  if (
    typeof value !== 'string' ||
    Buffer.byteLength(value, 'utf8') > maximum * 4 ||
    (!empty && value.length === 0) ||
    value !== value.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '')
  )
    return false;
  let count = 0;
  for (const scalar of value) {
    const n = scalar.codePointAt(0) ?? 0;
    if (
      ++count > maximum ||
      (n >= 0xd800 && n <= 0xdfff) ||
      (n < 32 && !(multiline && [9, 10, 13].includes(n))) ||
      (n >= 127 && n <= 159) ||
      (n >= 0x202a && n <= 0x202e) ||
      (n >= 0x2066 && n <= 0x2069)
    )
      return false;
  }
  return true;
}
export interface ActorCardReview {
  readonly actor_card_version: 1;
  readonly handle: string;
  readonly display_name: string;
  readonly biography: string;
  readonly avatar: PublicationMediaManifest | null;
}
/** Separate chosen projection. No legacy profile hydration or credential fields. */
export class ValidatedActorCardReview {
  private constructor(
    public readonly text: string,
    public readonly sha256: string,
    public readonly value: ActorCardReview,
  ) {
    Object.freeze(this);
  }
  static parse(bytes: Buffer): ValidatedActorCardReview {
    if (
      bytes.length === 0 ||
      bytes.length > 8192 ||
      bytes.subarray(0, 3).equals(Buffer.from([239, 187, 191]))
    )
      return invalid();
    let raw: string, value: unknown;
    try {
      raw = new TextDecoder('utf8', { fatal: true }).decode(bytes);
      rejectDuplicateKeys(raw);
      value = JSON.parse(raw) as unknown;
    } catch {
      return invalid();
    }
    const v = record(value, [
      'actor_card_version',
      'handle',
      'display_name',
      'biography',
      'avatar',
    ]);
    if (
      v.actor_card_version !== 1 ||
      typeof v.handle !== 'string' ||
      !/^[a-z0-9][a-z0-9_]{1,29}$/.test(v.handle) ||
      !chosenText(v.display_name, 80, false, false) ||
      !chosenText(v.biography, 500, true, true)
    )
      return invalid();
    let avatar: PublicationMediaManifest | null = null;
    if (v.avatar !== null) {
      const a = record(v.avatar, [
        'mime_type',
        'width',
        'height',
        'byte_length',
        'sha256',
      ]);
      const integer = (n: unknown, max: number): n is number =>
        typeof n === 'number' && Number.isSafeInteger(n) && n >= 1 && n <= max;
      if (
        a.mime_type !== 'image/png' ||
        !integer(a.width, 1200) ||
        !integer(a.height, 1200) ||
        !integer(a.byte_length, 8388608) ||
        typeof a.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(a.sha256)
      )
        return invalid();
      avatar = Object.freeze({
        mime_type: 'image/png',
        width: a.width,
        height: a.height,
        byte_length: a.byte_length,
        sha256: a.sha256,
      });
    }
    return new ValidatedActorCardReview(
      raw,
      createHash('sha256').update(raw, 'utf8').digest('hex'),
      Object.freeze({
        actor_card_version: 1,
        handle: v.handle,
        display_name: v.display_name,
        biography: v.biography,
        avatar,
      }),
    );
  }
}
