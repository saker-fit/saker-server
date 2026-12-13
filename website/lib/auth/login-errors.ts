import { AuthMessages } from "@/lib/auth/auth-messages";
import {
  NEW_PASSWORD_RULE_MESSAGE,
  PASSWORD_EDGE_SPACE_MESSAGE,
  PASSWORD_TOO_LONG_MESSAGE,
} from "@/lib/auth/password-policy";
import { CAPTCHA_REQUIRED_MESSAGE } from "@/lib/auth/turnstile";

/**
 * /login shows only these fixed sentences. The URL carries a short code, never
 * the text itself, so a crafted link cannot make the real sign-in page show an
 * attacker's words ("Your account is locked, call ..."). Unknown codes show
 * nothing.
 */
export const LOGIN_ERROR_MESSAGES = {
  credentials_required: AuthMessages.credentialsRequired,
  incorrect_credentials: AuthMessages.incorrectCredentials,
  too_many_attempts: AuthMessages.tooManyAttempts,
  captcha_required: CAPTCHA_REQUIRED_MESSAGE,
  sign_in_failed: AuthMessages.signInFailed,
  email_required: AuthMessages.emailRequired,
  email_invalid: AuthMessages.emailInvalid,
  weak_password: AuthMessages.weakPassword,
  password_rule: NEW_PASSWORD_RULE_MESSAGE,
  password_too_long: PASSWORD_TOO_LONG_MESSAGE,
  password_edge_space: PASSWORD_EDGE_SPACE_MESSAGE,
  signups_disabled: AuthMessages.signupsDisabled,
  sign_up_failed: AuthMessages.signUpFailed,
  form_invalid: "The sign-up form could not be submitted. Please try again.",
} as const;

export type LoginErrorCode = keyof typeof LOGIN_ERROR_MESSAGES;

/** The code for one of the fixed messages; anything else becomes a generic failure. */
export function loginErrorCode(message: string, fallback: LoginErrorCode): LoginErrorCode {
  for (const [code, text] of Object.entries(LOGIN_ERROR_MESSAGES)) {
    if (text === message) return code as LoginErrorCode;
  }
  return fallback;
}

/** The fixed sentence for a code from the URL, or "" for anything unknown. */
export function loginErrorMessage(code: unknown): string {
  if (typeof code !== "string" || !Object.prototype.hasOwnProperty.call(LOGIN_ERROR_MESSAGES, code)) return "";
  return LOGIN_ERROR_MESSAGES[code as LoginErrorCode];
}
