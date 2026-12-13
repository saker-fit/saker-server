-- First-party web Builder writes are one transaction, with the same account,
-- relation and stream barriers as mobile/AI synchronization. No hosted mutation.
BEGIN;

CREATE TABLE private.web_builder_receipts (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('publish','template')),
  request_digest text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(user_id,request_id)
);
ALTER TABLE private.web_builder_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.web_builder_receipts FROM PUBLIC,anon,authenticated,service_role;
COMMENT ON TABLE private.web_builder_receipts IS 'Minimal first-party Builder idempotency receipts; no credentials or request content; erased with account.';

CREATE FUNCTION private.web_builder_owner() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE owner uuid:=auth.uid();
BEGIN
  IF owner IS NULL OR auth.jwt()->>'role' IS DISTINCT FROM 'authenticated'
    OR auth.jwt() ? 'client_id' OR auth.jwt() ? 'saker_scopes'
    OR coalesce((auth.jwt()->>'is_anonymous')::boolean,false)
    OR NOT EXISTS(SELECT 1 FROM auth.users WHERE id=owner)
    OR NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'First-party authentication required.' USING ERRCODE='42501';
  END IF;
  RETURN owner;
END; $$;

CREATE FUNCTION private.web_builder_revision(p_owner uuid,p_plan bigint) RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' AS $$
  SELECT md5(jsonb_build_array(p.id,p.updated_at,coalesce(s.current_cursor,0))::text)
  FROM public.training_programs p LEFT JOIN private.sync_streams s
    ON s.user_id=p.user_id AND s.domain='planner'
  WHERE p.id=p_plan AND p.user_id=p_owner;
$$;

CREATE FUNCTION public.get_builder_plan_revision(p_plan_id bigint) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE owner uuid:=private.web_builder_owner(); program jsonb;
BEGIN
  SELECT to_jsonb(p) INTO program FROM public.training_programs p WHERE p.id=p_plan_id AND p.user_id=owner;
  IF program IS NULL THEN RAISE EXCEPTION 'Plan not found.' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('program',program,'revision',private.web_builder_revision(owner,p_plan_id));
END; $$;

CREATE FUNCTION private.web_builder_validate_snapshot(p_owner uuid,p_snapshot jsonb) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE ref jsonb; snapshot_template_id uuid:=(p_snapshot->'provenance'->>'sourceTemplateId')::uuid;
  snapshot_version_id uuid:=(p_snapshot->'provenance'->>'sourceTemplateVersionId')::uuid;
BEGIN
  IF p_snapshot IS NULL OR NOT coalesce(public.session_snapshot_is_valid(p_snapshot),false) THEN
    RAISE EXCEPTION 'Invalid session snapshot.' USING ERRCODE='22023'; END IF;
  IF snapshot_template_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.templates t
    JOIN public.template_versions v ON v.template_id=t.id AND v.id=snapshot_version_id
    WHERE t.id=snapshot_template_id AND (t.origin='system' OR t.owner_user_id=p_owner)) THEN
    RAISE EXCEPTION 'Template source not available.' USING ERRCODE='42501'; END IF;
  FOR ref IN SELECT jsonb_path_query(p_snapshot,'$.content.blocks[*].exercises[*].exerciseRef') LOOP
    IF (ref->>'sourceType'='user' AND NOT EXISTS(SELECT 1 FROM public.user_exercises WHERE id=(ref->>'sourceId')::uuid AND user_id=p_owner))
      OR (ref->>'sourceType'='official' AND NOT EXISTS(SELECT 1 FROM public.exercises WHERE id=(ref->>'sourceId')::uuid)) THEN
      RAISE EXCEPTION 'Exercise source not available.' USING ERRCODE='42501'; END IF;
  END LOOP;
END; $$;

CREATE FUNCTION private.web_builder_materialize(p_owner uuid,p_plan_session bigint,p_row jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE previous public.planned_workouts%ROWTYPE; workout_value public.planned_workouts%ROWTYPE;
  exercise public.planned_workout_exercises%ROWTYPE; set_row public.planned_workout_sets%ROWTYPE;
  step public.planned_workout_steps%ROWTYPE; item jsonb; set_item jsonb;
  workout_id bigint; exercise_id bigint; old_id bigint; action text; digest text:=md5(p_row::text);
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.plan_sessions s JOIN public.training_programs p ON p.id=s.plan_id
    WHERE s.id=p_plan_session AND p.id=(p_row->>'program_id')::bigint AND p.user_id=p_owner) THEN
    RAISE EXCEPTION 'Plan session not owned.' USING ERRCODE='42501'; END IF;
  PERFORM private.web_builder_validate_snapshot(p_owner,p_row->'session_snapshot');
  SELECT * INTO previous FROM public.planned_workouts
    WHERE plan_session_id=p_plan_session AND user_id=p_owner AND is_current FOR UPDATE;
  IF FOUND AND previous.materialization_hash=digest THEN
    RETURN jsonb_build_object('id',previous.id,'action','unchanged'); END IF;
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
      source_template_id,source_template_version_id,session_snapshot,materialization_hash,is_current)
    VALUES(p_owner,workout_value.program_id,workout_value.name,workout_value.workout_type,workout_value.scheduled_date,workout_value.day_of_week,
      workout_value.sort_order,workout_value.duration_minutes,workout_value.notes,workout_value.target_hr_zone,p_plan_session,workout_value.builder_session_type_key,workout_value.builder_session_type_label,
      workout_value.source_template_id,workout_value.source_template_version_id,workout_value.session_snapshot,digest,true) RETURNING id INTO workout_id;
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
    INSERT INTO public.planned_workout_steps(user_id,planned_workout_id,step_order,step_type,duration_type,duration_value,distance_unit,
      target_type,target_value,target_low,target_high,repeat_count,repeat_group,description,notes)
    VALUES(p_owner,workout_id,step.step_order,step.step_type,step.duration_type,step.duration_value,step.distance_unit,
      step.target_type,step.target_value,step.target_low,step.target_high,step.repeat_count,step.repeat_group,step.description,step.notes);
  END LOOP;
  FOR item IN SELECT value FROM jsonb_array_elements(coalesce(p_row->'exercises','[]')) LOOP
    exercise:=jsonb_populate_record(NULL::public.planned_workout_exercises,item);
    INSERT INTO public.planned_workout_exercises(user_id,planned_workout_id,exercise_id,user_exercise_id,exercise_name,order_index,
      target_sets,target_reps,rest_timer_seconds,warmup_rest_timer_seconds,notes)
    VALUES(p_owner,workout_id,exercise.exercise_id,exercise.user_exercise_id,exercise.exercise_name,exercise.order_index,
      exercise.target_sets,exercise.target_reps,exercise.rest_timer_seconds,exercise.warmup_rest_timer_seconds,exercise.notes) RETURNING id INTO exercise_id;
    FOR set_item IN SELECT value FROM jsonb_array_elements(coalesce(item->'sets','[]')) LOOP
      set_row:=jsonb_populate_record(NULL::public.planned_workout_sets,set_item);
      INSERT INTO public.planned_workout_sets(planned_workout_exercise_id,set_number,target_reps,target_weight_kg,target_rpe,target_rir,target_duration_seconds,set_type)
      VALUES(exercise_id,set_row.set_number,set_row.target_reps,set_row.target_weight_kg,set_row.target_rpe,set_row.target_rir,set_row.target_duration_seconds,set_row.set_type);
    END LOOP;
  END LOOP;
  RETURN jsonb_build_object('id',workout_id,'action',action);
END; $$;

CREATE FUNCTION public.publish_builder_plan(p_request_id uuid,p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $$
<<builder_write>>
DECLARE owner uuid:=private.web_builder_owner(); receipt private.web_builder_receipts%ROWTYPE;
  program public.training_programs%ROWTYPE; session public.plan_sessions%ROWTYPE;
  entry jsonb; row_data jsonb; snapshot jsonb; materialized jsonb; item jsonb; effect jsonb;
  plan_id bigint; session_id bigint; touched_ids bigint[]:='{}'; session_ids bigint[]:='{}';
  identities jsonb:='{}'; result jsonb; touched jsonb; nutrition_touched jsonb; nutrition_id bigint;
  nutrition public.nutrition_goal_targets%ROWTYPE; timezone_name text; sort_index integer:=0;
  digest text:=md5(p_payload::text); start_date date; publish_mode text:=p_payload->>'mode';
BEGIN
  IF p_request_id IS NULL OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR octet_length(p_payload::text)>5000000
    OR publish_mode IS NULL OR publish_mode NOT IN ('create_new','update_current') OR p_payload->>'name' IS NULL OR char_length(trim(p_payload->>'name')) NOT BETWEEN 1 AND 200
    OR char_length(coalesce(p_payload->>'description',''))>1000 OR jsonb_typeof(p_payload->'sessions') IS DISTINCT FROM 'array'
    OR jsonb_typeof(p_payload->'phase_schedule') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_payload->'sessions') NOT BETWEEN 1 AND 10000
    OR (SELECT count(*)<>count(DISTINCT value->>'client_id') FROM jsonb_array_elements(p_payload->'sessions')) THEN
    RAISE EXCEPTION 'Invalid Builder request.' USING ERRCODE='22023'; END IF;
  PERFORM private.saker_sync_lock_account(owner);
  PERFORM private.saker_planner_lock_tables();
  LOCK TABLE public.nutrition_goal_plans,public.nutrition_goal_preferences,public.nutrition_goal_targets IN SHARE ROW EXCLUSIVE MODE;
  INSERT INTO private.sync_streams(user_id,domain) VALUES(owner,'planner'),(owner,'workout'),(owner,'nutrition') ON CONFLICT DO NOTHING;
  PERFORM 1 FROM private.sync_streams WHERE user_id=owner AND domain IN ('planner','workout','nutrition') ORDER BY domain FOR UPDATE;
  SELECT * INTO receipt FROM private.web_builder_receipts WHERE user_id=owner AND request_id=p_request_id;
  IF FOUND THEN
    IF receipt.kind<>'publish' OR receipt.request_digest<>digest THEN RAISE EXCEPTION 'Request ID already used.' USING ERRCODE='22023'; END IF;
    RETURN receipt.result;
  END IF;
  IF publish_mode='update_current' THEN
    SELECT * INTO program FROM public.training_programs WHERE id=(p_payload->>'loaded_program_id')::bigint AND user_id=owner AND is_active FOR UPDATE;
    IF NOT FOUND OR p_payload->>'expected_revision' IS NULL
      OR private.web_builder_revision(owner,program.id) IS DISTINCT FROM p_payload->>'expected_revision' THEN
      RAISE EXCEPTION 'The plan changed. Reload it before updating.' USING ERRCODE='40001'; END IF;
    plan_id:=program.id; start_date:=program.start_date;
  ELSE start_date:=(p_payload->>'start_date')::date;
  END IF;
  IF start_date IS NULL THEN RAISE EXCEPTION 'A valid start date is required.' USING ERRCODE='22023'; END IF;
  INSERT INTO private.planner_sync_write_context(transaction_id,user_id) VALUES(pg_current_xact_id(),owner);
  INSERT INTO private.nutrition_sync_write_context(transaction_id,user_id) VALUES(pg_current_xact_id(),owner);
  IF publish_mode='create_new' THEN
    INSERT INTO public.training_programs(user_id,name,description,is_active,start_date,phase_schedule)
      VALUES(owner,p_payload->>'name',coalesce(p_payload->>'description',''),false,start_date,p_payload->'phase_schedule') RETURNING id INTO plan_id;
  ELSE
    UPDATE public.training_programs SET name=p_payload->>'name',description=coalesce(p_payload->>'description',''),phase_schedule=p_payload->'phase_schedule' WHERE id=plan_id;
  END IF;
  FOR entry IN SELECT value FROM jsonb_array_elements(p_payload->'sessions') LOOP
    snapshot:=entry->'snapshot'; PERFORM private.web_builder_validate_snapshot(owner,snapshot);
    session_id:=CASE WHEN publish_mode='update_current' THEN (entry->>'plan_session_id')::bigint ELSE NULL END;
    IF session_id IS NOT NULL AND session_id=ANY(session_ids) THEN
      RAISE EXCEPTION 'Loaded session no longer belongs to this plan.' USING ERRCODE='42501'; END IF;
    -- Explicit ownership comparison avoids trusting any user IDs in the request.
    IF session_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.plan_sessions s WHERE s.id=session_id AND s.plan_id=builder_write.plan_id) THEN
      RAISE EXCEPTION 'Loaded session not owned.' USING ERRCODE='42501'; END IF;
    row_data:=jsonb_build_object('plan_id',plan_id,'relative_day',entry->'relative_day','week_index',entry->'week_index',
      'phase',entry->'phase','scheduled_label',entry->'scheduled_label','source_template_id',snapshot->'provenance'->'sourceTemplateId',
      'source_template_version_id',snapshot->'provenance'->'sourceTemplateVersionId','session_type_key',snapshot->'sessionTypeKey',
      'session_type_label',snapshot->'sessionTypeLabel','session_snapshot',snapshot,'is_detached',snapshot->'provenance'->'isDetached',
      'detached_from_template_at',CASE WHEN (snapshot->'provenance'->>'isDetached')::boolean THEN clock_timestamp() ELSE NULL END,
      'detached_from_template_version_id',snapshot->'provenance'->'detachedFromTemplateVersionId');
    session:=jsonb_populate_record(NULL::public.plan_sessions,row_data);
    IF session.relative_day IS NULL OR session.week_index IS NULL OR session.relative_day NOT BETWEEN 1 AND 1400 OR session.week_index NOT BETWEEN 1 AND 200 THEN
      RAISE EXCEPTION 'Invalid session day/week.' USING ERRCODE='22023'; END IF;
    IF session_id IS NULL THEN
      INSERT INTO public.plan_sessions(plan_id,relative_day,week_index,phase,scheduled_label,source_template_id,source_template_version_id,
        session_type_key,session_type_label,session_snapshot,is_detached,detached_from_template_at,detached_from_template_version_id)
      VALUES(plan_id,session.relative_day,session.week_index,session.phase,session.scheduled_label,session.source_template_id,session.source_template_version_id,
        session.session_type_key,session.session_type_label,snapshot,session.is_detached,session.detached_from_template_at,session.detached_from_template_version_id) RETURNING id INTO session_id;
    ELSE
      UPDATE public.plan_sessions SET relative_day=session.relative_day,week_index=session.week_index,phase=session.phase,scheduled_label=session.scheduled_label,
        source_template_id=session.source_template_id,source_template_version_id=session.source_template_version_id,session_type_key=session.session_type_key,
        session_type_label=session.session_type_label,session_snapshot=snapshot,is_detached=session.is_detached,
        detached_from_template_at=session.detached_from_template_at,detached_from_template_version_id=session.detached_from_template_version_id WHERE id=session_id;
    END IF;
    session_ids:=array_append(session_ids,session_id);
    row_data:=entry->'workout'||jsonb_build_object('program_id',plan_id,'sort_order',sort_index,
      'scheduled_date',start_date+session.relative_day-1,'day_of_week',extract(isodow FROM start_date+session.relative_day-1)::integer-1,
      'builder_session_type_key',session.session_type_key,'builder_session_type_label',session.session_type_label,
      'source_template_id',session.source_template_id,'source_template_version_id',session.source_template_version_id,'session_snapshot',snapshot,
      'steps',coalesce(entry->'steps','[]'),'exercises',coalesce(entry->'exercises','[]'));
    materialized:=private.web_builder_materialize(owner,session_id,row_data);
    touched_ids:=array_append(touched_ids,(materialized->>'id')::bigint);
    identities:=identities||jsonb_build_object(entry->>'client_id',jsonb_build_object('originalPlanSessionId',session_id,'originalPlannedWorkoutId',materialized->'id'));
    sort_index:=sort_index+1;
  END LOOP;
  UPDATE public.planned_workouts SET is_current=false,superseded_at=clock_timestamp()
    WHERE user_id=owner AND program_id=plan_id AND is_current AND NOT id=ANY(touched_ids);
  IF p_payload->'nutrition_targets' IS NOT NULL AND p_payload->'nutrition_targets'<>'null'::jsonb THEN
    IF jsonb_typeof(p_payload->'nutrition_targets')<>'array' OR jsonb_array_length(p_payload->'nutrition_targets')>1400 THEN
      RAISE EXCEPTION 'Invalid nutrition targets.' USING ERRCODE='22023'; END IF;
    SELECT timezone INTO timezone_name FROM public.user_profiles WHERE id=owner;
    IF timezone_name IS NULL OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=timezone_name) THEN timezone_name:='UTC'; END IF;
    SELECT id INTO nutrition_id FROM public.nutrition_goal_plans WHERE user_id=owner AND is_active AND mode IN ('builder_static','builder_dynamic') ORDER BY id DESC LIMIT 1;
    IF jsonb_array_length(p_payload->'nutrition_targets')=0 THEN
      UPDATE public.nutrition_goal_plans SET is_active=false WHERE user_id=owner AND is_active AND mode IN ('builder_static','builder_dynamic');
    ELSE
      UPDATE public.nutrition_goal_plans SET is_active=false WHERE user_id=owner AND is_active AND (nutrition_id IS NULL OR id<>nutrition_id);
      IF nutrition_id IS NULL THEN
        INSERT INTO public.nutrition_goal_plans(user_id,mode,goal_direction,goal_pace,is_active,same_every_day,start_date,timezone)
          VALUES(owner,'builder_static','maintain','moderate',true,false,start_date,timezone_name) RETURNING id INTO nutrition_id;
      ELSE
        UPDATE public.nutrition_goal_plans SET start_date=builder_write.start_date,timezone=timezone_name,same_every_day=false WHERE id=nutrition_id;
        DELETE FROM public.nutrition_goal_targets t WHERE t.plan_id=nutrition_id AND t.user_id=owner;
      END IF;
      UPDATE public.nutrition_goal_plans SET mode=CASE WHEN EXISTS(SELECT 1 FROM jsonb_array_elements(p_payload->'nutrition_targets') t WHERE t->>'tdee_offset_kcal' IS NOT NULL) THEN 'builder_dynamic' ELSE 'builder_static' END WHERE id=nutrition_id;
      FOR item IN SELECT value FROM jsonb_array_elements(p_payload->'nutrition_targets') LOOP
        nutrition:=jsonb_populate_record(NULL::public.nutrition_goal_targets,item);
        IF nutrition.day_index NOT BETWEEN 0 AND 1399 THEN RAISE EXCEPTION 'Invalid nutrition day.' USING ERRCODE='22023'; END IF;
        INSERT INTO public.nutrition_goal_targets(plan_id,user_id,day_index,calorie_target,protein_g,carbs_g,fat_g,tdee_offset_kcal,protein_multiplier_bw,carb_percentage)
          VALUES(nutrition_id,owner,nutrition.day_index,nutrition.calorie_target,nutrition.protein_g,nutrition.carbs_g,nutrition.fat_g,nutrition.tdee_offset_kcal,nutrition.protein_multiplier_bw,nutrition.carb_percentage);
      END LOOP;
    END IF;
  END IF;
  UPDATE public.training_programs SET is_active=false WHERE user_id=owner AND is_active AND id<>plan_id;
  UPDATE public.training_programs SET is_active=true WHERE id=plan_id AND user_id=owner;
  DELETE FROM private.planner_sync_write_context WHERE transaction_id=pg_current_xact_id() RETURNING planner_sync_write_context.touched INTO touched;
  FOR effect IN SELECT DISTINCT value FROM jsonb_array_elements(touched) ORDER BY value LOOP
    PERFORM private.saker_planner_capture(owner,effect->>'entity_type',(effect->>'entity_id')::uuid,true);
  END LOOP;
  DELETE FROM private.nutrition_sync_write_context WHERE transaction_id=pg_current_xact_id() RETURNING nutrition_sync_write_context.touched INTO nutrition_touched;
  FOR effect IN SELECT DISTINCT value FROM jsonb_array_elements(nutrition_touched) ORDER BY value LOOP
    PERFORM private.saker_nutrition_capture(owner,effect->>'entity_type',(effect->>'entity_id')::uuid,true);
  END LOOP;
  result:=jsonb_build_object('status','saved','programId',plan_id,'revision',private.web_builder_revision(owner,plan_id),'sessionIdentityByClientId',identities);
  INSERT INTO private.web_builder_receipts(user_id,request_id,kind,request_digest,result) VALUES(owner,p_request_id,'publish',digest,result);
  RETURN result;
END; $$;

CREATE FUNCTION public.edit_builder_template(p_request_id uuid,p_template_id uuid,p_version_id uuid,p_edits jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE owner uuid:=private.web_builder_owner(); template public.templates%ROWTYPE; source public.template_versions%ROWTYPE;
  new_template uuid; new_version uuid; next_version integer; result jsonb; receipt private.web_builder_receipts%ROWTYPE;
  digest text:=md5(jsonb_build_array(p_template_id,p_version_id,p_edits)::text);
BEGIN
  IF p_request_id IS NULL OR jsonb_typeof(p_edits) IS DISTINCT FROM 'object' OR p_edits='{}'::jsonb OR octet_length(p_edits::text)>4096
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_edits) k WHERE k NOT IN ('name','defaultDurationMinutes','genericWorkoutType')) THEN
    RAISE EXCEPTION 'Invalid template edits.' USING ERRCODE='22023'; END IF;
  IF (p_edits ? 'name' AND jsonb_typeof(p_edits->'name') IS DISTINCT FROM 'string')
    OR (p_edits ? 'genericWorkoutType' AND jsonb_typeof(p_edits->'genericWorkoutType') IS DISTINCT FROM 'string')
    OR (p_edits ? 'defaultDurationMinutes' AND (jsonb_typeof(p_edits->'defaultDurationMinutes') IS DISTINCT FROM 'number'
      OR p_edits->>'defaultDurationMinutes' !~ '^[0-9]+$')) THEN
    RAISE EXCEPTION 'Invalid template field types.' USING ERRCODE='22023'; END IF;
  PERFORM private.saker_sync_lock_account(owner);
  SELECT * INTO receipt FROM private.web_builder_receipts WHERE user_id=owner AND request_id=p_request_id;
  IF FOUND THEN
    IF receipt.kind<>'template' OR receipt.request_digest<>digest THEN RAISE EXCEPTION 'Request ID already used.' USING ERRCODE='22023'; END IF;
    RETURN receipt.result;
  END IF;
  SELECT * INTO template FROM public.templates WHERE id=p_template_id AND (origin='system' OR owner_user_id=owner) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Template not available.' USING ERRCODE='42501'; END IF;
  SELECT * INTO source FROM public.template_versions WHERE id=p_version_id AND template_id=p_template_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Version does not belong to template.' USING ERRCODE='42501'; END IF;
  IF template.latest_version_id IS DISTINCT FROM p_version_id THEN RAISE EXCEPTION 'Template changed. Reload before editing.' USING ERRCODE='40001'; END IF;
  IF p_edits ? 'name' THEN source.name:=p_edits->>'name'; END IF;
  IF p_edits ? 'defaultDurationMinutes' THEN source.default_duration_minutes:=(p_edits->>'defaultDurationMinutes')::integer; END IF;
  IF p_edits ? 'genericWorkoutType' THEN source.generic_workout_type:=p_edits->>'genericWorkoutType'; END IF;
  IF char_length(trim(source.name)) NOT BETWEEN 1 AND 200 OR source.default_duration_minutes NOT BETWEEN 0 AND 1440 THEN
    RAISE EXCEPTION 'Invalid template name or duration.' USING ERRCODE='22023'; END IF;
  IF template.origin='system' THEN
    INSERT INTO public.templates(owner_user_id,origin,lifecycle_state) VALUES(owner,'user','active') RETURNING id INTO new_template;
    next_version:=1;
  ELSE new_template:=p_template_id;
    SELECT coalesce(max(version_number),0)+1 INTO next_version FROM public.template_versions WHERE template_id=new_template;
  END IF;
  INSERT INTO public.template_versions(template_id,version_number,template_kind,generic_workout_type,template_type,content_type,content_subtype,
    session_type_key,session_type_label,name,description,default_phase,default_duration_minutes,tags,icon_key,accent_color,content,created_by_user_id,
    duplicated_from_template_id,duplicated_from_version_id)
  VALUES(new_template,next_version,source.template_kind,source.generic_workout_type,source.template_type,source.content_type,source.content_subtype,
    source.session_type_key,source.session_type_label,source.name,source.description,source.default_phase,source.default_duration_minutes,source.tags,source.icon_key,
    source.accent_color,source.content,owner,CASE WHEN template.origin='system' THEN p_template_id ELSE NULL END,CASE WHEN template.origin='system' THEN p_version_id ELSE NULL END)
    RETURNING id INTO new_version;
  UPDATE public.templates SET latest_version_id=new_version WHERE id=new_template;
  IF template.origin='system' THEN
    INSERT INTO public.user_template_preferences(user_id,template_id,is_pinned,visibility_state) VALUES(owner,p_template_id,false,'hidden')
      ON CONFLICT(user_id,template_id) DO UPDATE SET visibility_state='hidden';
  END IF;
  result:=jsonb_build_object('templateId',new_template,'templateVersionId',new_version);
  INSERT INTO private.web_builder_receipts(user_id,request_id,kind,request_digest,result) VALUES(owner,p_request_id,'template',digest,result);
  RETURN result;
END; $$;

REVOKE ALL ON FUNCTION private.web_builder_owner(),private.web_builder_revision(uuid,bigint),
  private.web_builder_validate_snapshot(uuid,jsonb),private.web_builder_materialize(uuid,bigint,jsonb)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.get_builder_plan_revision(bigint),public.publish_builder_plan(uuid,jsonb),public.edit_builder_template(uuid,uuid,uuid,jsonb)
  FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.get_builder_plan_revision(bigint),public.publish_builder_plan(uuid,jsonb),public.edit_builder_template(uuid,uuid,uuid,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
