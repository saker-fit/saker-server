import { NextResponse } from "next/server";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { getRuntime } from "@/lib/connect-ai/runtime";
import { bearerFirstParty } from "@/lib/connect-ai/first-party";
import { approveAndApply, assistantName, ownedPreview, previewDomains } from "@/lib/connect-ai/approve";
import { boundedJson, timeout } from "@/lib/connect-ai/http";
import { isChangesetPreview } from "@/lib/connect-ai/store";
import { emitOperationMetric } from "@/lib/connect-ai/telemetry";
import { AccessDenied } from "@/lib/mcp/access";

// The Saker app's review of a Connect AI preview, opened from the same
// https://saker.fit/connect-ai/review/<id>?connection=<id> link the assistant
// shows. The app sends its own Supabase session as a bearer token; approval and
// apply reuse the website's Approve checks and approval-bound delegation.
// Approving checks the grant and then applies the change, each a Saker call with
// a 10 s budget (LIMITS.apiMilliseconds).
export const maxDuration = 20;
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noStore = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};
function reply(status: number, code: string, error: string, extra: Record<string, string> = {}) {
  return NextResponse.json({ code, error }, { status, headers: { ...noStore, ...extra } });
}
function failure(error: unknown, requestId: string, started: number) {
  const status = error instanceof AccessDenied ? error.status : 503;
  emitOperationMetric({
    event: "management",
    outcome: status === 401 ? "unauthorized" : status === 403 ? "forbidden" : "unavailable",
    request_id: requestId,
    latency_ms: Math.round(performance.now() - started),
  });
  const headers: Record<string, string> = { "X-Request-Id": requestId, ...(status === 503 ? { "Retry-After": "15" } : {}) };
  if (status === 401) return reply(401, "sign_in_required", "Sign in to Saker to continue.", headers);
  if (status === 403)
    return reply(403, "not_authorized", "This review belongs to a different Saker account, or the assistant no longer has access.", headers);
  return reply(503, "unavailable", "Saker may be waking up or temporarily unavailable. Wait a minute, then retry.", headers);
}
const expired = () => reply(410, "preview_expired", "This preview expired. Ask your assistant for a new preview.");
const ids = z.strictObject({ connectionId: z.uuid(), previewId: z.uuid() });

export async function GET(request: Request) {
  const requestId = randomUUID(); const started = performance.now();
  try {
    const r = getRuntime();
    if (!r) return reply(503, "unavailable", "Connect AI is not available yet.");
    const url = new URL(request.url);
    const checked = ids.safeParse({ connectionId: url.searchParams.get("connection"), previewId: url.searchParams.get("preview") });
    if (!checked.success || [...url.searchParams.keys()].length !== 2) return reply(400, "invalid_request", "Invalid request.");
    const user = await bearerFirstParty(request);
    if (!(await r.store.rateLimit("website:" + user.owner)))
      return reply(429, "rate_limited", "Try again in a minute.", { "Retry-After": "60" });
    const { connection, preview } = await ownedPreview(r, user.owner, checked.data.connectionId, checked.data.previewId);
    if (!preview) return expired();
    return NextResponse.json(
      {
        assistant: assistantName(r.config, connection),
        kind: isChangesetPreview(preview) ? "changeset" : "plan",
        approved: await r.store.approved(connection, preview.preview_id),
        domains: previewDomains(preview),
        preview,
      },
      { headers: noStore },
    );
  } catch (error) {
    return failure(error, requestId, started);
  }
}

export async function POST(request: Request) {
  const requestId = randomUUID(); const started = performance.now();
  try {
    const r = getRuntime();
    if (!r) return reply(503, "unavailable", "Connect AI is not available yet.");
    if (!request.headers.get("content-type")?.startsWith("application/json") || request.headers.has("content-encoding"))
      return reply(415, "invalid_request", "Invalid request.");
    const user = await bearerFirstParty(request);
    if (!(await r.store.rateLimit("website:" + user.owner)))
      return reply(429, "rate_limited", "Try again in a minute.", { "Retry-After": "60" });
    if (!request.body) return reply(400, "invalid_request", "Invalid request.");
    let rawBody: unknown;
    try { rawBody = await boundedJson(new Response(request.body), 4096, timeout(request.signal)); }
    catch (error) {
      if (error instanceof SyntaxError || error instanceof RangeError)
        return reply(error instanceof RangeError ? 413 : 400, "invalid_request", "Invalid request.");
      throw error;
    }
    const checked = ids.safeParse(rawBody);
    if (!checked.success) return reply(400, "invalid_request", "Invalid request.");
    // Same current-email gate as the website's Approve.
    const proof = await user.emailOwnership();
    if (proof.enforcement_required && !proof.verified)
      return reply(403, "email_verification_required", "Verify ownership of your current Saker email on saker.fit before approving AI changes.");
    const outcome = await approveAndApply(r, user.owner, checked.data.connectionId, checked.data.previewId, request.signal);
    if (outcome.kind === "expired") return expired();
    if (outcome.kind === "conflict")
      return reply(409, "change_conflict", "Your Saker data changed after this preview, so nothing was saved. Ask your assistant for a new preview.");
    return NextResponse.json(
      { approved: true, applied: true, duplicate: outcome.duplicate, domains: outcome.domains, previewId: checked.data.previewId },
      { headers: noStore },
    );
  } catch (error) {
    return failure(error, requestId, started);
  }
}
