import { providerFetch, sseEvents } from "./http";
import { ProviderError, type ChatMessage, type CompletionRequest, type ModelTurn, type ProviderAdapter, type ToolCall } from "./types";

const API = "https://generativelanguage.googleapis.com/v1beta";
const LOCAL_ID = "gemini_call_";

function modelPath(model: string) {
  // Model IDs are path segments; refuse anything that could change the path.
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(model)) throw new ProviderError("invalid", "Choose a valid Gemini model name in Settings.");
  return API + "/models/" + model;
}
function headers(key: string) {
  // The key travels in a header, never in the URL.
  return { "x-goog-api-key": key, "Content-Type": "application/json" };
}

type Part = Record<string, unknown>;

export function geminiContents(messages: readonly ChatMessage[]) {
  const out: { role: "user" | "model"; parts: Part[] }[] = [];
  const push = (role: "user" | "model", parts: Part[]) => {
    const last = out.at(-1);
    if (last && last.role === role) last.parts.push(...parts);
    else out.push({ role, parts });
  };
  for (const message of messages) {
    if (message.role === "user") push("user", [{ text: message.text }]);
    else if (message.role === "assistant")
      push("model", [
        ...(message.text ? [{ text: message.text }] : []),
        ...message.toolCalls.map((call) => ({
          functionCall: { name: call.name, args: call.arguments ?? {}, ...(call.meta?.geminiId ? { id: call.meta.geminiId } : {}) },
          ...(call.meta?.thoughtSignature ? { thoughtSignature: call.meta.thoughtSignature } : {}),
        })),
      ]);
    else
      push(
        "user",
        message.results.map((result) => {
          let response: unknown;
          try {
            response = JSON.parse(result.content);
          } catch {
            response = result.content;
          }
          return {
            functionResponse: {
              name: result.name,
              // Locally minted IDs are ours; only echo IDs Gemini issued.
              ...(result.callId.startsWith(LOCAL_ID) ? {} : { id: result.callId }),
              response: result.isError ? { error: result.content } : { result: response },
            },
          };
        }),
      );
  }
  return out.filter((content) => content.parts.length > 0);
}

export function geminiRequestBody(request: CompletionRequest) {
  return {
    systemInstruction: { parts: [{ text: request.system }] },
    contents: geminiContents(request.messages),
    ...(request.model.startsWith("gemini-3") ? { generationConfig: { thinkingConfig: { thinkingLevel: "low" } } } : {}),
    ...(request.tools.length
      ? {
          tools: [
            {
              functionDeclarations: request.tools.map((tool) => ({
                name: tool.name,
                description: tool.description,
                parametersJsonSchema: tool.parameters,
              })),
            },
          ],
          toolConfig: { functionCallingConfig: { mode: "AUTO" } },
        }
      : {}),
  };
}

export const geminiAdapter: ProviderAdapter = {
  id: "gemini",
  async complete(request): Promise<ModelTurn> {
    const response = await providerFetch(modelPath(request.model) + ":streamGenerateContent?alt=sse", {
      method: "POST",
      headers: headers(request.key),
      body: JSON.stringify(geminiRequestBody(request)),
      ...(request.signal ? { signal: request.signal } : {}),
    });
    let text = "";
    let finish = "";
    const toolCalls: ToolCall[] = [];
    for await (const { data } of sseEvents(response, request.signal)) {
      let chunk: {
        error?: unknown;
        promptFeedback?: { blockReason?: string };
        candidates?: {
          content?: {
            parts?: {
              text?: string;
              thought?: boolean;
              thoughtSignature?: string;
              functionCall?: { name?: string; args?: unknown; id?: string };
            }[];
          };
          finishReason?: string;
        }[];
      };
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      if (chunk.error) throw new ProviderError("unavailable", "The model provider stopped with an error. Try again.");
      if (chunk.promptFeedback?.blockReason)
        throw new ProviderError("invalid", "Gemini declined to answer this request (" + chunk.promptFeedback.blockReason.slice(0, 40) + ").");
      const candidate = chunk.candidates?.[0];
      for (const part of candidate?.content?.parts ?? []) {
        if (part.functionCall?.name) {
          const meta: Record<string, string> = {};
          if (typeof part.thoughtSignature === "string") meta.thoughtSignature = part.thoughtSignature;
          if (typeof part.functionCall.id === "string") meta.geminiId = part.functionCall.id;
          toolCalls.push({
            id: part.functionCall.id ?? LOCAL_ID + toolCalls.length,
            name: part.functionCall.name,
            arguments: part.functionCall.args ?? {},
            ...(Object.keys(meta).length ? { meta } : {}),
          });
        } else if (typeof part.text === "string" && part.text && !part.thought) {
          text += part.text;
          request.onText?.(part.text);
        }
      }
      if (candidate?.finishReason) finish = candidate.finishReason;
    }
    return {
      text,
      toolCalls,
      stop: finish === "MAX_TOKENS" ? "length" : toolCalls.length ? "tool_calls" : finish === "STOP" || !finish ? "end" : "other",
    };
  },
  async test(key, model, signal) {
    await providerFetch(modelPath(model), {
      method: "GET",
      headers: { "x-goog-api-key": key },
      ...(signal ? { signal } : {}),
    });
  },
};
