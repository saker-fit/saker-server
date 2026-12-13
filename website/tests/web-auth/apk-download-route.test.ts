import { afterEach, describe, expect, it, vi } from "vitest";

const limit = vi.hoisted(() => ({ allowed: true, retryAfterSeconds: 0 }));
vi.mock("@/lib/security/rate-limit", async (original) => ({
  ...(await original<typeof import("@/lib/security/rate-limit")>()),
  checkRateLimit: vi.fn(async () => limit),
}));

import { GET } from "@/app/download/android/route";

const blobApk = "https://downloads.saker.fit/saker-1.0.6.apk";

describe("/download/android", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    limit.allowed = true;
  });

  it("redirects to the published APK without caching", async () => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_ANDROID_APK_URL", blobApk);
    const response = await GET(new Request("https://saker.fit/download/android"));
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(blobApk);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("sends people to /get-app while no APK is published", async () => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_ANDROID_APK_URL", "");
    const response = await GET(new Request("https://saker.fit/download/android"));
    expect(response.headers.get("location")).toBe("https://saker.fit/get-app");
  });

  it("refuses a client that is hammering the redirect", async () => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_ANDROID_APK_URL", blobApk);
    limit.allowed = false;
    limit.retryAfterSeconds = 30;
    const response = await GET(new Request("https://saker.fit/download/android"));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("30");
  });
});
