import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ANDROID_PACKAGE, androidAppIntent, isEventInstanceId, parseServerJoinLink } from "../../lib/app-links.ts";

test("event links accept only an event instance uuid", () => {
  assert.equal(isEventInstanceId("3f2b8c1e-4a5d-4e6f-8a9b-0c1d2e3f4a5b"), true);
  assert.equal(isEventInstanceId("3F2B8C1E-4A5D-4E6F-8A9B-0C1D2E3F4A5B"), true);
  for (const bad of ["", "abc", "3f2b8c1e4a5d4e6f8a9b0c1d2e3f4a5b", "3f2b8c1e-4a5d-4e6f-8a9b-0c1d2e3f4a5b/x", "../login", "3f2b8c1e-4a5d-4e6f-8a9b-0c1d2e3f4a5g"]) {
    assert.equal(isEventInstanceId(bad), false, bad);
  }
});

test("the Android intent keeps the page address and pins the Saker package", () => {
  const href = "https://saker.fit/event/3f2b8c1e-4a5d-4e6f-8a9b-0c1d2e3f4a5b";
  assert.equal(
    androidAppIntent(href),
    "intent://saker.fit/event/3f2b8c1e-4a5d-4e6f-8a9b-0c1d2e3f4a5b" +
      "#Intent;scheme=https;package=com.sakerpro.saker_pro;S.browser_fallback_url=" +
      encodeURIComponent(href) + ";end",
  );
});

test("assetlinks.json lists only the package the site sends links to", () => {
  const entries = JSON.parse(readFileSync(new URL("../../public/.well-known/assetlinks.json", import.meta.url), "utf8"));
  const packages = entries.map((entry: { target: { package_name: string } }) => entry.target.package_name);
  assert.deepEqual(packages, [ANDROID_PACKAGE]);
});

test("assetlinks.json trusts the upload key, not the debug certificate", () => {
  const [entry] = JSON.parse(readFileSync(new URL("../../public/.well-known/assetlinks.json", import.meta.url), "utf8"));
  const fingerprints: string[] = entry.target.sha256_cert_fingerprints;
  // Upload key (alias upload) that signs Saker's Play bundles.
  assert.ok(fingerprints.includes("C1:CF:21:E1:A3:67:D2:E0:B7:7F:53:7C:6B:5A:79:40:88:86:FB:B6:AD:FB:B3:0D:24:FB:8C:EC:D9:29:3B:DB"));
  // The Android debug certificate must never verify saker.fit links in production.
  assert.ok(!fingerprints.includes("8B:2E:58:9D:9E:7F:DE:AB:7B:64:E9:9C:99:82:75:71:5A:62:1C:D3:54:D6:87:D7:4D:10:95:5C:A6:E2:44:AA"));
  for (const value of fingerprints) assert.match(value, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
});

test("the Apple app-site association names the real iOS app and the Android App Link paths", () => {
  const aasa = JSON.parse(readFileSync("public/.well-known/apple-app-site-association", "utf8"));
  const [detail] = aasa.applinks.details;
  // Saker LLC's Team ID and the iOS bundle id (sakerpro-android ios/Runner).
  assert.equal(detail.appID, "STAMVBUJRB.com.sakerpro.sakerPro");
  assert.deepEqual(detail.paths, ["/event/*", "/connect-ai/review/*", "/join/*"]);
  assert.equal(aasa.applinks.details.length, 1);
});

test("server join links accept a host name and an optional invite code", () => {
  assert.deepEqual(parseServerJoinLink(["Fit.Example.com", "abcd2345"]), { host: "fit.example.com", code: "ABCD2345" });
  assert.deepEqual(parseServerJoinLink(["fit.example.com:8443"]), { host: "fit.example.com:8443", code: null });
  for (const parts of [
    [],
    ["192.168.1.5"],
    ["localhost"],
    ["saker.fit", "ABCD2345"],
    ["fit.example.com", "ABCD234O"],
    ["fit.example.com", "ABCD2345", "x"],
    ["<script>.example.com"],
  ]) {
    assert.equal(parseServerJoinLink(parts), null, parts.join("/"));
  }
});
