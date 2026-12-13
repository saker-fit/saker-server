// Cloudflare Turnstile for Supabase Auth CAPTCHA protection. The site key is
// public and shared with the mobile app; the secret lives only in Supabase.
// An empty NEXT_PUBLIC_TURNSTILE_SITE_KEY disables the widget (local dev).
const PRODUCTION_TURNSTILE_SITE_KEY = "0x4AAAAAAF2uej7sER38lh6m";

export const TURNSTILE_SITE_KEY = (
  process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? PRODUCTION_TURNSTILE_SITE_KEY
).trim();

// Turnstile writes its token into a hidden input with this name inside the
// widget container, so server-action forms post it automatically.
export const TURNSTILE_RESPONSE_FIELD = "cf-turnstile-response";

const MAXIMUM_TOKEN_LENGTH = 4096;

export const CAPTCHA_REQUIRED_MESSAGE = "Complete the security check and try again.";

/** The posted Turnstile token, or undefined when absent or malformed. */
export function readCaptchaToken(formData: FormData): string | undefined {
  const value = formData.get(TURNSTILE_RESPONSE_FIELD);
  if (typeof value !== "string") return undefined;
  const token = value.trim();
  if (!token || token.length > MAXIMUM_TOKEN_LENGTH) return undefined;
  return token;
}

/** True when Supabase Auth refused the request for a missing or failed CAPTCHA. */
export function isCaptchaError(error: { code?: string; message?: string } | null | undefined) {
  if (!error) return false;
  if (error.code === "captcha_failed") return true;
  return (error.message ?? "").toLowerCase().includes("captcha");
}
