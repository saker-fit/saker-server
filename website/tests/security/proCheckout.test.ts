import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  manageEndpoint,
  parseBillingCustomerId,
  parseManageUrl,
  parseProStatus,
  proOnSale,
  purchaseLinkFor,
  soldOnWeb,
  storeManageHint,
} from "../../lib/pro/checkout.ts";

const member = "rc_0123456789abcdef0123456789abcdef";
const accountUuid = "11111111-2222-4333-8444-555555555555";

test("the checkout link appends the member's opaque billing id, nothing personal", () => {
  assert.equal(
    purchaseLinkFor("https://pay.rev.cat/abc123token", member),
    `https://pay.rev.cat/abc123token/${member}`,
  );
  assert.equal(
    purchaseLinkFor(" https://pay.rev.cat/abc123token/ ", member),
    `https://pay.rev.cat/abc123token/${member}`,
  );
});

test("the account uuid is never accepted as a checkout id", () => {
  for (const id of [accountUuid, accountUuid.toUpperCase(), member.toUpperCase(), `${member}0`, "rc_", null, undefined])
    assert.equal(purchaseLinkFor("https://pay.rev.cat/abc123token", id), null, String(id));
  assert.equal(parseBillingCustomerId(member), member);
  for (const junk of [accountUuid, null, 42, { id: member }, `${member}\n`])
    assert.equal(parseBillingCustomerId(junk), null);
});

test("a missing or foreign checkout link offers nothing for sale", () => {
  for (const base of [
    undefined,
    "",
    "not a url",
    "http://pay.rev.cat/abc123token",
    "https://pay.rev.cat.evil.example/abc123token",
    "https://evil.example/abc123token",
    "https://pay.rev.cat/",
    "https://pay.rev.cat/abc123token?email=someone",
    "https://pay.rev.cat/abc123token#x",
    "https://user:pass@pay.rev.cat/abc123token",
    "https://pay.rev.cat:8443/abc123token",
  ])
    assert.equal(purchaseLinkFor(base, member), null, String(base));
  for (const id of ["", "not-a-uuid", `${member}/../x`, accountUuid])
    assert.equal(purchaseLinkFor("https://pay.rev.cat/abc123token", id), null, id);
});

test("the status reads only the server's answer", () => {
  assert.deepEqual(
    parseProStatus({ is_pro: true, store: "rc_billing", period_type: "trial", expires_at: "2030-01-01T00:00:00Z" }),
    { isPro: true, store: "rc_billing", inTrial: true, expiresAt: "2030-01-01T00:00:00Z" },
  );
  for (const junk of [null, "yes", [], { is_pro: "true" }])
    assert.equal(parseProStatus(junk).isPro, false);
});

test("store subscribers are sent to their store; saker.fit buyers manage here", () => {
  assert.equal(soldOnWeb("rc_billing"), true);
  assert.equal(soldOnWeb("stripe"), true);
  assert.equal(soldOnWeb("app_store"), false);
  assert.equal(storeManageHint("rc_billing"), null);
  assert.match(storeManageHint("app_store") ?? "", /Settings › your name › Subscriptions/);
  assert.match(storeManageHint("play_store") ?? "", /Google Play/);
});

test("the management link comes from the Saker API over https only", () => {
  assert.equal(manageEndpoint("https://api.saker.fit/api/v1"), "https://api.saker.fit/v1/billing/manage");
  assert.equal(manageEndpoint("http://api.saker.fit/api/v1"), null);
  assert.equal(manageEndpoint(undefined), null);
  assert.equal(parseManageUrl({ manage_url: "https://billing.example/manage" }), "https://billing.example/manage");
  for (const junk of [{ manage_url: "javascript:alert(1)" }, { manage_url: "http://x" }, { manage_url: null }, null])
    assert.equal(parseManageUrl(junk), null);
});

test("/pro is unindexed, sells only to a signed-in member and never puts personal data in the checkout URL", () => {
  const page = readFileSync("app/pro/page.tsx", "utf8");
  assert.match(page, /const offerCheckout = Boolean\(supabase && status && !status\.isPro && proOnSale\(\)\)/);
  assert.match(page, /buildLoginUrl\("\/pro"\)/);
  assert.match(page, /index: false/);
  assert.match(page, /rpc\("get_my_billing_customer_id"\)/);
  assert.match(page, /purchaseLinkFor\(process\.env\.REVENUECAT_WEB_PURCHASE_LINK, billingCustomerId\)/);
  assert.doesNotMatch(page, /purchaseLinkFor\([^)]*user\.id/);
  assert.doesNotMatch(page, /If you use Saker on an iPhone/);
  assert.doesNotMatch(page, /email=/);
  const robots = readFileSync("app/robots.ts", "utf8");
  assert.match(robots, /"\/pro"/);
});

test("Pro is on sale only with a valid RevenueCat purchase link", () => {
  assert.equal(proOnSale(undefined), false);
  assert.equal(proOnSale(""), false);
  assert.equal(proOnSale("https://evil.example/abc123token"), false);
  assert.equal(proOnSale("https://pay.rev.cat/"), false);
  assert.equal(proOnSale("https://pay.rev.cat/abc123token"), true);
});
