import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ addPhotos: vi.fn(), getUser: vi.fn() }));
vi.mock("@/lib/data-export/photos", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/data-export/photos")>()),
  addPhotos: mocks.addPhotos,
}));
vi.mock("@/lib/supabase/browser", () => ({ createSupabaseBrowserClient: () => ({ auth: { getUser: mocks.getUser } }) }));
vi.mock("@/components/auth/TurnstileWidget", () => ({ default: () => null }));

import DataExportButton from "@/app/(platform)/_components/DataExportButton";

const saved: string[] = [];

function respond(status: "complete" | "partial") {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      headers: new Headers({ "Content-Disposition": 'attachment; filename="saker-data-2026-12-22.json"', "X-Saker-Export-Status": status }),
      blob: async () => new Blob(["{}"]),
    })),
  );
}

function start({ photos = true } = {}) {
  render(<DataExportButton className="" />);
  fireEvent.click(screen.getByRole("button", { name: /download all my data/i }));
  fireEvent.change(screen.getByLabelText(/current password/i), { target: { value: "secret" } });
  if (!photos) fireEvent.click(screen.getByRole("checkbox", { name: /include my photos/i }));
  fireEvent.click(screen.getByRole("button", { name: /confirm and download/i }));
}

describe("Download all my data button", () => {
  beforeEach(() => {
    saved.length = 0;
    mocks.getUser.mockResolvedValue({ data: { user: { id: "me" } } });
    mocks.addPhotos.mockReset().mockResolvedValue({ added: 2, missing: [], unlisted: [] });
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function click(this: HTMLAnchorElement) {
      saved.push(this.download);
    });
    respond("complete");
  });

  it("saves one ZIP with the account's own photos", async () => {
    start();
    expect(await screen.findByRole("status")).toHaveTextContent("All your data downloaded, with 2 photos.");
    expect(saved).toEqual(["saker-data-2026-12-22.zip"]);
    expect(mocks.addPhotos.mock.calls[0][1]).toBe("me");
  });

  it("saves only the JSON file when photos are not wanted", async () => {
    start({ photos: false });
    expect(await screen.findByRole("status")).toHaveTextContent("without photo files");
    expect(saved).toEqual(["saker-data-2026-12-22.json"]);
    expect(mocks.addPhotos).not.toHaveBeenCalled();
  });

  it("still saves the data when the photos fail, and says so", async () => {
    mocks.addPhotos.mockRejectedValue(new Error("boom"));
    start();
    expect(await screen.findByRole("alert")).toHaveTextContent("your photos could not be added");
    expect(saved).toEqual(["saker-data-2026-12-22.json"]);
  });

  it("does not call a partial download complete", async () => {
    respond("partial");
    start();
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("some of your data could not be read"));
  });
});
