-- AI-made programs (create_program) save real step targets: a pace range
-- (seconds per km), a heart-rate range in bpm, and repeat blocks, besides the
-- duration or distance and heart-rate zone they already had. Before this the
-- AI could only write a pace or bpm range into the step text, so the step
-- reached Garmin and the app as an open, untargeted lap.
--
-- Replaces private.saker_change_program_session (first defined in
-- 20261107120050_ai_planner_recovery_changes.sql) with the same signature;
-- payloads that were valid before stay valid and store the same rows.
BEGIN;

-- One non-repeat step: known type, at most one of time and distance, at most
-- one kind of target, ranges in order.
CREATE OR REPLACE FUNCTION private.saker_program_step_check(p_step jsonb)
RETURNS void LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path='' AS $function$
BEGIN
  PERFORM private.saker_nutrition_fields(p_step,'{"type":"string","duration_seconds":"integer?","distance_m":"number?","hr_zone":"integer?",
    "hr_low_bpm":"integer?","hr_high_bpm":"integer?","pace_fast_sec_per_km":"integer?","pace_slow_sec_per_km":"integer?","description":"string?"}',ARRAY['type']);
  IF p_step->>'type' NOT IN ('warmup','active','rest','cooldown','recover')
    OR (p_step->>'duration_seconds' IS NOT NULL AND p_step->>'distance_m' IS NOT NULL)
    OR (p_step->>'duration_seconds')::integer NOT BETWEEN 1 AND 86400 OR (p_step->>'distance_m')::numeric NOT BETWEEN 1 AND 1000000
    OR (p_step->>'hr_zone')::integer NOT BETWEEN 1 AND 5 OR char_length(p_step->>'description')>200 THEN
    RAISE EXCEPTION 'Each step has a known type and at most one of duration_seconds and distance_m.' USING ERRCODE='22023'; END IF;
  IF (p_step->>'hr_low_bpm' IS NULL)<>(p_step->>'hr_high_bpm' IS NULL)
    OR (p_step->>'pace_fast_sec_per_km' IS NULL)<>(p_step->>'pace_slow_sec_per_km' IS NULL)
    OR (p_step->>'hr_low_bpm')::integer NOT BETWEEN 30 AND 230 OR (p_step->>'hr_high_bpm')::integer NOT BETWEEN 30 AND 230
    OR (p_step->>'hr_low_bpm')::integer>(p_step->>'hr_high_bpm')::integer
    OR (p_step->>'pace_fast_sec_per_km')::integer NOT BETWEEN 60 AND 3600 OR (p_step->>'pace_slow_sec_per_km')::integer NOT BETWEEN 60 AND 3600
    OR (p_step->>'pace_fast_sec_per_km')::integer>(p_step->>'pace_slow_sec_per_km')::integer
    OR (p_step->>'hr_zone' IS NOT NULL)::integer+(p_step->>'hr_low_bpm' IS NOT NULL)::integer+(p_step->>'pace_fast_sec_per_km' IS NOT NULL)::integer>1 THEN
    RAISE EXCEPTION 'A step has at most one target: hr_zone, hr_low_bpm with hr_high_bpm, or pace_fast_sec_per_km with pace_slow_sec_per_km.'
      USING ERRCODE='22023'; END IF;
END; $function$;

-- 300 -> '5:00'.
CREATE OR REPLACE FUNCTION private.saker_program_pace_text(p_seconds numeric)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path='' AS $function$
  SELECT (p_seconds::integer/60)::text||':'||lpad((p_seconds::integer%60)::text,2,'0');
$function$;

CREATE OR REPLACE FUNCTION private.saker_change_program_session(p_user uuid,p_identity uuid,p_session jsonb,p_phase text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE kind text:=p_session->>'workout_type'; e jsonb; s jsonb; t jsonb; source jsonb; ref jsonb; label text;
  rows jsonb:='[]'; set_rows jsonb; set_entry jsonb; entries jsonb:='[]'; warmups jsonb; working jsonb; step_rows jsonb:='[]'; steps jsonb:='[]';
  ei integer:=0; si integer; ti integer:=0; set_kind text; loaded jsonb; effort jsonb; content jsonb; minutes integer;
  duration_type text; duration_value numeric; zone jsonb; description text;
  flat jsonb:='[]'; c jsonb; grp integer:=0; target_type text; target_value numeric; target_low numeric; target_high numeric; target_text text;
BEGIN
  PERFORM private.saker_nutrition_fields(p_session,'{"week":"integer","day":"integer","name":"string","workout_type":"string","duration_minutes":"integer?",
    "notes":"string?","target_hr_zone":"integer?","exercises":"array?","steps":"array?"}',ARRAY['week','day','name','workout_type']);
  minutes:=(p_session->>'duration_minutes')::integer;
  IF char_length(btrim(p_session->>'name')) NOT BETWEEN 1 AND 200 OR kind NOT IN ('lifting','run','bike','swim','other')
    OR minutes NOT BETWEEN 1 AND 1440 OR (p_session->>'target_hr_zone')::integer NOT BETWEEN 1 AND 5
    OR char_length(p_session->>'notes')>1000 OR jsonb_array_length(p_session->'exercises')>20 OR jsonb_array_length(p_session->'steps')>30
    OR (jsonb_array_length(p_session->'exercises')>0 AND jsonb_array_length(p_session->'steps')>0) THEN
    RAISE EXCEPTION 'Invalid program session: name, type, duration, zone, notes, or exercises together with steps.' USING ERRCODE='22023'; END IF;
  FOR e IN SELECT value FROM jsonb_array_elements(coalesce(p_session->'exercises','[]')) WITH ORDINALITY ORDER BY ordinality LOOP
    PERFORM private.saker_nutrition_fields(e,'{"catalog_exercise_id":"uuid?","custom_exercise_id":"uuid?","rest_seconds":"integer?",
      "notes":"string?","sets":"array"}',ARRAY['sets']);
    IF (e->>'catalog_exercise_id' IS NULL)=(e->>'custom_exercise_id' IS NULL) OR jsonb_array_length(e->'sets') NOT BETWEEN 1 AND 20
      OR (e->>'rest_seconds')::integer NOT BETWEEN 0 AND 3600 OR char_length(e->>'notes')>1000 THEN
      RAISE EXCEPTION 'Each exercise names one catalog or custom exercise and has 1 to 20 sets.' USING ERRCODE='22023'; END IF;
    IF e->>'catalog_exercise_id' IS NOT NULL THEN
      SELECT to_jsonb(x) INTO source FROM public.exercises x WHERE x.id=(e->>'catalog_exercise_id')::uuid AND x.archived_at IS NULL;
      ref:=jsonb_build_object('sourceType','official','sourceId',e->>'catalog_exercise_id');
    ELSE
      SELECT to_jsonb(x) INTO source FROM public.user_exercises x WHERE x.user_id=p_user AND x.id=(e->>'custom_exercise_id')::uuid AND x.archived_at IS NULL;
      ref:=jsonb_build_object('sourceType','user','sourceId',e->>'custom_exercise_id');
    END IF;
    IF source IS NULL THEN RETURN NULL; END IF;
    label:=source->>'canonical_name';
    set_rows:='[]'; warmups:='[]'; working:='[]'; si:=0;
    FOR s IN SELECT value FROM jsonb_array_elements(e->'sets') WITH ORDINALITY ORDER BY ordinality LOOP
      PERFORM private.saker_nutrition_fields(s,'{"reps":"integer?","weight_kg":"number?","rpe":"number?","rir":"number?","duration_seconds":"integer?","type":"string?"}','{}');
      IF (s->>'reps')::integer NOT BETWEEN 0 AND 1000 OR (s->>'weight_kg')::numeric NOT BETWEEN 0 AND 1000
        OR (s->>'rpe')::numeric NOT BETWEEN 0 AND 10 OR (s->>'rir')::numeric NOT BETWEEN 0 AND 10 OR (s->>'rpe' IS NOT NULL AND s->>'rir' IS NOT NULL)
        OR (s->>'duration_seconds')::integer NOT BETWEEN 1 AND 86400 OR (s->>'reps' IS NULL AND s->>'duration_seconds' IS NULL)
        OR coalesce(s->>'type','working') NOT IN ('warmup','working','drop','failure') THEN
        RAISE EXCEPTION 'Each set has reps or a duration, at most one of RPE and RIR, and a known type.' USING ERRCODE='22023'; END IF;
      set_kind:=CASE s->>'type' WHEN 'warmup' THEN 'warm-up' WHEN 'drop' THEN 'drop set' WHEN 'failure' THEN 'failure' ELSE 'working set' END;
      set_rows:=set_rows||jsonb_build_array(jsonb_build_object('set_number',si+1,'target_reps',coalesce((s->>'reps')::integer,0),
        'target_weight_kg',s->'weight_kg','target_rpe',s->'rpe','target_rir',s->'rir','target_duration_seconds',s->'duration_seconds',
        'set_type',CASE s->>'type' WHEN 'warmup' THEN 'W' WHEN 'drop' THEN 'D' WHEN 'failure' THEN 'F' END));
      set_entry:=jsonb_build_object('setType',set_kind,'set_type',CASE s->>'type' WHEN 'warmup' THEN 'W' WHEN 'drop' THEN 'D' WHEN 'failure' THEN 'F' END,
        'setOrder',si,'prescriptionType',CASE WHEN s->>'duration_seconds' IS NULL THEN 'reps' ELSE 'time' END,
        'targetReps',coalesce((s->>'reps')::integer,0),'repsText',coalesce(s->>'reps','0'),'targetWeightKg',s->'weight_kg',
        'weightText',CASE WHEN (s->>'weight_kg')::numeric>0 THEN (s->>'weight_kg')||'kg' ELSE '' END,'timeText','',
        'targetRpe',s->'rpe','targetRir',s->'rir','targetDurationSeconds',s->'duration_seconds','tempo','','notes','');
      IF set_kind='warm-up' THEN warmups:=warmups||jsonb_build_array(set_entry); ELSE working:=working||jsonb_build_array(set_entry); END IF;
      si:=si+1;
    END LOOP;
    SELECT value INTO loaded FROM jsonb_array_elements(working) WHERE value->>'targetDurationSeconds' IS NULL
      AND (value->>'targetWeightKg')::numeric>0 ORDER BY (value->>'setOrder')::integer LIMIT 1;
    SELECT value INTO effort FROM jsonb_array_elements(working) WHERE value->>'targetDurationSeconds' IS NULL
      AND (value->>'targetRir' IS NOT NULL OR value->>'targetRpe' IS NOT NULL) ORDER BY (value->>'setOrder')::integer LIMIT 1;
    rows:=rows||jsonb_build_array(jsonb_build_object('exercise_id',e->'catalog_exercise_id','user_exercise_id',e->'custom_exercise_id',
      'exercise_name',label,'order_index',ei,'target_sets',jsonb_array_length(set_rows),'target_reps',set_rows#>'{0,target_reps}',
      'rest_timer_seconds',coalesce((e->>'rest_seconds')::integer,90),'warmup_rest_timer_seconds',60,'notes',coalesce(e->>'notes',''),'sets',set_rows));
    entries:=entries||jsonb_build_array(jsonb_build_object('id',private.saker_change_derived_uuid(p_identity,'exercise:'||(ei+1)),
      'orderIndex',ei,'exerciseRef',ref,'exerciseSnapshot',jsonb_build_object('displayLabel',label,'deterministicLabel',label,
        'equipmentLabel',coalesce(source->>'equipment',''),'canonical_name',coalesce(source->>'canonical_name',label),
        'equipment',source->'equipment','loggedMetrics',coalesce(source->'logged_metrics','[]'::jsonb)),
      'restSeconds',coalesce((e->>'rest_seconds')::integer,90),'warmupRestSeconds',60,'notes',coalesce(e->>'notes',''),'cues','',
      'warmupSets',warmups,'workingSets',working,
      'loadPrescription',jsonb_build_object('type',CASE WHEN loaded IS NULL THEN 'open' ELSE 'weight_kg' END,'value',coalesce(loaded->'targetWeightKg','null'::jsonb)),
      'effortTarget',jsonb_build_object('type',CASE WHEN effort->>'targetRir' IS NOT NULL THEN 'rir' WHEN effort->>'targetRpe' IS NOT NULL THEN 'rpe' ELSE 'open' END,
        'value',coalesce(nullif(effort->'targetRir','null'::jsonb),nullif(effort->'targetRpe','null'::jsonb),'null'::jsonb))));
    ei:=ei+1;
  END LOOP;
  IF ei>0 THEN
    content:=jsonb_build_object('blocks',jsonb_build_array(jsonb_build_object('id','main','orderIndex',0,'label','Main Block','exercises',entries)));
  ELSE
    -- Cardio and other sessions are a step protocol; one active step stands
    -- for the whole session when no steps are given.
    -- First pass: check every step and flatten repeat blocks into a header
    -- row followed by its steps, all sharing one repeat_group.
    FOR t IN SELECT value FROM jsonb_array_elements(coalesce(p_session->'steps',jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'type','active','duration_seconds',minutes*60,'hr_zone',p_session->'target_hr_zone'))))) WITH ORDINALITY ORDER BY ordinality LOOP
      IF t->>'type'='repeat' THEN
        PERFORM private.saker_nutrition_fields(t,'{"type":"string","repeat_count":"integer","steps":"array","description":"string?"}',ARRAY['type','repeat_count','steps']);
        IF (t->>'repeat_count')::integer NOT BETWEEN 2 AND 99 OR jsonb_array_length(t->'steps') NOT BETWEEN 1 AND 10
          OR char_length(t->>'description')>200 THEN
          RAISE EXCEPTION 'A repeat has repeat_count 2 to 99 and 1 to 10 steps.' USING ERRCODE='22023'; END IF;
        grp:=grp+1;
        flat:=flat||jsonb_build_array(jsonb_build_object('type','repeat','repeat_count',(t->>'repeat_count')::integer,
          'repeat_group',grp,'description',t->'description','children',jsonb_array_length(t->'steps')));
        FOR c IN SELECT value FROM jsonb_array_elements(t->'steps') WITH ORDINALITY ORDER BY ordinality LOOP
          PERFORM private.saker_program_step_check(c);
          flat:=flat||jsonb_build_array(c||jsonb_build_object('repeat_group',grp));
        END LOOP;
      ELSE
        PERFORM private.saker_program_step_check(t);
        flat:=flat||jsonb_build_array(t);
      END IF;
    END LOOP;
    IF jsonb_array_length(flat)>60 THEN
      RAISE EXCEPTION 'A session has at most 60 steps once repeats are counted.' USING ERRCODE='22023'; END IF;
    FOR t IN SELECT value FROM jsonb_array_elements(flat) WITH ORDINALITY ORDER BY ordinality LOOP
      IF t->>'type'='repeat' THEN
        description:=coalesce(nullif(btrim(t->>'description'),''),
          'Repeat '||(t->>'repeat_count')||'x: next '||(t->>'children')||CASE WHEN (t->>'children')::integer=1 THEN ' step' ELSE ' steps' END);
        step_rows:=step_rows||jsonb_build_array(jsonb_build_object('step_order',ti,'step_type','repeat','duration_type','open',
          'duration_value',NULL,'distance_unit',NULL,'target_type','open','target_value',NULL,'target_low',NULL,'target_high',NULL,
          'repeat_count',(t->>'repeat_count')::integer,'repeat_group',(t->>'repeat_group')::integer,'description',description,'notes',NULL));
        steps:=steps||jsonb_build_array(jsonb_build_object('id','step-'||ti,'stepOrder',ti,'stepType','repeat','durationType','open',
          'durationValue',NULL,'distanceUnit',NULL,'targetType','open','targetValue',NULL,'targetLow',NULL,'targetHigh',NULL,
          'repeatCount',(t->>'repeat_count')::integer,'repeatGroup',(t->>'repeat_group')::integer,'description',description,'notes',''));
        ti:=ti+1;
        CONTINUE;
      END IF;
      duration_type:=CASE WHEN t->>'duration_seconds' IS NOT NULL THEN 'time' WHEN t->>'distance_m' IS NOT NULL THEN 'distance' ELSE 'open' END;
      duration_value:=coalesce((t->>'duration_seconds')::numeric,(t->>'distance_m')::numeric);
      zone:=t->'hr_zone';
      target_value:=NULL; target_low:=NULL; target_high:=NULL; target_text:='';
      IF t->>'pace_fast_sec_per_km' IS NOT NULL THEN
        -- Pace is seconds per km: low is the fast end, high the slow end.
        target_type:='pace'; target_low:=(t->>'pace_fast_sec_per_km')::numeric; target_high:=(t->>'pace_slow_sec_per_km')::numeric;
        target_value:=round((target_low+target_high)/2);
        target_text:=' @ '||private.saker_program_pace_text(target_low)||CASE WHEN target_high>target_low
          THEN '-'||private.saker_program_pace_text(target_high) ELSE '' END||'/km';
      ELSIF t->>'hr_low_bpm' IS NOT NULL THEN
        target_type:='hr_bpm'; target_low:=(t->>'hr_low_bpm')::numeric; target_high:=(t->>'hr_high_bpm')::numeric;
        target_value:=round((target_low+target_high)/2);
        target_text:=' @ HR '||target_low||'-'||target_high;
      ELSIF zone IS NOT NULL THEN
        target_type:='hr_zone'; target_value:=(zone#>>'{}')::numeric; target_text:=' @ Z'||(zone#>>'{}');
      ELSE target_type:='open'; END IF;
      description:=coalesce(nullif(btrim(t->>'description'),''),initcap(t->>'type')||CASE duration_type
        WHEN 'time' THEN ': '||(duration_value::integer/60)||':'||lpad((duration_value::integer%60)::text,2,'0')
        WHEN 'distance' THEN ': '||duration_value||' m' ELSE '' END||target_text);
      step_rows:=step_rows||jsonb_build_array(jsonb_build_object('step_order',ti,'step_type',t->'type','duration_type',duration_type,
        'duration_value',duration_value,'distance_unit',CASE WHEN duration_type='distance' THEN 'm' END,
        'target_type',target_type,'target_value',target_value,'target_low',target_low,'target_high',target_high,
        'repeat_count',NULL,'repeat_group',(t->>'repeat_group')::integer,'description',description,'notes',NULL));
      steps:=steps||jsonb_build_array(jsonb_build_object('id','step-'||ti,'stepOrder',ti,'stepType',t->'type','durationType',duration_type,
        'durationValue',duration_value,'distanceUnit',CASE WHEN duration_type='distance' THEN 'm' END,
        'targetType',target_type,'targetValue',target_value,'targetLow',target_low,'targetHigh',target_high,
        'repeatCount',NULL,'repeatGroup',(t->>'repeat_group')::integer,'description',description,'notes',''));
      ti:=ti+1;
    END LOOP;
    content:=jsonb_build_object('steps',steps);
  END IF;
  RETURN jsonb_build_object('relative_day',((p_session->>'week')::integer-1)*7+(p_session->>'day')::integer,
    'week_index',(p_session->>'week')::integer,'phase',p_phase,'scheduled_label',btrim(p_session->>'name'),
    'snapshot',jsonb_build_object('snapshotVersion','1',
      'sessionTypeKey',CASE kind WHEN 'lifting' THEN 'strength' ELSE kind END||'.custom',
      'sessionTypeLabel',CASE kind WHEN 'lifting' THEN 'Strength' WHEN 'run' THEN 'Cardio: Run' WHEN 'bike' THEN 'Cardio: Bike'
        WHEN 'swim' THEN 'Cardio: Swim' ELSE 'Workout' END,
      'workoutFormat',CASE WHEN ei>0 THEN 'strength' WHEN kind IN ('run','bike','swim') THEN 'cardio' ELSE 'mixed' END,
      'sessionIntent','general_fitness','contentSubtype','custom',
      'provenance',jsonb_build_object('sourceTemplateId',NULL,'sourceTemplateVersionId',NULL,'templateOrigin',NULL,'isDetached',true,'detachedFromTemplateVersionId',NULL),
      'display',jsonb_build_object('name',btrim(p_session->>'name'),'description',coalesce(p_session->>'notes',''),'defaultDurationMinutes',coalesce(minutes,0),
        'phase',p_phase,'tags','[]'::jsonb,'iconKey',NULL,'accentColor',NULL,'templateKind','workout'),
      'contentType',CASE WHEN ei>0 THEN 'strength_v1' ELSE 'protocol_v1' END,'content',content),
    'workout',jsonb_build_object('name',btrim(p_session->>'name'),'workout_type',kind,'duration_minutes',minutes,
      'notes',coalesce(p_session->>'notes',''),'target_hr_zone',p_session->'target_hr_zone'),
    'steps',step_rows,'exercises',rows);
END; $function$;

-- The program preview shows step ranges and repeats too (last defined in
-- 20261213100000_rep_ranges.sql; only the step keys are new).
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
              'distance_unit',t.distance_unit,'target_type',t.target_type,'target_value',t.target_value,'target_low',t.target_low,'target_high',t.target_high,
              'repeat_count',t.repeat_count,'repeat_group',t.repeat_group,'description',t.description)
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

REVOKE ALL ON FUNCTION private.saker_change_program_session(uuid,uuid,jsonb,text),private.saker_program_step_check(jsonb),
  private.saker_program_pace_text(numeric),private.saker_change_program_view(uuid,uuid,boolean)
  FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
COMMIT;
