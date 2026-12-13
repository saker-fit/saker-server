import React from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  arenaOfficialEventFixture,
  arenaOfficialEventWaveFixture,
} from "../../test/fixtures/arenaOfficialEvent.fixture";

const {
  requireAdminPageMock,
  getArenaOfficialEventsMock,
  getArenaWorldOptionsMock,
} = vi.hoisted(() => ({
  requireAdminPageMock: vi.fn(),
  getArenaOfficialEventsMock: vi.fn(),
  getArenaWorldOptionsMock: vi.fn(),
}));

vi.mock("@/lib/auth/admin", () => ({
  requireAdminPage: requireAdminPageMock,
}));

vi.mock("@/lib/admin/arena-events", () => ({
  getArenaOfficialEvents: getArenaOfficialEventsMock,
  getArenaWorldOptions: getArenaWorldOptionsMock,
}));

vi.mock("@/app/ops/arena/events/actions", () => ({
  cancelArenaOfficialEventAction: vi.fn(),
  createArenaEventWaveAction: vi.fn(),
  createArenaOfficialEventAction: vi.fn(),
  publishArenaOfficialEventAction: vi.fn(),
  unpublishArenaOfficialEventAction: vi.fn(),
  updateArenaEventWaveAction: vi.fn(),
  updateArenaOfficialEventAction: vi.fn(),
}));

vi.mock("@/app/ops/_components/form-state", () => ({
  default: ({ idleLabel, className }: { idleLabel: string; className?: string }) =>
    React.createElement("button", { type: "submit", className }, idleLabel),
}));

const worlds = [{ key: "saker_coastal_circuit", display_name: "Saker Coastal Circuit" }];

const events = [
  {
    ...arenaOfficialEventFixture,
    waves: [arenaOfficialEventWaveFixture],
  },
];

describe("ops Arena events page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireAdminPageMock.mockResolvedValue({ id: "admin-user" });
    getArenaWorldOptionsMock.mockResolvedValue(worlds);
    getArenaOfficialEventsMock.mockResolvedValue(events);
  });

  it("rejects anonymous users through the ops admin gate", async () => {
    requireAdminPageMock.mockRejectedValue(new Error("redirect:/login"));
    const { default: OpsArenaEventsPage } = await import("@/app/ops/arena/events/page");

    await expect(OpsArenaEventsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow(
      "redirect:/login",
    );
    expect(getArenaOfficialEventsMock).not.toHaveBeenCalled();
  });

  it("rejects non-admin users through the ops admin gate", async () => {
    requireAdminPageMock.mockRejectedValue(new Error("not-found"));
    const { default: OpsArenaEventsPage } = await import("@/app/ops/arena/events/page");

    await expect(OpsArenaEventsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow(
      "not-found",
    );
    expect(getArenaOfficialEventsMock).not.toHaveBeenCalled();
  });

  it("lets an admin load event creation and management controls", async () => {
    const { default: OpsArenaEventsPage } = await import("@/app/ops/arena/events/page");

    render(await OpsArenaEventsPage({ searchParams: Promise.resolve({}) }));

    expect(requireAdminPageMock).toHaveBeenCalledWith("/ops/arena/events");
    expect(screen.getByRole("heading", { name: "Official Arena events" })).toBeInTheDocument();
    expect(screen.getByText(/visible to users when published/i)).toBeInTheDocument();
    expect(screen.getAllByText(/arena-realtime/i).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Create Official Event" })).toBeInTheDocument();
    expect(screen.getByText("Official Saker 5K")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save Wave" })).toBeInTheDocument();
  });
});
