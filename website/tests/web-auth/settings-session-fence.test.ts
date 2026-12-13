import { beforeEach, describe, expect, it, vi } from "vitest";
const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({ rpc }) }));
import { hasLiveAccountAccess } from "@/lib/auth/live-access";
describe("live settings authorization", () => {
  beforeEach(() => rpc.mockReset());
  it("permits only an explicit valid SID/account result", async () => {
    rpc.mockResolvedValueOnce({ data: false, error: null }).mockResolvedValueOnce({ data: "true", error: null })
      .mockResolvedValueOnce({ data: true, error: null });
    expect(await hasLiveAccountAccess()).toBe(false);
    expect(await hasLiveAccountAccess()).toBe(false);
    expect(await hasLiveAccountAccess()).toBe(true);
    expect(rpc).toHaveBeenCalledWith("saker_account_access_allowed");
  });
  it("denies returned and thrown dependency failures before sensitive work", async () => {
    rpc.mockResolvedValueOnce({ data: true, error: { code: "503" } }).mockRejectedValueOnce(new Error("unavailable"));
    expect(await hasLiveAccountAccess()).toBe(false);
    expect(await hasLiveAccountAccess()).toBe(false);
  });
});
