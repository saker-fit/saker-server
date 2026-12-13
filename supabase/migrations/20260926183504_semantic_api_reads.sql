-- Additive external reads. No sync wire or database readiness-marker change.
-- Target: disposable local/CI only; production and staging promotion is separate.
BEGIN;

CREATE FUNCTION private.saker_api_project(p_type text, p_record jsonb, p_detail boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = '' AS $function$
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
  ELSE RAISE EXCEPTION 'Unsupported resource.' USING ERRCODE='22023';
  END CASE;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_api_project(text,jsonb,boolean) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.saker_api_read(
  p_resource text, p_from text DEFAULT NULL, p_to text DEFAULT NULL,
  p_after uuid DEFAULT NULL, p_limit integer DEFAULT 50, p_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = '' SET timezone = 'UTC' AS $function$
DECLARE
  caller uuid := private.saker_sync_require_caller();
  claims jsonb := auth.jwt(); domain_name text; permission text;
  start_at timestamptz; end_at timestamptz; page jsonb; item jsonb; more_available boolean;
BEGIN
  IF p_resource IS NULL OR p_resource NOT IN ('weight','nutrition','workouts','planner','recovery')
    OR p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'Invalid read request.' USING ERRCODE='22023';
  END IF;
  permission := p_resource || ':read';
  -- The same issuer-controlled claim is checked at both API and database boundaries.
  -- OIDC scope and all user_metadata are deliberately ignored.
  IF claims ? 'client_id' AND (
    jsonb_typeof(claims->'client_id') IS DISTINCT FROM 'string'
    OR (claims->>'client_id') !~ '^[A-Za-z0-9_-]{1,128}$'
    OR jsonb_typeof(claims->'saker_scopes') IS DISTINCT FROM 'array'
    OR NOT coalesce((claims->'saker_scopes') ? permission,false)
  ) THEN RAISE EXCEPTION 'Insufficient scope.' USING ERRCODE='42501'; END IF;
  IF NOT (claims ? 'client_id') AND claims ? 'saker_scopes' THEN
    RAISE EXCEPTION 'Invalid authorization.' USING ERRCODE='42501';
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
REVOKE ALL ON FUNCTION public.saker_api_read(text,text,text,uuid,integer,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.saker_api_read(text,text,text,uuid,integer,uuid) TO authenticated;
COMMENT ON FUNCTION public.saker_api_read(text,text,text,uuid,integer,uuid) IS
  'Caller-scoped semantic read adapter over canonical Saker domain state; no owner argument or sync mutation.';
NOTIFY pgrst,'reload schema';
COMMIT;
