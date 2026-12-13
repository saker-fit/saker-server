import { describe, expect, it } from "vitest";

import {
  badgeNextTierProgress,
  cumulativeXpForLevel,
  describeBadgeProgress,
  formatBadgeMeasure,
  formatClock,
  groupBadgesByCategory,
  describeRules,
  describeXpEvent,
  formatSignedXp,
  levelForXp,
  levelProgressFromXp,
  normalizeBadges,
  normalizeProgressionSummary,
  normalizeRules,
  normalizeXpEvent,
  normalizeXpEventsPage,
  titleForLevel,
} from "@/lib/progression/model";
import { isProgressionMissingError, parseLedgerCursor } from "@/lib/progression/rpc";
import {
  activityEvent,
  badgeEvent,
  badgesPayload,
  badgesV3Payload,
  eventsPage,
  missingFunction,
  overlapEvent,
  readySummary,
  rulesPayload,
} from "./progression-fixtures";

describe("level curve (rule v1, display only)", () => {
  it("matches the published cumulative thresholds", () => {
    expect(cumulativeXpForLevel(1)).toBe(0);
    expect(cumulativeXpForLevel(2)).toBe(100);
    expect(cumulativeXpForLevel(5)).toBe(1000);
    expect(cumulativeXpForLevel(10)).toBe(4500);
    expect(cumulativeXpForLevel(20)).toBe(19000);
    expect(cumulativeXpForLevel(50)).toBe(122500);
    expect(cumulativeXpForLevel(100)).toBe(495000);
  });

  it("finds the level on and around each boundary", () => {
    expect(levelForXp(0)).toBe(1);
    expect(levelForXp(99)).toBe(1);
    expect(levelForXp(100)).toBe(2);
    expect(levelForXp(299)).toBe(2);
    expect(levelForXp(300)).toBe(3);
    expect(levelForXp(4499)).toBe(9);
    expect(levelForXp(4500)).toBe(10);
    expect(levelForXp(495000)).toBe(100);
    expect(levelForXp(-5)).toBe(1);
    expect(levelForXp(Number.NaN)).toBe(1);
  });

  it("derives a full level block", () => {
    expect(levelProgressFromXp(199)).toEqual({
      xp: 199,
      level: 2,
      levelStartXp: 100,
      nextLevelXp: 300,
      xpIntoLevel: 99,
      xpToNextLevel: 101,
      progress: 0.495,
    });
  });

  it("maps levels to rank titles", () => {
    expect(titleForLevel(1).title).toBe("Eyas");
    expect(titleForLevel(9).key).toBe("eyas");
    expect(titleForLevel(10).key).toBe("brancher");
    expect(titleForLevel(75).title).toBe("Saker");
    expect(titleForLevel(12, { titles: [{ min_level: 1, key: "a", title: "A" }, { min_level: 12, key: "b", title: "B" }] }).title).toBe("B");
  });
});

describe("normalising RPC payloads", () => {
  it("reads a ready summary and ignores unknown keys", () => {
    const summary = normalizeProgressionSummary(readySummary);
    expect(summary?.status).toBe("ready");
    if (summary?.status !== "ready") throw new Error("expected ready");
    expect(summary.overall.level).toBe(2);
    expect(summary.overall.xp).toBe(199);
    expect(summary.overall.progress).toBe(0.495);
    expect(summary.title).toBe("Eyas");
    expect(summary.tracks.run.level).toBe(2);
    expect(summary.tracks.move.xp).toBe(10);
    expect(summary.thisWeek.byTrack.general).toBe(50);
    expect(summary.thisWeek.bySource.weekly_consistency).toBe(50);
    expect(summary.nextBadges[0]?.title).toBe("10K Finisher");
    expect(summary).not.toHaveProperty("some_future_key");
  });

  it("fills missing tracks and level fields from the curve", () => {
    const summary = normalizeProgressionSummary({ schema_version: 1, status: "ready", total_xp: 350 });
    if (summary?.status !== "ready") throw new Error("expected ready");
    expect(summary.overall.level).toBe(3);
    expect(summary.title).toBe("Eyas");
    expect(summary.tracks.ride).toMatchObject({ xp: 0, level: 1, nextLevelXp: 100 });
    expect(summary.thisWeek.xp).toBe(0);
  });

  it("treats pending as pending and other schema versions as unknown", () => {
    expect(normalizeProgressionSummary({ schema_version: 1, status: "pending", queued: true, rule_version: 1 })).toEqual({
      status: "pending",
      queued: true,
      ruleVersion: 1,
    });
    expect(normalizeProgressionSummary({ ...readySummary, schema_version: 2 })).toBeNull();
    expect(normalizeProgressionSummary(null)).toBeNull();
    expect(normalizeProgressionSummary("nope")).toBeNull();
  });

  it("reads events, cursor, badges and rules", () => {
    const page = normalizeXpEventsPage(eventsPage);
    expect(page?.events).toHaveLength(2);
    expect(page?.nextCursor).toEqual({ beforeOccurredAt: "2026-11-10T08:00:00+00:00", beforeId: 1200 });
    expect(normalizeXpEventsPage({ schema_version: 1, events: [], next_cursor: null })?.nextCursor).toBeNull();
    expect(normalizeXpEvent({ id: 1 })).toBeNull();

    const badges = normalizeBadges(badgesPayload);
    expect(badges?.badges.map((badge) => badge.key)).toEqual(["run_5k", "lift_total"]);
    expect(badges?.badges[0]?.tiers[0]?.earned).toBe(true);
    expect(badges?.badges[1]?.tierIndex).toBe(-1);
    // Older servers omit xp_pending_evidence: the XP reads as granted.
    expect(badges?.badges[0]?.tiers[0]?.xpPendingEvidence).toBe(false);
    const pending = normalizeBadges({
      ...badgesPayload,
      badges: [
        {
          ...badgesPayload.badges[0],
          tiers: [
            { ...badgesPayload.badges[0]!.tiers[0], xp_pending_evidence: true },
            // Not earned: never pending.
            { ...badgesPayload.badges[0]!.tiers[1], xp_pending_evidence: true },
          ],
        },
      ],
    });
    expect(pending?.badges[0]?.tiers.map((tier) => tier.xpPendingEvidence)).toEqual([true, false]);
    expect(pending?.badges[0]?.tiers[0]?.xp).toBe(25);

    expect(normalizeRules(rulesPayload)?.ruleVersion).toBe(1);
    expect(normalizeRules({ schema_version: 3 })).toBeNull();
  });
});

describe("badge collection (criteria version 3)", () => {
  it("defaults the version 3 fields for an older server", () => {
    const badge = normalizeBadges(badgesPayload)!.badges[0]!;
    expect(badge).toMatchObject({
      kind: "progressive",
      xpPolicy: "rarity",
      visibility: "public",
      lowerIsBetter: false,
      hidden: false,
      value: null,
    });
    expect(badgeNextTierProgress(badge, "km")).toBeNull();
  });

  it("reads policies, values and hidden masking", () => {
    const badges = normalizeBadges(badgesV3Payload)!.badges;
    const speed = badges.find((badge) => badge.key === "run_speed_5k")!;
    expect(speed).toMatchObject({ lowerIsBetter: true, evidencePolicy: "device_only", xpPolicy: "half", value: 1490 });
    const next = badgeNextTierProgress(speed, "mi")!;
    expect(next.caption).toBe("Best 24:50 · goal under 21:00");
    expect(next.progress).toBeCloseTo(1260 / 1490);

    const journal = badges.find((badge) => badge.key === "nut_journal_streak")!;
    expect(journal.visibility).toBe("private");
    expect(badgeNextTierProgress(journal, "km")).toEqual({ progress: 9 / 30, caption: "9 days of 30 days" });

    const hidden = badges.find((badge) => badge.key === "hid_leap_day")!;
    expect(hidden).toMatchObject({ hidden: true, name: "Hidden badge", hint: "Once every four years." });
    expect(badgeNextTierProgress(hidden, "km")).toBeNull();
  });

  it("groups badges by category in the app's order", () => {
    const groups = groupBadgesByCategory(normalizeBadges(badgesV3Payload)!.badges);
    expect(groups.map((group) => group.label)).toEqual(["Running", "Strength", "Nutrition", "Fun"]);
    expect(groups[0]!.badges.map((badge) => badge.key)).toEqual(["run_5k", "run_speed_5k"]);
  });

  it("formats the new units", () => {
    expect(formatClock(1490)).toBe("24:50");
    expect(formatClock(12599)).toBe("3:29:59");
    expect(formatBadgeMeasure(1, "weeks", "km")).toBe("1 week");
    expect(formatBadgeMeasure(3, "times", "km")).toBe("×3");
  });
});

describe("display formatting", () => {
  it("itemises an activity like the contract example", () => {
    const event = normalizeXpEvent(activityEvent)!;
    expect(describeXpEvent(event, "km")).toBe("8.4 km run · +20% heart-rate bonus · Device");
    expect(describeXpEvent(event, "mi")).toBe("5.2 mi run · +20% heart-rate bonus · Device");
    expect(formatSignedXp(event.xp)).toBe("+101 XP");
  });

  it("explains 0 XP rows and badge rows", () => {
    expect(describeXpEvent(normalizeXpEvent(overlapEvent)!)).toBe("30 min walk · Manual · Overlaps another activity");
    expect(describeXpEvent(normalizeXpEvent(badgeEvent)!)).toBe("5K badge · Common");
    expect(formatSignedXp(0)).toBe("0 XP");
  });

  it("never prints internal ids", () => {
    const text = describeXpEvent(normalizeXpEvent(activityEvent)!);
    expect(text).not.toContain("4711");
    expect(text).not.toContain("health_activity");
  });

  it("describes badge progress, including resting heart rate days", () => {
    const summary = normalizeProgressionSummary(readySummary);
    if (summary?.status !== "ready") throw new Error("expected ready");
    expect(describeBadgeProgress(summary.nextBadges[0]!, "km")).toBe("8.4 km of 10 km");
    expect(
      describeBadgeProgress(
        { badgeKey: "rhr", badgeName: "Resting", tierIndex: 0, title: "Calm", rarity: "rare", threshold: 55, unit: "bpm", value: 2, progress: 0.66, xp: 100 },
        "km",
      ),
    ).toBe("2 of 3 days under 55 bpm");
  });

  it("builds How XP works from the rule config", () => {
    const sections = describeRules(rulesPayload.config, "km");
    expect(sections.map((section) => section.key)).toEqual(["effort", "evidence", "milestones", "levels"]);
    const effort = sections[0]!.items;
    expect(effort.find((item) => item.label === "Run")?.value).toBe("10 XP per km");
    expect(effort.find((item) => item.label === "Strength")?.value).toBe("5 XP per working set");
    expect(effort.find((item) => item.label === "Heart-rate bonus")?.value).toBe("Up to +30%");
    const evidence = sections[1]!.items;
    expect(evidence[0]).toEqual({ label: "Official, Device, Recorded in Saker", value: "×1" });
    expect(evidence.find((item) => item.label === "Manual entries")?.value).toBe("Up to 50 XP per day");
    const milestones = sections[2]!.items;
    expect(milestones.find((item) => item.label === "Event Passport, activity-matched")?.note).toBe(
      "Up to 8 per month · catalog events only; an event you created counts as self-claimed",
    );
    const levels = sections[3]!.items;
    expect(levels.find((item) => item.label === "Brancher")?.value).toBe("Levels 10–19");
    expect(levels.find((item) => item.label === "Saker")?.value).toBe("Level 75+");
    expect(describeRules(rulesPayload.config, "mi")[0]!.items[0]!.value).toBe("16.1 XP per mi");
  });

  it("skips keys a later rule version does not have", () => {
    const sections = describeRules({ effort: { run_xp_per_km: 12 } });
    expect(sections.map((section) => section.key)).toEqual(["effort", "levels"]);
    expect(describeRules(null)).toEqual([]);
  });
});

describe("missing-function detection and cursor parsing", () => {
  it("recognises PostgREST and Postgres missing-function errors", () => {
    expect(isProgressionMissingError(missingFunction)).toBe(true);
    expect(isProgressionMissingError({ code: "42883", message: "function public.get_my_badges() does not exist" })).toBe(true);
    expect(isProgressionMissingError({ status: 404, message: "Not Found" })).toBe(true);
    expect(isProgressionMissingError({ code: "42501", message: "permission denied" })).toBe(false);
    expect(isProgressionMissingError({ code: "28000", message: "account fence" })).toBe(false);
    expect(isProgressionMissingError(null)).toBe(false);
  });

  it("accepts only a complete, well-formed cursor", () => {
    expect(parseLedgerCursor({ before: "2026-11-10T08:00:00+00:00", beforeId: "1200" })).toEqual({
      beforeOccurredAt: "2026-11-10T08:00:00+00:00",
      beforeId: 1200,
    });
    expect(parseLedgerCursor({ before: "2026-11-10T08:00:00.123456Z", beforeId: ["7"] })?.beforeId).toBe(7);
    expect(parseLedgerCursor({ before: "2026-11-10T08:00:00+00:00" })).toBeNull();
    expect(parseLedgerCursor({ beforeId: "1200" })).toBeNull();
    expect(parseLedgerCursor({ before: "yesterday", beforeId: "1" })).toBeNull();
    expect(parseLedgerCursor({ before: "2026-11-10T08:00:00Z", beforeId: "-1" })).toBeNull();
    expect(parseLedgerCursor({ before: "2026-11-10T08:00:00Z", beforeId: "0" })).toBeNull();
    expect(parseLedgerCursor({ before: "2026-11-10T08:00:00Z", beforeId: "1e3" })).toBeNull();
  });
});
