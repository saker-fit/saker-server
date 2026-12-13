-- Forward only: Planner, Recovery and Programs changesets. Each command runs
-- the same executor a device or the web Builder uses: the shared planner
-- grammar (private.saker_planner_execute) for plan, completion and recovery
-- changes, and the web Builder publication for whole programs. Public RPCs
-- keep their signatures; their bodies move to private *_for_user copies.
BEGIN;

-- Stable UUIDv7-shaped identity under a fresh UUIDv7 seed, so an approved
-- apply rebuilds exactly the records the athlete reviewed.
CREATE FUNCTION private.saker_change_derived_uuid(p_seed uuid,p_label text)
RETURNS uuid LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $function$
DECLARE b bytea:=substring(uuid_send(p_seed) FROM 1 FOR 6)||substring(decode(md5(p_seed::text||':'||p_label),'hex') FROM 7 FOR 10);
BEGIN
  IF p_seed IS NULL OR p_label IS NULL THEN RETURN NULL; END IF;
  b:=set_byte(b,6,(get_byte(b,6)&15)|112);
  b:=set_byte(b,8,(get_byte(b,8)&63)|128);
  RETURN encode(b,'hex')::uuid;
END; $function$;

-- Same order as 20261107120010. Programs publish Builder nutrition targets
-- and take the Builder's exclusive plan barriers, so they lock those here,
-- before the stream rows, instead of upgrading a held lock mid-change.
CREATE OR REPLACE FUNCTION private.saker_change_lock(p_user uuid,p_domains text[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE stream text; training boolean:=p_domains&&ARRAY['workouts','planner','programs','recovery'];
BEGIN
  IF p_domains IS NULL OR cardinality(p_domains)=0 OR EXISTS(SELECT 1 FROM unnest(p_domains) d WHERE private.saker_ai_change_scopes(d) IS NULL) THEN
    RAISE EXCEPTION 'Invalid change domains.' USING ERRCODE='22023'; END IF;
  PERFORM private.saker_sync_lock_account(p_user);
  IF p_domains&&ARRAY['nutrition','programs'] THEN
    LOCK TABLE public.food_logs,public.fasting_sessions,public.recipes,public.custom_foods,public.library_favorites,public.nutrition_goal_plans,
      public.nutrition_checkins,public.nutrition_goal_preferences,public.tdee_excluded_days,public.recipe_ingredients,public.nutrition_goal_targets IN SHARE ROW EXCLUSIVE MODE;
  END IF;
  IF 'weight'=ANY(p_domains) THEN LOCK TABLE public.weight_logs IN SHARE ROW EXCLUSIVE MODE; END IF;
  IF 'water'=ANY(p_domains) THEN LOCK TABLE public.water_logs IN SHARE ROW EXCLUSIVE MODE; END IF;
  IF training THEN LOCK TABLE public.user_exercises IN SHARE ROW EXCLUSIVE MODE; END IF;
  IF p_domains&&ARRAY['workouts','programs'] THEN LOCK TABLE public.routines,public.routine_exercises,public.routine_sets IN SHARE ROW EXCLUSIVE MODE; END IF;
  IF training THEN
    IF 'programs'=ANY(p_domains) THEN
      LOCK TABLE public.training_programs IN SHARE ROW EXCLUSIVE MODE;
      LOCK TABLE public.health_activities,public.planned_workouts IN EXCLUSIVE MODE;
    END IF;
    LOCK TABLE public.training_programs,public.planned_workouts,public.planned_workout_exercises,public.planned_workout_sets,
      public.planned_workout_steps,public.planned_recovery_sessions,public.recovery_sessions,public.health_activities IN SHARE ROW EXCLUSIVE MODE;
    LOCK TABLE public.workouts,public.workout_exercises,public.exercise_sets IN SHARE ROW EXCLUSIVE MODE;
  END IF;
  FOR stream IN SELECT DISTINCT s FROM unnest(p_domains) d CROSS JOIN LATERAL unnest(CASE d
      WHEN 'weight' THEN ARRAY['weight','weight_goals'] WHEN 'water' THEN ARRAY['water'] WHEN 'nutrition' THEN ARRAY['nutrition']
      WHEN 'workouts' THEN ARRAY['custom_exercises','routines','workout','workouts']
      WHEN 'programs' THEN ARRAY['nutrition','planner','workout','workouts']
      ELSE ARRAY['planner','workout','workouts'] END) s ORDER BY 1 LOOP
    INSERT INTO private.sync_streams(user_id,domain) VALUES(p_user,stream) ON CONFLICT (user_id,domain) DO NOTHING;
    PERFORM 1 FROM private.sync_streams WHERE user_id=p_user AND domain=stream FOR UPDATE;
  END LOOP;
END; $function$;

-- Owner-bound bodies of the planner and recovery RPCs. The public functions
-- keep their signatures and pass auth.uid(); changesets pass the owner.
CREATE FUNCTION private.complete_planned_workout_for_user(p_user uuid, p_planned_workout_id bigint, p_completed_workout_id bigint DEFAULT NULL::bigint, p_completed_health_activity_id bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  _caller uuid := p_user;
  _requested public.planned_workouts%rowtype;
  _target public.planned_workouts%rowtype;
  _lineage_ids bigint[] := array[]::bigint[];
  _target_id bigint;
  _conflicting_planned_workout_id bigint;
  _conflicting_program_is_active boolean := false;
  _completed_workout_planned_id bigint;
  _transferred_health_activity_from_id bigint;
begin
  IF _caller IS NOT NULL AND NOT private.saker_write_authorized(_caller) THEN
    RAISE EXCEPTION 'Not authorized.' USING ERRCODE = '42501';
  END IF;
  if _caller is null then
    raise exception 'Not authenticated.';
  end if;

  select *
    into _requested
    from public.planned_workouts pw
   where pw.id = p_planned_workout_id
     and pw.user_id = _caller
   for update;

  if _requested.id is null then
    raise exception 'Planned workout not found.';
  end if;

  with recursive lineage as (
    select
      pw.id,
      pw.superseded_by_planned_workout_id,
      pw.is_current,
      0 as depth
    from public.planned_workouts pw
    where pw.id = _requested.id
      and pw.user_id = _caller

    union all

    select
      next_pw.id,
      next_pw.superseded_by_planned_workout_id,
      next_pw.is_current,
      lineage.depth + 1
    from public.planned_workouts next_pw
    join lineage
      on next_pw.id = lineage.superseded_by_planned_workout_id
    where next_pw.user_id = _caller
      and lineage.depth < 20
  )
  select
    coalesce(array_agg(id order by depth), array[]::bigint[]),
    (array_agg(id order by depth desc) filter (where is_current is true))[1]
  into _lineage_ids, _target_id
  from lineage;

  _target_id := coalesce(_target_id, _requested.id);

  select *
    into _target
    from public.planned_workouts pw
   where pw.id = _target_id
     and pw.user_id = _caller
   for update;

  if _target.id is null then
    raise exception 'Planned workout not found.';
  end if;

  if p_completed_workout_id is not null then
    select w.planned_workout_id
      into _completed_workout_planned_id
      from public.workouts w
     where w.id = p_completed_workout_id
       and w.user_id = _caller;

    if not found then
      raise exception 'Completed workout not found.';
    end if;

    if _completed_workout_planned_id is not null
       and _completed_workout_planned_id <> _target.id
       and not (_completed_workout_planned_id = any(_lineage_ids)) then
      raise exception
        'Completed workout % is already attached to planned workout %.',
        p_completed_workout_id,
        _completed_workout_planned_id
        using errcode = '23505';
    end if;

    select pw.id
      into _conflicting_planned_workout_id
      from public.planned_workouts pw
     where pw.completed_workout_id = p_completed_workout_id
       and pw.user_id = _caller
       and pw.id <> _target.id
     order by pw.id
     limit 1
     for update;

    if _conflicting_planned_workout_id is not null
       and not (_conflicting_planned_workout_id = any(_lineage_ids)) then
      raise exception
        'Completed workout % is already linked to planned workout %.',
        p_completed_workout_id,
        _conflicting_planned_workout_id
        using errcode = '23505';
    end if;

    if _target.completed_workout_id is not null
       and _target.completed_workout_id <> p_completed_workout_id then
      raise exception
        'Planned workout % is already linked to workout %.',
        _target.id,
        _target.completed_workout_id
        using errcode = '23505';
    end if;

    if _conflicting_planned_workout_id is not null
       and _conflicting_planned_workout_id <> _target.id then
      update public.planned_workouts
         set completed_workout_id = null,
             updated_at = now()
       where id = _conflicting_planned_workout_id
         and user_id = _caller
         and completed_workout_id = p_completed_workout_id;
    end if;
  end if;

  _conflicting_planned_workout_id := null;

  if p_completed_health_activity_id is not null then
    perform 1
      from public.health_activities ha
     where ha.id = p_completed_health_activity_id
       and ha.user_id = _caller
     for update;

    if not found then
      raise exception 'Completed health activity not found.';
    end if;

    select pw.id
      into _conflicting_planned_workout_id
      from public.planned_workouts pw
     where pw.completed_health_activity_id =
             p_completed_health_activity_id
       and pw.user_id = _caller
       and pw.id <> _target.id
     order by pw.id
     limit 1
     for update;

    if _conflicting_planned_workout_id is not null then
      select exists (
        select 1
        from public.training_programs tp
        join public.planned_workouts source_pw
          on source_pw.program_id = tp.id
        where source_pw.id = _conflicting_planned_workout_id
          and source_pw.user_id = _caller
          and tp.user_id = _caller
          and tp.is_active is true
      )
      into _conflicting_program_is_active;

      if not (
        _conflicting_planned_workout_id = any(_lineage_ids)
        or exists (
          select 1
          from public.planned_workouts source_pw
          where source_pw.id = _conflicting_planned_workout_id
            and source_pw.user_id = _caller
            and (
              source_pw.is_current is false
              or (
                source_pw.program_id is not null
                and not _conflicting_program_is_active
              )
            )
        )
      ) then
        raise exception
          'Completed health activity % is already linked to planned workout %.',
          p_completed_health_activity_id,
          _conflicting_planned_workout_id
          using errcode = '23505';
      end if;

      _transferred_health_activity_from_id :=
        _conflicting_planned_workout_id;

      update public.planned_workouts
         set completed_health_activity_id = null,
             is_completed = case
               when completed_workout_id is null then false
               else is_completed
             end,
             updated_at = now()
       where id = _conflicting_planned_workout_id
         and user_id = _caller
         and completed_health_activity_id =
               p_completed_health_activity_id;
    end if;

    if _target.completed_health_activity_id is not null
       and _target.completed_health_activity_id <>
             p_completed_health_activity_id then
      raise exception
        'Planned workout % is already linked to health activity %.',
        _target.id,
        _target.completed_health_activity_id
        using errcode = '23505';
    end if;
  end if;

  update public.planned_workouts
     set is_completed = true,
         is_skipped = false,
         completed_workout_id = coalesce(
           p_completed_workout_id,
           completed_workout_id
         ),
         completed_health_activity_id = coalesce(
           p_completed_health_activity_id,
           completed_health_activity_id
         ),
         updated_at = now()
   where id = _target.id
     and user_id = _caller
   returning *
    into _target;

  if p_completed_workout_id is not null then
    update public.workouts
       set planned_workout_id = _target.id
     where id = p_completed_workout_id
       and user_id = _caller
       and (
         planned_workout_id is null
         or planned_workout_id = any(_lineage_ids)
       );
  end if;

  return jsonb_build_object(
    'planned_workout_id', _target.id,
    'requested_planned_workout_id', _requested.id,
    'is_completed', _target.is_completed,
    'is_skipped', _target.is_skipped,
    'completed_workout_id', _target.completed_workout_id,
    'completed_health_activity_id',
      _target.completed_health_activity_id,
    'repaired_from_superseded', _target.id <> _requested.id,
    'transferred_health_activity_from_planned_workout_id',
      _transferred_health_activity_from_id
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.complete_planned_workout(p_planned_workout_id bigint, p_completed_workout_id bigint DEFAULT NULL::bigint, p_completed_health_activity_id bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN RETURN private.complete_planned_workout_for_user(auth.uid(),p_planned_workout_id,p_completed_workout_id,p_completed_health_activity_id); END;
$function$;

CREATE FUNCTION private.clear_planned_workout_completion_for_user(p_user uuid, p_planned_workout_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE caller_id uuid := p_user; planned public.planned_workouts%ROWTYPE;
BEGIN
  IF caller_id IS NOT NULL AND NOT private.saker_write_authorized(caller_id) THEN
    RAISE EXCEPTION 'Not authorized.' USING ERRCODE = '42501';
  END IF;
  IF caller_id IS NULL THEN RAISE EXCEPTION 'Not authenticated.'; END IF;
  SELECT * INTO planned FROM public.planned_workouts
    WHERE id=p_planned_workout_id AND user_id=caller_id FOR UPDATE;
  IF planned.id IS NULL THEN RAISE EXCEPTION 'Planned workout not found.'; END IF;
  UPDATE public.workouts SET planned_workout_id=NULL
    WHERE id=planned.completed_workout_id AND user_id=caller_id
      AND planned_workout_id=p_planned_workout_id;
  UPDATE public.planned_workouts SET is_completed=false,completed_workout_id=NULL,
    completed_health_activity_id=NULL,updated_at=now()
    WHERE id=p_planned_workout_id AND user_id=caller_id RETURNING * INTO planned;
  RETURN jsonb_build_object('planned_workout_id',planned.id,'is_completed',planned.is_completed,
    'is_skipped',planned.is_skipped,'completed_workout_id',planned.completed_workout_id,
    'completed_health_activity_id',planned.completed_health_activity_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.clear_planned_workout_completion(p_planned_workout_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN RETURN private.clear_planned_workout_completion_for_user(auth.uid(),p_planned_workout_id); END;
$function$;

CREATE FUNCTION private.swap_planned_workouts_for_user(p_user uuid, a_id bigint, b_id bigint, permanent boolean DEFAULT false, a_date date DEFAULT NULL::date, b_date date DEFAULT NULL::date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  a_row planned_workouts%ROWTYPE;
  b_row planned_workouts%ROWTYPE;
  calling_uid uuid := p_user;
BEGIN
  IF calling_uid IS NOT NULL AND NOT private.saker_write_authorized(calling_uid) THEN
    RAISE EXCEPTION 'Not authorized.' USING ERRCODE = '42501';
  END IF;
  -- Fetch both rows and verify ownership
  SELECT * INTO a_row FROM planned_workouts WHERE id = a_id AND user_id = calling_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Workout A (%) not found or not owned by caller', a_id;
  END IF;

  SELECT * INTO b_row FROM planned_workouts WHERE id = b_id AND user_id = calling_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Workout B (%) not found or not owned by caller', b_id;
  END IF;

  IF permanent THEN
    -- ── Permanent swap: exchange day_of_week and/or scheduled_date ──
    UPDATE planned_workouts SET
      scheduled_date = b_row.scheduled_date,
      day_of_week    = b_row.day_of_week,
      sort_order     = b_row.sort_order,
      updated_at     = now()
    WHERE id = a_id;

    UPDATE planned_workouts SET
      scheduled_date = a_row.scheduled_date,
      day_of_week    = a_row.day_of_week,
      sort_order     = a_row.sort_order,
      updated_at     = now()
    WHERE id = b_id;
  ELSE
    -- ── One-time swap: pin both workouts to the other's specific date ──
    -- a_date = the date workout A was shown on (today or its scheduled_date)
    -- b_date = the date workout B was shown on
    IF a_date IS NULL OR b_date IS NULL THEN
      RAISE EXCEPTION 'a_date and b_date are required for one-time swap';
    END IF;

    UPDATE planned_workouts SET
      scheduled_date = b_date,
      updated_at     = now()
    WHERE id = a_id;

    UPDATE planned_workouts SET
      scheduled_date = a_date,
      updated_at     = now()
    WHERE id = b_id;
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.swap_planned_workouts(a_id bigint, b_id bigint, permanent boolean DEFAULT false, a_date date DEFAULT NULL::date, b_date date DEFAULT NULL::date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN PERFORM private.swap_planned_workouts_for_user(auth.uid(),a_id,b_id,permanent,a_date,b_date); END;
$function$;

CREATE FUNCTION private.update_recovery_session_for_user(p_user uuid, p_recovery_session_id uuid, p_started_at timestamp with time zone, p_ended_at timestamp with time zone, p_notes text DEFAULT NULL::text, p_temperature_celsius double precision DEFAULT NULL::double precision)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := p_user;
  _session public.recovery_sessions%ROWTYPE;
  _updated public.recovery_sessions%ROWTYPE;
  _duration_seconds INT;
BEGIN
  IF _caller IS NOT NULL AND NOT private.saker_write_authorized(_caller) THEN
    RAISE EXCEPTION 'Not authorized.' USING ERRCODE = '42501';
  END IF;
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Match planner sync before locking or updating either recovery table.
  -- Reproduced legacy-edit versus sync deadlock: P9B concurrency regression.
  LOCK TABLE public.planned_recovery_sessions,public.recovery_sessions IN SHARE ROW EXCLUSIVE MODE;

  SELECT *
    INTO _session
    FROM public.recovery_sessions rs
   WHERE rs.id = p_recovery_session_id
     AND rs.user_id = _caller
   LIMIT 1;

  IF _session.id IS NULL THEN
    RAISE EXCEPTION 'Recovery session not found.';
  END IF;

  IF p_started_at IS NULL OR p_ended_at IS NULL THEN
    RAISE EXCEPTION 'Recovery session start and end times are required.';
  END IF;

  IF p_ended_at <= p_started_at THEN
    RAISE EXCEPTION 'Recovery session end time must be after the start time.';
  END IF;

  _duration_seconds := GREATEST(
    ROUND(EXTRACT(EPOCH FROM (p_ended_at - p_started_at)))::INT,
    1
  );

  UPDATE public.recovery_sessions
     SET started_at = p_started_at,
         ended_at = p_ended_at,
         duration_seconds = _duration_seconds,
         notes = NULLIF(btrim(COALESCE(p_notes, '')), ''),
         temperature_celsius = p_temperature_celsius
   WHERE id = _session.id
     AND user_id = _caller
  RETURNING * INTO _updated;

  IF _updated.planned_recovery_session_id IS NOT NULL THEN
    UPDATE public.planned_recovery_sessions
       SET is_completed = true,
           updated_at = now()
     WHERE id = _updated.planned_recovery_session_id
       AND user_id = _caller;
  END IF;

  RETURN to_jsonb(_updated);
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_recovery_session(p_recovery_session_id uuid, p_started_at timestamp with time zone, p_ended_at timestamp with time zone, p_notes text DEFAULT NULL::text, p_temperature_celsius double precision DEFAULT NULL::double precision)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN RETURN private.update_recovery_session_for_user(auth.uid(),p_recovery_session_id,p_started_at,p_ended_at,p_notes,p_temperature_celsius); END;
$function$;

CREATE FUNCTION private.delete_recovery_session_for_user(p_user uuid, p_recovery_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := p_user;
  _deleted public.recovery_sessions%ROWTYPE;
BEGIN
  IF _caller IS NOT NULL AND NOT private.saker_write_authorized(_caller) THEN
    RAISE EXCEPTION 'Not authorized.' USING ERRCODE = '42501';
  END IF;
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Match planner sync before locking or updating either recovery table.
  -- Reproduced legacy-edit versus sync deadlock: P9B concurrency regression.
  LOCK TABLE public.planned_recovery_sessions,public.recovery_sessions IN SHARE ROW EXCLUSIVE MODE;

  DELETE
    FROM public.recovery_sessions rs
   WHERE rs.id = p_recovery_session_id
     AND rs.user_id = _caller
  RETURNING * INTO _deleted;

  IF _deleted.id IS NULL THEN
    RAISE EXCEPTION 'Recovery session not found.';
  END IF;

  IF _deleted.planned_recovery_session_id IS NOT NULL THEN
    UPDATE public.planned_recovery_sessions
       SET is_completed = false,
           updated_at = now()
     WHERE id = _deleted.planned_recovery_session_id
       AND user_id = _caller;
  END IF;

  RETURN to_jsonb(_deleted);
END;
$function$;

CREATE OR REPLACE FUNCTION public.delete_recovery_session(p_recovery_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN RETURN private.delete_recovery_session_for_user(auth.uid(),p_recovery_session_id); END;
$function$;

REVOKE ALL ON FUNCTION private.complete_planned_workout_for_user(uuid,bigint,bigint,bigint),
  private.clear_planned_workout_completion_for_user(uuid,bigint),
  private.swap_planned_workouts_for_user(uuid,bigint,bigint,boolean,date,date),
  private.update_recovery_session_for_user(uuid,uuid,timestamp with time zone,timestamp with time zone,text,double precision),
  private.delete_recovery_session_for_user(uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,saker_semantic;

-- The planner grammar's write step, without its context or effect checks, so
-- a changeset can discover which records a command touches.
CREATE FUNCTION private.saker_planner_write_commands(p_user uuid,p_operation jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE payload jsonb:=p_operation->'payload'; command text:=p_operation->>'command';
  identity uuid:=(p_operation->>'entity_id')::uuid; ids bigint[]; legacy_id bigint; second_id bigint;
  workout_id bigint; plan_id bigint; session jsonb:=payload->'session'; reply jsonb;
  planned public.planned_recovery_sessions%ROWTYPE;
BEGIN
  CASE command
  WHEN 'edit_builder_plan' THEN
    PERFORM private.saker_builder_write(p_user,payload->'actions');
  WHEN 'move_planned_workouts','delete_planned_workouts' THEN
    SELECT array_agg(private.saker_planner_legacy_id(p_user,'planned_workout',value::uuid)) INTO ids
      FROM jsonb_array_elements_text(payload->'ids');
    IF command='move_planned_workouts' THEN
      PERFORM private.saker_builder_move(p_user,ids,(payload->>'target_date')::date);
    ELSE
      -- FK actions clear every workout backlink and surviving lineage reference.
      DELETE FROM public.planned_workouts WHERE user_id=p_user AND id=ANY(ids);
    END IF;
  WHEN 'swap_planned_workouts' THEN
    legacy_id:=private.saker_planner_legacy_id(p_user,'planned_workout',(payload->>'id_a')::uuid);
    second_id:=private.saker_planner_legacy_id(p_user,'planned_workout',(payload->>'id_b')::uuid);
    PERFORM private.swap_planned_workouts_for_user(p_user,legacy_id,second_id,(payload->>'permanent')::boolean,(payload->>'date_a')::date,(payload->>'date_b')::date);
  WHEN 'clear_planned_workout_completion','set_planned_workout_skipped' THEN
    legacy_id:=private.saker_planner_legacy_id(p_user,'planned_workout',identity);
    IF command='clear_planned_workout_completion' OR (payload->>'skipped')::boolean THEN
      PERFORM private.clear_planned_workout_completion_for_user(p_user,legacy_id);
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
    reply:=private.complete_planned_workout_for_user(p_user,legacy_id,workout_id,(payload->>'health_activity_id')::bigint);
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
    PERFORM private.update_recovery_session_for_user(p_user,identity,(payload->>'started_at')::timestamptz,(payload->>'ended_at')::timestamptz,
      payload->>'notes',(payload->>'temperature_celsius')::double precision);
  WHEN 'delete_recovery_session' THEN
    PERFORM private.delete_recovery_session_for_user(p_user,identity);
  ELSE RAISE EXCEPTION 'Unsupported planner command.' USING ERRCODE='22023';
  END CASE;
  RETURN reply;
END;
$function$;

-- Unchanged contract: a device push, a Builder review or a changeset write
-- exactly the declared effects. The caller must be the owner or run inside
-- the owner's reviewed change context (Builder reviews now open one too).
CREATE OR REPLACE FUNCTION private.saker_planner_write(p_user uuid,p_operation jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE payload jsonb:=p_operation->'payload'; command text:=p_operation->>'command';
  identity uuid:=(p_operation->>'entity_id')::uuid; reply jsonb; touched jsonb; effect jsonb; data jsonb;
BEGIN
  IF NOT private.saker_write_authorized(p_user) THEN RAISE EXCEPTION 'Planner caller mismatch.' USING ERRCODE='42501'; END IF;
  INSERT INTO private.planner_sync_write_context(transaction_id,user_id) VALUES(pg_current_xact_id(),p_user);
  reply:=private.saker_planner_write_commands(p_user,p_operation);
  IF command='complete_planned_workout'
    AND (reply->>'planned_workout_id')::bigint<>private.saker_planner_legacy_id(p_user,'planned_workout',identity) THEN
    RAISE EXCEPTION 'Planner replacement target changed.' USING ERRCODE='P9B01';
  END IF;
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

-- 20261107120010 Builder reviews, unchanged except that the shared executor
-- now runs inside the owner's change context: a delegated review has no
-- auth.uid(), and saker_planner_write no longer exempts the Builder command.
CREATE OR REPLACE FUNCTION private.saker_builder_plan(p_user uuid,p_connection uuid,p_action text,p_body jsonb)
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
    SELECT * INTO preview_row FROM private.ai_plan_previews WHERE user_id=p_user AND connection_id IS NOT DISTINCT FROM p_connection
      AND kind='planner_builder' AND request_id=(p_body->>'request_id')::uuid;
    IF FOUND THEN
      IF preview_row.request_digest<>digest THEN RAISE EXCEPTION 'Request ID reused.' USING ERRCODE='PA409'; END IF;
      RETURN CASE WHEN preview_row.applied_result IS NOT NULL THEN preview_row.applied_result||'{"duplicate":true}'::jsonb ELSE preview_row.preview END;
    END IF;
    -- The account lock serializes this quota across connections and direct RPCs.
    -- Applied rows keep compact durable receipts; unused expired reviews can go.
    DELETE FROM private.ai_plan_previews WHERE user_id=p_user AND applied_result IS NULL AND expires_at<=clock_timestamp();
    IF (SELECT count(*) FROM private.ai_plan_previews WHERE user_id=p_user AND applied_result IS NULL)>=16 THEN
      RAISE EXCEPTION 'Too many pending previews.' USING ERRCODE='PA429'; END IF;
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
      INSERT INTO private.ai_change_context(transaction_id,user_id,connection_id) VALUES(pg_current_xact_id(),p_user,p_connection);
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
    SELECT * INTO preview_row FROM private.ai_plan_previews WHERE id=(p_body->>'preview_id')::uuid AND user_id=p_user
      AND connection_id IS NOT DISTINCT FROM p_connection AND kind='planner_builder' FOR UPDATE;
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
    INSERT INTO private.ai_change_context(transaction_id,user_id,connection_id) VALUES(pg_current_xact_id(),p_user,p_connection);
    result:=private.saker_planner_execute(p_user,preview_row.operation);
    DELETE FROM private.ai_change_context WHERE transaction_id=pg_current_xact_id();
    IF result->>'operation_status'<>'applied' THEN RAISE EXCEPTION 'Plan changed.' USING ERRCODE='PA409'; END IF;
    SELECT jsonb_agg(jsonb_build_object('id',e->'entity_id','version',e->'version','deleted',e->>'change_type'='delete')) INTO effects
      FROM jsonb_array_elements(result->'effects') e;
    result:=jsonb_build_object('status','applied','preview_id',preview_row.id,'duplicate',false,'effects',effects);
    UPDATE private.ai_plan_previews SET applied_result=result,preview=result,operation='{}',guards='[]' WHERE id=preview_row.id;
    RETURN result;
  END IF;
  RAISE EXCEPTION 'Invalid plan request.' USING ERRCODE='22023';
END; $function$;

-- 20261107120002 materialization. With p_identity the new plan and every
-- child row get identities derived from it; without one, column defaults.
DROP FUNCTION private.web_builder_materialize(uuid,bigint,jsonb);
CREATE FUNCTION private.web_builder_materialize(p_owner uuid,p_plan_session bigint,p_row jsonb,p_identity uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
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
      INSERT INTO public.planned_workout_sets(planned_workout_exercise_id,set_number,target_reps,target_weight_kg,target_rpe,target_rir,target_duration_seconds,set_type,sync_id)
      VALUES(exercise_id,set_row.set_number,set_row.target_reps,set_row.target_weight_kg,set_row.target_rpe,set_row.target_rir,set_row.target_duration_seconds,set_row.set_type,
        coalesce(private.saker_change_derived_uuid(p_identity,'exercise:'||exercise_number||':set:'||set_number),gen_random_uuid()));
    END LOOP;
  END LOOP;
  RETURN jsonb_build_object('id',workout_id,'action',action);
END; $$;

-- 20261107120002 publication for an already-authorized owner. p_identity
-- names a new program and derives each session's plan identity from it.
CREATE FUNCTION private.publish_builder_plan_for_user(p_user uuid,p_request_id uuid,p_payload jsonb,p_identity uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $$
<<builder_write>>
DECLARE owner uuid:=p_user; receipt private.web_builder_receipts%ROWTYPE;
  program public.training_programs%ROWTYPE; session public.plan_sessions%ROWTYPE;
  entry jsonb; row_data jsonb; snapshot jsonb; materialized jsonb; item jsonb; effect jsonb;
  plan_id bigint; session_id bigint; touched_ids bigint[]:='{}'; session_ids bigint[]:='{}';
  identities jsonb:='{}'; result jsonb; touched jsonb; nutrition_touched jsonb; nutrition_id bigint;
  nutrition public.nutrition_goal_targets%ROWTYPE; timezone_name text; sort_index integer:=0;
  digest text:=md5(p_payload::text); start_date date; publish_mode text:=p_payload->>'mode';
BEGIN
  IF NOT private.saker_write_authorized(owner) THEN RAISE EXCEPTION 'First-party authentication required.' USING ERRCODE='42501'; END IF;
  IF p_request_id IS NULL OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR octet_length(p_payload::text)>5000000
    OR publish_mode IS NULL OR publish_mode NOT IN ('create_new','update_current') OR p_payload->>'name' IS NULL OR char_length(trim(p_payload->>'name')) NOT BETWEEN 1 AND 200
    OR char_length(coalesce(p_payload->>'description',''))>1000 OR jsonb_typeof(p_payload->'sessions') IS DISTINCT FROM 'array'
    OR jsonb_typeof(p_payload->'phase_schedule') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_payload->'sessions') NOT BETWEEN 1 AND 10000
    OR (SELECT count(*)<>count(DISTINCT value->>'client_id') FROM jsonb_array_elements(p_payload->'sessions'))
    OR (p_identity IS NOT NULL AND publish_mode<>'create_new') THEN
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
    INSERT INTO public.training_programs(user_id,name,description,is_active,start_date,phase_schedule,sync_id)
      VALUES(owner,p_payload->>'name',coalesce(p_payload->>'description',''),false,start_date,p_payload->'phase_schedule',
        coalesce(p_identity,gen_random_uuid())) RETURNING id INTO plan_id;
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
    materialized:=private.web_builder_materialize(owner,session_id,row_data,private.saker_change_derived_uuid(p_identity,'session:'||sort_index));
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
        INSERT INTO public.nutrition_goal_plans(user_id,mode,goal_direction,goal_pace,is_active,same_every_day,start_date,timezone,sync_id)
          VALUES(owner,'builder_static','maintain','moderate',true,false,start_date,timezone_name,
            coalesce(private.saker_change_derived_uuid(p_identity,'nutrition'),gen_random_uuid())) RETURNING id INTO nutrition_id;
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

CREATE OR REPLACE FUNCTION public.publish_builder_plan(p_request_id uuid,p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $$
BEGIN RETURN private.publish_builder_plan_for_user(private.web_builder_owner(),p_request_id,p_payload); END; $$;

-- Reviewed views. They name records by sync identity only, so preview and
-- apply compare equal although bigint keys and timestamps differ.
CREATE FUNCTION private.saker_change_planned_view(p_user uuid,p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $function$
  SELECT private.saker_builder_detail(p_user,p_id)||jsonb_build_object('skipped',e.record#>'{data,is_skipped}',
    'completed_workout_id',e.record#>'{data,completed_workout_id}')
  FROM private.sync_entities e WHERE e.user_id=p_user AND e.domain='planner' AND e.entity_type='planned_workout'
    AND e.entity_id=p_id AND e.change_type='upsert';
$function$;

CREATE FUNCTION private.saker_change_recovery_view(p_user uuid,p_kind text,p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $function$
  SELECT CASE p_kind WHEN 'recovery_session' THEN jsonb_build_object('id',p_id,'version',e.server_version,
      'recovery_type',d->'recovery_type','started_at',d->'started_at','ended_at',d->'ended_at','duration_seconds',d->'duration_seconds',
      'source',d->'source','planned_recovery_id',d->'planned_recovery_session_id','notes',d->'notes','temperature_celsius',d->'temperature_celsius')
    ELSE jsonb_build_object('id',p_id,'version',e.server_version,'program_id',d->'program_id','recovery_type',d->'recovery_type',
      'scheduled_date',d->'scheduled_date','day_of_week',d->'day_of_week','duration_minutes',d->'duration_minutes','notes',d->'notes',
      'completed',d->'is_completed') END
  FROM private.sync_entities e CROSS JOIN LATERAL (SELECT e.record->'data' d) x
  WHERE e.user_id=p_user AND e.domain='planner' AND e.entity_type=p_kind AND e.entity_id=p_id AND e.change_type='upsert';
$function$;

CREATE FUNCTION private.saker_change_program_view(p_user uuid,p_id uuid,p_sessions boolean)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $function$
  SELECT jsonb_build_object('id',p.sync_id,'version',e.server_version,'name',p.name,'description',p.description,
    'start_date',p.start_date,'phases',p.phase_schedule,'current_phase',p.current_phase,'active',p.is_active)
    ||CASE WHEN p_sessions THEN jsonb_build_object(
      'sessions',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',w.sync_id,'scheduled_date',w.scheduled_date,'name',w.name,
          'workout_type',w.workout_type,'duration_minutes',w.duration_minutes,'notes',w.notes,'target_hr_zone',w.target_hr_zone,
          'exercises',(SELECT coalesce(jsonb_agg(jsonb_build_object('name',x.exercise_name,'catalog_exercise_id',x.exercise_id,
              'custom_exercise_id',x.user_exercise_id,'rest_seconds',x.rest_timer_seconds,'notes',x.notes,
              'sets',(SELECT coalesce(jsonb_agg(jsonb_build_object('reps',s.target_reps,'weight_kg',s.target_weight_kg,'rpe',s.target_rpe,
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

-- Runs the shared planner writer in a rolled-back block and reports the
-- records it touched with their current versions, plus the writer's reply.
-- NULL means the writer refused; the executor then reproduces the refusal.
CREATE FUNCTION private.saker_change_planner_probe(p_user uuid,p_operation jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE touched jsonb; effects jsonb; reply jsonb;
BEGIN
  BEGIN
    INSERT INTO private.planner_sync_write_context(transaction_id,user_id) VALUES(pg_current_xact_id(),p_user);
    reply:=private.saker_planner_write_commands(p_user,p_operation);
    DELETE FROM private.planner_sync_write_context WHERE transaction_id=pg_current_xact_id()
      RETURNING planner_sync_write_context.touched INTO touched;
    SELECT coalesce(jsonb_agg(jsonb_build_object('entity_type',x.kind,'entity_id',x.id,
        'base_version',coalesce((SELECT s.server_version FROM private.sync_entities s WHERE s.user_id=p_user
          AND s.domain=CASE WHEN x.kind='workout' THEN 'workout' ELSE 'planner' END AND s.entity_type=x.kind AND s.entity_id=x.id::uuid),0),
        'change_type',CASE WHEN (CASE WHEN x.kind='workout' THEN private.saker_workout_canonical(p_user,'workout',x.id::uuid)
          ELSE private.saker_planner_canonical(p_user,x.kind,x.id::uuid) END) IS NULL THEN 'delete' ELSE 'upsert' END)
      ORDER BY x.kind,x.id),'[]') INTO effects
      FROM (SELECT DISTINCT t->>'entity_type' kind,t->>'entity_id' id FROM jsonb_array_elements(touched) t) x;
    RAISE EXCEPTION 'Rollback probe.' USING ERRCODE='PA003';
  EXCEPTION
    WHEN SQLSTATE 'PA003' THEN NULL;
    WHEN OTHERS THEN RETURN NULL;
  END;
  RETURN jsonb_build_object('effects',effects,'reply',reply);
END; $function$;

-- One planner-grammar command for a changeset: the probed effect set with the
-- reviewed versions pinned, validated as a device command, then executed.
CREATE FUNCTION private.saker_change_planner_run(p_user uuid,p_operation jsonb,p_pins jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE effects jsonb:=coalesce(private.saker_change_planner_probe(p_user,p_operation)->'effects',p_operation#>'{payload,expected_effects}');
  op jsonb;
BEGIN
  SELECT jsonb_agg(CASE WHEN p_pins ? ((e->>'entity_type')||':'||(e->>'entity_id'))
      THEN e||jsonb_build_object('base_version',p_pins->((e->>'entity_type')||':'||(e->>'entity_id'))) ELSE e END ORDER BY o)
    INTO effects FROM jsonb_array_elements(effects) WITH ORDINALITY t(e,o);
  op:=jsonb_set(p_operation,'{payload,expected_effects}',coalesce(effects,'[]'));
  op:=op||jsonb_build_object('base_version',(SELECT e->'base_version' FROM jsonb_array_elements(effects) e
    WHERE e->>'entity_type'=op->>'entity_type' AND e->>'entity_id'=op->>'entity_id'));
  -- A record set the device grammar cannot express is a domain refusal here,
  -- not a malformed request: the adapter already validated the payload.
  BEGIN
    PERFORM private.saker_planner_validate(op);
  EXCEPTION WHEN invalid_parameter_value THEN
    RETURN jsonb_build_object('operation',op,'result','{"operation_status":"rejected","error_code":"planner_dependencies_changed"}'::jsonb);
  END;
  RETURN jsonb_build_object('operation',op,'result',private.saker_planner_execute(p_user,op));
END; $function$;

-- Maps a planner executor result onto the adapter contract. Effects are the
-- operation's declared heads; workouts publish on the workout stream.
CREATE FUNCTION private.saker_change_planner_outcome(p_kind text,p_entity uuid,p_run jsonb,p_before jsonb,p_after jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path='' AS $function$
  SELECT CASE
    WHEN p_run#>>'{result,operation_status}'='conflict' THEN '{"status":"conflict","code":"change_conflict"}'::jsonb
    WHEN p_run#>>'{result,operation_status}' IS DISTINCT FROM 'applied' THEN
      jsonb_build_object('status','rejected','code',coalesce(p_run#>>'{result,error_code}','change_rejected'))
    ELSE jsonb_build_object('status','applied','entity_type',p_kind,'entity_id',p_entity,'operation',p_run->'operation',
      'before',p_before,'after',p_after,'effects',(SELECT jsonb_agg(jsonb_build_object(
        'stream',CASE WHEN e->>'entity_type'='workout' THEN 'workout' ELSE 'planner' END,'entity_type',e->'entity_type','id',e->'entity_id') ORDER BY o)
        FROM jsonb_array_elements(p_run#>'{operation,payload,expected_effects}') WITH ORDINALITY t(e,o))) END;
$function$;

-- Builder action grammar inside a changeset. Missing identities for new
-- plans, exercises and sets derive from the fixed operation ID; omitted
-- optional fields become null and exercise labels are the canonical names,
-- as the Builder grammar requires.
CREATE FUNCTION private.saker_change_plan_edit(p_user uuid,p_change jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $function$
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
            "target_rpe":"number?","set_type":"string?","target_duration_seconds":"integer?"}','{}');
          sets:=sets||jsonb_build_array(jsonb_build_object(
            'id',coalesce(s->'id',to_jsonb(private.saker_change_derived_uuid(seed,format('action:%s:exercise:%s:set:%s',position,ei,si)))),
            'set_number',coalesce(s->'set_number',to_jsonb(si+1)),'target_reps',coalesce(s->'target_reps','0'::jsonb),
            'target_weight_kg',s->'target_weight_kg','target_rpe',s->'target_rpe','set_type',s->'set_type',
            'target_duration_seconds',s->'target_duration_seconds'));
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

-- Planner commands: completion, skipping, moves, swaps, planned recovery and
-- Builder edits. Each targets one planned record at its reviewed version.
CREATE FUNCTION private.saker_change_planner(p_user uuid,p_change jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $function$
DECLARE command text:=p_change->>'command'; entity uuid:=(p_change->>'entity_id')::uuid;
  base bigint:=(p_change->>'expected_version')::bigint; payload jsonb:=p_change->'payload';
  kind text:=CASE WHEN p_change->>'command'='set_planned_recovery_completed' THEN 'planned_recovery' ELSE 'planned_workout' END;
  device jsonb; op jsonb; run jsonb; before jsonb; after jsonb; pins jsonb; other uuid; other_version bigint; target uuid;
  head private.sync_entities%ROWTYPE;
BEGIN
  IF NOT private.saker_write_authorized(p_user) THEN RAISE EXCEPTION 'Planner change caller mismatch.' USING ERRCODE='42501'; END IF;
  IF command='edit_plan' THEN RETURN private.saker_change_plan_edit(p_user,p_change); END IF;
  CASE command
  WHEN 'complete_planned_workout' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"workout_id":"uuid?"}','{}');
    IF payload->>'workout_id' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM private.sync_entities WHERE user_id=p_user AND domain='workout'
      AND entity_type='workout' AND entity_id=(payload->>'workout_id')::uuid AND change_type='upsert') THEN
      RETURN '{"status":"rejected","code":"invalid_reference"}'::jsonb; END IF;
    device:=jsonb_build_object('requested_id',entity,'completed_workout_id',payload->'workout_id','health_activity_id',NULL);
  WHEN 'clear_planned_workout_completion' THEN
    IF payload<>'{}'::jsonb THEN RAISE EXCEPTION 'Clearing a completion takes no payload.' USING ERRCODE='22023'; END IF;
    device:=jsonb_build_object('id',entity);
  WHEN 'set_planned_workout_skipped' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"skipped":"boolean"}',ARRAY['skipped']);
    device:=jsonb_build_object('id',entity,'skipped',payload->'skipped');
  WHEN 'move_planned_workouts' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"target_date":"date"}',ARRAY['target_date']);
    device:=jsonb_build_object('ids',jsonb_build_array(entity),'target_date',payload->'target_date');
  WHEN 'swap_planned_workouts' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"with_id":"uuid","with_expected_version":"base","permanent":"boolean?","date":"date?","with_date":"date?"}',
      ARRAY['with_id','with_expected_version']);
    other:=(payload->>'with_id')::uuid; other_version:=(payload->>'with_expected_version')::bigint;
    IF other=entity OR (coalesce((payload->>'permanent')::boolean,true) AND (payload->>'date' IS NOT NULL OR payload->>'with_date' IS NOT NULL))
      OR (NOT coalesce((payload->>'permanent')::boolean,true) AND (payload->>'date' IS NULL OR payload->>'with_date' IS NULL)) THEN
      RAISE EXCEPTION 'A permanent swap takes no dates; a one-time swap needs both shown dates.' USING ERRCODE='22023'; END IF;
    device:=jsonb_build_object('id_a',entity,'id_b',other,'permanent',coalesce((payload->>'permanent')::boolean,true),
      'date_a',payload->'date','date_b',payload->'with_date');
  WHEN 'set_planned_recovery_completed' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"completed":"boolean"}',ARRAY['completed']);
    device:=jsonb_build_object('id',entity,'completed',payload->'completed');
  ELSE RAISE EXCEPTION 'Unsupported planner change.' USING ERRCODE='22023';
  END CASE;
  SELECT * INTO head FROM private.sync_entities WHERE user_id=p_user AND domain='planner' AND entity_id=entity;
  IF NOT FOUND OR head.entity_type<>kind OR head.change_type<>'upsert' THEN RETURN '{"status":"rejected","code":"entity_not_found"}'::jsonb; END IF;
  IF head.server_version<>base THEN RETURN '{"status":"conflict","code":"change_conflict"}'::jsonb; END IF;
  pins:=jsonb_build_object(kind||':'||entity,base);
  IF other IS NOT NULL THEN
    SELECT * INTO head FROM private.sync_entities WHERE user_id=p_user AND domain='planner' AND entity_id=other;
    IF NOT FOUND OR head.entity_type<>'planned_workout' OR head.change_type<>'upsert' THEN RETURN '{"status":"rejected","code":"entity_not_found"}'::jsonb; END IF;
    IF head.server_version<>other_version THEN RETURN '{"status":"conflict","code":"change_conflict"}'::jsonb; END IF;
    pins:=pins||jsonb_build_object('planned_workout:'||other,other_version);
  END IF;
  before:=CASE kind WHEN 'planned_recovery' THEN private.saker_change_recovery_view(p_user,kind,entity) ELSE private.saker_change_planned_view(p_user,entity) END;
  IF other IS NOT NULL THEN before:=jsonb_build_array(before,private.saker_change_planned_view(p_user,other)); END IF;
  op:=jsonb_build_object('operation_id',p_change->'operation_id','entity_type',kind,'entity_id',entity,'command',command,
    'base_version',base,'payload_version',1,'payload',device||jsonb_build_object('expected_effects',jsonb_build_array(
      jsonb_build_object('entity_type',kind,'entity_id',entity,'base_version',base,'change_type','upsert'))));
  target:=entity;
  IF command='complete_planned_workout' THEN
    -- A completion lands on the current plan of the requested plan's lineage.
    SELECT w.sync_id INTO target FROM public.planned_workouts w WHERE w.user_id=p_user
      AND w.id=(private.saker_change_planner_probe(p_user,op)#>>'{reply,planned_workout_id}')::bigint;
    target:=coalesce(target,entity);
    IF target<>entity THEN op:=op||jsonb_build_object('entity_id',target); pins:='{}'; END IF;
  END IF;
  run:=private.saker_change_planner_run(p_user,op,pins);
  IF run#>>'{result,operation_status}'='applied' THEN
    after:=CASE kind WHEN 'planned_recovery' THEN private.saker_change_recovery_view(p_user,kind,entity) ELSE private.saker_change_planned_view(p_user,target) END;
    IF other IS NOT NULL THEN after:=jsonb_build_array(after,private.saker_change_planned_view(p_user,other)); END IF;
  END IF;
  RETURN private.saker_change_planner_outcome(kind,entity,run,before,after);
END; $function$;

-- Recovery sessions (stretch, foam roll, sauna, cold plunge, massage, yoga).
-- Times are instants; a duration resolves to an end time at preview.
CREATE FUNCTION private.saker_change_recovery(p_user uuid,p_change jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $function$
DECLARE command text:=p_change->>'command'; entity uuid:=(p_change->>'entity_id')::uuid;
  base bigint:=(p_change->>'expected_version')::bigint; payload jsonb:=p_change->'payload';
  head private.sync_entities%ROWTYPE; d jsonb; started timestamptz; ended timestamptz; planned uuid;
  device jsonb; op jsonb; run jsonb; before jsonb; after jsonb;
BEGIN
  IF NOT private.saker_write_authorized(p_user) THEN RAISE EXCEPTION 'Recovery change caller mismatch.' USING ERRCODE='42501'; END IF;
  IF command='log_recovery_session' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"recovery_type":"string","started_at":"timestamp","ended_at":"timestamp?","duration_minutes":"number?",
      "temperature_celsius":"number?","notes":"string?","planned_recovery_id":"uuid?"}',ARRAY['recovery_type','started_at']);
    IF base<>0 OR payload->>'recovery_type' NOT IN ('stretch','foam_roll','sauna','cold_plunge','massage','yoga') THEN
      RAISE EXCEPTION 'A new recovery session has version 0 and a supported type.' USING ERRCODE='22023'; END IF;
    started:=(payload->>'started_at')::timestamptz;
    IF (payload->>'ended_at' IS NULL)=(payload->>'duration_minutes' IS NULL) THEN
      RAISE EXCEPTION 'Give either ended_at or duration_minutes.' USING ERRCODE='22023'; END IF;
    planned:=(payload->>'planned_recovery_id')::uuid;
    IF planned IS NOT NULL AND NOT EXISTS(SELECT 1 FROM private.sync_entities WHERE user_id=p_user AND domain='planner'
      AND entity_type='planned_recovery' AND entity_id=planned AND change_type='upsert') THEN
      RETURN '{"status":"rejected","code":"entity_not_found"}'::jsonb; END IF;
  ELSIF command IN ('update_recovery_session','delete_recovery_session') THEN
    IF command='update_recovery_session' THEN
      PERFORM private.saker_nutrition_fields(payload,'{"started_at":"timestamp?","ended_at":"timestamp?","duration_minutes":"number?",
        "temperature_celsius":"number?","notes":"string?"}','{}');
      IF payload='{}'::jsonb OR (payload->>'ended_at' IS NOT NULL AND payload->>'duration_minutes' IS NOT NULL) THEN
        RAISE EXCEPTION 'Change at least one field; give ended_at or duration_minutes, not both.' USING ERRCODE='22023'; END IF;
    ELSIF payload<>'{}'::jsonb THEN RAISE EXCEPTION 'A delete takes no payload.' USING ERRCODE='22023';
    END IF;
    SELECT * INTO head FROM private.sync_entities WHERE user_id=p_user AND domain='planner' AND entity_id=entity;
    IF NOT FOUND OR head.entity_type<>'recovery_session' OR head.change_type<>'upsert' THEN RETURN '{"status":"rejected","code":"entity_not_found"}'::jsonb; END IF;
    IF head.server_version<>base THEN RETURN '{"status":"conflict","code":"change_conflict"}'::jsonb; END IF;
    d:=head.record->'data';
    started:=coalesce((payload->>'started_at')::timestamptz,(d->>'started_at')::timestamptz);
    before:=private.saker_change_recovery_view(p_user,'recovery_session',entity);
  ELSE RAISE EXCEPTION 'Unsupported recovery change.' USING ERRCODE='22023';
  END IF;
  IF command<>'delete_recovery_session' THEN
    IF (payload->>'duration_minutes')::numeric NOT BETWEEN 1 AND 1440 OR (payload->>'temperature_celsius')::numeric NOT BETWEEN -30 AND 150
      OR char_length(payload->>'notes')>1000 THEN
      RAISE EXCEPTION 'Recovery duration is 1-1440 minutes, temperature -30-150 C and notes up to 1000 characters.' USING ERRCODE='22023'; END IF;
    ended:=CASE WHEN payload->>'ended_at' IS NOT NULL THEN (payload->>'ended_at')::timestamptz
      WHEN payload->>'duration_minutes' IS NOT NULL THEN started+(payload->>'duration_minutes')::numeric*interval '1 minute'
      -- Moving only the start keeps the recorded duration.
      ELSE started+((d->>'ended_at')::timestamptz-(d->>'started_at')::timestamptz) END;
    IF ended<=started OR ended-started>interval '24 hours' THEN
      RAISE EXCEPTION 'A recovery session ends after it starts, within 24 hours.' USING ERRCODE='22023'; END IF;
  END IF;
  CASE command
  WHEN 'log_recovery_session' THEN
    device:=jsonb_build_object('session',jsonb_build_object('id',entity,'recovery_type',payload->'recovery_type','started_at',started,
        'ended_at',ended,'source',CASE WHEN planned IS NULL THEN 'manual_unscheduled' ELSE 'manual_planned' END,
        'notes',payload->'notes','temperature_celsius',payload->'temperature_celsius'),
      'planned_recovery_session_id',planned);
  WHEN 'update_recovery_session' THEN
    device:=jsonb_build_object('id',entity,'started_at',started,'ended_at',ended,
      'notes',CASE WHEN payload ? 'notes' THEN payload->'notes' ELSE d->'notes' END,
      'temperature_celsius',CASE WHEN payload ? 'temperature_celsius' THEN payload->'temperature_celsius' ELSE d->'temperature_celsius' END);
  ELSE device:=jsonb_build_object('id',entity);
  END CASE;
  op:=jsonb_build_object('operation_id',p_change->'operation_id','entity_type','recovery_session','entity_id',entity,'command',command,
    'base_version',base,'payload_version',1,'payload',device||jsonb_build_object('expected_effects',jsonb_build_array(
      jsonb_build_object('entity_type','recovery_session','entity_id',entity,'base_version',base,
        'change_type',CASE WHEN command='delete_recovery_session' THEN 'delete' ELSE 'upsert' END))));
  run:=private.saker_change_planner_run(p_user,op,jsonb_build_object('recovery_session:'||entity,base));
  IF run#>>'{result,operation_status}'='applied' THEN after:=private.saker_change_recovery_view(p_user,'recovery_session',entity); END IF;
  RETURN private.saker_change_planner_outcome('recovery_session',entity,run,before,after);
END; $function$;

-- One planned session of a new program as Builder publication input: the
-- session snapshot the app starts from plus its materialized plan rows.
CREATE FUNCTION private.saker_change_program_session(p_user uuid,p_identity uuid,p_session jsonb,p_phase text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE kind text:=p_session->>'workout_type'; e jsonb; s jsonb; t jsonb; source jsonb; ref jsonb; label text;
  rows jsonb:='[]'; set_rows jsonb; set_entry jsonb; entries jsonb:='[]'; warmups jsonb; working jsonb; step_rows jsonb:='[]'; steps jsonb:='[]';
  ei integer:=0; si integer; ti integer:=0; set_kind text; loaded jsonb; effort jsonb; content jsonb; minutes integer;
  duration_type text; duration_value numeric; zone jsonb; description text;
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
    FOR t IN SELECT value FROM jsonb_array_elements(coalesce(p_session->'steps',jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'type','active','duration_seconds',minutes*60,'hr_zone',p_session->'target_hr_zone'))))) WITH ORDINALITY ORDER BY ordinality LOOP
      PERFORM private.saker_nutrition_fields(t,'{"type":"string","duration_seconds":"integer?","distance_m":"number?","hr_zone":"integer?","description":"string?"}',ARRAY['type']);
      IF t->>'type' NOT IN ('warmup','active','rest','cooldown','recover') OR (t->>'duration_seconds' IS NOT NULL AND t->>'distance_m' IS NOT NULL)
        OR (t->>'duration_seconds')::integer NOT BETWEEN 1 AND 86400 OR (t->>'distance_m')::numeric NOT BETWEEN 1 AND 1000000
        OR (t->>'hr_zone')::integer NOT BETWEEN 1 AND 5 OR char_length(t->>'description')>200 THEN
        RAISE EXCEPTION 'Each step has a known type and at most one of duration_seconds and distance_m.' USING ERRCODE='22023'; END IF;
      duration_type:=CASE WHEN t->>'duration_seconds' IS NOT NULL THEN 'time' WHEN t->>'distance_m' IS NOT NULL THEN 'distance' ELSE 'open' END;
      duration_value:=coalesce((t->>'duration_seconds')::numeric,(t->>'distance_m')::numeric);
      zone:=t->'hr_zone';
      description:=coalesce(nullif(btrim(t->>'description'),''),initcap(t->>'type')||CASE duration_type
        WHEN 'time' THEN ': '||(duration_value::integer/60)||':'||lpad((duration_value::integer%60)::text,2,'0')
        WHEN 'distance' THEN ': '||duration_value||' m' ELSE '' END||CASE WHEN zone IS NULL THEN '' ELSE ' @ Z'||(zone#>>'{}') END);
      step_rows:=step_rows||jsonb_build_array(jsonb_build_object('step_order',ti,'step_type',t->'type','duration_type',duration_type,
        'duration_value',duration_value,'distance_unit',CASE WHEN duration_type='distance' THEN 'm' END,
        'target_type',CASE WHEN zone IS NULL THEN 'open' ELSE 'hr_zone' END,'target_value',zone,'target_low',NULL,'target_high',NULL,
        'repeat_count',NULL,'repeat_group',NULL,'description',description,'notes',NULL));
      steps:=steps||jsonb_build_array(jsonb_build_object('id','step-'||ti,'stepOrder',ti,'stepType',t->'type','durationType',duration_type,
        'durationValue',duration_value,'distanceUnit',CASE WHEN duration_type='distance' THEN 'm' END,
        'targetType',CASE WHEN zone IS NULL THEN 'open' ELSE 'hr_zone' END,'targetValue',zone,'targetLow',NULL,'targetHigh',NULL,
        'repeatCount',NULL,'repeatGroup',NULL,'description',description,'notes',''));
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

-- A whole multi-week program as one change, through the web Builder
-- publication. It becomes the active program; others stay as history.
CREATE FUNCTION private.saker_change_program_create(p_user uuid,p_change jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $function$
DECLARE entity uuid:=(p_change->>'entity_id')::uuid; payload jsonb:=p_change->'payload'; weeks integer;
  phases jsonb; phase text; s jsonb; entry jsonb; sessions jsonb:='[]'; targets jsonb; t jsonb; position integer:=0;
  publish jsonb; cursors jsonb; effects jsonb;
BEGIN
  IF octet_length(payload::text)>262144 THEN RAISE EXCEPTION 'Reduce the program to 256 KiB.' USING ERRCODE='22023'; END IF;
  PERFORM private.saker_nutrition_fields(payload,'{"name":"string","description":"string?","start_date":"date","weeks":"integer","phases":"array?",
    "sessions":"array","nutrition_targets":"array?"}',ARRAY['name','start_date','weeks','sessions']);
  weeks:=(payload->>'weeks')::integer;
  IF (p_change->>'expected_version')::bigint<>0 OR char_length(btrim(payload->>'name')) NOT BETWEEN 1 AND 200 OR char_length(payload->>'description')>1000
    OR weeks NOT BETWEEN 1 AND 52 OR jsonb_array_length(payload->'sessions') NOT BETWEEN 1 AND 56
    OR jsonb_array_length(payload->'nutrition_targets') NOT BETWEEN 1 AND 28 THEN
    RAISE EXCEPTION 'A new program has version 0, a name, 1-52 weeks, 1-56 sessions and 1-28 nutrition targets when given.' USING ERRCODE='22023'; END IF;
  FOR t IN SELECT value FROM jsonb_array_elements(coalesce(payload->'phases','[]')) LOOP
    PERFORM private.saker_nutrition_fields(t,'{"name":"string","weeks":"integer"}',ARRAY['name','weeks']);
    IF char_length(btrim(t->>'name')) NOT BETWEEN 1 AND 60 OR (t->>'weeks')::integer<1 THEN
      RAISE EXCEPTION 'Each phase has a name and at least one week.' USING ERRCODE='22023'; END IF;
  END LOOP;
  SELECT coalesce(jsonb_agg(jsonb_build_object('phase',btrim(p->>'name'),'weeks',(p->>'weeks')::integer) ORDER BY o),
      jsonb_build_array(jsonb_build_object('phase','Training','weeks',weeks)))
    INTO phases FROM jsonb_array_elements(payload->'phases') WITH ORDINALITY x(p,o);
  IF (SELECT sum((value->>'weeks')::integer) FROM jsonb_array_elements(phases))<>weeks THEN
    RAISE EXCEPTION 'Phase weeks must add up to the program weeks.' USING ERRCODE='22023'; END IF;
  FOR s IN SELECT value FROM jsonb_array_elements(payload->'sessions') WITH ORDINALITY ORDER BY ordinality LOOP
    IF jsonb_typeof(s)<>'object' OR jsonb_typeof(s->'week')<>'number' OR (s->>'week')::numeric NOT BETWEEN 1 AND weeks
      OR jsonb_typeof(s->'day')<>'number' OR (s->>'day')::numeric NOT BETWEEN 1 AND 7 THEN
      RAISE EXCEPTION 'Each session has a week within the program and a day 1-7.' USING ERRCODE='22023'; END IF;
    SELECT p->>'phase' INTO phase FROM (SELECT p,sum((p->>'weeks')::integer) OVER (ORDER BY o) upto FROM jsonb_array_elements(phases) WITH ORDINALITY x(p,o)) w
      WHERE upto>=(s->>'week')::integer ORDER BY upto LIMIT 1;
    entry:=private.saker_change_program_session(p_user,private.saker_change_derived_uuid(entity,'session:'||position),s,phase);
    IF entry IS NULL THEN RETURN '{"status":"rejected","code":"invalid_reference"}'::jsonb; END IF;
    sessions:=sessions||jsonb_build_array(jsonb_build_object('client_id','s'||position,'plan_session_id',NULL)||entry);
    position:=position+1;
  END LOOP;
  IF payload ? 'nutrition_targets' THEN
    targets:='[]';
    FOR t IN SELECT value FROM jsonb_array_elements(payload->'nutrition_targets') WITH ORDINALITY ORDER BY ordinality LOOP
      PERFORM private.saker_nutrition_fields(t,'{"calorie_target":"integer","protein_g":"number","carbs_g":"number","fat_g":"number"}',
        ARRAY['calorie_target','protein_g','carbs_g','fat_g']);
      IF (t->>'calorie_target')::integer NOT BETWEEN 800 AND 10000 OR (t->>'protein_g')::numeric NOT BETWEEN 0 AND 1000
        OR (t->>'carbs_g')::numeric NOT BETWEEN 0 AND 2000 OR (t->>'fat_g')::numeric NOT BETWEEN 0 AND 1000 THEN
        RAISE EXCEPTION 'Nutrition targets are 800-10000 kcal with gram macros.' USING ERRCODE='22023'; END IF;
      targets:=targets||jsonb_build_array(t||jsonb_build_object('day_index',jsonb_array_length(targets)));
    END LOOP;
  END IF;
  publish:=jsonb_build_object('mode','create_new','name',btrim(payload->>'name'),'description',coalesce(payload->>'description',''),
    'start_date',payload->'start_date','phase_schedule',phases,'loaded_program_id',NULL,'expected_revision',NULL,
    'sessions',sessions,'nutrition_targets',targets);
  SELECT jsonb_object_agg(domain,current_cursor) INTO cursors FROM private.sync_streams WHERE user_id=p_user AND domain IN ('planner','nutrition');
  BEGIN
    PERFORM private.publish_builder_plan_for_user(p_user,(p_change->>'operation_id')::uuid,publish,entity);
  EXCEPTION
    WHEN insufficient_privilege OR foreign_key_violation THEN RETURN '{"status":"rejected","code":"invalid_reference"}'::jsonb;
    WHEN unique_violation THEN RETURN '{"status":"rejected","code":"duplicate_planner_identity"}'::jsonb;
    WHEN check_violation OR not_null_violation OR numeric_value_out_of_range OR invalid_text_representation THEN
      RETURN '{"status":"rejected","code":"invalid_program_value"}'::jsonb;
  END;
  -- Every planner and nutrition head this publication wrote, program first.
  SELECT jsonb_agg(jsonb_build_object('stream',c.domain,'entity_type',c.entity_type,'id',c.entity_id)
      ORDER BY c.entity_id<>entity,c.domain,c.first_cursor) INTO effects
    FROM (SELECT domain,entity_type,entity_id,min(cursor) first_cursor FROM private.sync_changes
      WHERE user_id=p_user AND domain IN ('planner','nutrition') AND cursor>coalesce((cursors->>domain)::bigint,0)
      GROUP BY domain,entity_type,entity_id) c;
  IF jsonb_array_length(effects)>64 THEN RAISE EXCEPTION 'The program replaces too many records; create it in blocks.' USING ERRCODE='22023'; END IF;
  RETURN jsonb_build_object('status','applied','entity_type','training_program','entity_id',entity,
    'operation',jsonb_build_object('operation_id',p_change->'operation_id','command','create_program','entity_id',entity,'payload',publish),
    'before',NULL,'after',private.saker_change_program_view(p_user,entity,true),'effects',effects);
END; $function$;

-- Programs: create a whole program, rename it, or make it the active one.
CREATE FUNCTION private.saker_change_programs(p_user uuid,p_change jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $function$
DECLARE command text:=p_change->>'command'; entity uuid:=(p_change->>'entity_id')::uuid;
  base bigint:=(p_change->>'expected_version')::bigint; payload jsonb:=p_change->'payload';
  head private.sync_entities%ROWTYPE; before jsonb; others uuid[]; effects jsonb;
BEGIN
  IF NOT private.saker_write_authorized(p_user) THEN RAISE EXCEPTION 'Program change caller mismatch.' USING ERRCODE='42501'; END IF;
  IF command='create_program' THEN RETURN private.saker_change_program_create(p_user,p_change); END IF;
  IF command='update_program_header' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"name":"string?","description":"string?"}','{}');
    IF payload='{}'::jsonb OR char_length(btrim(payload->>'name')) NOT BETWEEN 1 AND 200 OR char_length(payload->>'description')>1000 THEN
      RAISE EXCEPTION 'Change the name (1-200 characters) or the description (up to 1000).' USING ERRCODE='22023'; END IF;
  ELSIF command='set_active_program' THEN
    IF payload<>'{}'::jsonb THEN RAISE EXCEPTION 'Activating a program takes no payload.' USING ERRCODE='22023'; END IF;
  ELSE RAISE EXCEPTION 'Unsupported program change.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO head FROM private.sync_entities WHERE user_id=p_user AND domain='planner' AND entity_id=entity;
  IF NOT FOUND OR head.entity_type<>'training_program' OR head.change_type<>'upsert' THEN RETURN '{"status":"rejected","code":"entity_not_found"}'::jsonb; END IF;
  IF head.server_version<>base THEN RETURN '{"status":"conflict","code":"change_conflict"}'::jsonb; END IF;
  before:=private.saker_change_program_view(p_user,entity,false);
  IF command='update_program_header' THEN
    IF (before->>'name') IS NOT DISTINCT FROM coalesce(btrim(payload->>'name'),before->>'name')
      AND (before->>'description') IS NOT DISTINCT FROM coalesce(payload->>'description',before->>'description') THEN
      RETURN '{"status":"rejected","code":"program_unchanged"}'::jsonb; END IF;
    UPDATE public.training_programs SET name=coalesce(btrim(payload->>'name'),name),description=coalesce(payload->>'description',description)
      WHERE user_id=p_user AND sync_id=entity;
    effects:=jsonb_build_array(jsonb_build_object('stream','planner','entity_type','training_program','id',entity));
  ELSE
    IF (before->>'active')::boolean THEN RETURN '{"status":"rejected","code":"program_already_active"}'::jsonb; END IF;
    others:=ARRAY(SELECT sync_id FROM public.training_programs WHERE user_id=p_user AND is_active AND sync_id<>entity ORDER BY sync_id);
    UPDATE public.training_programs SET is_active=false WHERE user_id=p_user AND is_active AND sync_id<>entity;
    UPDATE public.training_programs SET is_active=true WHERE user_id=p_user AND sync_id=entity;
    SELECT jsonb_agg(jsonb_build_object('stream','planner','entity_type','training_program','id',x) ORDER BY o) INTO effects
      FROM unnest(ARRAY[entity]||others) WITH ORDINALITY u(x,o);
  END IF;
  RETURN jsonb_build_object('status','applied','entity_type','training_program','entity_id',entity,
    'operation',jsonb_build_object('operation_id',p_change->'operation_id','command',command,'entity_id',entity,'base_version',base,'payload',payload),
    'before',before,'after',private.saker_change_program_view(p_user,entity,false),'effects',effects);
END; $function$;

REVOKE ALL ON FUNCTION private.saker_change_derived_uuid(uuid,text),private.saker_change_lock(uuid,text[]),
  private.saker_planner_write_commands(uuid,jsonb),private.saker_planner_write(uuid,jsonb),private.saker_builder_plan(uuid,uuid,text,jsonb),
  private.web_builder_materialize(uuid,bigint,jsonb,uuid),private.publish_builder_plan_for_user(uuid,uuid,jsonb,uuid),
  private.saker_change_planned_view(uuid,uuid),private.saker_change_recovery_view(uuid,text,uuid),private.saker_change_program_view(uuid,uuid,boolean),
  private.saker_change_planner_probe(uuid,jsonb),private.saker_change_planner_run(uuid,jsonb,jsonb),
  private.saker_change_planner_outcome(text,uuid,jsonb,jsonb,jsonb),private.saker_change_plan_edit(uuid,jsonb),
  private.saker_change_planner(uuid,jsonb),private.saker_change_recovery(uuid,jsonb),
  private.saker_change_program_session(uuid,uuid,jsonb,text),private.saker_change_program_create(uuid,jsonb),private.saker_change_programs(uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
NOTIFY pgrst,'reload schema';
COMMIT;
