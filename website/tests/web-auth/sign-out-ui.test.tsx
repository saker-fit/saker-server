import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import SignOutButton from "@/components/auth/SignOutButton";
import SignedOutFlash from "@/components/auth/SignedOutFlash";

const pushMock = vi.fn();
const replaceMock = vi.fn();
let pathname = "/builder";
let searchParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: pushMock,
    replace: replaceMock,
  }),
  usePathname: () => pathname,
  useSearchParams: () => searchParams,
}));

describe("web sign-out UX", () => {
  beforeEach(() => {
    pushMock.mockReset();
    replaceMock.mockReset();
    pathname = "/builder";
    searchParams = new URLSearchParams();
  });

  it("builder sign-out button opens confirmation UI and cancel does not sign out", async () => {
    const signOutMock = vi.fn().mockResolvedValue({ error: null });

    render(
      <SignOutButton
        redirectPath="/builder"
        dialogTitle="Sign out of Saker Builder?"
        dialogDescription="Builder sign-out confirmation"
        onSignOut={signOutMock}
        className="test-button"
      >
        <span>builder@example.com</span>
      </SignOutButton>,
    );

    fireEvent.click(screen.getByRole("button", { name: /sign out/i }));

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("Sign out of Saker Builder?")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(signOutMock).not.toHaveBeenCalled();
  });

  it("confirming builder sign-out calls auth sign-out and redirects to the signed-out builder page", async () => {
    const signOutMock = vi.fn().mockResolvedValue({ error: null });

    render(
      <SignOutButton
        redirectPath="/builder"
        dialogTitle="Sign out of Saker Builder?"
        dialogDescription="Builder sign-out confirmation"
        onSignOut={signOutMock}
        className="test-button"
      >
        <span>builder@example.com</span>
      </SignOutButton>,
    );

    fireEvent.click(screen.getByRole("button", { name: /sign out/i }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: /^Sign out$/i }),
    );

    await waitFor(() => {
      expect(signOutMock).toHaveBeenCalledTimes(1);
      expect(pushMock).toHaveBeenCalledWith("/builder?signed_out=1");
    });
  });

  it("confirming migrate sign-out redirects to the signed-out migrate page", async () => {
    const signOutMock = vi.fn().mockResolvedValue({ error: null });

    render(
      <SignOutButton
        redirectPath="/migrate"
        dialogTitle="Sign out of Saker?"
        dialogDescription="Migrate sign-out confirmation"
        onSignOut={signOutMock}
        className="test-button"
      >
        <span>migrate@example.com</span>
      </SignOutButton>,
    );

    fireEvent.click(screen.getByRole("button", { name: /sign out/i }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: /^Sign out$/i }),
    );

    await waitFor(() => {
      expect(signOutMock).toHaveBeenCalledTimes(1);
      expect(pushMock).toHaveBeenCalledWith("/migrate?signed_out=1");
    });
  });

  it("signed-out destinations show success feedback when signed_out=1 is present", async () => {
    pathname = "/builder";
    searchParams = new URLSearchParams("signed_out=1");

    render(<SignedOutFlash message="You signed out of Saker Builder." />);

    expect(
      await screen.findByText("You signed out of Saker Builder."),
    ).toBeInTheDocument();
    expect(replaceMock).toHaveBeenCalledWith("/builder");
  });
});
