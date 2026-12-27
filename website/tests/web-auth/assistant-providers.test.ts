import { afterEach, describe, expect, it, vi } from "vitest";

import { adapterFor, ProviderError, type ChatMessage, type ToolDefinition } from "@/lib/assistant/providers";

function sse(events: unknown[], { done = false }: { done?: boolean } = {}) {
  const lines = events.map((event) => "data: " + (typeof event === "string" ? event : JSON.stringify(event)) + "\n\n");
  if (done) lines.push("data: [DONE]\n\n");
  const encoder = new TextEncoder();
  // Split mid-line to prove the reader buffers partial events.
  const text = lines.join("");
  const chunks = [text.slice(0, 7), text.slice(7, 40), text.slice(40)];
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) if (chunk) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}
function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const tools: ToolDefinition[] = [
  {
    name: "get_weight_history",
    description: "Read-only. Weight entries.",
    parameters: { type: "object", properties: { from: { type: "string" } }, required: ["from"], additionalProperties: false },
  },
];
const history: ChatMessage[] = [
  { role: "user", text: "How is my weight?" },
  { role: "assistant", text: "Let me check.", toolCalls: [{ id: "call_1", name: "get_weight_history", arguments: { from: "2026-11-01T00:00:00Z" } }] },
  { role: "tool", results: [{ callId: "call_1", name: "get_weight_history", content: '{"items":[]}', isError: false }] },
];

function lastRequest(fetchMock: ReturnType<typeof vi.fn>) {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return { url, init, body: JSON.parse(String(init.body ?? "null")), headers: init.headers as Record<string, string> };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("OpenAI adapter", () => {
  it("sends Chat Completions with function tools and replays tool history", async () => {
    const fetchMock = vi.fn(async () => sse([{ choices: [{ delta: { content: "Hi" }, finish_reason: "stop" }] }], { done: true }));
    vi.stubGlobal("fetch", fetchMock);
    const deltas: string[] = [];
    const turn = await adapterFor("openai").complete({
      key: "sk-test-key-123",
      model: "gpt-6-luna",
      system: "SYSTEM",
      messages: history,
      tools,
      onText: (delta) => deltas.push(delta),
    });
    const { url, init, body, headers } = lastRequest(fetchMock);
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(init.credentials).toBe("omit");
    expect(headers.Authorization).toBe("Bearer sk-test-key-123");
    expect(body.stream).toBe(true);
    expect(body.reasoning_effort).toBe("none");
    expect(body.messages).toEqual([
      { role: "system", content: "SYSTEM" },
      { role: "user", content: "How is my weight?" },
      {
        role: "assistant",
        content: "Let me check.",
        tool_calls: [
          { id: "call_1", type: "function", function: { name: "get_weight_history", arguments: '{"from":"2026-11-01T00:00:00Z"}' } },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: '{"items":[]}' },
    ]);
    expect(body.tools).toEqual([
      { type: "function", function: { name: "get_weight_history", description: "Read-only. Weight entries.", parameters: tools[0]!.parameters } },
    ]);
    expect(turn).toEqual({ text: "Hi", toolCalls: [], stop: "end" });
    expect(deltas).toEqual(["Hi"]);
  });

  it("assembles streamed tool-call fragments in index order", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sse(
          [
            { choices: [{ delta: { tool_calls: [{ index: 1, id: "call_b", function: { name: "list_workouts", arguments: "" } }] } }] },
            { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_a", function: { name: "get_weight", arguments: '{"fr' } }] } }] },
            { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "_history", arguments: 'om":"x"}' } }] } }] },
            { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
          ],
          { done: true },
        ),
      ),
    );
    const turn = await adapterFor("openai").complete({ key: "sk-test-key-123", model: "m", system: "s", messages: [], tools });
    expect(turn.stop).toBe("tool_calls");
    expect(turn.toolCalls).toEqual([
      { id: "call_a", name: "get_weight_history", arguments: { from: "x" } },
      { id: "call_b", name: "list_workouts", arguments: {} },
    ]);
  });

  it("maps a rejected key to an auth error without echoing it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(401, { error: { message: "Incorrect API key provided: sk-test-key-123" } })));
    const error = await adapterFor("openai")
      .complete({ key: "sk-test-key-123", model: "m", system: "s", messages: [], tools: [] })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe("auth");
    expect((error as Error).message).not.toContain("sk-test");
  });

  it("tests a key against the chosen model", async () => {
    const fetchMock = vi.fn(async () => json(200, { id: "gpt-6-luna" }));
    vi.stubGlobal("fetch", fetchMock);
    await adapterFor("openai").test("sk-test-key-123", "gpt-6-luna");
    expect(lastRequest(fetchMock).url).toBe("https://api.openai.com/v1/models/gpt-6-luna");
    expect(lastRequest(fetchMock).init.method).toBe("GET");
  });
});

describe("Anthropic adapter", () => {
  it("sends Messages with tools and the direct-browser-access header", async () => {
    const fetchMock = vi.fn(async () =>
      sse([
        { type: "message_start", message: {} },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Checking" } },
        { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "get_weight_history", input: {} } },
        { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"from":' } },
        { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '"2026-11-01T00:00:00Z"}' } },
        { type: "content_block_stop", index: 1 },
        { type: "message_delta", delta: { stop_reason: "tool_use" } },
        { type: "message_stop" },
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);
    const turn = await adapterFor("anthropic").complete({
      key: "sk-ant-test-123",
      model: "claude-sonnet-5-5",
      system: "SYSTEM",
      messages: history,
      tools,
    });
    const { url, body, headers } = lastRequest(fetchMock);
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(headers["x-api-key"]).toBe("sk-ant-test-123");
    expect(headers["anthropic-dangerous-direct-browser-access"]).toBe("true");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    expect(body.system).toEqual([{ type: "text", text: "SYSTEM", cache_control: { type: "ephemeral" } }]);
    expect(body.cache_control).toEqual({ type: "ephemeral" });
    expect(body.tools).toEqual([{ name: "get_weight_history", description: "Read-only. Weight entries.", input_schema: tools[0]!.parameters }]);
    expect(body.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "How is my weight?" }] },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Let me check." },
          { type: "tool_use", id: "call_1", name: "get_weight_history", input: { from: "2026-11-01T00:00:00Z" } },
        ],
      },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: '{"items":[]}' }] },
    ]);
    expect(turn).toEqual({
      text: "Checking",
      toolCalls: [{ id: "toolu_1", name: "get_weight_history", arguments: { from: "2026-11-01T00:00:00Z" } }],
      stop: "tool_calls",
    });
  });

  it("merges consecutive user turns so roles alternate", async () => {
    const fetchMock = vi.fn(async () => sse([{ type: "message_delta", delta: { stop_reason: "end_turn" } }, { type: "message_stop" }]));
    vi.stubGlobal("fetch", fetchMock);
    await adapterFor("anthropic").complete({
      key: "sk-ant-test-123",
      model: "m",
      system: "s",
      messages: [...history, { role: "user", text: "[Approval card] I approved it." }, { role: "user", text: "Thanks" }],
      tools: [],
    });
    const messages = lastRequest(fetchMock).body.messages as { role: string; content: unknown[] }[];
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
    expect(messages[2]!.content).toHaveLength(3);
  });

  it("reports a tool call cut off at max_tokens as length, with room for a program", async () => {
    const fetchMock = vi.fn(async () =>
      sse([
        { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_1", name: "propose_changes" } },
        { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"changes":[{"domain":"prog' } },
        { type: "message_delta", delta: { stop_reason: "max_tokens" } },
        { type: "message_stop" },
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);
    const turn = await adapterFor("anthropic").complete({ key: "sk-ant-test-123", model: "m", system: "s", messages: [], tools: [] });
    expect(turn.stop).toBe("length");
    expect(lastRequest(fetchMock).body.max_tokens).toBeGreaterThanOrEqual(8192);
  });

  it("reports a mid-stream overload as unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => sse([{ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }])));
    await expect(
      adapterFor("anthropic").complete({ key: "sk-ant-test-123", model: "m", system: "s", messages: [], tools: [] }),
    ).rejects.toMatchObject({ kind: "unavailable" });
  });
});

describe("Gemini adapter", () => {
  it("sends generateContent with functionDeclarations, key in a header", async () => {
    const fetchMock = vi.fn(async () =>
      sse([
        { candidates: [{ content: { role: "model", parts: [{ text: "Looking" }] } }] },
        {
          candidates: [
            {
              content: {
                role: "model",
                parts: [{ functionCall: { name: "get_weight_history", args: { from: "2026-11-01T00:00:00Z" } }, thoughtSignature: "sig-1" }],
              },
              finishReason: "STOP",
            },
          ],
        },
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);
    const turn = await adapterFor("gemini").complete({ key: "AIzaTestKey123", model: "gemini-3.8-flash", system: "SYSTEM", messages: [], tools });
    const { url, body, headers } = lastRequest(fetchMock);
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse");
    expect(url).not.toContain("AIza");
    expect(headers["x-goog-api-key"]).toBe("AIzaTestKey123");
    expect(body.systemInstruction).toEqual({ parts: [{ text: "SYSTEM" }] });
    expect(body.generationConfig).toEqual({ thinkingConfig: { thinkingLevel: "low" } });
    expect(body.tools).toEqual([
      { functionDeclarations: [{ name: "get_weight_history", description: "Read-only. Weight entries.", parametersJsonSchema: tools[0]!.parameters }] },
    ]);
    expect(turn.text).toBe("Looking");
    expect(turn.stop).toBe("tool_calls");
    expect(turn.toolCalls).toEqual([
      { id: "gemini_call_0", name: "get_weight_history", arguments: { from: "2026-11-01T00:00:00Z" }, meta: { thoughtSignature: "sig-1" } },
    ]);
  });

  it("echoes thought signatures and returns tool results as functionResponse parts", async () => {
    const fetchMock = vi.fn(async () => sse([{ candidates: [{ content: { parts: [{ text: "Done" }] }, finishReason: "STOP" }] }]));
    vi.stubGlobal("fetch", fetchMock);
    await adapterFor("gemini").complete({
      key: "AIzaTestKey123",
      model: "gemini-3.8-flash",
      system: "s",
      messages: [
        { role: "user", text: "Weight?" },
        { role: "assistant", text: "", toolCalls: [{ id: "gemini_call_0", name: "get_weight_history", arguments: {}, meta: { thoughtSignature: "sig-1" } }] },
        { role: "tool", results: [{ callId: "gemini_call_0", name: "get_weight_history", content: '{"items":[]}', isError: false }] },
      ],
      tools,
    });
    expect(lastRequest(fetchMock).body.contents).toEqual([
      { role: "user", parts: [{ text: "Weight?" }] },
      { role: "model", parts: [{ functionCall: { name: "get_weight_history", args: {} }, thoughtSignature: "sig-1" }] },
      { role: "user", parts: [{ functionResponse: { name: "get_weight_history", response: { result: { items: [] } } } }] },
    ]);
  });

  it("refuses model names that would change the request path", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(adapterFor("gemini").test("AIzaTestKey123", "../../files")).rejects.toMatchObject({ kind: "invalid" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("provider transport errors", () => {
  it("reports network failures and rate limits with safe messages", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    await expect(adapterFor("openai").test("sk-test-key-123", "m")).rejects.toMatchObject({ kind: "network" });
    vi.stubGlobal("fetch", vi.fn(async () => json(429, { error: { message: "quota" } })));
    await expect(adapterFor("anthropic").test("sk-ant-test-123", "m")).rejects.toMatchObject({ kind: "rate_limit" });
    vi.stubGlobal("fetch", vi.fn(async () => json(404, { error: { message: "model not found" } })));
    await expect(adapterFor("gemini").test("AIzaTestKey123", "nope")).rejects.toMatchObject({ kind: "invalid", status: 404 });
  });
});
