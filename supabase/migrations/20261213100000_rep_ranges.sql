-- Rep ranges (Dec 2026): a routine or planned set can say "8 to 12" instead of one rep target.
--
-- One nullable column, target_reps_max, on public.routine_sets and public.planned_workout_sets.
-- NULL (the default, and every existing row) means a single target of target_reps; otherwise the
-- set's target is the range target_reps..target_reps_max. Writers store the max only when it is
-- above target_reps (private.saker_rep_max), so a range never runs backwards and "8 to 8" is just 8.
-- Old builds and clients send no key and keep writing single targets; an old build that replaces
-- a routine drops its ranges (same trade-off as superset_group in 20261205110000).
--
-- Function bodies are the live production definitions (checked by md5(prosrc) against production
-- on 2026-12-13) with only the target_reps_max lines added. The routine sync snapshot already
-- strips nulls, so it needs no change. The planner canonical record and the shared-routine list
-- carry the key only when it is set: builds before ranges check those fields exactly. CREATE OR REPLACE keeps owners,
-- grants and settings.

ALTER TABLE public.routine_sets
  ADD COLUMN target_reps_max integer
    CONSTRAINT routine_sets_target_reps_max_range CHECK (target_reps_max IS NULL OR target_reps_max BETWEEN 1 AND 10000);
ALTER TABLE public.planned_workout_sets
  ADD COLUMN target_reps_max integer
    CONSTRAINT planned_workout_sets_target_reps_max_range CHECK (target_reps_max IS NULL OR target_reps_max BETWEEN 1 AND 10000);
COMMENT ON COLUMN public.routine_sets.target_reps_max IS 'Top of the rep range; NULL = single target target_reps.';
COMMENT ON COLUMN public.planned_workout_sets.target_reps_max IS 'Top of the rep range; NULL = single target target_reps.';

CREATE OR REPLACE FUNCTION private.saker_rep_max(p_min integer, p_max integer)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT CASE WHEN p_max IS NOT NULL AND p_max > coalesce(p_min, 0) AND p_max <= 10000 THEN p_max END;
$function$;
REVOKE ALL ON FUNCTION private.saker_rep_max(integer, integer) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.saker_save_routine(p_routine jsonb, p_routine_id bigint DEFAULT NULL::bigint, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_exercises jsonb;
  v_exercise jsonb;
  v_position bigint;
  v_set_total integer;
  v_max_sets integer;
  v_routine_id bigint;
  v_current_updated_at timestamptz;
  v_created_at timestamptz;
  v_updated_at timestamptz;
  v_routine_exercise_id bigint;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.' USING ERRCODE = '42501';
  END IF;
  IF p_routine IS NULL OR pg_catalog.jsonb_typeof(p_routine) <> 'object' THEN
    RAISE EXCEPTION 'Invalid routine payload.'
      USING ERRCODE = '22023', DETAIL = 'The routine must be a JSON object.';
  END IF;
  IF pg_catalog.octet_length(p_routine::text) > 262144 THEN
    RAISE EXCEPTION 'Routine payload is too large.' USING ERRCODE = '54000';
  END IF;
  IF p_routine ? 'user_id' THEN
    RAISE EXCEPTION 'Invalid routine payload.'
      USING ERRCODE = '22023', DETAIL = 'The owner is the caller; user_id is not accepted.';
  END IF;
  IF pg_catalog.jsonb_typeof(p_routine -> 'name') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'Invalid routine payload.'
      USING ERRCODE = '22023', DETAIL = 'name must be a string.';
  END IF;
  v_exercises := COALESCE(NULLIF(p_routine -> 'exercises', 'null'::jsonb), '[]'::jsonb);
  IF pg_catalog.jsonb_typeof(v_exercises) <> 'array' THEN
    RAISE EXCEPTION 'Invalid routine payload.'
      USING ERRCODE = '22023', DETAIL = 'exercises must be an array.';
  END IF;
  IF pg_catalog.jsonb_array_length(v_exercises) > 40 THEN
    RAISE EXCEPTION 'Routine payload is too large.'
      USING ERRCODE = '54000', DETAIL = 'At most 40 exercises.';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(v_exercises) AS e(value)
    WHERE pg_catalog.jsonb_typeof(e.value) <> 'object'
      OR e.value ? 'user_id'
      OR pg_catalog.jsonb_typeof(COALESCE(NULLIF(e.value -> 'sets', 'null'::jsonb), '[]'::jsonb)) <> 'array'
  ) THEN
    RAISE EXCEPTION 'Invalid routine payload.'
      USING ERRCODE = '22023', DETAIL = 'Each exercise must be an object with a sets array.';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(v_exercises) AS e(value)
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
      COALESCE(NULLIF(e.value -> 'sets', 'null'::jsonb), '[]'::jsonb)
    ) AS s(value)
    WHERE pg_catalog.jsonb_typeof(s.value) <> 'object'
  ) THEN
    RAISE EXCEPTION 'Invalid routine payload.'
      USING ERRCODE = '22023', DETAIL = 'Each set must be an object.';
  END IF;
  SELECT
    COALESCE(MAX(pg_catalog.jsonb_array_length(COALESCE(NULLIF(e.value -> 'sets', 'null'::jsonb), '[]'::jsonb))), 0),
    COALESCE(SUM(pg_catalog.jsonb_array_length(COALESCE(NULLIF(e.value -> 'sets', 'null'::jsonb), '[]'::jsonb))), 0)
  INTO v_max_sets, v_set_total
  FROM pg_catalog.jsonb_array_elements(v_exercises) AS e(value);
  IF v_max_sets > 50 OR v_set_total > 150 THEN
    RAISE EXCEPTION 'Routine payload is too large.'
      USING ERRCODE = '54000', DETAIL = 'At most 50 sets per exercise and 150 sets in total.';
  END IF;

  -- Superset groups (SPEC-01). The client's numbers are not trusted: only
  -- neighbouring exercises with the same incoming value form a superset, a run
  -- of one is none, and supersets are renumbered 1, 2, 3 in order.
  SELECT COALESCE(pg_catalog.jsonb_agg(
           CASE WHEN g.grp IS NULL THEN g.value - 'superset_group'
                ELSE g.value || pg_catalog.jsonb_build_object('superset_group', g.grp)
           END ORDER BY g.ord), '[]'::jsonb)
  INTO v_exercises
  FROM (
    SELECT r.value, r.ord,
      CASE WHEN r.run_size > 1
        THEN pg_catalog.dense_rank() OVER (ORDER BY CASE WHEN r.run_size > 1 THEN r.run END)
      END AS grp
    FROM (
      SELECT b.value, b.ord, b.run,
        CASE WHEN b.tag IS NULL THEN 0
             ELSE pg_catalog.count(*) OVER (PARTITION BY b.run) END AS run_size
      FROM (
        SELECT t.value, t.ord, t.tag,
          pg_catalog.sum(CASE WHEN t.tag IS NOT NULL AND t.tag = t.prev_tag THEN 0 ELSE 1 END)
            OVER (ORDER BY t.ord) AS run
        FROM (
          SELECT e.value, e.ordinality AS ord,
            NULLIF(NULLIF(e.value -> 'superset_group', 'null'::jsonb), '""'::jsonb) AS tag,
            pg_catalog.lag(NULLIF(NULLIF(e.value -> 'superset_group', 'null'::jsonb), '""'::jsonb))
              OVER (ORDER BY e.ordinality) AS prev_tag
          FROM pg_catalog.jsonb_array_elements(v_exercises) WITH ORDINALITY AS e(value, ordinality)
        ) AS t
      ) AS b
    ) AS r
  ) AS g;

  IF p_routine_id IS NULL THEN
    -- Same columns as the client's former insert; user_id from the default.
    INSERT INTO public.routines (name, folder, sort_order, is_shared)
    VALUES (
      p_routine ->> 'name',
      p_routine ->> 'folder',
      COALESCE((p_routine ->> 'sort_order')::integer, 0),
      COALESCE((p_routine ->> 'is_shared')::boolean, false)
    )
    RETURNING id, created_at, updated_at
    INTO v_routine_id, v_created_at, v_updated_at;
  ELSE
    SELECT r.updated_at INTO v_current_updated_at
    FROM public.routines AS r
    WHERE r.id = p_routine_id AND r.user_id = v_uid
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Routine not found.' USING ERRCODE = 'P0002';
    END IF;
    IF p_expected_updated_at IS NOT NULL
      AND v_current_updated_at IS DISTINCT FROM p_expected_updated_at THEN
      RAISE EXCEPTION 'The routine changed since it was opened.'
        USING ERRCODE = 'PT409',
          DETAIL = 'Reload the routine and apply the edit again.';
    END IF;

    UPDATE public.routines AS r
    SET
      name = p_routine ->> 'name',
      folder = p_routine ->> 'folder',
      sort_order = COALESCE((p_routine ->> 'sort_order')::integer, 0),
      is_shared = COALESCE((p_routine ->> 'is_shared')::boolean, false),
      -- clock_timestamp(): two edits never share a value, even in one
      -- transaction, so the next caller's expected value always differs.
      updated_at = pg_catalog.clock_timestamp()
    WHERE r.id = p_routine_id AND r.user_id = v_uid
    RETURNING r.id, r.created_at, r.updated_at
    INTO v_routine_id, v_created_at, v_updated_at;

    -- ON DELETE CASCADE removes routine_sets; rolls back with any failure.
    DELETE FROM public.routine_exercises AS re WHERE re.routine_id = p_routine_id;
  END IF;

  FOR v_exercise, v_position IN
    SELECT e.value, e.ordinality - 1
    FROM pg_catalog.jsonb_array_elements(v_exercises) WITH ORDINALITY AS e(value, ordinality)
    ORDER BY e.ordinality
  LOOP
    INSERT INTO public.routine_exercises (
      routine_id, exercise_id, user_exercise_id, exercise_name, order_index,
      rest_timer_seconds, warmup_rest_timer_seconds, target_sets,
      target_reps, notes, superset_group
    )
    VALUES (
      v_routine_id,
      (v_exercise ->> 'exercise_id')::uuid,
      (v_exercise ->> 'user_exercise_id')::uuid,
      COALESCE(v_exercise ->> 'exercise_name', ''),
      v_position::integer,
      COALESCE((v_exercise ->> 'rest_timer_seconds')::integer, 90),
      COALESCE((v_exercise ->> 'warmup_rest_timer_seconds')::integer, 60),
      COALESCE((v_exercise ->> 'target_sets')::integer, 3),
      COALESCE((v_exercise ->> 'target_reps')::integer, 10),
      COALESCE(v_exercise ->> 'notes', ''),
      (v_exercise ->> 'superset_group')::smallint
    )
    RETURNING id INTO v_routine_exercise_id;

    INSERT INTO public.routine_sets (
      routine_exercise_id, set_number, target_reps, target_weight_kg,
      target_rpe, set_type, target_reps_max
    )
    SELECT
      v_routine_exercise_id,
      s.ordinality::integer,
      COALESCE((s.value ->> 'target_reps')::integer, 10),
      COALESCE((s.value ->> 'target_weight_kg')::double precision, 0),
      (s.value ->> 'target_rpe')::double precision,
      s.value ->> 'set_type',
      -- Same rule as private.saker_rep_max (this function runs as the caller, who can't call private).
      CASE WHEN (s.value ->> 'target_reps_max')::integer > COALESCE((s.value ->> 'target_reps')::integer, 10)
            AND (s.value ->> 'target_reps_max')::integer <= 10000
           THEN (s.value ->> 'target_reps_max')::integer END
    FROM pg_catalog.jsonb_array_elements(
      COALESCE(NULLIF(v_exercise -> 'sets', 'null'::jsonb), '[]'::jsonb)
    ) WITH ORDINALITY AS s(value, ordinality)
    ORDER BY s.ordinality;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'routine_id', v_routine_id,
    'created', p_routine_id IS NULL,
    'created_at', v_created_at,
    'updated_at', v_updated_at
  );
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_validate_routine(p_payload jsonb, p_entity uuid, p_delete boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE ex jsonb; st jsonb; ids uuid[]:=ARRAY[p_entity]; id uuid; total_sets integer:=0;
BEGIN
 IF p_payload->>'id' IS DISTINCT FROM p_entity::text OR octet_length(p_payload::text)>65536 THEN RAISE EXCEPTION 'Routine identity or size' USING ERRCODE='22023'; END IF;
 IF p_delete THEN
  IF NOT coalesce(private.saker_sync_has_exact_keys(p_payload,ARRAY['id']),false) THEN RAISE EXCEPTION 'Invalid routine delete' USING ERRCODE='22023'; END IF; RETURN;
 END IF;
 PERFORM private.saker_sync_workout_node(p_payload, ARRAY['id','name','sort_order'], '{"id": "uuid", "name": "text", "folder": "text", "sort_order": "integer", "private_instructions": "text"}'::jsonb, 'exercises');
 IF jsonb_typeof(p_payload->'exercises') IS DISTINCT FROM 'array' OR jsonb_array_length(p_payload->'exercises')>200 THEN RAISE EXCEPTION 'Invalid routine exercises' USING ERRCODE='22023'; END IF;
 FOR ex IN SELECT value FROM jsonb_array_elements(p_payload->'exercises') LOOP
 PERFORM private.saker_sync_workout_node(ex, ARRAY['id','exercise_name','equipment','order','rest_timer_seconds','warmup_rest_timer_seconds','target_sets','target_reps','notes'], '{"id": "uuid", "exercise_name": "text", "equipment": "text", "exercise_id": "uuid", "user_exercise_id": "uuid", "local_custom_exercise_id": "uuid", "order": "integer", "rest_timer_seconds": "integer", "warmup_rest_timer_seconds": "integer", "target_sets": "integer", "target_reps": "integer", "notes": "text"}'::jsonb, 'sets');
  id:=(ex->>'id')::uuid;
  IF id=ANY(ids) OR (ex->>'exercise_id' IS NOT NULL AND coalesce(ex->>'user_exercise_id',ex->>'local_custom_exercise_id') IS NOT NULL) OR jsonb_typeof(ex->'sets') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid routine reference' USING ERRCODE='22023'; END IF;
  ids:=array_append(ids,id);total_sets:=total_sets+jsonb_array_length(ex->'sets');
  IF jsonb_array_length(ex->'sets')>1000 OR total_sets>2000 THEN RAISE EXCEPTION 'Too many routine sets' USING ERRCODE='22023'; END IF;
  FOR st IN SELECT value FROM jsonb_array_elements(ex->'sets') LOOP
 PERFORM private.saker_sync_workout_node(st, ARRAY['id','set_number','target_reps','target_weight_kg'], '{"id": "uuid", "set_number": "integer", "target_reps": "integer", "target_weight_kg": "number", "target_rpe": "number", "set_type": "text", "target_reps_max": "integer"}'::jsonb);
   id:=(st->>'id')::uuid;
   IF id=ANY(ids) OR (st->>'set_number')::integer<1 THEN RAISE EXCEPTION 'Invalid routine set identity' USING ERRCODE='22023'; END IF;
   ids:=array_append(ids,id);
  END LOOP;
 END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_write_routine(p_owner uuid, p_sync uuid, p_payload jsonb, p_existing bigint)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE target bigint:=p_existing; ex jsonb; st jsonb; ex_id bigint; set_id bigint; custom_id uuid; n integer:=0;
 header public.routines%ROWTYPE; set_row public.routine_sets%ROWTYPE;
BEGIN
 header:=jsonb_populate_record(NULL::public.routines,p_payload-'id');
 FOR ex IN SELECT value FROM jsonb_array_elements(p_payload->'exercises') LOOP
  IF EXISTS(SELECT 1 FROM public.routine_exercises WHERE sync_id=(ex->>'id')::uuid AND (routine_id IS DISTINCT FROM target OR user_id<>p_owner)) THEN
   RAISE EXCEPTION 'Unavailable child identity' USING ERRCODE='23503'; END IF;
  custom_id:=coalesce(ex->>'local_custom_exercise_id',ex->>'user_exercise_id')::uuid;
  IF ex->>'local_custom_exercise_id' IS NOT NULL AND ex->>'user_exercise_id' IS NOT NULL AND ex->>'local_custom_exercise_id'<>ex->>'user_exercise_id' THEN
   RAISE EXCEPTION 'Unresolved custom exercise alias' USING ERRCODE='23503'; END IF;
  IF ex->>'exercise_id' IS NOT NULL THEN
   IF NOT EXISTS(SELECT 1 FROM public.exercises WHERE id=(ex->>'exercise_id')::uuid) THEN RAISE EXCEPTION 'Unavailable exercise' USING ERRCODE='23503'; END IF;
  ELSIF custom_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.user_exercises WHERE id=custom_id AND user_id=p_owner) THEN
   RAISE EXCEPTION 'Custom exercise dependency is not delivered' USING ERRCODE='23503';
  END IF;
  FOR st IN SELECT value FROM jsonb_array_elements(ex->'sets') LOOP
   IF EXISTS(SELECT 1 FROM public.routine_sets a JOIN public.routine_exercises b ON b.id=a.routine_exercise_id
     WHERE a.sync_id=(st->>'id')::uuid AND (b.routine_id IS DISTINCT FROM target OR b.sync_id<>(ex->>'id')::uuid OR b.user_id<>p_owner)) THEN
    RAISE EXCEPTION 'Unavailable set identity' USING ERRCODE='23503'; END IF;
  END LOOP;
 END LOOP;
 IF target IS NULL THEN
  INSERT INTO public.routines(user_id,sync_id,name,folder,sort_order,is_shared)
  VALUES(p_owner,p_sync,header.name,header.folder,header.sort_order,false) RETURNING id INTO target;
 ELSE
  UPDATE public.routines SET name=header.name,folder=header.folder,sort_order=header.sort_order
  WHERE id=target AND user_id=p_owner AND sync_id=p_sync;
  IF NOT FOUND THEN RAISE EXCEPTION 'Routine ownership changed' USING ERRCODE='42501'; END IF;
 END IF;
 -- Old commands without this field preserve the server's instruction text.
 -- A new explicit null clears it. No source template authority is uploaded.
 INSERT INTO private.routine_sync_payloads(routine_id,user_id,payload) VALUES(target,p_owner,p_payload)
 ON CONFLICT(routine_id) DO UPDATE SET payload=CASE WHEN EXCLUDED.payload ? 'private_instructions' THEN EXCLUDED.payload
 ELSE jsonb_build_object('private_instructions',routine_sync_payloads.payload->'private_instructions')||EXCLUDED.payload END
 WHERE routine_sync_payloads.user_id=p_owner;
 DELETE FROM public.routine_exercises WHERE routine_id=target AND user_id=p_owner AND sync_id NOT IN (SELECT (value->>'id')::uuid FROM jsonb_array_elements(p_payload->'exercises'));
 FOR ex IN SELECT value FROM jsonb_array_elements(p_payload->'exercises') LOOP
  custom_id:=coalesce(ex->>'local_custom_exercise_id',ex->>'user_exercise_id')::uuid;
  SELECT id INTO ex_id FROM public.routine_exercises WHERE routine_id=target AND user_id=p_owner AND sync_id=(ex->>'id')::uuid;
  IF NOT FOUND THEN
   INSERT INTO public.routine_exercises(routine_id,user_id,sync_id,exercise_name,exercise_id,user_exercise_id,order_index,rest_timer_seconds,warmup_rest_timer_seconds,target_sets,target_reps,notes)
   VALUES(target,p_owner,(ex->>'id')::uuid,ex->>'exercise_name',(ex->>'exercise_id')::uuid,custom_id,n,(ex->>'rest_timer_seconds')::integer,(ex->>'warmup_rest_timer_seconds')::integer,(ex->>'target_sets')::integer,(ex->>'target_reps')::integer,ex->>'notes') RETURNING id INTO ex_id;
  ELSE
   UPDATE public.routine_exercises SET exercise_name=ex->>'exercise_name',exercise_id=(ex->>'exercise_id')::uuid,user_exercise_id=custom_id,order_index=n,
   rest_timer_seconds=(ex->>'rest_timer_seconds')::integer,warmup_rest_timer_seconds=(ex->>'warmup_rest_timer_seconds')::integer,target_sets=(ex->>'target_sets')::integer,target_reps=(ex->>'target_reps')::integer,notes=ex->>'notes'
   WHERE id=ex_id AND routine_id=target AND user_id=p_owner;
  END IF;
  n:=n+1;
  DELETE FROM public.routine_sets WHERE routine_exercise_id=ex_id AND sync_id NOT IN(SELECT (value->>'id')::uuid FROM jsonb_array_elements(ex->'sets'));
  FOR st IN SELECT value FROM jsonb_array_elements(ex->'sets') LOOP
   set_row:=jsonb_populate_record(NULL::public.routine_sets,st-'id');
   SELECT id INTO set_id FROM public.routine_sets WHERE routine_exercise_id=ex_id AND sync_id=(st->>'id')::uuid;
   IF NOT FOUND THEN
    INSERT INTO public.routine_sets(routine_exercise_id,sync_id,set_number,target_reps,target_weight_kg,target_rpe,set_type,target_reps_max)
    VALUES(ex_id,(st->>'id')::uuid,set_row.set_number,set_row.target_reps,set_row.target_weight_kg,set_row.target_rpe,set_row.set_type,private.saker_rep_max(set_row.target_reps,set_row.target_reps_max));
   ELSE
    UPDATE public.routine_sets SET set_number=set_row.set_number,target_reps=set_row.target_reps,target_weight_kg=set_row.target_weight_kg,target_rpe=set_row.target_rpe,set_type=set_row.set_type,target_reps_max=private.saker_rep_max(set_row.target_reps,set_row.target_reps_max) WHERE id=set_id AND routine_exercise_id=ex_id;
   END IF;
  END LOOP;
 END LOOP;
 RETURN target;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_builder_validate(p_operation jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
DECLARE a jsonb; e jsonb; s jsonb; rules jsonb; effects jsonb:='[]'; ids uuid[]:='{}'; child_ids uuid[]:='{}';
  actions jsonb:=p_operation#>'{payload,actions}';
BEGIN
  IF jsonb_typeof(actions) IS DISTINCT FROM 'array' OR jsonb_array_length(actions) NOT BETWEEN 1 AND 20
    OR octet_length(actions::text)>65536 THEN RAISE EXCEPTION 'Invalid plan changes.' USING ERRCODE='22023'; END IF;
  FOR a IN SELECT value FROM jsonb_array_elements(actions) LOOP
    rules:='{"action":"string","id":"uuid","expected_version":"base"}';
    CASE a->>'action'
      WHEN 'move' THEN rules:=rules||'{"scheduled_date":"date"}';
      WHEN 'remove' THEN NULL;
      WHEN 'add' THEN rules:=rules||'{"workout":"object","exercises":"array"}';
      WHEN 'update' THEN rules:=rules||'{"workout":"object","exercises":"array"}';
      WHEN 'replace_exercises' THEN rules:=rules||'{"exercises":"array"}';
      ELSE RAISE EXCEPTION 'Unsupported plan action.' USING ERRCODE='22023';
    END CASE;
    PERFORM private.saker_nutrition_fields(a,rules,ARRAY(SELECT jsonb_object_keys(CASE WHEN a->>'action'='update' THEN rules-'exercises' ELSE rules END)));
    IF (a->>'id')::uuid=ANY(ids) OR ((a->>'action'='add')<>((a->>'expected_version')::bigint=0)) THEN
      RAISE EXCEPTION 'Invalid action identity or revision.' USING ERRCODE='22023'; END IF;
    ids:=array_append(ids,(a->>'id')::uuid);
    IF a->>'action'='add' AND NOT private.saker_sync_is_uuid_v7((a->>'id')::uuid) THEN
      RAISE EXCEPTION 'New plans require UUIDv7.' USING ERRCODE='22023'; END IF;
    IF a ? 'workout' THEN
      rules:='{"name":"string","workout_type":"string","scheduled_date":"date","duration_minutes":"integer?","notes":"string?","target_distance_m":"number?","target_pace_sec_per_km":"number?","target_hr_zone":"integer?"}';
      IF a->>'action'='add' THEN rules:=rules||'{"program_id":"uuid?"}'; END IF;
      PERFORM private.saker_nutrition_fields(a->'workout',rules,
        CASE WHEN a->>'action'='add' THEN ARRAY['name','workout_type','scheduled_date','program_id'] ELSE '{}'::text[] END);
      IF a->'workout'='{}'::jsonb OR (a->'workout' ? 'name' AND length(btrim(a#>>'{workout,name}')) NOT BETWEEN 1 AND 200)
        OR length(coalesce(a#>>'{workout,notes}',''))>1000
        OR (a#>>'{workout,duration_minutes}')::integer<0 OR (a#>>'{workout,target_distance_m}')::numeric<0
        OR (a#>>'{workout,target_pace_sec_per_km}')::numeric<0
        OR ((a#>>'{workout,target_hr_zone}')::integer NOT BETWEEN 1 AND 5) THEN
        RAISE EXCEPTION 'Invalid workout fields.' USING ERRCODE='22023'; END IF;
    END IF;
    IF a ? 'exercises' THEN
      IF jsonb_array_length(a->'exercises')>100 THEN RAISE EXCEPTION 'Too many exercises.' USING ERRCODE='22023'; END IF;
      FOR e IN SELECT value FROM jsonb_array_elements(a->'exercises') LOOP
        rules:='{"id":"uuid","catalog_exercise_id":"uuid?","custom_exercise_id":"uuid?","name":"string","rest_seconds":"integer?","warmup_rest_seconds":"integer?","notes":"string?","sets":"array"}';
        PERFORM private.saker_nutrition_fields(e,rules,ARRAY(SELECT jsonb_object_keys(rules)));
        IF (e->>'catalog_exercise_id' IS NULL)=(e->>'custom_exercise_id' IS NULL)
          OR length(btrim(e->>'name')) NOT BETWEEN 1 AND 200 OR length(coalesce(e->>'notes',''))>1000 OR jsonb_array_length(e->'sets')>100
          OR (e->>'id')::uuid=ANY(child_ids) OR (e->>'rest_seconds')::integer<0 OR (e->>'warmup_rest_seconds')::integer<0 THEN
          RAISE EXCEPTION 'Invalid exercise.' USING ERRCODE='22023'; END IF;
        child_ids:=array_append(child_ids,(e->>'id')::uuid);
        FOR s IN SELECT value FROM jsonb_array_elements(e->'sets') LOOP
          rules:='{"id":"uuid","set_number":"integer","target_reps":"integer","target_weight_kg":"number?","target_rpe":"number?","target_rir":"number?","set_type":"string?","target_duration_seconds":"integer?","target_reps_max":"integer?"}';
          PERFORM private.saker_nutrition_fields(s,rules,ARRAY(SELECT jsonb_object_keys(rules-'target_rir'-'target_reps_max')));
          IF (s->>'id')::uuid=ANY(child_ids) OR (s->>'set_number')::integer<1 OR (s->>'target_reps')::integer<0
            OR (s->>'target_weight_kg')::numeric<0 OR (s->>'target_rpe')::numeric NOT BETWEEN 0 AND 10
            OR (s->>'target_rir')::numeric NOT BETWEEN 0 AND 10
            OR (s->>'target_rpe' IS NOT NULL AND s->>'target_rir' IS NOT NULL)
            OR (s->>'target_duration_seconds')::integer<0 THEN
            RAISE EXCEPTION 'Invalid set.' USING ERRCODE='22023'; END IF;
          child_ids:=array_append(child_ids,(s->>'id')::uuid);
        END LOOP;
      END LOOP;
    END IF;
    effects:=effects||jsonb_build_array(jsonb_build_object('entity_type','planned_workout','entity_id',a->'id',
      'base_version',a->'expected_version','change_type',CASE WHEN a->>'action'='remove' THEN 'delete' ELSE 'upsert' END));
  END LOOP;
  IF effects IS DISTINCT FROM p_operation#>'{payload,expected_effects}' THEN
    RAISE EXCEPTION 'Invalid plan effects.' USING ERRCODE='22023'; END IF;
  RETURN effects;
END; $function$;

CREATE OR REPLACE FUNCTION private.saker_builder_write(p_user uuid, p_actions jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE a jsonb; d jsonb; e jsonb; s jsonb; plan public.planned_workouts%ROWTYPE;
  plan_id bigint; exercise_id bigint; program_id bigint; position integer; child_owner bigint;
  existing_name text; existing_catalog uuid; existing_custom uuid; source_label text;
BEGIN
  FOR a IN SELECT value FROM jsonb_array_elements(p_actions) LOOP
    plan_id:=NULL;
    SELECT * INTO plan FROM public.planned_workouts WHERE user_id=p_user AND sync_id=(a->>'id')::uuid;
    IF a->>'action'<>'add' THEN
      IF NOT FOUND OR NOT plan.is_current OR plan.is_completed OR plan.completed_workout_id IS NOT NULL
        OR plan.completed_health_activity_id IS NOT NULL
        OR EXISTS(SELECT 1 FROM public.workouts WHERE planned_workout_id=plan.id)
        OR (a->>'action'='remove' AND EXISTS(SELECT 1 FROM public.planned_workouts WHERE superseded_by_planned_workout_id=plan.id)) THEN
        RAISE EXCEPTION 'This plan requires manual lifecycle review.' USING ERRCODE='P9B01'; END IF;
      plan_id:=plan.id;
    END IF;
    IF a->>'action' IN ('add','update') THEN
      d:=a->'workout';
      IF a->>'action'='add' THEN
        program_id:=NULL;
        IF d->>'program_id' IS NOT NULL THEN
          SELECT id INTO program_id FROM public.training_programs WHERE user_id=p_user AND sync_id=(d->>'program_id')::uuid AND is_active;
          IF NOT FOUND THEN RAISE EXCEPTION 'Program unavailable.' USING ERRCODE='42501'; END IF;
        END IF;
        INSERT INTO public.planned_workouts(user_id,sync_id,program_id,name,workout_type,scheduled_date)
          VALUES(p_user,(a->>'id')::uuid,program_id,d->>'name',d->>'workout_type',(d->>'scheduled_date')::date) RETURNING id INTO plan_id;
      END IF;
      UPDATE public.planned_workouts SET
        name=CASE WHEN d?'name' THEN btrim(d->>'name') ELSE name END,
        workout_type=CASE WHEN d?'workout_type' THEN d->>'workout_type' ELSE workout_type END,
        scheduled_date=CASE WHEN d?'scheduled_date' THEN (d->>'scheduled_date')::date ELSE scheduled_date END,
        duration_minutes=CASE WHEN d?'duration_minutes' THEN (d->>'duration_minutes')::integer ELSE duration_minutes END,
        notes=CASE WHEN d?'notes' THEN d->>'notes' ELSE notes END,
        target_distance_m=CASE WHEN d?'target_distance_m' THEN (d->>'target_distance_m')::float8 ELSE target_distance_m END,
        target_pace_sec_per_km=CASE WHEN d?'target_pace_sec_per_km' THEN (d->>'target_pace_sec_per_km')::float8 ELSE target_pace_sec_per_km END,
        target_hr_zone=CASE WHEN d?'target_hr_zone' THEN (d->>'target_hr_zone')::smallint ELSE target_hr_zone END,
        updated_at=now() WHERE user_id=p_user AND id=plan_id;
    ELSIF a->>'action'='move' THEN
      PERFORM private.saker_builder_move(p_user,ARRAY[plan_id],(a->>'scheduled_date')::date);
    ELSIF a->>'action'='remove' THEN
      DELETE FROM public.planned_workouts WHERE user_id=p_user AND id=plan_id;
    END IF;
    IF a ? 'exercises' THEN
      DELETE FROM public.planned_workout_exercises WHERE user_id=p_user AND planned_workout_id=plan_id
        AND sync_id NOT IN (SELECT (value->>'id')::uuid FROM jsonb_array_elements(a->'exercises'));
      position:=0;
      FOR e IN SELECT value FROM jsonb_array_elements(a->'exercises') LOOP
        SELECT pe.planned_workout_id,pe.exercise_name,pe.exercise_id,pe.user_exercise_id INTO child_owner,existing_name,existing_catalog,existing_custom FROM public.planned_workout_exercises pe WHERE pe.sync_id=(e->>'id')::uuid;
        IF FOUND AND child_owner<>plan_id THEN RAISE EXCEPTION 'Exercise unavailable.' USING ERRCODE='42501'; END IF;
        IF NOT FOUND AND NOT private.saker_sync_is_uuid_v7((e->>'id')::uuid) THEN RAISE EXCEPTION 'New exercise ID required.' USING ERRCODE='22023'; END IF;
        IF NOT (existing_name IS NOT DISTINCT FROM btrim(e->>'name') AND existing_catalog IS NOT DISTINCT FROM (e->>'catalog_exercise_id')::uuid AND existing_custom IS NOT DISTINCT FROM (e->>'custom_exercise_id')::uuid) THEN
          IF e->>'catalog_exercise_id' IS NOT NULL THEN SELECT src.canonical_name INTO source_label FROM public.exercises src WHERE src.id=(e->>'catalog_exercise_id')::uuid;
          ELSE SELECT src.canonical_name INTO source_label FROM public.user_exercises src WHERE src.user_id=p_user AND src.id=(e->>'custom_exercise_id')::uuid; END IF;
          IF source_label IS NULL OR btrim(e->>'name') IS DISTINCT FROM source_label THEN
            RAISE EXCEPTION 'Use the canonical exercise label; arbitrary aliases are not editable.' USING ERRCODE='22023'; END IF;
        END IF;
        INSERT INTO public.planned_workout_exercises(user_id,sync_id,planned_workout_id,exercise_id,user_exercise_id,exercise_name,order_index,
          rest_timer_seconds,warmup_rest_timer_seconds,notes,target_sets,target_reps)
        VALUES(p_user,(e->>'id')::uuid,plan_id,(e->>'catalog_exercise_id')::uuid,(e->>'custom_exercise_id')::uuid,btrim(e->>'name'),position,
          (e->>'rest_seconds')::integer,(e->>'warmup_rest_seconds')::integer,e->>'notes',jsonb_array_length(e->'sets'),coalesce((e#>>'{sets,0,target_reps}')::integer,0))
        ON CONFLICT(sync_id) DO UPDATE SET exercise_id=excluded.exercise_id,user_exercise_id=excluded.user_exercise_id,
          exercise_name=excluded.exercise_name,order_index=excluded.order_index,rest_timer_seconds=excluded.rest_timer_seconds,
          warmup_rest_timer_seconds=excluded.warmup_rest_timer_seconds,notes=excluded.notes,target_sets=excluded.target_sets,target_reps=excluded.target_reps
        RETURNING id INTO exercise_id;
        DELETE FROM public.planned_workout_sets WHERE planned_workout_exercise_id=exercise_id
          AND sync_id NOT IN (SELECT (value->>'id')::uuid FROM jsonb_array_elements(e->'sets'));
        FOR s IN SELECT value FROM jsonb_array_elements(e->'sets') LOOP
          SELECT planned_workout_exercise_id INTO child_owner FROM public.planned_workout_sets WHERE sync_id=(s->>'id')::uuid;
          IF FOUND AND child_owner<>exercise_id THEN RAISE EXCEPTION 'Set unavailable.' USING ERRCODE='42501'; END IF;
          IF NOT FOUND AND NOT private.saker_sync_is_uuid_v7((s->>'id')::uuid) THEN RAISE EXCEPTION 'New set ID required.' USING ERRCODE='22023'; END IF;
          INSERT INTO public.planned_workout_sets(sync_id,planned_workout_exercise_id,set_number,target_reps,target_weight_kg,target_rpe,target_rir,set_type,target_duration_seconds,target_reps_max)
          VALUES((s->>'id')::uuid,exercise_id,(s->>'set_number')::integer,(s->>'target_reps')::integer,(s->>'target_weight_kg')::float8,
            (s->>'target_rpe')::float8,CASE WHEN s?'target_rir' THEN (s->>'target_rir')::float8 ELSE NULL END,s->>'set_type',(s->>'target_duration_seconds')::integer,
            private.saker_rep_max((s->>'target_reps')::integer,(s->>'target_reps_max')::integer))
          ON CONFLICT(sync_id) DO UPDATE SET set_number=excluded.set_number,target_reps=excluded.target_reps,target_weight_kg=excluded.target_weight_kg,
            target_rpe=CASE WHEN NOT s?'target_rir' AND excluded.target_rpe IS NULL AND public.planned_workout_sets.target_rir IS NOT NULL THEN NULL ELSE excluded.target_rpe END,
            target_rir=CASE WHEN s?'target_rir' THEN excluded.target_rir WHEN excluded.target_rpe IS NOT NULL THEN NULL ELSE public.planned_workout_sets.target_rir END,set_type=excluded.set_type,target_duration_seconds=excluded.target_duration_seconds,
            target_reps_max=CASE WHEN s?'target_reps_max' THEN excluded.target_reps_max ELSE private.saker_rep_max(excluded.target_reps,public.planned_workout_sets.target_reps_max) END;
        END LOOP;
        position:=position+1;
      END LOOP;
      -- Even replacing an empty list emits exactly one reviewed aggregate effect.
      UPDATE public.planned_workouts SET updated_at=now() WHERE user_id=p_user AND id=plan_id;
    END IF;
    IF a->>'action'<>'remove' THEN PERFORM private.saker_builder_refresh_snapshot(p_user,plan_id); END IF;
  END LOOP;
END; $function$;

CREATE OR REPLACE FUNCTION private.saker_builder_refresh_snapshot(p_user uuid, p_plan bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE plan public.planned_workouts%ROWTYPE; snapshot jsonb; old_exercises jsonb; old_exercise jsonb;
  old_sets jsonb; old_set jsonb; new_set jsonb; exercises jsonb:='[]'; warmups jsonb; working jsonb;
  exercise public.planned_workout_exercises%ROWTYPE; prescription public.planned_workout_sets%ROWTYPE;
  exercise_index integer:=0; set_index integer; kind text; ref jsonb; metadata jsonb; source jsonb;
  loaded_set jsonb; effort_set jsonb; blocks jsonb:='[]'; block jsonb; block_index integer; block_count integer;
  consumed integer:=0; take integer; block_exercises jsonb;
  program_start date; v_relative_day integer;
BEGIN
  SELECT * INTO plan FROM public.planned_workouts WHERE user_id=p_user AND id=p_plan;
  IF NOT FOUND OR plan.session_snapshot IS NULL THEN RETURN; END IF;
  snapshot:=plan.session_snapshot;
  SELECT p.start_date INTO program_start FROM public.plan_sessions s JOIN public.training_programs p ON p.id=s.plan_id
    WHERE s.id=plan.plan_session_id AND p.user_id=p_user;
  IF program_start IS NOT NULL AND plan.scheduled_date IS NOT NULL THEN
    v_relative_day:=plan.scheduled_date-program_start+1;
    IF v_relative_day<1 THEN RAISE EXCEPTION 'Move before the program start requires manual review.' USING ERRCODE='P9B01'; END IF;
  END IF;
  snapshot:=jsonb_set(snapshot,'{display}',coalesce(snapshot->'display','{}')||jsonb_build_object(
    'name',plan.name,'description',coalesce(plan.notes,''),'defaultDurationMinutes',coalesce(plan.duration_minutes,0)));
  snapshot:=jsonb_set(snapshot,'{provenance}',coalesce(snapshot->'provenance','{}')||jsonb_build_object(
    'isDetached',true,'detachedFromTemplateVersionId',coalesce(nullif(snapshot#>'{provenance,detachedFromTemplateVersionId}','null'::jsonb),
      to_jsonb(plan.source_template_version_id),'null'::jsonb)));
  IF snapshot->>'contentType'='strength_v1' THEN
    SELECT coalesce(jsonb_agg(e.value ORDER BY b.n,e.n),'[]') INTO old_exercises
      FROM jsonb_array_elements(snapshot#>'{content,blocks}') WITH ORDINALITY b(value,n)
      CROSS JOIN LATERAL jsonb_array_elements(b.value->'exercises') WITH ORDINALITY e(value,n);
    FOR exercise IN SELECT * FROM public.planned_workout_exercises WHERE user_id=p_user
      AND planned_workout_id=p_plan ORDER BY order_index,id LOOP
      ref:=jsonb_build_object('sourceType',CASE WHEN exercise.exercise_id IS NULL THEN 'user' ELSE 'official' END,
        'sourceId',coalesce(exercise.exercise_id,exercise.user_exercise_id)::text);
      old_exercise:=old_exercises->exercise_index;
      IF old_exercise->'exerciseRef' IS DISTINCT FROM ref THEN old_exercise:='{}'; END IF;
      IF exercise.exercise_id IS NOT NULL THEN SELECT to_jsonb(e) INTO source FROM public.exercises e WHERE id=exercise.exercise_id;
      ELSE SELECT to_jsonb(e) INTO source FROM public.user_exercises e WHERE user_id=p_user AND id=exercise.user_exercise_id; END IF;
      metadata:=coalesce(old_exercise->'exerciseSnapshot','{}')||jsonb_build_object(
        'displayLabel',exercise.exercise_name,'deterministicLabel',exercise.exercise_name,
        'equipmentLabel',coalesce(source->>'equipment',''),'canonical_name',coalesce(source->>'canonical_name',exercise.exercise_name),
        'equipment',source->'equipment','loggedMetrics',coalesce(source->'logged_metrics','[]'::jsonb));
      SELECT coalesce(jsonb_agg(s.value ORDER BY (s.value->>'setOrder')::integer),'[]') INTO old_sets
        FROM jsonb_array_elements(coalesce(old_exercise->'warmupSets','[]')||coalesce(old_exercise->'workingSets','[]')) s(value);
      warmups:='[]'; working:='[]'; set_index:=0;
      FOR prescription IN SELECT * FROM public.planned_workout_sets WHERE planned_workout_exercise_id=exercise.id ORDER BY set_number,id LOOP
        old_set:=coalesce(old_sets->set_index,'{}');
        kind:=CASE lower(coalesce(prescription.set_type,'')) WHEN 'w' THEN 'warm-up' WHEN 'warmup' THEN 'warm-up'
          WHEN 'warm-up' THEN 'warm-up' WHEN 'd' THEN 'drop set' WHEN 'drop set' THEN 'drop set'
          WHEN 'f' THEN 'failure' WHEN 'failure' THEN 'failure' ELSE 'working set' END;
        new_set:=old_set||jsonb_build_object('setType',kind,'set_type',CASE kind WHEN 'warm-up' THEN 'W'
          WHEN 'drop set' THEN 'D' WHEN 'failure' THEN 'F' ELSE NULL END,'setOrder',set_index,
          'prescriptionType',CASE WHEN prescription.target_duration_seconds IS NULL THEN 'reps' ELSE 'time' END,
          'targetReps',prescription.target_reps,'targetRepsMax',prescription.target_reps_max,
          'repsText',prescription.target_reps::text||CASE WHEN prescription.target_reps_max IS NOT NULL THEN '-'||prescription.target_reps_max::text ELSE '' END,
          'targetWeightKg',prescription.target_weight_kg,'weightText',CASE WHEN prescription.target_weight_kg>0 THEN prescription.target_weight_kg::numeric::text||'kg' ELSE '' END,'timeText','',
          'targetRpe',CASE WHEN prescription.target_rir IS NULL THEN prescription.target_rpe ELSE NULL END,'targetRir',prescription.target_rir,
          'targetDurationSeconds',prescription.target_duration_seconds);
        IF kind='warm-up' THEN warmups:=warmups||jsonb_build_array(new_set); ELSE working:=working||jsonb_build_array(new_set); END IF;
        set_index:=set_index+1;
      END LOOP;
      SELECT value INTO loaded_set FROM jsonb_array_elements(working)
        WHERE value->>'targetDurationSeconds' IS NULL AND (value->>'targetWeightKg')::numeric>0
        ORDER BY (value->>'setOrder')::integer LIMIT 1;
      SELECT value INTO effort_set FROM jsonb_array_elements(working)
        WHERE value->>'targetDurationSeconds' IS NULL AND (value->>'targetRir' IS NOT NULL OR value->>'targetRpe' IS NOT NULL)
        ORDER BY (value->>'setOrder')::integer LIMIT 1;
      exercises:=exercises||jsonb_build_array(coalesce(old_exercise,'{}')||jsonb_build_object(
        'id',exercise.sync_id::text,'orderIndex',exercise_index,'exerciseRef',ref,'exerciseSnapshot',metadata,
        'restSeconds',coalesce(exercise.rest_timer_seconds,90),'warmupRestSeconds',coalesce(exercise.warmup_rest_timer_seconds,90),
        'notes',coalesce(exercise.notes,''),'warmupSets',warmups,'workingSets',working,
        'loadPrescription',jsonb_build_object('type',CASE WHEN loaded_set IS NULL THEN 'open' ELSE 'weight_kg' END,
          'value',coalesce(loaded_set->'targetWeightKg','null'::jsonb)),
        'effortTarget',jsonb_build_object('type',CASE WHEN effort_set->>'targetRir' IS NOT NULL THEN 'rir'
          WHEN effort_set->>'targetRpe' IS NOT NULL THEN 'rpe' ELSE 'open' END,
          'value',coalesce(nullif(effort_set->'targetRir','null'::jsonb),nullif(effort_set->'targetRpe','null'::jsonb),'null'::jsonb))));
      exercise_index:=exercise_index+1;
    END LOOP;
    block_count:=jsonb_array_length(snapshot#>'{content,blocks}');
    FOR block_index IN 0..block_count-1 LOOP
      block:=snapshot#>'{content,blocks}'->block_index;
      take:=CASE WHEN block_index=block_count-1 THEN jsonb_array_length(exercises)-consumed
        ELSE least(jsonb_array_length(block->'exercises'),greatest(jsonb_array_length(exercises)-consumed,0)) END;
      SELECT coalesce(jsonb_agg(value ORDER BY n),'[]') INTO block_exercises
        FROM jsonb_array_elements(exercises) WITH ORDINALITY e(value,n) WHERE n>consumed AND n<=consumed+take;
      blocks:=blocks||jsonb_build_array(block||jsonb_build_object('exercises',block_exercises));
      consumed:=consumed+take;
    END LOOP;
    IF block_count=0 THEN blocks:=jsonb_build_array(jsonb_build_object('id','main','orderIndex',0,'label','Main Block','exercises',exercises)); END IF;
    snapshot:=jsonb_set(snapshot,'{content}',jsonb_build_object('blocks',blocks));
  END IF;
  -- Only editable plan definitions are updated. Existing workout execution
  -- start_snapshot/execution_data and completed history are never modified.
  UPDATE public.planned_workouts SET session_snapshot=snapshot,materialization_hash=NULL WHERE user_id=p_user AND id=p_plan;
  UPDATE public.plan_sessions SET session_snapshot=snapshot,is_detached=true,
    detached_from_template_at=coalesce(detached_from_template_at,clock_timestamp()),
    detached_from_template_version_id=(snapshot#>>'{provenance,detachedFromTemplateVersionId}')::uuid,
    relative_day=coalesce(v_relative_day,public.plan_sessions.relative_day),
    week_index=CASE WHEN v_relative_day IS NULL THEN week_index ELSE (v_relative_day-1)/7+1 END,
    scheduled_label=CASE WHEN v_relative_day IS NULL THEN scheduled_label ELSE plan.scheduled_date::text END,updated_at=now()
    WHERE id=plan.plan_session_id AND plan_id IN (SELECT id FROM public.training_programs WHERE user_id=p_user);
END; $function$;

CREATE OR REPLACE FUNCTION private.web_builder_materialize(p_owner uuid, p_plan_session bigint, p_row jsonb, p_identity uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE previous public.planned_workouts%ROWTYPE; workout_value public.planned_workouts%ROWTYPE;
  exercise public.planned_workout_exercises%ROWTYPE; set_row public.planned_workout_sets%ROWTYPE;
  step public.planned_workout_steps%ROWTYPE; item jsonb; set_item jsonb;
  workout_id bigint; exercise_id bigint; old_id bigint; action text; digest text:=md5(p_row::text);
  exercise_number integer:=0; set_number integer; step_number integer:=0;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.plan_sessions s JOIN public.training_programs p ON p.id=s.plan_id
    WHERE s.id=p_plan_session AND p.id=(p_row->>'program_id')::bigint AND p.user_id=p_owner) THEN
    RAISE EXCEPTION 'Plan session not owned.' USING ERRCODE='42501'; END IF;
  PERFORM private.web_builder_validate_snapshot(p_owner,p_row->'session_snapshot');
  SELECT * INTO previous FROM public.planned_workouts
    WHERE plan_session_id=p_plan_session AND user_id=p_owner AND is_current FOR UPDATE;
  IF FOUND AND previous.materialization_hash=digest THEN
    RETURN jsonb_build_object('id',previous.id,'action','unchanged'); END IF;
  IF FOUND AND p_identity IS NOT NULL THEN RAISE EXCEPTION 'A derived plan identity is only for new plans.' USING ERRCODE='22023'; END IF;
  workout_value:=jsonb_populate_record(NULL::public.planned_workouts,p_row);
  IF previous.id IS NOT NULL AND (previous.is_completed OR previous.completed_workout_id IS NOT NULL
    OR previous.completed_health_activity_id IS NOT NULL
    OR EXISTS(SELECT 1 FROM public.workout_sessions WHERE planned_workout_id=previous.id)) THEN
    old_id:=previous.id;
    UPDATE public.planned_workouts SET is_current=false,superseded_at=clock_timestamp() WHERE id=old_id;
    previous.id:=NULL;
  END IF;
  IF previous.id IS NULL THEN
    INSERT INTO public.planned_workouts(user_id,program_id,name,workout_type,scheduled_date,day_of_week,
      sort_order,duration_minutes,notes,target_hr_zone,plan_session_id,builder_session_type_key,builder_session_type_label,
      source_template_id,source_template_version_id,session_snapshot,materialization_hash,is_current,sync_id)
    VALUES(p_owner,workout_value.program_id,workout_value.name,workout_value.workout_type,workout_value.scheduled_date,workout_value.day_of_week,
      workout_value.sort_order,workout_value.duration_minutes,workout_value.notes,workout_value.target_hr_zone,p_plan_session,workout_value.builder_session_type_key,workout_value.builder_session_type_label,
      workout_value.source_template_id,workout_value.source_template_version_id,workout_value.session_snapshot,digest,true,
      coalesce(p_identity,gen_random_uuid())) RETURNING id INTO workout_id;
    action:=CASE WHEN old_id IS NULL THEN 'inserted' ELSE 'superseded' END;
    IF old_id IS NOT NULL THEN UPDATE public.planned_workouts SET superseded_by_planned_workout_id=workout_id WHERE id=old_id; END IF;
  ELSE
    workout_id:=previous.id; action:='updated';
    UPDATE public.planned_workouts SET name=workout_value.name,workout_type=workout_value.workout_type,
      scheduled_date=workout_value.scheduled_date,day_of_week=workout_value.day_of_week,sort_order=workout_value.sort_order,
      duration_minutes=workout_value.duration_minutes,notes=workout_value.notes,target_hr_zone=workout_value.target_hr_zone,
      builder_session_type_key=workout_value.builder_session_type_key,builder_session_type_label=workout_value.builder_session_type_label,
      source_template_id=workout_value.source_template_id,source_template_version_id=workout_value.source_template_version_id,
      session_snapshot=workout_value.session_snapshot,materialization_hash=digest WHERE id=workout_id AND user_id=p_owner;
    DELETE FROM public.planned_workout_steps WHERE planned_workout_id=workout_id;
    DELETE FROM public.planned_workout_sets WHERE planned_workout_exercise_id IN
      (SELECT id FROM public.planned_workout_exercises WHERE planned_workout_id=workout_id);
    DELETE FROM public.planned_workout_exercises WHERE planned_workout_id=workout_id;
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(coalesce(p_row->'steps','[]')) LOOP
    step:=jsonb_populate_record(NULL::public.planned_workout_steps,item);
    step_number:=step_number+1;
    INSERT INTO public.planned_workout_steps(user_id,planned_workout_id,step_order,step_type,duration_type,duration_value,distance_unit,
      target_type,target_value,target_low,target_high,repeat_count,repeat_group,description,notes,sync_id)
    VALUES(p_owner,workout_id,step.step_order,step.step_type,step.duration_type,step.duration_value,step.distance_unit,
      step.target_type,step.target_value,step.target_low,step.target_high,step.repeat_count,step.repeat_group,step.description,step.notes,
      coalesce(private.saker_change_derived_uuid(p_identity,'step:'||step_number),gen_random_uuid()));
  END LOOP;
  FOR item IN SELECT value FROM jsonb_array_elements(coalesce(p_row->'exercises','[]')) LOOP
    exercise:=jsonb_populate_record(NULL::public.planned_workout_exercises,item);
    exercise_number:=exercise_number+1; set_number:=0;
    INSERT INTO public.planned_workout_exercises(user_id,planned_workout_id,exercise_id,user_exercise_id,exercise_name,order_index,
      target_sets,target_reps,rest_timer_seconds,warmup_rest_timer_seconds,notes,sync_id)
    VALUES(p_owner,workout_id,exercise.exercise_id,exercise.user_exercise_id,exercise.exercise_name,exercise.order_index,
      exercise.target_sets,exercise.target_reps,exercise.rest_timer_seconds,exercise.warmup_rest_timer_seconds,exercise.notes,
      coalesce(private.saker_change_derived_uuid(p_identity,'exercise:'||exercise_number),gen_random_uuid())) RETURNING id INTO exercise_id;
    FOR set_item IN SELECT value FROM jsonb_array_elements(coalesce(item->'sets','[]')) LOOP
      set_row:=jsonb_populate_record(NULL::public.planned_workout_sets,set_item);
      set_number:=set_number+1;
      INSERT INTO public.planned_workout_sets(planned_workout_exercise_id,set_number,target_reps,target_weight_kg,target_rpe,target_rir,target_duration_seconds,set_type,target_reps_max,sync_id)
      VALUES(exercise_id,set_row.set_number,set_row.target_reps,set_row.target_weight_kg,set_row.target_rpe,set_row.target_rir,set_row.target_duration_seconds,set_row.set_type,
        private.saker_rep_max(set_row.target_reps,set_row.target_reps_max),
        coalesce(private.saker_change_derived_uuid(p_identity,'exercise:'||exercise_number||':set:'||set_number),gen_random_uuid()));
    END LOOP;
  END LOOP;
  RETURN jsonb_build_object('id',workout_id,'action',action);
END; $function$;

CREATE OR REPLACE FUNCTION private.saker_change_routine_exercises(p_user uuid, p_operation uuid, p_items jsonb, p_existing jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE item jsonb; i bigint; s jsonb; j bigint; prior jsonb; prior_set jsonb; ex jsonb; st jsonb; sets jsonb;
  out jsonb:='[]'; seen uuid[]:='{}';
  ex_keys text[]:=ARRAY['id','exercise_name','equipment','exercise_id','user_exercise_id','order','rest_timer_seconds','warmup_rest_timer_seconds','target_sets','target_reps','notes'];
  set_keys text[]:=ARRAY['id','set_number','target_reps','target_weight_kg','target_rpe','set_type','target_reps_max'];
BEGIN
  -- Without a new list the existing children stay exactly as they are.
  IF p_items IS NULL THEN
    RETURN coalesce((SELECT jsonb_agg((SELECT jsonb_object_agg(key,value) FROM jsonb_each(x) WHERE key=ANY(ex_keys))||jsonb_build_object('sets',
      (SELECT coalesce(jsonb_agg((SELECT jsonb_object_agg(key,value) FROM jsonb_each(y) WHERE key=ANY(set_keys)) ORDER BY o),'[]')
        FROM jsonb_array_elements(coalesce(x->'sets','[]')) WITH ORDINALITY t(y,o))) ORDER BY n)
      FROM jsonb_array_elements(coalesce(p_existing,'[]')) WITH ORDINALITY u(x,n)),'[]');
  END IF;
  IF jsonb_typeof(p_items)<>'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'A routine needs 1 to 50 exercises.' USING ERRCODE='22023'; END IF;
  FOR item,i IN SELECT value,ordinality FROM jsonb_array_elements(p_items) WITH ORDINALITY LOOP
    PERFORM private.saker_nutrition_fields(item,'{"id":"uuid","exercise_id":"uuid","custom_exercise_id":"uuid","rest_seconds":"nonnegative",
      "warmup_rest_seconds":"nonnegative","notes":"string","sets":"array"}',ARRAY['sets']);
    IF length(item->>'notes')>2000 OR (item->>'rest_seconds')::numeric>3600 OR (item->>'warmup_rest_seconds')::numeric>3600
      OR jsonb_array_length(item->'sets') NOT BETWEEN 1 AND 50 THEN
      RAISE EXCEPTION 'Invalid routine exercise.' USING ERRCODE='22023'; END IF;
    prior:=NULL;
    IF item ? 'id' THEN
      SELECT value INTO prior FROM jsonb_array_elements(p_existing) WHERE value->>'id'=item->>'id';
      IF prior IS NULL OR (item->>'id')::uuid=ANY(seen) THEN RAISE EXCEPTION 'Unknown or repeated exercise id.' USING ERRCODE='22023'; END IF;
      seen:=seen||(item->>'id')::uuid;
      SELECT jsonb_object_agg(key,value) INTO ex FROM jsonb_each(prior) WHERE key=ANY(ex_keys);
    ELSE
      ex:=jsonb_build_object('id',private.saker_change_child_id(p_operation,'exercise:'||i));
    END IF;
    IF item ?| ARRAY['exercise_id','custom_exercise_id'] OR prior IS NULL THEN
      ex:=(ex-ARRAY['exercise_id','user_exercise_id'])||(private.saker_change_exercise_ref(p_user,item)-ARRAY['variation','position','grip']);
    END IF;
    ex:=jsonb_build_object('exercise_name','','equipment','','rest_timer_seconds',90,'warmup_rest_timer_seconds',60,'target_reps',10,'notes','')||ex
      ||jsonb_build_object('order',i-1,'target_sets',jsonb_array_length(item->'sets'));
    IF item ? 'rest_seconds' THEN ex:=ex||jsonb_build_object('rest_timer_seconds',item->'rest_seconds'); END IF;
    IF item ? 'warmup_rest_seconds' THEN ex:=ex||jsonb_build_object('warmup_rest_timer_seconds',item->'warmup_rest_seconds'); END IF;
    IF item ? 'notes' THEN ex:=ex||jsonb_build_object('notes',item->'notes'); END IF;
    sets:='[]';
    FOR s,j IN SELECT value,ordinality FROM jsonb_array_elements(item->'sets') WITH ORDINALITY LOOP
      PERFORM private.saker_nutrition_fields(s,'{"id":"uuid","target_reps":"nonnegative","target_weight_kg":"number","target_rpe":"number?","set_type":"string?","target_reps_max":"integer?"}','{}');
      IF (s->>'target_reps')::numeric>10000 OR (s->>'target_weight_kg')::numeric NOT BETWEEN 0 AND 2000
        OR (s->>'target_rpe')::numeric NOT BETWEEN 1 AND 10 OR (s->>'set_type') NOT IN ('working','warmup','drop','failure') THEN
        RAISE EXCEPTION 'Invalid routine set.' USING ERRCODE='22023'; END IF;
      prior_set:=NULL;
      IF s ? 'id' THEN
        SELECT value INTO prior_set FROM jsonb_array_elements(coalesce(prior->'sets','[]')) WHERE value->>'id'=s->>'id';
        IF prior_set IS NULL OR (s->>'id')::uuid=ANY(seen) THEN RAISE EXCEPTION 'Unknown or repeated set id.' USING ERRCODE='22023'; END IF;
        seen:=seen||(s->>'id')::uuid;
        SELECT jsonb_object_agg(key,value) INTO st FROM jsonb_each(prior_set) WHERE key=ANY(set_keys);
      ELSE
        st:=jsonb_build_object('id',private.saker_change_child_id(p_operation,'set:'||i||':'||j),'target_reps',coalesce(ex->'target_reps','10'),'target_weight_kg',0);
      END IF;
      st:=st||jsonb_build_object('set_number',j);
      IF s ? 'target_reps' THEN st:=st||jsonb_build_object('target_reps',s->'target_reps'); END IF;
      IF s ? 'target_reps_max' THEN st:=(st-'target_reps_max')||jsonb_strip_nulls(jsonb_build_object('target_reps_max',s->'target_reps_max')); END IF;
      IF s ? 'target_weight_kg' THEN st:=st||jsonb_build_object('target_weight_kg',s->'target_weight_kg'); END IF;
      IF s ? 'target_rpe' THEN st:=(st-'target_rpe')||jsonb_strip_nulls(jsonb_build_object('target_rpe',s->'target_rpe')); END IF;
      IF s ? 'set_type' THEN
        st:=(st-'set_type')||CASE s->>'set_type' WHEN 'warmup' THEN '{"set_type":"W"}' WHEN 'drop' THEN '{"set_type":"D"}'
          WHEN 'failure' THEN '{"set_type":"F"}' ELSE '{}' END::jsonb;
      END IF;
      sets:=sets||jsonb_build_array(st);
    END LOOP;
    -- The exercise-level rep target mirrors its first set, as the app shows it.
    out:=out||jsonb_build_array(ex||jsonb_build_object('target_reps',sets#>'{0,target_reps}','sets',sets));
  END LOOP;
  RETURN out;
END; $function$;

CREATE OR REPLACE FUNCTION private.saker_change_plan_edit(p_user uuid, p_change jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
AS $function$
DECLARE entity uuid:=(p_change->>'entity_id')::uuid; base bigint:=(p_change->>'expected_version')::bigint;
  payload jsonb:=p_change->'payload'; seed uuid:=(p_change->>'operation_id')::uuid;
  a jsonb; e jsonb; s jsonb; action jsonb; actions jsonb:='[]'; exercises jsonb; sets jsonb; effects jsonb:='[]';
  position integer:=0; ei integer; si integer; id uuid; version jsonb; op jsonb; result jsonb; label text;
  before jsonb:='[]'; after jsonb:='[]'; programs jsonb:='[]'; program uuid; program_version bigint; ids uuid[]:='{}';
BEGIN
  PERFORM private.saker_nutrition_fields(payload,'{"actions":"array"}',ARRAY['actions']);
  IF jsonb_array_length(payload->'actions') NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'A plan edit has 1 to 20 actions.' USING ERRCODE='22023'; END IF;
  FOR a IN SELECT value FROM jsonb_array_elements(payload->'actions') WITH ORDINALITY ORDER BY ordinality LOOP
    PERFORM private.saker_nutrition_fields(a,'{"action":"string","id":"uuid?","expected_version":"base?","scheduled_date":"date?","workout":"object?","exercises":"array?"}',ARRAY['action']);
    id:=coalesce((a->>'id')::uuid,CASE WHEN position=0 THEN entity WHEN a->>'action'='add' THEN private.saker_change_derived_uuid(seed,'action:'||position) END);
    version:=coalesce(a->'expected_version',CASE WHEN a->>'action'='add' THEN '0'::jsonb WHEN position=0 THEN to_jsonb(base) END);
    IF id IS NULL OR version IS NULL OR (position=0 AND (id<>entity OR version<>to_jsonb(base))) THEN
      RAISE EXCEPTION 'The first plan action is the change target; others need their id and version.' USING ERRCODE='22023'; END IF;
    action:=jsonb_build_object('action',a->'action','id',id,'expected_version',version);
    CASE a->>'action'
      WHEN 'move' THEN action:=action||jsonb_build_object('scheduled_date',a->'scheduled_date');
      WHEN 'add' THEN action:=action||jsonb_build_object('workout','{"program_id":null}'::jsonb||coalesce(a->'workout','{}'));
      WHEN 'update' THEN action:=action||jsonb_build_object('workout',coalesce(a->'workout','{}'));
      WHEN 'remove','replace_exercises' THEN NULL;
      ELSE RAISE EXCEPTION 'Unsupported plan action.' USING ERRCODE='22023';
    END CASE;
    IF a ? 'exercises' OR a->>'action' IN ('add','replace_exercises') THEN
      exercises:='[]'; ei:=0;
      FOR e IN SELECT value FROM jsonb_array_elements(coalesce(a->'exercises','[]')) WITH ORDINALITY ORDER BY ordinality LOOP
        PERFORM private.saker_nutrition_fields(e,'{"id":"uuid?","catalog_exercise_id":"uuid?","custom_exercise_id":"uuid?",
          "rest_seconds":"integer?","warmup_rest_seconds":"integer?","notes":"string?","sets":"array"}',ARRAY['sets']);
        label:=coalesce((SELECT x.canonical_name FROM public.exercises x WHERE x.id=(e->>'catalog_exercise_id')::uuid),
          (SELECT x.canonical_name FROM public.user_exercises x WHERE x.user_id=p_user AND x.id=(e->>'custom_exercise_id')::uuid));
        sets:='[]'; si:=0;
        FOR s IN SELECT value FROM jsonb_array_elements(e->'sets') WITH ORDINALITY ORDER BY ordinality LOOP
          PERFORM private.saker_nutrition_fields(s,'{"id":"uuid?","set_number":"integer?","target_reps":"integer?","target_weight_kg":"number?",
            "target_rpe":"number?","set_type":"string?","target_duration_seconds":"integer?","target_reps_max":"integer?"}','{}');
          sets:=sets||jsonb_build_array(jsonb_build_object(
            'id',coalesce(s->'id',to_jsonb(private.saker_change_derived_uuid(seed,format('action:%s:exercise:%s:set:%s',position,ei,si)))),
            'set_number',coalesce(s->'set_number',to_jsonb(si+1)),'target_reps',coalesce(s->'target_reps','0'::jsonb),
            'target_weight_kg',s->'target_weight_kg','target_rpe',s->'target_rpe','set_type',s->'set_type',
            'target_duration_seconds',s->'target_duration_seconds','target_reps_max',s->'target_reps_max'));
          si:=si+1;
        END LOOP;
        exercises:=exercises||jsonb_build_array(jsonb_build_object(
          'id',coalesce(e->'id',to_jsonb(private.saker_change_derived_uuid(seed,format('action:%s:exercise:%s',position,ei)))),
          'catalog_exercise_id',e->'catalog_exercise_id','custom_exercise_id',e->'custom_exercise_id','name',label,
          'rest_seconds',e->'rest_seconds','warmup_rest_seconds',e->'warmup_rest_seconds','notes',e->'notes','sets',sets));
        ei:=ei+1;
      END LOOP;
      action:=action||jsonb_build_object('exercises',exercises);
    END IF;
    actions:=actions||jsonb_build_array(action);
    effects:=effects||jsonb_build_array(jsonb_build_object('entity_type','planned_workout','entity_id',id,
      'base_version',version,'change_type',CASE WHEN a->>'action'='remove' THEN 'delete' ELSE 'upsert' END));
    before:=before||jsonb_build_array(private.saker_change_planned_view(p_user,id));
    ids:=ids||id;
    program:=coalesce((action#>>'{workout,program_id}')::uuid,(private.saker_builder_detail(p_user,id)->>'program_id')::uuid);
    IF program IS NOT NULL AND NOT programs @> jsonb_build_array(jsonb_build_object('id',program)) THEN
      SELECT server_version INTO program_version FROM private.sync_entities WHERE user_id=p_user AND domain='planner'
        AND entity_type='training_program' AND entity_id=program AND change_type='upsert';
      IF NOT FOUND THEN RETURN '{"status":"rejected","code":"invalid_reference"}'::jsonb; END IF;
      programs:=programs||jsonb_build_array(jsonb_build_object('id',program,'version',program_version));
    END IF;
    position:=position+1;
  END LOOP;
  op:=jsonb_build_object('operation_id',p_change->'operation_id','entity_type','planned_workout','entity_id',entity,
    'command','edit_builder_plan','base_version',base,'payload_version',1,
    'payload',jsonb_build_object('actions',actions,'expected_effects',effects));
  result:=private.saker_planner_execute(p_user,op);
  IF result->>'operation_status'='applied' THEN
    SELECT jsonb_agg(private.saker_change_planned_view(p_user,x) ORDER BY o) INTO after FROM unnest(ids) WITH ORDINALITY u(x,o);
  END IF;
  -- Program versions are part of the reviewed outcome: a program edited after
  -- the preview changes the digest, as a Builder review's guard would refuse.
  RETURN private.saker_change_planner_outcome('planned_workout',entity,jsonb_build_object('operation',op,'result',result),
    jsonb_build_object('workouts',before),jsonb_build_object('workouts',after,'programs',programs));
END; $function$;

CREATE OR REPLACE FUNCTION private.saker_change_program_view(p_user uuid, p_id uuid, p_sessions boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT jsonb_build_object('id',p.sync_id,'version',e.server_version,'name',p.name,'description',p.description,
    'start_date',p.start_date,'phases',p.phase_schedule,'current_phase',p.current_phase,'active',p.is_active)
    ||CASE WHEN p_sessions THEN jsonb_build_object(
      'sessions',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',w.sync_id,'scheduled_date',w.scheduled_date,'name',w.name,
          'workout_type',w.workout_type,'duration_minutes',w.duration_minutes,'notes',w.notes,'target_hr_zone',w.target_hr_zone,
          'exercises',(SELECT coalesce(jsonb_agg(jsonb_build_object('name',x.exercise_name,'catalog_exercise_id',x.exercise_id,
              'custom_exercise_id',x.user_exercise_id,'rest_seconds',x.rest_timer_seconds,'notes',x.notes,
              'sets',(SELECT coalesce(jsonb_agg(jsonb_build_object('reps',s.target_reps,'reps_max',s.target_reps_max,'weight_kg',s.target_weight_kg,'rpe',s.target_rpe,
                  'rir',s.target_rir,'duration_seconds',s.target_duration_seconds,'type',s.set_type) ORDER BY s.set_number,s.sync_id),'[]')
                FROM public.planned_workout_sets s WHERE s.planned_workout_exercise_id=x.id)) ORDER BY x.order_index,x.sync_id),'[]')
            FROM public.planned_workout_exercises x WHERE x.planned_workout_id=w.id),
          'steps',(SELECT coalesce(jsonb_agg(jsonb_build_object('type',t.step_type,'duration_type',t.duration_type,'duration_value',t.duration_value,
              'distance_unit',t.distance_unit,'target_type',t.target_type,'target_value',t.target_value,'description',t.description)
              ORDER BY t.step_order,t.sync_id),'[]')
            FROM public.planned_workout_steps t WHERE t.planned_workout_id=w.id))
          ORDER BY w.scheduled_date,w.sort_order,w.sync_id),'[]')
        FROM public.planned_workouts w WHERE w.user_id=p_user AND w.program_id=p.id AND w.is_current),
      'nutrition_targets',CASE WHEN p.is_active THEN (SELECT jsonb_agg(jsonb_build_object('calorie_target',t.calorie_target,'protein_g',t.protein_g,
          'carbs_g',t.carbs_g,'fat_g',t.fat_g) ORDER BY t.day_index)
        FROM public.nutrition_goal_targets t JOIN public.nutrition_goal_plans g ON g.id=t.plan_id
        WHERE g.user_id=p_user AND t.user_id=p_user AND g.is_active AND g.mode IN ('builder_static','builder_dynamic')) END)
    ELSE '{}'::jsonb END
  FROM public.training_programs p LEFT JOIN private.sync_entities e ON e.user_id=p_user AND e.domain='planner'
    AND e.entity_type='training_program' AND e.entity_id=p.sync_id
  WHERE p.user_id=p_user AND p.sync_id=p_id;
$function$;

CREATE OR REPLACE FUNCTION private.saker_api_project(p_type text, p_record jsonb, p_detail boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
DECLARE d jsonb := p_record->'data'; result jsonb;
BEGIN
  CASE p_type
  WHEN 'weight_entry' THEN
    RETURN jsonb_build_object('id',p_record->'sync_id','weight_kg',p_record->'weight_kg',
      'logged_at',p_record->'logged_at','source',p_record->'log_source');
  WHEN 'workout' THEN
    result := jsonb_build_object('id',p_record->'sync_id','name',d->'name',
      'logged_at',d->'logged_at','workout_date',d->'workout_date',
      'duration_seconds',d->'duration_seconds','completion_status',d->'completion_status');
    IF p_detail THEN
      result := result || jsonb_build_object('notes',d->'notes','exercises',coalesce((
        SELECT jsonb_agg(jsonb_build_object('id',e->'id','name',e->'exercise_name',
          'equipment',e->'equipment','sets',coalesce((
            SELECT jsonb_agg(jsonb_build_object('id',s->'id','set_number',s->'set_number',
              'set_type',s->'set_type','reps',s->'reps','weight_kg',s->'weight_kg',
              'effective_resistance_kg',s->'effective_total_resistance_kg',
              'duration_seconds',s->'time_seconds','distance_m',s->'distance_meters',
              'rpe',s->'rpe','completed',s->'is_completed') ORDER BY n)
            FROM jsonb_array_elements(e->'sets') WITH ORDINALITY AS sets(s,n)
          ),'[]'::jsonb)) ORDER BY n)
        FROM jsonb_array_elements(d->'exercises') WITH ORDINALITY AS exercises(e,n)
      ),'[]'::jsonb));
    END IF;
    RETURN result;
  WHEN 'planned_workout' THEN
    RETURN jsonb_build_object('id',p_record->'sync_id','kind','workout','name',d->'name',
      'scheduled_date',d->'scheduled_date','duration_minutes',d->'duration_minutes',
      'completed',d->'is_completed','skipped',d->'is_skipped',
      'workout_id',d->'completed_workout_id');
  WHEN 'planned_recovery' THEN
    RETURN jsonb_build_object('id',p_record->'sync_id','kind','recovery','name',d->'recovery_type',
      'scheduled_date',d->'scheduled_date','duration_minutes',d->'duration_minutes',
      'completed',d->'is_completed','skipped',false,'workout_id',null);
  WHEN 'recovery_session' THEN
    RETURN jsonb_build_object('id',p_record->'sync_id','type',d->'recovery_type',
      'started_at',d->'started_at','ended_at',d->'ended_at',
      'duration_seconds',d->'duration_seconds','source',d->'source',
      'temperature_celsius',d->'temperature_celsius','notes',d->'notes');
  WHEN 'routine' THEN
    RETURN jsonb_build_object('id',p_record->'sync_id','name',d->'name','folder',d->'folder',
      'exercises',coalesce((
        SELECT jsonb_agg(jsonb_build_object('id',e->'id','name',e->'exercise_name',
          'equipment',e->'equipment','order',e->'order','target_sets',e->'target_sets',
          'target_reps',e->'target_reps','rest_seconds',e->'rest_timer_seconds','notes',e->'notes',
          'sets',coalesce((
            SELECT jsonb_agg(jsonb_build_object('id',s->'id','set_number',s->'set_number',
              'set_type',s->'set_type','target_reps',s->'target_reps','target_reps_max',s->'target_reps_max',
              'target_weight_kg',s->'target_weight_kg','target_rpe',s->'target_rpe') ORDER BY n)
            FROM jsonb_array_elements(e->'sets') WITH ORDINALITY AS sets(s,n)
          ),'[]'::jsonb)) ORDER BY n)
        FROM jsonb_array_elements(d->'exercises') WITH ORDINALITY AS exercises(e,n)
      ),'[]'::jsonb));
  WHEN 'training_program' THEN
    -- Week count follows the app: the sum of whole weeks across schedule phases.
    RETURN jsonb_build_object('id',p_record->'sync_id','name',d->'name',
      'description',nullif(d->>'description',''),'active',d->'is_active',
      'start_date',d->'start_date','current_phase',d->'current_phase',
      'week_count',coalesce((SELECT sum(floor((p->>'weeks')::numeric))::integer
        FROM jsonb_array_elements(CASE jsonb_typeof(d->'phase_schedule') WHEN 'array' THEN d->'phase_schedule' ELSE '[]'::jsonb END) p
        WHERE jsonb_typeof(p->'weeks')='number' AND (p->>'weeks')::numeric BETWEEN 0 AND 520),0));
  WHEN 'food_log' THEN
    -- Stored nutrients are per quantity unit; the DTO reports entry totals,
    -- matching the nutrition summary.
    d := coalesce(d,p_record->'snapshot');
    RETURN jsonb_build_object('id',p_record->'sync_id','name',d->'food_name','brand',d->'brand',
      'logged_at',d->'logged_at','quantity',d->'quantity','quantity_unit',d->'quantity_unit',
      'serving_size_g',d->'serving_size_g','serving_description',d->'serving_description',
      'energy_kcal',to_jsonb((d->>'calories')::numeric*(d->>'quantity')::numeric),
      'protein_g',to_jsonb((d->>'protein_g')::numeric*(d->>'quantity')::numeric),
      'carbs_g',to_jsonb((d->>'carbs_g')::numeric*(d->>'quantity')::numeric),
      'fat_g',to_jsonb((d->>'fat_g')::numeric*(d->>'quantity')::numeric),
      'fiber_g',to_jsonb((d->>'fiber_g')::numeric*(d->>'quantity')::numeric),
      'sugar_g',to_jsonb((d->>'sugar_g')::numeric*(d->>'quantity')::numeric),
      'sodium_g',to_jsonb((d->>'sodium_g')::numeric*(d->>'quantity')::numeric),
      'source',d->'log_source');
  WHEN 'water_entry' THEN
    RETURN jsonb_build_object('id',p_record->'sync_id','amount_ml',p_record->'amount_ml',
      'logged_at',p_record->'logged_at');
  WHEN 'fasting_session' THEN
    d := coalesce(d,p_record->'snapshot');
    RETURN jsonb_build_object('id',p_record->'sync_id','started_at',d->'start_time',
      'ended_at',d->'end_time','target_hours',d->'goal_hours','ended_reason',d->'ended_reason',
      'active',jsonb_typeof(d->'end_time') IS DISTINCT FROM 'string');
  WHEN 'health_summary' THEN
    d := p_record->'snapshot';
    RETURN jsonb_build_object('id',p_record->'sync_id','date',d->'summary_date',
      'steps',d->'steps','sleep_seconds',d->'sleep_seconds','resting_hr',d->'resting_hr',
      'hrv_rmssd',d->'hrv_rmssd','active_kcal',d->'active_calories',
      'total_kcal',d->'total_calories','source',d->'source');
  WHEN 'health_activity' THEN
    d := p_record->'snapshot';
    RETURN jsonb_build_object('id',p_record->'sync_id','type',d->'activity_type','name',d->'name',
      'started_at',d->'start_time','duration_seconds',d->'duration_seconds',
      'distance_m',d->'distance_m','calories',d->'calories','avg_hr',d->'avg_hr',
      'max_hr',d->'max_hr','source',d->'source');
  ELSE RAISE EXCEPTION 'Unsupported resource.' USING ERRCODE='22023';
  END CASE;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_user_shared_routines(target_user_id uuid, lim integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _result JSONB := '[]'::jsonb;
  _r     RECORD;
  _re    RECORD;
  _rs    RECORD;
  _routine_json  JSONB;
  _exercises     JSONB;
  _sets          JSONB;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  -- Check section visibility
  IF NOT _can_see_section(_caller, target_user_id, 'show_routines') THEN
    RETURN '[]'::jsonb;
  END IF;

  FOR _r IN
    SELECT id, name, folder, sort_order, created_at, updated_at
    FROM routines
    WHERE user_id = target_user_id
      AND is_shared = true
    ORDER BY sort_order
    LIMIT GREATEST(1, LEAST(lim, 50))
  LOOP
    _exercises := '[]'::jsonb;

    FOR _re IN
      SELECT id, exercise_name, exercise_id, user_exercise_id,
             order_index, rest_timer_seconds, warmup_rest_timer_seconds,
             target_sets, target_reps, notes
      FROM routine_exercises
      WHERE routine_id = _r.id
      ORDER BY order_index
    LOOP
      _sets := '[]'::jsonb;

      FOR _rs IN
        SELECT set_number, target_reps, target_weight_kg, target_rpe, set_type, target_reps_max
        FROM routine_sets
        WHERE routine_exercise_id = _re.id
        ORDER BY set_number
      LOOP
        _sets := _sets || jsonb_build_object(
          'set_number', _rs.set_number,
          'target_reps', _rs.target_reps,
          'target_weight_kg', CASE WHEN (SELECT v.lifts FROM private.saker_post_viewer_visibility(_caller, target_user_id) AS v)
                                   THEN _rs.target_weight_kg END,
          'target_rpe', _rs.target_rpe,
          'set_type', _rs.set_type
        -- The key only when set, so builds that predate ranges keep parsing the list.
        ) || CASE WHEN _rs.target_reps_max IS NOT NULL
                  THEN jsonb_build_object('target_reps_max', _rs.target_reps_max) ELSE '{}'::jsonb END;
      END LOOP;

      _exercises := _exercises || jsonb_build_object(
        'id', _re.id,
        'exercise_name', _re.exercise_name,
        'exercise_id', _re.exercise_id,
        'user_exercise_id', _re.user_exercise_id,
        'order_index', _re.order_index,
        'rest_timer_seconds', _re.rest_timer_seconds,
        'warmup_rest_timer_seconds', _re.warmup_rest_timer_seconds,
        'target_sets', _re.target_sets,
        'target_reps', _re.target_reps,
        'notes', _re.notes,
        'sets', _sets
      );
    END LOOP;

    _routine_json := jsonb_build_object(
      'id', _r.id,
      'user_id', target_user_id,
      'name', _r.name,
      'folder', _r.folder,
      'sort_order', _r.sort_order,
      'is_shared', true,
      'created_at', _r.created_at,
      'updated_at', _r.updated_at,
      'exercises', _exercises
    );

    _result := _result || _routine_json;
  END LOOP;

  RETURN _result;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_publication_validate_base(p_text text)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE j jsonb; p jsonb; item jsonb; k text; d date; original json; exercise jsonb; prescription jsonb; definition jsonb; authored jsonb := '{}'::jsonb; set_count integer := 0;
BEGIN
  IF p_text IS NULL OR octet_length(p_text) NOT BETWEEN 1 AND 262144 THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  original := p_text::json;
  IF NOT private.saker_publication_unique_json(original) THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  j := original::jsonb;
  IF jsonb_typeof(j) IS DISTINCT FROM 'object' OR
    NOT j ?& ARRAY['publication_version','caption','audience','projection','media'] OR
    j - ARRAY['publication_version','caption','audience','projection','media'] <> '{}'::jsonb OR
    j->'publication_version' IS DISTINCT FROM '1'::jsonb OR
    j->>'audience' NOT IN ('private','followers','public') OR
    jsonb_typeof(j->'audience') IS DISTINCT FROM 'string' OR
    jsonb_typeof(j->'caption') IS DISTINCT FROM 'string' OR length(j->>'caption') > 5000 OR
    translate(j->>'caption',E'\t\n\r','') ~ '[[:cntrl:]]' OR
    jsonb_typeof(j->'media') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  p := j->'projection';
  IF p->>'kind' = 'routine_template' THEN
    IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR
      NOT p ?& ARRAY['schema_version','kind','template_version','exercises'] OR
      p - ARRAY['schema_version','kind','template_version','exercises','title','instructions'] <> '{}'::jsonb OR
      p->'schema_version' IS DISTINCT FROM '1'::jsonb OR p->'template_version' IS DISTINCT FROM '1'::jsonb OR
      jsonb_typeof(p->'exercises') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
    IF jsonb_array_length(p->'exercises') > 100 THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
    IF p ? 'title' AND (jsonb_typeof(p->'title') IS DISTINCT FROM 'string' OR length(p->>'title') > 200 OR btrim(p->>'title') = '' OR p->>'title' ~ '[[:cntrl:]]') THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
    IF p ? 'instructions' AND (jsonb_typeof(p->'instructions') IS DISTINCT FROM 'string' OR length(p->>'instructions') > 5000 OR btrim(p->>'instructions') = '' OR translate(p->>'instructions',E'\t\n\r','') ~ '[[:cntrl:]]') THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
    FOR exercise IN SELECT value FROM jsonb_array_elements(p->'exercises') LOOP
      IF jsonb_typeof(exercise) IS DISTINCT FROM 'object' OR NOT exercise ? 'definition' OR
        exercise - ARRAY['definition','instructions','rest_seconds','warmup_rest_seconds','sets'] <> '{}'::jsonb THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
      definition := exercise->'definition';
      IF jsonb_typeof(definition) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
      IF definition->>'kind' = 'catalog' THEN
        IF NOT definition ?& ARRAY['kind','namespace','key'] OR definition - ARRAY['kind','namespace','key'] <> '{}'::jsonb OR
          jsonb_typeof(definition->'namespace') IS DISTINCT FROM 'string' OR length(definition->>'namespace') > 1024 OR
          definition->>'namespace' !~ '^https://([a-z0-9][a-z0-9.-]*|\[[0-9a-f:]+\])/catalog/exercises$' OR
          jsonb_typeof(definition->'key') IS DISTINCT FROM 'string' OR definition->>'key' !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
      ELSIF definition->>'kind' = 'authored' THEN
        IF NOT definition ?& ARRAY['kind','reference','label'] OR definition - ARRAY['kind','reference','label'] <> '{}'::jsonb OR
          jsonb_typeof(definition->'reference') IS DISTINCT FROM 'string' OR definition->>'reference' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' OR
          jsonb_typeof(definition->'label') IS DISTINCT FROM 'string' OR length(definition->>'label') > 200 OR btrim(definition->>'label') = '' OR definition->>'label' ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
      ELSE RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
      IF definition->>'kind' = 'authored' THEN
        IF authored ? (definition->>'reference') AND authored->>(definition->>'reference') IS DISTINCT FROM definition->>'label' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
        authored := authored || jsonb_build_object(definition->>'reference',definition->>'label');
      END IF;
      IF exercise ? 'instructions' AND (jsonb_typeof(exercise->'instructions') IS DISTINCT FROM 'string' OR length(exercise->>'instructions') > 2000 OR btrim(exercise->>'instructions') = '' OR translate(exercise->>'instructions',E'\t\n\r','') ~ '[[:cntrl:]]') THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
      IF (exercise ? 'rest_seconds' AND NOT private.saker_publication_number(exercise->'rest_seconds',86400)) OR
         (exercise ? 'warmup_rest_seconds' AND NOT private.saker_publication_number(exercise->'warmup_rest_seconds',86400)) THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
      IF exercise ? 'sets' THEN
        IF jsonb_typeof(exercise->'sets') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
        set_count := set_count + jsonb_array_length(exercise->'sets');
        IF jsonb_array_length(exercise->'sets') > 100 OR set_count > 300 THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
        FOR prescription IN SELECT value FROM jsonb_array_elements(exercise->'sets') LOOP
          IF jsonb_typeof(prescription) IS DISTINCT FROM 'object' OR prescription = '{}'::jsonb OR
            prescription - ARRAY['target_reps','target_weight_kg','target_rpe','set_type','target_reps_max'] <> '{}'::jsonb THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
          IF (prescription ? 'target_reps' AND NOT private.saker_publication_number(prescription->'target_reps',10000)) OR
             (prescription ? 'target_reps_max' AND NOT private.saker_publication_number(prescription->'target_reps_max',10000)) OR
             (prescription ? 'target_weight_kg' AND NOT private.saker_publication_number(prescription->'target_weight_kg',10000,false)) OR
             (prescription ? 'target_rpe' AND NOT private.saker_publication_number(prescription->'target_rpe',10,false)) OR
             (prescription ? 'set_type' AND (jsonb_typeof(prescription->'set_type') IS DISTINCT FROM 'string' OR prescription->>'set_type' NOT IN ('N','W','D','F'))) THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
        END LOOP;
      END IF;
    END LOOP;
  ELSIF p->>'kind' = 'activity_summary' THEN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR
    NOT p ?& ARRAY['schema_version','kind','metrics_version','evidence_class'] OR
    p - ARRAY['schema_version','kind','metrics_version','evidence_class','title','local_date','sport','duration_seconds','distance_meters'] <> '{}'::jsonb OR
    p->'schema_version' IS DISTINCT FROM '1'::jsonb OR
    p->>'metrics_version' IS DISTINCT FROM 'activity-elapsed-distance-v1' OR
    p->>'evidence_class' IS DISTINCT FROM 'self_claimed' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  IF p ? 'title' AND (jsonb_typeof(p->'title') IS DISTINCT FROM 'string' OR length(p->>'title') > 200 OR btrim(p->>'title') = '' OR p->>'title' ~ '[[:cntrl:]]') THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  IF p ? 'local_date' THEN
    IF jsonb_typeof(p->'local_date') IS DISTINCT FROM 'string' OR p->>'local_date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
    d := (p->>'local_date')::date;
    IF to_char(d,'YYYY-MM-DD') <> p->>'local_date' OR p->>'local_date' LIKE '0000-%' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  END IF;
  IF p ? 'sport' AND (jsonb_typeof(p->'sport') IS DISTINCT FROM 'string' OR p->>'sport' !~ '^[a-z][a-z0-9_]{0,39}$') THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  IF (p ? 'duration_seconds' AND NOT private.saker_publication_number(p->'duration_seconds',604800)) OR
    (p ? 'distance_meters' AND NOT private.saker_publication_number(p->'distance_meters',100000000,false))
    THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  ELSE
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR
    NOT p ?& ARRAY['schema_version','kind','metrics_version','evidence_class'] OR
    p - ARRAY['schema_version','kind','metrics_version','evidence_class','title','local_date','sport','working_set_count','duration_seconds','external_load_volume_kg','exercise_references'] <> '{}'::jsonb OR
    p->'schema_version' IS DISTINCT FROM '1'::jsonb OR p->>'kind' IS DISTINCT FROM 'workout_summary' OR
    p->>'metrics_version' IS DISTINCT FROM 'external-load-volume-v1' OR p->>'evidence_class' IS DISTINCT FROM 'self_claimed' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  IF p ? 'title' AND (jsonb_typeof(p->'title') IS DISTINCT FROM 'string' OR length(p->>'title') > 200 OR btrim(p->>'title') = '' OR p->>'title' ~ '[[:cntrl:]]') THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  IF p ? 'local_date' THEN
    IF jsonb_typeof(p->'local_date') IS DISTINCT FROM 'string' OR p->>'local_date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
    d := (p->>'local_date')::date;
    IF to_char(d,'YYYY-MM-DD') <> p->>'local_date' OR p->>'local_date' LIKE '0000-%' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  END IF;
  IF p ? 'sport' AND (jsonb_typeof(p->'sport') IS DISTINCT FROM 'string' OR p->>'sport' !~ '^[a-z][a-z0-9_]{0,39}$') THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  IF (p ? 'working_set_count' AND NOT private.saker_publication_number(p->'working_set_count',100000)) OR
    (p ? 'duration_seconds' AND NOT private.saker_publication_number(p->'duration_seconds',604800)) OR
    (p ? 'external_load_volume_kg' AND NOT private.saker_publication_number(p->'external_load_volume_kg',1000000000000,false)) THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  IF p ? 'exercise_references' THEN
    IF jsonb_typeof(p->'exercise_references') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
    IF jsonb_array_length(p->'exercise_references') > 100 THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(p->'exercise_references') LOOP
      IF jsonb_typeof(item) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
      IF item->>'kind' = 'catalog' THEN
        IF NOT item ?& ARRAY['kind','namespace','key'] OR item - ARRAY['kind','namespace','key'] <> '{}'::jsonb OR
          jsonb_typeof(item->'namespace') IS DISTINCT FROM 'string' OR length(item->>'namespace') > 1024 OR
          item->>'namespace' !~ '^https://([a-z0-9][a-z0-9.-]*|\[[0-9a-f:]+\])/catalog/exercises$' OR
          jsonb_typeof(item->'key') IS DISTINCT FROM 'string' OR item->>'key' !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
      ELSIF item->>'kind' = 'authored' THEN
        IF NOT item ?& ARRAY['kind','reference','label'] OR item - ARRAY['kind','reference','label'] <> '{}'::jsonb OR
          jsonb_typeof(item->'reference') IS DISTINCT FROM 'string' OR item->>'reference' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' OR
          jsonb_typeof(item->'label') IS DISTINCT FROM 'string' OR length(item->>'label') > 200 OR btrim(item->>'label') = '' OR item->>'label' ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
      ELSE RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
    END LOOP;
  END IF;
  END IF;
  IF jsonb_array_length(j->'media') > 10 THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(j->'media') LOOP
    IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR NOT item ?& ARRAY['mime_type','width','height','byte_length','sha256'] OR
      item - ARRAY['mime_type','width','height','byte_length','sha256'] <> '{}'::jsonb OR item->>'mime_type' IS DISTINCT FROM 'image/png' OR
      NOT private.saker_publication_number(item->'width',1200) OR (item->>'width')::numeric < 1 OR
      NOT private.saker_publication_number(item->'height',1200) OR (item->>'height')::numeric < 1 OR
      NOT private.saker_publication_number(item->'byte_length',8388608) OR (item->>'byte_length')::numeric < 1 OR
      jsonb_typeof(item->'sha256') IS DISTINCT FROM 'string' OR item->>'sha256' !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  END LOOP;
  RETURN j;
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023';
END $function$;

CREATE OR REPLACE FUNCTION private.saker_sync_validate_planner_restore(p_operation jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE payload jsonb:=p_operation->'payload'; intent jsonb:=payload->'intent'; effects jsonb:=payload->'effects';
 command text:=p_operation->>'command'; spec jsonb; identity_field text; expected_type text; child jsonb; grandchild jsonb;
BEGIN
 CASE command
 WHEN 'restore_training_program' THEN
  expected_type:='training_program'; identity_field:='program_id';
  spec:='{"program_id":"uuid","name":"label","description":"text?","is_active":"bool","start_date":"date?","current_phase":"text?","phase_schedule":"array?"}';
 WHEN 'restore_planned_recovery' THEN
  expected_type:='planned_recovery'; identity_field:='plan_id';
  spec:='{"plan_id":"uuid","program_id":"uuid?","scheduled_date":"date?","day_of_week":"int?","sort_order":"int","recovery_type":"label","duration_minutes":"int","notes":"text?","is_completed":"bool"}';
 WHEN 'restore_planned_workout' THEN
  expected_type:='planned_workout'; identity_field:='plan_id';
  spec:='{"plan_id":"uuid","program_id":"uuid?","name":"label","workout_type":"label","scheduled_date":"date?","day_of_week":"int?","sort_order":"int","duration_minutes":"int?","notes":"text?","target_distance_m":"num?","target_pace_sec_per_km":"num?","target_hr_zone":"int?","is_completed":"bool","is_skipped":"bool","is_current":"bool","steps":"array","exercises":"array"}';
 ELSE RAISE EXCEPTION 'Unsupported planner command' USING ERRCODE='22023';
 END CASE;
 IF NOT coalesce(private.saker_sync_has_exact_keys(payload,ARRAY['intent','effects']),false)
 OR jsonb_typeof(intent) IS DISTINCT FROM 'object' OR jsonb_typeof(effects) IS DISTINCT FROM 'array'
 OR NOT private.saker_sync_restore_fields_ok(intent,spec) THEN
  RAISE EXCEPTION 'Invalid planner restore payload' USING ERRCODE='22023'; END IF;
 IF jsonb_array_length(effects)<>1
 OR NOT coalesce(private.saker_sync_has_exact_keys(effects->0,ARRAY['entity_type','entity_id','base_version']),false)
 OR effects->0->>'entity_type' IS DISTINCT FROM expected_type
 OR p_operation->>'entity_type' IS DISTINCT FROM expected_type
 OR effects->0->>'entity_id' IS DISTINCT FROM p_operation->>'entity_id'
 OR intent->>identity_field IS DISTINCT FROM p_operation->>'entity_id'
 OR effects->0->'base_version' IS DISTINCT FROM '0'::jsonb
 OR p_operation->'base_version' IS DISTINCT FROM '0'::jsonb THEN
  RAISE EXCEPTION 'Planner restore creates exactly one new identity' USING ERRCODE='22023'; END IF;
 IF command='restore_planned_workout' THEN
  IF jsonb_array_length(intent->'steps')>200 OR jsonb_array_length(intent->'exercises')>200 THEN
   RAISE EXCEPTION 'Invalid planner restore child count' USING ERRCODE='22023'; END IF;
  FOR child IN SELECT value FROM jsonb_array_elements(intent->'steps') LOOP
   IF NOT private.saker_sync_restore_fields_ok(child,'{"step_order":"int","step_type":"label","duration_type":"label","duration_value":"num?","target_type":"label","target_value":"num?","target_low":"num?","target_high":"num?","repeat_count":"int?","repeat_group":"int?","description":"text?","notes":"text?","distance_unit":"label?"}')
   OR NOT EXISTS(SELECT 1 FROM unnest(enum_range(NULL::public.step_type_enum)) e WHERE e::text=child->>'step_type')
   OR NOT EXISTS(SELECT 1 FROM unnest(enum_range(NULL::public.duration_type_enum)) e WHERE e::text=child->>'duration_type')
   OR NOT EXISTS(SELECT 1 FROM unnest(enum_range(NULL::public.target_type_enum)) e WHERE e::text=child->>'target_type') THEN
    RAISE EXCEPTION 'Invalid planner restore step' USING ERRCODE='22023'; END IF;
  END LOOP;
  FOR child IN SELECT value FROM jsonb_array_elements(intent->'exercises') LOOP
   IF NOT private.saker_sync_restore_fields_ok(child,'{"exercise_id":"uuid?","user_exercise_id":"uuid?","exercise_name":"label","order_index":"int","rest_timer_seconds":"int?","warmup_rest_timer_seconds":"int?","target_sets":"int?","target_reps":"int?","notes":"text?","sets":"array"}')
   OR jsonb_array_length(child->'sets')>200 THEN
    RAISE EXCEPTION 'Invalid planner restore exercise' USING ERRCODE='22023'; END IF;
   FOR grandchild IN SELECT value FROM jsonb_array_elements(child->'sets') LOOP
    IF NOT private.saker_sync_restore_fields_ok(grandchild,'{"set_number":"int","target_reps":"int","target_weight_kg":"num?","target_rpe":"num?","set_type":"label?","target_duration_seconds":"int?","target_reps_max":"int?"}') THEN
     RAISE EXCEPTION 'Invalid planner restore set' USING ERRCODE='22023'; END IF;
   END LOOP;
  END LOOP;
 END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_write_planner_restore(p_owner uuid, p_command text, p_intent jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE program bigint; plan bigint; exercise bigint; step jsonb; item jsonb; row_set jsonb;
BEGIN
 IF p_owner IS DISTINCT FROM private.saker_sync_require_caller() THEN
  RAISE EXCEPTION 'Planner caller mismatch' USING ERRCODE='42501'; END IF;
 IF p_intent->>'program_id' IS NOT NULL AND p_command<>'restore_training_program' THEN
  SELECT id INTO program FROM public.training_programs WHERE user_id=p_owner AND sync_id=(p_intent->>'program_id')::uuid;
  IF program IS NULL THEN RAISE EXCEPTION 'Planner reference unavailable' USING ERRCODE='23503'; END IF;
 END IF;
 CASE p_command
 WHEN 'restore_training_program' THEN
  INSERT INTO public.training_programs(user_id,sync_id,name,description,is_active,start_date,current_phase,phase_schedule)
  VALUES(p_owner,(p_intent->>'program_id')::uuid,p_intent->>'name',coalesce(p_intent->>'description',''),(p_intent->>'is_active')::boolean,
   (p_intent->>'start_date')::date,p_intent->>'current_phase',coalesce(nullif(p_intent->'phase_schedule','null'::jsonb),'[]'::jsonb));
 WHEN 'restore_planned_recovery' THEN
  INSERT INTO public.planned_recovery_sessions(user_id,sync_id,program_id,scheduled_date,day_of_week,sort_order,recovery_type,duration_minutes,notes,is_completed)
  VALUES(p_owner,(p_intent->>'plan_id')::uuid,program,(p_intent->>'scheduled_date')::date,(p_intent->>'day_of_week')::smallint,(p_intent->>'sort_order')::integer,
   p_intent->>'recovery_type',(p_intent->>'duration_minutes')::integer,coalesce(p_intent->>'notes',''),(p_intent->>'is_completed')::boolean);
 WHEN 'restore_planned_workout' THEN
  INSERT INTO public.planned_workouts(user_id,sync_id,program_id,name,workout_type,scheduled_date,day_of_week,sort_order,duration_minutes,notes,
   target_distance_m,target_pace_sec_per_km,target_hr_zone,is_completed,is_skipped,is_current)
  VALUES(p_owner,(p_intent->>'plan_id')::uuid,program,p_intent->>'name',p_intent->>'workout_type',(p_intent->>'scheduled_date')::date,(p_intent->>'day_of_week')::smallint,
   (p_intent->>'sort_order')::integer,(p_intent->>'duration_minutes')::integer,coalesce(p_intent->>'notes',''),(p_intent->>'target_distance_m')::double precision,
   (p_intent->>'target_pace_sec_per_km')::double precision,(p_intent->>'target_hr_zone')::smallint,(p_intent->>'is_completed')::boolean,(p_intent->>'is_skipped')::boolean,(p_intent->>'is_current')::boolean)
  RETURNING id INTO plan;
  FOR step IN SELECT value FROM jsonb_array_elements(p_intent->'steps') LOOP
   INSERT INTO public.planned_workout_steps(user_id,planned_workout_id,step_order,step_type,duration_type,duration_value,target_type,target_value,target_low,target_high,repeat_count,repeat_group,description,notes,distance_unit)
   VALUES(p_owner,plan,(step->>'step_order')::integer,(step->>'step_type')::public.step_type_enum,(step->>'duration_type')::public.duration_type_enum,(step->>'duration_value')::numeric,
    (step->>'target_type')::public.target_type_enum,(step->>'target_value')::numeric,(step->>'target_low')::numeric,(step->>'target_high')::numeric,(step->>'repeat_count')::integer,(step->>'repeat_group')::integer,
    step->>'description',step->>'notes',step->>'distance_unit');
  END LOOP;
  FOR item IN SELECT value FROM jsonb_array_elements(p_intent->'exercises') LOOP
   INSERT INTO public.planned_workout_exercises(user_id,planned_workout_id,exercise_id,user_exercise_id,exercise_name,order_index,rest_timer_seconds,warmup_rest_timer_seconds,target_sets,target_reps,notes)
   VALUES(p_owner,plan,(item->>'exercise_id')::uuid,(item->>'user_exercise_id')::uuid,item->>'exercise_name',(item->>'order_index')::integer,(item->>'rest_timer_seconds')::integer,
    (item->>'warmup_rest_timer_seconds')::integer,(item->>'target_sets')::integer,(item->>'target_reps')::integer,coalesce(item->>'notes',''))
   RETURNING id INTO exercise;
   FOR row_set IN SELECT value FROM jsonb_array_elements(item->'sets') LOOP
    INSERT INTO public.planned_workout_sets(planned_workout_exercise_id,set_number,target_reps,target_weight_kg,target_rpe,set_type,target_duration_seconds,target_reps_max)
    VALUES(exercise,(row_set->>'set_number')::integer,(row_set->>'target_reps')::integer,(row_set->>'target_weight_kg')::double precision,(row_set->>'target_rpe')::double precision,row_set->>'set_type',(row_set->>'target_duration_seconds')::integer,
     private.saker_rep_max((row_set->>'target_reps')::integer,(row_set->>'target_reps_max')::integer));
   END LOOP;
  END LOOP;
 END CASE;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_planner_canonical(p_user uuid, p_type text, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE data jsonb;
BEGIN
  CASE p_type

  WHEN 'training_program' THEN SELECT (to_jsonb(t)-ARRAY['id','user_id','sync_id'])||jsonb_build_object('id',t.sync_id,'legacy_id',t.id) INTO data FROM public.training_programs t WHERE t.user_id=p_user AND t.sync_id=p_id;

  WHEN 'planned_workout' THEN SELECT (to_jsonb(t)-ARRAY['id','user_id','sync_id'])||jsonb_build_object('id',t.sync_id,'legacy_id',t.id,'program_id',(SELECT r.sync_id FROM public.training_programs r WHERE r.id=t.program_id AND r.user_id=p_user),'completed_workout_id',(SELECT r.sync_id FROM public.workouts r WHERE r.id=t.completed_workout_id AND r.user_id=p_user),'superseded_by_planned_workout_id',(SELECT r.sync_id FROM public.planned_workouts r WHERE r.id=t.superseded_by_planned_workout_id AND r.user_id=p_user),'planned_workout_steps',coalesce((SELECT jsonb_agg((to_jsonb(s)-ARRAY['id','user_id','sync_id','target_rir'])||jsonb_build_object('id',s.sync_id,'legacy_id',s.id,'planned_workout_id',t.sync_id) ORDER BY s.step_order,s.id) FROM public.planned_workout_steps s WHERE s.planned_workout_id=t.id),'[]'::jsonb),'planned_workout_exercises',coalesce((SELECT jsonb_agg((to_jsonb(e)-ARRAY['id','user_id','sync_id'])||jsonb_build_object('id',e.sync_id,'legacy_id',e.id,'planned_workout_id',t.sync_id,'planned_workout_sets',coalesce((SELECT jsonb_agg((to_jsonb(s)-ARRAY['id','user_id','sync_id','target_rir','target_reps_max'])||jsonb_build_object('id',s.sync_id,'legacy_id',s.id,'planned_workout_exercise_id',e.sync_id)||CASE WHEN s.target_reps_max IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('target_reps_max',s.target_reps_max) END ORDER BY s.set_number,s.id) FROM public.planned_workout_sets s WHERE s.planned_workout_exercise_id=e.id),'[]'::jsonb)) ORDER BY e.order_index,e.id) FROM public.planned_workout_exercises e WHERE e.planned_workout_id=t.id),'[]'::jsonb)) INTO data FROM public.planned_workouts t WHERE t.user_id=p_user AND t.sync_id=p_id;

  WHEN 'planned_recovery' THEN SELECT (to_jsonb(t)-ARRAY['id','user_id','sync_id'])||jsonb_build_object('id',t.sync_id,'legacy_id',t.id,'program_id',(SELECT r.sync_id FROM public.training_programs r WHERE r.id=t.program_id AND r.user_id=p_user)) INTO data FROM public.planned_recovery_sessions t WHERE t.user_id=p_user AND t.sync_id=p_id;

  WHEN 'recovery_session' THEN SELECT (to_jsonb(t)-ARRAY['id','user_id','sync_id'])||jsonb_build_object('id',t.id,'legacy_id',t.id,'planned_recovery_session_id',(SELECT r.sync_id FROM public.planned_recovery_sessions r WHERE r.id=t.planned_recovery_session_id AND r.user_id=p_user)) INTO data FROM public.recovery_sessions t WHERE t.user_id=p_user AND t.id=p_id;

  ELSE RAISE EXCEPTION 'Unknown planner aggregate.' USING ERRCODE='22023';
  END CASE;
  RETURN data;
END;
$function$;
