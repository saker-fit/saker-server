// Where to get the Saker mobile app. One place for every download link on the
// site (home page, onboarding, /get-app).
//
// Until a variable is set the site says "coming soon". Set them in Vercel
// (Production) when each one goes live:
//   NEXT_PUBLIC_SAKER_APP_STORE_URL   e.g. https://apps.apple.com/app/id<numeric id>
//   NEXT_PUBLIC_SAKER_PLAY_STORE_URL  https://play.google.com/store/apps/details?id=com.sakerpro.saker_pro
//   NEXT_PUBLIC_SAKER_ANDROID_APK_URL the signed release APK (owner decision,
//     November 21, 2026: Google Play waits and Android ships as a direct APK).
//     Only downloads.saker.fit or a Blob store listed in SAKER_BLOB_STORE_HOSTS,
//     https, ending in .apk.
//   NEXT_PUBLIC_SAKER_ANDROID_APK_VERSION  shown next to the button, e.g. 1.0.6 (67)
//   NEXT_PUBLIC_SAKER_ANDROID_APK_SHA256   the APK file's SHA-256, shown so people can check it
//   NEXT_PUBLIC_SAKER_ANDROID_APK_SIZE_MB  optional, the file size in MB, e.g. 48
//   NEXT_PUBLIC_SAKER_APP_STORE_ID    the numeric App Store id, e.g. 6740000000; turns on
//                                     Safari's smart app banner (apple-itunes-app)
// Setting the App Store URL and id is all it takes to go live on iOS: the
// badge, /get-app's redirect and the banner follow with no code change.
// The Android package is com.sakerpro.saker_pro (sakerpro-android
// android/app/build.gradle.kts), not com.saker.

export const GET_APP_PATH = "/get-app";

/** Stable saker.fit address of the newest Android APK; it redirects to the file. */
export const ANDROID_APK_PATH = "/download/android";

export type AppPlatform = "ios" | "android" | "other";

export type AndroidApk = {
  /** The file itself, on an approved host. */
  url: string;
  version: string | null;
  sha256: string | null;
  /** File size in MB, when configured. */
  sizeMb: number | null;
};

/** The app's minSdk is 26 (sakerpro-android android/app/build.gradle.kts). */
export const ANDROID_MIN_VERSION = "Android 8.0";

export type AppDownloadLinks = {
  appStoreUrl: string | null;
  playStoreUrl: string | null;
  androidApk: AndroidApk | null;
};

type StoreKey = "appStoreUrl" | "playStoreUrl";

const ALLOWED_HOSTS: Record<StoreKey, (host: string) => boolean> = {
  appStoreUrl: (host) => host === "apps.apple.com" || host === "testflight.apple.com",
  playStoreUrl: (host) => host === "play.google.com",
};

/**
 * Saker's own Vercel Blob stores, by exact hostname
 * (`<store id>.public.blob.vercel-storage.com`). Never match the
 * `.public.blob.vercel-storage.com` suffix: every Vercel customer's public
 * store lives under it. Add the store's hostname here before pointing
 * NEXT_PUBLIC_SAKER_ANDROID_APK_URL at it.
 */
export const SAKER_BLOB_STORE_HOSTS: readonly string[] = Object.freeze([]);

/** Where the APK may live: Saker's own Vercel Blob store or the saker.fit download host. */
export function isApprovedApkHost(host: string, blobHosts: readonly string[] = SAKER_BLOB_STORE_HOSTS): boolean {
  return host === "downloads.saker.fit" || blobHosts.includes(host);
}

function apkUrl(value: string | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" &&
      isApprovedApkHost(url.hostname) &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.search &&
      !url.hash &&
      /\.apk$/i.test(url.pathname)
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function androidApk(env: Record<string, string | undefined>): AndroidApk | null {
  const url = apkUrl(env.NEXT_PUBLIC_SAKER_ANDROID_APK_URL);
  if (!url) return null;
  const version = env.NEXT_PUBLIC_SAKER_ANDROID_APK_VERSION?.trim() ?? "";
  const sha256 = env.NEXT_PUBLIC_SAKER_ANDROID_APK_SHA256?.trim().toLowerCase().replaceAll(":", "") ?? "";
  const size = Number(env.NEXT_PUBLIC_SAKER_ANDROID_APK_SIZE_MB?.trim() || NaN);
  return {
    url,
    version: /^[0-9A-Za-z.+() -]{1,40}$/.test(version) ? version : null,
    sha256: /^[0-9a-f]{64}$/.test(sha256) ? sha256 : null,
    sizeMb: Number.isFinite(size) && size > 0 && size < 1000 ? Math.round(size) : null,
  };
}

function httpsUrl(value: string | undefined, key: StoreKey): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && ALLOWED_HOSTS[key](url.hostname) ? url.href : null;
  } catch {
    return null;
  }
}

/** The configured links; read per call so tests and deploys can change them. */
export function appDownloadLinks(env: Record<string, string | undefined> = {
  NEXT_PUBLIC_SAKER_APP_STORE_URL: process.env.NEXT_PUBLIC_SAKER_APP_STORE_URL,
  NEXT_PUBLIC_SAKER_PLAY_STORE_URL: process.env.NEXT_PUBLIC_SAKER_PLAY_STORE_URL,
  NEXT_PUBLIC_SAKER_ANDROID_APK_URL: process.env.NEXT_PUBLIC_SAKER_ANDROID_APK_URL,
  NEXT_PUBLIC_SAKER_ANDROID_APK_VERSION: process.env.NEXT_PUBLIC_SAKER_ANDROID_APK_VERSION,
  NEXT_PUBLIC_SAKER_ANDROID_APK_SHA256: process.env.NEXT_PUBLIC_SAKER_ANDROID_APK_SHA256,
  NEXT_PUBLIC_SAKER_ANDROID_APK_SIZE_MB: process.env.NEXT_PUBLIC_SAKER_ANDROID_APK_SIZE_MB,
}): AppDownloadLinks {
  return {
    appStoreUrl: httpsUrl(env.NEXT_PUBLIC_SAKER_APP_STORE_URL, "appStoreUrl"),
    playStoreUrl: httpsUrl(env.NEXT_PUBLIC_SAKER_PLAY_STORE_URL, "playStoreUrl"),
    androidApk: androidApk(env),
  };
}

/** Android is available from Google Play or, while Saker is not there, as an APK from saker.fit. */
export function hasAndroidDownload(links: AppDownloadLinks): boolean {
  return Boolean(links.playStoreUrl || links.androidApk);
}

export function hasAnyDownload(links: AppDownloadLinks): boolean {
  return Boolean(links.appStoreUrl || hasAndroidDownload(links));
}

/**
 * The short availability line for marketing copy. It names only the stores
 * that have a configured listing, so the site never says the app is somewhere
 * it is not, and mentions the optional Saker Pro subscription so "Free" is
 * not the whole story once Pro is on sale.
 */
export function availabilityLabel(links: AppDownloadLinks, proForSale = false): string {
  const android = hasAndroidDownload(links);
  const pro = proForSale ? " · optional Saker Pro" : "";
  if (links.appStoreUrl && android) return "Free on iOS & Android" + pro;
  if (links.appStoreUrl) return "Free on iPhone" + pro;
  if (android) return "Free on Android" + pro;
  return "App in early access";
}

/** iPhone/iPad or Android from a User-Agent; iPadOS that reports as a Mac counts as "other". */
export function platformFromUserAgent(userAgent: string | null | undefined): AppPlatform {
  const ua = userAgent ?? "";
  if (/iPhone|iPad|iPod/i.test(ua)) return "ios";
  if (/Android/i.test(ua)) return "android";
  return "other";
}

/**
 * Where a phone that scans the QR code should go straight away, if anywhere.
 * An APK is never downloaded without the page's install steps, so Android
 * without a Play listing stays on /get-app.
 */
export function directStoreUrl(platform: AppPlatform, links: AppDownloadLinks): string | null {
  if (platform === "ios") return links.appStoreUrl;
  if (platform === "android") return links.playStoreUrl;
  return null;
}

/**
 * Safari's smart app banner, from NEXT_PUBLIC_SAKER_APP_STORE_ID. Only a
 * numeric App Store id is accepted; anything else leaves the banner off.
 */
export function appStoreSmartBanner(env: Record<string, string | undefined> = {
  NEXT_PUBLIC_SAKER_APP_STORE_ID: process.env.NEXT_PUBLIC_SAKER_APP_STORE_ID,
}): { appId: string } | null {
  const id = env.NEXT_PUBLIC_SAKER_APP_STORE_ID?.trim();
  return id && /^\d{6,12}$/.test(id) ? { appId: id } : null;
}
