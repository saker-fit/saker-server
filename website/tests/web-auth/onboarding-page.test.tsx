import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getSessionUser, loadState, redirectMock, checkUsername, profileAction, request } = vi.hoisted(() => ({
  request: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
  getSessionUser: vi.fn(),
  loadState: vi.fn(),
  redirectMock: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
  checkUsername: vi.fn(),
  profileAction: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: redirectMock }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": request.userAgent }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) =>
    React.createElement("a", { href, className }, children),
}));
vi.mock("@/lib/auth/session", () => ({ getSessionUser }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));
vi.mock("@/lib/onboarding/state", () => ({ loadOnboardingState: loadState }));
vi.mock("@/app/(platform)/actions", () => ({ signOutAction: vi.fn() }));
vi.mock("@/app/onboarding/actions", () => ({
  saveProfileStep: profileAction,
  saveModulesStep: vi.fn(),
  savePrivacyStep: vi.fn(),
  saveAboutStep: vi.fn(),
  completeOnboarding: vi.fn(),
  checkUsernameAvailability: checkUsername,
}));

import OnboardingPage from "@/app/onboarding/page";
import { loadAppUserSummary } from "@/lib/app-hub/user-summary";

function state(overrides: { profile?: Record<string, unknown>; modules?: Record<string, unknown> } = {}) {
  return {
    profile: {
      displayName: "",
      username: "",
      timezone: "America/New_York",
      unitSystem: "imperial",
      language: "en",
      dateOfBirth: "",
      sex: "",
      heightCm: null,
      activityTier: "",
      maxHeartRate: null,
      location: "",
      trainingStart: "06:00",
      trainingEnd: "",
      privacyPreset: "followers",
      completedAt: null,
      ...overrides.profile,
    },
    modules: { food: true, water: true, fasting: true, social: true, dailyRecap: false, ...overrides.modules },
  };
}

const page = async (params: Record<string, string>) => render(await OnboardingPage({ searchParams: Promise.resolve(params) }));

describe("onboarding page", () => {
  beforeEach(() => {
    redirectMock.mockClear();
    getSessionUser.mockReset().mockResolvedValue({ id: "user-1", email: "a@example.invalid" });
    loadState.mockReset().mockResolvedValue(state());
    checkUsername.mockReset().mockResolvedValue("available");
    profileAction.mockReset().mockResolvedValue({ message: "" });
  });

  it("starts at Your profile when there is no name, whatever step is asked for", async () => {
    await page({ step: "finish", next: "/calendar" });
    expect(screen.getByRole("heading", { name: "Your profile" })).toBeInTheDocument();
    expect(screen.getByText("Step 1 of 5")).toBeInTheDocument();
    expect(screen.getByLabelText("Display name")).toBeRequired();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Back/ })).not.toBeInTheDocument();
  });

  it("checks username availability as you type", async () => {
    checkUsername.mockResolvedValue("taken");
    await page({});
    fireEvent.change(screen.getByRole("textbox", { name: /Username/ }), { target: { value: "Taken_Name" } });
    expect(await screen.findByText("Already taken", {}, { timeout: 2000 })).toBeInTheDocument();
    expect(checkUsername).toHaveBeenCalledWith("taken_name");
  });

  it("posts the browser's time zone, units and language with the profile step", async () => {
    await page({ next: "/calendar" });
    fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Ada" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(profileAction).toHaveBeenCalledOnce());
    const posted = profileAction.mock.calls[0][1] as FormData;
    expect(posted.get("display_name")).toBe("Ada");
    expect(posted.get("next")).toBe("/calendar");
    expect(posted.get("device_timezone")).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(["imperial", "metric"]).toContain(posted.get("unit_system"));
  });

  it("shows a set username as locked", async () => {
    loadState.mockResolvedValue(state({ profile: { displayName: "Ada", username: "ada_runs" } }));
    await page({ step: "profile" });
    expect(screen.getByRole("textbox", { name: /Username/ })).toBeDisabled();
    expect(screen.getByText("Already set. You can change it later in Settings.")).toBeInTheDocument();
  });

  it("opens a named profile at the module choices, with Training always on", async () => {
    loadState.mockResolvedValue(state({ profile: { displayName: "Ada" } }));
    await page({});
    expect(screen.getByRole("heading", { name: "What will you use Saker for?" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /Training/ })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: /Training/ })).toBeChecked();
    expect(screen.getByRole("button", { name: "Skip" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Back/ })).toHaveAttribute("href", "/onboarding?step=profile&next=%2Fdashboard");
  });

  it("drops the Privacy step when Social is off", async () => {
    loadState.mockResolvedValue(state({ profile: { displayName: "Ada" }, modules: { social: false } }));
    await page({ step: "privacy" });
    expect(screen.getByRole("heading", { name: "About you" })).toBeInTheDocument();
    expect(screen.getByText("Step 3 of 4")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Skip for now" })).toBeInTheDocument();
  });

  it("shows the privacy presets with Followers chosen by default", async () => {
    loadState.mockResolvedValue(state({ profile: { displayName: "Ada" } }));
    await page({ step: "privacy" });
    expect(screen.getByRole("radio", { name: /Followers/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /daily recap/ })).not.toBeChecked();
  });

  it("estimates max heart rate from the birth date until edited", async () => {
    loadState.mockResolvedValue(state({ profile: { displayName: "Ada" } }));
    await page({ step: "about" });
    const year = new Date().getFullYear() - 40;
    fireEvent.change(screen.getByLabelText("Date of birth"), { target: { value: `${year}-01-01` } });
    expect(screen.getByLabelText("Max heart rate")).toHaveValue("180");
    fireEvent.change(screen.getByLabelText("Max heart rate"), { target: { value: "175" } });
    fireEvent.change(screen.getByLabelText("Date of birth"), { target: { value: `${year + 10}-01-01` } });
    expect(screen.getByLabelText("Max heart rate")).toHaveValue("175");
    expect(screen.queryByRole("radio", { name: /Metric/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Feet")).toBeInTheDocument();
  });

  it("finishes with training times, location and a Finish setup button", async () => {
    loadState.mockResolvedValue(state({ profile: { displayName: "Ada" } }));
    await page({ step: "finish" });
    expect(screen.getByRole("heading", { name: "Finish setting up" })).toBeInTheDocument();
    expect(screen.getByLabelText("Location")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Finish setup" })).toBeInTheDocument();
    expect(screen.queryByText("Get the Saker app")).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "Latest" }), { target: { value: "custom" } });
    fireEvent.change(screen.getByLabelText("Latest time"), { target: { value: "05:00" } });
    expect(screen.getByText("Latest must be after earliest.")).toBeInTheDocument();
  });

  it("sends a finished account on, and a signed-out visitor to sign in", async () => {
    loadState.mockResolvedValue(state({ profile: { displayName: "Ada", completedAt: "2026-11-12T00:00:00Z" } }));
    await expect(page({ next: "/calendar" })).rejects.toThrow("redirect:/calendar");
    getSessionUser.mockResolvedValue(null);
    await expect(page({ next: "/calendar" })).rejects.toThrow(
      "redirect:/login?next=%2Fonboarding%3Fnext%3D%252Fcalendar",
    );
  });

  it("after finishing, shows You're all set with Continue to Saker and the app (coming soon while unlisted)", async () => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_APP_STORE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SAKER_PLAY_STORE_URL", "");
    loadState.mockResolvedValue(state({ profile: { displayName: "Ada Lovelace", completedAt: "2026-11-12T00:00:00Z" } }));
    await page({ done: "1", next: "/calendar" });
    expect(screen.getByRole("heading", { name: "You're all set, Ada" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Continue to Saker" })).toHaveAttribute("href", "/calendar");
    expect(screen.getByText(/in early access and coming soon to the App Store for iPhone, then to Google Play/)).toBeInTheDocument();
    expect(screen.getByLabelText("Download Saker on the App Store (coming soon)")).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "QR code to get the Saker app" })).not.toBeInTheDocument();
    vi.unstubAllEnvs();
  });

  it("shows a QR code and live badges on a computer once the stores are configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_APP_STORE_URL", "https://apps.apple.com/app/id123456789");
    vi.stubEnv("NEXT_PUBLIC_SAKER_PLAY_STORE_URL", "https://play.google.com/store/apps/details?id=com.sakerpro.saker_pro");
    loadState.mockResolvedValue(state({ profile: { displayName: "Ada", completedAt: "2026-11-12T00:00:00Z" } }));
    await page({ done: "1" });
    expect(screen.getByRole("img", { name: "QR code to get the Saker app" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Download Saker on the App Store" }).closest("a")).toHaveAttribute(
      "href",
      "https://apps.apple.com/app/id123456789",
    );
    expect(screen.getByRole("img", { name: "Get Saker on Google Play" }).closest("a")).toHaveAttribute(
      "href",
      "https://play.google.com/store/apps/details?id=com.sakerpro.saker_pro",
    );
    vi.unstubAllEnvs();
  });

  it("on a phone shows only that phone's store and no QR code", async () => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_APP_STORE_URL", "https://apps.apple.com/app/id123456789");
    vi.stubEnv("NEXT_PUBLIC_SAKER_PLAY_STORE_URL", "https://play.google.com/store/apps/details?id=com.sakerpro.saker_pro");
    request.userAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)";
    loadState.mockResolvedValue(state({ profile: { displayName: "Ada", completedAt: "2026-11-12T00:00:00Z" } }));
    await page({ done: "1" });
    expect(screen.getByRole("img", { name: "Download Saker on the App Store" })).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "Get Saker on Google Play" })).not.toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "QR code to get the Saker app" })).not.toBeInTheDocument();
    request.userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
    vi.unstubAllEnvs();
  });

  it("offers a retry when setup can't load", async () => {
    loadState.mockRejectedValue(new Error("db down"));
    await page({});
    expect(screen.getByRole("alert")).toHaveTextContent("Could not load setup. Please retry.");
  });
});

describe("app user summary", () => {
  const client = (data: unknown, error: unknown = null) => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data, error }) }) }) }),
  });
  const user = { id: "user-1", email: "a@example.invalid", user_metadata: {} } as never;

  it("flags unfinished setup only when the profile loaded", async () => {
    expect((await loadAppUserSummary({ user, client: client({ display_name: "Ada", onboarding_completed_at: null }) })).needsOnboarding).toBe(true);
    expect((await loadAppUserSummary({ user, client: client({ display_name: "Ada", onboarding_completed_at: "2026-01-01" }) })).needsOnboarding).toBe(false);
    expect((await loadAppUserSummary({ user, client: client(null, { message: "down" }) })).needsOnboarding).toBeUndefined();
  });
});
