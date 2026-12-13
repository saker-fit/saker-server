// New-password rule shared with the Saker app (sakerpro-android
// lib/helpers/auth_validation.dart, `AuthValidation.validateNewPassword`) and
// the hosted Auth setting: at least 10 characters with an upper-case letter,
// a lower-case letter and a digit. Sign-in never applies it, so older
// accounts with shorter passwords can still sign in.
export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 256;
// Supabase's default bcrypt hash accepts at most 72 UTF-8 bytes. Keep the input
// ceiling separate so existing logins are not restricted by new-password rules.
export const MAX_NEW_PASSWORD_BYTES = 72;

export const NEW_PASSWORD_RULE_MESSAGE =
  `Use at least ${MIN_PASSWORD_LENGTH} characters, with upper and lower case letters and a number`;
export const PASSWORD_TOO_LONG_MESSAGE =
  "Your password is too long. Shorten it; accented characters and emoji use more of the limit.";
// The app trims passwords before sending them, so a new password that starts
// or ends with a space would sign in on one surface and not the other.
export const PASSWORD_EDGE_SPACE_MESSAGE = "Remove spaces from the start and end of your password.";

export type NewPasswordChecks = {
  hasMinLength: boolean;
  hasUppercase: boolean;
  hasLowercase: boolean;
  hasDigit: boolean;
};

/** Each rule of the new-password policy, for a live checklist. */
export function newPasswordChecks(password: string): NewPasswordChecks {
  return {
    hasMinLength: Array.from(password).length >= MIN_PASSWORD_LENGTH,
    hasUppercase: /[A-Z]/.test(password),
    hasLowercase: /[a-z]/.test(password),
    hasDigit: /[0-9]/.test(password),
  };
}

export const NEW_PASSWORD_CHECKLIST: ReadonlyArray<{ key: keyof NewPasswordChecks; label: string }> = [
  { key: "hasMinLength", label: `At least ${MIN_PASSWORD_LENGTH} characters` },
  { key: "hasUppercase", label: "An upper-case letter" },
  { key: "hasLowercase", label: "A lower-case letter" },
  { key: "hasDigit", label: "A number" },
];

export function passwordPolicyError(password: string): string | null {
  if (password.length > MAX_PASSWORD_LENGTH || new TextEncoder().encode(password).length > MAX_NEW_PASSWORD_BYTES) {
    return PASSWORD_TOO_LONG_MESSAGE;
  }
  if (password !== password.trim()) return PASSWORD_EDGE_SPACE_MESSAGE;
  const checks = newPasswordChecks(password);
  if (!(checks.hasMinLength && checks.hasUppercase && checks.hasLowercase && checks.hasDigit)) {
    return NEW_PASSWORD_RULE_MESSAGE;
  }
  return null;
}
