"use server";

import { redirect } from "next/navigation";

import {
  AuthMessages,
  authErrorFields,
  emailValidationError,
  isAuthRateLimit,
  isEmailNotConfirmed,
} from "@/lib/auth/auth-messages";
import { TERMS_SIGNUP_METADATA } from "@/lib/auth/legal-acceptance";
import { writePendingSignup } from "@/lib/auth/pending-signup";
import {
  CREATE_ACCOUNT_MODE,
  EXISTING_ACCOUNT_QUERY_PARAM,
  buildVerifyCodeUrl,
  normalizeInternalRedirectPath,
} from "@/lib/auth/redirect";
import { CAPTCHA_REQUIRED_MESSAGE, isCaptchaError, readCaptchaToken } from "@/lib/auth/turnstile";
import { LOGIN_ERROR_MESSAGES, loginErrorCode } from "@/lib/auth/login-errors";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { signupCallbackUrl } from "@/lib/auth/callback-url";
import { MAX_PASSWORD_LENGTH, PASSWORD_TOO_LONG_MESSAGE, passwordPolicyError } from "@/lib/auth/password-policy";

function boundedText(formData: FormData, key: string, maxLength: number): string | null {
  const values = formData.getAll(key);
  if (values.length > 1) return null;
  const value = values[0] ?? "";
  return typeof value === "string" && value.length <= maxLength ? value : null;
}

function nextPathFor(formData: FormData) {
  return normalizeInternalRedirectPath(boundedText(formData, "next", 2048), "/dashboard");
}

function redirectToLoginError(nextPath: string, error: string): never {
  // Only a short code travels in the URL; /login maps it back to fixed copy.
  redirect(`/login?${new URLSearchParams({ next: nextPath, error: loginErrorCode(error, "sign_in_failed") }).toString()}`);
}

function redirectToCreateAccountError(nextPath: string, error: string): never {
  const params = new URLSearchParams({
    mode: CREATE_ACCOUNT_MODE,
    next: nextPath,
    error: loginErrorCode(error, "sign_up_failed"),
  });
  redirect(`/login?${params.toString()}`);
}

function redirectToExistingAccount(nextPath: string): never {
  const params = new URLSearchParams({
    mode: CREATE_ACCOUNT_MODE,
    next: nextPath,
    [EXISTING_ACCOUNT_QUERY_PARAM]: "1",
  });
  redirect(`/login?${params.toString()}`);
}

function loginErrorMessage(error: unknown) {
  const { status, code } = authErrorFields(error);
  if (isCaptchaError(authErrorFields(error))) return CAPTCHA_REQUIRED_MESSAGE;
  if (isAuthRateLimit(error)) return AuthMessages.tooManyAttempts;
  if (
    code === "invalid_credentials" ||
    code === "invalid_login_credentials" ||
    ((status === 400 || status === 401) && !code)
  ) {
    return AuthMessages.incorrectCredentials;
  }
  return AuthMessages.signInFailed;
}

function isExistingAccountError(error: unknown) {
  const { code = "", message = "" } = authErrorFields(error);
  return (
    code === "user_already_exists" ||
    code === "email_exists" ||
    message.toLowerCase().includes("already registered")
  );
}

function createAccountErrorMessage(error: unknown) {
  const { code = "", message = "" } = authErrorFields(error);
  if (isCaptchaError({ code, message })) return CAPTCHA_REQUIRED_MESSAGE;
  if (isAuthRateLimit(error)) return AuthMessages.tooManyAttempts;
  if (code === "weak_password") return AuthMessages.weakPassword;
  if (code === "signup_disabled") return AuthMessages.signupsDisabled;
  if (code === "email_address_invalid") return AuthMessages.emailInvalid;
  return AuthMessages.signUpFailed;
}

export async function loginAction(formData: FormData) {
  const nextPath = nextPathFor(formData);
  const email = boundedText(formData, "email", 254)?.trim() ?? "";
  const password = boundedText(formData, "password", MAX_PASSWORD_LENGTH);
  // New-password strength/byte rules do not reject existing legacy credentials.
  if (!email || !password || /[\r\n]/.test(email)) {
    redirectToLoginError(nextPath, email || password ? AuthMessages.incorrectCredentials : AuthMessages.credentialsRequired);
  }

  let failure: string | null = null;
  let unconfirmed = false;
  try {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.signInWithPassword({
      email,
      password,
      options: { captchaToken: readCaptchaToken(formData) },
    });
    // Supabase reports an unconfirmed email only after the password matched.
    if (error && isEmailNotConfirmed(error)) unconfirmed = true;
    else if (error) failure = loginErrorMessage(error);
  } catch {
    failure = AuthMessages.signInFailed;
  }
  if (unconfirmed) {
    // As in the app: open the code screen, which requests one fresh code
    // (the original may be long gone) behind a new security check.
    await writePendingSignup({ email, sentAt: 0 });
    redirect(buildVerifyCodeUrl(nextPath));
  }
  if (failure) redirectToLoginError(nextPath, failure);
  redirect(nextPath);
}

export async function createAccountAction(formData: FormData) {
  const nextPath = nextPathFor(formData);
  const email = boundedText(formData, "email", 254)?.trim() ?? "";
  const password = boundedText(formData, "password", MAX_PASSWORD_LENGTH);
  const authOrigin = boundedText(formData, "authOrigin", 2048);
  const emailError = emailValidationError(email);
  if (emailError) redirectToCreateAccountError(nextPath, emailError);
  if (password === null) redirectToCreateAccountError(nextPath, PASSWORD_TOO_LONG_MESSAGE);
  const passwordError = passwordPolicyError(password);
  if (passwordError) redirectToCreateAccountError(nextPath, passwordError);
  if (authOrigin === null || boundedText(formData, "next", 2048) === null) {
    redirectToCreateAccountError(
      nextPath,
      LOGIN_ERROR_MESSAGES.form_invalid,
    );
  }

  let failure: string | null = null;
  let hasSession = false;
  let existingAccount = false;
  try {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        captchaToken: readCaptchaToken(formData),
        emailRedirectTo: signupCallbackUrl(authOrigin, nextPath),
        // As in the app, sign-up carries only the Terms acceptance; name and
        // username are asked for in onboarding (/onboarding).
        data: { ...TERMS_SIGNUP_METADATA },
      },
    });
    if (error && isExistingAccountError(error)) existingAccount = true;
    else if (error) failure = createAccountErrorMessage(error);
    else {
      hasSession = Boolean(data.session);
      // With email confirmation on, Supabase answers a sign-up for an address
      // that already has an account with a user that has no identities, and
      // sends no email. The owner chose to say so plainly, as the app does.
      existingAccount = !hasSession && Array.isArray(data.user?.identities) && data.user.identities.length === 0;
    }
  } catch {
    failure = AuthMessages.signUpFailed;
  }
  if (failure) redirectToCreateAccountError(nextPath, failure);
  if (existingAccount) redirectToExistingAccount(nextPath);
  if (hasSession) redirect(nextPath);
  // Supabase just emailed the first code.
  await writePendingSignup({ email, sentAt: Date.now() });
  redirect(buildVerifyCodeUrl(nextPath));
}
