-- Forward only: warm-ups and sets that were never ticked stop counting.
--
-- The app already leaves both out of volume, set counts and records. On the
-- server the PR lists, PR badges, leaderboards and comparisons counted
-- warm-ups, and the feeds and a new post's muscle map also counted sets
-- nobody ticked off, so the same workout showed two different totals.
--
--   private.counted_exercise_sets   exercise_sets without warm-ups and unticked sets
--
-- A workout with no ticked set at all (some imports) keeps counting its
-- working sets, as in the app. Functions that already ask for
-- is_completed = true still do, so records come from ticked sets only.
--
-- Each function below is rewritten from its stored definition: only the table
-- name changes, the number of matches must be exactly as reviewed, and owner,
-- grants, volatility and settings stay. Anything unexpected rolls back the
-- whole migration; a second run changes nothing.
--
-- No stored row changes. Records are worked out when they are read; a cached
-- performance snapshot follows the next time that person's data refreshes.
-- Muscle maps of posts made before this keep their numbers.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE VIEW private.counted_exercise_sets AS
  SELECT es.*
    FROM public.exercise_sets AS es
   WHERE pg_catalog.lower(pg_catalog.btrim(COALESCE(es.set_type, '')))
           NOT IN ('w', 'warmup', 'warm-up')
     AND (es.is_completed
          OR NOT EXISTS (
            SELECT 1
              FROM public.workout_exercises AS mine
              JOIN public.workout_exercises AS other ON other.workout_id = mine.workout_id
              JOIN public.exercise_sets AS ticked ON ticked.workout_exercise_id = other.id
             WHERE mine.id = es.workout_exercise_id
               AND ticked.is_completed));

REVOKE ALL ON TABLE private.counted_exercise_sets
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON VIEW private.counted_exercise_sets IS
  'exercise_sets that count toward volume, set counts and records: no warm-ups, and only ticked sets unless the workout has none. For SECURITY DEFINER functions.';

DO $rewrite$
DECLARE
  _target record;
  _oid oid;
  _def text;
  _found integer;
  _before jsonb;
  _after jsonb;
  -- The table with or without its schema, never inside another name.
  _table constant text := '(?<![[:alnum:]_.])(public\.)?exercise_sets(?![[:alnum:]_])';
BEGIN
  FOR _target IN
    SELECT * FROM (VALUES
      ('private.personal_records_for(uuid)', 1),
      ('private.workout_pr_badges(uuid,bigint)', 1),
      ('private.refresh_performance_user(uuid)', 2),
      ('public._get_community_feed_v1(integer,integer)', 3),
      ('public._get_discover_feed_v1(integer,integer)', 3),
      ('public._get_social_feed_v122(integer,uuid)', 1),
      ('public._get_social_feed_v123(integer,uuid)', 2),
      ('public._get_user_feed_v125(uuid,integer,uuid)', 1),
      ('public.compare_users(uuid)', 2),
      ('public.create_workout_post(integer,text,text)', 1),
      ('public.get_exercise_leaderboard(uuid,uuid)', 1),
      ('public.get_my_pr_count(integer)', 1),
      ('public.get_planner_progress(integer,integer)', 2),
      ('public.get_user_personal_records(uuid)', 1),
      ('public.get_user_profile_stats(uuid)', 2)
    ) AS t(fn, expected)
  LOOP
    _oid := to_regprocedure(_target.fn);
    IF _oid IS NULL THEN
      RAISE EXCEPTION 'counted sets: % is missing', _target.fn;
    END IF;
    _def := pg_catalog.pg_get_functiondef(_oid);
    _found := regexp_count(_def, _table);
    IF _found = 0 AND position('private.counted_exercise_sets' IN _def) > 0 THEN
      CONTINUE;
    END IF;
    IF _found <> _target.expected THEN
      RAISE EXCEPTION 'counted sets: % reads exercise_sets % times, expected %',
        _target.fn, _found, _target.expected;
    END IF;
    SELECT to_jsonb(p) - ARRAY['prosrc', 'xmin'] INTO _before
      FROM pg_catalog.pg_proc AS p WHERE p.oid = _oid;
    EXECUTE regexp_replace(_def, _table, 'private.counted_exercise_sets', 'g');
    SELECT to_jsonb(p) - ARRAY['prosrc', 'xmin'] INTO _after
      FROM pg_catalog.pg_proc AS p WHERE p.oid = _oid;
    IF _after IS DISTINCT FROM _before THEN
      RAISE EXCEPTION 'counted sets: % changed more than its body', _target.fn;
    END IF;
  END LOOP;
END;
$rewrite$;

COMMIT;
