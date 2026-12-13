import { beforeEach, describe, expect, it, vi } from "vitest";

const revalidatePath = vi.fn();
const getSessionUser = vi.fn();
const createSupabaseServerClient = vi.fn();

vi.mock("next/cache", () => ({
  revalidatePath,
}));

vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  getSessionUser,
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient,
}));

describe("app hub actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("upserts privacy settings for the signed-in user", async () => {
    const upsert = vi.fn(async () => ({ error: null }));
    getSessionUser.mockResolvedValue({ id: "user-1" });
    createSupabaseServerClient.mockResolvedValue({
      from: vi.fn(() => ({ upsert })),
    });

    const { updatePrivacySettingsAction } = await import("@/app/(platform)/actions");
    const result = await updatePrivacySettingsAction({
      activityVisibility: "public",
      arenaPresenceVisible: true,
    });

    expect(result).toEqual({ ok: true });
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: "user-1",
        activity_visibility: "public",
        arena_presence_visible: true,
      }),
      { onConflict: "user_id" },
    );
    expect(revalidatePath).toHaveBeenCalledWith("/");
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard");
    expect(revalidatePath).toHaveBeenCalledWith("/settings");
    expect(revalidatePath).toHaveBeenCalledWith("/calendar");
    expect(revalidatePath).toHaveBeenCalledWith("/activities");
  });

  it("requires auth before saving privacy settings", async () => {
    getSessionUser.mockResolvedValue(null);

    const { updatePrivacySettingsAction } = await import("@/app/(platform)/actions");
    const result = await updatePrivacySettingsAction({
      activityVisibility: "friends",
      arenaPresenceVisible: true,
    });

    expect(result).toEqual({
      ok: false,
      message: "Sign in again to update privacy settings.",
    });
    expect(createSupabaseServerClient).not.toHaveBeenCalled();
  });

  it("logs Supabase failures while returning a safe privacy error", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const upsert = vi.fn(async () => ({
      error: {
        code: "42501",
        details: "RLS rejected update",
        hint: "grant select, insert, update",
        message: "permission denied",
      },
    }));
    getSessionUser.mockResolvedValue({ id: "user-1" });
    createSupabaseServerClient.mockResolvedValue({
      from: vi.fn(() => ({ upsert })),
    });

    try {
      const { updatePrivacySettingsAction } = await import("@/app/(platform)/actions");
      const result = await updatePrivacySettingsAction({
        activityVisibility: "friends",
        arenaPresenceVisible: false,
      });

      expect(result).toEqual({
        ok: false,
        message: "Privacy settings could not be saved. Please refresh and try again.",
      });
      expect(consoleError).toHaveBeenCalledWith(
        "[saker-diagnostic]",
        expect.objectContaining({ operation: "hub.privacy", outcome:"failed", machine_class:"permission_denied" }),
      );
    } finally {
      consoleError.mockRestore();
    }
  });
});
