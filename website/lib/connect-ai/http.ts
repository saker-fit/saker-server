export async function boundedJson(
  response: Response,
  limit = 262144,
  signal?: AbortSignal,
): Promise<unknown> {
  if (!response.ok) throw new Error("Upstream unavailable");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Empty response");
  const chunks: Uint8Array[] = [];
  let size = 0;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    for (;;) {
      signal?.throwIfAborted();
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > limit) {
        await reader.cancel();
        throw new RangeError("Response too large");
      }
      chunks.push(part.value);
    }
    signal?.throwIfAborted();
    return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
  } finally {
    signal?.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}
export function timeout(signal?: AbortSignal) {
  return signal
    ? AbortSignal.any([signal, AbortSignal.timeout(5000)])
    : AbortSignal.timeout(5000);
}
