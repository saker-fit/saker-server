import React from "react";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import ProgressionPage from "@/app/(platform)/progression/_components/progression-page";
import {
  normalizeBadges,
  normalizeProgressionSummary,
  normalizeRules,
  normalizeXpEventsPage,
} from "@/lib/progression/model";
import type {
  ProgressionLoadedPageData,
  ProgressionPageData,
} from "@/lib/progression/progression-data";
import {
  badgesPayload,
  badgesV3Payload,
  eventsPage,
  overlapEvent,
  readySummary,
  rulesPayload,
} from "./progression-fixtures";

vi.mock("next/link", () => ({
  default: ({ href, children, prefetch: _prefetch, ...props }: any) =>
    React.createElement("a", { href, ...props }, children),
}));

function readyData(overrides: Partial<ProgressionLoadedPageData> = {}): ProgressionLoadedPageData {
  return {
    state: "ready",
    summary: normalizeProgressionSummary(readySummary)!,
    ledger: normalizeXpEventsPage(eventsPage),
    badges: normalizeBadges(badgesPayload),
    rules: normalizeRules(rulesPayload),
    distanceUnit: "km",
    view: { includeZero: false, cursor: null },
    ...overrides,
  };
}

describe("Progression page", () => {
  it("says when an earned badge tier's XP waits for a device-recorded activity", () => {
    const pendingBadges = normalizeBadges({
      ...badgesPayload,
      badges: badgesPayload.badges.map((badge, index) =>
        index === 0
          ? { ...badge, tiers: badge.tiers.map((tier) => (tier.earned ? { ...tier, xp_pending_evidence: true } : tier)) }
          : badge,
      ),
    });
    const { unmount } = render(<ProgressionPage data={readyData({ badges: pendingBadges })} />);
    expect(screen.getByText("XP pending a device-recorded activity")).toBeInTheDocument();
    expect(screen.getByTitle(/^5K Finisher · Common · XP pending a device-recorded activity · earned /)).toBeInTheDocument();
    unmount();

    render(<ProgressionPage data={readyData()} />);
    expect(screen.queryByText("XP pending a device-recorded activity")).not.toBeInTheDocument();
  });

  it("groups the badge collection and keeps hidden badges secret", () => {
    render(<ProgressionPage data={readyData({ badges: normalizeBadges(badgesV3Payload) })} />);
    expect(screen.getByRole("list", { name: "Nutrition badges" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Fun badges" })).toBeInTheDocument();
    expect(screen.getByText("Only you can see this badge")).toBeInTheDocument();
    expect(screen.getByText("Best 24:50 · goal under 21:00")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Hidden badge" })).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Hidden badge tiers" })).not.toBeInTheDocument();
    expect(screen.getByTitle(/^7 Day Food Journal · Common · Collectible, no XP/)).toBeInTheDocument();
  });

  it("shows a neutral not-available state when the RPCs are missing", () => {
    render(<ProgressionPage data={{ state: "unavailable" }} />);
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(screen.getByText("Progression is not available yet")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.queryByText(/XP to level/)).not.toBeInTheDocument();
  });

  it("shows a retry message on errors", () => {
    render(<ProgressionPage data={{ state: "error" }} />);
    expect(screen.getByText("Progression could not be loaded")).toBeInTheDocument();
  });

  it("shows the history notice, badges and rules while pending", () => {
    render(
      <ProgressionPage
        data={{
          ...readyData(),
          state: "pending",
          summary: { status: "pending", queued: true, ruleVersion: 1 },
        }}
      />,
    );
    expect(screen.getByText("Your Saker history is being calculated")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Badges and tiers" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "How XP works" })).toBeInTheDocument();
    expect(screen.queryByText(/XP to level/)).not.toBeInTheDocument();
  });

  it("renders the Saker Level hero, disciplines, week, ledger, badges and rules", () => {
    render(<ProgressionPage data={readyData()} />);

    const hero = screen.getByRole("heading", { name: /Level 2, Eyas/ });
    expect(hero).toBeInTheDocument();
    expect(screen.getByText("101 XP to level 3")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Progress to level 3" })).toHaveAttribute("aria-valuenow", "50");

    for (const name of ["Run", "Ride", "Strength", "Move"]) {
      expect(screen.getByRole("heading", { level: 3, name })).toBeInTheDocument();
    }
    expect(screen.getByRole("progressbar", { name: "Run progress to level 3" })).toHaveAttribute("aria-valuenow", "20");

    const week = screen.getByRole("heading", { name: "This week's XP" }).closest("section")!;
    expect(within(week).getByText("Weekly consistency earned")).toBeInTheDocument();
    expect(within(week).getByText("Weekly consistency")).toBeInTheDocument();

    expect(screen.getByText("10K Finisher")).toBeInTheDocument();
    expect(screen.getByText("8.4 km of 10 km")).toBeInTheDocument();

    const ledger = screen.getByRole("heading", { name: "Every XP entry, itemised" }).closest("section")!;
    expect(within(ledger).getByText("8.4 km run · +20% heart-rate bonus · Device")).toBeInTheDocument();
    expect(within(ledger).getByText("+101 XP")).toBeInTheDocument();
    expect(within(ledger).getByRole("link", { name: /Older entries/ })).toHaveAttribute(
      "href",
      "/progression?before=2026-11-10T08%3A00%3A00%2B00%3A00&before_id=1200#xp-ledger",
    );
    expect(within(ledger).getByRole("link", { name: /Show 0 XP entries/ })).toHaveAttribute(
      "href",
      "/progression?zero=1#xp-ledger",
    );
    expect(ledger.textContent).not.toContain("4711");

    expect(screen.getByText("1 of 55 tiers earned")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "How XP works" })).toBeInTheDocument();
    expect(screen.getByText("10 XP per km")).toBeInTheDocument();
  });

  it("explains 0 XP rows and offers the newest page when paging", () => {
    render(
      <ProgressionPage
        data={readyData({
          ledger: normalizeXpEventsPage({ schema_version: 1, events: [overlapEvent], next_cursor: null }),
          view: { includeZero: true, cursor: { beforeOccurredAt: "2026-11-12T00:00:00Z", beforeId: 5000 } },
        })}
      />,
    );
    const ledger = screen.getByRole("heading", { name: "Every XP entry, itemised" }).closest("section")!;
    expect(within(ledger).getByText("0 XP")).toBeInTheDocument();
    expect(within(ledger).getByText(/Overlaps another activity/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Newest/ })).toHaveAttribute("href", "/progression?zero=1#xp-ledger");
    expect(screen.queryByRole("link", { name: /Older entries/ })).not.toBeInTheDocument();
  });

  it("keeps the page usable when optional sections failed", () => {
    render(<ProgressionPage data={readyData({ ledger: null, badges: null, rules: null })} />);
    expect(screen.getByText("The ledger could not be loaded right now.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Badges and tiers" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "How XP works" })).not.toBeInTheDocument();
  });
});
