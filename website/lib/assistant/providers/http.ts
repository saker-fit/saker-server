import { ProviderError } from "./types";

const MAX_STREAM_BYTES = 8 * 1024 * 1024;
const MAX_ERROR_BYTES = 16 * 1024;

/** fetch() that turns transport failures and non-2xx answers into ProviderErrors. */
export async function providerFetch(url: string, init: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
    });
  } catch (error) {
    if (init.signal?.aborted) throw new ProviderError("aborted", "Stopped.");
    void error;
    throw new ProviderError("network", "Couldn't reach the model provider. Check your connection and try again.");
  }
  if (!response.ok) throw await providerHttpError(response);
  return response;
}

async function providerHttpError(response: Response): Promise<ProviderError> {
  let detail = "";
  try {
    const text = (await readText(response, MAX_ERROR_BYTES)).trim();
    const body = JSON.parse(text) as { error?: { message?: unknown } | unknown; message?: unknown };
    const nested = (body.error as { message?: unknown } | undefined)?.message ?? body.message;
    if (typeof nested === "string") detail = nested;
  } catch {
    /* Error bodies are optional. */
  }
  // Provider messages can echo the request; never echo anything key-shaped.
  detail = detail.replace(/\b(sk|AIza)[A-Za-z0-9_-]{8,}\S*/g, "[key]").slice(0, 240);
  const status = response.status;
  if (status === 401 || status === 403)
    return new ProviderError("auth", "The provider rejected this API key. Check it in Settings.", status);
  if (status === 429)
    return new ProviderError("rate_limit", "The provider is rate limiting this key or it is out of credit. Try again shortly.", status);
  if (status >= 500)
    return new ProviderError("unavailable", "The model provider is temporarily unavailable. Try again shortly.", status);
  return new ProviderError("invalid", detail ? "The provider refused the request: " + detail : "The provider refused the request.", status);
}

async function readText(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.length;
    if (size > limit) {
      void reader.cancel().catch(() => {});
      break;
    }
    text += decoder.decode(part.value, { stream: true });
  }
  return text + decoder.decode();
}

export async function providerJson(response: Response): Promise<unknown> {
  try {
    return JSON.parse(await readText(response, MAX_ERROR_BYTES * 64));
  } catch {
    throw new ProviderError("unavailable", "The model provider sent an unreadable response.");
  }
}

/** Server-sent events from a streaming provider response, bounded in size. */
export async function* sseEvents(
  response: Response,
  signal?: AbortSignal,
): AsyncGenerator<{ event: string; data: string }> {
  const reader = response.body?.getReader();
  if (!reader) throw new ProviderError("unavailable", "The model provider sent an empty response.");
  const decoder = new TextDecoder();
  let buffer = "";
  let size = 0;
  let event = "";
  let data: string[] = [];
  const cancel = () => void reader.cancel().catch(() => {});
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    for (;;) {
      let part: ReadableStreamReadResult<Uint8Array>;
      try {
        part = await reader.read();
      } catch {
        if (signal?.aborted) throw new ProviderError("aborted", "Stopped.");
        throw new ProviderError("network", "The connection to the model provider dropped. Try again.");
      }
      if (signal?.aborted) throw new ProviderError("aborted", "Stopped.");
      if (part.done) buffer += decoder.decode() + "\n\n";
      else {
        size += part.value.length;
        if (size > MAX_STREAM_BYTES) throw new ProviderError("invalid", "The model response was too long.");
        buffer += decoder.decode(part.value, { stream: true });
      }
      let newline: number;
      while ((newline = buffer.search(/\r?\n/)) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + (buffer[newline] === "\r" ? 2 : 1));
        if (line === "") {
          if (data.length) yield { event, data: data.join("\n") };
          event = "";
          data = [];
        } else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        else if (line.startsWith("event:")) event = line.slice(6).trim();
      }
      if (part.done) return;
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

export function parseJsonObject(text: string): unknown {
  if (text.trim() === "") return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // The loop reports malformed arguments back to the model as a tool error.
    return { __invalid_json__: text.slice(0, 200) };
  }
}
