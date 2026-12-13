import { describe, expect, it } from "vitest";

import {
  medalLabelFor,
  medalThemeFor,
  medalTierFor,
  normalizePassportRow,
  personalBestFor,
  pinnedMedals,
} from "@/lib/passport/passport-data";

describe("Passport medal rules (mirroring the mobile app)", () => {
  it("picks the metal by distance and sport", () => {
    expect(medalTierFor(5000, "run_5k")).toBe("short");
    expect(medalTierFor(21097, "run_half")).toBe("half");
    expect(medalTierFor(42195)).toBe("marathon");
    expect(medalTierFor(50000)).toBe("ultra");
    expect(medalTierFor(160000, "cycle_century")).toBe("ride");
    expect(medalTierFor(null, "run_marathon")).toBe("marathon");
  });

  it("labels the medal face", () => {
    expect(medalLabelFor(5010)).toBe("5K");
    expect(medalLabelFor(21100)).toBe("13.1");
    expect(medalLabelFor(42195)).toBe("26.2");
    expect(medalLabelFor(null, "cycle_century")).toBe("100 MI");
    expect(medalLabelFor(16093)).toBe("10 MI");
  });

  it("themes seasonal events by name and date", () => {
    expect(medalThemeFor("Turkey Trot 5K", "2026-11-26")).toBe("thanksgiving");
    expect(medalThemeFor("Downtown 10K", "2026-11-26")).toBe("thanksgiving");
    expect(medalThemeFor("Jingle Bell Run", "2026-12-12")).toBe("holiday");
    expect(medalThemeFor("Canyon Trail Half", "2026-04-01")).toBe("trail");
    expect(medalThemeFor("City 10K", "2026-04-01")).toBeNull();
  });
});

describe("Passport entries", () => {
  const row = (id: string, overrides: Record<string, unknown> = {}) => ({
    id,
    sport_key: "run_5k",
    official_time_seconds: 1500,
    verification_status: "claimed",
    is_pinned_highlight: false,
    metadata_payload: { bib: "512" },
    metrics_payload: { distanceMeters: 5000, timeSeconds: 1500 },
    event_instance: {
      name: "Spring 5K",
      date: "2026-04-01",
      location_string: "Phoenix, AZ",
      official_event: { official_svg_url: "javascript:alert(1)" },
    },
    ...overrides,
  });

  it("normalizes the app's participation rows and never trusts non-https artwork", () => {
    const entry = normalizePassportRow(row("a"));
    expect(entry).toMatchObject({
      eventName: "Spring 5K",
      date: "2026-04-01",
      distanceMeters: 5000,
      finishSeconds: 1500,
      bib: "512",
      verification: "self_reported",
      officialSvgUrl: null,
      medal: { tier: "short", label: "5K" },
    });
    expect(normalizePassportRow(row("b", { linked_activity_id: 9 }))?.verification).toBe("activity_matched");
    expect(normalizePassportRow({})).toBeNull();
  });

  it("finds personal bests, changes vs the last race and up to three pinned medals", () => {
    const entries = [
      normalizePassportRow(row("old", { official_time_seconds: 1560, event_instance: { name: "Old 5K", date: "2026-01-01" } }))!,
      normalizePassportRow(row("new", { official_time_seconds: 1500 }))!,
    ];
    expect(personalBestFor(entries[1], entries)).toEqual({ isPersonalBest: true, previousDeltaSeconds: -60 });
    // Races without a known distance are not compared with each other.
    const unknown = [
      normalizePassportRow(row("mud", { sport_key: "obstacle", official_time_seconds: 3600, metrics_payload: {}, event_instance: { name: "Mud Run", date: "2026-02-01" } }))!,
      normalizePassportRow(row("fun", { sport_key: "obstacle", official_time_seconds: 1200, metrics_payload: {}, event_instance: { name: "Fun Run", date: "2026-03-01" } }))!,
    ];
    expect(unknown[1].medal.label).toBe("RACE");
    expect(personalBestFor(unknown[1], unknown)).toEqual({ isPersonalBest: false, previousDeltaSeconds: null });
    const pinned = [1, 2, 3, 4].map((order) =>
      normalizePassportRow(row("p" + order, { is_pinned_highlight: true, pin_order: 5 - order }))!,
    );
    expect(pinnedMedals(pinned).map((entry) => entry.id)).toEqual(["p4", "p3", "p2"]);
  });
});
