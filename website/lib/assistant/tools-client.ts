import type { ChatToolName } from "./catalog";
import type {
  ApplyReceipt,
  ApprovalCard,
  AssistantErrorCode,
  ToolListResponse,
} from "./types";

export const TOOLS_ENDPOINT = "/api/assistant/tools";
/** Render's free tier sleeps; these delays cover a typical cold start. */
export const WAKE_RETRY_DELAYS_MS = [3_000, 6_000, 10_000, 15_000];

export class AssistantRouteError extends Error {
  public constructor(
    public readonly code: AssistantErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AssistantRouteError";
  }
}

export interface WakeOptions {
  signal?: AbortSignal;
  /** Called before each retry while Saker is waking; attempt starts at 1. */
  onWaking?: (attempt: number) => void;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  delays?: readonly number[];
}

function defaultSleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

async function request<T>(init: RequestInit, options: WakeOptions): Promise<T> {
  const delays = options.delays ?? WAKE_RETRY_DELAYS_MS;
  const sleep = options.sleep ?? defaultSleep;
  for (let attempt = 0; ; attempt += 1) {
    options.signal?.throwIfAborted();
    let response: Response | null = null;
    try {
      response = await fetch(TOOLS_ENDPOINT, {
        ...init,
        credentials: "same-origin",
        cache: "no-store",
        ...(options.signal ? { signal: options.signal } : {}),
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
    }
    let body: { ok?: boolean; error?: { code?: AssistantErrorCode; message?: string } } & Record<string, unknown> = {};
    try {
      if (response) body = (await response.json()) as typeof body;
    } catch {
      /* A proxy page or empty body is handled as unavailable below. */
    }
    if (response?.ok && body.ok !== false) return body as T;
    const code: AssistantErrorCode = body.error?.code ?? (response && response.status < 500 ? "invalid" : "waking");
    if (code === "waking" && attempt < delays.length) {
      options.onWaking?.(attempt + 1);
      await sleep(delays[attempt]!, options.signal);
      continue;
    }
    throw new AssistantRouteError(code, body.error?.message ?? "Saker may be waking up or temporarily unavailable. Wait a moment, then retry.");
  }
}

export async function fetchAvailableTools(options: WakeOptions = {}): Promise<{ enabled: boolean; tools: string[] }> {
  const body = await request<ToolListResponse>({ method: "GET", headers: { Accept: "application/json" } }, options);
  return "enabled" in body && body.enabled ? { enabled: true, tools: body.tools } : { enabled: false, tools: [] };
}

export async function callAssistantTool(
  name: ChatToolName,
  input: unknown,
  options: WakeOptions = {},
): Promise<{ result: Record<string, unknown>; card?: ApprovalCard }> {
  const body = await request<{ result: Record<string, unknown>; card?: ApprovalCard }>(
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ action: "tool", name, input: input ?? {} }),
    },
    options,
  );
  return { result: body.result, ...(body.card ? { card: body.card } : {}) };
}

/** Only an approval card's Approve button calls this. */
export async function applyApprovedPreview(
  kind: ApprovalCard["kind"],
  previewId: string,
  options: WakeOptions = {},
): Promise<ApplyReceipt> {
  const body = await request<{ receipt: ApplyReceipt }>(
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ action: "apply", kind, preview_id: previewId }),
    },
    options,
  );
  return body.receipt;
}
