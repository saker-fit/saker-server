-- Forward only: AI read resources over canonical Saker state. Each resource is
-- authorized for delegated callers by private.saker_ai_resource_scope (applied in
-- saker_semantic.execute); the first-party path stays primary-session only.
-- Workouts and routines read the `workout` sync domain: the app syncs it and
-- every public-table write is captured there as well as in the self-host
-- `workouts`/`routines` streams, so the existing workouts read stays current.
BEGIN;

CREATE OR REPLACE FUNCTION private.saker_api_project(p_type text, p_record jsonb, p_detail boolean DEFAULT false)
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
  WHEN 'routine' THEN
    RETURN jsonb_build_object('id',p_record->'sync_id','name',d->'name','folder',d->'folder',
      'exercises',coalesce((
        SELECT jsonb_agg(jsonb_build_object('id',e->'id','name',e->'exercise_name',
          'equipment',e->'equipment','order',e->'order','target_sets',e->'target_sets',
          'target_reps',e->'target_reps','rest_seconds',e->'rest_timer_seconds','notes',e->'notes',
          'sets',coalesce((
            SELECT jsonb_agg(jsonb_build_object('id',s->'id','set_number',s->'set_number',
              'set_type',s->'set_type','target_reps',s->'target_reps',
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

-- Allowlisted athlete context. Profile identity (email, name, birth date, sex,
-- height, location, bio, avatar) and settings unrelated to coaching stay out.
CREATE FUNCTION private.saker_api_context(caller uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $function$
  SELECT jsonb_build_object(
    'units',(SELECT jsonb_build_object('system',s.unit_system,'weight',s.weight_unit,
        'distance',s.distance_unit,'height',s.height_unit,'temperature',s.temperature_unit)
      FROM public.user_settings s WHERE s.user_id=caller ORDER BY s.updated_at DESC NULLS LAST LIMIT 1),
    'time_zone',(SELECT p.timezone FROM public.user_profiles p WHERE p.id=caller),
    'weight_goal',(SELECT jsonb_build_object('starting_weight_kg',g.starting_weight_kg,
        'target_weight_kg',g.target_weight_kg,'start_date',g.start_date,'target_date',g.target_date,'mode',g.mode)
      FROM public.weight_goals g WHERE g.user_id=caller AND g.is_active
      ORDER BY g.updated_at DESC,g.id DESC LIMIT 1),
    'nutrition_targets',(SELECT jsonb_build_object('mode',n.mode,'goal_direction',n.goal_direction,
        'goal_pace',n.goal_pace,'start_date',n.start_date,'end_date',n.end_date,
        'same_every_day',coalesce(n.same_every_day,true),
        'days',coalesce((SELECT jsonb_agg(jsonb_build_object('day_index',t.day_index,
            'energy_kcal',t.calorie_target,'protein_g',t.protein_g,'carbs_g',t.carbs_g,'fat_g',t.fat_g)
          ORDER BY t.day_index,t.id)
          FROM (SELECT * FROM public.nutrition_goal_targets t WHERE t.plan_id=n.id AND t.user_id=caller
            ORDER BY t.day_index,t.id LIMIT 7) t),'[]'::jsonb))
      FROM public.nutrition_goal_plans n WHERE n.user_id=caller AND n.is_active
      ORDER BY n.updated_at DESC,n.id DESC LIMIT 1),
    'program',(SELECT jsonb_build_object('id',p->'id','name',p->'name','start_date',p->'start_date',
        'week_count',p->'week_count','current_phase',p->'current_phase','version',v)
      FROM (SELECT private.saker_api_project(e.entity_type,e.record) p,e.server_version v
        FROM private.sync_entities e WHERE e.user_id=caller AND e.domain='planner'
          AND e.entity_type='training_program' AND e.change_type='upsert'
          AND (e.record->'data'->>'is_active')::boolean
        ORDER BY e.changed_at DESC,e.entity_id LIMIT 1) program),
    'training',(SELECT jsonb_build_object(
        'window_start',to_char(p.training_window_start,'HH24:MI'),
        'window_end',to_char(p.training_window_end,'HH24:MI'),
        'experience_level',left(p.manual_experience_level,200),
        'goals',left(p.manual_goals,2000),
        'injuries_limitations',left(p.manual_injuries_limitations,2000),
        'schedule_constraints',left(p.manual_training_schedule_constraints,2000),
        'equipment_constraints',left(p.manual_equipment_constraints,2000),
        'max_heart_rate_bpm',p.max_heart_rate_bpm,
        'preferred_effort_mode',(SELECT s.preferred_effort_mode FROM public.user_settings s
          WHERE s.user_id=caller ORDER BY s.updated_at DESC NULLS LAST LIMIT 1))
      FROM public.user_profiles p WHERE p.id=caller));
$function$;

CREATE OR REPLACE FUNCTION private.saker_api_read_for_user(
  caller uuid,
  p_resource text, p_from text DEFAULT NULL, p_to text DEFAULT NULL,
  p_after uuid DEFAULT NULL, p_limit integer DEFAULT 50, p_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = '' SET timezone = 'UTC' AS $function$
DECLARE
  domain_name text; civil boolean; unbounded boolean;
  start_at timestamptz; end_at timestamptz; page jsonb; item jsonb; more_available boolean;
BEGIN
  IF p_resource IS NULL OR p_resource NOT IN ('weight','nutrition','workouts','planner','recovery',
      'context','health','health_activities','programs','routines','food_logs','water','fasting')
    OR p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'Invalid read request.' USING ERRCODE='22023';
  END IF;
  domain_name := CASE p_resource WHEN 'workouts' THEN 'workout' WHEN 'routines' THEN 'workout'
    WHEN 'recovery' THEN 'planner' WHEN 'programs' THEN 'planner'
    WHEN 'health_activities' THEN 'health' WHEN 'food_logs' THEN 'nutrition' WHEN 'fasting' THEN 'nutrition'
    ELSE p_resource END;
  civil := p_resource IN ('planner','health');
  unbounded := p_resource IN ('programs','routines');
  IF p_id IS NOT NULL THEN
    IF p_resource <> 'workouts' OR p_from IS NOT NULL OR p_to IS NOT NULL OR p_after IS NOT NULL THEN
      RAISE EXCEPTION 'Invalid detail request.' USING ERRCODE='22023';
    END IF;
    SELECT private.saker_api_project(e.entity_type,e.record,true) INTO item
      FROM private.sync_entities e WHERE e.user_id=caller AND e.domain='workout'
      AND e.entity_type='workout' AND e.entity_id=p_id AND e.change_type='upsert';
    RETURN jsonb_build_object('item',item);
  END IF;
  IF p_resource='context' THEN
    IF p_from IS NOT NULL OR p_to IS NOT NULL OR p_after IS NOT NULL THEN
      RAISE EXCEPTION 'Invalid context request.' USING ERRCODE='22023';
    END IF;
    RETURN private.saker_api_context(caller);
  END IF;
  IF unbounded THEN
    -- Saved definitions are listed whole; only the cursor pages them.
    IF p_from IS NOT NULL OR p_to IS NOT NULL THEN
      RAISE EXCEPTION 'Invalid list request.' USING ERRCODE='22023';
    END IF;
  ELSE
    IF p_from IS NULL OR p_to IS NULL OR length(p_from)>40 OR length(p_to)>40
      OR (civil AND (p_from !~ '^\d{4}-\d{2}-\d{2}$' OR p_to !~ '^\d{4}-\d{2}-\d{2}$'))
      OR (NOT civil AND (NOT private.saker_sync_is_offset_timestamp(p_from) OR NOT private.saker_sync_is_offset_timestamp(p_to))) THEN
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
    -- Resources added for AI reads carry the sync revision an edit must name.
    SELECT e.entity_id,private.saker_api_project(e.entity_type,e.record)
      ||CASE WHEN p_resource IN ('weight','workouts','planner','recovery') THEN '{}'::jsonb
        ELSE jsonb_build_object('version',e.server_version) END AS dto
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
        WHEN 'health' THEN e.entity_type='health_summary'
          AND (e.record->'snapshot'->>'summary_date')::date>=p_from::date
          AND (e.record->'snapshot'->>'summary_date')::date<p_to::date
        WHEN 'health_activities' THEN e.entity_type='health_activity'
          AND (e.record->'snapshot'->>'start_time')::timestamptz>=start_at
          AND (e.record->'snapshot'->>'start_time')::timestamptz<end_at
        WHEN 'programs' THEN e.entity_type='training_program'
        WHEN 'routines' THEN e.entity_type='routine'
        WHEN 'food_logs' THEN e.entity_type='food_log'
          AND (coalesce(e.record->'data',e.record->'snapshot')->>'logged_at')::timestamptz>=start_at
          AND (coalesce(e.record->'data',e.record->'snapshot')->>'logged_at')::timestamptz<end_at
        WHEN 'water' THEN e.entity_type='water_entry'
          AND (e.record->>'logged_at')::timestamptz>=start_at AND (e.record->>'logged_at')::timestamptz<end_at
        -- A fast belongs to every window it overlaps, so an active fast is visible now.
        WHEN 'fasting' THEN e.entity_type='fasting_session'
          AND (coalesce(e.record->'data',e.record->'snapshot')->>'start_time')::timestamptz<end_at
          AND coalesce((coalesce(e.record->'data',e.record->'snapshot')->>'end_time')::timestamptz,'infinity')>start_at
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

REVOKE ALL ON FUNCTION private.saker_api_project(text,jsonb,boolean) FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
REVOKE ALL ON FUNCTION private.saker_api_context(uuid) FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
REVOKE ALL ON FUNCTION private.saker_api_read_for_user(uuid,text,text,text,uuid,integer,uuid) FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
COMMENT ON FUNCTION private.saker_api_context(uuid) IS
  'Allowlisted coaching context for one owner: units, time zone, active goals, active program and training preferences.';
NOTIFY pgrst,'reload schema';
COMMIT;
