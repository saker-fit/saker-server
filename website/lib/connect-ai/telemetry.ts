import { z } from "zod";
import { assistantToolsFor, type AssistantToolName } from "@saker/api-client";
import type { ToolMetric } from "../mcp/tools.ts";

const toolNames = assistantToolsFor("mcp").map((tool) => tool.name) as [AssistantToolName, ...AssistantToolName[]];

const event = z.strictObject({
  event: z.enum(["tool", "link", "management", "cleanup", "dependency"]),
  outcome: z.enum(["ok", "invalid_arguments", "unauthorized", "forbidden", "not_found", "rate_limited", "unavailable", "too_large", "conflict", "expired", "rejected"]),
  request_id: z.uuid(),
  latency_ms: z.number().int().min(0).max(3600000),
  tool: z.enum(toolNames).optional(),
  api_status_class: z.enum(["2xx", "4xx", "5xx"]).optional(),
});

/** The allowlist is intentional: credentials, identities and content cannot enter logs. */
export function emitOperationMetric(value: z.input<typeof event>) {
  try {
    console.info("[connect-ai]", JSON.stringify(event.parse(value)));
  } catch {
    // A logger/invalid metric must never change authorization or the response.
  }
}

export function emitToolMetric(metric: ToolMetric) {
  emitOperationMetric({ event: "tool", ...metric });
}
