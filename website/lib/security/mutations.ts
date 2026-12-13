import { requestOrigin } from "./request-origin.ts";

export class MutationRequestError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

export function requireMutationOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  if (origin !== requestOrigin(request) || (site !== null && site !== "same-origin")) {
    throw new MutationRequestError(403, "This action must be sent from the same Saker page.");
  }
}

export async function readMutationJson(request: Request, maximumBytes = 2 * 1024 * 1024): Promise<unknown> {
  requireMutationOrigin(request);
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "") || request.headers.has("content-encoding")) {
    throw new MutationRequestError(415, "Send this action as JSON.");
  }
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maximumBytes)) {
    throw new MutationRequestError(413, "This request is too large.");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new MutationRequestError(400, "A JSON request is required.");
  const parts: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > maximumBytes) {
        await reader.cancel();
        throw new MutationRequestError(413, "This request is too large.");
      }
      parts.push(next.value);
    }
    const data = new Uint8Array(bytes);
    let offset = 0;
    for (const part of parts) { data.set(part, offset); offset += part.byteLength; }
    try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data)); }
    catch { throw new MutationRequestError(400, "Invalid JSON request."); }
  } finally { reader.releaseLock(); }
}

/** Reads a request body as UTF-8 text, refusing anything over maximumBytes. */
export async function readBoundedText(request: Request, maximumBytes: number): Promise<string> {
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maximumBytes)) {
    throw new MutationRequestError(413, "This request is too large.");
  }
  const reader = request.body?.getReader();
  if (!reader) return "";
  const parts: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > maximumBytes) {
        await reader.cancel();
        throw new MutationRequestError(413, "This request is too large.");
      }
      parts.push(next.value);
    }
  } finally { reader.releaseLock(); }
  const data = new Uint8Array(bytes);
  let offset = 0;
  for (const part of parts) { data.set(part, offset); offset += part.byteLength; }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(data); }
  catch { throw new MutationRequestError(400, "Invalid request body."); }
}
