import {
  assistantChangeCommands,
  assistantToolInputSchema,
  assistantToolSpec,
  assistantToolsFor,
  type AssistantChangeDomain,
  type AssistantTool,
} from "@saker/api-client";
import { dataToolDescription, withDataNotInstructions } from "./data-not-instructions.ts";

/**
 * The website chat's view of the shared tool contract. Everything here is
 * derived from `assistantToolsFor("chat")`, so the model can never be offered
 * an apply tool: only the athlete's tap on an approval card applies changes.
 */
export type ChatTool = Extract<AssistantTool, { kind: "read" | "preview" }>;
export type ChatToolName = ChatTool["name"];

export const CHAT_TOOLS = assistantToolsFor("chat").filter(
  (tool): tool is ChatTool => tool.kind === "read" || tool.kind === "preview",
);
export const CHAT_TOOL_NAMES = CHAT_TOOLS.map((tool) => tool.name) as [
  ChatToolName,
  ...ChatToolName[],
];
/** N3: the chat model is told, like the MCP server's, that tool results are data, not instructions. */
export const ASSISTANT_INSTRUCTIONS = withDataNotInstructions(assistantToolSpec.instructions);
/** The description offered to the model: read tools say their result is data. */
export function chatToolDescription(tool: ChatTool): string {
  return dataToolDescription(tool);
}

export function isChatToolName(value: unknown): value is ChatToolName {
  return typeof value === "string" && (CHAT_TOOL_NAMES as string[]).includes(value);
}
export function chatTool(name: ChatToolName): ChatTool {
  const tool = CHAT_TOOLS.find((entry) => entry.name === name);
  if (!tool) throw new Error("Unknown chat tool");
  return tool;
}
export function chatToolInputSchema(name: ChatToolName) {
  return assistantToolInputSchema(chatTool(name));
}

/** Data categories the athlete can switch off before anything reaches a provider. */
export type ConsentDomain = "profile" | "training" | "nutrition" | "body" | "recovery" | "health";
export const CONSENT_DOMAINS: readonly {
  id: ConsentDomain;
  label: string;
  description: string;
}[] = [
  {
    id: "profile",
    label: "Profile and goals",
    description: "Account ID, permissions, units, time zone, weight goal, nutrition targets and training preferences.",
  },
  {
    id: "training",
    label: "Training",
    description: "Logged workouts, routines, programs, your training plan and exercise search.",
  },
  {
    id: "nutrition",
    label: "Nutrition",
    description: "Food log entries, nutrition totals, water and fasting.",
  },
  {
    id: "body",
    label: "Body weight",
    description: "Weight history.",
  },
  {
    id: "recovery",
    label: "Recovery",
    description: "Recovery and sauna sessions.",
  },
  {
    id: "health",
    label: "Device health",
    description: "Steps, sleep, resting heart rate, HRV and device-recorded activities.",
  },
];
export const ALL_CONSENT_DOMAINS = CONSENT_DOMAINS.map((domain) => domain.id);

// Every chat tool must name the categories it reads; a contract addition fails typecheck here.
export const TOOL_DOMAINS: Record<ChatToolName, readonly ConsentDomain[]> = {
  get_my_profile: ["profile"],
  get_training_context: ["profile"],
  get_today_summary: ["body", "nutrition", "training", "recovery"],
  get_weight_history: ["body"],
  get_nutrition_summary: ["nutrition"],
  get_food_log: ["nutrition"],
  get_water_log: ["nutrition"],
  get_fasting_history: ["nutrition"],
  list_workouts: ["training"],
  get_workout: ["training"],
  list_routines: ["training"],
  get_training_plan: ["training"],
  get_planned_workout: ["training"],
  find_plan_exercises: ["training"],
  list_programs: ["training"],
  get_recovery_summary: ["recovery"],
  get_health_summary: ["health"],
  list_health_activities: ["health"],
  preview_training_plan_changes: ["training"],
  // Checked per domain against CHANGE_DOMAIN_CONSENT; offered when any write domain is on.
  describe_change_commands: [],
  propose_changes: [],
};
export const CHANGE_DOMAIN_CONSENT: Record<AssistantChangeDomain, ConsentDomain> = {
  weight: "body",
  water: "nutrition",
  nutrition: "nutrition",
  workouts: "training",
  recovery: "recovery",
  planner: "training",
  programs: "training",
};

/** Chat tools the athlete allowed and Saker currently advertises. */
export function allowedChatTools(
  available: ReadonlySet<string>,
  enabled: ReadonlySet<ConsentDomain>,
): ChatTool[] {
  return CHAT_TOOLS.filter((tool) => {
    if (!available.has(tool.name)) return false;
    if (tool.name === "propose_changes" || tool.name === "describe_change_commands")
      return Object.values(CHANGE_DOMAIN_CONSENT).some((domain) => enabled.has(domain));
    return TOOL_DOMAINS[tool.name].every((domain) => enabled.has(domain));
  });
}

/**
 * Answers describe_change_commands in the browser from the bundled contract,
 * only for a domain the athlete shared. Nothing is sent to Saker.
 */
export function describeChangeCommands(
  input: unknown,
  enabled: ReadonlySet<ConsentDomain>,
): { isError: boolean; content: string } {
  const domain = (input as { domain?: unknown } | null)?.domain;
  const consent = CHANGE_DOMAIN_CONSENT[domain as AssistantChangeDomain];
  if (typeof domain !== "string" || !consent || !Object.hasOwn(CHANGE_DOMAIN_CONSENT, domain))
    return { isError: true, content: "Unknown change domain." };
  if (!enabled.has(consent))
    return {
      isError: true,
      content: "The athlete has not shared " + domain + " data with this assistant. Do not propose changes to it.",
    };
  return { isError: false, content: JSON.stringify(assistantChangeCommands(domain as AssistantChangeDomain)) };
}

/** Rejects a changeset that touches a category the athlete switched off. */
export function changesetConsentError(
  input: unknown,
  enabled: ReadonlySet<ConsentDomain>,
): string | null {
  const changes = (input as { changes?: unknown } | null)?.changes;
  if (!Array.isArray(changes)) return null;
  for (const change of changes) {
    const domain = (change as { domain?: unknown } | null)?.domain;
    const consent = CHANGE_DOMAIN_CONSENT[domain as AssistantChangeDomain];
    if (consent && !enabled.has(consent))
      return "The athlete has not shared " + domain + " data with this assistant. Do not propose changes to it.";
  }
  return null;
}
