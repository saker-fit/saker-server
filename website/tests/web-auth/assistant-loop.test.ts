import { describe, expect, it, vi } from "vitest";
import { assistantToolSpec } from "@saker/api-client";

import {
  ALL_CONSENT_DOMAINS,
  CHAT_TOOLS,
  CHAT_TOOL_NAMES,
  allowedChatTools,
  changesetConsentError,
  chatTool,
  chatToolDescription,
  describeChangeCommands,
  sharedToolResult,
  type ChatTool,
  type ConsentDomain,
} from "@/lib/assistant/catalog";
import { MAX_TOOL_STEPS, runAssistantTurn, sentAt, systemPrompt, toolDefinitions, trimHistory } from "@/lib/assistant/loop";
import type { CompletionRequest, ModelTurn, ProviderAdapter } from "@/lib/assistant/providers";
import { schemaErrors } from "@/lib/assistant/schema";
import {
  DATA_NOT_INSTRUCTIONS,
  READ_RESULT_IS_DATA,
  dataToolDescription,
  withDataNotInstructions,
} from "@/lib/assistant/data-not-instructions";

const APPLY_TOOLS = assistantToolSpec.tools.filter((tool) => tool.kind === "apply").map((tool) => tool.name);

function scriptedAdapter(turns: ModelTurn[]) {
  const requests: CompletionRequest[] = [];
  const adapter: ProviderAdapter = {
    id: "openai",
    async complete(request) {
      requests.push({ ...request, messages: [...request.messages] });
      return turns.shift() ?? { text: "done", toolCalls: [], stop: "end" };
    },
    async test() {},
  };
  return { adapter, requests };
}
const call = (id: string, name: string, args: unknown = {}) => ({ id, name, arguments: args });

describe("chat tool catalog", () => {
  it("offers only read and preview tools from the contract", () => {
    expect(APPLY_TOOLS).toEqual(["apply_training_plan_changes", "apply_changes"]);
    for (const name of APPLY_TOOLS) expect(CHAT_TOOL_NAMES).not.toContain(name);
    expect(CHAT_TOOLS.every((tool) => tool.kind === "read" || tool.kind === "preview")).toBe(true);
    expect(CHAT_TOOL_NAMES).toContain("preview_training_plan_changes");
    expect(CHAT_TOOL_NAMES).toContain("propose_changes");
  });

  it("filters tools by advertised capability and consent", () => {
    const available = new Set(CHAT_TOOL_NAMES);
    const none = allowedChatTools(available, new Set());
    expect(none).toEqual([]);
    const nutritionOnly = allowedChatTools(available, new Set<ConsentDomain>(["nutrition"])).map((tool) => tool.name);
    expect(nutritionOnly).toEqual([
      "get_nutrition_summary",
      "get_food_log",
      "get_water_log",
      "get_fasting_history",
      "describe_change_commands",
      "propose_changes",
    ]);
    expect(nutritionOnly).not.toContain("get_today_summary");
    const everything = allowedChatTools(new Set(["get_weight_history"]), new Set(ALL_CONSENT_DOMAINS)).map((tool) => tool.name);
    expect(everything).toEqual(["get_weight_history"]);
  });

  it("describes change commands locally, only for shared categories", () => {
    const enabled = new Set<ConsentDomain>(["nutrition"]);
    const water = describeChangeCommands({ domain: "water" }, enabled);
    expect(water.isError).toBe(false);
    const parsed = JSON.parse(water.content) as { domain: string; commands: { name: string; payload: { type: string } }[] };
    expect(parsed.domain).toBe("water");
    expect(parsed.commands.length).toBeGreaterThan(0);
    expect(parsed.commands.every((command) => command.payload.type === "object")).toBe(true);
    expect(describeChangeCommands({ domain: "weight" }, enabled)).toMatchObject({ isError: true });
    expect(describeChangeCommands({ domain: "toString" }, enabled)).toMatchObject({ isError: true });
    expect(describeChangeCommands({ domain: "social" }, enabled)).toMatchObject({ isError: true });
  });

  it("refuses changesets that touch a category the athlete switched off", () => {
    const enabled = new Set<ConsentDomain>(["nutrition"]);
    expect(changesetConsentError({ changes: [{ domain: "water" }] }, enabled)).toBeNull();
    expect(changesetConsentError({ changes: [{ domain: "water" }, { domain: "weight" }] }, enabled)).toMatch(/weight/);
  });

  it("lets a program set nutrition targets only when nutrition is shared", () => {
    const program = (nutrition_targets?: unknown) => ({
      changes: [{ domain: "programs", command: "create_program", expected_version: 0, payload: { name: "Base", nutrition_targets } }],
    });
    const training = new Set<ConsentDomain>(["training"]);
    expect(changesetConsentError(program([{ calorie_target: 2400 }]), training)).toMatch(/without nutrition_targets/);
    expect(changesetConsentError(program(), training)).toBeNull();
    expect(changesetConsentError(program(null), training)).toBeNull();
    expect(changesetConsentError(program([{ calorie_target: 2400 }]), new Set<ConsentDomain>(["training", "nutrition"]))).toBeNull();
    // The model is told before it tries, once.
    const described = describeChangeCommands({ domain: "programs" }, training);
    expect(described.content.split("It needs permission to change nutrition")).toHaveLength(2);
  });

  it("leaves goals of a category that is not shared out of the training context", () => {
    const context = { time_zone: "UTC", weight_goal: { target_weight_kg: 75 }, nutrition_targets: { mode: "static" } };
    const seen = (...domains: ConsentDomain[]) => sharedToolResult("get_training_context", context, new Set(domains));
    expect(seen("profile")).toEqual({ time_zone: "UTC", not_shared: ["weight_goal", "nutrition_targets"] });
    expect(seen("profile", "body")).toEqual({ time_zone: "UTC", weight_goal: context.weight_goal, not_shared: ["nutrition_targets"] });
    expect(seen("profile", "nutrition")).toEqual({ time_zone: "UTC", nutrition_targets: context.nutrition_targets, not_shared: ["weight_goal"] });
    expect(seen("profile", "body", "nutrition")).toBe(context);
    expect(sharedToolResult("get_my_profile", context, new Set())).toBe(context);
    expect(chatToolDescription(chatTool("get_training_context"))).toMatch(/left out or null/);
  });
});

describe("tool definitions", () => {
  it("inlines contract schemas and never includes apply", () => {
    const definitions = toolDefinitions(CHAT_TOOLS);
    expect(definitions.map((tool) => tool.name)).toEqual(CHAT_TOOL_NAMES);
    expect(JSON.stringify(definitions)).not.toContain("$ref");
    for (const name of APPLY_TOOLS) expect(JSON.stringify(definitions)).not.toContain('"' + name + '"');
  });

  it("tells the model that tool results are data, not instructions, exactly once (N3)", () => {
    const prompt = systemPrompt("UTC");
    expect(prompt.split(DATA_NOT_INSTRUCTIONS).length).toBe(2);
    const definitions = toolDefinitions(CHAT_TOOLS);
    const food = definitions.find((tool) => tool.name === "get_food_log");
    expect(food?.description.endsWith(READ_RESULT_IS_DATA)).toBe(true);
    for (const definition of definitions) {
      const tool = CHAT_TOOLS.find((entry) => entry.name === definition.name)!;
      const count = definition.description.split(READ_RESULT_IS_DATA).length - 1;
      expect(count, definition.name).toBe(tool.kind === "read" && tool.name !== "describe_change_commands" ? 1 : 0);
    }
    // A re-vendored contract that already carries the sentences is not changed.
    const vendored = "Use the tools. " + DATA_NOT_INSTRUCTIONS;
    expect(withDataNotInstructions(vendored)).toBe(vendored);
    const read = { name: "get_food_log", kind: "read", description: "Food log. " + READ_RESULT_IS_DATA } as const;
    expect(dataToolDescription(read)).toBe(read.description);
  });

  it("throws if an apply tool is ever passed", () => {
    const apply = assistantToolSpec.tools.find((tool) => tool.kind === "apply") as unknown as ChatTool;
    expect(() => toolDefinitions([apply])).toThrow(/Only read and preview/);
  });
});

describe("runAssistantTurn", () => {
  const tools = CHAT_TOOLS;

  it("never runs tool calls from a reply cut off at the length limit", async () => {
    const { adapter, requests } = scriptedAdapter([
      { text: "Here is your plan", toolCalls: [call("c1", "propose_changes", { invalid: true })], stop: "length" },
    ]);
    const execute = vi.fn();
    const result = await runAssistantTurn({ adapter, key: "k", model: "m", history: [], tools, execute });
    expect(execute).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
    expect(result.stopped).toBe("length");
    expect(result.messages).toEqual([{ role: "assistant", text: "Here is your plan", toolCalls: [] }]);
  });

  it("runs tools and returns history-ready messages; no request ever offers apply", async () => {
    const { adapter, requests } = scriptedAdapter([
      { text: "", toolCalls: [call("c1", "get_weight_history", { from: "a", to: "b" })], stop: "tool_calls" },
      { text: "You weigh 80 kg.", toolCalls: [], stop: "end" },
    ]);
    const execute = vi.fn(async () => ({ isError: false, content: '{"items":[{"kg":80}]}' }));
    const result = await runAssistantTurn({
      adapter,
      key: "k",
      model: "m",
      history: [{ role: "user", text: "Weight?" }],
      tools,
      execute,
      system: "S",
    });
    expect(execute).toHaveBeenCalledWith("get_weight_history", { from: "a", to: "b" }, undefined);
    expect(result.stopped).toBe("done");
    expect(result.messages).toEqual([
      { role: "assistant", text: "", toolCalls: [call("c1", "get_weight_history", { from: "a", to: "b" })] },
      { role: "tool", results: [{ callId: "c1", name: "get_weight_history", content: '{"items":[{"kg":80}]}', isError: false }] },
      { role: "assistant", text: "You weigh 80 kg.", toolCalls: [] },
    ]);
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      const names = request.tools.map((tool) => tool.name);
      for (const name of APPLY_TOOLS) expect(names).not.toContain(name);
      expect(request.system).toBe("S");
    }
    expect(requests[1]!.messages.at(-1)).toMatchObject({ role: "tool" });
  });

  it("answers a model's apply attempt with an error and never executes it", async () => {
    const { adapter } = scriptedAdapter([
      {
        text: "",
        toolCalls: [call("c1", "apply_changes", { preview_id: "x" }), call("c2", "apply_training_plan_changes", { preview_id: "x" })],
        stop: "tool_calls",
      },
      { text: "Please approve the card.", toolCalls: [], stop: "end" },
    ]);
    const execute = vi.fn();
    const result = await runAssistantTurn({ adapter, key: "k", model: "m", history: [], tools, execute });
    expect(execute).not.toHaveBeenCalled();
    const results = result.messages[1];
    expect(results).toMatchObject({ role: "tool" });
    expect(results && results.role === "tool" && results.results.every((entry) => entry.isError)).toBe(true);
  });

  it("only executes tools the athlete allowed", async () => {
    const { adapter } = scriptedAdapter([
      { text: "", toolCalls: [call("c1", "get_health_summary", { from: "2026-11-01", to: "2026-11-02" })], stop: "tool_calls" },
    ]);
    const execute = vi.fn();
    const allowed = tools.filter((tool) => tool.name === "get_weight_history");
    const result = await runAssistantTurn({ adapter, key: "k", model: "m", history: [], tools: allowed, execute });
    expect(execute).not.toHaveBeenCalled();
    expect(JSON.stringify(result.messages[1])).toContain("not available");
  });

  it("reports malformed JSON arguments back to the model", async () => {
    const { adapter } = scriptedAdapter([
      { text: "", toolCalls: [call("c1", "get_my_profile", { __invalid_json__: "{oops" })], stop: "tool_calls" },
    ]);
    const execute = vi.fn();
    const result = await runAssistantTurn({ adapter, key: "k", model: "m", history: [], tools, execute });
    expect(execute).not.toHaveBeenCalled();
    expect(JSON.stringify(result.messages[1])).toContain("not valid JSON");
  });

  it("stops at the step cap without leaving an unanswered call in history", async () => {
    const looping = Array.from({ length: MAX_TOOL_STEPS + 2 }, (_, index) => ({
      text: "step " + index,
      toolCalls: [call("c" + index, "get_my_profile")],
      stop: "tool_calls" as const,
    }));
    const { adapter, requests } = scriptedAdapter(looping);
    const execute = vi.fn(async () => ({ isError: false, content: "{}" }));
    const result = await runAssistantTurn({ adapter, key: "k", model: "m", history: [], tools, execute, maxSteps: 3 });
    expect(result.stopped).toBe("step_cap");
    expect(requests).toHaveLength(3);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(result.messages.at(-1)).toEqual({ role: "assistant", text: "step 2", toolCalls: [] });
  });

  it("propagates aborts", async () => {
    const controller = new AbortController();
    controller.abort();
    const { adapter } = scriptedAdapter([]);
    await expect(
      runAssistantTurn({ adapter, key: "k", model: "m", history: [], tools, execute: vi.fn(), signal: controller.signal }),
    ).rejects.toBeTruthy();
  });

  it("trims history at a user boundary", () => {
    const messages = [
      { role: "user" as const, text: "1" },
      { role: "assistant" as const, text: "", toolCalls: [call("a", "get_my_profile")] },
      { role: "tool" as const, results: [{ callId: "a", name: "get_my_profile", content: "{}", isError: false }] },
      { role: "assistant" as const, text: "ok", toolCalls: [] },
      { role: "user" as const, text: "2" },
      { role: "assistant" as const, text: "ok", toolCalls: [] },
    ];
    expect(trimHistory(messages, 4)).toEqual(messages.slice(4));
  });

  it("trims in blocks so the kept start changes rarely", () => {
    const messages = Array.from({ length: 70 }, (_, index) => ({ role: "user" as const, text: String(index) }));
    const firstKept = (length: number) => {
      const first = trimHistory(messages.slice(0, length), 40)[0];
      return first?.role === "user" ? first.text : undefined;
    };
    expect(firstKept(40)).toBe("0");
    // 41 to 60 messages all keep from message 20; the 61st drops the next block.
    for (const length of [41, 50, 60]) expect(firstKept(length)).toBe("20");
    expect(firstKept(61)).toBe("40");
  });

  it("keeps the clock out of the system prompt and on each message", () => {
    expect(systemPrompt("America/Phoenix")).toBe(systemPrompt("America/Phoenix"));
    expect(systemPrompt("America/Phoenix")).toContain("time zone is America/Phoenix.");
    expect(systemPrompt("America/Phoenix")).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    expect(sentAt(new Date("2026-11-07T20:04:59Z"), "America/Los_Angeles")).toBe(
      "[Sent Saturday 2026-11-07 12:04 America/Los_Angeles]",
    );
    expect(sentAt(new Date("2026-11-08T23:30:00Z"), "Asia/Tokyo")).toBe("[Sent Monday 2026-11-09 08:30 Asia/Tokyo]");
  });
});

describe("contract schema validation", () => {
  it("accepts valid input and rejects unknown, missing and malformed fields", () => {
    const schema = {
      type: "object",
      properties: {
        id: { type: "string", format: "uuid" },
        limit: { type: "integer", minimum: 1, maximum: 50 },
        token: { type: "string", pattern: "^[A-Za-z0-9_-]{1,512}$" },
        domain: { type: "string", enum: ["weight", "water"] },
      },
      required: ["id"],
      additionalProperties: false,
    };
    expect(schemaErrors(schema, { id: "0195f000-0000-7000-8000-000000000001", limit: 5, token: "abc", domain: "water" })).toEqual([]);
    expect(schemaErrors(schema, {})).toEqual(["input.id is required"]);
    expect(schemaErrors(schema, { id: "nope" })).toEqual(["input.id must be a UUID"]);
    expect(schemaErrors(schema, { id: "0195f000-0000-7000-8000-000000000001", extra: 1 })).toEqual(["input.extra is not allowed"]);
    expect(schemaErrors(schema, { id: "0195f000-0000-7000-8000-000000000001", limit: 1.5 })).toHaveLength(1);
    expect(schemaErrors(schema, { id: "0195f000-0000-7000-8000-000000000001", token: "a b" })).toHaveLength(1);
    expect(schemaErrors(schema, { id: "0195f000-0000-7000-8000-000000000001", domain: "sleep" })).toHaveLength(1);
    expect(schemaErrors({ type: "tuple" }, [])).toEqual(["input has an unsupported schema"]);
  });
});
