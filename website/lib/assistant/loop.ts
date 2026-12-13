import {
  ASSISTANT_INSTRUCTIONS,
  chatToolDescription,
  chatToolInputSchema,
  isChatToolName,
  type ChatTool,
  type ChatToolName,
} from "./catalog";
import type {
  ChatMessage,
  ModelTurn,
  ProviderAdapter,
  ToolCall,
  ToolDefinition,
  ToolResult,
} from "./providers/types";

export const MAX_TOOL_STEPS = 8;
const MAX_HISTORY_MESSAGES = 40;
const MAX_CALLS_PER_STEP = 6;

export interface ToolOutcome {
  /** Text the model sees. */
  content: string;
  isError: boolean;
}
export type ToolExecutor = (name: ChatToolName, input: unknown, signal?: AbortSignal) => Promise<ToolOutcome>;

/**
 * Model tool definitions for the allowed chat tools. Throws if anything other
 * than a read or preview tool is passed: apply never reaches a model.
 */
export function toolDefinitions(tools: readonly ChatTool[]): ToolDefinition[] {
  return tools.map((tool) => {
    if (!isChatToolName(tool.name) || (tool.kind !== "read" && tool.kind !== "preview"))
      throw new Error("Only read and preview tools can be offered to a model");
    return { name: tool.name, description: chatToolDescription(tool), parameters: chatToolInputSchema(tool.name) };
  });
}

export function browserTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * The same for a whole chat, so providers can cache it: the clock travels
 * with each athlete message instead (see {@link sentAt}).
 */
export function systemPrompt(timeZone = browserTimeZone()) {
  return [
    ASSISTANT_INSTRUCTIONS,
    "You are chatting on the Saker website. When a preview tool succeeds, the athlete sees an approval card with every before/after value and taps Approve or Decline there; tell them to review it rather than repeating every value.",
    "The athlete's browser time zone is " +
      timeZone +
      ". Each of their messages starts with the local date, weekday and time it was sent; the latest one is now.",
  ].join("\n\n");
}

/** "[Sent Saturday 2026-11-07 13:04 America/Los_Angeles]", to the minute. */
export function sentAt(now: Date, timeZone = browserTimeZone()) {
  const parts: Record<string, string> = {};
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "long",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  for (const part of format.formatToParts(now)) parts[part.type] = part.value;
  const date = parts.year + "-" + parts.month + "-" + parts.day;
  return "[Sent " + parts.weekday + " " + date + " " + parts.hour + ":" + parts.minute + " " + timeZone + "]";
}

/**
 * Keeps recent history without splitting a tool call from its results. Past
 * the limit it drops half the limit at a time, so the kept start of the
 * conversation, and the provider's cache of it, changes rarely.
 */
export function trimHistory(messages: readonly ChatMessage[], limit = MAX_HISTORY_MESSAGES): ChatMessage[] {
  if (messages.length <= limit) return [...messages];
  const block = Math.max(1, Math.floor(limit / 2));
  let start = Math.ceil((messages.length - limit) / block) * block;
  while (start < messages.length && messages[start]!.role !== "user") start += 1;
  return messages.slice(start);
}

export interface TurnOptions {
  adapter: ProviderAdapter;
  key: string;
  model: string;
  history: readonly ChatMessage[];
  tools: readonly ChatTool[];
  execute: ToolExecutor;
  signal?: AbortSignal;
  maxSteps?: number;
  system?: string;
  onText?: (delta: string) => void;
  onStep?: (turn: ModelTurn) => void;
  onToolStart?: (call: ToolCall) => void;
  onToolResult?: (call: ToolCall, result: ToolResult) => void;
}
export interface TurnResult {
  /** Messages produced this turn, to append to history. */
  messages: ChatMessage[];
  stopped: "done" | "step_cap" | "length";
}

/** Runs model ↔ tool steps until the model answers without tools or the cap is hit. */
export async function runAssistantTurn(options: TurnOptions): Promise<TurnResult> {
  const definitions = toolDefinitions(options.tools);
  const allowed = new Set(definitions.map((tool) => tool.name));
  const maxSteps = options.maxSteps ?? MAX_TOOL_STEPS;
  const produced: ChatMessage[] = [];
  const system = options.system ?? systemPrompt();
  for (let step = 0; step < maxSteps; step += 1) {
    options.signal?.throwIfAborted();
    const turn = await options.adapter.complete({
      key: options.key,
      model: options.model,
      system,
      messages: trimHistory([...options.history, ...produced]),
      tools: definitions,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.onText ? { onText: options.onText } : {}),
    });
    options.onStep?.(turn);
    // Calls past the cap are dropped unexecuted, so history never holds an unanswered call.
    const capped = step === maxSteps - 1 && turn.toolCalls.length > 0;
    // A reply cut off at the length limit can end inside tool arguments; run none of its calls.
    const truncated = turn.stop === "length";
    const calls = capped || truncated ? [] : turn.toolCalls;
    produced.push({ role: "assistant", text: turn.text, toolCalls: calls });
    if (capped) return { messages: produced, stopped: "step_cap" };
    if (!calls.length) return { messages: produced, stopped: turn.stop === "length" ? "length" : "done" };
    const results: ToolResult[] = [];
    for (const [index, call] of calls.entries()) {
      options.onToolStart?.(call);
      let outcome: ToolOutcome;
      if (index >= MAX_CALLS_PER_STEP)
        outcome = { isError: true, content: "Too many tool calls at once. Call fewer tools per step." };
      else if (!allowed.has(call.name) || !isChatToolName(call.name))
        outcome = { isError: true, content: "Tool " + call.name.slice(0, 64) + " is not available in this chat." };
      else if (isInvalidJson(call.arguments))
        outcome = { isError: true, content: "Tool arguments were not valid JSON. Retry with a JSON object." };
      else {
        try {
          outcome = await options.execute(call.name, call.arguments, options.signal);
        } catch (error) {
          if (options.signal?.aborted) throw error;
          outcome = { isError: true, content: "Saker is temporarily unavailable." };
        }
      }
      const result = { callId: call.id, name: call.name, content: outcome.content, isError: outcome.isError };
      results.push(result);
      options.onToolResult?.(call, result);
    }
    produced.push({ role: "tool", results });
  }
  return { messages: produced, stopped: "step_cap" };
}


function isInvalidJson(value: unknown) {
  return value !== null && typeof value === "object" && Object.hasOwn(value, "__invalid_json__");
}
