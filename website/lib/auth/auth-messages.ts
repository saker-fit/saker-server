// Fixed account-flow copy, worded as in the Saker app (sakerpro-android
// lib/screens/login_screen.dart, lib/screens/verify_email_screen.dart and
// lib/helpers/auth_validation.dart). Server messages are never shown.

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const MAX_EMAIL_LENGTH = 254;
/** Hosted email OTP length (docs/release/AUTH_CONFIG.md in the app repo). */
export const SIGNUP_CODE_LENGTH = 6;
/** sessionStorage key: the settings page leaves the signed-in address for the reset code step. */
export const PASSWORD_RESET_EMAIL_HINT_KEY = "saker-password-reset-email";

export const AuthMessages = {
  emailRequired: "Email is required",
  emailInvalid: "Enter a valid email address",
  credentialsRequired: "Email and password are required",
  incorrectCredentials: "Incorrect email or password.",
  tooManyAttempts: "Too many attempts. Wait a moment and try again.",
  weakPassword: "Choose a stronger password.",
  signupsDisabled: "New sign-ups aren't available right now.",
  signInFailed: "Couldn't sign you in right now. Please try again.",
  signUpFailed: "Couldn't create your account right now. Please try again.",
  existingAccount: "This email already has an account.",
} as const;

export const VerifyCodeMessages = {
  wrongCode:
    "That code didn't work. It may be mistyped or expired; check the email or send a new code.",
  tooManyAttempts: "Too many attempts. Wait a minute and try again.",
  verifyFailed: "Couldn't confirm your email right now. Please try again.",
  resendWait: "Wait a minute before asking for another code.",
  resendFailed: "Couldn't send a new code. Please try again.",
  codeSent: (email: string) => `We sent a new code to ${email}.`,
  passwordRequired: "Enter your password too.",
  passwordNotSaved: "Your email is confirmed, but we couldn't save your password. Choose it again with a code we'll email you.",
  confirmedSignIn: "Your email is confirmed. Sign in with your email and password.",
} as const;

/** Inline email validation, as the app's `AuthValidation.validateEmail`. */
/** Fixed copy for the password reset code step. */
export const RecoveryCodeMessages = {
  wrongCode: "That code didn't work. It may be mistyped or expired; check the newest reset email or send a new code.",
  badEmail: "Enter the email address the reset code was sent to.",
  tooManyAttempts: "Too many attempts. Wait a minute and try again.",
  failed: "Couldn't check that code right now. Please try again.",
} as const;

export function emailValidationError(value: string): string | null {
  const email = value.trim();
  if (!email) return AuthMessages.emailRequired;
  if (email.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(email)) return AuthMessages.emailInvalid;
  return null;
}

type AuthErrorShape = { code?: string; message?: string; status?: number; name?: string };

export function authErrorFields(error: unknown): AuthErrorShape {
  return error && typeof error === "object" ? (error as AuthErrorShape) : {};
}

/** Supabase Auth rate limits (429 or an `over_*` code). */
export function isAuthRateLimit(error: unknown): boolean {
  const { status, code = "", message = "" } = authErrorFields(error);
  const lowered = message.toLowerCase();
  return (
    status === 429 ||
    code.toLowerCase().startsWith("over_") ||
    lowered.includes("rate limit") ||
    lowered.includes("for security purposes")
  );
}

/** Sign-in refused because the account's email was never confirmed. */
export function isEmailNotConfirmed(error: unknown): boolean {
  const { code = "", message = "" } = authErrorFields(error);
  return code.toLowerCase() === "email_not_confirmed" || message.toLowerCase().includes("email not confirmed");
}

/** Fixed copy for a failed sign-up code check. */
export function verifyCodeFailureMessage(error: unknown): string {
  if (isAuthRateLimit(error)) return VerifyCodeMessages.tooManyAttempts;
  const { code = "", message = "" } = authErrorFields(error);
  const lowered = message.toLowerCase();
  if (
    ["otp_expired", "otp_disabled", "validation_failed"].includes(code.toLowerCase()) ||
    lowered.includes("expired") ||
    lowered.includes("invalid")
  ) {
    return VerifyCodeMessages.wrongCode;
  }
  return VerifyCodeMessages.verifyFailed;
}
