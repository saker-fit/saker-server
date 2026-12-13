import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import PrivacyPolicy from "@/site-pages/PrivacyPolicy";

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: any) => React.createElement("a", { href, ...props }, children),
}));

function text(container: HTMLElement) {
  return (container.textContent ?? "").replace(/\s+/g, " ");
}

describe("privacy policy matches the Android launch build", () => {
  it("discloses Sentry crash reports, what they hold and the opt-out", () => {
    const { container } = render(<PrivacyPolicy />);
    const page = text(container);
    expect(page).not.toMatch(/no crash-reporting service/i);
    expect(screen.getByRole("heading", { name: "Crash Reports" })).toBeInTheDocument();
    expect(page).toContain("Sentry (Functional Software, Inc.)");
    expect(page).toContain("a random identifier created for this installation of the app");
    expect(page).toContain(
      "It does not contain your name, email address, account ID, IP address, or any of your health, fitness, food or other content.",
    );
    expect(page).toContain("kept for up to 90 days");
    expect(page).toContain("Settings > Privacy > Send crash reports");
  });

  it("describes the in-app AI assistant, its providers and on-device storage", () => {
    const { container } = render(<PrivacyPolicy />);
    const page = text(container);
    expect(screen.getByRole("heading", { name: "AI Assistant in the App (Optional, Your Own Key)" })).toBeInTheDocument();
    expect(page).toContain("Anthropic, OpenAI or Google Gemini");
    expect(page).toContain("go from your device directly to that provider under your key");
    expect(page).toContain("data Saker imported from Health Connect or Apple Health");
    expect(page).toContain("Saved chats are kept only on your device, encrypted, for up to 90 days");
    expect(page).toContain("in the Android Keystore or iOS Keychain");
    expect(page).toContain("the AI provider you choose for the Saker Assistant or for the AI assistant in the app");
  });

  it("says photos are private, with no viewable-by-link exception", () => {
    const { container } = render(<PrivacyPolicy />);
    const page = text(container);
    expect(page).toContain("Last Updated: December 11, 2026");
    expect(page).toContain("safety and moderation records, for 365 days and then deleted");
    expect(page).toContain(
      "Profile photos are shown only to people allowed to see your profile. Post photos are shown only to people allowed to see the post.",
    );
    expect(page).not.toMatch(/anyone with the photo's link/i);
    expect(page).not.toMatch(/photos on older posts/i);
  });

  it("covers Turnstile, location, the microphone and leaderboards", () => {
    const { container } = render(<PrivacyPolicy />);
    const page = text(container);
    expect(page).toContain("Cloudflare Turnstile");
    expect(page).toContain("Saker never reads your device's location");
    expect(page).not.toMatch(/We do not collect your precise location/);
    expect(page).toContain("a city or zip code");
    expect(page).toContain("your device sends the search text to OpenStreetMap Nominatim");
    expect(page).toContain("Saker never receives or stores the audio");
    expect(page).toContain("exercise's leaderboard");
    expect(page).toContain("Passport visibility");
    expect(page).not.toContain("food photo recognition happen on your device");
    // Auth0 stays until it is retired.
    expect(page).toContain("Auth0");
  });

  it("covers manual cardio, deleted-activity records, reminders, badges and the ML Kit install id", () => {
    const { container } = render(<PrivacyPolicy />);
    const page = text(container);
    expect(page).toContain("cardio sessions you enter by hand");
    expect(page).toContain("so the next sync does not bring it back");
    expect(page).toContain("their settings are not sent to Saker");
    expect(page).toContain("never your nutrition, fasting or body badges");
    expect(page).toContain("an identifier for this installation of the app");
  });
});
