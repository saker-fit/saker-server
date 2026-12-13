import { beforeEach, describe, expect, it, vi } from "vitest";

type Call = { table?: string; op: string; payload?: unknown; filter?: unknown };

const { db, getSessionUser, redirectMock } = vi.hoisted(() => {
  const db = {
    calls: [] as Call[],
    profile: {} as Record<string, unknown>,
    settings: {} as Record<string, unknown>,
    takenUsernames: new Set<string>(),
    failUpdate: null as null | { code?: string; message?: string },
    failProfileUpdate: null as null | { code?: string; message?: string },
    rpcData: new Map<string, unknown>(),
    failRpc: new Set<string>(),
    client: null as unknown,
  };
  db.client = {
    from(table: string) {
      return {
        select(columns: string) {
          const chain = {
            filter: null as unknown,
            eq(column: string, value: unknown) {
              chain.filter = [column, value];
              return chain;
            },
            async maybeSingle() {
              db.calls.push({ table, op: "select", payload: columns, filter: chain.filter });
              if (table === "user_profiles" && columns === "id") {
                const [, value] = chain.filter as [string, string];
                return { data: db.takenUsernames.has(value) ? { id: "someone-else" } : null, error: null };
              }
              return { data: db.profile, error: null };
            },
            async limit() {
              db.calls.push({ table, op: "select", payload: columns });
              return { data: [db.settings], error: null };
            },
          };
          return chain;
        },
        update(payload: Record<string, unknown>) {
          return {
            async eq(column: string, value: unknown) {
              db.calls.push({ table, op: "update", payload, filter: [column, value] });
              if (db.failUpdate && "username" in payload) return { error: db.failUpdate };
              if (db.failProfileUpdate && !("username" in payload)) return { error: db.failProfileUpdate };
              Object.assign(db.profile, payload);
              return { error: null };
            },
          };
        },
        async upsert(payload: Record<string, unknown>, options: unknown) {
          db.calls.push({ table, op: "upsert", payload, filter: options });
          Object.assign(db.settings, payload);
          return { error: null };
        },
      };
    },
    async rpc(name: string, args: unknown) {
      db.calls.push({ op: `rpc:${name}`, payload: args });
      if (db.failRpc.has(name)) throw new Error("rpc unavailable");
      if (db.rpcData.has(name)) return { data: db.rpcData.get(name), error: null };
      // Like production: taken by someone else means unavailable.
      if (name === "is_username_available") {
        return { data: !db.takenUsernames.has((args as { p_username: string }).p_username), error: null };
      }
      return { data: null, error: null };
    },
  };
  return {
    db,
    getSessionUser: vi.fn(),
    redirectMock: vi.fn((url: string) => {
      throw new Error(`redirect:${url}`);
    }),
  };
});

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: redirectMock }));
vi.mock("@/lib/auth/session", () => ({ getSessionUser }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => db.client }));

import {
  checkUsernameAvailability,
  completeOnboarding,
  saveAboutStep,
  saveModulesStep,
  savePrivacyStep,
  saveProfileStep,
} from "@/app/onboarding/actions";

const USER = "11111111-1111-4111-8111-111111111111";
const empty = { message: "" };

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}
const updates = () => db.calls.filter((call) => call.op === "update").map((call) => call.payload as Record<string, unknown>);

describe("onboarding steps", () => {
  beforeEach(() => {
    db.calls = [];
    db.profile = { display_name: null, username: null, timezone: "America/New_York", unit_system: "imperial", language: "en" };
    db.settings = { social_enabled: true };
    db.takenUsernames = new Set(["taken_name"]);
    db.failUpdate = null;
    db.failProfileUpdate = null;
    db.rpcData = new Map();
    db.failRpc = new Set();
    redirectMock.mockClear();
    getSessionUser.mockReset().mockResolvedValue({ id: USER, email: "a@example.invalid" });
  });

  it("requires a display name and goes on to the module choices", async () => {
    expect(await saveProfileStep(empty, form({ display_name: "  " }))).toEqual({
      message: "Enter the name people will see.",
      field: "display_name",
    });
    await expect(saveProfileStep(empty, form({ display_name: "Ada", next: "/calendar" }))).rejects.toThrow(
      "redirect:/onboarding?step=modules&next=%2Fcalendar",
    );
    expect(updates()[0]).toMatchObject({ display_name: "Ada" });
  });

  it("saves the units chosen on step 1, and the browser's time zone and language only over column defaults", async () => {
    await expect(
      saveProfileStep(empty, form({ display_name: "Ada", unit_system: "metric", device_timezone: "Europe/Berlin", device_language: "de" })),
    ).rejects.toThrow("redirect:");
    expect(updates()[0]).toEqual({ display_name: "Ada", unit_system: "metric", timezone: "Europe/Berlin", language: "de" });

    db.calls = [];
    db.profile = { display_name: "Ada", timezone: "Asia/Tokyo", unit_system: "metric", language: "fr" };
    await expect(
      saveProfileStep(empty, form({ display_name: "Ada", unit_system: "imperial", device_timezone: "Not/AZone", device_language: "de" })),
    ).rejects.toThrow("redirect:");
    expect(updates()[0]).toEqual({ display_name: "Ada", unit_system: "imperial" });
  });

  it("checks and saves an optional username, and never changes one already set", async () => {
    expect(await saveProfileStep(empty, form({ display_name: "Ada", username: "Bad Name" }))).toMatchObject({ field: "username" });
    expect(await saveProfileStep(empty, form({ display_name: "Ada", username: "taken_name" }))).toEqual({
      message: "Username already taken.",
      field: "username",
    });
    await expect(saveProfileStep(empty, form({ display_name: "Ada", username: "Ada_Runs" }))).rejects.toThrow("redirect:");
    expect(updates().at(-1)).toEqual({ username: "ada_runs" });

    db.calls = [];
    db.profile = { display_name: "Ada", username: "ada_runs" };
    await expect(saveProfileStep(empty, form({ display_name: "Ada", username: "other_name" }))).rejects.toThrow("redirect:");
    expect(updates().some((payload) => "username" in payload)).toBe(false);
  });

  it("keeps the step open when the username loses a race", async () => {
    db.failUpdate = { code: "23505", message: "duplicate key" };
    expect(await saveProfileStep(empty, form({ display_name: "Ada", username: "fresh_name" }))).toEqual({
      message: "Username already taken.",
      field: "username",
    });
  });

  it("reports username availability from the database's answer", async () => {
    // The database sees private accounts that a table read cannot, and treats
    // the caller's own current username as available.
    db.rpcData.set("is_username_available", true);
    expect(await checkUsernameAvailability("Fresh_Name")).toBe("available");
    expect(db.calls).toContainEqual({ op: "rpc:is_username_available", payload: { p_username: "fresh_name" } });
    db.rpcData.set("is_username_available", false);
    expect(await checkUsernameAvailability("hidden_name")).toBe("taken");
    expect(await checkUsernameAvailability("x")).toBe("invalid");
    getSessionUser.mockResolvedValue(null);
    expect(await checkUsernameAvailability("fresh_name")).toBe("unknown");
  });

  it("says unknown, not available, when the database gives no answer", async () => {
    // No yes/no answer.
    db.rpcData.set("is_username_available", null);
    expect(await checkUsernameAvailability("taken_name")).toBe("unknown");
    db.failRpc.add("is_username_available");
    expect(await checkUsernameAvailability("fresh_name")).toBe("unknown");
    // No table read stands in for it: that read cannot see private accounts.
    expect(db.calls.some((call) => call.op === "select")).toBe(false);
  });

  it("says why when the database refuses a display name or a date of birth", async () => {
    db.failProfileUpdate = { code: "P0001", message: "Entry contains prohibited language." };
    expect(await saveProfileStep(empty, form({ display_name: "Ada" }))).toEqual({
      message: "Your name or bio contains language that isn’t allowed here. Change it and save again.",
      field: "display_name",
    });
    db.failProfileUpdate = { code: "23514", message: "You must be at least 13 years old to use Saker." };
    expect(await saveAboutStep(empty, form({ date_of_birth: "1990-01-02" }))).toEqual({
      message: "Saker is for people 13 and older.",
      field: "date_of_birth",
    });
    // Any other failure keeps the general message.
    db.failProfileUpdate = { code: "XX000", message: "boom" };
    expect((await saveAboutStep(empty, form({ date_of_birth: "1990-01-02" }))).message).toMatch(/Could not save setup/);
  });

  it("saves module switches to user_settings and skips Privacy when Social is off", async () => {
    await expect(saveModulesStep(empty, form({ food: "on", next: "/dashboard" }))).rejects.toThrow(
      "redirect:/onboarding?step=about&next=%2Fdashboard",
    );
    const upsert = db.calls.find((call) => call.op === "upsert");
    expect(upsert?.table).toBe("user_settings");
    expect(upsert?.payload).toEqual({
      id: USER,
      user_id: USER,
      nutrition_module_enabled: true,
      food_logging_enabled: true,
      hydration_logging_enabled: false,
      fasting_enabled: false,
      social_enabled: false,
    });
    expect(upsert?.filter).toEqual({ onConflict: "user_id" });
  });

  it("Skip turns every module on, as in the app", async () => {
    await expect(saveModulesStep(empty, form({ intent: "skip" }))).rejects.toThrow("redirect:/onboarding?step=privacy");
    expect(db.calls.find((call) => call.op === "upsert")?.payload).toMatchObject({
      food_logging_enabled: true,
      hydration_logging_enabled: true,
      fasting_enabled: true,
      social_enabled: true,
    });
  });

  it("writes the privacy preset, daily recap and level sharing", async () => {
    await expect(savePrivacyStep(empty, form({ preset: "private", daily_recap: "on" }))).rejects.toThrow(
      "redirect:/onboarding?step=about",
    );
    expect(db.calls.find((call) => call.op === "rpc:update_privacy_settings")?.payload).toEqual({
      new_settings: { show_workouts: "nobody", show_routines: "nobody", show_nutrition: "nobody", show_sleep: "nobody", allow_compare: "nobody" },
    });
    expect(updates()).toContainEqual({ is_public: false, show_hardware: "private" });
    expect(db.calls.find((call) => call.op === "upsert")?.payload).toMatchObject({ daily_recap_post_enabled: true });
    expect(db.calls.find((call) => call.op === "rpc:set_progression_sharing")?.payload).toEqual({ p_enabled: false });
  });

  it("does not let an unavailable Saker Level block privacy", async () => {
    db.failRpc.add("set_progression_sharing");
    await expect(savePrivacyStep(empty, form({ preset: "public" }))).rejects.toThrow("redirect:/onboarding?step=about");
    expect(updates()).toContainEqual({ is_public: true, show_hardware: "public" });
  });

  it("refuses birth dates under 13 with the app's wording", async () => {
    // A few days ago, so it is in the past in every time zone (the app checks
    // dates in the profile's zone, which can be a day behind UTC).
    const recentBirthDate = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
    expect(await saveAboutStep(empty, form({ date_of_birth: recentBirthDate }))).toEqual({
      message: "Saker is for people 13 and older.",
      field: "date_of_birth",
    });
    expect(updates()).toEqual([]);
  });

  it("saves body details in the profile's units and the 220 − age estimate", async () => {
    const year = new Date().getUTCFullYear() - 30;
    await expect(
      saveAboutStep(empty, form({ unit_system: "metric", date_of_birth: `${year}-01-01`, sex: "intersex", height_ft: "5", height_in: "10", height_cm: "999", activity: "moderate" })),
    ).rejects.toThrow("redirect:/onboarding?step=finish");
    expect(updates()[0]).toEqual({
      date_of_birth: `${year}-01-01`,
      sex: "intersex",
      baseline_activity_tier: "moderate",
      height_cm: 177.8,
      max_heart_rate_bpm: 190,
    });
  });

  it("checks height and max heart rate bounds, and Skip for now saves nothing", async () => {
    db.profile.unit_system = "metric";
    expect((await saveAboutStep(empty, form({ height_cm: "90" }))).field).toBe("height");
    expect((await saveAboutStep(empty, form({ max_heart_rate: "300" }))).field).toBe("max_heart_rate");
    await expect(saveAboutStep(empty, form({}))).rejects.toThrow("redirect:/onboarding?step=finish");
    await expect(saveAboutStep(empty, form({ intent: "skip", height_cm: "90" }))).rejects.toThrow("redirect:/onboarding?step=finish");
    expect(updates()).toEqual([]);
  });

  it("finishes: saves training times and location, marks setup complete, then shows the done screen", async () => {
    await expect(
      completeOnboarding(
        empty,
        form({ timezone: "Europe/Berlin", location: "Berlin", training_start: "07:30", training_end_mode: "custom", training_end: "20:00", next: "/calendar" }),
      ),
    ).rejects.toThrow("redirect:/onboarding?done=1&next=%2Fcalendar");
    expect(updates()[0]).toEqual({ timezone: "Europe/Berlin", location: "Berlin", training_window_start: "07:30:00", training_window_end: "20:00:00" });
    expect(Object.keys(updates()[1])).toEqual(["onboarding_completed_at"]);
  });

  it("keeps sunset as no fixed end and rejects an end before the start", async () => {
    await expect(completeOnboarding(empty, form({ timezone: "UTC", training_start: "06:00", training_end_mode: "sunset" }))).rejects.toThrow("redirect:/onboarding?done=1&next=%2Fdashboard");
    expect(updates()[0]).toMatchObject({ training_window_end: null, location: null });
    db.calls = [];
    expect(
      await completeOnboarding(empty, form({ timezone: "UTC", training_start: "18:00", training_end_mode: "custom", training_end: "07:00" })),
    ).toEqual({ message: "Latest must be after earliest.", field: "training_end" });
    expect(await completeOnboarding(empty, form({ timezone: "Mars/Base" }))).toMatchObject({ field: "timezone" });
    expect(updates()).toEqual([]);
  });

  it("asks to sign in again without a session, and never redirects off-site", async () => {
    getSessionUser.mockResolvedValue(null);
    expect((await saveModulesStep(empty, form({}))).message).toMatch(/Sign in again/);
    getSessionUser.mockResolvedValue({ id: USER });
    await expect(completeOnboarding(empty, form({ timezone: "UTC", next: "//evil.example" }))).rejects.toThrow(
      "redirect:/onboarding?done=1&next=%2Fdashboard",
    );
  });
});
