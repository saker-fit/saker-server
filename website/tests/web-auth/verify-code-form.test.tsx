import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { verifyAction, resendAction, forgetAction } = vi.hoisted(() => ({
  verifyAction: vi.fn(),
  resendAction: vi.fn(),
  forgetAction: vi.fn(),
}));

vi.mock("@/app/auth/verify-code/actions", () => ({
  verifySignupCode: verifyAction,
  resendSignupCode: resendAction,
  forgetPendingSignup: forgetAction,
}));

// Stand-in for Cloudflare Turnstile: posts its token like the real widget.
vi.mock("@/components/auth/TurnstileWidget", () => ({
  default: ({ onToken }: { onToken?: (token: string | null) => void }) => {
    const [token, setToken] = React.useState("");
    return (
      <>
        <input type="hidden" name="cf-turnstile-response" value={token} />
        <button
          type="button"
          onClick={() => {
            setToken("turnstile-token");
            onToken?.("turnstile-token");
          }}
        >
          Pass security check
        </button>
      </>
    );
  },
}));

import VerifyCodeForm from "@/app/auth/verify-code/form";
import { clearTypedPassword, holdTypedPassword, typedPasswordFor } from "@/lib/auth/typed-password";

const EMAIL = "new.athlete@example.invalid";
const PASSWORD = "TypedPass12";

describe("sign-up code form", () => {
  beforeEach(() => {
    holdTypedPassword(EMAIL, PASSWORD);
    verifyAction.mockReset().mockResolvedValue({ message: "" });
    resendAction.mockReset().mockImplementation(async (previous: { attempt: number }) => ({
      ok: true,
      message: "We sent a new code to new.athlete@example.invalid.",
      cooldown: 60,
      attempt: previous.attempt + 1,
    }));
  });
  afterEach(() => vi.useRealTimers());

  it("counts down the 60 s wait before Resend code is enabled", async () => {
    vi.useFakeTimers();
    render(<VerifyCodeForm email={EMAIL} next="/dashboard" initialCooldown={3} sendOnOpen={false} />);
    expect(screen.getByRole("button", { name: "Resend code in 3s" })).toBeDisabled();
    for (let second = 0; second < 3; second += 1) {
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
    }
    // Enabled only once the security check has produced a token.
    expect(screen.getByRole("button", { name: "Resend code" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Pass security check" }));
    expect(screen.getByRole("button", { name: "Resend code" })).toBeEnabled();
  });

  it("posts the Turnstile token with a resend and restarts the wait", async () => {
    render(<VerifyCodeForm email={EMAIL} next="/dashboard" initialCooldown={0} sendOnOpen={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Pass security check" }));
    fireEvent.click(screen.getByRole("button", { name: "Resend code" }));
    await waitFor(() => expect(resendAction).toHaveBeenCalledOnce());
    const posted = resendAction.mock.calls[0][1] as FormData;
    expect(posted.get("cf-turnstile-response")).toBe("turnstile-token");
    expect(await screen.findByRole("status")).toHaveTextContent("We sent a new code to new.athlete@example.invalid.");
    expect(screen.getByRole("button", { name: /Resend code in 60s/ })).toBeDisabled();
  });

  it("requests one fresh code as soon as the check passes after an unconfirmed sign-in", async () => {
    render(<VerifyCodeForm email={EMAIL} next="/dashboard" initialCooldown={0} sendOnOpen />);
    expect(resendAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Pass security check" }));
    await waitFor(() => expect(resendAction).toHaveBeenCalledOnce());
    expect((resendAction.mock.calls[0][1] as FormData).get("cf-turnstile-response")).toBe("turnstile-token");
    fireEvent.click(screen.getByRole("button", { name: "Pass security check" }));
    await screen.findByRole("status");
    expect(resendAction).toHaveBeenCalledOnce();
  });

  it("keeps digits only and submits the code with next when the sixth digit is typed", async () => {
    render(<VerifyCodeForm email={EMAIL} next="/oauth/consent?request=r1" initialCooldown={60} sendOnOpen={false} />);
    const input = screen.getByLabelText("6-digit code");
    expect(input).toHaveAttribute("autocomplete", "one-time-code");
    expect(input).toHaveAttribute("inputmode", "numeric");
    fireEvent.change(input, { target: { value: "12a3" } });
    expect(input).toHaveValue("123");
    expect(screen.getByRole("button", { name: "Verify" })).toBeDisabled();
    fireEvent.change(input, { target: { value: "123456" } });
    await waitFor(() => expect(verifyAction).toHaveBeenCalledOnce());
    const posted = verifyAction.mock.calls[0][1] as FormData;
    expect(posted.get("code")).toBe("123456");
    expect(posted.get("next")).toBe("/oauth/consent?request=r1");
  });

  it("sends the password typed on the previous page with the code, then keeps no other copy", async () => {
    render(<VerifyCodeForm email={EMAIL.toUpperCase()} next="/dashboard" initialCooldown={60} sendOnOpen={false} />);
    expect(screen.queryByLabelText(/^Password for your Saker account/)).not.toBeInTheDocument();
    expect(typedPasswordFor(EMAIL)).toBeNull();
    fireEvent.change(screen.getByLabelText("6-digit code"), { target: { value: "123456" } });
    await waitFor(() => expect(verifyAction).toHaveBeenCalledOnce());
    expect((verifyAction.mock.calls[0][1] as FormData).get("password")).toBe(PASSWORD);
    expect(JSON.stringify({ ...window.localStorage, ...window.sessionStorage }) + document.cookie).not.toContain(PASSWORD);
  });

  it.each(["a reload", "another address"])("asks for the password after %s", async (reason) => {
    clearTypedPassword();
    if (reason === "another address") holdTypedPassword("someone.else@example.invalid", PASSWORD);
    render(<VerifyCodeForm email={EMAIL} next="/dashboard" initialCooldown={60} sendOnOpen={false} />);
    fireEvent.change(screen.getByLabelText("6-digit code"), { target: { value: "123456" } });
    expect(screen.getByRole("button", { name: "Verify" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/^Password for your Saker account/), { target: { value: "OtherPass34" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    await waitFor(() => expect(verifyAction).toHaveBeenCalledOnce());
    expect((verifyAction.mock.calls[0][1] as FormData).get("password")).toBe("OtherPass34");
  });

  it("leads to a password reset when the email is confirmed but the password was not saved", async () => {
    verifyAction.mockResolvedValue({ message: "Your email is confirmed, but we couldn't save your password.", continueAt: "reset" });
    render(<VerifyCodeForm email={EMAIL} next="/dashboard" initialCooldown={60} sendOnOpen={false} />);
    fireEvent.change(screen.getByLabelText("6-digit code"), { target: { value: "123456" } });
    expect(await screen.findByRole("link", { name: "Choose a password" })).toHaveAttribute("href", "/auth/reset-password?mode=request");
    expect(screen.queryByLabelText("6-digit code")).not.toBeInTheDocument();
  });

  it("shows the fixed wrong-code copy and clears the field", async () => {
    verifyAction.mockResolvedValue({
      message: "That code didn't work. It may be mistyped or expired; check the email or send a new code.",
    });
    render(<VerifyCodeForm email={EMAIL} next="/dashboard" initialCooldown={60} sendOnOpen={false} />);
    fireEvent.change(screen.getByLabelText("6-digit code"), { target: { value: "000000" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("That code didn't work.");
    expect(screen.getByLabelText("6-digit code")).toHaveValue("");
  });
});
