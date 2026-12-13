import { NextRequest, NextResponse } from "next/server";
import { getRuntime } from "@/lib/connect-ai/runtime";
import { firstParty, firstPartyEmailOwnership, manageConnection } from "@/lib/connect-ai/first-party";
import { finishLinkIdentity, LinkStateUnavailable, IdentityEmailVerificationRequired } from "@/lib/connect-ai/identity";
import { linkCookieName } from "@/lib/connect-ai/link-cookie";
import { randomUUID } from "node:crypto";
import { emitOperationMetric } from "@/lib/connect-ai/telemetry";
import { AccessDenied } from "@/lib/mcp/access";
import { errors } from "jose";
import { connectionOrigin, pendingFamily, PENDING_LINK_SECONDS } from "@/lib/connect-ai/config";
import { providerRefusalReason } from "@/lib/connect-ai/link-errors";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest) {
  const requestId = randomUUID(); const started = performance.now();
  const r = getRuntime();
  if (!r)
    return NextResponse.json(
      { error: "Connect AI is unavailable." },
      { status: 503 },
    );
  let result = "link_failed";
  const state = request.nextUrl.searchParams.get("state") ?? "";
  const cookieName = linkCookieName(state);
  const legacyCookieMatches = !!state && request.cookies.get("__Host-saker-ai-link")?.value === state;
  let linkedClientId: string | undefined;
  let reason: string | undefined;
  try {
    if (![r.config.origin, connectionOrigin(r.config)].includes(request.nextUrl.origin))
      throw new AccessDenied(403);
    const user = await firstParty();
    const email = await firstPartyEmailOwnership();
    if (email.enforcement_required && !email.verified) {
      result = "email_verification_required";
      throw new AccessDenied(403);
    }
    if (r.config.requireVerifiedEmail && request.nextUrl.searchParams.get("error") === "access_denied" && request.nextUrl.searchParams.get("error_description") === "saker_email_verification_required") throw new IdentityEmailVerificationRequired();
    // The sign-in service answered with an error instead of a code: say which kind,
    // from a fixed list, so the page can explain it instead of a generic failure.
    reason = providerRefusalReason(request.nextUrl.searchParams.get("error"), request.nextUrl.searchParams.get("error_description"));
    if (reason) {
      result = "provider_refused";
      throw new AccessDenied(401);
    }
    const identity = await finishLinkIdentity(
      r.config,
      r.store,
      {
        owner: user.owner,
        state,
        cookieState: cookieName ? request.cookies.get(cookieName)?.value ?? (legacyCookieMatches ? state : "") : "",
        callbackOrigin: request.nextUrl.origin,
        code: request.nextUrl.searchParams.get("code") ?? "",
      },
      r.keys,
    );
    const created = await manageConnection(
      r.config,
      user.token,
      "POST",
      identity.permissions,
    );
    if (!("id" in created)) throw new Error("Invalid link");
    let bound = false;
    try {
      bound = await r.store.bind({
        id: created.id,
        owner: user.owner,
        identity: identity.identity,
        clientId: identity.clientId,
        permissions: created.permissions,
        createdAt: Math.floor(Date.now() / 1000),
        revoked: false,
        // A family link waits for the assistant's first verified token; see store.claim.
        ...(pendingFamily(identity.clientId)
          ? { pendingUntil: Math.floor(Date.now() / 1000) + PENDING_LINK_SECONDS }
          : {}),
      });
    } finally {
      // An ambiguous storage failure must not leave a usable orphaned delegation.
      if (!bound) {
        await manageConnection(r.config, user.token, "DELETE", created.id);
        await r.store.revoke(created.id, user.owner);
      }
    }
    if (!bound) throw new AccessDenied(403);
    result = "connected";
    linkedClientId = identity.clientId;
  } catch (error) {
    if (error instanceof IdentityEmailVerificationRequired) result = "identity_email_unverified";
    else if (error instanceof LinkStateUnavailable) result = "link_expired";
    else if (!(error instanceof AccessDenied) && !(error instanceof errors.JOSEError && !(error instanceof errors.JWKSTimeout) && !(error instanceof errors.JWKSInvalid) && !(error instanceof errors.JWKInvalid))) result = "link_unavailable";
    /* Never log provider errors, codes, tokens, or identity payloads. */
  }
  const destination = new URL("/connect-ai", connectionOrigin(r.config));
  emitOperationMetric({ event: "link", request_id: requestId, latency_ms: Math.round(performance.now() - started), outcome: result === "connected" ? "ok" : result === "link_expired" ? "expired" : ["link_failed", "provider_refused", "email_verification_required", "identity_email_unverified"].includes(result) ? "forbidden" : "unavailable" });
  destination.searchParams.set("status", result);
  if (linkedClientId) destination.searchParams.set("client", linkedClientId);
  if (result === "provider_refused" && reason) destination.searchParams.set("reason", reason);
  const response = NextResponse.redirect(destination, 303);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  if (cookieName) response.cookies.set(cookieName, "", {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  if (legacyCookieMatches) response.cookies.set("__Host-saker-ai-link", "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
  return response;
}
