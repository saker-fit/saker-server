import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const redirectMock = vi.fn();
const getSessionUserMock = vi.fn();

vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "app.saker.fit" }) }));

vi.mock("next/navigation", () => ({
  redirect: redirectMock,
}));

vi.mock("next/link", () => ({
  default: ({ href, children, className }: any) =>
    React.createElement("a", { href, className }, children),
}));

vi.mock("@/lib/auth/session", () => ({
  getSessionUser: getSessionUserMock,
}));

vi.mock("@/app/ops/_components/form-state", () => ({
  default: ({ idleLabel, className }: { idleLabel: string; className?: string }) =>
    React.createElement("button", { type: "submit", className }, idleLabel),
}));

describe("login page", () => {
  beforeEach(() => {
    redirectMock.mockReset();
    getSessionUserMock.mockReset();
    getSessionUserMock.mockResolvedValue(null);
  });

  it("renders a visible forgot password link to the existing reset-password flow", async () => {
    const { default: LoginPage } = await import("@/app/login/page");

    render(
      await LoginPage({
        searchParams: Promise.resolve({}),
      }),
    );

    const link = screen.getByRole("link", { name: "Forgot password?" });
    expect(link).toBeInTheDocument();
    expect(link).toHaveAttribute("href", "/auth/reset-password?mode=request");
  });

  it("shows only fixed copy for known error codes and ignores free text", async () => {
    const { default: LoginPage } = await import("@/app/login/page");
    const { unmount } = render(
      await LoginPage({ searchParams: Promise.resolve({ error: "Your account is locked. Call 555-0100", message: "Visit evil.example" }) }),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(/locked|evil/)).not.toBeInTheDocument();
    unmount();
    render(await LoginPage({ searchParams: Promise.resolve({ error: "incorrect_credentials" }) }));
    expect(screen.getByRole("alert")).toHaveTextContent("Incorrect email or password.");
  });

  it("uses neutral login copy", async () => {
    const { default: LoginPage } = await import("@/app/login/page");

    render(
      await LoginPage({
        searchParams: Promise.resolve({}),
      }),
    );

    expect(screen.getByText("Account login")).toBeInTheDocument();
    expect(screen.queryByText("Admin login")).not.toBeInTheDocument();
  });

  it("links to create-account mode while preserving next", async () => {
    const { default: LoginPage } = await import("@/app/login/page");

    render(
      await LoginPage({
        searchParams: Promise.resolve({ next: "/calendar?view=week" }),
      }),
    );

    expect(screen.getByRole("link", { name: "Create account" })).toHaveAttribute(
      "href",
      "/login?next=%2Fcalendar%3Fview%3Dweek&mode=create",
    );
  });

  it("renders create-account mode with a sign-in fallback", async () => {
    const { default: LoginPage } = await import("@/app/login/page");

    render(
      await LoginPage({
        searchParams: Promise.resolve({ mode: "create", next: "/activities" }),
      }),
    );

    expect(screen.getByText("Account setup")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /create your saker account/i })).toBeInTheDocument();
    // As in the app: email and password only; name and username come in onboarding.
    expect(screen.queryByLabelText("Username")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Display name")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toBeRequired();
    expect(screen.getByRole("button", { name: "Create account" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/login?next=%2Factivities",
    );
  });

  it("shows the app's 13+ and Terms line on create-account, with links", async () => {
    const { default: LoginPage } = await import("@/app/login/page");
    render(await LoginPage({ searchParams: Promise.resolve({ mode: "create" }) }));
    const line = screen.getByText(/By creating an account you confirm you're 13 or older and agree to the/);
    expect(line).toHaveTextContent(
      "By creating an account you confirm you're 13 or older and agree to the Terms of Service and Privacy Policy.",
    );
    expect(screen.getByRole("link", { name: "Terms of Service" })).toHaveAttribute("href", "/terms-of-service");
    expect(screen.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute("href", "/privacy-policy");
  });

  it("shows the live password checklist only when creating an account", async () => {
    const { default: LoginPage } = await import("@/app/login/page");
    const view = render(await LoginPage({ searchParams: Promise.resolve({ mode: "create" }) }));
    const list = screen.getByRole("list", { name: "Password requirements" });
    expect(list.querySelectorAll('[data-met="true"]')).toHaveLength(0);
    const password = view.container.querySelector('input[name="password"]')!;
    fireEvent.change(password, { target: { value: "Abcdefgh1" } });
    expect(screen.getByText("At least 10 characters").closest("li")).toHaveAttribute("data-met", "false");
    expect(screen.getByText("An upper-case letter").closest("li")).toHaveAttribute("data-met", "true");
    expect(screen.getByText("A lower-case letter").closest("li")).toHaveAttribute("data-met", "true");
    expect(screen.getByText("A number").closest("li")).toHaveAttribute("data-met", "true");
    view.unmount();
    render(await LoginPage({ searchParams: Promise.resolve({}) }));
    expect(screen.queryByRole("list", { name: "Password requirements" })).not.toBeInTheDocument();
  });

  it("keeps the email after a refused sign-in, and only then", async () => {
    const { default: LoginPage } = await import("@/app/login/page");
    const open = async (params: Record<string, string>) => render(await LoginPage({ searchParams: Promise.resolve(params) }));
    let view = await open({});
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "athlete@saker.fit" } });
    view.unmount();
    view = await open({ error: "incorrect_credentials" });
    expect(screen.getByLabelText("Email")).toHaveValue("athlete@saker.fit");
    expect(view.container.querySelector('input[name="password"]')).toHaveValue("");
    view.unmount();
    await open({});
    expect(screen.getByLabelText("Email")).toHaveValue("");
  });

  it("validates the email inline after the field is left", async () => {
    const { default: LoginPage } = await import("@/app/login/page");
    render(await LoginPage({ searchParams: Promise.resolve({ mode: "create" }) }));
    const email = screen.getByLabelText("Email");
    fireEvent.change(email, { target: { value: "athlete@" } });
    expect(screen.queryByText("Enter a valid email address")).not.toBeInTheDocument();
    fireEvent.blur(email);
    expect(screen.getByText("Enter a valid email address")).toBeInTheDocument();
    fireEvent.change(email, { target: { value: "athlete@saker.fit" } });
    expect(screen.queryByText("Enter a valid email address")).not.toBeInTheDocument();
  });

  it("offers Sign in and Reset password when the email already has an account", async () => {
    const { default: LoginPage } = await import("@/app/login/page");
    render(
      await LoginPage({
        searchParams: Promise.resolve({ mode: "create", existing: "1", next: "/oauth/consent?request=r1" }),
      }),
    );
    expect(screen.getByText("This email already has an account.")).toBeInTheDocument();
    const signInLinks = screen.getAllByRole("link", { name: "Sign in" });
    expect(signInLinks[0]).toHaveAttribute("href", "/login?next=%2Foauth%2Fconsent%3Frequest%3Dr1");
    expect(screen.getByRole("link", { name: "Reset password" })).toHaveAttribute(
      "href",
      "/auth/reset-password?mode=request",
    );
  });
});
