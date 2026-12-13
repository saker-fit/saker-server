import { describe, expect, it } from "vitest";

import { loadSettingsData } from "@/lib/settings/settings-data";

type FakeRow = Record<string, any>;

class FakeQuery {
  private filters: Array<{ column: string; value: any }> = [];

  constructor(
    private readonly client: FakeSupabase,
    private readonly table: string,
  ) {}

  select() {
    return this;
  }

  eq(column: string, value: any) {
    this.filters.push({ column, value });
    return this;
  }

  maybeSingle() {
    const error = this.client.errors[this.table];
    if (error) {
      return Promise.resolve({ data: null, error });
    }

    const row = this.client.getTable(this.table).find((candidate) =>
      this.filters.every((filter) => candidate[filter.column] === filter.value),
    );

    return Promise.resolve({ data: row ? { ...row } : null, error: null });
  }
}

class FakeSupabase {
  readonly errors: Record<string, Error> = {};
  readonly rpcCalls: Array<{ functionName: string; args?: Record<string, unknown> }> = [];
  private readonly rpcResults: Record<string, { data?: FakeRow[] | null; error?: Error | null }>;
  private readonly tables: Record<string, FakeRow[]>;

  constructor(
    seed: Partial<Record<string, FakeRow[]>>,
    rpcResults: Record<string, { data?: FakeRow[] | null; error?: Error | null }> = {},
  ) {
    this.tables = {
      user_profiles: seed.user_profiles ?? [],
      user_settings: seed.user_settings ?? [],
      user_privacy_settings: seed.user_privacy_settings ?? [],
    };
    this.rpcResults = rpcResults;
  }

  from(table: string) {
    return new FakeQuery(this, table);
  }

  rpc(functionName: string, args?: Record<string, unknown>) {
    this.rpcCalls.push({ functionName, args });
    const result = this.rpcResults[functionName];
    return Promise.resolve({
      data: result?.data ?? [],
      error: result?.error ?? null,
    });
  }

  getTable(table: string) {
    return this.tables[table] ?? [];
  }
}

const user = {
  id: "user-1",
  email: "athlete@saker.fit",
  email_confirmed_at: "2026-05-01T00:00:00.000Z",
  created_at: "2026-04-01T00:00:00.000Z",
  last_sign_in_at: "2026-05-20T12:00:00.000Z",
  user_metadata: { full_name: "Test Athlete" },
} as any;

describe("settings data", () => {
  it("returns private defaults when settings rows are absent", async () => {
    const data = await loadSettingsData({
      user,
      client: new FakeSupabase({}),
    });

    expect(data.account.email).toBe("athlete@saker.fit");
    expect(data.account.createdAtLabel).toBe("Apr 1, 2026");
    expect(data.account.lastSignInAtLabel).toBe("May 20, 2026");
    expect(data.profile.displayName).toBe("Test Athlete");
    expect(data.profile.isPublic).toBe(false);
    expect(data.profile.heightCm).toBeNull();
    expect(data.profile.manualContext.goals).toBe("");
    expect(data.preferences.timezone).toBe("UTC");
    expect(data.preferences.unitSystem).toBe("imperial");
    expect(data.preferences.preferredEffortMode).toBe("none");
    expect(data.privacy).toEqual({
      activityVisibility: "private",
      athleteStatsVisibility: "private",
      shareAttributeRatings: false,
      shareRunPerformances: false,
      shareLiftNumbers: false,
      shareBodyweight: false,
      shareHeartRate: false,
      shareTrainingHistory: false,
      arenaPresenceVisible: false,
      allowFriendsArenaInvites: false,
      allowFriendSearchByHandle: false,
    });
    expect(data.connections.incomingRequests).toEqual([]);
  });

  it("loads persisted profile, preferences, privacy, and social summaries", async () => {
    const client = new FakeSupabase(
      {
        user_profiles: [
          {
            id: "user-1",
            display_name: "Phoenix Athlete",
            username: "phoenix",
            bio: "Runner",
            avatar_url: "https://example.test/avatar.webp",
            is_public: true,
            timezone: "America/Phoenix",
            unit_system: "metric",
            sex: "prefer_not_to_say",
            date_of_birth: "1990-01-02",
            location: "Phoenix",
            height_cm: 183,
            manual_goals: "Run faster.",
            manual_injuries_limitations: "Achilles caution.",
            manual_training_schedule_constraints: "Weekday mornings.",
            manual_equipment_constraints: "Dumbbells only on travel.",
            manual_coach_notes: "Watch fatigue.",
            manual_experience_level: "intermediate",
          },
        ],
        user_settings: [
          {
            user_id: "user-1",
            unit_system: "metric",
            weight_unit: "kg",
            distance_unit: "km",
            height_unit: "cm",
            temperature_unit: "C",
            date_format: "MM/DD/YYYY",
            theme: "dark",
            notifications_enabled: false,
            preferred_effort_mode: "rpe",
          },
        ],
        user_privacy_settings: [
          {
            user_id: "user-1",
            activity_visibility: "friends",
            arena_presence_visible: true,
            allow_friends_arena_invites: true,
            allow_friend_search_by_handle: true,
          },
        ],
      },
      {
        list_incoming_friend_requests: {
          data: [{ request_id: "request-1", user_id: "user-2", username: "riley", requested_at: "2026-05-19" }],
        },
        list_outgoing_friend_requests: {
          data: [{ request_id: "request-2", user_id: "user-3", display_name: "Outgoing", requested_at: "2026-05-18" }],
        },
        list_friends: {
          data: [{ follow_id: "follow-2", user_id: "user-4", display_name: "Friend", friended_at: "2026-05-17" }],
        },
        list_blocked_users: {
          data: [{ user_id: "user-5", username: "blocked", blocked_at: "2026-05-16" }],
        },
      },
    );

    const data = await loadSettingsData({ user, client });

    expect(data.profile).toEqual({
      displayName: "Phoenix Athlete",
      username: "phoenix",
      bio: "Runner",
      avatarUrl: "https://example.test/avatar.webp",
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
    });
    expect(data.preferences).toEqual({
      timezone: "America/Phoenix",
      unitSystem: "metric",
      weightUnit: "kg",
      distanceUnit: "km",
      heightUnit: "cm",
      temperatureUnit: "C",
      dateFormat: "MM/DD/YYYY",
      theme: "dark",
      notificationsEnabled: false,
      preferredEffortMode: "rpe",
    });
    expect(data.account.createdAtLabel).toBe("Mar 31, 2026");
    expect(data.account.lastSignInAtLabel).toBe("May 20, 2026");
    expect(data.privacy.activityVisibility).toBe("friends");
    expect(data.privacy.arenaPresenceVisible).toBe(true);
    expect(data.privacy.allowFriendsArenaInvites).toBe(true);
    expect(data.privacy.allowFriendSearchByHandle).toBe(true);
    expect(data.connections.incomingRequests[0]?.displayName).toBe("riley");
    expect(data.connections.outgoingRequests[0]?.displayName).toBe("Outgoing");
    expect(data.connections.friends[0]?.displayName).toBe("Friend");
    expect(data.connections.blockedUsers[0]?.displayName).toBe("blocked");
    expect(client.rpcCalls.map((call) => call.functionName)).toEqual([
      "list_incoming_friend_requests",
      "list_outgoing_friend_requests",
      "list_friends",
      "list_blocked_users",
    ]);
  });

  it("keeps social summaries empty when RPCs fail", async () => {
    const data = await loadSettingsData({
      user,
      client: new FakeSupabase(
        {},
        {
          list_incoming_friend_requests: { error: new Error("rpc unavailable") },
          list_outgoing_friend_requests: { error: new Error("rpc unavailable") },
          list_friends: { error: new Error("rpc unavailable") },
          list_blocked_users: { error: new Error("rpc unavailable") },
        },
      ),
    });

    expect(data.connections).toEqual({
      incomingRequests: [],
      outgoingRequests: [],
      friends: [],
      blockedUsers: [],
    });
  });
});
