import "server-only";

import { parseServerNotice, type ServerNotice } from "./notice.ts";

const MAX_BYTES = 16 * 1024;

export { contactHref, parseServerNotice, type ServerNotice } from "./notice.ts";

/**
 * The server's own notice, asked of its own Saker API (SAKER_API_BASE_URI,
 * `<origin>/api/v1`). Null when the API does not answer.
 */
export async function loadServerNotice(): Promise<ServerNotice | null> {
  const base = process.env.SAKER_API_BASE_URI?.trim();
  if (!base) return null;
  let url: URL;
  try {
    url = new URL("/.well-known/saker", base);
  } catch {
    return null;
  }
  try {
    const response = await fetch(url, {
      cache: "no-store",
      redirect: "error",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    const body = await response.text();
    if (body.length > MAX_BYTES) return null;
    return parseServerNotice(JSON.parse(body));
  } catch {
    return null;
  }
}
