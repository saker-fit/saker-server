-- Forward only: shoes and bikes with the distance they have done.
--
-- Tables
--   public.gear_items      a pair of shoes or a bike. Its owner reads it; only the functions write.
--   public.activity_gear   which gear an activity was done with. No row: nothing chosen. A row
--                          without gear: the person chose "none", and Saker leaves it that way.
--   Both go with the account. Deleting an activity takes its link along; deleting gear takes all
--   its links along.
--
-- Distance is never stored. It is added up from the activities when it is read, so a run that is
-- edited, deleted or taken over by the watch's copy is always counted right, and once.
--
-- Choosing by itself
--   Gear can be the usual one for running, walking, hiking or riding, from a day on. A new activity
--   of that kind gets it, whatever its source. When that choice is made or changed, activities
--   since that day without gear get it too. An activity the person decided about is never changed.
--
-- App functions (authenticated)
--   my_gear(activity id = NULL) -> {gear: [...], activity: {sport, gear_id} | null}
--   save_gear(gear id, fields) -> the same, plus "added": how many past activities it was given
--   delete_gear(gear id)
--   set_activity_gear(activity id, gear id | NULL) -> as my_gear(activity id)
--
-- Moving to another server (20261223111000): two sections more. Links of Garmin activities stay
-- behind with the activities.
--
-- Nothing here is shown to anyone but the owner.
-- Undo: drop the two triggers, the functions and the tables, and re-create the two account_move
-- functions from 20261223111000.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE public.gear_items (
  id                  uuid PRIMARY KEY,
  user_id             uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  kind                text NOT NULL CHECK (kind IN ('shoes', 'bike')),
  name                text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 60),
  -- What it had done before Saker counted.
  starting_distance_m double precision NOT NULL DEFAULT 0 CHECK (starting_distance_m BETWEEN 0 AND 1000000000),
  remind_at_m         double precision CHECK (remind_at_m BETWEEN 1000 AND 1000000000),
  -- The kinds of activity this is the usual gear for, from used_since on.
  used_for            text[] NOT NULL DEFAULT '{}'
    CHECK (used_for <@ ARRAY['run', 'walk', 'hike', 'ride'] AND cardinality(used_for) <= 4
           AND array_position(used_for, NULL) IS NULL),
  used_since          timestamptz NOT NULL DEFAULT now(),
  retired_at          timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gear_items_retired_is_not_usual CHECK (retired_at IS NULL OR used_for = '{}'),
  UNIQUE (id, user_id)
);
CREATE INDEX gear_items_user_idx ON public.gear_items (user_id);

CREATE TABLE public.activity_gear (
  activity_id bigint PRIMARY KEY REFERENCES public.health_activities (id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  gear_id     uuid,
  -- False once the person decided.
  automatic   boolean NOT NULL DEFAULT false,
  -- Gear can only be on its owner's activities.
  FOREIGN KEY (gear_id, user_id) REFERENCES public.gear_items (id, user_id) ON DELETE CASCADE
);
CREATE INDEX activity_gear_gear_idx ON public.activity_gear (gear_id, user_id);
CREATE INDEX activity_gear_user_idx ON public.activity_gear (user_id);

ALTER TABLE public.gear_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activity_gear ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.gear_items, public.activity_gear FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.gear_items, public.activity_gear TO authenticated;
CREATE POLICY gear_items_own ON public.gear_items
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
CREATE POLICY activity_gear_own ON public.activity_gear
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));

-- Which gear an activity can wear out: run, walk, hike, ride, or null for the rest.
CREATE FUNCTION private.gear_sport(p_activity_type text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $function$
  SELECT CASE
    WHEN lower(p_activity_type) ~ '(^|_)run' THEN 'run'
    WHEN lower(p_activity_type) ~ 'hik' THEN 'hike'
    WHEN lower(p_activity_type) ~ 'walk' THEN 'walk'
    WHEN lower(p_activity_type) ~ '(^|_)(e?bik|cycl|ride)|virtualride' THEN 'ride'
  END;
$function$;

-- A ride without distance, or on a machine, says nothing about the person's own bike.
CREATE FUNCTION private.gear_goes_by_itself(p_activity_type text, p_distance_m double precision)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $function$
  SELECT CASE private.gear_sport(p_activity_type)
    WHEN 'ride' THEN COALESCE(p_distance_m, 0) > 0 AND lower(p_activity_type) !~ '(indoor|stationary|spin|virtual)'
    ELSE private.gear_sport(p_activity_type) IS NOT NULL
  END;
$function$;

CREATE FUNCTION private.health_activities_usual_gear()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  -- A run that turns out to be a ride loses the shoes Saker had given it.
  IF TG_OP = 'UPDATE' AND private.gear_sport(OLD.activity_type) IS DISTINCT FROM private.gear_sport(NEW.activity_type) THEN
    DELETE FROM public.activity_gear AS l WHERE l.activity_id = NEW.id AND l.automatic;
  END IF;
  IF private.gear_goes_by_itself(NEW.activity_type, NEW.distance_m) THEN
    -- KEY SHARE: gear deleted at this moment must not fail the activity.
    INSERT INTO public.activity_gear (activity_id, user_id, gear_id, automatic)
    SELECT NEW.id, NEW.user_id, g.id, true
      FROM public.gear_items AS g
     WHERE g.user_id = NEW.user_id
       AND private.gear_sport(NEW.activity_type) = ANY (g.used_for)
       AND g.used_since <= NEW.start_time
     ORDER BY g.used_since DESC, g.created_at DESC, g.id
     LIMIT 1
       FOR KEY SHARE
    ON CONFLICT (activity_id) DO NOTHING;
  END IF;
  RETURN NULL;
END;
$function$;

CREATE TRIGGER health_activities_usual_gear_insert
  AFTER INSERT ON public.health_activities
  FOR EACH ROW EXECUTE FUNCTION private.health_activities_usual_gear();
CREATE TRIGGER health_activities_usual_gear_update
  AFTER UPDATE OF activity_type, distance_m ON public.health_activities
  FOR EACH ROW WHEN (OLD.activity_type IS DISTINCT FROM NEW.activity_type
                     OR (COALESCE(OLD.distance_m, 0) = 0 AND NEW.distance_m > 0))
  EXECUTE FUNCTION private.health_activities_usual_gear();

CREATE FUNCTION private.gear_caller()
RETURNS uuid LANGUAGE plpgsql STABLE SET search_path = '' AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'Authentication is required.' USING ERRCODE = '42501';
  END IF;
  RETURN auth.uid();
END;
$function$;

-- Two copies of one outing (two apps in Health Connect, say) count once: the longer one.
CREATE FUNCTION private.gear_json(p_user uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $function$
  WITH done AS MATERIALIZED (
    SELECT l.gear_id, a.id, a.start_time,
           a.start_time + make_interval(secs => GREATEST(a.duration_seconds, 0)) AS end_time,
           GREATEST(COALESCE(a.duration_seconds, 0), 0) AS seconds,
           GREATEST(COALESCE(a.distance_m, 0), 0) AS meters
      FROM public.activity_gear AS l
      JOIN public.health_activities AS a ON a.id = l.activity_id
     WHERE l.user_id = p_user AND l.gear_id IS NOT NULL
  ),
  -- Only neighbours can be copies, so each row is compared with the few that start around it.
  near AS (
    SELECT d.*, array_agg(d.id) OVER w AS ids, array_agg(d.meters) OVER w AS all_meters,
           array_agg(d.seconds) OVER w AS all_seconds, array_agg(d.start_time) OVER w AS starts,
           array_agg(d.end_time) OVER w AS ends
      FROM done AS d
    WINDOW w AS (PARTITION BY d.gear_id ORDER BY d.start_time, d.id ROWS BETWEEN 4 PRECEDING AND 4 FOLLOWING)
  ),
  totals AS (
    SELECT n.gear_id, sum(n.meters) AS meters, count(*) AS activities, max(n.start_time) AS last_used
      FROM near AS n
     WHERE NOT EXISTS (
       SELECT 1 FROM unnest(n.ids, n.all_meters, n.all_seconds, n.starts, n.ends) AS o(id, meters, seconds, start_time, end_time)
        WHERE LEAST(o.seconds, n.seconds) > 0
          AND extract(epoch FROM LEAST(o.end_time, n.end_time) - GREATEST(o.start_time, n.start_time))
              >= 0.5 * LEAST(o.seconds, n.seconds)
          AND (o.meters, o.id) > (n.meters, n.id))
     GROUP BY n.gear_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', g.id, 'kind', g.kind, 'name', g.name,
           'starting_distance_m', g.starting_distance_m, 'remind_at_m', g.remind_at_m,
           'used_for', g.used_for, 'used_since', g.used_since, 'retired_at', g.retired_at,
           'distance_m', g.starting_distance_m + COALESCE(t.meters, 0),
           'activities', COALESCE(t.activities, 0), 'last_used_at', t.last_used)
         ORDER BY g.retired_at DESC NULLS FIRST, g.kind DESC, t.last_used DESC NULLS LAST, g.created_at DESC, g.id), '[]'::jsonb)
    FROM public.gear_items AS g
    LEFT JOIN totals AS t ON t.gear_id = g.id
   WHERE g.user_id = p_user;
$function$;

CREATE FUNCTION public.my_gear(p_activity_id bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_uid uuid := private.gear_caller();
BEGIN
  RETURN jsonb_build_object(
    'gear', private.gear_json(v_uid),
    'activity', (SELECT jsonb_build_object('sport', private.gear_sport(a.activity_type), 'gear_id', l.gear_id)
                   FROM public.health_activities AS a
                   LEFT JOIN public.activity_gear AS l ON l.activity_id = a.id
                  WHERE a.id = p_activity_id AND a.user_id = v_uid));
END;
$function$;

-- p_gear: kind, name, starting_distance_m, remind_at_m, used_for, used_since, retired. Always all
-- of it. The app makes the id, so a repeated save is the same gear.
CREATE FUNCTION public.save_gear(p_gear_id uuid, p_gear jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_uid uuid := private.gear_caller();
  v_old public.gear_items%ROWTYPE;
  v_new public.gear_items%ROWTYPE;
  v_retired boolean;
  v_added integer := 0;
BEGIN
  IF p_gear_id IS NULL OR jsonb_typeof(p_gear) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_gear -> 'used_for') IS DISTINCT FROM 'array' OR octet_length(p_gear::text) > 4096 THEN
    RAISE EXCEPTION 'Invalid gear.' USING ERRCODE = '22023';
  END IF;
  -- One change at a time for each person, so only one is ever the usual gear for a sport.
  PERFORM pg_advisory_xact_lock(hashtextextended('save_gear:' || v_uid::text, 0));
  SELECT * INTO v_old FROM public.gear_items AS g WHERE g.id = p_gear_id;
  IF FOUND AND v_old.user_id <> v_uid THEN
    RAISE EXCEPTION 'Gear not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_old.id IS NULL AND (SELECT count(*) FROM public.gear_items AS g WHERE g.user_id = v_uid) >= 100 THEN
    RAISE EXCEPTION 'You can keep up to 100 shoes and bikes.' USING ERRCODE = '54000';
  END IF;

  BEGIN
    v_retired := COALESCE((p_gear ->> 'retired')::boolean, false);
    v_new.id := p_gear_id;
    v_new.user_id := v_uid;
    v_new.kind := p_gear ->> 'kind';
    v_new.name := btrim(p_gear ->> 'name');
    v_new.starting_distance_m := COALESCE((p_gear ->> 'starting_distance_m')::double precision, 0);
    v_new.remind_at_m := (p_gear ->> 'remind_at_m')::double precision;
    v_new.used_for := CASE WHEN v_retired THEN '{}' ELSE ARRAY(
      SELECT DISTINCT u.value FROM jsonb_array_elements_text(p_gear -> 'used_for') AS u(value) ORDER BY u.value) END;
    v_new.used_since := COALESCE((p_gear ->> 'used_since')::timestamptz, v_old.used_since, now());
    v_new.retired_at := CASE WHEN v_retired THEN COALESCE(v_old.retired_at, now()) END;
    v_new.created_at := COALESCE(v_old.created_at, now());
    INSERT INTO public.gear_items SELECT v_new.*
    ON CONFLICT (id) DO UPDATE
       SET kind = EXCLUDED.kind, name = EXCLUDED.name, starting_distance_m = EXCLUDED.starting_distance_m,
           remind_at_m = EXCLUDED.remind_at_m, used_for = EXCLUDED.used_for, used_since = EXCLUDED.used_since,
           retired_at = EXCLUDED.retired_at
     WHERE gear_items.user_id = v_uid;
  EXCEPTION WHEN data_exception OR check_violation OR not_null_violation THEN
    RAISE EXCEPTION 'Invalid gear.' USING ERRCODE = '22023';
  END;

  IF v_new.used_for <> '{}' THEN
    UPDATE public.gear_items AS g
       SET used_for = ARRAY(SELECT u FROM unnest(g.used_for) AS u WHERE u <> ALL (v_new.used_for) ORDER BY u)
     WHERE g.user_id = v_uid AND g.id <> p_gear_id AND g.used_for && v_new.used_for;
    IF (v_old.used_for, v_old.used_since) IS DISTINCT FROM (v_new.used_for, v_new.used_since) THEN
      INSERT INTO public.activity_gear (activity_id, user_id, gear_id, automatic)
      SELECT a.id, v_uid, p_gear_id, true
        FROM public.health_activities AS a
       WHERE a.user_id = v_uid
         AND a.start_time >= v_new.used_since
         AND private.gear_goes_by_itself(a.activity_type, a.distance_m)
         AND private.gear_sport(a.activity_type) = ANY (v_new.used_for)
      ON CONFLICT (activity_id) DO NOTHING;
      GET DIAGNOSTICS v_added = ROW_COUNT;
    END IF;
  END IF;
  RETURN public.my_gear() || jsonb_build_object('added', v_added);
END;
$function$;

CREATE FUNCTION public.delete_gear(p_gear_id uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_uid uuid := private.gear_caller();
BEGIN
  DELETE FROM public.gear_items AS g WHERE g.id = p_gear_id AND g.user_id = v_uid;
END;
$function$;

CREATE FUNCTION public.set_activity_gear(p_activity_id bigint, p_gear_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_uid uuid := private.gear_caller();
BEGIN
  PERFORM 1 FROM public.health_activities AS a
    WHERE a.id = p_activity_id AND a.user_id = v_uid AND private.gear_sport(a.activity_type) IS NOT NULL
    FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Activity not found.' USING ERRCODE = 'P0002';
  END IF;
  IF p_gear_id IS NOT NULL THEN
    PERFORM 1 FROM public.gear_items AS g WHERE g.id = p_gear_id AND g.user_id = v_uid FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Gear not found.' USING ERRCODE = 'P0002';
    END IF;
  END IF;
  INSERT INTO public.activity_gear (activity_id, user_id, gear_id, automatic)
  VALUES (p_activity_id, v_uid, p_gear_id, false)
  ON CONFLICT (activity_id) DO UPDATE SET gear_id = EXCLUDED.gear_id, automatic = false;
  RETURN public.my_gear(p_activity_id);
END;
$function$;

REVOKE ALL ON FUNCTION private.gear_sport(text), private.gear_goes_by_itself(text, double precision),
  private.health_activities_usual_gear(), private.gear_caller(), private.gear_json(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.my_gear(bigint), public.save_gear(uuid, jsonb), public.delete_gear(uuid),
  public.set_activity_gear(bigint, uuid)
  FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.my_gear(bigint), public.save_gear(uuid, jsonb), public.delete_gear(uuid),
  public.set_activity_gear(bigint, uuid)
  TO authenticated;

COMMENT ON TABLE public.gear_items IS 'Shoes and bikes. Owner-only; written by save_gear and delete_gear.';
COMMENT ON TABLE public.activity_gear IS
  'The gear an activity was done with. Null gear means the person chose none. Owner-only.';

-- Account moves ----------------------------------------------------------------------------------
-- As in 20261223111000, plus gear_items and activity_gear. Gear comes after the activities, so it
-- is not given to them again on arrival.
CREATE OR REPLACE FUNCTION private.account_move_sections()
RETURNS TABLE (place integer, section text, table_name text, key_column text, key_type text, mine text)
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT row_number() OVER ()::integer, v.section, COALESCE(v.table_name, v.section), v.key_column, v.key_type,
         COALESCE(v.mine, 't.user_id = $1')
    FROM (VALUES
      ('user_profiles', NULL, 'id', 'uuid', 't.id = $1'),
      ('user_settings', NULL, 'id', 'uuid', NULL),
      ('user_privacy_settings', NULL, 'user_id', 'uuid', NULL),
      ('user_exercises', NULL, 'id', 'uuid', NULL),
      ('equipment_brands', NULL, 'id', 'bigint', 't.user_id = $1 AND NOT t.is_system'),
      ('equipment_instances', NULL, 'id', 'uuid', $$t.owner_user_id = $1 AND t.scope = 'user'$$),
      ('equipment_exercise_links', NULL, 'id', 'uuid', NULL),
      ('exercise_equipment_defaults', NULL, 'id', 'uuid', NULL),
      ('templates', NULL, 'id', 'uuid', $$t.owner_user_id = $1 AND t.origin = 'user'$$),
      ('template_versions', NULL, 'id', 'uuid', $$t.template_id IN (SELECT o.id FROM public.templates AS o WHERE o.owner_user_id = $1 AND o.origin = 'user')$$),
      ('templates_links', 'templates', 'id', 'uuid', $$t.owner_user_id = $1 AND t.origin = 'user' AND t.latest_version_id IS NOT NULL$$),
      ('user_template_preferences', NULL, 'template_id', 'uuid', NULL),
      ('routines', NULL, 'id', 'bigint', NULL),
      ('routine_exercises', NULL, 'id', 'bigint', NULL),
      ('routine_sets', NULL, 'id', 'bigint', 't.routine_exercise_id IN (SELECT o.id FROM public.routine_exercises AS o WHERE o.user_id = $1)'),
      ('training_programs', NULL, 'id', 'bigint', NULL),
      ('plan_sessions', NULL, 'id', 'bigint', 't.plan_id IN (SELECT o.id FROM public.training_programs AS o WHERE o.user_id = $1)'),
      ('planned_workouts', NULL, 'id', 'bigint', NULL),
      ('planned_workout_exercises', NULL, 'id', 'bigint', 't.planned_workout_id IN (SELECT o.id FROM public.planned_workouts AS o WHERE o.user_id = $1)'),
      ('planned_workout_sets', NULL, 'id', 'bigint', 't.planned_workout_exercise_id IN (SELECT e.id FROM public.planned_workout_exercises AS e JOIN public.planned_workouts AS o ON o.id = e.planned_workout_id WHERE o.user_id = $1)'),
      ('planned_workout_steps', NULL, 'id', 'bigint', 't.planned_workout_id IN (SELECT o.id FROM public.planned_workouts AS o WHERE o.user_id = $1)'),
      ('planned_recovery_sessions', NULL, 'id', 'bigint', NULL),
      ('workouts', NULL, 'id', 'bigint', NULL),
      ('workout_exercises', NULL, 'id', 'bigint', NULL),
      ('exercise_sets', NULL, 'id', 'bigint', 't.workout_exercise_id IN (SELECT o.id FROM public.workout_exercises AS o WHERE o.user_id = $1)'),
      ('workout_sessions', NULL, 'id', 'bigint', NULL),
      ('health_activity_dismissals', NULL, 'external_id', 'text', $$t.user_id = $1 AND t.source IS DISTINCT FROM 'garmin'$$),
      ('health_activities', NULL, 'id', 'bigint', NULL),
      ('health_activity_streams', NULL, 'activity_id', 'bigint', NULL),
      ('gear_items', NULL, 'id', 'uuid', NULL),
      ('activity_gear', NULL, 'activity_id', 'bigint', $$t.user_id = $1 AND EXISTS (SELECT 1 FROM public.health_activities AS o WHERE o.id = t.activity_id AND NOT private.activity_holds_garmin(o.source, o.summary, o.id))$$),
      ('health_daily_summaries', NULL, 'id', 'bigint', NULL),
      ('activity_performance_exclusions', NULL, 'id', 'bigint', NULL),
      ('recovery_sessions', NULL, 'id', 'uuid', NULL),
      ('custom_foods', NULL, 'id', 'bigint', NULL),
      ('recipes', NULL, 'id', 'bigint', NULL),
      ('recipe_ingredients', NULL, 'id', 'bigint', 't.recipe_id IN (SELECT o.id FROM public.recipes AS o WHERE o.user_id = $1)'),
      ('library_favorites', NULL, 'id', 'bigint', NULL),
      ('food_logs', NULL, 'id', 'bigint', NULL),
      ('water_logs', NULL, 'id', 'bigint', NULL),
      ('fasting_sessions', NULL, 'id', 'uuid', NULL),
      ('nutrition_goal_plans', NULL, 'id', 'bigint', NULL),
      ('nutrition_goal_targets', NULL, 'id', 'bigint', 't.plan_id IN (SELECT o.id FROM public.nutrition_goal_plans AS o WHERE o.user_id = $1)'),
      ('nutrition_checkins', NULL, 'id', 'bigint', 't.plan_id IN (SELECT o.id FROM public.nutrition_goal_plans AS o WHERE o.user_id = $1)'),
      ('nutrition_goal_preferences', NULL, 'user_id', 'uuid', NULL),
      ('tdee_history', NULL, 'id', 'uuid', NULL),
      ('tdee_excluded_days', NULL, 'id', 'bigint', NULL),
      ('weight_logs', NULL, 'id', 'bigint', $$t.user_id = $1 AND t.log_source IS DISTINCT FROM 'garmin'$$),
      ('weight_goals', NULL, 'id', 'bigint', NULL),
      ('body_measurements', NULL, 'id', 'uuid', NULL),
      ('progress_photos', NULL, 'id', 'uuid', NULL),
      ('event_instances', NULL, 'id', 'uuid', 't.id IN (SELECT o.event_instance_id FROM public.user_event_participations AS o WHERE o.user_id = $1 AND o.deleted_at IS NULL)'),
      ('user_event_participations', NULL, 'id', 'uuid', 't.user_id = $1 AND t.deleted_at IS NULL'),
      ('saved_races', NULL, 'race_id', 'text', NULL),
      ('user_posts', NULL, 'id', 'uuid', 't.user_id = $1 AND NOT COALESCE(t.deleted, false)'),
      ('planned_workouts_links', 'planned_workouts', 'id', 'bigint', NULL)
    ) AS v(section, table_name, key_column, key_type, mine);
$function$;

CREATE OR REPLACE FUNCTION private.account_move_references()
RETURNS TABLE (section text, column_name text, target text, kind text)
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  VALUES
    ('equipment_instances', 'equipment_model_id', 'equipment_models', 'optional'),
    ('equipment_exercise_links', 'exercise_id', 'exercises', 'optional'),
    ('equipment_exercise_links', 'user_exercise_id', 'user_exercises', 'optional'),
    ('equipment_exercise_links', 'equipment_instance_id', 'equipment_instances', 'optional'),
    ('equipment_exercise_links', 'equipment_model_id', 'equipment_models', 'optional'),
    ('exercise_equipment_defaults', 'exercise_id', 'exercises', 'optional'),
    ('exercise_equipment_defaults', 'user_exercise_id', 'user_exercises', 'optional'),
    ('exercise_equipment_defaults', 'default_equipment_instance_id', 'equipment_instances', 'optional'),
    ('exercise_equipment_defaults', 'default_equipment_model_id', 'equipment_models', 'optional'),
    ('template_versions', 'template_id', 'templates', 'parent'),
    ('template_versions', 'duplicated_from_template_id', 'templates', 'optional'),
    ('template_versions', 'duplicated_from_version_id', 'template_versions', 'optional'),
    ('user_template_preferences', 'template_id', 'templates', 'needed'),
    ('routine_exercises', 'routine_id', 'routines', 'parent'),
    ('routine_exercises', 'exercise_id', 'exercises', 'optional'),
    ('routine_exercises', 'user_exercise_id', 'user_exercises', 'optional'),
    ('routine_sets', 'routine_exercise_id', 'routine_exercises', 'parent'),
    ('plan_sessions', 'plan_id', 'training_programs', 'parent'),
    ('plan_sessions', 'source_template_id', 'templates', 'optional'),
    ('plan_sessions', 'source_template_version_id', 'template_versions', 'optional'),
    ('plan_sessions', 'detached_from_template_version_id', 'template_versions', 'optional'),
    ('planned_workouts', 'program_id', 'training_programs', 'optional'),
    ('planned_workouts', 'plan_session_id', 'plan_sessions', 'optional'),
    ('planned_workouts', 'source_template_id', 'templates', 'optional'),
    ('planned_workouts', 'source_template_version_id', 'template_versions', 'optional'),
    ('planned_workout_exercises', 'planned_workout_id', 'planned_workouts', 'parent'),
    ('planned_workout_exercises', 'exercise_id', 'exercises', 'optional'),
    ('planned_workout_exercises', 'user_exercise_id', 'user_exercises', 'optional'),
    ('planned_workout_sets', 'planned_workout_exercise_id', 'planned_workout_exercises', 'parent'),
    ('planned_workout_steps', 'planned_workout_id', 'planned_workouts', 'parent'),
    ('planned_recovery_sessions', 'program_id', 'training_programs', 'optional'),
    ('workouts', 'planned_workout_id', 'planned_workouts', 'optional'),
    ('workout_exercises', 'workout_id', 'workouts', 'parent'),
    ('workout_exercises', 'exercise_id', 'exercises', 'optional'),
    ('workout_exercises', 'user_exercise_id', 'user_exercises', 'optional'),
    ('workout_exercises', 'equipment_brand_id', 'equipment_brands', 'optional'),
    ('exercise_sets', 'workout_exercise_id', 'workout_exercises', 'parent'),
    ('exercise_sets', 'equipment_instance_id', 'equipment_instances', 'optional'),
    ('exercise_sets', 'equipment_model_id', 'equipment_models', 'optional'),
    ('workout_sessions', 'planned_workout_id', 'planned_workouts', 'optional'),
    ('workout_sessions', 'source_template_id', 'templates', 'optional'),
    ('workout_sessions', 'source_template_version_id', 'template_versions', 'optional'),
    ('workout_sessions', 'started_from_plan_session_id', 'plan_sessions', 'optional'),
    ('health_activity_streams', 'activity_id', 'health_activities', 'parent'),
    ('activity_gear', 'activity_id', 'health_activities', 'needed'),
    ('activity_gear', 'gear_id', 'gear_items', 'optional'),
    ('recovery_sessions', 'planned_recovery_session_id', 'planned_recovery_sessions', 'optional'),
    ('recipe_ingredients', 'recipe_id', 'recipes', 'parent'),
    ('library_favorites', 'recipe_id', 'recipes', 'optional'),
    ('library_favorites', 'custom_food_id', 'custom_foods', 'optional'),
    ('food_logs', 'custom_food_id', 'custom_foods', 'optional'),
    ('fasting_sessions', 'ended_by_food_log_id', 'food_logs', 'optional'),
    ('nutrition_goal_targets', 'plan_id', 'nutrition_goal_plans', 'parent'),
    ('nutrition_checkins', 'plan_id', 'nutrition_goal_plans', 'parent'),
    ('user_event_participations', 'event_instance_id', 'event_instances', 'needed'),
    ('user_event_participations', 'linked_workout_id', 'workouts', 'optional'),
    ('user_event_participations', 'linked_activity_id', 'health_activities', 'optional'),
    ('user_posts', 'workout_id', 'workouts', 'optional'),
    ('user_posts', 'activity_id', 'health_activities', 'optional'),
    ('user_posts', 'passport_entry_id', 'user_event_participations', 'optional');
$function$;

NOTIFY pgrst, 'reload schema';

COMMIT;
