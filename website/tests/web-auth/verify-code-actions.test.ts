import { beforeEach, describe, expect, it, vi } from "vitest";

const { cookieJar, verifyOtp, updateUser, verifierSignOut, setSession, resend, record, redirectMock } = vi.hoisted(() => ({
  updateUser: vi.fn(),
  verifierSignOut: vi.fn(),
  setSession: vi.fn(),
  cookieJar: new Map<string, string>(),
  verifyOtp: vi.fn(),
  resend: vi.fn(),
  record: vi.fn(),
  redirectMock: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: redirectMock }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-vercel-forwarded-for": "203.0.113.7" }),
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name)! } : undefined),
    set: (name: string, value: string) => void cookieJar.set(name, value),
    delete: (name: string) => void cookieJar.delete(name),
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { setSession, resend } }),
}));
vi.mock("@/lib/supabase/stateless", () => ({
  createSupabaseStatelessClient: () => ({ auth: { verifyOtp, updateUser, signOut: verifierSignOut } }),
}));
vi.mock("@/lib/auth/email-ownership", () => ({ recordVerifiedEmailOwnership: record }));
const rate = vi.hoisted(() => ({ allowed: true, subjects: [] as string[], refuse: null as string | null }));
vi.mock("@/lib/security/rate-limit", () => ({
  checkRateLimit: async (rule: { name: string }, subject: string) => {
    rate.subjects.push(subject);
    return { allowed: rate.allowed && rate.refuse !== rule.name, retryAfterSeconds: 0 };
  },
}));

import { forgetPendingSignup, resendSignupCode, verifySignupCode } from "@/app/auth/verify-code/actions";
import {
  PENDING_SIGNUP_COOKIE,
  decodePendingSignup,
  encodePendingSignup,
  readPendingSignup,
  resendCooldownSeconds,
  writePendingSignup,
} from "@/lib/auth/pending-signup";

const EMAIL = "new.athlete@example.invalid";

const PASSWORD = "Typed Pass 12";

function form(values: Record<string, string>) {
  const data = new FormData();
  data.set("password", PASSWORD);
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

const initialResend = { ok: false, message: "", cooldown: 0, attempt: 0 };

describe("sign-up code entry", () => {
  beforeEach(async () => {
    cookieJar.clear();
    redirectMock.mockClear();
    rate.allowed = true;
    rate.refuse = null;
    rate.subjects = [];
    verifyOtp.mockReset().mockResolvedValue({
      data: { session: { access_token: "session", refresh_token: "refresh" }, user: { id: "user-1", email: EMAIL } },
      error: null,
    });
    updateUser.mockReset().mockResolvedValue({ data: {}, error: null });
    verifierSignOut.mockReset().mockResolvedValue({ error: null });
    setSession.mockReset().mockResolvedValue({ data: {}, error: null });
    resend.mockReset().mockResolvedValue({ data: {}, error: null });
    record.mockReset().mockResolvedValue(true);
    await writePendingSignup({ email: EMAIL, sentAt: Date.now() - 120_000 });
  });

  it("verifies the 6-digit code as a signup OTP for the pending address and continues to next", async () => {
    await expect(verifySignupCode({ message: "" }, form({ code: "123456", next: "/oauth/consent?request=r1" }))).rejects.toThrow(
      "redirect:/oauth/consent?request=r1",
    );
    expect(verifyOtp).toHaveBeenCalledWith({ email: EMAIL, token: "123456", type: "signup" });
    expect(record).toHaveBeenCalledWith({ id: "user-1", email: EMAIL });
    expect(cookieJar.has(PENDING_SIGNUP_COOKIE)).toBe(false);
  });

  it("makes the typed password the account's password before the browser gets the session", async () => {
    const order: string[] = [];
    updateUser.mockImplementation(async (value: unknown) => { order.push("password"); expect(value).toEqual({ password: PASSWORD }); return { error: null }; });
    setSession.mockImplementation(async () => { order.push("session"); return { error: null }; });
    await expect(verifySignupCode({ message: "" }, form({ code: "123456" }))).rejects.toThrow("redirect:/dashboard");
    expect(order).toEqual(["password", "session"]);
    expect(setSession).toHaveBeenCalledWith({ access_token: "session", refresh_token: "refresh" });
    expect([...cookieJar.values()].join()).not.toContain(PASSWORD);
  });

  it("treats 'same password' as saved, also after a lost reply", async () => {
    updateUser
      .mockRejectedValueOnce(new Error("socket closed"))
      .mockResolvedValue({ error: { code: "same_password", status: 422 } });
    await expect(verifySignupCode({ message: "" }, form({ code: "123456" }))).rejects.toThrow("redirect:/dashboard");
    expect(updateUser).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a refusal", { code: "weak_password", status: 422 }, 1],
    ["an outage", { status: 503 }, 3],
  ])("never lets anyone in when the password was not saved: %s", async (_name, error, tries) => {
    updateUser.mockResolvedValue({ error });
    const result = await verifySignupCode({ message: "" }, form({ code: "123456" }));
    expect(result).toEqual({ message: expect.stringContaining("couldn't save your password"), continueAt: "reset" });
    expect(updateUser).toHaveBeenCalledTimes(tries);
    expect(setSession).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(verifierSignOut).toHaveBeenCalledWith({ scope: "local" });
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it("asks for a usable password before spending the code", async () => {
    for (const password of ["", "short1A", "alllowercase1"]) {
      const result = await verifySignupCode({ message: "" }, form({ code: "123456", password }));
      expect(result.message).toMatch(password ? /at least 10 characters/ : /password/);
    }
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("sends the person to sign in when only the session could not be handed over", async () => {
    setSession.mockResolvedValue({ error: { status: 500 } });
    expect(await verifySignupCode({ message: "" }, form({ code: "123456" }))).toMatchObject({ continueAt: "sign-in" });
  });

  it("never takes the address from the form", async () => {
    const posted = form({ code: "123456", next: "/dashboard", email: "attacker@example.invalid" });
    await expect(verifySignupCode({ message: "" }, posted)).rejects.toThrow("redirect:/dashboard");
    expect(verifyOtp.mock.calls[0][0].email).toBe(EMAIL);
  });

  it("refuses malformed codes and external next paths", async () => {
    expect(await verifySignupCode({ message: "" }, form({ code: "12345" }))).toEqual({
      message: "That code didn't work. It may be mistyped or expired; check the email or send a new code.",
    });
    expect(verifyOtp).not.toHaveBeenCalled();
    await expect(verifySignupCode({ message: "" }, form({ code: "123456", next: "//evil.example" }))).rejects.toThrow(
      "redirect:/dashboard",
    );
  });

  it.each([
    [{ code: "otp_expired", status: 403, message: "Token has expired or is invalid" }, "That code didn't work."],
    [{ status: 429, code: "over_request_rate_limit", message: "private" }, "Too many attempts. Wait a minute and try again."],
    [{ status: 500, message: "private provider failure" }, "Couldn't confirm your email right now. Please try again."],
  ])("shows fixed copy for a failed code check", async (error, expected) => {
    verifyOtp.mockResolvedValue({ data: { session: null, user: null }, error });
    const result = await verifySignupCode({ message: "" }, form({ code: "000000" }));
    expect(result.message).toContain(expected);
    expect(result.message).not.toContain("private");
    expect(cookieJar.has(PENDING_SIGNUP_COOKIE)).toBe(true);
    expect(record).not.toHaveBeenCalled();
  });

  it("still signs in when the ownership record is unavailable", async () => {
    record.mockResolvedValue(false);
    await expect(verifySignupCode({ message: "" }, form({ code: "123456" }))).rejects.toThrow("redirect:/dashboard");
  });

  it("asks to start again when no sign-up is pending", async () => {
    cookieJar.clear();
    expect((await verifySignupCode({ message: "" }, form({ code: "123456" }))).message).toMatch(/Start again/);
    expect((await resendSignupCode(initialResend, form({}))).message).toMatch(/Start again/);
    expect(verifyOtp).not.toHaveBeenCalled();
    expect(resend).not.toHaveBeenCalled();
  });

  it("resends a signup code with the posted Turnstile token and starts a 60 s wait", async () => {
    const result = await resendSignupCode(initialResend, form({ "cf-turnstile-response": "resend-token" }));
    expect(resend).toHaveBeenCalledWith({ type: "signup", email: EMAIL, options: { captchaToken: "resend-token" } });
    expect(result).toEqual({ ok: true, message: `We sent a new code to ${EMAIL}.`, cooldown: 60, attempt: 1 });
    const pending = await readPendingSignup();
    expect(resendCooldownSeconds(pending!)).toBe(60);
  });

  it("refuses a resend inside the 60 s wait without calling Auth", async () => {
    await writePendingSignup({ email: EMAIL, sentAt: Date.now() - 15_000 });
    const result = await resendSignupCode(initialResend, form({ "cf-turnstile-response": "t" }));
    expect(resend).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    expect(result.message).toBe("Wait a minute before asking for another code.");
    expect(result.cooldown).toBeGreaterThan(40);
    expect(result.cooldown).toBeLessThanOrEqual(45);
  });

  it("sends the first code at once for an unconfirmed sign-in (no code sent yet)", async () => {
    await writePendingSignup({ email: EMAIL, sentAt: 0 });
    const result = await resendSignupCode(initialResend, form({ "cf-turnstile-response": "t" }));
    expect(resend).toHaveBeenCalledOnce();
    expect(result.ok).toBe(true);
  });

  it.each([
    [{ status: 429, code: "over_email_send_rate_limit", message: "private" }, "Wait a minute before asking for another code.", 60],
    [{ status: 400, code: "captcha_failed", message: "captcha protection: request disallowed" }, "Complete the security check and try again.", 0],
    [{ status: 500, message: "private" }, "Couldn't send a new code. Please try again.", 0],
  ])("maps resend failures to fixed copy", async (error, message, cooldown) => {
    resend.mockResolvedValue({ data: {}, error });
    const result = await resendSignupCode(initialResend, form({ "cf-turnstile-response": "t" }));
    expect(result).toEqual({ ok: false, message, cooldown, attempt: 1 });
  });

  it("forgets the pending sign-up for 'Use a different email'", async () => {
    await expect(forgetPendingSignup(form({ next: "/connect-ai" }))).rejects.toThrow(
      "redirect:/login?next=%2Fconnect-ai&mode=create",
    );
    expect(cookieJar.has(PENDING_SIGNUP_COOKIE)).toBe(false);
  });

  it("ignores tampered pending-signup cookies", () => {
    expect(decodePendingSignup("not-base64-json")).toBeNull();
    expect(decodePendingSignup(Buffer.from(JSON.stringify({ e: "no-at-sign", s: 1 })).toString("base64url"))).toBeNull();
    expect(decodePendingSignup(Buffer.from(JSON.stringify({ e: EMAIL, s: "1" })).toString("base64url"))).toBeNull();
  });

  it("refuses an unsigned or re-signed cookie that swaps in another address", () => {
    const genuine = encodePendingSignup({ email: EMAIL, sentAt: 1 })!;
    expect(decodePendingSignup(genuine)).toEqual({ email: EMAIL, sentAt: 1 });
    const swapped = Buffer.from(JSON.stringify({ e: "victim@example.invalid", s: 1 })).toString("base64url");
    expect(decodePendingSignup(swapped)).toBeNull();
    expect(decodePendingSignup(swapped + "." + genuine.split(".")[1])).toBeNull();
    const env = { SUPABASE_SERVICE_ROLE_KEY: "server-secret", NODE_ENV: "production" };
    const signed = encodePendingSignup({ email: EMAIL, sentAt: 1 }, env)!;
    expect(decodePendingSignup(signed, env)).toEqual({ email: EMAIL, sentAt: 1 });
    expect(decodePendingSignup(signed, { ...env, SUPABASE_SERVICE_ROLE_KEY: "other" })).toBeNull();
    expect(encodePendingSignup({ email: EMAIL, sentAt: 1 }, { NODE_ENV: "production" })).toBeNull();
  });

  it("limits code guesses per pending address and network source, so a stranger cannot spend them", async () => {
    rate.refuse = "signup-code-verify-source";
    const result = await verifySignupCode({ message: "" }, form({ code: "123456" }));
    expect(result.message).toMatch(/Too many attempts/);
    expect(verifyOtp).not.toHaveBeenCalled();
    expect(rate.subjects).toHaveLength(1);
    expect(rate.subjects[0]).toMatch(new RegExp(`^${EMAIL.replace(/\./g, "\\.")}\\|source:`));
  });

  it("keeps a wider per-address ceiling across sources", async () => {
    rate.refuse = "signup-code-verify-address";
    const result = await verifySignupCode({ message: "" }, form({ code: "123456" }));
    expect(result.message).toMatch(/Too many attempts/);
    expect(verifyOtp).not.toHaveBeenCalled();
    expect(rate.subjects[1]).toBe(EMAIL);
  });
});
