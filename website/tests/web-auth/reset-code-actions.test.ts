import { beforeEach, describe, expect, it, vi } from "vitest";

const { verifyOtp } = vi.hoisted(() => ({ verifyOtp: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-vercel-forwarded-for": "203.0.113.7" }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { verifyOtp } }),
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
    rate.refuse = null;
    rate.subjects = [];
  });

  it("redeems a recovery code for the typed address and returns the session owner", async () => {
    verifyOtp.mockResolvedValue({ data: { session: { user: { id: "owner-a" } } }, error: null });
    await expect(verifyRecoveryCodeAction(" User@Saker.fit ", "123 456")).resolves.toEqual({ ok: true, owner: "owner-a" });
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
