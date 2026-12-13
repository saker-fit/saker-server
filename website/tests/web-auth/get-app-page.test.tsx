import React from "react";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { request, redirectMock } = vi.hoisted(() => ({
  request: { userAgent: "" },
  redirectMock: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
}));

vi.mock("next/navigation", () => ({ redirect: redirectMock }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": request.userAgent }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) =>
    React.createElement("a", { href, className }, children),
}));

import GetAppPage from "@/app/get-app/page";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)";
const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9)";
const PLAY = "https://play.google.com/store/apps/details?id=com.sakerpro.saker_pro";

describe("/get-app", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    redirectMock.mockClear();
  });

  it("sends a phone straight to its configured store", async () => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_PLAY_STORE_URL", PLAY);
    request.userAgent = ANDROID;
    await expect(GetAppPage()).rejects.toThrow(`redirect:${PLAY}`);
  });

  it("says early access, without dead links, while no store is configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_APP_STORE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SAKER_PLAY_STORE_URL", "");
    request.userAgent = IPHONE;
    render(await GetAppPage());
    expect(screen.getByRole("heading", { name: "Get the Saker app" })).toBeInTheDocument();
    expect(screen.getByText(/early access/)).toBeInTheDocument();
    expect(screen.getByLabelText("Download Saker on the App Store (coming soon)").closest("a")).toBeNull();
    expect(screen.getByRole("link", { name: "Use Saker on the web" })).toHaveAttribute("href", "/dashboard");
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it("offers the configured Android download to an iPhone-less visitor on a computer", async () => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_PLAY_STORE_URL", PLAY);
    request.userAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0)";
    render(await GetAppPage());
    expect(screen.getByRole("img", { name: "Get Saker on Google Play" }).closest("a")).toHaveAttribute("href", PLAY);
    expect(screen.getByRole("img", { name: "QR code to get the Saker app" })).toBeInTheDocument();
  });
});
