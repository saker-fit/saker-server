import { anthropicAdapter } from "./anthropic";
import { geminiAdapter } from "./gemini";
import { openAiAdapter } from "./openai";
import { sakerProAdapter } from "./saker";
import type { ProviderAdapter, ProviderId } from "./types";

const adapters: Record<ProviderId, ProviderAdapter> = {
  openai: openAiAdapter,
  anthropic: anthropicAdapter,
  gemini: geminiAdapter,
  saker: sakerProAdapter,
};
export function adapterFor(id: ProviderId): ProviderAdapter {
  return adapters[id];
}
export * from "./types";
export { sakerProAdapter, SakerProError, SAKER_PRO_MESSAGES } from "./saker";
