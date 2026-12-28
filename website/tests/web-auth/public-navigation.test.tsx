import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: any) => React.createElement("a", { href, ...props }, children),
}));

import Header from "@/components/Header";
import Footer from "@/components/Footer";
import HowItWorks from "@/site-pages/HowItWorks";

const expectedOrder = ["App", "Builder", "Features", "Free & Pro", "Blog", "Sign in", "Get Started"];

function linkNames(nav: HTMLElement) {
  return within(nav).getAllByRole("link").map((link) => link.textContent?.trim());
}

describe("public header", () => {
  it("lists App, Builder, Features, Free & Pro, Blog, Sign in and Get Started, without Connect AI", () => {
    render(<Header />);
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(linkNames(nav)).toEqual(expectedOrder);
    expect(within(nav).queryByRole("link", { name: /connect ai/i })).toBeNull();
    expect(within(nav).getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
  });

  it("adds Pro after Blog only while Saker Pro is on sale", () => {
    render(<Header showPro />);
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(linkNames(nav)).toEqual(["App", "Builder", "Features", "Free & Pro", "Blog", "Pro", "Sign in", "Get Started"]);
    expect(within(nav).getByRole("link", { name: "Pro" })).toHaveAttribute("href", "/pro");
  });

  it("shows the same items in the same order on mobile", () => {
    render(<Header />);
    fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
    const nav = screen.getByRole("navigation", { name: "Mobile navigation" });
    expect(linkNames(nav)).toEqual(expectedOrder);
  });

  it("closes the mobile menu with Escape and puts focus back on its button", () => {
    render(<Header />);
    fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("navigation", { name: "Mobile navigation" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open navigation" })).toHaveFocus();
  });
});

describe("footer and /start", () => {
  it("links Connect AI to the public explanation, not to the signed-in page", () => {
    render(<Footer />);
    expect(screen.getByRole("link", { name: "Connect AI" })).toHaveAttribute("href", "/start#connect-ai");
    expect(screen.getByRole("link", { name: "Help & Support" })).toHaveAttribute("href", "/support");
  });

  it("explains Connect AI on /start with approval in Saker and a way to set it up", () => {
    const { container } = render(<HowItWorks />);
    const section = container.querySelector("section#connect-ai") as HTMLElement;
    expect(section).not.toBeNull();
    const text = (section.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain("ChatGPT, Claude");
    expect(text).toContain("nothing is written until you approve it");
    expect(within(section).getByRole("link", { name: "Set up Connect AI" })).toHaveAttribute("href", "/connect-ai");
  });
});
