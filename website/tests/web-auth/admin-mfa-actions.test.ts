import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  access: "needs_mfa" as "admin" | "needs_mfa" | "denied",
  password: "ok" as "ok" | "wrong" | "captcha" | "unavailable",
  factors: [] as Array<{ id: string; factor_type: string; status: string }>,
  recorded: [] as string[],
  recordOk: true,
  allowed: true,
  rules: [] as Array<{ name: string; failClosed?: boolean }>,
}));
const mfa = vi.hoisted(() => ({
  listFactors: vi.fn(),
  unenroll: vi.fn(),
  enroll: vi.fn(),
  challengeAndVerify: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error("REDIRECT:" + path); } }));
vi.mock("@/lib/auth/session", () => ({ getSessionUser: async () => ({ id: "admin-1", email: "admin@example.com" }) }));
vi.mock("@/lib/auth/isAdmin", () => ({ getAdminAccess: async () => state.access }));
vi.mock("@/lib/auth/password-check", () => ({ checkPasswordWithoutSession: async () => state.password }));
vi.mock("@/lib/security/rate-limit", () => ({
  checkRateLimit: async (rule: { name: string; failClosed?: boolean }) => {
    state.rules.push(rule);
    return { allowed: state.allowed, retryAfterSeconds: 0 };
  },
}));
vi.mock("@/lib/admin/client", () => ({
  recordAdminSecurityEvent: async (input: { action: string }) => {
    state.recorded.push(input.action);
    return state.recordOk;
  },
}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({ auth: { mfa } }) }));

import { startAdminTotpEnrollment, verifyAdminTotp } from "@/app/ops/mfa/actions";

const FACTOR = "11111111-2222-4333-8444-555555555555";
function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

describe("/ops/mfa enrolment", () => {
  beforeEach(() => {
    state.access = "needs_mfa";
    state.password = "ok";
    state.factors = [];
    state.recorded = [];
    state.recordOk = true;
    state.allowed = true;
    mfa.listFactors.mockReset().mockImplementation(async () => ({
      data: { all: state.factors, totp: state.factors.filter((factor) => factor.factor_type === "totp") },
      error: null,
    }));
    mfa.unenroll.mockReset().mockResolvedValue({ error: null });
    mfa.enroll.mockReset().mockResolvedValue({ data: { id: FACTOR, totp: { qr_code: "data:image/svg+xml;x", secret: "S" } }, error: null });
    mfa.challengeAndVerify.mockReset().mockResolvedValue({ error: null });
  });

  it("refuses to enrol without the current password", async () => {
    state.password = "wrong";
    const result = await startAdminTotpEnrollment({ status: "idle", message: "" }, form({ password: "nope" }));
    expect(result.status).toBe("idle");
    expect(result.message).toContain("Password confirmation failed");
    expect(mfa.enroll).not.toHaveBeenCalled();
  });

  it("enrols the first factor after a fresh password and journals it", async () => {
    const result = await startAdminTotpEnrollment({ status: "idle", message: "" }, form({ password: "right" }));
    expect(result.status).toBe("enrolling");
    expect(state.recorded).toEqual(["admin_mfa_enrollment_started"]);
  });

  it("hands out no secret when the journal cannot be written", async () => {
    state.recordOk = false;
    const result = await startAdminTotpEnrollment({ status: "idle", message: "" }, form({ password: "right" }));
    expect(result.status).toBe("idle");
    expect(mfa.unenroll).toHaveBeenCalledWith({ factorId: FACTOR });
  });

  it("needs a recent second factor to add another authenticator", async () => {
    state.factors = [{ id: "f-1", factor_type: "totp", status: "verified" }];
    const refused = await startAdminTotpEnrollment({ status: "idle", message: "" }, form({ password: "right" }));
    expect(refused.status).toBe("idle");
    expect(mfa.enroll).not.toHaveBeenCalled();
    state.access = "admin";
    const allowed = await startAdminTotpEnrollment({ status: "idle", message: "" }, form({ password: "right" }));
    expect(allowed.status).toBe("enrolling");
  });

  it("rate limits enrolment and verification", async () => {
    state.allowed = false;
    expect((await startAdminTotpEnrollment({ status: "idle", message: "" }, form({ password: "right" }))).message).toContain("Too many");
    expect((await verifyAdminTotp({ message: "" }, form({ factorId: FACTOR, code: "123456" }))).message).toContain("Too many");
    expect(mfa.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("refuses second-factor guesses when the shared rate-limit store is unavailable", async () => {
    state.rules = [];
    await verifyAdminTotp({ message: "" }, form({ factorId: FACTOR, code: "123456" }));
    const verifyRules = state.rules.filter((rule) => rule.name.startsWith("admin-mfa-verify"));
    expect(verifyRules.map((rule) => rule.name)).toEqual(["admin-mfa-verify", "admin-mfa-verify-hour"]);
    expect(verifyRules.every((rule) => rule.failClosed === true)).toBe(true);
  });

  it("journals a newly verified factor", async () => {
    state.factors = [{ id: FACTOR, factor_type: "totp", status: "unverified" }];
    await expect(verifyAdminTotp({ message: "" }, form({ factorId: FACTOR, code: "123456", next: "/ops" }))).rejects.toThrow("REDIRECT:/ops");
    expect(state.recorded).toEqual(["admin_mfa_factor_enrolled"]);
  });
});
