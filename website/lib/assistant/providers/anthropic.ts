import { parseJsonObject, providerFetch, sseEvents } from "./http";
import { ProviderError, type ChatMessage, type CompletionRequest, type ModelTurn, type ProviderAdapter } from "./types";

const API = "https://api.anthropic.com/v1";
// Room for a whole create_program tool call; the Saker app uses the same budget.
const MAX_TOKENS = 8192;

function headers(key: string) {
  return {
    "x-api-key": key,
    "anthropic-version": "2023-06-01",
    // The athlete's own key calls Anthropic straight from their browser.
    "anthropic-dangerous-direct-browser-access": "true",
    "content-type": "application/json",
  };
}

export function anthropicMessages(messages: readonly ChatMessage[]) {
  const out: { role: "user" | "assistant"; content: Record<string, unknown>[] }[] = [];
  const push = (role: "user" | "assistant", blocks: Record<string, unknown>[]) => {
    const last = out.at(-1);
    // Messages must alternate; merge consecutive same-role turns.
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const message of messages) {
    if (message.role === "user") push("user", [{ type: "text", text: message.text }]);
    else if (message.role === "assistant")
      push("assistant", [
        ...(message.text ? [{ type: "text", text: message.text }] : []),
        ...message.toolCalls.map((call) => ({ type: "tool_use", id: call.id, name: call.name, input: call.arguments ?? {} })),
      ]);
    else
      push(
        "user",
        message.results.map((result) => ({
          type: "tool_result",
          tool_use_id: result.callId,
          content: result.content,
          ...(result.isError ? { is_error: true } : {}),
        })),
      );
  }
  return out.filter((message) => message.content.length > 0);
}

/**
 * The Messages request body without transport options: exactly the fields the
 * Saker API's built-in AI route accepts (model, max_tokens, cache_control,
 * system, messages, tools). Never add temperature, metadata or stream here.
 */
export function anthropicMessagesBody(request: CompletionRequest) {
  return {
    model: request.model,
    max_tokens: MAX_TOKENS,
    // Tools and the system prompt stay the same for a whole chat: the marker
    // caches both. The top-level marker caches the growing history.
    cache_control: { type: "ephemeral" },
    system: [{ type: "text", text: request.system, cache_control: { type: "ephemeral" } }],
    messages: anthropicMessages(request.messages),
    ...(request.tools.length
      ? {
          tools: request.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            input_schema: tool.parameters,
          })),
        }
      : {}),
  };
}

export function anthropicRequestBody(request: CompletionRequest) {
  return { ...anthropicMessagesBody(request), stream: true };
}

export const anthropicAdapter: ProviderAdapter = {
  id: "anthropic",
  async complete(request): Promise<ModelTurn> {
    const response = await providerFetch(API + "/messages", {
      method: "POST",
      headers: headers(request.key),
      body: JSON.stringify(anthropicRequestBody(request)),
      ...(request.signal ? { signal: request.signal } : {}),
    });
    let text = "";
    let stopReason = "";
    const blocks = new Map<number, { type: string; id: string; name: string; json: string }>();
    for await (const { data } of sseEvents(response, request.signal)) {
      let event: {
        type?: string;
        index?: number;
        content_block?: { type?: string; id?: string; name?: string };
        delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: string };
        error?: { type?: string };
      };
      try {
        event = JSON.parse(data);
      } catch {
        continue;
      }
      if (event.type === "error") {
        const overloaded = event.error?.type === "overloaded_error";
        throw new ProviderError("unavailable", overloaded ? "Anthropic is overloaded right now. Try again shortly." : "The model provider stopped with an error. Try again.");
      }
      if (event.type === "content_block_start" && typeof event.index === "number")
        blocks.set(event.index, {
          type: event.content_block?.type ?? "",
          id: event.content_block?.id ?? "",
          name: event.content_block?.name ?? "",
          json: "",
        });
      if (event.type === "content_block_delta" && typeof event.index === "number") {
        if (event.delta?.type === "text_delta" && event.delta.text) {
          text += event.delta.text;
          request.onText?.(event.delta.text);
        }
        if (event.delta?.type === "input_json_delta" && event.delta.partial_json) {
          const block = blocks.get(event.index);
          if (block) block.json += event.delta.partial_json;
        }
      }
      if (event.type === "message_delta" && event.delta?.stop_reason) stopReason = event.delta.stop_reason;
      if (event.type === "message_stop") break;
    }
    const toolCalls = [...blocks.entries()]
      .sort(([a], [b]) => a - b)
      .filter(([, block]) => block.type === "tool_use")
      .map(([, block]) => ({ id: block.id, name: block.name, arguments: parseJsonObject(block.json) }));
    return {
      text,
      toolCalls,
      stop: stopReason === "max_tokens" ? "length" : toolCalls.length ? "tool_calls" : stopReason === "end_turn" || !stopReason ? "end" : "other",
    };
  },
  async test(key, model, signal) {
    const { "content-type": _contentType, ...rest } = headers(key);
    await providerFetch(API + "/models/" + encodeURIComponent(model), {
      method: "GET",
      headers: rest,
      ...(signal ? { signal } : {}),
    });
  },
};
