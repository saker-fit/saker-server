import test from "node:test";
import assert from "node:assert/strict";
import { newPasswordChecks, passwordPolicyError } from "../../lib/auth/password-policy.ts";

test("new passwords need the app's rule: 10+ characters with upper, lower and a digit", () => {
  assert.match(passwordPolicyError("Abcdefgh1")!, /at least 10 characters, with upper and lower case letters and a number/);
  assert.equal(passwordPolicyError("Abcdefgh12"), null);
  assert.match(passwordPolicyError("abcdefgh12")!, /upper and lower/);
  assert.match(passwordPolicyError("ABCDEFGH12")!, /upper and lower/);
  assert.match(passwordPolicyError("Abcdefghij")!, /a number/);
  assert.deepEqual(newPasswordChecks("Ab1"), { hasMinLength: false, hasUppercase: true, hasLowercase: true, hasDigit: true });
});

test("new passwords cannot start or end with a space, since the app trims them", () => {
  assert.match(passwordPolicyError(" Abcdefgh12")!, /Remove spaces/);
  assert.match(passwordPolicyError("Abcdefgh12 ")!, /Remove spaces/);
  assert.equal(passwordPolicyError("Abc defgh12"), null);
});

test("new passwords count Unicode characters and stay inside the provider's UTF-8 hash limit", () => {
  assert.match(passwordPolicyError("\u{1F600}".repeat(6) + "Aa1")!, /at least 10/);
  assert.equal(passwordPolicyError("\u{1F600}".repeat(7) + "Aa1"), null);
  assert.match(passwordPolicyError("\u{1F600}".repeat(18) + "Aa1")!, /too long/);
  assert.equal(passwordPolicyError("Aa1" + "a".repeat(69)), null);
  assert.match(passwordPolicyError("Aa1" + "a".repeat(70))!, /too long/);
});
