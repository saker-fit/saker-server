import test from "node:test";
import assert from "node:assert/strict";

import {
  TURNSTILE_RESPONSE_FIELD,
  TURNSTILE_SITE_KEY,
  isCaptchaError,
  readCaptchaToken,
} from "../../lib/auth/turnstile.ts";

function form(entries: Record<string, string | Blob>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

test("defaults to the production Turnstile site key", () => {
  assert.equal(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY, undefined);
  assert.equal(TURNSTILE_SITE_KEY, "0x4AAAAAAF2uej7sER38lh6m");
});

test("reads the posted Turnstile token and rejects missing or malformed values", () => {
  assert.equal(readCaptchaToken(form({ [TURNSTILE_RESPONSE_FIELD]: " token-1 " })), "token-1");
  assert.equal(readCaptchaToken(form({})), undefined);
  assert.equal(readCaptchaToken(form({ [TURNSTILE_RESPONSE_FIELD]: "   " })), undefined);
  assert.equal(readCaptchaToken(form({ [TURNSTILE_RESPONSE_FIELD]: "x".repeat(4097) })), undefined);
  assert.equal(readCaptchaToken(form({ [TURNSTILE_RESPONSE_FIELD]: new Blob(["token"]) })), undefined);
});

test("recognizes Supabase CAPTCHA refusals without matching ordinary auth failures", () => {
  assert.equal(isCaptchaError({ code: "captcha_failed", message: "x" }), true);
  assert.equal(
    isCaptchaError({ message: "captcha protection: request disallowed (no captcha token found)" }),
    true,
  );
  assert.equal(isCaptchaError({ code: "invalid_credentials", message: "Invalid login credentials" }), false);
  assert.equal(isCaptchaError(null), false);
});
