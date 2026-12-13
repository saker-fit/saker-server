import { NextResponse } from "next/server";

import { GET_APP_PATH, appDownloadLinks } from "@/lib/app-download";
import { RATE_LIMITS, checkRateLimit } from "@/lib/security/rate-limit";
import { reportSource } from "@/lib/security/report-source";
import { requestOrigin } from "@/lib/security/request-origin";

export const dynamic = "force-dynamic";

/**
 * saker.fit/download/android: the stable address of the newest Android APK.
 * It redirects to the file on its approved host (NEXT_PUBLIC_SAKER_ANDROID_APK_URL),
 * or to /get-app while no APK is published.
 */
export async function GET(request: Request) {
  // The file is served by its host; this only stops a loop hammering the redirect.
  const limit = await checkRateLimit(RATE_LIMITS.apkDownload, reportSource(request));
  if (!limit.allowed) {
    return new Response(null, { status: 429, headers: { "cache-control": "no-store", "retry-after": String(limit.retryAfterSeconds) } });
  }
  const apk = appDownloadLinks().androidApk;
  const target = apk ? apk.url : new URL(GET_APP_PATH, requestOrigin(request)).toString();
  const response = NextResponse.redirect(target, 302);
  response.headers.set("cache-control", "no-store");
  return response;
}
