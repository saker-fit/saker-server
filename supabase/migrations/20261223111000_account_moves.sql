-- Forward only: bring an account's own data from one Saker server to another (Saker Cloud to a
-- server of one's own, or the other way round).
--
-- The phone does the carrying. It is signed in on both servers, reads page by page from the old
-- one (account_move_export) and hands each page to the new one (account_move_import). The two
-- servers never talk to each other, no password or token leaves the phone, and the old account
-- stays as it is until its owner deletes it.
--
--   * Both sides act only for the signed-in person, never for a connected AI account.
--   * Import never trusts the page: the owner is always the caller, references are followed only
--     to rows this same move created (or to the shared catalog), moderation and verification are
--     decided here, and table rules and triggers all still apply.
--   * Every moved row is remembered, so a move that stopped can be run again without duplicates.
--   * Anything that came from Garmin stays behind. Its developer agreement (4.1) does not allow
--     passing it to another server. The same cleaning runs on export and on import.
--   * Other people's things do not move: followers, likes, comments, clubs. Nor do XP, badges and
--     records, which each server works out from the workouts.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE private.account_moves (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  -- SHA-256 of the old server's address and account, so the address itself is not kept.
  source_hash text NOT NULL CHECK (source_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, source_hash)
);
CREATE TABLE private.account_move_ids (
  move_id bigint NOT NULL REFERENCES private.account_moves(id) ON DELETE CASCADE,
  section text NOT NULL,
  old_id text NOT NULL,
  new_id text NOT NULL,
  -- False when the row was already here (the phone had synced the same activity, say).
  created boolean NOT NULL,
  PRIMARY KEY (move_id, section, old_id)
);
-- Ids that had to change and may also be written inside a saved plan or post.
CREATE INDEX account_move_ids_changed_idx ON private.account_move_ids (move_id)
  WHERE section IN ('user_exercises', 'equipment_instances', 'templates', 'template_versions',
                    'event_instances', 'user_event_participations') AND new_id <> old_id;
ALTER TABLE private.account_moves ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.account_move_ids ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.account_moves, private.account_move_ids FROM PUBLIC, anon, authenticated, service_role;

-- What moves, in the order it has to arrive. `mine` picks the caller's rows ($1) from table t.
-- The two "links" sections fill in references that point forward in the order.
CREATE FUNCTION private.account_move_sections()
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

-- References between moved rows. `kind`: parent = without it the row is left behind, and a row
-- whose parent was already here is too (its parent already has its own); needed = left behind
-- without it; optional = emptied. `catalog` may also point at the server's own shared rows.
CREATE FUNCTION private.account_move_references()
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

-- A row without anything that came from Garmin, or null when nothing of it may move.
CREATE FUNCTION private.account_move_clean(p_section text, p_row jsonb)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $function$
DECLARE
  _row jsonb := p_row;
  _metrics CONSTANT text[] := ARRAY['steps', 'resting_hr', 'sleep_seconds', 'hrv_rmssd', 'active_calories', 'total_calories'];
  _metric text;
  _left boolean := false;
BEGIN
  IF p_section IN ('health_activities', 'health_activity_streams', 'health_activity_dismissals', 'health_daily_summaries')
     AND lower(_row ->> 'source') = 'garmin' THEN
    RETURN NULL;
  END IF;
  CASE p_section
    WHEN 'health_activities' THEN
      IF COALESCE(_row -> 'summary' ? 'garmin_activity_id', false) THEN
        RETURN NULL;
      END IF;
    WHEN 'health_daily_summaries' THEN
      FOREACH _metric IN ARRAY _metrics LOOP
        IF _row -> 'metric_sources' ->> _metric = 'garmin' THEN
          _row := _row - _metric;
        END IF;
        _left := _left OR COALESCE((_row ->> _metric)::numeric, 0) > 0;
      END LOOP;
      IF NOT _left THEN
        RETURN NULL;
      END IF;
      _row := _row - 'metric_sources';
    WHEN 'workouts' THEN
      IF _row ->> 'hr_source' = 'garmin' THEN
        _row := _row - ARRAY['average_hr', 'max_hr', 'hr_sample_count', 'hr_source', 'hr_source_id',
                             'hr_source_name', 'hr_source_metadata', 'hr_last_reconcile_at'];
      END IF;
    WHEN 'weight_logs' THEN
      IF _row ->> 'log_source' = 'garmin' THEN
        RETURN NULL;
      END IF;
    ELSE
      NULL;
  END CASE;
  RETURN _row;
END;
$function$;

-- One row as it leaves this server, or null when it stays behind.
CREATE FUNCTION private.account_move_outgoing(p_section text, p_row jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  CASE p_section
    WHEN 'health_activities' THEN
      IF private.activity_holds_garmin(p_row ->> 'source', p_row -> 'summary', (p_row ->> 'id')::bigint) THEN
        RETURN NULL;
      END IF;
    WHEN 'activity_performance_exclusions' THEN
      -- A mark on an activity that stays behind.
      IF p_row ->> 'source_type' = 'health_activity' AND EXISTS (SELECT 1 FROM public.health_activities AS a
           WHERE a.id::text = p_row ->> 'source_id' AND private.activity_holds_garmin(a.source, a.summary, a.id)) THEN
        RETURN NULL;
      END IF;
    WHEN 'user_posts' THEN
      -- A post a moderator took down does not come back by moving.
      IF COALESCE((p_row ->> 'moderation_hidden')::boolean, false)
         OR private.saker_post_has_garmin_data((p_row ->> 'id')::uuid)
         OR EXISTS (SELECT 1 FROM public.health_activities AS a
                     WHERE a.id = (p_row ->> 'activity_id')::bigint
                       AND private.activity_holds_garmin(a.source, a.summary, a.id)) THEN
        RETURN NULL;
      END IF;
    WHEN 'templates_links' THEN
      RETURN jsonb_build_object('id', p_row -> 'id', 'latest_version_id', p_row -> 'latest_version_id');
    WHEN 'planned_workouts_links' THEN
      RETURN jsonb_build_object('id', p_row -> 'id', 'is_completed', p_row -> 'is_completed',
        'completed_workout_id', p_row -> 'completed_workout_id',
        'completed_health_activity_id', p_row -> 'completed_health_activity_id',
        'superseded_by_planned_workout_id', p_row -> 'superseded_by_planned_workout_id');
    ELSE
      NULL;
  END CASE;
  RETURN private.account_move_clean(p_section, p_row);
END;
$function$;

-- What there is to move from this account, for the confirmation and the progress bar.
CREATE FUNCTION public.account_move_plan()
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _caller uuid := private.personal_key_owner();
  _section record;
  _rows bigint;
  _sections jsonb := '[]'::jsonb;
BEGIN
  FOR _section IN SELECT * FROM private.account_move_sections() ORDER BY place LOOP
    EXECUTE format('SELECT count(*) FROM public.%I AS t WHERE %s', _section.table_name, _section.mine)
      INTO _rows USING _caller;
    _sections := _sections || jsonb_build_object('section', _section.section, 'rows', _rows);
  END LOOP;
  RETURN jsonb_build_object('version', 1, 'sections', _sections);
END;
$function$;

-- One page of the caller's rows. `next` is the place to continue from, or null at the end.
CREATE FUNCTION public.account_move_export(p_section text, p_after text DEFAULT NULL, p_limit integer DEFAULT 200)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _caller uuid := private.personal_key_owner();
  _limit integer := least(greatest(COALESCE(p_limit, 200), 1), 500);
  _section record;
  _rows jsonb;
  _read integer;
  _last text;
BEGIN
  SELECT * INTO _section FROM private.account_move_sections() AS s WHERE s.section = p_section;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown section' USING ERRCODE = '22023';
  END IF;
  EXECUTE format(
    'WITH page AS (
       SELECT t.%1$I AS key, to_jsonb(t) AS data FROM public.%2$I AS t
        WHERE (%3$s) AND ($2 IS NULL OR t.%1$I > $2::%4$s)
        ORDER BY t.%1$I LIMIT $3),
     clean AS (SELECT key, private.account_move_outgoing($4, data) AS data FROM page)
     SELECT COALESCE(jsonb_agg(data ORDER BY key) FILTER (WHERE data IS NOT NULL), ''[]''::jsonb),
            count(*)::integer, (SELECT page.key::text FROM page ORDER BY page.key DESC LIMIT 1)
       FROM clean',
    _section.key_column, _section.table_name, _section.mine, _section.key_type)
    INTO _rows, _read, _last USING _caller, p_after, _limit, p_section;
  RETURN jsonb_build_object('rows', _rows, 'left_out', _read - jsonb_array_length(_rows),
                            'next', CASE WHEN _read = _limit THEN _last END);
END;
$function$;

-- The caller's pictures that the moving rows show.
CREATE FUNCTION public.account_move_files()
RETURNS TABLE (bucket text, name text, bytes bigint, content_type text)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _caller uuid := private.personal_key_owner();
BEGIN
  RETURN QUERY
  WITH shown AS (
    SELECT p.avatar_url AS words FROM public.user_profiles AS p WHERE p.id = _caller
    UNION ALL
    SELECT concat_ws(' ', p.image_url, p.image_urls::text, p.media_storage_paths::text, p.passport_payload::text)
      FROM public.user_posts AS p
     WHERE p.user_id = _caller AND NOT COALESCE(p.deleted, false)
       AND private.account_move_outgoing('user_posts', to_jsonb(p)) IS NOT NULL
    UNION ALL
    SELECT concat_ws(' ', e.passport_image_storage_path, e.metadata_payload::text)
      FROM public.user_event_participations AS e WHERE e.user_id = _caller AND e.deleted_at IS NULL
    UNION ALL
    SELECT g.storage_path FROM public.progress_photos AS g WHERE g.user_id = _caller
  ),
  names AS (
    SELECT DISTINCT m.hit[1] AS path
      FROM shown, regexp_matches(shown.words, _caller::text || '/[A-Za-z0-9._/-]+', 'g') AS m(hit)
  )
  SELECT o.bucket_id, o.name, COALESCE((o.metadata ->> 'size')::bigint, 0), o.metadata ->> 'mimetype'
    FROM names JOIN storage.objects AS o ON o.name = names.path
   WHERE o.bucket_id IN ('post-images', 'private-post-passport-media', 'private-progress-photos')
   ORDER BY o.bucket_id, o.name;
END;
$function$;

-- Starts a move into the caller's account, or finds the one that was started before.
CREATE FUNCTION public.account_move_begin(p_source text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _caller uuid := private.personal_key_owner();
  _hash text := encode(sha256(convert_to(COALESCE(p_source, ''), 'UTF8')), 'hex');
  _id bigint;
BEGIN
  IF char_length(COALESCE(p_source, '')) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'The old account is not named' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('account_move:' || _caller::text, 0));
  SELECT m.id INTO _id FROM private.account_moves AS m WHERE m.user_id = _caller AND m.source_hash = _hash;
  IF NOT FOUND THEN
    IF (SELECT count(*) FROM private.account_moves AS m WHERE m.user_id = _caller) >= 10 THEN
      RAISE EXCEPTION 'This account already took in 10 other accounts' USING ERRCODE = '54000';
    END IF;
    INSERT INTO private.account_moves (user_id, source_hash) VALUES (_caller, _hash)
    RETURNING account_moves.id INTO _id;
  END IF;
  RETURN jsonb_build_object('version', 1, 'move', _id,
    'sections', (SELECT jsonb_agg(s.section ORDER BY s.place) FROM private.account_move_sections() AS s));
END;
$function$;

-- The id a reference has here: a row this move brought, or one of the server's own shared rows.
CREATE FUNCTION private.account_move_resolve(p_move bigint, p_target text, p_old text)
RETURNS text
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _new text;
BEGIN
  IF p_old IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT i.new_id INTO _new FROM private.account_move_ids AS i
   WHERE i.move_id = p_move AND i.section = p_target AND i.old_id = p_old;
  IF FOUND THEN
    RETURN _new;
  END IF;
  CASE p_target
    WHEN 'exercises' THEN
      SELECT e.id::text INTO _new FROM public.exercises AS e WHERE e.id = p_old::uuid;
    WHEN 'equipment_models' THEN
      SELECT e.id::text INTO _new FROM public.equipment_models AS e WHERE e.id = p_old::uuid;
    WHEN 'equipment_brands' THEN
      SELECT e.id::text INTO _new FROM public.equipment_brands AS e WHERE e.id = p_old::smallint AND e.is_system;
    WHEN 'templates' THEN
      SELECT e.id::text INTO _new FROM public.templates AS e WHERE e.id = p_old::uuid AND e.origin = 'system';
    WHEN 'template_versions' THEN
      SELECT e.id::text INTO _new FROM public.template_versions AS e JOIN public.templates AS o ON o.id = e.template_id
       WHERE e.id = p_old::uuid AND o.origin = 'system';
    ELSE
      _new := NULL;
  END CASE;
  RETURN _new;
END;
$function$;

-- A row that is already in the caller's account under its own name: the phone may have synced
-- the same activity, or the same food was made by hand. Null when there is none.
CREATE FUNCTION private.account_move_existing(p_user uuid, p_section text, p_row jsonb)
RETURNS text
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _id text;
BEGIN
  CASE p_section
    WHEN 'user_exercises' THEN
      SELECT t.id::text INTO _id FROM public.user_exercises AS t WHERE t.user_id = p_user AND t.slug = p_row ->> 'slug';
    WHEN 'equipment_brands' THEN
      SELECT t.id::text INTO _id FROM public.equipment_brands AS t
       WHERE t.name = p_row ->> 'name' AND (t.is_system OR t.user_id = p_user) ORDER BY t.is_system DESC LIMIT 1;
    WHEN 'custom_foods' THEN
      SELECT t.id::text INTO _id FROM public.custom_foods AS t WHERE t.user_id = p_user AND t.barcode = p_row ->> 'barcode';
    WHEN 'health_activities' THEN
      SELECT t.id::text INTO _id FROM public.health_activities AS t
       WHERE t.user_id = p_user AND (t.external_id = p_row ->> 'external_id' OR t.fit_file_hash = p_row ->> 'fit_file_hash') LIMIT 1;
    WHEN 'workouts' THEN
      SELECT t.id::text INTO _id FROM public.workouts AS t
       WHERE t.user_id = p_user AND t.external_source = p_row ->> 'external_source'
         AND (t.external_id = p_row ->> 'external_id'
              OR (t.external_id IS NULL AND p_row ->> 'external_id' IS NULL AND t.external_fingerprint = p_row ->> 'external_fingerprint'))
       LIMIT 1;
    WHEN 'event_instances' THEN
      -- The same official race, or the same race the person added themselves.
      SELECT t.id::text INTO _id FROM public.event_instances AS t
       WHERE (t.id = (p_row ->> 'id')::uuid OR (t.created_by_user_id = p_user AND t.official_event_id IS NULL))
         AND t.name = btrim(p_row ->> 'name') AND t.date = (p_row ->> 'date')::date AND t.sport_key = p_row ->> 'sport_key'
         AND public._can_use_event_instance(p_user, t.id)
       ORDER BY (t.id = (p_row ->> 'id')::uuid) DESC LIMIT 1;
    ELSE
      NULL;
  END CASE;
  RETURN _id;
END;
$function$;

-- Settings that every account has exactly once: the old account's choices replace the new ones.
-- The username and an already given date of birth stay as they are here.
CREATE FUNCTION private.account_move_settings(p_user uuid, p_section text, p_row jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _key text := CASE p_section WHEN 'user_profiles' THEN 'id' ELSE 'user_id' END;
  _columns text[];
BEGIN
  SELECT array_agg(a.attname::text ORDER BY a.attnum) INTO _columns
    FROM pg_attribute AS a
   WHERE a.attrelid = format('public.%I', p_section)::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND a.attgenerated = '' AND p_row ->> a.attname::text IS NOT NULL
     AND CASE WHEN p_section = 'user_profiles'
         THEN a.attname::text = ANY (ARRAY['display_name', 'sex', 'timezone', 'location', 'language', 'unit_system',
           'avatar_url', 'bio', 'is_public', 'privacy_settings', 'training_window_start', 'training_window_end',
           'show_hardware', 'height_cm', 'baseline_activity_tier', 'onboarding_completed_at', 'max_heart_rate_bpm',
           'arena_visual_loadout', 'arena_rider_settings', 'manual_goals', 'manual_injuries_limitations',
           'manual_training_schedule_constraints', 'manual_equipment_constraints', 'manual_coach_notes',
           'manual_experience_level'])
         ELSE a.attname::text <> ALL (ARRAY['id', 'user_id', 'sync_id', 'created_at', 'updated_at']) END;
  IF p_section <> 'user_profiles' THEN
    EXECUTE format('INSERT INTO public.%I (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', p_section) USING p_user;
  END IF;
  IF _columns IS NOT NULL THEN
    EXECUTE format('UPDATE public.%1$I AS t SET %2$s FROM jsonb_populate_record(NULL::public.%1$I, $2) AS n WHERE t.%3$I = $1',
      p_section, (SELECT string_agg(format('%1$I = n.%1$I', c), ', ') FROM unnest(_columns) AS c), _key)
      USING p_user, p_row;
  END IF;
  IF p_section = 'user_profiles' THEN
    UPDATE public.user_profiles AS t SET date_of_birth = (p_row ->> 'date_of_birth')::date
     WHERE t.id = p_user AND t.date_of_birth IS NULL AND p_row ->> 'date_of_birth' IS NOT NULL;
  END IF;
END;
$function$;

-- One row into the caller's account. Answers added, existing or skipped.
CREATE FUNCTION private.account_move_row(p_user uuid, p_move bigint, p_section text, p_table text, p_key text, p_input jsonb)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _row jsonb := private.account_move_clean(p_section, p_input);
  _old text := p_input ->> p_key;
  _ref record;
  _changed record;
  _new text;
  _parent_created boolean;
  _columns text;
  _text text;
  _claims text;
BEGIN
  IF _row IS NULL OR _old IS NULL THEN
    RETURN 'skipped';
  END IF;

  IF p_section = 'templates_links' THEN
    UPDATE public.templates AS t
       SET latest_version_id = private.account_move_resolve(p_move, 'template_versions', _row ->> 'latest_version_id')::uuid
     WHERE t.owner_user_id = p_user AND t.latest_version_id IS NULL
       AND t.id = private.account_move_resolve(p_move, 'templates', _old)::uuid;
    RETURN 'linked';
  END IF;
  IF p_section = 'planned_workouts_links' THEN
    _new := (SELECT i.new_id FROM private.account_move_ids AS i
              WHERE i.move_id = p_move AND i.section = 'planned_workouts' AND i.old_id = _old AND i.created);
    IF _new IS NULL THEN
      RETURN 'linked';
    END IF;
    _row := _row || jsonb_build_object(
      'completed_workout_id', private.account_move_resolve(p_move, 'workouts', _row ->> 'completed_workout_id'),
      'completed_health_activity_id', private.account_move_resolve(p_move, 'health_activities', _row ->> 'completed_health_activity_id'),
      'superseded_by_planned_workout_id', private.account_move_resolve(p_move, 'planned_workouts', _row ->> 'superseded_by_planned_workout_id'));
    -- Arriving activities tick off planned workouts by themselves; the old account knows better.
    UPDATE public.planned_workouts AS t
       SET completed_workout_id = NULL, completed_health_activity_id = NULL
     WHERE t.user_id = p_user AND t.id <> _new::bigint
       AND (t.completed_workout_id = (_row ->> 'completed_workout_id')::bigint
            OR t.completed_health_activity_id = (_row ->> 'completed_health_activity_id')::bigint);
    UPDATE public.planned_workouts AS t
       SET is_completed = COALESCE((_row ->> 'is_completed')::boolean, false),
           completed_workout_id = (_row ->> 'completed_workout_id')::bigint,
           completed_health_activity_id = (_row ->> 'completed_health_activity_id')::bigint,
           superseded_by_planned_workout_id = (_row ->> 'superseded_by_planned_workout_id')::bigint
     WHERE t.id = _new::bigint AND t.user_id = p_user
       AND (t.is_completed, t.completed_workout_id, t.completed_health_activity_id, t.superseded_by_planned_workout_id)
           IS DISTINCT FROM (COALESCE((_row ->> 'is_completed')::boolean, false), (_row ->> 'completed_workout_id')::bigint,
             (_row ->> 'completed_health_activity_id')::bigint, (_row ->> 'superseded_by_planned_workout_id')::bigint);
    RETURN 'linked';
  END IF;

  IF EXISTS (SELECT 1 FROM private.account_move_ids AS i
              WHERE i.move_id = p_move AND i.section = p_section AND i.old_id = _old) THEN
    RETURN 'existing';
  END IF;

  IF p_section IN ('user_profiles', 'user_settings', 'user_privacy_settings', 'nutrition_goal_preferences') THEN
    PERFORM private.account_move_settings(p_user, p_section, _row);
    INSERT INTO private.account_move_ids VALUES (p_move, p_section, _old, p_user::text, true);
    RETURN 'added';
  END IF;

  _new := private.account_move_existing(p_user, p_section, _row);
  IF _new IS NOT NULL THEN
    INSERT INTO private.account_move_ids VALUES (p_move, p_section, _old, _new, false);
    RETURN 'existing';
  END IF;

  FOR _ref IN SELECT r.* FROM private.account_move_references() AS r WHERE r.section = p_section LOOP
    CONTINUE WHEN _row ->> _ref.column_name IS NULL AND _ref.kind = 'optional';
    IF _ref.kind = 'parent' THEN
      SELECT i.created INTO _parent_created FROM private.account_move_ids AS i
       WHERE i.move_id = p_move AND i.section = _ref.target AND i.old_id = _row ->> _ref.column_name;
      IF NOT _parent_created THEN
        RETURN 'existing';
      END IF;
    END IF;
    _new := private.account_move_resolve(p_move, _ref.target, _row ->> _ref.column_name);
    IF _new IS NULL AND _ref.kind <> 'optional' THEN
      RETURN 'skipped';
    END IF;
    _row := _row || jsonb_build_object(_ref.column_name, _new);
  END LOOP;

  -- Ids that had to change here, where a saved plan or post also writes them down.
  IF p_section IN ('template_versions', 'plan_sessions', 'planned_workouts', 'workout_sessions', 'exercise_sets',
                   'user_event_participations', 'user_posts') THEN
    _text := _row::text;
    FOR _changed IN SELECT i.old_id, i.new_id FROM private.account_move_ids AS i
       WHERE i.move_id = p_move AND i.new_id <> i.old_id AND position(i.old_id IN _text) > 0
         AND i.section IN ('user_exercises', 'equipment_instances', 'templates', 'template_versions',
                           'event_instances', 'user_event_participations') LOOP
      _text := replace(_text, _changed.old_id, _changed.new_id);
    END LOOP;
    _row := _text::jsonb;
  END IF;

  -- Never taken from the page: who owns it, how it syncs, what a moderator or Saker decided.
  _row := _row - ARRAY['sync_id', 'server_version', 'sync_updated_at', 'sync_uuid_identity', 'metric_sources',
    'moderation_hidden', 'moderation_hidden_reason', 'moderation_hidden_source', 'moderation_hidden_at',
    'moderation_hidden_by_user_id', 'moderation_restored_at', 'moderation_restored_by_user_id',
    'verification_status', 'verified_at', 'verification_score', 'verification_notes', 'proof_source', 'proof_ref',
    'gym_id', 'location_id'];
  _row := _row || jsonb_build_object('user_id', p_user);

  CASE p_section
    WHEN 'equipment_brands' THEN
      _row := _row || '{"is_system":false}';
    WHEN 'equipment_instances' THEN
      _row := _row || jsonb_build_object('scope', 'user', 'owner_user_id', p_user, 'created_by_user_id', p_user);
    WHEN 'templates' THEN
      _row := (_row - 'latest_version_id') || jsonb_build_object('origin', 'user', 'owner_user_id', p_user);
    WHEN 'template_versions' THEN
      _row := _row || jsonb_build_object('created_by_user_id', p_user);
      IF _row ->> 'duplicated_from_template_id' IS NULL OR _row ->> 'duplicated_from_version_id' IS NULL THEN
        _row := _row - ARRAY['duplicated_from_template_id', 'duplicated_from_version_id'];
      END IF;
    WHEN 'plan_sessions', 'planned_workouts', 'workout_sessions' THEN
      IF _row ->> 'source_template_id' IS NULL OR _row ->> 'source_template_version_id' IS NULL THEN
        _row := _row || '{"source_template_id":null,"source_template_version_id":null}';
        -- The saved session names its template too, and the two must agree.
        _text := CASE p_section WHEN 'workout_sessions' THEN 'start_snapshot' ELSE 'session_snapshot' END;
        IF jsonb_typeof(_row -> _text -> 'provenance') = 'object' THEN
          _row := jsonb_set(_row, ARRAY[_text, 'provenance'],
            (_row -> _text -> 'provenance') || '{"sourceTemplateId":null,"sourceTemplateVersionId":null}');
        END IF;
      END IF;
      IF p_section = 'planned_workouts' THEN
        _row := _row - ARRAY['completed_workout_id', 'completed_health_activity_id', 'superseded_by_planned_workout_id'];
      END IF;
      IF p_section = 'plan_sessions' AND _row ->> 'detached_from_template_version_id' IS NULL THEN
        _row := jsonb_set(_row, '{session_snapshot,provenance,detachedFromTemplateVersionId}', 'null', false);
      END IF;
    WHEN 'activity_performance_exclusions' THEN
      _new := private.account_move_resolve(p_move,
        CASE _row ->> 'source_type' WHEN 'health_activity' THEN 'health_activities'
          WHEN 'logged_workout' THEN 'workouts' WHEN 'saker_workout' THEN 'workouts' ELSE '' END, _row ->> 'source_id');
      IF _new IS NULL THEN
        RETURN 'skipped';
      END IF;
      _row := _row || jsonb_build_object('source_id', _new);
    WHEN 'event_instances' THEN
      -- A race that is not on this server becomes the person's own, seen only by them.
      _row := (_row - ARRAY['official_event_id', 'place_id', 'duplicate_of_event_instance_id', 'approval_status', 'approved_at'])
        || jsonb_build_object('created_by_user_id', p_user, 'is_unlisted', true, 'visibility', 'unlisted', 'status', 'published',
             -- The hourly limit is for adding races by hand.
             'created_at', least(COALESCE((_row ->> 'created_at')::timestamptz, now()), now() - interval '2 days'));
    WHEN 'user_event_participations' THEN
      IF (SELECT count(*) FROM public.user_event_participations AS t
           WHERE t.user_id = p_user AND t.is_pinned_highlight AND t.deleted_at IS NULL) >= 3 THEN
        _row := _row || '{"is_pinned_highlight":false,"pin_order":null}';
      END IF;
      _row := _row || jsonb_build_object(
        'tagged_workout_ids', (SELECT COALESCE(jsonb_agg(n.id::integer), '[]') FROM (
           SELECT private.account_move_resolve(p_move, 'workouts', w.old) AS id
             FROM jsonb_array_elements_text(COALESCE(NULLIF(_row -> 'tagged_workout_ids', 'null'), '[]')) AS w(old)) AS n WHERE n.id IS NOT NULL),
        'tagged_activity_ids', (SELECT COALESCE(jsonb_agg(n.id::bigint), '[]') FROM (
           SELECT private.account_move_resolve(p_move, 'health_activities', a.old) AS id
             FROM jsonb_array_elements_text(COALESCE(NULLIF(_row -> 'tagged_activity_ids', 'null'), '[]')) AS a(old)) AS n WHERE n.id IS NOT NULL));
    WHEN 'user_posts' THEN
      -- The date a post must carry follows from what it shows, by the person's own day
      -- (user_posts_integrity_guard as of 20261223130000).
      _row := _row || jsonb_build_object('deleted', false, 'post_date', COALESCE(
        CASE _row ->> 'post_type'
          WHEN 'workout' THEN (SELECT public.health_activity_local_date(w.user_id, w.logged_at) FROM public.workouts AS w WHERE w.id = (_row ->> 'workout_id')::bigint)
          WHEN 'activity' THEN (SELECT public.health_activity_local_date(a.user_id, a.start_time) FROM public.health_activities AS a WHERE a.id = (_row ->> 'activity_id')::bigint)
          WHEN 'passport' THEN (SELECT e.date FROM public.user_event_participations AS u JOIN public.event_instances AS e ON e.id = u.event_instance_id
                                 WHERE u.id = (_row ->> 'passport_entry_id')::uuid)
        END, (_row ->> 'post_date')::date));
    WHEN 'nutrition_goal_plans' THEN
      -- The old account's running plan takes over from one made at sign-up.
      IF (_row ->> 'is_active')::boolean THEN
        UPDATE public.nutrition_goal_plans AS t SET is_active = false
         WHERE t.user_id = p_user AND t.is_active
           AND (t.mode IN ('builder_static', 'builder_dynamic')) = (_row ->> 'mode' IN ('builder_static', 'builder_dynamic'));
      END IF;
    WHEN 'weight_goals' THEN
      IF (_row ->> 'is_active')::boolean THEN
        UPDATE public.weight_goals AS t SET is_active = false WHERE t.user_id = p_user AND t.is_active;
      END IF;
    WHEN 'training_programs' THEN
      IF (_row ->> 'is_active')::boolean THEN
        UPDATE public.training_programs AS t SET is_active = false WHERE t.user_id = p_user AND t.is_active;
      END IF;
    ELSE
      NULL;
  END CASE;

  -- A uuid stays the same when it is free, so ids written elsewhere keep working. Numbers are
  -- always given out by this server.
  IF p_key = 'id' THEN
    IF _old ~ '^[0-9a-f]{8}-' THEN
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I AS t WHERE t.id = $1::uuid)', p_table) INTO _parent_created USING _old;
      IF _parent_created THEN
        _row := _row || jsonb_build_object('id', gen_random_uuid());
      END IF;
    ELSE
      _row := _row - 'id';
    END IF;
  END IF;

  SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) INTO _columns
    FROM pg_attribute AS a
   WHERE a.attrelid = format('public.%I', p_table)::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND a.attgenerated = '' AND _row ? a.attname::text;
  -- The daily food limit is for logging by hand, not for bringing years of it at once.
  _claims := current_setting('request.jwt.claims', true);
  IF p_section = 'food_logs' THEN
    PERFORM set_config('request.jwt.claims', (_claims::jsonb || '{"role":"account_move"}')::text, true);
  END IF;
  _new := NULL;
  EXECUTE format('INSERT INTO public.%1$I (%2$s) SELECT %2$s FROM jsonb_populate_record(NULL::public.%1$I, $1) RETURNING %3$I::text',
    p_table, _columns, p_key) INTO _new USING _row;
  IF p_section = 'food_logs' THEN
    PERFORM set_config('request.jwt.claims', _claims, true);
  END IF;
  IF _new IS NULL THEN
    RETURN 'existing';
  END IF;
  INSERT INTO private.account_move_ids VALUES (p_move, p_section, _old, _new, true);
  RETURN 'added';
END;
$function$;

-- One page into the caller's account. A row the server refuses is counted and passed over, so
-- one odd row from years ago cannot stop a move.
CREATE FUNCTION public.account_move_import(p_move bigint, p_section text, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _caller uuid := private.personal_key_owner();
  _claims text := current_setting('request.jwt.claims', true);
  _section record;
  _row jsonb;
  _result text;
  _added integer := 0;
  _existing integer := 0;
  _skipped integer := 0;
  _reasons jsonb := '{}'::jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM private.account_moves AS m WHERE m.id = p_move AND m.user_id = _caller) THEN
    RAISE EXCEPTION 'Unknown move' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO _section FROM private.account_move_sections() AS s WHERE s.section = p_section;
  IF NOT FOUND OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) > 500 THEN
    RAISE EXCEPTION 'Unknown section or page' USING ERRCODE = '22023';
  END IF;
  -- One page at a time per person.
  PERFORM pg_advisory_xact_lock(hashtextextended('account_move:' || _caller::text, 0));
  FOR _row IN SELECT r.value FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS r(value, place) ORDER BY r.place LOOP
    BEGIN
      _result := private.account_move_row(_caller, p_move, p_section, _section.table_name, _section.key_column, _row);
    EXCEPTION WHEN unique_violation THEN
      _result := 'existing';
    WHEN OTHERS THEN
      -- Trouble with the server itself is for the phone to try again, not a row to drop.
      IF left(SQLSTATE, 2) IN ('40', '53', '55', '57', '58', 'XX') THEN
        RAISE;
      END IF;
      _result := 'skipped';
      _reasons := _reasons || jsonb_build_object(SQLSTATE, COALESCE((_reasons ->> SQLSTATE)::integer, 0) + 1);
    END;
    PERFORM set_config('request.jwt.claims', _claims, true);
    CASE _result
      WHEN 'added' THEN _added := _added + 1;
      WHEN 'existing' THEN _existing := _existing + 1;
      WHEN 'skipped' THEN _skipped := _skipped + 1;
      ELSE NULL;
    END CASE;
  END LOOP;
  RETURN jsonb_build_object('added', _added, 'existing', _existing, 'skipped', _skipped, 'reasons', _reasons);
END;
$function$;

REVOKE ALL ON FUNCTION
  private.account_move_sections(), private.account_move_references(), private.account_move_clean(text, jsonb),
  private.account_move_outgoing(text, jsonb), private.account_move_resolve(bigint, text, text),
  private.account_move_existing(uuid, text, jsonb), private.account_move_settings(uuid, text, jsonb),
  private.account_move_row(uuid, bigint, text, text, text, jsonb),
  public.account_move_plan(), public.account_move_export(text, text, integer), public.account_move_files(),
  public.account_move_begin(text), public.account_move_import(bigint, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.account_move_plan(), public.account_move_export(text, text, integer), public.account_move_files(),
  public.account_move_begin(text), public.account_move_import(bigint, text, jsonb)
  TO authenticated;

COMMIT;
