import { expect, it, vi } from "vitest";
const rpc = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/admin", () => ({ requireAdminAction: async () => ({ id: "admin-1" }) }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({ rpc }) }));
import { getFlaggedFoodsSummary, getOpenFlaggedFoodCount } from "@/lib/admin/food-flags";
it("uses the exact bounded aggregate contract and preserves complete database counts", async () => {
  rpc.mockResolvedValue({ data: [{ barcode: "test", food_name: null, food_brand: null, is_verified: false, flag_count: 1100, first_flagged_at: "2026-10-04T12:00:00Z", last_flagged_at: "2026-10-04T12:00:00Z", review_status: "open" }], error: null });
  expect((await getFlaggedFoodsSummary({ search: "test", status: "open", page: 2 }))[0].flag_count).toBe(1100);
  expect(rpc).toHaveBeenLastCalledWith("admin_flagged_foods_summary", { p_search: "test", p_status: "open", p_page: 2 });
});
it("does not replace RPC/database failure with a truncated or empty fallback", async () => {
  rpc.mockResolvedValue({ data: null, error: { message: "PRIVATE", details: "PRIVATE" } });
  await expect(getFlaggedFoodsSummary({})).rejects.toThrow("unavailable");
  await expect(getFlaggedFoodsSummary({})).rejects.not.toThrow("PRIVATE");
  expect(rpc.mock.calls.every(([name]) => name === "admin_flagged_foods_summary")).toBe(true);
});
it("gets the complete open count through the dedicated contract and rejects unavailable counts", async () => {
  rpc.mockResolvedValue({ data: 1200, error: null });
  expect(await getOpenFlaggedFoodCount()).toBe(1200);
  expect(rpc).toHaveBeenLastCalledWith("admin_open_flagged_food_count");
  rpc.mockResolvedValue({ data: null, error: { message: "PRIVATE" } });
  await expect(getOpenFlaggedFoodCount()).rejects.toThrow("unavailable");
});
