import { SAKER_API_ORIGIN } from "../../security/policy.mjs";
import { SELF_HOSTED } from "../../self-hosted.mjs";
import { anthropicMessagesBody } from "./anthropic";
import { parseJsonObject } from "./http";
import {
  ProviderError,
  type CompletionRequest,
  type ModelTurn,
  type ProviderAdapter,
  type SakerAllowance,
  type ToolCall,
} from "./types";

/**
 * Saker Pro's built-in AI (ADR-0009). The browser calls the Saker API route
 * directly (sakerpro-android server/saker-api/src/hosted-ai.ts): the Anthropic
 * request shape with the athlete's own Saker session as a bearer token instead
 * of an API key. The route is non-streaming, accepts only the fields
 * anthropicMessagesBody builds, and answers CORS for saker.fit and app.saker.fit.
 * Saker's Anthropic key never reaches the browser.
 */
export const SAKER_AI_MESSAGES_URL = SAKER_API_ORIGIN + "/v1/ai/messages";
export const SAKER_AI_ALLOWANCE_URL = SAKER_API_ORIGIN + "/v1/ai/allowance";
export const SAKER_HAIKU = "claude-haiku-5-5";
export const SAKER_SONNET = "claude-sonnet-5-5";

const MAX_REPLY_BYTES = 4 * 1024 * 1024;
const MAX_ERROR_BYTES = 16 * 1024;

/** The current Supabase access token, or null when signed out. */
export type AccessTokenSource = () => Promise<string | null>;

/** The signed-in session from the site's own Supabase cookies (they are readable by the page). */
export async function browserAccessToken(): Promise<string | null> {
  const { createSupabaseBrowserClient } = await import("../../supabase/browser");
  const { data, error } = await createSupabaseBrowserClient().auth.getSession();
  if (error) return null;
  return data.session?.access_token ?? null;
}

export const SAKER_PRO_MESSAGES = {
  signedOut: "Your Saker session expired. Sign in again to use Saker Pro's built-in AI.",
  wrongSession: "This sign-in can't use the built-in AI. Sign out of Saker and sign in again.",
  proRequired: SELF_HOSTED
    ? "The built-in AI isn't available to this account on this server. Your own API key still works."
    : "The built-in AI needs Saker Pro. Get it at saker.fit/pro or in the Saker app.",
  sonnetFallback: "This month's Claude Sonnet allowance is used up, so Claude Haiku answered instead.",
  allowanceExhausted:
    "You've used today's built-in AI allowance. It resets at midnight UTC. Your own API key and Connect AI still work.",
  tooFast: "Too many messages in a minute. Wait a moment and try again.",
  paused: "Saker's built-in AI is paused for today. Your own API key and Connect AI still work.",
  tooLong: "This chat is too long for the built-in AI. Start a new chat.",
  model: "Saker Pro offers Claude Haiku 5.5 and Claude Sonnet 5.5. Choose one in Settings.",
  rejected: "The built-in AI couldn't accept this request. Start a new chat and try again.",
  notOn: "Saker's built-in AI isn't switched on yet. Your own API key and Connect AI still work.",
  unavailable: "Saker's built-in AI is temporarily unavailable. Try again shortly.",
  network: "Couldn't reach Saker. Check your connection and try again.",
  refusal: "Claude declined to answer that. Try asking in a different way.",
} as const;

/** A Saker API refusal, with the route's error code. */
export class SakerProError extends ProviderError {
  public constructor(
    kind: ProviderError["kind"],
    message: string,
    status: number,
    public readonly code: string,
    public readonly retryAfterSeconds: number | null = null,
  ) {
    super(kind, message, status);
    this.name = "SakerProError";
  }
}

interface ErrorBody {
  code: string;
  retryAfterSeconds: number | null;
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
      throw new ProviderError("unavailable", SAKER_PRO_MESSAGES.unavailable);
    }
    text += decoder.decode(part.value, { stream: true });
  }
  return text + decoder.decode();
}

async function errorBody(response: Response): Promise<ErrorBody> {
  let code = "";
  let retry: number | null = null;
  try {
    const body = JSON.parse(await readText(response, MAX_ERROR_BYTES)) as {
      error?: { code?: unknown; retry_after_seconds?: unknown };
    };
    if (typeof body.error?.code === "string") code = body.error.code;
    if (typeof body.error?.retry_after_seconds === "number") retry = body.error.retry_after_seconds;
  } catch {
    /* The status alone still classifies the failure. */
  }
  if (retry === null) {
    const header = Number(response.headers.get("retry-after"));
    if (Number.isFinite(header) && header > 0) retry = header;
  }
  return { code, retryAfterSeconds: retry };
}

/** One clear message per route error code; the server's own text is never shown. */
export function sakerProError(status: number, code: string, retryAfterSeconds: number | null = null): SakerProError {
  const error = (kind: ProviderError["kind"], message: string) =>
    new SakerProError(kind, message, status, code, retryAfterSeconds);
  switch (code) {
    case "pro_required":
      return error("pro_required", SAKER_PRO_MESSAGES.proRequired);
    case "allowance_sonnet_exhausted":
      return error("rate_limit", SAKER_PRO_MESSAGES.sonnetFallback);
    case "allowance_exhausted":
      return error("rate_limit", SAKER_PRO_MESSAGES.allowanceExhausted);
    case "rate_limited":
      return error("rate_limit", SAKER_PRO_MESSAGES.tooFast);
    case "service_budget_reached":
      return error("unavailable", SAKER_PRO_MESSAGES.paused);
    case "prompt_too_large":
      return error("invalid", SAKER_PRO_MESSAGES.tooLong);
    case "model_not_allowed":
      return error("invalid", SAKER_PRO_MESSAGES.model);
    case "insufficient_scope":
      return error("auth", SAKER_PRO_MESSAGES.wrongSession);
  }
  if (status === 401) return error("auth", SAKER_PRO_MESSAGES.signedOut);
  if (status === 403) return error("auth", SAKER_PRO_MESSAGES.wrongSession);
  if (status === 404) return error("unavailable", SAKER_PRO_MESSAGES.notOn);
  if (status === 429) return error("rate_limit", SAKER_PRO_MESSAGES.tooFast);
  if (status >= 400 && status < 500) return error("invalid", SAKER_PRO_MESSAGES.rejected);
  return error("unavailable", SAKER_PRO_MESSAGES.unavailable);
}

const TIERS = new Set<SakerAllowance["tier"]>(["full", "haiku_only", "daily", "exhausted"]);

function allowanceFrom(percent: unknown, tier: unknown): SakerAllowance | undefined {
  const value = typeof percent === "string" && /^\d{1,3}$/.test(percent.trim()) ? Number(percent) : percent;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 100) return undefined;
  if (typeof tier !== "string" || !TIERS.has(tier as SakerAllowance["tier"])) return undefined;
  return { percentUsed: value, tier: tier as SakerAllowance["tier"] };
}

export function allowanceFromHeaders(headers: Headers): SakerAllowance | undefined {
  return allowanceFrom(headers.get("saker-ai-allowance"), headers.get("saker-ai-allowance-tier"));
}

export interface SakerProAdapterOptions {
  accessToken?: AccessTokenSource;
  fetch?: typeof fetch;
  now?: () => number;
}

export interface SakerProAdapter extends ProviderAdapter {
  /** The caller's allowance from GET /v1/ai/allowance. */
  allowance(signal?: AbortSignal): Promise<SakerAllowance>;
}

export function createSakerProAdapter(options: SakerProAdapterOptions = {}): SakerProAdapter {
  const accessToken = options.accessToken ?? browserAccessToken;
  const now = options.now ?? Date.now;
  // After Sonnet's monthly allowance runs out, go straight to Haiku until it resets.
  let sonnetBlockedUntil = 0;

  async function call(url: string, init: RequestInit): Promise<Response> {
    let token: string | null;
    try {
      token = await accessToken();
    } catch {
      token = null;
    }
    if (!token) throw new ProviderError("auth", SAKER_PRO_MESSAGES.signedOut, 401);
    const doFetch = options.fetch ?? fetch;
    let response: Response;
    try {
      response = await doFetch(url, {
        ...init,
        // Only these two headers: they are the ones the route's CORS preflight allows,
        // and the route refuses x-api-key and anthropic-version.
        headers: {
          authorization: "Bearer " + token,
          ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
      });
    } catch {
      if (init.signal?.aborted) throw new ProviderError("aborted", "Stopped.");
      throw new ProviderError("network", SAKER_PRO_MESSAGES.network);
    }
    if (!response.ok) {
      const { code, retryAfterSeconds } = await errorBody(response);
      throw sakerProError(response.status, code, retryAfterSeconds);
    }
    return response;
  }

  async function send(request: CompletionRequest, model: string): Promise<{ response: Response; reply: unknown }> {
    const body = { ...anthropicMessagesBody(request), model };
    const response = await call(SAKER_AI_MESSAGES_URL, {
      method: "POST",
      body: JSON.stringify(body),
      ...(request.signal ? { signal: request.signal } : {}),
    });
    let reply: unknown;
    try {
      reply = JSON.parse(await readText(response, MAX_REPLY_BYTES));
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (request.signal?.aborted) throw new ProviderError("aborted", "Stopped.");
      throw new ProviderError("unavailable", SAKER_PRO_MESSAGES.unavailable);
    }
    return { response, reply };
  }

  return {
    id: "saker",
    async complete(request): Promise<ModelTurn> {
      let model = request.model === SAKER_SONNET && now() < sonnetBlockedUntil ? SAKER_HAIKU : request.model;
      let notice: string | undefined;
      let result: { response: Response; reply: unknown };
      try {
        result = await send(request, model);
      } catch (error) {
        const sonnetSpent = error instanceof SakerProError && error.code === "allowance_sonnet_exhausted" && model === SAKER_SONNET;
        if (!sonnetSpent) throw error;
        // Fall back once: the same request on Haiku, which the allowance still covers.
        // The server's retry-after runs to the next UTC month; re-check at least daily.
        const wait = Math.min(error.retryAfterSeconds ?? 3600, 24 * 60 * 60);
        sonnetBlockedUntil = now() + wait * 1000;
        model = SAKER_HAIKU;
        notice = SAKER_PRO_MESSAGES.sonnetFallback;
        result = await send(request, model);
      }
      const turn = messageTurn(result.reply);
      const allowance = allowanceFromHeaders(result.response.headers);
      if (turn.text) request.onText?.(turn.text);
      return {
        ...turn,
        ...(allowance ? { allowance } : {}),
        ...(notice ? { notice } : {}),
      };
    },
    async test(_key, _model, signal) {
      await allowance(signal);
    },
    allowance,
  };

  async function allowance(signal?: AbortSignal): Promise<SakerAllowance> {
    const response = await call(SAKER_AI_ALLOWANCE_URL, { method: "GET", ...(signal ? { signal } : {}) });
    let body: { percent_used?: unknown; tier?: unknown } = {};
    try {
      body = JSON.parse(await readText(response, MAX_ERROR_BYTES)) as typeof body;
    } catch {
      /* Fall back to the headers. */
    }
    const state = allowanceFrom(body.percent_used, body.tier) ?? allowanceFromHeaders(response.headers);
    if (!state) throw new ProviderError("unavailable", SAKER_PRO_MESSAGES.unavailable);
    return state;
  }
}

/** A whole (non-streamed) Anthropic Messages reply as a model turn. */
export function messageTurn(reply: unknown): ModelTurn {
  const message = reply as { type?: unknown; content?: unknown; stop_reason?: unknown } | null;
  if (!message || typeof message !== "object" || message.type !== "message" || !Array.isArray(message.content))
    throw new ProviderError("unavailable", SAKER_PRO_MESSAGES.unavailable);
  // Claude Haiku 5.5 has no server-side refusal fallback (ADR-0009): say so plainly.
  if (message.stop_reason === "refusal") throw new ProviderError("invalid", SAKER_PRO_MESSAGES.refusal);
  let text = "";
  const toolCalls: ToolCall[] = [];
  for (const block of message.content as { type?: unknown; text?: unknown; id?: unknown; name?: unknown; input?: unknown }[]) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") text += block.text;
    if (block.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string")
      toolCalls.push({
        id: block.id,
        name: block.name,
        arguments:
          block.input && typeof block.input === "object" && !Array.isArray(block.input)
            ? block.input
            : parseJsonObject(typeof block.input === "string" ? block.input : ""),
      });
  }
  const stopReason = message.stop_reason;
  return {
    text,
    toolCalls,
    stop:
      stopReason === "max_tokens"
        ? "length"
        : toolCalls.length
          ? "tool_calls"
          : stopReason === "end_turn" || !stopReason
            ? "end"
            : "other",
  };
}

export const sakerProAdapter = createSakerProAdapter();
