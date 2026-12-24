import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import BuilderHeader from "@/builder/BuilderHeader";
import { useBuilderStore } from "@/builder/store";

const authState = vi.hoisted(() => ({
  user: null as null | { id: string; email: string },
}));
const fetchMock = vi.hoisted(() => vi.fn());

vi.mock("@/builder/useAuth", () => ({
  useAuth: () => ({
    user: authState.user,
    loading: false,
    signOut: vi.fn(),
    authError: "",
    isConfigured: true,
    signInWithEmail: vi.fn(),
  }),
}));

vi.mock("@/builder/supabaseClient", () => ({
  supabase: {
    from: vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    })),
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: vi.fn(),
    refresh: vi.fn(),
    push: vi.fn(),
  }),
  usePathname: () => "/builder",
  useSearchParams: () => new URLSearchParams(),
}));

function createExportResponse(status = 200) {
  // A string body: Node 22's Response cannot read jsdom's Blob.
  return new Response("{}", {
    status,
    headers: {
      "Content-Disposition": 'attachment; filename="saker-athlete-profile-2026-04-25.json"',
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

describe("athlete profile export UI", () => {
  beforeEach(() => {
    authState.user = { id: "user-1", email: "user@example.com" };
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    useBuilderStore.getState().reset();
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:athlete-profile");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  });

  it("does not expose the athlete profile export action to signed-out users", () => {
    authState.user = null;

    render(<BuilderHeader />);

    expect(screen.queryByRole("button", { name: /export athlete profile/i })).not.toBeInTheDocument();
  });

  it("hides standalone account controls in the embedded app-shell toolbar", () => {
    render(<BuilderHeader showAuthAction={false} />);

    expect(screen.queryByText("user@example.com")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /sign in/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /sign out/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /import/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /ai generate/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^export$/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /export athlete profile/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /settings/i })).toBeInTheDocument();
  });

  it("keeps embedded toolbar modals accessible without standalone account controls", () => {
    render(<BuilderHeader showAuthAction={false} />);

    fireEvent.click(screen.getByRole("button", { name: /import/i }));
    expect(screen.getByRole("heading", { name: /import plan/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /close import plan/i }));

    fireEvent.click(screen.getByRole("button", { name: /settings/i }));
    expect(screen.getByRole("heading", { name: /builder settings/i })).toBeInTheDocument();
    expect(screen.queryByText("user@example.com")).not.toBeInTheDocument();
  });

  it("exposes a focus mode control through the Builder toolbar", () => {
    const onFocusModeChange = vi.fn();

    render(<BuilderHeader focusMode={false} onFocusModeChange={onFocusModeChange} />);

    fireEvent.click(screen.getByRole("button", { name: /focus mode/i }));

    expect(onFocusModeChange).toHaveBeenCalledWith(true);
    expect(screen.getByRole("group", { name: /settings/i })).toBeInTheDocument();
  });

  it("posts without subject identifiers, shows loading, and downloads with the server filename", async () => {
    let resolveFetch: (response: Response) => void = () => undefined;
    fetchMock.mockReturnValue(new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    }));
    const downloadedFilenames: string[] = [];
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function click(this: HTMLAnchorElement) {
      downloadedFilenames.push(this.download);
    });

    render(<BuilderHeader />);

    fireEvent.click(screen.getByRole("button", { name: /export athlete profile/i }));

    expect(screen.getByText("Exporting...")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/athlete-profile/export", {
      method: "POST",
      credentials: "include",
    });
    expect(fetchMock.mock.calls[0]?.[1]).not.toHaveProperty("body");

    resolveFetch(createExportResponse());

    await waitFor(() => {
      expect(downloadedFilenames).toEqual(["saker-athlete-profile-2026-04-25.json"]);
    });
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:athlete-profile");

    clickSpy.mockRestore();
  });

  it("shows a generic error when the export request fails", async () => {
    fetchMock.mockResolvedValue(createExportResponse(500));

    render(<BuilderHeader />);

    fireEvent.click(screen.getByRole("button", { name: /export athlete profile/i }));

    expect(await screen.findByText("Unable to export athlete profile right now.")).toBeInTheDocument();
  });
});
