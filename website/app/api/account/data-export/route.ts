import { NextResponse } from "next/server";

import { checkPasswordWithoutSession } from "@/lib/auth/password-check";
import { getSakerAccountUser } from "@/lib/auth/saker-account";
import { CAPTCHA_REQUIRED_MESSAGE } from "@/lib/auth/turnstile";
import { buildFullDataExport, serializeFullDataExport } from "@/lib/data-export/service";
import { reportDiagnostic } from "@/lib/security/diagnostics";
import { MutationRequestError, readBoundedText, requireMutationOrigin } from "@/lib/security/mutations";
import { RATE_LIMITS, checkRateLimit } from "@/lib/security/rate-limit";
import { createSupabaseServerClient } from "@/lib/supabase/server";

// Reads every table the account owns; a large account needs more than the default time.
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "private, no-store" };

function jsonError(error: string, status: number, headers: Record<string, string> = {}) {
  return NextResponse.json({ error }, { status, headers: { ...NO_STORE, ...headers } });
}

const MAX_BODY_BYTES = 8192;

/** `{ password, captchaToken }`, or null for anything else. */
async function readConfirmation(request: Request): Promise<{ password: string; captchaToken?: string } | null> {
  if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") return null;
  try {
    // Stops reading past the limit instead of buffering the whole body first.
    const text = await readBoundedText(request, MAX_BODY_BYTES);
    const body = JSON.parse(text) as { password?: unknown; captchaToken?: unknown };
    if (typeof body.password !== "string" || !body.password || body.password.length > 256) return null;
    const captchaToken = typeof body.captchaToken === "string" && body.captchaToken.length <= 4096 ? body.captchaToken : undefined;
    return { password: body.password, captchaToken };
  } catch {
    return null;
  }
}

/**
 * "Download all my data": every row the signed-in account owns, as one JSON
 * file. Nobody can ask for another account's data: the rows are read with the
 * person's own session. A live session is not enough on its own (an unlocked
 * computer, a stolen cookie): the current password is confirmed for every
 * export, as for email change and deletion, without replacing the session.
 */
export async function POST(request: Request) {
  try {
    requireMutationOrigin(request);
  } catch (error) {
    if (error instanceof MutationRequestError) return jsonError(error.message, error.status);
    throw error;
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user: authUser },
  } = await supabase.auth.getUser();
  const user = getSakerAccountUser(authUser);
  if (!user) return jsonError("Sign in again to download your data.", 401);

  const limit = await checkRateLimit(RATE_LIMITS.dataExport, user.id);
  if (!limit.allowed) {
    return jsonError(`Too many downloads. Try again in ${limit.retryAfterSeconds} seconds.`, 429, {
      "Retry-After": String(limit.retryAfterSeconds),
    });
  }

  const confirmation = await readConfirmation(request);
  if (!confirmation) return jsonError("Enter your current password to download your data.", 400);
  const check = await checkPasswordWithoutSession({
    userId: user.id,
    email: user.email,
    password: confirmation.password,
    captchaToken: confirmation.captchaToken,
  });
  if (check === "captcha") return jsonError(CAPTCHA_REQUIRED_MESSAGE, 400);
  if (check === "unavailable") return jsonError("Password confirmation is temporarily unavailable. Wait a moment and try again.", 503);
  if (check !== "ok") return jsonError("Password confirmation failed. Try again or reset your password first.", 403);

  const now = new Date();
  let document: Awaited<ReturnType<typeof buildFullDataExport>>;
  try {
    document = await buildFullDataExport({ client: supabase, userId: user.id, now });
  } catch (error) {
    reportDiagnostic("account.data_export", "failed", error);
    return jsonError("Your data could not be exported right now. Try again later.", 500);
  }

  // Everything is read before the first byte is sent, so the status header is
  // true; the body is then streamed in pieces rather than built as one string.
  const pieces = serializeFullDataExport(document);
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = pieces.next();
      if (next.done) controller.close();
      else controller.enqueue(encoder.encode(next.value));
    },
  });

  return new Response(body, {
    status: 200,
    headers: {
      ...NO_STORE,
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="saker-data-${now.toISOString().slice(0, 10)}.json"`,
      "X-Saker-Export-Status": document.complete ? "complete" : "partial",
    },
  });
}
