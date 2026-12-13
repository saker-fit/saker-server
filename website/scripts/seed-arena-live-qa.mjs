#!/usr/bin/env node

import { createClient } from "@supabase/supabase-js";

const CONFIRM_VALUE = "arena-live-qa";
const FIXTURE_TITLE = "QA Arena Endurance 20";
const FIXTURE_SEED_MARKER = "arena-live-qa";
const DEFAULT_PROJECT_REF = "yhjrpgjglzzwgzvffjmv";
const REQUIRED_ENV = [
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "QA_ARENA_A_EMAIL",
  "QA_ARENA_B_EMAIL",
];

const isDryRun = process.argv.includes("--dry-run");

const accounts = [
  {
    label: "A",
    emailEnv: "QA_ARENA_A_EMAIL",
    handle: "qa_arena_a",
    displayName: "QA Arena A",
    unitSystem: "imperial",
    weightUnit: "lbs",
    distanceUnit: "mi",
    heightUnit: "ft_in",
    temperatureUnit: "F",
  },
  {
    label: "B",
    emailEnv: "QA_ARENA_B_EMAIL",
    handle: "qa_arena_b",
    displayName: "QA Arena B",
    unitSystem: "metric",
    weightUnit: "kg",
    distanceUnit: "km",
    heightUnit: "cm",
    temperatureUnit: "C",
  },
];

function fail(message) {
  throw new Error(message);
}

function requiredEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    fail(`Missing required env ${name}`);
  }
  return value;
}

function validateEnvironment() {
  if (typeof window !== "undefined") {
    fail("This QA seed script must run in Node, never in a browser.");
  }

  if (process.env.SAKER_QA_SEED_CONFIRM !== CONFIRM_VALUE) {
    fail(`Refusing to run. Set SAKER_QA_SEED_CONFIRM=${CONFIRM_VALUE}.`);
  }

  const env = Object.fromEntries(REQUIRED_ENV.map((name) => [name, requiredEnv(name)]));
  const emails = accounts.map((account) => env[account.emailEnv].toLowerCase());
  if (new Set(emails).size !== emails.length) {
    fail("QA_ARENA_A_EMAIL and QA_ARENA_B_EMAIL must be different accounts.");
  }

  return env;
}

function projectRefFromUrl(value) {
  try {
    return new URL(value).hostname.split(".")[0] || "unknown";
  } catch {
    return "unknown";
  }
}

function redactUuid(value) {
  if (!value || value.length < 13) {
    return "redacted";
  }
  return `${value.slice(0, 8)}...${value.slice(-4)}`;
}

function isoDate(value) {
  return value.toISOString().slice(0, 10);
}

function getFixtureDate() {
  const override = process.env.QA_ARENA_WORKOUT_DATE?.trim();
  if (override) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(override)) {
      fail("QA_ARENA_WORKOUT_DATE must use YYYY-MM-DD.");
    }
    return override;
  }

  return isoDate(new Date());
}

function dayOfWeek(dateString) {
  return new Date(`${dateString}T00:00:00Z`).getUTCDay();
}

function plannedWorkoutSteps() {
  return [
    {
      stepOrder: 0,
      stepType: "warmup",
      durationValue: 300,
      targetValue: 1,
      description: "Warmup 5 min",
    },
    {
      stepOrder: 1,
      stepType: "active",
      durationValue: 600,
      targetValue: 2,
      description: "Steady 10 min",
    },
    {
      stepOrder: 2,
      stepType: "cooldown",
      durationValue: 300,
      targetValue: 1,
      description: "Cooldown 5 min",
    },
  ];
}

function buildSessionSnapshot() {
  return {
    snapshotVersion: "1",
    sessionTypeKey: "run.easy",
    sessionTypeLabel: "Cardio: Easy Run",
    workoutFormat: "cardio",
    sessionIntent: "general_fitness",
    contentType: "protocol_v1",
    contentSubtype: "easy_run",
    provenance: {
      sourceTemplateId: null,
      sourceTemplateVersionId: null,
      templateOrigin: null,
      isDetached: true,
      detachedFromTemplateVersionId: null,
    },
    display: {
      name: FIXTURE_TITLE,
      description: "Authenticated Arena beta QA fixture.",
      defaultDurationMinutes: 20,
      phase: "Base",
      tags: ["qa", "arena"],
      iconKey: "Footprints",
      accentColor: null,
      templateKind: "workout",
    },
    content: {
      steps: plannedWorkoutSteps().map((step) => ({
        id: `step-${step.stepOrder}`,
        stepOrder: step.stepOrder,
        stepType: step.stepType,
        durationType: "time",
        durationValue: step.durationValue,
        distanceUnit: null,
        targetType: "hr_zone",
        targetValue: step.targetValue,
        targetLow: null,
        targetHigh: null,
        repeatCount: null,
        repeatGroup: null,
        description: step.description,
        notes: "",
      })),
    },
  };
}

function createAdminClient(env) {
  return createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

async function expectOk(response, label) {
  if (response.error) {
    fail(`${label} failed: ${response.error.message}`);
  }
  return response.data;
}

async function findAuthUserByEmail(supabase, email) {
  const normalizedEmail = email.toLowerCase();
  const perPage = 1000;

  for (let page = 1; page <= 50; page += 1) {
    const response = await supabase.auth.admin.listUsers({ page, perPage });
    if (response.error) {
      fail(`Auth user lookup failed: ${response.error.message}`);
    }

    const users = response.data?.users ?? [];
    const user = users.find((candidate) => candidate.email?.toLowerCase() === normalizedEmail);
    if (user) {
      return user;
    }

    if (users.length < perPage) {
      return null;
    }
  }

  fail("Auth user lookup reached the page limit before finding all QA users.");
}

async function ensureAuthUser(supabase, account, email) {
  const existing = await findAuthUserByEmail(supabase, email);
  const metadata = {
    display_name: account.displayName,
    username: account.handle,
    handle: account.handle,
    saker_qa_seed: FIXTURE_SEED_MARKER,
  };

  if (!existing) {
    const created = await expectOk(
      await supabase.auth.admin.createUser({
        email,
        email_confirm: true,
        user_metadata: metadata,
      }),
      `Create auth user ${account.label}`,
    );

    return { user: created.user, created: true };
  }

  const updatePayload = {
    user_metadata: {
      ...(existing.user_metadata ?? {}),
      ...metadata,
    },
  };

  if (!existing.email_confirmed_at) {
    updatePayload.email_confirm = true;
  }

  const updated = await expectOk(
    await supabase.auth.admin.updateUserById(existing.id, updatePayload),
    `Update auth user ${account.label}`,
  );

  return { user: updated.user, created: false };
}

async function upsertAccountRows(supabase, account, userId) {
  await expectOk(
    await supabase.from("profiles").upsert(
      {
        id: userId,
        display_name: account.displayName,
      },
      { onConflict: "id" },
    ),
    `Upsert legacy profile ${account.label}`,
  );

  await expectOk(
    await supabase.from("user_profiles").upsert(
      {
        id: userId,
        username: account.handle,
        display_name: account.displayName,
        unit_system: account.unitSystem,
        timezone: "America/Phoenix",
        avatar_url: null,
        bio: "",
        is_public: false,
      },
      { onConflict: "id" },
    ),
    `Upsert user profile ${account.label}`,
  );

  await expectOk(
    await supabase.from("user_settings").upsert(
      {
        id: userId,
        user_id: userId,
        unit_system: account.unitSystem,
        weight_unit: account.weightUnit,
        distance_unit: account.distanceUnit,
        height_unit: account.heightUnit,
        temperature_unit: account.temperatureUnit,
        date_format: "YYYY-MM-DD",
        theme: "system",
        notifications_enabled: true,
      },
      { onConflict: "user_id" },
    ),
    `Upsert user settings ${account.label}`,
  );

  await expectOk(
    await supabase.from("user_privacy_settings").upsert(
      {
        user_id: userId,
        activity_visibility: "friends",
        arena_presence_visible: true,
        allow_friends_arena_invites: true,
        allow_friend_search_by_handle: true,
      },
      { onConflict: "user_id" },
    ),
    `Upsert privacy settings ${account.label}`,
  );
}

async function resetFriendState(supabase, accountAUserId, accountBUserId) {
  await expectOk(
    await supabase
      .from("user_follows")
      .delete()
      .or(
        `and(follower_id.eq.${accountAUserId},following_id.eq.${accountBUserId}),and(follower_id.eq.${accountBUserId},following_id.eq.${accountAUserId})`,
      ),
    "Reset A/B friend requests",
  );

  await expectOk(
    await supabase
      .from("user_blocks")
      .delete()
      .or(
        `and(blocker_id.eq.${accountAUserId},blocked_id.eq.${accountBUserId}),and(blocker_id.eq.${accountBUserId},blocked_id.eq.${accountAUserId})`,
      ),
    "Reset A/B blocks",
  );
}

async function ensurePlannedWorkoutFixture(supabase, ownerUserId) {
  const scheduledDate = getFixtureDate();
  const snapshot = buildSessionSnapshot();
  const payload = {
    user_id: ownerUserId,
    program_id: null,
    name: FIXTURE_TITLE,
    workout_type: "run",
    scheduled_date: scheduledDate,
    day_of_week: dayOfWeek(scheduledDate),
    sort_order: 0,
    duration_minutes: 20,
    notes: "BB-7 authenticated Arena beta fixture. Safe to reset with scripts/seed-arena-live-qa.mjs.",
    target_distance_m: null,
    target_pace_sec_per_km: null,
    target_hr_zone: 2,
    is_completed: false,
    completed_workout_id: null,
    builder_session_type_key: "run.easy",
    builder_session_type_label: "Cardio: Easy Run",
    source_template_id: null,
    source_template_version_id: null,
    session_snapshot: snapshot,
    materialization_hash: `qa:${FIXTURE_SEED_MARKER}:${scheduledDate}`,
    is_current: true,
    superseded_at: null,
    superseded_by_planned_workout_id: null,
  };

  const existingResponse = await supabase
    .from("planned_workouts")
    .select("id")
    .eq("user_id", ownerUserId)
    .eq("name", FIXTURE_TITLE)
    .eq("is_current", true)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (existingResponse.error) {
    fail(`Lookup planned workout fixture failed: ${existingResponse.error.message}`);
  }

  const existingId = existingResponse.data?.id ?? null;
  const saved = existingId
    ? await expectOk(
        await supabase
          .from("planned_workouts")
          .update(payload)
          .eq("id", existingId)
          .select("id")
          .single(),
        "Update planned workout fixture",
      )
    : await expectOk(
        await supabase
          .from("planned_workouts")
          .insert(payload)
          .select("id")
          .single(),
        "Insert planned workout fixture",
      );

  const plannedWorkoutId = saved.id;

  await expectOk(
    await supabase
      .from("planned_workout_steps")
      .delete()
      .eq("planned_workout_id", plannedWorkoutId),
    "Reset planned workout steps",
  );

  await expectOk(
    await supabase.from("planned_workout_steps").insert(
      plannedWorkoutSteps().map((step) => ({
        planned_workout_id: plannedWorkoutId,
        user_id: ownerUserId,
        step_order: step.stepOrder,
        step_type: step.stepType,
        duration_type: "time",
        duration_value: step.durationValue,
        target_type: "hr_zone",
        target_value: step.targetValue,
        target_low: null,
        target_high: null,
        repeat_count: null,
        repeat_group: null,
        description: step.description,
        notes: "BB-7 Arena live QA fixture",
      })),
    ),
    "Insert planned workout steps",
  );

  return {
    id: plannedWorkoutId,
    scheduledDate,
    action: existingId ? "updated" : "inserted",
  };
}

async function main() {
  const env = validateEnvironment();
  const projectRef = projectRefFromUrl(env.SUPABASE_URL);

  if (isDryRun) {
    console.log("Arena live QA seed dry run");
    console.log(`target_project_ref=${projectRef}`);
    console.log(`expected_project_ref=${DEFAULT_PROJECT_REF}`);
    console.log(`fixture_title=${FIXTURE_TITLE}`);
    console.log("planned_changes=auth_users,profiles,privacy,user_settings,friend_reset,planned_workout_fixture");
    return;
  }

  const supabase = createAdminClient(env);
  const seededUsers = [];

  for (const account of accounts) {
    const email = env[account.emailEnv];
    const { user, created } = await ensureAuthUser(supabase, account, email);
    if (!user?.id) {
      fail(`Auth user ${account.label} did not return an id.`);
    }

    await upsertAccountRows(supabase, account, user.id);
    seededUsers.push({ account, user, created });
  }

  await resetFriendState(supabase, seededUsers[0].user.id, seededUsers[1].user.id);
  const fixture = await ensurePlannedWorkoutFixture(supabase, seededUsers[0].user.id);

  console.log("Arena live QA seed complete");
  console.log(`target_project_ref=${projectRef}`);
  for (const seeded of seededUsers) {
    console.log(
      `account_${seeded.account.label}=user_id:${redactUuid(seeded.user.id)} action:${seeded.created ? "created" : "updated"}`,
    );
  }
  console.log("friend_state=reset");
  console.log(`planned_workout_fixture_id=${fixture.id}`);
  console.log(`planned_workout_fixture_action=${fixture.action}`);
  console.log(`planned_workout_fixture_url=/arena?workoutId=${fixture.id}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
