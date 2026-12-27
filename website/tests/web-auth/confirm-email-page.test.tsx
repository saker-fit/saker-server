import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { resend, writePending, readPending, redirectMock } = vi.hoisted(() => ({
  readPending: vi.fn(async (): Promise<unknown> => null),
  resend: vi.fn(),
  writePending: vi.fn(),
  redirectMock: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "saker.fit" }) }));
vi.mock("next/navigation", () => ({ redirect: redirectMock }));
vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) =>
    React.createElement("a", { href, className }, children),
}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({ auth: { resend } }) }));
vi.mock("@/lib/auth/pending-signup", () => ({ writePendingSignup: writePending, readPendingSignup: readPending }));
vi.mock("@/components/auth/TurnstileWidget", () => ({ default: () => <div data-testid="turnstile" /> }));

import { resendConfirmation } from "@/app/auth/confirm-email/actions";
import ConfirmEmailPage from "@/app/auth/confirm-email/page";

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

describe("confirm-email page", () => {
  beforeEach(() => {
    resend.mockReset().mockResolvedValue({ data: {}, error: null });
    writePending.mockReset().mockResolvedValue(undefined);
    redirectMock.mockClear();
  });

  it("tells an app sign-up confirmed through the fallback link to return to the Saker app", async () => {
    render(await ConfirmEmailPage({ searchParams: Promise.resolve({ status: "confirmed" }) }));
    expect(screen.getByRole("heading", { name: "Your email is confirmed" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Go back to the Saker app and sign in with your email and password.",
    );
    expect(screen.getByRole("link", { name: "Continue on saker.fit" })).toHaveAttribute("href", "/dashboard");
    expect(screen.queryByTestId("turnstile")).not.toBeInTheDocument();
  });

  it("still asks before spending a link's one-use token (scanner-safe)", async () => {
    render(await ConfirmEmailPage({ searchParams: Promise.resolve({ token_hash: "opaque", type: "signup" }) }));
    expect(screen.getByRole("button", { name: "Confirm email" })).toBeInTheDocument();
  });

  it("asks for the password before a sign-up link can be confirmed", async () => {
    render(await ConfirmEmailPage({ searchParams: Promise.resolve({ token_hash: "opaque", type: "signup" }) }));
    const button = screen.getByRole("button", { name: "Confirm email" });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/^Password for your Saker account/), { target: { value: "TypedPass12" } });
    expect(button).toBeEnabled();
  });

  it("asks for it with a code link only while a sign-up waits in this browser", async () => {
    const page = () => ConfirmEmailPage({ searchParams: Promise.resolve({ code: "single-use" }) });
    const { unmount } = render(await page());
    expect(screen.queryByLabelText(/^Password for/)).not.toBeInTheDocument();
    unmount();
    readPending.mockResolvedValueOnce({ email: "a@b.co", sentAt: 1 });
    render(await page());
    expect(screen.getByLabelText(/^Password for/)).toBeInTheDocument();
  });

  it("sends the person to choose a password when it could not be saved", async () => {
    render(await ConfirmEmailPage({ searchParams: Promise.resolve({ status: "password_failed" }) }));
    expect(screen.getByRole("link", { name: "Choose a password" })).toHaveAttribute("href", "/auth/reset-password?mode=request");
  });

  it("puts a security check on the resend form", async () => {
    render(await ConfirmEmailPage({ searchParams: Promise.resolve({ status: "expired" }) }));
    expect(screen.getByTestId("turnstile")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send a new code" })).toBeInTheDocument();
  });

  it("resends with the Turnstile token, then opens the code page without revealing the account", async () => {
    await expect(
      resendConfirmation({ ok: false, message: "" }, form({ email: " someone@example.invalid ", "cf-turnstile-response": "tok" })),
    ).rejects.toThrow("redirect:/auth/verify-code?next=%2Fdashboard");
    expect(resend.mock.calls[0][0]).toMatchObject({
      type: "signup",
      email: "someone@example.invalid",
      options: { captchaToken: "tok" },
    });
    expect(writePending.mock.calls[0][0].email).toBe("someone@example.invalid");
    // A 4xx (for example an already confirmed address) moves on the same way.
    resend.mockResolvedValue({ data: {}, error: { status: 422, message: "private" } });
    await expect(resendConfirmation({ ok: false, message: "" }, form({ email: "someone@example.invalid" }))).rejects.toThrow(
      "redirect:/auth/verify-code",
    );
  });

  it("uses fixed copy for invalid email, CAPTCHA and rate-limit failures", async () => {
    expect(await resendConfirmation({ ok: false, message: "" }, form({ email: "nope" }))).toEqual({
      ok: false,
      message: "Enter a valid email address",
    });
    resend.mockResolvedValue({ data: {}, error: { code: "captcha_failed", status: 400, message: "private" } });
    expect((await resendConfirmation({ ok: false, message: "" }, form({ email: "a@b.co" }))).message).toBe(
      "Complete the security check and try again.",
    );
    resend.mockResolvedValue({ data: {}, error: { status: 429, message: "private" } });
    expect((await resendConfirmation({ ok: false, message: "" }, form({ email: "a@b.co" }))).message).toMatch(/Wait a minute/);
    expect(writePending).not.toHaveBeenCalled();
  });
});
