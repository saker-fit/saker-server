import { beforeEach, describe, expect, it, vi } from "vitest";

const { verifyOtp, updateUser } = vi.hoisted(() => ({ verifyOtp: vi.fn(), updateUser: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-vercel-forwarded-for": "203.0.113.7" }),
}));
// Keeps no session, so the code alone sets no cookies.
vi.mock("@/lib/supabase/stateless", () => ({
  createSupabaseStatelessClient: () => ({ auth: { verifyOtp, updateUser } }),
}));
vi.mock("@/lib/connect-ai/self-revoke", () => ({ revokeMyAiConnections: vi.fn() }));
const rate = vi.hoisted(() => ({ refuse: null as string | null, subjects: [] as string[] }));
vi.mock("@/lib/security/rate-limit", () => ({
  checkRateLimit: async (rule: { name: string }, subject: string) => {
    rate.subjects.push(`${rule.name}:${subject}`);
    return { allowed: rate.refuse !== rule.name, retryAfterSeconds: 0 };
  },
}));

import { verifyRecoveryCodeAction } from "@/app/auth/reset-password/actions";
import { RecoveryCodeMessages } from "@/lib/auth/auth-messages";

describe("verifyRecoveryCodeAction", () => {
  beforeEach(() => {
    verifyOtp.mockReset();
    updateUser.mockReset();
    rate.refuse = null;
    rate.subjects = [];
  });

  it("redeems a recovery code for the typed address and hands the session to the page", async () => {
    const user = { id: "owner-a", email_confirmed_at: "2026-01-01T00:00:00Z", last_sign_in_at: "2026-06-01T12:00:00Z" };
    const tokens = { access_token: "a", refresh_token: "r" };
    verifyOtp.mockResolvedValue({ data: { session: { ...tokens, user } }, error: null });
    await expect(verifyRecoveryCodeAction(" User@Saker.fit ", "123 456")).resolves.toEqual({ ok: true, owner: "owner-a", tokens });
    // A confirmed account keeps its password until the new one is saved.
    expect(updateUser).not.toHaveBeenCalled();

    user.email_confirmed_at = user.last_sign_in_at;
    await verifyRecoveryCodeAction("user@saker.fit", "123456");
    expect(updateUser.mock.calls[0][0].password).toMatch(/^aA1![0-9a-f]{48}$/);
    expect(verifyOtp).toHaveBeenCalledWith({ email: "user@saker.fit", token: "123456", type: "recovery" });
  });

  it("rejects malformed input before calling Auth", async () => {
    await expect(verifyRecoveryCodeAction("not-an-email", "123456")).resolves.toEqual({ ok: false, message: RecoveryCodeMessages.badEmail });
    await expect(verifyRecoveryCodeAction("user@saker.fit", "12ab56")).resolves.toEqual({ ok: false, message: RecoveryCodeMessages.wrongCode });
    await expect(verifyRecoveryCodeAction("user@saker.fit", 123456)).resolves.toEqual({ ok: false, message: RecoveryCodeMessages.wrongCode });
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("limits guesses per address and source, and per address overall", async () => {
    rate.refuse = "recovery-code-verify-source";
    await expect(verifyRecoveryCodeAction("user@saker.fit", "123456")).resolves.toEqual({ ok: false, message: RecoveryCodeMessages.tooManyAttempts });
    rate.refuse = "recovery-code-verify-address";
    await expect(verifyRecoveryCodeAction("user@saker.fit", "123456")).resolves.toEqual({ ok: false, message: RecoveryCodeMessages.tooManyAttempts });
    expect(verifyOtp).not.toHaveBeenCalled();
    expect(rate.subjects.some((subject) => subject.startsWith("recovery-code-verify-source:user@saker.fit|"))).toBe(true);
  });

  it("shows fixed copy for a wrong or expired code, never the provider text", async () => {
    verifyOtp.mockResolvedValue({ data: { session: null }, error: { code: "otp_expired", message: "Token has expired or is invalid" } });
    await expect(verifyRecoveryCodeAction("user@saker.fit", "123456")).resolves.toEqual({ ok: false, message: RecoveryCodeMessages.wrongCode });
    verifyOtp.mockRejectedValue(new Error("network"));
    await expect(verifyRecoveryCodeAction("user@saker.fit", "123456")).resolves.toEqual({ ok: false, message: RecoveryCodeMessages.failed });
  });
});
