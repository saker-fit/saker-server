import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { challengeTitle, newChallenge } from "@/lib/admin/challenges-model";
import { formatUsd, itemsNeedingAttention, parseAdminOverview } from "@/lib/admin/overview-model";
import { normalizeOrigin, parseFederationServers } from "@/lib/admin/servers";
import { maskWord, normalizeBannedWord, normalizeClubTerm } from "@/lib/admin/word-filter-model";

const overview = {
  checked_at: "2026-12-21T16:00:00Z",
  people: { signed_in_7d: 3, active_7d: 3, active_30d: 4 },
  pro: { active: 2, by_store: { app_store: 1, manual: 1 }, self_hosted_customers: 0 },
  ai: { paused: false, today_cost_micro_usd: 0, today_requests: 0, month_cost_micro_usd: "30865", month_requests: 12 },
  push: { active_devices: 0 },
  uptime: [{ target: "Website (saker.fit)", is_up: true, since: "2026-12-11T19:31:47Z", last_checked_at: "2026-12-21T15:50:02Z", last_http_status: 200 }],
  federation: { enabled: true, clubs_enabled: true, remote_people: 0, following: 0, followers: 0, blocked_servers: 0 },
  medals: { queued: 0, failed: 0, stuck: 0, ready: 10 },
};

describe("admin overview parsing", () => {
  it("reads the agreed shape and turns micro-dollars into dollars", () => {
    const parsed = parseAdminOverview(overview);
    expect(parsed?.ai.monthCostUsd).toBeCloseTo(0.030865);
    expect(parsed?.pro.byStore).toEqual({ app_store: 1, manual: 1 });
    expect(parsed?.uptime[0]).toMatchObject({ target: "Website (saker.fit)", isUp: true, lastHttpStatus: 200 });
  });

  it("trusts nothing when any part is the wrong shape", () => {
    expect(parseAdminOverview({ ...overview, people: { ...overview.people, active_7d: -1 } })).toBeNull();
    expect(parseAdminOverview({ ...overview, ai: { ...overview.ai, paused: "no" } })).toBeNull();
    expect(parseAdminOverview({ ...overview, uptime: [{ target: "x", is_up: "yes" }] })).toBeNull();
    expect(parseAdminOverview(null)).toBeNull();
  });

  it("formats money for a glance", () => {
    expect(formatUsd(0.030865)).toBe("$0.03");
    expect(formatUsd(12.4)).toBe("$12.40");
    expect(formatUsd(1204.2)).toBe("$1,204");
  });

  it("keeps unknown counts in the to-do list: unknown is not all clear", () => {
    const base = { one: "x", many: "xs", href: "/ops", action: "" };
    const items = itemsNeedingAttention([
      { ...base, key: "a", count: 0 },
      { ...base, key: "b", count: 2 },
      { ...base, key: "c", count: null },
    ]);
    expect(items.map((item) => item.key)).toEqual(["b", "c"]);
  });
});

describe("word lists", () => {
  it("accepts plain words and refuses anything that would act as a pattern", () => {
    expect(normalizeBannedWord("  Some   Word ")).toBe("some word");
    expect(normalizeBannedWord("don't")).toBe("don't");
    for (const bad of ["a", "(.*)", "word|other", "back\\slash", "x".repeat(41), "dot.word"]) expect(normalizeBannedWord(bad)).toBeNull();
  });

  it("keeps club terms to letters, digits and spaces", () => {
    expect(normalizeClubTerm("Official ")).toBe("official");
    expect(normalizeClubTerm("100%")).toBeNull();
    expect(normalizeClubTerm("a_b")).toBeNull();
  });

  it("masks a word so the list is not printed across the page", () => {
    expect(maskWord("word")).toBe("w•••");
  });
});

describe("challenges", () => {
  it("builds the database row and the app's title from the form", () => {
    expect(newChallenge({ metric: "distance", sport: "run", target: "100" })).toEqual({ id: "monthly_run_100km", metric: "distance", sport: "run", target: 100000 });
    expect(newChallenge({ metric: "distance", sport: "swim", target: "2.5" })?.id).toBe("monthly_swim_2_5km");
    expect(newChallenge({ metric: "lifting_sessions", sport: "run", target: "16" })).toEqual({ id: "monthly_lifting_16", metric: "lifting_sessions", sport: null, target: 16 });
    expect(newChallenge({ metric: "food_log_days", sport: "", target: "25" })?.id).toBe("monthly_food_25days");
    expect(challengeTitle({ metric: "distance", sport: "ride", target: 200000 })).toBe("Ride 200 km");
  });

  it("refuses targets the database or a month cannot hold", () => {
    expect(newChallenge({ metric: "food_log_days", sport: "", target: "32" })).toBeNull();
    expect(newChallenge({ metric: "lifting_sessions", sport: "", target: "2.5" })).toBeNull();
    expect(newChallenge({ metric: "distance", sport: "fly", target: "10" })).toBeNull();
    expect(newChallenge({ metric: "steps", sport: "", target: "10" })).toBeNull();
    expect(newChallenge({ metric: "distance", sport: "run", target: "-5" })).toBeNull();
  });
});

describe("other servers", () => {
  it("turns what an admin types into the origin the database blocks", () => {
    expect(normalizeOrigin("Fit.Example.com")).toBe("https://fit.example.com");
    expect(normalizeOrigin("https://fit.example.com/some/path")).toBe("https://fit.example.com");
    expect(normalizeOrigin("http://fit.example.com:8443")).toBe("http://fit.example.com:8443");
    expect(normalizeOrigin("not a server")).toBeNull();
    expect(normalizeOrigin("")).toBeNull();
  });

  it("parses the server list and refuses a malformed one", () => {
    expect(parseFederationServers({ enabled: true, clubs_enabled: false, blocked: [{ origin: "https://bad.example", created_at: "2026-12-21T00:00:00Z" }], servers: [{ origin: "https://ok.example", people: 2 }] })).toMatchObject({
      enabled: true,
      clubsEnabled: false,
      blocked: [{ origin: "https://bad.example" }],
      servers: [{ origin: "https://ok.example", following: null, people: 2 }],
    });
    expect(parseFederationServers({ enabled: true, clubs_enabled: true, blocked: [], servers: [{ origin: "https://out.example", following: 3, people: 0 }] })?.servers).toEqual([
      { origin: "https://out.example", following: 3, people: 0 },
    ]);
    expect(parseFederationServers({ enabled: true, clubs_enabled: true, blocked: [], servers: [{ origin: "https://out.example", following: -1, people: 0 }] })).toBeNull();
    expect(parseFederationServers({ enabled: true, clubs_enabled: true, blocked: [{ origin: "javascript:alert(1)" }], servers: [] })).toBeNull();
  });
});
