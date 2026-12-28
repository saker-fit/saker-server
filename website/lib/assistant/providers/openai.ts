import { parseJsonObject, providerFetch, sseEvents } from "./http";
import { ProviderError, type ChatMessage, type CompletionRequest, type ModelTurn, type ProviderAdapter } from "./types";

const API = "https://api.openai.com/v1";

function headers(key: string) {
  return { Authorization: "Bearer " + key, "Content-Type": "application/json" };
}

export function openAiMessages(system: string, messages: readonly ChatMessage[]) {
  const out: Record<string, unknown>[] = [{ role: "system", content: system }];
  for (const message of messages) {
    if (message.role === "user") out.push({ role: "user", content: message.text });
    else if (message.role === "assistant")
      out.push({
        role: "assistant",
        content: message.text || null,
        ...(message.toolCalls.length
          ? {
              tool_calls: message.toolCalls.map((call) => ({
                id: call.id,
                type: "function",
                function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) },
              })),
            }
          : {}),
      });
    else
      for (const result of message.results)
        out.push({ role: "tool", tool_call_id: result.callId, content: result.content });
  }
  return out;
}

export function openAiRequestBody(request: CompletionRequest) {
  return {
    model: request.model,
    stream: true,
    messages: openAiMessages(request.system, request.messages),
    // Chat Completions refuses function tools on GPT-6 unless reasoning is off.
    ...(request.model.startsWith("gpt-6") ? { reasoning_effort: request.tools.length ? "none" : "low" } : {}),
    ...(request.tools.length
      ? {
          tools: request.tools.map((tool) => ({
            type: "function",
            function: { name: tool.name, description: tool.description, parameters: tool.parameters },
          })),
          tool_choice: "auto",
          parallel_tool_calls: true,
        }
      : {}),
  };
}

export const openAiAdapter: ProviderAdapter = {
  id: "openai",
  async complete(request): Promise<ModelTurn> {
    const response = await providerFetch(API + "/chat/completions", {
      method: "POST",
      headers: headers(request.key),
      body: JSON.stringify(openAiRequestBody(request)),
      ...(request.signal ? { signal: request.signal } : {}),
    });
    let text = "";
    let finish = "";
    const calls = new Map<number, { id: string; name: string; args: string }>();
    for await (const { data } of sseEvents(response, request.signal)) {
      if (data === "[DONE]") break;
      let chunk: {
        error?: { message?: string };
        choices?: {
          delta?: {
            content?: string | null;
            tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[];
          };
          finish_reason?: string | null;
        }[];
      };
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      if (chunk.error) throw new ProviderError("unavailable", "The model provider stopped with an error. Try again.");
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta;
      if (typeof delta?.content === "string" && delta.content) {
        text += delta.content;
        request.onText?.(delta.content);
      }
      for (const part of delta?.tool_calls ?? []) {
        const index = part.index ?? 0;
        const current = calls.get(index) ?? { id: "", name: "", args: "" };
        if (part.id) current.id = part.id;
        if (part.function?.name) current.name += part.function.name;
        if (part.function?.arguments) current.args += part.function.arguments;
        calls.set(index, current);
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    }
    const toolCalls = [...calls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([index, call]) => ({
        id: call.id || "call_" + index,
        name: call.name,
        arguments: parseJsonObject(call.args),
      }));
    return {
      text,
      toolCalls,
      stop: finish === "length" ? "length" : toolCalls.length ? "tool_calls" : finish === "stop" || !finish ? "end" : "other",
    };
  },
  async test(key, model, signal) {
    await providerFetch(API + "/models/" + encodeURIComponent(model), {
      method: "GET",
      headers: { Authorization: "Bearer " + key },
      ...(signal ? { signal } : {}),
    });
  },
};
