import { Temporal } from "@js-temporal/polyfill";
import {
  McpServer,
  type CallToolResult,
  type StandardSchemaWithJSON,
} from "@modelcontextprotocol/server";
import {
  SakerClient,
  SakerApiError,
  SakerClientError,
  assistantToolInputSchema,
  assistantToolSpec,
  assistantToolsFor,
  type AssistantChangeDomain,
  type AssistantTool,
  type AssistantToolName,
  type Discovery,
  type SakerScope,
  type RecoverySession,
  type Page,
  type PlanPreview,
  type PlanResult,
  type PlanPreviewRequest,
} from "@saker/api-client";
import { z } from "zod";
import {
  apiTokenFor,
  AccessDenied,
  requireScopes,
  type AuthorizedCaller,
} from "./access.ts";
import { previewInput } from "./plan-inputs.ts";
import { LIMITS } from "./limits.ts";
import { dataToolDescription, withDataNotInstructions } from "../assistant/data-not-instructions.ts";
import { changeCommands, sharedDataDescription } from "../assistant/shared-data.ts";
import {
  ChangeConflict,
  changeDomains,
  changesetPreviewDecoder,
  changesetScopes,
  contractRequest,
  domainScopes,
  type ChangesetApplied,
  type ChangesetPreview,
} from "./contract-api.ts";

/** Every MCP tool, description and input schema comes from the shared contract. */
const CONTRACT_TOOLS = assistantToolsFor("mcp");

/** FX-01: tool results are data, not instructions (shared with the /assistant chat). */
export { DATA_NOT_INSTRUCTIONS, READ_RESULT_IS_DATA } from "../assistant/data-not-instructions.ts";
export const MCP_INSTRUCTIONS = withDataNotInstructions(assistantToolSpec.instructions);
/** The advertised description: read tools say their result is data. */
export function mcpToolDescription(tool: AssistantTool): string {
  return dataToolDescription(sharedDataDescription(tool));
}
export type ToolName = AssistantToolName;
export const TOOL_SCOPES = Object.fromEntries(
  CONTRACT_TOOLS.map((tool) => [tool.name, tool.scopes as readonly SakerScope[]]),
) as Record<ToolName, readonly SakerScope[]>;
/** Changeset tools check scopes per change domain instead of a fixed list. */
const CHANGESET_TOOLS = new Set<ToolName>(["describe_change_commands", "propose_changes", "apply_changes"]);
/** A composed tool also needs every read it fans out to. */
const COMPOSED_CAPABILITIES: Partial<Record<ToolName, readonly string[]>> = {
  get_today_summary: ["weight_read_v1", "nutrition_summary_v1", "workouts_read_v1", "planner_read_v1", "recovery_read_v1"],
};
const WRITE_ARGUMENT_TOOLS =new Set<ToolName>(["preview_training_plan_changes", "propose_changes"]);
export const argumentLimit = (name: string) =>
  WRITE_ARGUMENT_TOOLS.has(name as ToolName) ? LIMITS.writeArgumentBytes : LIMITS.argumentBytes;

/** Scopes a tool call needs before any network work, including changeset domains. */
export function requiredScopes(name: ToolName, args: unknown): readonly SakerScope[] {
  if (name === "describe_change_commands") {
    const domain = (args as { domain?: unknown } | null)?.domain;
    return typeof domain === "string" && (changeDomains as readonly string[]).includes(domain)
      ? domainScopes(domain as AssistantChangeDomain)
      : [];
  }
  if (name !== "propose_changes") return TOOL_SCOPES[name];
  const changes = (args as { changes?: unknown } | null)?.changes;
  if (!Array.isArray(changes)) return [];
  return changesetScopes(
    changes
      .filter((change): change is { domain: AssistantChangeDomain; payload?: unknown } => {
        const domain = (change as { domain?: unknown } | null)?.domain;
        return typeof domain === "string" && (changeDomains as readonly string[]).includes(domain);
      }),
  );
}

const validators = Object.fromEntries(
  CONTRACT_TOOLS.map((tool) => [
    tool.name,
    // The Builder preview keeps its stricter local DTO; the contract schema is the advertised shape.
    tool.name === "preview_training_plan_changes"
      ? previewInput
      : z.fromJSONSchema(assistantToolInputSchema(tool) as Parameters<typeof z.fromJSONSchema>[0]),
  ]),
) as Record<ToolName, z.ZodType>;

/** Advertise the exact contract JSON Schema; arguments are validated in the handler. */
function advertised(tool: AssistantTool): StandardSchemaWithJSON {
  const schema = assistantToolInputSchema(tool);
  return {
    "~standard": {
      version: 1,
      vendor: "saker-contract",
      validate: (value: unknown) => ({ value }),
      jsonSchema: { input: () => schema, output: () => schema },
    },
  };
}

export interface ToolMetric {
  readonly tool: ToolName;
  readonly outcome:
    | "ok"
    | "invalid_arguments"
    | "unauthorized"
    | "forbidden"
    | "not_found"
    | "rate_limited"
    | "unavailable"
    | "too_large"
    | "conflict"
    | "expired"
    | "rejected";
  readonly latency_ms: number;
  readonly request_id: string;
  readonly api_status_class?: "2xx" | "4xx" | "5xx";
}
export type MetricSink = (metric: ToolMetric) => void;

export function todayWindow(timezone: string, now = Temporal.Now.instant()) {
  // Named IANA zones only. Temporal handles 23/25-hour days and midnight transitions.
  if (/^[+-]/.test(timezone)) throw new RangeError("Use an IANA time zone.");
  const start = now.toZonedDateTimeISO(timezone).startOfDay();
  const end = start.add({ days: 1 }).startOfDay();
  return {
    date: start.toPlainDate().toString(),
    timezone,
    from: start.toInstant().toString(),
    to: end.toInstant().toString(),
    plannerFrom: start.toPlainDate().toString(),
    plannerTo: end.toPlainDate().toString(),
  };
}

function recoverySummary(value: Page<RecoverySession>) {
  return {
    ...value,
    items: value.items.map(
      ({ id, type, started_at, ended_at, duration_seconds, source }) => ({
        id,
        type,
        started_at,
        ended_at,
        duration_seconds,
        source,
      }),
    ),
    page_count: value.items.length,
    page_duration_seconds: value.items.reduce(
      (sum, item) => sum + item.duration_seconds,
      0,
    ),
  };
}

function boundedResult(value: Record<string, unknown>): CallToolResult {
  const result: CallToolResult = {
    content: [{ type: "text", text: JSON.stringify(value) }],
    structuredContent: value,
  };
  if (Buffer.byteLength(JSON.stringify(result)) > LIMITS.resultBytes)
    throw new SakerClientError("response_too_large");
  return result;
}

/** Same bounds the official client applies to its own windowed reads. */
function checkWindow(args: { from?: unknown; to?: unknown }) {
  if (typeof args.from !== "string" || typeof args.to !== "string") return;
  const span = Date.parse(args.to) - Date.parse(args.from);
  if (!Number.isFinite(span) || span <= 0 || span > 93 * 86400000)
    throw new RangeError("Invalid window.");
}

export function errorOutcome(error: unknown): ToolMetric["outcome"] {
  if (error instanceof AccessDenied)
    return error.status === 401 ? "unauthorized" : "forbidden";
  if (error instanceof SakerApiError) {
    if (error.status === 401) return "unauthorized";
    if (error.status === 403) return "forbidden";
    if (error.status === 404) return "not_found";
    if (error.status === 429) return "rate_limited";
    if (error.status === 400) return "invalid_arguments";
    if (error.status === 409) return "conflict";
    if (error.status === 410) return "expired";
    if (error.status === 422) return "rejected";
  }
  if (error instanceof SakerClientError) {
    if (error.code === "response_too_large") return "too_large";
    if (error.code === "invalid_query") return "invalid_arguments";
  }
  if (error instanceof z.ZodError || error instanceof RangeError)
    return "invalid_arguments";
  return "unavailable";
}

export function safeToolError(outcome: ToolMetric["outcome"]): CallToolResult {
  const messages = {
    invalid_arguments:
      "Invalid arguments. Check the documented bounds, dates and time zone.",
    unauthorized: "Authorization expired or is invalid. Reconnect to Saker.",
    forbidden: "The required Saker permission has not been granted.",
    conflict:
      "The data changed since this preview. Read current state, create a new preview, and ask for new approval. Nothing was overwritten.",
    expired:
      "This preview expired. Create a new preview and ask for new approval.",
    rejected:
      "Saker rejected these changes. Review the proposed fields and record lifecycle; do not retry unchanged.",
    not_found: "The requested record or preview was not found.",
    rate_limited: "Saker is rate limited. Try again later.",
    unavailable: "Saker is temporarily unavailable.",
    too_large:
      "Result exceeds the size limit. Reduce the page size or date window. No partial result was returned.",
    ok: "OK",
  };
  return {
    isError: true,
    content: [{ type: "text", text: messages[outcome] }],
  };
}

type Args = Record<string, unknown>;

export function createToolServer(options: {
  caller: AuthorizedCaller;
  api: SakerClient;
  requestId: string;
  signal: AbortSignal;
  metric: MetricSink;
  /**
   * Verified discovery capabilities; a tool is offered only when its capability is
   * live. Undefined only for a call whose discovery failed: handlers then fail closed.
   */
  capabilities: readonly string[] | undefined;
  /** Memoized SakerClient.discover() for this request. */
  discovery: () => Promise<Discovery>;
  now?: () => Temporal.Instant;
  savePreview?: (
    caller: AuthorizedCaller,
    preview: PlanPreview | (ChangesetPreview & { kind: "changeset" }),
    signal: AbortSignal,
  ) => Promise<string>;
  applyApproved?: (
    caller: AuthorizedCaller,
    previewId: string,
    signal: AbortSignal,
  ) => Promise<PlanResult | null>;
  applyApprovedChangeset?: (
    caller: AuthorizedCaller,
    previewId: string,
    signal: AbortSignal,
  ) => Promise<ChangesetApplied | null>;
  authFailure?: (error: AccessDenied) => void;
  readVerified?: (caller: AuthorizedCaller, signal: AbortSignal) => Promise<void>;
}) {
  const { caller, api, requestId, signal, metric } = options;
  const server = new McpServer(
    { name: "saker", version: "0.3.0" },
    // Tools are registered per request, so initialize must still advertise them.
    { instructions: MCP_INSTRUCTIONS, capabilities: { tools: {} } },
  );
  const callOptions = { signal };
  const held = (scopes: readonly SakerScope[]) =>
    scopes.every((scope) => caller.scopes.includes(scope));
  const heldDomains = changeDomains.filter((domain) => held(domainScopes(domain)));

  async function contractRead(path: string, capability: string, query?: Args) {
    const discovery = await options.discovery();
    if (!discovery.capabilities.includes(capability))
      throw new SakerClientError("unsupported_capability");
    requireScopes(caller, []);
    return contractRequest({
      base: discovery.api_base_uri,
      path,
      token: await apiTokenFor(caller),
      signal,
      ...(query ? { query: query as Record<string, string | number | undefined> } : {}),
    });
  }

  // Each contract tool maps to a backend call. A tool with no entry here is not offered.
  const handlers: Partial<Record<ToolName, (args: Args) => Promise<Record<string, unknown>>>> = {
    get_my_profile: async () => {
      const me = await api.me(callOptions);
      if (me.id !== caller.subject || me.instance_id !== caller.instanceId)
        throw new AccessDenied(401);
      return {
        ...me,
        permissions: me.permissions.filter((permission) =>
          caller.scopes.some((scope) => scope === permission),
        ),
      };
    },
    get_training_context: async () => {
      const context = (await contractRead("context", "context_read_v1")) as Args;
      // The Saker API does this for the connection; this token can hold less, and an older server does not.
      return {
        ...context,
        weight_goal: held(["weight:read"]) ? context.weight_goal : null,
        nutrition_targets: held(["nutrition:read"]) ? context.nutrition_targets : null,
      };
    },
    get_today_summary: async ({ timezone }) => {
      const bounds = todayWindow(timezone as string, options.now?.());
      const query = { from: bounds.from, to: bounds.to, limit: 10 };
      // Verify discovery once before concurrent reads; the official client owns it.
      await options.discovery();
      const [weight, nutrition, workouts, planner, recovery] = await Promise.all([
        api.weight(query, callOptions),
        api.nutritionSummary({ from: query.from, to: query.to }, callOptions),
        api.workouts(query, callOptions),
        api.planner(
          { from: bounds.plannerFrom, to: bounds.plannerTo, limit: 10 },
          callOptions,
        ),
        api.recovery(query, callOptions),
      ]);
      return {
        ...bounds,
        complete: ![weight, workouts, planner, recovery].some(
          (part) => part.has_more,
        ),
        // Preserve each official page and continuation; never present page totals as day totals.
        weight,
        nutrition,
        workouts,
        planner,
        recovery: recoverySummary(recovery),
      };
    },
    get_weight_history: async (args) => ({ ...(await api.weight(args as never, callOptions)) }),
    get_nutrition_summary: async (args) => ({ ...(await api.nutritionSummary(args as never, callOptions)) }),
    get_food_log: async (args) => contractRead("food_logs", "food_logs_read_v1", args) as Promise<Args>,
    get_water_log: async (args) => contractRead("water", "water_read_v1", args) as Promise<Args>,
    get_fasting_history: async (args) => contractRead("fasting", "fasting_read_v1", args) as Promise<Args>,
    list_workouts: async (args) => ({ ...(await api.workouts(args as never, callOptions)) }),
    get_workout: async ({ id }) => {
      // Notes are omitted to keep the result focused.
      const { notes: _notes, ...workout } = await api.workout(id as string, callOptions);
      return workout;
    },
    list_routines: async (args) => contractRead("routines", "routines_read_v1", args) as Promise<Args>,
    get_training_plan: async (args) => ({ ...(await api.planner(args as never, callOptions)) }),
    get_planned_workout: async ({ id }) => ({ ...(await api.plannedWorkout(id as string, callOptions)) }),
    find_plan_exercises: async ({ query }) => ({ ...(await api.planExercises(query as string, callOptions)) }),
    list_programs: async (args) => contractRead("programs", "programs_read_v1", args) as Promise<Args>,
    get_recovery_summary: async (args) => recoverySummary(await api.recovery(args as never, callOptions)),
    get_health_summary: async (args) => contractRead("health", "health_read_v1", args) as Promise<Args>,
    list_health_activities: async (args) => contractRead("health_activities", "health_read_v1", args) as Promise<Args>,
    preview_training_plan_changes: async (args) => {
      if (!options.savePreview) throw new AccessDenied(403);
      const result = await api.previewPlanChanges(args as unknown as PlanPreviewRequest, callOptions);
      if (result.status !== "preview") return { ...result };
      const review_url = await options.savePreview(caller, result, signal);
      // Full owner-bound before/after data remains on the encrypted review page.
      // Returning it twice in MCP can hide the review URL for ordinary compound edits.
      return {
        status: result.status,
        preview_id: result.preview_id,
        expires_at: result.expires_at,
        change_count: result.actions.length,
        changes: result.actions.map(({ action, id }) => ({ action, id })),
        review_url,
        approval_required: true,
        message: "Open the Saker review link to inspect every exact before/after value. No plan changes have been applied.",
      };
    },
    apply_training_plan_changes: async ({ preview_id }) => {
      if (!options.applyApproved) throw new AccessDenied(403);
      const result = await options.applyApproved(caller, preview_id as string, signal);
      if (!result)
        return {
          status: "approval_required",
          preview_id,
          message:
            "Open the review URL returned by preview_training_plan_changes and approve this exact preview while signed in to Saker, then retry.",
        };
      return { ...result };
    },
    // Answered from the contract: the commands and payload schemas for one held domain.
    describe_change_commands: async ({ domain }) => {
      requireScopes(caller, domainScopes(domain as AssistantChangeDomain));
      return changeCommands(domain as AssistantChangeDomain);
    },
    propose_changes: async (args) => {
      if (!options.savePreview) throw new AccessDenied(403);
      const changes = args.changes as { domain: AssistantChangeDomain; command: string; payload?: unknown }[];
      requireScopes(caller, changesetScopes(changes));
      for (const change of changes) {
        const commands = assistantToolSpec.changeDomains[change.domain].commands as readonly unknown[];
        // Domains list their commands as each work package ships; until then the API decides.
        if (commands.length && !commands.some((c) => c === change.command || (c as { name?: unknown } | null)?.name === change.command))
          throw new RangeError("Unknown command.");
      }
      const discovery = await options.discovery();
      if (!discovery.capabilities.includes("changes_v1"))
        throw new SakerClientError("unsupported_capability");
      requireScopes(caller, []);
      const preview = changesetPreviewDecoder.parse(
        await contractRequest({
          base: discovery.api_base_uri,
          path: "changes/preview",
          token: await apiTokenFor(caller),
          body: args,
          signal,
        }),
      );
      // The approval page must show only domains this proposal asked for.
      const requested = new Set(changes.map((change) => change.domain));
      if (preview.changes.length !== changes.length || preview.changes.some((change) => !requested.has(change.domain)))
        throw new SakerClientError("invalid_response");
      const review_url = await options.savePreview(caller, { ...preview, kind: "changeset" }, signal);
      return {
        status: preview.status,
        preview_id: preview.preview_id,
        expires_at: preview.expires_at,
        summary: preview.summary ?? null,
        change_count: preview.changes.length,
        changes: preview.changes.map(({ index, domain, command, entity_type, entity_id }) => ({
          index,
          domain,
          command,
          entity_type,
          entity_id,
        })),
        review_url,
        approval_required: true,
        message:
          "Show the athlete the Saker review link. Nothing has been written yet; approving there saves these exact changes. After the athlete approves, apply_changes returns the receipt.",
      };
    },
    apply_changes: async ({ preview_id }) => {
      if (!options.applyApprovedChangeset) throw new AccessDenied(403);
      const result = await options.applyApprovedChangeset(caller, preview_id as string, signal);
      if (!result)
        return {
          status: "approval_required",
          preview_id,
          message:
            "Open the review URL returned by propose_changes and approve this exact changeset while signed in to Saker, then retry.",
        };
      // Bounded receipt: identifiers only, never the written values.
      return {
        status: result.status,
        preview_id: result.preview_id,
        duplicate: result.duplicate,
        effect_count: result.effects.length,
        effects: result.effects.slice(0, 40).map(({ domain, entity_type, id, deleted }) => ({
          domain,
          entity_type,
          id,
          ...(deleted ? { deleted: true } : {}),
        })),
        ...(result.effects.length > 40 ? { effects_truncated: true } : {}),
      };
    },
  };

  /** Offered only when implemented, live in discovery, wired here and fully granted. */
  function offered(tool: AssistantTool): boolean {
    const needed = [tool.capability, ...(COMPOSED_CAPABILITIES[tool.name] ?? [])];
    if (!handlers[tool.name] || (options.capabilities && needed.some((c) => !options.capabilities!.includes(c)))) return false;
    if (tool.name === "preview_training_plan_changes" && !options.savePreview) return false;
    if (tool.name === "apply_training_plan_changes" && !options.applyApproved) return false;
    if (tool.name === "propose_changes" && !options.savePreview) return false;
    if (tool.name === "apply_changes" && !options.applyApprovedChangeset) return false;
    if (CHANGESET_TOOLS.has(tool.name)) return heldDomains.length > 0;
    return held(tool.scopes as readonly SakerScope[]);
  }

  for (const tool of CONTRACT_TOOLS) {
    if (!offered(tool)) continue;
    const name = tool.name;
    const run = handlers[name]!;
    const scopes = CHANGESET_TOOLS.has(name)
      ? [...new Set(heldDomains.flatMap((domain) => domainScopes(domain)))]
      : [...TOOL_SCOPES[name]];
    server.registerTool(
      name,
      {
        title: tool.title,
        description: mcpToolDescription(tool),
        inputSchema: advertised(tool),
        _meta: { securitySchemes: [{ type: "oauth2", scopes }] },
        annotations: {
          readOnlyHint: tool.kind === "read",
          destructiveHint: tool.kind === "apply",
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (raw: unknown) => {
        const started = performance.now();
        let outcome: ToolMetric["outcome"] = "ok";
        let apiStatusClass: ToolMetric["api_status_class"];
        let conflictIndex: number | undefined;
        try {
          requireScopes(caller, TOOL_SCOPES[name]);
          const input = raw ?? {};
          if (Buffer.byteLength(JSON.stringify(input)) > argumentLimit(name))
            throw new RangeError();
          const args = validators[name].parse(input) as Args;
          checkWindow(args);
          signal.throwIfAborted();
          const result = await run(args);
          apiStatusClass = "2xx";
          requireScopes(caller, TOOL_SCOPES[name]); // Do not return a result after expiry.
          signal.throwIfAborted();
          const response = boundedResult(result);
          if (tool.kind === "read") {
            try { await options.readVerified?.(caller, signal); } catch { /* A health marker is not authority. */ }
          }
          return response;
        } catch (error) {
          outcome = errorOutcome(error);
          if (error instanceof AccessDenied) options.authFailure?.(error);
          if (
            error instanceof SakerApiError &&
            (error.status === 401 || error.status === 403)
          )
            options.authFailure?.(
              new AccessDenied(error.status, TOOL_SCOPES[name]),
            );
          if (error instanceof SakerApiError)
            apiStatusClass = error.status >= 500 ? "5xx" : "4xx";
          if (error instanceof ChangeConflict) conflictIndex = error.index;
          if (outcome === "conflict" && conflictIndex !== undefined) return {
            isError: true,
            content: [{ type: "text", text: "Change " + conflictIndex + " (zero-based) no longer matches the current record. Read it again, propose a new changeset with its current version, and ask for new approval. Nothing was written." }],
          };
          if (outcome === "too_large" && WRITE_ARGUMENT_TOOLS.has(name)) return {
            isError: true,
            content: [{ type: "text", text: "The proposal exceeds the bounded preview size. Propose fewer changes in a new proposal with a new request_id; exact transport retries keep the original ID and changes. Nothing was applied by this preview request." }],
          };
          if (outcome === "too_large" && (name === "get_planned_workout" || name === "get_workout")) return {
            isError: true,
            content: [{ type: "text", text: "This workout exceeds the bounded detail size limit. Its data was not partially returned. Review or edit this workout in Saker Builder; do not invent missing sets or propose a replacement from incomplete information." }],
          };
          return safeToolError(outcome);
        } finally {
          // Never log the error, caller, arguments, cursor, token or result.
          try {
            metric({
              tool: name,
              outcome,
              latency_ms: Math.round(performance.now() - started),
              request_id: requestId,
              ...(apiStatusClass ? { api_status_class: apiStatusClass } : {}),
            });
          } catch {
            /* Observability must not alter authorization or responses. */
          }
        }
      },
    );
  }
  return server;
}
