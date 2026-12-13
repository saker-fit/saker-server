import { beforeEach, describe, expect, it, vi } from "vitest";
const rpc = vi.hoisted(() => vi.fn());
const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  mfa: { getAuthenticatorAssuranceLevel: vi.fn() },
}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({ rpc, auth }) }));
import { ADMIN_MFA_MAX_AGE_SECONDS, getAdminAccess, isAdmin, secondFactorAgeSeconds } from "@/lib/auth/isAdmin";
const nowSeconds = () => Math.floor(Date.now() / 1000);
const freshTotp = () => [{ method: "password", timestamp: nowSeconds() - 60 }, { method: "totp", timestamp: nowSeconds() - 30 }];
const session = { access_token: "header.payload.signature", user: { id: "owner-a" } };
describe("live admin session fence", () => {
  beforeEach(() => {
    rpc.mockReset();
    auth.getSession.mockReset().mockResolvedValue({ data: { session }, error: null });
    auth.mfa.getAuthenticatorAssuranceLevel.mockReset().mockResolvedValue({ data: { currentLevel: "aal2", nextLevel: "aal2", currentAuthenticationMethods: freshTotp() }, error: null });
  });
  it("denies a revoked/deleting owner before a definer role read or privileged action", async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    expect(await isAdmin("owner-a")).toBe(false);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("saker_account_access_allowed");
  });
  it("fails closed when the live session service is unavailable", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "503", message: "private fixture" } });
    await expect(isAdmin("owner-a")).rejects.toThrow("Account access could not be verified");
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("requires strict true for both live access and current administrator status", async () => {
    rpc.mockResolvedValueOnce({ data: true, error: null }).mockResolvedValueOnce({ data: "false", error: null });
    expect(await isAdmin("owner-a")).toBe(false);
    expect(rpc).toHaveBeenLastCalledWith("is_admin", { uid: "owner-a" });
    rpc.mockResolvedValueOnce({ data: true, error: null }).mockResolvedValueOnce({ data: true, error: null });
    expect(await isAdmin("owner-a")).toBe(true);
  });
  it("requires a second factor (aal2), verified against the session's own access token", async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: "aal1", nextLevel: "aal2" }, error: null });
    expect(await getAdminAccess("owner-a")).toBe("needs_mfa");
    expect(await isAdmin("owner-a")).toBe(false);
    expect(auth.mfa.getAuthenticatorAssuranceLevel).toHaveBeenCalledWith(session.access_token);
  });
  it("fails closed when the assurance level cannot be verified", async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: null, error: { status: 503 } });
    await expect(isAdmin("owner-a")).rejects.toThrow("Two-step verification could not be checked");
  });
  it("denies a session that belongs to someone else", async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    auth.getSession.mockResolvedValue({ data: { session: { ...session, user: { id: "owner-b" } } }, error: null });
    expect(await getAdminAccess("owner-a")).toBe("denied");
  });
  it("sends an aal2 admin back to the second factor once the code is older than 12 hours", async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    const stale = [{ method: "totp", timestamp: nowSeconds() - ADMIN_MFA_MAX_AGE_SECONDS - 5 }];
    auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: "aal2", nextLevel: "aal2", currentAuthenticationMethods: stale }, error: null });
    expect(await getAdminAccess("owner-a")).toBe("needs_mfa");
    auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: "aal2", nextLevel: "aal2", currentAuthenticationMethods: ["password", "totp"] }, error: null });
    expect(await getAdminAccess("owner-a")).toBe("needs_mfa");
    auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: "aal2", nextLevel: "aal2", currentAuthenticationMethods: freshTotp() }, error: null });
    expect(await getAdminAccess("owner-a")).toBe("admin");
  });
  it("reads only second-factor methods, and never trusts a future timestamp", () => {
    expect(secondFactorAgeSeconds([{ method: "password", timestamp: 1000 }], 2000)).toBeNull();
    expect(secondFactorAgeSeconds([{ method: "totp", timestamp: 1000 }, { method: "totp", timestamp: 1500 }], 2000)).toBe(500);
    expect(secondFactorAgeSeconds([{ method: "totp", timestamp: 5000 }], 2000)).toBeNull();
    expect(secondFactorAgeSeconds(null)).toBeNull();
  });
});
