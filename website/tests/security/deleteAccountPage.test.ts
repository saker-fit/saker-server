import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("/delete-account shows only fixed error messages chosen by code, never address-bar text", () => {
  const page = readFileSync("app/delete-account/page.tsx", "utf8");
  assert.match(page, /const ERROR_MESSAGES: Record<string, string> = \{/);
  assert.match(page, /Object\.hasOwn\(ERROR_MESSAGES, errorCode\) \? ERROR_MESSAGES\[errorCode\] : ""/);
  assert.match(page, /<DeleteAccountForm initialError=\{error\} \/>/);
});

test("the pages whose server actions run account deletion allow 300 seconds", () => {
  for (const file of ["app/delete-account/page.tsx", "app/ops/accounts/[id]/page.tsx"])
    assert.match(readFileSync(file, "utf8"), /^export const maxDuration = 300;$/m, file);
});

test("/delete-account says that deleting the account does not cancel a Saker Pro subscription (OPF-04)", () => {
  const page = readFileSync("app/delete-account/page.tsx", "utf8");
  assert.match(page, /Deleting your account does not cancel it\./);
  assert.match(page, /App Store/);
  assert.match(page, /Google Play/);
});
