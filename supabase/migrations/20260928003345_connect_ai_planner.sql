-- Connect AI: official website delegation and reviewed Builder mutations.
-- Disposable local/CI target only. No hosted deployment or OAuth activation.
BEGIN;
CREATE OR REPLACE FUNCTION private.saker_api_read_for_user(
  caller uuid,
  p_resource text, p_from text DEFAULT NULL, p_to text DEFAULT NULL,
  p_after uuid DEFAULT NULL, p_limit integer DEFAULT 50, p_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = '' SET timezone = 'UTC' AS $function$
DECLARE
  domain_name text;
  start_at timestamptz; end_at timestamptz; page jsonb; item jsonb; more_available boolean;
BEGIN
  IF p_resource IS NULL OR p_resource NOT IN ('weight','nutrition','workouts','planner','recovery')
    OR p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'Invalid read request.' USING ERRCODE='22023';
  END IF;
  domain_name := CASE p_resource WHEN 'workouts' THEN 'workout' WHEN 'recovery' THEN 'planner' ELSE p_resource END;
  IF p_id IS NOT NULL THEN
    IF p_resource <> 'workouts' OR p_from IS NOT NULL OR p_to IS NOT NULL OR p_after IS NOT NULL THEN
      RAISE EXCEPTION 'Invalid detail request.' USING ERRCODE='22023';
    END IF;
    SELECT private.saker_api_project(e.entity_type,e.record,true) INTO item
      FROM private.sync_entities e WHERE e.user_id=caller AND e.domain='workout'
      AND e.entity_type='workout' AND e.entity_id=p_id AND e.change_type='upsert';
    RETURN jsonb_build_object('item',item);
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR length(p_from)>40 OR length(p_to)>40
    OR (p_resource='planner' AND (p_from !~ '^\d{4}-\d{2}-\d{2}$' OR p_to !~ '^\d{4}-\d{2}-\d{2}$'))
    OR (p_resource<>'planner' AND (NOT private.saker_sync_is_offset_timestamp(p_from) OR NOT private.saker_sync_is_offset_timestamp(p_to))) THEN
    RAISE EXCEPTION 'Invalid date range.' USING ERRCODE='22023';
  END IF;
  BEGIN
    start_at:=p_from::timestamptz; end_at:=p_to::timestamptz;
  EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
    RAISE EXCEPTION 'Invalid date range.' USING ERRCODE='22023';
  END;
  IF NOT isfinite(start_at) OR NOT isfinite(end_at) OR end_at<=start_at OR end_at-start_at>interval '93 days' THEN
    RAISE EXCEPTION 'Invalid date range.' USING ERRCODE='22023';
  END IF;
  IF p_resource='nutrition' THEN
    IF p_after IS NOT NULL THEN RAISE EXCEPTION 'Invalid summary request.' USING ERRCODE='22023'; END IF;
    -- A bounded summary fails instead of returning a silently truncated total.
    SELECT jsonb_build_object('from',p_from,'to',p_to,'entry_count',count(*),
      'energy_kcal',coalesce(sum((d->>'calories')::numeric*(d->>'quantity')::numeric),0),
      'protein_g',coalesce(sum((d->>'protein_g')::numeric*(d->>'quantity')::numeric),0),
      'carbs_g',coalesce(sum((d->>'carbs_g')::numeric*(d->>'quantity')::numeric),0),
      'fat_g',coalesce(sum((d->>'fat_g')::numeric*(d->>'quantity')::numeric),0)) INTO item
    FROM (SELECT e.record->'data' AS d FROM private.sync_entities e
      WHERE e.user_id=caller AND e.domain='nutrition' AND e.entity_type='food_log' AND e.change_type='upsert'
      AND (e.record->'data'->>'logged_at')::timestamptz>=start_at
      AND (e.record->'data'->>'logged_at')::timestamptz<end_at LIMIT 10001) entries;
    IF (item->>'entry_count')::integer>10000 THEN
      RAISE EXCEPTION 'Reduce the summary date range.' USING ERRCODE='22023';
    END IF;
    RETURN item;
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('key',entity_id,'item',dto) ORDER BY entity_id),'[]'::jsonb) INTO page
  FROM (
    SELECT e.entity_id,private.saker_api_project(e.entity_type,e.record) AS dto
    FROM private.sync_entities e
    WHERE e.user_id=caller AND e.domain=domain_name AND e.change_type='upsert'
      AND (p_after IS NULL OR e.entity_id>p_after)
      AND CASE p_resource
        WHEN 'weight' THEN e.entity_type='weight_entry'
          AND (e.record->>'logged_at')::timestamptz>=start_at AND (e.record->>'logged_at')::timestamptz<end_at
        WHEN 'workouts' THEN e.entity_type='workout'
          AND (e.record->'data'->>'logged_at')::timestamptz>=start_at AND (e.record->'data'->>'logged_at')::timestamptz<end_at
        WHEN 'recovery' THEN e.entity_type='recovery_session'
          AND (e.record->'data'->>'started_at')::timestamptz>=start_at AND (e.record->'data'->>'started_at')::timestamptz<end_at
        WHEN 'planner' THEN e.entity_type IN ('planned_workout','planned_recovery')
          AND (e.record->'data'->>'scheduled_date')::date>=p_from::date
          AND (e.record->'data'->>'scheduled_date')::date<p_to::date
          AND (e.entity_type='planned_recovery' OR (e.record->'data'->>'is_current')::boolean)
          AND ((e.record->'data'->>'program_id') IS NULL OR EXISTS (
            SELECT 1 FROM private.sync_entities program WHERE program.user_id=caller AND program.domain='planner'
            AND program.entity_type='training_program' AND program.change_type='upsert'
            AND program.entity_id=(e.record->'data'->>'program_id')::uuid
            AND (program.record->'data'->>'is_active')::boolean))
        ELSE false END
    ORDER BY e.entity_id LIMIT p_limit+1
  ) candidates;
  -- Count and byte limits both bound a page. Preserve continuation when large
  -- but valid notes make the requested item count exceed the transport budget.
  more_available := jsonb_array_length(page)>p_limit;
  IF more_available THEN page:=page-p_limit; END IF;
  WHILE jsonb_array_length(page)>1 AND octet_length(page::text)>524288 LOOP
    page:=page-(jsonb_array_length(page)-1);
    more_available:=true;
  END LOOP;
  RETURN jsonb_build_object('items',coalesce((SELECT jsonb_agg(value->'item' ORDER BY n)
      FROM jsonb_array_elements(page) WITH ORDINALITY AS x(value,n) WHERE n<=p_limit),'[]'::jsonb),
    'has_more',more_available,
    'next_after',CASE WHEN more_available THEN page->(jsonb_array_length(page)-1)->'key' ELSE NULL END);
END;
$function$;

CREATE OR REPLACE FUNCTION public.saker_api_read(
  p_resource text, p_from text DEFAULT NULL, p_to text DEFAULT NULL,
  p_after uuid DEFAULT NULL,p_limit integer DEFAULT 50,p_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $function$
DECLARE caller uuid:=private.saker_sync_require_caller();
BEGIN
  IF auth.jwt() ? 'client_id' OR auth.jwt() ? 'saker_scopes' THEN
    RAISE EXCEPTION 'Primary session required.' USING ERRCODE='42501';
  END IF;
  RETURN private.saker_api_read_for_user(caller,p_resource,p_from,p_to,p_after,p_limit,p_id);
END; $function$;
-- Pure intent validation is shared by preview and the accepted planner executor.
CREATE FUNCTION private.saker_builder_validate(p_operation jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $function$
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
          OR length(btrim(e->>'name')) NOT BETWEEN 1 AND 200 OR jsonb_array_length(e->'sets')>100
          OR (e->>'id')::uuid=ANY(child_ids) OR (e->>'rest_seconds')::integer<0 OR (e->>'warmup_rest_seconds')::integer<0 THEN
          RAISE EXCEPTION 'Invalid exercise.' USING ERRCODE='22023'; END IF;
        child_ids:=array_append(child_ids,(e->>'id')::uuid);
        FOR s IN SELECT value FROM jsonb_array_elements(e->'sets') LOOP
          rules:='{"id":"uuid","set_number":"integer","target_reps":"integer","target_weight_kg":"number?","target_rpe":"number?","set_type":"string?","target_duration_seconds":"integer?"}';
          PERFORM private.saker_nutrition_fields(s,rules,ARRAY(SELECT jsonb_object_keys(rules)));
          IF (s->>'id')::uuid=ANY(child_ids) OR (s->>'set_number')::integer<1 OR (s->>'target_reps')::integer<0
            OR (s->>'target_weight_kg')::numeric<0 OR (s->>'target_rpe')::numeric NOT BETWEEN 0 AND 10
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

-- Shared move implementation for existing RPC, mobile P9B and semantic actions.
CREATE FUNCTION private.saker_builder_move(p_user uuid,p_ids bigint[],p_date date)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN
  IF p_user IS NULL OR p_date IS NULL OR coalesce(cardinality(p_ids),0)=0
    OR (SELECT count(*) FROM public.planned_workouts WHERE user_id=p_user AND id=ANY(p_ids))<>cardinality(p_ids) THEN
    RAISE EXCEPTION 'Invalid planner move.' USING ERRCODE='42501'; END IF;
  UPDATE public.planned_workouts SET scheduled_date=p_date,updated_at=now() WHERE user_id=p_user AND id=ANY(p_ids);
END; $function$;
CREATE OR REPLACE FUNCTION public.move_planned_workouts_to_date(p_workout_ids bigint[],p_target_date date)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN PERFORM private.saker_builder_move(auth.uid(),p_workout_ids,p_target_date); END; $function$;

CREATE FUNCTION private.saker_builder_write(p_user uuid,p_actions jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE a jsonb; d jsonb; e jsonb; s jsonb; plan public.planned_workouts%ROWTYPE;
  plan_id bigint; exercise_id bigint; program_id bigint; position integer; child_owner bigint;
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
        name=CASE WHEN d?'name' THEN d->>'name' ELSE name END,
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
        SELECT planned_workout_id INTO child_owner FROM public.planned_workout_exercises WHERE sync_id=(e->>'id')::uuid;
        IF FOUND AND child_owner<>plan_id THEN RAISE EXCEPTION 'Exercise unavailable.' USING ERRCODE='42501'; END IF;
        IF NOT FOUND AND NOT private.saker_sync_is_uuid_v7((e->>'id')::uuid) THEN RAISE EXCEPTION 'New exercise ID required.' USING ERRCODE='22023'; END IF;
        INSERT INTO public.planned_workout_exercises(user_id,sync_id,planned_workout_id,exercise_id,user_exercise_id,exercise_name,order_index,
          rest_timer_seconds,warmup_rest_timer_seconds,notes,target_sets,target_reps)
        VALUES(p_user,(e->>'id')::uuid,plan_id,(e->>'catalog_exercise_id')::uuid,(e->>'custom_exercise_id')::uuid,e->>'name',position,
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
          INSERT INTO public.planned_workout_sets(sync_id,planned_workout_exercise_id,set_number,target_reps,target_weight_kg,target_rpe,set_type,target_duration_seconds)
          VALUES((s->>'id')::uuid,exercise_id,(s->>'set_number')::integer,(s->>'target_reps')::integer,(s->>'target_weight_kg')::float8,
            (s->>'target_rpe')::float8,s->>'set_type',(s->>'target_duration_seconds')::integer)
          ON CONFLICT(sync_id) DO UPDATE SET set_number=excluded.set_number,target_reps=excluded.target_reps,target_weight_kg=excluded.target_weight_kg,
            target_rpe=excluded.target_rpe,set_type=excluded.set_type,target_duration_seconds=excluded.target_duration_seconds;
        END LOOP;
        position:=position+1;
      END LOOP;
      -- Even replacing an empty list emits exactly one reviewed aggregate effect.
      UPDATE public.planned_workouts SET updated_at=now() WHERE user_id=p_user AND id=plan_id;
    END IF;
  END LOOP;
END; $function$;

CREATE FUNCTION private.saker_builder_detail(p_user uuid,p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $function$
  SELECT jsonb_build_object('id',p_id,'version',e.server_version,'program_id',d->'program_id',
    'name',d->'name','workout_type',d->'workout_type','scheduled_date',d->'scheduled_date','day_of_week',d->'day_of_week',
    'duration_minutes',d->'duration_minutes','notes',d->'notes','target_distance_m',d->'target_distance_m',
    'target_pace_sec_per_km',d->'target_pace_sec_per_km','target_hr_zone',d->'target_hr_zone',
    'completed',d->'is_completed','current',d->'is_current',
    'exercises',coalesce((SELECT jsonb_agg(jsonb_build_object('id',x->'id','catalog_exercise_id',x->'exercise_id',
      'custom_exercise_id',x->'user_exercise_id','name',x->'exercise_name','rest_seconds',x->'rest_timer_seconds',
      'warmup_rest_seconds',x->'warmup_rest_timer_seconds','notes',x->'notes','sets',coalesce((
        SELECT jsonb_agg(s-ARRAY['legacy_id','planned_workout_exercise_id'] ORDER BY n)
        FROM jsonb_array_elements(x->'planned_workout_sets') WITH ORDINALITY a(s,n)),'[]')) ORDER BY n)
      FROM jsonb_array_elements(d->'planned_workout_exercises') WITH ORDINALITY a(x,n)),'[]'))
  FROM private.sync_entities e CROSS JOIN LATERAL (SELECT e.record->'data' d) data
  WHERE e.user_id=p_user AND e.domain='planner' AND e.entity_type='planned_workout' AND e.entity_id=p_id AND e.change_type='upsert';
$function$;

CREATE OR REPLACE FUNCTION private.saker_planner_validate(p_operation jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE command text:=p_operation->>'command'; kind text:=p_operation->>'entity_type';
  identity text:=p_operation->>'entity_id'; payload jsonb:=p_operation->'payload';
  effects jsonb:=payload->'expected_effects'; item jsonb; session jsonb; rules jsonb;
  primary_type text; primary_id text; ids text[]; exact_ids boolean:=false;
BEGIN
  IF command='edit_builder_plan' THEN
    RETURN private.saker_builder_validate(p_operation);
  END IF;
  IF p_operation->'payload_version' IS DISTINCT FROM '1'::jsonb OR jsonb_typeof(effects) IS DISTINCT FROM 'array'
    OR jsonb_array_length(effects) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'Planner requires bounded version-1 effects.' USING ERRCODE='22023';
  END IF;
  FOR item IN SELECT e FROM jsonb_array_elements(effects) e LOOP
    PERFORM private.saker_nutrition_fields(item,'{"entity_type":"string","entity_id":"uuid","base_version":"base","change_type":"string"}',ARRAY['entity_type','entity_id','base_version','change_type']);
    IF item->>'entity_type' NOT IN ('planned_workout','planned_recovery','recovery_session','workout')
      OR item->>'change_type' NOT IN ('upsert','delete')
      OR (item->>'entity_type'='workout' AND (item->>'change_type'<>'upsert' OR (item->>'base_version')::bigint=0)) THEN
      RAISE EXCEPTION 'Invalid planner effect.' USING ERRCODE='22023';
    END IF;
  END LOOP;
  IF kind NOT IN ('planned_workout','planned_recovery','recovery_session')
    OR (SELECT count(*)<>count(DISTINCT (e->>'entity_type',e->>'entity_id')) FROM jsonb_array_elements(effects) e)
    OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(effects) e WHERE e->>'entity_type'=kind AND e->>'entity_id'=identity AND e->'base_version'=p_operation->'base_version') THEN
    RAISE EXCEPTION 'Planner effect identity mismatch.' USING ERRCODE='22023';
  END IF;
  CASE command
  WHEN 'move_planned_workouts' THEN
    rules:='{"ids":"array","target_date":"date"}'; primary_type:='planned_workout';primary_id:=identity;exact_ids:=true;
  WHEN 'delete_planned_workouts' THEN
    rules:='{"ids":"array"}';primary_type:='planned_workout';primary_id:=identity;
  WHEN 'swap_planned_workouts' THEN
    rules:='{"id_a":"uuid","id_b":"uuid","permanent":"boolean","date_a":"date?","date_b":"date?"}';
    primary_type:='planned_workout';primary_id:=payload->>'id_a';
  WHEN 'set_planned_workout_skipped' THEN
    rules:='{"id":"uuid","skipped":"boolean"}';primary_type:='planned_workout';primary_id:=payload->>'id';
  WHEN 'clear_planned_workout_completion' THEN
    rules:='{"id":"uuid"}';primary_type:='planned_workout';primary_id:=payload->>'id';
  WHEN 'complete_planned_workout' THEN
    rules:='{"requested_id":"uuid","completed_workout_id":"uuid?","health_activity_id":"positive?"}';
    primary_type:='planned_workout';primary_id:=identity;
  WHEN 'set_planned_recovery_completed' THEN
    rules:='{"id":"uuid","completed":"boolean"}';primary_type:='planned_recovery';primary_id:=payload->>'id';
  WHEN 'log_recovery_session' THEN
    rules:='{"session":"object?","planned_recovery_session_id":"uuid?"}';session:=payload->'session';
    IF session='null'::jsonb THEN primary_type:='planned_recovery';primary_id:=payload->>'planned_recovery_session_id';
    ELSE primary_type:='recovery_session';primary_id:=session->>'id'; END IF;
  WHEN 'update_recovery_session' THEN
    rules:='{"id":"uuid","started_at":"timestamp","ended_at":"timestamp","notes":"string?","temperature_celsius":"number?"}';
    primary_type:='recovery_session';primary_id:=payload->>'id';
  WHEN 'delete_recovery_session' THEN
    rules:='{"id":"uuid"}';primary_type:='recovery_session';primary_id:=payload->>'id';
  ELSE RAISE EXCEPTION 'Unsupported planner command.' USING ERRCODE='22023';
  END CASE;
  rules:=rules||'{"expected_effects":"array"}'::jsonb;
  PERFORM private.saker_nutrition_fields(payload,rules,ARRAY(SELECT jsonb_object_keys(rules)));
  IF primary_type IS DISTINCT FROM kind OR primary_id IS DISTINCT FROM identity THEN
    RAISE EXCEPTION 'Planner primary does not match its command.' USING ERRCODE='22023';
  END IF;
  IF payload ? 'ids' THEN
    IF jsonb_array_length(payload->'ids') NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'Invalid planner target list.' USING ERRCODE='22023'; END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(payload->'ids') LOOP
      PERFORM private.saker_nutrition_fields(jsonb_build_object('id',item),'{"id":"uuid"}',ARRAY['id']);
    END LOOP;
    ids:=ARRAY(SELECT jsonb_array_elements_text(payload->'ids'));
    IF cardinality(ids)<>(SELECT count(DISTINCT value) FROM unnest(ids) value) OR NOT identity=ANY(ids)
      OR EXISTS(SELECT 1 FROM unnest(ids) target WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(effects) e
        WHERE e->>'entity_type'='planned_workout' AND e->>'entity_id'=target
          AND e->>'change_type'=CASE WHEN command='delete_planned_workouts' THEN 'delete' ELSE 'upsert' END))
      OR (exact_ids AND jsonb_array_length(effects)<>cardinality(ids)) THEN
      RAISE EXCEPTION 'Planner targets and effects differ.' USING ERRCODE='22023';
    END IF;
    IF command='delete_planned_workouts' AND EXISTS(SELECT 1 FROM jsonb_array_elements(effects) e
      WHERE e->>'entity_type' NOT IN ('planned_workout','workout')
        OR (e->>'entity_type'='planned_workout' AND (e->>'change_type'='delete')<>(e->>'entity_id'=ANY(ids)))) THEN
      RAISE EXCEPTION 'Invalid planner deletion effects.' USING ERRCODE='22023';
    END IF;
  ELSIF command='swap_planned_workouts' THEN
    IF payload->>'id_a'=payload->>'id_b' OR (NOT (payload->>'permanent')::boolean AND (payload->>'date_a' IS NULL OR payload->>'date_b' IS NULL))
      OR jsonb_array_length(effects)<>2 OR EXISTS(SELECT 1 FROM jsonb_array_elements(effects) e WHERE
        e->>'entity_type'<>'planned_workout' OR e->>'entity_id' NOT IN (payload->>'id_a',payload->>'id_b') OR e->>'change_type'<>'upsert') THEN
      RAISE EXCEPTION 'Invalid planner swap effects.' USING ERRCODE='22023';
    END IF;
  ELSIF command IN ('clear_planned_workout_completion','set_planned_workout_skipped','complete_planned_workout') THEN
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(effects) e WHERE e->>'entity_type' NOT IN ('planned_workout','workout') OR e->>'change_type'<>'upsert') THEN
      RAISE EXCEPTION 'Invalid planner completion effects.' USING ERRCODE='22023';
    END IF;
    IF command='complete_planned_workout' THEN
      IF (payload->>'completed_workout_id' IS NOT NULL AND payload->>'health_activity_id' IS NOT NULL)
        OR (SELECT count(*) FROM jsonb_array_elements(effects) e WHERE e->>'entity_type'='workout')<>
          (CASE WHEN payload->>'completed_workout_id' IS NULL THEN 0 ELSE 1 END)
        OR EXISTS(SELECT 1 FROM jsonb_array_elements(effects) e WHERE e->>'entity_type'='workout' AND e->>'entity_id' IS DISTINCT FROM payload->>'completed_workout_id') THEN
        RAISE EXCEPTION 'Invalid completion activity.' USING ERRCODE='22023';
      END IF;
    ELSIF (SELECT count(*) FROM jsonb_array_elements(effects) e WHERE e->>'entity_type'='planned_workout')<>1
      OR (SELECT count(*) FROM jsonb_array_elements(effects) e WHERE e->>'entity_type'='workout')>1
      OR (command='set_planned_workout_skipped' AND payload->'skipped'='false'::jsonb AND jsonb_array_length(effects)<>1) THEN
      RAISE EXCEPTION 'Invalid completion effect count.' USING ERRCODE='22023';
    END IF;
  ELSIF command='set_planned_recovery_completed' OR (command='log_recovery_session' AND session='null'::jsonb) THEN
    IF jsonb_array_length(effects)<>1 OR effects->0->>'change_type'<>'upsert' THEN
      RAISE EXCEPTION 'Invalid recovery plan effect.' USING ERRCODE='22023';
    END IF;
  ELSIF command='log_recovery_session' THEN
    rules:='{"id":"uuid","recovery_type":"string","started_at":"timestamp","ended_at":"timestamp","source":"string","notes":"string?","temperature_celsius":"number?"}';
    PERFORM private.saker_nutrition_fields(session,rules,ARRAY(SELECT jsonb_object_keys(rules)));
    IF NOT private.saker_sync_is_uuid_v7((session->>'id')::uuid)
      OR (session->>'ended_at')::timestamptz<=(session->>'started_at')::timestamptz
      OR session->>'recovery_type' NOT IN ('stretch','foam_roll','sauna','cold_plunge','massage','yoga')
      OR session->>'source' NOT IN ('timer_planned','timer_manual','manual_planned','manual_unscheduled')
      OR jsonb_array_length(effects)<>(CASE WHEN payload->>'planned_recovery_session_id' IS NULL THEN 1 ELSE 2 END)
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(effects) e WHERE e->>'change_type'<>'upsert' OR NOT (
        (e->>'entity_type'='recovery_session' AND e->>'entity_id'=identity AND e->'base_version'='0'::jsonb)
        OR (e->>'entity_type'='planned_recovery' AND e->>'entity_id'=payload->>'planned_recovery_session_id'))) THEN
      RAISE EXCEPTION 'Invalid recovery creation effects.' USING ERRCODE='22023';
    END IF;
  ELSE
    IF command='update_recovery_session' AND (payload->>'ended_at')::timestamptz<=(payload->>'started_at')::timestamptz THEN
      RAISE EXCEPTION 'Recovery interval must be positive.' USING ERRCODE='22023';
    END IF;
    IF (SELECT count(*) FROM jsonb_array_elements(effects) e WHERE e->>'entity_type'='recovery_session')<>1
      OR (SELECT count(*) FROM jsonb_array_elements(effects) e WHERE e->>'entity_type'='planned_recovery')>1
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(effects) e WHERE e->>'entity_type' NOT IN ('recovery_session','planned_recovery')
        OR e->>'change_type'<>CASE WHEN e->>'entity_type'='recovery_session' AND command='delete_recovery_session' THEN 'delete' ELSE 'upsert' END) THEN
      RAISE EXCEPTION 'Invalid recovery edit effects.' USING ERRCODE='22023';
    END IF;
  END IF;
  RETURN effects;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_planner_write(p_user uuid,p_operation jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE payload jsonb:=p_operation->'payload'; command text:=p_operation->>'command';
  identity uuid:=(p_operation->>'entity_id')::uuid; ids bigint[]; legacy_id bigint; second_id bigint;
  workout_id bigint; plan_id bigint; session jsonb:=payload->'session'; reply jsonb;
  planned public.planned_recovery_sessions%ROWTYPE; touched jsonb; effect jsonb; data jsonb;
BEGIN
  IF command<>'edit_builder_plan' AND auth.uid() IS DISTINCT FROM p_user THEN RAISE EXCEPTION 'Planner caller mismatch.' USING ERRCODE='42501'; END IF;
  INSERT INTO private.planner_sync_write_context(transaction_id,user_id) VALUES(pg_current_xact_id(),p_user);
  CASE command
  WHEN 'edit_builder_plan' THEN
    PERFORM private.saker_builder_write(p_user,payload->'actions');
  WHEN 'move_planned_workouts','delete_planned_workouts' THEN
    SELECT array_agg(private.saker_planner_legacy_id(p_user,'planned_workout',value::uuid)) INTO ids
      FROM jsonb_array_elements_text(payload->'ids');
    IF command='move_planned_workouts' THEN
      PERFORM public.move_planned_workouts_to_date(ids,(payload->>'target_date')::date);
    ELSE
      -- FK actions clear every workout backlink and surviving lineage reference.
      DELETE FROM public.planned_workouts WHERE user_id=p_user AND id=ANY(ids);
    END IF;
  WHEN 'swap_planned_workouts' THEN
    legacy_id:=private.saker_planner_legacy_id(p_user,'planned_workout',(payload->>'id_a')::uuid);
    second_id:=private.saker_planner_legacy_id(p_user,'planned_workout',(payload->>'id_b')::uuid);
    PERFORM public.swap_planned_workouts(legacy_id,second_id,(payload->>'permanent')::boolean,(payload->>'date_a')::date,(payload->>'date_b')::date);
  WHEN 'clear_planned_workout_completion','set_planned_workout_skipped' THEN
    legacy_id:=private.saker_planner_legacy_id(p_user,'planned_workout',identity);
    IF command='clear_planned_workout_completion' OR (payload->>'skipped')::boolean THEN
      PERFORM public.clear_planned_workout_completion(legacy_id);
    END IF;
    IF command='set_planned_workout_skipped' THEN
      UPDATE public.planned_workouts SET is_skipped=(payload->>'skipped')::boolean,updated_at=now()
        WHERE id=legacy_id AND user_id=p_user;
    END IF;
  WHEN 'complete_planned_workout' THEN
    legacy_id:=private.saker_planner_legacy_id(p_user,'planned_workout',(payload->>'requested_id')::uuid);
    IF payload->>'completed_workout_id' IS NOT NULL THEN
      workout_id:=private.saker_planner_legacy_id(p_user,'workout',(payload->>'completed_workout_id')::uuid);
    END IF;
    reply:=public.complete_planned_workout(legacy_id,workout_id,(payload->>'health_activity_id')::bigint);
    IF (reply->>'planned_workout_id')::bigint<>private.saker_planner_legacy_id(p_user,'planned_workout',identity) THEN
      RAISE EXCEPTION 'Planner replacement target changed.' USING ERRCODE='P9B01';
    END IF;
  WHEN 'set_planned_recovery_completed' THEN
    legacy_id:=private.saker_planner_legacy_id(p_user,'planned_recovery',identity);
    UPDATE public.planned_recovery_sessions SET is_completed=(payload->>'completed')::boolean,updated_at=now()
      WHERE id=legacy_id AND user_id=p_user;
  WHEN 'log_recovery_session' THEN
    IF payload->>'planned_recovery_session_id' IS NOT NULL THEN
      plan_id:=private.saker_planner_legacy_id(p_user,'planned_recovery',(payload->>'planned_recovery_session_id')::uuid);
      SELECT * INTO planned FROM public.planned_recovery_sessions WHERE id=plan_id AND user_id=p_user;
    END IF;
    IF session='null'::jsonb THEN
      IF plan_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.recovery_sessions WHERE user_id=p_user AND planned_recovery_session_id=plan_id) THEN
        RAISE EXCEPTION 'Previously logged recovery changed.' USING ERRCODE='P9B01';
      END IF;
    ELSE
      IF plan_id IS NOT NULL AND (planned.recovery_type IS DISTINCT FROM session->>'recovery_type'
        OR EXISTS(SELECT 1 FROM public.recovery_sessions WHERE user_id=p_user AND planned_recovery_session_id=plan_id)) THEN
        RAISE EXCEPTION 'Recovery plan or prior session changed.' USING ERRCODE='P9B01';
      END IF;
      INSERT INTO public.recovery_sessions(id,user_id,recovery_type,started_at,ended_at,duration_seconds,source,
        planned_recovery_session_id,notes,temperature_celsius)
      VALUES(identity,p_user,session->>'recovery_type',(session->>'started_at')::timestamptz,(session->>'ended_at')::timestamptz,
        greatest(round(extract(epoch FROM ((session->>'ended_at')::timestamptz-(session->>'started_at')::timestamptz)))::integer,1),
        session->>'source',plan_id,nullif(btrim(coalesce(session->>'notes','')),''),(session->>'temperature_celsius')::double precision);
    END IF;
    IF plan_id IS NOT NULL THEN UPDATE public.planned_recovery_sessions SET is_completed=true,updated_at=now()
      WHERE id=plan_id AND user_id=p_user; END IF;
  WHEN 'update_recovery_session' THEN
    PERFORM public.update_recovery_session(identity,(payload->>'started_at')::timestamptz,(payload->>'ended_at')::timestamptz,
      payload->>'notes',(payload->>'temperature_celsius')::double precision);
  WHEN 'delete_recovery_session' THEN
    PERFORM public.delete_recovery_session(identity);
  ELSE RAISE EXCEPTION 'Unsupported planner command.' USING ERRCODE='22023';
  END CASE;
  DELETE FROM private.planner_sync_write_context WHERE transaction_id=pg_current_xact_id()
    RETURNING planner_sync_write_context.touched INTO touched;
  -- Match both directions: a command may neither modify an undeclared record
  -- nor manufacture a revision for an unrelated declared record.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(touched) t WHERE NOT EXISTS(
    SELECT 1 FROM jsonb_array_elements(payload->'expected_effects') e
      WHERE e->>'entity_type'=t->>'entity_type' AND e->>'entity_id'=t->>'entity_id'))
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'expected_effects') e WHERE NOT EXISTS(
      SELECT 1 FROM jsonb_array_elements(touched) t
        WHERE e->>'entity_type'=t->>'entity_type' AND e->>'entity_id'=t->>'entity_id')) THEN
    RAISE EXCEPTION 'Planner dependency membership changed.' USING ERRCODE='P9B01';
  END IF;
  FOR effect IN SELECT e FROM jsonb_array_elements(payload->'expected_effects') e
    ORDER BY CASE e->>'entity_type' WHEN 'planned_workout' THEN 0 WHEN 'planned_recovery' THEN 1
      WHEN 'recovery_session' THEN 2 ELSE 3 END,e->>'entity_id'
  LOOP
    IF effect->>'entity_type'='workout' THEN
      data:=private.saker_workout_canonical(p_user,'workout',(effect->>'entity_id')::uuid);
    ELSE data:=private.saker_planner_canonical(p_user,effect->>'entity_type',(effect->>'entity_id')::uuid); END IF;
    IF (data IS NULL) IS DISTINCT FROM (effect->>'change_type'='delete') THEN
      RAISE EXCEPTION 'Planner effect did not produce its declared state.' USING ERRCODE='23514';
    END IF;
    IF effect->>'entity_type'='workout' THEN
      PERFORM private.saker_workout_capture(p_user,'workout',(effect->>'entity_id')::uuid);
    ELSE PERFORM private.saker_planner_capture(p_user,effect->>'entity_type',(effect->>'entity_id')::uuid,true); END IF;
  END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_planner_execute(p_user uuid, p_operation jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE v_operation_id uuid:=(p_operation->>'operation_id')::uuid;
   identity uuid:=(p_operation->>'entity_id')::uuid;
  kind text:=p_operation->>'entity_type'; command text:=p_operation->>'command';

 head private.sync_entities%ROWTYPE;
  effects jsonb; effect jsonb; conflicts jsonb:='[]'; result jsonb; changes jsonb;
   conflict jsonb;
  expects_new boolean; allows_create boolean; conflict_needed boolean; effect_domain text;
BEGIN
  effects:=private.saker_planner_validate(p_operation);
  IF result IS NULL THEN
    FOR effect IN SELECT e FROM jsonb_array_elements(effects) e LOOP
      effect_domain:=CASE WHEN effect->>'entity_type'='workout' THEN 'workout' ELSE 'planner' END;
      SELECT * INTO head FROM private.sync_entities WHERE user_id=p_user AND domain=effect_domain AND entity_id=(effect->>'entity_id')::uuid;
      IF FOUND AND head.entity_type<>effect->>'entity_type' THEN
        result:=private.saker_sync_rejected_result(v_operation_id,'duplicate_planner_identity','An identity is already in use.'); EXIT;
      END IF;
      expects_new:=(command='log_recovery_session' AND effect->>'entity_type'='recovery_session') OR (command='edit_builder_plan' AND (effect->>'base_version')::bigint=0);
      allows_create:=expects_new;
      conflict_needed:=CASE WHEN head.entity_id IS NULL THEN (effect->>'base_version')::bigint<>0 OR NOT allows_create
        ELSE expects_new OR head.server_version<>(effect->>'base_version')::bigint OR head.change_type='delete' END;
      IF conflict_needed THEN
        IF head.entity_id IS NULL THEN
          conflict:=jsonb_build_object('code','entity_not_found','entity_type',effect->>'entity_type','entity_id',effect->>'entity_id',
            'base_version',effect->'base_version','server_version',NULL);
        ELSE
          conflict:=private.saker_sync_conflict_result(p_user,v_operation_id,effect_domain,head.entity_type,head.entity_id,(effect->>'base_version')::bigint)->'conflict';
        END IF;
        conflicts:=conflicts||jsonb_build_array(conflict);
      ELSIF head.entity_id IS NULL AND NOT private.saker_sync_is_uuid_v7((effect->>'entity_id')::uuid) THEN
        result:=private.saker_sync_rejected_result(v_operation_id,'invalid_entity_id','New synchronized entities require a UUIDv7 identity.'); EXIT;
      END IF;
    END LOOP;
  END IF;
  IF result IS NULL AND jsonb_array_length(conflicts)>0 THEN
    result:=jsonb_build_object('operation_id',v_operation_id,'operation_status','conflict','effect_conflicts',conflicts);
    IF octet_length(result::text)+4096>2097152 THEN
      result:=private.saker_sync_rejected_result(v_operation_id,'planner_conflict_too_large','Refresh the complete planner snapshot before reviewing this change.');
    END IF;
  END IF;
  IF result IS NULL THEN
    BEGIN
      PERFORM private.saker_planner_write(p_user,p_operation);
      SELECT jsonb_agg(jsonb_build_object('cursor',c.cursor,'entity_type',c.entity_type,'entity_id',c.entity_id,
        'version',c.server_version,'change_type',c.change_type,'changed_at',c.changed_at)
        || CASE WHEN c.change_type='upsert' THEN jsonb_build_object('record',c.record) ELSE '{}'::jsonb END ORDER BY c.domain,c.cursor)
        INTO changes FROM private.sync_changes c JOIN jsonb_array_elements(effects) e
          ON c.entity_id=(e->>'entity_id')::uuid AND c.entity_type=e->>'entity_type'
          AND c.server_version=(e->>'base_version')::bigint+1
        WHERE c.user_id=p_user AND c.domain=CASE WHEN e->>'entity_type'='workout' THEN 'workout' ELSE 'planner' END;
      IF jsonb_array_length(changes) IS DISTINCT FROM jsonb_array_length(effects) THEN
        RAISE EXCEPTION 'Planner write failed to publish every effect exactly once.' USING ERRCODE='55000';
      END IF;
      SELECT * INTO head FROM private.sync_entities WHERE user_id=p_user AND domain='planner' AND entity_id=identity;
      result:=jsonb_build_object('operation_id',v_operation_id,'operation_status','applied','server_version',head.server_version,
        'server_record',coalesce(head.record,'{}'::jsonb),'effects',changes);
      IF octet_length(result::text)+4096>2097152 THEN
        RAISE EXCEPTION 'Planner compound acknowledgement exceeds response limit.' USING ERRCODE='22023';
      END IF;
    EXCEPTION
      WHEN SQLSTATE 'P9B01' THEN result:=private.saker_sync_rejected_result(v_operation_id,'planner_dependencies_changed','Dependent planner records changed. Refresh and review this complete action.');
      WHEN insufficient_privilege OR foreign_key_violation THEN result:=private.saker_sync_rejected_result(v_operation_id,'invalid_reference','A referenced planner record is unavailable.');
      WHEN raise_exception THEN result:=private.saker_sync_rejected_result(v_operation_id,'planner_rule_blocked','The planner action is blocked by an existing domain rule.');
      WHEN unique_violation THEN result:=private.saker_sync_rejected_result(v_operation_id,'duplicate_planner_identity','A planner identity or unique value is already in use.');
      WHEN check_violation OR not_null_violation OR numeric_value_out_of_range OR invalid_text_representation OR invalid_parameter_value THEN
        result:=private.saker_sync_rejected_result(v_operation_id,'invalid_planner_value','The planner command cannot be applied to these records.');
    END;
  END IF;
  RETURN result;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_planner_apply_operation(p_user uuid,p_request uuid,p_client bigint,
  p_operation jsonb,p_now timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE v_operation_id uuid:=(p_operation->>'operation_id')::uuid;
  device_id uuid:=(p_operation->>'device_id')::uuid; identity uuid:=(p_operation->>'entity_id')::uuid;
  kind text:=p_operation->>'entity_type'; command text:=p_operation->>'command';
  digest bytea:=private.saker_sync_token_digest(p_operation::text);
  prior_receipt private.sync_receipts%ROWTYPE; head private.sync_entities%ROWTYPE;
  effects jsonb; effect jsonb; conflicts jsonb:='[]'; result jsonb; changes jsonb;
  created timestamptz:=(p_operation->>'created_at')::timestamptz; conflict jsonb;
  expects_new boolean; allows_create boolean; conflict_needed boolean; effect_domain text;
BEGIN
  PERFORM private.saker_sync_require_device(p_user,device_id,p_client);
  SELECT * INTO prior_receipt FROM private.sync_receipts WHERE user_id=p_user AND sync_receipts.operation_id=v_operation_id FOR UPDATE;
  IF FOUND THEN
    IF prior_receipt.request_digest<>digest THEN RETURN private.saker_sync_rejected_result(v_operation_id,'operation_id_reused','The operation ID was already used for different input.'); END IF;
    RETURN prior_receipt.operation_result||CASE WHEN prior_receipt.operation_result->>'operation_status'='applied'
      THEN '{"operation_status":"duplicate"}'::jsonb ELSE '{}'::jsonb END;
  END IF;
  effects:=private.saker_planner_validate(p_operation);
  IF created>p_now+interval '5 minutes' THEN
    result:=private.saker_sync_rejected_result(v_operation_id,'operation_created_in_future','The operation timestamp is too far in the future.');
  ELSIF created<p_now-interval '365 days' THEN
    result:=private.saker_sync_rejected_result(v_operation_id,'operation_receipt_expired','The operation is outside the idempotency-retention window.');
  END IF;
  IF result IS NULL THEN result:=private.saker_planner_execute(p_user,p_operation); END IF;
  PERFORM private.saker_sync_store_receipt(p_user,v_operation_id,device_id,p_request,digest,'planner',kind,identity,command,result,p_now);
  RETURN result;
END;
$function$;

-- A default non-login execution role. Deployment enables LOGIN on this exact
-- role with a backend-only secret. Never use an elevated or member role.
CREATE ROLE saker_semantic NOLOGIN NOINHERIT NOBYPASSRLS;
GRANT saker_semantic TO postgres;
CREATE SCHEMA saker_semantic;
REVOKE ALL ON SCHEMA saker_semantic FROM PUBLIC,anon,authenticated,service_role;
GRANT USAGE ON SCHEMA saker_semantic TO saker_semantic;
REVOKE ALL ON SCHEMA public,auth,storage FROM saker_semantic;
-- PUBLIC schema usage would otherwise let a new role call legacy PUBLIC
-- functions. Preserve every existing role's effective usage explicitly.
DO $schemas$ DECLARE s text; r record; BEGIN
  FOREACH s IN ARRAY ARRAY['public','auth','storage'] LOOP
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname<>'saker_semantic' AND NOT rolsuper
      AND has_schema_privilege(rolname,s,'USAGE') LOOP
      EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I',s,r.rolname);
    END LOOP;
    EXECUTE format('REVOKE USAGE ON SCHEMA %I FROM PUBLIC',s);
  END LOOP;
END; $schemas$;

CREATE TABLE private.ai_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  issuer text NOT NULL CHECK(length(issuer) BETWEEN 1 AND 256),
  audience text NOT NULL CHECK(length(audience) BETWEEN 1 AND 256),
  client_id text NOT NULL DEFAULT 'saker_website' CHECK(client_id='saker_website'),
  permissions text[] NOT NULL CHECK(permissions <@ ARRAY['profile:read','weight:read','nutrition:read','workouts:read','planner:read','recovery:read','planner:write']),
  created_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz
);
CREATE INDEX ai_connections_owner ON private.ai_connections(user_id) WHERE user_id IS NOT NULL;
ALTER TABLE private.ai_connections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.ai_connections FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
COMMENT ON TABLE private.ai_connections IS 'Immutable website delegation subjects; deletion retains a non-reassignable tombstone. No tokens stored.';
CREATE FUNCTION private.saker_ai_immutable_connection() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $function$
BEGIN
  IF NEW.id<>OLD.id OR NEW.issuer<>OLD.issuer OR NEW.audience<>OLD.audience OR NEW.client_id<>OLD.client_id
    OR NEW.permissions<>OLD.permissions OR NEW.created_at<>OLD.created_at
    OR (NEW.user_id IS DISTINCT FROM OLD.user_id AND NEW.user_id IS NOT NULL)
    OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at) THEN
    RAISE EXCEPTION 'Connection identity and grant are immutable.' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END; $function$;
CREATE TRIGGER ai_connection_immutable BEFORE UPDATE ON private.ai_connections
FOR EACH ROW EXECUTE FUNCTION private.saker_ai_immutable_connection();

CREATE TABLE private.ai_plan_previews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  connection_id uuid REFERENCES private.ai_connections(id),
  request_id uuid NOT NULL,
  request_digest bytea NOT NULL,
  operation jsonb NOT NULL,
  preview jsonb NOT NULL,
  guards jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '15 minutes',
  applied_result jsonb,
  UNIQUE NULLS NOT DISTINCT(user_id,connection_id,request_id)
);
ALTER TABLE private.ai_plan_previews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.ai_plan_previews FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
CREATE INDEX ai_plan_previews_connection ON private.ai_plan_previews(connection_id);

CREATE FUNCTION public.saker_ai_connections(p_action text,p_body jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE caller uuid:=private.saker_sync_require_caller(); c private.ai_connections%ROWTYPE; perms text[]; result jsonb;
BEGIN
  IF auth.jwt() ? 'client_id' OR auth.jwt() ? 'saker_scopes' THEN RAISE EXCEPTION 'First party required.' USING ERRCODE='42501'; END IF;
  PERFORM private.saker_sync_lock_account(caller);
  IF p_action='create' THEN
    PERFORM private.saker_nutrition_fields(p_body,'{"issuer":"string","audience":"string","permissions":"array"}',ARRAY['issuer','audience','permissions']);
    IF jsonb_array_length(p_body->'permissions') NOT BETWEEN 1 AND 7 OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_body->'permissions') x WHERE jsonb_typeof(x)<>'string') THEN
      RAISE EXCEPTION 'Invalid permissions.' USING ERRCODE='22023'; END IF;
    SELECT array_agg(value ORDER BY value) INTO perms FROM jsonb_array_elements_text(p_body->'permissions');
    IF cardinality(perms)<>(SELECT count(DISTINCT v) FROM unnest(perms) v)
      OR NOT perms <@ ARRAY['profile:read','weight:read','nutrition:read','workouts:read','planner:read','recovery:read','planner:write']
      OR p_body->>'issuer' !~ '^https://' OR p_body->>'audience' !~ '^https://' THEN
      RAISE EXCEPTION 'Invalid connection.' USING ERRCODE='22023'; END IF;
    INSERT INTO private.ai_connections(user_id,issuer,audience,permissions)
      VALUES(caller,p_body->>'issuer',p_body->>'audience',perms) RETURNING * INTO c;
    RETURN jsonb_build_object('id',c.id,'permissions',c.permissions,'created_at',c.created_at);
  ELSIF p_action='revoke' THEN
    PERFORM private.saker_nutrition_fields(p_body,'{"id":"uuid"}',ARRAY['id']);
    UPDATE private.ai_connections SET revoked_at=coalesce(revoked_at,clock_timestamp()) WHERE user_id=caller AND id=(p_body->>'id')::uuid;
    RETURN '{"revoked":true}'::jsonb;
  ELSIF p_action='list' AND p_body='{}'::jsonb THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'permissions',permissions,'created_at',created_at,'revoked_at',revoked_at) ORDER BY created_at DESC),'[]') INTO result
      FROM (SELECT * FROM private.ai_connections WHERE user_id=caller ORDER BY created_at DESC LIMIT 100) c;
    RETURN jsonb_build_object('items',result);
  END IF;
  RAISE EXCEPTION 'Invalid connection request.' USING ERRCODE='22023';
END; $function$;
REVOKE ALL ON FUNCTION public.saker_ai_connections(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.saker_ai_connections(text,jsonb) TO authenticated;

CREATE FUNCTION private.saker_builder_plan(p_user uuid,p_connection uuid,p_action text,p_body jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $function$
DECLARE a jsonb; effects jsonb:='[]'; op jsonb; result jsonb; before_items jsonb:='[]'; after_items jsonb:='[]';
  preview_row private.ai_plan_previews%ROWTYPE; digest bytea; guards jsonb:='[]'; g jsonb; program uuid; version bigint;
BEGIN
  IF p_action='exercises' THEN
    PERFORM private.saker_nutrition_fields(p_body,'{"query":"string"}',ARRAY['query']);
    IF length(btrim(p_body->>'query')) NOT BETWEEN 2 AND 100 THEN RAISE EXCEPTION 'Invalid exercise query.' USING ERRCODE='22023'; END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('catalog_exercise_id',catalog_id,'custom_exercise_id',custom_id,'name',name,'equipment',equipment) ORDER BY name,coalesce(catalog_id,custom_id)),'[]') INTO result
      FROM (SELECT * FROM (
        SELECT id catalog_id,NULL::uuid custom_id,canonical_name name,equipment FROM public.exercises WHERE archived_at IS NULL
        UNION ALL
        SELECT NULL::uuid,id,canonical_name,equipment FROM public.user_exercises WHERE user_id=p_user AND archived_at IS NULL
      ) sources WHERE strpos(lower(name),lower(btrim(p_body->>'query')))>0 ORDER BY name,coalesce(catalog_id,custom_id) LIMIT 21) matches;
    RETURN jsonb_build_object('items',CASE WHEN jsonb_array_length(result)>20 THEN result-20 ELSE result END,'has_more',jsonb_array_length(result)>20);
  END IF;
  IF p_action='detail' THEN
    PERFORM private.saker_nutrition_fields(p_body,'{"id":"uuid"}',ARRAY['id']);
    RETURN jsonb_build_object('item',private.saker_builder_detail(p_user,(p_body->>'id')::uuid));
  END IF;
  PERFORM private.saker_sync_lock_account(p_user);
  -- Preserve P9B order: account, public table barriers, then planner/workout streams.
  PERFORM private.saker_planner_lock_tables();
  INSERT INTO private.sync_streams(user_id,domain) VALUES(p_user,'planner'),(p_user,'workout') ON CONFLICT DO NOTHING;
  PERFORM 1 FROM private.sync_streams WHERE user_id=p_user AND domain IN ('planner','workout') ORDER BY domain FOR UPDATE;
  IF p_action='preview' THEN
    PERFORM private.saker_nutrition_fields(p_body,'{"request_id":"uuid","actions":"array"}',ARRAY['request_id','actions']);
    digest:=private.saker_sync_token_digest(p_body::text);
    SELECT * INTO preview_row FROM private.ai_plan_previews WHERE user_id=p_user AND connection_id IS NOT DISTINCT FROM p_connection AND request_id=(p_body->>'request_id')::uuid;
    IF FOUND THEN
      IF preview_row.request_digest<>digest THEN RAISE EXCEPTION 'Request ID reused.' USING ERRCODE='PA409'; END IF;
      RETURN preview_row.preview;
    END IF;
    FOR a IN SELECT value FROM jsonb_array_elements(p_body->'actions') LOOP
      effects:=effects||jsonb_build_array(jsonb_build_object('entity_type','planned_workout','entity_id',a->'id',
        'base_version',a->'expected_version','change_type',CASE WHEN a->>'action'='remove' THEN 'delete' ELSE 'upsert' END));
    END LOOP;
    op:=jsonb_build_object('operation_id',p_body->'request_id','entity_type','planned_workout','entity_id',p_body#>'{actions,0,id}',
      'command','edit_builder_plan','base_version',p_body#>'{actions,0,expected_version}','payload_version',1,
      'payload',jsonb_build_object('actions',p_body->'actions','expected_effects',effects));
    PERFORM private.saker_builder_validate(op);
    FOR a IN SELECT value FROM jsonb_array_elements(p_body->'actions') LOOP
      before_items:=before_items||jsonb_build_array(private.saker_builder_detail(p_user,(a->>'id')::uuid));
      program:=coalesce((a#>>'{workout,program_id}')::uuid,(private.saker_builder_detail(p_user,(a->>'id')::uuid)->>'program_id')::uuid);
      IF program IS NOT NULL THEN
        SELECT server_version INTO version FROM private.sync_entities WHERE user_id=p_user AND domain='planner' AND entity_type='training_program' AND entity_id=program AND change_type='upsert';
        IF NOT FOUND THEN RAISE EXCEPTION 'Program unavailable.' USING ERRCODE='42501'; END IF;
        guards:=guards||jsonb_build_array(jsonb_build_object('id',program,'version',version));
      END IF;
    END LOOP;
    -- Run the actual shared domain executor, then rollback ALL domain/stream
    -- effects. The saved preview is the only durable output of validation.
    BEGIN
      result:=private.saker_planner_execute(p_user,op);
      IF result->>'operation_status'='applied' THEN
        FOR a IN SELECT value FROM jsonb_array_elements(p_body->'actions') LOOP
          after_items:=after_items||jsonb_build_array(private.saker_builder_detail(p_user,(a->>'id')::uuid));
        END LOOP;
      END IF;
      RAISE EXCEPTION 'Rollback preview.' USING ERRCODE='PA001';
    EXCEPTION WHEN SQLSTATE 'PA001' THEN NULL;
    END;
    IF result->>'operation_status'<>'applied' THEN
      RETURN jsonb_build_object('status',CASE WHEN result->>'operation_status'='conflict' THEN 'conflict' ELSE 'rejected' END,
        'code',coalesce(result->>'error_code','plan_changed'));
    END IF;
    INSERT INTO private.ai_plan_previews(user_id,connection_id,request_id,request_digest,operation,preview,guards)
      VALUES(p_user,p_connection,(p_body->>'request_id')::uuid,digest,op,'{}',guards) RETURNING * INTO preview_row;
    result:=jsonb_build_object('status','preview','preview_id',preview_row.id,'expires_at',preview_row.expires_at,
      'actions',p_body->'actions','before',before_items,'after',after_items);
    IF octet_length(result::text)>524288 THEN RAISE EXCEPTION 'Reduce the preview batch.' USING ERRCODE='22023'; END IF;
    UPDATE private.ai_plan_previews SET preview=result WHERE id=preview_row.id;
    RETURN result;
  ELSIF p_action='apply' THEN
    PERFORM private.saker_nutrition_fields(p_body,'{"preview_id":"uuid"}',ARRAY['preview_id']);
    SELECT * INTO preview_row FROM private.ai_plan_previews WHERE id=(p_body->>'preview_id')::uuid AND user_id=p_user AND connection_id IS NOT DISTINCT FROM p_connection FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Preview unavailable.' USING ERRCODE='PA404'; END IF;
    -- Retained forever with the owning account: even an expired approved request
    -- can recover its committed result, but can never execute again.
    IF preview_row.applied_result IS NOT NULL THEN RETURN preview_row.applied_result||'{"duplicate":true}'::jsonb; END IF;
    IF preview_row.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Preview expired.' USING ERRCODE='PA410'; END IF;
    FOR g IN SELECT value FROM jsonb_array_elements(preview_row.guards) LOOP
      IF NOT EXISTS(SELECT 1 FROM private.sync_entities WHERE user_id=p_user AND domain='planner' AND entity_type='training_program'
        AND entity_id=(g->>'id')::uuid AND server_version=(g->>'version')::bigint AND change_type='upsert') THEN
        RAISE EXCEPTION 'Plan changed.' USING ERRCODE='PA409'; END IF;
    END LOOP;
    result:=private.saker_planner_execute(p_user,preview_row.operation);
    IF result->>'operation_status'<>'applied' THEN RAISE EXCEPTION 'Plan changed.' USING ERRCODE='PA409'; END IF;
    SELECT jsonb_agg(jsonb_build_object('id',e->'entity_id','version',e->'version','deleted',e->>'change_type'='delete')) INTO effects
      FROM jsonb_array_elements(result->'effects') e;
    result:=jsonb_build_object('status','applied','preview_id',preview_row.id,'duplicate',false,'effects',effects);
    UPDATE private.ai_plan_previews SET applied_result=result WHERE id=preview_row.id;
    RETURN result;
  END IF;
  RAISE EXCEPTION 'Invalid plan request.' USING ERRCODE='22023';
END; $function$;

CREATE FUNCTION public.saker_api_plan(p_action text,p_body jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE caller uuid:=private.saker_sync_require_caller();
BEGIN
  IF auth.jwt() ? 'client_id' OR auth.jwt() ? 'saker_scopes' THEN RAISE EXCEPTION 'First party required.' USING ERRCODE='42501'; END IF;
  RETURN private.saker_builder_plan(caller,NULL,p_action,p_body);
END; $function$;
REVOKE ALL ON FUNCTION public.saker_api_plan(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.saker_api_plan(text,jsonb) TO authenticated;

CREATE FUNCTION saker_semantic.execute(p_issuer text,p_subject uuid,p_client text,p_audience text,p_action text,p_body jsonb,p_approved_preview uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE c private.ai_connections%ROWTYPE; required text; owner_id uuid;
BEGIN
  -- Resolve once, then take the account lock before connection lock (deletion
  -- uses account -> FK/connection). Recheck live mapping after acquiring both.
  SELECT user_id INTO owner_id FROM private.ai_connections WHERE id=p_subject;
  IF owner_id IS NULL THEN RAISE EXCEPTION 'Connection unavailable.' USING ERRCODE='42501'; END IF;
  PERFORM private.saker_sync_lock_account(owner_id);
  SELECT * INTO c FROM private.ai_connections WHERE id=p_subject AND user_id=owner_id AND issuer=p_issuer
    AND client_id=p_client AND audience=p_audience AND revoked_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Connection unavailable.' USING ERRCODE='42501'; END IF;
  required:=CASE p_action WHEN 'me' THEN 'profile:read' WHEN 'detail' THEN 'planner:read' WHEN 'exercises' THEN 'planner:read'
    WHEN 'preview' THEN 'planner:write' WHEN 'apply' THEN 'planner:write'
    WHEN 'read' THEN (p_body->>'resource')||':read' END;
  IF required IS NULL OR NOT required=ANY(c.permissions) THEN RAISE EXCEPTION 'Permission denied.' USING ERRCODE='42501'; END IF;
  IF p_action='preview' AND NOT 'planner:read'=ANY(c.permissions) THEN RAISE EXCEPTION 'Read permission required for preview.' USING ERRCODE='42501'; END IF;
  IF p_action='me' THEN RETURN jsonb_build_object('id',c.user_id,'permissions',c.permissions); END IF;
  IF p_action='read' THEN
    RETURN private.saker_api_read_for_user(c.user_id,p_body->>'resource',p_body->>'from',p_body->>'to',
      (p_body->>'after')::uuid,(p_body->>'limit')::integer,(p_body->>'id')::uuid);
  END IF;
  IF p_action='apply' AND (p_approved_preview IS NULL OR p_approved_preview IS DISTINCT FROM (p_body->>'preview_id')::uuid) THEN
    RAISE EXCEPTION 'Reviewed approval required.' USING ERRCODE='42501'; END IF;
  RETURN private.saker_builder_plan(c.user_id,c.id,p_action,p_body);
END; $function$;

-- New private functions are never callable through the Data API or sync roles.
DO $acl$ DECLARE f regprocedure; BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='private' AND (p.proname LIKE 'saker_builder_%' OR p.proname LIKE 'saker_ai_%'
      OR p.proname IN ('saker_planner_execute','saker_api_read_for_user')) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role',f);
  END LOOP;
END; $acl$;
REVOKE ALL ON FUNCTION saker_semantic.execute(text,uuid,text,text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION saker_semantic.execute(text,uuid,text,text,text,jsonb,uuid) TO saker_semantic;
NOTIFY pgrst,'reload schema';
COMMIT;
