-- Forward only: five small fixes from the review of build 142.
--
-- 1. get_exercise_history_for_session: skipping an exercise once (saved without a finished set) made
--    "Previous" and the next target empty. It now looks at the last workout where it was done.
-- 2. event_instance_rate_limit: adding past races stopped after 3 an hour with a general error. Now 30
--    an hour and 100 a day (create_user_race asks the same question), with the code (PT429) the app words as "You're doing that too often".
-- 3. saker_change_check_safe_limits: an assistant could propose a weight-loss goal for someone under
--    18, which the app's own screen refuses. The weight changes now ask the same check.
-- 4. sync_passport_claim_post: editing a race brought back a post the person had deleted.
-- 5. saker_activity_is_plausible: walks and hikes faster than 20 km/h no longer count for challenges,
--    clubs and device XP, as runs, rides and swims have their limits.
-- Running this file again changes nothing.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.get_exercise_history_for_session(p_exercise_ids uuid[] DEFAULT '{}'::uuid[], p_user_exercise_ids uuid[] DEFAULT '{}'::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_result jsonb := '{}'::jsonb;
  v_sets jsonb;
  v_row record;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  FOR v_row IN
    SELECT DISTINCT ON (we.exercise_id)
      we.exercise_id::text AS ex_key,
      we.id AS we_id,
      w.logged_at
    FROM public.workout_exercises we
    JOIN public.workouts w ON w.id = we.workout_id
    WHERE w.user_id = v_caller
      AND we.exercise_id = ANY(p_exercise_ids)
      -- A workout where it was skipped says nothing about last time.
      AND EXISTS (SELECT 1 FROM public.exercise_sets es2 WHERE es2.workout_exercise_id = we.id AND es2.is_completed)
    ORDER BY we.exercise_id, w.logged_at DESC
  LOOP
    v_sets := (
      SELECT jsonb_agg(
        jsonb_build_object(
          'set_number',                    es.set_number,
          'set_type',                      es.set_type,
          'weight_kg',                     es.weight_kg,
          'entered_weight',                es.entered_weight,
          'entered_unit',                  es.entered_unit,
          'reps',                          es.reps,
          'rpe',                           es.rpe,
          'time_seconds',                  es.time_seconds,
          'distance_meters',               es.distance_meters,
          'calories',                      es.calories,
          'equipment_instance_id',         es.equipment_instance_id,
          'equipment_model_id',            es.equipment_model_id,
          'entry_mode',                    es.entry_mode,
          'entered_value_kg',              es.entered_value_kg,
          'added_total_resistance_kg',     es.added_total_resistance_kg,
          'effective_total_resistance_kg', es.effective_total_resistance_kg,
          'base_resistance_snapshot_kg',   es.base_resistance_snapshot_kg,
          'equipment_snapshot',            es.equipment_snapshot,
          'calculation_snapshot',          es.calculation_snapshot
        ) ORDER BY es.set_number
      )
      FROM public.exercise_sets es
      WHERE es.workout_exercise_id = v_row.we_id
        AND es.is_completed = true
    );

    IF v_sets IS NOT NULL THEN
      v_result := v_result || jsonb_build_object(v_row.ex_key, v_sets);
    END IF;
  END LOOP;

  FOR v_row IN
    SELECT DISTINCT ON (we.user_exercise_id)
      'u_' || we.user_exercise_id::text AS ex_key,
      we.id AS we_id,
      w.logged_at
    FROM public.workout_exercises we
    JOIN public.workouts w ON w.id = we.workout_id
    WHERE w.user_id = v_caller
      AND we.user_exercise_id = ANY(p_user_exercise_ids)
      -- A workout where it was skipped says nothing about last time.
      AND EXISTS (SELECT 1 FROM public.exercise_sets es2 WHERE es2.workout_exercise_id = we.id AND es2.is_completed)
    ORDER BY we.user_exercise_id, w.logged_at DESC
  LOOP
    v_sets := (
      SELECT jsonb_agg(
        jsonb_build_object(
          'set_number',                    es.set_number,
          'set_type',                      es.set_type,
          'weight_kg',                     es.weight_kg,
          'entered_weight',                es.entered_weight,
          'entered_unit',                  es.entered_unit,
          'reps',                          es.reps,
          'rpe',                           es.rpe,
          'time_seconds',                  es.time_seconds,
          'distance_meters',               es.distance_meters,
          'calories',                      es.calories,
          'equipment_instance_id',         es.equipment_instance_id,
          'equipment_model_id',            es.equipment_model_id,
          'entry_mode',                    es.entry_mode,
          'entered_value_kg',              es.entered_value_kg,
          'added_total_resistance_kg',     es.added_total_resistance_kg,
          'effective_total_resistance_kg', es.effective_total_resistance_kg,
          'base_resistance_snapshot_kg',   es.base_resistance_snapshot_kg,
          'equipment_snapshot',            es.equipment_snapshot,
          'calculation_snapshot',          es.calculation_snapshot
        ) ORDER BY es.set_number
      )
      FROM public.exercise_sets es
      WHERE es.workout_exercise_id = v_row.we_id
        AND es.is_completed = true
    );

    IF v_sets IS NOT NULL THEN
      v_result := v_result || jsonb_build_object(v_row.ex_key, v_sets);
    END IF;
  END LOOP;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.event_instance_rate_limit()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  _hour_count  INT;
  _day_count   INT;
BEGIN
  NEW.name := btrim(NEW.name);
  NEW.location_string := NULLIF(btrim(NEW.location_string), '');

  IF (auth.jwt() ->> 'role') = 'authenticated' THEN
    NEW.created_by_user_id := auth.uid();
  END IF;

  IF NEW.created_by_user_id IS NULL THEN
    RAISE EXCEPTION 'created_by_user_id is required';
  END IF;

  IF NEW.official_event_id IS NOT NULL THEN
    SELECT COALESCE(NEW.canonical_distance_meters, oe.canonical_distance_meters)
      INTO NEW.canonical_distance_meters
      FROM public.official_events oe
     WHERE oe.id = NEW.official_event_id;
  END IF;

  SELECT count(*)
    INTO _hour_count
    FROM public.event_instances
   WHERE created_by_user_id = NEW.created_by_user_id
     AND created_at > now() - interval '1 hour';

  IF _hour_count >= 30 THEN
    RAISE EXCEPTION 'Rate limit exceeded: max 30 event instances per hour' USING ERRCODE = 'PT429';
  END IF;

  SELECT count(*)
    INTO _day_count
    FROM public.event_instances
   WHERE created_by_user_id = NEW.created_by_user_id
     AND created_at > now() - interval '1 day';

  IF _day_count >= 100 THEN
    RAISE EXCEPTION 'Rate limit exceeded: max 100 event instances per day' USING ERRCODE = 'PT429';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_user_race(p_name text, p_date date, p_place_id text, p_distance_m numeric, p_sport_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_name text;
  v_norm text;
  v_place public.race_places%ROWTYPE;
  v_distance integer;
  v_match public.event_instances%ROWTYPE;
  v_race_id text;
  v_other uuid;
  v_id uuid;
BEGIN
  IF v_uid IS NULL OR COALESCE(current_setting('role', true), '') <> 'authenticated' THEN
    RAISE EXCEPTION 'Sign in to add a race.' USING ERRCODE = '42501';
  END IF;

  v_name := regexp_replace(btrim(COALESCE(p_name, '')), '\s+', ' ', 'g');
  IF char_length(v_name) NOT BETWEEN 3 AND 120 THEN
    RAISE EXCEPTION 'Race name must be 3 to 120 characters.' USING ERRCODE = '22023';
  END IF;
  v_norm := private.saker_race_name_normalize(v_name);
  IF char_length(v_norm) < 3 THEN
    RAISE EXCEPTION 'Race name must contain letters or numbers.' USING ERRCODE = '22023';
  END IF;
  IF p_date IS NULL OR p_date < DATE '2000-01-01' OR p_date > CURRENT_DATE + 730 THEN
    RAISE EXCEPTION 'Race date must be between 2000 and two years from today.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_place FROM public.race_places pl WHERE pl.id = p_place_id AND pl.is_active;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pick the town from the list.' USING ERRCODE = '22023';
  END IF;
  IF p_distance_m IS NULL OR p_distance_m < 100 OR p_distance_m > 999999 THEN
    RAISE EXCEPTION 'Distance must be 100 m to 999 km.' USING ERRCODE = '22023';
  END IF;
  v_distance := round(p_distance_m)::integer;
  IF p_sport_key IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.sport_types st WHERE st.key = p_sport_key AND st.is_active) THEN
    RAISE EXCEPTION 'Unknown sport.' USING ERRCODE = '22023';
  END IF;

  -- 10 per day, duplicate probes included (PT429, rolls back with the call).
  PERFORM private.saker_take_social_rate_token(v_uid, 'race_add');

  -- An approved user race, or the caller's own pending one, at this place and date.
  SELECT ei.* INTO v_match
    FROM public.event_instances ei
   WHERE ei.place_id = v_place.id
     AND ei.date = p_date
     AND ei.duplicate_of_event_instance_id IS NULL
     AND (ei.approval_status = 'approved'
          OR (ei.approval_status = 'pending' AND ei.created_by_user_id = v_uid))
     AND public.similarity(private.saker_race_name_normalize(ei.name), v_norm) > 0.5
   ORDER BY public.similarity(private.saker_race_name_normalize(ei.name), v_norm) DESC,
            (ei.approval_status = 'approved') DESC, ei.created_at, ei.id
   LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'result', 'duplicate',
      'match', 'event_instance',
      'event_instance_id', v_match.id,
      'approval_status', v_match.approval_status,
      'name', v_match.name,
      'date', to_char(v_match.date, 'YYYY-MM-DD'),
      -- The matched race's own distance and sport: its medal key is uei-<id>-<its metres>,
      -- whatever distance the caller typed (saker_medal_source checks the metres).
      'sport_key', v_match.sport_key,
      'distance_m', round(v_match.canonical_distance_meters)::integer,
      'medal_key', CASE WHEN v_match.canonical_distance_meters IS NOT NULL
                        THEN 'uei-' || v_match.id::text || '-'
                             || round(v_match.canonical_distance_meters)::integer::text END);
  END IF;

  -- A published catalog race in the same town on that day.
  SELECT r.id INTO v_race_id
    FROM public.race_catalog r
   WHERE r.is_published
     AND r.state = v_place.state
     AND lower(r.city) = lower(v_place.city)
     AND (r.date = p_date OR EXISTS (
           SELECT 1 FROM public.race_catalog_distances d WHERE d.race_id = r.id AND d.date = p_date))
     AND public.similarity(r.name_search, v_norm) > 0.5
   ORDER BY public.similarity(r.name_search, v_norm) DESC, r.id
   LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'result', 'duplicate',
      'match', 'race_catalog',
      'race_id', v_race_id,
      'race', private.saker_race_catalog_json(v_race_id));
  END IF;

  -- Surface the existing 30-per-hour event_instances limit as PT429 instead of a plain error.
  IF (SELECT count(*) FROM public.event_instances ei
       WHERE ei.created_by_user_id = v_uid AND ei.created_at > now() - interval '1 hour') >= 30 THEN
    RAISE EXCEPTION USING
      ERRCODE = 'PT429',
      MESSAGE = 'Too many requests. Try again shortly.',
      DETAIL = 'saker_social_rate_limit:race_add';
  END IF;

  -- Another user's pending entry for the same race: link it for the owner's review. Nothing
  -- about it is returned.
  SELECT ei.id INTO v_other
    FROM public.event_instances ei
   WHERE ei.place_id = v_place.id
     AND ei.date = p_date
     AND ei.approval_status = 'pending'
     AND ei.duplicate_of_event_instance_id IS NULL
     AND ei.created_by_user_id <> v_uid
     AND public.similarity(private.saker_race_name_normalize(ei.name), v_norm) > 0.5
   ORDER BY ei.created_at, ei.id
   LIMIT 1;

  -- created_by_user_id comes from its auth.uid() default (and event_instance_rate_limit);
  -- approval_status is forced to 'pending' by the guard trigger.
  INSERT INTO public.event_instances (
    name, date, sport_key, location_string, canonical_distance_meters, place_id,
    timezone_name, duplicate_of_event_instance_id)
  VALUES (
    v_name, p_date, p_sport_key, v_place.city || ', ' || v_place.state, v_distance, v_place.id,
    v_place.timezone, v_other)
  RETURNING id INTO v_id;

  RETURN jsonb_build_object(
    'result', 'created',
    'event_instance_id', v_id,
    'approval_status', 'pending',
    'medal_key', 'uei-' || v_id::text || '-' || v_distance::text);
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_change_check_safe_limits(p_user uuid, p_payload jsonb)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE minor boolean; male boolean; lowest integer; longest integer;
BEGIN
  SELECT coalesce(p.date_of_birth>(now()-interval '18 years')::date,false),p.sex IS NOT DISTINCT FROM 'male'
    INTO minor,male FROM public.user_profiles p WHERE p.id=p_user;
  minor:=coalesce(minor,false); male:=coalesce(male,false);
  lowest:=CASE WHEN minor AND male THEN 1800 WHEN minor THEN 1600 WHEN male THEN 1500 ELSE 1200 END;
  longest:=CASE WHEN minor THEN 12 ELSE 72 END;
  IF minor AND p_payload->>'goal_direction'='cut' THEN
    RAISE EXCEPTION 'Saker does not offer this athlete a calorie cut.' USING ERRCODE='22023'; END IF;
  -- A weight goal: losing weight is not offered, whether it says so by its weights or by its rate.
  -- Turning one off is.
  IF minor AND jsonb_typeof(p_payload->'target_weight_kg')='number' AND p_payload->'active' IS DISTINCT FROM 'false'::jsonb AND (
      (p_payload->>'target_weight_kg')::numeric<coalesce((p_payload->>'start_weight_kg')::numeric,
        (SELECT w.weight_kg::numeric FROM public.weight_logs w WHERE w.user_id=p_user ORDER BY w.logged_at DESC LIMIT 1))
      OR (p_payload->>'weekly_rate_kg')::numeric<0) THEN
    RAISE EXCEPTION 'Saker does not offer this athlete a weight-loss goal.' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM unnest(ARRAY['targets','nutrition_targets']) key,
      jsonb_array_elements(CASE WHEN jsonb_typeof(p_payload->key)='array' THEN p_payload->key ELSE '[]' END) target
    WHERE jsonb_typeof(target->'calorie_target')='number' AND (target->>'calorie_target')::numeric<lowest) THEN
    RAISE EXCEPTION 'Saker does not set daily calories under % for this athlete.',lowest USING ERRCODE='22023'; END IF;
  IF jsonb_typeof(p_payload->'goal_hours')='number' AND (p_payload->>'goal_hours')::numeric>longest THEN
    RAISE EXCEPTION 'Saker does not offer this athlete a fast longer than % hours.',longest USING ERRCODE='22023'; END IF;
END; $function$;

CREATE OR REPLACE FUNCTION private.saker_change_weight(p_user uuid, p_change jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
AS $function$
DECLARE command text:=p_change->>'command'; entity uuid:=(p_change->>'entity_id')::uuid;
  base bigint:=(p_change->>'expected_version')::bigint; payload jsonb:=p_change->'payload';
  kind text:=CASE WHEN command IN ('create_weight_entry','update_weight_entry','delete_weight_entry') THEN 'weight_entry'
    WHEN command IN ('upsert_weight_goal','delete_weight_goal') THEN 'weight_goal' END;
  stream text:=CASE kind WHEN 'weight_entry' THEN 'weight' ELSE 'weight_goals' END;
  head private.sync_entities%ROWTYPE; existing jsonb; device jsonb; op jsonb;
BEGIN
  IF kind IS NULL THEN RAISE EXCEPTION 'Unsupported weight change.' USING ERRCODE='22023'; END IF;
  IF NOT private.saker_write_authorized(p_user) THEN RAISE EXCEPTION 'Weight change caller mismatch.' USING ERRCODE='42501'; END IF;
  SELECT * INTO head FROM private.sync_entities WHERE user_id=p_user AND domain=stream AND entity_id=entity;
  IF head.entity_type=kind AND head.change_type='upsert' THEN existing:=head.record; END IF;
  CASE command
  WHEN 'create_weight_entry' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"weight_kg":"number","logged_at":"timestamp"}',ARRAY['weight_kg','logged_at']);
    device:=payload||'{"log_source":"saker_ai"}'::jsonb;
  WHEN 'update_weight_entry' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"weight_kg":"number","logged_at":"timestamp"}','{}');
    IF payload='{}'::jsonb THEN RAISE EXCEPTION 'Nothing to change.' USING ERRCODE='22023'; END IF;
    IF existing IS NULL THEN RETURN '{"status":"conflict","code":"change_conflict"}'::jsonb; END IF;
    device:=jsonb_build_object('weight_kg',existing->'weight_kg','logged_at',existing->'logged_at','log_source',existing->'log_source')||payload;
  WHEN 'upsert_weight_goal' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"target_weight_kg":"number","start_weight_kg":"number?","start_date":"date","target_date":"date?",
      "weekly_rate_kg":"number?","active":"boolean","weigh_in_weekday":"integer?","mode":"string"}','{}');
    IF payload='{}'::jsonb THEN RAISE EXCEPTION 'Nothing to change.' USING ERRCODE='22023'; END IF;
    IF base=0 THEN
      IF NOT payload ?& ARRAY['target_weight_kg','start_date'] THEN RAISE EXCEPTION 'A new goal needs a target and start date.' USING ERRCODE='22023'; END IF;
      device:='{"start_weight_kg":null,"target_date":null,"weekly_rate_kg":null,"active":true,"weigh_in_weekday":null,"mode":"static"}'::jsonb||payload;
    ELSIF existing IS NULL THEN RETURN '{"status":"conflict","code":"change_conflict"}'::jsonb;
    ELSE
      SELECT jsonb_object_agg(key,value) INTO device FROM jsonb_each(existing)
        WHERE key IN ('target_weight_kg','start_weight_kg','start_date','target_date','weekly_rate_kg','active','weigh_in_weekday','mode');
      device:=device||payload;
    END IF;
    PERFORM private.saker_change_check_safe_limits(p_user,device);
  WHEN 'delete_weight_entry','delete_weight_goal' THEN
    IF payload<>'{}'::jsonb THEN RAISE EXCEPTION 'A delete takes no payload.' USING ERRCODE='22023'; END IF;
    device:=CASE kind WHEN 'weight_entry' THEN jsonb_build_object('deleted_at',p_change->'requested_at') ELSE '{}'::jsonb END;
  END CASE;
  op:=jsonb_build_object('operation_id',p_change->'operation_id','entity_type',kind,'entity_id',entity,'command',command,
    'base_version',base,'payload_version',1,'payload',device);
  RETURN private.saker_change_result(p_user,stream,kind,op,existing,
    CASE kind WHEN 'weight_goal' THEN private.saker_weight_goal_execute(p_user,op,clock_timestamp())
      ELSE private.saker_weight_water_execute(p_user,op) END);
END; $function$;

CREATE OR REPLACE FUNCTION public.sync_passport_claim_post(p_participation_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _entry RECORD;
  _payload JSONB;
  _post_id UUID;
  _target_images TEXT[];
  _existing_passport_media_ref TEXT;
  _passport_title TEXT;
  _standalone_caption TEXT;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT
    uep.id,
    uep.user_id,
    uep.linked_workout_id,
    uep.linked_activity_id,
    ei.date AS event_date,
    COALESCE(
      NULLIF(uep.passport_image_storage_path, ''),
      NULLIF(uep.metadata_payload ->> 'passport_image_url', '')
    ) AS passport_media_ref
    INTO _entry
    FROM public.user_event_participations uep
    JOIN public.event_instances ei ON ei.id = uep.event_instance_id
   WHERE uep.id = p_participation_id
     AND uep.user_id = _caller
     AND uep.deleted_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Participation not found';
  END IF;

  _payload := public.build_passport_post_payload(p_participation_id);
  _passport_title := NULLIF(btrim(COALESCE(_payload ->> 'title', '')), '');
  _standalone_caption := CASE
    WHEN _passport_title IS NOT NULL THEN
      'Completed ' || _passport_title || '!'
    ELSE
      'Completed an Event!'
  END;

  IF _entry.linked_activity_id IS NOT NULL THEN
    SELECT id
      INTO _post_id
      FROM public.user_posts
     WHERE user_id = _caller
       AND activity_id = _entry.linked_activity_id
       AND deleted = false
     ORDER BY created_at DESC
     LIMIT 1;
  END IF;

  IF _post_id IS NULL AND _entry.linked_workout_id IS NOT NULL THEN
    SELECT id
      INTO _post_id
      FROM public.user_posts
     WHERE user_id = _caller
       AND workout_id = _entry.linked_workout_id
       AND deleted = false
     ORDER BY created_at DESC
     LIMIT 1;
  END IF;

  IF _post_id IS NULL THEN
    SELECT id
      INTO _post_id
      FROM public.user_posts
     WHERE user_id = _caller
       AND deleted = false
       AND post_type <> 'passport'
       AND (
         passport_entry_id = p_participation_id
         OR COALESCE(passport_payload ->> 'participation_id', '') =
            p_participation_id::TEXT
       )
     ORDER BY updated_at DESC, created_at DESC
     LIMIT 1;
  END IF;

  IF _post_id IS NULL THEN
    SELECT id
      INTO _post_id
      FROM public.user_posts
     WHERE user_id = _caller
       AND deleted = false
       AND post_type = 'passport'
       AND (
         passport_entry_id = p_participation_id
         OR COALESCE(passport_payload ->> 'participation_id', '') =
            p_participation_id::TEXT
       )
     ORDER BY updated_at DESC, created_at DESC
     LIMIT 1;
  END IF;

  IF _post_id IS NULL THEN
    SELECT id
      INTO _post_id
      FROM public.user_posts
     WHERE user_id = _caller
       AND deleted = true
       AND (
         passport_entry_id = p_participation_id
         OR COALESCE(passport_payload ->> 'participation_id', '') =
            p_participation_id::TEXT
       )
     ORDER BY updated_at DESC, created_at DESC
     LIMIT 1;
    -- The person deleted this race's post. It stays deleted when the race is edited.
    IF _post_id IS NOT NULL THEN
      RETURN _post_id;
    END IF;
  END IF;

  UPDATE public.user_posts
     SET passport_entry_id = NULL,
         passport_payload = '{}'::JSONB,
         image_urls = public.passport_reconcile_post_images(
           image_urls,
           NULLIF(passport_payload ->> 'passport_image_url', ''),
           _entry.passport_media_ref,
           false
         ),
         image_url = (
           public.passport_reconcile_post_images(
             image_urls,
             NULLIF(passport_payload ->> 'passport_image_url', ''),
             _entry.passport_media_ref,
             false
           )
         )[1],
         media_storage_paths = public.post_media_storage_paths(
           public.passport_reconcile_post_images(
             image_urls,
             NULLIF(passport_payload ->> 'passport_image_url', ''),
             _entry.passport_media_ref,
             false
           )
         ),
         updated_at = now()
   WHERE user_id = _caller
     AND deleted = false
     AND post_type <> 'passport'
     AND id IS DISTINCT FROM _post_id
     AND (
       passport_entry_id = p_participation_id
       OR COALESCE(passport_payload ->> 'participation_id', '') =
          p_participation_id::TEXT
     );

  UPDATE public.user_posts
     SET passport_entry_id = NULL,
         passport_payload = '{}'::JSONB,
         image_urls = public.passport_reconcile_post_images(
           image_urls,
           NULLIF(passport_payload ->> 'passport_image_url', ''),
           _entry.passport_media_ref,
           false
         ),
         image_url = (
           public.passport_reconcile_post_images(
             image_urls,
             NULLIF(passport_payload ->> 'passport_image_url', ''),
             _entry.passport_media_ref,
             false
           )
         )[1],
         media_storage_paths = public.post_media_storage_paths(
           public.passport_reconcile_post_images(
             image_urls,
             NULLIF(passport_payload ->> 'passport_image_url', ''),
             _entry.passport_media_ref,
             false
           )
         ),
         deleted = true,
         updated_at = now()
   WHERE user_id = _caller
     AND deleted = false
     AND post_type = 'passport'
     AND id IS DISTINCT FROM _post_id
     AND (
       passport_entry_id = p_participation_id
       OR COALESCE(passport_payload ->> 'participation_id', '') =
          p_participation_id::TEXT
     );

  IF _post_id IS NOT NULL THEN
    SELECT
      image_urls,
      NULLIF(passport_payload ->> 'passport_image_url', '')
      INTO _target_images, _existing_passport_media_ref
      FROM public.user_posts
     WHERE id = _post_id;

    _target_images := public.passport_reconcile_post_images(
      _target_images,
      _existing_passport_media_ref,
      _entry.passport_media_ref
    );

    UPDATE public.user_posts
       SET deleted = false,
           passport_entry_id = p_participation_id,
           passport_payload = _payload,
           image_urls = _target_images,
           image_url = _target_images[1],
           media_storage_paths = public.post_media_storage_paths(_target_images),
           post_date = CASE
             WHEN post_type = 'passport' THEN _entry.event_date
             ELSE post_date
           END,
           caption = CASE
             WHEN post_type = 'passport' AND (
               caption IS NULL
               OR btrim(caption) = ''
               OR caption = 'Claimed an Event Passport'
             )
             THEN _standalone_caption
             ELSE caption
           END,
           updated_at = now()
     WHERE id = _post_id;

    RETURN _post_id;
  END IF;

  _target_images := public.passport_reconcile_post_images(
    '{}'::TEXT[],
    NULL,
    _entry.passport_media_ref
  );

  INSERT INTO public.user_posts (
    user_id,
    post_date,
    post_type,
    caption,
    visibility,
    image_url,
    image_urls,
    media_storage_paths,
    passport_entry_id,
    passport_payload
  ) VALUES (
    _caller,
    _entry.event_date,
    'passport',
    _standalone_caption,
    NULL,
    _target_images[1],
    _target_images,
    public.post_media_storage_paths(_target_images),
    p_participation_id,
    _payload
  )
  RETURNING id INTO _post_id;

  RETURN _post_id;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_activity_is_plausible(p_activity_type text, p_start_time timestamp with time zone, p_duration_seconds numeric, p_distance_m numeric)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH a AS (
    SELECT pg_catalog.lower(COALESCE(p_activity_type, '')) AS kind,
           COALESCE(p_duration_seconds, 0)::numeric AS dur,
           COALESCE(p_distance_m, 0)::numeric AS dist
  )
  SELECT p_start_time IS NOT NULL
     AND p_start_time >= timestamptz '2000-01-01 00:00:00+00'
     AND p_start_time <= pg_catalog.now() + interval '5 minutes'
     AND a.dur > 0
     AND a.dist >= 0
     AND CASE
           WHEN a.kind LIKE '%run%' OR a.kind LIKE '%jog%' THEN
             a.dist = 0 OR a.dur / (a.dist / 1000) BETWEEN 150 AND 1800
           WHEN a.kind ~ '(bik|cycl|ride|spin)' THEN
             a.dist = 0 OR a.dist / a.dur * 3.6 <= 80
           WHEN a.kind LIKE '%swim%' THEN
             a.dist = 0 OR a.dur / (a.dist / 100) >= 55
           WHEN a.kind ~ '(walk|hik)' THEN
             a.dist = 0 OR a.dist / a.dur * 3.6 <= 20
           ELSE a.dist >= 0
         END
    FROM a;
$function$;

REVOKE ALL ON FUNCTION public.event_instance_rate_limit(), private.saker_activity_is_plausible(text, timestamptz, numeric, numeric)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.saker_change_check_safe_limits(uuid, jsonb), private.saker_change_weight(uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_exercise_history_for_session(uuid[], uuid[]), public.sync_passport_claim_post(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.event_instance_rate_limit(), private.saker_activity_is_plausible(text, timestamptz, numeric, numeric)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.get_exercise_history_for_session(uuid[], uuid[]), public.sync_passport_claim_post(uuid)
  TO authenticated, service_role;

COMMIT;
