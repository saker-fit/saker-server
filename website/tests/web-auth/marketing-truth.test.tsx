import { readFileSync } from "node:fs";

import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import SelfHostPage from "@/app/self-host/page";
import { getBlogPosts } from "@/blog/blogData";
import AppBenefits from "@/components/AppBenefits";
import Ecosystem from "@/components/Ecosystem";
import FinalCTA from "@/components/FinalCTA";
import FreeVsPro from "@/components/FreeVsPro";
import Hero from "@/components/Hero";
import Showcase from "@/components/Showcase";

const PLAY_URL = "https://play.google.com/store/apps/details?id=com.sakerpro.saker_pro";
const APP_STORE_URL = "https://apps.apple.com/app/id123456789";

vi.mock("server-only", () => ({}));

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("marketing copy matches what exists", () => {
  it("tells self-hosters about invites and AI with their own model", () => {
    const { container } = render(<SelfHostPage />);
    expect(container.textContent).toContain("./users.sh invite");
    expect(container.textContent).toContain("a model you run yourself with Ollama");
  });

  it("describes the 1.1.0 screens and calls the page Targets, as the app does", () => {
    const { container } = render(<><AppBenefits /><Showcase /></>);
    expect(screen.getByAltText(/Saker Targets page/)).toBeInTheDocument();
    expect(container.textContent).toContain("The Targets page makes the TDEE logic visible");
    expect(container.innerHTML).not.toContain("strategy view");
  });

  it("says the app is in early access while no store listing is configured", () => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_APP_STORE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SAKER_PLAY_STORE_URL", "");
    render(<><Hero /><Ecosystem /><FinalCTA /></>);

    expect(screen.getByText("App in early access")).toBeInTheDocument();
    expect(screen.getAllByText(/coming soon to the App Store/).length).toBeGreaterThan(0);
    expect(screen.getByText("Early access")).toBeInTheDocument();
    expect(screen.queryByText(/Free on iOS/)).not.toBeInTheDocument();
    expect(screen.queryByAltText("Download Saker on the App Store")).not.toBeInTheDocument();
    expect(screen.queryByAltText("Get Saker on Google Play")).not.toBeInTheDocument();
  });

  it("shows a badge only for a store that has a listing", () => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_APP_STORE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SAKER_PLAY_STORE_URL", PLAY_URL);
    render(<Hero />);

    expect(screen.getByText("Free on Android")).toBeInTheDocument();
    expect(screen.getByAltText("Get Saker on Google Play").closest("a")).toHaveAttribute("href", "/get-app");
    expect(screen.queryByAltText("Download Saker on the App Store")).not.toBeInTheDocument();
  });

  it("says free on both platforms once both listings exist", () => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_APP_STORE_URL", APP_STORE_URL);
    vi.stubEnv("NEXT_PUBLIC_SAKER_PLAY_STORE_URL", PLAY_URL);
    vi.stubEnv("REVENUECAT_WEB_PURCHASE_LINK", "https://pay.rev.cat/abc123token");
    render(<><Hero /><Ecosystem /></>);

    expect(screen.getByText("Free on iOS & Android · optional Saker Pro")).toBeInTheDocument();
    expect(screen.getAllByText("Available now")).toHaveLength(2);
  });

  it("does not present the retired desktop product", () => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_APP_STORE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SAKER_PLAY_STORE_URL", "");
    const { container } = render(<><Hero /><Ecosystem /><FinalCTA /></>);
    expect(container.textContent).not.toMatch(/Saker Pro|waitlist/i);

    const blog = JSON.stringify(getBlogPosts());
    expect(blog).not.toMatch(/SAKER PRO|\$49|desktop|local AI|licen[sc]e|subscription/i);
  });
});

describe("app 1.1.0", () => {
  it("mentions GPS recording and gives no fasting training advice", () => {
    render(<><Hero /><FreeVsPro /></>);
    expect(screen.getByText(/Record with GPS/)).toBeInTheDocument();
    expect(screen.getByText(/GPS recording for runs/)).toBeInTheDocument();
    const plans = JSON.stringify(getBlogPosts().find((post) => post.slug === "ai-built-training-plans"));
    expect(plans).not.toMatch(/72-hour fast/);
    expect(plans).toContain("This is not medical advice.");
  });
});

describe("first screen", () => {
  it("says what Saker does, that it is free, and what to do next", () => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_APP_STORE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SAKER_PLAY_STORE_URL", "");
    render(<Hero />);

    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toMatch(/lift, run and eat.*in one app, free/i);
    expect(screen.getByText(/lifting log, a food diary and a training plan/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Create a free account" })).toHaveAttribute("href", "/login?mode=create");
    expect(screen.getByRole("link", { name: "Bring your history" })).toHaveAttribute("href", "/help/import-history");
  });
});

describe("free and pro section", () => {
  it("keeps tracking free and names only AI as paid, with no price on the page", async () => {
    const { default: FreeVsPro } = await import("@/components/FreeVsPro");
    const { container } = render(<FreeVsPro />);

    expect(screen.getByText("Tracking is free. AI is optional.")).toBeInTheDocument();
    expect(screen.getByText("Built-in AI with nothing to set up")).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/\$\d/);
  });

  it("does not sell photo storage: every account has the same amount", () => {
    for (const file of ["components/FreeVsPro.tsx", "app/pro/page.tsx", "lib/help/articles.ts", "site-pages/TermsOfService.tsx"]) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/(more|larger|extra)\s+photo\s+storage/i);
    }
  });
});
