import http from "node:http";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appPort = process.env.HYDRATION_APP_PORT || "3100";
const nextPort = process.env.HYDRATION_NEXT_PORT || String(Number(appPort) + 1);
const supabaseHost = "127.0.0.1";
const supabasePort = process.env.HYDRATION_SUPABASE_PORT || "3998";
const supabaseOrigin = `http://${supabaseHost}:${supabasePort}`;
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nextBin = path.join(
  repoRoot,
  "node_modules",
  "next",
  "dist",
  "bin",
  "next",
);

const fixtureUser = {
  id: "00000000-0000-4000-8000-000000000001",
  aud: "authenticated",
  role: "authenticated",
  email: "hydration@example.test",
  email_confirmed_at: "2026-05-25T01:30:00.000Z",
  created_at: "2026-05-25T01:30:00.000Z",
  last_sign_in_at: "2026-05-25T01:45:00.000Z",
  user_metadata: { full_name: "Hydration Tester" },
};

const profileRow = {
  display_name: "Hydration Tester",
  username: "hydra",
  bio: "",
  avatar_url: null,
  is_public: false,
  timezone: "UTC",
  unit_system: "imperial",
  sex: null,
  date_of_birth: null,
  location: "",
  // An established account: first-run setup is done, so app pages aren't
  // redirected to /onboarding.
  onboarding_completed_at: "2026-05-25T01:40:00.000Z",
};

const settingsRow = {
  unit_system: "imperial",
  weight_unit: "lbs",
  distance_unit: "mi",
  height_unit: "ft_in",
  temperature_unit: "F",
  date_format: "YYYY-MM-DD",
  theme: "system",
  notifications_enabled: true,
};

const privacyRow = {
  activity_visibility: "private",
  arena_presence_visible: false,
  allow_friends_arena_invites: false,
  allow_friend_search_by_handle: false,
};

// Rows for the Body page: 60 days of weight, food, expenditure and recovery,
// generated from today so the page always has a full range to draw.
const DAY_MS = 86_400_000;
const fixtureDay = (daysAgo) => new Date(Date.now() - daysAgo * DAY_MS).toISOString().slice(0, 10);
const bodyRows = {
  "/rest/v1/weight_logs": Array.from({ length: 30 }, (_, i) => ({
    id: i + 1,
    weight_kg: 82 - (29 - i) * -0.04 + ((i * 7) % 5) * 0.12,
    logged_at: fixtureDay(i * 2) + "T07:00:00.000Z",
    log_source: "manual",
  })),
  "/rest/v1/food_logs": Array.from({ length: 50 }, (_, i) => ({
    id: i + 1,
    food_name: "Fixture meal " + (i % 6),
    quantity: 1,
    quantity_unit: "serving",
    log_source: "manual",
    logged_at: fixtureDay(i) + "T12:00:00.000Z",
    calories: 2300 + ((i * 37) % 9) * 70,
    protein_g: 165 + ((i * 3) % 7) * 4,
    carbs_g: 250 + ((i * 5) % 8) * 9,
    fat_g: 68 + ((i * 2) % 6) * 3,
  })),
  "/rest/v1/tdee_history": Array.from({ length: 8 }, (_, i) => ({
    id: "tdee-" + i,
    measured_date: fixtureDay(i * 7),
    tdee_kcal: 2850 + ((i * 3) % 4) * 25,
    trend_weight_kg: 82.9 + i * 0.28,
    confidence_label: i < 3 ? "high" : "medium",
  })),
  "/rest/v1/health_daily_summaries": Array.from({ length: 60 }, (_, i) => ({
    id: i + 1,
    summary_date: fixtureDay(i),
    steps: 7000 + ((i * 11) % 9) * 600,
    resting_hr: 52 + ((i * 5) % 6),
    sleep_seconds: Math.round((6.6 + ((i * 3) % 7) * 0.25) * 3600),
    hrv_rmssd: 54 + ((i * 7) % 9) * 2,
  })),
};

// Rows for the Strength pages: 14 logged workouts over 12 weeks, alternating an
// upper and a lower day, each lift a little heavier than the time before. The
// fixture ignores filters, so every table is returned whole; keep the exercise
// rows under 100 so one page of IDs covers them.
const strengthLibrary = [
  { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1", canonical_name: "Bench Press", equipment: "Barbell", primary_muscle: "Chest", secondary_muscles: ["Triceps"], day: "upper", startKg: 80, stepKg: 1.25, reps: 5 },
  { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2", canonical_name: "Barbell Row", equipment: "Barbell", primary_muscle: "Upper Back", secondary_muscles: ["Lats"], day: "upper", startKg: 70, stepKg: 1.25, reps: 8 },
  { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3", canonical_name: "Pull-Up", equipment: "Bodyweight", primary_muscle: "Lats", secondary_muscles: ["Biceps"], day: "upper", startKg: 0, stepKg: 0, reps: 7 },
  { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4", canonical_name: "Back Squat", equipment: "Barbell", primary_muscle: "Quads", secondary_muscles: ["Glutes"], day: "lower", startKg: 110, stepKg: 2.5, reps: 5 },
  { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5", canonical_name: "Romanian Deadlift", equipment: "Barbell", primary_muscle: "Hamstrings", secondary_muscles: ["Glutes"], day: "lower", startKg: 100, stepKg: 2.5, reps: 8 },
  { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6", canonical_name: "Plank", equipment: "Bodyweight", primary_muscle: "Abs", secondary_muscles: [], day: "lower", startKg: 0, stepKg: 0, reps: 0 },
];
const strengthRows = { workouts: [], workout_exercises: [], exercise_sets: [] };
for (let index = 0; index < 14; index++) {
  const day = index % 2 === 0 ? "upper" : "lower";
  const turn = Math.floor(index / 2); // how many times this day has been done before
  const workoutId = 500 + index;
  const loggedAt = fixtureDay((13 - index) * 6 + 1) + "T17:30:00.000Z";
  strengthRows.workouts.push({
    id: workoutId,
    planned_workout_id: null,
    name: day === "upper" ? "Upper body" : "Lower body",
    workout_date: loggedAt.slice(0, 10),
    duration_seconds: 3000 + ((index * 7) % 5) * 240,
    notes: index === 13 ? "Bar speed was good today." : "",
    logged_at: loggedAt,
    average_hr: index % 3 === 2 ? null : 112 + ((index * 5) % 9),
    max_hr: index % 3 === 2 ? null : 148 + ((index * 3) % 11),
  });
  strengthLibrary.filter((exercise) => exercise.day === day).forEach((exercise, order) => {
    const exerciseRowId = workoutId * 10 + order;
    strengthRows.workout_exercises.push({ id: exerciseRowId, workout_id: workoutId, exercise_id: exercise.id, user_exercise_id: null, order_index: order, notes: "" });
    const weight = exercise.startKg + exercise.stepKg * turn;
    const row = (setNumber, values) => ({
      id: exerciseRowId * 10 + setNumber,
      workout_exercise_id: exerciseRowId,
      set_number: setNumber,
      weight_kg: 0,
      reps: 0,
      rpe: null,
      is_completed: true,
      set_type: null,
      logged_at: loggedAt,
      notes: "",
      time_seconds: null,
      distance_meters: null,
      ...values,
    });
    if (exercise.startKg > 0) {
      strengthRows.exercise_sets.push(row(1, { weight_kg: Math.round(weight * 0.6), reps: 5, set_type: "W" }));
      for (let n = 0; n < 3; n++) {
        // One session in six is a little off, so the trend is not a straight line.
        const off = turn % 6 === 4 ? 1 : 0;
        strengthRows.exercise_sets.push(row(n + 2, { weight_kg: weight, reps: exercise.reps - (n === 2 ? 1 : 0) - off, rpe: n === 2 ? 8.5 : 7.5 }));
      }
    } else if (exercise.reps > 0) {
      for (let n = 0; n < 3; n++) strengthRows.exercise_sets.push(row(n + 1, { reps: exercise.reps + Math.floor(turn / 2) - n }));
    } else {
      for (let n = 0; n < 2; n++) strengthRows.exercise_sets.push(row(n + 1, { time_seconds: 45 + turn * 5 }));
    }
  });
}
bodyRows["/rest/v1/workouts"] = strengthRows.workouts;
bodyRows["/rest/v1/workout_exercises"] = strengthRows.workout_exercises;
bodyRows["/rest/v1/exercise_sets"] = strengthRows.exercise_sets;
bodyRows["/rest/v1/exercises"] = strengthLibrary.map(({ id, canonical_name, equipment, primary_muscle, secondary_muscles }) => ({
  id, canonical_name, variation: null, position: null, grip: null, equipment, movement_pattern: null, performance_tags: [], primary_muscle, secondary_muscles,
}));

const recentWorkoutSessionRows = [
  {
    id: "session-1",
    planned_workout_id: null,
    started_at: "2026-05-25T00:30:00.000Z",
    completed_at: "2026-05-25T01:30:00.000Z",
    session_type_key: "run",
    session_type_label: "Run",
    start_snapshot: { display: { name: "Late run" } },
    summary: { duration_minutes: 60, distance_m: 8046.72 },
  },
];

function sendJson(response, status, body) {
  response.writeHead(status, {
    "access-control-allow-headers": "authorization,apikey,content-type,prefer",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-origin": "*",
    "content-type": "application/json",
  });
  response.end(JSON.stringify(body));
}

function sendHtml(response, status, body) {
  response.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
  });
  response.end(body);
}

const fixtureServer = http.createServer((request, response) => {
  const url = new URL(request.url ?? "/", supabaseOrigin);

  if (request.method === "OPTIONS") {
    sendJson(response, 200, {});
    return;
  }

  if (url.pathname === "/auth/v1/user") {
    sendJson(response, 200, { user: fixtureUser });
    return;
  }

  if (url.pathname.startsWith("/rest/v1/rpc/")) {
    sendJson(response, 200, []);
    return;
  }
  if (url.pathname.startsWith("/rest/v1/") && Number(url.searchParams.get("offset") ?? 0) > 0) {
    sendJson(response, 200, []);
    return;
  }

  if (url.pathname === "/rest/v1/user_profiles") {
    sendJson(response, 200, profileRow);
    return;
  }

  if (url.pathname === "/rest/v1/user_settings") {
    sendJson(response, 200, settingsRow);
    return;
  }

  if (url.pathname === "/rest/v1/user_privacy_settings") {
    sendJson(response, 200, privacyRow);
    return;
  }

  if (Object.hasOwn(bodyRows, url.pathname)) {
    sendJson(response, 200, bodyRows[url.pathname]);
    return;
  }

  if (url.pathname === "/rest/v1/workout_sessions") {
    sendJson(response, 200, recentWorkoutSessionRows);
    return;
  }

  if (url.pathname.startsWith("/rest/v1/")) {
    sendJson(response, 200, []);
    return;
  }

  if (url.pathname === "/arena" || url.pathname.startsWith("/arena/")) {
    sendHtml(
      response,
      200,
      "<!doctype html><html><head><title>Arena fixture</title></head><body><main id=\"root\">Arena fixture</main></body></html>",
    );
    return;
  }

  sendJson(response, 404, { error: "not found", path: url.pathname });
});

let nextProcess = null;
// Chromium forbids overriding Host directly. Keep browser URLs on loopback,
// while this disposable proxy exercises actual first-party host routing. No
// test header or host exception is introduced into application code or CSP.
const frontServer = http.createServer((request, response) => {
  const surface = request.headers["x-hydration-host"];
  const host = surface === "public" ? "saker.fit" : surface === "builder" ? "builder.saker.fit" : "app.saker.fit";
  const forwardedHeaders = { ...request.headers, host: `${host}:${appPort}` };
  delete forwardedHeaders["x-hydration-host"];
  const upstream = http.request({ hostname: "127.0.0.1", port: Number(nextPort), method: request.method, path: request.url, headers: forwardedHeaders }, upstreamResponse => {
    response.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
    upstreamResponse.pipe(response);
  });
  upstream.on("error", () => { if (!response.headersSent) response.writeHead(503); response.end("Fixture starting"); });
  request.pipe(upstream);
});
const fixtureEnvironment = {
  ...process.env,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "local-anon-key",
  NEXT_PUBLIC_SUPABASE_URL: supabaseOrigin,
  SAKER_ARENA_ORIGIN: supabaseOrigin,
  // Cloudflare's always-passing test site key works on any host; the
  // production key only allows saker.fit and would log a 400 here.
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
  NEXT_TELEMETRY_DISABLED: "1",
  TZ: "UTC",
};

function shutdown(signal) {
  if (nextProcess && !nextProcess.killed) {
    nextProcess.kill(signal);
  }

  fixtureServer.close(() => {
    frontServer.close();
    process.exit(signal === "SIGTERM" || signal === "SIGINT" ? 0 : 1);
  });
}

fixtureServer.listen(Number(supabasePort), supabaseHost, () => {
  console.log(`Hydration Supabase fixture listening at ${supabaseOrigin}`);
  // Exercise the deployed CSP and production runtime, not development overlays.
  const buildProcess = spawn(process.execPath, [nextBin, "build", "--webpack"], {
    cwd: repoRoot, env: fixtureEnvironment, stdio: "inherit",
  });
  nextProcess = buildProcess;
  buildProcess.on("exit", (code) => {
    if (code !== 0) { fixtureServer.close(() => process.exit(code ?? 1)); return; }
  nextProcess = spawn(
    process.execPath,
    [nextBin, "start", "--hostname", "127.0.0.1", "--port", nextPort],
    {
      cwd: repoRoot,
      env: fixtureEnvironment,
      stdio: "inherit",
    },
  );
  frontServer.listen(Number(appPort), "127.0.0.1");

  nextProcess.on("exit", (code) => {
    frontServer.close();
    fixtureServer.close(() => process.exit(code ?? 1));
  });
  });
});

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
