import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ResetPasswordView from "@/app/auth/reset-password/reset-password-view";

const replaceMock = vi.fn();
let searchParams = new URLSearchParams();

const mockSupabaseAuth = {
  resetPasswordForEmail: vi.fn(),
  exchangeCodeForSession: vi.fn(),
  verifyOtp: vi.fn(),
  setSession: vi.fn(),
  getUser: vi.fn(),
  getSession: vi.fn(),
  updateUser: vi.fn(),
  signOut: vi.fn(),
  mfa: { listFactors: vi.fn(), challengeAndVerify: vi.fn() },
};

function renderResetView() {
  const view = render(<ResetPasswordView />);
  const button = screen.queryByRole("button", { name: "Verify reset link" });
  if (button) fireEvent.click(button);
  return view;
}

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: replaceMock,
  }),
  useSearchParams: () => searchParams,
}));

/** The website's own session, in the cookies. */
const siteAuth = vi.hoisted(() => ({ getSession: vi.fn(), setSession: vi.fn(), forgetRecovery: vi.fn() }));
const revokeAi = vi.hoisted(() => vi.fn());
const verifyCode = vi.hoisted(() => vi.fn());
vi.mock("@/app/auth/reset-password/actions", () => ({
  revokeAiConnectionsBeforeSignOutAction: revokeAi,
  verifyRecoveryCodeAction: verifyCode,
}));

vi.mock("@/lib/supabase/browser", () => ({
  createSupabaseBrowserClient: () => ({
    auth: { ...mockSupabaseAuth, getSession: siteAuth.getSession, setSession: siteAuth.setSession },
  }),
  createSupabaseRecoveryClient: () => ({ auth: mockSupabaseAuth }),
  forgetRecoverySession: siteAuth.forgetRecovery,
  createSupabaseThrowawayClient: () => ({ auth: { verifyOtp: mockSupabaseAuth.verifyOtp, getUser: mockSupabaseAuth.getUser, updateUser: mockSupabaseAuth.updateUser } }),
}));
vi.mock("@/components/auth/SignOutForm", () => ({ default: ({ children }: { children: React.ReactNode }) => <form>{children}</form> }));

const tokens = { access_token: "a", refresh_token: "r" };

describe("reset-password view", () => {
  it("keeps one-use recovery credentials unspent until the owner verifies the link", async () => {
    window.history.replaceState({}, "", "https://saker.fit/auth/reset-password?token_hash=scanner-fixture&type=recovery");
    render(<ResetPasswordView />);
    expect(await screen.findByRole("button", { name: "Verify reset link" })).toBeVisible();
    expect(mockSupabaseAuth.verifyOtp).not.toHaveBeenCalled();
    expect(mockSupabaseAuth.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(window.location.search).not.toContain("token_hash");
  });
  beforeEach(() => {
    replaceMock.mockReset();
    searchParams = new URLSearchParams();
    window.sessionStorage.clear();
    window.history.replaceState({}, "", "https://saker.fit/auth/reset-password");

    Object.values(mockSupabaseAuth).forEach((fn) => { if (typeof fn === "function") fn.mockReset(); });
    mockSupabaseAuth.mfa.listFactors.mockReset();
    mockSupabaseAuth.mfa.challengeAndVerify.mockReset();
    verifyCode.mockReset();
    mockSupabaseAuth.getSession.mockResolvedValue({
      data: { session: null },
      error: null,
    });
    siteAuth.forgetRecovery.mockReset();
    siteAuth.getSession.mockReset();
    siteAuth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    siteAuth.setSession.mockReset();
    siteAuth.setSession.mockImplementation(async (session) => {
      siteAuth.getSession.mockResolvedValue({ data: { session }, error: null });
      return { data: { session }, error: null };
    });
    // The session just looked at is the one adopted.
    mockSupabaseAuth.setSession.mockImplementation(async () => mockSupabaseAuth.verifyOtp.mock.results.at(-1)?.value);
    mockSupabaseAuth.signOut.mockResolvedValue({ error: null });
    revokeAi.mockReset();
    revokeAi.mockResolvedValue({ ok: true });
  });

  async function resetPassword() {
    window.history.replaceState({}, "", "https://saker.fit/auth/reset-password?token_hash=test-token&type=recovery");
    const session = { user: { id: "owner-a" } };
    mockSupabaseAuth.verifyOtp.mockResolvedValue({ data: { session }, error: null });
    mockSupabaseAuth.getSession.mockResolvedValue({ data: { session }, error: null });
    mockSupabaseAuth.updateUser.mockResolvedValue({ data: { user: session.user }, error: null });
    renderResetView();
    await screen.findByText("Set a new password");
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "NewPassword123!" } });
    fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: "NewPassword123!" } });
    fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
  }

  it.each(["#access_token=theirs&refresh_token=theirs&type=recovery", "?token_hash=theirs&type=recovery"])(
    "never replaces the signed-in account with the one a link is for (%s)",
    async (link) => {
      window.history.replaceState({}, "", `https://saker.fit/auth/reset-password${link}`);
      const other = { id: "owner-b", email: "sender@example.invalid" };
      mockSupabaseAuth.verifyOtp.mockResolvedValue({ data: { session: { access_token: "a", refresh_token: "r", user: other } }, error: null });
      mockSupabaseAuth.getUser.mockResolvedValue({ data: { user: other }, error: null });
      siteAuth.getSession.mockResolvedValue({ data: { session: { user: { id: "owner-a", email: "me@example.invalid" } } }, error: null });
      renderResetView();
      expect(await screen.findByText("This link is for a different account")).toBeInTheDocument();
      expect(screen.getByText("me@example.invalid")).toBeInTheDocument();
      expect(mockSupabaseAuth.setSession).not.toHaveBeenCalled();
      expect(screen.queryByLabelText("New password")).not.toBeInTheDocument();
    },
  );

  it("names the account whose password is being set", async () => {
    window.history.replaceState({}, "", "https://saker.fit/auth/reset-password?token_hash=mine&type=recovery");
    mockSupabaseAuth.verifyOtp.mockResolvedValue({
      data: { session: { access_token: "a", refresh_token: "r", user: { id: "owner-a", email: "me@example.invalid" } } },
      error: null,
    });
    renderResetView();
    await screen.findByText("Set a new password");
    expect(screen.getByText("me@example.invalid")).toBeInTheDocument();
  });

  it("ends connected AI assistants before signing out everywhere (OPC-01)", async () => {
    const order: string[] = [];
    revokeAi.mockImplementation(async () => { order.push("revoke-ai"); return { ok: true }; });
    mockSupabaseAuth.signOut.mockImplementation(async () => { order.push("sign-out"); return { error: null }; });
    await resetPassword();
    await waitFor(() => expect(mockSupabaseAuth.signOut).toHaveBeenCalledWith({ scope: "global" }));
    expect(order).toEqual(["revoke-ai", "sign-out"]);
  });

  it("still signs out everywhere when the AI revocation fails", async () => {
    revokeAi.mockRejectedValue(new Error("offline"));
    await resetPassword();
    await waitFor(() => expect(mockSupabaseAuth.signOut).toHaveBeenCalledWith({ scope: "global" }));
  });

  it("request mode sends reset email through the existing reset-password route and shows success feedback", async () => {
    searchParams = new URLSearchParams("mode=request");
    mockSupabaseAuth.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });

    renderResetView();

    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: "user@saker.fit" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send reset code" }));

    await waitFor(() => {
      expect(mockSupabaseAuth.resetPasswordForEmail).toHaveBeenCalledWith("user@saker.fit", {
        redirectTo: "https://saker.fit/auth/reset-password",
      });
    });

    expect(
      await screen.findByText(
        "If an account exists for that email, we sent a reset code. Enter it below.",
      ),
    ).toBeInTheDocument();
  });

  it("existing recovery mode still verifies recovery params on the same route", async () => {
    window.history.replaceState(
      {},
      "",
      "https://saker.fit/auth/reset-password?token_hash=test-token&type=recovery",
    );
    mockSupabaseAuth.verifyOtp.mockResolvedValue({
      data: { session: { user: { id: "user-1" } } },
      error: null,
    });

    renderResetView();

    await waitFor(() => {
      expect(mockSupabaseAuth.verifyOtp).toHaveBeenCalledWith({
        token_hash: "test-token",
        type: "recovery",
      });
    });

    expect(await screen.findByText("Set a new password")).toBeInTheDocument();
    expect(mockSupabaseAuth.resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("returned rate-limit errors never claim delivery and let the owner retry", async () => {
    searchParams = new URLSearchParams("mode=request");
    mockSupabaseAuth.resetPasswordForEmail.mockResolvedValue({ data: {}, error: { status: 429 } });
    renderResetView();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "user@saker.fit" } });
    fireEvent.click(screen.getByRole("button", { name: "Send reset code" }));
    expect(await screen.findByText(/Too many requests/)).toBeInTheDocument();
    expect(screen.queryByText(/we sent a reset code/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Reset code")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send reset code" })).toBeEnabled();
  });

  it("applies the app's new-password rule before calling Auth and shows only fixed copy", async () => {
    window.history.replaceState({}, "", "https://saker.fit/auth/reset-password?token_hash=test-token&type=recovery");
    const session = { user: { id: "owner-a" } };
    mockSupabaseAuth.verifyOtp.mockResolvedValue({ data: { session }, error: null });
    mockSupabaseAuth.getSession.mockResolvedValue({ data: { session }, error: null });
    mockSupabaseAuth.updateUser.mockResolvedValue({
      data: { user: null },
      error: { code: "weak_password", status: 422, message: "private provider text" },
    });
    renderResetView();
    await screen.findByText("Set a new password");
    expect(screen.getByRole("list", { name: "Password requirements" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "lowercase12345" } });
    fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: "lowercase12345" } });
    fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
    expect(
      await screen.findByText("Use at least 10 characters, with upper and lower case letters and a number"),
    ).toBeInTheDocument();
    expect(mockSupabaseAuth.updateUser).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "NewPassword123" } });
    fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: "NewPassword123" } });
    fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
    expect(await screen.findByText("Choose a stronger password.")).toBeInTheDocument();
    expect(screen.queryByText(/private provider text/)).not.toBeInTheDocument();
  });

  it("refuses to change another account after the verified recovery owner switches", async () => {
    window.history.replaceState({}, "", "https://saker.fit/auth/reset-password?token_hash=test-token&type=recovery");
    mockSupabaseAuth.verifyOtp.mockResolvedValue({ data: { session: { user: { id: "owner-a" } } }, error: null });
    mockSupabaseAuth.getSession.mockResolvedValue({ data: { session: { user: { id: "owner-b" } } }, error: null });
    renderResetView();
    await screen.findByText("Set a new password");
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "NewPassword123!" } });
    fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: "NewPassword123!" } });
    fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
    await screen.findByText("Reset link unavailable");
    expect(mockSupabaseAuth.updateUser).not.toHaveBeenCalled();
    expect(mockSupabaseAuth.signOut).not.toHaveBeenCalled();
  });

  it("keeps global sign-out failure visible and retries without changing the password again", async () => {
    window.history.replaceState({}, "", "https://saker.fit/auth/reset-password?token_hash=test-token&type=recovery");
    const session = { user: { id: "owner-a" } };
    mockSupabaseAuth.verifyOtp.mockResolvedValue({ data: { session }, error: null });
    mockSupabaseAuth.getSession.mockResolvedValue({ data: { session }, error: null });
    mockSupabaseAuth.updateUser.mockResolvedValue({ data: { user: session.user }, error: null });
    mockSupabaseAuth.signOut.mockResolvedValueOnce({ error: { status: 503 } }).mockResolvedValueOnce({ error: null });
    renderResetView();
    await screen.findByText("Set a new password");
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "NewPassword123!" } });
    fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: "NewPassword123!" } });
    fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
    await screen.findByText("Finish securing your account");
    expect(replaceMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "End all sessions" }));
    await waitFor(() => expect(mockSupabaseAuth.signOut).toHaveBeenCalledTimes(2));
    expect(mockSupabaseAuth.updateUser).toHaveBeenCalledTimes(1);
    expect(mockSupabaseAuth.signOut.mock.calls.every(([args]) => args.scope === "global")).toBe(true);
  });

  it("successful password reset ends every session", async () => {
    window.history.replaceState(
      {},
      "",
      "https://saker.fit/auth/reset-password?token_hash=test-token&type=recovery",
    );
    mockSupabaseAuth.verifyOtp.mockResolvedValue({
      data: { session: { user: { id: "user-1" } } },
      error: null,
    });
    mockSupabaseAuth.getSession.mockResolvedValue({
      data: { session: { user: { id: "user-1" } } },
      error: null,
    });
    mockSupabaseAuth.updateUser.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });

    renderResetView();

    await screen.findByText("Set a new password");

    fireEvent.change(screen.getByLabelText("New password"), {
      target: { value: "NewPassword123!" },
    });
    fireEvent.change(screen.getByLabelText("Confirm new password"), {
      target: { value: "NewPassword123!" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Reset password" }));

    await waitFor(() => {
      expect(mockSupabaseAuth.signOut).toHaveBeenCalledWith({ scope: "global" });
    });
  });

  async function setNewPassword() {
    await screen.findByText("Set a new password");
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "NewPassword123!" } });
    fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: "NewPassword123!" } });
    fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
  }

  it("after sending the email, asks for the emailed code and then the new password", async () => {
    searchParams = new URLSearchParams("mode=request");
    const session = { user: { id: "owner-a" } };
    mockSupabaseAuth.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
    verifyCode.mockResolvedValue({ ok: true, owner: "owner-a", tokens });
    mockSupabaseAuth.setSession.mockResolvedValue({ data: { session }, error: null });
    mockSupabaseAuth.getSession.mockResolvedValue({ data: { session }, error: null });
    mockSupabaseAuth.updateUser.mockResolvedValue({ data: { user: session.user }, error: null });
    render(<ResetPasswordView />);

    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "user@saker.fit" } });
    fireEvent.click(screen.getByRole("button", { name: "Send reset code" }));
    fireEvent.change(await screen.findByLabelText("Reset code"), { target: { value: "123 456" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    await waitFor(() => expect(verifyCode).toHaveBeenCalledWith("user@saker.fit", "123 456"));
    await setNewPassword();
    expect(replaceMock).toHaveBeenCalledWith("/auth/reset-password");
    expect(mockSupabaseAuth.setSession).toHaveBeenCalledWith(tokens);
    expect(JSON.parse(window.sessionStorage.getItem("saker-password-recovery-active")!).owner).toBe("owner-a");
    await waitFor(() => expect(mockSupabaseAuth.updateUser).toHaveBeenCalledWith({ password: "NewPassword123!" }));
    await waitFor(() => expect(mockSupabaseAuth.signOut).toHaveBeenCalledWith({ scope: "global" }));
    expect(revokeAi).toHaveBeenCalled();
  });

  it("code mode takes the address left by settings and shows fixed copy for a wrong code", async () => {
    searchParams = new URLSearchParams("mode=code");
    window.sessionStorage.setItem("saker-password-reset-email", "athlete@saker.fit");
    verifyCode.mockResolvedValue({ ok: false, message: "That code didn't work." });
    render(<ResetPasswordView />);

    expect(await screen.findByDisplayValue("athlete@saker.fit")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Reset code"), { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(await screen.findByText("That code didn't work.")).toBeInTheDocument();
    expect(screen.queryByText("Set a new password")).not.toBeInTheDocument();
    expect(mockSupabaseAuth.updateUser).not.toHaveBeenCalled();
  });

  it("refuses to continue when the code's session cannot be used", async () => {
    searchParams = new URLSearchParams("mode=code");
    verifyCode.mockResolvedValue({ ok: true, owner: "owner-a", tokens });
    mockSupabaseAuth.setSession.mockResolvedValue({ data: { session: { user: { id: "someone-else" } } }, error: null });
    render(<ResetPasswordView />);

    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "user@saker.fit" } });
    fireEvent.change(screen.getByLabelText("Reset code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(await screen.findByText("Couldn't check that code right now. Please try again.")).toBeInTheDocument();
    expect(screen.queryByText("Set a new password")).not.toBeInTheDocument();
  });

  it.each(["a code", "?token_hash=mine&type=recovery", "#access_token=a&refresh_token=r&type=recovery", "?code=mine"])(
    "does not sign the website in before the new password is saved (%s)",
    async (way) => {
      const session = { ...tokens, user: { id: "owner-a" } };
      for (const redeem of [mockSupabaseAuth.setSession, mockSupabaseAuth.verifyOtp, mockSupabaseAuth.exchangeCodeForSession]) {
        redeem.mockResolvedValue({ data: { session }, error: null });
      }
      mockSupabaseAuth.getUser.mockResolvedValue({ data: { user: session.user }, error: null });
      mockSupabaseAuth.getSession.mockResolvedValue({ data: { session }, error: null });
      if (way === "a code") {
        searchParams = new URLSearchParams("mode=code");
        verifyCode.mockResolvedValue({ ok: true, owner: "owner-a", tokens });
        render(<ResetPasswordView />);
        fireEvent.change(screen.getByLabelText("Email"), { target: { value: "user@saker.fit" } });
        fireEvent.change(screen.getByLabelText("Reset code"), { target: { value: "123456" } });
        fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      } else {
        window.history.replaceState({}, "", `https://saker.fit/auth/reset-password${way}`);
        renderResetView();
      }
      mockSupabaseAuth.updateUser.mockResolvedValueOnce({ data: { user: null }, error: { code: "weak_password" } });
      await setNewPassword();
      await screen.findByText("Choose a stronger password.");
      expect(siteAuth.setSession).not.toHaveBeenCalled();

      mockSupabaseAuth.updateUser.mockResolvedValueOnce({ data: { user: session.user }, error: null });
      fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
      await waitFor(() => expect(mockSupabaseAuth.signOut).toHaveBeenCalledWith({ scope: "global" }));
      expect(siteAuth.setSession).toHaveBeenCalledTimes(1);
      expect(siteAuth.forgetRecovery).toHaveBeenCalled();
    },
  );

  it("replaces the first password at once when the link confirmed the address", async () => {
    window.history.replaceState({}, "", "https://saker.fit/auth/reset-password?token_hash=mine&type=recovery");
    const user = { id: "owner-a", email_confirmed_at: "2026-06-01T12:00:00.1Z", last_sign_in_at: "2026-06-01T12:00:00.2Z" };
    mockSupabaseAuth.verifyOtp.mockResolvedValue({ data: { session: { ...tokens, user } }, error: null });
    mockSupabaseAuth.updateUser.mockRejectedValue(new Error("offline"));
    renderResetView();
    await screen.findByText("Set a new password");
    expect(mockSupabaseAuth.updateUser).toHaveBeenCalledTimes(1);
    expect(mockSupabaseAuth.updateUser.mock.calls[0][0].password).toMatch(/^aA1![0-9a-f]{48}$/);
  });

  it("asks for the authenticator code when the account has MFA, then finishes the reset", async () => {
    searchParams = new URLSearchParams("mode=code");
    const session = { user: { id: "admin-a" } };
    verifyCode.mockResolvedValue({ ok: true, owner: "admin-a", tokens });
    mockSupabaseAuth.setSession.mockResolvedValue({ data: { session }, error: null });
    mockSupabaseAuth.getSession.mockResolvedValue({ data: { session }, error: null });
    mockSupabaseAuth.updateUser
      .mockResolvedValueOnce({ data: { user: null }, error: { code: "insufficient_aal", status: 401 } })
      .mockResolvedValueOnce({ data: { user: session.user }, error: null });
    mockSupabaseAuth.mfa.listFactors.mockResolvedValue({
      data: { totp: [{ id: "factor-1", status: "verified" }], all: [] },
      error: null,
    });
    mockSupabaseAuth.mfa.challengeAndVerify.mockResolvedValue({ data: {}, error: null });
    render(<ResetPasswordView />);

    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "admin@saker.fit" } });
    fireEvent.change(screen.getByLabelText("Reset code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await setNewPassword();

    fireEvent.change(await screen.findByLabelText("Authenticator code"), { target: { value: "654321" } });
    fireEvent.click(screen.getByRole("button", { name: "Finish reset" }));

    await waitFor(() =>
      expect(mockSupabaseAuth.mfa.challengeAndVerify).toHaveBeenCalledWith({ factorId: "factor-1", code: "654321" }),
    );
    await waitFor(() => expect(mockSupabaseAuth.updateUser).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mockSupabaseAuth.signOut).toHaveBeenCalledWith({ scope: "global" }));
  });
});
