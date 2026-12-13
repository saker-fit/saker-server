import { rejectDuplicateKeys } from './publication-review.js';
import { ApiError } from './errors.js';

/** Shared fail-closed helpers for the synthetic federation route scope. Error
 * bodies never echo request, database or crypto details. */
export const federationUuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const federationOperation =
  /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export function failure(status = 400): never {
  throw new ApiError(
    status,
    'invalid_federation_request',
    'permanent_request',
    'Federation request rejected.',
  );
}
/** Exact key set; extra or missing keys (e.g. a tampered `owner_id`) fail. */
export function record(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    failure();
  const result = value as Record<string, unknown>;
  if (
    Object.keys(result).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(result, key))
  )
    failure();
  return result;
}
export function responseRecord(
  value: unknown,
  fields: readonly string[],
): Record<string, unknown> {
  try {
    return record(value, fields);
  } catch {
    return failure(503);
  }
}
export function integer(value: unknown, minimum = 0): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum
  );
}
/** Exact UTF-8 JSON object without BOM or duplicate keys, within `maximum`. */
export function strictJson(
  body: unknown,
  maximum: number,
): Record<string, unknown> {
  if (
    !Buffer.isBuffer(body) ||
    !body.length ||
    body.length > maximum ||
    (body[0] === 239 && body[1] === 187 && body[2] === 191)
  )
    failure();
  try {
    const text = new TextDecoder('utf8', { fatal: true }).decode(body);
    rejectDuplicateKeys(text);
    const value = JSON.parse(text) as unknown;
    if (value === null || typeof value !== 'object' || Array.isArray(value))
      failure();
    return value as Record<string, unknown>;
  } catch {
    return failure();
  }
}
/** A federation identifier under one of these origins. Empty means any public
 * HTTPS origin on the default port, which is what public mode admits. */
export function admittedFederationUri(
  value: unknown,
  kind: string,
  origins: readonly string[],
): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  const tail = `/federation/${kind}/`;
  if (origins.length !== 0)
    return origins.some(
      (origin) =>
        value.startsWith(origin + tail) &&
        federationUuid.test(value.slice((origin + tail).length)),
    );
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      url.port === '' &&
      url.href === value &&
      !url.username &&
      !url.password &&
      url.pathname.startsWith(tail) &&
      federationUuid.test(url.pathname.slice(tail.length))
    );
  } catch {
    return false;
  }
}
export async function storeCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    return failure(503);
  }
}
