import "server-only";
import { Temporal } from "@js-temporal/polyfill";
import { z } from "zod";
import {
  SakerApiError,
  SakerClient,
  SakerClientError,
  type AssistantChangeDomain,
  type ClientOptions,
  type Discovery,
} from "@saker/api-client";
import { AccessDenied } from "../mcp/access.ts";
import { chatTool, chatToolInputSchema, CHAT_TOOLS, type ChatToolName } from "./catalog.ts";
import { schemaErrors } from "./schema.ts";
import { changeCommands } from "./shared-data.ts";
import type { ApprovalCard, AssistantErrorCode } from "./types.ts";

/** Byte limits: what a model sees, what one tool may send, and what Saker may answer. */
export const ASSISTANT_LIMITS = Object.freeze({
  readArgumentBytes: 4 * 1024,
  // Room for a whole create_program change, which Saker accepts up to 256 KiB.
  previewArgumentBytes: 264 * 1024,
  modelResultBytes: 48 * 1024,
  apiResponseBytes: 256 * 1024,
  apiMilliseconds: 12_000,
});

export type ApiOptions = Omit<ClientOptions, "accessToken" | "fetch">;
export interface AssistantContext {
  api: ApiOptions;
  token: string;
  signal: AbortSignal;
  now?: () => Temporal.Instant;
}

/** Expected failures carry a safe code; nothing upstream is ever echoed. */
export class AssistantToolError extends Error {
  public constructor(public readonly code: AssistantErrorCode) {
    super(code);
    this.name = "AssistantToolError";
  }
}

let cachedDiscovery: { at: number; key: string; value: Promise<Discovery> } | null = null;
const DISCOVERY_TTL_MS = 60_000;

/** Pinned discovery through the official client; public metadata, cached briefly. */
export function discover(context: AssistantContext): Promise<Discovery> {
  const key = context.api.origin + "|" + context.api.expectedInstanceId;
  if (cachedDiscovery && cachedDiscovery.key === key && Date.now() - cachedDiscovery.at < DISCOVERY_TTL_MS)
    return cachedDiscovery.value;
  const value = new SakerClient({
    ...context.api,
    timeoutMilliseconds: ASSISTANT_LIMITS.apiMilliseconds,
    accessToken: () => context.token,
  }).discover({ signal: context.signal });
  const entry = { at: Date.now(), key, value };
  cachedDiscovery = entry;
  value.catch(() => {
    if (cachedDiscovery === entry) cachedDiscovery = null;
  });
  return value;
}
export function resetDiscoveryCache() {
  cachedDiscovery = null;
}

// get_today_summary reads five resources; it is offered only when all of them are.
const EXTRA_CAPABILITIES: Partial<Record<ChatToolName, string[]>> = {
  get_today_summary: ["weight_read_v1", "nutrition_summary_v1", "workouts_read_v1", "planner_read_v1", "recovery_read_v1"],
};
export function toolCapabilities(name: ChatToolName): string[] {
  return [chatTool(name).capability, ...(EXTRA_CAPABILITIES[name] ?? [])];
}
export async function availableToolNames(context: AssistantContext): Promise<ChatToolName[]> {
  const discovery = await discover(context);
  return CHAT_TOOLS.filter((tool) => toolCapabilities(tool.name).every((c) => discovery.capabilities.includes(c))).map(
    (tool) => tool.name,
  );
}

type Endpoint = { method: "GET" | "POST"; path: (input: Record<string, unknown>) => string; query?: boolean };
const get = (path: string, query = true): Endpoint => ({ method: "GET", path: () => path, query });
const byId = (prefix: string): Endpoint => ({ method: "GET", path: (input) => prefix + z.uuid().parse(input.id) });
const ENDPOINTS: Record<Exclude<ChatToolName, "get_today_summary" | "describe_change_commands">, Endpoint> = {
  get_my_profile: get("me", false),
  get_training_context: get("context", false),
  get_weight_history: get("weight"),
  get_nutrition_summary: get("nutrition/summary"),
  get_food_log: get("food_logs"),
  get_water_log: get("water"),
  get_fasting_history: get("fasting"),
  list_workouts: get("workouts"),
  get_workout: byId("workouts/"),
  list_routines: get("routines"),
  get_training_plan: get("planner"),
  get_planned_workout: byId("planner/workouts/"),
  find_plan_exercises: get("planner/exercises"),
  list_programs: get("programs"),
  get_recovery_summary: get("recovery"),
  get_health_summary: get("health"),
  list_health_activities: get("health_activities"),
  preview_training_plan_changes: { method: "POST", path: () => "planner/changes/preview" },
  propose_changes: { method: "POST", path: () => "changes/preview" },
};

async function sakerRequest(
  context: AssistantContext,
  discovery: Discovery,
  method: "GET" | "POST",
  path: string,
  query?: Record<string, unknown>,
  body?: unknown,
): Promise<unknown> {
  const url = new URL(discovery.api_base_uri.replace(/\/$/, "") + "/" + path);
  for (const [key, value] of Object.entries(query ?? {}))
    if (typeof value === "string" || typeof value === "number") url.searchParams.set(key, String(value));
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(ASSISTANT_LIMITS.apiMilliseconds)]);
  const response = await fetch(url, {
    method,
    headers: {
      accept: "application/json",
      authorization: "Bearer " + context.token,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
    signal,
  });
  const json = /^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")
    ? await readBounded(response, signal)
    : (void response.body?.cancel().catch(() => {}), undefined);
  if (!response.ok) {
    const error = (json as { error?: { code?: unknown; failure_kind?: unknown; request_id?: unknown } } | undefined)?.error;
    throw new SakerApiError(
      response.status,
      typeof error?.code === "string" ? error.code : "unavailable",
      typeof error?.failure_kind === "string" ? error.failure_kind : "unknown",
      typeof error?.request_id === "string" ? error.request_id : undefined,
    );
  }
  if (json === undefined) throw new SakerClientError("invalid_response");
  return json;
}

async function readBounded(response: Response, signal: AbortSignal): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new SakerClientError("invalid_response");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > ASSISTANT_LIMITS.apiResponseBytes) {
        void reader.cancel().catch(() => {});
        throw new SakerClientError("response_too_large");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
  } catch {
    throw new SakerClientError("invalid_response");
  }
}

export function validateToolInput(name: ChatToolName, input: unknown) {
  const limit = chatTool(name).kind === "preview" ? ASSISTANT_LIMITS.previewArgumentBytes : ASSISTANT_LIMITS.readArgumentBytes;
  if (Buffer.byteLength(JSON.stringify(input ?? null)) > limit) throw new AssistantToolError("too_large");
  // The contract schema bounds the envelope; Saker validates each action's fields.
  if (schemaErrors(chatToolInputSchema(name), input).length) throw new AssistantToolError("invalid");
  return input as Record<string, unknown>;
}

export function todayWindow(timezone: string, now = Temporal.Now.instant()) {
  // Named IANA zones only. Temporal handles 23/25-hour days and midnight transitions.
  if (/^[+-]/.test(timezone)) throw new AssistantToolError("invalid");
  let start: Temporal.ZonedDateTime;
  try {
    start = now.toZonedDateTimeISO(timezone).startOfDay();
  } catch {
    throw new AssistantToolError("invalid");
  }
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

export interface ToolRun {
  /** What the model sees. */
  result: Record<string, unknown>;
  /** Full before/after for the approval card; never sent to the model. */
  card?: ApprovalCard;
}

/** Runs one read or preview tool. Apply is not reachable from here. */
export async function runChatTool(context: AssistantContext, name: ChatToolName, rawInput: unknown): Promise<ToolRun> {
  const input = validateToolInput(name, rawInput);
  const discovery = await discover(context);
  if (!toolCapabilities(name).every((capability) => discovery.capabilities.includes(capability)))
    throw new AssistantToolError("tool_unavailable");
  let run: ToolRun;
  if (name === "get_today_summary") run = { result: await todaySummary(context, discovery, String(input.timezone)) };
  else if (name === "describe_change_commands")
    run = { result: changeCommands(input.domain as AssistantChangeDomain) };
  else {
    const endpoint = ENDPOINTS[name];
    const data = await sakerRequest(
      context,
      discovery,
      endpoint.method,
      endpoint.path(input),
      endpoint.method === "GET" && endpoint.query ? input : undefined,
      endpoint.method === "POST" ? input : undefined,
    );
    run =
      name === "preview_training_plan_changes"
        ? planPreviewRun(data)
        : name === "propose_changes"
          ? changesetPreviewRun(data)
          : { result: asRecord(data) };
  }
  if (Buffer.byteLength(JSON.stringify(run.result)) > ASSISTANT_LIMITS.modelResultBytes) throw new AssistantToolError("too_large");
  return run;
}

async function todaySummary(context: AssistantContext, discovery: Discovery, timezone: string) {
  const bounds = todayWindow(timezone, context.now?.());
  const query = { from: bounds.from, to: bounds.to, limit: 10 };
  const read = (path: string, q: Record<string, unknown>) => sakerRequest(context, discovery, "GET", path, q).then(asRecord);
  const [weight, nutrition, workouts, planner, recovery] = await Promise.all([
    read("weight", query),
    read("nutrition/summary", { from: query.from, to: query.to }),
    read("workouts", query),
    read("planner", { from: bounds.plannerFrom, to: bounds.plannerTo, limit: 10 }),
    read("recovery", query),
  ]);
  return {
    ...bounds,
    complete: ![weight, workouts, planner, recovery].some((part) => part.has_more === true),
    weight,
    nutrition,
    workouts,
    planner,
    recovery,
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new SakerClientError("invalid_response");
  return value as Record<string, unknown>;
}

const detail = z.record(z.string(), z.unknown()).nullable();
const planPreview = z.object({
  status: z.literal("preview"),
  preview_id: z.uuid(),
  expires_at: z.string().max(40),
  actions: z.array(z.object({ action: z.string().max(40), id: z.string().max(64) }).passthrough()).min(1).max(20),
  before: z.array(detail).max(20),
  after: z.array(detail).max(20),
});
const planOutcome = z.object({ status: z.enum(["conflict", "rejected"]), code: z.string().max(64) });

const APPROVAL_MESSAGE =
  "The athlete now sees an approval card with every before/after value. Nothing has changed yet. Wait for them to approve or decline it; never say it was applied.";

function planPreviewRun(data: unknown): ToolRun {
  const outcome = planOutcome.safeParse(data);
  if (outcome.success) throw new AssistantToolError(outcome.data.status === "conflict" ? "conflict" : "rejected");
  const preview = planPreview.safeParse(data);
  if (!preview.success) throw new SakerClientError("invalid_response");
  const { preview_id, expires_at, actions, before, after } = preview.data;
  const card: ApprovalCard = {
    kind: "plan",
    preview_id,
    expires_at,
    summary: actions.length === 1 ? "1 training plan change" : actions.length + " training plan changes",
    changes: actions.map((action, index) => {
      const name = after[index]?.name ?? before[index]?.name;
      return {
        title: actionLabel(action.action) + (typeof name === "string" ? ": " + name.slice(0, 120) : ""),
        before: before[index] ?? null,
        after: after[index] ?? null,
      };
    }),
  };
  return {
    card,
    result: {
      status: "preview",
      preview_id,
      expires_at,
      change_count: actions.length,
      changes: actions.map(({ action, id }) => ({ action, id })),
      approval_required: true,
      message: APPROVAL_MESSAGE,
    },
  };
}

const changesetPreview = z.object({
  status: z.literal("preview"),
  preview_id: z.uuid(),
  expires_at: z.string().max(40),
  summary: z.string().max(280).nullish(),
  changes: z
    .array(
      z
        .object({
          index: z.number().int().min(0).max(7),
          domain: z.string().max(40),
          command: z.string().max(64),
          entity_type: z.string().max(64).nullish(),
          entity_id: z.string().max(64).nullish(),
          before: z.unknown(),
          after: z.unknown(),
        })
        .passthrough(),
    )
    .min(1)
    .max(8),
});

function changesetPreviewRun(data: unknown): ToolRun {
  const preview = changesetPreview.safeParse(data);
  if (!preview.success) throw new SakerClientError("invalid_response");
  const { preview_id, expires_at, summary, changes } = preview.data;
  const card: ApprovalCard = {
    kind: "changes",
    preview_id,
    expires_at,
    summary: summary || (changes.length === 1 ? "1 change" : changes.length + " changes"),
    changes: changes.map((change) => ({
      title: titleCase(change.domain) + ": " + change.command.replaceAll("_", " "),
      before: change.before ?? null,
      after: change.after ?? null,
    })),
  };
  return {
    card,
    result: {
      status: "preview",
      preview_id,
      expires_at,
      change_count: changes.length,
      changes: changes.map(({ index, domain, command, entity_id }) => ({ index, domain, command, entity_id: entity_id ?? null })),
      approval_required: true,
      message: APPROVAL_MESSAGE,
    },
  };
}

function actionLabel(action: string) {
  return (
    { move: "Move workout", update: "Update workout", add: "Add workout", remove: "Remove workout", replace_exercises: "Replace exercises" }[
      action
    ] ?? titleCase(action.replaceAll("_", " "))
  );
}
function titleCase(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

const applied = z.object({
  status: z.literal("applied"),
  preview_id: z.uuid(),
  duplicate: z.boolean(),
  effects: z.array(z.unknown()).max(200),
});

/**
 * Applies a preview the athlete approved by tapping its card. First-party
 * apply has no server-side approval gate, so only the explicit `apply` action
 * of the tools route (sent by the Approve button) reaches this.
 */
export async function applyApprovedPreview(context: AssistantContext, kind: "plan" | "changes", previewId: string) {
  const discovery = await discover(context);
  const capability = kind === "plan" ? "planner_changes_v1" : "changes_v1";
  if (!discovery.capabilities.includes(capability)) throw new AssistantToolError("tool_unavailable");
  const data = await sakerRequest(
    context,
    discovery,
    "POST",
    kind === "plan" ? "planner/changes/apply" : "changes/apply",
    undefined,
    { preview_id: z.uuid().parse(previewId) },
  );
  const outcome = planOutcome.safeParse(data);
  if (outcome.success) throw new AssistantToolError(outcome.data.status === "conflict" ? "conflict" : "rejected");
  const result = applied.safeParse(data);
  if (!result.success || result.data.preview_id !== previewId) throw new SakerClientError("invalid_response");
  return { status: "applied" as const, preview_id: previewId, duplicate: result.data.duplicate, change_count: result.data.effects.length };
}

const STATUS: Record<AssistantErrorCode, number> = {
  invalid: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  expired: 410,
  too_large: 413,
  rejected: 422,
  rate_limited: 429,
  tool_unavailable: 501,
  waking: 503,
};
export const ERROR_MESSAGES: Record<AssistantErrorCode, string> = {
  invalid: "Invalid arguments. Check the documented bounds, dates and time zone.",
  unauthorized: "Your Saker session expired. Sign in again to continue.",
  forbidden: "This Saker account has not granted that permission.",
  not_found: "That record or preview was not found.",
  conflict: "This changed since the preview. Nothing was overwritten. Read the current record and make a new preview.",
  expired: "This preview expired. Ask the assistant for a new preview.",
  too_large: "The result is too large. Narrow the date window or lower the page size.",
  rejected: "Saker rejected these changes. Review the proposed fields; do not retry them unchanged.",
  rate_limited: "Saker is rate limiting requests. Try again in a minute.",
  tool_unavailable: "That tool is not available on this Saker server yet.",
  waking: "Saker may be waking up or temporarily unavailable. Wait a moment, then retry.",
};

export function errorCode(error: unknown): AssistantErrorCode {
  if (error instanceof AssistantToolError) return error.code;
  if (error instanceof AccessDenied) return error.status === 401 ? "unauthorized" : "forbidden";
  if (error instanceof SakerApiError) {
    if (error.status === 401) return "unauthorized";
    if (error.status === 403) return "forbidden";
    if (error.status === 404) return "not_found";
    if (error.status === 409) return "conflict";
    if (error.status === 410) return "expired";
    if (error.status === 413) return "too_large";
    if (error.status === 422) return "rejected";
    if (error.status === 429) return "rate_limited";
    if (error.status === 400) return "invalid";
    return "waking";
  }
  if (error instanceof SakerClientError) {
    if (error.code === "response_too_large") return "too_large";
    if (error.code === "invalid_query") return "invalid";
    if (error.code === "unsupported_capability") return "tool_unavailable";
  }
  if (error instanceof z.ZodError) return "invalid";
  // Timeouts, connection failures and cold starts on the API host.
  return "waking";
}
export function errorStatus(code: AssistantErrorCode) {
  return STATUS[code];
}
