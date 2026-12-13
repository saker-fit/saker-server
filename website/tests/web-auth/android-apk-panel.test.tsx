import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AndroidApkDownload } from "@/components/app-download/AppDownloadPanel";
import { appDownloadLinks } from "@/lib/app-download";

const env = {
  NEXT_PUBLIC_SAKER_ANDROID_APK_URL: "https://downloads.saker.fit/saker-1.0.6.apk",
  NEXT_PUBLIC_SAKER_ANDROID_APK_VERSION: "1.0.6 (67)",
  NEXT_PUBLIC_SAKER_ANDROID_APK_SHA256: "ab".repeat(32),
  NEXT_PUBLIC_SAKER_ANDROID_APK_SIZE_MB: "48",
};

describe("Android APK download", () => {
  it("links the stable redirect and gives version, requirements, size, checksum, update and help", () => {
    const { container } = render(<AndroidApkDownload links={appDownloadLinks(env)} details />);
    const text = (container.textContent ?? "").replace(/\s+/g, " ");
    expect(screen.getByRole("link", { name: /Download for Android \(APK\) · 1\.0\.6 \(67\)/ })).toHaveAttribute("href", "/download/android");
    expect(text).toContain("Needs Android 8.0 or newer; about 48 MB.");
    expect(text).toContain(`SHA-256 of the file: ${"ab".repeat(32)}`);
    expect(text).toContain("install it over the old one");
    expect(screen.getByRole("link", { name: "Support" })).toHaveAttribute("href", "/support");
  });

  it("shows nothing once Saker is on Google Play", () => {
    const { container } = render(
      <AndroidApkDownload links={appDownloadLinks({ ...env, NEXT_PUBLIC_SAKER_PLAY_STORE_URL: "https://play.google.com/store/apps/details?id=com.sakerpro.saker_pro" })} details />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
