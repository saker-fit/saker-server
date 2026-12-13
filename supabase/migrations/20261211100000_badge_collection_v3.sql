-- Forward only: the badge collection, criteria version 3.
--
-- Adds 84 badge families (326 tiers) to the 17 of criteria version 2. The
-- catalog's single source is test/fixtures/progression/badge_catalog_v3.json;
-- scripts/release/generate_badge_catalog_v3.mjs writes the generated block
-- below and lib/models/badge_catalog_v3.dart (--check verifies both).
--
-- Criteria version 3 badges are evaluated on the server only
-- (private.badge_v3_values), during the existing progression recompute
-- (private.progression_sync_badges, stage 2). The on-device evaluator keeps
-- criteria version 2 unchanged; clients read version 3 state from
-- get_my_badges, whose new keys are additive (schema_version stays 1).
--
-- New columns on public.badge_definitions:
--   kind             progressive | milestone | repeatable | checklist | hidden
--   evidence_policy  any | device_for_xp | device_only
--                    device_only: the rule reads only verified, device or
--                    Saker-recorded data. device_for_xp: any data unlocks the
--                    tier; its XP needs the tier reached by device-grade data
--                    alone (user_badges.evidence.device_qualified, re-derived
--                    on every recompute).
--   xp_policy        rarity (criteria version 2, unchanged) | half (new
--                    training badges: 12/25/50/125/250) | none (collectibles:
--                    nutrition, fasting, body, starter, hidden, time of day;
--                    never enter the XP ledger)
--   visibility       public | private (never shown to other athletes)
--   lower_is_better  speed badges: a tier is reached strictly under its time
--   hint             hidden badges: shown instead of the masked name
--
-- Changed functions (bodies otherwise identical to their latest versions):
--   private.progression_sync_badges   adds the version 3 pass
--   private.progression_milestone_rows badge tier XP follows xp_policy and
--                                      device_for_xp (20261111120200 base)
--   public.get_my_badges              additive keys, hidden masking
--   public.get_user_badges            version 3 categories and private badges
--                                      (20261206110000 base)
-- Nothing here changes a rule version, an existing badge's tiers or XP, or a
-- client write path. Production: apply only with the owner's OK, after
-- checking the live migration ledger. An athlete's new badges appear at their
-- next recompute: after their next synced change (pg_cron drains the queue
-- every two minutes) or at the latest in the nightly run for athletes with
-- XP in the last 35 days. To fill everyone right away after the apply:
--   INSERT INTO private.progression_recompute_queue (user_id, requested_at, reasons)
--   SELECT p.user_id, now(), ARRAY['badge_collection_v3'] FROM public.user_progression AS p
--   ON CONFLICT (user_id) DO NOTHING;
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $preflight$
BEGIN
  IF to_regclass('public.badge_definitions') IS NULL
     OR to_regclass('public.user_badges') IS NULL
     OR to_regprocedure('private.badge_evaluate(jsonb)') IS NULL
     OR to_regprocedure('private.progression_user_timezone(uuid)') IS NULL
     OR to_regprocedure('private.saker_post_viewer_visibility(uuid,uuid)') IS NULL
     OR to_regprocedure('private._can_see_section(uuid,uuid,text)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = 'public' AND table_name = 'workout_exercises'
                       AND column_name = 'superset_group')
  THEN
    RAISE EXCEPTION 'badge collection v3 requires the progression badges, superset and round 6 migrations';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- Catalog columns
-- ---------------------------------------------------------------------------
DO $drop_checks$
DECLARE
  v_name text;
BEGIN
  FOR v_name IN
    SELECT c.conname FROM pg_catalog.pg_constraint AS c
     WHERE c.conrelid = 'public.badge_definitions'::regclass AND c.contype = 'c'
       AND (pg_catalog.pg_get_constraintdef(c.oid) LIKE '%category%'
            OR pg_catalog.pg_get_constraintdef(c.oid) LIKE '%unit%')
  LOOP
    EXECUTE format('ALTER TABLE public.badge_definitions DROP CONSTRAINT %I', v_name);
  END LOOP;
END
$drop_checks$;

ALTER TABLE public.badge_definitions
  ADD CONSTRAINT badge_definitions_category_check CHECK (category IN (
    'running', 'cycling', 'move', 'strength', 'heart', 'recovery', 'steps',
    'nutrition', 'fasting', 'body', 'plans', 'events', 'fun')),
  ADD CONSTRAINT badge_definitions_unit_check CHECK (unit IN (
    'meters', 'kilograms', 'count', 'steps', 'nights', 'bpm',
    'seconds', 'days', 'weeks', 'times')),
  ADD COLUMN kind text NOT NULL DEFAULT 'progressive'
    CONSTRAINT badge_definitions_kind_check
    CHECK (kind IN ('progressive', 'milestone', 'repeatable', 'checklist', 'hidden')),
  ADD COLUMN evidence_policy text NOT NULL DEFAULT 'any'
    CONSTRAINT badge_definitions_evidence_policy_check
    CHECK (evidence_policy IN ('any', 'device_for_xp', 'device_only')),
  ADD COLUMN xp_policy text NOT NULL DEFAULT 'rarity'
    CONSTRAINT badge_definitions_xp_policy_check
    CHECK (xp_policy IN ('rarity', 'half', 'none')),
  ADD COLUMN visibility text NOT NULL DEFAULT 'public'
    CONSTRAINT badge_definitions_visibility_check
    CHECK (visibility IN ('public', 'private')),
  ADD COLUMN lower_is_better boolean NOT NULL DEFAULT false,
  ADD COLUMN hint text CHECK (hint IS NULL OR char_length(hint) BETWEEN 1 AND 120);

-- Criteria version 2 badges: describe what they already are. XP stays
-- 'rarity'; the distance milestones already need device evidence for XP.
UPDATE public.badge_definitions AS d
   SET kind = CASE WHEN (SELECT count(*) FROM public.badge_tiers AS t WHERE t.badge_key = d.key) = 1
                   THEN 'milestone' ELSE 'progressive' END,
       evidence_policy = CASE WHEN d.key IN ('run_5k', 'run_10k', 'run_half', 'run_marathon',
                                           'run_ultra', 'ride_metric_century', 'ride_century')
                              THEN 'device_for_xp' ELSE 'any' END
 WHERE d.criteria_version < 3;

COMMENT ON TABLE public.badge_definitions IS
  'Badge catalog: criteria version 2 seeded from lib/models/badges.dart, criteria version 3 '
  'from test/fixtures/progression/badge_catalog_v3.json. Read-only to clients.';

-- BEGIN GENERATED badge catalog v3 (scripts/release/generate_badge_catalog_v3.mjs)
INSERT INTO public.badge_definitions
  (key, name, description, category, unit, icon_name, sort_order, criteria_version,
   kind, evidence_policy, xp_policy, visibility, lower_is_better, hint)
VALUES
  ('run_50mi', '50 Mile Ultra', 'Complete a single run of at least 50 miles.', 'running', 'meters', 'run', 100, 3, 'milestone', 'device_for_xp', 'half', 'public', false, NULL),
  ('run_lifetime', 'Lifetime Run Distance', 'Distance run across all your runs.', 'running', 'meters', 'route', 101, 3, 'progressive', 'device_for_xp', 'half', 'public', false, NULL),
  ('run_speed_mile', 'Mile Speed', 'Your fastest device-recorded run of about a mile.', 'running', 'seconds', 'timer', 102, 3, 'progressive', 'device_only', 'half', 'public', true, NULL),
  ('run_speed_5k', '5K Speed', 'Your fastest device-recorded 5K run.', 'running', 'seconds', 'timer', 103, 3, 'progressive', 'device_only', 'half', 'public', true, NULL),
  ('run_speed_10k', '10K Speed', 'Your fastest device-recorded 10K run.', 'running', 'seconds', 'timer', 104, 3, 'progressive', 'device_only', 'half', 'public', true, NULL),
  ('run_speed_half', 'Half Marathon Speed', 'Your fastest device-recorded half marathon.', 'running', 'seconds', 'timer', 105, 3, 'progressive', 'device_only', 'half', 'public', true, NULL),
  ('run_speed_marathon', 'Marathon Speed', 'Your fastest device-recorded marathon.', 'running', 'seconds', 'timer', 106, 3, 'progressive', 'device_only', 'half', 'public', true, NULL),
  ('run_long_count', 'Long Run Club', 'Runs of 10 miles or more.', 'running', 'count', 'run', 107, 3, 'progressive', 'device_for_xp', 'half', 'public', false, NULL),
  ('run_streak_weeks', 'Run Streak', 'Weeks in a row with at least one run.', 'running', 'weeks', 'calendar', 108, 3, 'progressive', 'any', 'half', 'public', false, NULL),
  ('run_month_50', '50-Mile Month', 'Calendar months with at least 50 miles of running.', 'running', 'times', 'calendar', 109, 3, 'repeatable', 'device_for_xp', 'half', 'public', false, NULL),
  ('ride_double_century', 'Double Century', 'Complete a single ride of at least 200 miles.', 'cycling', 'meters', 'bike', 110, 3, 'milestone', 'device_only', 'half', 'public', false, NULL),
  ('ride_lifetime', 'Lifetime Ride Distance', 'Distance ridden across all your rides.', 'cycling', 'meters', 'route', 111, 3, 'progressive', 'device_for_xp', 'half', 'public', false, NULL),
  ('ride_year_best', 'Yearly Ride Miles', 'Your best calendar year of riding.', 'cycling', 'meters', 'route', 112, 3, 'progressive', 'device_for_xp', 'half', 'public', false, NULL),
  ('ride_long_count', 'Long Ride Club', 'Rides of 50 miles or more.', 'cycling', 'count', 'bike', 113, 3, 'progressive', 'device_for_xp', 'half', 'public', false, NULL),
  ('ride_trainer_hours', 'Trainer Time', 'Hours of indoor and virtual riding.', 'cycling', 'seconds', 'bike', 114, 3, 'progressive', 'any', 'half', 'public', false, NULL),
  ('ride_streak_weeks', 'Ride Streak', 'Weeks in a row with at least one ride.', 'cycling', 'weeks', 'calendar', 115, 3, 'progressive', 'any', 'half', 'public', false, NULL),
  ('walk_lifetime', 'Lifetime Walk Distance', 'Distance walked and hiked across all your walks.', 'move', 'meters', 'walk', 116, 3, 'progressive', 'device_for_xp', 'half', 'public', false, NULL),
  ('hike_long', 'Long Hike', 'Your longest single hike.', 'move', 'meters', 'hike', 117, 3, 'progressive', 'device_for_xp', 'half', 'public', false, NULL),
  ('hike_hours', 'Trail Time', 'Hours spent hiking.', 'move', 'seconds', 'hike', 118, 3, 'progressive', 'any', 'half', 'public', false, NULL),
  ('swim_lifetime', 'Lifetime Swim Distance', 'Distance swum across all your swims.', 'move', 'meters', 'swim', 119, 3, 'progressive', 'device_for_xp', 'half', 'public', false, NULL),
  ('swim_mile', 'Swim Mile', 'Swim 1,650 yards in one swim.', 'move', 'meters', 'swim', 120, 3, 'milestone', 'device_for_xp', 'half', 'public', false, NULL),
  ('swim_iron', 'Iron Swim', 'Swim 2.4 miles in one swim.', 'move', 'meters', 'swim', 121, 3, 'milestone', 'device_for_xp', 'half', 'public', false, NULL),
  ('row_lifetime', 'Rowing Distance', 'Metres rowed across all your rows.', 'move', 'meters', 'row', 122, 3, 'progressive', 'device_for_xp', 'half', 'public', false, NULL),
  ('cardio_hours', 'Cardio Hours', 'Hours of every activity except strength training.', 'move', 'seconds', 'timer', 123, 3, 'progressive', 'device_for_xp', 'half', 'public', false, NULL),
  ('cross_trainer', 'Cross Trainer', 'Different sports logged.', 'move', 'count', 'stack', 124, 3, 'progressive', 'any', 'half', 'public', false, NULL),
  ('hr_zone2_hours', 'Zone 2 Builder', 'Hours in heart-rate zone 2 from device-recorded activities.', 'heart', 'seconds', 'heart', 125, 3, 'progressive', 'device_only', 'half', 'public', false, NULL),
  ('hr_hard_minutes', 'Hard Effort', 'Minutes in heart-rate zones 4 and 5 from device-recorded activities.', 'heart', 'seconds', 'bolt', 126, 3, 'progressive', 'device_only', 'half', 'public', false, NULL),
  ('hr_healthy_week', 'Heart Healthy Week', 'Weeks with 150 intensity minutes: zones 2 and 3 count once, zones 4 and 5 count double.', 'heart', 'times', 'heart', 127, 3, 'repeatable', 'device_only', 'half', 'public', false, NULL),
  ('str_ohp', 'Overhead Press', 'Your best barbell standing overhead press top set.', 'strength', 'kilograms', 'barbell', 128, 3, 'progressive', 'any', 'half', 'public', false, NULL),
  ('str_pullup_max', 'Pull-Up Max', 'Most strict pull-ups or chin-ups in one set.', 'strength', 'count', 'pullup', 129, 3, 'progressive', 'any', 'half', 'public', false, NULL),
  ('str_pushup_total', 'Push-Up Total', 'Push-up reps across all your workouts.', 'strength', 'count', 'pushup', 130, 3, 'progressive', 'any', 'half', 'public', false, NULL),
  ('str_tonnage', 'Tonnage', 'Total weight lifted (load times reps) across your working sets.', 'strength', 'kilograms', 'stack', 131, 3, 'progressive', 'device_for_xp', 'half', 'public', false, NULL),
  ('str_sessions', 'Strength Sessions', 'Workouts with at least one working set.', 'strength', 'count', 'barbell', 132, 3, 'progressive', 'device_for_xp', 'half', 'public', false, NULL),
  ('str_pr_hunter', 'PR Hunter', 'Lift PRs: a heavier top weight than ever before on an exercise.', 'strength', 'count', 'trophy', 133, 3, 'progressive', 'device_for_xp', 'half', 'public', false, NULL),
  ('str_well_rounded', 'Well Rounded', 'Weeks that train chest, back, legs, shoulders, arms and core.', 'strength', 'times', 'muscle', 134, 3, 'repeatable', 'any', 'half', 'public', false, NULL),
  ('str_leg_streak', 'Leg Day Loyal', 'Weeks in a row with a leg exercise.', 'strength', 'weeks', 'legs', 135, 3, 'progressive', 'any', 'half', 'public', false, NULL),
  ('str_superset', 'Superset Specialist', 'Workouts with at least one superset.', 'strength', 'count', 'layers', 136, 3, 'progressive', 'any', 'half', 'public', false, NULL),
  ('sleep_month', 'Well-Rested Month', 'Calendar months with at least 20 nights of 7 hours or more.', 'recovery', 'times', 'moon', 137, 3, 'repeatable', 'any', 'half', 'public', false, NULL),
  ('rec_sauna', 'Sauna Sessions', 'Days with a sauna session.', 'recovery', 'count', 'sauna', 138, 3, 'progressive', 'any', 'half', 'public', false, NULL),
  ('rec_cold', 'Cold Plunge Sessions', 'Days with a cold plunge.', 'recovery', 'count', 'snow', 139, 3, 'progressive', 'any', 'half', 'public', false, NULL),
  ('rec_fire_ice', 'Fire and Ice', 'Days with both a sauna session and a cold plunge.', 'recovery', 'times', 'fire', 140, 3, 'repeatable', 'any', 'half', 'public', false, NULL),
  ('rec_mobility', 'Mobility', 'Stretching, foam rolling, yoga and massage sessions (one of each kind per day).', 'recovery', 'count', 'yoga', 141, 3, 'progressive', 'any', 'half', 'public', false, NULL),
  ('rec_planned', 'Recovery Planner', 'Planned recovery sessions completed.', 'recovery', 'count', 'check', 142, 3, 'progressive', 'any', 'half', 'public', false, NULL),
  ('steps_lifetime', 'Lifetime Steps', 'Steps across every day Saker has seen.', 'steps', 'steps', 'steps', 143, 3, 'progressive', 'any', 'half', 'public', false, NULL),
  ('steps_streak', 'Step Streak', 'Days in a row with 8,000 steps or more. One missed day per week is forgiven.', 'steps', 'days', 'steps', 144, 3, 'progressive', 'any', 'half', 'public', false, NULL),
  ('steps_week', '70K Week', 'Weeks with 70,000 steps or more.', 'steps', 'times', 'steps', 145, 3, 'repeatable', 'any', 'half', 'public', false, NULL),
  ('nut_journal_streak', 'Food Journal', 'Days in a row with 3 or more food entries. One missed day per week is forgiven.', 'nutrition', 'days', 'food', 146, 3, 'progressive', 'any', 'none', 'private', false, NULL),
  ('nut_days_logged', 'Days Logged', 'Days with food logged.', 'nutrition', 'days', 'food', 147, 3, 'progressive', 'any', 'none', 'private', false, NULL),
  ('nut_protein_days', 'Protein Target', 'Days at or above your protein target.', 'nutrition', 'days', 'protein', 148, 3, 'progressive', 'any', 'none', 'private', false, NULL),
  ('nut_dialed_in', 'Dialed In', 'Weekly check-ins with 90% adherence or better.', 'nutrition', 'times', 'target', 149, 3, 'repeatable', 'any', 'none', 'private', false, NULL),
  ('nut_fiber_days', 'Fiber Strong', 'Days with 30 g of fiber or more.', 'nutrition', 'days', 'leaf', 150, 3, 'progressive', 'any', 'none', 'private', false, NULL),
  ('nut_home_chef', 'Home Chef', 'Recipes you created with at least one ingredient.', 'nutrition', 'count', 'chef', 151, 3, 'progressive', 'any', 'none', 'private', false, NULL),
  ('fast_completed', 'Fasts Completed', 'Fasts that reached their goal, timed live in Saker.', 'fasting', 'count', 'fast', 152, 3, 'progressive', 'any', 'none', 'private', false, NULL),
  ('fast_rhythm', 'Fasting Rhythm', 'Weeks with 5 or more fasts of at least 12 hours.', 'fasting', 'weeks', 'calendar', 153, 3, 'progressive', 'any', 'none', 'private', false, NULL),
  ('fast_length', 'Fast Length', 'Your longest completed fast. Saker never rewards fasts beyond 24 hours.', 'fasting', 'seconds', 'fast', 154, 3, 'progressive', 'any', 'none', 'private', false, NULL),
  ('body_weigh_weeks', 'Weigh-In Habit', 'Weeks with at least one weigh-in.', 'body', 'weeks', 'scale', 155, 3, 'progressive', 'any', 'none', 'private', false, NULL),
  ('body_halfway', 'Halfway There', 'Halfway from a goal''s starting weight to its target, gaining or losing.', 'body', 'count', 'target', 156, 3, 'milestone', 'any', 'none', 'private', false, NULL),
  ('body_goal', 'Goal Weight Reached', 'Goals where your 7-day average reached the target weight.', 'body', 'times', 'target', 157, 3, 'repeatable', 'any', 'none', 'private', false, NULL),
  ('plan_consistency', 'Consistency Streak', 'Weeks in a row with at least 3 active days. One rest week per 8 is forgiven.', 'plans', 'weeks', 'calendar', 158, 3, 'progressive', 'any', 'half', 'public', false, NULL),
  ('plan_active_days', 'Days Active', 'Days with at least one activity or workout.', 'plans', 'days', 'calendar', 159, 3, 'progressive', 'device_for_xp', 'half', 'public', false, NULL),
  ('plan_finisher', 'Plan Finisher', 'Planned workouts completed and linked to a logged session.', 'plans', 'count', 'check', 160, 3, 'progressive', 'any', 'half', 'public', false, NULL),
  ('plan_perfect_week', 'Perfect Plan Week', 'Weeks where every planned workout was completed (3 or more planned).', 'plans', 'times', 'check', 161, 3, 'repeatable', 'any', 'half', 'public', false, NULL),
  ('plan_program_grad', 'Program Graduate', 'Training programs finished with 80% or more of their workouts done.', 'plans', 'times', 'medal', 162, 3, 'repeatable', 'any', 'half', 'public', false, NULL),
  ('plan_twelve', 'Twelve for Twelve', 'Calendar years with activity in all 12 months.', 'plans', 'times', 'calendar', 163, 3, 'repeatable', 'any', 'half', 'public', false, NULL),
  ('plan_weekend', 'Weekend Warrior', 'Weekends active on both Saturday and Sunday.', 'plans', 'count', 'calendar', 164, 3, 'progressive', 'any', 'half', 'public', false, NULL),
  ('time_early', 'Early Bird', 'Activities started between 4 and 6 AM.', 'plans', 'count', 'sunrise', 165, 3, 'progressive', 'any', 'none', 'public', false, NULL),
  ('time_night', 'Night Owl', 'Activities started after 9 PM.', 'plans', 'count', 'night', 166, 3, 'progressive', 'any', 'none', 'public', false, NULL),
  ('race_verified', 'Verified Racer', 'Event Passport races verified by a matching device-recorded activity.', 'events', 'count', 'flag', 167, 3, 'progressive', 'device_only', 'half', 'public', false, NULL),
  ('race_states', 'State Collector', 'Different US states in your Event Passport.', 'events', 'count', 'map', 168, 3, 'progressive', 'device_for_xp', 'half', 'public', false, NULL),
  ('race_distances', 'Distance Collection', 'Verified races at 5K, 10K, half marathon and marathon.', 'events', 'count', 'medal', 169, 3, 'milestone', 'device_only', 'half', 'public', false, NULL),
  ('race_pb', 'Race PB', 'Verified races faster than your previous best at that distance.', 'events', 'times', 'trophy', 170, 3, 'repeatable', 'device_only', 'half', 'public', false, NULL),
  ('starter_pack', 'Starter Pack', 'Try Saker: log a workout, a cardio activity, a meal, a barcode scan, a health sync, a plan, a passport race, a follow, a weigh-in and a fast.', 'fun', 'count', 'sparkle', 171, 3, 'checklist', 'any', 'none', 'public', false, NULL),
  ('hid_pi_day', 'Pi Day', 'Run 3.14 miles or more on March 14.', 'fun', 'count', 'run', 172, 3, 'hidden', 'device_only', 'none', 'public', false, 'Irrational.'),
  ('hid_midnight', 'Midnight Mover', 'An activity that crosses midnight.', 'fun', 'count', 'night', 173, 3, 'hidden', 'device_only', 'none', 'public', false, 'Into tomorrow.'),
  ('hid_marathon_week', 'Marathon Week', 'Run 26.2 miles in one week.', 'fun', 'count', 'run', 174, 3, 'hidden', 'any', 'none', 'public', false, '26.2, spread out.'),
  ('hid_century_week', 'Century Week', 'Ride 100 miles in one week.', 'fun', 'count', 'bike', 175, 3, 'hidden', 'any', 'none', 'public', false, '100 in 7.'),
  ('hid_double_day', 'Double Day', 'Two activities of 20 minutes or more, 4 hours apart, on 10 different days.', 'fun', 'count', 'bolt', 176, 3, 'hidden', 'any', 'none', 'public', false, 'Twice is nice.'),
  ('hid_comeback', 'Comeback', 'An activity after 30 or more days off.', 'fun', 'count', 'sunrise', 177, 3, 'hidden', 'any', 'none', 'public', false, 'Welcome back.'),
  ('hid_pr_party', 'PR Party', 'Three or more lift PRs in one workout.', 'fun', 'count', 'trophy', 178, 3, 'hidden', 'any', 'none', 'public', false, 'Everything went up.'),
  ('hid_all_rounder', 'All-Rounder Day', 'A strength workout, 20 minutes of cardio, food logged and 7 hours of sleep on one day.', 'fun', 'count', 'star', 179, 3, 'hidden', 'any', 'none', 'public', false, 'The full day.'),
  ('hid_new_year', 'New Year''s Day', 'Any device-recorded activity on January 1.', 'fun', 'count', 'sparkle', 180, 3, 'hidden', 'device_only', 'none', 'public', false, 'Start as you mean to go on.'),
  ('hid_leap_day', 'Leap Day', 'Any device-recorded activity on February 29.', 'fun', 'count', 'calendar', 181, 3, 'hidden', 'device_only', 'none', 'public', false, 'Once every four years.'),
  ('hid_anniversary', 'Anniversary', 'Active on your Saker anniversary.', 'fun', 'count', 'medal', 182, 3, 'hidden', 'any', 'none', 'public', false, 'One trip around the sun.'),
  ('hid_full_saker', 'The Full Saker', 'At least one tier in every training category.', 'fun', 'count', 'star', 183, 3, 'hidden', 'any', 'none', 'public', false, 'Collect them all.');

INSERT INTO public.badge_tiers (badge_key, tier_index, title, label, rarity, threshold)
VALUES
  ('run_50mi', 0, '50 Mile Ultra', '50mi', 'legendary', 80467.2),
  ('run_lifetime', 0, '100 Lifetime Run Miles', '100', 'common', 160934.4),
  ('run_lifetime', 1, '500 Lifetime Run Miles', '500', 'uncommon', 804672),
  ('run_lifetime', 2, '1,000 Lifetime Run Miles', '1K', 'rare', 1609344),
  ('run_lifetime', 3, '2,500 Lifetime Run Miles', '2.5K', 'epic', 4023360),
  ('run_lifetime', 4, '5,000 Lifetime Run Miles', '5K', 'legendary', 8046720),
  ('run_speed_mile', 0, 'Sub-10 Mile', '10', 'common', 600),
  ('run_speed_mile', 1, 'Sub-8 Mile', '8', 'uncommon', 480),
  ('run_speed_mile', 2, 'Sub-7 Mile', '7', 'rare', 420),
  ('run_speed_mile', 3, 'Sub-6 Mile', '6', 'epic', 360),
  ('run_speed_mile', 4, 'Sub-5 Mile', '5', 'legendary', 300),
  ('run_speed_5k', 0, 'Sub-35 5K', '35', 'common', 2100),
  ('run_speed_5k', 1, 'Sub-30 5K', '30', 'uncommon', 1800),
  ('run_speed_5k', 2, 'Sub-25 5K', '25', 'rare', 1500),
  ('run_speed_5k', 3, 'Sub-21 5K', '21', 'epic', 1260),
  ('run_speed_5k', 4, 'Sub-18 5K', '18', 'legendary', 1080),
  ('run_speed_10k', 0, 'Sub-70 10K', '70', 'common', 4200),
  ('run_speed_10k', 1, 'Sub-60 10K', '60', 'uncommon', 3600),
  ('run_speed_10k', 2, 'Sub-50 10K', '50', 'rare', 3000),
  ('run_speed_10k', 3, 'Sub-43 10K', '43', 'epic', 2580),
  ('run_speed_10k', 4, 'Sub-37 10K', '37', 'legendary', 2220),
  ('run_speed_half', 0, 'Sub-2:30 Half', '2:30', 'common', 9000),
  ('run_speed_half', 1, 'Sub-2:00 Half', '2:00', 'uncommon', 7200),
  ('run_speed_half', 2, 'Sub-1:45 Half', '1:45', 'rare', 6300),
  ('run_speed_half', 3, 'Sub-1:30 Half', '1:30', 'epic', 5400),
  ('run_speed_half', 4, 'Sub-1:20 Half', '1:20', 'legendary', 4800),
  ('run_speed_marathon', 0, 'Sub-5 Marathon', '5:00', 'common', 18000),
  ('run_speed_marathon', 1, 'Sub-4:30 Marathon', '4:30', 'uncommon', 16200),
  ('run_speed_marathon', 2, 'Sub-4 Marathon', '4:00', 'rare', 14400),
  ('run_speed_marathon', 3, 'Sub-3:30 Marathon', '3:30', 'epic', 12600),
  ('run_speed_marathon', 4, 'Sub-3 Marathon', '3:00', 'legendary', 10800),
  ('run_long_count', 0, 'First 10 Mile Run', '1', 'common', 1),
  ('run_long_count', 1, '10 Long Runs', '10', 'uncommon', 10),
  ('run_long_count', 2, '25 Long Runs', '25', 'rare', 25),
  ('run_long_count', 3, '50 Long Runs', '50', 'epic', 50),
  ('run_long_count', 4, '100 Long Runs', '100', 'legendary', 100),
  ('run_streak_weeks', 0, '4 Week Run Streak', '4', 'common', 4),
  ('run_streak_weeks', 1, '12 Week Run Streak', '12', 'uncommon', 12),
  ('run_streak_weeks', 2, '26 Week Run Streak', '26', 'rare', 26),
  ('run_streak_weeks', 3, '52 Week Run Streak', '52', 'epic', 52),
  ('run_streak_weeks', 4, '104 Week Run Streak', '104', 'legendary', 104),
  ('run_month_50', 0, '50-Mile Month', 'x1', 'common', 1),
  ('run_month_50', 1, '3 Big Months', 'x3', 'uncommon', 3),
  ('run_month_50', 2, '6 Big Months', 'x6', 'rare', 6),
  ('run_month_50', 3, '12 Big Months', 'x12', 'epic', 12),
  ('run_month_50', 4, '24 Big Months', 'x24', 'legendary', 24),
  ('ride_double_century', 0, 'Double Century', '200', 'legendary', 321868.8),
  ('ride_lifetime', 0, '500 Lifetime Ride Miles', '500', 'common', 804672),
  ('ride_lifetime', 1, '2,500 Lifetime Ride Miles', '2.5K', 'uncommon', 4023360),
  ('ride_lifetime', 2, '5,000 Lifetime Ride Miles', '5K', 'rare', 8046720),
  ('ride_lifetime', 3, '10,000 Lifetime Ride Miles', '10K', 'epic', 16093440),
  ('ride_lifetime', 4, '25,000 Lifetime Ride Miles', '25K', 'legendary', 40233600),
  ('ride_year_best', 0, '250 Mile Ride Year', '250', 'common', 402336),
  ('ride_year_best', 1, '1,000 Mile Ride Year', '1K', 'uncommon', 1609344),
  ('ride_year_best', 2, '2,500 Mile Ride Year', '2.5K', 'rare', 4023360),
  ('ride_year_best', 3, '5,000 Mile Ride Year', '5K', 'epic', 8046720),
  ('ride_year_best', 4, '7,500 Mile Ride Year', '7.5K', 'legendary', 12070080),
  ('ride_long_count', 0, 'First 50 Mile Ride', '1', 'common', 1),
  ('ride_long_count', 1, '10 Long Rides', '10', 'uncommon', 10),
  ('ride_long_count', 2, '25 Long Rides', '25', 'rare', 25),
  ('ride_long_count', 3, '50 Long Rides', '50', 'epic', 50),
  ('ride_long_count', 4, '100 Long Rides', '100', 'legendary', 100),
  ('ride_trainer_hours', 0, '10 Trainer Hours', '10', 'common', 36000),
  ('ride_trainer_hours', 1, '25 Trainer Hours', '25', 'uncommon', 90000),
  ('ride_trainer_hours', 2, '50 Trainer Hours', '50', 'rare', 180000),
  ('ride_trainer_hours', 3, '100 Trainer Hours', '100', 'epic', 360000),
  ('ride_trainer_hours', 4, '250 Trainer Hours', '250', 'legendary', 900000),
  ('ride_streak_weeks', 0, '4 Week Ride Streak', '4', 'common', 4),
  ('ride_streak_weeks', 1, '12 Week Ride Streak', '12', 'uncommon', 12),
  ('ride_streak_weeks', 2, '26 Week Ride Streak', '26', 'rare', 26),
  ('ride_streak_weeks', 3, '52 Week Ride Streak', '52', 'epic', 52),
  ('walk_lifetime', 0, '100 Walking Miles', '100', 'common', 160934.4),
  ('walk_lifetime', 1, '250 Walking Miles', '250', 'uncommon', 402336),
  ('walk_lifetime', 2, '500 Walking Miles', '500', 'rare', 804672),
  ('walk_lifetime', 3, '1,000 Walking Miles', '1K', 'epic', 1609344),
  ('walk_lifetime', 4, '2,500 Walking Miles', '2.5K', 'legendary', 4023360),
  ('hike_long', 0, '5 Mile Hike', '5', 'common', 8046.72),
  ('hike_long', 1, '10 Mile Hike', '10', 'uncommon', 16093.44),
  ('hike_long', 2, '15 Mile Hike', '15', 'rare', 24140.16),
  ('hike_long', 3, '20 Mile Hike', '20', 'epic', 32186.88),
  ('hike_long', 4, 'Marathon Hike', '26.2', 'legendary', 42164.8128),
  ('hike_hours', 0, '10 Trail Hours', '10', 'common', 36000),
  ('hike_hours', 1, '25 Trail Hours', '25', 'uncommon', 90000),
  ('hike_hours', 2, '50 Trail Hours', '50', 'rare', 180000),
  ('hike_hours', 3, '100 Trail Hours', '100', 'epic', 360000),
  ('hike_hours', 4, '250 Trail Hours', '250', 'legendary', 900000),
  ('swim_lifetime', 0, '5 Swim Miles', '5', 'common', 8046.72),
  ('swim_lifetime', 1, '10 Swim Miles', '10', 'uncommon', 16093.44),
  ('swim_lifetime', 2, '25 Swim Miles', '25', 'rare', 40233.6),
  ('swim_lifetime', 3, '50 Swim Miles', '50', 'epic', 80467.2),
  ('swim_lifetime', 4, '100 Swim Miles', '100', 'legendary', 160934.4),
  ('swim_mile', 0, 'Swim Mile', '1mi', 'uncommon', 1508.76),
  ('swim_iron', 0, 'Iron Swim', '2.4', 'epic', 3862.4256),
  ('row_lifetime', 0, '100K Metres Rowed', '100K', 'common', 100000),
  ('row_lifetime', 1, '250K Metres Rowed', '250K', 'uncommon', 250000),
  ('row_lifetime', 2, '500K Metres Rowed', '500K', 'rare', 500000),
  ('row_lifetime', 3, 'Million Metre Club', '1M', 'epic', 1000000),
  ('row_lifetime', 4, '2 Million Metres', '2M', 'legendary', 2000000),
  ('cardio_hours', 0, '10 Cardio Hours', '10', 'common', 36000),
  ('cardio_hours', 1, '50 Cardio Hours', '50', 'uncommon', 180000),
  ('cardio_hours', 2, '100 Cardio Hours', '100', 'uncommon', 360000),
  ('cardio_hours', 3, '250 Cardio Hours', '250', 'rare', 900000),
  ('cardio_hours', 4, '500 Cardio Hours', '500', 'epic', 1800000),
  ('cardio_hours', 5, '1,000 Cardio Hours', '1K', 'legendary', 3600000),
  ('cross_trainer', 0, '3 Sports', '3', 'common', 3),
  ('cross_trainer', 1, '5 Sports', '5', 'uncommon', 5),
  ('cross_trainer', 2, '8 Sports', '8', 'rare', 8),
  ('cross_trainer', 3, '12 Sports', '12', 'epic', 12),
  ('hr_zone2_hours', 0, '5 Zone 2 Hours', '5', 'common', 18000),
  ('hr_zone2_hours', 1, '25 Zone 2 Hours', '25', 'uncommon', 90000),
  ('hr_zone2_hours', 2, '50 Zone 2 Hours', '50', 'rare', 180000),
  ('hr_zone2_hours', 3, '100 Zone 2 Hours', '100', 'epic', 360000),
  ('hr_zone2_hours', 4, '250 Zone 2 Hours', '250', 'legendary', 900000),
  ('hr_hard_minutes', 0, '60 Hard Minutes', '60', 'common', 3600),
  ('hr_hard_minutes', 1, '300 Hard Minutes', '300', 'uncommon', 18000),
  ('hr_hard_minutes', 2, '1,000 Hard Minutes', '1K', 'rare', 60000),
  ('hr_hard_minutes', 3, '2,500 Hard Minutes', '2.5K', 'epic', 150000),
  ('hr_hard_minutes', 4, '5,000 Hard Minutes', '5K', 'legendary', 300000),
  ('hr_healthy_week', 0, 'Heart Healthy Week', 'x1', 'common', 1),
  ('hr_healthy_week', 1, '4 Healthy Weeks', 'x4', 'uncommon', 4),
  ('hr_healthy_week', 2, '12 Healthy Weeks', 'x12', 'rare', 12),
  ('hr_healthy_week', 3, '26 Healthy Weeks', 'x26', 'epic', 26),
  ('hr_healthy_week', 4, '52 Healthy Weeks', 'x52', 'legendary', 52),
  ('str_ohp', 0, '95 lb Press', '95', 'common', 43.0913),
  ('str_ohp', 1, 'One-Plate Press', '135', 'rare', 61.235),
  ('str_ohp', 2, '185 lb Press', '185', 'epic', 83.9146),
  ('str_ohp', 3, 'Two-Plate Press', '225', 'legendary', 102.0583),
  ('str_pullup_max', 0, 'First Pull-Up', '1', 'common', 1),
  ('str_pullup_max', 1, '5 Pull-Ups', '5', 'uncommon', 5),
  ('str_pullup_max', 2, '10 Pull-Ups', '10', 'uncommon', 10),
  ('str_pullup_max', 3, '15 Pull-Ups', '15', 'rare', 15),
  ('str_pullup_max', 4, '20 Pull-Ups', '20', 'epic', 20),
  ('str_pullup_max', 5, '25 Pull-Ups', '25', 'legendary', 25),
  ('str_pushup_total', 0, '1,000 Push-Ups', '1K', 'common', 1000),
  ('str_pushup_total', 1, '5,000 Push-Ups', '5K', 'uncommon', 5000),
  ('str_pushup_total', 2, '10,000 Push-Ups', '10K', 'rare', 10000),
  ('str_pushup_total', 3, '25,000 Push-Ups', '25K', 'epic', 25000),
  ('str_pushup_total', 4, '50,000 Push-Ups', '50K', 'legendary', 50000),
  ('str_tonnage', 0, '100K lb Lifted', '100K', 'common', 45359.237),
  ('str_tonnage', 1, '500K lb Lifted', '500K', 'uncommon', 226796.185),
  ('str_tonnage', 2, 'Million Pound Club', '1M', 'rare', 453592.37),
  ('str_tonnage', 3, '5 Million Pounds', '5M', 'epic', 2267961.85),
  ('str_tonnage', 4, '10 Million Pounds', '10M', 'legendary', 4535923.7),
  ('str_sessions', 0, '10 Strength Sessions', '10', 'common', 10),
  ('str_sessions', 1, '50 Strength Sessions', '50', 'uncommon', 50),
  ('str_sessions', 2, '100 Strength Sessions', '100', 'uncommon', 100),
  ('str_sessions', 3, '250 Strength Sessions', '250', 'rare', 250),
  ('str_sessions', 4, '500 Strength Sessions', '500', 'epic', 500),
  ('str_sessions', 5, '1,000 Strength Sessions', '1K', 'legendary', 1000),
  ('str_pr_hunter', 0, '10 Lift PRs', '10', 'common', 10),
  ('str_pr_hunter', 1, '50 Lift PRs', '50', 'uncommon', 50),
  ('str_pr_hunter', 2, '100 Lift PRs', '100', 'rare', 100),
  ('str_pr_hunter', 3, '250 Lift PRs', '250', 'epic', 250),
  ('str_pr_hunter', 4, '500 Lift PRs', '500', 'legendary', 500),
  ('str_well_rounded', 0, 'Well Rounded Week', 'x1', 'common', 1),
  ('str_well_rounded', 1, '4 Balanced Weeks', 'x4', 'uncommon', 4),
  ('str_well_rounded', 2, '12 Balanced Weeks', 'x12', 'rare', 12),
  ('str_well_rounded', 3, '26 Balanced Weeks', 'x26', 'epic', 26),
  ('str_well_rounded', 4, '52 Balanced Weeks', 'x52', 'legendary', 52),
  ('str_leg_streak', 0, '4 Weeks of Leg Day', '4', 'common', 4),
  ('str_leg_streak', 1, '12 Weeks of Leg Day', '12', 'uncommon', 12),
  ('str_leg_streak', 2, '26 Weeks of Leg Day', '26', 'rare', 26),
  ('str_leg_streak', 3, '52 Weeks of Leg Day', '52', 'epic', 52),
  ('str_superset', 0, '10 Superset Workouts', '10', 'common', 10),
  ('str_superset', 1, '50 Superset Workouts', '50', 'uncommon', 50),
  ('str_superset', 2, '100 Superset Workouts', '100', 'rare', 100),
  ('str_superset', 3, '250 Superset Workouts', '250', 'epic', 250),
  ('sleep_month', 0, 'Well-Rested Month', 'x1', 'common', 1),
  ('sleep_month', 1, '3 Rested Months', 'x3', 'uncommon', 3),
  ('sleep_month', 2, '6 Rested Months', 'x6', 'rare', 6),
  ('sleep_month', 3, '12 Rested Months', 'x12', 'epic', 12),
  ('rec_sauna', 0, 'First Sauna', '1', 'common', 1),
  ('rec_sauna', 1, '10 Sauna Sessions', '10', 'common', 10),
  ('rec_sauna', 2, '25 Sauna Sessions', '25', 'uncommon', 25),
  ('rec_sauna', 3, '50 Sauna Sessions', '50', 'rare', 50),
  ('rec_sauna', 4, '100 Sauna Sessions', '100', 'epic', 100),
  ('rec_sauna', 5, '250 Sauna Sessions', '250', 'legendary', 250),
  ('rec_cold', 0, 'First Cold Plunge', '1', 'common', 1),
  ('rec_cold', 1, '10 Cold Plunges', '10', 'uncommon', 10),
  ('rec_cold', 2, '25 Cold Plunges', '25', 'rare', 25),
  ('rec_cold', 3, '50 Cold Plunges', '50', 'epic', 50),
  ('rec_cold', 4, '100 Cold Plunges', '100', 'legendary', 100),
  ('rec_fire_ice', 0, 'Fire and Ice', 'x1', 'common', 1),
  ('rec_fire_ice', 1, '10 Contrast Days', 'x10', 'uncommon', 10),
  ('rec_fire_ice', 2, '25 Contrast Days', 'x25', 'rare', 25),
  ('rec_fire_ice', 3, '50 Contrast Days', 'x50', 'epic', 50),
  ('rec_mobility', 0, '10 Mobility Sessions', '10', 'common', 10),
  ('rec_mobility', 1, '25 Mobility Sessions', '25', 'uncommon', 25),
  ('rec_mobility', 2, '50 Mobility Sessions', '50', 'rare', 50),
  ('rec_mobility', 3, '100 Mobility Sessions', '100', 'epic', 100),
  ('rec_mobility', 4, '250 Mobility Sessions', '250', 'legendary', 250),
  ('rec_planned', 0, '10 Planned Recoveries', '10', 'common', 10),
  ('rec_planned', 1, '25 Planned Recoveries', '25', 'uncommon', 25),
  ('rec_planned', 2, '50 Planned Recoveries', '50', 'rare', 50),
  ('rec_planned', 3, '100 Planned Recoveries', '100', 'epic', 100),
  ('steps_lifetime', 0, '1 Million Steps', '1M', 'common', 1000000),
  ('steps_lifetime', 1, '2.5 Million Steps', '2.5M', 'uncommon', 2500000),
  ('steps_lifetime', 2, '5 Million Steps', '5M', 'rare', 5000000),
  ('steps_lifetime', 3, '10 Million Steps', '10M', 'epic', 10000000),
  ('steps_lifetime', 4, '25 Million Steps', '25M', 'legendary', 25000000),
  ('steps_streak', 0, '7 Day Step Streak', '7', 'common', 7),
  ('steps_streak', 1, '30 Day Step Streak', '30', 'uncommon', 30),
  ('steps_streak', 2, '100 Day Step Streak', '100', 'rare', 100),
  ('steps_streak', 3, '180 Day Step Streak', '180', 'epic', 180),
  ('steps_streak', 4, '365 Day Step Streak', '365', 'legendary', 365),
  ('steps_week', 0, '70K Week', 'x1', 'common', 1),
  ('steps_week', 1, '4 Big Step Weeks', 'x4', 'uncommon', 4),
  ('steps_week', 2, '12 Big Step Weeks', 'x12', 'rare', 12),
  ('steps_week', 3, '26 Big Step Weeks', 'x26', 'epic', 26),
  ('steps_week', 4, '52 Big Step Weeks', 'x52', 'legendary', 52),
  ('nut_journal_streak', 0, '7 Day Food Journal', '7', 'common', 7),
  ('nut_journal_streak', 1, '30 Day Food Journal', '30', 'uncommon', 30),
  ('nut_journal_streak', 2, '100 Day Food Journal', '100', 'rare', 100),
  ('nut_journal_streak', 3, '180 Day Food Journal', '180', 'epic', 180),
  ('nut_journal_streak', 4, '365 Day Food Journal', '365', 'legendary', 365),
  ('nut_days_logged', 0, '30 Days Logged', '30', 'common', 30),
  ('nut_days_logged', 1, '100 Days Logged', '100', 'uncommon', 100),
  ('nut_days_logged', 2, '365 Days Logged', '365', 'rare', 365),
  ('nut_days_logged', 3, '730 Days Logged', '730', 'epic', 730),
  ('nut_days_logged', 4, '1,000 Days Logged', '1K', 'legendary', 1000),
  ('nut_protein_days', 0, '7 Protein Days', '7', 'common', 7),
  ('nut_protein_days', 1, '30 Protein Days', '30', 'uncommon', 30),
  ('nut_protein_days', 2, '100 Protein Days', '100', 'rare', 100),
  ('nut_protein_days', 3, '250 Protein Days', '250', 'epic', 250),
  ('nut_protein_days', 4, '500 Protein Days', '500', 'legendary', 500),
  ('nut_dialed_in', 0, 'Dialed In', 'x1', 'common', 1),
  ('nut_dialed_in', 1, '4 Dialed Weeks', 'x4', 'uncommon', 4),
  ('nut_dialed_in', 2, '12 Dialed Weeks', 'x12', 'rare', 12),
  ('nut_dialed_in', 3, '26 Dialed Weeks', 'x26', 'epic', 26),
  ('nut_dialed_in', 4, '52 Dialed Weeks', 'x52', 'legendary', 52),
  ('nut_fiber_days', 0, '7 Fiber Days', '7', 'common', 7),
  ('nut_fiber_days', 1, '30 Fiber Days', '30', 'uncommon', 30),
  ('nut_fiber_days', 2, '100 Fiber Days', '100', 'rare', 100),
  ('nut_fiber_days', 3, '250 Fiber Days', '250', 'epic', 250),
  ('nut_home_chef', 0, 'First Recipe', '1', 'common', 1),
  ('nut_home_chef', 1, '5 Recipes', '5', 'uncommon', 5),
  ('nut_home_chef', 2, '25 Recipes', '25', 'rare', 25),
  ('nut_home_chef', 3, '50 Recipes', '50', 'epic', 50),
  ('fast_completed', 0, 'First Fast', '1', 'common', 1),
  ('fast_completed', 1, '10 Fasts', '10', 'common', 10),
  ('fast_completed', 2, '25 Fasts', '25', 'uncommon', 25),
  ('fast_completed', 3, '50 Fasts', '50', 'rare', 50),
  ('fast_completed', 4, '100 Fasts', '100', 'epic', 100),
  ('fast_completed', 5, '250 Fasts', '250', 'legendary', 250),
  ('fast_rhythm', 0, '4 Rhythm Weeks', '4', 'common', 4),
  ('fast_rhythm', 1, '12 Rhythm Weeks', '12', 'uncommon', 12),
  ('fast_rhythm', 2, '26 Rhythm Weeks', '26', 'rare', 26),
  ('fast_rhythm', 3, '52 Rhythm Weeks', '52', 'epic', 52),
  ('fast_length', 0, '16:8 Fast', '16h', 'common', 57600),
  ('fast_length', 1, '18:6 Fast', '18h', 'uncommon', 64800),
  ('fast_length', 2, '24 Hour Fast', '24h', 'rare', 86400),
  ('body_weigh_weeks', 0, '4 Weigh-In Weeks', '4', 'common', 4),
  ('body_weigh_weeks', 1, '12 Weigh-In Weeks', '12', 'uncommon', 12),
  ('body_weigh_weeks', 2, '26 Weigh-In Weeks', '26', 'rare', 26),
  ('body_weigh_weeks', 3, '52 Weigh-In Weeks', '52', 'epic', 52),
  ('body_weigh_weeks', 4, '104 Weigh-In Weeks', '104', 'legendary', 104),
  ('body_halfway', 0, 'Halfway There', '1/2', 'uncommon', 1),
  ('body_goal', 0, 'Goal Reached', 'x1', 'rare', 1),
  ('body_goal', 1, 'Two Goals Reached', 'x2', 'epic', 2),
  ('body_goal', 2, 'Three Goals Reached', 'x3', 'legendary', 3),
  ('plan_consistency', 0, '4 Week Streak', '4', 'common', 4),
  ('plan_consistency', 1, '12 Week Streak', '12', 'uncommon', 12),
  ('plan_consistency', 2, '26 Week Streak', '26', 'rare', 26),
  ('plan_consistency', 3, '52 Week Streak', '52', 'epic', 52),
  ('plan_consistency', 4, '104 Week Streak', '104', 'legendary', 104),
  ('plan_active_days', 0, '30 Active Days', '30', 'common', 30),
  ('plan_active_days', 1, '100 Active Days', '100', 'uncommon', 100),
  ('plan_active_days', 2, '365 Active Days', '365', 'rare', 365),
  ('plan_active_days', 3, '730 Active Days', '730', 'epic', 730),
  ('plan_active_days', 4, '1,000 Active Days', '1K', 'legendary', 1000),
  ('plan_finisher', 0, '10 Planned Workouts', '10', 'common', 10),
  ('plan_finisher', 1, '50 Planned Workouts', '50', 'uncommon', 50),
  ('plan_finisher', 2, '100 Planned Workouts', '100', 'rare', 100),
  ('plan_finisher', 3, '250 Planned Workouts', '250', 'epic', 250),
  ('plan_finisher', 4, '500 Planned Workouts', '500', 'legendary', 500),
  ('plan_perfect_week', 0, 'Perfect Plan Week', 'x1', 'common', 1),
  ('plan_perfect_week', 1, '4 Perfect Weeks', 'x4', 'uncommon', 4),
  ('plan_perfect_week', 2, '12 Perfect Weeks', 'x12', 'rare', 12),
  ('plan_perfect_week', 3, '26 Perfect Weeks', 'x26', 'epic', 26),
  ('plan_program_grad', 0, 'Program Graduate', 'x1', 'uncommon', 1),
  ('plan_program_grad', 1, '3 Programs', 'x3', 'rare', 3),
  ('plan_program_grad', 2, '5 Programs', 'x5', 'epic', 5),
  ('plan_program_grad', 3, '10 Programs', 'x10', 'legendary', 10),
  ('plan_twelve', 0, 'Twelve for Twelve', 'x1', 'rare', 1),
  ('plan_twelve', 1, '3 Full Years', 'x3', 'epic', 3),
  ('plan_twelve', 2, '5 Full Years', 'x5', 'legendary', 5),
  ('plan_weekend', 0, '4 Active Weekends', '4', 'common', 4),
  ('plan_weekend', 1, '12 Active Weekends', '12', 'uncommon', 12),
  ('plan_weekend', 2, '26 Active Weekends', '26', 'rare', 26),
  ('plan_weekend', 3, '52 Active Weekends', '52', 'epic', 52),
  ('time_early', 0, '10 Early Starts', '10', 'common', 10),
  ('time_early', 1, '50 Early Starts', '50', 'uncommon', 50),
  ('time_early', 2, '100 Early Starts', '100', 'rare', 100),
  ('time_night', 0, '10 Late Starts', '10', 'common', 10),
  ('time_night', 1, '50 Late Starts', '50', 'uncommon', 50),
  ('time_night', 2, '100 Late Starts', '100', 'rare', 100),
  ('race_verified', 0, 'First Verified Race', '1', 'common', 1),
  ('race_verified', 1, '5 Verified Races', '5', 'uncommon', 5),
  ('race_verified', 2, '10 Verified Races', '10', 'rare', 10),
  ('race_verified', 3, '25 Verified Races', '25', 'epic', 25),
  ('race_verified', 4, '50 Verified Races', '50', 'legendary', 50),
  ('race_states', 0, '2 States', '2', 'common', 2),
  ('race_states', 1, '5 States', '5', 'uncommon', 5),
  ('race_states', 2, '10 States', '10', 'rare', 10),
  ('race_states', 3, '25 States', '25', 'epic', 25),
  ('race_states', 4, 'All 50', '50', 'legendary', 50),
  ('race_distances', 0, 'Distance Collection', '4', 'epic', 4),
  ('race_pb', 0, 'Race PB', 'x1', 'common', 1),
  ('race_pb', 1, '5 Race PBs', 'x5', 'uncommon', 5),
  ('race_pb', 2, '10 Race PBs', 'x10', 'rare', 10),
  ('race_pb', 3, '25 Race PBs', 'x25', 'epic', 25),
  ('starter_pack', 0, 'Getting Started', '3', 'common', 3),
  ('starter_pack', 1, 'Explorer', '6', 'uncommon', 6),
  ('starter_pack', 2, 'Saker Native', '10', 'rare', 10),
  ('hid_pi_day', 0, 'Pi Day', '3.14', 'uncommon', 1),
  ('hid_midnight', 0, 'Midnight Mover', '12', 'uncommon', 1),
  ('hid_marathon_week', 0, 'Marathon Week', '26.2', 'rare', 1),
  ('hid_century_week', 0, 'Century Week', '100', 'rare', 1),
  ('hid_double_day', 0, 'Double Day', '2x', 'uncommon', 10),
  ('hid_comeback', 0, 'Comeback', '30', 'common', 1),
  ('hid_pr_party', 0, 'PR Party', '3', 'uncommon', 1),
  ('hid_all_rounder', 0, 'All-Rounder Day', '4', 'uncommon', 1),
  ('hid_new_year', 0, 'New Year''s Day', '1/1', 'common', 1),
  ('hid_leap_day', 0, 'Leap Day', '2/29', 'epic', 1),
  ('hid_anniversary', 0, 'Anniversary', '1y', 'rare', 1),
  ('hid_full_saker', 0, 'The Full Saker', '9', 'legendary', 9);
-- END GENERATED badge catalog v3

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
-- Longest run of consecutive periods (days: p_step 1, weeks: p_step 7) in
-- p_days. One missing period is forgiven at most once every
-- p_freeze_every periods (0 = never); a forgiven period does not count
-- toward the streak.
CREATE FUNCTION private.badge_max_streak(p_days date[], p_step integer, p_freeze_every integer)
RETURNS integer
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $function$
DECLARE
  v_day date;
  v_prev date;
  v_last_freeze date;
  v_run integer := 0;
  v_best integer := 0;
  v_gap integer;
BEGIN
  FOR v_day IN SELECT DISTINCT d FROM unnest(coalesce(p_days, ARRAY[]::date[])) AS d
                WHERE d IS NOT NULL ORDER BY d LOOP
    IF v_prev IS NULL THEN
      v_run := 1;
    ELSE
      v_gap := (v_day - v_prev) / greatest(p_step, 1);
      IF v_gap <= 1 THEN
        v_run := v_run + 1;
      ELSIF v_gap = 2 AND p_freeze_every > 0
            AND (v_last_freeze IS NULL
                 OR (v_day - v_last_freeze) >= p_freeze_every * greatest(p_step, 1)) THEN
        v_run := v_run + 1;
        v_last_freeze := v_day - greatest(p_step, 1);
      ELSE
        v_run := 1;
        v_last_freeze := NULL;
      END IF;
    END IF;
    v_best := greatest(v_best, v_run);
    v_prev := v_day;
  END LOOP;
  RETURN v_best;
END;
$function$;

REVOKE ALL ON FUNCTION private.badge_max_streak(date[], integer, integer) FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION private.badge_max_streak(date[], integer, integer) IS
  'Longest streak of consecutive days or weeks; one missed period forgiven per p_freeze_every.';

-- Normalised activity_type: lower case, runs of "-" and whitespace become "_".
CREATE FUNCTION private.badge_activity_kind(p_activity_type text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT pg_catalog.regexp_replace(
           pg_catalog.btrim(pg_catalog.lower(coalesce(p_activity_type, '')), E' \t\r\n'),
           '[-[:space:]]+', '_', 'g');
$function$;

REVOKE ALL ON FUNCTION private.badge_activity_kind(text) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Criteria version 3 values
-- ---------------------------------------------------------------------------
-- One row per criteria-version-3 badge: value (all qualifying data) and
-- device_value (only verified, device or Saker-recorded data; legacy in-app
-- logs count as Saker-recorded, as in effort XP). Activities come from the
-- athlete's stage-1 effort events, so overlap removal, plausibility flags,
-- sport classification and the local day are exactly progression's.
-- For lower_is_better badges (speed) value is a best time in seconds, NULL
-- when there is none.
-- Row shapes for the athlete's activities and working sets, held in arrays
-- inside badge_v3_values (no temp tables, so the schema lint can check it).
CREATE TYPE private.badge_act_row AS (
  sport text, kind text, dist numeric, dur numeric, dev boolean, local_day date,
  started_at timestamptz, ended_at timestamptz, start_local timestamp, xp integer,
  zones numeric[]
);
CREATE TYPE private.badge_set_row AS (
  workout_id bigint, exercise_key text, name text, muscle text, load numeric, reps integer,
  t timestamptz, local_day date, dev boolean, superset boolean
);

CREATE FUNCTION private.badge_v3_values(p_user_id uuid, p_timezone text)
RETURNS TABLE (badge_key text, value numeric, device_value numeric, details jsonb)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_tz text := coalesce(nullif(p_timezone, ''), 'UTC');
  v_today date := (now() AT TIME ZONE coalesce(nullif(p_timezone, ''), 'UTC'))::date;
  v_mi constant numeric := 1609.344;
  v_act private.badge_act_row[];
  v_sets private.badge_set_row[];
BEGIN
  IF p_user_id IS NULL THEN
    RETURN;
  END IF;

  v_act := ARRAY(
  SELECT ROW(e.details ->> 'sport',
         private.badge_activity_kind(h.activity_type),
         coalesce((e.details ->> 'distance_m')::numeric, 0),
         greatest(coalesce((e.details ->> 'duration_s')::numeric, 0), 0),
         (e.evidence_class IN ('verified', 'device', 'saker_recorded')
          OR coalesce((e.details ->> 'legacy_log')::boolean, false)),
         e.local_day,
         s.started_at,
         s.started_at + make_interval(secs => greatest(coalesce((e.details ->> 'duration_s')::double precision, 0), 0)),
         s.started_at AT TIME ZONE v_tz,
         e.xp,
         CASE WHEN jsonb_typeof(h.hr_zone_data -> 'zone_seconds') = 'array' THEN ARRAY(
           SELECT greatest(CASE WHEN jsonb_typeof(z) = 'number' THEN z::text::numeric ELSE 0 END, 0)
             FROM jsonb_array_elements(h.hr_zone_data -> 'zone_seconds') WITH ORDINALITY AS t(z, i)
            WHERE i <= 5 ORDER BY i) END
  )::private.badge_act_row
    FROM public.xp_events AS e
    LEFT JOIN public.health_activities AS h
      ON e.details ->> 'source_type' = 'health_activity'
     AND (e.details ->> 'source_id') ~ '^[0-9]{1,18}$'
     AND h.id = (e.details ->> 'source_id')::bigint
     AND h.user_id = p_user_id
    CROSS JOIN LATERAL (
      SELECT CASE WHEN e.details ->> 'source_type' = 'health_activity' AND h.start_time IS NOT NULL
                  THEN h.start_time
                  ELSE e.occurred_at - make_interval(secs => greatest(coalesce((e.details ->> 'duration_s')::double precision, 0), 0))
             END AS started_at) AS s
   WHERE e.user_id = p_user_id
     AND e.source_kind = 'activity'
     AND e.revoked_at IS NULL
     AND e.details ->> 'flag' IS NULL
     AND e.details ->> 'overlapped_by' IS NULL);

  v_sets := ARRAY(
  SELECT ROW(w.id,
         coalesce('exercise:' || we.exercise_id::text, 'user_exercise:' || we.user_exercise_id::text,
                  'label:' || pg_catalog.lower(coalesce(e.canonical_name, ue.canonical_name, ''))),
         pg_catalog.lower(coalesce(e.canonical_name, ue.canonical_name, '') || ' '
                          || coalesce(e.variation, ue.variation, '') || ' '
                          || coalesce(e.position, ue.position, '') || ' '
                          || coalesce(e.equipment, ue.equipment, '')),
         coalesce(e.primary_muscle, ue.primary_muscle),
         coalesce(es.effective_total_resistance_kg, es.weight_kg)::numeric,
         coalesce(es.reps, 0),
         coalesce(w.logged_at, w.created_at),
         (coalesce(w.logged_at, w.created_at) AT TIME ZONE v_tz)::date,
         (pg_catalog.lower(pg_catalog.btrim(coalesce(w.external_source, ''))) = 'saker'
          OR lw.workout_id IS NOT NULL),
         we.superset_group IS NOT NULL
  )::private.badge_set_row
    FROM public.workouts AS w
    JOIN public.workout_exercises AS we ON we.workout_id = w.id
    JOIN public.exercise_sets AS es ON es.workout_exercise_id = we.id
    LEFT JOIN public.exercises AS e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises AS ue ON ue.id = we.user_exercise_id
    LEFT JOIN private.progression_legacy_workouts AS lw
      ON lw.workout_id = w.id AND lw.user_id = w.user_id
   WHERE w.user_id = p_user_id
     AND es.is_completed
     AND pg_catalog.upper(pg_catalog.btrim(coalesce(es.set_type, ''))) <> 'W'
     AND pg_catalog.lower(pg_catalog.btrim(coalesce(es.set_type, ''))) NOT IN ('warmup', 'warm-up')
     AND coalesce(es.reps, 0) BETWEEN 0 AND 200
     AND coalesce(es.effective_total_resistance_kg, es.weight_kg, 0) BETWEEN 0 AND 500);

  -- Running ----------------------------------------------------------------
  RETURN QUERY
  SELECT 'run_50mi', max(a.dist), max(a.dist) FILTER (WHERE a.dev), NULL::jsonb
    FROM unnest(v_act) AS a WHERE a.sport = 'run'
  UNION ALL
  SELECT 'run_lifetime', sum(a.dist), sum(a.dist) FILTER (WHERE a.dev), NULL
    FROM unnest(v_act) AS a WHERE a.sport = 'run'
  UNION ALL
  SELECT b.key, min(a.dur * b.target / a.dist), min(a.dur * b.target / a.dist), NULL
    FROM (VALUES ('run_speed_mile', 1609.344::numeric), ('run_speed_5k', 5000),
                 ('run_speed_10k', 10000), ('run_speed_half', 21097.5),
                 ('run_speed_marathon', 42195)) AS b(key, target)
    LEFT JOIN unnest(v_act) AS a
      ON a.sport = 'run' AND a.dev AND a.dur > 0
     AND a.dist BETWEEN b.target * 0.98 AND b.target * 1.10
   GROUP BY b.key
  UNION ALL
  SELECT 'run_long_count', count(*) FILTER (WHERE a.dist >= 10 * v_mi),
         count(*) FILTER (WHERE a.dist >= 10 * v_mi AND a.dev), NULL
    FROM unnest(v_act) AS a WHERE a.sport = 'run'
  UNION ALL
  SELECT 'run_streak_weeks',
         private.badge_max_streak(array_agg(date_trunc('week', a.local_day)::date), 7, 0),
         private.badge_max_streak(array_agg(date_trunc('week', a.local_day)::date) FILTER (WHERE a.dev), 7, 0),
         NULL
    FROM unnest(v_act) AS a WHERE a.sport = 'run'
  UNION ALL
  SELECT 'run_month_50', count(*) FILTER (WHERE m.total >= 50 * v_mi),
         count(*) FILTER (WHERE m.device_total >= 50 * v_mi), NULL
    FROM (SELECT sum(a.dist) AS total, sum(a.dist) FILTER (WHERE a.dev) AS device_total
            FROM unnest(v_act) AS a WHERE a.sport = 'run'
           GROUP BY date_trunc('month', a.local_day)) AS m;

  -- Cycling ----------------------------------------------------------------
  RETURN QUERY
  SELECT 'ride_double_century', max(a.dist) FILTER (WHERE a.dev), max(a.dist) FILTER (WHERE a.dev), NULL::jsonb
    FROM unnest(v_act) AS a WHERE a.sport = 'ride'
  UNION ALL
  SELECT 'ride_lifetime', sum(a.dist), sum(a.dist) FILTER (WHERE a.dev), NULL
    FROM unnest(v_act) AS a WHERE a.sport = 'ride'
  UNION ALL
  SELECT 'ride_year_best', max(y.total), max(y.device_total), NULL
    FROM (SELECT sum(a.dist) AS total, sum(a.dist) FILTER (WHERE a.dev) AS device_total
            FROM unnest(v_act) AS a WHERE a.sport = 'ride'
           GROUP BY date_trunc('year', a.local_day)) AS y
  UNION ALL
  SELECT 'ride_long_count', count(*) FILTER (WHERE a.dist >= 50 * v_mi),
         count(*) FILTER (WHERE a.dist >= 50 * v_mi AND a.dev), NULL
    FROM unnest(v_act) AS a WHERE a.sport = 'ride'
  UNION ALL
  SELECT 'ride_trainer_hours', sum(a.dur), sum(a.dur) FILTER (WHERE a.dev), NULL
    FROM unnest(v_act) AS a
   WHERE a.sport = 'ride'
     AND (a.kind IN ('indoor_cycling', 'stationary_biking', 'biking_stationary',
                     'cycling_stationary', 'virtual_ride', 'virtualride', 'virtual_cycling',
                     'spinning', 'spin', 'indoor_ride', 'indoor_biking')
          OR a.kind LIKE '%indoor%' OR a.kind LIKE '%virtual%' OR a.kind LIKE '%stationary%')
  UNION ALL
  SELECT 'ride_streak_weeks',
         private.badge_max_streak(array_agg(date_trunc('week', a.local_day)::date), 7, 0),
         private.badge_max_streak(array_agg(date_trunc('week', a.local_day)::date) FILTER (WHERE a.dev), 7, 0),
         NULL
    FROM unnest(v_act) AS a WHERE a.sport = 'ride';

  -- Walking, hiking, swimming, rowing, all cardio ---------------------------
  RETURN QUERY
  SELECT 'walk_lifetime', sum(a.dist), sum(a.dist) FILTER (WHERE a.dev), NULL::jsonb
    FROM unnest(v_act) AS a WHERE a.sport = 'walk'
  UNION ALL
  SELECT 'hike_long', max(a.dist), max(a.dist) FILTER (WHERE a.dev), NULL
    FROM unnest(v_act) AS a WHERE a.sport = 'walk' AND a.kind LIKE '%hik%'
  UNION ALL
  SELECT 'hike_hours', sum(a.dur), sum(a.dur) FILTER (WHERE a.dev), NULL
    FROM unnest(v_act) AS a WHERE a.sport = 'walk' AND a.kind LIKE '%hik%'
  UNION ALL
  SELECT 'swim_lifetime', sum(a.dist), sum(a.dist) FILTER (WHERE a.dev), NULL
    FROM unnest(v_act) AS a WHERE a.sport = 'swim'
  UNION ALL
  SELECT 'swim_mile', max(a.dist), max(a.dist) FILTER (WHERE a.dev), NULL
    FROM unnest(v_act) AS a WHERE a.sport = 'swim'
  UNION ALL
  SELECT 'swim_iron', max(a.dist), max(a.dist) FILTER (WHERE a.dev), NULL
    FROM unnest(v_act) AS a WHERE a.sport = 'swim'
  UNION ALL
  SELECT 'row_lifetime', sum(a.dist), sum(a.dist) FILTER (WHERE a.dev), NULL
    FROM unnest(v_act) AS a WHERE a.sport = 'cardio' AND a.kind LIKE '%row%'
  UNION ALL
  SELECT 'cardio_hours', sum(a.dur), sum(a.dur) FILTER (WHERE a.dev), NULL
    FROM unnest(v_act) AS a WHERE a.sport <> 'strength'
  UNION ALL
  SELECT 'cross_trainer', count(DISTINCT x.sport_class),
         count(DISTINCT x.sport_class) FILTER (WHERE x.dev),
         jsonb_build_object('sports', coalesce(jsonb_agg(DISTINCT x.sport_class), '[]'::jsonb))
    FROM (SELECT a.dev,
                 CASE WHEN a.sport IN ('run', 'ride', 'swim', 'strength') THEN a.sport
                      WHEN a.sport = 'walk' AND a.kind LIKE '%hik%' THEN 'hike'
                      WHEN a.sport = 'walk' THEN 'walk'
                      WHEN a.kind LIKE '%row%' THEN 'row'
                      WHEN a.kind IN ('', 'other', 'unknown', 'workout', 'other_workout',
                                      'activity', 'exercise') THEN NULL
                      ELSE a.kind END AS sport_class
            FROM unnest(v_act) AS a) AS x
   WHERE x.sport_class IS NOT NULL;

  -- Heart ------------------------------------------------------------------
  RETURN QUERY
  SELECT 'hr_zone2_hours', sum(a.zones[2]), sum(a.zones[2]), NULL::jsonb
    FROM unnest(v_act) AS a WHERE a.dev AND a.zones IS NOT NULL
  UNION ALL
  SELECT 'hr_hard_minutes', sum(coalesce(a.zones[4], 0) + coalesce(a.zones[5], 0)),
         sum(coalesce(a.zones[4], 0) + coalesce(a.zones[5], 0)), NULL
    FROM unnest(v_act) AS a WHERE a.dev AND a.zones IS NOT NULL
  UNION ALL
  SELECT 'hr_healthy_week', count(*), count(*), NULL
    FROM (SELECT sum(coalesce(a.zones[2], 0) + coalesce(a.zones[3], 0)
                     + 2 * (coalesce(a.zones[4], 0) + coalesce(a.zones[5], 0))) AS intensity
            FROM unnest(v_act) AS a WHERE a.dev AND a.zones IS NOT NULL
           GROUP BY date_trunc('week', a.local_day)) AS w
   WHERE w.intensity >= 150 * 60;

  -- Strength ---------------------------------------------------------------
  RETURN QUERY
  WITH workout_max AS (
    SELECT s.exercise_key, s.workout_id, min(s.t) AS t, bool_or(s.dev) AS dev, max(s.load) AS top
      FROM unnest(v_sets) AS s WHERE s.load > 0 AND s.reps > 0
     GROUP BY s.exercise_key, s.workout_id
  ),
  prs AS (
    SELECT m.workout_id, m.dev,
           m.top > max(m.top) OVER (PARTITION BY m.exercise_key ORDER BY m.t, m.workout_id
                                    ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS is_pr
      FROM workout_max AS m
  ),
  pr_counts AS (
    SELECT p.workout_id, bool_or(p.dev) AS dev, count(*) FILTER (WHERE p.is_pr) AS n
      FROM prs AS p GROUP BY p.workout_id
  ),
  groups AS (
    SELECT date_trunc('week', s.local_day)::date AS week,
           CASE
             WHEN s.muscle = 'Chest' THEN 'chest'
             WHEN s.muscle IN ('Lats', 'Upper Back', 'Lower Back', 'Traps') THEN 'back'
             WHEN s.muscle IN ('Quads', 'Hamstrings', 'Glutes', 'Calves', 'Abductors',
                               'Adductors', 'Shins') THEN 'legs'
             WHEN s.muscle IN ('Front Delts', 'Side Delts', 'Rear Delts') THEN 'shoulders'
             WHEN s.muscle IN ('Biceps', 'Triceps', 'Forearms') THEN 'arms'
             WHEN s.muscle IN ('Abs', 'Obliques') THEN 'core'
           END AS grp
      FROM unnest(v_sets) AS s
  )
  SELECT 'str_ohp', max(s.load), max(s.load) FILTER (WHERE s.dev), NULL::jsonb
    FROM unnest(v_sets) AS s
   WHERE s.reps > 0
     AND s.name LIKE '%barbell%'
     AND s.name LIKE '%press%'
     AND (s.name LIKE '%overhead%' OR s.name LIKE '%military%' OR s.name LIKE '%standing%'
          OR s.name LIKE '%shoulder press%' OR s.name LIKE '%strict press%')
     AND s.name !~ '(push press|seated|dumbbell|smith|behind|machine|landmine|bench|kettlebell|z press|jerk|incline)'
  UNION ALL
  SELECT 'str_pullup_max', max(s.reps), max(s.reps) FILTER (WHERE s.dev), NULL
    FROM unnest(v_sets) AS s
   WHERE s.name ~ '(pull[- ]?up|chin[- ]?up)'
     AND s.name !~ '(assist|band|negative|machine|lat pull|jumping|australian|inverted)'
     AND s.reps <= 100
  UNION ALL
  SELECT 'str_pushup_total', sum(s.reps), sum(s.reps) FILTER (WHERE s.dev), NULL
    FROM unnest(v_sets) AS s WHERE s.name ~ 'push[- ]?up'
  UNION ALL
  SELECT 'str_tonnage', sum(s.load * s.reps), sum(s.load * s.reps) FILTER (WHERE s.dev), NULL
    FROM unnest(v_sets) AS s WHERE s.load > 0 AND s.reps BETWEEN 1 AND 100
  UNION ALL
  SELECT 'str_sessions', count(DISTINCT s.workout_id),
         count(DISTINCT s.workout_id) FILTER (WHERE s.dev), NULL
    FROM unnest(v_sets) AS s
  UNION ALL
  SELECT 'str_pr_hunter', coalesce(sum(c.n), 0), coalesce(sum(c.n) FILTER (WHERE c.dev), 0), NULL
    FROM pr_counts AS c
  UNION ALL
  SELECT 'hid_pr_party', count(*) FILTER (WHERE c.n >= 3), count(*) FILTER (WHERE c.n >= 3 AND c.dev), NULL
    FROM pr_counts AS c
  UNION ALL
  SELECT 'str_well_rounded', count(*), count(*), NULL
    FROM (SELECT g.week FROM groups AS g WHERE g.grp IS NOT NULL
           GROUP BY g.week HAVING count(DISTINCT g.grp) = 6) AS w
  UNION ALL
  SELECT 'str_leg_streak',
         private.badge_max_streak(array_agg(g.week) FILTER (WHERE g.grp = 'legs'), 7, 0),
         private.badge_max_streak(array_agg(g.week) FILTER (WHERE g.grp = 'legs'), 7, 0), NULL
    FROM groups AS g
  UNION ALL
  SELECT 'str_superset', count(DISTINCT s.workout_id) FILTER (WHERE s.superset),
         count(DISTINCT s.workout_id) FILTER (WHERE s.superset AND s.dev), NULL
    FROM unnest(v_sets) AS s;

  -- Recovery, sleep and steps ----------------------------------------------
  RETURN QUERY
  WITH rec AS (
    SELECT r.recovery_type AS kind, (r.started_at AT TIME ZONE v_tz)::date AS day,
           r.planned_recovery_session_id
      FROM public.recovery_sessions AS r
     WHERE r.user_id = p_user_id AND r.started_at IS NOT NULL
  ),
  days AS (
    SELECT d.summary_date::date AS day,
           least(greatest(coalesce(d.steps, 0), 0), 100000) AS steps,
           coalesce(d.sleep_seconds, 0) AS sleep
      FROM public.health_daily_summaries AS d
     WHERE d.user_id = p_user_id
  )
  SELECT 'rec_sauna', count(DISTINCT r.day)::numeric, count(DISTINCT r.day)::numeric, NULL::jsonb
    FROM rec AS r WHERE r.kind = 'sauna'
  UNION ALL
  SELECT 'rec_cold', count(DISTINCT r.day), count(DISTINCT r.day), NULL
    FROM rec AS r WHERE r.kind = 'cold_plunge'
  UNION ALL
  SELECT 'rec_fire_ice', count(*), count(*), NULL
    FROM (SELECT r.day FROM rec AS r WHERE r.kind IN ('sauna', 'cold_plunge')
           GROUP BY r.day HAVING count(DISTINCT r.kind) = 2) AS x
  UNION ALL
  SELECT 'rec_mobility', count(*), count(*), NULL
    FROM (SELECT DISTINCT r.day, r.kind FROM rec AS r
           WHERE r.kind IN ('stretch', 'foam_roll', 'yoga', 'massage')) AS x
  UNION ALL
  SELECT 'rec_planned', count(DISTINCT r.planned_recovery_session_id),
         count(DISTINCT r.planned_recovery_session_id), NULL
    FROM rec AS r WHERE r.planned_recovery_session_id IS NOT NULL
  UNION ALL
  SELECT 'sleep_month', count(*), count(*), NULL
    FROM (SELECT date_trunc('month', d.day) FROM days AS d WHERE d.sleep >= 7 * 3600
           GROUP BY 1 HAVING count(*) >= 20) AS x
  UNION ALL
  SELECT 'steps_lifetime', sum(d.steps), sum(d.steps), NULL FROM days AS d
  UNION ALL
  SELECT 'steps_streak',
         private.badge_max_streak(array_agg(d.day) FILTER (WHERE d.steps >= 8000), 1, 7),
         private.badge_max_streak(array_agg(d.day) FILTER (WHERE d.steps >= 8000), 1, 7), NULL
    FROM days AS d
  UNION ALL
  SELECT 'steps_week', count(*), count(*), NULL
    FROM (SELECT date_trunc('week', d.day) FROM days AS d GROUP BY 1
          HAVING sum(d.steps) >= 70000) AS x;

  -- Nutrition --------------------------------------------------------------
  RETURN QUERY
  WITH food AS (
    SELECT (f.logged_at AT TIME ZONE v_tz)::date AS day,
           count(*) AS entries,
           sum(coalesce(f.protein_g, 0)) AS protein,
           sum(coalesce(f.fiber_g, 0)) AS fiber
      FROM public.food_logs AS f
     WHERE f.user_id = p_user_id AND f.logged_at IS NOT NULL
     GROUP BY 1
  ),
  -- Same plan the food journal shows (NutritionGoalService.resolveTargetForDate):
  -- the builder family when the athlete follows the builder plan, else the
  -- app family; builder plans index days from the start (absolute, last
  -- defined day carries on), app plans repeat their days.
  family AS (
    SELECT CASE WHEN coalesce((SELECT gp.follow_builder_plan FROM public.nutrition_goal_preferences AS gp
                                 WHERE gp.user_id = p_user_id), false)
                THEN ARRAY['builder_static', 'builder_dynamic']
                ELSE ARRAY['manual', 'coached', 'collaborative'] END AS modes
  ),
  protein AS (
    SELECT f.day, f.protein, t.target
      FROM food AS f
      CROSS JOIN family
      CROSS JOIN LATERAL (
        SELECT p.id, p.start_date, p.mode LIKE 'builder%' AS builder
          FROM public.nutrition_goal_plans AS p
         WHERE p.user_id = p_user_id
           AND p.mode = ANY (family.modes)
           AND p.start_date IS NOT NULL AND p.start_date <= f.day
           AND (p.end_date IS NULL OR p.end_date >= f.day)
         ORDER BY p.start_date DESC, p.created_at DESC
         LIMIT 1) AS plan
      CROSS JOIN LATERAL (
        SELECT x.protein_g AS target
          FROM (SELECT g.protein_g, g.day_index,
                       row_number() OVER (ORDER BY g.day_index) - 1 AS idx,
                       count(*) OVER () AS n
                  FROM public.nutrition_goal_targets AS g
                 WHERE g.plan_id = plan.id) AS x
         WHERE CASE WHEN plan.builder
                    THEN x.day_index <= (f.day - plan.start_date) OR x.idx = 0
                    ELSE x.idx = (f.day - plan.start_date) % x.n END
         ORDER BY x.day_index DESC
         LIMIT 1) AS t
  )
  SELECT 'nut_journal_streak',
         private.badge_max_streak(array_agg(f.day) FILTER (WHERE f.entries >= 3), 1, 7)::numeric,
         NULL::numeric, NULL::jsonb
    FROM food AS f
  UNION ALL
  SELECT 'nut_days_logged', count(*), NULL, NULL FROM food AS f
  UNION ALL
  SELECT 'nut_protein_days', count(*), NULL, NULL
    FROM protein AS p WHERE p.target > 0 AND p.protein >= p.target
  UNION ALL
  SELECT 'nut_fiber_days', count(*), NULL, NULL FROM food AS f WHERE f.fiber >= 30
  UNION ALL
  SELECT 'nut_dialed_in', count(*), NULL, NULL
    FROM public.nutrition_checkins AS c
   WHERE c.user_id = p_user_id AND c.adherence_pct >= 90
  UNION ALL
  SELECT 'nut_home_chef', count(*), NULL, NULL
    FROM public.recipes AS r
   WHERE r.user_id = p_user_id
     AND EXISTS (SELECT 1 FROM public.recipe_ingredients AS i WHERE i.recipe_id = r.id);

  -- Fasting: only fasts timed live in Saker (created within an hour of their
  -- start), ended, and under 7 days.
  RETURN QUERY
  WITH fasts AS (
    SELECT extract(epoch FROM f.end_time - f.start_time)::numeric AS secs,
           coalesce(f.goal_hours, 0)::numeric AS goal_hours,
           (f.start_time AT TIME ZONE v_tz)::date AS day
      FROM public.fasting_sessions AS f
     WHERE f.user_id = p_user_id
       AND f.end_time IS NOT NULL AND f.start_time IS NOT NULL
       AND f.end_time > f.start_time
       AND f.end_time - f.start_time <= interval '7 days'
       AND f.created_at <= f.start_time + interval '1 hour'
  )
  SELECT 'fast_completed', count(*) FILTER (WHERE f.goal_hours > 0 AND f.secs >= f.goal_hours * 3600)::numeric,
         NULL::numeric, NULL::jsonb
    FROM fasts AS f
  UNION ALL
  SELECT 'fast_rhythm', count(*), NULL, NULL
    FROM (SELECT date_trunc('week', f.day) FROM fasts AS f WHERE f.secs >= 12 * 3600
           GROUP BY 1 HAVING count(*) >= 5) AS x
  UNION ALL
  -- Capped at 24 h: nothing longer is ever shown or rewarded.
  SELECT 'fast_length', least(max(f.secs), 24 * 3600), NULL, NULL FROM fasts AS f;

  -- Body -------------------------------------------------------------------
  RETURN QUERY
  WITH logs AS (
    SELECT (l.logged_at AT TIME ZONE v_tz)::date AS day, l.weight_kg::numeric AS kg
      FROM public.weight_logs AS l
     WHERE l.user_id = p_user_id AND l.logged_at IS NOT NULL
       AND l.weight_kg BETWEEN 20 AND 400
  ),
  goals AS (
    SELECT g.id, g.start_date, g.starting_weight_kg::numeric AS start_kg,
           g.target_weight_kg::numeric AS target_kg,
           sign(g.target_weight_kg - g.starting_weight_kg)::numeric AS dir
      FROM public.weight_goals AS g
     WHERE g.user_id = p_user_id AND g.start_date IS NOT NULL
       AND abs(g.target_weight_kg - g.starting_weight_kg) >= 1
  )
  SELECT 'body_weigh_weeks', count(DISTINCT date_trunc('week', l.day))::numeric, NULL::numeric, NULL::jsonb
    FROM logs AS l
  UNION ALL
  SELECT 'body_halfway', count(*), NULL, NULL
    FROM goals AS g
   WHERE EXISTS (SELECT 1 FROM logs AS l
                  WHERE l.day >= g.start_date
                    AND (l.kg - g.start_kg) * g.dir >= abs(g.target_kg - g.start_kg) / 2)
  UNION ALL
  SELECT 'body_goal', count(*), NULL, NULL
    FROM goals AS g
   WHERE EXISTS (
     SELECT 1 FROM logs AS l
      WHERE l.day >= g.start_date
        AND (SELECT count(*) >= 3 AND abs(avg(w.kg) - g.target_kg) <= g.target_kg * 0.01
               FROM logs AS w WHERE w.day BETWEEN l.day - 6 AND l.day));

  -- Plans and consistency --------------------------------------------------
  RETURN QUERY
  WITH active_weeks AS (
    SELECT date_trunc('week', a.local_day)::date AS week
      FROM unnest(v_act) AS a WHERE a.xp > 0
     GROUP BY 1 HAVING count(DISTINCT a.local_day) >= 3
  ),
  planned AS (
    SELECT pw.* FROM public.planned_workouts AS pw
     WHERE pw.user_id = p_user_id AND coalesce(pw.is_current, true)
  )
  SELECT 'plan_consistency',
         private.badge_max_streak(array_agg(w.week), 7, 8)::numeric,
         private.badge_max_streak(array_agg(w.week), 7, 8)::numeric, NULL::jsonb
    FROM active_weeks AS w
  UNION ALL
  SELECT 'plan_active_days', count(DISTINCT a.local_day),
         count(DISTINCT a.local_day) FILTER (WHERE a.dev), NULL
    FROM unnest(v_act) AS a
  UNION ALL
  SELECT 'plan_finisher',
         count(DISTINCT coalesce('w' || p.completed_workout_id::text, 'a' || p.completed_health_activity_id::text)),
         count(DISTINCT coalesce('w' || p.completed_workout_id::text, 'a' || p.completed_health_activity_id::text)),
         NULL
    FROM public.planned_workouts AS p
   WHERE p.user_id = p_user_id AND p.is_completed
     AND (p.completed_workout_id IS NOT NULL OR p.completed_health_activity_id IS NOT NULL)
  UNION ALL
  SELECT 'plan_perfect_week', count(*), count(*), NULL
    FROM (SELECT date_trunc('week', p.scheduled_date) FROM planned AS p
           WHERE p.scheduled_date IS NOT NULL
             AND p.scheduled_date < date_trunc('week', v_today)::date
           GROUP BY 1
          HAVING count(*) >= 3 AND bool_and(coalesce(p.is_completed, false))) AS x
  UNION ALL
  SELECT 'plan_program_grad', count(*), count(*), NULL
    FROM (SELECT p.program_id FROM planned AS p
           WHERE p.program_id IS NOT NULL
           GROUP BY p.program_id
          HAVING count(*) >= 4
             AND max(p.scheduled_date) < v_today
             AND count(*) FILTER (WHERE p.is_completed) >= 0.8 * count(*)) AS x
  UNION ALL
  SELECT 'plan_twelve', count(*), count(*), NULL
    FROM (SELECT date_trunc('year', a.local_day) FROM unnest(v_act) AS a
           GROUP BY 1 HAVING count(DISTINCT date_trunc('month', a.local_day)) = 12) AS x
  UNION ALL
  SELECT 'plan_weekend', count(*), count(*), NULL
    FROM (SELECT DISTINCT a.local_day FROM unnest(v_act) AS a
           WHERE extract(isodow FROM a.local_day) = 6) AS sat
   WHERE EXISTS (SELECT 1 FROM unnest(v_act) AS b WHERE b.local_day = sat.local_day + 1)
  UNION ALL
  SELECT 'time_early', count(*) FILTER (WHERE extract(hour FROM a.start_local) >= 4
                                          AND extract(hour FROM a.start_local) < 6),
         count(*) FILTER (WHERE a.dev AND extract(hour FROM a.start_local) >= 4
                                      AND extract(hour FROM a.start_local) < 6), NULL
    FROM unnest(v_act) AS a
  UNION ALL
  SELECT 'time_night', count(*) FILTER (WHERE extract(hour FROM a.start_local) >= 21),
         count(*) FILTER (WHERE a.dev AND extract(hour FROM a.start_local) >= 21), NULL
    FROM unnest(v_act) AS a;

  -- Event Passport ---------------------------------------------------------
  RETURN QUERY
  WITH entries AS (
    SELECT p.id, ei.date AS event_date, p.created_at,
           p.verification_status = 'verified' AS verified,
           coalesce(ei.canonical_distance_meters,
                    CASE WHEN jsonb_typeof(p.metrics_payload -> 'distanceMeters') = 'number'
                         THEN (p.metrics_payload ->> 'distanceMeters')::numeric END) AS dist,
           CASE WHEN p.official_time_seconds > 0 THEN p.official_time_seconds::numeric END AS secs,
           coalesce(rc.state,
                    substring(coalesce(ei.location_string, '') FROM ',\s*([A-Z]{2})(?:\s+\d{5})?\s*(?:,\s*(?:USA|US|United States))?\s*$')) AS state
      FROM public.user_event_participations AS p
      JOIN public.event_instances AS ei ON ei.id = p.event_instance_id
      LEFT JOIN public.race_catalog AS rc
        ON rc.id = p.metadata_payload #>> '{collectible,catalog_race_id}'
     WHERE p.user_id = p_user_id AND p.deleted_at IS NULL
       AND p.verification_status <> 'rejected'
  ),
  banded AS (
    SELECT e.*,
           CASE WHEN e.dist BETWEEN 4900 AND 5300 THEN '5k'
                WHEN e.dist BETWEEN 9800 AND 10500 THEN '10k'
                WHEN e.dist BETWEEN 20900 AND 21500 THEN 'half'
                WHEN e.dist BETWEEN 41900 AND 42700 THEN 'marathon' END AS band
      FROM entries AS e
  ),
  pbs AS (
    SELECT b.secs < min(b.secs) OVER (PARTITION BY b.band ORDER BY b.event_date, b.created_at, b.id
                                      ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS is_pb
      FROM banded AS b WHERE b.verified AND b.secs IS NOT NULL AND b.band IS NOT NULL
  )
  SELECT 'race_verified', count(*) FILTER (WHERE e.verified)::numeric,
         count(*) FILTER (WHERE e.verified)::numeric, NULL::jsonb
    FROM entries AS e
  UNION ALL
  SELECT 'race_states', count(DISTINCT e.state), count(DISTINCT e.state) FILTER (WHERE e.verified),
         jsonb_build_object('states', coalesce(jsonb_agg(DISTINCT e.state) FILTER (WHERE e.state IS NOT NULL), '[]'::jsonb))
    FROM entries AS e
  UNION ALL
  SELECT 'race_distances', count(DISTINCT b.band) FILTER (WHERE b.verified),
         count(DISTINCT b.band) FILTER (WHERE b.verified), NULL
    FROM banded AS b
  UNION ALL
  SELECT 'race_pb', count(*) FILTER (WHERE p.is_pb), count(*) FILTER (WHERE p.is_pb), NULL
    FROM pbs AS p;

  -- Starter Pack -----------------------------------------------------------
  RETURN QUERY
  WITH steps(item, done) AS (
    VALUES
      ('workout', EXISTS (SELECT 1 FROM public.workouts AS w WHERE w.user_id = p_user_id)),
      ('cardio', EXISTS (SELECT 1 FROM public.health_activities AS h WHERE h.user_id = p_user_id)),
      ('meal', EXISTS (SELECT 1 FROM public.food_logs AS f WHERE f.user_id = p_user_id)),
      ('barcode', EXISTS (SELECT 1 FROM public.food_logs AS f
                           WHERE f.user_id = p_user_id AND nullif(btrim(f.barcode), '') IS NOT NULL)),
      ('health_sync', EXISTS (SELECT 1 FROM public.health_daily_summaries AS d WHERE d.user_id = p_user_id)),
      ('plan', EXISTS (SELECT 1 FROM public.planned_workouts AS p WHERE p.user_id = p_user_id)),
      ('passport', EXISTS (SELECT 1 FROM public.user_event_participations AS p
                            WHERE p.user_id = p_user_id AND p.deleted_at IS NULL)),
      ('follow', EXISTS (SELECT 1 FROM public.user_follows AS f
                          WHERE f.follower_id = p_user_id AND f.status = 'accepted')),
      ('weigh_in', EXISTS (SELECT 1 FROM public.weight_logs AS l WHERE l.user_id = p_user_id)),
      ('fast', EXISTS (SELECT 1 FROM public.fasting_sessions AS f WHERE f.user_id = p_user_id))
  )
  SELECT 'starter_pack', count(*) FILTER (WHERE s.done)::numeric,
         count(*) FILTER (WHERE s.done)::numeric,
         jsonb_build_object('done', coalesce(jsonb_agg(s.item) FILTER (WHERE s.done), '[]'::jsonb))
    FROM steps AS s;

  -- Hidden -----------------------------------------------------------------
  RETURN QUERY
  WITH days AS (
    SELECT DISTINCT a.local_day FROM unnest(v_act) AS a
  ),
  gaps AS (
    SELECT d.local_day - lag(d.local_day) OVER (ORDER BY d.local_day) AS gap FROM days AS d
  ),
  account AS (
    SELECT (u.created_at AT TIME ZONE v_tz)::date AS day FROM auth.users AS u WHERE u.id = p_user_id
  )
  SELECT 'hid_pi_day', count(*) FILTER (WHERE a.dev)::numeric, count(*) FILTER (WHERE a.dev)::numeric, NULL::jsonb
    FROM unnest(v_act) AS a
   WHERE a.sport = 'run' AND a.dist >= 3.14 * v_mi
     AND extract(month FROM a.start_local) = 3 AND extract(day FROM a.start_local) = 14
  UNION ALL
  SELECT 'hid_midnight', count(*) FILTER (WHERE a.dev), count(*) FILTER (WHERE a.dev), NULL
    FROM unnest(v_act) AS a
   WHERE a.dur > 0 AND a.dur <= 86400
     AND (a.ended_at AT TIME ZONE v_tz)::date > a.start_local::date
  UNION ALL
  SELECT 'hid_marathon_week', count(*) FILTER (WHERE w.total >= 42195),
         count(*) FILTER (WHERE w.device_total >= 42195), NULL
    FROM (SELECT sum(a.dist) AS total, sum(a.dist) FILTER (WHERE a.dev) AS device_total
            FROM unnest(v_act) AS a WHERE a.sport = 'run'
           GROUP BY date_trunc('week', a.local_day)) AS w
  UNION ALL
  SELECT 'hid_century_week', count(*) FILTER (WHERE w.total >= 100 * v_mi),
         count(*) FILTER (WHERE w.device_total >= 100 * v_mi), NULL
    FROM (SELECT sum(a.dist) AS total, sum(a.dist) FILTER (WHERE a.dev) AS device_total
            FROM unnest(v_act) AS a WHERE a.sport = 'ride'
           GROUP BY date_trunc('week', a.local_day)) AS w
  UNION ALL
  SELECT 'hid_double_day', count(*), count(*), NULL
    FROM (SELECT a.local_day FROM unnest(v_act) AS a WHERE a.dur >= 1200
           GROUP BY a.local_day
          HAVING max(a.started_at) - min(a.started_at) >= interval '4 hours') AS x
  UNION ALL
  SELECT 'hid_comeback', count(*) FILTER (WHERE g.gap >= 31), count(*) FILTER (WHERE g.gap >= 31), NULL
    FROM gaps AS g
  UNION ALL
  SELECT 'hid_all_rounder', count(*), count(*), NULL
    FROM days AS d
   WHERE EXISTS (SELECT 1 FROM unnest(v_act) AS a WHERE a.local_day = d.local_day AND a.sport = 'strength')
     AND EXISTS (SELECT 1 FROM unnest(v_act) AS a
                  WHERE a.local_day = d.local_day AND a.sport <> 'strength' AND a.dur >= 1200)
     AND EXISTS (SELECT 1 FROM public.food_logs AS f
                  WHERE f.user_id = p_user_id AND (f.logged_at AT TIME ZONE v_tz)::date = d.local_day)
     AND EXISTS (SELECT 1 FROM public.health_daily_summaries AS s
                  WHERE s.user_id = p_user_id AND s.summary_date = d.local_day
                    AND coalesce(s.sleep_seconds, 0) >= 7 * 3600)
  UNION ALL
  SELECT 'hid_new_year', count(*) FILTER (WHERE a.dev), count(*) FILTER (WHERE a.dev), NULL
    FROM unnest(v_act) AS a
   WHERE extract(month FROM a.local_day) = 1 AND extract(day FROM a.local_day) = 1
  UNION ALL
  SELECT 'hid_leap_day', count(*) FILTER (WHERE a.dev), count(*) FILTER (WHERE a.dev), NULL
    FROM unnest(v_act) AS a
   WHERE extract(month FROM a.local_day) = 2 AND extract(day FROM a.local_day) = 29
  UNION ALL
  SELECT 'hid_anniversary', count(*), count(*), NULL
    FROM days AS d CROSS JOIN account AS acc
   WHERE d.local_day > acc.day
     AND extract(month FROM d.local_day) = extract(month FROM acc.day)
     AND extract(day FROM d.local_day) = extract(day FROM acc.day);
END;
$function$;

REVOKE ALL ON FUNCTION private.badge_v3_values(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.badge_v3_values(uuid, text) TO service_role;
COMMENT ON FUNCTION private.badge_v3_values(uuid, text) IS
  'Criteria version 3 badge values for one athlete (value from all data, device_value from '
  'verified/device/Saker-recorded data). Reads stage-1 effort events, so it runs after them.';

-- ---------------------------------------------------------------------------
-- Latest criteria-version-3 values per athlete (progress for clients)
-- ---------------------------------------------------------------------------
CREATE TABLE private.badge_progress (
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  badge_key text NOT NULL,
  value numeric,
  device_value numeric,
  details jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, badge_key)
);
REVOKE ALL ON TABLE private.badge_progress FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE private.badge_progress TO service_role;
COMMENT ON TABLE private.badge_progress IS
  'Latest value of each criteria-version-3 badge per athlete, written by '
  'private.progression_sync_badges; read by get_my_badges for progress. Service only.';

-- A tier is reached when the value meets its threshold (or, for
-- lower_is_better badges such as speed, is strictly under it).
CREATE FUNCTION private.badge_tier_reached(p_value numeric, p_threshold numeric, p_lower_is_better boolean)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT CASE WHEN p_lower_is_better THEN p_value IS NOT NULL AND p_value > 0 AND p_value < p_threshold
              ELSE coalesce(p_value, 0) + 0.000001 >= p_threshold - 0.05 END;
$function$;
REVOKE ALL ON FUNCTION private.badge_tier_reached(numeric, numeric, boolean) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.progression_sync_badges(p_user_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_inserted integer;
  v_v3 integer;
  v_refreshed integer;
  v_categories integer;
BEGIN
  -- Criteria version 2: unchanged (mirror of the on-device evaluator).
  INSERT INTO public.user_badges (user_id, badge_id, tier_index, achieved_on,
                                  criteria_version, evidence)
  SELECT p_user_id, ev.badge_key, t.tier_index,
         CASE WHEN jsonb_typeof(ev.tier_dates -> t.tier_index) = 'string'
              THEN (ev.tier_dates ->> t.tier_index)::date END,
         d.criteria_version,
         jsonb_build_object('value', ev.value)
    FROM private.badge_evaluate(private.badge_inputs_for(p_user_id)) AS ev
    JOIN public.badge_definitions AS d ON d.key = ev.badge_key
    JOIN public.badge_tiers AS t
      ON t.badge_key = ev.badge_key AND t.tier_index <= ev.tier_index
  ON CONFLICT (user_id, badge_id, tier_index) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  -- Criteria version 3: server-only rules.
  INSERT INTO private.badge_progress AS bp (user_id, badge_key, value, device_value, details)
  SELECT p_user_id, v.badge_key, v.value, v.device_value, v.details
    FROM private.badge_v3_values(p_user_id, private.progression_user_timezone(p_user_id)) AS v
    JOIN public.badge_definitions AS d ON d.key = v.badge_key AND d.criteria_version >= 3
  ON CONFLICT (user_id, badge_key) DO UPDATE
     SET value = excluded.value, device_value = excluded.device_value,
         details = excluded.details, updated_at = now()
   WHERE (bp.value, bp.device_value, bp.details)
         IS DISTINCT FROM (excluded.value, excluded.device_value, excluded.details);

  -- The Full Saker: one tier or more in every training category.
  SELECT count(DISTINCT d.category) INTO v_categories
    FROM public.badge_definitions AS d
    JOIN public.badge_tiers AS t ON t.badge_key = d.key
   WHERE d.category IN ('running', 'cycling', 'move', 'strength', 'heart',
                        'recovery', 'steps', 'plans', 'events')
     AND (EXISTS (SELECT 1 FROM public.user_badges AS ub
                   WHERE ub.user_id = p_user_id AND ub.badge_id = d.key)
          OR EXISTS (SELECT 1 FROM private.badge_progress AS bp
                      WHERE bp.user_id = p_user_id AND bp.badge_key = d.key
                        AND private.badge_tier_reached(bp.value, t.threshold, d.lower_is_better)));
  IF EXISTS (SELECT 1 FROM public.badge_definitions WHERE key = 'hid_full_saker') THEN
    INSERT INTO private.badge_progress AS bp (user_id, badge_key, value, device_value)
    VALUES (p_user_id, 'hid_full_saker', v_categories, v_categories)
    ON CONFLICT (user_id, badge_key) DO UPDATE
       SET value = excluded.value, device_value = excluded.device_value, updated_at = now()
     WHERE (bp.value, bp.device_value) IS DISTINCT FROM (excluded.value, excluded.device_value);
  END IF;

  -- Earned tiers never disappear. evidence.device_qualified is re-derived on
  -- every recompute: it decides the XP of device_for_xp badges. Tiers already
  -- earned are refreshed first, also when the value has since dropped below
  -- the threshold (deleted or corrected data), so a stale true never keeps
  -- paying XP.
  UPDATE public.user_badges AS ub
     SET evidence = jsonb_build_object('device_qualified',
           private.badge_tier_reached(bp.device_value, t.threshold, d.lower_is_better))
    FROM public.badge_definitions AS d,
         public.badge_tiers AS t,
         private.badge_progress AS bp
   WHERE ub.user_id = p_user_id
     AND d.key = ub.badge_id AND d.criteria_version >= 3
     AND t.badge_key = ub.badge_id AND t.tier_index = ub.tier_index
     AND bp.user_id = p_user_id AND bp.badge_key = ub.badge_id
     AND ub.evidence IS DISTINCT FROM jsonb_build_object('device_qualified',
           private.badge_tier_reached(bp.device_value, t.threshold, d.lower_is_better));
  GET DIAGNOSTICS v_refreshed = ROW_COUNT;

  INSERT INTO public.user_badges AS ub (user_id, badge_id, tier_index, achieved_on,
                                        criteria_version, evidence)
  SELECT p_user_id, bp.badge_key, t.tier_index, NULL, d.criteria_version,
         jsonb_build_object('device_qualified',
           private.badge_tier_reached(bp.device_value, t.threshold, d.lower_is_better))
    FROM private.badge_progress AS bp
    JOIN public.badge_definitions AS d ON d.key = bp.badge_key AND d.criteria_version >= 3
    JOIN public.badge_tiers AS t ON t.badge_key = bp.badge_key
   WHERE bp.user_id = p_user_id
     AND private.badge_tier_reached(bp.value, t.threshold, d.lower_is_better)
  ON CONFLICT (user_id, badge_id, tier_index) DO UPDATE
     SET evidence = excluded.evidence
   WHERE ub.evidence IS DISTINCT FROM excluded.evidence;
  GET DIAGNOSTICS v_v3 = ROW_COUNT;

  RETURN v_inserted + v_refreshed + v_v3;
END;
$function$;

-- ---------------------------------------------------------------------------
-- Milestone XP: unchanged except the badge tier XP policy (criteria version 3)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.progression_milestone_rows(
  p_user_id uuid,
  p_config jsonb,
  p_timezone text
)
RETURNS TABLE (
  source_kind text,
  source_ref text,
  track text,
  xp integer,
  ranked boolean,
  evidence_class text,
  occurred_at timestamptz,
  local_day date,
  details jsonb,
  flag text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
WITH m AS (SELECT p_config -> 'milestones' AS c),
today AS (SELECT (now() AT TIME ZONE p_timezone)::date AS d),
activity AS (
  SELECT e.source_ref, e.track, e.xp, e.ranked, e.evidence_class, e.local_day, e.occurred_at,
         e.details ->> 'overlapped_by' AS overlapped_by,
         e.details ->> 'sport' AS sport,
         CASE WHEN jsonb_typeof(e.details -> 'distance_m') = 'number'
              THEN (e.details ->> 'distance_m')::numeric END AS distance_m,
         e.details ->> 'flag' AS flag
    FROM public.xp_events AS e
   WHERE e.user_id = p_user_id AND e.source_kind = 'activity' AND e.revoked_at IS NULL
),
-- When an activity lost to a duplicate recording (overlap), the winner
-- stands in for it.
activity_resolved AS (
  SELECT a.source_ref,
         coalesce(w.track, a.track) AS track,
         coalesce(w.xp, a.xp) AS xp,
         coalesce(w.ranked, a.ranked) AS ranked,
         coalesce(w.evidence_class, a.evidence_class) AS evidence_class
    FROM activity AS a
    LEFT JOIN activity AS w ON a.xp = 0 AND w.source_ref = a.overlapped_by
),
-- Distance milestone badges (run_5k ... ride_century) are earned from any
-- data, but their tier XP needs a qualifying activity with verified, device
-- or Saker-recorded evidence: same sport, at least the tier distance, not
-- flagged implausible. Re-derived on every recompute, so a qualifying
-- activity logged later grants the XP and deleting it returns the row to 0.
badge_evidence AS (
  SELECT ub.badge_id, ub.tier_index,
         (m.c #>> ARRAY['badge_tier_evidence', 'badges', ub.badge_id]) AS sport,
         (SELECT a.source_ref
            FROM activity AS a
           WHERE a.sport = (m.c #>> ARRAY['badge_tier_evidence', 'badges', ub.badge_id])
             AND a.flag IS NULL
             AND a.distance_m + 0.000001 >= t.threshold - 0.05
             AND (m.c #> '{badge_tier_evidence,evidence}') ? a.evidence_class
           ORDER BY a.occurred_at, a.source_ref
           LIMIT 1) AS evidence_ref
    FROM public.user_badges AS ub
    JOIN public.badge_tiers AS t ON t.badge_key = ub.badge_id AND t.tier_index = ub.tier_index
    CROSS JOIN m
   WHERE ub.user_id = p_user_id
     AND (m.c #> '{badge_tier_evidence,badges}') ? ub.badge_id
),
-- Badge tiers: once per (badge, tier), XP by rarity, never ranked.
badges AS (
  SELECT 'badge_tier'::text AS source_kind,
         ub.badge_id || ':' || ub.tier_index AS source_ref,
         CASE d.category WHEN 'running' THEN 'run' WHEN 'cycling' THEN 'ride'
                         WHEN 'strength' THEN 'strength' ELSE 'general' END AS track,
         CASE WHEN be.badge_id IS NOT NULL AND be.evidence_ref IS NULL THEN 0
              -- Criteria version 3 (20261211100000): device_for_xp badges pay
              -- only when the tier is reached by device-grade data alone.
              WHEN d.criteria_version >= 3 AND d.evidence_policy = 'device_for_xp'
                   AND NOT coalesce((ub.evidence ->> 'device_qualified')::boolean, false) THEN 0
              WHEN d.xp_policy = 'half' THEN (m.c #>> ARRAY['badge_tier_xp', t.rarity])::integer / 2
              ELSE (m.c #>> ARRAY['badge_tier_xp', t.rarity])::integer END AS xp,
         false AS ranked,
         NULL::text AS evidence_class,
         CASE WHEN ub.achieved_on IS NOT NULL
              THEN least((ub.achieved_on + time '12:00') AT TIME ZONE p_timezone, ub.earned_at)
              ELSE ub.earned_at END AS occurred_at,
         coalesce(ub.achieved_on, (ub.earned_at AT TIME ZONE p_timezone)::date) AS local_day,
         jsonb_strip_nulls(jsonb_build_object(
           'title', t.title, 'badge_key', ub.badge_id,
           'tier_index', ub.tier_index, 'rarity', t.rarity,
           'badge_name', d.name,
           'evidence_required', CASE WHEN be.badge_id IS NOT NULL THEN true END,
           'evidence_ref', be.evidence_ref,
           'xp_policy', CASE WHEN d.xp_policy <> 'rarity' THEN d.xp_policy END,
           'zero_reason', CASE WHEN be.badge_id IS NOT NULL AND be.evidence_ref IS NULL
                               THEN 'unverified_evidence'
                               WHEN d.criteria_version >= 3 AND d.evidence_policy = 'device_for_xp'
                                    AND NOT coalesce((ub.evidence ->> 'device_qualified')::boolean, false)
                               THEN 'unverified_evidence' END)) AS details
    FROM public.user_badges AS ub
    JOIN public.badge_tiers AS t ON t.badge_key = ub.badge_id AND t.tier_index = ub.tier_index
    JOIN public.badge_definitions AS d ON d.key = ub.badge_id
    LEFT JOIN badge_evidence AS be
      ON be.badge_id = ub.badge_id AND be.tier_index = ub.tier_index
    CROSS JOIN m
   WHERE ub.user_id = p_user_id
     -- Collectible-only badges (xp_policy none) never enter the XP ledger.
     AND d.xp_policy <> 'none'
),
-- Event Passport: live entries whose event date has passed.
-- The activity-matched bonus (and its ranked flag) needs a catalog event
-- (official_event_id set) under rule v1 passport_matched.official_events_only:
-- a custom event is created by the athlete with any date and distance, so it
-- could otherwise double any run. A matched custom entry earns like a
-- self-claimed one. "matched" below means "earns the matched bonus".
passport_src AS (
  SELECT p.id, p.linked_activity_id, p.created_at, ei.date AS event_date,
         ei.name AS event_name,
         ei.official_event_id IS NULL AS custom_event,
         x.activity_matched,
         x.activity_matched
           AND (ei.official_event_id IS NOT NULL
                OR NOT coalesce((m.c #>> '{passport_matched,official_events_only}')::boolean, false))
           AS matched
    FROM public.user_event_participations AS p
    JOIN public.event_instances AS ei ON ei.id = p.event_instance_id
    CROSS JOIN today
    CROSS JOIN m
    CROSS JOIN LATERAL (
      SELECT CASE WHEN p.linked_activity_id IS NULL THEN false
                  ELSE coalesce((private.passport_activity_match(
                         p.user_id, p.id, p.event_instance_id,
                         p.linked_activity_id, p.metrics_payload) ->> 'matched')::boolean, false)
             END AS activity_matched
    ) AS x
   WHERE p.user_id = p_user_id
     AND p.deleted_at IS NULL
     AND p.verification_status <> 'rejected'
     AND ei.date <= today.d
),
passport_ranked AS (
  SELECT s.*, a.xp AS activity_xp, a.ranked AS activity_ranked, a.track AS activity_track,
         a.evidence_class AS activity_evidence,
         row_number() OVER (PARTITION BY s.matched, s.event_date
                            ORDER BY s.event_date, s.created_at, s.id) AS day_rank,
         row_number() OVER (PARTITION BY s.matched, date_trunc('month', s.event_date)
                            ORDER BY s.event_date, s.created_at, s.id) AS month_rank
    FROM passport_src AS s
    LEFT JOIN activity_resolved AS a
      ON s.matched AND a.source_ref = 'health_activity:' || s.linked_activity_id
),
passport AS (
  SELECT 'passport_event'::text,
         r.id::text,
         CASE WHEN r.matched THEN coalesce(r.activity_track, 'general') ELSE 'general' END,
         CASE
           WHEN r.matched AND r.day_rank <= (m.c #>> '{passport_matched,per_day}')::integer
                AND r.month_rank <= (m.c #>> '{passport_matched,per_month}')::integer
             THEN greatest(coalesce(r.activity_xp, 0), (m.c #>> '{passport_matched,floor_xp}')::integer)
           WHEN NOT r.matched AND r.month_rank <= (m.c #>> '{passport_claimed,per_month}')::integer
             THEN (m.c #>> '{passport_claimed,xp}')::integer
           ELSE 0
         END,
         r.matched AND coalesce(r.activity_ranked, false)
           AND r.day_rank <= (m.c #>> '{passport_matched,per_day}')::integer
           AND r.month_rank <= (m.c #>> '{passport_matched,per_month}')::integer,
         CASE WHEN r.matched THEN r.activity_evidence END,
         r.event_date::timestamp AT TIME ZONE p_timezone,
         r.event_date,
         jsonb_strip_nulls(jsonb_build_object(
           'title', r.event_name,
           'verification', CASE WHEN r.activity_matched THEN 'activity_matched' ELSE 'self_claimed' END,
           'custom_event', CASE WHEN r.custom_event THEN true END,
           'linked_activity_id', r.linked_activity_id,
           'activity_xp', r.activity_xp,
           'zero_reason', CASE
             WHEN r.matched AND r.day_rank > (m.c #>> '{passport_matched,per_day}')::integer THEN 'daily_cap'
             WHEN r.matched AND r.month_rank > (m.c #>> '{passport_matched,per_month}')::integer THEN 'monthly_cap'
             WHEN NOT r.matched AND r.month_rank > (m.c #>> '{passport_claimed,per_month}')::integer THEN 'monthly_cap'
           END))
    FROM passport_ranked AS r CROSS JOIN m
),
-- All-time PRs from the Performance Engine, device/recorded evidence only.
-- A PR stays awarded after it is beaten; it is revoked only when its source
-- activity leaves the canonical stream.
pr_current AS (
  SELECT ar.record_key || ':' || ar.source_type || ':' || ar.source_id AS source_ref,
         ar.discipline, ar.label, ar.display_value, ar.unit, ar.achieved_at,
         ar.evidence_class, ar.source_type, ar.source_id
    FROM public.athlete_records AS ar CROSS JOIN m
   WHERE ar.user_id = p_user_id
     AND ar.scope = 'all_time'
     AND (m.c #> '{personal_record,evidence}') ? ar.evidence_class
),
pr_previous AS (
  SELECT e.source_ref, e.details ->> 'discipline' AS discipline,
         e.details ->> 'title' AS label, e.details ->> 'display_value' AS display_value,
         e.details ->> 'unit' AS unit, e.occurred_at AS achieved_at,
         e.evidence_class, e.details ->> 'source_type' AS source_type,
         e.details ->> 'source_id' AS source_id
    FROM public.xp_events AS e
   WHERE e.user_id = p_user_id AND e.source_kind = 'personal_record'
     AND e.revoked_at IS NULL
),
pr_all AS (
  SELECT DISTINCT ON (u.source_ref) u.*
    FROM (SELECT * FROM pr_current UNION ALL SELECT * FROM pr_previous) AS u
   ORDER BY u.source_ref
),
pr_live AS (
  SELECT p.*, a.ranked AS activity_ranked,
         CASE p.discipline WHEN 'running' THEN 'run' WHEN 'strength' THEN 'strength'
                           ELSE 'move' END AS track_key,
         (p.achieved_at AT TIME ZONE p_timezone)::date AS day_local
    FROM pr_all AS p
    LEFT JOIN activity AS a ON a.source_ref = p.source_type || ':' || p.source_id
   WHERE EXISTS (SELECT 1 FROM private.performance_activity_canonical AS c
                  WHERE c.user_id = p_user_id AND c.source_type = p.source_type
                    AND c.source_id = p.source_id)
),
pr_capped AS (
  SELECT p.*, row_number() OVER (
           PARTITION BY p.track_key, date_trunc('week', p.day_local)
           ORDER BY p.achieved_at, p.source_ref) AS week_rank
    FROM pr_live AS p
),
prs AS (
  SELECT 'personal_record'::text,
         p.source_ref,
         p.track_key,
         CASE WHEN p.week_rank <= (m.c #>> '{personal_record,per_track_per_week}')::integer
              THEN (m.c #>> '{personal_record,xp}')::integer ELSE 0 END,
         coalesce(p.activity_ranked, false)
           AND p.week_rank <= (m.c #>> '{personal_record,per_track_per_week}')::integer,
         p.evidence_class,
         p.achieved_at,
         p.day_local,
         jsonb_strip_nulls(jsonb_build_object(
           'title', p.label, 'discipline', p.discipline,
           'display_value', p.display_value, 'unit', p.unit,
           'source_type', p.source_type, 'source_id', p.source_id,
           'zero_reason', CASE WHEN p.week_rank > (m.c #>> '{personal_record,per_track_per_week}')::integer
                               THEN 'weekly_cap' END))
    FROM pr_capped AS p CROSS JOIN m
),
-- Weekly consistency: >= 3 active days (activity XP > 0) in an ISO week.
active_days AS (
  SELECT a.local_day, min(a.occurred_at) AS first_at
    FROM activity AS a WHERE a.xp > 0 GROUP BY a.local_day
),
weeks AS (
  SELECT date_trunc('week', d.local_day)::date AS week_start,
         d.local_day, d.first_at,
         row_number() OVER (PARTITION BY date_trunc('week', d.local_day) ORDER BY d.local_day) AS nth
    FROM active_days AS d
),
consistency AS (
  SELECT 'weekly_consistency'::text,
         'week:' || to_char(w.week_start, 'YYYY-MM-DD'),
         'general'::text,
         (m.c #>> '{weekly_consistency,xp}')::integer,
         false,
         NULL::text,
         w.first_at,
         w.local_day,
         jsonb_build_object('title', 'Weekly consistency',
                            'week_start', w.week_start,
                            'min_active_days', (m.c #>> '{weekly_consistency,min_active_days}')::integer)
    FROM weeks AS w CROSS JOIN m
   WHERE w.nth = (m.c #>> '{weekly_consistency,min_active_days}')::integer
),
-- Completed planned workouts that link to a real logged session.
plans_src AS (
  SELECT pw.id, pw.name, pw.scheduled_date,
         row_number() OVER (PARTITION BY pw.scheduled_date ORDER BY pw.id) AS day_rank
    FROM public.planned_workouts AS pw CROSS JOIN today
   WHERE pw.user_id = p_user_id
     AND pw.scheduled_date IS NOT NULL
     AND pw.scheduled_date <= today.d
     AND NOT coalesce(pw.is_skipped, false)
     AND coalesce(pw.is_current, true)
     AND (
       (pw.completed_workout_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM public.workouts AS w
           WHERE w.id = pw.completed_workout_id AND w.user_id = p_user_id))
       OR (pw.completed_health_activity_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM public.health_activities AS h
           WHERE h.id = pw.completed_health_activity_id AND h.user_id = p_user_id)))
),
plans AS (
  SELECT 'planned_workout'::text,
         p.id::text,
         'general'::text,
         CASE WHEN p.day_rank <= (m.c #>> '{planned_workout,per_day}')::integer
              THEN (m.c #>> '{planned_workout,xp}')::integer ELSE 0 END,
         false,
         NULL::text,
         p.scheduled_date::timestamp AT TIME ZONE p_timezone,
         p.scheduled_date,
         jsonb_strip_nulls(jsonb_build_object(
           'title', coalesce(nullif(p.name, ''), 'Planned workout'),
           'zero_reason', CASE WHEN p.day_rank > (m.c #>> '{planned_workout,per_day}')::integer
                               THEN 'daily_cap' END))
    FROM plans_src AS p CROSS JOIN m
)
SELECT b.*, NULL::text FROM badges AS b
UNION ALL SELECT p.*, NULL::text FROM passport AS p
UNION ALL SELECT r.*, NULL::text FROM prs AS r
UNION ALL SELECT c.*, NULL::text FROM consistency AS c
UNION ALL SELECT l.*, NULL::text FROM plans AS l;
$function$;

-- ---------------------------------------------------------------------------
-- Owner badge read (additive: kind, policies, value and hidden masking)
-- ---------------------------------------------------------------------------
-- Additive: every schema_version 1 key keeps its meaning. A hidden badge the
-- caller has not earned is masked (name, description and tier titles) and
-- carries its hint instead.
CREATE OR REPLACE FUNCTION public.get_my_badges()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_rule private.progression_rule_versions;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'authentication required';
  END IF;
  v_rule := private.progression_active_rule();
  RETURN jsonb_build_object(
    'schema_version', 1,
    'criteria_version', (SELECT max(d.criteria_version) FROM public.badge_definitions AS d),
    'badges', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'key', d.key,
               'name', CASE WHEN x.masked THEN 'Hidden badge' ELSE d.name END,
               'description', CASE WHEN x.masked THEN coalesce(d.hint, 'Keep training to reveal it.')
                                   ELSE d.description END,
               'category', d.category, 'unit', d.unit, 'icon_name', d.icon_name,
               'tier_index', x.tier_index,
               'tiers', (
                 SELECT jsonb_agg(jsonb_build_object(
                          'tier_index', t.tier_index,
                          'title', CASE WHEN x.masked THEN '???' ELSE t.title END,
                          'label', CASE WHEN x.masked THEN '?' ELSE t.label END,
                          'rarity', t.rarity, 'threshold', t.threshold,
                          'xp', CASE d.xp_policy
                                  WHEN 'none' THEN 0
                                  WHEN 'half' THEN (v_rule.config #>> ARRAY['milestones', 'badge_tier_xp', t.rarity])::integer / 2
                                  ELSE (v_rule.config #>> ARRAY['milestones', 'badge_tier_xp', t.rarity])::integer END,
                          -- Earned, but the tier XP is withheld until a
                          -- device-recorded activity qualifies.
                          'xp_pending_evidence', ub.id IS NOT NULL AND EXISTS (
                            SELECT 1 FROM public.xp_events AS e
                             WHERE e.user_id = v_caller
                               AND e.source_kind = 'badge_tier'
                               AND e.source_ref = t.badge_key || ':' || t.tier_index
                               AND e.revoked_at IS NULL
                               AND e.xp = 0
                               AND e.details ->> 'zero_reason' = 'unverified_evidence'),
                          'earned', ub.id IS NOT NULL,
                          'earned_at', ub.earned_at,
                          'achieved_on', ub.achieved_on) ORDER BY t.tier_index)
                   FROM public.badge_tiers AS t
                   LEFT JOIN public.user_badges AS ub
                     ON ub.user_id = v_caller AND ub.badge_id = t.badge_key
                    AND ub.tier_index = t.tier_index
                  WHERE t.badge_key = d.key))
             || jsonb_strip_nulls(jsonb_build_object(
               'kind', d.kind,
               'evidence_policy', d.evidence_policy,
               'xp_policy', d.xp_policy,
               'visibility', d.visibility,
               'lower_is_better', d.lower_is_better,
               'criteria_version', d.criteria_version,
               'hidden', CASE WHEN d.kind = 'hidden' THEN true END,
               'hint', d.hint,
               'value', bp.value,
               'details', CASE WHEN d.key IN ('starter_pack', 'cross_trainer', 'race_states')
                               THEN bp.details END))
             ORDER BY d.sort_order)
        FROM public.badge_definitions AS d
        LEFT JOIN private.badge_progress AS bp
          ON bp.user_id = v_caller AND bp.badge_key = d.key
        CROSS JOIN LATERAL (
          SELECT coalesce((SELECT max(ub.tier_index) FROM public.user_badges AS ub
                            WHERE ub.user_id = v_caller AND ub.badge_id = d.key), -1) AS tier_index) AS e0
        CROSS JOIN LATERAL (
          SELECT e0.tier_index, d.kind = 'hidden' AND e0.tier_index < 0 AS masked) AS x
       WHERE d.is_active), '[]'::jsonb));
END;
$function$;

REVOKE ALL ON FUNCTION public.get_my_badges() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_badges() TO authenticated, service_role;
COMMENT ON FUNCTION public.get_my_badges() IS
  'Caller''s server-recorded badges with every tier, its XP and earned dates; '
  'additive keys add kind, evidence/xp policy, visibility, value and hidden masking.';

-- ---------------------------------------------------------------------------
-- Another athlete's badges: criteria version 3 categories follow the same switches
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_user_badges(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_owner boolean;
  v_vis record;
  v_sleep boolean := false;
  v_passport boolean := false;
  v_races integer := 0;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'authentication required';
  END IF;
  IF p_user_id IS NULL OR NOT private.progression_shared_with(v_caller, p_user_id) THEN
    RETURN jsonb_build_object('schema_version', 1, 'visible', false);
  END IF;
  v_owner := v_caller = p_user_id;
  -- Round 6 (OPE-01): each badge family follows the owner's switch for that data.
  SELECT * INTO v_vis FROM private.saker_post_viewer_visibility(v_caller, p_user_id);
  IF NOT v_owner THEN
    v_sleep := private._can_see_section(v_caller, p_user_id, 'show_sleep');
    v_passport := private._can_see_section(v_caller, p_user_id, 'show_hardware');
    IF v_passport AND v_vis.run_performances THEN
      SELECT count(*)::integer INTO v_races
        FROM public.user_event_participations AS p
       WHERE p.user_id = p_user_id AND p.deleted_at IS NULL;
    END IF;
  END IF;
  RETURN jsonb_build_object(
    'schema_version', 1,
    'visible', true,
    'badges', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'key', top.badge_id,
               'tier_index', top.tier_index,
               'achieved_on', top.achieved_on,
               'earned_at', top.earned_at)
             ORDER BY top.sort_order, top.badge_id)
        FROM (
          SELECT DISTINCT ON (ub.badge_id)
                 ub.badge_id, ub.tier_index, ub.achieved_on, ub.earned_at, d.sort_order
            FROM public.user_badges AS ub
            JOIN public.badge_definitions AS d
              ON d.key = ub.badge_id AND d.is_active
            JOIN public.badge_tiers AS t
              ON t.badge_key = ub.badge_id AND t.tier_index = ub.tier_index
           WHERE ub.user_id = p_user_id
             AND (v_owner OR (
               CASE
                 -- Criteria version 3: nutrition, fasting and body badges stay
                 -- with their owner.
                 WHEN d.visibility = 'private' THEN false
                 WHEN d.category IN ('running', 'cycling', 'move') THEN v_vis.run_performances
                 WHEN ub.badge_id = 'sets' THEN v_vis.training_history
                 WHEN d.category = 'strength' THEN v_vis.lifts
                 WHEN d.category = 'heart' THEN v_vis.heart_rate
                 WHEN d.category IN ('recovery', 'steps') THEN v_sleep
                 -- Race count: only the Passport entries this viewer can see.
                 WHEN d.category = 'events' AND d.criteria_version < 3 THEN t.threshold <= v_races
                 WHEN d.category = 'events' THEN v_passport AND v_vis.run_performances
                 WHEN d.category IN ('plans', 'fun') THEN v_vis.training_history
                 ELSE false
               END))
           ORDER BY ub.badge_id, ub.tier_index DESC
        ) AS top), '[]'::jsonb));
END;
$function$;

-- ---------------------------------------------------------------------------
-- Account deletion: badge_progress joins the progression purge
-- (20261111120200 base; the result keys are unchanged)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.progression_purge_user(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_events integer;
  v_totals integer;
  v_badges integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 7392));
  DELETE FROM private.progression_recompute_queue WHERE user_id = p_user_id;
  DELETE FROM public.xp_events WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_events = ROW_COUNT;
  DELETE FROM public.user_progression WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_totals = ROW_COUNT;
  DELETE FROM public.user_badges WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_badges = ROW_COUNT;
  DELETE FROM private.badge_progress WHERE user_id = p_user_id;
  DELETE FROM private.progression_flags WHERE user_id = p_user_id;
  DELETE FROM private.progression_source_seen WHERE user_id = p_user_id;
  DELETE FROM private.progression_legacy_workouts WHERE user_id = p_user_id;
  DELETE FROM private.progression_enqueue_misses WHERE user_id = p_user_id;
  -- Queue rows were removed in this transaction; a later source delete in it
  -- must be able to enqueue again (progression_source_change_trigger).
  PERFORM pg_catalog.set_config('saker.progression_enqueued', '', true);
  RETURN jsonb_build_object('xp_events', v_events, 'user_progression', v_totals,
                            'user_badges', v_badges);
END;
$function$;

-- ---------------------------------------------------------------------------
-- Recompute when the new badge sources change (same failure-safe trigger as
-- 20261111120100: a failed enqueue never fails the athlete's write)
-- ---------------------------------------------------------------------------
DO $triggers$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'food_logs', 'fasting_sessions', 'weight_logs', 'weight_goals', 'recovery_sessions'
  ] LOOP
    IF to_regclass('public.' || v_table) IS NULL THEN
      RAISE EXCEPTION 'progression trigger target missing: %', v_table;
    END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS progression_enqueue_%1$s ON public.%1$I', v_table);
    EXECUTE format(
      'CREATE TRIGGER progression_enqueue_%1$s AFTER INSERT OR UPDATE OR DELETE '
      'ON public.%1$I FOR EACH ROW EXECUTE FUNCTION '
      'private.progression_source_change_trigger()', v_table);
  END LOOP;
END
$triggers$;

-- Sources whose rows carry no user_id column (or another owner column):
-- recipe ingredients (through their recipe), follows (the follower, for the
-- Starter Pack), and recipes and nutrition check-ins for symmetry. Same
-- contract as private.progression_source_change_trigger: never fails the
-- athlete's write, records a miss for the nightly run instead.
CREATE FUNCTION private.badge_source_change_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_user_id uuid;
  v_marker text;
  v_error text;
BEGIN
  BEGIN
    IF TG_TABLE_NAME = 'recipe_ingredients' THEN
      SELECT r.user_id INTO v_user_id
        FROM public.recipes AS r
       WHERE r.id = CASE WHEN TG_OP = 'DELETE' THEN OLD.recipe_id ELSE NEW.recipe_id END;
    ELSIF TG_TABLE_NAME = 'user_follows' THEN
      v_user_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.follower_id ELSE NEW.follower_id END;
    ELSE
      v_user_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.user_id ELSE NEW.user_id END;
    END IF;
    IF v_user_id IS NULL THEN
      RETURN NULL;
    END IF;
    v_marker := pg_catalog.pg_current_xact_id()::text || ':' || v_user_id::text;
    IF pg_catalog.current_setting('saker.progression_enqueued', true) = v_marker THEN
      RETURN NULL;
    END IF;
    PERFORM private.enqueue_progression_recompute(
      v_user_id, TG_TABLE_NAME || ':' || pg_catalog.lower(TG_OP));
  EXCEPTION WHEN OTHERS THEN
    v_error := pg_catalog.left(SQLSTATE || ' ' || SQLERRM, 1000);
    RAISE WARNING 'badge enqueue failed on %.% (%): %',
      TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP, v_error;
    IF v_user_id IS NOT NULL THEN
      BEGIN
        INSERT INTO private.progression_enqueue_misses AS m (user_id, last_error)
        SELECT u.id, v_error FROM auth.users AS u WHERE u.id = v_user_id
        ON CONFLICT (user_id) DO UPDATE
           SET last_missed_at = pg_catalog.now(), last_error = excluded.last_error;
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'badge enqueue miss not recorded: % %', SQLSTATE, SQLERRM;
      END;
    END IF;
  END;
  -- Outside the exception block, as in progression_source_change_trigger.
  IF v_user_id IS NOT NULL THEN
    PERFORM pg_catalog.set_config('saker.progression_enqueued',
      pg_catalog.pg_current_xact_id()::text || ':' || v_user_id::text, true);
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION private.badge_source_change_trigger() FROM PUBLIC, anon, authenticated;

DO $badge_triggers$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['recipes', 'recipe_ingredients', 'nutrition_checkins', 'user_follows'] LOOP
    IF to_regclass('public.' || v_table) IS NULL THEN
      RAISE EXCEPTION 'badge trigger target missing: %', v_table;
    END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS badge_enqueue_%1$s ON public.%1$I', v_table);
    EXECUTE format(
      'CREATE TRIGGER badge_enqueue_%1$s AFTER INSERT OR UPDATE OR DELETE '
      'ON public.%1$I FOR EACH ROW EXECUTE FUNCTION '
      'private.badge_source_change_trigger()', v_table);
  END LOOP;
END
$badge_triggers$;

NOTIFY pgrst, 'reload schema';
COMMIT;
