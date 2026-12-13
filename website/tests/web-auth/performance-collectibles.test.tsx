import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { BadgesSection, PassportSection } from "@/app/(platform)/performance/_components/performance-collectibles";
import { normalizePassportRow } from "@/lib/passport/passport-data";
import type { ProgressionBadges } from "@/lib/progression/model";

const tier = (tierIndex: number, title: string, rarity: string, threshold: number, earned: boolean) => ({
  tierIndex, title, label: null, rarity, threshold, xp: 10, xpPendingEvidence: false, earned,
  earnedAt: earned ? "2026-10-01T12:00:00.000Z" : null, achievedOn: earned ? "2026-10-01" : null,
});

// Criteria version 2 defaults (the version 3 fields are additive).
const v2 = {
  kind: "progressive", criteriaVersion: 2, evidencePolicy: "any", xpPolicy: "rarity", visibility: "public",
  lowerIsBetter: false, hidden: false, hint: null, value: null, details: null,
};

const badges: ProgressionBadges = {
  criteriaVersion: 2,
  badges: [
    { ...v2, key: "bench", name: "Bench Press", description: "Press heavier.", category: "strength", unit: "lb", iconName: null, tierIndex: 1,
      tiers: [tier(0, "Bench 135", "common", 135, true), tier(1, "Bench 185", "uncommon", 185, false)] },
    { ...v2, key: "marathon", name: "Marathon", description: null, category: "running", unit: null, iconName: null, tierIndex: 0,
      tiers: [tier(0, "Marathon finisher", "legendary", 42195, true)] },
    { ...v2, key: "steps", name: "Step Day", description: null, category: "steps", unit: "steps", iconName: null, tierIndex: 0,
      tiers: [tier(0, "10K steps", "common", 10000, false)] },
  ],
};

describe("Performance Badges tab", () => {
  it("shows earned badges first (rarest first), progress toward the next tier, and no totals", () => {
    render(
      <BadgesSection
        badges={badges}
        nextBadges={[{ badgeKey: "bench", badgeName: "Bench Press", tierIndex: 1, title: "Bench 185", rarity: "uncommon", threshold: 185, unit: "lb", value: 165, progress: 0.6, xp: 20 }]}
      />,
    );
    const cards = screen.getAllByRole("listitem");
    expect(within(cards[0]).getByText("Marathon finisher")).toBeInTheDocument();
    expect(within(cards[1]).getByText("Bench 135")).toBeInTheDocument();
    expect(within(cards[1]).getByText("165 lb / 185 lb")).toBeInTheDocument();
    expect(screen.queryByText(/of \d+ tiers/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Strength" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(1);

    fireEvent.click(screen.getByText("Bench 135"));
    const dialog = screen.getByRole("dialog", { name: "Bench Press" });
    expect(within(dialog).getByText("Bench 185")).toBeInTheDocument();
    expect(within(dialog).getByText("Locked")).toBeInTheDocument();
  });

  it("explains badges when the account has none", () => {
    render(<BadgesSection badges={null} nextBadges={[]} />);
    expect(screen.getByText(/Badges arrive with the Saker app/i)).toBeInTheDocument();
  });
});

describe("Performance Passport tab", () => {
  it("lists medals with finish time, pace and verification", () => {
    const entry = normalizePassportRow({
      id: "p1", sport_key: "run_10k", official_time_seconds: 2700, verification_status: "verified",
      metrics_payload: { distanceMeters: 10000 }, metadata_payload: { place: 12 },
      event_instance: { name: "River 10K", date: "2026-05-03", location_string: "Tempe, AZ" },
    })!;
    render(<PassportSection passport={{ status: "loaded", entries: [entry] }} distanceUnit="km" />);
    expect(screen.getByText("River 10K")).toBeInTheDocument();
    expect(screen.getByText(/45:00/)).toBeInTheDocument();
    expect(screen.getByText(/4:30 \/km/)).toBeInTheDocument();
    expect(screen.getByText("Place 12")).toBeInTheDocument();
    expect(screen.getByText("Officially verified")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /Copper medal, 10K/ })).toBeInTheDocument();
  });

  it("points to the app when there are no medals", () => {
    render(<PassportSection passport={{ status: "loaded", entries: [] }} distanceUnit="mi" />);
    expect(screen.getByRole("link", { name: /Get the Saker app/i })).toHaveAttribute("href", "/get-app");
  });
});
