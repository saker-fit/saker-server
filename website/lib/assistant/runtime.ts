import { apiOptions, getRuntime } from "../connect-ai/runtime.ts";
import { LIMITS } from "../mcp/limits.ts";
import { SELF_HOSTED } from "../self-hosted.mjs";

/** What the assistant's tool route needs: how to reach the Saker API, and a per-account rate limit. */
export interface AssistantRuntime {
  api: ReturnType<typeof apiOptions>;
  rateLimit(key: string): Promise<boolean>;
}

const PER_MINUTE = 60;
const windows = new Map<string, { start: number; count: number }>();

/** A fixed one-minute window per key, kept in this process. */
export function countInMemory(key: string, now = Date.now()): boolean {
  const current = windows.get(key);
  if (!current || now - current.start >= 60_000) {
    if (windows.size > 10_000) {
      for (const [k, w] of windows) if (now - w.start >= 60_000) windows.delete(k);
    }
    windows.set(key, { start: now, count: 1 });
    return true;
  }
  current.count += 1;
  return current.count <= PER_MINUTE;
}

/**
 * A self-hosted server's own Saker API, from the addresses its kit sets.
 * Connect AI (and its shared store) is a Saker Cloud feature, so the
 * server's single website process counts requests itself.
 */
export function selfHostedAssistantRuntime(
  env: Record<string, string | undefined> = process.env,
): AssistantRuntime | null {
  const origin = env.SAKER_API_ORIGIN?.trim();
  const apiBase = env.SAKER_API_BASE_URI?.trim();
  const instanceId = env.SAKER_API_INSTANCE_ID?.trim();
  const issuer = env.SAKER_PRIMARY_AUTH_ISSUER?.trim();
  if (!origin || !apiBase || !instanceId || !issuer) return null;
  return {
    api: {
      origin,
      expectedInstanceId: instanceId,
      expectedAuthIssuer: issuer,
      expectedApiBaseUri: apiBase,
      maximumResponseBytes: LIMITS.apiResponseBytes,
      timeoutMilliseconds: LIMITS.apiMilliseconds,
    },
    rateLimit: (key) => Promise.resolve(countInMemory(key)),
  };
}

/** Connect AI's runtime on Saker Cloud; the server's own settings on a self-hosted server. */
export function assistantRuntime(): AssistantRuntime | null {
  if (SELF_HOSTED) return selfHostedAssistantRuntime();
  const r = getRuntime();
  if (!r) return null;
  return { api: apiOptions(r.config), rateLimit: (key) => r.store.rateLimit(key) };
}
