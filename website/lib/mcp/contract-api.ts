import {
  SakerApiError,
  SakerClientError,
  assistantToolSpec,
  type AssistantChangeDomain,
  type SakerScope,
} from "@saker/api-client";
import { z } from "zod";
import { LIMITS } from "./limits.ts";

/**
 * Contract resources the vendored client has no typed method for yet: the new
 * read resources and the generic changeset API (docs/architecture/AI_ASSISTANT_CONTRACT.md).
 * Callers pass an API base already verified by SakerClient.discover(). Replace
 * each use with the typed client method once the client ships it.
 */
export class ChangeConflict extends SakerApiError {
  constructor(
    status: number,
    code: string,
    failureKind: string,
    requestId: string | undefined,
    retryAfterSeconds: number | undefined,
    public readonly index: number,
  ) {
    super(status, code, failureKind, requestId, retryAfterSeconds);
  }
}

const envelope = z.object({
  error: z.object({
    code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
    failure_kind: z.string().max(64),
    request_id: z.string().max(128),
    retry_after_seconds: z.number().int().min(1).max(86400).optional().catch(undefined),
    index: z.number().int().min(0).max(63).optional().catch(undefined),
  }),
});

export async function contractRequest(options: {
  base: string;
  path: string;
  token: string;
  body?: unknown;
  query?: Record<string, string | number | undefined>;
  signal: AbortSignal;
  fetch?: typeof fetch;
  maximumBytes?: number;
}): Promise<unknown> {
  const url = new URL(options.base.replace(/\/$/, "") + "/" + options.path);
  for (const [key, value] of Object.entries(options.query ?? {}))
    if (value !== undefined) url.searchParams.set(key, String(value));
  const limit = options.maximumBytes ?? LIMITS.apiResponseBytes;
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(LIMITS.apiMilliseconds)]);
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(url, {
      method: options.body === undefined ? "GET" : "POST",
      headers: {
        accept: "application/json",
        authorization: "Bearer " + options.token,
        ...(options.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      signal,
    });
  } catch {
    throw new SakerClientError(options.signal.aborted ? "aborted" : "transport_error");
  }
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) {
    void response.body?.cancel().catch(() => {});
    throw new SakerClientError("invalid_response");
  }
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      if (!reader) break;
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        throw new SakerClientError("response_too_large");
      }
      chunks.push(part.value);
    }
  } catch (error) {
    if (error instanceof SakerClientError) throw error;
    throw new SakerClientError(options.signal.aborted ? "aborted" : "transport_error");
  } finally {
    reader?.releaseLock();
  }
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
  } catch {
    throw new SakerClientError("invalid_response");
  }
  if (!response.ok) {
    const parsed = envelope.safeParse(body);
    if (!parsed.success) throw new SakerClientError("invalid_error_response");
    const e = parsed.data.error;
    if (response.status === 409 && e.index !== undefined)
      throw new ChangeConflict(409, e.code, e.failure_kind, e.request_id, e.retry_after_seconds, e.index);
    throw new SakerApiError(response.status, e.code, e.failure_kind, e.request_id, e.retry_after_seconds);
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new SakerClientError("invalid_response");
  return body;
}

const domains = Object.keys(assistantToolSpec.changeDomains) as [AssistantChangeDomain, ...AssistantChangeDomain[]];
const json = z.record(z.string(), z.unknown());
export const changesetPreviewDecoder = z.object({
  status: z.literal("preview"),
  preview_id: z.uuid(),
  expires_at: z.iso.datetime({ offset: true }),
  summary: z.string().max(280).nullish(),
  changes: z
    .array(
      z.object({
        index: z.number().int().min(0).max(7),
        domain: z.enum(domains),
        command: z.string().regex(/^[a-z_]{1,64}$/),
        entity_type: z.string().max(64),
        entity_id: z.string().max(64).nullable(),
        expected_version: z.number().int().min(0),
        before: json.nullable(),
        after: json.nullable(),
        effects: z.unknown().optional(),
      }),
    )
    .min(1)
    .max(8),
});
export type ChangesetPreview = z.infer<typeof changesetPreviewDecoder>;
export const changesetAppliedDecoder = z.object({
  status: z.literal("applied"),
  preview_id: z.uuid(),
  duplicate: z.boolean(),
  effects: z
    .array(
      z.object({
        domain: z.string().max(64),
        entity_type: z.string().max(64),
        id: z.string().max(64),
        version: z.number().int().nullish(),
        deleted: z.boolean().optional(),
      }),
    )
    .max(500),
});
export type ChangesetApplied = z.infer<typeof changesetAppliedDecoder>;

/** Write and read scopes a changeset domain needs, from the shared contract. */
export function domainScopes(domain: AssistantChangeDomain): readonly SakerScope[] {
  return assistantToolSpec.changeDomains[domain].scopes as readonly SakerScope[];
}
/** A change as proposed (`payload`) or as previewed (`after`). */
interface ScopedChange {
  readonly domain: AssistantChangeDomain;
  readonly payload?: unknown;
  readonly after?: unknown;
}
/** The database asks for the same: a program can also replace the daily calorie and macro targets. */
export function changesetScopes(changes: readonly ScopedChange[]): SakerScope[] {
  const setsTargets = (value: unknown) =>
    Array.isArray((value as { nutrition_targets?: unknown } | null | undefined)?.nutrition_targets);
  return [
    ...new Set(
      changes.flatMap((change) => [
        ...domainScopes(change.domain),
        ...(change.domain === "programs" && (setsTargets(change.payload) || setsTargets(change.after)) ? domainScopes("nutrition") : []),
      ]),
    ),
  ];
}
export const changeDomains = domains;
