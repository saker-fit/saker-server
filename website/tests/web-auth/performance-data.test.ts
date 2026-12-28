import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { loadPerformancePageData } from "@/lib/performance/performance-data";

/** Every table is empty except the profile. */
function clientWith(profile: Record<string, unknown> | null) {
  const query = (table: string) => {
    let single = false;
    const chain: any = new Proxy(() => undefined, {
      get(_, key) {
        if (key === "then") {
          const data = table === "user_profiles" ? (single ? profile : profile ? [profile] : []) : single ? null : [];
          return (resolve: (value: unknown) => unknown) => Promise.resolve(resolve({ data, error: null }));
        }
        if (key === "maybeSingle" || key === "single") single = true;
        return () => chain;
      },
    });
    return chain;
  };
  return { from: query, rpc: async () => ({ data: null, error: null }) } as any;
}

const user = { id: "user-1", email: "firstname.lastname@example.com", user_metadata: {} } as any;
const name = async (profile: Record<string, unknown> | null) =>
  (await loadPerformancePageData({ user, client: clientWith(profile) })).profile.displayName;

describe("Athlete Card name", () => {
  it("uses the profile's display name, then the username, never the email", async () => {
    expect(await name({ display_name: "Web QA", username: "webqa" })).toBe("Web QA");
    expect(await name({ display_name: " ", username: "webqa" })).toBe("webqa");
    expect(await name(null)).toBe("Saker athlete");
  });
});
