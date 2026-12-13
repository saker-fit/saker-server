import { NextResponse } from "next/server";
import { z } from "zod";
import { assistantRuntime, type AssistantRuntime } from "@/lib/assistant/runtime";
import { firstParty } from "@/lib/connect-ai/first-party";
import { boundedJson, timeout } from "@/lib/connect-ai/http";
import { AccessDenied } from "@/lib/mcp/access";
import { CHAT_TOOL_NAMES } from "@/lib/assistant/catalog";
import {
  ASSISTANT_LIMITS,
  ERROR_MESSAGES,
  applyApprovedPreview,
  availableToolNames,
  errorCode,
  errorStatus,
  runChatTool,
  type AssistantContext,
} from "@/lib/assistant/server";
import type { AssistantErrorCode } from "@/lib/assistant/types";
import { requestOrigin } from "@/lib/security/request-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const noStore = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
const MAX_BODY_BYTES = ASSISTANT_LIMITS.previewArgumentBytes + 1024;

// The model's tool calls arrive as `tool` (read and preview names only). The
// separate `apply` action is sent solely by an approval card's Approve button.
const input = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("tool"),
    name: z.enum(CHAT_TOOL_NAMES),
    input: z.record(z.string(), z.unknown()),
  }),
  z.strictObject({
    action: z.literal("apply"),
    kind: z.enum(["plan", "changes"]),
    preview_id: z.uuid(),
  }),
]);

function failure(code: AssistantErrorCode) {
  const status = errorStatus(code);
  return NextResponse.json(
    { ok: false, error: { code, message: ERROR_MESSAGES[code] } },
    {
      status,
      headers: {
        ...noStore,
        ...(status === 503 ? { "Retry-After": "10" } : status === 429 ? { "Retry-After": "60" } : {}),
      },
    },
  );
}

/**
 * Same-origin fetch only. The page may be served from saker.fit or
 * app.saker.fit, so the Origin must equal this request's own origin, and fetch
 * metadata (when the browser sends it) must say same-origin, non-navigational.
 */
function requireSameOriginFetch(request: Request, originRequired: boolean) {
  const origin = requestOrigin(request);
  const sent = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  const mode = request.headers.get("sec-fetch-mode");
  const dest = request.headers.get("sec-fetch-dest");
  if (
    (originRequired ? sent !== origin : sent !== null && sent !== origin) ||
    (site !== null && site !== "same-origin") ||
    (mode !== null && mode !== "cors" && mode !== "same-origin") ||
    (dest !== null && dest !== "empty")
  )
    throw new AccessDenied(403);
}

function context(r: AssistantRuntime, token: string, request: Request): AssistantContext {
  return { api: r.api, token, signal: request.signal };
}

/** Tools Saker currently advertises for this athlete (capability-gated discovery). */
export async function GET(request: Request) {
  try {
    const r = assistantRuntime();
    if (!r) return NextResponse.json({ enabled: false, tools: [] }, { headers: noStore });
    requireSameOriginFetch(request, false);
    const user = await firstParty();
    const tools = await availableToolNames(context(r, user.token, request));
    return NextResponse.json({ enabled: true, tools }, { headers: noStore });
  } catch (error) {
    return failure(errorCode(error));
  }
}

export async function POST(request: Request) {
  try {
    const r = assistantRuntime();
    if (!r) return failure("tool_unavailable");
    requireSameOriginFetch(request, true);
    if (!request.headers.get("content-type")?.startsWith("application/json") || request.headers.has("content-encoding"))
      return NextResponse.json({ ok: false, error: { code: "invalid", message: "Invalid request." } }, { status: 415, headers: noStore });
    const user = await firstParty();
    if (!(await r.rateLimit("assistant:" + user.owner))) return failure("rate_limited");
    if (!request.body) return failure("invalid");
    let raw: unknown;
    try {
      raw = await boundedJson(new Response(request.body), MAX_BODY_BYTES, timeout(request.signal));
    } catch (error) {
      if (error instanceof RangeError) return failure("too_large");
      if (error instanceof SyntaxError) return failure("invalid");
      throw error;
    }
    const parsed = input.safeParse(raw);
    if (!parsed.success) return failure("invalid");
    const body = parsed.data;
    const ctx = context(r, user.token, request);
    if (body.action === "apply") {
      const receipt = await applyApprovedPreview(ctx, body.kind, body.preview_id);
      return NextResponse.json({ ok: true, receipt }, { headers: noStore });
    }
    const run = await runChatTool(ctx, body.name, body.input);
    return NextResponse.json({ ok: true, ...run }, { headers: noStore });
  } catch (error) {
    // Never log upstream errors, arguments, tokens or results.
    return failure(errorCode(error));
  }
}
