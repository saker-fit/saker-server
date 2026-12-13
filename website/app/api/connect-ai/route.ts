import { NextResponse } from "next/server";
import { z } from "zod";
import { getRuntime } from "@/lib/connect-ai/runtime";
import { availablePermissions } from "@/lib/connect-ai/available";
import {
  firstParty,
  firstPartyEmailOwnership,
  manageConnection,
  requireSameOrigin,
} from "@/lib/connect-ai/first-party";
import { beginLink } from "@/lib/connect-ai/identity";
import { approveAndApply } from "@/lib/connect-ai/approve";
import { boundedJson, timeout } from "@/lib/connect-ai/http";
import { AccessDenied } from "@/lib/mcp/access";
import { CODE_SECONDS, hasLiveGrant } from "@/lib/connect-ai/oauth-server";
import { linkCookieName } from "@/lib/connect-ai/link-cookie";
import { randomUUID } from "node:crypto";
import { emitOperationMetric } from "@/lib/connect-ai/telemetry";
import {
  ASSISTANT_FAMILIES,
  connectionOrigin,
  linkTargets,
  pendingFamily,
  type AssistantFamily,
  type ConnectConfig,
} from "@/lib/connect-ai/config";
import { type Connection } from "@/lib/connect-ai/store";

// Approving checks the grant and then applies the change, each a Saker call with
// a 10 s budget (LIMITS.apiMilliseconds).
export const maxDuration = 20;
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const noStore = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};
function failure(error: unknown, requestId: string, started: number) {
  const status =
    error instanceof AccessDenied
      ? error.status
      : 503;
  emitOperationMetric({ event: "management", outcome: status === 401 ? "unauthorized" : status === 403 ? "forbidden" : "unavailable", request_id: requestId, latency_ms: Math.round(performance.now() - started) });
  return NextResponse.json(
    {
      error:
        status === 401
          ? "Sign in to Saker to continue."
          : status === 403
            ? "This action is not authorized."
            : "Saker may be waking up or temporarily unavailable. Wait a minute, then retry. Your existing access has not changed.",
    },
    { status, headers: { ...noStore, "X-Request-Id": requestId, ...(status === 503 ? { "Retry-After": "15" } : {}) } },
  );
}
function familyForHost(host: string | undefined): AssistantFamily | null {
  for (const [family, value] of Object.entries(ASSISTANT_FAMILIES))
    if (host && (value.hosts as readonly string[]).includes(host)) return family as AssistantFamily;
  return host === "localhost" ? "local" : null;
}
/** Which assistant a saved link belongs to, and whether it can authorize requests. */
function describe(c: ConnectConfig, local: Connection) {
  if (local.authority === "saker") {
    const family = familyForHost(local.clientHost);
    if (!family) return null;
    return { family, name: ASSISTANT_FAMILIES[family].name, clientId: local.clientId, host: local.clientHost!, pendingUntil: null, saker: true };
  }
  const pending = pendingFamily(local.clientId);
  if (pending)
    return {
      family: pending,
      name: ASSISTANT_FAMILIES[pending].name,
      clientId: null,
      host: null,
      pendingUntil: local.pendingUntil ?? 0,
    };
  const registered = c.clients.find((x) => x.id === local.clientId);
  if (registered)
    return {
      family: linkTargets(c).find((x) => x.id === registered.id)!.family,
      name: registered.name,
      clientId: registered.id,
      host: null,
      pendingUntil: null,
    };
  const family = c.dcr && local.clientHost ? familyForHost(local.clientHost) : null;
  if (!family) return null;
  return { family, name: local.clientName ?? "MCP client", clientId: local.clientId, host: local.clientHost!, pendingUntil: null };
}
export async function GET(request?: Request) {
  const requestId = randomUUID(); const started = performance.now();
  try {
    const r = getRuntime();
    if (!r) return NextResponse.json({ enabled: false }, { headers: noStore });
    if (request && new URL(request.url).origin !== connectionOrigin(r.config)) throw new AccessDenied(403);
    const user = await firstParty();
    const emailOwnership = await firstPartyEmailOwnership();
    const [result, available] = await Promise.all([
      manageConnection(r.config, user.token, "GET"),
      availablePermissions(r.config),
    ]);
    if (!("items" in result)) throw new Error("Invalid connection list");
    // Reconcile cleanup after an ambiguous callback/store failure using positive backend revocation evidence.
    await Promise.all(
      result.items
        .filter((x) => x.revoked_at)
        .map((x) => r.store.revoke(x.id, user.owner)),
    );
    const now = Date.now();
    const described = await Promise.all(
      result.items
        .filter((x) => !x.revoked_at)
        .map(async (item) => {
          const local = await r.store.connection(item.id);
          const owned = !!local && !local.revoked && local.owner === user.owner;
          const about = owned ? describe(r.config, local) : null;
          const bound = !!about && (await r.store.bindingMatches(local!));
          // An unclaimed link past its window can never authorize; retire its grant.
          if (bound && about.pendingUntil !== null && about.pendingUntil * 1000 <= now) {
            await manageConnection(r.config, user.token, "DELETE", item.id);
            await r.store.revoke(item.id, user.owner);
            return null;
          }
          // A Saker sign-in whose assistant never redeemed its code (or whose tokens were
          // revoked after refresh-token reuse) can never authorize again; retire it.
          if (bound && "saker" in about && !(await hasLiveGrant(r.store, item.id)) &&
              (local!.createdAt + CODE_SECONDS) * 1000 <= now) {
            await manageConnection(r.config, user.token, "DELETE", item.id);
            await r.store.revoke(item.id, user.owner);
            return null;
          }
          const waiting = bound && "saker" in about && !(await hasLiveGrant(r.store, item.id));
          const verifiedAt = bound && about.pendingUntil === null ? await r.store.verifiedAt(item.id) : null;
          return {
            id: item.id,
            permissions: item.permissions,
            created_at: item.created_at,
            client_id: bound ? about.clientId : null,
            family: about?.family ?? null,
            host: bound ? about.host : null,
            pending_until: bound && about.pendingUntil !== null ? new Date(about.pendingUntil * 1000).toISOString() : null,
            status: !bound ? "repair_required" : about.pendingUntil !== null || waiting ? "waiting" : verifiedAt ? "verified" : "linked",
            verified_at: verifiedAt,
            name: about?.name ?? (owned ? "AI assistant" : "AI connection"),
          };
        }),
    );
    const connections = described.filter((x) => x !== null);
    return NextResponse.json(
      {
        enabled: true,
        connections,
        owner: user.owner,
        email_ownership: emailOwnership,
        targets: linkTargets(r.config),
        available_permissions: available,
        dynamic_registration: !!r.config.dcr,
        authorization_server: r.config.authorizationServer,
      },
      { headers: noStore },
    );
  } catch (error) {
    return failure(error, requestId, started);
  }
}
const input = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("connect"),
    clientId: z.string().max(256),
    permissions: z.array(z.string().max(32)).max(16),
  }),
  z.strictObject({ action: z.literal("disconnect"), id: z.uuid() }),
  z.strictObject({
    action: z.literal("approve"),
    connectionId: z.uuid(),
    previewId: z.uuid(),
  }),
]);
export async function POST(request: Request) {
  const requestId = randomUUID(); const started = performance.now();
  try {
    const r = getRuntime();
    if (!r)
      return NextResponse.json(
        { error: "Connect AI is not available yet." },
        { status: 503, headers: noStore },
      );
    requireSameOrigin(request, r.config);
    if (
      !request.headers.get("content-type")?.startsWith("application/json") ||
      request.headers.has("content-encoding")
    )
      return NextResponse.json(
        { error: "Invalid request." },
        { status: 415, headers: noStore },
      );
    const user = await firstParty();
    if (!(await r.store.rateLimit("website:" + user.owner)))
      return NextResponse.json(
        { error: "Try again in a minute." },
        { status: 429, headers: { ...noStore, "Retry-After": "60" } },
      );
    if (!request.body) return NextResponse.json({ error: "Invalid request." }, { status: 400, headers: noStore });
    let rawBody: unknown;
    try { rawBody = await boundedJson(new Response(request.body), 4096, timeout(request.signal)); }
    catch (error) {
      if (error instanceof SyntaxError || error instanceof RangeError) return NextResponse.json({ error: "Invalid request." }, { status: error instanceof RangeError ? 413 : 400, headers: noStore });
      throw error;
    }
    const checkedBody = input.safeParse(rawBody);
    if (!checkedBody.success) return NextResponse.json({ error: "Invalid request." }, { status: 400, headers: noStore });
    const body = checkedBody.data;
    // Disconnect remains available without email proof. Creation and delegated
    // approval wait for the current-email gate before any outbound linking work.
    if (body.action !== "disconnect") {
      const proof = await firstPartyEmailOwnership();
      if (proof.enforcement_required && !proof.verified) return NextResponse.json({
        error: "Verify ownership of your current Saker email before connecting AI.",
        code: "email_verification_required", verification_url: "/auth/verify-email",
      }, {status:403,headers:noStore});
    }
    if (body.action === "connect") {
      // With saker.fit as the authorization server, assistants start the connection themselves.
      if (r.config.authorizationServer === "saker")
        return NextResponse.json(
          { error: "Add Saker in your assistant with the URL shown on this page; it will ask you to sign in to Saker." },
          { status: 409, headers: noStore },
        );
      const available: string[] = await availablePermissions(r.config);
      if (body.permissions.some((p) => !available.includes(p)))
        return NextResponse.json(
          { error: "One of these permissions is not available yet. Refresh and choose again." },
          { status: 409, headers: noStore },
        );
      const { state, url } = await beginLink(
        r.config,
        r.store,
        user.owner,
        body.clientId,
        body.permissions,
      );
      const response = NextResponse.json({ url }, { headers: noStore });
      response.cookies.set(linkCookieName(state)!, state, {
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        path: "/",
        maxAge: 600,
      });
      return response;
    }
    if (body.action === "disconnect") {
      // Backend revocation is authoritative and awaited; even a local cleanup outage cannot restore access.
      await manageConnection(r.config, user.token, "DELETE", body.id);
      await r.store.revoke(body.id, user.owner);
      return NextResponse.json({ revoked: true }, { headers: noStore });
    }
    const applied = await approveAndApply(r, user.owner, body.connectionId, body.previewId, request.signal);
    if (applied.kind !== "applied")
      return NextResponse.json(
        {
          error: applied.kind === "conflict"
            ? "Your Saker data changed after this preview, so nothing was saved. Ask your assistant for a new preview."
            : "This preview expired. Ask your assistant for a new preview.",
        },
        { status: applied.kind === "conflict" ? 409 : 410, headers: noStore },
      );
    return NextResponse.json(
      { approved: true, applied: true, duplicate: applied.duplicate, previewId: body.previewId },
      { headers: noStore },
    );
  } catch (error) {
    return failure(error, requestId, started);
  }
}
