import { beforeEach, describe, expect, it, vi } from "vitest";

const supabase = vi.hoisted(() => ({
  auth: { getUser: vi.fn() },
  rpc: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn(async () => supabase) }));

import { resolveShareToken } from "@/lib/share/resolve-token";

function rpcResult(result: { data: unknown; error: unknown }) {
  supabase.rpc.mockReturnValue({ maybeSingle: vi.fn(async () => result) });
}

describe("resolveShareToken", () => {
  beforeEach(() => {
    supabase.auth.getUser.mockReset();
    supabase.rpc.mockReset();
  });

  it("asks a signed-out visitor to sign in without calling the resolver", async () => {
    supabase.auth.getUser.mockResolvedValue({ data: { user: null }, error: null });
    expect((await resolveShareToken("token")).tokenStatus).toBe("signin_required");
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("treats an anonymous session as signed out", async () => {
    supabase.auth.getUser.mockResolvedValue({ data: { user: { id: "a", is_anonymous: true } }, error: null });
    expect((await resolveShareToken("token")).tokenStatus).toBe("signin_required");
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("maps the resolver's authentication error to sign-in instead of throwing", async () => {
    supabase.auth.getUser.mockResolvedValue({ data: { user: { id: "u" } }, error: null });
    rpcResult({ data: null, error: { code: "42501", message: "authentication required" } });
    expect((await resolveShareToken("token")).tokenStatus).toBe("signin_required");
  });

  it("returns the resolved event for a signed-in athlete", async () => {
    supabase.auth.getUser.mockResolvedValue({ data: { user: { id: "u" } }, error: null });
    rpcResult({ data: { token_status: "active", event_name: "River 10K" }, error: null });
    const resolved = await resolveShareToken("token");
    expect(supabase.rpc).toHaveBeenCalledWith("resolve_event_share_token", { p_token: "token" });
    expect(resolved).toMatchObject({ tokenStatus: "active", eventName: "River 10K" });
  });
});
