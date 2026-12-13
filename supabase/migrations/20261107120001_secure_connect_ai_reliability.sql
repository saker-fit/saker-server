-- Forward only: additive semantic effort, editable snapshot convergence, bounded
-- review retention and live-account fences. Avatars stay in post-images. Never widens delegation.
BEGIN;

ALTER TABLE public.planned_workout_sets ADD COLUMN IF NOT EXISTS target_rir double precision;
ALTER TABLE public.planned_workout_sets ADD CONSTRAINT planned_workout_sets_rir_range
  CHECK (target_rir IS NULL OR target_rir BETWEEN 0 AND 10);
-- Existing legacy rows may contain both targets. Preserve them until the next
-- explicit edit, then the trigger normalizes any changed effort prescription.
CREATE FUNCTION private.saker_planned_effort_exclusive()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $function$
BEGIN
  IF NEW.target_rpe IS NOT NULL AND NEW.target_rir IS NOT NULL THEN
    IF TG_OP='UPDATE' AND NEW.target_rpe IS DISTINCT FROM OLD.target_rpe
      AND NEW.target_rir IS NOT DISTINCT FROM OLD.target_rir THEN NEW.target_rir:=NULL;
    ELSIF TG_OP='UPDATE' AND NEW.target_rir IS DISTINCT FROM OLD.target_rir
      AND NEW.target_rpe IS NOT DISTINCT FROM OLD.target_rpe THEN NEW.target_rpe:=NULL;
    ELSIF TG_OP='UPDATE' AND NEW.target_rpe IS NOT DISTINCT FROM OLD.target_rpe
      AND NEW.target_rir IS NOT DISTINCT FROM OLD.target_rir THEN RETURN NEW;
    ELSE RAISE EXCEPTION 'Choose RPE or RIR.' USING ERRCODE='22023'; END IF;
  END IF;
  RETURN NEW;
END; $function$;
REVOKE ALL ON FUNCTION private.saker_planned_effort_exclusive() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER a_planned_effort_exclusive BEFORE INSERT OR UPDATE ON public.planned_workout_sets
  FOR EACH ROW EXECUTE FUNCTION private.saker_planned_effort_exclusive();

CREATE FUNCTION private.saker_builder_refresh_snapshot(p_user uuid,p_plan bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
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
          'targetReps',prescription.target_reps,'repsText',prescription.target_reps::text,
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
REVOKE ALL ON FUNCTION private.saker_builder_refresh_snapshot(uuid,bigint) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.saker_planner_canonical(p_user uuid,p_type text,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE data jsonb;
BEGIN
  CASE p_type

  WHEN 'training_program' THEN SELECT (to_jsonb(t)-ARRAY['id','user_id','sync_id'])||jsonb_build_object('id',t.sync_id,'legacy_id',t.id) INTO data FROM public.training_programs t WHERE t.user_id=p_user AND t.sync_id=p_id;

  WHEN 'planned_workout' THEN SELECT (to_jsonb(t)-ARRAY['id','user_id','sync_id'])||jsonb_build_object('id',t.sync_id,'legacy_id',t.id,'program_id',(SELECT r.sync_id FROM public.training_programs r WHERE r.id=t.program_id AND r.user_id=p_user),'completed_workout_id',(SELECT r.sync_id FROM public.workouts r WHERE r.id=t.completed_workout_id AND r.user_id=p_user),'superseded_by_planned_workout_id',(SELECT r.sync_id FROM public.planned_workouts r WHERE r.id=t.superseded_by_planned_workout_id AND r.user_id=p_user),'planned_workout_steps',coalesce((SELECT jsonb_agg((to_jsonb(s)-ARRAY['id','user_id','sync_id','target_rir'])||jsonb_build_object('id',s.sync_id,'legacy_id',s.id,'planned_workout_id',t.sync_id) ORDER BY s.step_order,s.id) FROM public.planned_workout_steps s WHERE s.planned_workout_id=t.id),'[]'::jsonb),'planned_workout_exercises',coalesce((SELECT jsonb_agg((to_jsonb(e)-ARRAY['id','user_id','sync_id'])||jsonb_build_object('id',e.sync_id,'legacy_id',e.id,'planned_workout_id',t.sync_id,'planned_workout_sets',coalesce((SELECT jsonb_agg((to_jsonb(s)-ARRAY['id','user_id','sync_id','target_rir'])||jsonb_build_object('id',s.sync_id,'legacy_id',s.id,'planned_workout_exercise_id',e.sync_id) ORDER BY s.set_number,s.id) FROM public.planned_workout_sets s WHERE s.planned_workout_exercise_id=e.id),'[]'::jsonb)) ORDER BY e.order_index,e.id) FROM public.planned_workout_exercises e WHERE e.planned_workout_id=t.id),'[]'::jsonb)) INTO data FROM public.planned_workouts t WHERE t.user_id=p_user AND t.sync_id=p_id;

  WHEN 'planned_recovery' THEN SELECT (to_jsonb(t)-ARRAY['id','user_id','sync_id'])||jsonb_build_object('id',t.sync_id,'legacy_id',t.id,'program_id',(SELECT r.sync_id FROM public.training_programs r WHERE r.id=t.program_id AND r.user_id=p_user)) INTO data FROM public.planned_recovery_sessions t WHERE t.user_id=p_user AND t.sync_id=p_id;

  WHEN 'recovery_session' THEN SELECT (to_jsonb(t)-ARRAY['id','user_id','sync_id'])||jsonb_build_object('id',t.id,'legacy_id',t.id,'planned_recovery_session_id',(SELECT r.sync_id FROM public.planned_recovery_sessions r WHERE r.id=t.planned_recovery_session_id AND r.user_id=p_user)) INTO data FROM public.recovery_sessions t WHERE t.user_id=p_user AND t.id=p_id;

  ELSE RAISE EXCEPTION 'Unknown planner aggregate.' USING ERRCODE='22023';
  END CASE;
  RETURN data;
END;
$function$;

CREATE FUNCTION private.saker_ai_purge_expired_previews(p_batch integer DEFAULT 500)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE removed integer;
BEGIN
  IF p_batch NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'Invalid cleanup batch.' USING ERRCODE='22023'; END IF;
  WITH expired AS (
    SELECT id FROM private.ai_plan_previews WHERE applied_result IS NULL AND expires_at<=clock_timestamp()
    ORDER BY expires_at,id LIMIT p_batch FOR UPDATE SKIP LOCKED
  ) DELETE FROM private.ai_plan_previews p USING expired WHERE p.id=expired.id;
  GET DIAGNOSTICS removed=ROW_COUNT;
  RETURN removed;
END; $function$;
CREATE INDEX ai_plan_previews_expired_pending ON private.ai_plan_previews(expires_at,id) WHERE applied_result IS NULL;
REVOKE ALL ON FUNCTION private.saker_ai_purge_expired_previews(integer) FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
SELECT cron.schedule('connect-ai-expired-preview-retention','* * * * *',
  'SELECT private.saker_ai_purge_expired_previews(500)');

CREATE OR REPLACE FUNCTION private.saker_sync_lock_account(p_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN
  PERFORM 1 FROM auth.users WHERE id=p_user_id FOR KEY SHARE;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM public.account_deletion_requests WHERE user_id=p_user_id
      AND status IN ('in_progress','failed','completed')) THEN
    RAISE EXCEPTION 'The account is unavailable.' USING ERRCODE='42501';
  END IF;
END; $function$;

CREATE FUNCTION public.saker_account_access_allowed()
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE caller uuid:=auth.uid(); sid text:=auth.jwt()->>'session_id';
BEGIN
  IF caller IS NULL OR auth.jwt() ? 'client_id' OR auth.jwt() ? 'saker_scopes'
    OR NOT EXISTS(SELECT 1 FROM auth.users WHERE id=caller)
    OR EXISTS(SELECT 1 FROM public.account_deletion_requests WHERE user_id=caller
      AND status IN ('in_progress','failed','completed')) THEN RETURN false; END IF;
  -- Authenticated gateway requests include Data API and Storage. SQL admin and the
  -- restricted semantic login retain their independent authorization contracts.
  IF current_setting('role',true)='authenticated'
    AND session_user NOT IN ('postgres','supabase_admin') THEN
    IF sid IS NULL OR sid !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RETURN false; END IF;
    RETURN EXISTS(SELECT 1 FROM auth.sessions WHERE id=sid::uuid AND user_id=caller
      AND (not_after IS NULL OR not_after>clock_timestamp()));
  END IF;
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION public.saker_account_access_allowed() FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
GRANT EXECUTE ON FUNCTION public.saker_account_access_allowed() TO authenticated;

-- A request gate also protects legacy definer read RPCs, which bypass table RLS.
-- Storage is a separate gateway and remains protected by its restrictive policy.
CREATE FUNCTION public.saker_primary_request_guard()
RETURNS void LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $function$
BEGIN
  IF current_setting('role',true)='authenticated' THEN
    IF NOT public.saker_account_access_allowed() THEN
      RAISE EXCEPTION 'The authenticated session is unavailable.' USING ERRCODE='28000'; END IF;
  END IF;
END; $function$;
REVOKE ALL ON FUNCTION public.saker_primary_request_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.saker_primary_request_guard() TO anon,authenticated,service_role;
DO $request_config$ DECLARE existing_hook text; BEGIN
  SELECT split_part(setting,'=',2) INTO existing_hook FROM pg_roles r CROSS JOIN LATERAL unnest(r.rolconfig) setting
    WHERE r.rolname='authenticator' AND setting LIKE 'pgrst.db_pre_request=%';
  IF coalesce(existing_hook,'') NOT IN ('','public.saker_primary_request_guard') THEN
    RAISE EXCEPTION 'Preserve and compose the existing Data API pre-request hook before rollout.'; END IF;
  ALTER ROLE authenticator SET pgrst.db_pre_request='public.saker_primary_request_guard';
END; $request_config$;
NOTIFY pgrst,'reload config';

CREATE FUNCTION private.saker_authenticated_write_barrier()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN
  -- Effective SQL privileges can be definer-owned; the authenticated request
  -- identity is still the issuer-controlled JWT. Trusted service cleanup bypasses.
  IF current_setting('role',true)='authenticated'
    AND NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'The account is unavailable.' USING ERRCODE='42501'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END; $function$;
REVOKE ALL ON FUNCTION private.saker_authenticated_write_barrier() FROM PUBLIC,anon,authenticated,service_role,saker_semantic;

DO $fence$ DECLARE relation record; BEGIN
  FOR relation IN SELECT n.nspname,c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind IN ('r','p') AND c.relrowsecurity AND (n.nspname='public' OR (n.nspname='storage' AND c.relname='objects'))
  LOOP
    EXECUTE format('CREATE POLICY saker_live_account ON %I.%I AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.saker_account_access_allowed())) WITH CHECK ((SELECT public.saker_account_access_allowed()))',relation.nspname,relation.relname);
    EXECUTE format('CREATE TRIGGER a_saker_account_write_barrier BEFORE INSERT OR UPDATE OR DELETE ON %I.%I FOR EACH ROW EXECUTE FUNCTION private.saker_authenticated_write_barrier()',relation.nspname,relation.relname);
  END LOOP;
END; $fence$;

CREATE OR REPLACE FUNCTION private.saker_sync_require_caller()
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE caller_id uuid:=auth.uid();
BEGIN
  IF caller_id IS NULL OR NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'Authentication is required.' USING ERRCODE='42501'; END IF;
  IF coalesce(auth.jwt()->>'is_anonymous','false')='true' THEN
    RAISE EXCEPTION 'Anonymous accounts cannot bind a sync replica.' USING ERRCODE='42501'; END IF;
  RETURN caller_id;
END; $function$;

CREATE FUNCTION public.account_deletion_ai_manifest(p_user_id uuid,p_request_id uuid,
  p_after text DEFAULT NULL,p_limit integer DEFAULT 500)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE page jsonb; more boolean; cursor text;
BEGIN
  IF coalesce(current_setting('role',true),'')<>'service_role' THEN RAISE EXCEPTION 'Server cleanup required.' USING ERRCODE='42501'; END IF;
  IF p_limit NOT BETWEEN 1 AND 500 OR (p_after IS NOT NULL AND p_after !~ '^[cp]:[0-9a-f-]{36}$') THEN
    RAISE EXCEPTION 'Invalid manifest page.' USING ERRCODE='22023'; END IF;
  PERFORM 1 FROM public.account_deletion_requests WHERE id=p_request_id AND user_id=p_user_id AND status='in_progress' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active owned deletion request required.' USING ERRCODE='42501'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('cursor',key,'id',id,'connection_id',connection_id) ORDER BY key),'[]') INTO page
  FROM (
    SELECT * FROM (
      SELECT 'c:'||id::text key,id,id connection_id FROM private.ai_connections WHERE user_id=p_user_id
      UNION ALL
      SELECT 'p:'||id::text key,id,connection_id FROM private.ai_plan_previews WHERE user_id=p_user_id AND connection_id IS NOT NULL
    ) owned WHERE p_after IS NULL OR key>p_after ORDER BY key LIMIT p_limit+1
  ) rows;
  more:=jsonb_array_length(page)>p_limit;
  IF more THEN page:=page-p_limit; cursor:=page->(jsonb_array_length(page)-1)->>'cursor'; END IF;
  RETURN jsonb_build_object('request_id',p_request_id,'user_id',p_user_id,
    'connection_ids',coalesce((SELECT jsonb_agg(e->'id' ORDER BY e->>'cursor') FROM jsonb_array_elements(page) e WHERE left(e->>'cursor',2)='c:'),'[]'),
    'preview_ids',coalesce((SELECT jsonb_agg(e->'id' ORDER BY e->>'cursor') FROM jsonb_array_elements(page) e WHERE left(e->>'cursor',2)='p:'),'[]'),
    'preview_connections',coalesce((SELECT jsonb_agg(jsonb_build_object('preview_id',e->'id','connection_id',e->'connection_id') ORDER BY e->>'cursor') FROM jsonb_array_elements(page) e WHERE left(e->>'cursor',2)='p:'),'[]'),
    'next_cursor',cursor);
END; $function$;
REVOKE ALL ON FUNCTION public.account_deletion_ai_manifest(uuid,uuid,text,integer) FROM PUBLIC,anon,authenticated,saker_semantic;
GRANT EXECUTE ON FUNCTION public.account_deletion_ai_manifest(uuid,uuid,text,integer) TO service_role;


CREATE OR REPLACE FUNCTION private.saker_builder_validate(p_operation jsonb)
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
          rules:='{"id":"uuid","set_number":"integer","target_reps":"integer","target_weight_kg":"number?","target_rpe":"number?","target_rir":"number?","set_type":"string?","target_duration_seconds":"integer?"}';
          PERFORM private.saker_nutrition_fields(s,rules,ARRAY(SELECT jsonb_object_keys(rules-'target_rir')));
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

CREATE OR REPLACE FUNCTION private.saker_builder_write(p_user uuid,p_actions jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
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
          INSERT INTO public.planned_workout_sets(sync_id,planned_workout_exercise_id,set_number,target_reps,target_weight_kg,target_rpe,target_rir,set_type,target_duration_seconds)
          VALUES((s->>'id')::uuid,exercise_id,(s->>'set_number')::integer,(s->>'target_reps')::integer,(s->>'target_weight_kg')::float8,
            (s->>'target_rpe')::float8,CASE WHEN s?'target_rir' THEN (s->>'target_rir')::float8 ELSE NULL END,s->>'set_type',(s->>'target_duration_seconds')::integer)
          ON CONFLICT(sync_id) DO UPDATE SET set_number=excluded.set_number,target_reps=excluded.target_reps,target_weight_kg=excluded.target_weight_kg,
            target_rpe=CASE WHEN NOT s?'target_rir' AND excluded.target_rpe IS NULL AND public.planned_workout_sets.target_rir IS NOT NULL THEN NULL ELSE excluded.target_rpe END,
            target_rir=CASE WHEN s?'target_rir' THEN excluded.target_rir WHEN excluded.target_rpe IS NOT NULL THEN NULL ELSE public.planned_workout_sets.target_rir END,set_type=excluded.set_type,target_duration_seconds=excluded.target_duration_seconds;
        END LOOP;
        position:=position+1;
      END LOOP;
      -- Even replacing an empty list emits exactly one reviewed aggregate effect.
      UPDATE public.planned_workouts SET updated_at=now() WHERE user_id=p_user AND id=plan_id;
    END IF;
    IF a->>'action'<>'remove' THEN PERFORM private.saker_builder_refresh_snapshot(p_user,plan_id); END IF;
  END LOOP;
END; $function$;

CREATE OR REPLACE FUNCTION private.saker_builder_detail(p_user uuid,p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $function$
  SELECT jsonb_build_object('id',p_id,'version',e.server_version,'program_id',d->'program_id',
    'name',d->'name','workout_type',d->'workout_type','scheduled_date',d->'scheduled_date','day_of_week',d->'day_of_week',
    'duration_minutes',d->'duration_minutes','notes',d->'notes','target_distance_m',d->'target_distance_m',
    'target_pace_sec_per_km',d->'target_pace_sec_per_km','target_hr_zone',d->'target_hr_zone',
    'completed',d->'is_completed','current',d->'is_current',
    'exercises',coalesce((SELECT jsonb_agg(jsonb_build_object('id',x->'id','catalog_exercise_id',x->'exercise_id',
      'custom_exercise_id',x->'user_exercise_id','name',x->'exercise_name','rest_seconds',x->'rest_timer_seconds',
      'warmup_rest_seconds',x->'warmup_rest_timer_seconds','notes',x->'notes','sets',coalesce((
        SELECT jsonb_agg((s-ARRAY['legacy_id','planned_workout_exercise_id'])||jsonb_build_object(
          'target_rir',physical.target_rir,'target_rpe',CASE WHEN physical.target_rir IS NULL THEN s->'target_rpe' ELSE 'null'::jsonb END) ORDER BY n)
        FROM jsonb_array_elements(x->'planned_workout_sets') WITH ORDINALITY a(s,n)
        LEFT JOIN LATERAL (SELECT ps.target_rir FROM public.planned_workout_sets ps JOIN public.planned_workout_exercises pe ON pe.id=ps.planned_workout_exercise_id
          WHERE pe.user_id=p_user AND ps.sync_id=(s->>'id')::uuid) physical ON true),'[]')) ORDER BY n)
      FROM jsonb_array_elements(d->'planned_workout_exercises') WITH ORDINALITY a(x,n)),'[]'))
  FROM private.sync_entities e CROSS JOIN LATERAL (SELECT e.record->'data' d) data
  WHERE e.user_id=p_user AND e.domain='planner' AND e.entity_type='planned_workout' AND e.entity_id=p_id AND e.change_type='upsert';
$function$;

CREATE FUNCTION private.saker_builder_backfill_legacy_rir()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE repaired integer;
BEGIN
  WITH snapshot_exercises AS (
    SELECT w.user_id,w.id plan_id,ex.value snapshot,
      row_number() OVER(PARTITION BY w.id ORDER BY block.n,ex.n)-1 position
    FROM public.planned_workouts w
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(w.session_snapshot#>'{content,blocks}')='array'
      THEN w.session_snapshot#>'{content,blocks}' ELSE '[]'::jsonb END) WITH ORDINALITY block(value,n)
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(block.value->'exercises')='array'
      THEN block.value->'exercises' ELSE '[]'::jsonb END) WITH ORDINALITY ex(value,n)
    WHERE w.session_snapshot->>'contentType'='strength_v1'
  ), matched AS (
    SELECT pe.id exercise_id,ss.value snapshot_set,
      row_number() OVER(PARTITION BY pe.id ORDER BY CASE WHEN ss.value->>'setOrder' ~ '^[0-9]{1,3}$' THEN (ss.value->>'setOrder')::integer ELSE 0 END,ss.n) set_number
    FROM snapshot_exercises se JOIN public.planned_workout_exercises pe
      ON pe.user_id=se.user_id AND pe.planned_workout_id=se.plan_id AND pe.order_index=se.position
      AND ((se.snapshot#>>'{exerciseRef,sourceType}'='official' AND pe.exercise_id::text=se.snapshot#>>'{exerciseRef,sourceId}')
        OR (se.snapshot#>>'{exerciseRef,sourceType}'='user' AND pe.user_exercise_id::text=se.snapshot#>>'{exerciseRef,sourceId}'))
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(se.snapshot->'warmupSets')='array' THEN se.snapshot->'warmupSets' ELSE '[]'::jsonb END
      || CASE WHEN jsonb_typeof(se.snapshot->'workingSets')='array' THEN se.snapshot->'workingSets' ELSE '[]'::jsonb END) WITH ORDINALITY ss(value,n)
    WHERE NOT EXISTS(SELECT 1 FROM public.planned_workout_exercises duplicate
      WHERE duplicate.planned_workout_id=pe.planned_workout_id AND duplicate.order_index=pe.order_index AND duplicate.id<>pe.id
      AND duplicate.exercise_id IS NOT DISTINCT FROM pe.exercise_id AND duplicate.user_exercise_id IS NOT DISTINCT FROM pe.user_exercise_id)
  ), candidates AS (
    SELECT s.id,CASE WHEN jsonb_typeof(m.snapshot_set->'targetRir')='number' THEN
      CASE WHEN (m.snapshot_set->>'targetRir')::numeric BETWEEN 0 AND 10 THEN (m.snapshot_set->>'targetRir')::float8 END END rir
    FROM matched m JOIN public.planned_workout_sets s ON s.planned_workout_exercise_id=m.exercise_id AND s.set_number=m.set_number
    WHERE s.target_rpe IS NULL AND s.target_rir IS NULL AND s.target_duration_seconds IS NULL
      AND s.target_reps::numeric=CASE WHEN jsonb_typeof(m.snapshot_set->'targetReps')='number' THEN (m.snapshot_set->>'targetReps')::numeric ELSE 0 END
      AND coalesce(s.target_weight_kg,0)::numeric=CASE WHEN jsonb_typeof(m.snapshot_set->'targetWeightKg')='number' THEN (m.snapshot_set->>'targetWeightKg')::numeric ELSE 0 END
  ) UPDATE public.planned_workout_sets s SET target_rir=c.rir FROM candidates c WHERE s.id=c.id AND c.rir IS NOT NULL;
  GET DIAGNOSTICS repaired=ROW_COUNT;
  RETURN repaired;
END; $function$;
REVOKE ALL ON FUNCTION private.saker_builder_backfill_legacy_rir() FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
SELECT private.saker_builder_backfill_legacy_rir();
NOTIFY pgrst,'reload schema';
CREATE FUNCTION public.import_history_workout(p_expected_user_id uuid,payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE caller uuid:=private.saker_sync_require_caller();
BEGIN
  IF caller IS DISTINCT FROM p_expected_user_id OR auth.jwt() ? 'client_id' OR auth.jwt() ? 'saker_scopes' THEN
    RAISE EXCEPTION 'The import account changed.' USING ERRCODE='42501'; END IF;
  PERFORM private.saker_sync_lock_account(caller);
  RETURN public.import_hevy_workout(payload);
END; $function$;
REVOKE ALL ON FUNCTION public.import_history_workout(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
GRANT EXECUTE ON FUNCTION public.import_history_workout(uuid,jsonb) TO authenticated;
COMMIT;
