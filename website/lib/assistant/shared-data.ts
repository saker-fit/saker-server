import { assistantChangeCommands, type AssistantChangeDomain } from "@saker/api-client";

/**
 * What the MCP server and the website chat tell a model about data that belongs to another
 * category than the tool it comes with. The shared contract in sakerpro-android
 * contracts/saker-api/v1/ai-assistant-tools.json says the same; it is added here only while the
 * vendored contract does not carry it yet, so a re-vendor never duplicates it.
 */
export const CONTEXT_GOALS_NOTE =
  "The weight goal and the nutrition targets are left out or null when the athlete does not share weight or nutrition with you.";
export const PROGRAM_TARGETS_NOTE =
  "It needs permission to change nutrition; without it, leave nutrition_targets out.";

export function sharedDataDescription<T extends { readonly name: string; readonly description: string }>(tool: T): T {
  if (tool.name !== "get_training_context" || tool.description.includes(CONTEXT_GOALS_NOTE)) return tool;
  return { ...tool, description: tool.description + " " + CONTEXT_GOALS_NOTE };
}

/** The describe_change_commands answer. */
export function changeCommands(domain: AssistantChangeDomain) {
  const answer = assistantChangeCommands(domain);
  return {
    domain: answer.domain,
    commands: answer.commands.map((command) =>
      command.name === "create_program" && !command.description.includes(PROGRAM_TARGETS_NOTE)
        ? { ...command, description: command.description + " About nutrition_targets: " + PROGRAM_TARGETS_NOTE }
        : command,
    ),
  };
}
