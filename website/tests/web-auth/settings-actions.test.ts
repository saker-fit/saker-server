import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/live-access", () => ({ hasLiveAccountAccess: async () => true }));

const revalidatePath = vi.fn();
const getSessionUser = vi.fn();
const createSupabaseServerClient = vi.fn();

vi.mock("next/cache", () => ({
  revalidatePath,
}));

vi.mock("@/lib/auth/session", () => ({
  getSessionUser,
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient,
}));

// Image decoding has its own tests (private-avatar.test.ts); here only the storage outcome matters.
vi.mock("@/lib/settings/avatar-image", () => ({
  normalizeAvatarImage: vi.fn(async () => Buffer.from("webp-bytes")),
}));

const checkPassword = vi.fn(async (input: unknown) => { void input; return "ok"; });
vi.mock("@/lib/auth/password-check", () => ({ checkPasswordWithoutSession: checkPassword }));

const initialState = { ok: false, message: "" };
const user = { id: "user-1", email: "athlete@saker.fit" };

function profileForm(overrides: Record<string, string> = {}) {
  const formData = new FormData();
  formData.set("display_name", overrides.display_name ?? "Phoenix Athlete");
  formData.set("username", overrides.username ?? "phoenix");
  formData.set("bio", overrides.bio ?? "Runner");
  formData.set("location", overrides.location ?? "Phoenix");
  formData.set("date_of_birth", overrides.date_of_birth ?? "1990-01-02");
  formData.set("sex", overrides.sex ?? "prefer_not_to_say");
  formData.set("height_cm", overrides.height_cm ?? "183");
  formData.set("manual_goals", overrides.manual_goals ?? "Run faster.");
  formData.set("manual_injuries_limitations", overrides.manual_injuries_limitations ?? "Achilles caution.");
  formData.set("manual_training_schedule_constraints", overrides.manual_training_schedule_constraints ?? "Weekday mornings.");
  formData.set("manual_equipment_constraints", overrides.manual_equipment_constraints ?? "Dumbbells only on travel.");
  formData.set("manual_coach_notes", overrides.manual_coach_notes ?? "Watch fatigue.");
  formData.set("manual_experience_level", overrides.manual_experience_level ?? "intermediate");
  formData.set("is_public", "on");
  return formData;
}

function preferencesForm(overrides: Record<string, string> = {}) {
  const formData = new FormData();
  formData.set("timezone", overrides.timezone ?? "America/Phoenix");
  formData.set("unit_system", overrides.unit_system ?? "metric");
  formData.set("weight_unit", overrides.weight_unit ?? "kg");
  formData.set("distance_unit", overrides.distance_unit ?? "km");
  formData.set("height_unit", overrides.height_unit ?? "cm");
  formData.set("temperature_unit", overrides.temperature_unit ?? "C");
  formData.set("date_format", overrides.date_format ?? "YYYY-MM-DD");
  formData.set("theme", overrides.theme ?? "dark");
  formData.set("preferred_effort_mode", overrides.preferred_effort_mode ?? "rpe");
  formData.set("notifications_enabled", "on");
  return formData;
}

function mockProfileSettingsClient({
  currentProfileError = null,
  currentUsername = "phoenix",
  profileDetailsError = null,
  usernameError = null,
}: {
  currentProfileError?: unknown;
  currentUsername?: string | null;
  profileDetailsError?: unknown;
  usernameError?: unknown;
} = {}) {
  const maybeSingle = vi.fn(async () => ({
    data: currentUsername == null ? null : { username: currentUsername },
    error: currentProfileError,
  }));
  const selectEq = vi.fn(() => ({ maybeSingle }));
  const select = vi.fn(() => ({ eq: selectEq }));
  const upsert = vi.fn(async () => ({ error: profileDetailsError }));
  const updateEq = vi.fn(async () => ({ error: usernameError }));
  const update = vi.fn(() => ({ eq: updateEq }));
  const from = vi.fn(() => ({ select, upsert, update }));

  createSupabaseServerClient.mockResolvedValue({ from });

  return {
    from,
    maybeSingle,
    select,
    selectEq,
    update,
    updateEq,
    upsert,
  };
}

describe("settings actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSessionUser.mockResolvedValue(user);
  });

  it("saves public profile settings", async () => {
    const { update, upsert } = mockProfileSettingsClient();

    const { updateProfileSettingsAction } = await import("@/app/(platform)/settings/actions");
    const result = await updateProfileSettingsAction(initialState, profileForm());

    expect(result).toEqual({ ok: true, message: "Profile settings saved." });
    expect(upsert).toHaveBeenCalledWith(
      {
        id: "user-1",
        display_name: "Phoenix Athlete",
        bio: "Runner",
        location: "Phoenix",
        date_of_birth: "1990-01-02",
        sex: "prefer_not_to_say",
        height_cm: 183,
        is_public: true,
        manual_goals: "Run faster.",
        manual_injuries_limitations: "Achilles caution.",
        manual_training_schedule_constraints: "Weekday mornings.",
        manual_equipment_constraints: "Dumbbells only on travel.",
        manual_coach_notes: "Watch fatigue.",
        manual_experience_level: "intermediate",
      },
      { onConflict: "id" },
    );
    expect(update).not.toHaveBeenCalled();
    expect(revalidatePath).toHaveBeenCalledWith("/settings");
  });

  it("updates changed usernames after profile details are saved", async () => {
    const { update, updateEq, upsert } = mockProfileSettingsClient({
      currentUsername: "old_handle",
    });

    const { updateProfileSettingsAction } = await import("@/app/(platform)/settings/actions");
    const result = await updateProfileSettingsAction(initialState, profileForm());

    expect(result).toEqual({ ok: true, message: "Profile settings saved." });
    expect(upsert).toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith({ username: "phoenix" });
    expect(updateEq).toHaveBeenCalledWith("id", "user-1");
  });

  it("saves profile details even when username cooldown blocks the username change", async () => {
    const error = {
      code: "P0001",
      message: "Username can only be changed once every 30 days. Next change available after 2026-06-23",
    };
    const { updateEq, upsert } = mockProfileSettingsClient({
      currentUsername: "old_handle",
      usernameError: error,
    });

    const { updateProfileSettingsAction } = await import("@/app/(platform)/settings/actions");
    const result = await updateProfileSettingsAction(initialState, profileForm());

    expect(result).toEqual({
      ok: false,
      message:
        "Profile details saved, but username can only be changed once every 30 days. Next change available after 2026-06-23",
    });
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        display_name: "Phoenix Athlete",
        location: "Phoenix",
      }),
      { onConflict: "id" },
    );
    expect(upsert.mock.invocationCallOrder[0]).toBeLessThan(updateEq.mock.invocationCallOrder[0]);
    expect(revalidatePath).toHaveBeenCalledWith("/settings");
  });

  it("reports duplicate usernames without hiding saved profile details", async () => {
    mockProfileSettingsClient({
      currentUsername: "old_handle",
      usernameError: {
        code: "23505",
        message: "duplicate key value violates unique constraint",
      },
    });

    const { updateProfileSettingsAction } = await import("@/app/(platform)/settings/actions");
    const result = await updateProfileSettingsAction(initialState, profileForm());

    expect(result).toEqual({
      ok: false,
      message: "Profile details saved, but that username is already taken.",
    });
  });

  it("refuses a date of birth under 13 before writing, allowing for time zones", async () => {
    const { updateProfileSettingsAction } = await import("@/app/(platform)/settings/actions");
    const year = new Date().getUTCFullYear();
    const result = await updateProfileSettingsAction(initialState, profileForm({ date_of_birth: `${year - 5}-01-01` }));
    expect(result).toEqual({ ok: false, message: "Saker is for people 13 and older." });
    expect(createSupabaseServerClient).not.toHaveBeenCalled();
  });

  it("says why when the database refuses a name, bio or date of birth", async () => {
    const { updateProfileSettingsAction } = await import("@/app/(platform)/settings/actions");
    mockProfileSettingsClient({ profileDetailsError: { code: "P0001", message: "Entry contains prohibited language." } });
    expect(await updateProfileSettingsAction(initialState, profileForm())).toEqual({
      ok: false,
      message: "Your name or bio contains language that isn’t allowed here. Change it and save again.",
    });
    mockProfileSettingsClient({ profileDetailsError: { code: "23514", message: "You must be at least 13 years old to use Saker." } });
    expect(await updateProfileSettingsAction(initialState, profileForm())).toEqual({
      ok: false,
      message: "Saker is for people 13 and older.",
    });
    // A different check violation is not mistaken for the age rule.
    mockProfileSettingsClient({ profileDetailsError: { code: "23514", message: "violates check constraint user_profiles_display_name_length" } });
    expect(await updateProfileSettingsAction(initialState, profileForm())).toEqual({
      ok: false,
      message: "Profile settings could not be saved. Please refresh and try again.",
    });
  });

  it("rejects invalid profile values before writing", async () => {
    const { updateProfileSettingsAction } = await import("@/app/(platform)/settings/actions");
    const result = await updateProfileSettingsAction(initialState, profileForm({ username: "Bad Name" }));

    expect(result).toEqual({
      ok: false,
      message: "Username must be 3-24 lowercase letters, numbers, or underscores.",
    });
    expect(createSupabaseServerClient).not.toHaveBeenCalled();
  });

  it("saves preferences to user settings and mirrors profile unit system", async () => {
    const settingsUpsert = vi.fn(async () => ({ error: null }));
    const profileUpsert = vi.fn(async () => ({ error: null }));
    createSupabaseServerClient.mockResolvedValue({
      from: vi.fn((table: string) => ({
        upsert: table === "user_settings" ? settingsUpsert : profileUpsert,
      })),
    });

    const { updatePreferencesSettingsAction } = await import("@/app/(platform)/settings/actions");
    const result = await updatePreferencesSettingsAction(initialState, preferencesForm());

    expect(result).toEqual({ ok: true, message: "Preferences saved." });
    expect(settingsUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "user-1",
        user_id: "user-1",
        unit_system: "metric",
        weight_unit: "kg",
        distance_unit: "km",
        preferred_effort_mode: "rpe",
      }),
      { onConflict: "user_id" },
    );
    // The web has no theme or notification behaviour, so it never overwrites those stored values.
    const saved = (settingsUpsert.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(saved).not.toHaveProperty("theme");
    expect(saved).not.toHaveProperty("notifications_enabled");
    expect(profileUpsert).toHaveBeenCalledWith(
      {
        id: "user-1",
        timezone: "America/Phoenix",
        unit_system: "metric",
      },
      { onConflict: "id" },
    );
  });

  it("rejects invalid timezones before writing preferences", async () => {
    const { updatePreferencesSettingsAction } = await import("@/app/(platform)/settings/actions");
    const result = await updatePreferencesSettingsAction(initialState, preferencesForm({ timezone: "Mars/Base" }));

    expect(result).toEqual({
      ok: false,
      message: "Timezone must be a valid IANA timezone.",
    });
    expect(createSupabaseServerClient).not.toHaveBeenCalled();
  });

  it("sends account verification flows through Supabase auth", async () => {
    const resetPasswordForEmail = vi.fn(async () => ({ error: null }));
    const updateUser = vi.fn(async () => ({ error: null }));
    createSupabaseServerClient.mockResolvedValue({
      auth: {
        resetPasswordForEmail,
        updateUser,
      },
    });

    const {
      requestEmailChangeSettingsAction,
      requestPasswordResetSettingsAction,
    } = await import("@/app/(platform)/settings/actions");

    const emailForm = new FormData();
    emailForm.set("email", "new@saker.fit");
    emailForm.set("current_password", "correct horse battery");

    expect(await requestPasswordResetSettingsAction(initialState, new FormData())).toEqual({
      ok: true,
      message: "We emailed you a reset code. Enter it on the next page to choose a new password.",
    });
    expect(await requestEmailChangeSettingsAction(initialState, emailForm)).toEqual({
      ok: true,
      message: "Email change verification sent.",
    });
    expect(resetPasswordForEmail).toHaveBeenCalledWith("athlete@saker.fit", {
      redirectTo: "https://app.saker.fit/auth/reset-password",
    });
    expect(checkPassword).toHaveBeenCalledWith({
      userId: "user-1",
      email: "athlete@saker.fit",
      password: "correct horse battery",
      captchaToken: undefined,
    });
    expect(updateUser).toHaveBeenCalledWith(
      { email: "new@saker.fit" },
      { emailRedirectTo: "https://app.saker.fit/settings" },
    );
  });

  it("stops guesses at the password from a signed-in browser", async () => {
    getSessionUser.mockResolvedValue({ id: "guesser", email: "guesser@saker.fit" });
    checkPassword.mockResolvedValue("wrong");
    const { requestEmailChangeSettingsAction } = await import("@/app/(platform)/settings/actions");
    const form = new FormData();
    form.set("email", "new@saker.fit");
    form.set("current_password", "guess");
    checkPassword.mockClear();
    let last = "";
    for (let i = 0; i < 8; i++) last = (await requestEmailChangeSettingsAction(initialState, form)).message;
    expect(checkPassword).toHaveBeenCalledTimes(5);
    expect(last).toMatch(/Too many tries/);
    checkPassword.mockResolvedValue("ok");
  });

  it("refuses an email change without the current password or with a wrong one", async () => {
    const updateUser = vi.fn(async () => ({ error: null }));
    checkPassword.mockResolvedValueOnce("wrong");
    createSupabaseServerClient.mockResolvedValue({ auth: { updateUser } });

    const { requestEmailChangeSettingsAction } = await import("@/app/(platform)/settings/actions");
    const missing = new FormData();
    missing.set("email", "new@saker.fit");
    expect(await requestEmailChangeSettingsAction(initialState, missing)).toEqual({
      ok: false,
      message: "Enter your current password to change your email.",
    });

    const wrong = new FormData();
    wrong.set("email", "new@saker.fit");
    wrong.set("current_password", "not the password");
    expect(await requestEmailChangeSettingsAction(initialState, wrong)).toEqual({
      ok: false,
      message: "Password confirmation failed. Try again or reset your password first.",
    });
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("calls social safety RPCs for connection controls", async () => {
    const rpc = vi.fn(async () => ({ error: null }));
    createSupabaseServerClient.mockResolvedValue({ rpc });

    const { respondFollowRequestSettingsAction, unblockUserSettingsAction } = await import("@/app/(platform)/settings/actions");
    const requestForm = new FormData();
    requestForm.set("request_id", "request-1");
    requestForm.set("decision", "accept");
    const targetForm = new FormData();
    targetForm.set("target_id", "user-2");

    expect(await respondFollowRequestSettingsAction(initialState, requestForm)).toEqual({
      ok: true,
      message: "Connection request updated.",
    });
    expect(await unblockUserSettingsAction(initialState, targetForm)).toEqual({
      ok: true,
      message: "Account unblocked.",
    });
    expect(rpc).toHaveBeenCalledWith("respond_follow_request", {
      request_id: "request-1",
      accept: true,
    });
    expect(rpc).toHaveBeenCalledWith("unblock_user", { target_id: "user-2" });
  });

  it("searches friend candidates with exact handles only", async () => {
    const rpc = vi.fn(async () => ({
      data: [
        {
          user_id: "user-2",
          handle: "riley",
          display_name: "Riley Runner",
          avatar_url: null,
          relationship_state: "none",
          request_id: null,
        },
      ],
      error: null,
    }));
    createSupabaseServerClient.mockResolvedValue({ rpc });

    const { searchFriendCandidatesSettingsAction } = await import("@/app/(platform)/settings/actions");
    const formData = new FormData();
    formData.set("query", "@Riley");

    await expect(
      searchFriendCandidatesSettingsAction({ ok: false, message: "", query: "", results: [] }, formData),
    ).resolves.toEqual({
      ok: true,
      message: "Search complete.",
      query: "@riley",
      results: [
        {
          requestId: null,
          userId: "user-2",
          username: "riley",
          displayName: "Riley Runner",
          avatarUrl: null,
          relationshipState: "none",
        },
      ],
    });
    expect(rpc).toHaveBeenCalledWith("search_friend_candidates", { query: "@riley" });
  });

  it("explains exact-handle friend search misses", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const rpc = vi.fn(async () => ({ data: [], error: null }));
    createSupabaseServerClient.mockResolvedValue({ rpc });

    const { searchFriendCandidatesSettingsAction } = await import("@/app/(platform)/settings/actions");
    const formData = new FormData();
    formData.set("query", "@Riley");

    await expect(
      searchFriendCandidatesSettingsAction({ ok: false, message: "", query: "", results: [] }, formData),
    ).resolves.toEqual({
      ok: true,
      message: "No matching exact @handle. Here, an account is found only if it has a username and has turned on friend search by handle.",
      query: "@riley",
      results: [],
    });
    expect(warn).toHaveBeenCalledWith(
      "[saker-diagnostic]",
      expect.objectContaining({ operation: "settings.friend_search", outcome: "blocked_privacy_or_no_results" }),
    );
    warn.mockRestore();
  });

  it("rejects broad friend search before Supabase RPCs", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { searchFriendCandidatesSettingsAction } = await import("@/app/(platform)/settings/actions");
    const formData = new FormData();
    formData.set("query", "ri");

    await expect(
      searchFriendCandidatesSettingsAction({ ok: false, message: "", query: "", results: [] }, formData),
    ).resolves.toEqual({
      ok: false,
      message: "Search with an exact @handle.",
      query: "ri",
      results: [],
    });
    expect(createSupabaseServerClient).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "[saker-diagnostic]",
      expect.objectContaining({ operation: "settings.friend_search", outcome: "invalid_query" }),
    );
    warn.mockRestore();
  });

  it("requires a signed-in Saker account before friend search", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    getSessionUser.mockResolvedValue(null);

    const { searchFriendCandidatesSettingsAction } = await import("@/app/(platform)/settings/actions");
    const formData = new FormData();
    formData.set("query", "@riley");

    await expect(
      searchFriendCandidatesSettingsAction({ ok: false, message: "", query: "", results: [] }, formData),
    ).resolves.toEqual({
      ok: false,
      message: "Sign in again to search for friends.",
      query: "@riley",
      results: [],
    });
    expect(createSupabaseServerClient).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "[saker-diagnostic]",
      expect.objectContaining({ operation: "settings.friend_search", outcome: "unauthenticated" }),
    );
    warn.mockRestore();
  });

  it("maps missing friend search RPC to safe unavailable copy", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const rpc = vi.fn(async () => ({
      data: null,
      error: {
        code: "PGRST202",
        message: "Could not find the function public.search_friend_candidates(query) in the schema cache",
      },
    }));
    createSupabaseServerClient.mockResolvedValue({ rpc });

    const { searchFriendCandidatesSettingsAction } = await import("@/app/(platform)/settings/actions");
    const formData = new FormData();
    formData.set("query", "@riley");

    await expect(
      searchFriendCandidatesSettingsAction({ ok: false, message: "", query: "", results: [] }, formData),
    ).resolves.toEqual({
      ok: false,
      message: "Friend search is temporarily unavailable. You can still copy the room invite link.",
      query: "@riley",
      results: [],
    });
    expect(rpc).toHaveBeenCalledWith("search_friend_candidates", { query: "@riley" });
    expect(warn).toHaveBeenCalledWith(
      "[saker-diagnostic]",
      expect.objectContaining({ operation: "settings.friend_search", outcome: "rpc_missing" }),
    );
    warn.mockRestore();
  });

  it("calls friend request RPCs for management controls", async () => {
    const rpc = vi.fn(async () => ({ error: null }));
    createSupabaseServerClient.mockResolvedValue({ rpc });

    const {
      acceptFriendRequestSettingsAction,
      blockUserSettingsAction,
      removeFriendSettingsAction,
      sendFriendRequestSettingsAction,
    } = await import("@/app/(platform)/settings/actions");
    const requestForm = new FormData();
    requestForm.set("request_id", "request-1");
    const targetForm = new FormData();
    targetForm.set("target_id", "user-2");

    expect(await sendFriendRequestSettingsAction(initialState, targetForm)).toEqual({
      ok: true,
      message: "Friend request sent.",
    });
    expect(await acceptFriendRequestSettingsAction(initialState, requestForm)).toEqual({
      ok: true,
      message: "Friend request accepted.",
    });
    expect(await removeFriendSettingsAction(initialState, targetForm)).toEqual({
      ok: true,
      message: "Friend removed.",
    });
    expect(await blockUserSettingsAction(initialState, targetForm)).toEqual({
      ok: true,
      message: "Account blocked.",
    });
    expect(rpc).toHaveBeenCalledWith("send_friend_request", { target_user_id: "user-2" });
    expect(rpc).toHaveBeenCalledWith("accept_friend_request", { request_id: "request-1" });
    expect(rpc).toHaveBeenCalledWith("remove_friend", { target_user_id: "user-2" });
    expect(rpc).toHaveBeenCalledWith("block_user", { target_id: "user-2" });
  });

  it("rejects unsupported avatar uploads before storage writes", async () => {
    const { uploadProfileAvatarSettingsAction } = await import("@/app/(platform)/settings/actions");
    const formData = new FormData();
    formData.set("avatar", new File(["gif"], "avatar.gif", { type: "image/gif" }));

    const result = await uploadProfileAvatarSettingsAction(initialState, formData);

    expect(result).toEqual({
      ok: false,
      message: "Avatar image must be PNG, JPEG, or WebP.",
    });
    expect(createSupabaseServerClient).not.toHaveBeenCalled();
  });

  function mockAvatarUploadClient(uploadError: unknown) {
    const upload = vi.fn(async () => ({ data: uploadError ? null : { path: "user-1/new.webp" }, error: uploadError }));
    const remove = vi.fn(async () => ({ data: [], error: null }));
    const getPublicUrl = vi.fn((path: string) => ({
      data: { publicUrl: `https://fixture.supabase.co/storage/v1/object/public/post-images/${path}` },
    }));
    const storageFrom = vi.fn(() => ({ upload, remove, getPublicUrl }));
    const maybeSingle = vi.fn(async () => ({ data: { avatar_url: null }, error: null }));
    const upsert = vi.fn(async () => ({ error: null }));
    const from = vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle }) }), upsert }));
    createSupabaseServerClient.mockResolvedValue({ from, storage: { from: storageFrom } });
    return { upload, upsert, storageFrom };
  }

  function avatarForm() {
    const formData = new FormData();
    formData.set("avatar", new File(["png"], "avatar.png", { type: "image/png" }));
    return formData;
  }

  it("says photo storage is full when the media quota refuses the avatar upload", async () => {
    // Storage returns the quota trigger's SQLSTATE 53400 as an HTTP 500.
    const { upload, upsert, storageFrom } = mockAvatarUploadClient({
      name: "StorageApiError",
      status: 500,
      statusCode: "500",
      message: "database error, code: 53400",
    });
    const { uploadProfileAvatarSettingsAction } = await import("@/app/(platform)/settings/actions");

    const result = await uploadProfileAvatarSettingsAction(initialState, avatarForm());

    expect(storageFrom).toHaveBeenCalledWith("post-images");
    expect(upload).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      ok: false,
      message: "Your photo storage is full. Delete some posts with photos in the Saker app to free up space, then try again.",
    });
    expect(upsert).not.toHaveBeenCalled();
  });

  it("keeps the generic message for other avatar upload failures", async () => {
    mockAvatarUploadClient({ name: "StorageApiError", status: 500, statusCode: "500", message: "database error, code: 57014" });
    const { uploadProfileAvatarSettingsAction } = await import("@/app/(platform)/settings/actions");

    const result = await uploadProfileAvatarSettingsAction(initialState, avatarForm());

    expect(result).toEqual({ ok: false, message: "Avatar could not be uploaded right now." });
  });

  it("saves the avatar when the upload succeeds", async () => {
    const { upsert } = mockAvatarUploadClient(null);
    const { uploadProfileAvatarSettingsAction } = await import("@/app/(platform)/settings/actions");

    const result = await uploadProfileAvatarSettingsAction(initialState, avatarForm());

    expect(result).toEqual({ ok: true, message: "Avatar updated." });
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ id: "user-1", avatar_url: expect.stringMatching(/\/post-images\/user-1\/[0-9a-f-]+\.webp$/) }),
      { onConflict: "id" },
    );
  });
});

describe("privacy settings with Arena hidden", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSessionUser.mockResolvedValue(user);
  });

  function privacyForm() {
    const formData = new FormData();
    formData.set("activity_visibility", "friends");
    formData.set("athlete_stats_visibility", "private");
    formData.set("allow_friend_search_by_handle", "on");
    return formData;
  }

  function mockPrivacyClient() {
    const upsert = vi.fn(async (_row: Record<string, unknown>) => ({ error: null }));
    createSupabaseServerClient.mockResolvedValue({ from: vi.fn(() => ({ upsert })) });
    return upsert;
  }

  it("leaves stored Arena privacy values untouched while Arena is hidden", async () => {
    const upsert = mockPrivacyClient();
    const { updateSettingsPrivacyAction } = await import("@/app/(platform)/settings/actions");

    const result = await updateSettingsPrivacyAction(initialState, privacyForm());

    expect(result.ok).toBe(true);
    const row = upsert.mock.calls[0]?.[0] ?? {};
    expect(row).not.toHaveProperty("arena_presence_visible");
    expect(row).not.toHaveProperty("allow_friends_arena_invites");
    expect(row).toMatchObject({ activity_visibility: "friends", allow_friend_search_by_handle: true });
  });

  it("saves the Followers audience for activity and athlete stats", async () => {
    const upsert = mockPrivacyClient();
    const { updateSettingsPrivacyAction } = await import("@/app/(platform)/settings/actions");
    const formData = privacyForm();
    formData.set("activity_visibility", "followers");
    formData.set("athlete_stats_visibility", "followers");

    const result = await updateSettingsPrivacyAction(initialState, formData);

    expect(result.ok).toBe(true);
    expect(upsert.mock.calls[0]?.[0]).toMatchObject({
      activity_visibility: "followers",
      athlete_stats_visibility: "followers",
    });
  });

  it("saves Arena privacy toggles when Arena is enabled", async () => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_ARENA_ENABLED", "true");
    try {
      const upsert = mockPrivacyClient();
      const { updateSettingsPrivacyAction } = await import("@/app/(platform)/settings/actions");

      await updateSettingsPrivacyAction(initialState, privacyForm());

      expect(upsert.mock.calls[0]?.[0]).toMatchObject({
        arena_presence_visible: false,
        allow_friends_arena_invites: false,
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
