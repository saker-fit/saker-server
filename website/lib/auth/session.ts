import { redirect } from "next/navigation";

import { buildLoginUrl } from "@/lib/auth/redirect";
import { getSakerAccountUser } from "@/lib/auth/saker-account";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export class AuthDependencyError extends Error {
  readonly code = "auth_dependency_unavailable";
  readonly retryable = true;

  constructor() {
    super("Sign-in is temporarily unavailable. Try again shortly.");
    this.name = "AuthDependencyError";
  }
}

function isMissingOrInvalidSession(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const { name, code, status } = error as { name?: string; code?: string; status?: number };
  if (typeof status === "number" && (status === 429 || status >= 500)) return false;
  return (
    name === "AuthSessionMissingError" ||
    name === "AuthInvalidJwtError" ||
    [
      "bad_jwt",
      "session_not_found",
      "session_expired",
      "user_not_found",
      "refresh_token_not_found",
      "refresh_token_already_used",
      "invalid_credentials",
    ].includes(code ?? "") ||
    ((status === 401 || status === 403) && !code)
  );
}

export async function getSessionUser() {
  const supabase = await createSupabaseServerClient();
  let result;
  try {
    result = await supabase.auth.getUser();
  } catch (error) {
    if (isMissingOrInvalidSession(error)) return null;
    throw new AuthDependencyError();
  }
  if (result.error) {
    if (isMissingOrInvalidSession(result.error)) return null;
    throw new AuthDependencyError();
  }
  return getSakerAccountUser(result.data.user);
}

export async function requireUser(nextPath: string) {
  const user = await getSessionUser();
  if (!user) {
    redirect(buildLoginUrl(nextPath));
  }

  return user;
}
