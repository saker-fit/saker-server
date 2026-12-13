import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  admin: true,
  clientsCreated: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/admin", () => ({
  requireAdminAction: async () => {
    if (!state.admin) throw new Error("Forbidden");
    return { id: "admin-1" };
  },
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => {
    state.clientsCreated += 1;
    const rows = { data: [], error: null, count: 0 };
    const query: Record<string, unknown> = {};
    for (const method of ["select", "order", "range", "eq", "ilike", "in", "is", "limit"]) query[method] = () => query;
    query.then = (resolve: (value: typeof rows) => unknown) => resolve(rows);
    return { from: () => query, rpc: async () => ({ data: 0, error: null }) };
  },
}));

import { getAdminDashboardCounts } from "@/lib/admin/dashboard";
import { getOpenFlaggedFoodCount } from "@/lib/admin/food-flags";
import { getSportTypes } from "@/lib/admin/queries";
import { getOpenReportCount } from "@/lib/admin/reports";

describe("admin data helpers check the caller themselves", () => {
  beforeEach(() => {
    state.admin = true;
    state.clientsCreated = 0;
  });

  it("refuse a caller who is not an admin before any service-role client exists", async () => {
    state.admin = false;
    for (const read of [getSportTypes, getOpenReportCount, getOpenFlaggedFoodCount, getAdminDashboardCounts]) {
      await expect(read()).rejects.toThrow("Forbidden");
    }
    expect(state.clientsCreated).toBe(0);
  });

  it("serve an admin", async () => {
    await expect(getSportTypes()).resolves.toEqual([]);
    expect(state.clientsCreated).toBeGreaterThan(0);
  });
});
