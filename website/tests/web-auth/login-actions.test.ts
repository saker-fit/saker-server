import { beforeEach, describe, expect, it, vi } from "vitest";

const { createSupabaseServerClientMock, redirectMock, signUpMock, signInMock, writePendingMock } = vi.hoisted(() => ({
  createSupabaseServerClientMock: vi.fn(),
  redirectMock: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
  signUpMock: vi.fn(),
  signInMock: vi.fn(),
  writePendingMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({ redirect: redirectMock }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: createSupabaseServerClientMock,
}));
vi.mock("@/lib/auth/pending-signup", () => ({ writePendingSignup: writePendingMock }));

import { createAccountAction, loginAction } from "@/app/login/actions";
import { loginErrorMessage } from "@/lib/auth/login-errors";

function createSignupForm(overrides: Record<string, string | null> = {}) {
  const values: Record<string, string | null> = {
    email: "athlete@saker.fit",
    password: "Password12345",
    next: "/dashboard",
    ...overrides,
  };
  const formData = new FormData();
  for (const [key, value] of Object.entries(values)) {
    if (value != null) formData.set(key, value);
  }
  return formData;
}

function redirectedError() {
  const url = String(redirectMock.mock.calls.at(-1)?.[0] ?? "");
  return loginErrorMessage(new URL(url, "https://saker.fit").searchParams.get("error"));
}

describe("login actions", () => {
  beforeEach(() => {
    createSupabaseServerClientMock.mockReset();
    redirectMock.mockClear();
    signUpMock.mockReset();
    signInMock.mockReset();
    writePendingMock.mockReset().mockResolvedValue(undefined);
    signUpMock.mockResolvedValue({
      data: { session: null, user: { id: "new-user", identities: [{ id: "identity-1" }] } },
      error: null,
    });
    signInMock.mockResolvedValue({ data: { user: { id: "user-1" } }, error: null });
    createSupabaseServerClientMock.mockResolvedValue({
      auth: { signUp: signUpMock, signInWithPassword: signInMock },
    });
  });

  it("sends only the app's Terms metadata (no name or username), then opens the code page", async () => {
    const before = Date.now();
    await expect(createAccountAction(createSignupForm())).rejects.toThrow(
      "redirect:/auth/verify-code?next=%2Fdashboard",
    );
    expect(writePendingMock).toHaveBeenCalledOnce();
    const pending = writePendingMock.mock.calls[0][0];
    expect(pending.email).toBe("athlete@saker.fit");
    expect(pending.sentAt).toBeGreaterThanOrEqual(before);
    expect(signUpMock).toHaveBeenCalledWith({
      email: "athlete@saker.fit",
      password: "Password12345",
      options: {
        emailRedirectTo: "https://app.saker.fit/auth/confirm?next=%2Fdashboard",
        data: {
          terms_document: "terms_privacy_age13",
          terms_version: "tos-2026-03-11.pp-2026-11-06",
        },
      },
    });
  });

  it("forwards the posted Turnstile token with sign-up", async () => {
    const form = createSignupForm();
    form.set("cf-turnstile-response", "signup-token");
    await expect(createAccountAction(form)).rejects.toThrow("redirect:/auth/verify-code");
    expect(signUpMock.mock.calls[0][0].options.captchaToken).toBe("signup-token");
  });

  it("shows the existing-account choice when sign-up returns a user without identities", async () => {
    signUpMock.mockResolvedValue({ data: { session: null, user: { id: "obfuscated", identities: [] } }, error: null });
    await expect(createAccountAction(createSignupForm({ next: "/oauth/consent?request=abc" }))).rejects.toThrow(
      "redirect:/login?mode=create&next=%2Foauth%2Fconsent%3Frequest%3Dabc&existing=1",
    );
    expect(writePendingMock).not.toHaveBeenCalled();
  });

  it("treats an explicit already-registered error as the existing-account choice", async () => {
    signUpMock.mockResolvedValue({ data: { session: null, user: null }, error: { code: "user_already_exists", status: 422, message: "private" } });
    await expect(createAccountAction(createSignupForm())).rejects.toThrow("existing=1");
  });

  it("sends an unconfirmed sign-in to the code page, which requests one fresh code", async () => {
    signInMock.mockResolvedValue({ data: { user: null }, error: { code: "email_not_confirmed", status: 400, message: "Email not confirmed" } });
    await expect(loginAction(createSignupForm({ next: "/connect-ai" }))).rejects.toThrow(
      "redirect:/auth/verify-code?next=%2Fconnect-ai",
    );
    expect(writePendingMock).toHaveBeenCalledWith({ email: "athlete@saker.fit", sentAt: 0 });
  });

  it.each([
    ["short", "Use at least 10 characters"],
    ["password12345", "Use at least 10 characters"],
    ["PASSWORD12345", "Use at least 10 characters"],
    ["Passwordabcd", "Use at least 10 characters"],
    [" Password12345", "Remove spaces"],
  ])("applies the app's new-password rule to %s", async (password, expected) => {
    await expect(createAccountAction(createSignupForm({ password }))).rejects.toThrow("redirect:");
    expect(redirectedError()).toContain(expected);
    expect(createSupabaseServerClientMock).not.toHaveBeenCalled();
  });

  it.each([
    ["email", "x".repeat(255) + "@saker.fit", "Email is required"],
    ["email", "invalid", "Enter a valid email address"],
    ["password", "x".repeat(257), "too long"],
    ["password", "x".repeat(73), "too long"],
    ["password", "🔒".repeat(19), "too long"],
    ["password", "short", "at least 10"],
    ["authOrigin", "x".repeat(2049), "form"],
    ["next", "/" + "x".repeat(2048), "form"],
  ])("rejects invalid/oversized signup %s before SDK calls", async (field, value, expected) => {
    await expect(createAccountAction(createSignupForm({ [field]: value }))).rejects.toThrow(
      "redirect:",
    );
    expect(redirectedError()).toContain(expected);
    expect(createSupabaseServerClientMock).not.toHaveBeenCalled();
  });

  it("rejects file or duplicate signup fields before SDK calls", async () => {
    const fileForm = createSignupForm();
    fileForm.set("email", new Blob(["unexpected"]));
    await expect(createAccountAction(fileForm)).rejects.toThrow("redirect:");
    const duplicateForm = createSignupForm();
    duplicateForm.append("email", "other@saker.fit");
    await expect(createAccountAction(duplicateForm)).rejects.toThrow("redirect:");
    expect(createSupabaseServerClientMock).not.toHaveBeenCalled();
  });

  it("preserves legacy short-password login and redirects only after success", async () => {
    await expect(loginAction(createSignupForm({ password: "oldpass" }))).rejects.toThrow(
      "redirect:/dashboard",
    );
    expect(signInMock).toHaveBeenCalledWith({
      email: "athlete@saker.fit",
      password: "oldpass",
      options: { captchaToken: undefined },
    });
  });

  it("forwards the posted Turnstile token with sign-in", async () => {
    const form = createSignupForm({ password: "oldpass" });
    form.set("cf-turnstile-response", "turnstile-token");
    await expect(loginAction(form)).rejects.toThrow("redirect:/dashboard");
    expect(signInMock).toHaveBeenCalledWith({
      email: "athlete@saker.fit",
      password: "oldpass",
      options: { captchaToken: "turnstile-token" },
    });
  });

  it("does not apply the new 72-byte password ceiling to legacy login", async () => {
    await expect(loginAction(createSignupForm({ password: "x".repeat(80) }))).rejects.toThrow(
      "redirect:/dashboard",
    );
    expect(signInMock).toHaveBeenCalledOnce();
  });

  it.each([
    [{ code: "invalid_credentials", status: 400, message: "private" }, "Incorrect email or password."],
    [{ status: 429, message: "private" }, "Too many attempts. Wait a moment and try again."],
    [{ status: 503, message: "private" }, "Couldn't sign you in right now"],
    [
      { status: 400, code: "unknown_provider_error", message: "private" },
      "Couldn't sign you in right now",
    ],
    [{ name: "AuthRetryableFetchError", status: 0, message: "private" }, "Couldn't sign you in right now"],
    [{ code: "captcha_failed", status: 400, message: "private" }, "Complete the security check"],
  ])("classifies login errors without exposing provider details", async (error, expected) => {
    signInMock.mockResolvedValue({ data: { user: null }, error });
    await expect(loginAction(createSignupForm())).rejects.toThrow("redirect:");
    expect(redirectedError()).toContain(expected);
    expect(redirectedError()).not.toContain("private");
  });

  it("maps thrown Auth/client dependencies to a safe login retry", async () => {
    signInMock.mockRejectedValue(new Error("private credentials at provider"));
    await expect(loginAction(createSignupForm())).rejects.toThrow("redirect:");
    expect(redirectedError()).toContain("Couldn't sign you in right now");
    createSupabaseServerClientMock.mockRejectedValue(new Error("private env"));
    await expect(loginAction(createSignupForm())).rejects.toThrow("redirect:");
    expect(redirectedError()).not.toContain("private");
  });

  it("rejects oversized login inputs before calling Auth", async () => {
    await expect(loginAction(createSignupForm({ password: "x".repeat(257) }))).rejects.toThrow(
      "redirect:",
    );
    expect(createSupabaseServerClientMock).not.toHaveBeenCalled();
  });

  it.each([
    { error: { status: 503, message: "private database failure" } },
    { error: { status: 400, code: "unknown_provider_error", message: "private database failure" } },
  ])("never redirects raw signup provider messages", async ({ error }) => {
    signUpMock.mockResolvedValue({ data: { session: null }, error });
    await expect(createAccountAction(createSignupForm())).rejects.toThrow("redirect:");
    expect(redirectedError()).toContain("Couldn't create your account right now");
    expect(redirectedError()).not.toContain("private");
  });

  it("ignores display name or username posted by an old form", async () => {
    await expect(createAccountAction(createSignupForm({ displayName: "Old Form", username: "oldform" }))).rejects.toThrow(
      "redirect:/auth/verify-code",
    );
    expect(signUpMock.mock.calls[0][0].options.data).toEqual({
      terms_document: "terms_privacy_age13",
      terms_version: "tos-2026-03-11.pp-2026-11-06",
    });
  });

  it("handles rejected signup dependencies with a visible retry", async () => {
    signUpMock.mockRejectedValue(new Error("private database failure"));
    await expect(createAccountAction(createSignupForm())).rejects.toThrow("redirect:");
    expect(redirectedError()).toContain("Couldn't create your account right now");
  });
});
