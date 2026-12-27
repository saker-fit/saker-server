"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { deleteSakerAccount } from "@/lib/account-deletion/delete-account";
import { buildLoginUrl } from "@/lib/auth/redirect";
import { CAPTCHA_REQUIRED_MESSAGE, isCaptchaError, readCaptchaToken } from "@/lib/auth/turnstile";
import { getSakerAccountUser } from "@/lib/auth/saker-account";
import { checkRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const DELETE_ACCOUNT_PATH = "/delete-account";
const DELETE_ACCOUNT_SUCCESS_COOKIE = "delete-account-success";

type DeleteAccountActionState = {
  ok: boolean;
  message: string;
};

function failure(message: string): DeleteAccountActionState {
  return { ok: false, message };
}

const GENERIC_DELETION_FAILURE =
  "Account deletion failed. No deletion was confirmed from the website.";
const UNCONFIRMED_DELETION =
  "We couldn't confirm the deletion. Contact support@saker.fit before trying again.";

/** OPF-02: an admin account is never deleted while it holds the role. */
const ADMIN_ACCOUNT_MESSAGE =
  "This account has a Saker admin role, so it cannot be deleted. Ask another admin to remove the admin role first, then delete the account. Nothing was deleted.";
const ADMIN_DB_ERROR = "admin_account_cannot_be_deleted";

const isAdminRefusal = (value: unknown) => typeof value === "string" && value.includes(ADMIN_DB_ERROR);

// Thrown deletion errors carry internal stage and database text; never show it.
// The one exception is the database's fixed admin-role refusal code.
function toErrorMessage(error: unknown) {
  return isAdminRefusal((error as { message?: unknown } | null)?.message) ? ADMIN_ACCOUNT_MESSAGE : GENERIC_DELETION_FAILURE;
}

function getBackendFailureMessage(data: unknown) {
  if (!data || typeof data !== "object") {
    return UNCONFIRMED_DELETION;
  }

  const payload = data as Record<string, unknown>;
  const status = typeof payload.status === "string" ? payload.status.trim().toLowerCase() : null;
  if (status === "deleted_receipt_pending") {
    return payload.deleted === true && payload.deletion_verified === true && payload.receipt_pending === true
      ? null : "Account deletion was not fully verified.";
  }
  const explicitError =
    typeof payload.error === "string" && payload.error.trim().length > 0 ? payload.error.trim() : null;
  if (explicitError) {
    if (explicitError === "deletion_in_progress") {
      return "Account deletion is already in progress. Please wait a few minutes and try again.";
    }
    if (isAdminRefusal(explicitError)) return ADMIN_ACCOUNT_MESSAGE;
    if (explicitError === "deletion_verification_pending") return "Deletion could not be fully verified. Some steps may have finished; keep your request reference and contact support instead of starting another deletion.";

    return GENERIC_DELETION_FAILURE;
  }

  const failed =
    payload.success === false ||
    payload.ok === false ||
    status === "error" ||
    status === "failed" ||
    status === "partial" ||
    status === "incomplete" ||
    status === "pending";
  if (failed) {
    return UNCONFIRMED_DELETION;
  }

  const succeeded =
    payload.success === true ||
    payload.ok === true ||
    payload.deleted === true ||
    status === "success" ||
    status === "completed" ||
    status === "deleted";
  if (succeeded) {
    return null;
  }

  return UNCONFIRMED_DELETION;
}

export async function deleteAccountAction(
  _: DeleteAccountActionState,
  formData: FormData,
): Promise<DeleteAccountActionState> {
  const cookieStore = await cookies();
  cookieStore.delete(DELETE_ACCOUNT_SUCCESS_COOKIE);

  const supabase = await createSupabaseServerClient();
  const {
    data: { user: authUser },
    error: userError,
  } = await supabase.auth.getUser();
  const user = getSakerAccountUser(authUser);

  if (userError || !user) {
    redirect(buildLoginUrl(DELETE_ACCOUNT_PATH));
  }

  if (formData.get("acknowledge") !== "on") {
    return failure("You must confirm that account deletion is permanent before continuing.");
  }

  const confirmation = String(formData.get("confirmation") ?? "").trim().toUpperCase();
  if (confirmation !== "DELETE") {
    return failure("Type DELETE to confirm account deletion.");
  }

  // Refused before the password check and before anything is removed: the
  // database guard (delete_account_owned_data) would only stop it part-way.
  try {
    const { data: isAdmin, error: adminError } = await supabase.rpc("is_admin", { uid: user.id });
    if (adminError) return failure("Account deletion could not be checked right now. Wait a moment and try again.");
    if (isAdmin === true) return failure(ADMIN_ACCOUNT_MESSAGE);
  } catch {
    return failure("Account deletion could not be checked right now. Wait a moment and try again.");
  }

  const password = String(formData.get("password") ?? "");
  if (!user.email || !password || password.length > 256) {
    return failure("Confirm your current password before permanently deleting this account.");
  }
  if (!(await checkRateLimit(RATE_LIMITS.passwordCheck, user.id)).allowed) {
    return failure("Too many tries. Wait a minute and try again.");
  }
  let accessToken: string | null = null;
  // Verify fresh credentials against this exact validated owner; never accept a
  // submitted account identifier or rely only on an old browser session.
  try {
    const { data: reauthenticated, error: reauthenticationError } = await supabase.auth.signInWithPassword({
      email: user.email, password,
      // Password sign-in is CAPTCHA-protected on the hosted project.
      options: { captchaToken: readCaptchaToken(formData) },
    });
    if (reauthenticationError && isCaptchaError(reauthenticationError)) return failure(CAPTCHA_REQUIRED_MESSAGE);
    if (reauthenticationError || reauthenticated.user?.id !== user.id) {
      return failure("Password confirmation failed. Try again or reset your password first.");
    }
    accessToken = reauthenticated.session?.access_token ?? null;
  } catch {
    return failure("Password confirmation is temporarily unavailable. Wait a moment and try again.");
  }

  let deletionFailure: string | null = null;
  let receiptPending = false;
  let requestReference: string | null = null;

  try {
    // No IP address or browser string: the request row outlives the account,
    // and the deletion audit needs neither (privacy review W3-I3).
    const result = await deleteSakerAccount({
      accessToken,
      idempotencyKey: globalThis.crypto?.randomUUID?.() ?? null,
      requestMetadata: { surface: "website" },
      userId: user.id,
    });
    deletionFailure = getBackendFailureMessage(result);
    receiptPending = result.status === "deleted_receipt_pending" && !deletionFailure;
    if (typeof result.request_id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(result.request_id)) requestReference = result.request_id;

    if (deletionFailure) {
      console.error("[delete-account] backend request failed");
    }
  } catch (error) {
    deletionFailure = toErrorMessage(error);
    console.error("[delete-account] unexpected invocation failure");
  }

  if (deletionFailure) {
    return failure(deletionFailure + (requestReference ? " Request reference: " + requestReference : ""));
  }

  try {
    const { error: signOutError } = await supabase.auth.signOut({ scope: "local" });
    if (signOutError) {
      console.warn("[delete-account] sign-out after deletion failed");
    }
  } catch {
    console.warn("[delete-account] sign-out after deletion threw");
  }

  cookieStore.set(DELETE_ACCOUNT_SUCCESS_COOKIE, receiptPending ? "pending" + (requestReference ? ":" + requestReference : "") : "1", {
    httpOnly: true,
    maxAge: receiptPending ? 300 : 30,
    path: "/",
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
  });

  redirect("/account-deletion");
}
