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

  it("covers Garmin Connect as Garmin's developer agreement requires", () => {
    const { container } = render(<PrivacyPolicy />);
    const page = text(container);
    expect(screen.getByRole("heading", { name: "Garmin Connect (Optional)" })).toBeInTheDocument();
    expect(page).toContain("sell it, rent it, or use it for advertising or marketing");
    expect(page).toContain("to train, test or improve any AI model");
    expect(page).toContain("AI transparency statement.");
    expect(page).toContain("Settings > AI assistant by switching off Device health");
    expect(page).toContain("Stop sending workouts to Garmin");
    expect(page).toContain("send it to other Saker servers");
    expect(container.querySelector('a[href="https://www.garmin.com/privacy/connect"]')).not.toBeNull();
  });

  it("names OpenFreeMap for route maps and the start and end privacy choice", () => {
    const { container } = render(<PrivacyPolicy />);
    const page = text(container);
    expect(page).toContain("OpenFreeMap (OpenStreetMap map tiles): when Saker shows a route on a map");
    expect(page).toContain("the hidden part isn't stored with the post");
    expect(page).toContain("Saker doesn't send it your GPS points or account details");
    expect(page).toContain("you can switch that off to show the whole route");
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
    expect(page).toContain("Last Updated: December 22, 2026");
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
    expect(page).toContain("Saker never tracks your location and never reads it in the background");
    expect(page).toContain("Saker saves only the city and state as your profile location, never the coordinates");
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

  it("covers push notifications, challenges, clubs, body measurements and progress photos", () => {
    const { container } = render(<PrivacyPolicy />);
    const page = text(container);
    expect(page).toContain("Push notifications are off until you turn them on in the app (Settings > Push notifications)");
    expect(page).toContain("Apple Push Notification service");
    expect(page).toContain("Google Firebase Cloud Messaging");
    expect(page).toContain("Monthly challenges and clubs (optional).");
    expect(page).toContain("Clubs on other servers.");
    expect(page).toContain("never your individual workouts");
    expect(page).toContain("Body measurements are private to you");
    expect(page).toContain("Progress photos you add to your private gallery are stored in private storage");
  });
});
