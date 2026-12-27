import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import PrivacyPolicy from "@/site-pages/PrivacyPolicy";
import RefundPolicy from "@/site-pages/RefundPolicy";
import TermsOfService from "@/site-pages/TermsOfService";

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: any) => React.createElement("a", { href, ...props }, children),
}));

function text(container: HTMLElement) {
  return (container.textContent ?? "").replace(/\s+/g, " ");
}

describe("Saker Pro legal copy", () => {
  it("privacy policy names Anthropic, RevenueCat, the stores and Apple Weather", () => {
    const { container } = render(<PrivacyPolicy />);
    const page = text(container);
    expect(screen.getByRole("heading", { name: "Saker Pro's Built-In AI (Optional, Subscription)" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Saker Pro Purchases" })).toBeInTheDocument();
    expect(page).toContain("Saker stores no prompt, reply or photo from the built-in AI");
    expect(page).toContain("does not use the data to train its models");
    expect(page).toContain("RevenueCat");
    // Web checkout is off (owner decision, 2026-12-06): no Stripe, no saker.fit/pro sale.
    expect(page).not.toContain("Stripe");
    expect(page).toContain("Saker Pro is not sold on saker.fit");
    expect(page).toContain("Saker never receives your card or bank details");
    expect(page).not.toContain("There is no checkout on saker.fit");
    // The app bundles its typeface (Space Grotesk) and no longer contacts Google Fonts.
    expect(page).not.toContain("Google Fonts");
    expect(page).toContain("Apple Weather (WeatherKit)");
    expect(page).toContain("Open-Meteo: only if you use your own Saker server");
    expect(page).toContain("rounds the coordinates to about 1 km");
    expect(page).toContain("does not cancel a Saker Pro subscription");
    // Auth0 stays until it is retired.
    expect(page).toContain("Auth0");
  });

  it("terms cover the store subscription, trial, renewal, cancelling, refunds, allowance and badge", () => {
    const { container } = render(<TermsOfService />);
    const page = text(container);
    expect(screen.getByRole("heading", { name: "4. Saker Pro Subscriptions" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "15. Contact" })).toBeInTheDocument();
    for (const phrase of [
      "The store sets and shows the price",
      "7-day free trial",
      "renews automatically",
      "Cancel in your App Store or Google Play account settings",
      "refunds follow their rules",
      "You must be at least 13 years old",
      "Other Saker servers",
      "monthly allowance",
      "We may change the allowance",
      "It is not identity verification",
    ])
      expect(page).toContain(phrase);
  });

  it("refund page explains store refunds instead of saying there is nothing to refund", () => {
    const { container } = render(<RefundPolicy />);
    const page = text(container);
    expect(page).not.toContain("nothing to refund");
    expect(screen.getByRole("link", { name: "reportaproblem.apple.com" })).toHaveAttribute("href", "https://reportaproblem.apple.com");
    expect(screen.getByRole("link", { name: "Get refunds on Google Play purchases" })).toHaveAttribute(
      "href",
      "https://support.google.com/googleplay/answer/2479637",
    );
    expect(page).toContain("We cannot issue a store refund ourselves");
    expect(page).toContain("Saker Pro is not sold on saker.fit");
    expect(page).not.toContain("Stripe");
    expect(screen.getAllByRole("link", { name: "support@saker.fit" }).length).toBeGreaterThan(0);
    expect(page).toContain("Deleting the app or your Saker account does not cancel it");
  });
});

describe("pages linked from the iOS paywall", () => {
  it("privacy policy and terms show no prices", () => {
    for (const Page of [PrivacyPolicy, TermsOfService]) {
      const { container, unmount } = render(<Page />);
      expect(text(container)).not.toMatch(/(US)?\$\s?\d|\d+[.,]\d{2}\s?(USD|a month|a year)/);
      unmount();
    }
  });
});
