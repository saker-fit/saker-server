-- Forward only: an account with years of history can be deleted.
--
-- Review of build 142: with 15,000 food logs and 900 workouts, delete_account_owned_data passed the
-- 8 second limit every time. Every deleted row also wrote a sync record, a performance request and
-- a progression request for the account that was being erased, most of them while committing. The
-- account stayed locked with its data in place, and trying again failed the same way.
--
-- 1. While an account is being erased (app.account_deletion, set for that transaction only), these
--    triggers skip deleted rows. The account's sync history goes with it, so nothing needs them.
-- 2. The function may take 120 seconds. PostgREST applies a function's own statement_timeout
--    before it starts the call.
-- Running this file again changes nothing.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION private.saker_sync_nutrition_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE data jsonb; states jsonb; owner uuid; identity uuid; legacy text; kind text;
BEGIN
 IF TG_OP='DELETE' AND current_setting('app.account_deletion',true)='on' THEN RETURN NULL; END IF;
 states:=CASE WHEN TG_OP='INSERT' THEN jsonb_build_array(to_jsonb(NEW)) WHEN TG_OP='DELETE' THEN jsonb_build_array(to_jsonb(OLD)) ELSE jsonb_build_array(to_jsonb(OLD),to_jsonb(NEW)) END;
 FOR data IN SELECT value FROM jsonb_array_elements(states) LOOP
  kind:=CASE TG_TABLE_NAME
   WHEN 'food_logs' THEN 'food_log'
   WHEN 'fasting_sessions' THEN 'fasting_session'
   WHEN 'recipes' THEN 'recipe'
   WHEN 'custom_foods' THEN 'custom_food'
   WHEN 'library_favorites' THEN 'library_favorite'
   WHEN 'nutrition_goal_plans' THEN 'nutrition_goal'
   WHEN 'nutrition_checkins' THEN 'nutrition_checkin'
   WHEN 'nutrition_goal_preferences' THEN 'nutrition_preferences'
   WHEN 'tdee_excluded_days' THEN 'tdee_day_decision'
   ELSE NULL END;
  IF kind IS NOT NULL THEN
   owner:=(data->>'user_id')::uuid;
   legacy:=CASE WHEN kind='nutrition_preferences' THEN data->>'user_id' ELSE data->>'id' END;
   identity:=CASE WHEN kind='fasting_session' THEN legacy::uuid ELSE (data->>'sync_id')::uuid END;
  ELSIF TG_TABLE_NAME='recipe_ingredients' THEN
   SELECT user_id,sync_id,id::text INTO owner,identity,legacy FROM public.recipes WHERE id=(data->>'recipe_id')::bigint;
   IF NOT FOUND THEN CONTINUE; END IF; kind:='recipe';
  ELSIF TG_TABLE_NAME='nutrition_goal_targets' THEN
   SELECT user_id,sync_id,id::text INTO owner,identity,legacy FROM public.nutrition_goal_plans WHERE id=(data->>'plan_id')::bigint AND user_id=(data->>'user_id')::uuid;
   IF NOT FOUND THEN CONTINUE; END IF; kind:='nutrition_goal';
  ELSE RAISE EXCEPTION 'Unknown nutrition capture table'; END IF;
  PERFORM private.saker_sync_capture_nutrition(owner,kind,identity,legacy);
 END LOOP;
 RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_workout_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE data jsonb; parent bigint; owner uuid; identity uuid;
BEGIN
 IF TG_OP='DELETE' AND current_setting('app.account_deletion',true)='on' THEN RETURN NULL; END IF;
 data:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
 IF TG_TABLE_NAME='workouts' THEN
  parent:=(data->>'id')::bigint;owner:=(data->>'user_id')::uuid;identity:=(data->>'sync_id')::uuid;
 ELSE
  parent:=CASE WHEN TG_TABLE_NAME='workout_exercises' THEN (data->>'workout_id')::bigint ELSE
   (SELECT workout_id FROM public.workout_exercises WHERE id=(data->>'workout_exercise_id')::bigint) END;
  SELECT user_id,sync_id INTO owner,identity FROM public.workouts WHERE id=parent;
  IF NOT FOUND THEN RETURN NULL; END IF;
 END IF;
 -- Unchanged since its last capture in this transaction: the capture would
 -- rebuild an identical snapshot and write nothing.
 DELETE FROM private.sync_capture_pending
  WHERE transaction_id=pg_catalog.pg_current_xact_id() AND aggregate='workout' AND parent_id=parent;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM private.saker_sync_capture_workout(owner,identity,parent);
 RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_health_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE data jsonb:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
 kind text:=CASE TG_TABLE_NAME WHEN 'health_activities' THEN 'health_activity' ELSE 'health_summary' END;
BEGIN
 IF TG_OP='DELETE' AND current_setting('app.account_deletion',true)='on' THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=(data->>'user_id')::uuid) THEN RETURN NULL; END IF;
 PERFORM private.saker_sync_health_register((data->>'user_id')::uuid,kind,(data->>'sync_id')::uuid,(data->>'id')::bigint,data);
 PERFORM private.saker_sync_capture_health((data->>'user_id')::uuid,kind,(data->>'sync_id')::uuid);
 RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_planner_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE data jsonb; states jsonb; item jsonb; owner uuid; identity uuid; legacy text; kind text; parent bigint;
BEGIN
 IF TG_OP='DELETE' AND current_setting('app.account_deletion',true)='on' THEN RETURN NULL; END IF;
 states:=CASE WHEN TG_OP='INSERT' THEN jsonb_build_array(to_jsonb(NEW)) WHEN TG_OP='DELETE' THEN jsonb_build_array(to_jsonb(OLD)) ELSE jsonb_build_array(to_jsonb(OLD),to_jsonb(NEW)) END;
 FOR data IN SELECT value FROM jsonb_array_elements(states) LOOP
  kind:=CASE TG_TABLE_NAME WHEN 'training_programs' THEN 'training_program' WHEN 'planned_workouts' THEN 'planned_workout' WHEN 'planned_recovery_sessions' THEN 'planned_recovery' WHEN 'recovery_sessions' THEN 'recovery_session' ELSE NULL END;
  IF kind IS NOT NULL THEN
   owner:=(data->>'user_id')::uuid; legacy:=data->>'id';
   identity:=CASE WHEN kind='recovery_session' THEN legacy::uuid ELSE (data->>'sync_id')::uuid END;
  ELSE
   parent:=CASE WHEN TG_TABLE_NAME='planned_workout_sets' THEN (SELECT planned_workout_id FROM public.planned_workout_exercises WHERE id=(data->>'planned_workout_exercise_id')::bigint) ELSE (data->>'planned_workout_id')::bigint END;
   SELECT user_id,sync_id,id::text INTO owner,identity,legacy FROM public.planned_workouts WHERE id=parent;
   IF NOT FOUND THEN CONTINUE; END IF;
   kind:='planned_workout';
  END IF;
  PERFORM private.saker_sync_capture_planner(owner,kind,identity,legacy);
 END LOOP;
 RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_capture_mark()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE data jsonb; parent bigint; kind text;
BEGIN
 IF TG_OP='DELETE' AND current_setting('app.account_deletion',true)='on' THEN RETURN NULL; END IF;
  data := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  CASE TG_TABLE_NAME
    WHEN 'workouts' THEN
      kind := 'workout'; parent := (data->>'id')::bigint;
    WHEN 'workout_exercises' THEN
      kind := 'workout'; parent := (data->>'workout_id')::bigint;
    WHEN 'exercise_sets' THEN
      kind := 'workout';
      parent := (SELECT workout_id FROM public.workout_exercises WHERE id = (data->>'workout_exercise_id')::bigint);
    WHEN 'routines' THEN
      kind := 'routine'; parent := (data->>'id')::bigint;
    WHEN 'routine_exercises' THEN
      kind := 'routine'; parent := (data->>'routine_id')::bigint;
    WHEN 'routine_sets' THEN
      kind := 'routine';
      parent := (SELECT routine_id FROM public.routine_exercises WHERE id = (data->>'routine_exercise_id')::bigint);
  END CASE;
  IF parent IS NOT NULL THEN
    INSERT INTO private.sync_capture_pending(transaction_id, aggregate, parent_id)
    VALUES (pg_catalog.pg_current_xact_id(), kind, parent)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION private.performance_source_change_trigger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user_id uuid;
begin
 IF TG_OP='DELETE' AND current_setting('app.account_deletion',true)='on' THEN RETURN NULL; END IF;
  if tg_table_name = 'exercise_sets' then
    select we.user_id into v_user_id
    from public.workout_exercises we
    where we.id = coalesce(new.workout_exercise_id, old.workout_exercise_id);
  else
    v_user_id := coalesce(new.user_id, old.user_id);
  end if;

  if v_user_id is not null then
    perform private.enqueue_performance_recompute(
      v_user_id,
      tg_table_name || ':' || lower(tg_op)
    );
  end if;
  return coalesce(new, old);
end;
$function$;

CREATE OR REPLACE FUNCTION private.progression_source_change_trigger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user_id uuid;
  v_marker text;
  v_error text;
BEGIN
 IF TG_OP='DELETE' AND current_setting('app.account_deletion',true)='on' THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME = 'user_profiles' THEN
    v_user_id := coalesce(NEW.id, OLD.id);
  ELSIF TG_TABLE_NAME <> 'exercise_sets' THEN
    v_user_id := coalesce(NEW.user_id, OLD.user_id);
  END IF;

  BEGIN
    IF TG_TABLE_NAME = 'exercise_sets' THEN
      SELECT we.user_id INTO v_user_id
        FROM public.workout_exercises AS we
       WHERE we.id = coalesce(NEW.workout_exercise_id, OLD.workout_exercise_id);
    END IF;
    IF v_user_id IS NULL THEN
      RETURN coalesce(NEW, OLD);
    END IF;

    v_marker := pg_catalog.pg_current_xact_id()::text || ':' || v_user_id::text;
    IF pg_catalog.current_setting('saker.progression_enqueued', true) = v_marker THEN
      RETURN coalesce(NEW, OLD);
    END IF;

    PERFORM private.enqueue_progression_recompute(
      v_user_id, TG_TABLE_NAME || ':' || pg_catalog.lower(TG_OP));
  EXCEPTION WHEN OTHERS THEN
    v_error := pg_catalog.left(SQLSTATE || ' ' || SQLERRM, 1000);
    RAISE WARNING 'progression enqueue failed on %.% (%): %',
      TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP, v_error;
    IF v_user_id IS NOT NULL THEN
      BEGIN
        INSERT INTO private.progression_enqueue_misses AS m (user_id, last_error)
        SELECT u.id, v_error FROM auth.users AS u WHERE u.id = v_user_id
        ON CONFLICT (user_id) DO UPDATE
           SET last_missed_at = pg_catalog.now(), last_error = excluded.last_error;
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'progression enqueue miss not recorded: % %', SQLSTATE, SQLERRM;
      END;
    END IF;
  END;

  -- Set outside the exception block (an aborted block reverts it). A failed
  -- enqueue also sets it, so a broken enqueue costs one attempt per
  -- transaction, not one per row.
  IF v_user_id IS NOT NULL THEN
    PERFORM pg_catalog.set_config('saker.progression_enqueued',
      pg_catalog.pg_current_xact_id()::text || ':' || v_user_id::text, true);
  END IF;
  RETURN coalesce(NEW, OLD);
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_nutrition_capture_row()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE data jsonb:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  owner_id uuid; entity_id uuid; kind text:=TG_ARGV[0];
BEGIN
 IF TG_OP='DELETE' AND current_setting('app.account_deletion',true)='on' THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME='recipe_ingredients' THEN
    SELECT user_id,sync_id INTO owner_id,entity_id FROM public.recipes WHERE id=(data->>'recipe_id')::bigint;
  ELSIF TG_TABLE_NAME='nutrition_goal_targets' THEN
    SELECT user_id,sync_id INTO owner_id,entity_id FROM public.nutrition_goal_plans WHERE id=(data->>'plan_id')::bigint;
  ELSE
    owner_id:=(data->>'user_id')::uuid;
    entity_id:=(CASE kind WHEN 'fasting_session' THEN data->>'id'
      WHEN 'nutrition_preferences' THEN data->>'user_id' ELSE data->>'sync_id' END)::uuid;
  END IF;
  IF owner_id IS NOT NULL THEN PERFORM private.saker_nutrition_capture(owner_id,kind,entity_id); END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_workout_capture_row()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE row_data jsonb; owner_id uuid; entity_id uuid; entity_type text;
BEGIN
 IF TG_OP='DELETE' AND current_setting('app.account_deletion',true)='on' THEN RETURN NULL; END IF;
  row_data := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  IF TG_TABLE_NAME IN ('workouts', 'routines', 'user_exercises') THEN
    owner_id := (row_data->>'user_id')::uuid;
    entity_id := (CASE WHEN TG_TABLE_NAME = 'user_exercises' THEN row_data->>'id' ELSE row_data->>'sync_id' END)::uuid;
    entity_type := CASE TG_TABLE_NAME WHEN 'workouts' THEN 'workout' WHEN 'routines' THEN 'routine' ELSE 'custom_exercise' END;
  ELSIF TG_TABLE_NAME IN ('workout_exercises', 'exercise_sets') THEN
    entity_type := 'workout';
    IF TG_TABLE_NAME = 'workout_exercises' THEN
      SELECT user_id, sync_id INTO owner_id, entity_id FROM public.workouts WHERE id = (row_data->>'workout_id')::bigint;
    ELSE
      SELECT w.user_id, w.sync_id INTO owner_id, entity_id FROM public.workouts w
        JOIN public.workout_exercises e ON e.workout_id = w.id WHERE e.id = (row_data->>'workout_exercise_id')::bigint;
    END IF;
  ELSE
    entity_type := 'routine';
    IF TG_TABLE_NAME = 'routine_exercises' THEN
      SELECT user_id, sync_id INTO owner_id, entity_id FROM public.routines WHERE id = (row_data->>'routine_id')::bigint;
    ELSE
      SELECT r.user_id, r.sync_id INTO owner_id, entity_id FROM public.routines r
        JOIN public.routine_exercises e ON e.routine_id = r.id WHERE e.id = (row_data->>'routine_exercise_id')::bigint;
    END IF;
  END IF;
  IF owner_id IS NOT NULL THEN PERFORM private.saker_workout_capture(owner_id, entity_type, entity_id); END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_planner_capture_row()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE data jsonb:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  owner_id uuid; entity_id uuid; kind text:=TG_ARGV[0];
BEGIN
 IF TG_OP='DELETE' AND current_setting('app.account_deletion',true)='on' THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME IN ('planned_workout_steps','planned_workout_exercises') THEN
    SELECT user_id,sync_id INTO owner_id,entity_id FROM public.planned_workouts WHERE id=(data->>'planned_workout_id')::bigint;
  ELSIF TG_TABLE_NAME='planned_workout_sets' THEN
    SELECT p.user_id,p.sync_id INTO owner_id,entity_id FROM public.planned_workouts p
      JOIN public.planned_workout_exercises e ON e.planned_workout_id=p.id WHERE e.id=(data->>'planned_workout_exercise_id')::bigint;
  ELSE
    owner_id:=(data->>'user_id')::uuid;
    entity_id:=(CASE kind WHEN 'recovery_session' THEN data->>'id' ELSE data->>'sync_id' END)::uuid;
  END IF;
  IF owner_id IS NOT NULL THEN PERFORM private.saker_planner_capture(owner_id,kind,entity_id); END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.delete_account_owned_data(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '30s'
 SET statement_timeout TO '120s'
AS $function$
DECLARE
 v_progression jsonb;
 v_food jsonb;
 v_result jsonb;
 v_food_requests integer;
 v_food_rate_events integer;
 v_social_events integer;
 v_arena jsonb;
 v_templates jsonb;
BEGIN
 -- Set here and not only in the core: the triggers read it from the first deleted row.
 PERFORM set_config('app.account_deletion','on',true);
 PERFORM 1 FROM auth.users AS account WHERE account.id=p_user_id FOR UPDATE;
 -- Round 6 (OPF-02): an account holding the admin role is never deleted (its audit trail and
 -- the only admin must not disappear); remove the role first. Raised before anything else.
 PERFORM private.saker_refuse_admin_account_deletion(p_user_id);
 -- Round 6 (OPF-01): a socially suspended account leaves a keyed hash of its email, so a new
 -- account with the same address is flagged (suspended) for the rest of the period.
 PERFORM private.saker_record_deleted_suspended_identity(p_user_id);
 IF EXISTS(SELECT 1 FROM private.saker_federation_account_tombstones t JOIN private.saker_publication_actors a ON a.actor_id=t.local_actor WHERE a.owner_id=p_user_id)
  AND EXISTS(SELECT 1 FROM private.saker_federation_jobs j JOIN private.saker_publication_actors a ON a.actor_id=j.local_actor WHERE a.owner_id=p_user_id AND j.state IN('queued','leased'))THEN
  RAISE EXCEPTION 'Federation erasure is still delivering its tombstones.' USING ERRCODE='55000';
 END IF;
 -- Round 5 (DBF5-02 / D5-01): the canonical barrier order (private.saker_table_barrier_order(),
 -- the push order): nutrition, weight, water, then the training tables as in
 -- private.saker_planner_lock_tables().
 LOCK TABLE public.food_logs,public.fasting_sessions,public.recipes,public.custom_foods,
  public.library_favorites,public.nutrition_goal_plans,public.nutrition_checkins,
  public.nutrition_goal_preferences,public.tdee_excluded_days,public.recipe_ingredients,
  public.nutrition_goal_targets IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.weight_logs IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.water_logs IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.user_exercises IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.routines,public.routine_exercises,public.routine_sets IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.training_programs IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.planned_workouts IN EXCLUSIVE MODE;
 LOCK TABLE public.planned_workout_exercises,public.planned_workout_sets,public.planned_workout_steps,
   public.planned_recovery_sessions,public.recovery_sessions IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.health_activities IN EXCLUSIVE MODE;
 LOCK TABLE public.workouts,public.workout_exercises,public.exercise_sets IN SHARE ROW EXCLUSIVE MODE;
 PERFORM private.saker_publication_purge_reports(p_user_id);
 PERFORM private.saker_actor_card_purge(p_user_id);
 v_progression := private.progression_purge_user(p_user_id);
 v_food := private.saker_unlink_account_food_data(p_user_id);
 v_result := private.saker_sync_delete_account_owned_data_core(p_user_id);
 -- Food-log idempotency copies and rate-limit timestamps have no foreign key
 -- to the account, so remove them explicitly (security review SE-02).
 DELETE FROM public.food_log_client_requests WHERE user_id = p_user_id;
 GET DIAGNOSTICS v_food_requests = ROW_COUNT;
 DELETE FROM public.food_log_rate_limit_events WHERE user_id = p_user_id;
 GET DIAGNOSTICS v_food_rate_events = ROW_COUNT;
 -- Their own rate-limit rows go with the account row. Other people's rows can name the account too.
 DELETE FROM private.social_rate_events WHERE subject_id = p_user_id;
 GET DIAGNOSTICS v_social_events = ROW_COUNT;
 -- Arena rows reference the account with ON DELETE SET NULL, so they would outlive
 -- it (round 2, BE2-03).
 v_arena := private.saker_delete_account_arena_data(p_user_id);
 -- Template versions can't be changed, which would stop the account row itself from going.
 v_templates := private.saker_delete_account_templates(p_user_id);
 IF jsonb_typeof(v_result -> 'explicitly_deleted') = 'object' THEN
  v_result := jsonb_set(v_result, '{explicitly_deleted}', (v_result -> 'explicitly_deleted')
    || jsonb_build_object('food_log_client_requests', v_food_requests,
                          'food_log_rate_limit_events', v_food_rate_events,
                          'social_rate_events', v_social_events)
    || v_arena || v_templates);
 END IF;
 -- Source deletes above may have re-enqueued (or recorded a failed
 -- enqueue); drop those rows again.
 DELETE FROM private.progression_recompute_queue WHERE user_id = p_user_id;
 DELETE FROM private.progression_enqueue_misses WHERE user_id = p_user_id;
 IF jsonb_typeof(v_result) = 'object' THEN
  RETURN v_result || jsonb_build_object('progression', v_progression, 'shared_food', v_food);
 END IF;
 RETURN v_result;
END $function$;

REVOKE ALL ON FUNCTION public.delete_account_owned_data(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_account_owned_data(uuid) TO service_role;

COMMIT;
