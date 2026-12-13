import { randomUUID } from "node:crypto";
import { getRuntime } from "@/lib/connect-ai/runtime";
import { connectionOrigin } from "@/lib/connect-ai/config";
import {
  firstParty,
  firstPartyEmailOwnership,
  manageConnection,
  requireSameOrigin,
} from "@/lib/connect-ai/first-party";
import { availablePermissions } from "@/lib/connect-ai/available";
import {
  approve,
  clearRequestBinding,
  consentedPermissions,
  deny,
  errorPage,
  readRequestBinding,
  RequestExpired,
  RequestNotBound,
} from "@/lib/connect-ai/oauth-server";
import { emitOperationMetric } from "@/lib/connect-ai/telemetry";
import { AccessDenied } from "@/lib/mcp/access";
import { readBoundedText } from "@/lib/security/mutations";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
/** A consent form is a request id, a decision and a few permission names. */
const DECISION_BODY_BYTES = 4096;

/**
 * The consent page's Allow/Deny. Same-origin only; the athlete's live Saker
 * session creates the grant. The page asks for JSON and navigates itself, since
 * the site CSP (form-action 'self') would block a form redirect to the assistant.
 */
export async function POST(request: Request) {
  const json = /application\/json/i.test(request.headers.get("accept") ?? "");
  const see = (url: string) =>
    json ? Response.json({ location: url }, { headers }) : new Response(null, { status: 303, headers: { ...headers, Location: url } });
  const fail = (status: number, message: string) =>
    json ? Response.json({ error: message }, { status, headers }) : errorPage(status, message);
  const follow = (response: Response) => {
    const next = see(response.headers.get("location")!);
    // The request is spent; drop its browser-binding cookie.
    const cleared = r ? clearRequestBinding(r.config, id) : null;
    if (cleared) next.headers.append("Set-Cookie", cleared);
    return next;
  };
  const requestId = randomUUID();
  const started = performance.now();
  let outcome: "ok" | "forbidden" | "expired" | "unavailable" | "rejected" | "rate_limited" = "unavailable";
  const r = getRuntime();
  if (!r || r.config.authorizationServer !== "saker") return fail(404, "Assistant sign-in is not available yet.");
  const consent = (id: string) => connectionOrigin(r.config) + "/oauth/consent?request=" + encodeURIComponent(id);
  let id = "";
  try {
    requireSameOrigin(request, r.config);
    if (!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "") ||
        request.headers.has("content-encoding"))
      throw new AccessDenied(403);
    // Bounded whether or not Content-Length is sent (OP-AU-04): a chunked body
    // is cut off at the same 4 KiB instead of being read whole.
    let body: string;
    try {
      body = await readBoundedText(request, DECISION_BODY_BYTES);
    } catch {
      throw new AccessDenied(403);
    }
    const form = new URLSearchParams(body);
    id = form.get("request") ?? "";
    let user: Awaited<ReturnType<typeof firstParty>>;
    try {
      user = await firstParty();
    } catch (failure) {
      if (failure instanceof AccessDenied) return see("/login?next=" + encodeURIComponent("/oauth/consent?request=" + id));
      throw failure;
    }
    if (!(await r.store.rateLimit("website:" + user.owner))) {
      outcome = "rate_limited";
      return see(consent(id) + "&error=unavailable");
    }
    const binding = readRequestBinding(r.config, id, request.headers.get("cookie"));
    if (form.get("decision") === "deny") {
      outcome = "rejected";
      return follow(await deny(r.config, r.store, id, binding));
    }
    if (form.get("decision") !== "approve") throw new AccessDenied(403);
    const email = await firstPartyEmailOwnership();
    // The consent page explains the email gate; nothing is created here.
    if (email.enforcement_required && !email.verified) {
      outcome = "forbidden";
      return see(consent(id));
    }
    const available = await availablePermissions(r.config);
    const permissions = consentedPermissions(form.getAll("permission"), available);
    const response = follow(await approve(
      r.config,
      r.store,
      {
        async create(chosen) {
          const created = await manageConnection(r.config, user.token, "POST", chosen);
          if (!("id" in created)) throw new Error("Invalid connection");
          return { id: created.id, permissions: created.permissions };
        },
        async remove(connectionId) {
          await manageConnection(r.config, user.token, "DELETE", connectionId);
        },
      },
      { requestId: id, owner: user.owner, permissions, binding },
    ));
    outcome = "ok";
    return response;
  } catch (error) {
    // Never log provider errors, codes, tokens, or identity payloads.
    if (error instanceof RequestNotBound) {
      outcome = "forbidden";
      return fail(403, "This sign-in request was started in a different browser. Go back to your assistant and connect Saker again from this browser.");
    }
    if (error instanceof RequestExpired) {
      outcome = "expired";
      return fail(410, "This sign-in request expired or was already used. Go back to your assistant and connect Saker again.");
    }
    if (error instanceof AccessDenied) {
      outcome = "forbidden";
      return fail(403, "Saker could not create this connection. If you recently changed your Saker password or email, sign out and sign in again, then connect again from your assistant.");
    }
    return id ? see(consent(id) + "&error=unavailable") : fail(503, "Saker is temporarily unavailable. Wait a minute, then connect again from your assistant.");
  } finally {
    emitOperationMetric({ event: "link", request_id: requestId, latency_ms: Math.round(performance.now() - started), outcome });
  }
}
