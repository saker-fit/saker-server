// Payloads shaped like docs/PROGRESSION_CLIENT_CONTRACT.md (schema_version 1) in the app repo.

export const readySummary = {
  schema_version: 1,
  status: "ready",
  queued: false,
  rule_version: 1,
  total_xp: 199,
  xp: 199,
  level: 2,
  level_start_xp: 100,
  next_level_xp: 300,
  xp_into_level: 99,
  xp_to_next_level: 101,
  level_progress: 0.495,
  title: "Eyas",
  title_key: "eyas",
  tracks: {
    run: { xp: 139, level: 2, level_start_xp: 100, next_level_xp: 300, xp_into_level: 39, xp_to_next_level: 161, level_progress: 0.195 },
    ride: { xp: 0, level: 1, level_start_xp: 0, next_level_xp: 100, xp_into_level: 0, xp_to_next_level: 100, level_progress: 0 },
    strength: { xp: 0, level: 1, level_start_xp: 0, next_level_xp: 100, xp_into_level: 0, xp_to_next_level: 100, level_progress: 0 },
    move: { xp: 10, level: 1, level_start_xp: 0, next_level_xp: 100, xp_into_level: 10, xp_to_next_level: 90, level_progress: 0.1 },
  },
  general_xp: 50,
  ranked_xp_week: 111,
  ranked_xp_30d: 111,
  this_week: {
    week_start: "2026-11-09",
    xp: 199,
    ranked_xp: 111,
    active_days: 3,
    by_track: { run: 139, ride: 0, strength: 0, move: 10, general: 50 },
    by_source: { activity: 124, badge_tier: 25, passport_event: 0, personal_record: 0, weekly_consistency: 50, planned_workout: 0 },
  },
  consistency: { current_week_met: true, streak_weeks: 1, rest_passes_used: 0, min_active_days: 3 },
  badges: { earned_tiers: 1, total_tiers: 55 },
  next_badges: [
    { badge_key: "run_10k", badge_name: "10K", tier_index: 0, title: "10K Finisher", rarity: "uncommon", threshold: 10000, unit: "meters", value: 8400, progress: 0.84, xp: 50 },
  ],
  recent_events: [],
  first_computed_at: "2026-11-11T17:49:06.218596+00:00",
  updated_at: "2026-11-11T17:49:06.218596+00:00",
  last_computed_at: "2026-11-11T17:49:06.218596+00:00",
  some_future_key: { ignored: true },
};

export const activityEvent = {
  id: 1229,
  source_kind: "activity",
  source_ref: "health_activity:4711",
  track: "run",
  xp: 101,
  ranked: true,
  evidence_class: "device",
  occurred_at: "2026-11-11T12:49:00+00:00",
  local_day: "2026-11-11",
  rule_version: 1,
  title: "Run",
  details: {
    title: "Run", sport: "run", source_type: "health_activity", source_id: "4711",
    distance_m: 8400.0, duration_s: 2700, base_xp: 84.0, hr_bonus: 0.2, multiplier: 1.0,
    input_hash: "abc",
  },
};

export const overlapEvent = {
  id: 1228,
  source_kind: "activity",
  source_ref: "workout:99",
  track: "move",
  xp: 0,
  ranked: false,
  evidence_class: "manual",
  occurred_at: "2026-11-11T12:30:00+00:00",
  local_day: "2026-11-11",
  rule_version: 1,
  title: "Walk",
  details: { sport: "walk", duration_s: 1800, zero_reason: "overlap", overlapped_by: "health_activity:4711" },
};

export const badgeEvent = {
  id: 1200,
  source_kind: "badge_tier",
  source_ref: "run_5k:0",
  track: "run",
  xp: 25,
  ranked: false,
  evidence_class: null,
  occurred_at: "2026-11-10T08:00:00+00:00",
  local_day: "2026-11-10",
  rule_version: 1,
  title: "5K Finisher",
  details: { title: "5K Finisher", badge_key: "run_5k", badge_name: "5K", tier_index: 0, rarity: "common" },
};

export const eventsPage = {
  schema_version: 1,
  events: [activityEvent, badgeEvent],
  next_cursor: { before_occurred_at: "2026-11-10T08:00:00+00:00", before_id: 1200 },
};

export const badgesPayload = {
  schema_version: 1,
  criteria_version: 2,
  badges: [
    {
      key: "run_5k", name: "5K", description: "Complete a single run of at least 5 km.",
      category: "running", unit: "meters", icon_name: "run", tier_index: 0,
      tiers: [
        { tier_index: 0, title: "5K Finisher", label: "5K", rarity: "common", threshold: 5000, xp: 25, earned: true, earned_at: "2026-11-11T17:49:06+00:00", achieved_on: null },
        { tier_index: 1, title: "Sub-30 5K", label: "Sub-30", rarity: "uncommon", threshold: 1800, xp: 50, earned: false, earned_at: null, achieved_on: null },
      ],
    },
    {
      key: "lift_total", name: "Iron Total", description: "Lift a big total.",
      category: "strength", unit: "kilograms", icon_name: "strength", tier_index: -1,
      tiers: [
        { tier_index: 0, title: "300 Club", label: "300", rarity: "rare", threshold: 300, xp: 100, earned: false, earned_at: null, achieved_on: null },
      ],
    },
  ],
};

/** get_my_badges from a server with the badge collection (criteria version 3). */
export const badgesV3Payload = {
  schema_version: 1,
  criteria_version: 3,
  badges: [
    ...badgesPayload.badges,
    {
      key: "run_speed_5k", name: "5K Speed", description: "Your fastest device-recorded 5K.",
      category: "running", unit: "seconds", icon_name: "timer", tier_index: 2,
      kind: "progressive", evidence_policy: "device_only", xp_policy: "half", visibility: "public",
      lower_is_better: true, criteria_version: 3, value: 1490,
      tiers: [
        { tier_index: 0, title: "Sub-35 5K", label: "35", rarity: "common", threshold: 2100, xp: 12, earned: true, earned_at: "2026-11-20T07:30:00+00:00", achieved_on: null },
        { tier_index: 1, title: "Sub-30 5K", label: "30", rarity: "uncommon", threshold: 1800, xp: 25, earned: true, earned_at: "2026-11-20T07:30:00+00:00", achieved_on: null },
        { tier_index: 2, title: "Sub-25 5K", label: "25", rarity: "rare", threshold: 1500, xp: 50, earned: true, earned_at: "2026-11-20T07:30:00+00:00", achieved_on: null },
        { tier_index: 3, title: "Sub-21 5K", label: "21", rarity: "epic", threshold: 1260, xp: 125, earned: false, earned_at: null, achieved_on: null },
      ],
    },
    {
      key: "nut_journal_streak", name: "Food Journal", description: "Days in a row with 3 or more food entries.",
      category: "nutrition", unit: "days", icon_name: "food", tier_index: 0,
      kind: "progressive", evidence_policy: "any", xp_policy: "none", visibility: "private",
      lower_is_better: false, criteria_version: 3, value: 9,
      tiers: [
        { tier_index: 0, title: "7 Day Food Journal", label: "7", rarity: "common", threshold: 7, xp: 0, earned: true, earned_at: "2026-10-08T00:00:00+00:00", achieved_on: null },
        { tier_index: 1, title: "30 Day Food Journal", label: "30", rarity: "uncommon", threshold: 30, xp: 0, earned: false, earned_at: null, achieved_on: null },
      ],
    },
    {
      key: "hid_leap_day", name: "Hidden badge", description: "Once every four years.",
      category: "fun", unit: "count", icon_name: "calendar", tier_index: -1,
      kind: "hidden", evidence_policy: "device_only", xp_policy: "none", visibility: "public",
      lower_is_better: false, criteria_version: 3, hidden: true, hint: "Once every four years.",
      tiers: [
        { tier_index: 0, title: "???", label: "?", rarity: "epic", threshold: 1, xp: 0, earned: false, earned_at: null, achieved_on: null },
      ],
    },
  ],
};

export const rulesPayload = {
  schema_version: 1,
  rule_version: 1,
  activated_at: "2026-11-11T00:00:00+00:00",
  config: {
    rule_version: 1,
    curve: { kind: "arithmetic", step_xp: 100 },
    titles: [
      { min_level: 1, key: "eyas", title: "Eyas" },
      { min_level: 10, key: "brancher", title: "Brancher" },
      { min_level: 20, key: "passager", title: "Passager" },
      { min_level: 35, key: "haggard", title: "Haggard" },
      { min_level: 50, key: "gyr", title: "Gyr" },
      { min_level: 75, key: "saker", title: "Saker" },
    ],
    tracks: ["run", "ride", "strength", "move"],
    effort: {
      run_xp_per_km: 10, ride_xp_per_km: 3, swim_xp_per_km: 40, walk_xp_per_km: 4,
      walk_min_seconds: 1200, walk_no_distance_xp_per_min: 0.4, cardio_xp_per_min: 1.3,
      cardio_cap_seconds: 5400, strength_xp_per_set: 5, strength_set_cap: 24,
      strength_seconds_per_set: 90, hr_bonus_max: 0.3,
    },
    evidence_multiplier: { verified: 1.0, device: 1.0, saker_recorded: 1.0, edited: 0.5, manual: 0.25 },
    manual_daily_cap_xp: 50,
    daily_effort_cap_xp: 1000,
    overlap_min_fraction: 0.5,
    milestones: {
      badge_tier_xp: { common: 25, uncommon: 50, rare: 100, epic: 250, legendary: 500 },
      passport_matched: { floor_xp: 50, per_day: 1, per_month: 8, official_events_only: true },
      passport_claimed: { xp: 25, per_month: 2 },
      personal_record: { xp: 30, per_track_per_week: 3, evidence: ["verified", "device", "saker_recorded"] },
      weekly_consistency: { xp: 50, min_active_days: 3, rest_pass_every_weeks: 8 },
      planned_workout: { xp: 10, per_day: 1 },
    },
  },
};

export const missingFunction = {
  code: "PGRST202",
  message: "Could not find the function public.get_my_progression(p_recent_limit) in the schema cache",
  details: "Searched for the function public.get_my_progression with parameter p_recent_limit",
  hint: null,
};

type RpcHandler = (args: Record<string, unknown> | undefined) => unknown;

/** A fake Supabase client: `rpc` answers from handlers; unknown names are "missing". */
export function fakeProgressionClient(handlers: Record<string, RpcHandler | { data?: unknown; error?: unknown; status?: number }>) {
  const calls: Array<{ name: string; args: Record<string, unknown> | undefined }> = [];
  return {
    calls,
    rpc: async (name: string, args?: Record<string, unknown>) => {
      calls.push({ name, args });
      const handler = handlers[name];
      if (handler == null) return { data: null, error: missingFunction, status: 404 };
      if (typeof handler === "function") return handler(args);
      return { data: handler.data ?? null, error: handler.error ?? null, status: handler.status ?? 200 };
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          limit: async () => ({ data: [], error: null }),
        }),
      }),
    }),
  };
}

export const allReady = {
  get_my_progression: { data: readySummary },
  get_my_xp_events: { data: eventsPage },
  get_my_badges: { data: badgesPayload },
  get_progression_rules: { data: rulesPayload },
};
