import test from "node:test";
import assert from "node:assert/strict";
import {
  appDownloadLinks,
  appStoreSmartBanner,
  isApprovedApkHost,
  availabilityLabel,
  directStoreUrl,
  hasAnyDownload,
  platformFromUserAgent,
} from "../../lib/app-download.ts";
import { qrCodeGeometry } from "../../lib/qr-code.ts";

test("no store link is shown until one is configured (the app is in early access)", () => {
  const links = appDownloadLinks({});
  assert.deepEqual(links, { appStoreUrl: null, playStoreUrl: null, androidApk: null });
  assert.equal(hasAnyDownload(links), false);
});

test("marketing copy names only the stores that have a listing", () => {
  const appStore = { NEXT_PUBLIC_SAKER_APP_STORE_URL: "https://apps.apple.com/app/id123456789" };
  const playStore = { NEXT_PUBLIC_SAKER_PLAY_STORE_URL: "https://play.google.com/store/apps/details?id=com.sakerpro.saker_pro" };
  assert.equal(availabilityLabel(appDownloadLinks({})), "App in early access");
  assert.equal(availabilityLabel(appDownloadLinks(appStore)), "Free on iPhone");
  assert.equal(availabilityLabel(appDownloadLinks(playStore)), "Free on Android");
  assert.equal(availabilityLabel(appDownloadLinks({ ...appStore, ...playStore })), "Free on iOS & Android");
  // A link that fails validation does not count as a listing.
  assert.equal(availabilityLabel(appDownloadLinks({ NEXT_PUBLIC_SAKER_PLAY_STORE_URL: "https://evil.example/play" })), "App in early access");
});

test("store links must be https on the store's own host", () => {
  const links = appDownloadLinks({
    NEXT_PUBLIC_SAKER_APP_STORE_URL: "https://apps.apple.com/app/id123456789",
    NEXT_PUBLIC_SAKER_PLAY_STORE_URL: "https://play.google.com/store/apps/details?id=com.sakerpro.saker_pro",
    NEXT_PUBLIC_SAKER_ANDROID_APK_URL: "https://example.invalid/saker.apk",
  });
  assert.equal(links.appStoreUrl, "https://apps.apple.com/app/id123456789");
  assert.equal(links.playStoreUrl, "https://play.google.com/store/apps/details?id=com.sakerpro.saker_pro");
  // An APK on any other host is ignored.
  assert.equal(links.androidApk, null);
  assert.equal(appDownloadLinks({ NEXT_PUBLIC_SAKER_PLAY_STORE_URL: "https://evil.example/play" }).playStoreUrl, null);
  assert.equal(appDownloadLinks({ NEXT_PUBLIC_SAKER_APP_STORE_URL: "javascript:alert(1)" }).appStoreUrl, null);
});

const blobApk = "https://downloads.saker.fit/saker-1.0.6-67.apk";

test("the Android APK comes only from an approved https host, never from anywhere else", () => {
  const sha = "AB".repeat(32);
  const links = appDownloadLinks({
    NEXT_PUBLIC_SAKER_ANDROID_APK_URL: blobApk,
    NEXT_PUBLIC_SAKER_ANDROID_APK_VERSION: "1.0.6 (67)",
    NEXT_PUBLIC_SAKER_ANDROID_APK_SHA256: sha.match(/../g)!.join(":"),
    NEXT_PUBLIC_SAKER_ANDROID_APK_SIZE_MB: "47.6",
  });
  assert.deepEqual(links.androidApk, { url: blobApk, version: "1.0.6 (67)", sha256: "ab".repeat(32), sizeMb: 48 });
  for (const size of ["", "abc", "-1", "0", "5000"]) {
    assert.equal(appDownloadLinks({ NEXT_PUBLIC_SAKER_ANDROID_APK_URL: blobApk, NEXT_PUBLIC_SAKER_ANDROID_APK_SIZE_MB: size }).androidApk?.sizeMb, null, size);
  }
  assert.equal(
    appDownloadLinks({ NEXT_PUBLIC_SAKER_ANDROID_APK_URL: "https://downloads.saker.fit/saker.apk" }).androidApk?.url,
    "https://downloads.saker.fit/saker.apk",
  );
  for (const bad of [
    // Any other customer's public Blob store: only Saker's own, listed exactly, counts.
    "https://abc123.public.blob.vercel-storage.com/saker.apk",
    "http://abc123.public.blob.vercel-storage.com/saker.apk",
    "https://evil.example/saker.apk",
    "https://public.blob.vercel-storage.com.evil.example/saker.apk",
    "https://abc123.public.blob.vercel-storage.com/saker.zip",
    "https://abc123.public.blob.vercel-storage.com/saker.apk?x=1",
    "https://user:pass@downloads.saker.fit/saker.apk",
    "javascript:alert(1)//.apk",
  ])
    assert.equal(appDownloadLinks({ NEXT_PUBLIC_SAKER_ANDROID_APK_URL: bad }).androidApk, null, bad);
  // A malformed version or checksum is dropped, not shown.
  const loose = appDownloadLinks({
    NEXT_PUBLIC_SAKER_ANDROID_APK_URL: blobApk,
    NEXT_PUBLIC_SAKER_ANDROID_APK_VERSION: "<script>",
    NEXT_PUBLIC_SAKER_ANDROID_APK_SHA256: "1234",
  }).androidApk;
  assert.equal(loose?.version, null);
  assert.equal(loose?.sha256, null);
});

test("an APK makes Android available without sending phones straight to the file", () => {
  const links = appDownloadLinks({ NEXT_PUBLIC_SAKER_ANDROID_APK_URL: blobApk });
  assert.equal(hasAnyDownload(links), true);
  assert.equal(availabilityLabel(links), "Free on Android");
  assert.equal(directStoreUrl("android", links), null);
  assert.equal(
    availabilityLabel(appDownloadLinks({ NEXT_PUBLIC_SAKER_ANDROID_APK_URL: blobApk, NEXT_PUBLIC_SAKER_APP_STORE_URL: "https://apps.apple.com/app/id6837815507" })),
    "Free on iOS & Android",
  );
});

test("phones go straight to their own store when it is configured", () => {
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)";
  const android = "Mozilla/5.0 (Linux; Android 15; Pixel 9)";
  assert.equal(platformFromUserAgent(iphone), "ios");
  assert.equal(platformFromUserAgent(android), "android");
  assert.equal(platformFromUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)"), "other");
  const links = appDownloadLinks({ NEXT_PUBLIC_SAKER_PLAY_STORE_URL: "https://play.google.com/store/apps/details?id=com.sakerpro.saker_pro" });
  assert.equal(directStoreUrl("android", links), links.playStoreUrl);
  assert.equal(directStoreUrl("ios", links), null);
  assert.equal(directStoreUrl("other", links), null);
});

test("the QR code has a quiet zone and the three finder patterns", () => {
  const { size, path } = qrCodeGeometry("https://saker.fit/get-app");
  assert.equal((size - 8 - 17) % 4, 0);
  for (const [col, row] of [[4, 4], [size - 5, 4], [4, size - 5]]) {
    assert.ok(path.includes(`M${col} ${row}h1v1h-1z`), `finder corner at ${col},${row}`);
  }
  assert.ok(!path.includes("M0 0"));
  assert.equal(qrCodeGeometry("https://saker.fit/get-app").path, path);
});

test("iOS goes live with two environment variables: badge, /get-app redirect and Safari banner", () => {
  const off = appDownloadLinks({});
  assert.equal(off.appStoreUrl, null);
  assert.equal(directStoreUrl("ios", off), null);
  assert.equal(appStoreSmartBanner({}), null);

  const env = {
    NEXT_PUBLIC_SAKER_APP_STORE_URL: "https://apps.apple.com/app/id6740000000",
    NEXT_PUBLIC_SAKER_APP_STORE_ID: "6740000000",
  };
  const on = appDownloadLinks(env);
  assert.equal(on.appStoreUrl, "https://apps.apple.com/app/id6740000000");
  assert.equal(availabilityLabel(on), "Free on iPhone");
  assert.equal(directStoreUrl("ios", on), "https://apps.apple.com/app/id6740000000");
  assert.deepEqual(appStoreSmartBanner(env), { appId: "6740000000" });
});

test("the smart banner accepts only a numeric App Store id", () => {
  for (const value of ["", "  ", "id6740000000", "6740000000, app-argument=https://evil.example", "12"]) {
    assert.equal(appStoreSmartBanner({ NEXT_PUBLIC_SAKER_APP_STORE_ID: value }), null, value);
  }
  assert.deepEqual(appStoreSmartBanner({ NEXT_PUBLIC_SAKER_APP_STORE_ID: " 6740000000 " }), { appId: "6740000000" });
});

test("the availability line mentions Saker Pro only while it is for sale", () => {
  const links = appDownloadLinks({ NEXT_PUBLIC_SAKER_APP_STORE_URL: "https://apps.apple.com/app/id123456789" });
  assert.equal(availabilityLabel(links), "Free on iPhone");
  assert.equal(availabilityLabel(links, true), "Free on iPhone · optional Saker Pro");
  assert.equal(availabilityLabel(appDownloadLinks({}), true), "App in early access");
});

test("a Vercel Blob store is approved only by its exact hostname", () => {
  const pinned = ["sakerstore.public.blob.vercel-storage.com"];
  assert.equal(isApprovedApkHost("sakerstore.public.blob.vercel-storage.com", pinned), true);
  assert.equal(isApprovedApkHost("other.public.blob.vercel-storage.com", pinned), false);
  assert.equal(isApprovedApkHost("abc123.public.blob.vercel-storage.com"), false);
  assert.equal(isApprovedApkHost("downloads.saker.fit"), true);
});
