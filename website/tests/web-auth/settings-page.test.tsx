import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import SakerSettingsPage from "@/app/(platform)/settings/_components/settings-page";
import {
  searchFriendCandidatesSettingsAction,
  updateProfileSettingsAction,
} from "@/app/(platform)/settings/actions";
import type { SettingsData } from "@/lib/settings/types";

const actionResult = { ok: true, message: "Saved." };

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: any) =>
    React.createElement("a", { href, ...props }, children),
}));

vi.mock("@/app/(platform)/settings/actions", () => ({
  updateProfileSettingsAction: vi.fn(async () => actionResult),
  uploadProfileAvatarSettingsAction: vi.fn(async () => actionResult),
  removeProfileAvatarSettingsAction: vi.fn(async () => actionResult),
  updatePreferencesSettingsAction: vi.fn(async () => actionResult),
  updateSettingsPrivacyAction: vi.fn(async () => actionResult),
  requestPasswordResetSettingsAction: vi.fn(async () => actionResult),
  requestEmailChangeSettingsAction: vi.fn(async () => actionResult),
  searchFriendCandidatesSettingsAction: vi.fn(async () => ({ ...actionResult, query: "@riley", results: [] })),
  sendFriendRequestSettingsAction: vi.fn(async () => actionResult),
  acceptFriendRequestSettingsAction: vi.fn(async () => actionResult),
  declineFriendRequestSettingsAction: vi.fn(async () => actionResult),
  cancelFriendRequestSettingsAction: vi.fn(async () => actionResult),
  removeFriendSettingsAction: vi.fn(async () => actionResult),
  blockUserSettingsAction: vi.fn(async () => actionResult),
  unblockUserSettingsAction: vi.fn(async () => actionResult),
}));

function settingsData(): SettingsData {
  return {
    account: {
      email: "athlete@saker.fit",
      pendingEmail: null,
      emailConfirmedAt: "2026-05-01T00:00:00.000Z",
      createdAt: "2026-04-01T00:00:00.000Z",
      createdAtLabel: "Apr 1, 2026",
      lastSignInAt: "2026-05-20T12:00:00.000Z",
      lastSignInAtLabel: "May 20, 2026",
    },
    profile: {
      displayName: "Phoenix Athlete",
      username: "phoenix",
      bio: "Runner",
      avatarUrl: null,
      isPublic: true,
      sex: "prefer_not_to_say",
      dateOfBirth: "1990-01-02",
      location: "Phoenix",
      heightCm: 183,
      manualContext: {
        goals: "Run faster.",
        injuriesLimitations: "Achilles caution.",
        trainingScheduleConstraints: "Weekday mornings.",
        equipmentConstraints: "Dumbbells only on travel.",
        coachNotes: "Watch fatigue.",
        experienceLevel: "intermediate",
      },
    },
    preferences: {
      timezone: "America/Phoenix",
      unitSystem: "metric",
      weightUnit: "kg",
      distanceUnit: "km",
      heightUnit: "cm",
      temperatureUnit: "C",
      dateFormat: "YYYY-MM-DD",
      theme: "dark",
      notificationsEnabled: true,
      preferredEffortMode: "rpe",
    },
    privacy: {
      activityVisibility: "friends",
      athleteStatsVisibility: "private",
      shareAttributeRatings: false,
      shareRunPerformances: false,
      shareLiftNumbers: false,
      shareBodyweight: false,
      shareHeartRate: false,
      shareTrainingHistory: false,
      arenaPresenceVisible: true,
      allowFriendsArenaInvites: true,
      allowFriendSearchByHandle: true,
    },
    connections: {
      incomingRequests: [
        {
          requestId: "request-1",
          userId: "user-2",
          username: "riley",
          displayName: "Riley Runner",
          avatarUrl: null,
          createdAt: "2026-05-19T00:00:00.000Z",
        },
      ],
      outgoingRequests: [
        {
          requestId: "request-2",
          userId: "user-3",
          username: "outgoing",
          displayName: "Outgoing One",
          avatarUrl: null,
          createdAt: "2026-05-18T00:00:00.000Z",
        },
      ],
      friends: [
        {
          followId: "follow-2",
          userId: "user-4",
          username: "friend",
          displayName: "Friend One",
          avatarUrl: null,
          createdAt: "2026-05-17T00:00:00.000Z",
        },
      ],
      blockedUsers: [
        {
          userId: "user-5",
          username: "blocked",
          displayName: "Blocked One",
          avatarUrl: null,
          createdAt: "2026-05-16T00:00:00.000Z",
        },
      ],
    },
  };
}

function createExportResponse(status = 200) {
  // A string body: Node 22's Response cannot read jsdom's Blob.
  return new Response("{}", {
    status,
    headers: {
      "Content-Disposition": 'attachment; filename="saker-athlete-profile-2026-05-20.json"',
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

describe("settings page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("names the avatar file field and lets it shrink, and splits the account card only on very wide screens", () => {
    render(<SakerSettingsPage data={settingsData()} />);
    expect(screen.getByLabelText("Choose a new avatar picture")).toHaveClass("min-w-0");
    const split = document.querySelector('input[name="email"]')?.closest("form")?.parentElement?.parentElement;
    expect(split?.className).toContain("2xl:grid-cols-");
    expect(split?.className).not.toMatch(/(^|\s)(lg|xl):grid-cols-/);
  });

  it("renders all release settings sections and persisted values", () => {
    render(<SakerSettingsPage data={settingsData()} />);

    expect(screen.getByRole("heading", { name: /account and privacy controls/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Account" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Public Profile" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Preferences" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Privacy" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Friends & Safety" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Data & Deletion" })).toBeInTheDocument();
    expect(screen.getByDisplayValue("Phoenix Athlete")).toBeInTheDocument();
    expect(screen.getByDisplayValue("America/Phoenix")).toBeInTheDocument();
    expect(screen.getByDisplayValue("183")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Run faster.")).toBeInTheDocument();
    expect(screen.getByDisplayValue("intermediate")).toBeInTheDocument();
    expect(screen.getByText("Athlete details")).toBeInTheDocument();
    expect(screen.getByText("Training context")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("@handle")).toBeInTheDocument();
    expect(screen.getByText("Riley Runner")).toBeInTheDocument();
    expect(screen.getByText("Friend One")).toBeInTheDocument();
    expect(screen.getByText("Blocked One")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /delete account/i })).toHaveAttribute("href", "/delete-account");
  });

  it("hides Arena privacy toggles unless Arena is enabled", () => {
    const { unmount } = render(<SakerSettingsPage data={settingsData()} />);
    expect(screen.queryByText(/show arena active status/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/invite me to arena rooms/i)).not.toBeInTheDocument();
    unmount();

    vi.stubEnv("NEXT_PUBLIC_SAKER_ARENA_ENABLED", "true");
    try {
      render(<SakerSettingsPage data={settingsData()} />);
      expect(screen.getByText(/show arena active status/i)).toBeInTheDocument();
      expect(screen.getByText(/invite me to arena rooms/i)).toBeInTheDocument();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("shows scoped unsaved state for existing settings forms", () => {
    render(<SakerSettingsPage data={settingsData()} />);

    fireEvent.change(screen.getByDisplayValue("Phoenix Athlete"), {
      target: { value: "Updated Athlete" },
    });

    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  });

  it("shows an in-page retry message when profile save is interrupted by a network failure", async () => {
    vi.mocked(updateProfileSettingsAction).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    render(<SakerSettingsPage data={settingsData()} />);

    fireEvent.change(screen.getByDisplayValue("Phoenix Athlete"), {
      target: { value: "Updated Athlete" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save profile/i }));

    expect(
      await screen.findByText(
        "Connection changed before the save finished. Your changes are still on screen; check your network and try again.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByDisplayValue("Updated Athlete")).toBeInTheDocument();
    expect(consoleError).toHaveBeenCalledWith(
      "[saker-diagnostic]",
      expect.objectContaining({ operation: "settings.submit", outcome: "failed", machine_class: "unknown" }),
    );

    consoleError.mockRestore();
  });

  it("rejects multi-name friend search locally with exact-handle copy", async () => {
    render(<SakerSettingsPage data={settingsData()} />);

    fireEvent.change(screen.getByLabelText("Friend search"), {
      target: { value: "Riley Runner" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^search$/i }));

    expect(
      await screen.findByText(
        "Search one exact @handle, for example @riley. Display-name, email, location, and multi-name search are not enabled.",
      ),
    ).toBeInTheDocument();
    expect(searchFriendCandidatesSettingsAction).not.toHaveBeenCalled();
  });

  it("uses friend-search copy when an exact-handle search is interrupted", async () => {
    vi.mocked(searchFriendCandidatesSettingsAction).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    render(<SakerSettingsPage data={settingsData()} />);

    fireEvent.change(screen.getByLabelText("Friend search"), {
      target: { value: "@riley" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^search$/i }));

    expect(
      await screen.findByText("Friend search was interrupted. Search one exact @handle, for example @riley, and try again."),
    ).toBeInTheDocument();
    expect(consoleError).toHaveBeenCalledWith(
      "[saker-diagnostic]",
      expect.objectContaining({ operation: "settings.submit", outcome: "failed", machine_class: "unknown" }),
    );

    consoleError.mockRestore();
  });

  it("exports the athlete profile JSON with the server filename", async () => {
    const fetchMock = vi.fn(async () => createExportResponse());
    const downloadedFilenames: string[] = [];
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:settings-export");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function click(this: HTMLAnchorElement) {
      downloadedFilenames.push(this.download);
    });

    render(<SakerSettingsPage data={settingsData()} />);

    fireEvent.click(screen.getByRole("button", { name: /export athlete profile/i }));

    await waitFor(() => {
      expect(downloadedFilenames).toEqual(["saker-athlete-profile-2026-05-20.json"]);
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/athlete-profile/export", {
      method: "POST",
      credentials: "include",
    });
    expect(screen.getByText("Athlete profile export downloaded.")).toBeInTheDocument();

    clickSpy.mockRestore();
  });

  it("shows a generic export error when the API fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => createExportResponse(500)));

    render(<SakerSettingsPage data={settingsData()} />);

    fireEvent.click(screen.getByRole("button", { name: /export athlete profile/i }));

    expect(await screen.findByText("Unable to export athlete profile right now.")).toBeInTheDocument();
  });
});
