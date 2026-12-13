import { sakerProEnabled } from "../saker-pro";
import { SELF_HOSTED } from "../../self-hosted.mjs";

/** A provider the athlete reaches with their own key, straight from the browser. */
export type KeyProviderId = "openai" | "anthropic" | "gemini";
/** "saker" is Saker Pro's built-in AI: no key, the Saker API calls Anthropic. */
export type ProviderId = KeyProviderId | "saker";

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
export interface ToolCall {
  id: string;
  name: string;
  arguments: unknown;
  /** Opaque provider data that must be echoed back (Gemini thought signatures). */
  meta?: Record<string, string>;
}
export interface ToolResult {
  callId: string;
  name: string;
  content: string;
  isError: boolean;
}
export type ChatMessage =
  | { role: "user"; text: string }
  | { role: "assistant"; text: string; toolCalls: ToolCall[] }
  | { role: "tool"; results: ToolResult[] };

export interface CompletionRequest {
  key: string;
  model: string;
  system: string;
  messages: readonly ChatMessage[];
  tools: readonly ToolDefinition[];
  signal?: AbortSignal;
  onText?: (delta: string) => void;
}
/** The server's view of the Saker Pro monthly AI allowance (Saker-AI-Allowance headers). */
export interface SakerAllowance {
  /** Percent of this month's allowance used, 0 to 100. */
  percentUsed: number;
  tier: "full" | "haiku_only" | "daily" | "exhausted";
}
export interface ModelTurn {
  text: string;
  toolCalls: ToolCall[];
  stop: "end" | "tool_calls" | "length" | "other";
  /** Saker Pro only: the allowance after this reply. */
  allowance?: SakerAllowance;
  /** Saker Pro only: something the athlete should know about this reply (e.g. a model fallback). */
  notice?: string;
}
export interface ProviderAdapter {
  readonly id: ProviderId;
  complete(request: CompletionRequest): Promise<ModelTurn>;
  /** Verifies the key can use the model without spending tokens. */
  test(key: string, model: string, signal?: AbortSignal): Promise<void>;
}

export type ProviderErrorKind =
  | "auth"
  | "rate_limit"
  | "invalid"
  | "unavailable"
  | "network"
  | "aborted"
  /** Saker Pro only: the account has no Saker Pro subscription. */
  | "pro_required";
export class ProviderError extends Error {
  public constructor(
    public readonly kind: ProviderErrorKind,
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  defaultModel: string;
  models: readonly string[];
  keyHint: string;
  /** True for Saker Pro: no key, and requests go through Saker to Anthropic. */
  hosted?: boolean;
}

/** The bring-your-own-key providers. */
export const PROVIDERS: readonly (ProviderInfo & { id: KeyProviderId })[] = [
  {
    id: "openai",
    label: "OpenAI",
    defaultModel: "gpt-5-mini",
    models: ["gpt-5-mini", "gpt-5", "gpt-4.1"],
    keyHint: "sk-…",
  },
  {
    id: "anthropic",
    label: "Anthropic",
    defaultModel: "claude-sonnet-5-5",
    models: ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"],
    keyHint: "sk-ant-…",
  },
  {
    id: "gemini",
    label: "Google Gemini",
    defaultModel: "gemini-2.5-flash",
    models: ["gemini-2.5-flash", "gemini-2.5-pro"],
    keyHint: "AIza…",
  },
];
/**
 * Saker Pro's built-in AI (ADR-0009): Claude Haiku 5.5 by default, Claude
 * Sonnet 5.5 for deeper answers. These are the only models the Saker API accepts.
 */
export const SAKER_PRO_PROVIDER: ProviderInfo & { id: "saker" } = {
  id: "saker",
  // On a self-hosted server the built-in AI is the operator's, with their own key.
  label: SELF_HOSTED ? "Built-in AI (this server)" : "Saker Pro (built-in)",
  defaultModel: "claude-haiku-5-5",
  models: ["claude-haiku-5-5", "claude-sonnet-5-5"],
  keyHint: "",
  hosted: true,
};

/** Every provider this site offers: Saker Pro first when NEXT_PUBLIC_SAKER_PRO_ENABLED is on. */
export function availableProviders(): readonly ProviderInfo[] {
  return sakerProEnabled() ? [SAKER_PRO_PROVIDER, ...PROVIDERS] : PROVIDERS;
}
export function providerInfo(id: ProviderId): ProviderInfo {
  if (id === "saker") return SAKER_PRO_PROVIDER;
  return PROVIDERS.find((provider) => provider.id === id) ?? PROVIDERS[0]!;
}
/** With the Saker Pro flag off, "saker" is not a provider: a stored choice of it reads as nothing set. */
export function isProviderId(value: unknown): value is ProviderId {
  if (value === "saker") return sakerProEnabled();
  return PROVIDERS.some((provider) => provider.id === value);
}
export function isHostedProvider(id: ProviderId | null | undefined): id is "saker" {
  return id === "saker";
}
