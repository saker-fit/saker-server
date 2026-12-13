import { NextRequest, NextResponse } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseStatelessClient } from "@/lib/supabase/stateless";
import { normalizeInternalRedirectPath } from "@/lib/auth/redirect";
import { requireMutationOrigin } from "@/lib/security/mutations";
import { recordVerifiedEmailOwnership } from "@/lib/auth/email-ownership";
import { clearPendingSignup, readPendingSignup } from "@/lib/auth/pending-signup";
import { requestOrigin } from "@/lib/security/request-origin";

export const dynamic = "force-dynamic";
// Recovery has its own page; invites are not sent to this route.
const confirmationTypes = new Set(["signup", "email", "email_change", "magiclink"]);

/**
 * /auth/ pages are served with `Referrer-Policy: no-referrer`, so browsers send
 * `Origin: null` with the Confirm email form post. `Sec-Fetch-Site`, which only
 * the browser sets, still shows the post came from a Saker page; a cross-site
 * form gets `cross-site`. Anything else must pass the usual origin check.
 */
function requireConfirmationOrigin(request: NextRequest) {
  if (request.headers.get("origin") === "null" && request.headers.get("sec-fetch-site") === "same-origin") return;
  requireMutationOrigin(request);
}

export async function GET(request: NextRequest) {
  // Email scanners and prefetches must not spend a one-use confirmation token.
  const destination = new URL("/auth/confirm-email", requestOrigin(request));
  for (const key of ["token_hash", "type", "code", "next"]) {
    const value = request.nextUrl.searchParams.get(key);
    if (value && value.length <= 4096) destination.searchParams.set(key, value);
  }
  const response = NextResponse.redirect(destination, 303);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

export async function POST(request: NextRequest) {
  let params: URLSearchParams;
  try {
    requireConfirmationOrigin(request);
    if (request.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded" || request.headers.has("content-encoding")) throw new Error("Unsupported form");
    const reader = request.body?.getReader();
    if (!reader) throw new Error("Missing form");
    const chunks: Uint8Array[] = []; let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 16_384) { await reader.cancel(); throw new Error("Form too large"); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const body = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; }
    params = new URLSearchParams(new TextDecoder("utf-8", { fatal: true }).decode(body));
    if ([...params.keys()].some(key => !["token_hash", "type", "code", "next"].includes(key) || params.getAll(key).length !== 1)) throw new Error("Invalid form");
  } catch {
    return NextResponse.json({ error: "Invalid confirmation request. Open the link and confirm from the Saker page." }, { status: 400, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
  }
  const next = normalizeInternalRedirectPath(params.get("next"), "/dashboard");
  let confirmed = false;
  let providerAccepted = false;
  let appSignup = false;
  let otherAccount = false;
  let nameAccount = false;
  try {
    const supabase = await createSupabaseServerClient();
    const tokenHash = params.get("token_hash");
    const type = params.get("type");
    const code = params.get("code");
    if (tokenHash && tokenHash.length <= 4096 && type && confirmationTypes.has(type) && !code) {
      // Who is signed in here already, if anyone. A token for another account
      // must never silently replace that session (someone could send their own
      // link so that the victim's next logs land in the sender's account).
      let currentUserId: string | null = null;
      try {
        currentUserId = (await supabase.auth.getUser()).data.user?.id ?? null;
      } catch { currentUserId = null; }
      // Redeem the token on a client that keeps nothing, then decide.
      const verifier = createSupabaseStatelessClient();
      const { data, error } = await verifier.auth.verifyOtp({ token_hash: tokenHash, type: type as EmailOtpType });
      providerAccepted = !error;
      if (!error) {
        const tokenUserId = data.user?.id ?? data.session?.user?.id ?? null;
        if (currentUserId && tokenUserId && currentUserId !== tokenUserId) {
          otherAccount = true;
          if (data.session) await verifier.auth.signOut({ scope: "local" }).catch(() => undefined);
        } else if (data.session) {
          const adopted = await supabase.auth.setSession({ access_token: data.session.access_token, refresh_token: data.session.refresh_token });
          if (adopted.error) providerAccepted = false;
        }
        confirmed = providerAccepted && await recordVerifiedEmailOwnership(data.user);
        // The confirm-signup email's fallback link carries no `next`. Unless
        // this browser holds the matching web sign-up, the account was made
        // in the Saker app: say the email is confirmed and send them back.
        let webSignup = false;
        if (type === "signup" && !otherAccount) {
          const pending = await readPendingSignup();
          webSignup = Boolean(pending && data.user?.email && pending.email.toLowerCase() === data.user.email.toLowerCase());
          if (webSignup) await clearPendingSignup();
          else if (!params.has("next")) appSignup = true;
        }
        // Signed in by this link from a signed-out browser that did not start a
        // sign-up here: show which account it is before going on.
        nameAccount = !otherAccount && !currentUserId && Boolean(data.session) && !webSignup;
      }
    } else if (code && code.length <= 4096 && !tokenHash && !type) {
      // PKCE: only the browser that started the flow holds the verifier.
      const { data, error } = await supabase.auth.exchangeCodeForSession(code);
      providerAccepted = !error;
      if (!error) confirmed = await recordVerifiedEmailOwnership(data.user);
    }
  } catch { /* Do not log mail tokens, codes, or private provider messages. */ }
  let destination: URL;
  if (otherAccount) {
    destination = new URL("/auth/confirm-email", requestOrigin(request));
    destination.searchParams.set("status", "other_account");
  } else if (appSignup) {
    destination = new URL("/auth/confirm-email", requestOrigin(request));
    destination.searchParams.set("status", "confirmed");
  } else if (confirmed && nameAccount) {
    destination = new URL("/auth/confirm-email", requestOrigin(request));
    destination.searchParams.set("status", "signed_in");
    destination.searchParams.set("next", next);
  } else {
    destination = new URL(confirmed ? next : providerAccepted ? "/auth/verify-email" : "/auth/confirm-email", requestOrigin(request));
    if (!confirmed) destination.searchParams.set("status", providerAccepted ? "retry" : "expired");
  }
  const response = NextResponse.redirect(destination, 303);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}
