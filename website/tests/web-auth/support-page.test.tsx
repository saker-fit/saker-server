import React from "react";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: any) => React.createElement("a", { href, ...props }, children),
}));

import Footer from "@/components/Footer";
import sitemap from "@/app/sitemap";
import SupportRoute, { metadata } from "@/app/support/page";

function text(container: HTMLElement) {
  return (container.textContent ?? "").replace(/\s+/g, " ");
}

describe("/support", () => {
  it("renders without a session and gives the contact address", () => {
    const { container } = render(<SupportRoute />);
    expect(screen.getByRole("heading", { level: 1, name: "Support" })).toBeInTheDocument();
    const mail = screen.getAllByRole("link", { name: "support@saker.fit" });
    expect(mail.length).toBeGreaterThan(0);
    for (const link of mail) expect(link).toHaveAttribute("href", "mailto:support@saker.fit");
    expect(text(container)).toContain("You do not need to be signed in to read this page");
    expect(metadata.title).toBe("Support");
  });

  it("links the privacy policy, account deletion and refund policy", () => {
    render(<SupportRoute />);
    const policies = screen.getByRole("heading", { name: "Policies" }).closest("section")!;
    const hrefs = within(policies).getAllByRole("link").map((link) => link.getAttribute("href"));
    expect(hrefs).toEqual(expect.arrayContaining(["/privacy-policy", "/account-deletion", "/refund-policy"]));
  });

  it("answers password reset by code, account deletion and data export", () => {
    const { container } = render(<SupportRoute />);
    const page = text(container);
    expect(screen.getByRole("heading", { name: /forgot my password/i })).toBeInTheDocument();
    expect(page).toContain("We email you a 6-digit code");
    expect(page).toContain("enter the code from the email");
    expect(page).not.toMatch(/follow the link/i);
    expect(screen.getByRole("heading", { name: /delete my account/i })).toBeInTheDocument();
    expect(page).toContain("You will be asked to enter your password again");
    expect(screen.getByRole("link", { name: "saker.fit/delete-account" })).toHaveAttribute("href", "/delete-account");
    expect(screen.getByRole("heading", { name: /copy of my data/i })).toBeInTheDocument();
    expect(page).toContain("answer within 45 days");
  });

  it("is linked from the footer and listed in the sitemap", () => {
    render(<Footer />);
    expect(screen.getByRole("link", { name: "Help & Support" })).toHaveAttribute("href", "/support");
    expect(sitemap().map((entry) => entry.url)).toContain("https://saker.fit/support");
  });
});
