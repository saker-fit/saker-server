-- Saker normalized migration baseline.
-- Source: read-only Supabase CLI schema dump of production project
-- yhjrpgjglzzwgzvffjmv on 2026-08-23 (PostgreSQL 17.6.1.063).
-- Source dump SHA-256 before this provenance header:
-- 2cce2fd636a3a579ebbbd16f3c7a06905087a8ee0ef9b4852cd1ed75c7e71ac3
-- Scope: Saker-owned public and private schemas, reflecting the deployed
-- contract through v125. Supabase-managed auth/storage schemas are supplied by
-- the platform; Saker-owned storage policies and bucket data are forward
-- migration concerns rather than part of this schema-only snapshot.
-- Historical root supabase_v*.sql files remain immutable provenance artifacts;
-- they are not replayed by the normalized Supabase CLI migration graph.

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;


CREATE SCHEMA IF NOT EXISTS "private";


ALTER SCHEMA "private" OWNER TO "postgres";


CREATE SCHEMA IF NOT EXISTS "public";


-- pg_dump omits extension installation statements. These two extensions are
-- installed in the public schema in production and their public operator/
-- function names are referenced by the dumped indexes and functions below.
CREATE EXTENSION IF NOT EXISTS "pg_trgm" WITH SCHEMA "public";
CREATE EXTENSION IF NOT EXISTS "unaccent" WITH SCHEMA "public";

-- Supabase CLI local bootstrap defaults can differ from older hosted projects.
-- Normalize them before creating Saker objects so pg_dump's explicit grants
-- reproduce production ACLs instead of inheriting extra local/hosted migration
-- role rights. The unqualified statements cover the current migration executor;
-- the FOR ROLE statements preserve the intended long-lived postgres defaults.
ALTER DEFAULT PRIVILEGES IN SCHEMA "public"
  REVOKE ALL ON TABLES FROM "anon", "authenticated";
ALTER DEFAULT PRIVILEGES IN SCHEMA "public"
  REVOKE ALL ON TABLES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA "public"
  REVOKE ALL ON SEQUENCES FROM "anon", "authenticated";
ALTER DEFAULT PRIVILEGES IN SCHEMA "public"
  REVOKE ALL ON SEQUENCES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA "public"
  REVOKE EXECUTE ON FUNCTIONS FROM "anon", "authenticated";
ALTER DEFAULT PRIVILEGES IN SCHEMA "public"
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA "private"
  REVOKE ALL ON TABLES FROM PUBLIC, "anon", "authenticated";
ALTER DEFAULT PRIVILEGES IN SCHEMA "private"
  REVOKE ALL ON SEQUENCES FROM PUBLIC, "anon", "authenticated";
ALTER DEFAULT PRIVILEGES IN SCHEMA "private"
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, "anon", "authenticated";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public"
  REVOKE ALL ON TABLES FROM "anon", "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public"
  REVOKE ALL ON TABLES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public"
  REVOKE ALL ON SEQUENCES FROM "anon", "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public"
  REVOKE ALL ON SEQUENCES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public"
  REVOKE EXECUTE ON FUNCTIONS FROM "anon", "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public"
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;


ALTER SCHEMA "public" OWNER TO "pg_database_owner";


COMMENT ON SCHEMA "public" IS 'standard public schema';



CREATE TYPE "public"."duration_type_enum" AS ENUM (
    'time',
    'distance',
    'lap_button',
    'calories',
    'hr_less_than',
    'hr_greater_than',
    'open'
);


ALTER TYPE "public"."duration_type_enum" OWNER TO "postgres";


CREATE TYPE "public"."step_type_enum" AS ENUM (
    'warmup',
    'active',
    'rest',
    'cooldown',
    'recover',
    'repeat'
);


ALTER TYPE "public"."step_type_enum" OWNER TO "postgres";


CREATE TYPE "public"."target_type_enum" AS ENUM (
    'hr_zone',
    'hr_bpm',
    'pace',
    'speed',
    'power',
    'cadence',
    'open'
);


ALTER TYPE "public"."target_type_enum" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."enqueue_all_performance_users"() RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_count integer;
begin
  insert into private.performance_recompute_queue (user_id, requested_at, reasons)
  select users.user_id, now(), array['nightly_reconciliation']
  from (
    select user_id from public.health_activities
    union
    select user_id from public.workouts
    union
    select user_id from private.performance_saker_sessions_source
    union
    select user_id from public.planned_workouts
    union
    select user_id from public.planned_recovery_sessions
    union
    select user_id from public.weight_logs
    union
    select user_id from public.arena_session_summaries where user_id is not null
  ) users
  on conflict (user_id) do update
  set requested_at = least(
        private.performance_recompute_queue.requested_at,
        excluded.requested_at
      ),
      reasons = array['nightly_reconciliation'];

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;


ALTER FUNCTION "private"."enqueue_all_performance_users"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."enqueue_performance_recompute"("p_user_id" "uuid", "p_reason" "text" DEFAULT 'source_changed'::"text") RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  insert into private.performance_recompute_queue (
    user_id,
    requested_at,
    reasons,
    attempts,
    last_attempt_at,
    last_error
  )
  values (
    p_user_id,
    now(),
    array[left(coalesce(nullif(p_reason, ''), 'source_changed'), 80)],
    0,
    null,
    null
  )
  on conflict (user_id) do update
  set requested_at = least(
        private.performance_recompute_queue.requested_at,
        excluded.requested_at
      ),
      reasons = (
        select array_agg(distinct reason)
        from unnest(
          private.performance_recompute_queue.reasons || excluded.reasons
        ) as reason
      ),
      last_error = null;
$$;


ALTER FUNCTION "private"."enqueue_performance_recompute"("p_user_id" "uuid", "p_reason" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."performance_attribute_score"("p_user_id" "uuid", "p_attribute" "text", "p_start" "date", "p_end" "date", "p_scoring_version" "text", "p_timezone" "text") RETURNS numeric
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  with d as (
    select *
    from public.athlete_daily_metrics m
    where m.user_id = p_user_id
      and m.scoring_version = p_scoring_version
      and m.metric_date between p_start and p_end
  ),
  bodyweight as (
    select logs.weight_kg
    from public.weight_logs logs
    where logs.user_id = p_user_id and logs.weight_kg > 0
    order by logs.logged_at desc
    limit 1
  ),
  observations as (
    select
      metric_date as observation_date,
      case p_attribute
        when 'stamina' then least(
          100,
          greatest(
            0,
            10
              + least(run_distance_meters / 1000.0, 35) * 2
              + least(zone_two_seconds / 60.0, 180) / 10
          )
        )
        when 'work_capacity' then least(
          100,
          greatest(
            0,
            10
              + least(training_duration_seconds / 60.0, 300) / 6
              + least(completed_sets, 40)
          )
        )
        when 'discipline' then least(
          100,
          greatest(
            0,
            90 * coalesce(
              completed_planned_sessions::numeric
                / nullif(planned_sessions, 0),
              0
            )
            + 10 * coalesce(
              completed_recovery_sessions::numeric
                / nullif(planned_recovery_sessions, 0),
              0
            )
          )
        )
        else null
      end as observation_score
    from d

    union all

    select
      (e.achieved_at at time zone p_timezone)::date,
      case
        when p_attribute = 'speed' and e.unit = 'm/s' then least(
          100,
          greatest(0, 20 + (e.raw_value - 2) * 25)
        )
        when p_attribute = 'power' and e.unit = 'm/s' then least(
          100,
          greatest(0, 15 + e.raw_value * 12)
        )
        when p_attribute = 'power' and e.unit = 'W' then least(
          100,
          greatest(0, 10 + e.raw_value / 10)
        )
        when p_attribute = 'power'
          and e.effort_key = 'explosive_lift'
          and e.unit = 'kg' then least(
            100,
            greatest(
              0,
              case
                when (select weight_kg from bodyweight) > 0 then
                  (
                    e.raw_value / (select weight_kg from bodyweight) - 0.2
                  ) / (1.5 - 0.2) * 100
                else (e.raw_value - 15) / (120 - 15) * 100
              end
            )
          )
        when p_attribute = 'strength'
          and e.effort_key like 'strength_%'
          and e.unit = 'kg' then least(
            100,
            greatest(
              0,
              case
                when (select weight_kg from bodyweight) > 0 then
                  (
                    e.raw_value / (select weight_kg from bodyweight) - 0.25
                  ) / (2.0 - 0.25) * 100
                else (e.raw_value - 20) / (180 - 20) * 100
              end
            )
          )
        else null
      end
    from public.activity_performance_efforts e
    where e.user_id = p_user_id
      and e.scoring_version = p_scoring_version
      and (e.achieved_at at time zone p_timezone)::date between p_start and p_end
      and (
        (
          p_attribute = 'speed'
          and e.effort_key in ('overall_speed', '400m', '1_mile', '5k', '10k')
        )
        or (
          p_attribute = 'power'
          and e.effort_key in (
            '10s_speed',
            '30s_speed',
            '60s_speed',
            '10s_power',
            '30s_power',
            '60s_power',
            'explosive_lift'
          )
        )
        or (
          p_attribute = 'strength'
          and e.effort_key like 'strength_%'
        )
      )
  ),
  best_per_date as (
    select observation_date, max(observation_score) as observation_score
    from observations
    where observation_score is not null
    group by observation_date
  ),
  best_three as (
    select observation_date, observation_score
    from best_per_date
    order by observation_score desc, observation_date desc
    limit 3
  ),
  discipline_window as (
    select
      count(*) filter (
        where planned_sessions + planned_recovery_sessions > 0
      ) as evidence_dates,
      case
        when sum(planned_sessions) <= 0 then null
        when sum(planned_recovery_sessions) > 0 then
          90 * sum(completed_planned_sessions)::numeric
            / nullif(sum(planned_sessions), 0)
          + 10 * sum(completed_recovery_sessions)::numeric
            / nullif(sum(planned_recovery_sessions), 0)
        else
          100 * sum(completed_planned_sessions)::numeric
            / nullif(sum(planned_sessions), 0)
      end as discipline_score
    from d
  )
  select case
    when p_attribute = 'discipline' then (
      select case
        when evidence_dates < 2 then null
        else round(discipline_score, 0)
      end
      from discipline_window
    )
    else (
      select case
        when count(distinct observation_date) < 2 then null
        else round(
          percentile_cont(0.5) within group (order by observation_score)::numeric,
          0
        )
      end
      from best_three
    )
  end;
$$;


ALTER FUNCTION "private"."performance_attribute_score"("p_user_id" "uuid", "p_attribute" "text", "p_start" "date", "p_end" "date", "p_scoring_version" "text", "p_timezone" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."performance_confidence"("p_evidence_count" integer, "p_last_evidence_at" timestamp with time zone, "p_component_coverage" integer, "p_source_quality" numeric) RETURNS "text"
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select case
    when coalesce(p_evidence_count, 0) < 2
      or coalesce(p_component_coverage, 0) < 1 then 'insufficient'
    when p_evidence_count >= 12
      and p_component_coverage >= 2
      and coalesce(p_source_quality, 0) >= 0.6
      and p_last_evidence_at >= now() - interval '21 days' then 'high'
    when p_evidence_count >= 6
      and p_component_coverage >= 1
      and coalesce(p_source_quality, 0) >= 0.4
      and p_last_evidence_at >= now() - interval '45 days' then 'medium'
    else 'low'
  end;
$$;


ALTER FUNCTION "private"."performance_confidence"("p_evidence_count" integer, "p_last_evidence_at" timestamp with time zone, "p_component_coverage" integer, "p_source_quality" numeric) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."performance_exercise_metadata_trigger"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_user record;
begin
  if tg_table_name = 'exercises' then
    for v_user in
      select distinct we.user_id
      from public.workout_exercises we
      where we.exercise_id = coalesce(new.id, old.id)
    loop
      perform private.enqueue_performance_recompute(
        v_user.user_id,
        'exercise_performance_tags_changed'
      );
    end loop;
  else
    perform private.enqueue_performance_recompute(
      coalesce(new.user_id, old.user_id),
      'user_exercise_performance_tags_changed'
    );
  end if;
  return coalesce(new, old);
end;
$$;


ALTER FUNCTION "private"."performance_exercise_metadata_trigger"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."performance_json_numeric"("p_payload" "jsonb", "p_key" "text") RETURNS numeric
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $_$
  select case
    when coalesce(p_payload ->> p_key, '') ~ '^-?[0-9]+([.][0-9]+)?$'
      then (p_payload ->> p_key)::numeric
    else null
  end;
$_$;


ALTER FUNCTION "private"."performance_json_numeric"("p_payload" "jsonb", "p_key" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."performance_source_change_trigger"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_user_id uuid;
begin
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
$$;


ALTER FUNCTION "private"."performance_source_change_trigger"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."prevent_performance_version_mutation"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if tg_op = 'DELETE' then
    if old.approved_at is not null then
      raise exception 'Approved Performance scoring versions are immutable';
    end if;
    return old;
  end if;

  if old.approved_at is not null and (
    new.version_key is distinct from old.version_key
    or new.algorithm_version is distinct from old.algorithm_version
    or new.benchmark_config is distinct from old.benchmark_config
    or new.config_hash is distinct from old.config_hash
    or new.approved_at is distinct from old.approved_at
    or new.approved_by is distinct from old.approved_by
    or new.created_at is distinct from old.created_at
  ) then
    raise exception 'Approved Performance scoring versions are immutable';
  end if;
  return new;
end;
$$;


ALTER FUNCTION "private"."prevent_performance_version_mutation"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."process_performance_recompute_queue"("p_limit" integer DEFAULT 50) RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_job record;
  v_processed integer := 0;
begin
  for v_job in
    select q.user_id
    from private.performance_recompute_queue q
    where q.requested_at <= now()
    order by q.requested_at
    for update skip locked
    limit greatest(1, least(coalesce(p_limit, 50), 250))
  loop
    begin
      update private.performance_recompute_queue
      set attempts = attempts + 1,
          last_attempt_at = now(),
          last_error = null
      where user_id = v_job.user_id;

      perform private.refresh_performance_user(v_job.user_id);

      delete from private.performance_recompute_queue
      where user_id = v_job.user_id;
      v_processed := v_processed + 1;
    exception when others then
      update private.performance_recompute_queue
      set last_error = left(sqlerrm, 1000),
          requested_at = now() + interval '5 minutes'
      where user_id = v_job.user_id;
    end;
  end loop;

  return v_processed;
end;
$$;


ALTER FUNCTION "private"."process_performance_recompute_queue"("p_limit" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."refresh_performance_user"("p_user_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_version text;
  v_timezone text := 'UTC';
  v_today date;
  v_attribute text;
  v_score numeric;
  v_previous numeric;
  v_evidence_count integer;
  v_last_evidence_at timestamptz;
  v_source_quality numeric;
  v_confidence text;
  v_week_start date;
  v_trial_index integer;
  v_baseline numeric;
  v_current numeric;
  v_target numeric;
  v_weak_pattern text;
begin
  if p_user_id is null then
    return;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 7391));

  select case
    when exists (
      select 1
      from pg_catalog.pg_timezone_names zones
      where zones.name = profile.timezone
    ) then profile.timezone
    else 'UTC'
  end
  into v_timezone
  from public.user_profiles profile
  where profile.id = p_user_id;
  v_timezone := coalesce(v_timezone, 'UTC');
  v_today := (now() at time zone v_timezone)::date;
  v_week_start := date_trunc('week', v_today)::date;

  select version_key into v_version
  from private.performance_scoring_versions
  where is_active
  order by created_at desc
  limit 1;

  if v_version is null then
    return;
  end if;

  insert into public.athlete_daily_metrics (
    user_id,
    metric_date,
    scoring_version,
    run_distance_meters,
    run_duration_seconds,
    zone_two_seconds,
    strength_volume_kg,
    completed_sets,
    training_duration_seconds,
    planned_sessions,
    completed_planned_sessions,
    planned_recovery_sessions,
    completed_recovery_sessions,
    source_count,
    metric_payload,
    calculated_at
  )
  with days as (
    select generate_series(v_today - 179, v_today, interval '1 day')::date as metric_date
  ),
  activity as (
    select
      (c.occurred_at at time zone v_timezone)::date as metric_date,
      sum(c.distance_meters) filter (where c.modality in ('run', 'walk')) as run_distance_meters,
      sum(c.duration_seconds) filter (where c.modality in ('run', 'walk')) as run_duration_seconds,
      sum(
        case
          when c.avg_hr is not null
            and c.modality in ('run', 'walk', 'bike')
            and c.avg_hr between 105 and 155
          then c.duration_seconds
          else 0
        end
      ) as zone_two_seconds,
      sum(c.strength_volume_kg) as strength_volume_kg,
      sum(c.completed_sets) as completed_sets,
      sum(c.duration_seconds) as training_duration_seconds,
      count(*) as source_count,
      jsonb_build_object(
        'modalities', jsonb_agg(distinct c.modality),
        'evidence', jsonb_agg(distinct c.evidence_class)
      ) as metric_payload
    from private.performance_activity_canonical c
    where c.user_id = p_user_id
      and (c.occurred_at at time zone v_timezone)::date
        between v_today - 179 and v_today
    group by (c.occurred_at at time zone v_timezone)::date
  ),
  plans as (
    select
      p.scheduled_date as metric_date,
      count(*) filter (
        where not coalesce(p.is_skipped, false)
          and (
            p.scheduled_date < v_today
            or p.is_completed
            or p.completed_workout_id is not null
            or p.completed_health_activity_id is not null
          )
      ) as planned_sessions,
      count(*) filter (
        where not coalesce(p.is_skipped, false)
          and (
            p.is_completed
            or p.completed_workout_id is not null
            or p.completed_health_activity_id is not null
          )
      ) as completed_planned_sessions
    from public.planned_workouts p
    where p.user_id = p_user_id
      and p.scheduled_date between v_today - 179 and v_today
      and coalesce(p.is_current, true)
    group by p.scheduled_date
  ),
  recovery as (
    select
      r.scheduled_date as metric_date,
      count(*) filter (
        where r.scheduled_date < v_today or r.is_completed
      ) as planned_recovery_sessions,
      count(*) filter (where r.is_completed) as completed_recovery_sessions
    from public.planned_recovery_sessions r
    where r.user_id = p_user_id
      and r.scheduled_date between v_today - 179 and v_today
    group by r.scheduled_date
  )
  select
    p_user_id,
    d.metric_date,
    v_version,
    coalesce(a.run_distance_meters, 0),
    coalesce(a.run_duration_seconds, 0)::integer,
    least(coalesce(a.zone_two_seconds, 0), 10800)::integer,
    coalesce(a.strength_volume_kg, 0),
    least(coalesce(a.completed_sets, 0), 40)::integer,
    least(coalesce(a.training_duration_seconds, 0), 18000)::integer,
    coalesce(p.planned_sessions, 0)::integer,
    coalesce(p.completed_planned_sessions, 0)::integer,
    coalesce(r.planned_recovery_sessions, 0)::integer,
    coalesce(r.completed_recovery_sessions, 0)::integer,
    coalesce(a.source_count, 0)::integer,
    coalesce(a.metric_payload, '{}'::jsonb),
    now()
  from days d
  left join activity a using (metric_date)
  left join plans p using (metric_date)
  left join recovery r using (metric_date)
  on conflict (user_id, metric_date, scoring_version) do update
  set run_distance_meters = excluded.run_distance_meters,
      run_duration_seconds = excluded.run_duration_seconds,
      zone_two_seconds = excluded.zone_two_seconds,
      strength_volume_kg = excluded.strength_volume_kg,
      completed_sets = excluded.completed_sets,
      training_duration_seconds = excluded.training_duration_seconds,
      planned_sessions = excluded.planned_sessions,
      completed_planned_sessions = excluded.completed_planned_sessions,
      planned_recovery_sessions = excluded.planned_recovery_sessions,
      completed_recovery_sessions = excluded.completed_recovery_sessions,
      source_count = excluded.source_count,
      metric_payload = excluded.metric_payload,
      calculated_at = excluded.calculated_at;

  delete from public.activity_performance_efforts e
  where e.user_id = p_user_id and e.scoring_version = v_version;

  insert into public.activity_performance_efforts (
    user_id,
    source_type,
    source_id,
    effort_key,
    discipline,
    distance_meters,
    duration_seconds,
    raw_value,
    unit,
    evidence_class,
    achieved_at,
    scoring_version,
    calculated_at
  )
  select
    c.user_id,
    c.source_type,
    c.source_id,
    case
      when abs(c.distance_meters - 1609.344) / 1609.344 <= 0.03
        then '1_mile'
      when abs(c.distance_meters - 5000) / 5000 <= 0.03
        then '5k'
      when abs(c.distance_meters - 10000) / 10000 <= 0.03
        then '10k'
      else 'overall_speed'
    end,
    'run',
    c.distance_meters,
    c.duration_seconds,
    c.distance_meters / nullif(c.duration_seconds, 0),
    'm/s',
    c.evidence_class,
    c.occurred_at,
    v_version,
    now()
  from private.performance_activity_canonical c
  where c.user_id = p_user_id
    and c.modality in ('run', 'walk')
    and c.distance_meters >= 100
    and c.duration_seconds > 0
  on conflict (user_id, source_type, source_id, effort_key, scoring_version)
  do update set
    distance_meters = excluded.distance_meters,
    duration_seconds = excluded.duration_seconds,
    raw_value = excluded.raw_value,
    evidence_class = excluded.evidence_class,
    achieved_at = excluded.achieved_at,
    calculated_at = excluded.calculated_at;

  insert into public.activity_performance_efforts (
    user_id,
    source_type,
    source_id,
    effort_key,
    discipline,
    distance_meters,
    duration_seconds,
    raw_value,
    unit,
    evidence_class,
    achieved_at,
    scoring_version,
    calculated_at
  )
  select
    h.user_id,
    'health_activity',
    h.id::text,
    left(effort ->> 'key', 80),
    'run',
    private.performance_json_numeric(effort, 'distanceMeters'),
    private.performance_json_numeric(effort, 'durationSeconds')::integer,
    private.performance_json_numeric(effort, 'value'),
    coalesce(nullif(effort ->> 'unit', ''), 'm/s'),
    case
      when coalesce(h.manual_overrides, '{}'::jsonb) <> '{}'::jsonb then 'edited'
      when lower(coalesce(h.source, 'manual')) in ('manual', 'user') then 'manual'
      else 'device'
    end,
    h.start_time,
    v_version,
    now()
  from public.health_activities h
  cross join lateral jsonb_array_elements(
    coalesce(h.summary -> 'performance_efforts', '[]'::jsonb)
  ) effort
  where h.user_id = p_user_id
    and jsonb_typeof(coalesce(h.summary -> 'performance_efforts', '[]'::jsonb)) = 'array'
    and nullif(effort ->> 'key', '') is not null
    and not exists (
      select 1 from public.activity_performance_exclusions x
      where x.user_id = h.user_id
        and x.source_type = 'health_activity'
        and x.source_id = h.id::text
        and x.restored_at is null
    )
    and private.performance_json_numeric(effort, 'value') > 0
  on conflict (user_id, source_type, source_id, effort_key, scoring_version)
  do update set
    distance_meters = excluded.distance_meters,
    duration_seconds = excluded.duration_seconds,
    raw_value = excluded.raw_value,
    evidence_class = excluded.evidence_class,
    achieved_at = excluded.achieved_at,
    calculated_at = excluded.calculated_at;

  insert into public.activity_performance_efforts (
    user_id,
    source_type,
    source_id,
    effort_key,
    discipline,
    distance_meters,
    duration_seconds,
    raw_value,
    unit,
    evidence_class,
    achieved_at,
    scoring_version,
    calculated_at
  )
  with eligible_lifts as (
    select
      w.user_id,
      concat(w.id::text, ':', we.id::text, ':', es.id::text) as source_id,
      case
        when lower(coalesce(e.movement_pattern, ue.movement_pattern, ''))
          ~ '(squat|lunge)' then 'squat'
        when lower(coalesce(e.movement_pattern, ue.movement_pattern, ''))
          like '%hinge%' then 'hinge'
        when lower(coalesce(e.movement_pattern, ue.movement_pattern, ''))
          like '%push%' then 'push'
        when lower(coalesce(e.movement_pattern, ue.movement_pattern, ''))
          like '%pull%' then 'pull'
        else 'other'
      end as pattern_key,
      (
        coalesce(
          private.performance_json_numeric(
            to_jsonb(es),
            'effective_total_resistance_kg'
          ),
          es.weight_kg
        )
        * least(
          1 + es.reps / 30.0,
          36.0 / (37 - es.reps)
        )
      )::numeric as estimated_one_rep_max_kg,
      (
        coalesce(e.performance_tags, '{}'::text[])
          @> array['explosive']::text[]
        or coalesce(ue.performance_tags, '{}'::text[])
          @> array['explosive']::text[]
      ) as is_explosive,
      case
        when lower(coalesce(w.external_source, 'manual')) in ('manual', 'user')
          then 'manual'
        when lower(coalesce(w.external_source, '')) in ('saker', 'saker_recorded')
          then 'saker_recorded'
        else 'device'
      end as evidence_class,
      coalesce(es.logged_at, w.logged_at) as achieved_at
    from public.workouts w
    join public.workout_exercises we on we.workout_id = w.id
    join public.exercise_sets es on es.workout_exercise_id = we.id
    left join public.exercises e on e.id = we.exercise_id
    left join public.user_exercises ue on ue.id = we.user_exercise_id
    where w.user_id = p_user_id
      and w.completion_status in ('completed_pending_metrics', 'finalized')
      and es.is_completed
      and es.reps between 1 and 10
      and coalesce(
        private.performance_json_numeric(
          to_jsonb(es),
          'effective_total_resistance_kg'
        ),
        es.weight_kg,
        0
      ) > 0
      and not exists (
        select 1
        from public.activity_performance_exclusions x
        where x.user_id = p_user_id
          and x.source_type = 'logged_workout'
          and x.source_id = w.id::text
          and x.restored_at is null
      )
  ),
  observations as (
    select
      user_id,
      source_id,
      'strength_' || pattern_key as effort_key,
      estimated_one_rep_max_kg as raw_value,
      evidence_class,
      achieved_at
    from eligible_lifts
    where pattern_key <> 'other'

    union all

    select
      user_id,
      source_id,
      'explosive_lift',
      estimated_one_rep_max_kg,
      evidence_class,
      achieved_at
    from eligible_lifts
    where is_explosive
  )
  select
    user_id,
    'logged_workout',
    source_id,
    effort_key,
    'strength',
    null,
    null,
    raw_value,
    'kg',
    evidence_class,
    achieved_at,
    v_version,
    now()
  from observations
  on conflict (user_id, source_type, source_id, effort_key, scoring_version)
  do update set
    raw_value = excluded.raw_value,
    evidence_class = excluded.evidence_class,
    achieved_at = excluded.achieved_at,
    calculated_at = excluded.calculated_at;

  foreach v_attribute in array array[
    'speed',
    'stamina',
    'strength',
    'power',
    'work_capacity',
    'discipline'
  ]
  loop
    select
      count(*) filter (where evidence.eligible),
      (max(evidence.metric_date) filter (where evidence.eligible))::timestamptz
    into v_evidence_count, v_last_evidence_at
    from (
      select
        m.metric_date,
        case v_attribute
          when 'speed' then m.run_distance_meters > 0
          when 'stamina' then m.run_duration_seconds > 0
          when 'strength' then m.completed_sets > 0
          when 'power' then m.run_duration_seconds > 0
          when 'work_capacity' then m.training_duration_seconds > 0
          when 'discipline' then m.planned_sessions + m.planned_recovery_sessions > 0
          else false
        end as eligible
      from public.athlete_daily_metrics m
      where m.user_id = p_user_id
        and m.scoring_version = v_version
        and m.metric_date between v_today - 89 and v_today
    ) evidence;

    if v_attribute = 'discipline' then
      v_source_quality := 1;
    else
      select avg(c.source_rank / 5.0)
      into v_source_quality
      from private.performance_activity_canonical c
      where c.user_id = p_user_id
        and (c.occurred_at at time zone v_timezone)::date
          between v_today - 89 and v_today
        and case v_attribute
          when 'speed' then c.modality in ('run', 'walk')
          when 'stamina' then c.modality in ('run', 'walk', 'bike')
          when 'strength' then c.modality in ('strength', 'hybrid')
          when 'power' then c.modality in ('run', 'strength', 'hybrid')
          else true
        end;
    end if;

    v_score := private.performance_attribute_score(
      p_user_id,
      v_attribute,
      v_today - 89,
      v_today,
      v_version,
      v_timezone
    );
    v_previous := private.performance_attribute_score(
      p_user_id,
      v_attribute,
      v_today - 179,
      v_today - 90,
      v_version,
      v_timezone
    );
    v_confidence := private.performance_confidence(
      v_evidence_count,
      v_last_evidence_at,
      case
        when v_attribute in ('speed', 'stamina', 'strength') then 2
        else 1
      end,
      v_source_quality
    );

    if v_score is null then
      v_confidence := 'insufficient';
    end if;

    if v_confidence = 'insufficient' then
      v_score := null;
    end if;

    insert into public.athlete_attribute_snapshots (
      user_id,
      as_of_date,
      scoring_version,
      attribute_key,
      score,
      delta_90d,
      confidence,
      strongest_area,
      limiter,
      evidence_count,
      component_scores,
      calculated_at
    )
    values (
      p_user_id,
      v_today,
      v_version,
      v_attribute,
      case when v_score is null then null else round(v_score)::smallint end,
      case
        when v_score is null or v_previous is null then null
        else greatest(-100, least(100, round(v_score - v_previous)))::smallint
      end,
      v_confidence,
      case
        when v_attribute = 'strength' then 'quality completed sets'
        when v_attribute in ('speed', 'stamina', 'power') then 'verified pace-duration evidence'
        when v_attribute = 'discipline' then 'planned session completion'
        else 'quality training density'
      end,
      case
        when v_evidence_count < 3 then 'more evidence needed'
        else 'lowest covered component'
      end,
      v_evidence_count,
      jsonb_build_object(
        'window_days', 90,
        'previous_window_days', 90,
        'aggregation', 'median_best_three',
        'minimum_evidence_dates', 2
      ),
      now()
    )
    on conflict (user_id, as_of_date, scoring_version, attribute_key)
    do update set
      score = excluded.score,
      delta_90d = excluded.delta_90d,
      confidence = excluded.confidence,
      strongest_area = excluded.strongest_area,
      limiter = excluded.limiter,
      evidence_count = excluded.evidence_count,
      component_scores = excluded.component_scores,
      calculated_at = excluded.calculated_at;
  end loop;

  delete from public.athlete_records
  where user_id = p_user_id and scoring_version = v_version;

  insert into public.athlete_records (
    user_id,
    scoring_version,
    scope,
    discipline,
    record_key,
    label,
    raw_value,
    display_value,
    unit,
    achieved_at,
    evidence_class,
    source_type,
    source_id,
    near_record,
    calculated_at
  )
  select
    p_user_id,
    v_version,
    scope.scope_key,
    'running',
    'longest_run',
    'Longest run',
    ranked.distance_meters,
    trim(to_char(ranked.distance_meters / 1000.0, 'FM999990.0')),
    'km',
    ranked.occurred_at,
    ranked.evidence_class,
    ranked.source_type,
    ranked.source_id,
    false,
    now()
  from (values
    ('all_time'::text, null::timestamptz),
    (
      'current_block'::text,
      (
        select max(p.start_date)::timestamptz
        from public.training_programs p
        where p.user_id = p_user_id and p.is_active
      )
    ),
    ('recent'::text, now() - interval '30 days')
  ) as scope(scope_key, cutoff)
  cross join lateral (
    select c.*
    from private.performance_activity_canonical c
    where c.user_id = p_user_id
      and c.modality in ('run', 'walk')
      and c.distance_meters > 0
      and (scope.scope_key <> 'current_block' or scope.cutoff is not null)
      and (scope.cutoff is null or c.occurred_at >= scope.cutoff)
    order by c.distance_meters desc, c.source_rank desc, c.occurred_at desc
    limit 1
  ) ranked;

  insert into public.athlete_records (
    user_id,
    scoring_version,
    scope,
    discipline,
    record_key,
    label,
    raw_value,
    display_value,
    unit,
    achieved_at,
    evidence_class,
    source_type,
    source_id,
    near_record,
    calculated_at
  )
  select
    p_user_id,
    v_version,
    scope.scope_key,
    'running',
    target.effort_key,
    target.label,
    ranked.duration_seconds,
    case
      when ranked.duration_seconds >= 3600 then
        floor(ranked.duration_seconds / 3600)::text || ':'
          || lpad(floor((ranked.duration_seconds % 3600) / 60)::text, 2, '0')
          || ':' || lpad((ranked.duration_seconds % 60)::text, 2, '0')
      else
        floor(ranked.duration_seconds / 60)::text
          || ':' || lpad((ranked.duration_seconds % 60)::text, 2, '0')
    end,
    '',
    ranked.achieved_at,
    ranked.evidence_class,
    ranked.source_type,
    ranked.source_id,
    false,
    now()
  from (values
    ('all_time'::text, null::timestamptz),
    (
      'current_block'::text,
      (
        select max(p.start_date)::timestamptz
        from public.training_programs p
        where p.user_id = p_user_id and p.is_active
      )
    ),
    ('recent'::text, now() - interval '30 days')
  ) as scope(scope_key, cutoff)
  cross join (values
    ('1_mile'::text, '1 mile'::text),
    ('5k'::text, '5K'::text),
    ('10k'::text, '10K'::text)
  ) as target(effort_key, label)
  cross join lateral (
    select efforts.*
    from public.activity_performance_efforts efforts
    where efforts.user_id = p_user_id
      and efforts.scoring_version = v_version
      and efforts.effort_key = target.effort_key
      and efforts.duration_seconds is not null
      and (scope.scope_key <> 'current_block' or scope.cutoff is not null)
      and (scope.cutoff is null or efforts.achieved_at >= scope.cutoff)
    order by
      efforts.duration_seconds,
      case efforts.evidence_class
        when 'verified' then 5
        when 'device' then 4
        when 'saker_recorded' then 3
        when 'edited' then 2
        else 1
      end desc,
      efforts.achieved_at desc
    limit 1
  ) ranked;

  insert into public.athlete_records (
    user_id,
    scoring_version,
    scope,
    discipline,
    record_key,
    label,
    raw_value,
    display_value,
    unit,
    achieved_at,
    evidence_class,
    source_type,
    source_id,
    near_record,
    calculated_at
  )
  select
    p_user_id,
    v_version,
    scope.scope_key,
    'strength',
    'strength_' || pattern.pattern_key,
    initcap(pattern.pattern_key) || ' estimated 1RM',
    ranked.raw_value,
    trim(to_char(ranked.raw_value, 'FM999990.0')),
    'kg',
    ranked.achieved_at,
    ranked.evidence_class,
    ranked.source_type,
    ranked.source_id,
    false,
    now()
  from (values
    ('all_time'::text, null::timestamptz),
    (
      'current_block'::text,
      (
        select max(p.start_date)::timestamptz
        from public.training_programs p
        where p.user_id = p_user_id and p.is_active
      )
    ),
    ('recent'::text, now() - interval '30 days')
  ) as scope(scope_key, cutoff)
  cross join (values
    ('squat'::text),
    ('hinge'::text),
    ('push'::text),
    ('pull'::text)
  ) as pattern(pattern_key)
  cross join lateral (
    select efforts.*
    from public.activity_performance_efforts efforts
    where efforts.user_id = p_user_id
      and efforts.scoring_version = v_version
      and efforts.effort_key = 'strength_' || pattern.pattern_key
      and (scope.scope_key <> 'current_block' or scope.cutoff is not null)
      and (scope.cutoff is null or efforts.achieved_at >= scope.cutoff)
    order by
      efforts.raw_value desc,
      case efforts.evidence_class
        when 'verified' then 5
        when 'device' then 4
        when 'saker_recorded' then 3
        when 'edited' then 2
        else 1
      end desc,
      efforts.achieved_at desc
    limit 1
  ) ranked;

  v_trial_index := abs(hashtext(p_user_id::text || ':' || v_week_start::text)) % 3;

  if v_trial_index = 0 then
    select
      sum(completed_planned_sessions)::numeric
        / nullif(sum(planned_sessions), 0),
      (
        select sum(completed_planned_sessions)::numeric
          / nullif(sum(planned_sessions), 0)
        from public.athlete_daily_metrics
        where user_id = p_user_id
          and scoring_version = v_version
          and metric_date between v_week_start and v_week_start + 6
      )
    into v_baseline, v_current
    from public.athlete_daily_metrics
    where user_id = p_user_id
      and scoring_version = v_version
      and metric_date between v_week_start - 28 and v_week_start - 1;
  elsif v_trial_index = 1 then
    select
      avg(weekly_days),
      (
        select count(*)::numeric
        from public.athlete_daily_metrics
        where user_id = p_user_id
          and scoring_version = v_version
          and metric_date between v_week_start and v_week_start + 6
          and run_duration_seconds > 0
      )
    into v_baseline, v_current
    from (
      select
        date_trunc('week', metric_date),
        count(*) filter (where run_duration_seconds > 0)::numeric as weekly_days
      from public.athlete_daily_metrics
      where user_id = p_user_id
        and scoring_version = v_version
        and metric_date between v_week_start - 28 and v_week_start - 1
      group by date_trunc('week', metric_date)
    ) weeks;
  else
    with patterns(pattern_key) as (
      values ('squat'::text), ('hinge'::text), ('push'::text), ('pull'::text)
    ),
    eligible_sets as (
      select
        (w.logged_at at time zone v_timezone)::date as set_date,
        case
          when lower(coalesce(e.movement_pattern, ue.movement_pattern, ''))
            ~ '(squat|lunge)' then 'squat'
          when lower(coalesce(e.movement_pattern, ue.movement_pattern, ''))
            like '%hinge%' then 'hinge'
          when lower(coalesce(e.movement_pattern, ue.movement_pattern, ''))
            like '%push%' then 'push'
          when lower(coalesce(e.movement_pattern, ue.movement_pattern, ''))
            like '%pull%' then 'pull'
          else 'other'
        end as pattern_key
      from public.workouts w
      join public.workout_exercises we on we.workout_id = w.id
      join public.exercise_sets es on es.workout_exercise_id = we.id
      left join public.exercises e on e.id = we.exercise_id
      left join public.user_exercises ue on ue.id = we.user_exercise_id
      where w.user_id = p_user_id
        and w.completion_status in ('completed_pending_metrics', 'finalized')
        and es.is_completed
        and not exists (
          select 1
          from public.activity_performance_exclusions x
          where x.user_id = p_user_id
            and x.source_type = 'logged_workout'
            and x.source_id = w.id::text
            and x.restored_at is null
        )
    ),
    weakest as (
      select p.pattern_key
      from patterns p
      left join eligible_sets sets
        on sets.pattern_key = p.pattern_key
        and sets.set_date between v_today - 89 and v_today
      group by p.pattern_key
      order by count(sets.set_date), p.pattern_key
      limit 1
    )
    select
      weakest.pattern_key,
      count(sets.set_date) filter (
        where sets.set_date between v_week_start - 28 and v_week_start - 1
      )::numeric / 4.0,
      least(
        count(sets.set_date) filter (
          where sets.set_date between v_week_start and v_week_start + 6
        ),
        40
      )::numeric
    into v_weak_pattern, v_baseline, v_current
    from weakest
    left join eligible_sets sets
      on sets.pattern_key = weakest.pattern_key
    group by weakest.pattern_key;
  end if;

  v_target := case
    when v_baseline is null or v_baseline <= 0 then null
    when v_trial_index = 0 then least(1, v_baseline + 0.05)
    else ceil(v_baseline * 1.05)
  end;

  insert into public.athlete_trial_previews (
    user_id,
    week_start,
    template_key,
    title,
    description,
    metric_label,
    unit,
    baseline_value,
    target_value,
    current_value,
    progress,
    status,
    contribution_capped,
    scoring_version,
    calculated_at
  )
  values (
    p_user_id,
    v_week_start,
    case v_trial_index
      when 0 then 'plan_adherence'
      when 1 then 'aerobic_consistency'
      else 'weak_pattern_exposure'
    end,
    case v_trial_index
      when 0 then 'Plan Precision'
      when 1 then 'Aerobic Rhythm'
      else 'Close the Gap'
    end,
    case
      when v_baseline is null or v_baseline <= 0
        then 'Establish a safe baseline this week before an improvement target is set.'
      when v_trial_index = 0
        then 'Improve planned-session completion without earning credit for unplanned volume.'
      when v_trial_index = 1
        then 'Add one consistent aerobic exposure within the weekly cap.'
      else 'Add quality strength exposure without exceeding the completed-set cap.'
    end,
    case v_trial_index
      when 0 then 'Plan completion'
      when 1 then 'Aerobic days'
      else initcap(coalesce(v_weak_pattern, 'movement')) || ' sets'
    end,
    case v_trial_index when 0 then 'ratio' else 'count' end,
    v_baseline,
    v_target,
    coalesce(v_current, 0),
    case
      when v_target is null or v_target <= 0 then 0
      else least(1, coalesce(v_current, 0) / v_target)
    end,
    case
      when v_target is null then 'baseline'
      when coalesce(v_current, 0) >= v_target then 'complete'
      else 'active'
    end,
    true,
    v_version,
    now()
  )
  on conflict (user_id, week_start, scoring_version)
  do update set
    template_key = excluded.template_key,
    title = excluded.title,
    description = excluded.description,
    metric_label = excluded.metric_label,
    unit = excluded.unit,
    baseline_value = excluded.baseline_value,
    target_value = excluded.target_value,
    current_value = excluded.current_value,
    progress = excluded.progress,
    status = excluded.status,
    contribution_capped = excluded.contribution_capped,
    calculated_at = excluded.calculated_at;
end;
$$;


ALTER FUNCTION "private"."refresh_performance_user"("p_user_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."set_user_privacy_settings_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'pg_catalog'
    AS $$
begin
  new.updated_at = now();
  return new;
end;
$$;


ALTER FUNCTION "private"."set_user_privacy_settings_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "private"."set_user_progression_states_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'pg_catalog'
    AS $$
begin
  new.updated_at = now();
  return new;
end;
$$;


ALTER FUNCTION "private"."set_user_progression_states_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_assert_content_report_admin_reader"() RETURNS "void"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF auth.role() = 'service_role' OR session_user = 'postgres' THEN
    RETURN;
  END IF;

  RAISE EXCEPTION 'Admin access only';
END;
$$;


ALTER FUNCTION "public"."_assert_content_report_admin_reader"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_assert_moderation_actor_user_id"("p_actor_user_id" "uuid") RETURNS "uuid"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _session_actor UUID := auth.uid();
BEGIN
  -- Batch 2 moderation RPCs are service-side only. The reviewer identity must
  -- come from the trusted admin session that the server has already validated.
  PERFORM public._assert_content_report_admin_reader();

  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Reviewer user is required';
  END IF;

  IF _session_actor IS NOT NULL AND _session_actor <> p_actor_user_id THEN
    RAISE EXCEPTION 'Reviewer user must match the authenticated admin session';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM auth.users au
     WHERE au.id = p_actor_user_id
  ) THEN
    RAISE EXCEPTION 'Reviewer user not found';
  END IF;

  RETURN p_actor_user_id;
END;
$$;


ALTER FUNCTION "public"."_assert_moderation_actor_user_id"("p_actor_user_id" "uuid") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."_assert_moderation_actor_user_id"("p_actor_user_id" "uuid") IS 'Validates reviewer identity for Batch 2 moderation RPCs. actor_user_id must come from the trusted server-side admin session; end-user sessions cannot invoke these RPCs.';



CREATE OR REPLACE FUNCTION "public"."_assert_owned_activity"("p_activity_id" bigint, "p_owner_id" "uuid" DEFAULT "auth"."uid"()) RETURNS bigint
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF p_activity_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF p_owner_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.health_activities ha
     WHERE ha.id = p_activity_id
       AND ha.user_id = p_owner_id
  ) THEN
    RAISE EXCEPTION 'Activity not found or not owned by caller';
  END IF;

  RETURN p_activity_id;
END;
$$;


ALTER FUNCTION "public"."_assert_owned_activity"("p_activity_id" bigint, "p_owner_id" "uuid") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."_assert_owned_activity"("p_activity_id" bigint, "p_owner_id" "uuid") IS 'Internal ownership assertion for future passport/social integrity enforcement. Returns the activity id when it belongs to the expected owner and raises otherwise.';



CREATE OR REPLACE FUNCTION "public"."_assert_owned_passport_entry"("p_participation_id" "uuid", "p_owner_id" "uuid" DEFAULT "auth"."uid"()) RETURNS "uuid"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF p_participation_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF p_owner_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.user_event_participations uep
     WHERE uep.id = p_participation_id
       AND uep.user_id = p_owner_id
       AND uep.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Passport entry not found or not owned by caller';
  END IF;

  RETURN p_participation_id;
END;
$$;


ALTER FUNCTION "public"."_assert_owned_passport_entry"("p_participation_id" "uuid", "p_owner_id" "uuid") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."_assert_owned_passport_entry"("p_participation_id" "uuid", "p_owner_id" "uuid") IS 'Internal ownership assertion for future passport/social integrity enforcement. Returns the participation id when it belongs to the expected owner and is still live, and raises otherwise.';



CREATE OR REPLACE FUNCTION "public"."_assert_owned_workout"("p_workout_id" bigint, "p_owner_id" "uuid" DEFAULT "auth"."uid"()) RETURNS bigint
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF p_workout_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF p_owner_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.workouts w
     WHERE w.id = p_workout_id
       AND w.user_id = p_owner_id
  ) THEN
    RAISE EXCEPTION 'Workout not found or not owned by caller';
  END IF;

  RETURN p_workout_id;
END;
$$;


ALTER FUNCTION "public"."_assert_owned_workout"("p_workout_id" bigint, "p_owner_id" "uuid") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."_assert_owned_workout"("p_workout_id" bigint, "p_owner_id" "uuid") IS 'Internal ownership assertion for future passport/social integrity enforcement. Returns the workout id when it belongs to the expected owner and raises otherwise.';



CREATE OR REPLACE FUNCTION "public"."_assert_social_account_not_suspended"("p_user_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User is required';
  END IF;

  IF public._is_user_socially_suspended(p_user_id) THEN
    RAISE EXCEPTION 'Social account is suspended';
  END IF;
END;
$$;


ALTER FUNCTION "public"."_assert_social_account_not_suspended"("p_user_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_auto_quarantine_food"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _weighted_count INT;
BEGIN
  SELECT COALESCE(sum(flag_weight), 0)::int INTO _weighted_count
    FROM food_cache_flags
   WHERE barcode = NEW.barcode;

  IF _weighted_count >= 3 THEN
    UPDATE food_cache
       SET is_quarantined = true
     WHERE barcode = NEW.barcode
       AND is_quarantined = false;
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."_auto_quarantine_food"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_build_compare_health"("p_user_id" "uuid", "p_timezone" "text", "p_include_nutrition" boolean, "p_include_sleep" boolean) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _timezone TEXT := COALESCE(NULLIF(p_timezone, ''), 'UTC');
  _local_today DATE := (now() AT TIME ZONE _timezone)::date;
  _avg_resting_hr INT;
  _avg_calories_consumed INT;
  _avg_steps_day INT;
  _best_resting_hr INT;
  _most_steps_day INT;
  _most_calories_day INT;
BEGIN
  IF NOT p_include_nutrition AND NOT p_include_sleep THEN
    RETURN '{}'::jsonb;
  END IF;

  IF p_include_sleep THEN
    SELECT
      ROUND(AVG(NULLIF(hs.resting_hr, 0)))::INT,
      ROUND(COALESCE(SUM(GREATEST(hs.steps, 0)), 0)::NUMERIC / 30.0)::INT
      INTO _avg_resting_hr, _avg_steps_day
      FROM public.health_daily_summaries hs
     WHERE hs.user_id = p_user_id
       AND hs.summary_date BETWEEN (_local_today - 29) AND _local_today;

    SELECT
      MIN(NULLIF(hs.resting_hr, 0))::INT,
      COALESCE(MAX(GREATEST(hs.steps, 0)), 0)::INT
      INTO _best_resting_hr, _most_steps_day
      FROM public.health_daily_summaries hs
     WHERE hs.user_id = p_user_id;
  END IF;

  IF p_include_nutrition THEN
    SELECT ROUND(COALESCE(SUM(day_calories), 0)::NUMERIC / 30.0)::INT
      INTO _avg_calories_consumed
      FROM (
        SELECT
          SUM(COALESCE(fl.calories, 0) * COALESCE(fl.quantity, 1))
            AS day_calories
        FROM public.food_logs fl
        WHERE fl.user_id = p_user_id
          AND (fl.logged_at AT TIME ZONE _timezone)::date
              BETWEEN (_local_today - 29) AND _local_today
        GROUP BY (fl.logged_at AT TIME ZONE _timezone)::date
      ) daily_30;

    SELECT COALESCE(MAX(day_calories), 0)::INT
      INTO _most_calories_day
      FROM (
        SELECT
          SUM(COALESCE(fl.calories, 0) * COALESCE(fl.quantity, 1))
            AS day_calories
        FROM public.food_logs fl
        WHERE fl.user_id = p_user_id
        GROUP BY (fl.logged_at AT TIME ZONE _timezone)::date
      ) daily_all;
  END IF;

  RETURN jsonb_strip_nulls(
    jsonb_build_object(
      'average_resting_hr', _avg_resting_hr,
      'average_calories_consumed', _avg_calories_consumed,
      'average_steps_day', _avg_steps_day,
      'best_resting_hr', _best_resting_hr,
      'most_steps_day', _most_steps_day,
      'most_calories_day', _most_calories_day
    )
  );
END;
$$;


ALTER FUNCTION "public"."_build_compare_health"("p_user_id" "uuid", "p_timezone" "text", "p_include_nutrition" boolean, "p_include_sleep" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_can_interact_with_post"("p_caller_id" "uuid", "p_post_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT (
    p_caller_id IS NOT NULL
    AND NOT public._is_user_socially_suspended(p_caller_id)
    AND public._can_view_post(p_caller_id, p_post_id)
  );
$$;


ALTER FUNCTION "public"."_can_interact_with_post"("p_caller_id" "uuid", "p_post_id" "uuid") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."_can_interact_with_post"("p_caller_id" "uuid", "p_post_id" "uuid") IS 'Internal helper for future likes/comments enforcement. Batch 2 keeps interaction rules aligned with viewability; later batches may narrow this further without changing caller signatures.';



CREATE OR REPLACE FUNCTION "public"."_can_read_private_post_passport_media_path"("p_caller_id" "uuid", "p_storage_path" "text") RETURNS boolean
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _trimmed_path TEXT := NULLIF(btrim(p_storage_path), '');
BEGIN
  IF p_caller_id IS NULL OR _trimmed_path IS NULL THEN
    RETURN false;
  END IF;

  IF split_part(_trimmed_path, '/', 1) = p_caller_id::TEXT THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.user_posts up
     WHERE up.deleted = false
       AND public._can_view_post(p_caller_id, up.id)
       AND (
         _trimmed_path = ANY(COALESCE(up.media_storage_paths, '{}'::TEXT[]))
         OR _trimmed_path = ANY(COALESCE(up.image_urls, '{}'::TEXT[]))
         OR _trimmed_path = NULLIF(btrim(up.image_url), '')
         OR COALESCE(
           up.passport_payload -> 'passport_media' ->> 'storage_path',
           ''
         ) = _trimmed_path
         OR COALESCE(
           NULLIF(up.passport_payload ->> 'passport_image_url', ''),
           ''
         ) = _trimmed_path
       )
  ) THEN
    RETURN true;
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM public.user_event_participations uep
     WHERE uep.deleted_at IS NULL
       AND NULLIF(btrim(uep.passport_image_storage_path), '') = _trimmed_path
       AND public._can_see_user(p_caller_id, uep.user_id)
       AND public._can_see_section(p_caller_id, uep.user_id, 'show_hardware')
  );
END;
$$;


ALTER FUNCTION "public"."_can_read_private_post_passport_media_path"("p_caller_id" "uuid", "p_storage_path" "text") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."_can_read_private_post_passport_media_path"("p_caller_id" "uuid", "p_storage_path" "text") IS 'Batch 5 storage helper. Allows signed-URL access to private post/passport media only when the caller already owns the object or can view the referencing post/passport surface.';



CREATE OR REPLACE FUNCTION "public"."_can_see_section"("_caller" "uuid", "_target" "uuid", "_section" "text") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _setting TEXT;
BEGIN
  IF _caller = _target THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1 FROM user_blocks
    WHERE (blocker_id = _caller AND blocked_id = _target)
       OR (blocker_id = _target AND blocked_id = _caller)
  ) THEN
    RETURN false;
  END IF;

  SELECT COALESCE(
    CASE
      WHEN _section = 'show_hardware' THEN show_hardware
      ELSE privacy_settings ->> _section
    END,
    'followers'
  )
    INTO _setting
    FROM user_profiles
   WHERE id = _target;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  CASE _setting
    WHEN 'public' THEN
      RETURN true;
    WHEN 'nobody' THEN
      RETURN false;
    WHEN 'private' THEN
      RETURN false;
    ELSE
      RETURN EXISTS (
        SELECT 1 FROM user_follows
         WHERE follower_id = _caller
           AND following_id = _target
           AND status = 'accepted'
      );
  END CASE;
END;
$$;


ALTER FUNCTION "public"."_can_see_section"("_caller" "uuid", "_target" "uuid", "_section" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_can_see_user"("_caller" "uuid", "_target" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _is_public BOOLEAN;
BEGIN
  IF _caller IS NULL OR _target IS NULL THEN
    RETURN false;
  END IF;

  IF _caller = _target THEN
    RETURN true;
  END IF;

  IF public._is_user_socially_suspended(_target) THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_blocks
    WHERE (blocker_id = _caller AND blocked_id = _target)
       OR (blocker_id = _target AND blocked_id = _caller)
  ) THEN
    RETURN false;
  END IF;

  SELECT is_public
    INTO _is_public
    FROM public.user_profiles
   WHERE id = _target;

  IF _is_public THEN
    RETURN true;
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM public.user_follows
     WHERE follower_id = _caller
       AND following_id = _target
       AND status = 'accepted'
  );
END;
$$;


ALTER FUNCTION "public"."_can_see_user"("_caller" "uuid", "_target" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_can_use_event_instance"("p_caller_id" "uuid", "p_event_instance_id" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _instance RECORD;
BEGIN
  IF p_caller_id IS NULL OR p_event_instance_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT
    ei.id,
    ei.official_event_id,
    ei.created_by_user_id,
    oe.is_published
    INTO _instance
    FROM public.event_instances ei
    LEFT JOIN public.official_events oe
      ON oe.id = ei.official_event_id
   WHERE ei.id = p_event_instance_id;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- Official instances are usable only when their catalog event is published.
  IF _instance.official_event_id IS NOT NULL THEN
    RETURN COALESCE(_instance.is_published, false);
  END IF;

  -- Custom instances stay limited to their creator.
  RETURN _instance.created_by_user_id = p_caller_id;
END;
$$;


ALTER FUNCTION "public"."_can_use_event_instance"("p_caller_id" "uuid", "p_event_instance_id" "uuid") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."_can_use_event_instance"("p_caller_id" "uuid", "p_event_instance_id" "uuid") IS 'Internal helper for future passport save/read hardening. Official instances are usable only when their official event is published; custom instances are usable only by their creator.';



CREATE OR REPLACE FUNCTION "public"."_can_view_comment"("p_caller_id" "uuid", "p_comment_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.post_comments pc
      JOIN public.user_posts up ON up.id = pc.post_id
     WHERE pc.id = p_comment_id
       AND COALESCE(up.deleted, false) = false
       AND COALESCE(up.moderation_hidden, false) = false
       AND COALESCE(pc.moderation_hidden, false) = false
       AND public._can_view_post(p_caller_id, pc.post_id)
       AND (
         p_caller_id = pc.user_id
         OR NOT public._is_user_socially_suspended(pc.user_id)
       )
       AND (
         pc.parent_comment_id IS NULL
         OR EXISTS (
           SELECT 1
             FROM public.post_comments parent
            WHERE parent.id = pc.parent_comment_id
              AND COALESCE(parent.moderation_hidden, false) = false
              AND (
                p_caller_id = parent.user_id
                OR NOT public._is_user_socially_suspended(parent.user_id)
              )
         )
       )
  );
$$;


ALTER FUNCTION "public"."_can_view_comment"("p_caller_id" "uuid", "p_comment_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_can_view_post"("p_caller_id" "uuid", "p_post_id" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _post RECORD;
  _workout_visibility TEXT := 'followers';
BEGIN
  IF p_caller_id IS NULL OR p_post_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT
    up.id,
    up.user_id,
    up.post_type,
    up.visibility,
    up.deleted,
    COALESCE(up.moderation_hidden, false) AS moderation_hidden
    INTO _post
    FROM public.user_posts up
   WHERE up.id = p_post_id;

  IF NOT FOUND OR COALESCE(_post.deleted, false) OR COALESCE(_post.moderation_hidden, false) THEN
    RETURN false;
  END IF;

  IF p_caller_id = _post.user_id THEN
    RETURN true;
  END IF;

  IF public._is_user_socially_suspended(_post.user_id) THEN
    RETURN false;
  END IF;

  IF NOT public._can_see_user(p_caller_id, _post.user_id) THEN
    RETURN false;
  END IF;

  IF _post.visibility = 'public' THEN
    RETURN true;
  END IF;

  IF _post.visibility = 'followers' THEN
    RETURN EXISTS (
      SELECT 1
        FROM public.user_follows uf
       WHERE uf.follower_id = p_caller_id
         AND uf.following_id = _post.user_id
         AND uf.status = 'accepted'
    );
  END IF;

  IF _post.visibility = 'nobody' THEN
    RETURN false;
  END IF;

  IF COALESCE(_post.post_type, 'daily') = 'daily' THEN
    RETURN true;
  END IF;

  SELECT COALESCE(upf.privacy_settings ->> 'show_workouts', 'followers')
    INTO _workout_visibility
    FROM public.user_profiles upf
   WHERE upf.id = _post.user_id;

  CASE COALESCE(_workout_visibility, 'followers')
    WHEN 'public' THEN
      RETURN true;
    WHEN 'nobody' THEN
      RETURN false;
    WHEN 'private' THEN
      RETURN false;
    ELSE
      RETURN EXISTS (
        SELECT 1
          FROM public.user_follows uf
         WHERE uf.follower_id = p_caller_id
           AND uf.following_id = _post.user_id
           AND uf.status = 'accepted'
      );
  END CASE;
END;
$$;


ALTER FUNCTION "public"."_can_view_post"("p_caller_id" "uuid", "p_post_id" "uuid") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."_can_view_post"("p_caller_id" "uuid", "p_post_id" "uuid") IS 'Internal visibility helper for future social hardening. Returns true only when the caller can view the post shell after delete, block, profile visibility, section privacy, and per-post visibility checks.';



CREATE OR REPLACE FUNCTION "public"."_can_view_reportable_comment"("p_caller_id" "uuid", "p_comment_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT public._can_view_comment(p_caller_id, p_comment_id);
$$;


ALTER FUNCTION "public"."_can_view_reportable_comment"("p_caller_id" "uuid", "p_comment_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_cardio_type_matches"("p_planned_type" "text", "p_activity_type" "text") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO 'pg_catalog', 'public'
    AS $$
  select case lower(replace(btrim(p_planned_type), '-', '_'))
    when 'run' then
      lower(replace(btrim(p_activity_type), '-', '_')) in (
        'run',
        'running',
        'running_treadmill',
        'treadmill_running',
        'trail_running'
      )
    when 'running' then
      lower(replace(btrim(p_activity_type), '-', '_')) in (
        'run',
        'running',
        'running_treadmill',
        'treadmill_running',
        'trail_running'
      )
    when 'bike' then
      lower(replace(btrim(p_activity_type), '-', '_')) in (
        'bike',
        'biking',
        'cycling',
        'bicycling',
        'indoor_cycling',
        'stationary_biking',
        'biking_stationary'
      )
    when 'cycling' then
      lower(replace(btrim(p_activity_type), '-', '_')) in (
        'bike',
        'biking',
        'cycling',
        'bicycling',
        'indoor_cycling',
        'stationary_biking',
        'biking_stationary'
      )
    when 'swim' then
      lower(replace(btrim(p_activity_type), '-', '_')) in (
        'swim',
        'swimming',
        'swimming_pool',
        'swimming_open_water'
      )
    when 'swimming' then
      lower(replace(btrim(p_activity_type), '-', '_')) in (
        'swim',
        'swimming',
        'swimming_pool',
        'swimming_open_water'
      )
    else false
  end;
$$;


ALTER FUNCTION "public"."_cardio_type_matches"("p_planned_type" "text", "p_activity_type" "text") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."_cardio_type_matches"("p_planned_type" "text", "p_activity_type" "text") IS 'Normalizes supported run, ride, and swim aliases for planner matching.';



CREATE OR REPLACE FUNCTION "public"."_check_vulgarity"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _text_to_check TEXT;
  _found BOOLEAN;
BEGIN
  -- Build the text to check based on table
  IF TG_TABLE_NAME = 'food_cache' THEN
    _text_to_check := COALESCE(NEW.name, '') || ' ' || COALESCE(NEW.brand, '');
  ELSIF TG_TABLE_NAME = 'user_posts' THEN
    _text_to_check := COALESCE(NEW.caption, '');
  ELSIF TG_TABLE_NAME = 'custom_foods' THEN
    _text_to_check := COALESCE(NEW.food_name, '') || ' ' || COALESCE(NEW.brand, '');
  ELSE
    RETURN NEW;
  END IF;

  -- Skip check if text is empty
  IF _text_to_check IS NULL OR trim(_text_to_check) = '' THEN
    RETURN NEW;
  END IF;

  -- Check against banned words using word-boundary regex
  SELECT EXISTS (
    SELECT 1 FROM banned_words bw
    WHERE lower(_text_to_check) ~* ('\m' || lower(bw.word) || '\M')
  ) INTO _found;

  IF _found THEN
    RAISE EXCEPTION 'Entry contains prohibited language.';
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."_check_vulgarity"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_compute_flag_weight"("p_user_id" "uuid") RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _account_age INTERVAL;
  _workout_count INT;
BEGIN
  -- Check account age (from user_profiles or auth.users created_at)
  SELECT (now() - COALESCE(up.created_at, now()))
    INTO _account_age
    FROM user_profiles up
   WHERE up.id = p_user_id;

  -- Count logged workouts
  SELECT count(*)::int INTO _workout_count
    FROM workouts
   WHERE user_id = p_user_id;

  -- Require: account > 7 days AND at least 3 workouts
  IF _account_age >= interval '7 days' AND _workout_count >= 3 THEN
    RETURN 1;
  END IF;

  RETURN 0;
END;
$$;


ALTER FUNCTION "public"."_compute_flag_weight"("p_user_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_copy_activity_hr_zone_data_to_post"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _activity_hr_zone_data JSONB;
BEGIN
  IF NEW.post_type = 'activity'
     AND NEW.activity_id IS NOT NULL
     AND NEW.hr_zone_data IS NULL THEN
    SELECT ha.hr_zone_data
      INTO _activity_hr_zone_data
      FROM public.health_activities ha
     WHERE ha.id = NEW.activity_id;

    IF _activity_hr_zone_data IS NOT NULL THEN
      NEW.hr_zone_data := _activity_hr_zone_data;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."_copy_activity_hr_zone_data_to_post"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_empty_post_health"() RETURNS "jsonb"
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT jsonb_build_object(
    'steps', 0,
    'resting_hr', 0,
    'sleep_seconds', 0,
    'hrv_rmssd', 0,
    'active_calories', 0,
    'total_calories', 0
  );
$$;


ALTER FUNCTION "public"."_empty_post_health"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_empty_post_nutrition"() RETURNS "jsonb"
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT jsonb_build_object(
    'total_calories', 0,
    'total_protein', 0,
    'total_carbs', 0,
    'total_fat', 0,
    'total_fiber', 0,
    'meal_count', 0
  );
$$;


ALTER FUNCTION "public"."_empty_post_nutrition"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_enforce_food_cache_daily_limit"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _count INT;
BEGIN
  -- Skip rate-limiting for service_role and for system-level cache writes
  -- (the upsert_food_cache RPC sets this flag)
  IF auth.role() != 'authenticated' THEN
    RETURN NEW;
  END IF;

  IF current_setting('app.bypass_cache_limit', true) = 'on' THEN
    NEW.created_by := auth.uid();
    RETURN NEW;
  END IF;

  -- Stamp the contributor
  NEW.created_by := auth.uid();

  SELECT count(*)::int INTO _count
    FROM food_cache
   WHERE created_by = auth.uid()
     AND created_at > now() - interval '1 day';

  IF _count >= 50 THEN
    RAISE EXCEPTION 'Daily global contribution limit reached.';
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."_enforce_food_cache_daily_limit"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_enforce_food_log_daily_limit"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _count INT;
  _caller UUID := auth.uid();
BEGIN
  IF auth.role() != 'authenticated' THEN
    RETURN NEW;
  END IF;

  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT public._food_log_counts_toward_daily_limit(NEW.log_source) THEN
    RETURN NEW;
  END IF;

  SELECT count(*)::int
    INTO _count
    FROM public.food_log_rate_limit_events
   WHERE user_id = _caller
     AND created_at >= now() - interval '1 day';

  IF _count >= 500 THEN
    RAISE EXCEPTION 'Daily logging limit reached.';
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."_enforce_food_log_daily_limit"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_food_log_counts_toward_daily_limit"("p_log_source" "text") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO 'public'
    AS $$
  SELECT COALESCE(NULLIF(trim(lower(p_log_source)), ''), 'manual')
         NOT IN ('health_connect', 'apple_health', 'macrofactor_import');
$$;


ALTER FUNCTION "public"."_food_log_counts_toward_daily_limit"("p_log_source" "text") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."_food_log_counts_toward_daily_limit"("p_log_source" "text") IS 'Returns true when a food_logs insert should consume the authenticated user daily logging quota. Passive sync/import sources are excluded.';


SET default_tablespace = '';

SET default_table_access_method = "heap";


CREATE TABLE IF NOT EXISTS "public"."food_logs" (
    "id" bigint NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "custom_food_id" bigint,
    "food_name" "text" NOT NULL,
    "calories" double precision DEFAULT 0 NOT NULL,
    "protein_g" double precision DEFAULT 0 NOT NULL,
    "carbs_g" double precision DEFAULT 0 NOT NULL,
    "fat_g" double precision DEFAULT 0 NOT NULL,
    "barcode" "text",
    "brand" "text",
    "serving_size_g" double precision,
    "quantity" double precision DEFAULT 1.0 NOT NULL,
    "quantity_unit" "text" DEFAULT 'serving'::"text" NOT NULL,
    "nutriscore_grade" "text",
    "nova_group" integer,
    "log_source" "text" DEFAULT 'manual'::"text" NOT NULL,
    "logged_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "fiber_g" double precision,
    "sugar_g" double precision,
    "added_sugar_g" double precision,
    "iron_g" double precision,
    "vitamin_d_g" double precision,
    "calcium_g" double precision,
    "magnesium_g" double precision,
    "potassium_g" double precision,
    "vitamin_b12_g" double precision,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "caffeine_g" double precision,
    "vitamin_a_g" double precision,
    "b1_thiamine_g" double precision,
    "b2_riboflavin_g" double precision,
    "b3_niacin_g" double precision,
    "b5_pantothenic_acid_g" double precision,
    "b6_pyridoxine_g" double precision,
    "b7_biotin_g" double precision,
    "b9_folate_g" double precision,
    "vitamin_c_g" double precision,
    "vitamin_e_g" double precision,
    "vitamin_k_g" double precision,
    "chloride_g" double precision,
    "cholesterol_g" double precision,
    "choline_g" double precision,
    "chromium_g" double precision,
    "copper_g" double precision,
    "fat_unsaturated_g" double precision,
    "fat_monounsaturated_g" double precision,
    "fat_polyunsaturated_g" double precision,
    "fat_saturated_g" double precision,
    "fat_trans_monoenoic_g" double precision,
    "iodine_g" double precision,
    "manganese_g" double precision,
    "molybdenum_g" double precision,
    "phosphorus_g" double precision,
    "selenium_g" double precision,
    "sodium_g" double precision,
    "water_g" double precision,
    "zinc_g" double precision,
    "icon_category" smallint,
    CONSTRAINT "chk_fl_calories" CHECK ((("calories" >= (0)::double precision) AND ("calories" <= (10000)::double precision))),
    CONSTRAINT "chk_fl_carbs" CHECK ((("carbs_g" >= (0)::double precision) AND ("carbs_g" <= (1000)::double precision))),
    CONSTRAINT "chk_fl_fat" CHECK ((("fat_g" >= (0)::double precision) AND ("fat_g" <= (1000)::double precision))),
    CONSTRAINT "chk_fl_name_len" CHECK ((("char_length"("food_name") > 0) AND ("char_length"("food_name") <= 200))),
    CONSTRAINT "chk_fl_protein" CHECK ((("protein_g" >= (0)::double precision) AND ("protein_g" <= (1000)::double precision))),
    CONSTRAINT "chk_fl_quantity" CHECK ((("quantity" > (0)::double precision) AND ("quantity" <= (1000)::double precision))),
    CONSTRAINT "chk_icon_category" CHECK ((("icon_category" IS NULL) OR (("icon_category" >= 0) AND ("icon_category" <= 10))))
);


ALTER TABLE "public"."food_logs" OWNER TO "postgres";


COMMENT ON COLUMN "public"."food_logs"."logged_at" IS 'Primary timeline key for food logs.';



CREATE OR REPLACE FUNCTION "public"."_insert_food_log_from_json"("p_user_id" "uuid", "p_entry" "jsonb", "p_logged_at" timestamp with time zone) RETURNS "public"."food_logs"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _row public.food_logs%ROWTYPE;
  _food_name TEXT := COALESCE(NULLIF(trim(p_entry->>'food_name'), ''), 'Unknown');
  _source TEXT := COALESCE(NULLIF(trim(p_entry->>'log_source'), ''), 'manual');
BEGIN
  BEGIN
    INSERT INTO public.food_logs (
      user_id,
      food_name,
      calories,
      protein_g,
      carbs_g,
      fat_g,
      fiber_g,
      sugar_g,
      added_sugar_g,
      iron_g,
      vitamin_d_g,
      calcium_g,
      magnesium_g,
      potassium_g,
      vitamin_b12_g,
      caffeine_g,
      vitamin_a_g,
      b1_thiamine_g,
      b2_riboflavin_g,
      b3_niacin_g,
      b5_pantothenic_acid_g,
      b6_pyridoxine_g,
      b7_biotin_g,
      b9_folate_g,
      vitamin_c_g,
      vitamin_e_g,
      vitamin_k_g,
      chloride_g,
      cholesterol_g,
      choline_g,
      chromium_g,
      copper_g,
      fat_unsaturated_g,
      fat_monounsaturated_g,
      fat_polyunsaturated_g,
      fat_saturated_g,
      fat_trans_monoenoic_g,
      iodine_g,
      manganese_g,
      molybdenum_g,
      phosphorus_g,
      selenium_g,
      sodium_g,
      water_g,
      zinc_g,
      barcode,
      brand,
      serving_size_g,
      quantity,
      quantity_unit,
      nutriscore_grade,
      nova_group,
      log_source,
      logged_at,
      icon_category
    )
    VALUES (
      p_user_id,
      _food_name,
      COALESCE((p_entry->>'calories')::double precision, 0),
      COALESCE((p_entry->>'protein_g')::double precision, 0),
      COALESCE((p_entry->>'carbs_g')::double precision, 0),
      COALESCE((p_entry->>'fat_g')::double precision, 0),
      (p_entry->>'fiber_g')::double precision,
      (p_entry->>'sugar_g')::double precision,
      (p_entry->>'added_sugar_g')::double precision,
      (p_entry->>'iron_g')::double precision,
      (p_entry->>'vitamin_d_g')::double precision,
      (p_entry->>'calcium_g')::double precision,
      (p_entry->>'magnesium_g')::double precision,
      (p_entry->>'potassium_g')::double precision,
      (p_entry->>'vitamin_b12_g')::double precision,
      (p_entry->>'caffeine_g')::double precision,
      (p_entry->>'vitamin_a_g')::double precision,
      (p_entry->>'b1_thiamine_g')::double precision,
      (p_entry->>'b2_riboflavin_g')::double precision,
      (p_entry->>'b3_niacin_g')::double precision,
      (p_entry->>'b5_pantothenic_acid_g')::double precision,
      (p_entry->>'b6_pyridoxine_g')::double precision,
      (p_entry->>'b7_biotin_g')::double precision,
      (p_entry->>'b9_folate_g')::double precision,
      (p_entry->>'vitamin_c_g')::double precision,
      (p_entry->>'vitamin_e_g')::double precision,
      (p_entry->>'vitamin_k_g')::double precision,
      (p_entry->>'chloride_g')::double precision,
      (p_entry->>'cholesterol_g')::double precision,
      (p_entry->>'choline_g')::double precision,
      (p_entry->>'chromium_g')::double precision,
      (p_entry->>'copper_g')::double precision,
      (p_entry->>'fat_unsaturated_g')::double precision,
      (p_entry->>'fat_monounsaturated_g')::double precision,
      (p_entry->>'fat_polyunsaturated_g')::double precision,
      (p_entry->>'fat_saturated_g')::double precision,
      (p_entry->>'fat_trans_monoenoic_g')::double precision,
      (p_entry->>'iodine_g')::double precision,
      (p_entry->>'manganese_g')::double precision,
      (p_entry->>'molybdenum_g')::double precision,
      (p_entry->>'phosphorus_g')::double precision,
      (p_entry->>'selenium_g')::double precision,
      (p_entry->>'sodium_g')::double precision,
      (p_entry->>'water_g')::double precision,
      (p_entry->>'zinc_g')::double precision,
      NULLIF(p_entry->>'barcode', ''),
      NULLIF(p_entry->>'brand', ''),
      (p_entry->>'serving_size_g')::double precision,
      COALESCE((p_entry->>'quantity')::double precision, 1.0),
      COALESCE(NULLIF(p_entry->>'quantity_unit', ''), 'serving'),
      NULLIF(p_entry->>'nutriscore_grade', ''),
      (p_entry->>'nova_group')::INT,
      _source,
      p_logged_at,
      (p_entry->>'icon_category')::INT
    )
    RETURNING * INTO _row;
  EXCEPTION
    WHEN unique_violation THEN
      IF _source NOT IN ('health_connect', 'apple_health') THEN
        RAISE;
      END IF;

      SELECT *
        INTO _row
        FROM public.food_logs fl
       WHERE fl.user_id = p_user_id
         AND fl.food_name = _food_name
         AND fl.logged_at = p_logged_at
         AND fl.log_source = _source
       ORDER BY fl.id DESC
       LIMIT 1;

      IF _row.id IS NULL THEN
        RAISE;
      END IF;
  END;

  RETURN _row;
END;
$$;


ALTER FUNCTION "public"."_insert_food_log_from_json"("p_user_id" "uuid", "p_entry" "jsonb", "p_logged_at" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_insert_moderation_action_log"("p_report_id" "uuid", "p_actor_user_id" "uuid", "p_actor_kind" "text", "p_event_type" "text", "p_target_type" "text", "p_target_id" "uuid", "p_target_owner_user_id" "uuid", "p_metadata" "jsonb" DEFAULT '{}'::"jsonb") RETURNS bigint
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _id BIGINT;
BEGIN
  INSERT INTO public.moderation_action_log (
    report_id,
    actor_user_id,
    actor_kind,
    event_type,
    target_type,
    target_id,
    target_owner_user_id,
    metadata
  )
  VALUES (
    p_report_id,
    p_actor_user_id,
    p_actor_kind,
    p_event_type,
    p_target_type,
    p_target_id,
    p_target_owner_user_id,
    COALESCE(p_metadata, '{}'::jsonb)
  )
  RETURNING id INTO _id;

  RETURN _id;
END;
$$;


ALTER FUNCTION "public"."_insert_moderation_action_log"("p_report_id" "uuid", "p_actor_user_id" "uuid", "p_actor_kind" "text", "p_event_type" "text", "p_target_type" "text", "p_target_id" "uuid", "p_target_owner_user_id" "uuid", "p_metadata" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_is_http_media_ref"("p_value" "text") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT COALESCE(p_value ~* '^https?://', false);
$$;


ALTER FUNCTION "public"."_is_http_media_ref"("p_value" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_is_user_socially_suspended"("p_user_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT COALESCE(
    (
      SELECT sam.is_suspended
        FROM public.social_account_moderation sam
       WHERE sam.user_id = p_user_id
       LIMIT 1
    ),
    false
  );
$$;


ALTER FUNCTION "public"."_is_user_socially_suspended"("p_user_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_normalize_content_report_note"("p_note" "text") RETURNS "text"
    LANGUAGE "plpgsql" IMMUTABLE
    AS $$
DECLARE
  _normalized TEXT := NULLIF(btrim(COALESCE(p_note, '')), '');
BEGIN
  IF _normalized IS NULL THEN
    RETURN NULL;
  END IF;

  IF char_length(_normalized) > 1000 THEN
    RAISE EXCEPTION 'Reporter note exceeds maximum length';
  END IF;

  RETURN _normalized;
END;
$$;


ALTER FUNCTION "public"."_normalize_content_report_note"("p_note" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_normalize_content_report_reason"("p_reason" "text") RETURNS "text"
    LANGUAGE "plpgsql" IMMUTABLE
    AS $$
DECLARE
  _normalized TEXT := replace(replace(lower(btrim(COALESCE(p_reason, ''))), '-', '_'), ' ', '_');
BEGIN
  IF _normalized NOT IN (
    'spam',
    'harassment',
    'hate',
    'nudity',
    'violence',
    'self_harm',
    'misinformation',
    'impersonation',
    'other'
  ) THEN
    RAISE EXCEPTION 'Invalid report reason';
  END IF;

  RETURN _normalized;
END;
$$;


ALTER FUNCTION "public"."_normalize_content_report_reason"("p_reason" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_normalize_content_report_status"("p_status" "text") RETURNS "text"
    LANGUAGE "plpgsql" IMMUTABLE
    AS $$
DECLARE
  _normalized TEXT := replace(replace(lower(btrim(COALESCE(p_status, ''))), '-', '_'), ' ', '_');
BEGIN
  IF _normalized = '' THEN
    RETURN NULL;
  END IF;

  IF _normalized NOT IN ('open', 'under_review', 'resolved') THEN
    RAISE EXCEPTION 'Invalid report status';
  END IF;

  RETURN _normalized;
END;
$$;


ALTER FUNCTION "public"."_normalize_content_report_status"("p_status" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_normalize_content_report_target_type"("p_target_type" "text") RETURNS "text"
    LANGUAGE "plpgsql" IMMUTABLE
    AS $$
DECLARE
  _normalized TEXT := replace(replace(lower(btrim(COALESCE(p_target_type, ''))), '-', '_'), ' ', '_');
BEGIN
  IF _normalized NOT IN ('post', 'comment', 'user_profile') THEN
    RAISE EXCEPTION 'Invalid report target type';
  END IF;

  RETURN _normalized;
END;
$$;


ALTER FUNCTION "public"."_normalize_content_report_target_type"("p_target_type" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_normalize_moderation_action_source"("p_source" "text") RETURNS "text"
    LANGUAGE "plpgsql" IMMUTABLE
    AS $$
DECLARE
  _normalized TEXT := replace(
    replace(lower(btrim(COALESCE(p_source, 'admin'))), '-', '_'),
    ' ',
    '_'
  );
BEGIN
  IF _normalized NOT IN ('admin', 'moderator') THEN
    RAISE EXCEPTION 'Invalid moderation action source';
  END IF;

  RETURN _normalized;
END;
$$;


ALTER FUNCTION "public"."_normalize_moderation_action_source"("p_source" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_normalize_moderation_note"("p_note" "text", "p_required" boolean DEFAULT false) RETURNS "text"
    LANGUAGE "plpgsql" IMMUTABLE
    AS $$
DECLARE
  _normalized TEXT := NULLIF(btrim(COALESCE(p_note, '')), '');
BEGIN
  IF _normalized IS NULL THEN
    IF p_required THEN
      RAISE EXCEPTION 'Reviewer note is required';
    END IF;
    RETURN NULL;
  END IF;

  IF char_length(_normalized) > 2000 THEN
    RAISE EXCEPTION 'Reviewer note exceeds maximum length';
  END IF;

  RETURN _normalized;
END;
$$;


ALTER FUNCTION "public"."_normalize_moderation_note"("p_note" "text", "p_required" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_normalize_moderation_reason"("p_reason" "text") RETURNS "text"
    LANGUAGE "plpgsql" IMMUTABLE
    AS $$
DECLARE
  _normalized TEXT := NULLIF(btrim(COALESCE(p_reason, '')), '');
BEGIN
  IF _normalized IS NULL THEN
    RAISE EXCEPTION 'Moderation reason is required';
  END IF;

  IF char_length(_normalized) > 120 THEN
    RAISE EXCEPTION 'Moderation reason exceeds maximum length';
  END IF;

  RETURN _normalized;
END;
$$;


ALTER FUNCTION "public"."_normalize_moderation_reason"("p_reason" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_record_food_log_rate_limit_event"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF auth.role() != 'authenticated' THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  IF NOT public._food_log_counts_toward_daily_limit(NEW.log_source) THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.food_log_rate_limit_events (
    food_log_id,
    user_id,
    log_source,
    created_at
  )
  VALUES (
    NEW.id,
    NEW.user_id,
    COALESCE(NULLIF(trim(lower(NEW.log_source)), ''), 'manual'),
    now()
  );

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."_record_food_log_rate_limit_event"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_set_auth_uid"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  -- Only override for authenticated users (don't break service/admin inserts)
  IF auth.role() = 'authenticated' THEN
    NEW.user_id := auth.uid();
  END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."_set_auth_uid"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_sync_activity_hr_zone_data_to_posts"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF NEW.hr_zone_data IS NOT NULL
     AND NEW.hr_zone_data IS DISTINCT FROM OLD.hr_zone_data THEN
    UPDATE public.user_posts up
       SET hr_zone_data = NEW.hr_zone_data
     WHERE up.post_type = 'activity'
       AND up.activity_id = NEW.id
       AND up.deleted = false
       AND up.hr_zone_data IS NULL;
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."_sync_activity_hr_zone_data_to_posts"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."_sync_post_hr_zone_data_to_activity"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF NEW.post_type = 'activity'
     AND NEW.activity_id IS NOT NULL
     AND NEW.hr_zone_data IS NOT NULL THEN
    UPDATE public.health_activities ha
       SET hr_zone_data = NEW.hr_zone_data
     WHERE ha.id = NEW.activity_id
       AND ha.user_id = NEW.user_id
       AND (
         ha.hr_zone_data IS NULL
         OR ha.hr_zone_data IS DISTINCT FROM NEW.hr_zone_data
       );
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."_sync_post_hr_zone_data_to_activity"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."abandon_current_arena_participants"("p_keep_participant_id" "uuid" DEFAULT NULL::"uuid") RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  affected_room_id uuid;
  affected_room_count integer := 0;
begin
  if current_user_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  for affected_room_id in
    update public.arena_room_participants participant
    set
      connection_status = 'left',
      left_at = coalesce(participant.left_at, now()),
      resume_expires_at = null,
      last_seen_at = now()
    where participant.user_id = current_user_id
      and participant.connection_status in ('active', 'resumable')
      and (
        p_keep_participant_id is null
        or participant.id <> p_keep_participant_id
      )
    returning participant.room_id
  loop
    affected_room_count := affected_room_count + 1;
    perform public.reconcile_arena_room(affected_room_id);
  end loop;

  return affected_room_count;
end;
$$;


ALTER FUNCTION "public"."abandon_current_arena_participants"("p_keep_participant_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."accept_friend_request"("request_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  accepted public.user_follows%rowtype;
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  update public.user_follows follows
  set status = 'accepted'
  where follows.id = request_id
    and follows.following_id = current_user_id
    and follows.status = 'pending'
  returning *
  into accepted;

  if accepted.id is null then
    raise exception 'friend request not found' using errcode = '42501';
  end if;

  delete from public.user_follows follows
  where follows.follower_id = current_user_id
    and follows.following_id = accepted.follower_id
    and follows.status = 'pending';

  return jsonb_build_object(
    'request_id', accepted.id,
    'relationship_state', 'friend'
  );
end;
$$;


ALTER FUNCTION "public"."accept_friend_request"("request_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."account_deletion_requests_set_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."account_deletion_requests_set_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."add_comment"("target_post_id" "uuid", "comment_body" "text", "parent_id" "uuid" DEFAULT NULL::"uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _row public.post_comments;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT public._can_interact_with_post(_caller, target_post_id) THEN
    RAISE EXCEPTION 'Access denied';
  END IF;

  IF parent_id IS NOT NULL AND NOT public._can_view_comment(_caller, parent_id) THEN
    RAISE EXCEPTION 'Parent comment not found';
  END IF;

  IF parent_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
      FROM public.post_comments pc
     WHERE pc.id = parent_id
       AND pc.post_id = target_post_id
  ) THEN
    RAISE EXCEPTION 'Parent comment not found';
  END IF;

  INSERT INTO public.post_comments (post_id, user_id, parent_comment_id, body)
  VALUES (target_post_id, _caller, parent_id, comment_body)
  RETURNING * INTO _row;

  RETURN jsonb_build_object(
    'id', _row.id,
    'post_id', _row.post_id,
    'user_id', _row.user_id,
    'parent_comment_id', _row.parent_comment_id,
    'body', _row.body,
    'created_at', _row.created_at
  );
END;
$$;


ALTER FUNCTION "public"."add_comment"("target_post_id" "uuid", "comment_body" "text", "parent_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."append_post_image"("target_post_id" "uuid", "new_url" "text") RETURNS "text"[]
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _current TEXT[];
  _result TEXT[];
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NULLIF(btrim(new_url), '') IS NULL THEN
    RAISE EXCEPTION 'Media reference required';
  END IF;

  SELECT image_urls
    INTO _current
    FROM public.user_posts
   WHERE id = target_post_id
     AND user_id = _caller
     AND deleted = false;

  IF _current IS NULL THEN
    RAISE EXCEPTION 'Post not found or not owned by caller';
  END IF;

  IF array_length(_current, 1) >= 5 THEN
    RAISE EXCEPTION 'Maximum 5 images per post';
  END IF;

  IF new_url = ANY(_current) THEN
    RETURN _current;
  END IF;

  _result := _current || ARRAY[new_url];

  UPDATE public.user_posts
     SET image_urls = _result,
         image_url = _result[1],
         media_storage_paths = public.post_media_storage_paths(_result),
         updated_at = now()
   WHERE id = target_post_id;

  RETURN _result;
END;
$$;


ALTER FUNCTION "public"."append_post_image"("target_post_id" "uuid", "new_url" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."arena_can_create_event"("p_user_id" "uuid" DEFAULT "auth"."uid"()) RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select exists (
    select 1
    from public.arena_event_host_grants grant_row
    where grant_row.user_id = p_user_id
      and grant_row.can_create_events is true
  );
$$;


ALTER FUNCTION "public"."arena_can_create_event"("p_user_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."arena_can_read_event"("p_event_id" "uuid", "p_invite_code" "text" DEFAULT NULL::"text") RETURNS boolean
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_invite_code text := upper(regexp_replace(coalesce(p_invite_code, ''), '[^a-zA-Z0-9]', '', 'g'));
  target_event public.arena_events%rowtype;
begin
  select *
  into target_event
  from public.arena_events event
  where event.id = p_event_id;

  if target_event.id is null then
    return false;
  end if;

  if target_event.visibility = 'public_listed' then
    return true;
  end if;

  if current_user_id is null then
    return false;
  end if;

  if target_event.owner_user_id = current_user_id then
    return true;
  end if;

  if exists (
    select 1
    from public.arena_event_entries entry
    where entry.event_id = target_event.id
      and entry.user_id = current_user_id
      and entry.status not in ('left', 'cancelled')
  ) then
    return true;
  end if;

  if target_event.visibility = 'friends'
    and is_anonymous is false
    and public.saker_are_friends(current_user_id, target_event.owner_user_id) then
    return true;
  end if;

  if target_event.visibility = 'invite_code'
    and target_event.invite_code is not null
    and safe_invite_code <> ''
    and target_event.invite_code = safe_invite_code then
    return true;
  end if;

  return false;
end;
$$;


ALTER FUNCTION "public"."arena_can_read_event"("p_event_id" "uuid", "p_invite_code" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."arena_is_event_owner"("p_event_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select exists (
    select 1
    from public.arena_events event
    where event.id = p_event_id
      and event.owner_user_id = (select auth.uid())
  );
$$;


ALTER FUNCTION "public"."arena_is_event_owner"("p_event_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."arena_is_room_host"("check_room_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select exists (
    select 1
    from public.arena_rooms room
    where room.id = check_room_id
      and room.owner_user_id = (select auth.uid())
  )
  or exists (
    select 1
    from public.arena_room_participants participant
    where participant.room_id = check_room_id
      and participant.user_id = (select auth.uid())
      and participant.role = 'host'
      and participant.connection_status = 'active'
  );
$$;


ALTER FUNCTION "public"."arena_is_room_host"("check_room_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."arena_is_room_participant"("check_room_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select exists (
    select 1
    from public.arena_room_participants participant
    where participant.room_id = check_room_id
      and participant.user_id = (select auth.uid())
      and participant.connection_status in ('active', 'resumable')
  );
$$;


ALTER FUNCTION "public"."arena_is_room_participant"("check_room_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."auto_complete_cardio_from_activity"("p_activity_id" bigint, "p_user_id" "uuid", "p_activity_type" "text", "p_activity_date" "date", "p_distance_m" double precision) RETURNS bigint
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public'
    AS $$
declare
  _planned_workout_id bigint;
begin
  if p_activity_id is null
     or p_user_id is null
     or p_activity_date is null then
    return null;
  end if;

  perform 1
    from public.health_activities ha
   where ha.id = p_activity_id
     and ha.user_id = p_user_id;

  if not found then
    return null;
  end if;

  select pw.id
    into _planned_workout_id
    from public.planned_workouts pw
   where pw.completed_health_activity_id = p_activity_id
     and pw.user_id = p_user_id
   limit 1;

  if _planned_workout_id is not null then
    return _planned_workout_id;
  end if;

  select pw.id
    into _planned_workout_id
    from public.planned_workouts pw
   where pw.user_id = p_user_id
     and pw.is_current is true
     and pw.is_completed is false
     and pw.is_skipped is false
     and pw.completed_workout_id is null
     and pw.completed_health_activity_id is null
     and public._cardio_type_matches(
       pw.workout_type,
       p_activity_type
     )
     and (
       pw.program_id is null
       or exists (
         select 1
           from public.training_programs tp
          where tp.id = pw.program_id
            and tp.user_id = p_user_id
            and tp.is_active is true
       )
     )
     and (
       pw.scheduled_date = p_activity_date
       or (
         pw.scheduled_date is null
         and pw.day_of_week =
           extract(isodow from p_activity_date)::integer - 1
       )
     )
     and (
       pw.target_distance_m is null
       or (
         coalesce(p_distance_m, 0) > 0
         and p_distance_m between
           pw.target_distance_m * 0.85
           and pw.target_distance_m * 1.15
       )
   )
   order by
     case
       when pw.scheduled_date = p_activity_date then 0
       else 1
     end,
     case
       when pw.target_distance_m is null then 0
       else abs(coalesce(p_distance_m, 0) - pw.target_distance_m)
     end,
     pw.sort_order,
     pw.id
   limit 1
   for update of pw skip locked;

  if _planned_workout_id is null then
    return null;
  end if;

  update public.planned_workouts
     set is_completed = true,
         is_skipped = false,
         completed_health_activity_id = p_activity_id,
         updated_at = now()
   where id = _planned_workout_id
     and user_id = p_user_id
     and is_current is true
     and is_completed is false
     and is_skipped is false
     and completed_workout_id is null
     and completed_health_activity_id is null;

  if not found then
    return null;
  end if;

  return _planned_workout_id;
end;
$$;


ALTER FUNCTION "public"."auto_complete_cardio_from_activity"("p_activity_id" bigint, "p_user_id" "uuid", "p_activity_type" "text", "p_activity_date" "date", "p_distance_m" double precision) OWNER TO "postgres";


COMMENT ON FUNCTION "public"."auto_complete_cardio_from_activity"("p_activity_id" bigint, "p_user_id" "uuid", "p_activity_type" "text", "p_activity_date" "date", "p_distance_m" double precision) IS 'Links a health activity to one current local-day cardio plan in the active program (or a current one-off plan).';



CREATE OR REPLACE FUNCTION "public"."begin_account_deletion_request"("p_user_id" "uuid", "p_requested_via" "text", "p_idempotency_key" "text" DEFAULT NULL::"text", "p_request_metadata" "jsonb" DEFAULT '{}'::"jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _requested_via TEXT := NULLIF(btrim(p_requested_via), '');
  _idempotency_key TEXT := NULLIF(btrim(p_idempotency_key), '');
  _request_metadata JSONB := COALESCE(p_request_metadata, '{}'::jsonb);
  _row public.account_deletion_requests%ROWTYPE;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'user_id is required';
  END IF;

  IF _requested_via IS NULL THEN
    RAISE EXCEPTION 'requested_via is required';
  END IF;

  IF jsonb_typeof(_request_metadata) <> 'object' THEN
    RAISE EXCEPTION 'request_metadata must be a JSON object';
  END IF;

  LOOP
    SELECT *
      INTO _row
      FROM public.account_deletion_requests
     WHERE user_id = p_user_id
     FOR UPDATE;

    EXIT WHEN FOUND;

    BEGIN
      INSERT INTO public.account_deletion_requests (
        user_id,
        requested_via,
        status,
        failure_reason,
        idempotency_key,
        attempt_count,
        request_metadata,
        result_summary,
        completed_at
      ) VALUES (
        p_user_id,
        _requested_via,
        'in_progress',
        NULL,
        _idempotency_key,
        1,
        _request_metadata,
        '{}'::jsonb,
        NULL
      )
      RETURNING *
      INTO _row;

      RETURN jsonb_build_object(
        'request_id', _row.id,
        'user_id', _row.user_id,
        'status', _row.status,
        'attempt_count', _row.attempt_count,
        'can_proceed', true
      );
    EXCEPTION
      WHEN unique_violation THEN
        NULL;
    END;
  END LOOP;

  IF _row.status = 'completed' THEN
    RETURN jsonb_build_object(
      'request_id', _row.id,
      'user_id', _row.user_id,
      'status', _row.status,
      'attempt_count', _row.attempt_count,
      'can_proceed', false,
      'completed_at', _row.completed_at
    );
  END IF;

  IF _row.status = 'in_progress'
     AND _row.updated_at > now() - interval '15 minutes' THEN
    RETURN jsonb_build_object(
      'request_id', _row.id,
      'user_id', _row.user_id,
      'status', _row.status,
      'attempt_count', _row.attempt_count,
      'can_proceed', false
    );
  END IF;

  UPDATE public.account_deletion_requests
     SET requested_via = _requested_via,
         status = 'in_progress',
         failure_reason = NULL,
         idempotency_key = _idempotency_key,
         attempt_count = _row.attempt_count + 1,
         request_metadata = _request_metadata,
         result_summary = '{}'::jsonb,
         completed_at = NULL
   WHERE id = _row.id
   RETURNING *
   INTO _row;

  RETURN jsonb_build_object(
    'request_id', _row.id,
    'user_id', _row.user_id,
    'status', _row.status,
    'attempt_count', _row.attempt_count,
    'can_proceed', true
  );
END;
$$;


ALTER FUNCTION "public"."begin_account_deletion_request"("p_user_id" "uuid", "p_requested_via" "text", "p_idempotency_key" "text", "p_request_metadata" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."block_user"("target_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  if target_id is null or current_user_id = target_id then
    raise exception 'action not allowed' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(
    hashtext('saker_friend:' || least(current_user_id::text, target_id::text) || ':' || greatest(current_user_id::text, target_id::text))
  );

  insert into public.user_blocks (blocker_id, blocked_id)
  values (current_user_id, target_id)
  on conflict on constraint ub_unique do nothing;

  delete from public.user_follows follows
  where (
      follows.follower_id = current_user_id
      and follows.following_id = target_id
    )
    or (
      follows.follower_id = target_id
      and follows.following_id = current_user_id
    );
end;
$$;


ALTER FUNCTION "public"."block_user"("target_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."build_exercise_display_name"("p_canonical_name" "text", "p_variation" "text" DEFAULT NULL::"text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT public.resolve_exercise_display_name(p_canonical_name, p_variation);
$$;


ALTER FUNCTION "public"."build_exercise_display_name"("p_canonical_name" "text", "p_variation" "text") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."build_exercise_display_name"("p_canonical_name" "text", "p_variation" "text") IS 'Compatibility alias for resolve_exercise_display_name.';



CREATE OR REPLACE FUNCTION "public"."build_passport_post_payload"("p_participation_id" "uuid") RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT COALESCE(
    (
      SELECT jsonb_build_object(
        'participation_id', uep.id,
        'event_instance_id', ei.id,
        'title', COALESCE(NULLIF(oe.name, ''), ei.name, 'Event Passport'),
        'subtitle', concat_ws(
          ' • ',
          NULLIF(st.display_name, ''),
          to_char(ei.date, 'Mon FMDD, YYYY')
        ),
        'athlete_name',
          COALESCE(
            NULLIF(btrim(up.display_name), ''),
            NULLIF(btrim(up.username), '')
          ),
        'result_time',
          public.passport_badge_result_time(
            uep.metrics_type,
            uep.metrics_payload,
            uep.official_time_seconds
          ),
        'result_label',
          public.passport_badge_result_label(
            uep.metrics_type,
            uep.metrics_payload,
            uep.official_time_seconds
          ),
        'result_type_label',
          public.passport_badge_result_type_label(
            uep.sport_key,
            oe.distance_category,
            st.display_name
          ),
        'sport_key', uep.sport_key,
        'metrics_type', uep.metrics_type,
        'metrics_payload', uep.metrics_payload,
        'event_date', ei.date,
        'verification_status', uep.verification_status,
        'primary_metric',
          public.passport_metric_summary(uep.metrics_type, uep.metrics_payload),
        'passport_image_url',
          COALESCE(
            NULLIF(uep.passport_image_storage_path, ''),
            NULLIF(uep.metadata_payload ->> 'passport_image_url', '')
          ),
        'passport_media',
          public.build_private_media_reference(
            uep.passport_image_storage_path,
            NULLIF(uep.metadata_payload ->> 'passport_image_url', '')
          ),
        'svg_url', oe.official_svg_url,
        'svg_asset', CASE
          WHEN oe.official_svg_url IS NOT NULL THEN NULL
          ELSE COALESCE(
            st.default_svg_asset,
            CASE uep.metrics_type
              WHEN 'endurance' THEN 'assets/passport/endurance.svg'
              WHEN 'multisport' THEN 'assets/passport/multisport.svg'
              WHEN 'obstacle_race' THEN 'assets/passport/obstacle_race.svg'
              WHEN 'hyrox' THEN 'assets/passport/hyrox.svg'
              WHEN 'powerlifting' THEN 'assets/passport/powerlifting.svg'
              ELSE 'assets/passport/generic.svg'
            END
          )
        END,
        'environment_stamp',
          NULLIF(uep.metadata_payload ->> 'environment_stamp', ''),
        'canonical_distance_meters',
          COALESCE(ei.canonical_distance_meters, oe.canonical_distance_meters),
        'art_seed_input',
          uep.user_id::TEXT || '|' || ei.date::TEXT || '|' || uep.sport_key ||
          '|' || COALESCE(ei.official_event_id::TEXT, lower(ei.name))
      )
      FROM public.user_event_participations uep
      JOIN public.event_instances ei ON ei.id = uep.event_instance_id
      LEFT JOIN public.user_profiles up ON up.id = uep.user_id
      LEFT JOIN public.official_events oe ON oe.id = ei.official_event_id
      LEFT JOIN public.sport_types st ON st.key = uep.sport_key
      WHERE uep.id = p_participation_id
    ),
    '{}'::JSONB
  );
$$;


ALTER FUNCTION "public"."build_passport_post_payload"("p_participation_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."build_private_media_reference"("p_storage_path" "text", "p_legacy_public_url" "text" DEFAULT NULL::"text", "p_bucket_id" "text" DEFAULT 'private-post-passport-media'::"text") RETURNS "jsonb"
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT jsonb_strip_nulls(
    jsonb_build_object(
      'bucket_id', CASE
        WHEN NULLIF(btrim(p_storage_path), '') IS NOT NULL
        THEN COALESCE(NULLIF(btrim(p_bucket_id), ''), 'private-post-passport-media')
        ELSE NULL
      END,
      'storage_path', NULLIF(btrim(p_storage_path), ''),
      'legacy_public_url', NULLIF(btrim(p_legacy_public_url), ''),
      'requires_signed_url', (NULLIF(btrim(p_storage_path), '') IS NOT NULL)
    )
  );
$$;


ALTER FUNCTION "public"."build_private_media_reference"("p_storage_path" "text", "p_legacy_public_url" "text", "p_bucket_id" "text") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."build_private_media_reference"("p_storage_path" "text", "p_legacy_public_url" "text", "p_bucket_id" "text") IS 'Builds an additive media descriptor for future private post/passport media. During Batch 2 the caller must still fall back to legacy_public_url because signed-URL resolution and client cutover have not shipped yet.';



CREATE OR REPLACE FUNCTION "public"."cancel_active_fast"() RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _row public.fasting_sessions%ROWTYPE;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT *
    INTO _row
    FROM public.fasting_sessions fs
   WHERE fs.user_id = _caller
     AND fs.end_time IS NULL
   ORDER BY fs.start_time DESC
   LIMIT 1;

  IF _row.id IS NULL THEN
    RAISE EXCEPTION 'No active fast found.';
  END IF;

  DELETE FROM public.fasting_sessions
   WHERE id = _row.id;

  RETURN to_jsonb(_row);
END;
$$;


ALTER FUNCTION "public"."cancel_active_fast"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."cancel_arena_event"("p_event_id" "uuid", "p_reason" "text" DEFAULT NULL::"text") RETURNS TABLE("event_id" "uuid", "status" "text")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  target_event public.arena_events%rowtype;
begin
  if current_user_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  select *
  into target_event
  from public.arena_events event
  where event.id = p_event_id
  for update;

  if target_event.id is null then
    raise exception 'event not found' using errcode = 'P0002';
  end if;

  if target_event.owner_user_id <> current_user_id then
    raise exception 'event owner required' using errcode = '42501';
  end if;

  update public.arena_events event
  set status = 'cancelled',
      updated_at = now(),
      metadata = event.metadata || jsonb_build_object(
        'cancelledAt', now(),
        'cancelReason', nullif(left(coalesce(p_reason, ''), 240), '')
      )
  where event.id = p_event_id
  returning * into target_event;

  update public.arena_rooms room
  set status = 'cancelled',
      ended_at = coalesce(room.ended_at, now()),
      metadata = room.metadata || jsonb_build_object('cancelledAt', now(), 'eventId', target_event.id)
  where room.id in (
    select wave.room_id
    from public.arena_event_waves wave
    where wave.event_id = target_event.id
      and wave.room_id is not null
  );

  update public.arena_event_entries entry
  set status = 'cancelled',
      left_at = coalesce(left_at, now())
  where entry.event_id = target_event.id
    and entry.status not in ('left', 'cancelled');

  return query select target_event.id, target_event.status;
end;
$$;


ALTER FUNCTION "public"."cancel_arena_event"("p_event_id" "uuid", "p_reason" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."cancel_friend_request"("request_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  delete from public.user_follows follows
  where follows.id = request_id
    and follows.follower_id = current_user_id
    and follows.status = 'pending';
end;
$$;


ALTER FUNCTION "public"."cancel_friend_request"("request_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."cleanup_expired_arena_resumes"() RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  affected_room_id uuid;
  affected_room_count integer := 0;
begin
  for affected_room_id in
    with stale_active as (
      update public.arena_room_participants participant
      set
        connection_status = 'resumable',
        resume_expires_at = now() + case
          when room.room_mode = 'event_preview' or room.metadata ? 'eventId' then interval '3 minutes'
          else interval '10 minutes'
        end
      from public.arena_rooms room
      where room.id = participant.room_id
        and room.status in ('draft', 'lobby_open', 'staging', 'countdown_ready', 'active', 'cooldown')
        and participant.connection_status = 'active'
        and participant.last_seen_at < now() - interval '45 seconds'
      returning participant.room_id
    ),
    expired_resumable as (
      update public.arena_room_participants participant
      set
        connection_status = 'left',
        left_at = coalesce(participant.left_at, now()),
        resume_expires_at = null
      where participant.connection_status = 'resumable'
        and participant.resume_expires_at is not null
        and participant.resume_expires_at <= now()
      returning participant.room_id
    )
    select distinct room_id from stale_active
    union
    select distinct room_id from expired_resumable
  loop
    affected_room_count := affected_room_count + 1;
    perform public.reconcile_arena_room(affected_room_id);
  end loop;

  return affected_room_count;
end;
$$;


ALTER FUNCTION "public"."cleanup_expired_arena_resumes"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."clear_all_my_posts"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  DELETE FROM user_posts WHERE user_id = auth.uid();
END;
$$;


ALTER FUNCTION "public"."clear_all_my_posts"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."clear_planned_workout_completion"("p_planned_workout_id" bigint) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller uuid := auth.uid();
  _planned public.planned_workouts%ROWTYPE;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated.';
  END IF;

  SELECT *
    INTO _planned
    FROM public.planned_workouts pw
   WHERE pw.id = p_planned_workout_id
     AND pw.user_id = _caller
   FOR UPDATE;

  IF _planned.id IS NULL THEN
    RAISE EXCEPTION 'Planned workout not found.';
  END IF;

  UPDATE public.planned_workouts
     SET is_completed = false,
         completed_workout_id = NULL,
         completed_health_activity_id = NULL,
         updated_at = now()
   WHERE id = p_planned_workout_id
     AND user_id = _caller
   RETURNING *
    INTO _planned;

  RETURN jsonb_build_object(
    'planned_workout_id', _planned.id,
    'is_completed', _planned.is_completed,
    'is_skipped', _planned.is_skipped,
    'completed_workout_id', _planned.completed_workout_id,
    'completed_health_activity_id', _planned.completed_health_activity_id
  );
END;
$$;


ALTER FUNCTION "public"."clear_planned_workout_completion"("p_planned_workout_id" bigint) OWNER TO "postgres";


COMMENT ON FUNCTION "public"."clear_planned_workout_completion"("p_planned_workout_id" bigint) IS 'Clears planner completion state and linked workout/activity ids for the caller''s planned workout.';



CREATE OR REPLACE FUNCTION "public"."compact_exercise_search_text"("p_text" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE STRICT
    SET "search_path" TO 'public'
    AS $$
  SELECT replace(public.normalize_exercise_search_text(p_text), ' ', '');
$$;


ALTER FUNCTION "public"."compact_exercise_search_text"("p_text" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."compare_users"("p_target_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_can_compare boolean;
  v_can_workouts boolean;
  v_result jsonb;
  v_me_exercises jsonb;
  v_them_exercises jsonb;
  v_me_cardio jsonb;
  v_them_cardio jsonb;
  v_exercise_names jsonb;
  v_cardio_types jsonb;
  v_year_start timestamptz := date_trunc('year', now());
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF v_caller = p_target_id THEN
    RAISE EXCEPTION 'Cannot compare with yourself';
  END IF;

  SELECT _can_see_section(v_caller, p_target_id, 'allow_compare')
    INTO v_can_compare;
  IF NOT v_can_compare THEN
    RETURN jsonb_build_object('error', 'compare_not_allowed');
  END IF;

  SELECT _can_see_section(v_caller, p_target_id, 'show_workouts')
    INTO v_can_workouts;
  IF NOT v_can_workouts THEN
    RETURN jsonb_build_object('error', 'workouts_private');
  END IF;

  WITH all_exercises AS (
    SELECT DISTINCT
      COALESCE(
        'exercise:' || we.exercise_id::text,
        'user_exercise:' || we.user_exercise_id::text,
        'label:' || public.build_exercise_display_name(
          COALESCE(e.canonical_name, ue.canonical_name),
          COALESCE(e.variation, ue.variation)
        ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
      ) AS exercise_key,
      public.build_exercise_display_name(
        COALESCE(e.canonical_name, ue.canonical_name),
        COALESCE(e.variation, ue.variation)
      ) AS display_name,
      COALESCE(e.equipment, ue.equipment, '') AS equipment
    FROM public.workout_exercises we
    JOIN public.workouts w ON w.id = we.workout_id
    LEFT JOIN public.exercises e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
    WHERE w.user_id IN (v_caller, p_target_id)
      AND COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
  )
  SELECT COALESCE(
    jsonb_agg(
      exercise_key
      ORDER BY lower(display_name), lower(equipment), exercise_key
    ),
    '[]'::jsonb
  )
  INTO v_exercise_names
  FROM all_exercises;

  WITH raw_sets AS (
    SELECT
      COALESCE(
        'exercise:' || we.exercise_id::text,
        'user_exercise:' || we.user_exercise_id::text,
        'label:' || public.build_exercise_display_name(
          COALESCE(e.canonical_name, ue.canonical_name),
          COALESCE(e.variation, ue.variation)
        ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
      ) AS exercise_key,
      public.build_exercise_display_name(
        COALESCE(e.canonical_name, ue.canonical_name),
        COALESCE(e.variation, ue.variation)
      ) AS display_name,
      COALESCE(e.equipment, ue.equipment, '') AS equipment,
      COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision AS load_kg,
      COALESCE(es.reps, 0)::int AS reps,
      (
        COALESCE(es.effective_total_resistance_kg, es.weight_kg) *
        COALESCE(es.reps, 0)
      )::double precision AS volume_kg,
      w.logged_at,
      w.id AS workout_id,
      es.set_number
    FROM public.exercise_sets es
    JOIN public.workout_exercises we ON we.id = es.workout_exercise_id
    JOIN public.workouts w ON w.id = we.workout_id
    LEFT JOIN public.exercises e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
    WHERE w.user_id = v_caller
      AND es.is_completed = true
      AND COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
  ),
  ranked_sets AS (
    SELECT
      raw_sets.*,
      ROW_NUMBER() OVER (
        PARTITION BY exercise_key
        ORDER BY volume_kg DESC, load_kg DESC, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS volume_rank
    FROM raw_sets
  )
  SELECT COALESCE(jsonb_object_agg(exercise_key, jsonb_build_object(
    'exercise_key', exercise_key,
    'display_name', display_name,
    'equipment', equipment,
    'best_weight_kg', best_weight_kg,
    'best_volume_kg', best_volume_kg,
    'best_volume_weight_kg', best_volume_weight_kg,
    'best_volume_reps', best_volume_reps,
    'total_volume_kg', total_volume_kg,
    'set_count', set_count
  )), '{}'::jsonb)
  INTO v_me_exercises
  FROM (
    SELECT
      exercise_key,
      display_name,
      equipment,
      MAX(load_kg) AS best_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN volume_kg END) AS best_volume_kg,
      MAX(CASE WHEN volume_rank = 1 THEN load_kg END) AS best_volume_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN reps END) AS best_volume_reps,
      SUM(volume_kg) AS total_volume_kg,
      COUNT(*) AS set_count
    FROM ranked_sets
    GROUP BY 1, 2, 3
  ) sub;

  WITH raw_sets AS (
    SELECT
      COALESCE(
        'exercise:' || we.exercise_id::text,
        'user_exercise:' || we.user_exercise_id::text,
        'label:' || public.build_exercise_display_name(
          COALESCE(e.canonical_name, ue.canonical_name),
          COALESCE(e.variation, ue.variation)
        ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
      ) AS exercise_key,
      public.build_exercise_display_name(
        COALESCE(e.canonical_name, ue.canonical_name),
        COALESCE(e.variation, ue.variation)
      ) AS display_name,
      COALESCE(e.equipment, ue.equipment, '') AS equipment,
      COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision AS load_kg,
      COALESCE(es.reps, 0)::int AS reps,
      (
        COALESCE(es.effective_total_resistance_kg, es.weight_kg) *
        COALESCE(es.reps, 0)
      )::double precision AS volume_kg,
      w.logged_at,
      w.id AS workout_id,
      es.set_number
    FROM public.exercise_sets es
    JOIN public.workout_exercises we ON we.id = es.workout_exercise_id
    JOIN public.workouts w ON w.id = we.workout_id
    LEFT JOIN public.exercises e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
    WHERE w.user_id = p_target_id
      AND es.is_completed = true
      AND COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
  ),
  ranked_sets AS (
    SELECT
      raw_sets.*,
      ROW_NUMBER() OVER (
        PARTITION BY exercise_key
        ORDER BY volume_kg DESC, load_kg DESC, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS volume_rank
    FROM raw_sets
  )
  SELECT COALESCE(jsonb_object_agg(exercise_key, jsonb_build_object(
    'exercise_key', exercise_key,
    'display_name', display_name,
    'equipment', equipment,
    'best_weight_kg', best_weight_kg,
    'best_volume_kg', best_volume_kg,
    'best_volume_weight_kg', best_volume_weight_kg,
    'best_volume_reps', best_volume_reps,
    'total_volume_kg', total_volume_kg,
    'set_count', set_count
  )), '{}'::jsonb)
  INTO v_them_exercises
  FROM (
    SELECT
      exercise_key,
      display_name,
      equipment,
      MAX(load_kg) AS best_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN volume_kg END) AS best_volume_kg,
      MAX(CASE WHEN volume_rank = 1 THEN load_kg END) AS best_volume_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN reps END) AS best_volume_reps,
      SUM(volume_kg) AS total_volume_kg,
      COUNT(*) AS set_count
    FROM ranked_sets
    GROUP BY 1, 2, 3
  ) sub;

  WITH all_types AS (
    SELECT DISTINCT activity_type
    FROM public.health_activities
    WHERE user_id IN (v_caller, p_target_id)
      AND activity_type NOT IN ('strength_training', 'other')
  )
  SELECT jsonb_agg(activity_type ORDER BY activity_type)
    INTO v_cardio_types
    FROM all_types;

  SELECT jsonb_object_agg(activity_type, cardio_obj)
  INTO v_me_cardio
  FROM (
    SELECT
      activity_type,
      jsonb_build_object(
        'best_distance_m', MAX(distance_m),
        'best_duration_s', MAX(duration_seconds),
        'total_distance_m', SUM(distance_m),
        'activity_count', COUNT(*)
      ) AS cardio_obj
    FROM public.health_activities
    WHERE user_id = v_caller
      AND activity_type NOT IN ('strength_training', 'other', 'running')
    GROUP BY activity_type

    UNION ALL

    SELECT
      'running' AS activity_type,
      jsonb_build_object(
        'best_distance_m', MAX(distance_m),
        'best_duration_s', MAX(duration_seconds),
        'total_distance_m', SUM(distance_m),
        'activity_count', COUNT(*),
        'best_1mi_s', MIN(CASE WHEN distance_m BETWEEN 1529 AND 1690 THEN duration_seconds END),
        'best_5k_s', MIN(CASE WHEN distance_m BETWEEN 4750 AND 5250 THEN duration_seconds END),
        'best_10k_s', MIN(CASE WHEN distance_m BETWEEN 9500 AND 10500 THEN duration_seconds END),
        'best_half_marathon_s', MIN(CASE WHEN distance_m BETWEEN 20043 AND 22153 THEN duration_seconds END),
        'best_marathon_s', MIN(CASE WHEN distance_m BETWEEN 40085 AND 44305 THEN duration_seconds END),
        'total_distance_year_m', COALESCE(SUM(CASE WHEN start_time >= v_year_start THEN distance_m END), 0),
        'activity_count_year', COALESCE(SUM(CASE WHEN start_time >= v_year_start THEN 1 ELSE 0 END)::int, 0)
      ) AS cardio_obj
    FROM public.health_activities
    WHERE user_id = v_caller
      AND activity_type = 'running'
    HAVING COUNT(*) > 0
  ) sub;

  SELECT jsonb_object_agg(activity_type, cardio_obj)
  INTO v_them_cardio
  FROM (
    SELECT
      activity_type,
      jsonb_build_object(
        'best_distance_m', MAX(distance_m),
        'best_duration_s', MAX(duration_seconds),
        'total_distance_m', SUM(distance_m),
        'activity_count', COUNT(*)
      ) AS cardio_obj
    FROM public.health_activities
    WHERE user_id = p_target_id
      AND activity_type NOT IN ('strength_training', 'other', 'running')
    GROUP BY activity_type

    UNION ALL

    SELECT
      'running' AS activity_type,
      jsonb_build_object(
        'best_distance_m', MAX(distance_m),
        'best_duration_s', MAX(duration_seconds),
        'total_distance_m', SUM(distance_m),
        'activity_count', COUNT(*),
        'best_1mi_s', MIN(CASE WHEN distance_m BETWEEN 1529 AND 1690 THEN duration_seconds END),
        'best_5k_s', MIN(CASE WHEN distance_m BETWEEN 4750 AND 5250 THEN duration_seconds END),
        'best_10k_s', MIN(CASE WHEN distance_m BETWEEN 9500 AND 10500 THEN duration_seconds END),
        'best_half_marathon_s', MIN(CASE WHEN distance_m BETWEEN 20043 AND 22153 THEN duration_seconds END),
        'best_marathon_s', MIN(CASE WHEN distance_m BETWEEN 40085 AND 44305 THEN duration_seconds END),
        'total_distance_year_m', COALESCE(SUM(CASE WHEN start_time >= v_year_start THEN distance_m END), 0),
        'activity_count_year', COALESCE(SUM(CASE WHEN start_time >= v_year_start THEN 1 ELSE 0 END)::int, 0)
      ) AS cardio_obj
    FROM public.health_activities
    WHERE user_id = p_target_id
      AND activity_type = 'running'
    HAVING COUNT(*) > 0
  ) sub;

  v_result := jsonb_build_object(
    'exercise_keys', COALESCE(v_exercise_names, '[]'::jsonb),
    'exercise_names', COALESCE(v_exercise_names, '[]'::jsonb),
    'cardio_types', COALESCE(v_cardio_types, '[]'::jsonb),
    'me_exercises', COALESCE(v_me_exercises, '{}'::jsonb),
    'them_exercises', COALESCE(v_them_exercises, '{}'::jsonb),
    'me_cardio', COALESCE(v_me_cardio, '{}'::jsonb),
    'them_cardio', COALESCE(v_them_cardio, '{}'::jsonb)
  );

  RETURN v_result;
END;
$$;


ALTER FUNCTION "public"."compare_users"("p_target_id" "uuid") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."compare_users"("p_target_id" "uuid") IS 'Compare exercise bests and cardio bests between caller and target user. Running includes race-time bests (1mi, 5K, 10K, half, marathon) and year stats. Respects privacy settings (allow_compare, show_workouts).';



CREATE OR REPLACE FUNCTION "public"."complete_account_deletion_request"("p_user_id" "uuid", "p_result_summary" "jsonb" DEFAULT '{}'::"jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _result_summary JSONB := COALESCE(p_result_summary, '{}'::jsonb);
  _row public.account_deletion_requests%ROWTYPE;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'user_id is required';
  END IF;

  IF jsonb_typeof(_result_summary) <> 'object' THEN
    RAISE EXCEPTION 'result_summary must be a JSON object';
  END IF;

  INSERT INTO public.account_deletion_requests (
    user_id,
    requested_via,
    status,
    failure_reason,
    idempotency_key,
    attempt_count,
    request_metadata,
    result_summary,
    completed_at
  ) VALUES (
    p_user_id,
    'edge_function',
    'completed',
    NULL,
    NULL,
    1,
    '{}'::jsonb,
    _result_summary,
    now()
  )
  ON CONFLICT (user_id) DO UPDATE
    SET status = 'completed',
        failure_reason = NULL,
        result_summary = EXCLUDED.result_summary,
        completed_at = EXCLUDED.completed_at
  RETURNING *
  INTO _row;

  RETURN jsonb_build_object(
    'request_id', _row.id,
    'user_id', _row.user_id,
    'status', _row.status,
    'attempt_count', _row.attempt_count,
    'completed_at', _row.completed_at
  );
END;
$$;


ALTER FUNCTION "public"."complete_account_deletion_request"("p_user_id" "uuid", "p_result_summary" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."complete_planned_workout"("p_planned_workout_id" bigint, "p_completed_workout_id" bigint DEFAULT NULL::bigint, "p_completed_health_activity_id" bigint DEFAULT NULL::bigint) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public'
    AS $$
declare
  _caller uuid := auth.uid();
  _requested public.planned_workouts%rowtype;
  _target public.planned_workouts%rowtype;
  _lineage_ids bigint[] := array[]::bigint[];
  _target_id bigint;
  _conflicting_planned_workout_id bigint;
  _conflicting_program_is_active boolean := false;
  _completed_workout_planned_id bigint;
  _transferred_health_activity_from_id bigint;
begin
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
$$;


ALTER FUNCTION "public"."complete_planned_workout"("p_planned_workout_id" bigint, "p_completed_workout_id" bigint, "p_completed_health_activity_id" bigint) OWNER TO "postgres";


COMMENT ON FUNCTION "public"."complete_planned_workout"("p_planned_workout_id" bigint, "p_completed_workout_id" bigint, "p_completed_health_activity_id" bigint) IS 'Completes a caller-owned planned workout and atomically transfers same-lineage, non-current, or inactive-program activity links while preserving active-plan conflicts.';



CREATE OR REPLACE FUNCTION "public"."content_reports_set_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."content_reports_set_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."contribute_food_to_cache"("p_barcode" "text", "p_name" "text", "p_brand" "text" DEFAULT NULL::"text", "p_calories" double precision DEFAULT NULL::double precision, "p_protein_g" double precision DEFAULT NULL::double precision, "p_carbs_g" double precision DEFAULT NULL::double precision, "p_fat_g" double precision DEFAULT NULL::double precision, "p_serving_size_g" double precision DEFAULT NULL::double precision, "p_serving_description" "text" DEFAULT NULL::"text") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller    UUID := auth.uid();
  _scale     FLOAT;
  _cal_100g  FLOAT;
  _pro_100g  FLOAT;
  _carb_100g FLOAT;
  _fat_100g  FLOAT;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_barcode IS NULL OR trim(p_barcode) = '' THEN
    RAISE EXCEPTION 'Barcode is required for global contribution';
  END IF;

  -- Convert per-serving to per-100g
  IF p_serving_size_g IS NOT NULL AND p_serving_size_g > 0 THEN
    _scale := 100.0 / p_serving_size_g;
  ELSE
    _scale := 1.0; -- Assume already per-100g if no serving weight
  END IF;

  _cal_100g  := COALESCE(p_calories, 0) * _scale;
  _pro_100g  := COALESCE(p_protein_g, 0) * _scale;
  _carb_100g := COALESCE(p_carbs_g, 0) * _scale;
  _fat_100g  := COALESCE(p_fat_g, 0) * _scale;

  -- Insert (or update if stale). The table-level CHECK constraints
  -- (thermodynamic, name length, etc.) will enforce data quality.
  INSERT INTO food_cache (
    barcode, name, brand,
    calories_100g, protein_100g, carbs_100g, fat_100g,
    serving_size_g, serving_description,
    created_by, created_at, last_synced
  ) VALUES (
    trim(p_barcode), trim(p_name), p_brand,
    _cal_100g, _pro_100g, _carb_100g, _fat_100g,
    p_serving_size_g, p_serving_description,
    _caller, now(), now()
  )
  ON CONFLICT (barcode) DO UPDATE SET
    name              = EXCLUDED.name,
    brand             = EXCLUDED.brand,
    calories_100g     = EXCLUDED.calories_100g,
    protein_100g      = EXCLUDED.protein_100g,
    carbs_100g        = EXCLUDED.carbs_100g,
    fat_100g          = EXCLUDED.fat_100g,
    serving_size_g    = EXCLUDED.serving_size_g,
    serving_description = EXCLUDED.serving_description,
    last_synced       = now()
  WHERE food_cache.last_synced < now() - interval '1 day';

  RETURN true;
END;
$$;


ALTER FUNCTION "public"."contribute_food_to_cache"("p_barcode" "text", "p_name" "text", "p_brand" "text", "p_calories" double precision, "p_protein_g" double precision, "p_carbs_g" double precision, "p_fat_g" double precision, "p_serving_size_g" double precision, "p_serving_description" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."create_activity_post"("p_activity_id" bigint, "p_caption" "text" DEFAULT NULL::"text", "p_visibility" "text" DEFAULT NULL::"text", "p_hr_zone_data" "jsonb" DEFAULT NULL::"jsonb") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _post_id UUID;
  _a_user_id UUID;
  _a_date DATE;
  _activity_hr_zone_data JSONB;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  PERFORM public._assert_social_account_not_suspended(_caller);

  SELECT user_id,
         public.health_activity_local_date(user_id, start_time),
         hr_zone_data
    INTO _a_user_id, _a_date, _activity_hr_zone_data
    FROM public.health_activities
   WHERE id = p_activity_id;

  IF _a_user_id IS NULL THEN
    RAISE EXCEPTION 'Activity not found';
  END IF;
  IF _a_user_id != _caller THEN
    RAISE EXCEPTION 'Not your activity';
  END IF;

  SELECT id INTO _post_id
    FROM public.user_posts
   WHERE user_id = _caller
     AND activity_id = p_activity_id
     AND deleted = false;

  IF _post_id IS NOT NULL THEN
    UPDATE public.user_posts
       SET caption = COALESCE(p_caption, caption),
           visibility = COALESCE(p_visibility, visibility),
           hr_zone_data = COALESCE(
             p_hr_zone_data,
             _activity_hr_zone_data,
             hr_zone_data
           ),
           post_date = _a_date,
           updated_at = now()
     WHERE id = _post_id;
    RETURN _post_id;
  END IF;

  INSERT INTO public.user_posts (
    user_id,
    post_date,
    post_type,
    activity_id,
    caption,
    visibility,
    hr_zone_data
  )
  VALUES (
    _caller,
    _a_date,
    'activity',
    p_activity_id,
    p_caption,
    p_visibility,
    COALESCE(p_hr_zone_data, _activity_hr_zone_data)
  )
  RETURNING id INTO _post_id;

  RETURN _post_id;
END;
$$;


ALTER FUNCTION "public"."create_activity_post"("p_activity_id" bigint, "p_caption" "text", "p_visibility" "text", "p_hr_zone_data" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."create_arena_event"("p_title" "text", "p_description" "text", "p_world_id" "text", "p_route_projection" "jsonb", "p_scheduled_start_at" timestamp with time zone, "p_registration_open_at" timestamp with time zone DEFAULT NULL::timestamp with time zone, "p_lobby_open_at" timestamp with time zone DEFAULT NULL::timestamp with time zone, "p_visibility" "text" DEFAULT 'private'::"text", "p_supported_device_roles" "text"[] DEFAULT ARRAY['bike'::"text", 'treadmill'::"text", 'spectator'::"text"], "p_max_participants" integer DEFAULT NULL::integer, "p_max_spectators" integer DEFAULT NULL::integer, "p_waves" "jsonb" DEFAULT '[]'::"jsonb", "p_metadata" "jsonb" DEFAULT '{}'::"jsonb") RETURNS TABLE("event_id" "uuid", "wave_count" integer)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_title text := left(coalesce(nullif(btrim(p_title), ''), 'Saker Arena Event'), 120);
  safe_world_id text := lower(coalesce(nullif(btrim(p_world_id), ''), 'saker_city_loop'));
  safe_visibility text := lower(coalesce(nullif(btrim(p_visibility), ''), 'private'));
  safe_route_projection jsonb := case
    when jsonb_typeof(coalesce(p_route_projection, '{}'::jsonb)) = 'object' then coalesce(p_route_projection, '{}'::jsonb)
    else '{}'::jsonb
  end;
  safe_metadata jsonb := case
    when jsonb_typeof(coalesce(p_metadata, '{}'::jsonb)) = 'object' then coalesce(p_metadata, '{}'::jsonb)
    else '{}'::jsonb
  end;
  safe_waves jsonb := case
    when jsonb_typeof(coalesce(p_waves, '[]'::jsonb)) = 'array' then coalesce(p_waves, '[]'::jsonb)
    else '[]'::jsonb
  end;
  safe_roles text[] := coalesce(p_supported_device_roles, array['bike', 'treadmill', 'spectator']);
  next_event_id uuid;
  next_invite_code text := null;
  wave jsonb;
  wave_index integer := 0;
  inserted_waves integer := 0;
begin
  if current_user_id is null or is_anonymous then
    raise exception 'Saker account required to create official events' using errcode = '42501';
  end if;

  if not public.arena_can_create_event(current_user_id) then
    raise exception 'official event host grant required' using errcode = '42501';
  end if;

  if safe_world_id !~ '^[a-z0-9_]{3,80}$' then
    raise exception 'invalid world id' using errcode = '22023';
  end if;

  if safe_visibility not in ('private', 'invite_code', 'friends', 'public_listed') then
    raise exception 'invalid event visibility' using errcode = '22023';
  end if;

  if array_length(safe_roles, 1) is null
    or not safe_roles <@ array['bike', 'treadmill', 'spectator'] then
    raise exception 'invalid supported device roles' using errcode = '22023';
  end if;

  if p_scheduled_start_at is null then
    raise exception 'scheduled start required' using errcode = '22023';
  end if;

  if safe_visibility = 'invite_code' then
    next_invite_code := public.generate_arena_invite_code();
  end if;

  insert into public.arena_events (
    owner_user_id,
    title,
    description,
    world_id,
    route_projection,
    scheduled_start_at,
    registration_open_at,
    lobby_open_at,
    visibility,
    supported_device_roles,
    max_participants,
    max_spectators,
    status,
    invite_code,
    metadata
  )
  values (
    current_user_id,
    safe_title,
    nullif(left(coalesce(p_description, ''), 2000), ''),
    safe_world_id,
    safe_route_projection,
    p_scheduled_start_at,
    p_registration_open_at,
    p_lobby_open_at,
    safe_visibility,
    safe_roles,
    p_max_participants,
    p_max_spectators,
    case
      when p_registration_open_at is null or p_registration_open_at <= now() then 'registration_open'
      else 'scheduled'
    end,
    next_invite_code,
    safe_metadata || jsonb_build_object('phase', 'arena-w4', 'source', 'browser')
  )
  returning id into next_event_id;

  for wave in select * from jsonb_array_elements(safe_waves)
  loop
    wave_index := wave_index + 1;

    insert into public.arena_event_waves (
      event_id,
      label,
      scheduled_start_at,
      target_distance_meters,
      participant_capacity,
      spectator_capacity,
      sort_order,
      metadata
    )
    values (
      next_event_id,
      left(coalesce(nullif(btrim(wave->>'label'), ''), 'Wave ' || wave_index::text), 80),
      coalesce(nullif(wave->>'scheduledStartAt', '')::timestamptz, p_scheduled_start_at),
      nullif(wave->>'targetDistanceMeters', '')::double precision,
      greatest(1, coalesce(nullif(wave->>'participantCapacity', '')::integer, p_max_participants, 50)),
      greatest(0, coalesce(nullif(wave->>'spectatorCapacity', '')::integer, p_max_spectators, 25)),
      coalesce(nullif(wave->>'sortOrder', '')::integer, wave_index - 1),
      case when jsonb_typeof(wave->'metadata') = 'object' then wave->'metadata' else '{}'::jsonb end
    );

    inserted_waves := inserted_waves + 1;
  end loop;

  if inserted_waves = 0 then
    insert into public.arena_event_waves (
      event_id,
      label,
      scheduled_start_at,
      target_distance_meters,
      participant_capacity,
      spectator_capacity,
      sort_order
    )
    values (
      next_event_id,
      'Wave 1',
      p_scheduled_start_at,
      nullif(safe_route_projection->>'projectedFinishDistanceMeters', '')::double precision,
      coalesce(p_max_participants, 50),
      coalesce(p_max_spectators, 25),
      0
    );

    inserted_waves := 1;
  end if;

  return query select next_event_id, inserted_waves;
end;
$_$;


ALTER FUNCTION "public"."create_arena_event"("p_title" "text", "p_description" "text", "p_world_id" "text", "p_route_projection" "jsonb", "p_scheduled_start_at" timestamp with time zone, "p_registration_open_at" timestamp with time zone, "p_lobby_open_at" timestamp with time zone, "p_visibility" "text", "p_supported_device_roles" "text"[], "p_max_participants" integer, "p_max_spectators" integer, "p_waves" "jsonb", "p_metadata" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."create_arena_room"("p_name" "text", "p_world_id" "text", "p_access" "text", "p_display_name" "text", "p_device_role" "text" DEFAULT 'none'::"text", "p_local_guest_id" "text" DEFAULT NULL::"text", "p_metadata" "jsonb" DEFAULT '{}'::"jsonb") RETURNS TABLE("room_id" "uuid", "room_code" "text", "room_name" "text", "participant_id" "uuid")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_access text := lower(coalesce(nullif(btrim(p_access), ''), 'code'));
  safe_device_role text := coalesce(nullif(p_device_role, ''), 'none');
  safe_display_name text := left(coalesce(nullif(btrim(p_display_name), ''), 'Saker Guest'), 80);
  safe_name text := left(coalesce(nullif(btrim(p_name), ''), 'Saker Arena Room'), 80);
  safe_world_id text := lower(coalesce(nullif(btrim(p_world_id), ''), 'saker_city_loop'));
  safe_local_guest_id text := nullif(left(coalesce(p_local_guest_id, ''), 128), '');
  safe_metadata jsonb := case
    when jsonb_typeof(coalesce(p_metadata, '{}'::jsonb)) = 'object' then coalesce(p_metadata, '{}'::jsonb)
    else '{}'::jsonb
  end;
  has_w2_metadata boolean;
  scheduled_start_at timestamptz;
  lobby_open_at timestamptz;
  initial_status text := 'active';
  room_visibility text;
  room_mode text;
  next_room public.arena_rooms%rowtype;
  next_participant_id uuid;
  next_room_code text;
  alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  attempt integer;
  character_index integer;
begin
  if current_user_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  perform public.cleanup_expired_arena_resumes();
  perform public.abandon_current_arena_participants(null);

  if safe_access not in ('public', 'friends', 'code') then
    raise exception 'invalid room access' using errcode = '22023';
  end if;

  if is_anonymous and safe_access <> 'code' then
    raise exception 'Saker account required for public and friends rooms' using errcode = '42501';
  end if;

  if safe_device_role = 'spectator' then
    safe_device_role := 'none';
  end if;

  if safe_device_role not in ('bike', 'treadmill', 'none') then
    raise exception 'invalid device role' using errcode = '22023';
  end if;

  if safe_world_id !~ '^[a-z0-9_]{3,80}$' then
    raise exception 'invalid world id' using errcode = '22023';
  end if;

  has_w2_metadata := (safe_metadata ? 'startPolicy')
    and (safe_metadata ? 'lateJoinPolicy')
    and (safe_metadata ? 'routeProjection');

  if has_w2_metadata then
    initial_status := 'staging';

    if jsonb_typeof(safe_metadata->'startPolicy') = 'object'
      and safe_metadata->'startPolicy'->>'type' = 'scheduled' then
      begin
        scheduled_start_at := nullif(safe_metadata->'startPolicy'->>'scheduledStartAt', '')::timestamptz;
        lobby_open_at := nullif(safe_metadata->'startPolicy'->>'lobbyOpenAt', '')::timestamptz;
      exception
        when others then
          raise exception 'invalid scheduled start policy' using errcode = '22023';
      end;

      if scheduled_start_at is null then
        raise exception 'scheduled start required' using errcode = '22023';
      end if;

      initial_status := case
        when lobby_open_at is not null and lobby_open_at > now() then 'draft'
        when scheduled_start_at > now() then 'lobby_open'
        else 'staging'
      end;
    end if;
  end if;

  room_visibility := case safe_access
    when 'public' then 'public'
    when 'friends' then 'private'
    else 'unlisted'
  end;
  room_mode := case safe_access
    when 'public' then 'public_room'
    else 'private_room'
  end;

  for attempt in 1..8 loop
    next_room_code := '';

    for character_index in 1..6 loop
      next_room_code := next_room_code
        || substr(alphabet, 1 + (get_byte(extensions.gen_random_bytes(1), 0) % length(alphabet)), 1);
    end loop;

    begin
      insert into public.arena_rooms (
        owner_user_id,
        room_code,
        name,
        visibility,
        status,
        world_id,
        room_mode,
        metadata
      )
      values (
        current_user_id,
        next_room_code,
        safe_name,
        room_visibility,
        initial_status,
        safe_world_id,
        room_mode,
        safe_metadata
          || jsonb_build_object(
            'phase', case when has_w2_metadata then 'arena-w2' else 'arena-entry-v1' end,
            'app', 'saker-connect',
            'worldId', safe_world_id,
            'roomMode', room_mode,
            'roomAccess', safe_access
          )
      )
      returning * into next_room;

      exit;
    exception
      when unique_violation then
        if attempt = 8 then
          raise;
        end if;
    end;
  end loop;

  insert into public.arena_room_participants (
    room_id,
    user_id,
    local_guest_id,
    display_name,
    role,
    device_role,
    joined_at,
    left_at,
    connection_status,
    last_seen_at,
    resume_expires_at,
    metadata
  )
  values (
    next_room.id,
    current_user_id,
    safe_local_guest_id,
    safe_display_name,
    'host',
    safe_device_role,
    now(),
    null,
    'active',
    now(),
    null,
    safe_metadata
      || jsonb_build_object(
        'phase', case when has_w2_metadata then 'arena-w2' else 'arena-entry-v1' end,
        'source', 'browser',
        'worldId', safe_world_id,
        'roomAccess', safe_access,
        'participantRoomStatus', 'ranked',
        'isUnranked', false
      )
  )
  returning id into next_participant_id;

  update public.arena_rooms
  set host_participant_id = next_participant_id
  where id = next_room.id
  returning * into next_room;

  return query
    select next_room.id, next_room.room_code, next_room.name, next_participant_id;
end;
$_$;


ALTER FUNCTION "public"."create_arena_room"("p_name" "text", "p_world_id" "text", "p_access" "text", "p_display_name" "text", "p_device_role" "text", "p_local_guest_id" "text", "p_metadata" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."create_user_profile_on_signup"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
declare
  safe_display_name text := left(
    coalesce(
      nullif(btrim(new.raw_user_meta_data ->> 'display_name'), ''),
      nullif(btrim(new.raw_user_meta_data ->> 'displayName'), ''),
      nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
      nullif(btrim(new.raw_user_meta_data ->> 'name'), '')
    ),
    80
  );
  requested_username text := lower(btrim(coalesce(new.raw_user_meta_data ->> 'username', '')));
  safe_username text := case
    when requested_username ~ '^[a-z0-9_]{3,24}$' then requested_username
    else null
  end;
begin
  insert into public.profiles (id, display_name, created_at)
  values (new.id, safe_display_name, now())
  on conflict (id) do update
    set display_name = excluded.display_name
  where nullif(btrim(public.profiles.display_name), '') is null
    and excluded.display_name is not null;

  if safe_username is not null and exists (
    select 1
    from public.user_profiles profile
    where lower(profile.username) = safe_username
      and profile.id <> new.id
  ) then
    raise exception 'that username is already taken.' using errcode = '23505';
  end if;

  begin
    insert into public.user_profiles (id, display_name, username)
    values (new.id, safe_display_name, safe_username)
    on conflict (id) do update
      set
        display_name = case
          when nullif(btrim(public.user_profiles.display_name), '') is null
            then excluded.display_name
          else public.user_profiles.display_name
        end,
        username = case
          when nullif(btrim(public.user_profiles.username), '') is null
            then excluded.username
          else public.user_profiles.username
        end,
        updated_at = now()
    where (
        nullif(btrim(public.user_profiles.display_name), '') is null
        and excluded.display_name is not null
      )
      or (
        nullif(btrim(public.user_profiles.username), '') is null
        and excluded.username is not null
      );
  exception
    when unique_violation then
      if safe_username is not null then
        raise exception 'that username is already taken.' using errcode = '23505';
      end if;

      raise;
  end;

  insert into public.user_settings (id, user_id, created_at, updated_at)
  values (new.id, new.id, now(), now())
  on conflict (user_id) do nothing;

  return new;
end;
$_$;


ALTER FUNCTION "public"."create_user_profile_on_signup"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."create_workout_post"("p_workout_id" integer, "p_caption" "text" DEFAULT NULL::"text", "p_visibility" "text" DEFAULT NULL::"text") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller    UUID := auth.uid();
  _post_id   UUID;
  _w_user_id UUID;
  _w_date    DATE;
  _muscle_volumes JSONB;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  -- Validate ownership
  SELECT user_id, (logged_at AT TIME ZONE 'UTC')::date
    INTO _w_user_id, _w_date
    FROM workouts
   WHERE id = p_workout_id;

  IF _w_user_id IS NULL THEN
    RAISE EXCEPTION 'Workout not found';
  END IF;
  IF _w_user_id != _caller THEN
    RAISE EXCEPTION 'Not your workout';
  END IF;

  -- Compute muscle volumes from workout exercises + sets
  -- For each exercise, resolve muscle data from exercises or user_exercises.
  -- Primary muscle → full volume. Secondary muscles → 50% volume each.
  WITH exercise_muscles AS (
    SELECT
      we.id AS we_id,
      COALESCE(e.primary_muscle, ue.primary_muscle, 'Full Body') AS primary_muscle,
      COALESCE(e.secondary_muscles, ue.secondary_muscles, ARRAY[]::text[]) AS secondary_muscles
    FROM workout_exercises we
    LEFT JOIN exercises e ON e.id = we.exercise_id
    LEFT JOIN user_exercises ue ON ue.id = we.user_exercise_id
    WHERE we.workout_id = p_workout_id
  ),
  set_volumes AS (
    SELECT
      em.primary_muscle,
      em.secondary_muscles,
      COALESCE(es.weight_kg, 0) * COALESCE(es.reps, 0) AS set_vol
    FROM exercise_muscles em
    JOIN exercise_sets es ON es.workout_exercise_id = em.we_id
  ),
  primary_agg AS (
    SELECT primary_muscle AS muscle, sum(set_vol) AS vol
    FROM set_volumes
    WHERE primary_muscle != ''
    GROUP BY primary_muscle
  ),
  secondary_exploded AS (
    SELECT unnest(secondary_muscles) AS muscle, set_vol * 0.5 AS vol
    FROM set_volumes
  ),
  secondary_agg AS (
    SELECT muscle, sum(vol) AS vol
    FROM secondary_exploded
    WHERE muscle != ''
    GROUP BY muscle
  ),
  combined AS (
    SELECT muscle, sum(vol) AS vol FROM (
      SELECT muscle, vol FROM primary_agg
      UNION ALL
      SELECT muscle, vol FROM secondary_agg
    ) sub
    GROUP BY muscle
  )
  SELECT COALESCE(
    jsonb_object_agg(muscle, round(vol::numeric, 1)),
    '{}'::jsonb
  ) INTO _muscle_volumes
  FROM combined
  WHERE vol > 0;

  -- Check if post already exists
  SELECT id INTO _post_id
    FROM user_posts
   WHERE user_id = _caller
     AND workout_id = p_workout_id
     AND deleted = false;

  IF _post_id IS NOT NULL THEN
    -- Update caption/visibility/muscle_volumes if provided
    UPDATE user_posts
       SET caption = COALESCE(p_caption, caption),
           visibility = COALESCE(p_visibility, visibility),
           muscle_volumes = _muscle_volumes,
           updated_at = now()
     WHERE id = _post_id;
    RETURN _post_id;
  END IF;

  -- Create new post
  INSERT INTO user_posts (user_id, post_date, post_type, workout_id, caption, visibility, muscle_volumes)
  VALUES (_caller, _w_date, 'workout', p_workout_id, p_caption, p_visibility, _muscle_volumes)
  RETURNING id INTO _post_id;

  RETURN _post_id;
END;
$$;


ALTER FUNCTION "public"."create_workout_post"("p_workout_id" integer, "p_caption" "text", "p_visibility" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."decline_friend_request"("request_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  delete from public.user_follows follows
  where follows.id = request_id
    and follows.following_id = current_user_id
    and follows.status = 'pending';
end;
$$;


ALTER FUNCTION "public"."decline_friend_request"("request_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."delete_account_owned_data"("p_user_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _report_ids UUID[] := '{}'::UUID[];
  _reassigned_event_instances INT := 0;
  _deleted_moderation_action_log INT := 0;
  _deleted_content_reports INT := 0;
  _deleted_fasting_sessions INT := 0;
  _deleted_recovery_sessions INT := 0;
  _deleted_planned_workouts INT := 0;
  _deleted_planned_recovery_sessions INT := 0;
  _deleted_training_programs INT := 0;
  _deleted_routines INT := 0;
  _deleted_workouts INT := 0;
  _deleted_food_logs INT := 0;
  _deleted_custom_foods INT := 0;
  _deleted_weight_logs INT := 0;
  _deleted_health_activities INT := 0;
  _deleted_user_exercises INT := 0;
  _deleted_user_settings INT := 0;
  _deleted_comment_likes INT := 0;
  _deleted_post_likes INT := 0;
  _deleted_post_comments INT := 0;
  _deleted_passport_linked_posts INT := 0;
  _deleted_user_posts INT := 0;
  _deleted_user_event_participations INT := 0;
  _deleted_event_instances INT := 0;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'user_id is required';
  END IF;

  PERFORM set_config('app.account_deletion', 'on', true);

  WITH shared_instances AS (
    SELECT
      ei.id,
      MIN(uep.user_id::TEXT)::UUID AS replacement_user_id
    FROM public.event_instances ei
    JOIN public.user_event_participations uep
      ON uep.event_instance_id = ei.id
    WHERE ei.created_by_user_id = p_user_id
      AND uep.user_id <> p_user_id
    GROUP BY ei.id
  )
  UPDATE public.event_instances ei
     SET created_by_user_id = shared_instances.replacement_user_id,
         updated_at = now()
    FROM shared_instances
   WHERE ei.id = shared_instances.id
     AND shared_instances.replacement_user_id IS NOT NULL;

  GET DIAGNOSTICS _reassigned_event_instances = ROW_COUNT;

  SELECT COALESCE(array_agg(cr.id), '{}'::UUID[])
    INTO _report_ids
    FROM public.content_reports cr
   WHERE cr.reporter_user_id = p_user_id
      OR cr.target_owner_user_id = p_user_id
      OR (cr.target_type = 'user_profile' AND cr.target_id = p_user_id);

  DELETE FROM public.moderation_action_log mal
   WHERE mal.report_id = ANY(_report_ids)
      OR mal.actor_user_id = p_user_id
      OR mal.target_owner_user_id = p_user_id
      OR (mal.target_type = 'user_profile' AND mal.target_id = p_user_id);

  GET DIAGNOSTICS _deleted_moderation_action_log = ROW_COUNT;

  DELETE FROM public.content_reports cr
   WHERE cr.reporter_user_id = p_user_id
      OR cr.target_owner_user_id = p_user_id
      OR (cr.target_type = 'user_profile' AND cr.target_id = p_user_id);

  GET DIAGNOSTICS _deleted_content_reports = ROW_COUNT;

  SELECT COUNT(*)
    INTO _deleted_passport_linked_posts
    FROM public.user_posts up
   WHERE up.user_id = p_user_id
     AND (
       up.post_type = 'passport'
       OR up.passport_entry_id IS NOT NULL
       OR COALESCE(up.passport_payload ->> 'participation_id', '') <> ''
     );

  DELETE FROM public.comment_likes cl
   WHERE cl.user_id = p_user_id
      OR EXISTS (
        SELECT 1
          FROM public.post_comments pc
         WHERE pc.id = cl.comment_id
           AND (
             pc.user_id = p_user_id
             OR EXISTS (
               SELECT 1
                 FROM public.user_posts up
                WHERE up.id = pc.post_id
                  AND up.user_id = p_user_id
             )
           )
      );

  GET DIAGNOSTICS _deleted_comment_likes = ROW_COUNT;

  DELETE FROM public.post_likes pl
   WHERE pl.user_id = p_user_id
      OR EXISTS (
        SELECT 1
          FROM public.user_posts up
         WHERE up.id = pl.post_id
           AND up.user_id = p_user_id
      );

  GET DIAGNOSTICS _deleted_post_likes = ROW_COUNT;

  DELETE FROM public.post_comments pc
   WHERE pc.user_id = p_user_id
      OR EXISTS (
        SELECT 1
          FROM public.user_posts up
         WHERE up.id = pc.post_id
           AND up.user_id = p_user_id
      );

  GET DIAGNOSTICS _deleted_post_comments = ROW_COUNT;

  DELETE FROM public.user_posts up
   WHERE up.user_id = p_user_id;

  GET DIAGNOSTICS _deleted_user_posts = ROW_COUNT;

  DELETE FROM public.fasting_sessions
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_fasting_sessions = ROW_COUNT;

  DELETE FROM public.recovery_sessions
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_recovery_sessions = ROW_COUNT;

  DELETE FROM public.planned_workouts
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_planned_workouts = ROW_COUNT;

  DELETE FROM public.planned_recovery_sessions
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_planned_recovery_sessions = ROW_COUNT;

  DELETE FROM public.training_programs
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_training_programs = ROW_COUNT;

  DELETE FROM public.routines
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_routines = ROW_COUNT;

  DELETE FROM public.workouts
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_workouts = ROW_COUNT;

  DELETE FROM public.food_logs
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_food_logs = ROW_COUNT;

  DELETE FROM public.custom_foods
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_custom_foods = ROW_COUNT;

  DELETE FROM public.weight_logs
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_weight_logs = ROW_COUNT;

  DELETE FROM public.health_activities
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_health_activities = ROW_COUNT;

  DELETE FROM public.user_exercises
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_user_exercises = ROW_COUNT;

  DELETE FROM public.user_settings
   WHERE id = p_user_id;

  GET DIAGNOSTICS _deleted_user_settings = ROW_COUNT;

  DELETE FROM public.user_event_participations
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_user_event_participations = ROW_COUNT;

  DELETE FROM public.event_instances
   WHERE created_by_user_id = p_user_id;

  GET DIAGNOSTICS _deleted_event_instances = ROW_COUNT;

  RETURN jsonb_build_object(
    'shared_event_instances_reassigned', _reassigned_event_instances,
    'explicitly_deleted', jsonb_build_object(
      'moderation_action_log', _deleted_moderation_action_log,
      'content_reports', _deleted_content_reports,
      'comment_likes', _deleted_comment_likes,
      'post_likes', _deleted_post_likes,
      'post_comments', _deleted_post_comments,
      'passport_linked_posts', _deleted_passport_linked_posts,
      'user_posts', _deleted_user_posts,
      'fasting_sessions', _deleted_fasting_sessions,
      'recovery_sessions', _deleted_recovery_sessions,
      'planned_workouts', _deleted_planned_workouts,
      'planned_recovery_sessions', _deleted_planned_recovery_sessions,
      'training_programs', _deleted_training_programs,
      'routines', _deleted_routines,
      'workouts', _deleted_workouts,
      'food_logs', _deleted_food_logs,
      'custom_foods', _deleted_custom_foods,
      'weight_logs', _deleted_weight_logs,
      'health_activities', _deleted_health_activities,
      'user_exercises', _deleted_user_exercises,
      'user_settings', _deleted_user_settings,
      'user_event_participations', _deleted_user_event_participations,
      'event_instances', _deleted_event_instances
    ),
    'auth_cascade_expected', jsonb_build_array(
      'equipment_brands',
      'garmin_credentials',
      'health_daily_summaries',
      'notifications',
      'nutrition_checkins',
      'nutrition_goal_plans',
      'nutrition_goal_preferences',
      'nutrition_goal_targets',
      'recipes',
      'social_account_moderation',
      'tdee_excluded_days',
      'tdee_history',
      'user_blocks',
      'user_follows',
      'user_profiles',
      'water_logs'
    )
  );
END;
$$;


ALTER FUNCTION "public"."delete_account_owned_data"("p_user_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."delete_comment"("target_comment_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  DELETE FROM post_comments
  WHERE id = target_comment_id
    AND user_id = auth.uid();
END;
$$;


ALTER FUNCTION "public"."delete_comment"("target_comment_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."delete_completed_fast"("p_session_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _row public.fasting_sessions%ROWTYPE;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT *
    INTO _row
    FROM public.fasting_sessions fs
   WHERE fs.id = p_session_id
     AND fs.user_id = _caller
   LIMIT 1;

  IF _row.id IS NULL THEN
    RAISE EXCEPTION 'Fasting session not found.';
  END IF;

  IF _row.end_time IS NULL THEN
    RAISE EXCEPTION 'Active fasts must be canceled instead of deleted.';
  END IF;

  DELETE FROM public.fasting_sessions
   WHERE id = _row.id;

  RETURN to_jsonb(_row);
END;
$$;


ALTER FUNCTION "public"."delete_completed_fast"("p_session_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."delete_post"("target_post_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  UPDATE user_posts
     SET deleted = true,
         updated_at = now()
   WHERE id = target_post_id
     AND user_id = auth.uid();
END;
$$;


ALTER FUNCTION "public"."delete_post"("target_post_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."delete_recovery_session"("p_recovery_session_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _deleted public.recovery_sessions%ROWTYPE;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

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
$$;


ALTER FUNCTION "public"."delete_recovery_session"("p_recovery_session_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."demo_activity"() RETURNS bigint
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _activity_id BIGINT;
  _start TIMESTAMPTZ;
  _ext_id TEXT;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  _start := now() - interval '35 minutes';
  _ext_id := 'demo_running_' || extract(epoch from now())::text;

  INSERT INTO health_activities (
    user_id, external_id, activity_type, name,
    start_time, duration_seconds, distance_m,
    calories, avg_hr, max_hr, source
  )
  VALUES (
    _caller, _ext_id, 'running', 'Demo Run',
    _start, 1860, 5200,
    420, 152, 178, 'demo'
  )
  RETURNING id INTO _activity_id;

  RETURN _activity_id;
END;
$$;


ALTER FUNCTION "public"."demo_activity"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."dismiss_report"("p_report_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _actor UUID := public._assert_moderation_actor_user_id(p_actor_user_id);
  _note TEXT := public._normalize_moderation_note(p_reviewer_note, false);
  _report public.content_reports%ROWTYPE;
BEGIN
  SELECT *
    INTO _report
    FROM public.content_reports cr
   WHERE cr.id = p_report_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Report not found';
  END IF;

  UPDATE public.content_reports
     SET status = 'resolved',
         reviewer_user_id = _actor,
         reviewer_note = _note,
         resolution_code = 'dismissed',
         resolved_at = now()
   WHERE id = p_report_id
  RETURNING * INTO _report;

  PERFORM public._insert_moderation_action_log(
    _report.id,
    _actor,
    'moderator',
    'report_dismissed',
    _report.target_type,
    _report.target_id,
    _report.target_owner_user_id,
    jsonb_build_object(
      'reviewer_note', _note,
      'resolution_code', 'dismissed'
    )
  );

  RETURN jsonb_build_object(
    'report_id', _report.id,
    'status', _report.status,
    'resolution_code', _report.resolution_code,
    'resolved_at', _report.resolved_at
  );
END;
$$;


ALTER FUNCTION "public"."dismiss_report"("p_report_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."end_fast"("p_end_time" timestamp with time zone DEFAULT NULL::timestamp with time zone, "p_reason" "text" DEFAULT 'manual'::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _target_end TIMESTAMPTZ := COALESCE(p_end_time, now());
  _row public.fasting_sessions%ROWTYPE;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF p_reason IS NULL OR p_reason NOT IN ('manual', 'food_log', 'health_sync') THEN
    RAISE EXCEPTION 'Invalid fasting end reason.';
  END IF;

  SELECT *
    INTO _row
    FROM public.fasting_sessions fs
   WHERE fs.user_id = _caller
     AND fs.end_time IS NULL
   ORDER BY fs.start_time DESC
   LIMIT 1;

  IF _row.id IS NULL THEN
    RETURN NULL;
  END IF;

  IF _target_end <= _row.start_time THEN
    RAISE EXCEPTION 'Fast end time must be after the start time.';
  END IF;

  UPDATE public.fasting_sessions
     SET end_time = _target_end,
         ended_reason = p_reason,
         ended_by_food_log_id = CASE
           WHEN p_reason = 'food_log' THEN ended_by_food_log_id
           ELSE NULL
         END,
         updated_at = now()
   WHERE id = _row.id
   RETURNING * INTO _row;

  RETURN to_jsonb(_row);
END;
$$;


ALTER FUNCTION "public"."end_fast"("p_end_time" timestamp with time zone, "p_reason" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."enforce_checkin_ownership"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.nutrition_goal_plans
    WHERE id = NEW.plan_id AND user_id = NEW.user_id
  ) THEN
    RAISE EXCEPTION 'plan_id % does not belong to user', NEW.plan_id;
  END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."enforce_checkin_ownership"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."enforce_nutrition_target_ownership"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.nutrition_goal_plans
    WHERE id = NEW.plan_id AND user_id = NEW.user_id
  ) THEN
    RAISE EXCEPTION 'plan_id % does not belong to user', NEW.plan_id;
  END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."enforce_nutrition_target_ownership"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."enforce_username_cooldown"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  -- Only fire when username actually changes
  IF NEW.username IS DISTINCT FROM OLD.username THEN
    -- Allow setting username for the first time (OLD.username IS NULL)
    IF OLD.username IS NOT NULL THEN
      -- Enforce 30-day cooldown
      IF OLD.last_username_change IS NOT NULL
         AND OLD.last_username_change > now() - interval '30 days' THEN
        RAISE EXCEPTION 'Username can only be changed once every 30 days. Next change available after %',
          (OLD.last_username_change + interval '30 days')::date;
      END IF;
    END IF;
    -- Stamp the change time
    NEW.last_username_change := now();
  END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."enforce_username_cooldown"() OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."arena_event_waves" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "event_id" "uuid" NOT NULL,
    "label" "text" DEFAULT 'Wave 1'::"text" NOT NULL,
    "scheduled_start_at" timestamp with time zone NOT NULL,
    "target_distance_meters" double precision,
    "participant_capacity" integer DEFAULT 50 NOT NULL,
    "spectator_capacity" integer DEFAULT 25 NOT NULL,
    "room_id" "uuid",
    "sort_order" integer DEFAULT 0 NOT NULL,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "route_projection" "jsonb",
    "distance_meters" integer,
    CONSTRAINT "arena_event_waves_capacity_check" CHECK (((("participant_capacity" >= 1) AND ("participant_capacity" <= 10000)) AND (("spectator_capacity" >= 0) AND ("spectator_capacity" <= 100000)))),
    CONSTRAINT "arena_event_waves_capacity_chk" CHECK ((("participant_capacity" > 0) AND ("spectator_capacity" >= 0))),
    CONSTRAINT "arena_event_waves_distance_check" CHECK ((("distance_meters" IS NULL) OR (("distance_meters" >= 1) AND ("distance_meters" <= 1000000)))),
    CONSTRAINT "arena_event_waves_distance_chk" CHECK ((("target_distance_meters" IS NULL) OR ("target_distance_meters" > (0)::double precision))),
    CONSTRAINT "arena_event_waves_label_chk" CHECK ((("char_length"("btrim"("label")) >= 1) AND ("char_length"("btrim"("label")) <= 80))),
    CONSTRAINT "arena_event_waves_metadata_object_chk" CHECK (("jsonb_typeof"("metadata") = 'object'::"text")),
    CONSTRAINT "arena_event_waves_route_projection_object_check" CHECK ((("route_projection" IS NULL) OR ("jsonb_typeof"("route_projection") = 'object'::"text")))
);


ALTER TABLE "public"."arena_event_waves" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."ensure_arena_event_wave_room"("p_event_id" "uuid", "p_wave_id" "uuid") RETURNS "public"."arena_event_waves"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  target_event public.arena_events%rowtype;
  target_wave public.arena_event_waves%rowtype;
  next_room public.arena_rooms%rowtype;
  next_room_code text;
  alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  attempt integer;
  character_index integer;
  target_distance double precision;
  room_visibility text;
begin
  select *
  into target_event
  from public.arena_events event
  where event.id = p_event_id
  for update;

  select *
  into target_wave
  from public.arena_event_waves wave
  where wave.id = p_wave_id
    and wave.event_id = p_event_id
  for update;

  if target_event.id is null or target_wave.id is null then
    raise exception 'event wave not found' using errcode = 'P0002';
  end if;

  if target_wave.room_id is not null then
    select *
    into next_room
    from public.arena_rooms room
    where room.id = target_wave.room_id
      and room.status not in ('ended', 'cancelled');

    if next_room.id is not null then
      return target_wave;
    end if;
  end if;

  target_distance := coalesce(
    target_wave.target_distance_meters,
    nullif(target_event.route_projection->>'projectedFinishDistanceMeters', '')::double precision,
    nullif(target_event.route_projection->>'targetDistanceMeters', '')::double precision
  );
  room_visibility := case
    when target_event.visibility = 'public_listed' then 'public'
    when target_event.visibility = 'friends' then 'private'
    else 'unlisted'
  end;

  for attempt in 1..12 loop
    next_room_code := '';

    for character_index in 1..6 loop
      next_room_code := next_room_code || substr(
        alphabet,
        1 + floor(random() * length(alphabet))::integer,
        1
      );
    end loop;

    begin
      insert into public.arena_rooms (
        owner_user_id,
        room_code,
        name,
        visibility,
        status,
        world_id,
        room_mode,
        metadata
      )
      values (
        target_event.owner_user_id,
        next_room_code,
        left(target_event.title || ' / ' || target_wave.label, 80),
        room_visibility,
        'active',
        target_event.world_id,
        'event_preview',
        jsonb_build_object(
          'phase', 'arena-w4-official-event',
          'schemaVersion', 1,
          'sessionMode', 'race_event',
          'eventId', target_event.id,
          'waveId', target_wave.id,
          'eventTitle', target_event.title,
          'eventVisibility', target_event.visibility,
          'officialEvent', true,
          'routeProjection', target_event.route_projection || jsonb_build_object('eventId', target_event.id),
          'startPolicy', jsonb_build_object(
            'type', 'scheduled',
            'scheduledStartAt', target_wave.scheduled_start_at,
            'lobbyOpenAt', coalesce(target_event.lobby_open_at, target_event.registration_open_at),
            'startLineLockSeconds', 30
          ),
          'lateJoinPolicy', 'allow_spectate_only',
          'completionPolicy', 'auto_end_after_all_done',
          'targetDistanceMeters', target_distance,
          'finishDistanceMeters', target_distance,
          'scheduledStartAt', target_wave.scheduled_start_at,
          'scheduledStartAtMs', floor(extract(epoch from target_wave.scheduled_start_at) * 1000),
          'eventScheduledStartAt', target_wave.scheduled_start_at,
          'eventScheduledStartAtMs', floor(extract(epoch from target_wave.scheduled_start_at) * 1000),
          'maxActiveParticipants', target_wave.participant_capacity,
          'maxSpectators', target_wave.spectator_capacity,
          'spectatorsAllowed', 'spectator' = any(target_event.supported_device_roles),
          'createdFrom', 'arena_lobby'
        )
      )
      returning * into next_room;

      exit;
    exception
      when unique_violation then
        next_room.id := null;
    end;
  end loop;

  if next_room.id is null then
    raise exception 'could not create event room' using errcode = '23505';
  end if;

  update public.arena_event_waves wave
  set room_id = next_room.id,
      updated_at = now(),
      metadata = wave.metadata || jsonb_build_object('roomId', next_room.id)
  where wave.id = target_wave.id
  returning * into target_wave;

  return target_wave;
end;
$$;


ALTER FUNCTION "public"."ensure_arena_event_wave_room"("p_event_id" "uuid", "p_wave_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."ensure_post"("target_date" "date") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _post_id UUID;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  -- Try to find existing daily post
  SELECT id INTO _post_id
    FROM user_posts
   WHERE user_id = _caller
     AND post_date = target_date
     AND post_type = 'daily'
     AND deleted = false;

  IF _post_id IS NOT NULL THEN
    RETURN _post_id;
  END IF;

  -- Insert new daily post
  INSERT INTO user_posts (user_id, post_date, post_type)
  VALUES (_caller, target_date, 'daily')
  ON CONFLICT (user_id, post_date) WHERE post_type = 'daily' AND deleted = false
  DO NOTHING;

  SELECT id INTO _post_id
    FROM user_posts
   WHERE user_id = _caller
     AND post_date = target_date
     AND post_type = 'daily'
     AND deleted = false;

  RETURN _post_id;
END;
$$;


ALTER FUNCTION "public"."ensure_post"("target_date" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."ensure_recap_post_if_enabled"("target_date" "date") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _enabled BOOLEAN := false;
  _server_today DATE := (now() AT TIME ZONE 'UTC')::date;
  _post_id UUID;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF target_date IS NULL THEN
    RAISE EXCEPTION 'target_date is required';
  END IF;

  -- Client-local yesterday can be one date ahead/behind UTC near the date line,
  -- but auto recap creation should never reach arbitrarily far back or forward.
  IF target_date < (_server_today - 7) OR target_date > (_server_today + 1) THEN
    RAISE EXCEPTION 'target_date is outside the allowed recap window';
  END IF;

  SELECT COALESCE(us.daily_recap_post_enabled, false)
    INTO _enabled
    FROM public.user_settings us
   WHERE us.id = _caller;

  IF NOT _enabled THEN
    RETURN NULL;
  END IF;

  _post_id := public.ensure_post(target_date);
  RETURN _post_id;
END;
$$;


ALTER FUNCTION "public"."ensure_recap_post_if_enabled"("target_date" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."ensure_yesterday_post_if_enabled"() RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _timezone TEXT := 'UTC';
  _target_date DATE;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT COALESCE(NULLIF(up.timezone, ''), 'UTC')
    INTO _timezone
    FROM public.user_profiles up
   WHERE up.id = _caller;

  _target_date := ((now() AT TIME ZONE _timezone)::date - 1);
  RETURN public.ensure_recap_post_if_enabled(_target_date);
END;
$$;


ALTER FUNCTION "public"."ensure_yesterday_post_if_enabled"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."event_instance_rate_limit"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _hour_count  INT;
  _day_count   INT;
BEGIN
  NEW.name := btrim(NEW.name);
  NEW.location_string := NULLIF(btrim(NEW.location_string), '');

  IF auth.role() = 'authenticated' THEN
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

  IF _hour_count >= 3 THEN
    RAISE EXCEPTION 'Rate limit exceeded: max 3 event instances per hour';
  END IF;

  SELECT count(*)
    INTO _day_count
    FROM public.event_instances
   WHERE created_by_user_id = NEW.created_by_user_id
     AND created_at > now() - interval '1 day';

  IF _day_count >= 10 THEN
    RAISE EXCEPTION 'Rate limit exceeded: max 10 event instances per day';
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."event_instance_rate_limit"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."exercises_search_refresh"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
DECLARE aliases_txt text;
  DECLARE slug_tokens text;
BEGIN
  aliases_txt := COALESCE(array_to_string(NEW.search_aliases, ' '), '');
  slug_tokens := replace(COALESCE(NEW.slug, ''), '-', ' ');
  NEW.search_text := trim(lower(
    COALESCE(NEW.canonical_name,'') || ' ' ||
    COALESCE(NEW.variation,'') || ' ' ||
    COALESCE(NEW.equipment,'') || ' ' ||
    COALESCE(NEW.primary_muscle,'') || ' ' ||
    slug_tokens || ' ' ||
    aliases_txt
  ));
  NEW.search_tsv := to_tsvector('simple', unaccent(NEW.search_text));
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."exercises_search_refresh"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fail_account_deletion_request"("p_user_id" "uuid", "p_failure_reason" "text", "p_result_summary" "jsonb" DEFAULT '{}'::"jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _failure_reason TEXT := NULLIF(btrim(p_failure_reason), '');
  _result_summary JSONB := COALESCE(p_result_summary, '{}'::jsonb);
  _row public.account_deletion_requests%ROWTYPE;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'user_id is required';
  END IF;

  IF _failure_reason IS NULL THEN
    RAISE EXCEPTION 'failure_reason is required';
  END IF;

  IF jsonb_typeof(_result_summary) <> 'object' THEN
    RAISE EXCEPTION 'result_summary must be a JSON object';
  END IF;

  INSERT INTO public.account_deletion_requests (
    user_id,
    requested_via,
    status,
    failure_reason,
    idempotency_key,
    attempt_count,
    request_metadata,
    result_summary,
    completed_at
  ) VALUES (
    p_user_id,
    'edge_function',
    'failed',
    _failure_reason,
    NULL,
    1,
    '{}'::jsonb,
    _result_summary,
    NULL
  )
  ON CONFLICT (user_id) DO UPDATE
    SET status = 'failed',
        failure_reason = EXCLUDED.failure_reason,
        result_summary = EXCLUDED.result_summary,
        completed_at = NULL
  RETURNING *
  INTO _row;

  RETURN jsonb_build_object(
    'request_id', _row.id,
    'user_id', _row.user_id,
    'status', _row.status,
    'attempt_count', _row.attempt_count
  );
END;
$$;


ALTER FUNCTION "public"."fail_account_deletion_request"("p_user_id" "uuid", "p_failure_reason" "text", "p_result_summary" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."find_or_create_event_instance"("p_official_event_id" "uuid" DEFAULT NULL::"uuid", "p_name" "text" DEFAULT NULL::"text", "p_date" "date" DEFAULT NULL::"date", "p_sport_key" "text" DEFAULT NULL::"text", "p_location" "text" DEFAULT NULL::"text", "p_canonical_distance" numeric DEFAULT NULL::numeric, "p_start_at_utc" timestamp with time zone DEFAULT NULL::timestamp with time zone, "p_timezone_name" "text" DEFAULT NULL::"text", "p_latitude" double precision DEFAULT NULL::double precision, "p_longitude" double precision DEFAULT NULL::double precision) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _existing RECORD;
  _new_row RECORD;
  _oe RECORD;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF p_official_event_id IS NOT NULL THEN
    SELECT *
      INTO _oe
      FROM public.official_events
     WHERE id = p_official_event_id
       AND COALESCE(is_published, false);

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Official event not found';
    END IF;

    SELECT *
      INTO _existing
      FROM public.event_instances
     WHERE official_event_id = p_official_event_id
       AND date = _oe.date;

    IF FOUND THEN
      RETURN to_jsonb(_existing);
    END IF;

    INSERT INTO public.event_instances (
      official_event_id,
      name,
      date,
      sport_key,
      location_string,
      created_by_user_id,
      canonical_distance_meters,
      start_at_utc,
      timezone_name,
      latitude,
      longitude
    ) VALUES (
      p_official_event_id,
      _oe.name,
      _oe.date,
      _oe.sport_key,
      _oe.location,
      _caller,
      _oe.canonical_distance_meters,
      _oe.start_at_utc,
      _oe.timezone_name,
      _oe.latitude,
      _oe.longitude
    )
    RETURNING * INTO _new_row;

    RETURN to_jsonb(_new_row);
  END IF;

  IF p_name IS NULL OR btrim(p_name) = '' THEN
    RAISE EXCEPTION 'event name is required for custom events';
  END IF;
  IF p_date IS NULL THEN
    RAISE EXCEPTION 'event date is required for custom events';
  END IF;
  IF p_sport_key IS NULL OR btrim(p_sport_key) = '' THEN
    RAISE EXCEPTION 'sport_key is required for custom events';
  END IF;

  SELECT *
    INTO _existing
    FROM public.event_instances
   WHERE created_by_user_id = _caller
     AND date = p_date
     AND sport_key = p_sport_key
     AND official_event_id IS NULL
     AND similarity(name, btrim(p_name)) > 0.8
   ORDER BY created_at DESC
   LIMIT 1;

  IF FOUND THEN
    RETURN to_jsonb(_existing);
  END IF;

  INSERT INTO public.event_instances (
    official_event_id,
    name,
    date,
    sport_key,
    location_string,
    created_by_user_id,
    is_unlisted,
    canonical_distance_meters,
    start_at_utc,
    timezone_name,
    latitude,
    longitude
  ) VALUES (
    NULL,
    btrim(p_name),
    p_date,
    p_sport_key,
    NULLIF(btrim(p_location), ''),
    _caller,
    true,
    p_canonical_distance,
    p_start_at_utc,
    NULLIF(btrim(p_timezone_name), ''),
    p_latitude,
    p_longitude
  )
  RETURNING * INTO _new_row;

  RETURN to_jsonb(_new_row);
END;
$$;


ALTER FUNCTION "public"."find_or_create_event_instance"("p_official_event_id" "uuid", "p_name" "text", "p_date" "date", "p_sport_key" "text", "p_location" "text", "p_canonical_distance" numeric, "p_start_at_utc" timestamp with time zone, "p_timezone_name" "text", "p_latitude" double precision, "p_longitude" double precision) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."flag_food_item"("p_barcode" "text", "p_reason" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _weight INT;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  -- Validate barcode exists
  IF NOT EXISTS (SELECT 1 FROM food_cache WHERE barcode = p_barcode) THEN
    RAISE EXCEPTION 'Food not found in global cache';
  END IF;

  -- Compute flag weight based on account reputation
  _weight := _compute_flag_weight(_caller);

  -- Insert flag (unique per user+barcode enforced by constraint)
  INSERT INTO food_cache_flags (barcode, user_id, reason, flag_weight)
  VALUES (p_barcode, _caller, p_reason, _weight)
  ON CONFLICT (barcode, user_id) DO NOTHING;
END;
$$;


ALTER FUNCTION "public"."flag_food_item"("p_barcode" "text", "p_reason" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."flag_incorrect_macros"("p_barcode" "text") RETURNS "text"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _barcode TEXT := nullif(trim(p_barcode), '');
  _rows_inserted INT := 0;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF _barcode IS NULL THEN
    RAISE EXCEPTION 'Barcode is required';
  END IF;

  INSERT INTO public.food_flags (barcode, user_id, reason)
  VALUES (_barcode, _caller, 'incorrect_macros')
  ON CONFLICT (barcode, user_id) DO NOTHING;

  GET DIAGNOSTICS _rows_inserted = ROW_COUNT;

  IF _rows_inserted > 0 THEN
    RETURN 'inserted';
  END IF;

  RETURN 'already_flagged';
END;
$$;


ALTER FUNCTION "public"."flag_incorrect_macros"("p_barcode" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."follow_user"("target_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller  UUID := auth.uid();
  _target  RECORD;
  _status  TEXT;
  _row     RECORD;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF _caller = target_id THEN
    RAISE EXCEPTION 'Cannot follow yourself';
  END IF;

  PERFORM public._assert_social_account_not_suspended(_caller);

  IF public._is_user_socially_suspended(target_id) THEN
    RAISE EXCEPTION 'Action not allowed';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_blocks
    WHERE (blocker_id = _caller AND blocked_id = target_id)
       OR (blocker_id = target_id AND blocked_id = _caller)
  ) THEN
    RAISE EXCEPTION 'Action not allowed';
  END IF;

  SELECT is_public INTO _target
    FROM public.user_profiles WHERE id = target_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'User not found';
  END IF;

  _status := CASE WHEN _target.is_public THEN 'accepted' ELSE 'pending' END;

  INSERT INTO public.user_follows (follower_id, following_id, status)
  VALUES (_caller, target_id, _status)
  ON CONFLICT ON CONSTRAINT uf_unique DO NOTHING
  RETURNING * INTO _row;

  IF _row.id IS NULL THEN
    SELECT * INTO _row FROM public.user_follows
    WHERE follower_id = _caller AND following_id = target_id;
  END IF;

  RETURN jsonb_build_object(
    'id', _row.id,
    'follower_id', _row.follower_id,
    'following_id', _row.following_id,
    'status', _row.status,
    'created_at', _row.created_at
  );
END;
$$;


ALTER FUNCTION "public"."follow_user"("target_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."generate_arena_invite_code"() RETURNS "text"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  next_code text;
  character_index integer;
  attempt integer;
begin
  for attempt in 1..12 loop
    next_code := '';

    for character_index in 1..8 loop
      next_code := next_code || substr(
        alphabet,
        1 + floor(random() * length(alphabet))::integer,
        1
      );
    end loop;

    if not exists (
      select 1 from public.arena_events event where event.invite_code = next_code
    ) then
      return next_code;
    end if;
  end loop;

  raise exception 'could not generate event invite code' using errcode = '23505';
end;
$$;


ALTER FUNCTION "public"."generate_arena_invite_code"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_active_fast"() RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _result JSONB;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT to_jsonb(fs)
    INTO _result
    FROM public.fasting_sessions fs
   WHERE fs.user_id = _caller
     AND fs.end_time IS NULL
   ORDER BY fs.start_time DESC
   LIMIT 1;

  RETURN _result;
END;
$$;


ALTER FUNCTION "public"."get_active_fast"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_arena_event"("p_event_id" "uuid", "p_invite_code" "text" DEFAULT NULL::"text") RETURNS TABLE("id" "uuid", "owner_user_id" "uuid", "title" "text", "description" "text", "world_id" "text", "route_projection" "jsonb", "scheduled_start_at" timestamp with time zone, "registration_open_at" timestamp with time zone, "lobby_open_at" timestamp with time zone, "visibility" "text", "supported_device_roles" "text"[], "max_participants" integer, "max_spectators" integer, "status" "text", "metadata" "jsonb", "created_at" timestamp with time zone, "updated_at" timestamp with time zone, "waves" "jsonb", "participant_count" integer, "spectator_count" integer, "results" "jsonb")
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if not public.arena_can_read_event(p_event_id, p_invite_code) then
    return;
  end if;

  return query
    select
      event.id,
      event.owner_user_id,
      event.title,
      event.description,
      event.world_id,
      event.route_projection,
      event.scheduled_start_at,
      event.registration_open_at,
      event.lobby_open_at,
      event.visibility,
      event.supported_device_roles,
      event.max_participants,
      event.max_spectators,
      event.status,
      event.metadata,
      event.created_at,
      event.updated_at,
      coalesce(
        (
          select jsonb_agg(
            jsonb_build_object(
              'id', wave.id,
              'event_id', wave.event_id,
              'label', wave.label,
              'scheduled_start_at', wave.scheduled_start_at,
              'target_distance_meters', wave.target_distance_meters,
              'participant_capacity', wave.participant_capacity,
              'spectator_capacity', wave.spectator_capacity,
              'sort_order', wave.sort_order,
              'metadata', wave.metadata,
              'created_at', wave.created_at,
              'updated_at', wave.updated_at
            )
            order by wave.sort_order, wave.scheduled_start_at, wave.id
          )
          from public.arena_event_waves wave
          where wave.event_id = event.id
        ),
        '[]'::jsonb
      ) as waves,
      (
        select count(*)::integer
        from public.arena_event_entries entry
        where entry.event_id = event.id
          and entry.entry_role = 'participant'
          and entry.status not in ('left', 'cancelled')
      ) as participant_count,
      (
        select count(*)::integer
        from public.arena_event_entries entry
        where entry.event_id = event.id
          and entry.entry_role = 'spectator'
          and entry.status not in ('left', 'cancelled')
      ) as spectator_count,
      coalesce(
        (
          select jsonb_agg(
            jsonb_build_object(
              'id', result.id,
              'event_id', result.event_id,
              'wave_id', result.wave_id,
              'participant_id', result.participant_id,
              'entry_id', result.entry_id,
              'user_id', result.user_id,
              'world_id', result.world_id,
              'finish_time_ms', result.finish_time_ms,
              'rank', result.rank,
              'distance_meters', result.distance_meters,
              'status', result.status,
              'activity_summary_id', result.activity_summary_id,
              'session_summary_id', result.session_summary_id,
              'metadata', result.metadata,
              'recorded_at', result.recorded_at
            )
            order by result.wave_id, result.rank nulls last, result.recorded_at
          )
          from public.arena_event_results result
          where result.event_id = event.id
        ),
        '[]'::jsonb
      ) as results
    from public.arena_events event
    where event.id = p_event_id;
end;
$$;


ALTER FUNCTION "public"."get_arena_event"("p_event_id" "uuid", "p_invite_code" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_content_report_detail"("p_report_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _report public.content_reports%ROWTYPE;
  _result JSONB;
BEGIN
  PERFORM public._assert_content_report_admin_reader();

  SELECT *
    INTO _report
    FROM public.content_reports cr
   WHERE cr.id = p_report_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT jsonb_build_object(
    'report', jsonb_build_object(
      'id', _report.id,
      'reporter_user_id', _report.reporter_user_id,
      'status', _report.status,
      'target_type', _report.target_type,
      'target_id', _report.target_id,
      'target_owner_user_id', _report.target_owner_user_id,
      'reason', _report.reason,
      'reporter_note', _report.reporter_note,
      'target_preview_snapshot', _report.target_preview_snapshot,
      'reviewer_user_id', _report.reviewer_user_id,
      'reviewer_note', _report.reviewer_note,
      'resolution_code', _report.resolution_code,
      'resolved_at', _report.resolved_at,
      'created_at', _report.created_at,
      'updated_at', _report.updated_at
    ),
    'same_target_summary', (
      SELECT jsonb_build_object(
        'reporter_count', count(*)::BIGINT,
        'open_report_count', count(*) FILTER (WHERE cr.status IN ('open', 'under_review'))::BIGINT,
        'latest_same_target_report_at', max(cr.created_at),
        'reason_history', COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'report_id', cr.id,
              'reporter_user_id', cr.reporter_user_id,
              'reason', cr.reason,
              'reporter_note', cr.reporter_note,
              'status', cr.status,
              'created_at', cr.created_at
            )
            ORDER BY cr.created_at DESC, cr.id DESC
          ),
          '[]'::jsonb
        )
      )
      FROM public.content_reports cr
      WHERE cr.target_type = _report.target_type
        AND cr.target_id = _report.target_id
    ),
    'audit_log', (
      SELECT COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'id', mal.id,
            'report_id', mal.report_id,
            'actor_user_id', mal.actor_user_id,
            'actor_kind', mal.actor_kind,
            'event_type', mal.event_type,
            'target_type', mal.target_type,
            'target_id', mal.target_id,
            'target_owner_user_id', mal.target_owner_user_id,
            'metadata', mal.metadata,
            'created_at', mal.created_at
          )
          ORDER BY mal.created_at DESC, mal.id DESC
        ),
        '[]'::jsonb
      )
      FROM public.moderation_action_log mal
      WHERE mal.report_id = _report.id
         OR (
           mal.target_type = _report.target_type
           AND mal.target_id = _report.target_id
         )
    )
  )
    INTO _result;

  RETURN _result;
END;
$$;


ALTER FUNCTION "public"."get_content_report_detail"("p_report_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_event_friends_count"("p_instance_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller  UUID := auth.uid();
  _count   INT := 0;
  _avatars JSONB := '[]'::jsonb;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  WITH visible_participants AS (
    SELECT uep.user_id
      FROM public.user_event_participations uep
     WHERE uep.event_instance_id = p_instance_id
       AND uep.user_id <> _caller
       AND public._can_see_section(_caller, uep.user_id, 'show_hardware')
  )
  SELECT count(*), COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'user_id', vp.user_id,
        'avatar_url', up.avatar_url,
        'display_name', up.display_name
      )
    ) FILTER (WHERE rn <= 3),
    '[]'::jsonb
  )
    INTO _count, _avatars
    FROM (
      SELECT vp.user_id, row_number() OVER () AS rn
        FROM visible_participants vp
    ) vp
    LEFT JOIN public.user_profiles up ON up.id = vp.user_id;

  RETURN jsonb_build_object(
    'count', _count,
    'friend_avatars', _avatars
  );
END;
$$;


ALTER FUNCTION "public"."get_event_friends_count"("p_instance_id" "uuid") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."get_event_friends_count"("p_instance_id" "uuid") IS 'Returns the count of visible participants for a given event instance, plus up to 3 friend avatars.';



CREATE OR REPLACE FUNCTION "public"."get_exercise_detail"("p_exercise_id" "uuid" DEFAULT NULL::"uuid", "p_user_exercise_id" "uuid" DEFAULT NULL::"uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_history jsonb;
  v_bests jsonb;
  v_trend jsonb;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  v_history := (
    SELECT jsonb_agg(sub ORDER BY sub.workout_date DESC)
    FROM (
      SELECT DISTINCT ON (w.id)
        w.id AS workout_id,
        w.workout_date,
        w.name AS workout_name,
        (
          SELECT jsonb_agg(
            jsonb_build_object(
              'set_number',                    es.set_number,
              'weight_kg',                     es.weight_kg,
              'entered_weight',                es.entered_weight,
              'entered_unit',                  es.entered_unit,
              'reps',                          es.reps,
              'rpe',                           es.rpe,
              'set_type',                      es.set_type,
              'time_seconds',                  es.time_seconds,
              'is_completed',                  es.is_completed,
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
          WHERE es.workout_exercise_id = we.id
        ) AS sets
      FROM public.workout_exercises we
      JOIN public.workouts w ON w.id = we.workout_id
      WHERE w.user_id = v_caller
        AND (
          (p_exercise_id IS NOT NULL AND we.exercise_id = p_exercise_id) OR
          (p_user_exercise_id IS NOT NULL AND we.user_exercise_id = p_user_exercise_id)
        )
      ORDER BY w.id, w.logged_at DESC
      LIMIT 50
    ) sub
  );

  WITH raw_sets AS (
    SELECT
      COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision AS load_kg,
      COALESCE(es.reps, 0)::int AS reps,
      (
        COALESCE(es.effective_total_resistance_kg, es.weight_kg) *
        COALESCE(es.reps, 0)
      )::double precision AS volume_kg,
      w.logged_at,
      w.id AS workout_id,
      es.set_number
    FROM public.exercise_sets es
    JOIN public.workout_exercises we ON we.id = es.workout_exercise_id
    JOIN public.workouts w ON w.id = we.workout_id
    WHERE w.user_id = v_caller
      AND es.is_completed = true
      AND (
        (p_exercise_id IS NOT NULL AND we.exercise_id = p_exercise_id) OR
        (p_user_exercise_id IS NOT NULL AND we.user_exercise_id = p_user_exercise_id)
      )
  ),
  ranked_sets AS (
    SELECT
      raw_sets.*,
      ROW_NUMBER() OVER (
        ORDER BY volume_kg DESC, load_kg DESC, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS volume_rank
    FROM raw_sets
  )
  SELECT jsonb_build_object(
    'best_weight_kg', MAX(load_kg),
    'best_volume_kg', MAX(CASE WHEN volume_rank = 1 THEN volume_kg END),
    'best_volume_weight_kg', MAX(CASE WHEN volume_rank = 1 THEN load_kg END),
    'best_volume_reps', MAX(CASE WHEN volume_rank = 1 THEN reps END),
    'total_volume_kg', SUM(volume_kg),
    'set_count', COUNT(*),
    'estimated_1rm', MAX(
      CASE WHEN reps > 0 AND load_kg > 0
           THEN load_kg * (1.0 + reps / 30.0)
           ELSE NULL END
    )
  )
  INTO v_bests
  FROM ranked_sets;

  v_trend := (
    SELECT jsonb_agg(sub ORDER BY sub.workout_date ASC)
    FROM (
      SELECT
        w.workout_date,
        MAX(COALESCE(es.effective_total_resistance_kg, es.weight_kg)) AS max_weight_kg,
        MAX(
          CASE WHEN es.reps > 0 AND COALESCE(es.effective_total_resistance_kg, es.weight_kg) > 0
               THEN COALESCE(es.effective_total_resistance_kg, es.weight_kg) * (1.0 + es.reps / 30.0)
               ELSE NULL END
        ) AS estimated_1rm,
        MAX(COALESCE(es.effective_total_resistance_kg, es.weight_kg) * es.reps) AS best_set_volume
      FROM public.exercise_sets es
      JOIN public.workout_exercises we ON we.id = es.workout_exercise_id
      JOIN public.workouts w ON w.id = we.workout_id
      WHERE w.user_id = v_caller
        AND es.is_completed = true
        AND (
          (p_exercise_id IS NOT NULL AND we.exercise_id = p_exercise_id) OR
          (p_user_exercise_id IS NOT NULL AND we.user_exercise_id = p_user_exercise_id)
        )
      GROUP BY w.id, w.workout_date
      ORDER BY w.workout_date ASC
      LIMIT 100
    ) sub
  );

  RETURN jsonb_build_object(
    'history', COALESCE(v_history, '[]'::jsonb),
    'bests', COALESCE(v_bests, '{}'::jsonb),
    'trend', COALESCE(v_trend, '[]'::jsonb)
  );
END;
$$;


ALTER FUNCTION "public"."get_exercise_detail"("p_exercise_id" "uuid", "p_user_exercise_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_exercise_history_for_session"("p_exercise_ids" "uuid"[] DEFAULT '{}'::"uuid"[], "p_user_exercise_ids" "uuid"[] DEFAULT '{}'::"uuid"[]) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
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
$$;


ALTER FUNCTION "public"."get_exercise_history_for_session"("p_exercise_ids" "uuid"[], "p_user_exercise_ids" "uuid"[]) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_exercise_leaderboard"("p_exercise_id" "uuid" DEFAULT NULL::"uuid", "p_user_exercise_id" "uuid" DEFAULT NULL::"uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_result jsonb;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  WITH visible_users AS (
    SELECT v_caller AS uid
    UNION
    SELECT f.following_id AS uid
    FROM follows f
    WHERE f.follower_id = v_caller
      AND f.status = 'accepted'
      AND _can_see_section(v_caller, f.following_id, 'show_workouts')
  ),
  user_bests AS (
    SELECT
      w.user_id,
      MAX(es.weight_kg) AS best_weight_kg
    FROM exercise_sets es
    JOIN workout_exercises we ON we.id = es.workout_exercise_id
    JOIN workouts w ON w.id = we.workout_id
    WHERE es.is_completed = true
      AND es.weight_kg > 0
      AND w.user_id IN (SELECT uid FROM visible_users)
      AND (
        (p_exercise_id IS NOT NULL AND we.exercise_id = p_exercise_id) OR
        (p_user_exercise_id IS NOT NULL AND we.user_exercise_id = p_user_exercise_id)
      )
    GROUP BY w.user_id
  )
  SELECT jsonb_agg(
    jsonb_build_object(
      'user_id',        ub.user_id,
      'display_name',   COALESCE(up.display_name, 'User'),
      'avatar_url',     up.avatar_url,
      'best_weight_kg', ub.best_weight_kg,
      'rank',           ROW_NUMBER() OVER (ORDER BY ub.best_weight_kg DESC)
    )
    ORDER BY ub.best_weight_kg DESC
  )
  INTO v_result
  FROM user_bests ub
  LEFT JOIN user_profiles up ON up.id = ub.user_id;

  RETURN COALESCE(v_result, '[]'::jsonb);
END;
$$;


ALTER FUNCTION "public"."get_exercise_leaderboard"("p_exercise_id" "uuid", "p_user_exercise_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_follow_counts"("target_id" "uuid" DEFAULT NULL::"uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _target UUID;
  _follower_count INT;
  _following_count INT;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  _target := COALESCE(target_id, _caller);

  IF _caller <> _target AND public._is_user_socially_suspended(_target) THEN
    RETURN NULL;
  END IF;

  SELECT count(*)::int INTO _follower_count
    FROM public.user_follows uf
   WHERE uf.following_id = _target
     AND uf.status = 'accepted'
     AND NOT public._is_user_socially_suspended(uf.follower_id);

  SELECT count(*)::int INTO _following_count
    FROM public.user_follows uf
   WHERE uf.follower_id = _target
     AND uf.status = 'accepted'
     AND NOT public._is_user_socially_suspended(uf.following_id);

  RETURN jsonb_build_object(
    'follower_count', _follower_count,
    'following_count', _following_count
  );
END;
$$;


ALTER FUNCTION "public"."get_follow_counts"("target_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_followers"("target_id" "uuid", "lim" integer DEFAULT 30, "cursor_ts" timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS TABLE("follow_id" "uuid", "user_id" "uuid", "username" "text", "display_name" "text", "avatar_url" "text", "is_public" boolean, "followed_at" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller  UUID := auth.uid();
  _target  RECORD;
  _can_see BOOLEAN := false;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  IF _caller <> target_id AND public._is_user_socially_suspended(target_id) THEN
    RETURN;
  END IF;

  SELECT up.is_public INTO _target FROM public.user_profiles up WHERE up.id = target_id;
  IF NOT FOUND THEN RETURN; END IF;

  IF _caller = target_id OR _target.is_public THEN
    _can_see := true;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM public.user_follows
      WHERE follower_id = _caller AND following_id = target_id AND status = 'accepted'
    ) INTO _can_see;
  END IF;

  IF NOT _can_see THEN RETURN; END IF;

  RETURN QUERY
    SELECT
      f.id            AS follow_id,
      f.follower_id   AS user_id,
      p.username,
      p.display_name,
      p.avatar_url,
      COALESCE(p.is_public, false) AS is_public,
      f.created_at    AS followed_at
    FROM public.user_follows f
    LEFT JOIN public.user_profiles p ON p.id = f.follower_id
    WHERE f.following_id = target_id
      AND f.status = 'accepted'
      AND NOT public._is_user_socially_suspended(f.follower_id)
      AND (cursor_ts IS NULL OR f.created_at < cursor_ts)
    ORDER BY f.created_at DESC
    LIMIT LEAST(GREATEST(lim, 1), 50);
END;
$$;


ALTER FUNCTION "public"."get_followers"("target_id" "uuid", "lim" integer, "cursor_ts" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_following"("target_id" "uuid", "lim" integer DEFAULT 30, "cursor_ts" timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS TABLE("follow_id" "uuid", "user_id" "uuid", "username" "text", "display_name" "text", "avatar_url" "text", "is_public" boolean, "followed_at" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller  UUID := auth.uid();
  _target  RECORD;
  _can_see BOOLEAN := false;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  IF _caller <> target_id AND public._is_user_socially_suspended(target_id) THEN
    RETURN;
  END IF;

  SELECT up.is_public INTO _target FROM public.user_profiles up WHERE up.id = target_id;
  IF NOT FOUND THEN RETURN; END IF;

  IF _caller = target_id OR _target.is_public THEN
    _can_see := true;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM public.user_follows
      WHERE follower_id = _caller AND following_id = target_id AND status = 'accepted'
    ) INTO _can_see;
  END IF;

  IF NOT _can_see THEN RETURN; END IF;

  RETURN QUERY
    SELECT
      f.id            AS follow_id,
      f.following_id  AS user_id,
      p.username,
      p.display_name,
      p.avatar_url,
      COALESCE(p.is_public, false) AS is_public,
      f.created_at    AS followed_at
    FROM public.user_follows f
    LEFT JOIN public.user_profiles p ON p.id = f.following_id
    WHERE f.follower_id = target_id
      AND f.status = 'accepted'
      AND NOT public._is_user_socially_suspended(f.following_id)
      AND (cursor_ts IS NULL OR f.created_at < cursor_ts)
    ORDER BY f.created_at DESC
    LIMIT LEAST(GREATEST(lim, 1), 50);
END;
$$;


ALTER FUNCTION "public"."get_following"("target_id" "uuid", "lim" integer, "cursor_ts" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_my_performance_snapshot"("p_range" "text" DEFAULT '90d'::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $$
declare
  v_user_id uuid := auth.uid();
  v_timezone text := 'UTC';
  v_today date;
  v_version text;
  v_days integer;
  v_since date;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  v_days := case p_range
    when '30d' then 30
    when '90d' then 90
    when '180d' then 180
    when '365d' then 365
    else null
  end;
  if v_days is null then
    raise exception 'Unsupported range' using errcode = '22023';
  end if;
  select case
    when exists (
      select 1
      from pg_catalog.pg_timezone_names zones
      where zones.name = profile.timezone
    ) then profile.timezone
    else 'UTC'
  end
  into v_timezone
  from public.user_profiles profile
  where profile.id = v_user_id;
  v_timezone := coalesce(v_timezone, 'UTC');
  v_today := (now() at time zone v_timezone)::date;
  v_since := v_today - (v_days - 1);
  select snapshots.scoring_version
  into v_version
  from public.athlete_attribute_snapshots snapshots
  where snapshots.user_id = v_user_id
  order by snapshots.as_of_date desc, snapshots.calculated_at desc
  limit 1;

  return jsonb_build_object(
    'range', p_range,
    'generatedAt', now(),
    'staleAfterSeconds', 300,
    'attributes', coalesce(
      (
        select jsonb_agg(to_jsonb(s) order by s.attribute_key)
        from (
          select distinct on (attribute_key)
            attribute_key,
            score,
            delta_90d,
            confidence,
            strongest_area,
            limiter,
            evidence_count,
            as_of_date,
            scoring_version,
            calculated_at
          from public.athlete_attribute_snapshots
          where user_id = v_user_id
            and scoring_version = v_version
          order by attribute_key, as_of_date desc, calculated_at desc
        ) s
      ),
      '[]'::jsonb
    ),
    'dailyMetrics', coalesce(
      (
        select jsonb_agg(to_jsonb(m) order by m.metric_date)
        from (
          select
            metric_date,
            run_distance_meters,
            run_duration_seconds,
            zone_two_seconds,
            strength_volume_kg,
            completed_sets,
            training_duration_seconds,
            planned_sessions,
            completed_planned_sessions,
            planned_recovery_sessions,
            completed_recovery_sessions,
            source_count,
            calculated_at
          from public.athlete_daily_metrics
          where user_id = v_user_id
            and scoring_version = v_version
            and metric_date >= v_since
          order by metric_date
        ) m
      ),
      '[]'::jsonb
    ),
    'records', coalesce(
      (
        select jsonb_agg(to_jsonb(r) order by r.scope, r.discipline, r.label)
        from (
          select
            scope,
            discipline,
            record_key,
            label,
            raw_value,
            display_value,
            unit,
            achieved_at,
            evidence_class,
            near_record,
            calculated_at
          from public.athlete_records
          where user_id = v_user_id
            and scoring_version = v_version
        ) r
      ),
      '[]'::jsonb
    ),
    'trial', (
      select to_jsonb(t)
      from (
        select
          week_start,
          template_key,
          title,
          description,
          metric_label,
          unit,
          baseline_value,
          target_value,
          current_value,
          progress,
          status,
          contribution_capped,
          calculated_at
        from public.athlete_trial_previews
        where user_id = v_user_id
          and scoring_version = v_version
        order by week_start desc, calculated_at desc
        limit 1
      ) t
    )
  );
end;
$$;


ALTER FUNCTION "public"."get_my_performance_snapshot"("p_range" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_notifications"("lim" integer DEFAULT 30, "before_ts" timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS TABLE("id" "uuid", "type" "text", "actor_id" "uuid", "actor_username" "text", "actor_display_name" "text", "actor_avatar_url" "text", "reference_id" "text", "message" "text", "read" boolean, "created_at" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  RETURN QUERY
    SELECT
      n.id,
      n.type,
      n.actor_id,
      p.username     AS actor_username,
      p.display_name AS actor_display_name,
      p.avatar_url   AS actor_avatar_url,
      n.reference_id,
      n.message,
      n.read,
      n.created_at
    FROM notifications n
    LEFT JOIN user_profiles p ON p.id = n.actor_id
    WHERE n.user_id = _caller
      AND (before_ts IS NULL OR n.created_at < before_ts)
    ORDER BY n.created_at DESC
    LIMIT LEAST(GREATEST(lim, 1), 50);
END;
$$;


ALTER FUNCTION "public"."get_notifications"("lim" integer, "before_ts" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_pending_request_count"() RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _count INT;
BEGIN
  SELECT count(*)::int INTO _count
    FROM user_follows
   WHERE following_id = auth.uid()
     AND status = 'pending';
  RETURN _count;
END;
$$;


ALTER FUNCTION "public"."get_pending_request_count"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_pending_requests"() RETURNS TABLE("request_id" "uuid", "user_id" "uuid", "username" "text", "display_name" "text", "avatar_url" "text", "requested_at" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  RETURN QUERY
    SELECT
      f.id        AS request_id,
      p.id        AS user_id,
      p.username,
      p.display_name,
      p.avatar_url,
      f.created_at AS requested_at
    FROM user_follows f
    JOIN user_profiles p ON p.id = f.follower_id
    WHERE f.following_id = _caller
      AND f.status = 'pending'
    ORDER BY f.created_at DESC;
END;
$$;


ALTER FUNCTION "public"."get_pending_requests"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_personal_records"() RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_exercises jsonb;
  v_cardio jsonb;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  WITH raw_sets AS (
    SELECT
      COALESCE(
        'exercise:' || we.exercise_id::text,
        'user_exercise:' || we.user_exercise_id::text,
        'label:' || public.build_exercise_display_name(
          COALESCE(e.canonical_name, ue.canonical_name),
          COALESCE(e.variation, ue.variation)
        ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
      ) AS exercise_key,
      public.build_exercise_display_name(
        COALESCE(e.canonical_name, ue.canonical_name),
        COALESCE(e.variation, ue.variation)
      ) AS display_name,
      COALESCE(e.equipment, ue.equipment, '') AS equipment,
      COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision AS load_kg,
      COALESCE(es.reps, 0)::int AS reps,
      (
        COALESCE(es.effective_total_resistance_kg, es.weight_kg) *
        COALESCE(es.reps, 0)
      )::double precision AS volume_kg,
      w.logged_at,
      w.id AS workout_id,
      es.set_number
    FROM public.exercise_sets es
    JOIN public.workout_exercises we ON we.id = es.workout_exercise_id
    JOIN public.workouts w ON w.id = we.workout_id
    LEFT JOIN public.exercises e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
    WHERE w.user_id = v_caller
      AND es.is_completed = true
      AND COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
  ),
  ranked_sets AS (
    SELECT
      raw_sets.*,
      ROW_NUMBER() OVER (
        PARTITION BY exercise_key
        ORDER BY load_kg DESC NULLS LAST, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS weight_rank,
      ROW_NUMBER() OVER (
        PARTITION BY exercise_key
        ORDER BY volume_kg DESC NULLS LAST, load_kg DESC NULLS LAST, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS volume_rank
    FROM raw_sets
  )
  SELECT COALESCE(jsonb_object_agg(exercise_key, jsonb_build_object(
    'exercise_key', exercise_key,
    'display_name', display_name,
    'equipment', equipment,
    'best_weight_kg', best_weight_kg,
    'best_weight_workout_id', best_weight_workout_id,
    'best_volume_kg', best_volume_kg,
    'best_volume_workout_id', best_volume_workout_id,
    'best_volume_weight_kg', best_volume_weight_kg,
    'best_volume_reps', best_volume_reps,
    'total_volume_kg', total_volume_kg,
    'set_count', set_count
  )), '{}'::jsonb)
  INTO v_exercises
  FROM (
    SELECT
      exercise_key,
      display_name,
      equipment,
      MAX(load_kg) AS best_weight_kg,
      MAX(CASE WHEN weight_rank = 1 THEN workout_id END) AS best_weight_workout_id,
      MAX(CASE WHEN volume_rank = 1 THEN volume_kg END) AS best_volume_kg,
      MAX(CASE WHEN volume_rank = 1 THEN workout_id END) AS best_volume_workout_id,
      MAX(CASE WHEN volume_rank = 1 THEN load_kg END) AS best_volume_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN reps END) AS best_volume_reps,
      SUM(volume_kg) AS total_volume_kg,
      COUNT(*) AS set_count
    FROM ranked_sets
    GROUP BY 1, 2, 3
  ) sub;

  WITH raw_activities AS (
    SELECT
      id,
      activity_type,
      distance_m,
      duration_seconds,
      start_time
    FROM public.health_activities
    WHERE user_id = v_caller
      AND activity_type NOT IN ('strength_training', 'other')
  ),
  ranked_activities AS (
    SELECT
      raw_activities.*,
      ROW_NUMBER() OVER (
        PARTITION BY activity_type
        ORDER BY distance_m DESC NULLS LAST, start_time DESC NULLS LAST, id DESC
      ) AS distance_rank,
      ROW_NUMBER() OVER (
        PARTITION BY activity_type
        ORDER BY duration_seconds DESC NULLS LAST, start_time DESC NULLS LAST, id DESC
      ) AS duration_rank
    FROM raw_activities
  )
  SELECT COALESCE(jsonb_object_agg(activity_type, jsonb_build_object(
    'best_distance_m', best_distance_m,
    'best_distance_activity_id', best_distance_activity_id,
    'best_duration_s', best_duration_s,
    'best_duration_activity_id', best_duration_activity_id,
    'total_distance_m', total_distance_m,
    'activity_count', activity_count
  )), '{}'::jsonb)
  INTO v_cardio
  FROM (
    SELECT
      activity_type,
      MAX(distance_m) AS best_distance_m,
      MAX(CASE WHEN distance_rank = 1 THEN id END) AS best_distance_activity_id,
      MAX(duration_seconds) AS best_duration_s,
      MAX(CASE WHEN duration_rank = 1 THEN id END) AS best_duration_activity_id,
      SUM(distance_m) AS total_distance_m,
      COUNT(*) AS activity_count
    FROM ranked_activities
    GROUP BY activity_type
  ) sub;

  RETURN jsonb_build_object(
    'exercise_records', v_exercises,
    'cardio_records', v_cardio
  );
END;
$$;


ALTER FUNCTION "public"."get_personal_records"() OWNER TO "postgres";


COMMENT ON FUNCTION "public"."get_personal_records"() IS 'Returns the caller''s exercise bests (best weight, best reps, total volume) and cardio bests (best distance, best duration, totals) per exercise/activity.';



CREATE OR REPLACE FUNCTION "public"."get_planner_progress"("p_days_short" integer DEFAULT 7, "p_days_long" integer DEFAULT 28) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
    v_uid       uuid := auth.uid();
    v_today     date := CURRENT_DATE;
    v_week_start date;
    v_last_week_start date;
    v_last_week_end   date;
    v_result    jsonb;

    -- Adherence counters
    v_planned_short   int := 0;
    v_completed_short int := 0;
    v_skipped_short   int := 0;
    v_planned_long    int := 0;
    v_completed_long  int := 0;
    v_skipped_long    int := 0;

    -- Volume
    v_vol_this_week   double precision := 0;
    v_vol_last_week   double precision := 0;

    -- Cardio
    v_cardio_this_week int := 0;

    -- Streak
    v_streak          int := 0;
BEGIN
    -- Monday of current week (ISO weekday: 1=Mon)
    v_week_start := v_today - ((EXTRACT(ISODOW FROM v_today)::int - 1) || ' days')::interval;
    v_last_week_start := v_week_start - interval '7 days';
    v_last_week_end   := v_week_start - interval '1 day';

    -- ── Adherence (short window) ─────────────────────────────────────────
    SELECT
        COUNT(*),
        COUNT(*) FILTER (WHERE is_completed),
        COUNT(*) FILTER (WHERE is_skipped)
    INTO v_planned_short, v_completed_short, v_skipped_short
    FROM planned_workouts
    WHERE user_id = v_uid
      AND (
        -- Date-specific workouts in the window
        (scheduled_date IS NOT NULL AND scheduled_date >= v_today - (p_days_short || ' days')::interval AND scheduled_date <= v_today)
        OR
        -- Recurring workouts (they're always "planned" each week)
        (scheduled_date IS NULL AND day_of_week IS NOT NULL AND program_id IN (
            SELECT id FROM training_programs WHERE user_id = v_uid AND is_active = true
        ))
      );

    -- ── Adherence (long window) ──────────────────────────────────────────
    SELECT
        COUNT(*),
        COUNT(*) FILTER (WHERE is_completed),
        COUNT(*) FILTER (WHERE is_skipped)
    INTO v_planned_long, v_completed_long, v_skipped_long
    FROM planned_workouts
    WHERE user_id = v_uid
      AND (
        (scheduled_date IS NOT NULL AND scheduled_date >= v_today - (p_days_long || ' days')::interval AND scheduled_date <= v_today)
        OR
        (scheduled_date IS NULL AND day_of_week IS NOT NULL AND program_id IN (
            SELECT id FROM training_programs WHERE user_id = v_uid AND is_active = true
        ))
      );

    -- ── Volume this week (Mon–today) ─────────────────────────────────────
    SELECT COALESCE(SUM(es.weight_kg * es.reps), 0)
    INTO v_vol_this_week
    FROM exercise_sets es
    JOIN workout_exercises we ON we.id = es.workout_exercise_id
    JOIN workouts w ON w.id = we.workout_id
    WHERE w.user_id = v_uid
      AND w.workout_date >= v_week_start
      AND w.workout_date <= v_today
      AND es.is_completed = true;

    -- ── Volume last week ─────────────────────────────────────────────────
    SELECT COALESCE(SUM(es.weight_kg * es.reps), 0)
    INTO v_vol_last_week
    FROM exercise_sets es
    JOIN workout_exercises we ON we.id = es.workout_exercise_id
    JOIN workouts w ON w.id = we.workout_id
    WHERE w.user_id = v_uid
      AND w.workout_date >= v_last_week_start
      AND w.workout_date <= v_last_week_end
      AND es.is_completed = true;

    -- ── Cardio zone 2+ minutes this week ─────────────────────────────────
    -- Use health_activities for real cardio data; count all non-strength
    -- activities of at least moderate effort (avg_hr > 0 as proxy).
    SELECT COALESCE(SUM(duration_seconds) / 60, 0)::int
    INTO v_cardio_this_week
    FROM health_activities
    WHERE user_id = v_uid
      AND start_time >= v_week_start
      AND start_time < v_today + interval '1 day'
      AND activity_type NOT IN ('strength_training', 'other');

    -- ── Execution streak ─────────────────────────────────────────────────
    -- Count consecutive days (backward from yesterday) where the user
    -- completed at least one planned workout.
    v_streak := 0;
    FOR i IN 1..90 LOOP
        IF EXISTS (
            SELECT 1 FROM planned_workouts
            WHERE user_id = v_uid
              AND is_completed = true
              AND scheduled_date = v_today - (i || ' days')::interval
        ) THEN
            v_streak := v_streak + 1;
        ELSE
            -- Only break if there was actually a planned workout that day
            IF EXISTS (
                SELECT 1 FROM planned_workouts
                WHERE user_id = v_uid
                  AND scheduled_date = v_today - (i || ' days')::interval
            ) THEN
                EXIT; -- had planned workouts but none completed → streak broken
            END IF;
            -- No planned workout that day → rest day, continue streak
        END IF;
    END LOOP;

    v_result := jsonb_build_object(
        'planned_7d',   v_planned_short,
        'completed_7d', v_completed_short,
        'skipped_7d',   v_skipped_short,
        'planned_28d',  v_planned_long,
        'completed_28d', v_completed_long,
        'skipped_28d',  v_skipped_long,
        'volume_this_week_kg', ROUND(v_vol_this_week::numeric, 1),
        'volume_last_week_kg', ROUND(v_vol_last_week::numeric, 1),
        'cardio_zone2_minutes', v_cardio_this_week,
        'cardio_zone2_target',  150,  -- sensible default; could come from plan metadata
        'streak', v_streak
    );

    RETURN v_result;
END;
$$;


ALTER FUNCTION "public"."get_planner_progress"("p_days_short" integer, "p_days_long" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_post_comments"("target_post_id" "uuid") RETURNS TABLE("id" "uuid", "post_id" "uuid", "user_id" "uuid", "username" "text", "display_name" "text", "avatar_url" "text", "parent_comment_id" "uuid", "body" "text", "created_at" timestamp with time zone, "like_count" bigint, "liked_by_me" boolean)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT public._can_view_post(_caller, target_post_id) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    c.id,
    c.post_id,
    c.user_id,
    p.username,
    p.display_name,
    p.avatar_url,
    c.parent_comment_id,
    c.body,
    c.created_at,
    COALESCE((
      SELECT count(*)
        FROM public.comment_likes cl
       WHERE cl.comment_id = c.id
    ), 0) AS like_count,
    EXISTS (
      SELECT 1
        FROM public.comment_likes cl
       WHERE cl.comment_id = c.id
         AND cl.user_id = _caller
    ) AS liked_by_me
  FROM public.post_comments c
  JOIN public.user_profiles p ON p.id = c.user_id
  WHERE c.post_id = target_post_id
    AND COALESCE(c.moderation_hidden, false) = false
    AND (
      c.user_id = _caller
      OR NOT public._is_user_socially_suspended(c.user_id)
    )
    AND (
      c.parent_comment_id IS NULL
      OR public._can_view_comment(_caller, c.parent_comment_id)
    )
  ORDER BY c.created_at ASC;
END;
$$;


ALTER FUNCTION "public"."get_post_comments"("target_post_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_post_detail"("target_post_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _result JSONB := '{}'::jsonb;
  _post RECORD;
  _workouts JSONB := '[]'::jsonb;
  _activities JSONB := '[]'::jsonb;
  _nutrition JSONB := public._empty_post_nutrition();
  _health JSONB := public._empty_post_health();
  _like_count INT := 0;
  _liked_by_me BOOLEAN := false;
  _comment_count INT := 0;
  _author_username TEXT;
  _author_display_name TEXT;
  _author_avatar_url TEXT;
  _author_timezone TEXT := 'UTC';
  _can_nutrition BOOLEAN := false;
  _can_sleep BOOLEAN := false;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT
    up.id,
    up.user_id,
    up.post_date,
    up.post_type,
    up.workout_id,
    up.activity_id,
    up.caption,
    up.image_url,
    up.image_urls,
    up.muscle_volumes,
    up.hr_zone_data,
    up.passport_payload
    INTO _post
    FROM public.user_posts up
   WHERE up.id = target_post_id
     AND up.deleted = false
     AND COALESCE(up.moderation_hidden, false) = false;

  IF _post IS NULL THEN
    RETURN NULL;
  END IF;

  IF NOT public._can_view_post(_caller, target_post_id) THEN
    RETURN NULL;
  END IF;

  SELECT
    prof.username,
    prof.display_name,
    prof.avatar_url,
    COALESCE(NULLIF(prof.timezone, ''), 'UTC')
    INTO _author_username, _author_display_name, _author_avatar_url, _author_timezone
    FROM public.user_profiles prof
   WHERE prof.id = _post.user_id;

  _can_nutrition := public._can_see_section(_caller, _post.user_id, 'show_nutrition');
  _can_sleep := public._can_see_section(_caller, _post.user_id, 'show_sleep');

  SELECT count(*)::INT
    INTO _like_count
    FROM public.post_likes pl
   WHERE pl.post_id = target_post_id;

  SELECT EXISTS(
    SELECT 1
      FROM public.post_likes pl
     WHERE pl.post_id = target_post_id
       AND pl.user_id = _caller
  )
    INTO _liked_by_me;

  SELECT count(*)::INT
    INTO _comment_count
    FROM public.post_comments pc
   WHERE pc.post_id = target_post_id
     AND COALESCE(pc.moderation_hidden, false) = false
     AND NOT public._is_user_socially_suspended(pc.user_id)
     AND (
       pc.parent_comment_id IS NULL
       OR EXISTS (
         SELECT 1
           FROM public.post_comments parent
          WHERE parent.id = pc.parent_comment_id
            AND COALESCE(parent.moderation_hidden, false) = false
            AND NOT public._is_user_socially_suspended(parent.user_id)
       )
     );

  IF _post.post_type = 'workout' THEN
    SELECT COALESCE(
      jsonb_agg(w_row ORDER BY w_row->>'logged_at' DESC),
      '[]'::jsonb
    )
      INTO _workouts
      FROM (
        SELECT jsonb_build_object(
          'id', w.id,
          'name', w.name,
          'workout_date', w.workout_date,
          'duration_seconds', w.duration_seconds,
          'average_hr', w.average_hr,
          'max_hr', w.max_hr,
          'notes', w.notes,
          'logged_at', w.logged_at,
          'exercises', COALESCE((
            SELECT jsonb_agg(
              jsonb_build_object(
                'exercise_key', COALESCE(
                  'exercise:' || we.exercise_id::text,
                  'user_exercise:' || we.user_exercise_id::text,
                  'label:' || public.resolve_exercise_display_name(
                    COALESCE(e.canonical_name, ue.canonical_name),
                    COALESCE(e.variation, ue.variation)
                  ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
                ),
                'display_name', public.resolve_exercise_display_name(
                  COALESCE(e.canonical_name, ue.canonical_name),
                  COALESCE(e.variation, ue.variation)
                ),
                'exercise_name', public.resolve_exercise_display_name(
                  COALESCE(e.canonical_name, ue.canonical_name),
                  COALESCE(e.variation, ue.variation)
                ),
                'exercise_id', we.exercise_id,
                'user_exercise_id', we.user_exercise_id,
                'equipment', COALESCE(e.equipment, ue.equipment, ''),
                'notes', we.notes,
                'sets', COALESCE((
                  SELECT jsonb_agg(
                    jsonb_build_object(
                      'set_number', es.set_number,
                      'reps', es.reps,
                      'weight_kg', es.weight_kg,
                      'entered_weight', es.entered_weight,
                      'entered_unit', es.entered_unit,
                      'rpe', es.rpe,
                      'set_type', es.set_type,
                      'time_seconds', (to_jsonb(es)->>'time_seconds')::INT,
                      'distance_meters', (to_jsonb(es)->>'distance_meters')::double precision,
                      'calories', (to_jsonb(es)->>'calories')::double precision
                    )
                    ORDER BY es.set_number
                  )
                    FROM public.exercise_sets es
                   WHERE es.workout_exercise_id = we.id
                ), '[]'::jsonb)
              )
              ORDER BY we.order_index
            )
              FROM public.workout_exercises we
              LEFT JOIN public.exercises e ON e.id = we.exercise_id
              LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
             WHERE we.workout_id = w.id
          ), '[]'::jsonb)
        ) AS w_row
          FROM public.workouts w
         WHERE w.id = _post.workout_id
      ) sub;
  ELSIF _post.post_type = 'activity' THEN
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', ha.id,
          'external_id', ha.external_id,
          'activity_type', ha.activity_type,
          'name', ha.name,
          'start_time', ha.start_time,
          'duration_seconds', ha.duration_seconds,
          'distance_m', ha.distance_m,
          'calories', ha.calories,
          'avg_hr', ha.avg_hr,
          'max_hr', ha.max_hr,
          'hr_zone_data', ha.hr_zone_data,
          'logged_at', ha.logged_at,
          'source', ha.source,
          'fit_file_hash', ha.fit_file_hash
        )
      ),
      '[]'::jsonb
    )
      INTO _activities
      FROM public.health_activities ha
     WHERE ha.id = _post.activity_id;
  ELSIF _post.post_type = 'daily' THEN
    IF _post.post_date < ((now() AT TIME ZONE _author_timezone)::date)
       AND _can_nutrition THEN
      SELECT jsonb_build_object(
        'total_calories', COALESCE(sum(COALESCE(fl.calories, 0) * COALESCE(fl.quantity, 1)), 0)::INT,
        'total_protein', COALESCE(sum(COALESCE(fl.protein_g, 0) * COALESCE(fl.quantity, 1)), 0)::INT,
        'total_carbs', COALESCE(sum(COALESCE(fl.carbs_g, 0) * COALESCE(fl.quantity, 1)), 0)::INT,
        'total_fat', COALESCE(sum(COALESCE(fl.fat_g, 0) * COALESCE(fl.quantity, 1)), 0)::INT,
        'total_fiber', COALESCE(sum(COALESCE(fl.fiber_g, 0) * COALESCE(fl.quantity, 1)), 0)::INT,
        'meal_count', count(*)::INT
      )
        INTO _nutrition
        FROM public.food_logs fl
       WHERE fl.user_id = _post.user_id
         AND (fl.logged_at AT TIME ZONE _author_timezone)::date = _post.post_date;
    END IF;

    IF _can_sleep THEN
      SELECT COALESCE(
        jsonb_build_object(
          'steps', COALESCE(hs.steps, 0),
          'resting_hr', COALESCE(hs.resting_hr, 0),
          'sleep_seconds', COALESCE(hs.sleep_seconds, 0),
          'hrv_rmssd', COALESCE(hs.hrv_rmssd, 0),
          'active_calories', COALESCE(hs.active_calories, 0),
          'total_calories', COALESCE(hs.total_calories, 0)
        ),
        public._empty_post_health()
      )
        INTO _health
        FROM public.health_daily_summaries hs
       WHERE hs.user_id = _post.user_id
         AND hs.summary_date = _post.post_date
       LIMIT 1;
    END IF;
  END IF;

  _result := jsonb_build_object(
    'post_id', _post.id,
    'post_date', _post.post_date,
    'post_type', _post.post_type,
    'caption', _post.caption,
    'image_url', _post.image_url,
    'image_urls', COALESCE(to_jsonb(_post.image_urls), '[]'::jsonb),
    'author_id', _post.user_id,
    'author_username', _author_username,
    'author_display_name', _author_display_name,
    'author_avatar_url', _author_avatar_url,
    'workouts', COALESCE(_workouts, '[]'::jsonb),
    'activities', COALESCE(_activities, '[]'::jsonb),
    'nutrition', COALESCE(_nutrition, public._empty_post_nutrition()),
    'health', COALESCE(_health, public._empty_post_health()),
    'like_count', _like_count,
    'liked_by_me', _liked_by_me,
    'comment_count', _comment_count,
    'muscle_volumes', _post.muscle_volumes,
    'hr_zone_data', COALESCE(_post.hr_zone_data, (
      SELECT ha.hr_zone_data
        FROM public.health_activities ha
       WHERE ha.id = _post.activity_id
    )),
    'passport_payload', NULLIF(_post.passport_payload, '{}'::jsonb)
  );

  RETURN _result;
END;
$$;


ALTER FUNCTION "public"."get_post_detail"("target_post_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_safe_passport_entries"("p_target_user_id" "uuid", "p_limit" integer DEFAULT 100) RETURNS TABLE("id" "uuid", "user_id" "uuid", "event_instance_id" "uuid", "sport_key" "text", "metrics_type" "text", "metrics_payload" "jsonb", "official_time_seconds" integer, "is_pinned_highlight" boolean, "pin_order" smallint, "verification_status" "text", "passport_media" "jsonb", "created_at" timestamp with time zone, "updated_at" timestamp with time zone, "event_instance" "jsonb")
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Intended future consumer behavior:
  --   * cross-user passport/profile reads should switch to this RPC
  --   * owner self-edit/update flows should continue using the owner-only table
  --     path or write RPCs until the dedicated cutover batch lands
  --   * metadata_payload, proof fields, verification notes, deleted state, and
  --     custom-instance ownership internals stay server-private here
  IF NOT public._can_see_user(_caller, p_target_user_id)
     OR NOT public._can_see_section(_caller, p_target_user_id, 'show_hardware') THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    uep.id,
    uep.user_id,
    uep.event_instance_id,
    uep.sport_key,
    uep.metrics_type,
    uep.metrics_payload,
    uep.official_time_seconds,
    uep.is_pinned_highlight,
    uep.pin_order,
    uep.verification_status,
    public.build_private_media_reference(
      uep.passport_image_storage_path,
      NULLIF(uep.metadata_payload ->> 'passport_image_url', '')
    ) AS passport_media,
    uep.created_at,
    uep.updated_at,
    jsonb_strip_nulls(
      jsonb_build_object(
        'id', ei.id,
        'official_event_id', ei.official_event_id,
        'name', ei.name,
        'date', ei.date,
        'sport_key', ei.sport_key,
        'location_string', ei.location_string,
        'canonical_distance_meters', COALESCE(
          ei.canonical_distance_meters,
          oe.canonical_distance_meters
        ),
        'start_at_utc', COALESCE(ei.start_at_utc, oe.start_at_utc),
        'timezone_name', COALESCE(ei.timezone_name, oe.timezone_name),
        'latitude', COALESCE(ei.latitude, oe.latitude),
        'longitude', COALESCE(ei.longitude, oe.longitude),
        'official_event', CASE
          WHEN oe.id IS NULL THEN NULL
          ELSE jsonb_strip_nulls(
            jsonb_build_object(
              'id', oe.id,
              'name', oe.name,
              'date', oe.date,
              'sport_key', oe.sport_key,
              'location', oe.location,
              'distance_category', oe.distance_category,
              'official_svg_url', oe.official_svg_url,
              'canonical_distance_meters', oe.canonical_distance_meters,
              'start_at_utc', oe.start_at_utc,
              'timezone_name', oe.timezone_name,
              'latitude', oe.latitude,
              'longitude', oe.longitude,
              'is_published', oe.is_published
            )
          )
        END,
        'sport_type', jsonb_strip_nulls(
          jsonb_build_object(
            'key', st.key,
            'display_name', st.display_name,
            'category', st.category,
            'metrics_type', st.metrics_type,
            'default_svg_asset', st.default_svg_asset,
            'is_active', st.is_active
          )
        )
      )
    ) AS event_instance
    FROM public.user_event_participations uep
    JOIN public.event_instances ei
      ON ei.id = uep.event_instance_id
    LEFT JOIN public.official_events oe
      ON oe.id = ei.official_event_id
    LEFT JOIN public.sport_types st
      ON st.key = COALESCE(ei.sport_key, uep.sport_key)
   WHERE uep.user_id = p_target_user_id
     AND uep.deleted_at IS NULL
   ORDER BY uep.created_at DESC, uep.id DESC
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 200);
END;
$$;


ALTER FUNCTION "public"."get_safe_passport_entries"("p_target_user_id" "uuid", "p_limit" integer) OWNER TO "postgres";


COMMENT ON FUNCTION "public"."get_safe_passport_entries"("p_target_user_id" "uuid", "p_limit" integer) IS 'Privacy-safe passport projection for future cross-user reads. Returns display-safe metrics plus curated event data and additive media descriptors, while intentionally excluding metadata_payload, proof fields, verification notes, deleted state, and custom-instance ownership internals. Owner self-edit/update flows should keep using the existing owner-only paths until the dedicated cutover batch ships.';



CREATE OR REPLACE FUNCTION "public"."get_saker_planned_workout"("p_planned_workout_id" bigint, "p_effective_date" "date" DEFAULT NULL::"date") RETURNS TABLE("planned_workout_id" bigint, "effective_date" "date", "name" "text", "workout_type" "text", "scheduled_date" "date", "day_of_week" smallint, "sort_order" integer, "duration_minutes" integer, "target_distance_m" double precision, "target_pace_sec_per_km" double precision, "target_hr_zone" smallint, "is_completed" boolean, "is_skipped" boolean, "completed_workout_id" bigint, "completed_health_activity_id" bigint, "plan_session_id" bigint, "session_snapshot" "jsonb", "steps" "jsonb")
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  with current_account as (
    select
      (select auth.uid()) as user_id,
      coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false) as is_anonymous
  ),
  owned_plan as (
    select
      planned.*,
      coalesce(planned.scheduled_date, p_effective_date, current_date) as effective_date
    from current_account
    join public.planned_workouts planned
      on planned.user_id = current_account.user_id
    where current_account.user_id is not null
      and current_account.is_anonymous is false
      and planned.id = p_planned_workout_id
      and planned.is_current is true
      and (
        p_effective_date is null
        or planned.scheduled_date = p_effective_date
        or (
          planned.scheduled_date is null
          and planned.day_of_week is not null
          and planned.day_of_week = extract(dow from p_effective_date)::smallint
        )
      )
      and (
        planned.scheduled_date is not null
        or planned.program_id is null
        or exists (
          select 1
          from public.training_programs program
          where program.id = planned.program_id
            and program.user_id = current_account.user_id
            and program.is_active is true
        )
      )
    limit 1
  )
  select
    owned_plan.id as planned_workout_id,
    owned_plan.effective_date,
    owned_plan.name,
    owned_plan.workout_type,
    owned_plan.scheduled_date,
    owned_plan.day_of_week,
    owned_plan.sort_order,
    owned_plan.duration_minutes,
    owned_plan.target_distance_m,
    owned_plan.target_pace_sec_per_km,
    owned_plan.target_hr_zone,
    owned_plan.is_completed,
    owned_plan.is_skipped,
    owned_plan.completed_workout_id,
    owned_plan.completed_health_activity_id,
    owned_plan.plan_session_id,
    coalesce(owned_plan.session_snapshot, '{}'::jsonb) as session_snapshot,
    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'id', step.id,
            'step_order', step.step_order,
            'step_type', step.step_type::text,
            'duration_type', step.duration_type::text,
            'duration_value', step.duration_value,
            'distance_unit', step.distance_unit,
            'target_type', step.target_type::text,
            'target_value', step.target_value,
            'target_low', step.target_low,
            'target_high', step.target_high,
            'repeat_count', step.repeat_count,
            'repeat_group', step.repeat_group,
            'description', step.description,
            'notes', step.notes
          )
          order by step.step_order, step.id
        )
        from public.planned_workout_steps step
        where step.planned_workout_id = owned_plan.id
          and step.user_id = (select user_id from current_account)
      ),
      '[]'::jsonb
    ) as steps
  from owned_plan;
$$;


ALTER FUNCTION "public"."get_saker_planned_workout"("p_planned_workout_id" bigint, "p_effective_date" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_social_feed"("lim" integer DEFAULT 20, "cursor_post_id" "uuid" DEFAULT NULL::"uuid") RETURNS TABLE("author_id" "uuid", "author_username" "text", "author_display_name" "text", "author_avatar_url" "text", "post_id" "uuid", "post_date" "date", "post_type" "text", "caption" "text", "image_url" "text", "workout_name" "text", "exercise_count" integer, "total_volume_kg" double precision, "duration_seconds" integer, "activity_type_label" "text", "total_distance_m" double precision, "total_activity_seconds" integer, "avg_hr" integer, "total_calories" integer, "sleep_seconds" integer, "total_steps" integer, "resting_hr" integer, "like_count" integer, "liked_by_me" boolean, "comment_count" integer, "muscle_volumes" "jsonb", "hr_zone_data" "jsonb", "passport_payload" "jsonb", "image_urls" "text"[])
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _cursor_ts TIMESTAMPTZ;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF cursor_post_id IS NOT NULL THEN
    SELECT up.created_at
      INTO _cursor_ts
      FROM public.user_posts up
     WHERE up.id = cursor_post_id;
  END IF;

  RETURN QUERY
  WITH visible_users AS (
    SELECT _caller AS user_id
    UNION
    SELECT uf.following_id AS user_id
      FROM public.user_follows uf
     WHERE uf.follower_id = _caller
       AND uf.status = 'accepted'
       AND NOT public._is_user_socially_suspended(uf.following_id)
  )
  SELECT
    up.user_id AS author_id,
    prof.username AS author_username,
    prof.display_name AS author_display_name,
    prof.avatar_url AS author_avatar_url,
    up.id AS post_id,
    up.post_date AS post_date,
    up.post_type AS post_type,
    up.caption AS caption,
    up.image_url AS image_url,

    CASE WHEN up.post_type = 'workout' THEN
      (SELECT w.name FROM public.workouts w WHERE w.id = up.workout_id)
    END AS workout_name,
    CASE WHEN up.post_type = 'workout' THEN
      (
        SELECT count(*)::INT
          FROM public.workout_exercises we
         WHERE we.workout_id = up.workout_id
      )
    END AS exercise_count,
    CASE WHEN up.post_type = 'workout' THEN
      COALESCE((
        SELECT sum(
          COALESCE((to_jsonb(es)->>'weight_kg')::double precision, 0)
          * COALESCE(es.reps, 0)
        )
          FROM public.workout_exercises we
          JOIN public.exercise_sets es ON es.workout_exercise_id = we.id
         WHERE we.workout_id = up.workout_id
      ), 0)::double precision
    END AS total_volume_kg,
    CASE WHEN up.post_type = 'workout' THEN
      (SELECT w.duration_seconds FROM public.workouts w WHERE w.id = up.workout_id)
    END AS duration_seconds,

    CASE WHEN up.post_type = 'activity' THEN
      (SELECT ha.activity_type FROM public.health_activities ha WHERE ha.id = up.activity_id)
    END AS activity_type_label,
    CASE WHEN up.post_type = 'activity' THEN
      COALESCE((SELECT ha.distance_m FROM public.health_activities ha WHERE ha.id = up.activity_id), 0)::double precision
    END AS total_distance_m,
    CASE WHEN up.post_type = 'activity' THEN
      COALESCE((SELECT ha.duration_seconds FROM public.health_activities ha WHERE ha.id = up.activity_id), 0)::INT
    END AS total_activity_seconds,
    CASE WHEN up.post_type = 'activity' THEN
      COALESCE((SELECT ha.avg_hr FROM public.health_activities ha WHERE ha.id = up.activity_id), 0)::INT
    END AS avg_hr,

    CASE WHEN up.post_type = 'daily' AND public._can_see_section(_caller, up.user_id, 'show_nutrition') THEN
      COALESCE((
        SELECT sum(COALESCE(fl.calories, 0) * COALESCE(fl.quantity, 1))::INT
          FROM public.food_logs fl
         WHERE fl.user_id = up.user_id
           AND (fl.logged_at AT TIME ZONE COALESCE(NULLIF(prof.timezone, ''), 'UTC'))::date = up.post_date
      ), 0)
    ELSE 0
    END AS total_calories,
    CASE WHEN up.post_type = 'daily' AND public._can_see_section(_caller, up.user_id, 'show_sleep') THEN
      COALESCE((
        SELECT hs.sleep_seconds
          FROM public.health_daily_summaries hs
         WHERE hs.user_id = up.user_id
           AND hs.summary_date = up.post_date
         LIMIT 1
      ), 0)
    ELSE 0
    END AS sleep_seconds,
    CASE WHEN up.post_type = 'daily' AND public._can_see_section(_caller, up.user_id, 'show_sleep') THEN
      COALESCE((
        SELECT hs.steps
          FROM public.health_daily_summaries hs
         WHERE hs.user_id = up.user_id
           AND hs.summary_date = up.post_date
         LIMIT 1
      ), 0)
    ELSE 0
    END AS total_steps,
    CASE WHEN up.post_type = 'daily' AND public._can_see_section(_caller, up.user_id, 'show_sleep') THEN
      COALESCE((
        SELECT hs.resting_hr
          FROM public.health_daily_summaries hs
         WHERE hs.user_id = up.user_id
           AND hs.summary_date = up.post_date
         LIMIT 1
      ), 0)
    ELSE 0
    END AS resting_hr,

    COALESCE((
      SELECT count(*)::INT
        FROM public.post_likes pl
       WHERE pl.post_id = up.id
    ), 0) AS like_count,
    EXISTS (
      SELECT 1
        FROM public.post_likes pl2
       WHERE pl2.post_id = up.id
         AND pl2.user_id = _caller
    ) AS liked_by_me,
    COALESCE((
      SELECT count(*)::INT
        FROM public.post_comments pc
       WHERE pc.post_id = up.id
         AND COALESCE(pc.moderation_hidden, false) = false
         AND NOT public._is_user_socially_suspended(pc.user_id)
         AND (
           pc.parent_comment_id IS NULL
           OR EXISTS (
             SELECT 1
               FROM public.post_comments parent
              WHERE parent.id = pc.parent_comment_id
                AND COALESCE(parent.moderation_hidden, false) = false
                AND NOT public._is_user_socially_suspended(parent.user_id)
           )
         )
    ), 0) AS comment_count,

    up.muscle_volumes AS muscle_volumes,
    up.hr_zone_data AS hr_zone_data,
    NULLIF(up.passport_payload, '{}'::jsonb) AS passport_payload,
    up.image_urls AS image_urls

  FROM public.user_posts up
  JOIN visible_users vu ON vu.user_id = up.user_id
  JOIN public.user_profiles prof ON prof.id = up.user_id
  WHERE up.deleted = false
    AND COALESCE(up.moderation_hidden, false) = false
    AND public._can_view_post(_caller, up.id)
    AND (
      _cursor_ts IS NULL
      OR up.created_at < _cursor_ts
      OR (up.created_at = _cursor_ts AND up.id < cursor_post_id)
    )
  ORDER BY up.created_at DESC, up.id DESC
  LIMIT LEAST(GREATEST(lim, 1), 50);
END;
$$;


ALTER FUNCTION "public"."get_social_feed"("lim" integer, "cursor_post_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_unread_notification_count"() RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _count INT;
BEGIN
  SELECT count(*)::int INTO _count
    FROM notifications
   WHERE user_id = auth.uid()
     AND read = false;
  RETURN _count;
END;
$$;


ALTER FUNCTION "public"."get_unread_notification_count"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_user_feed"("target_user_id" "uuid", "lim" integer DEFAULT 20, "cursor_post_id" "uuid" DEFAULT NULL::"uuid") RETURNS TABLE("post_id" "uuid", "post_date" "date", "post_type" "text", "caption" "text", "image_url" "text", "workout_name" "text", "exercise_count" integer, "total_volume_kg" double precision, "duration_seconds" integer, "activity_type_label" "text", "total_distance_m" double precision, "total_activity_seconds" integer, "avg_hr" integer, "total_calories" integer, "sleep_seconds" integer, "total_steps" integer, "resting_hr" integer, "like_count" integer, "liked_by_me" boolean, "comment_count" integer, "muscle_volumes" "jsonb", "hr_zone_data" "jsonb", "passport_payload" "jsonb", "image_urls" "text"[])
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _cursor_ts TIMESTAMPTZ;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT public._can_see_user(_caller, target_user_id) THEN
    RETURN;
  END IF;

  IF cursor_post_id IS NOT NULL THEN
    SELECT up.created_at
      INTO _cursor_ts
      FROM public.user_posts up
     WHERE up.id = cursor_post_id;
  END IF;

  RETURN QUERY
  SELECT
    up.id AS post_id,
    up.post_date AS post_date,
    up.post_type AS post_type,
    up.caption AS caption,
    up.image_url AS image_url,

    CASE WHEN up.post_type = 'workout' THEN
      (SELECT w.name FROM public.workouts w WHERE w.id = up.workout_id)
    END AS workout_name,
    CASE WHEN up.post_type = 'workout' THEN
      (
        SELECT count(*)::INT
          FROM public.workout_exercises we
         WHERE we.workout_id = up.workout_id
      )
    END AS exercise_count,
    CASE WHEN up.post_type = 'workout' THEN
      COALESCE((
        SELECT sum(
          COALESCE((to_jsonb(es)->>'weight_kg')::double precision, 0)
          * COALESCE(es.reps, 0)
        )
          FROM public.workout_exercises we
          JOIN public.exercise_sets es ON es.workout_exercise_id = we.id
         WHERE we.workout_id = up.workout_id
      ), 0)::double precision
    END AS total_volume_kg,
    CASE WHEN up.post_type = 'workout' THEN
      (SELECT w.duration_seconds FROM public.workouts w WHERE w.id = up.workout_id)
    END AS duration_seconds,

    CASE WHEN up.post_type = 'activity' THEN
      (SELECT ha.activity_type FROM public.health_activities ha WHERE ha.id = up.activity_id)
    END AS activity_type_label,
    CASE WHEN up.post_type = 'activity' THEN
      COALESCE((SELECT ha.distance_m FROM public.health_activities ha WHERE ha.id = up.activity_id), 0)::double precision
    END AS total_distance_m,
    CASE WHEN up.post_type = 'activity' THEN
      COALESCE((SELECT ha.duration_seconds FROM public.health_activities ha WHERE ha.id = up.activity_id), 0)::INT
    END AS total_activity_seconds,
    CASE WHEN up.post_type = 'activity' THEN
      COALESCE((SELECT ha.avg_hr FROM public.health_activities ha WHERE ha.id = up.activity_id), 0)::INT
    END AS avg_hr,

    CASE WHEN up.post_type = 'daily' AND public._can_see_section(_caller, up.user_id, 'show_nutrition') THEN
      COALESCE((
        SELECT sum(COALESCE(fl.calories, 0) * COALESCE(fl.quantity, 1))::INT
          FROM public.food_logs fl
          JOIN public.user_profiles prof ON prof.id = up.user_id
         WHERE fl.user_id = up.user_id
           AND (fl.logged_at AT TIME ZONE COALESCE(NULLIF(prof.timezone, ''), 'UTC'))::date = up.post_date
      ), 0)
    ELSE 0
    END AS total_calories,
    CASE WHEN up.post_type = 'daily' AND public._can_see_section(_caller, up.user_id, 'show_sleep') THEN
      COALESCE((
        SELECT hs.sleep_seconds
          FROM public.health_daily_summaries hs
         WHERE hs.user_id = up.user_id
           AND hs.summary_date = up.post_date
         LIMIT 1
      ), 0)
    ELSE 0
    END AS sleep_seconds,
    CASE WHEN up.post_type = 'daily' AND public._can_see_section(_caller, up.user_id, 'show_sleep') THEN
      COALESCE((
        SELECT hs.steps
          FROM public.health_daily_summaries hs
         WHERE hs.user_id = up.user_id
           AND hs.summary_date = up.post_date
         LIMIT 1
      ), 0)
    ELSE 0
    END AS total_steps,
    CASE WHEN up.post_type = 'daily' AND public._can_see_section(_caller, up.user_id, 'show_sleep') THEN
      COALESCE((
        SELECT hs.resting_hr
          FROM public.health_daily_summaries hs
         WHERE hs.user_id = up.user_id
           AND hs.summary_date = up.post_date
         LIMIT 1
      ), 0)
    ELSE 0
    END AS resting_hr,

    COALESCE((
      SELECT count(*)::INT
        FROM public.post_likes pl
       WHERE pl.post_id = up.id
    ), 0) AS like_count,
    EXISTS (
      SELECT 1
        FROM public.post_likes pl2
       WHERE pl2.post_id = up.id
         AND pl2.user_id = _caller
    ) AS liked_by_me,
    COALESCE((
      SELECT count(*)::INT
        FROM public.post_comments pc
       WHERE pc.post_id = up.id
         AND COALESCE(pc.moderation_hidden, false) = false
         AND NOT public._is_user_socially_suspended(pc.user_id)
         AND (
           pc.parent_comment_id IS NULL
           OR EXISTS (
             SELECT 1
               FROM public.post_comments parent
              WHERE parent.id = pc.parent_comment_id
                AND COALESCE(parent.moderation_hidden, false) = false
                AND NOT public._is_user_socially_suspended(parent.user_id)
           )
         )
    ), 0) AS comment_count,

    up.muscle_volumes AS muscle_volumes,
    up.hr_zone_data AS hr_zone_data,
    NULLIF(up.passport_payload, '{}'::jsonb) AS passport_payload,
    up.image_urls AS image_urls

  FROM public.user_posts up
  WHERE up.user_id = target_user_id
    AND up.deleted = false
    AND COALESCE(up.moderation_hidden, false) = false
    AND public._can_view_post(_caller, up.id)
    AND (
      _cursor_ts IS NULL
      OR up.created_at < _cursor_ts
      OR (up.created_at = _cursor_ts AND up.id < cursor_post_id)
    )
  ORDER BY up.created_at DESC, up.id DESC
  LIMIT LEAST(GREATEST(lim, 1), 50);
END;
$$;


ALTER FUNCTION "public"."get_user_feed"("target_user_id" "uuid", "lim" integer, "cursor_post_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_user_personal_records"("target_user_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_exercises jsonb;
  v_cardio jsonb;
  v_year_start timestamptz := date_trunc('year', now());
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT _can_see_section(v_caller, target_user_id, 'show_workouts') THEN
    RETURN jsonb_build_object('error', 'workouts_private');
  END IF;

  WITH raw_sets AS (
    SELECT
      COALESCE(
        'exercise:' || we.exercise_id::text,
        'user_exercise:' || we.user_exercise_id::text,
        'label:' || public.build_exercise_display_name(
          COALESCE(e.canonical_name, ue.canonical_name),
          COALESCE(e.variation, ue.variation)
        ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
      ) AS exercise_key,
      public.build_exercise_display_name(
        COALESCE(e.canonical_name, ue.canonical_name),
        COALESCE(e.variation, ue.variation)
      ) AS display_name,
      COALESCE(e.equipment, ue.equipment, '') AS equipment,
      COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision AS load_kg,
      COALESCE(es.reps, 0)::int AS reps,
      (
        COALESCE(es.effective_total_resistance_kg, es.weight_kg) *
        COALESCE(es.reps, 0)
      )::double precision AS volume_kg,
      w.logged_at,
      w.id AS workout_id,
      es.set_number
    FROM public.exercise_sets es
    JOIN public.workout_exercises we ON we.id = es.workout_exercise_id
    JOIN public.workouts w ON w.id = we.workout_id
    LEFT JOIN public.exercises e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
    WHERE w.user_id = target_user_id
      AND es.is_completed = true
      AND COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
  ),
  ranked_sets AS (
    SELECT
      raw_sets.*,
      ROW_NUMBER() OVER (
        PARTITION BY exercise_key
        ORDER BY volume_kg DESC, load_kg DESC, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS volume_rank
    FROM raw_sets
  )
  SELECT COALESCE(jsonb_object_agg(exercise_key, jsonb_build_object(
    'exercise_key', exercise_key,
    'display_name', display_name,
    'equipment', equipment,
    'best_weight_kg', best_weight_kg,
    'best_volume_kg', best_volume_kg,
    'best_volume_weight_kg', best_volume_weight_kg,
    'best_volume_reps', best_volume_reps,
    'total_volume_kg', total_volume_kg,
    'set_count', set_count
  )), '{}'::jsonb)
  INTO v_exercises
  FROM (
    SELECT
      exercise_key,
      display_name,
      equipment,
      MAX(load_kg) AS best_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN volume_kg END) AS best_volume_kg,
      MAX(CASE WHEN volume_rank = 1 THEN load_kg END) AS best_volume_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN reps END) AS best_volume_reps,
      SUM(volume_kg) AS total_volume_kg,
      COUNT(*) AS set_count
    FROM ranked_sets
    GROUP BY 1, 2, 3
  ) sub;

  SELECT COALESCE(jsonb_object_agg(activity_type, cardio_obj), '{}'::jsonb)
  INTO v_cardio
  FROM (
    SELECT
      activity_type,
      jsonb_build_object(
        'best_distance_m', MAX(distance_m),
        'best_duration_s', MAX(duration_seconds),
        'total_distance_m', SUM(distance_m),
        'activity_count', COUNT(*)
      ) AS cardio_obj
    FROM public.health_activities
    WHERE user_id = target_user_id
      AND activity_type NOT IN ('strength_training', 'other', 'running')
    GROUP BY activity_type

    UNION ALL

    SELECT
      'running' AS activity_type,
      jsonb_build_object(
        'best_distance_m', MAX(distance_m),
        'best_duration_s', MAX(duration_seconds),
        'total_distance_m', SUM(distance_m),
        'activity_count', COUNT(*),
        'best_1mi_s', MIN(CASE WHEN distance_m BETWEEN 1529 AND 1690 THEN duration_seconds END),
        'best_5k_s', MIN(CASE WHEN distance_m BETWEEN 4750 AND 5250 THEN duration_seconds END),
        'best_10k_s', MIN(CASE WHEN distance_m BETWEEN 9500 AND 10500 THEN duration_seconds END),
        'best_half_marathon_s', MIN(CASE WHEN distance_m BETWEEN 20043 AND 22153 THEN duration_seconds END),
        'best_marathon_s', MIN(CASE WHEN distance_m BETWEEN 40085 AND 44305 THEN duration_seconds END),
        'total_distance_year_m', COALESCE(SUM(CASE WHEN start_time >= v_year_start THEN distance_m END), 0),
        'activity_count_year', COALESCE(SUM(CASE WHEN start_time >= v_year_start THEN 1 ELSE 0 END)::int, 0)
      ) AS cardio_obj
    FROM public.health_activities
    WHERE user_id = target_user_id
      AND activity_type = 'running'
    HAVING COUNT(*) > 0
  ) sub;

  RETURN jsonb_build_object(
    'exercise_records', v_exercises,
    'cardio_records', v_cardio
  );
END;
$$;


ALTER FUNCTION "public"."get_user_personal_records"("target_user_id" "uuid") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."get_user_personal_records"("target_user_id" "uuid") IS 'Returns another user''s exercise and cardio personal records when the caller can view workouts. Returns {"error":"workouts_private"} when the target keeps workouts private.';



CREATE OR REPLACE FUNCTION "public"."get_user_profile"("target_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller            UUID := auth.uid();
  _profile           RECORD;
  _follow_status     TEXT := 'none';
  _is_following      BOOLEAN := false;
  _is_follower       BOOLEAN := false;
  _follower_count    BIGINT;
  _following_count   BIGINT;
  _can_view_hardware BOOLEAN := false;
  _pinned_hardware   UUID[] := '{}'::uuid[];
  _result            JSONB;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_blocks
    WHERE (blocker_id = _caller AND blocked_id = target_id)
       OR (blocker_id = target_id AND blocked_id = _caller)
  ) THEN
    RETURN NULL;
  END IF;

  IF _caller <> target_id AND public._is_user_socially_suspended(target_id) THEN
    RETURN NULL;
  END IF;

  SELECT *
    INTO _profile
    FROM public.user_profiles
   WHERE id = target_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.user_follows
     WHERE follower_id = _caller
       AND following_id = target_id
       AND status = 'accepted'
  ) INTO _is_following;

  SELECT EXISTS (
    SELECT 1 FROM public.user_follows
     WHERE follower_id = target_id
       AND following_id = _caller
       AND status = 'accepted'
  ) INTO _is_follower;

  IF NOT _is_following AND EXISTS (
    SELECT 1 FROM public.user_follows
     WHERE follower_id = _caller
       AND following_id = target_id
       AND status = 'pending'
  ) THEN
    _follow_status := 'pending';
  ELSIF _is_following AND _is_follower THEN
    _follow_status := 'mutual';
  ELSIF _is_following THEN
    _follow_status := 'following';
  ELSE
    _follow_status := 'none';
  END IF;

  SELECT count(*)
    INTO _follower_count
    FROM public.user_follows uf
   WHERE uf.following_id = target_id
     AND uf.status = 'accepted'
     AND NOT public._is_user_socially_suspended(uf.follower_id);

  SELECT count(*)
    INTO _following_count
    FROM public.user_follows uf
   WHERE uf.follower_id = target_id
     AND uf.status = 'accepted'
     AND NOT public._is_user_socially_suspended(uf.following_id);

  _can_view_hardware := public._can_see_section(
    _caller,
    target_id,
    'show_hardware'
  );

  IF _can_view_hardware THEN
    SELECT COALESCE(array_agg(uep.id ORDER BY uep.pin_order), '{}'::uuid[])
      INTO _pinned_hardware
      FROM public.user_event_participations uep
     WHERE uep.user_id = target_id
       AND uep.is_pinned_highlight = true;
  END IF;

  _result := jsonb_build_object(
    'id', _profile.id,
    'username', _profile.username,
    'display_name', _profile.display_name,
    'avatar_url', _profile.avatar_url,
    'is_public', _profile.is_public,
    'follow_status', _follow_status,
    'follower_count', _follower_count,
    'following_count', _following_count,
    'created_at', _profile.created_at,
    'can_view_hardware', _can_view_hardware,
    'pinned_hardware', to_jsonb(COALESCE(_pinned_hardware, '{}'::uuid[]))
  );

  IF _profile.is_public OR _is_following OR _caller = target_id THEN
    _result := _result || jsonb_build_object('bio', _profile.bio);
  END IF;

  IF _caller = target_id THEN
    _result := _result || jsonb_build_object(
      'privacy_settings', _profile.privacy_settings
    );
  END IF;

  RETURN _result;
END;
$$;


ALTER FUNCTION "public"."get_user_profile"("target_id" "uuid") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."get_user_profile"("target_id" "uuid") IS 'Returns social profile data plus can_view_hardware and pinned_hardware for Passport UI.';



CREATE OR REPLACE FUNCTION "public"."get_user_profile_stats"("target_user_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _result JSONB := '{}'::jsonb;
  _val    RECORD;
  _can_workouts  BOOLEAN;
  _can_nutrition  BOOLEAN;
  _can_sleep      BOOLEAN;
  _can_routines   BOOLEAN;
  _member_since   TIMESTAMPTZ;
  _year_start     DATE := date_trunc('year', current_date)::date;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  IF NOT _can_see_user(_caller, target_user_id) THEN
    RETURN NULL;
  END IF;

  _can_workouts  := _can_see_section(_caller, target_user_id, 'show_workouts');
  _can_nutrition := _can_see_section(_caller, target_user_id, 'show_nutrition');
  _can_sleep     := _can_see_section(_caller, target_user_id, 'show_sleep');
  _can_routines  := _can_see_section(_caller, target_user_id, 'show_routines');

  -- Member since (always visible)
  SELECT created_at INTO _member_since
  FROM user_profiles WHERE id = target_user_id;

  _result := jsonb_build_object('member_since', _member_since);

  -- Workout stats — all-time + this year
  IF _can_workouts THEN
    _result := _result || jsonb_build_object(
      'workout_count_30d', (
        SELECT count(*) FROM workouts
        WHERE user_id = target_user_id
          AND created_at >= now() - interval '30 days'
      ),
      'total_workouts', (
        SELECT count(*) FROM workouts WHERE user_id = target_user_id
      ),
      'total_volume_kg', (
        SELECT COALESCE(SUM(es.weight_kg * es.reps), 0)
        FROM exercise_sets es
        JOIN workout_exercises we ON we.id = es.workout_exercise_id
        JOIN workouts w ON w.id = we.workout_id
        WHERE w.user_id = target_user_id
          AND es.is_completed = true
      ),
      'total_distance_m', (
        SELECT COALESCE(SUM(distance_m), 0)
        FROM health_activities
        WHERE user_id = target_user_id
      ),
      -- Year-scoped workout stats
      'year_workouts', (
        SELECT count(*) FROM workouts
        WHERE user_id = target_user_id
          AND created_at >= _year_start
      ),
      'year_volume_kg', (
        SELECT COALESCE(SUM(es.weight_kg * es.reps), 0)
        FROM exercise_sets es
        JOIN workout_exercises we ON we.id = es.workout_exercise_id
        JOIN workouts w ON w.id = we.workout_id
        WHERE w.user_id = target_user_id
          AND es.is_completed = true
          AND w.created_at >= _year_start
      ),
      'year_distance_m', (
        SELECT COALESCE(SUM(distance_m), 0)
        FROM health_activities
        WHERE user_id = target_user_id
          AND start_time >= _year_start
      )
    );
  END IF;

  -- Nutrition stats
  IF _can_nutrition THEN
    _result := _result || jsonb_build_object(
      'avg_calories', (
        SELECT ROUND(AVG(daily_cal)::numeric, 0)
        FROM (
          SELECT SUM(calories) AS daily_cal
          FROM food_logs
          WHERE user_id = target_user_id
            AND logged_at >= now() - interval '30 days'
          GROUP BY logged_at::date
        ) sub
      ),
      'year_avg_calories', (
        SELECT ROUND(AVG(daily_cal)::numeric, 0)
        FROM (
          SELECT SUM(calories) AS daily_cal
          FROM food_logs
          WHERE user_id = target_user_id
            AND logged_at >= _year_start
          GROUP BY logged_at::date
        ) sub
      )
    );
  END IF;

  -- Sleep stats
  IF _can_sleep THEN
    _result := _result || jsonb_build_object(
      'avg_sleep_seconds', (
        SELECT ROUND(AVG(sleep_seconds)::numeric, 0)
        FROM health_daily_summaries
        WHERE user_id = target_user_id
          AND summary_date >= (current_date - 30)
          AND sleep_seconds > 0
      ),
      'year_avg_sleep_seconds', (
        SELECT ROUND(AVG(sleep_seconds)::numeric, 0)
        FROM health_daily_summaries
        WHERE user_id = target_user_id
          AND summary_date >= _year_start
          AND sleep_seconds > 0
      )
    );
  END IF;

  -- Shared routine count
  IF _can_routines THEN
    _result := _result || jsonb_build_object(
      'shared_routine_count', (
        SELECT count(*)
        FROM routines
        WHERE user_id = target_user_id
          AND is_shared = true
      )
    );
  END IF;

  RETURN _result;
END;
$$;


ALTER FUNCTION "public"."get_user_profile_stats"("target_user_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_user_shared_routines"("target_user_id" "uuid", "lim" integer DEFAULT 20) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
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
        SELECT set_number, target_reps, target_weight_kg, target_rpe, set_type
        FROM routine_sets
        WHERE routine_exercise_id = _re.id
        ORDER BY set_number
      LOOP
        _sets := _sets || jsonb_build_object(
          'set_number', _rs.set_number,
          'target_reps', _rs.target_reps,
          'target_weight_kg', _rs.target_weight_kg,
          'target_rpe', _rs.target_rpe,
          'set_type', _rs.set_type
        );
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
$$;


ALTER FUNCTION "public"."get_user_shared_routines"("target_user_id" "uuid", "lim" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_workouts_with_details"("p_limit" integer DEFAULT 10, "p_workout_id" integer DEFAULT NULL::integer) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  calling_uid uuid := auth.uid();
BEGIN
  RETURN (
    SELECT COALESCE(jsonb_agg(w_obj ORDER BY w_logged DESC), '[]'::jsonb)
    FROM (
      SELECT
        w.logged_at AS w_logged,
        jsonb_build_object(
          'id',                   w.id,
          'planned_workout_id',   w.planned_workout_id,
          'name',                 COALESCE(w.name, ''),
          'workout_date',         COALESCE(w.workout_date::text, ''),
          'duration_seconds',     COALESCE(w.duration_seconds, 0),
          'average_hr',           w.average_hr,
          'max_hr',               w.max_hr,
          'completion_status',    COALESCE(w.completion_status, 'finalized'),
          'metrics_sync_state',   COALESCE(w.metrics_sync_state, 'unavailable'),
          'hr_sample_count',      COALESCE(w.hr_sample_count, 0),
          'hr_source',            w.hr_source,
          'hr_source_id',         w.hr_source_id,
          'hr_source_name',       w.hr_source_name,
          'hr_source_metadata',   w.hr_source_metadata,
          'hr_last_reconcile_at', w.hr_last_reconcile_at,
          'notes',                COALESCE(w.notes, ''),
          'created_at',           w.created_at,
          'logged_at',            w.logged_at,
          'exercises',            COALESCE((
            SELECT jsonb_agg(
              jsonb_build_object(
                'exercise_key',     COALESCE(
                                      'exercise:' || we.exercise_id::text,
                                      'user_exercise:' || we.user_exercise_id::text,
                                      'label:' || public.resolve_exercise_display_name(
                                        COALESCE(e.canonical_name, ue.canonical_name),
                                        COALESCE(e.variation, ue.variation)
                                      ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
                                    ),
                'display_name',     public.resolve_exercise_display_name(
                                      COALESCE(e.canonical_name, ue.canonical_name),
                                      COALESCE(e.variation, ue.variation)
                                    ),
                'exercise_name',    public.resolve_exercise_display_name(
                                      COALESCE(e.canonical_name, ue.canonical_name),
                                      COALESCE(e.variation, ue.variation)
                                    ),
                'exercise_id',      we.exercise_id,
                'user_exercise_id', we.user_exercise_id,
                'equipment',        COALESCE(e.equipment, ue.equipment, ''),
                'notes',            COALESCE(we.notes, ''),
                'sets',             COALESCE((
                  SELECT jsonb_agg(
                    jsonb_build_object(
                      'id',                             es.id,
                      'set_number',                     es.set_number,
                      'reps',                           COALESCE(es.reps, 0),
                      'weight_kg',                      COALESCE(es.weight_kg, 0),
                      'entered_weight',                 COALESCE(es.entered_weight, 0),
                      'entered_unit',                   COALESCE(es.entered_unit, 'lb'),
                      'rpe',                            es.rpe,
                      'is_completed',                   COALESCE(es.is_completed, false),
                      'notes',                          COALESCE(es.notes, ''),
                      'set_type',                       es.set_type,
                      'logged_at',                      es.logged_at,
                      'time_seconds',                   es.time_seconds,
                      'distance_meters',                es.distance_meters,
                      'calories',                       es.calories,
                      'equipment_instance_id',          es.equipment_instance_id,
                      'equipment_model_id',             es.equipment_model_id,
                      'entry_mode',                     es.entry_mode,
                      'entered_value_kg',               es.entered_value_kg,
                      'added_total_resistance_kg',      es.added_total_resistance_kg,
                      'effective_total_resistance_kg',  es.effective_total_resistance_kg,
                      'base_resistance_snapshot_kg',    es.base_resistance_snapshot_kg,
                      'calculator_version',             COALESCE(es.calculator_version, 1),
                      'equipment_snapshot',             es.equipment_snapshot,
                      'calculation_snapshot',           es.calculation_snapshot
                    )
                    ORDER BY es.set_number
                  )
                  FROM public.exercise_sets es
                  WHERE es.workout_exercise_id = we.id
                ), '[]'::jsonb)
              )
              ORDER BY we.order_index
            )
            FROM public.workout_exercises we
            LEFT JOIN public.exercises e ON e.id = we.exercise_id
            LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
            WHERE we.workout_id = w.id
          ), '[]'::jsonb)
        ) AS w_obj
      FROM public.workouts w
      WHERE w.user_id = calling_uid
        AND (p_workout_id IS NULL OR w.id = p_workout_id)
      ORDER BY w.logged_at DESC
      LIMIT p_limit
    ) sub
  );
END;
$$;


ALTER FUNCTION "public"."get_workouts_with_details"("p_limit" integer, "p_workout_id" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."handle_new_auth_user"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
declare
  safe_display_name text := left(
    coalesce(
      nullif(btrim(new.raw_user_meta_data ->> 'display_name'), ''),
      nullif(btrim(new.raw_user_meta_data ->> 'displayName'), ''),
      nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
      nullif(btrim(new.raw_user_meta_data ->> 'name'), '')
    ),
    80
  );
  requested_username text := lower(btrim(coalesce(new.raw_user_meta_data ->> 'username', '')));
  safe_username text := case
    when requested_username ~ '^[a-z0-9_]{3,24}$' then requested_username
    else null
  end;
begin
  insert into public.profiles (id, display_name, created_at)
  values (new.id, safe_display_name, now())
  on conflict (id) do update
    set display_name = excluded.display_name
  where nullif(btrim(public.profiles.display_name), '') is null
    and excluded.display_name is not null;

  if safe_username is not null and exists (
    select 1
    from public.user_profiles profile
    where lower(profile.username) = safe_username
      and profile.id <> new.id
  ) then
    raise exception 'that username is already taken.' using errcode = '23505';
  end if;

  begin
    insert into public.user_profiles (id, display_name, username)
    values (new.id, safe_display_name, safe_username)
    on conflict (id) do update
      set
        display_name = case
          when nullif(btrim(public.user_profiles.display_name), '') is null
            then excluded.display_name
          else public.user_profiles.display_name
        end,
        username = case
          when nullif(btrim(public.user_profiles.username), '') is null
            then excluded.username
          else public.user_profiles.username
        end,
        updated_at = now()
    where (
        nullif(btrim(public.user_profiles.display_name), '') is null
        and excluded.display_name is not null
      )
      or (
        nullif(btrim(public.user_profiles.username), '') is null
        and excluded.username is not null
      );
  exception
    when unique_violation then
      if safe_username is not null then
        raise exception 'that username is already taken.' using errcode = '23505';
      end if;

      raise;
  end;

  insert into public.user_settings (id, user_id, created_at, updated_at)
  values (new.id, new.id, now(), now())
  on conflict (user_id) do nothing;

  return new;
end;
$_$;


ALTER FUNCTION "public"."handle_new_auth_user"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."has_unread_activity"("p_last_seen_at" timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _cutoff TIMESTAMPTZ;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  _cutoff := COALESCE(p_last_seen_at, now() - interval '14 days');

  IF EXISTS (
    SELECT 1
    FROM public.workouts w
    WHERE w.user_id = _caller
      AND w.logged_at > _cutoff
    LIMIT 1
  ) THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.health_activities ha
    WHERE ha.user_id = _caller
      AND ha.start_time > _cutoff
    LIMIT 1
  ) THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.notifications n
    WHERE n.user_id = _caller
      AND n.created_at > _cutoff
      AND n.read = false
    LIMIT 1
  ) THEN
    RETURN true;
  END IF;

  RETURN false;
END;
$$;


ALTER FUNCTION "public"."has_unread_activity"("p_last_seen_at" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."health_activity_local_date"("p_user_id" "uuid", "p_start_time" timestamp with time zone) RETURNS "date"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_timezone text := 'UTC';
BEGIN
  SELECT COALESCE(NULLIF(up.timezone, ''), 'UTC')
    INTO v_timezone
    FROM public.user_profiles up
   WHERE up.id = p_user_id;

  IF v_timezone IS NULL OR btrim(v_timezone) = '' THEN
    v_timezone := 'UTC';
  END IF;

  BEGIN
    RETURN (p_start_time AT TIME ZONE v_timezone)::date;
  EXCEPTION WHEN OTHERS THEN
    RETURN (p_start_time AT TIME ZONE 'UTC')::date;
  END;
END;
$$;


ALTER FUNCTION "public"."health_activity_local_date"("p_user_id" "uuid", "p_start_time" timestamp with time zone) OWNER TO "postgres";


COMMENT ON FUNCTION "public"."health_activity_local_date"("p_user_id" "uuid", "p_start_time" timestamp with time zone) IS 'Returns a health activity start date bucketed in the owning user profile timezone.';



CREATE OR REPLACE FUNCTION "public"."heartbeat_arena_room_participant"("p_participant_id" "uuid", "p_room_id" "uuid" DEFAULT NULL::"uuid") RETURNS TABLE("participant_id" "uuid", "room_id" "uuid", "connection_status" "text", "last_seen_at" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  updated_room_id uuid;
begin
  if current_user_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  return query
    with updated as (
      update public.arena_room_participants participant
      set
        connection_status = 'active',
        left_at = null,
        last_seen_at = now(),
        resume_expires_at = null
      from public.arena_rooms room
      where room.id = participant.room_id
        and room.status in ('draft', 'lobby_open', 'staging', 'countdown_ready', 'active', 'cooldown')
        and participant.id = p_participant_id
        and participant.user_id = current_user_id
        and participant.connection_status in ('active', 'resumable')
        and (p_room_id is null or participant.room_id = p_room_id)
      returning participant.id, participant.room_id, participant.connection_status, participant.last_seen_at
    )
    select updated.id, updated.room_id, updated.connection_status, updated.last_seen_at
    from updated;

  select participant.room_id
  into updated_room_id
  from public.arena_room_participants participant
  where participant.id = p_participant_id
    and participant.user_id = current_user_id;

  perform public.reconcile_arena_room(updated_room_id);
end;
$$;


ALTER FUNCTION "public"."heartbeat_arena_room_participant"("p_participant_id" "uuid", "p_room_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."hevy_normalize_title"("input" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO 'public'
    AS $_$
  select lower(
    trim(
      regexp_replace(
        translate(
          normalize(coalesce(input, ''), NFKC),
          '‘’‚‛“”„‟‐‑‒–—―',
          $hevy$''''""""------$hevy$
        ),
        '\s+',
        ' ',
        'g'
      )
    )
  );
$_$;


ALTER FUNCTION "public"."hevy_normalize_title"("input" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."hide_comment"("p_comment_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text", "p_hidden_reason" "text", "p_action_source" "text" DEFAULT 'admin'::"text", "p_report_id" "uuid" DEFAULT NULL::"uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _actor UUID := public._assert_moderation_actor_user_id(p_actor_user_id);
  _note TEXT := public._normalize_moderation_note(p_reviewer_note, true);
  _reason TEXT := public._normalize_moderation_reason(p_hidden_reason);
  _source TEXT := public._normalize_moderation_action_source(p_action_source);
  _owner UUID;
  _report public.content_reports%ROWTYPE;
BEGIN
  SELECT pc.user_id
    INTO _owner
    FROM public.post_comments pc
   WHERE pc.id = p_comment_id
   FOR UPDATE;

  IF _owner IS NULL THEN
    RAISE EXCEPTION 'Comment not found';
  END IF;

  IF p_report_id IS NOT NULL THEN
    SELECT *
      INTO _report
      FROM public.content_reports cr
     WHERE cr.id = p_report_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Report not found';
    END IF;

    IF _report.target_type <> 'comment' OR _report.target_id <> p_comment_id THEN
      RAISE EXCEPTION 'Report target does not match comment';
    END IF;
  END IF;

  UPDATE public.post_comments
     SET moderation_hidden = true,
         moderation_hidden_reason = _reason,
         moderation_hidden_source = _source,
         moderation_hidden_at = now(),
         moderation_hidden_by_user_id = _actor,
         moderation_restored_at = NULL,
         moderation_restored_by_user_id = NULL
   WHERE id = p_comment_id;

  IF p_report_id IS NOT NULL THEN
    UPDATE public.content_reports
       SET status = 'resolved',
           reviewer_user_id = _actor,
           reviewer_note = _note,
           resolution_code = 'action_hide_comment',
           resolved_at = now()
     WHERE id = p_report_id;
  END IF;

  PERFORM public._insert_moderation_action_log(
    p_report_id,
    _actor,
    'moderator',
    'comment_hidden',
    'comment',
    p_comment_id,
    _owner,
    jsonb_build_object(
      'reviewer_note', _note,
      'hidden_reason', _reason,
      'action_source', _source
    )
  );

  RETURN jsonb_build_object(
    'comment_id', p_comment_id,
    'moderation_hidden', true,
    'report_id', p_report_id
  );
END;
$$;


ALTER FUNCTION "public"."hide_comment"("p_comment_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text", "p_hidden_reason" "text", "p_action_source" "text", "p_report_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."hide_post"("p_post_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text", "p_hidden_reason" "text", "p_action_source" "text" DEFAULT 'admin'::"text", "p_report_id" "uuid" DEFAULT NULL::"uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _actor UUID := public._assert_moderation_actor_user_id(p_actor_user_id);
  _note TEXT := public._normalize_moderation_note(p_reviewer_note, true);
  _reason TEXT := public._normalize_moderation_reason(p_hidden_reason);
  _source TEXT := public._normalize_moderation_action_source(p_action_source);
  _owner UUID;
  _report public.content_reports%ROWTYPE;
BEGIN
  SELECT up.user_id
    INTO _owner
    FROM public.user_posts up
   WHERE up.id = p_post_id
   FOR UPDATE;

  IF _owner IS NULL THEN
    RAISE EXCEPTION 'Post not found';
  END IF;

  IF p_report_id IS NOT NULL THEN
    SELECT *
      INTO _report
      FROM public.content_reports cr
     WHERE cr.id = p_report_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Report not found';
    END IF;

    IF _report.target_type <> 'post' OR _report.target_id <> p_post_id THEN
      RAISE EXCEPTION 'Report target does not match post';
    END IF;
  END IF;

  UPDATE public.user_posts
     SET moderation_hidden = true,
         moderation_hidden_reason = _reason,
         moderation_hidden_source = _source,
         moderation_hidden_at = now(),
         moderation_hidden_by_user_id = _actor,
         moderation_restored_at = NULL,
         moderation_restored_by_user_id = NULL,
         updated_at = now()
   WHERE id = p_post_id;

  IF p_report_id IS NOT NULL THEN
    UPDATE public.content_reports
       SET status = 'resolved',
           reviewer_user_id = _actor,
           reviewer_note = _note,
           resolution_code = 'action_hide_post',
           resolved_at = now()
     WHERE id = p_report_id;
  END IF;

  PERFORM public._insert_moderation_action_log(
    p_report_id,
    _actor,
    'moderator',
    'post_hidden',
    'post',
    p_post_id,
    _owner,
    jsonb_build_object(
      'reviewer_note', _note,
      'hidden_reason', _reason,
      'action_source', _source
    )
  );

  RETURN jsonb_build_object(
    'post_id', p_post_id,
    'moderation_hidden', true,
    'report_id', p_report_id
  );
END;
$$;


ALTER FUNCTION "public"."hide_post"("p_post_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text", "p_hidden_reason" "text", "p_action_source" "text", "p_report_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."import_hevy_workout"("payload" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $_$
declare
  v_user_id uuid := auth.uid();
  v_workout_id bigint;
  v_workout_name text := left(coalesce(payload->>'name', 'Workout'), 200);
  v_workout_date date := nullif(payload->>'workout_date', '')::date;
  v_logged_at timestamptz := coalesce((payload->>'logged_at')::timestamptz, now());
  v_duration_seconds integer := greatest(coalesce((payload->>'duration_seconds')::integer, 0), 0);
  v_notes text := left(coalesce(payload->>'notes', ''), 2000);
  v_external_id text := nullif(payload->>'external_id', '');
  v_exercises jsonb := coalesce(payload->'exercises', '[]'::jsonb);
  v_logged_at_utc_second text;
  v_exercise_count integer;
  v_set_count integer;
  v_external_fingerprint text;
  v_inserted boolean := false;
  v_resolved_count integer := 0;
  v_ambiguous_count integer := 0;
  v_gap_count integer := 0;
  v_customs_created_or_reused integer := 0;
  v_sets_inserted integer := 0;
  v_exercise jsonb;
  v_exercise_row_id bigint;
  v_user_exercise_id uuid;
  v_set jsonb;
  v_slug text;
  v_custom jsonb;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  select count(*)
    into v_exercise_count
    from jsonb_array_elements(v_exercises);

  select coalesce(sum(jsonb_array_length(coalesce(value->'sets', '[]'::jsonb))), 0)
    into v_set_count
    from jsonb_array_elements(v_exercises);

  select
    count(*) filter (where coalesce(value->>'resolution_status', '') = 'resolved'),
    count(*) filter (where coalesce(value->>'resolution_status', '') = 'ambiguous'),
    count(*) filter (where coalesce(value->>'resolution_status', '') = 'catalog_gap')
    into v_resolved_count, v_ambiguous_count, v_gap_count
    from jsonb_array_elements(v_exercises);

  v_logged_at_utc_second :=
    to_char(
      date_trunc('second', v_logged_at at time zone 'UTC'),
      'YYYY-MM-DD"T"HH24:MI:SS'
    ) || 'Z';

  if v_external_id is null then
    v_external_fingerprint := encode(
      digest(
        v_user_id::text
          || '|hevy|'
          || v_logged_at_utc_second
          || '|'
          || v_duration_seconds::text
          || '|'
          || public.hevy_normalize_title(v_workout_name)
          || '|'
          || v_exercise_count::text
          || '|'
          || v_set_count::text,
        'sha256'
      ),
      'hex'
    );
  end if;

  insert into public.workouts (
    user_id,
    name,
    workout_date,
    duration_seconds,
    notes,
    logged_at,
    external_source,
    external_id,
    external_fingerprint
  )
  values (
    v_user_id,
    v_workout_name,
    v_workout_date,
    v_duration_seconds,
    v_notes,
    v_logged_at,
    'hevy',
    v_external_id,
    v_external_fingerprint
  )
  on conflict do nothing
  returning id into v_workout_id;

  v_inserted := v_workout_id is not null;

  if not v_inserted then
    select w.id
      into v_workout_id
      from public.workouts w
     where w.user_id = v_user_id
       and w.external_source = 'hevy'
       and (
         (v_external_id is not null and w.external_id = v_external_id)
         or (v_external_id is null and w.external_fingerprint = v_external_fingerprint)
       )
     limit 1;

    return jsonb_build_object(
      'status', 'skipped_conflict',
      'workout_id', v_workout_id,
      'resolved_count', v_resolved_count,
      'ambiguous_count', v_ambiguous_count,
      'gap_count', v_gap_count,
      'customs_created_or_reused', 0,
      'sets_inserted', 0
    );
  end if;

  for v_exercise in
    select value
      from jsonb_array_elements(v_exercises)
  loop
    v_user_exercise_id := null;
    v_custom := coalesce(v_exercise->'unresolved_custom', '{}'::jsonb);

    if nullif(v_exercise->>'exercise_id', '') is null then
      if v_custom = '{}'::jsonb then
        raise exception 'Unresolved Hevy exercise is missing unresolved_custom payload';
      end if;

      if nullif(v_custom->>'equipment', '') is null then
        raise exception 'Unresolved Hevy exercise is missing equipment';
      end if;

      v_slug := left(
        regexp_replace(
          lower(
            coalesce(v_custom->>'source', 'hevy_unresolved')
            || '-'
            || coalesce(v_custom->>'normalized_title', '')
            || '-'
            || substr(md5(coalesce(v_custom->>'normalized_title', '') || '|' || coalesce(v_custom->>'equipment', '')), 1, 8)
          ),
          '[^a-z0-9]+',
          '-',
          'g'
        ),
        80
      );
      v_slug := regexp_replace(v_slug, '(^-+|-+$)', '', 'g');

      insert into public.user_exercises (
        user_id,
        slug,
        canonical_name,
        variation,
        position,
        grip,
        equipment,
        logged_metrics,
        primary_muscle,
        secondary_muscles,
        movement_pattern,
        plane_of_motion,
        laterality,
        source,
        normalized_title
      )
      values (
        v_user_id,
        v_slug,
        left(coalesce(v_custom->>'canonical_name', v_exercise->>'exercise_name', 'Hevy Exercise'), 200),
        null,
        null,
        null,
        v_custom->>'equipment',
        coalesce(
          array(
            select jsonb_array_elements_text(coalesce(v_custom->'logged_metrics', '[]'::jsonb))
          ),
          array['weight', 'reps']::text[]
        ),
        coalesce(v_custom->>'primary_muscle', 'Full Body'),
        coalesce(
          array(
            select jsonb_array_elements_text(coalesce(v_custom->'secondary_muscles', '[]'::jsonb))
          ),
          array[]::text[]
        ),
        coalesce(v_custom->>'movement_pattern', 'Isolation'),
        coalesce(v_custom->>'plane_of_motion', 'Sagittal'),
        coalesce(v_custom->>'laterality', 'Bilateral'),
        coalesce(v_custom->>'source', 'hevy_unresolved'),
        public.hevy_normalize_title(coalesce(v_custom->>'normalized_title', v_exercise->>'exercise_name'))
      )
      on conflict (user_id, source, normalized_title, equipment)
      where source = 'hevy_unresolved'
      do update set
        canonical_name = excluded.canonical_name,
        logged_metrics = excluded.logged_metrics,
        primary_muscle = excluded.primary_muscle,
        secondary_muscles = excluded.secondary_muscles,
        movement_pattern = excluded.movement_pattern,
        plane_of_motion = excluded.plane_of_motion,
        laterality = excluded.laterality
      returning id into v_user_exercise_id;

      v_customs_created_or_reused := v_customs_created_or_reused + 1;
    end if;

    insert into public.workout_exercises (
      workout_id,
      user_id,
      exercise_id,
      user_exercise_id,
      order_index,
      notes
    )
    values (
      v_workout_id,
      v_user_id,
      nullif(v_exercise->>'exercise_id', '')::uuid,
      v_user_exercise_id,
      greatest(coalesce((v_exercise->>'order_index')::integer, 0), 0),
      left(coalesce(v_exercise->>'notes', ''), 1000)
    )
    returning id into v_exercise_row_id;

    for v_set in
      select value
        from jsonb_array_elements(coalesce(v_exercise->'sets', '[]'::jsonb))
    loop
      insert into public.exercise_sets (
        workout_exercise_id,
        set_number,
        reps,
        weight_kg,
        entered_weight,
        entered_unit,
        rpe,
        is_completed,
        notes,
        set_type,
        logged_at
      )
      values (
        v_exercise_row_id,
        greatest(coalesce((v_set->>'set_number')::integer, 1), 1),
        greatest(coalesce((v_set->>'reps')::integer, 0), 0),
        greatest(coalesce((v_set->>'weight_kg')::double precision, 0), 0),
        greatest(coalesce((v_set->>'entered_weight')::double precision, 0), 0),
        case coalesce(v_set->>'entered_unit', 'kg')
          when 'lb' then 'lb'
          else 'kg'
        end,
        nullif(v_set->>'rpe', '')::double precision,
        coalesce((v_set->>'is_completed')::boolean, true),
        left(coalesce(v_set->>'notes', ''), 1000),
        nullif(left(coalesce(v_set->>'set_type', ''), 50), ''),
        v_logged_at
      );

      v_sets_inserted := v_sets_inserted + 1;
    end loop;
  end loop;

  return jsonb_build_object(
    'status', 'inserted',
    'workout_id', v_workout_id,
    'resolved_count', v_resolved_count,
    'ambiguous_count', v_ambiguous_count,
    'gap_count', v_gap_count,
    'customs_created_or_reused', v_customs_created_or_reused,
    'sets_inserted', v_sets_inserted
  );
end;
$_$;


ALTER FUNCTION "public"."import_hevy_workout"("payload" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."insert_food_log_entry"("p_entry" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _logged_at TIMESTAMPTZ :=
    COALESCE((p_entry->>'logged_at')::timestamptz, now());
  _food_name TEXT := COALESCE(NULLIF(trim(p_entry->>'food_name'), ''), 'Unknown');
  _source TEXT := COALESCE(NULLIF(trim(p_entry->>'log_source'), ''), 'manual');
  _existing public.food_logs%ROWTYPE;
  _inserted public.food_logs%ROWTYPE;
  _write_status TEXT := 'inserted';
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF _source IN ('health_connect', 'apple_health') THEN
    SELECT *
      INTO _existing
      FROM public.food_logs fl
     WHERE fl.user_id = _caller
       AND fl.food_name = _food_name
       AND fl.logged_at = _logged_at
       AND fl.log_source = _source
     ORDER BY fl.id DESC
     LIMIT 1;

    IF _existing.id IS NOT NULL THEN
      RETURN jsonb_build_object(
        'write_status', 'already_exists',
        'food_log', to_jsonb(_existing)
      );
    END IF;
  END IF;

  _inserted := public._insert_food_log_from_json(_caller, p_entry, _logged_at);

  RETURN jsonb_build_object(
    'write_status', _write_status,
    'food_log', to_jsonb(_inserted)
  );
END;
$$;


ALTER FUNCTION "public"."insert_food_log_entry"("p_entry" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."is_admin"("uid" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  select exists (
    select 1
    from public.user_roles ur
    where ur.user_id = uid
      and ur.role = 'admin'
  );
$$;


ALTER FUNCTION "public"."is_admin"("uid" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."join_arena_event_wave"("p_event_id" "uuid", "p_wave_id" "uuid", "p_display_name" "text", "p_device_role" "text" DEFAULT 'bike'::"text", "p_local_guest_id" "text" DEFAULT NULL::"text", "p_entry_role" "text" DEFAULT 'participant'::"text", "p_invite_code" "text" DEFAULT NULL::"text") RETURNS TABLE("event_id" "uuid", "wave_id" "uuid", "entry_id" "uuid", "room_id" "uuid", "room_code" "text", "room_name" "text", "participant_id" "uuid")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_display_name text := left(coalesce(nullif(btrim(p_display_name), ''), 'Saker Guest'), 80);
  safe_device_role text := lower(coalesce(nullif(btrim(p_device_role), ''), 'bike'));
  safe_entry_role text := lower(coalesce(nullif(btrim(p_entry_role), ''), 'participant'));
  safe_local_guest_id text := nullif(left(coalesce(p_local_guest_id, ''), 128), '');
  target_event public.arena_events%rowtype;
  target_wave public.arena_event_waves%rowtype;
  target_room public.arena_rooms%rowtype;
  existing_entry public.arena_event_entries%rowtype;
  next_entry_id uuid;
  next_participant_id uuid;
  participant_count integer;
  spectator_count integer;
  after_start boolean;
  allow_unranked boolean;
  should_mark_unranked boolean := false;
begin
  if current_user_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  if safe_device_role = 'none' then
    safe_device_role := 'spectator';
  end if;

  if safe_entry_role not in ('participant', 'spectator') then
    raise exception 'invalid event entry role' using errcode = '22023';
  end if;

  if safe_entry_role = 'spectator' then
    safe_device_role := 'spectator';
  end if;

  if safe_device_role not in ('bike', 'treadmill', 'spectator') then
    raise exception 'invalid event device role' using errcode = '22023';
  end if;

  if not public.arena_can_read_event(p_event_id, p_invite_code) then
    raise exception 'event is not joinable' using errcode = '42501';
  end if;

  select *
  into target_event
  from public.arena_events event
  where event.id = p_event_id
  for update;

  select *
  into target_wave
  from public.ensure_arena_event_wave_room(p_event_id, p_wave_id);

  if target_event.status in ('closed', 'cancelled') then
    raise exception 'event is closed' using errcode = '42501';
  end if;

  after_start := now() >= target_wave.scheduled_start_at;
  allow_unranked := coalesce((target_event.metadata->>'lateJoinPolicy') = 'allow_unranked', false);

  if after_start and safe_entry_role = 'participant' and not allow_unranked then
    safe_entry_role := 'spectator';
    safe_device_role := 'spectator';
  elsif after_start and safe_entry_role = 'participant' and allow_unranked then
    should_mark_unranked := true;
  end if;

  if safe_device_role <> 'spectator'
    and not safe_device_role = any(target_event.supported_device_roles) then
    raise exception 'event does not support this device role' using errcode = '42501';
  end if;

  if safe_device_role = 'spectator'
    and not 'spectator' = any(target_event.supported_device_roles) then
    raise exception 'spectators are not enabled for this event' using errcode = '42501';
  end if;

  select count(*)::integer
  into participant_count
  from public.arena_event_entries entry
  where entry.wave_id = target_wave.id
    and entry.entry_role = 'participant'
    and entry.status not in ('left', 'cancelled');

  select count(*)::integer
  into spectator_count
  from public.arena_event_entries entry
  where entry.wave_id = target_wave.id
    and entry.entry_role = 'spectator'
    and entry.status not in ('left', 'cancelled');

  select *
  into existing_entry
  from public.arena_event_entries entry
  where entry.wave_id = target_wave.id
    and entry.user_id = current_user_id
    and entry.status not in ('left', 'cancelled')
  order by entry.joined_at desc
  limit 1;

  if existing_entry.id is null then
    if safe_entry_role = 'participant' and participant_count >= target_wave.participant_capacity then
      raise exception 'event wave participant capacity reached' using errcode = '42501';
    end if;

    if safe_entry_role = 'spectator' and spectator_count >= target_wave.spectator_capacity then
      raise exception 'event wave spectator capacity reached' using errcode = '42501';
    end if;

    insert into public.arena_event_entries (
      event_id,
      wave_id,
      room_id,
      user_id,
      local_guest_id,
      display_name,
      entry_role,
      device_role,
      status,
      is_unranked,
      metadata
    )
    values (
      target_event.id,
      target_wave.id,
      target_wave.room_id,
      current_user_id,
      safe_local_guest_id,
      safe_display_name,
      safe_entry_role,
      safe_device_role,
      case when after_start then 'active' else 'staging' end,
      should_mark_unranked,
      jsonb_build_object(
        'phase', 'arena-w4',
        'source', 'browser',
        'lateJoin', after_start,
        'participantRoomStatus', case when safe_entry_role = 'spectator' then 'spectator' when should_mark_unranked then 'unranked' else 'ranked' end
      )
    )
    returning id into next_entry_id;
  else
    next_entry_id := existing_entry.id;
    safe_entry_role := existing_entry.entry_role;
    safe_device_role := existing_entry.device_role;
    should_mark_unranked := existing_entry.is_unranked;

    update public.arena_event_entries entry
    set
      display_name = safe_display_name,
      local_guest_id = coalesce(safe_local_guest_id, entry.local_guest_id),
      status = case when entry.status in ('registered', 'staging', 'disconnected') then 'staging' else entry.status end,
      left_at = null,
      metadata = entry.metadata || jsonb_build_object('rejoinedAt', now(), 'source', 'browser')
    where entry.id = next_entry_id;
  end if;

  select *
  into target_room
  from public.arena_rooms room
  where room.id = target_wave.room_id
  for update;

  if target_room.id is null then
    raise exception 'event room not found' using errcode = 'P0002';
  end if;

  select participant.id
  into next_participant_id
  from public.arena_room_participants participant
  where participant.room_id = target_room.id
    and participant.user_id = current_user_id
    and participant.connection_status in ('active', 'resumable')
  order by participant.joined_at desc
  limit 1;

  perform public.abandon_current_arena_participants(next_participant_id);

  if next_participant_id is null then
    insert into public.arena_room_participants (
      room_id,
      user_id,
      local_guest_id,
      display_name,
      role,
      device_role,
      joined_at,
      left_at,
      connection_status,
      last_seen_at,
      resume_expires_at,
      metadata
    )
    values (
      target_room.id,
      current_user_id,
      safe_local_guest_id,
      safe_display_name,
      case when safe_entry_role = 'spectator' then 'spectator' else 'participant' end,
      case when safe_device_role = 'spectator' then 'none' else safe_device_role end,
      now(),
      null,
      'active',
      now(),
      null,
      jsonb_build_object(
        'phase', 'arena-w4',
        'source', 'browser',
        'worldId', target_event.world_id,
        'roomAccess', case target_event.visibility when 'public_listed' then 'public' when 'friends' then 'friends' else 'code' end,
        'eventId', target_event.id,
        'waveId', target_wave.id,
        'eventEntryId', next_entry_id,
        'officialEvent', true,
        'participantRoomStatus', case when safe_entry_role = 'spectator' then 'spectator' when should_mark_unranked then 'unranked' else 'ranked' end,
        'isUnranked', should_mark_unranked
      )
    )
    returning id into next_participant_id;
  else
    update public.arena_room_participants participant
    set
      display_name = safe_display_name,
      role = case when safe_entry_role = 'spectator' then 'spectator' else participant.role end,
      device_role = case when safe_device_role = 'spectator' then 'none' else safe_device_role end,
      local_guest_id = coalesce(safe_local_guest_id, participant.local_guest_id),
      connection_status = 'active',
      left_at = null,
      last_seen_at = now(),
      resume_expires_at = null,
      metadata = participant.metadata || jsonb_build_object(
        'phase', 'arena-w4',
        'source', 'browser',
        'eventId', target_event.id,
        'waveId', target_wave.id,
        'eventEntryId', next_entry_id,
        'officialEvent', true,
        'isUnranked', should_mark_unranked
      )
    where participant.id = next_participant_id;
  end if;

  update public.arena_event_entries entry
  set participant_id = next_participant_id,
      room_id = target_room.id
  where entry.id = next_entry_id;

  perform public.reconcile_arena_room(target_room.id);

  return query
    select
      target_event.id,
      target_wave.id,
      next_entry_id,
      target_room.id,
      target_room.room_code,
      target_room.name,
      next_participant_id;
end;
$$;


ALTER FUNCTION "public"."join_arena_event_wave"("p_event_id" "uuid", "p_wave_id" "uuid", "p_display_name" "text", "p_device_role" "text", "p_local_guest_id" "text", "p_entry_role" "text", "p_invite_code" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."join_arena_room"("p_room_id" "uuid" DEFAULT NULL::"uuid", "p_room_code" "text" DEFAULT NULL::"text", "p_display_name" "text" DEFAULT 'Saker Guest'::"text", "p_device_role" "text" DEFAULT 'none'::"text", "p_local_guest_id" "text" DEFAULT NULL::"text", "p_metadata" "jsonb" DEFAULT '{}'::"jsonb") RETURNS TABLE("room_id" "uuid", "room_code" "text", "room_name" "text", "participant_id" "uuid")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_room_code text := upper(regexp_replace(coalesce(p_room_code, ''), '[^a-zA-Z0-9]', '', 'g'));
  safe_display_name text := left(coalesce(nullif(btrim(p_display_name), ''), 'Saker Guest'), 80);
  safe_device_role text := coalesce(nullif(p_device_role, ''), 'none');
  safe_local_guest_id text := nullif(left(coalesce(p_local_guest_id, ''), 128), '');
  safe_metadata jsonb := case
    when jsonb_typeof(coalesce(p_metadata, '{}'::jsonb)) = 'object' then coalesce(p_metadata, '{}'::jsonb)
    else '{}'::jsonb
  end;
  target_room public.arena_rooms%rowtype;
  target_access text;
  late_join_policy text;
  spectators_allowed boolean;
  should_mark_unranked boolean := false;
  next_participant_id uuid;
  existing_status text;
begin
  if current_user_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  perform public.cleanup_expired_arena_resumes();

  if p_room_id is null and safe_room_code = '' then
    raise exception 'room id or room code required' using errcode = '22023';
  end if;

  if safe_device_role = 'spectator' then
    safe_device_role := 'none';
  end if;

  if safe_device_role not in ('bike', 'treadmill', 'none') then
    raise exception 'invalid device role' using errcode = '22023';
  end if;

  if p_room_id is not null then
    select *
    into target_room
    from public.arena_rooms room
    where room.id = p_room_id
      and room.status in ('lobby_open', 'staging', 'countdown_ready', 'active')
    limit 1;
  else
    select *
    into target_room
    from public.arena_rooms room
    where room.room_code = safe_room_code
      and room.status in ('lobby_open', 'staging', 'countdown_ready', 'active')
    limit 1;
  end if;

  if target_room.id is null then
    raise exception 'room not found' using errcode = 'P0002';
  end if;

  if safe_room_code <> '' and target_room.room_code <> safe_room_code then
    raise exception 'room not found' using errcode = 'P0002';
  end if;

  target_access := case
    when target_room.visibility = 'public' and target_room.room_mode = 'public_room' then 'public'
    when target_room.visibility = 'private' and target_room.room_mode = 'private_room' then 'friends'
    when target_room.visibility = 'unlisted' and target_room.room_mode = 'private_room' then 'code'
    else 'unknown'
  end;

  if target_access = 'unknown' then
    raise exception 'room is not joinable' using errcode = '42501';
  end if;

  if target_access = 'friends'
    and (
      is_anonymous
      or not public.saker_are_friends(current_user_id, target_room.owner_user_id)
    ) then
    raise exception 'room is not joinable' using errcode = '42501';
  end if;

  if target_access = 'code'
    and (safe_room_code = '' or target_room.room_code <> safe_room_code) then
    raise exception 'room code required' using errcode = '42501';
  end if;

  select participant.id, participant.connection_status
  into next_participant_id, existing_status
  from public.arena_room_participants participant
  where participant.room_id = target_room.id
    and participant.user_id = current_user_id
    and participant.connection_status in ('active', 'resumable')
    and (
      participant.connection_status = 'active'
      or participant.resume_expires_at is null
      or participant.resume_expires_at > now()
    )
  order by participant.joined_at desc
  limit 1;

  if next_participant_id is null
    and not exists (
      select 1
      from public.arena_room_participants participant
      where participant.room_id = target_room.id
        and participant.connection_status = 'active'
    ) then
    raise exception 'room is not currently open' using errcode = '42501';
  end if;

  late_join_policy := coalesce(nullif(target_room.metadata->>'lateJoinPolicy', ''), 'allow_active');
  if late_join_policy not in ('allow_active', 'allow_unranked', 'allow_spectate_only', 'deny_after_start') then
    late_join_policy := 'allow_active';
  end if;

  spectators_allowed := coalesce(nullif(target_room.metadata->>'spectatorsAllowed', '')::boolean, true);

  if next_participant_id is null and safe_device_role = 'none' and not spectators_allowed then
    raise exception 'spectators are not enabled for this room' using errcode = '42501';
  end if;

  if next_participant_id is null and target_room.status = 'active' then
    if late_join_policy = 'deny_after_start' then
      raise exception 'room does not allow late joins' using errcode = '42501';
    end if;

    if late_join_policy = 'allow_spectate_only' and safe_device_role <> 'none' then
      raise exception 'active room only allows late spectators' using errcode = '42501';
    end if;

    should_mark_unranked := late_join_policy = 'allow_unranked' and safe_device_role <> 'none';
  end if;

  perform public.abandon_current_arena_participants(next_participant_id);

  if next_participant_id is null then
    insert into public.arena_room_participants (
      room_id,
      user_id,
      local_guest_id,
      display_name,
      role,
      device_role,
      joined_at,
      left_at,
      connection_status,
      last_seen_at,
      resume_expires_at,
      metadata
    )
    values (
      target_room.id,
      current_user_id,
      safe_local_guest_id,
      safe_display_name,
      case when safe_device_role = 'none' then 'spectator' else 'participant' end,
      safe_device_role,
      now(),
      null,
      'active',
      now(),
      null,
      safe_metadata
        || jsonb_build_object(
          'phase', 'arena-w2',
          'source', 'browser',
          'worldId', target_room.world_id,
          'roomAccess', target_access,
          'participantRoomStatus', case when should_mark_unranked then 'unranked' when safe_device_role = 'none' then 'spectator' else 'ranked' end,
          'isUnranked', should_mark_unranked
        )
    )
    returning id into next_participant_id;
  else
    update public.arena_room_participants participant
    set
      display_name = safe_display_name,
      device_role = safe_device_role,
      role = case
        when target_room.host_participant_id = participant.id then 'host'
        when safe_device_role = 'none' then 'spectator'
        else 'participant'
      end,
      local_guest_id = coalesce(safe_local_guest_id, participant.local_guest_id),
      connection_status = 'active',
      left_at = null,
      last_seen_at = now(),
      resume_expires_at = null,
      metadata = participant.metadata
        || safe_metadata
        || jsonb_build_object(
          'phase', 'arena-w2',
          'source', 'browser',
          'worldId', target_room.world_id,
          'roomAccess', target_access
        )
    where participant.id = next_participant_id;
  end if;

  perform public.reconcile_arena_room(target_room.id);

  return query
    select target_room.id, target_room.room_code, target_room.name, next_participant_id;
end;
$$;


ALTER FUNCTION "public"."join_arena_room"("p_room_id" "uuid", "p_room_code" "text", "p_display_name" "text", "p_device_role" "text", "p_local_guest_id" "text", "p_metadata" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."join_arena_room_by_code"("p_room_code" "text", "p_display_name" "text", "p_device_role" "text" DEFAULT 'none'::"text", "p_local_guest_id" "text" DEFAULT NULL::"text", "p_metadata" "jsonb" DEFAULT '{}'::"jsonb") RETURNS TABLE("room_id" "uuid", "room_code" "text", "room_name" "text", "participant_id" "uuid")
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select *
  from public.join_arena_room(
    null,
    p_room_code,
    p_display_name,
    p_device_role,
    p_local_guest_id,
    p_metadata
  );
$$;


ALTER FUNCTION "public"."join_arena_room_by_code"("p_room_code" "text", "p_display_name" "text", "p_device_role" "text", "p_local_guest_id" "text", "p_metadata" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."leave_arena_room"("p_participant_id" "uuid" DEFAULT NULL::"uuid", "p_room_id" "uuid" DEFAULT NULL::"uuid", "p_mode" "text" DEFAULT 'abandon'::"text") RETURNS TABLE("room_id" "uuid", "participant_id" "uuid", "connection_status" "text", "resume_expires_at" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  safe_mode text := lower(coalesce(nullif(btrim(p_mode), ''), 'abandon'));
  affected_room_id uuid;
begin
  if current_user_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  perform public.cleanup_expired_arena_resumes();

  if safe_mode not in ('abandon', 'disconnect_resume') then
    raise exception 'invalid leave mode' using errcode = '22023';
  end if;

  if safe_mode = 'abandon' then
    return query
      with updated as (
        update public.arena_room_participants participant
        set
          connection_status = 'left',
          left_at = coalesce(participant.left_at, now()),
          resume_expires_at = null,
          last_seen_at = now()
        where participant.user_id = current_user_id
          and participant.connection_status in ('active', 'resumable')
          and (p_participant_id is null or participant.id = p_participant_id)
          and (p_room_id is null or participant.room_id = p_room_id)
        returning participant.room_id, participant.id, participant.connection_status, participant.resume_expires_at
      )
      select updated.room_id, updated.id, updated.connection_status, updated.resume_expires_at
      from updated;
  else
    return query
      with updated as (
        update public.arena_room_participants participant
        set
          connection_status = 'resumable',
          left_at = null,
          last_seen_at = now(),
          resume_expires_at = now() + case
            when room.room_mode = 'event_preview' or room.metadata ? 'eventId' then interval '3 minutes'
            else interval '10 minutes'
          end
        from public.arena_rooms room
        where room.id = participant.room_id
          and participant.user_id = current_user_id
          and participant.connection_status = 'active'
          and room.status in ('draft', 'lobby_open', 'staging', 'countdown_ready', 'active', 'cooldown')
          and (p_participant_id is null or participant.id = p_participant_id)
          and (p_room_id is null or participant.room_id = p_room_id)
        returning participant.room_id, participant.id, participant.connection_status, participant.resume_expires_at
      )
      select updated.room_id, updated.id, updated.connection_status, updated.resume_expires_at
      from updated;
  end if;

  for affected_room_id in
    select distinct participant.room_id
    from public.arena_room_participants participant
    where participant.user_id = current_user_id
      and (p_participant_id is null or participant.id = p_participant_id)
      and (p_room_id is null or participant.room_id = p_room_id)
  loop
    perform public.reconcile_arena_room(affected_room_id);
  end loop;
end;
$$;


ALTER FUNCTION "public"."leave_arena_room"("p_participant_id" "uuid", "p_room_id" "uuid", "p_mode" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."lift_social_suspension"("p_target_user_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text" DEFAULT NULL::"text", "p_report_id" "uuid" DEFAULT NULL::"uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _actor UUID := public._assert_moderation_actor_user_id(p_actor_user_id);
  _note TEXT := public._normalize_moderation_note(p_reviewer_note, false);
  _report public.content_reports%ROWTYPE;
BEGIN
  IF p_target_user_id IS NULL THEN
    RAISE EXCEPTION 'Target user is required';
  END IF;

  IF p_report_id IS NOT NULL THEN
    SELECT *
      INTO _report
      FROM public.content_reports cr
     WHERE cr.id = p_report_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Report not found';
    END IF;

    IF _report.target_type <> 'user_profile'
       OR _report.target_id <> p_target_user_id THEN
      RAISE EXCEPTION 'Report target does not match user profile';
    END IF;
  END IF;

  UPDATE public.social_account_moderation
     SET is_suspended = false,
         lifted_at = now(),
         lifted_by_user_id = _actor,
         updated_at = now()
   WHERE user_id = p_target_user_id;

  IF NOT FOUND THEN
    INSERT INTO public.social_account_moderation (
      user_id,
      is_suspended,
      lifted_at,
      lifted_by_user_id
    )
    VALUES (
      p_target_user_id,
      false,
      now(),
      _actor
    );
  END IF;

  IF p_report_id IS NOT NULL THEN
    UPDATE public.content_reports
       SET status = 'resolved',
           reviewer_user_id = _actor,
           reviewer_note = _note,
           resolution_code = 'action_lift_social_suspension',
           resolved_at = now()
     WHERE id = p_report_id;
  END IF;

  PERFORM public._insert_moderation_action_log(
    p_report_id,
    _actor,
    'moderator',
    'social_account_suspension_lifted',
    'user_profile',
    p_target_user_id,
    p_target_user_id,
    jsonb_build_object(
      'reviewer_note', _note
    )
  );

  RETURN jsonb_build_object(
    'user_id', p_target_user_id,
    'is_suspended', false,
    'report_id', p_report_id
  );
END;
$$;


ALTER FUNCTION "public"."lift_social_suspension"("p_target_user_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text", "p_report_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."like_comment"("p_comment_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _comment RECORD;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  PERFORM public._assert_social_account_not_suspended(_caller);

  SELECT c.id, c.user_id, c.post_id
    INTO _comment
    FROM public.post_comments c
   WHERE c.id = p_comment_id
     AND public._can_view_comment(_caller, c.id);

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment not found';
  END IF;

  IF NOT public._can_interact_with_post(_caller, _comment.post_id) THEN
    RAISE EXCEPTION 'Access denied';
  END IF;

  INSERT INTO public.comment_likes (comment_id, user_id)
  VALUES (p_comment_id, _caller)
  ON CONFLICT (comment_id, user_id) DO NOTHING;

  IF _caller != _comment.user_id THEN
    INSERT INTO public.notifications (user_id, type, actor_id, reference_id, message)
    VALUES (
      _comment.user_id,
      'comment_like',
      _caller,
      _comment.post_id::text,
      (
        SELECT COALESCE(display_name, username, 'Someone')
          FROM public.user_profiles
         WHERE id = _caller
      ) || ' liked your comment'
    );
  END IF;
END;
$$;


ALTER FUNCTION "public"."like_comment"("p_comment_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."like_post"("target_post_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _post_owner UUID;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT public._can_interact_with_post(_caller, target_post_id) THEN
    RAISE EXCEPTION 'Access denied';
  END IF;

  SELECT up.user_id
    INTO _post_owner
    FROM public.user_posts up
   WHERE up.id = target_post_id
     AND up.deleted = false
     AND COALESCE(up.moderation_hidden, false) = false;

  IF _post_owner IS NULL THEN
    RAISE EXCEPTION 'Post not found';
  END IF;

  INSERT INTO public.post_likes (post_id, user_id)
  VALUES (target_post_id, _caller)
  ON CONFLICT (post_id, user_id) DO NOTHING;

  IF _caller != _post_owner THEN
    INSERT INTO public.notifications (user_id, type, actor_id, reference_id, message)
    VALUES (
      _post_owner,
      'like',
      _caller,
      target_post_id::text,
      (
        SELECT COALESCE(display_name, username, 'Someone')
          FROM public.user_profiles
         WHERE id = _caller
      ) || ' liked your post'
    );
  END IF;
END;
$$;


ALTER FUNCTION "public"."like_post"("target_post_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."link_completed_activity_to_plan"("p_activity_source" "text", "p_activity_id" bigint, "p_planned_workout_id" bigint DEFAULT NULL::bigint, "p_allow_reassign" boolean DEFAULT false) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  _caller uuid := auth.uid();
  _source_plan_id bigint;
  _target public.planned_workouts%rowtype;
  _target_session_id bigint;
  _activity_title text;
  _activity_date date;
  _profile_timezone text;
  _conflict_source text;
  _conflict_id bigint;
begin
  if _caller is null then
    raise exception 'Not authenticated.';
  end if;

  if p_activity_source not in (
    'health_activity',
    'logged_workout',
    'saker_workout'
  ) then
    raise exception 'Unsupported activity source.';
  end if;

  select coalesce(nullif(trim(up.timezone), ''), 'UTC')
    into _profile_timezone
    from public.user_profiles up
   where up.id = _caller;
  _profile_timezone := coalesce(_profile_timezone, 'UTC');
  if not exists (
    select 1
      from pg_catalog.pg_timezone_names zones
     where zones.name = _profile_timezone
  ) then
    _profile_timezone := 'UTC';
  end if;

  if p_activity_source = 'health_activity' then
    select coalesce(nullif(trim(ha.name), ''), nullif(trim(ha.activity_type), ''), 'Activity'),
           (ha.start_time at time zone _profile_timezone)::date,
           pw.id
      into _activity_title, _activity_date, _source_plan_id
      from public.health_activities ha
      left join public.planned_workouts pw
        on pw.completed_health_activity_id = ha.id
       and pw.user_id = _caller
     where ha.id = p_activity_id
       and ha.user_id = _caller
     limit 1
     for update of ha;
  elsif p_activity_source = 'logged_workout' then
    select coalesce(nullif(trim(w.name), ''), 'Strength workout'),
           coalesce(
             w.workout_date,
             (w.logged_at at time zone _profile_timezone)::date
           ),
           coalesce(w.planned_workout_id, pw.id)
      into _activity_title, _activity_date, _source_plan_id
      from public.workouts w
      left join public.planned_workouts pw
        on pw.completed_workout_id = w.id
       and pw.user_id = _caller
     where w.id = p_activity_id
       and w.user_id = _caller
     limit 1
     for update of w;
  else
    select coalesce(
             nullif(trim(ws.start_snapshot->'display'->>'name'), ''),
             nullif(trim(ws.session_type_label), ''),
             'Saker workout'
           ),
           (ws.completed_at at time zone _profile_timezone)::date,
           ws.planned_workout_id
      into _activity_title, _activity_date, _source_plan_id
      from public.workout_sessions ws
     where ws.id = p_activity_id
       and ws.user_id = _caller
       and ws.status = 'completed'
     limit 1
     for update of ws;
  end if;

  if _activity_title is null then
    raise exception 'Completed activity not found.';
  end if;

  if p_planned_workout_id is null then
    if p_activity_source = 'health_activity' then
      update public.planned_workouts
         set completed_health_activity_id = null,
             updated_at = now()
       where user_id = _caller
         and completed_health_activity_id = p_activity_id;
    elsif p_activity_source = 'logged_workout' then
      update public.planned_workouts
         set completed_workout_id = null,
             updated_at = now()
       where user_id = _caller
         and completed_workout_id = p_activity_id;
      update public.workouts
         set planned_workout_id = null
       where id = p_activity_id
         and user_id = _caller;
    else
      update public.workout_sessions
         set planned_workout_id = null,
             updated_at = now()
       where id = p_activity_id
         and user_id = _caller;
    end if;

    if _source_plan_id is not null then
      update public.planned_workouts pw
         set is_completed = (
               pw.completed_workout_id is not null
               or pw.completed_health_activity_id is not null
               or exists (
                 select 1
                   from public.workout_sessions ws
                  where ws.planned_workout_id = pw.id
                    and ws.user_id = _caller
                    and ws.status = 'completed'
               )
             ),
             updated_at = now()
       where pw.id = _source_plan_id
         and pw.user_id = _caller;
    end if;

    return jsonb_build_object(
      'linked', false,
      'activity_source', p_activity_source,
      'activity_id', p_activity_id,
      'previous_planned_workout_id', _source_plan_id
    );
  end if;

  select *
    into _target
    from public.planned_workouts pw
   where pw.id = p_planned_workout_id
     and pw.user_id = _caller
     and pw.is_current = true
   for update;

  if _target.id is null then
    raise exception 'Planned workout not found.';
  end if;

  if _target.scheduled_date is distinct from _activity_date then
    raise exception 'Activity and planned workout must be on the same day.';
  end if;

  select ws.id
    into _target_session_id
    from public.workout_sessions ws
   where ws.planned_workout_id = _target.id
     and ws.user_id = _caller
     and ws.status = 'completed'
   limit 1
   for update;

  if p_activity_source = 'health_activity'
     and _target.completed_health_activity_id = p_activity_id
     and _target.completed_workout_id is null
     and _target_session_id is null then
    return jsonb_build_object(
      'linked', true,
      'activity_source', p_activity_source,
      'activity_id', p_activity_id,
      'planned_workout_id', _target.id
    );
  elsif p_activity_source = 'logged_workout'
     and _target.completed_workout_id = p_activity_id
     and _target.completed_health_activity_id is null
     and _target_session_id is null then
    return jsonb_build_object(
      'linked', true,
      'activity_source', p_activity_source,
      'activity_id', p_activity_id,
      'planned_workout_id', _target.id
    );
  elsif p_activity_source = 'saker_workout'
     and _target_session_id = p_activity_id
     and _target.completed_workout_id is null
     and _target.completed_health_activity_id is null then
    return jsonb_build_object(
      'linked', true,
      'activity_source', p_activity_source,
      'activity_id', p_activity_id,
      'planned_workout_id', _target.id
    );
  end if;

  if _target.completed_health_activity_id is not null then
    _conflict_source := 'health_activity';
    _conflict_id := _target.completed_health_activity_id;
  elsif _target.completed_workout_id is not null then
    _conflict_source := 'logged_workout';
    _conflict_id := _target.completed_workout_id;
  elsif _target_session_id is not null then
    _conflict_source := 'saker_workout';
    _conflict_id := _target_session_id;
  end if;

  if _conflict_id is not null and not p_allow_reassign then
    return jsonb_build_object(
      'linked', false,
      'requires_confirmation', true,
      'planned_workout_id', _target.id,
      'conflicting_activity_source', _conflict_source,
      'conflicting_activity_id', _conflict_id
    );
  end if;

  update public.workouts
     set planned_workout_id = null
   where user_id = _caller
     and planned_workout_id = _target.id;

  update public.workout_sessions
     set planned_workout_id = null,
         updated_at = now()
   where user_id = _caller
     and planned_workout_id = _target.id;

  update public.planned_workouts
     set completed_workout_id = null,
         completed_health_activity_id = null,
         updated_at = now()
   where id = _target.id
     and user_id = _caller;

  if p_activity_source = 'health_activity' then
    update public.planned_workouts
       set completed_health_activity_id = null,
           updated_at = now()
     where user_id = _caller
       and completed_health_activity_id = p_activity_id;
  elsif p_activity_source = 'logged_workout' then
    update public.planned_workouts
       set completed_workout_id = null,
           updated_at = now()
     where user_id = _caller
       and completed_workout_id = p_activity_id;
    update public.workouts
       set planned_workout_id = null
     where id = p_activity_id
       and user_id = _caller;
  else
    update public.workout_sessions
       set planned_workout_id = null,
           updated_at = now()
     where id = p_activity_id
       and user_id = _caller;
  end if;

  if _source_plan_id is not null and _source_plan_id <> _target.id then
    update public.planned_workouts pw
       set is_completed = (
             pw.completed_workout_id is not null
             or pw.completed_health_activity_id is not null
             or exists (
               select 1
                 from public.workout_sessions ws
                where ws.planned_workout_id = pw.id
                  and ws.user_id = _caller
                  and ws.status = 'completed'
             )
           ),
           updated_at = now()
     where pw.id = _source_plan_id
       and pw.user_id = _caller;
  end if;

  if p_activity_source = 'health_activity' then
    update public.planned_workouts
       set completed_health_activity_id = p_activity_id,
           is_completed = true,
           is_skipped = false,
           updated_at = now()
     where id = _target.id
       and user_id = _caller;
  elsif p_activity_source = 'logged_workout' then
    update public.planned_workouts
       set completed_workout_id = p_activity_id,
           is_completed = true,
           is_skipped = false,
           updated_at = now()
     where id = _target.id
       and user_id = _caller;
    update public.workouts
       set planned_workout_id = _target.id
     where id = p_activity_id
       and user_id = _caller;
  else
    update public.workout_sessions
       set planned_workout_id = _target.id,
           updated_at = now()
     where id = p_activity_id
       and user_id = _caller;
    update public.planned_workouts
       set is_completed = true,
           is_skipped = false,
           updated_at = now()
     where id = _target.id
       and user_id = _caller;
  end if;

  return jsonb_build_object(
    'linked', true,
    'activity_source', p_activity_source,
    'activity_id', p_activity_id,
    'planned_workout_id', _target.id,
    'replaced_activity_source', _conflict_source,
    'replaced_activity_id', _conflict_id,
    'previous_planned_workout_id', _source_plan_id
  );
end;
$$;


ALTER FUNCTION "public"."link_completed_activity_to_plan"("p_activity_source" "text", "p_activity_id" bigint, "p_planned_workout_id" bigint, "p_allow_reassign" boolean) OWNER TO "postgres";


COMMENT ON FUNCTION "public"."link_completed_activity_to_plan"("p_activity_source" "text", "p_activity_id" bigint, "p_planned_workout_id" bigint, "p_allow_reassign" boolean) IS 'Atomically links, reassigns, or unlinks one caller-owned completed activity and one same-day current planned workout.';



CREATE OR REPLACE FUNCTION "public"."list_blocked_users"("lim" integer DEFAULT 20, "cursor_ts" timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS TABLE("user_id" "uuid", "username" "text", "display_name" "text", "avatar_url" "text", "is_public" boolean, "blocked_at" timestamp with time zone)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_lim integer := least(greatest(coalesce(lim, 20), 1), 50);
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  return query
    select
      profile.id as user_id,
      profile.username,
      coalesce(nullif(profile.display_name, ''), profile.username, 'Saker athlete') as display_name,
      profile.avatar_url,
      profile.is_public,
      blocks.created_at as blocked_at
    from public.user_blocks blocks
    join public.user_profiles profile
      on profile.id = blocks.blocked_id
    where blocks.blocker_id = current_user_id
      and (cursor_ts is null or blocks.created_at < cursor_ts)
    order by blocks.created_at desc
    limit safe_lim;
end;
$$;


ALTER FUNCTION "public"."list_blocked_users"("lim" integer, "cursor_ts" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."list_content_reports"("p_status" "text" DEFAULT NULL::"text", "p_target_type" "text" DEFAULT NULL::"text", "p_reason" "text" DEFAULT NULL::"text", "p_limit" integer DEFAULT 50, "p_offset" integer DEFAULT 0) RETURNS TABLE("report_id" "uuid", "reporter_user_id" "uuid", "status" "text", "target_type" "text", "target_id" "uuid", "target_owner_user_id" "uuid", "reason" "text", "reporter_note" "text", "target_preview_snapshot" "jsonb", "reviewer_user_id" "uuid", "reviewer_note" "text", "resolution_code" "text", "resolved_at" timestamp with time zone, "created_at" timestamp with time zone, "updated_at" timestamp with time zone, "reporter_count" bigint, "open_report_count" bigint, "latest_same_target_report_at" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _status_filter TEXT := public._normalize_content_report_status(p_status);
  _target_type_filter TEXT;
  _reason_filter TEXT;
  _safe_limit INT := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
  _safe_offset INT := GREATEST(COALESCE(p_offset, 0), 0);
BEGIN
  PERFORM public._assert_content_report_admin_reader();

  IF NULLIF(btrim(COALESCE(p_target_type, '')), '') IS NOT NULL THEN
    _target_type_filter := public._normalize_content_report_target_type(p_target_type);
  END IF;

  IF NULLIF(btrim(COALESCE(p_reason, '')), '') IS NOT NULL THEN
    _reason_filter := public._normalize_content_report_reason(p_reason);
  END IF;

  RETURN QUERY
  SELECT
    cr.id,
    cr.reporter_user_id,
    cr.status,
    cr.target_type,
    cr.target_id,
    cr.target_owner_user_id,
    cr.reason,
    cr.reporter_note,
    cr.target_preview_snapshot,
    cr.reviewer_user_id,
    cr.reviewer_note,
    cr.resolution_code,
    cr.resolved_at,
    cr.created_at,
    cr.updated_at,
    counts.reporter_count,
    counts.open_report_count,
    counts.latest_same_target_report_at
  FROM public.content_reports cr
  CROSS JOIN LATERAL (
    SELECT
      count(*)::BIGINT AS reporter_count,
      count(*) FILTER (WHERE cr2.status IN ('open', 'under_review'))::BIGINT AS open_report_count,
      max(cr2.created_at) AS latest_same_target_report_at
    FROM public.content_reports cr2
    WHERE cr2.target_type = cr.target_type
      AND cr2.target_id = cr.target_id
  ) counts
  WHERE (_status_filter IS NULL OR cr.status = _status_filter)
    AND (_target_type_filter IS NULL OR cr.target_type = _target_type_filter)
    AND (_reason_filter IS NULL OR cr.reason = _reason_filter)
  ORDER BY cr.created_at DESC, cr.id DESC
  LIMIT _safe_limit
  OFFSET _safe_offset;
END;
$$;


ALTER FUNCTION "public"."list_content_reports"("p_status" "text", "p_target_type" "text", "p_reason" "text", "p_limit" integer, "p_offset" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."list_friends"("lim" integer DEFAULT 50, "cursor_ts" timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS TABLE("follow_id" "uuid", "user_id" "uuid", "username" "text", "display_name" "text", "avatar_url" "text", "is_public" boolean, "friended_at" timestamp with time zone)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_lim integer := least(greatest(coalesce(lim, 50), 1), 100);
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  return query
    with friend_edges as (
      select
        follows.id as follow_id,
        case
          when follows.follower_id = current_user_id then follows.following_id
          else follows.follower_id
        end as friend_user_id,
        follows.created_at as friended_at
      from public.user_follows follows
      where follows.status = 'accepted'
        and (
          follows.follower_id = current_user_id
          or follows.following_id = current_user_id
        )
        and (cursor_ts is null or follows.created_at < cursor_ts)
    ),
    distinct_friends as (
      select distinct on (friend_edges.friend_user_id)
        friend_edges.follow_id,
        friend_edges.friend_user_id,
        friend_edges.friended_at
      from friend_edges
      order by friend_edges.friend_user_id, friend_edges.friended_at desc
    )
    select
      friends.follow_id,
      profile.id as user_id,
      profile.username,
      coalesce(nullif(profile.display_name, ''), profile.username, 'Saker athlete') as display_name,
      profile.avatar_url,
      profile.is_public,
      friends.friended_at
    from distinct_friends friends
    join public.user_profiles profile
      on profile.id = friends.friend_user_id
    where not exists (
        select 1
        from public.user_blocks blocks
        where (blocks.blocker_id = current_user_id and blocks.blocked_id = friends.friend_user_id)
           or (blocks.blocker_id = friends.friend_user_id and blocks.blocked_id = current_user_id)
      )
      and not exists (
        select 1
        from public.social_account_moderation moderation
        where moderation.user_id = friends.friend_user_id
          and moderation.is_suspended is true
          and moderation.lifted_at is null
      )
    order by friends.friended_at desc
    limit safe_lim;
end;
$$;


ALTER FUNCTION "public"."list_friends"("lim" integer, "cursor_ts" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."list_incoming_friend_requests"("lim" integer DEFAULT 20, "cursor_ts" timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS TABLE("request_id" "uuid", "user_id" "uuid", "username" "text", "display_name" "text", "avatar_url" "text", "requested_at" timestamp with time zone)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_lim integer := least(greatest(coalesce(lim, 20), 1), 50);
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  return query
    select
      follows.id as request_id,
      profile.id as user_id,
      profile.username,
      coalesce(nullif(profile.display_name, ''), profile.username, 'Saker athlete') as display_name,
      profile.avatar_url,
      follows.created_at as requested_at
    from public.user_follows follows
    join public.user_profiles profile
      on profile.id = follows.follower_id
    where follows.following_id = current_user_id
      and follows.status = 'pending'
      and (cursor_ts is null or follows.created_at < cursor_ts)
      and not exists (
        select 1
        from public.user_blocks blocks
        where (blocks.blocker_id = current_user_id and blocks.blocked_id = follows.follower_id)
           or (blocks.blocker_id = follows.follower_id and blocks.blocked_id = current_user_id)
      )
      and not exists (
        select 1
        from public.social_account_moderation moderation
        where moderation.user_id = follows.follower_id
          and moderation.is_suspended is true
          and moderation.lifted_at is null
      )
    order by follows.created_at desc
    limit safe_lim;
end;
$$;


ALTER FUNCTION "public"."list_incoming_friend_requests"("lim" integer, "cursor_ts" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."list_joinable_arena_events"() RETURNS TABLE("id" "uuid", "owner_user_id" "uuid", "title" "text", "description" "text", "world_id" "text", "route_projection" "jsonb", "scheduled_start_at" timestamp with time zone, "registration_open_at" timestamp with time zone, "lobby_open_at" timestamp with time zone, "visibility" "text", "supported_device_roles" "text"[], "max_participants" integer, "max_spectators" integer, "status" "text", "metadata" "jsonb", "created_at" timestamp with time zone, "updated_at" timestamp with time zone, "waves" "jsonb", "participant_count" integer, "spectator_count" integer)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select
    event.id,
    event.owner_user_id,
    event.title,
    event.description,
    event.world_id,
    event.route_projection,
    event.scheduled_start_at,
    event.registration_open_at,
    event.lobby_open_at,
    event.visibility,
    event.supported_device_roles,
    event.max_participants,
    event.max_spectators,
    event.status,
    event.metadata,
    event.created_at,
    event.updated_at,
    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'id', wave.id,
            'event_id', wave.event_id,
            'label', wave.label,
            'scheduled_start_at', wave.scheduled_start_at,
            'target_distance_meters', wave.target_distance_meters,
            'participant_capacity', wave.participant_capacity,
            'spectator_capacity', wave.spectator_capacity,
            'sort_order', wave.sort_order,
            'metadata', wave.metadata,
            'created_at', wave.created_at,
            'updated_at', wave.updated_at
          )
          order by wave.sort_order, wave.scheduled_start_at, wave.id
        )
        from public.arena_event_waves wave
        where wave.event_id = event.id
      ),
      '[]'::jsonb
    ) as waves,
    (
      select count(*)::integer
      from public.arena_event_entries entry
      where entry.event_id = event.id
        and entry.entry_role = 'participant'
        and entry.status not in ('left', 'cancelled')
    ) as participant_count,
    (
      select count(*)::integer
      from public.arena_event_entries entry
      where entry.event_id = event.id
        and entry.entry_role = 'spectator'
        and entry.status not in ('left', 'cancelled')
    ) as spectator_count
  from public.arena_events event
  where event.status not in ('closed', 'cancelled')
    and public.arena_can_read_event(event.id, null)
  order by event.scheduled_start_at asc, event.created_at desc
  limit 50;
$$;


ALTER FUNCTION "public"."list_joinable_arena_events"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."list_joinable_arena_rooms"() RETURNS TABLE("id" "uuid", "owner_user_id" "uuid", "room_code" "text", "name" "text", "visibility" "text", "status" "text", "world_id" "text", "room_mode" "text", "host_participant_id" "uuid", "created_at" timestamp with time zone, "ended_at" timestamp with time zone, "metadata" "jsonb")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  perform public.cleanup_expired_arena_resumes();

  return query
    select
      room.id,
      room.owner_user_id,
      room.room_code,
      room.name,
      room.visibility,
      room.status,
      room.world_id,
      room.room_mode,
      room.host_participant_id,
      room.created_at,
      room.ended_at,
      room.metadata
    from public.arena_rooms room
    where room.status in ('lobby_open', 'staging', 'countdown_ready', 'active')
      and exists (
        select 1
        from public.arena_room_participants participant
        where participant.room_id = room.id
          and participant.connection_status = 'active'
      )
      and (
        (
          room.visibility = 'public'
          and room.room_mode = 'public_room'
        )
        or (
          coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false) is false
          and room.visibility = 'private'
          and room.room_mode = 'private_room'
          and public.saker_are_friends((select auth.uid()), room.owner_user_id)
        )
      )
    order by room.created_at desc
    limit 50;
end;
$$;


ALTER FUNCTION "public"."list_joinable_arena_rooms"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."list_my_resumable_arena_rooms"() RETURNS TABLE("participant_id" "uuid", "room_id" "uuid", "room_code" "text", "room_name" "text", "world_id" "text", "room_mode" "text", "room_access" "text", "room_created_at" timestamp with time zone, "participant_role" "text", "device_role" "text", "last_seen_at" timestamp with time zone, "resume_expires_at" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
begin
  if current_user_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  perform public.cleanup_expired_arena_resumes();

  return query
    select
      participant.id as participant_id,
      room.id as room_id,
      room.room_code,
      room.name as room_name,
      room.world_id,
      room.room_mode,
      case
        when room.visibility = 'public' and room.room_mode = 'public_room' then 'public'
        when room.visibility = 'private' and room.room_mode = 'private_room' then 'friends'
        else 'code'
      end as room_access,
      room.created_at as room_created_at,
      participant.role as participant_role,
      participant.device_role,
      participant.last_seen_at,
      participant.resume_expires_at
    from public.arena_room_participants participant
    join public.arena_rooms room on room.id = participant.room_id
    where participant.user_id = current_user_id
      and participant.connection_status = 'resumable'
      and (
        participant.resume_expires_at is null
        or participant.resume_expires_at > now()
      )
      and room.status in ('draft', 'lobby_open', 'staging', 'countdown_ready', 'active', 'cooldown')
    order by participant.last_seen_at desc, participant.joined_at desc
    limit 10;
end;
$$;


ALTER FUNCTION "public"."list_my_resumable_arena_rooms"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."list_outgoing_friend_requests"("lim" integer DEFAULT 20, "cursor_ts" timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS TABLE("request_id" "uuid", "user_id" "uuid", "username" "text", "display_name" "text", "avatar_url" "text", "requested_at" timestamp with time zone)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_lim integer := least(greatest(coalesce(lim, 20), 1), 50);
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  return query
    select
      follows.id as request_id,
      profile.id as user_id,
      profile.username,
      coalesce(nullif(profile.display_name, ''), profile.username, 'Saker athlete') as display_name,
      profile.avatar_url,
      follows.created_at as requested_at
    from public.user_follows follows
    join public.user_profiles profile
      on profile.id = follows.following_id
    where follows.follower_id = current_user_id
      and follows.status = 'pending'
      and (cursor_ts is null or follows.created_at < cursor_ts)
      and not exists (
        select 1
        from public.user_blocks blocks
        where (blocks.blocker_id = current_user_id and blocks.blocked_id = follows.following_id)
           or (blocks.blocker_id = follows.following_id and blocks.blocked_id = current_user_id)
      )
      and not exists (
        select 1
        from public.social_account_moderation moderation
        where moderation.user_id = follows.following_id
          and moderation.is_suspended is true
          and moderation.lifted_at is null
      )
    order by follows.created_at desc
    limit safe_lim;
end;
$$;


ALTER FUNCTION "public"."list_outgoing_friend_requests"("lim" integer, "cursor_ts" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."list_saker_arena_friends"() RETURNS TABLE("friend_user_id" "uuid", "username" "text", "display_name" "text", "avatar_url" "text", "bio" "text", "is_public" boolean, "room_id" "uuid", "room_code" "text", "room_name" "text", "world_id" "text", "room_mode" "text", "room_access" "text", "room_created_at" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  perform public.cleanup_expired_arena_resumes();

  return query
    with current_account as (
      select
        (select auth.uid()) as user_id,
        coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false) as is_anonymous
    ),
    accepted_friends as (
      select distinct
        case
          when follows.follower_id = current_account.user_id then follows.following_id
          else follows.follower_id
        end as friend_user_id
      from public.user_follows follows
      cross join current_account
      where current_account.user_id is not null
        and current_account.is_anonymous is false
        and follows.status = 'accepted'
        and (
          follows.follower_id = current_account.user_id
          or follows.following_id = current_account.user_id
        )
    )
    select
      friends.friend_user_id,
      profile.username,
      profile.display_name,
      profile.avatar_url,
      case
        when public._can_see_user(current_account.user_id, profile.id) then profile.bio
        else null
      end as bio,
      profile.is_public,
      active_room.room_id,
      active_room.room_code,
      active_room.room_name,
      active_room.world_id,
      active_room.room_mode,
      active_room.room_access,
      active_room.room_created_at
    from accepted_friends friends
    cross join current_account
    join public.user_profiles profile on profile.id = friends.friend_user_id
    left join lateral (
      select
        room.id as room_id,
        room.room_code,
        room.name as room_name,
        room.world_id,
        room.room_mode,
        case
          when room.visibility = 'public' and room.room_mode = 'public_room' then 'public'
          when room.visibility = 'private' and room.room_mode = 'private_room' then 'friends'
          else 'code'
        end as room_access,
        room.created_at as room_created_at
      from public.arena_rooms room
      where room.owner_user_id = friends.friend_user_id
        and room.status in ('lobby_open', 'staging', 'countdown_ready', 'active')
        and exists (
          select 1
          from public.arena_room_participants participant
          where participant.room_id = room.id
            and participant.connection_status = 'active'
        )
        and (
          (
            room.visibility = 'public'
            and room.room_mode = 'public_room'
          )
          or (
            room.visibility = 'private'
            and room.room_mode = 'private_room'
            and public.saker_are_friends(current_account.user_id, room.owner_user_id)
          )
        )
      order by room.created_at desc
      limit 1
    ) active_room on true
    where not public._is_user_socially_suspended(profile.id)
      and not exists (
        select 1
        from public.user_blocks blocks
        where (blocks.blocker_id = current_account.user_id and blocks.blocked_id = friends.friend_user_id)
           or (blocks.blocker_id = friends.friend_user_id and blocks.blocked_id = current_account.user_id)
      )
    order by
      active_room.room_created_at desc nulls last,
      coalesce(nullif(profile.display_name, ''), profile.username, friends.friend_user_id::text);
end;
$$;


ALTER FUNCTION "public"."list_saker_arena_friends"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."list_saker_connections"() RETURNS TABLE("connection_id" "uuid", "user_id" "uuid", "username" "text", "display_name" "text", "avatar_url" "text", "is_public" boolean, "relationship" "text", "created_at" timestamp with time zone)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  with current_account as (
    select
      (select auth.uid()) as user_id,
      coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false) as is_anonymous
  ),
  social_edges as (
    select
      follows.id as connection_id,
      case
        when follows.follower_id = current_account.user_id then follows.following_id
        else follows.follower_id
      end as other_user_id,
      case
        when follows.status = 'accepted' then 'accepted'
        when follows.follower_id = current_account.user_id then 'outgoing_pending'
        else 'incoming_pending'
      end as relationship,
      follows.created_at
    from public.user_follows follows
    cross join current_account
    where current_account.user_id is not null
      and current_account.is_anonymous is false
      and (
        follows.follower_id = current_account.user_id
        or follows.following_id = current_account.user_id
      )
      and follows.status in ('accepted', 'pending')
  )
  select distinct on (social_edges.other_user_id, social_edges.relationship)
    social_edges.connection_id,
    profile.id as user_id,
    profile.username,
    profile.display_name,
    profile.avatar_url,
    profile.is_public,
    social_edges.relationship,
    social_edges.created_at
  from social_edges
  cross join current_account
  join public.user_profiles profile on profile.id = social_edges.other_user_id
  where not public._is_user_socially_suspended(profile.id)
    and not exists (
      select 1
      from public.user_blocks blocks
      where (blocks.blocker_id = current_account.user_id and blocks.blocked_id = profile.id)
         or (blocks.blocker_id = profile.id and blocks.blocked_id = current_account.user_id)
    )
  order by
    social_edges.other_user_id,
    social_edges.relationship,
    social_edges.created_at desc;
$$;


ALTER FUNCTION "public"."list_saker_connections"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."list_saker_planner_window"("p_start_date" "date" DEFAULT CURRENT_DATE, "p_days" integer DEFAULT 14) RETURNS TABLE("planned_workout_id" bigint, "effective_date" "date", "name" "text", "workout_type" "text", "scheduled_date" "date", "day_of_week" smallint, "sort_order" integer, "duration_minutes" integer, "target_distance_m" double precision, "target_pace_sec_per_km" double precision, "target_hr_zone" smallint, "is_completed" boolean, "is_skipped" boolean, "completed_workout_id" bigint, "completed_health_activity_id" bigint, "plan_session_id" bigint, "session_snapshot" "jsonb", "steps" "jsonb")
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  with current_account as (
    select
      (select auth.uid()) as user_id,
      coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false) as is_anonymous,
      coalesce(p_start_date, current_date) as start_date,
      least(greatest(coalesce(p_days, 14), 1), 31) as safe_days
  ),
  calendar_days as (
    select generated_day::date as effective_date
    from current_account
    cross join generate_series(
      current_account.start_date,
      current_account.start_date + (current_account.safe_days - 1),
      interval '1 day'
    ) as generated_day
  ),
  owned_plans as (
    select
      planned.*,
      coalesce(planned.scheduled_date, calendar_days.effective_date) as effective_date
    from current_account
    join public.planned_workouts planned
      on planned.user_id = current_account.user_id
    left join calendar_days
      on planned.scheduled_date is null
     and planned.day_of_week is not null
     and planned.day_of_week = extract(dow from calendar_days.effective_date)::smallint
    where current_account.user_id is not null
      and current_account.is_anonymous is false
      and planned.is_current is true
      and (
        (
          planned.scheduled_date is not null
          and planned.scheduled_date >= current_account.start_date
          and planned.scheduled_date < current_account.start_date + current_account.safe_days
        )
        or (
          planned.scheduled_date is null
          and calendar_days.effective_date is not null
          and (
            planned.program_id is null
            or exists (
              select 1
              from public.training_programs program
              where program.id = planned.program_id
                and program.user_id = current_account.user_id
                and program.is_active is true
            )
          )
        )
      )
  )
  select
    owned_plans.id as planned_workout_id,
    owned_plans.effective_date,
    owned_plans.name,
    owned_plans.workout_type,
    owned_plans.scheduled_date,
    owned_plans.day_of_week,
    owned_plans.sort_order,
    owned_plans.duration_minutes,
    owned_plans.target_distance_m,
    owned_plans.target_pace_sec_per_km,
    owned_plans.target_hr_zone,
    owned_plans.is_completed,
    owned_plans.is_skipped,
    owned_plans.completed_workout_id,
    owned_plans.completed_health_activity_id,
    owned_plans.plan_session_id,
    coalesce(owned_plans.session_snapshot, '{}'::jsonb) as session_snapshot,
    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'id', step.id,
            'step_order', step.step_order,
            'step_type', step.step_type::text,
            'duration_type', step.duration_type::text,
            'duration_value', step.duration_value,
            'distance_unit', step.distance_unit,
            'target_type', step.target_type::text,
            'target_value', step.target_value,
            'target_low', step.target_low,
            'target_high', step.target_high,
            'repeat_count', step.repeat_count,
            'repeat_group', step.repeat_group,
            'description', step.description,
            'notes', step.notes
          )
          order by step.step_order, step.id
        )
        from public.planned_workout_steps step
        where step.planned_workout_id = owned_plans.id
          and step.user_id = (select user_id from current_account)
      ),
      '[]'::jsonb
    ) as steps
  from owned_plans
  order by owned_plans.effective_date, owned_plans.sort_order, owned_plans.id;
$$;


ALTER FUNCTION "public"."list_saker_planner_window"("p_start_date" "date", "p_days" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."log_food_with_fast_handling"("p_entry" "jsonb", "p_confirm_end_fast" boolean DEFAULT false, "p_client_request_id" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _request_id TEXT := NULLIF(btrim(p_client_request_id), '');
  _cached_response JSONB;
  _logged_at TIMESTAMPTZ :=
    COALESCE((p_entry->>'logged_at')::timestamptz, now());
  _quantity DOUBLE PRECISION :=
    COALESCE((p_entry->>'quantity')::double precision, 1.0);
  _calories DOUBLE PRECISION :=
    COALESCE((p_entry->>'calories')::double precision, 0);
  _is_fast_breaking BOOLEAN := (_calories * _quantity) > 0;
  _active public.fasting_sessions%ROWTYPE;
  _inserted public.food_logs%ROWTYPE;
  _ended public.fasting_sessions%ROWTYPE;
  _should_apply_fast BOOLEAN := false;
  _response JSONB;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF _request_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended(_caller::text || ':' || _request_id, 0)
    );

    SELECT response
      INTO _cached_response
      FROM public.food_log_client_requests req
     WHERE req.request_id = _request_id
       AND req.user_id = _caller
     LIMIT 1;

    IF _cached_response IS NOT NULL THEN
      RETURN _cached_response;
    END IF;
  END IF;

  SELECT *
    INTO _active
    FROM public.fasting_sessions fs
   WHERE fs.user_id = _caller
     AND fs.end_time IS NULL
   ORDER BY fs.start_time DESC
   LIMIT 1;

  _should_apply_fast :=
    _active.id IS NOT NULL
    AND _logged_at >= _active.start_time
    AND _logged_at <= now();

  IF _should_apply_fast AND _is_fast_breaking AND NOT p_confirm_end_fast THEN
    _response := jsonb_build_object(
      'status', 'confirmation_required',
      'food_log', NULL,
      'fasting_session', to_jsonb(_active)
    );
  ELSE
    _inserted := public._insert_food_log_from_json(_caller, p_entry, _logged_at);

    IF _should_apply_fast AND _is_fast_breaking THEN
      UPDATE public.fasting_sessions
         SET end_time = _logged_at,
             ended_reason = 'food_log',
             ended_by_food_log_id = _inserted.id,
             updated_at = now()
       WHERE id = _active.id
         AND end_time IS NULL
       RETURNING * INTO _ended;

      _response := jsonb_build_object(
        'status', CASE
          WHEN _ended.id IS NOT NULL THEN 'fast_ended_and_logged'
          ELSE 'no_active_fast'
        END,
        'food_log', to_jsonb(_inserted),
        'fasting_session', CASE
          WHEN _ended.id IS NOT NULL THEN to_jsonb(_ended)
          ELSE NULL
        END
      );
    ELSE
      _response := jsonb_build_object(
        'status', CASE
          WHEN _should_apply_fast AND NOT _is_fast_breaking
            THEN 'logged_without_ending'
          WHEN _active.id IS NULL
            THEN 'no_active_fast'
          ELSE 'logged'
        END,
        'food_log', to_jsonb(_inserted),
        'fasting_session', CASE
          WHEN _active.id IS NOT NULL THEN to_jsonb(_active)
          ELSE NULL
        END
      );
    END IF;
  END IF;

  IF _request_id IS NOT NULL
     AND COALESCE(_response->>'status', '') <> 'confirmation_required' THEN
    INSERT INTO public.food_log_client_requests (
      request_id,
      user_id,
      response
    )
    VALUES (
      _request_id,
      _caller,
      _response
    )
    ON CONFLICT (request_id, user_id) DO UPDATE
      SET response = EXCLUDED.response;
  END IF;

  RETURN _response;
END;
$$;


ALTER FUNCTION "public"."log_food_with_fast_handling"("p_entry" "jsonb", "p_confirm_end_fast" boolean, "p_client_request_id" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."log_recovery_session"("p_recovery_type" "text", "p_started_at" timestamp with time zone, "p_ended_at" timestamp with time zone, "p_source" "text", "p_planned_recovery_session_id" bigint DEFAULT NULL::bigint, "p_notes" "text" DEFAULT NULL::"text", "p_temperature_celsius" double precision DEFAULT NULL::double precision) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _planned public.planned_recovery_sessions%ROWTYPE;
  _existing public.recovery_sessions%ROWTYPE;
  _session public.recovery_sessions%ROWTYPE;
  _duration_seconds INT;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF p_recovery_type IS NULL OR btrim(p_recovery_type) = '' THEN
    RAISE EXCEPTION 'A recovery type is required.';
  END IF;

  IF p_recovery_type NOT IN (
    'stretch',
    'foam_roll',
    'sauna',
    'cold_plunge',
    'massage',
    'yoga'
  ) THEN
    RAISE EXCEPTION 'Unsupported recovery type.';
  END IF;

  IF p_source IS NULL OR btrim(p_source) = '' THEN
    RAISE EXCEPTION 'A recovery source is required.';
  END IF;

  IF p_source NOT IN (
    'timer_planned',
    'timer_manual',
    'manual_planned',
    'manual_unscheduled'
  ) THEN
    RAISE EXCEPTION 'Unsupported recovery source.';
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

  IF p_planned_recovery_session_id IS NOT NULL THEN
    SELECT *
      INTO _planned
      FROM public.planned_recovery_sessions prs
     WHERE prs.id = p_planned_recovery_session_id
       AND prs.user_id = _caller
     LIMIT 1;

    IF _planned.id IS NULL THEN
      RAISE EXCEPTION 'Planned recovery session not found.';
    END IF;

    IF _planned.recovery_type IS DISTINCT FROM p_recovery_type THEN
      RAISE EXCEPTION 'Planned recovery type does not match the logged session.';
    END IF;

    SELECT *
      INTO _existing
      FROM public.recovery_sessions rs
     WHERE rs.planned_recovery_session_id = p_planned_recovery_session_id
       AND rs.user_id = _caller
     LIMIT 1;

    IF _existing.id IS NOT NULL THEN
      UPDATE public.planned_recovery_sessions
         SET is_completed = true,
             updated_at = now()
       WHERE id = _planned.id;

      RETURN to_jsonb(_existing);
    END IF;
  END IF;

  INSERT INTO public.recovery_sessions (
    user_id,
    recovery_type,
    started_at,
    ended_at,
    duration_seconds,
    source,
    planned_recovery_session_id,
    notes,
    temperature_celsius
  ) VALUES (
    _caller,
    p_recovery_type,
    p_started_at,
    p_ended_at,
    _duration_seconds,
    p_source,
    p_planned_recovery_session_id,
    NULLIF(btrim(COALESCE(p_notes, '')), ''),
    p_temperature_celsius
  )
  RETURNING * INTO _session;

  IF p_planned_recovery_session_id IS NOT NULL THEN
    UPDATE public.planned_recovery_sessions
       SET is_completed = true,
           updated_at = now()
     WHERE id = p_planned_recovery_session_id
       AND user_id = _caller;
  END IF;

  RETURN to_jsonb(_session);
END;
$$;


ALTER FUNCTION "public"."log_recovery_session"("p_recovery_type" "text", "p_started_at" timestamp with time zone, "p_ended_at" timestamp with time zone, "p_source" "text", "p_planned_recovery_session_id" bigint, "p_notes" "text", "p_temperature_celsius" double precision) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."mark_notifications_read"("notification_ids" "uuid"[] DEFAULT NULL::"uuid"[]) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF notification_ids IS NULL THEN
    UPDATE notifications SET read = true
    WHERE user_id = auth.uid() AND read = false;
  ELSE
    UPDATE notifications SET read = true
    WHERE user_id = auth.uid() AND id = ANY(notification_ids);
  END IF;
END;
$$;


ALTER FUNCTION "public"."mark_notifications_read"("notification_ids" "uuid"[]) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."mark_report_under_review"("p_report_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _actor UUID := public._assert_moderation_actor_user_id(p_actor_user_id);
  _note TEXT := public._normalize_moderation_note(p_reviewer_note, false);
  _report public.content_reports%ROWTYPE;
BEGIN
  SELECT *
    INTO _report
    FROM public.content_reports cr
   WHERE cr.id = p_report_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Report not found';
  END IF;

  IF _report.status = 'resolved' THEN
    RAISE EXCEPTION 'Report is already resolved';
  END IF;

  UPDATE public.content_reports
     SET status = 'under_review',
         reviewer_user_id = _actor,
         reviewer_note = COALESCE(_note, reviewer_note),
         resolution_code = NULL,
         resolved_at = NULL
   WHERE id = p_report_id
  RETURNING * INTO _report;

  PERFORM public._insert_moderation_action_log(
    _report.id,
    _actor,
    'moderator',
    'report_marked_under_review',
    _report.target_type,
    _report.target_id,
    _report.target_owner_user_id,
    jsonb_build_object(
      'reviewer_note', _note
    )
  );

  RETURN jsonb_build_object(
    'report_id', _report.id,
    'status', _report.status,
    'reviewer_user_id', _report.reviewer_user_id,
    'resolved_at', _report.resolved_at
  );
END;
$$;


ALTER FUNCTION "public"."mark_report_under_review"("p_report_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."match_or_insert_fit_activity"("p_fit_file_hash" "text", "p_activity_type" "text", "p_name" "text", "p_start_time" timestamp with time zone, "p_duration_seconds" integer DEFAULT 0, "p_distance_m" double precision DEFAULT 0, "p_calories" integer DEFAULT 0, "p_avg_hr" integer DEFAULT 0, "p_max_hr" integer DEFAULT 0) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_user_id  uuid := auth.uid();
  v_row      record;
  v_result   jsonb;
BEGIN
  -- Caller must be authenticated
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- ── A) Duplicate check: same user + same .fit hash ──────────────────────
  SELECT * INTO v_row
    FROM health_activities
   WHERE user_id       = v_user_id
     AND fit_file_hash = p_fit_file_hash;

  IF FOUND THEN
    -- Already uploaded — return existing row
    v_result := jsonb_build_object(
      'status', 'duplicate',
      'id',     v_row.id,
      'name',   v_row.name
    );
    RETURN v_result;
  END IF;

  -- ── B) Match existing activity by type + start_time ±5 min ──────────────
  SELECT * INTO v_row
    FROM health_activities
   WHERE user_id       = v_user_id
     AND activity_type = p_activity_type
     AND start_time BETWEEN p_start_time - interval '5 minutes'
                        AND p_start_time + interval '5 minutes'
   ORDER BY abs(extract(epoch FROM (start_time - p_start_time)))
   LIMIT 1;

  IF FOUND THEN
    -- Attach hash to the matched row; enrich with .fit data where richer
    UPDATE health_activities
       SET fit_file_hash    = p_fit_file_hash,
           avg_hr           = GREATEST(avg_hr, p_avg_hr),
           max_hr           = GREATEST(COALESCE(max_hr, 0), p_max_hr),
           distance_m       = GREATEST(distance_m, p_distance_m),
           calories         = GREATEST(calories, p_calories),
           duration_seconds = GREATEST(duration_seconds, p_duration_seconds)
     WHERE id = v_row.id;

    v_result := jsonb_build_object(
      'status', 'matched',
      'id',     v_row.id,
      'name',   v_row.name
    );
    RETURN v_result;
  END IF;

  -- ── C) No match — insert new activity ───────────────────────────────────
  INSERT INTO health_activities (
    user_id, external_id, activity_type, name, start_time,
    duration_seconds, distance_m, calories, avg_hr, max_hr,
    source, fit_file_hash, logged_at
  ) VALUES (
    v_user_id,
    'fit_file_' || p_fit_file_hash,   -- external_id for general dedup
    p_activity_type,
    p_name,
    p_start_time,
    p_duration_seconds,
    p_distance_m,
    p_calories,
    p_avg_hr,
    p_max_hr,
    'fit_file',
    p_fit_file_hash,
    now()
  )
  RETURNING id, name INTO v_row;

  v_result := jsonb_build_object(
    'status', 'inserted',
    'id',     v_row.id,
    'name',   v_row.name
  );
  RETURN v_result;
END;
$$;


ALTER FUNCTION "public"."match_or_insert_fit_activity"("p_fit_file_hash" "text", "p_activity_type" "text", "p_name" "text", "p_start_time" timestamp with time zone, "p_duration_seconds" integer, "p_distance_m" double precision, "p_calories" integer, "p_avg_hr" integer, "p_max_hr" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."moderation_action_log_append_only_guard"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND current_setting('app.account_deletion', true) = 'on' THEN
    RETURN OLD;
  END IF;

  RAISE EXCEPTION 'moderation_action_log is append-only';
END;
$$;


ALTER FUNCTION "public"."moderation_action_log_append_only_guard"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."move_planned_workouts_to_date"("p_workout_ids" bigint[], "p_target_date" "date") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  calling_uid uuid := auth.uid();
  v_count     int;
BEGIN
  IF calling_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF p_target_date IS NULL THEN
    RAISE EXCEPTION 'target_date is required';
  END IF;

  IF array_length(p_workout_ids, 1) IS NULL OR array_length(p_workout_ids, 1) = 0 THEN
    RAISE EXCEPTION 'At least one workout ID is required';
  END IF;

  -- Verify all workout IDs belong to the caller
  SELECT count(*) INTO v_count
  FROM planned_workouts
  WHERE id = ANY(p_workout_ids)
    AND user_id = calling_uid;

  IF v_count != array_length(p_workout_ids, 1) THEN
    RAISE EXCEPTION 'One or more workout IDs not found or not owned by caller';
  END IF;

  -- Move all specified workouts to the target date
  UPDATE planned_workouts
  SET
    scheduled_date = p_target_date,
    updated_at     = now()
  WHERE id = ANY(p_workout_ids)
    AND user_id = calling_uid;
END;
$$;


ALTER FUNCTION "public"."move_planned_workouts_to_date"("p_workout_ids" bigint[], "p_target_date" "date") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."move_planned_workouts_to_date"("p_workout_ids" bigint[], "p_target_date" "date") IS 'Batch-move planned workouts to a target date. Recurring workouts get a one-time scheduled_date override; they return to their normal day_of_week slot next week.';



CREATE OR REPLACE FUNCTION "public"."normalize_equipment_instance_scope_values"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF NEW.scope = 'user' AND NEW.owner_user_id IS NULL THEN
    NEW.owner_user_id = auth.uid();
  ELSIF NEW.scope = 'gym' THEN
    NEW.owner_user_id = NULL;
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."normalize_equipment_instance_scope_values"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."normalize_exercise_search_text"("p_text" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE STRICT
    SET "search_path" TO 'public'
    AS $$
  SELECT trim(
    regexp_replace(
      regexp_replace(lower(unaccent(p_text)), '[^a-z0-9]+', ' ', 'g'),
      '\s+',
      ' ',
      'g'
    )
  );
$$;


ALTER FUNCTION "public"."normalize_exercise_search_text"("p_text" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."passport_badge_result_label"("p_metrics_type" "text", "p_metrics_payload" "jsonb", "p_official_time_seconds" integer DEFAULT NULL::integer) RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT CASE
    WHEN p_official_time_seconds IS NOT NULL
         AND p_official_time_seconds > 0
    THEN public.passport_duration_label(p_official_time_seconds)
    WHEN p_metrics_type = 'endurance'
         AND COALESCE((p_metrics_payload ->> 'timeSeconds')::INT, 0) > 0
    THEN public.passport_duration_label((p_metrics_payload ->> 'timeSeconds')::INT)
    WHEN p_metrics_type = 'multisport'
         AND COALESCE((p_metrics_payload ->> 'totalTimeSeconds')::INT, 0) > 0
    THEN public.passport_duration_label((p_metrics_payload ->> 'totalTimeSeconds')::INT)
    WHEN p_metrics_type = 'obstacle_race'
         AND COALESCE((p_metrics_payload ->> 'timeSeconds')::INT, 0) > 0
    THEN public.passport_duration_label((p_metrics_payload ->> 'timeSeconds')::INT)
    WHEN p_metrics_type = 'hyrox'
         AND COALESCE((p_metrics_payload ->> 'totalTimeSeconds')::INT, 0) > 0
    THEN public.passport_duration_label((p_metrics_payload ->> 'totalTimeSeconds')::INT)
    WHEN p_metrics_type = 'powerlifting'
         AND COALESCE((p_metrics_payload ->> 'totalKg')::NUMERIC, 0) > 0
    THEN trim(to_char((p_metrics_payload ->> 'totalKg')::NUMERIC, 'FM999999990.0')) || ' kg'
    WHEN p_metrics_type = 'generic'
    THEN NULLIF(
      btrim(
        concat_ws(
          ' ',
          CASE
            WHEN p_metrics_payload ? 'primaryValue'
                 AND jsonb_typeof(p_metrics_payload -> 'primaryValue') <> 'null'
            THEN p_metrics_payload ->> 'primaryValue'
            ELSE NULL
          END,
          NULLIF(p_metrics_payload ->> 'primaryUnit', '')
        )
      ),
      ''
    )
    ELSE NULL
  END
$$;


ALTER FUNCTION "public"."passport_badge_result_label"("p_metrics_type" "text", "p_metrics_payload" "jsonb", "p_official_time_seconds" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."passport_badge_result_time"("p_metrics_type" "text", "p_metrics_payload" "jsonb", "p_official_time_seconds" integer DEFAULT NULL::integer) RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT CASE
    WHEN p_official_time_seconds IS NOT NULL
         AND p_official_time_seconds > 0
    THEN public.passport_duration_label(p_official_time_seconds)
    WHEN p_metrics_type = 'endurance'
         AND COALESCE((p_metrics_payload ->> 'timeSeconds')::INT, 0) > 0
    THEN public.passport_duration_label((p_metrics_payload ->> 'timeSeconds')::INT)
    WHEN p_metrics_type = 'multisport'
         AND COALESCE((p_metrics_payload ->> 'totalTimeSeconds')::INT, 0) > 0
    THEN public.passport_duration_label((p_metrics_payload ->> 'totalTimeSeconds')::INT)
    WHEN p_metrics_type = 'obstacle_race'
         AND COALESCE((p_metrics_payload ->> 'timeSeconds')::INT, 0) > 0
    THEN public.passport_duration_label((p_metrics_payload ->> 'timeSeconds')::INT)
    WHEN p_metrics_type = 'hyrox'
         AND COALESCE((p_metrics_payload ->> 'totalTimeSeconds')::INT, 0) > 0
    THEN public.passport_duration_label((p_metrics_payload ->> 'totalTimeSeconds')::INT)
    ELSE NULL
  END
$$;


ALTER FUNCTION "public"."passport_badge_result_time"("p_metrics_type" "text", "p_metrics_payload" "jsonb", "p_official_time_seconds" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."passport_badge_result_type_label"("p_sport_key" "text", "p_distance_category" "text" DEFAULT NULL::"text", "p_display_name" "text" DEFAULT NULL::"text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT COALESCE(
    public.passport_normalize_badge_result_type_label(p_distance_category),
    public.passport_normalize_badge_result_type_label(p_display_name),
    CASE NULLIF(btrim(COALESCE(p_sport_key, '')), '')
      WHEN 'run_5k' THEN '5K'
      WHEN 'run_10k' THEN '10K'
      WHEN 'run_half' THEN 'Half Marathon'
      WHEN 'run_marathon' THEN 'Marathon'
      WHEN 'run_ultra' THEN 'Ultra'
      WHEN 'cycle_road' THEN 'Road Cycling'
      WHEN 'cycle_gravel' THEN 'Gravel Cycling'
      WHEN 'cycle_mtb' THEN 'Mountain Biking'
      WHEN 'cycle_century' THEN 'Century Ride'
      WHEN 'swim_pool' THEN 'Pool Swim'
      WHEN 'swim_open_water' THEN 'Open Water Swim'
      WHEN 'tri_sprint' THEN 'Sprint Triathlon'
      WHEN 'tri_olympic' THEN 'Olympic Triathlon'
      WHEN 'tri_70_3' THEN '70.3 Triathlon'
      WHEN 'tri_full_distance' THEN 'Full Distance Triathlon'
      WHEN 'ocr_sprint' THEN 'OCR Sprint'
      WHEN 'ocr_super' THEN 'OCR Super'
      WHEN 'ocr_beast' THEN 'OCR Beast'
      WHEN 'ocr_ultra' THEN 'OCR Ultra'
      WHEN 'hyrox_open' THEN 'HYROX'
      WHEN 'hyrox_pro' THEN 'HYROX'
      WHEN 'powerlifting_meet' THEN 'Powerlifting'
      ELSE NULL
    END
  )
$$;


ALTER FUNCTION "public"."passport_badge_result_type_label"("p_sport_key" "text", "p_distance_category" "text", "p_display_name" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."passport_distance_label"("p_meters" numeric) RETURNS "text"
    LANGUAGE "plpgsql" IMMUTABLE
    AS $$
BEGIN
  IF p_meters IS NULL OR p_meters <= 0 THEN
    RETURN '';
  END IF;

  IF p_meters >= 1000 THEN
    RETURN trim(to_char(round((p_meters / 1000.0)::numeric, 2), 'FM999999990.00')) || ' km';
  END IF;

  RETURN trim(to_char(round(p_meters::numeric, 0), 'FM999999990')) || ' m';
END;
$$;


ALTER FUNCTION "public"."passport_distance_label"("p_meters" numeric) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."passport_duration_label"("p_seconds" integer) RETURNS "text"
    LANGUAGE "plpgsql" IMMUTABLE
    AS $$
DECLARE
  _hours   INT;
  _minutes INT;
  _seconds INT;
BEGIN
  IF p_seconds IS NULL OR p_seconds <= 0 THEN
    RETURN '';
  END IF;

  _hours := p_seconds / 3600;
  _minutes := (p_seconds % 3600) / 60;
  _seconds := p_seconds % 60;

  IF _hours > 0 THEN
    RETURN _hours::TEXT || 'h ' || _minutes::TEXT || 'm';
  END IF;

  RETURN _minutes::TEXT || 'm ' || _seconds::TEXT || 's';
END;
$$;


ALTER FUNCTION "public"."passport_duration_label"("p_seconds" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."passport_metric_summary"("p_metrics_type" "text", "p_metrics_payload" "jsonb") RETURNS "text"
    LANGUAGE "plpgsql" IMMUTABLE
    AS $$
DECLARE
  _duration TEXT := '';
  _distance TEXT := '';
BEGIN
  IF p_metrics_payload IS NULL THEN
    RETURN '';
  END IF;

  CASE COALESCE(p_metrics_type, '')
    WHEN 'endurance' THEN
      _duration := public.passport_duration_label((p_metrics_payload ->> 'timeSeconds')::INT);
      _distance := public.passport_distance_label((p_metrics_payload ->> 'distanceMeters')::NUMERIC);
      RETURN concat_ws(' • ', NULLIF(_duration, ''), NULLIF(_distance, ''));

    WHEN 'obstacle_race' THEN
      _duration := public.passport_duration_label((p_metrics_payload ->> 'timeSeconds')::INT);
      _distance := public.passport_distance_label((p_metrics_payload ->> 'distanceMeters')::NUMERIC);
      RETURN concat_ws(' • ', NULLIF(_duration, ''), NULLIF(_distance, ''));

    WHEN 'multisport' THEN
      RETURN public.passport_duration_label((p_metrics_payload ->> 'totalTimeSeconds')::INT);

    WHEN 'hyrox' THEN
      RETURN public.passport_duration_label((p_metrics_payload ->> 'totalTimeSeconds')::INT);

    WHEN 'powerlifting' THEN
      IF (p_metrics_payload ->> 'totalKg') IS NULL THEN
        RETURN '';
      END IF;
      RETURN trim(to_char((p_metrics_payload ->> 'totalKg')::NUMERIC, 'FM999999990.0')) || ' kg';

    WHEN 'generic' THEN
      RETURN trim(
        concat_ws(
          ' ',
          NULLIF(p_metrics_payload ->> 'primaryLabel', ''),
          CASE
            WHEN (p_metrics_payload ? 'primaryValue')
            THEN (p_metrics_payload ->> 'primaryValue')
            ELSE NULL
          END,
          NULLIF(p_metrics_payload ->> 'primaryUnit', '')
        )
      );
  END CASE;

  RETURN '';
END;
$$;


ALTER FUNCTION "public"."passport_metric_summary"("p_metrics_type" "text", "p_metrics_payload" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."passport_normalize_badge_result_type_label"("p_raw" "text") RETURNS "text"
    LANGUAGE "plpgsql" IMMUTABLE
    AS $$
DECLARE
  _label TEXT := NULLIF(
    regexp_replace(
      replace(replace(lower(COALESCE(p_raw, '')), '_', ' '), '-', ' '),
      '\s+',
      ' ',
      'g'
    ),
    ''
  );
BEGIN
  IF _label IS NULL THEN
    RETURN NULL;
  END IF;

  _label := btrim(_label);

  CASE _label
    WHEN '5k' THEN RETURN '5K';
    WHEN '5k run' THEN RETURN '5K';
    WHEN '10k' THEN RETURN '10K';
    WHEN '10k run' THEN RETURN '10K';
    WHEN 'half' THEN RETURN 'Half Marathon';
    WHEN 'half marathon' THEN RETURN 'Half Marathon';
    WHEN 'marathon' THEN RETURN 'Marathon';
    WHEN 'ultra' THEN RETURN 'Ultra';
    WHEN 'ultra run' THEN RETURN 'Ultra';
    WHEN 'hyrox' THEN RETURN 'HYROX';
    WHEN 'hyrox open' THEN RETURN 'HYROX';
    WHEN 'hyrox pro' THEN RETURN 'HYROX';
    WHEN 'ocr' THEN RETURN 'OCR';
    ELSE NULL;
  END CASE;

  IF right(_label, 4) = ' run' THEN
    RETURN public.passport_normalize_badge_result_type_label(
      left(_label, char_length(_label) - 4)
    );
  END IF;

  RETURN replace(replace(initcap(_label), 'Hyrox', 'HYROX'), 'Ocr', 'OCR');
END;
$$;


ALTER FUNCTION "public"."passport_normalize_badge_result_type_label"("p_raw" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."passport_prepend_image"("p_images" "text"[], "p_passport_url" "text") RETURNS "text"[]
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT CASE
    WHEN p_passport_url IS NULL OR btrim(p_passport_url) = '' THEN
      COALESCE(p_images, '{}'::TEXT[])
    ELSE
      ARRAY[p_passport_url] || public.passport_remove_image(
        p_images,
        p_passport_url
      )
  END;
$$;


ALTER FUNCTION "public"."passport_prepend_image"("p_images" "text"[], "p_passport_url" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."passport_reconcile_post_images"("p_images" "text"[], "p_previous_passport_url" "text", "p_current_passport_url" "text", "p_keep_current" boolean DEFAULT true) RETURNS "text"[]
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT CASE
    WHEN p_keep_current
         AND p_current_passport_url IS NOT NULL
         AND btrim(p_current_passport_url) <> ''
    THEN public.passport_prepend_image(
      cleaned_images,
      p_current_passport_url
    )
    ELSE cleaned_images
  END
  FROM (
    SELECT public.passport_remove_image(
      public.passport_remove_image(
        COALESCE(p_images, '{}'::TEXT[]),
        p_previous_passport_url
      ),
      p_current_passport_url
    ) AS cleaned_images
  ) cleaned;
$$;


ALTER FUNCTION "public"."passport_reconcile_post_images"("p_images" "text"[], "p_previous_passport_url" "text", "p_current_passport_url" "text", "p_keep_current" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."passport_remove_image"("p_images" "text"[], "p_remove_url" "text") RETURNS "text"[]
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT CASE
    WHEN p_remove_url IS NULL OR btrim(p_remove_url) = '' THEN
      COALESCE(p_images, '{}'::TEXT[])
    ELSE
      COALESCE(
        array_remove(COALESCE(p_images, '{}'::TEXT[]), p_remove_url),
        '{}'::TEXT[]
      )
  END;
$$;


ALTER FUNCTION "public"."passport_remove_image"("p_images" "text"[], "p_remove_url" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."post_comments_integrity_guard"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _parent_post_id UUID;
  _parent_user_id UUID;
  _parent_hidden BOOLEAN := false;
  _post_deleted BOOLEAN := false;
  _post_hidden BOOLEAN := false;
BEGIN
  IF NEW.user_id IS NULL OR NEW.post_id IS NULL THEN
    RAISE EXCEPTION 'user_id and post_id are required';
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'user_id cannot be changed';
  END IF;

  IF TG_OP = 'INSERT' THEN
    PERFORM public._assert_social_account_not_suspended(NEW.user_id);
  END IF;

  IF NULLIF(btrim(COALESCE(NEW.body, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Comment body cannot be empty';
  END IF;

  IF COALESCE(NEW.moderation_hidden, false) THEN
    IF NEW.moderation_hidden_reason IS NULL
       OR NEW.moderation_hidden_source IS NULL
       OR NEW.moderation_hidden_at IS NULL THEN
      RAISE EXCEPTION 'Moderation-hidden comments require reason, source, and timestamp';
    END IF;
  END IF;

  SELECT COALESCE(up.deleted, false), COALESCE(up.moderation_hidden, false)
    INTO _post_deleted, _post_hidden
    FROM public.user_posts up
   WHERE up.id = NEW.post_id;

  IF COALESCE(_post_deleted, false) THEN
    RAISE EXCEPTION 'Cannot comment on a deleted post';
  END IF;

  IF COALESCE(_post_hidden, false) THEN
    RAISE EXCEPTION 'Cannot comment on a hidden post';
  END IF;

  IF NEW.parent_comment_id IS NOT NULL THEN
    SELECT pc.post_id, pc.user_id, COALESCE(pc.moderation_hidden, false)
      INTO _parent_post_id, _parent_user_id, _parent_hidden
      FROM public.post_comments pc
     WHERE pc.id = NEW.parent_comment_id;

    IF _parent_post_id IS NULL THEN
      RAISE EXCEPTION 'Parent comment not found';
    END IF;

    IF _parent_post_id IS DISTINCT FROM NEW.post_id THEN
      RAISE EXCEPTION 'Parent comment must belong to the same post';
    END IF;

    IF COALESCE(_parent_hidden, false)
       OR public._is_user_socially_suspended(_parent_user_id) THEN
      RAISE EXCEPTION 'Parent comment not found';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."post_comments_integrity_guard"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."post_media_storage_paths"("p_media_refs" "text"[]) RETURNS "text"[]
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT COALESCE(
    array_agg(ref) FILTER (
      WHERE NULLIF(btrim(ref), '') IS NOT NULL
        AND NOT public._is_http_media_ref(ref)
    ),
    '{}'::TEXT[]
  )
  FROM unnest(COALESCE(p_media_refs, '{}'::TEXT[])) AS ref;
$$;


ALTER FUNCTION "public"."post_media_storage_paths"("p_media_refs" "text"[]) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."prevent_fast_linked_food_log_mutation"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.fasting_sessions fs
    WHERE fs.ended_by_food_log_id = OLD.id
  ) THEN
    RAISE EXCEPTION
      'Food log that ended a fast cannot be changed until the fast is adjusted.';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."prevent_fast_linked_food_log_mutation"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."prevent_referenced_equipment_model_deactivation"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF OLD.is_active = true
     AND NEW.is_active = false
     AND EXISTS (
       SELECT 1
       FROM public.exercise_equipment_defaults eed
       WHERE eed.default_equipment_model_id = NEW.id
     ) THEN
    RAISE EXCEPTION 'Cannot deactivate an equipment model while exercise defaults reference it.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."prevent_referenced_equipment_model_deactivation"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."prevent_template_version_mutation"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
begin
  raise exception 'template_versions are immutable';
end;
$$;


ALTER FUNCTION "public"."prevent_template_version_mutation"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."preview_arena_room_by_code"("p_room_code" "text") RETURNS TABLE("id" "uuid", "owner_user_id" "uuid", "room_code" "text", "name" "text", "visibility" "text", "status" "text", "world_id" "text", "room_mode" "text", "host_participant_id" "uuid", "created_at" timestamp with time zone, "ended_at" timestamp with time zone, "metadata" "jsonb")
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_room_code text := upper(regexp_replace(coalesce(p_room_code, ''), '[^a-zA-Z0-9]', '', 'g'));
  target_room public.arena_rooms%rowtype;
  target_access text;
begin
  if current_user_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  if safe_room_code = '' then
    return;
  end if;

  select *
  into target_room
  from public.arena_rooms room
  where room.room_code = safe_room_code
    and room.status in ('lobby_open', 'staging', 'countdown_ready', 'active')
  limit 1;

  if target_room.id is null then
    return;
  end if;

  target_access := case
    when target_room.visibility = 'public' and target_room.room_mode = 'public_room' then 'public'
    when target_room.visibility = 'private' and target_room.room_mode = 'private_room' then 'friends'
    when target_room.visibility = 'unlisted' and target_room.room_mode = 'private_room' then 'code'
    else 'unknown'
  end;

  if target_access = 'unknown' then
    return;
  end if;

  if target_access = 'friends'
    and (
      is_anonymous
      or not public.saker_are_friends(current_user_id, target_room.owner_user_id)
    ) then
    return;
  end if;

  return query
    select
      target_room.id,
      target_room.owner_user_id,
      target_room.room_code,
      target_room.name,
      target_room.visibility,
      target_room.status,
      target_room.world_id,
      target_room.room_mode,
      target_room.host_participant_id,
      target_room.created_at,
      target_room.ended_at,
      target_room.metadata;
end;
$$;


ALTER FUNCTION "public"."preview_arena_room_by_code"("p_room_code" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."reconcile_active_fast_after_health_sync"("p_window_start" timestamp with time zone, "p_window_end" timestamp with time zone) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _active public.fasting_sessions%ROWTYPE;
  _breaker_id BIGINT;
  _breaker_logged_at TIMESTAMPTZ;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT *
    INTO _active
    FROM public.fasting_sessions fs
   WHERE fs.user_id = _caller
     AND fs.end_time IS NULL
   ORDER BY fs.start_time DESC
   LIMIT 1;

  IF _active.id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT fl.id, fl.logged_at
    INTO _breaker_id, _breaker_logged_at
    FROM public.food_logs fl
   WHERE fl.user_id = _caller
     AND fl.log_source = 'health_connect'
     AND fl.logged_at BETWEEN p_window_start AND p_window_end
     AND fl.logged_at >= _active.start_time
     AND fl.logged_at <= now()
     AND COALESCE(fl.calories, 0) * COALESCE(fl.quantity, 1) > 0
   ORDER BY fl.logged_at ASC, fl.id ASC
   LIMIT 1;

  IF _breaker_id IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE public.fasting_sessions
     SET end_time = _breaker_logged_at,
         ended_reason = 'health_sync',
         ended_by_food_log_id = NULL,
         updated_at = now()
   WHERE id = _active.id
     AND end_time IS NULL
   RETURNING * INTO _active;

  RETURN to_jsonb(_active);
END;
$$;


ALTER FUNCTION "public"."reconcile_active_fast_after_health_sync"("p_window_start" timestamp with time zone, "p_window_end" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."reconcile_arena_room"("p_room_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  target_room public.arena_rooms%rowtype;
  next_host public.arena_room_participants%rowtype;
  has_active_participants boolean;
  has_resumable_participants boolean;
  host_is_active boolean;
begin
  if p_room_id is null then
    return;
  end if;

  select *
  into target_room
  from public.arena_rooms room
  where room.id = p_room_id
  for update;

  if target_room.id is null or target_room.status in ('ended', 'cancelled') then
    return;
  end if;

  select exists (
    select 1
    from public.arena_room_participants participant
    where participant.room_id = p_room_id
      and participant.connection_status = 'active'
  )
  into has_active_participants;

  select exists (
    select 1
    from public.arena_room_participants participant
    where participant.room_id = p_room_id
      and participant.connection_status = 'resumable'
      and (
        participant.resume_expires_at is null
        or participant.resume_expires_at > now()
      )
  )
  into has_resumable_participants;

  if has_active_participants then
    select exists (
      select 1
      from public.arena_room_participants host
      where host.id = target_room.host_participant_id
        and host.room_id = p_room_id
        and host.connection_status = 'active'
    )
    into host_is_active;

    if not host_is_active then
      select *
      into next_host
      from public.arena_room_participants participant
      where participant.room_id = p_room_id
        and participant.connection_status = 'active'
      order by participant.joined_at asc, participant.id asc
      limit 1;

      update public.arena_room_participants participant
      set role = case
        when participant.id = next_host.id then 'host'
        when participant.role = 'host' and participant.device_role = 'none' then 'spectator'
        when participant.role = 'host' then 'participant'
        else participant.role
      end
      where participant.room_id = p_room_id
        and (
          participant.id = next_host.id
          or (participant.role = 'host' and participant.connection_status = 'active')
        );

      update public.arena_rooms
      set
        host_participant_id = next_host.id,
        owner_user_id = coalesce(next_host.user_id, owner_user_id),
        ended_at = null
      where id = p_room_id;
    else
      update public.arena_rooms
      set ended_at = null
      where id = p_room_id;
    end if;

    return;
  end if;

  if has_resumable_participants then
    update public.arena_rooms
    set ended_at = null
    where id = p_room_id;
    return;
  end if;

  update public.arena_rooms
  set
    status = 'ended',
    ended_at = coalesce(ended_at, now())
  where id = p_room_id
    and status not in ('ended', 'cancelled');
end;
$$;


ALTER FUNCTION "public"."reconcile_arena_room"("p_room_id" "uuid") OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."arena_event_results" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "event_id" "uuid" NOT NULL,
    "wave_id" "uuid" NOT NULL,
    "participant_id" "uuid",
    "entry_id" "uuid",
    "user_id" "uuid" NOT NULL,
    "world_id" "text" NOT NULL,
    "finish_time_ms" integer,
    "rank" integer,
    "distance_meters" double precision DEFAULT 0 NOT NULL,
    "status" "text" NOT NULL,
    "activity_summary_id" "uuid",
    "session_summary_id" "uuid",
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "recorded_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "arena_event_results_metadata_object_chk" CHECK (("jsonb_typeof"("metadata") = 'object'::"text")),
    CONSTRAINT "arena_event_results_status_check" CHECK (("status" = ANY (ARRAY['finished'::"text", 'dnf'::"text", 'disconnected'::"text", 'unranked'::"text"]))),
    CONSTRAINT "arena_event_results_status_chk" CHECK (("status" = ANY (ARRAY['finished'::"text", 'dnf'::"text", 'disconnected'::"text", 'unranked'::"text"]))),
    CONSTRAINT "arena_event_results_time_rank_chk" CHECK (((("finish_time_ms" IS NULL) OR ("finish_time_ms" >= 0)) AND (("rank" IS NULL) OR ("rank" > 0)) AND ("distance_meters" >= (0)::double precision))),
    CONSTRAINT "arena_event_results_values_check" CHECK (((("rank" IS NULL) OR ("rank" > 0)) AND (("finish_time_ms" IS NULL) OR ("finish_time_ms" >= 0)) AND (("distance_meters" IS NULL) OR (("distance_meters" >= (0)::double precision) AND ("distance_meters" <= (1000000)::double precision))))),
    CONSTRAINT "arena_event_results_world_id_chk" CHECK (("world_id" ~ '^[a-z0-9_]{3,80}$'::"text"))
);


ALTER TABLE "public"."arena_event_results" OWNER TO "postgres";


COMMENT ON TABLE "public"."arena_event_results" IS 'Durable official Arena result summaries written by arena-realtime/service-role paths only; browser clients have no result write grant.';



CREATE OR REPLACE FUNCTION "public"."record_arena_event_result"("p_event_id" "uuid", "p_wave_id" "uuid", "p_participant_id" "uuid", "p_entry_id" "uuid" DEFAULT NULL::"uuid", "p_user_id" "uuid" DEFAULT NULL::"uuid", "p_world_id" "text" DEFAULT NULL::"text", "p_finish_time_ms" integer DEFAULT NULL::integer, "p_rank" integer DEFAULT NULL::integer, "p_distance_meters" double precision DEFAULT 0, "p_status" "text" DEFAULT 'finished'::"text", "p_activity_summary_id" "uuid" DEFAULT NULL::"uuid", "p_session_summary_id" "uuid" DEFAULT NULL::"uuid", "p_metadata" "jsonb" DEFAULT '{}'::"jsonb") RETURNS "public"."arena_event_results"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  safe_status text := lower(coalesce(nullif(btrim(p_status), ''), 'finished'));
  safe_metadata jsonb := case
    when jsonb_typeof(coalesce(p_metadata, '{}'::jsonb)) = 'object' then coalesce(p_metadata, '{}'::jsonb)
    else '{}'::jsonb
  end;
  target_entry public.arena_event_entries%rowtype;
  saved_result public.arena_event_results%rowtype;
  resolved_user_id uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'server-owned result write required' using errcode = '42501';
  end if;

  if safe_status not in ('finished', 'dnf', 'disconnected', 'unranked') then
    raise exception 'invalid event result status' using errcode = '22023';
  end if;

  if p_entry_id is not null then
    select *
    into target_entry
    from public.arena_event_entries entry
    where entry.id = p_entry_id
      and entry.event_id = p_event_id
      and (p_wave_id is null or entry.wave_id = p_wave_id);
  end if;

  resolved_user_id := coalesce(p_user_id, target_entry.user_id);

  if resolved_user_id is null then
    raise exception 'event result user_id is required' using errcode = '23502';
  end if;

  insert into public.arena_event_results (
    event_id,
    wave_id,
    user_id,
    activity_summary_id,
    rank,
    finish_time_ms,
    distance_meters,
    status,
    metadata
  )
  values (
    p_event_id,
    p_wave_id,
    resolved_user_id,
    p_activity_summary_id,
    p_rank,
    p_finish_time_ms,
    greatest(0, round(coalesce(p_distance_meters, 0)))::integer,
    safe_status,
    (
      safe_metadata
      - 'rawBlePackets'
      - 'rawHardwareDiagnostics'
      - 'privateDeviceName'
      - 'deviceName'
      - 'bluetoothId'
      - 'bluetoothDeviceId'
      - 'bluetoothDeviceName'
      - 'routeHistory'
      - 'telemetry'
      - 'samples'
    ) || jsonb_strip_nulls(jsonb_build_object(
      'source', 'arena-realtime',
      'participantId', p_participant_id,
      'entryId', coalesce(p_entry_id, target_entry.id),
      'worldId', p_world_id,
      'sessionSummaryId', p_session_summary_id
    ))
  )
  on conflict (event_id, user_id)
  do update set
    wave_id = excluded.wave_id,
    activity_summary_id = coalesce(excluded.activity_summary_id, public.arena_event_results.activity_summary_id),
    rank = excluded.rank,
    finish_time_ms = excluded.finish_time_ms,
    distance_meters = excluded.distance_meters,
    status = excluded.status,
    metadata = public.arena_event_results.metadata || excluded.metadata
  returning * into saved_result;

  if target_entry.id is not null then
    update public.arena_event_entries entry
    set status = case
      when safe_status = 'finished' then 'finished'
      when safe_status = 'dnf' then 'dnf'
      when safe_status = 'disconnected' then 'disconnected'
      else entry.status
    end
    where entry.id = target_entry.id;
  end if;

  update public.arena_events event
  set status = case
    when event.status in ('cancelled', 'closed') then event.status
    else 'results'
  end
  where event.id = p_event_id;

  return saved_result;
end;
$$;


ALTER FUNCTION "public"."record_arena_event_result"("p_event_id" "uuid", "p_wave_id" "uuid", "p_participant_id" "uuid", "p_entry_id" "uuid", "p_user_id" "uuid", "p_world_id" "text", "p_finish_time_ms" integer, "p_rank" integer, "p_distance_meters" double precision, "p_status" "text", "p_activity_summary_id" "uuid", "p_session_summary_id" "uuid", "p_metadata" "jsonb") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."record_arena_event_result"("p_event_id" "uuid", "p_wave_id" "uuid", "p_participant_id" "uuid", "p_entry_id" "uuid", "p_user_id" "uuid", "p_world_id" "text", "p_finish_time_ms" integer, "p_rank" integer, "p_distance_meters" double precision, "p_status" "text", "p_activity_summary_id" "uuid", "p_session_summary_id" "uuid", "p_metadata" "jsonb") IS 'Service-role-only official Arena result handoff used by arena-realtime. Sanitizes live telemetry before durable persistence.';



CREATE OR REPLACE FUNCTION "public"."remove_follower"("target_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  DELETE FROM user_follows
  WHERE follower_id = target_id AND following_id = auth.uid();
END;
$$;


ALTER FUNCTION "public"."remove_follower"("target_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."remove_friend"("target_user_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  if target_user_id is null or current_user_id = target_user_id then
    raise exception 'action not allowed' using errcode = '42501';
  end if;

  delete from public.user_follows follows
  where (
      follows.follower_id = current_user_id
      and follows.following_id = target_user_id
    )
    or (
      follows.follower_id = target_user_id
      and follows.following_id = current_user_id
    );
end;
$$;


ALTER FUNCTION "public"."remove_friend"("target_user_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."remove_post_image"("target_post_id" "uuid", "url_to_remove" "text") RETURNS "text"[]
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _result TEXT[];
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  UPDATE public.user_posts
     SET image_urls = array_remove(image_urls, url_to_remove),
         image_url = CASE
           WHEN array_length(array_remove(image_urls, url_to_remove), 1) > 0
           THEN (array_remove(image_urls, url_to_remove))[1]
           ELSE NULL
         END,
         media_storage_paths = public.post_media_storage_paths(
           array_remove(image_urls, url_to_remove)
         ),
         updated_at = now()
   WHERE id = target_post_id
     AND user_id = _caller
     AND deleted = false
  RETURNING image_urls INTO _result;

  IF _result IS NULL THEN
    RAISE EXCEPTION 'Post not found or not owned by caller';
  END IF;

  RETURN _result;
END;
$$;


ALTER FUNCTION "public"."remove_post_image"("target_post_id" "uuid", "url_to_remove" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."reorder_post_images"("target_post_id" "uuid", "new_order" "text"[]) RETURNS "text"[]
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _current TEXT[];
  _sorted TEXT[];
  _new_sorted TEXT[];
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT image_urls
    INTO _current
    FROM public.user_posts
   WHERE id = target_post_id
     AND user_id = _caller
     AND deleted = false;

  IF _current IS NULL THEN
    RAISE EXCEPTION 'Post not found or not owned by caller';
  END IF;

  SELECT array_agg(u ORDER BY u) INTO _sorted FROM unnest(_current) AS u;
  SELECT array_agg(u ORDER BY u) INTO _new_sorted FROM unnest(new_order) AS u;

  IF _sorted IS DISTINCT FROM _new_sorted THEN
    RAISE EXCEPTION 'new_order must contain exactly the same URLs';
  END IF;

  UPDATE public.user_posts
     SET image_urls = new_order,
         image_url = CASE
           WHEN array_length(new_order, 1) > 0 THEN new_order[1]
           ELSE NULL
         END,
         media_storage_paths = public.post_media_storage_paths(new_order),
         updated_at = now()
   WHERE id = target_post_id;

  RETURN new_order;
END;
$$;


ALTER FUNCTION "public"."reorder_post_images"("target_post_id" "uuid", "new_order" "text"[]) OWNER TO "postgres";


COMMENT ON FUNCTION "public"."reorder_post_images"("target_post_id" "uuid", "new_order" "text"[]) IS 'Reorder a post''s image_urls array. new_order must contain the exact same URLs in the desired display order. image_url is synced to the first element.';



CREATE OR REPLACE FUNCTION "public"."resolve_event_share_token"("p_token" "text") RETURNS TABLE("token_status" "text", "event_name" "text", "event_date" "date", "location_string" "text", "visibility" "text", "status" "text", "canonical_distance_meters" integer, "website_url" "text", "official_svg_url" "text", "sport_key" "text", "parent_event_id" "uuid", "parent_event_name" "text", "metadata" "jsonb")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  return query
  with singleton as (select 1 as one),
  token_row as (
    select est.token, est.event_instance_id, est.expires_at, est.revoked_at
    from public.event_share_tokens est
    where est.token = p_token
    limit 1
  )
  select
    case
      when tr.token is null then 'expired'
      when tr.revoked_at is not null then 'revoked'
      when tr.expires_at is not null and tr.expires_at <= now() then 'expired'
      when ei.id is null then 'unavailable'
      when ei.status in ('draft', 'archived') then 'unavailable'
      else 'active'
    end as token_status,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else ei.name
    end as event_name,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else ei.date
    end as event_date,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else ei.location_string
    end as location_string,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else ei.visibility
    end as visibility,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else ei.status
    end as status,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else oe.canonical_distance_meters
    end as canonical_distance_meters,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else oe.website_url
    end as website_url,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else oe.official_svg_url
    end as official_svg_url,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else oe.sport_key
    end as sport_key,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else oe.parent_event_id
    end as parent_event_id,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else parent_oe.name
    end as parent_event_name,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else oe.metadata
    end as metadata

  from singleton s
  left join token_row tr on true
  left join public.event_instances ei on ei.id = tr.event_instance_id
  left join public.official_events oe on oe.id = ei.official_event_id
  left join public.official_events parent_oe on parent_oe.id = oe.parent_event_id;
end;
$$;


ALTER FUNCTION "public"."resolve_event_share_token"("p_token" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."resolve_exercise_display_name"("p_canonical_name" "text", "p_variation" "text" DEFAULT NULL::"text") RETURNS "text"
    LANGUAGE "plpgsql" IMMUTABLE
    AS $$
DECLARE
  v_canonical TEXT := btrim(COALESCE(p_canonical_name, ''));
  v_variation TEXT := btrim(COALESCE(p_variation, ''));
BEGIN
  IF v_canonical = '' THEN
    RETURN '';
  END IF;

  IF v_variation = '' OR lower(v_variation) = 'base' THEN
    RETURN v_canonical;
  END IF;

  IF position(lower(replace(v_variation, '-', ' ')) || ' '
      IN lower(replace(v_canonical, '-', ' '))) = 1 THEN
    RETURN v_canonical;
  END IF;

  RETURN v_variation || ' ' || v_canonical;
END;
$$;


ALTER FUNCTION "public"."resolve_exercise_display_name"("p_canonical_name" "text", "p_variation" "text") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."resolve_exercise_display_name"("p_canonical_name" "text", "p_variation" "text") IS 'Builds the canonical resolved exercise display name from canonical_name and variation.';



CREATE OR REPLACE FUNCTION "public"."resolve_report_no_action"("p_report_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _actor UUID := public._assert_moderation_actor_user_id(p_actor_user_id);
  _note TEXT := public._normalize_moderation_note(p_reviewer_note, false);
  _report public.content_reports%ROWTYPE;
BEGIN
  SELECT *
    INTO _report
    FROM public.content_reports cr
   WHERE cr.id = p_report_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Report not found';
  END IF;

  UPDATE public.content_reports
     SET status = 'resolved',
         reviewer_user_id = _actor,
         reviewer_note = _note,
         resolution_code = 'no_action',
         resolved_at = now()
   WHERE id = p_report_id
  RETURNING * INTO _report;

  PERFORM public._insert_moderation_action_log(
    _report.id,
    _actor,
    'moderator',
    'report_resolved_no_action',
    _report.target_type,
    _report.target_id,
    _report.target_owner_user_id,
    jsonb_build_object(
      'reviewer_note', _note,
      'resolution_code', 'no_action'
    )
  );

  RETURN jsonb_build_object(
    'report_id', _report.id,
    'status', _report.status,
    'resolution_code', _report.resolution_code,
    'resolved_at', _report.resolved_at
  );
END;
$$;


ALTER FUNCTION "public"."resolve_report_no_action"("p_report_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."respond_follow_request"("request_id" "uuid", "accept" boolean) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _requester UUID;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF accept THEN
    PERFORM public._assert_social_account_not_suspended(_caller);

    SELECT follower_id
      INTO _requester
      FROM public.user_follows
     WHERE id = request_id
       AND following_id = _caller
       AND status = 'pending';

    IF _requester IS NULL THEN
      RETURN;
    END IF;

    IF public._is_user_socially_suspended(_requester) THEN
      DELETE FROM public.user_follows
       WHERE id = request_id
         AND following_id = _caller
         AND status = 'pending';
      RAISE EXCEPTION 'Follow request is no longer available';
    END IF;

    UPDATE public.user_follows
       SET status = 'accepted'
     WHERE id = request_id
       AND following_id = _caller
       AND status = 'pending';
  ELSE
    DELETE FROM public.user_follows
     WHERE id = request_id
       AND following_id = _caller
       AND status = 'pending';
  END IF;
END;
$$;


ALTER FUNCTION "public"."respond_follow_request"("request_id" "uuid", "accept" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."restore_comment"("p_comment_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text" DEFAULT NULL::"text", "p_report_id" "uuid" DEFAULT NULL::"uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _actor UUID := public._assert_moderation_actor_user_id(p_actor_user_id);
  _note TEXT := public._normalize_moderation_note(p_reviewer_note, false);
  _owner UUID;
  _report public.content_reports%ROWTYPE;
BEGIN
  SELECT pc.user_id
    INTO _owner
    FROM public.post_comments pc
   WHERE pc.id = p_comment_id
   FOR UPDATE;

  IF _owner IS NULL THEN
    RAISE EXCEPTION 'Comment not found';
  END IF;

  IF p_report_id IS NOT NULL THEN
    SELECT *
      INTO _report
      FROM public.content_reports cr
     WHERE cr.id = p_report_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Report not found';
    END IF;

    IF _report.target_type <> 'comment' OR _report.target_id <> p_comment_id THEN
      RAISE EXCEPTION 'Report target does not match comment';
    END IF;
  END IF;

  UPDATE public.post_comments
     SET moderation_hidden = false,
         moderation_restored_at = now(),
         moderation_restored_by_user_id = _actor
   WHERE id = p_comment_id;

  IF p_report_id IS NOT NULL THEN
    UPDATE public.content_reports
       SET status = 'resolved',
           reviewer_user_id = _actor,
           reviewer_note = _note,
           resolution_code = 'action_restore_comment',
           resolved_at = now()
     WHERE id = p_report_id;
  END IF;

  PERFORM public._insert_moderation_action_log(
    p_report_id,
    _actor,
    'moderator',
    'comment_restored',
    'comment',
    p_comment_id,
    _owner,
    jsonb_build_object(
      'reviewer_note', _note
    )
  );

  RETURN jsonb_build_object(
    'comment_id', p_comment_id,
    'moderation_hidden', false,
    'report_id', p_report_id
  );
END;
$$;


ALTER FUNCTION "public"."restore_comment"("p_comment_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text", "p_report_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."restore_post"("p_post_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text" DEFAULT NULL::"text", "p_report_id" "uuid" DEFAULT NULL::"uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _actor UUID := public._assert_moderation_actor_user_id(p_actor_user_id);
  _note TEXT := public._normalize_moderation_note(p_reviewer_note, false);
  _owner UUID;
  _report public.content_reports%ROWTYPE;
BEGIN
  SELECT up.user_id
    INTO _owner
    FROM public.user_posts up
   WHERE up.id = p_post_id
   FOR UPDATE;

  IF _owner IS NULL THEN
    RAISE EXCEPTION 'Post not found';
  END IF;

  IF p_report_id IS NOT NULL THEN
    SELECT *
      INTO _report
      FROM public.content_reports cr
     WHERE cr.id = p_report_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Report not found';
    END IF;

    IF _report.target_type <> 'post' OR _report.target_id <> p_post_id THEN
      RAISE EXCEPTION 'Report target does not match post';
    END IF;
  END IF;

  UPDATE public.user_posts
     SET moderation_hidden = false,
         moderation_restored_at = now(),
         moderation_restored_by_user_id = _actor,
         updated_at = now()
   WHERE id = p_post_id;

  IF p_report_id IS NOT NULL THEN
    UPDATE public.content_reports
       SET status = 'resolved',
           reviewer_user_id = _actor,
           reviewer_note = _note,
           resolution_code = 'action_restore_post',
           resolved_at = now()
     WHERE id = p_report_id;
  END IF;

  PERFORM public._insert_moderation_action_log(
    p_report_id,
    _actor,
    'moderator',
    'post_restored',
    'post',
    p_post_id,
    _owner,
    jsonb_build_object(
      'reviewer_note', _note
    )
  );

  RETURN jsonb_build_object(
    'post_id', p_post_id,
    'moderation_hidden', false,
    'report_id', p_report_id
  );
END;
$$;


ALTER FUNCTION "public"."restore_post"("p_post_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text", "p_report_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."resume_arena_room"("p_room_id" "uuid" DEFAULT NULL::"uuid", "p_room_code" "text" DEFAULT NULL::"text", "p_participant_id" "uuid" DEFAULT NULL::"uuid", "p_display_name" "text" DEFAULT 'Saker Guest'::"text", "p_device_role" "text" DEFAULT 'none'::"text", "p_local_guest_id" "text" DEFAULT NULL::"text", "p_metadata" "jsonb" DEFAULT '{}'::"jsonb") RETURNS TABLE("room_id" "uuid", "room_code" "text", "room_name" "text", "participant_id" "uuid")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  safe_room_code text := upper(regexp_replace(coalesce(p_room_code, ''), '[^a-zA-Z0-9]', '', 'g'));
  safe_display_name text := left(coalesce(nullif(btrim(p_display_name), ''), 'Saker Guest'), 80);
  safe_device_role text := coalesce(nullif(p_device_role, ''), 'none');
  safe_local_guest_id text := nullif(left(coalesce(p_local_guest_id, ''), 128), '');
  safe_metadata jsonb := case
    when jsonb_typeof(coalesce(p_metadata, '{}'::jsonb)) = 'object' then coalesce(p_metadata, '{}'::jsonb)
    else '{}'::jsonb
  end;
  target_room public.arena_rooms%rowtype;
  target_participant public.arena_room_participants%rowtype;
  target_access text;
begin
  if current_user_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  perform public.cleanup_expired_arena_resumes();

  if safe_device_role = 'spectator' then
    safe_device_role := 'none';
  end if;

  if safe_device_role not in ('bike', 'treadmill', 'none') then
    raise exception 'invalid device role' using errcode = '22023';
  end if;

  select participant.*
  into target_participant
  from public.arena_room_participants participant
  join public.arena_rooms room on room.id = participant.room_id
  where participant.user_id = current_user_id
    and participant.connection_status = 'resumable'
    and (
      participant.resume_expires_at is null
      or participant.resume_expires_at > now()
    )
    and room.status in ('draft', 'lobby_open', 'staging', 'countdown_ready', 'active', 'cooldown')
    and (p_participant_id is null or participant.id = p_participant_id)
    and (p_room_id is null or participant.room_id = p_room_id)
    and (safe_room_code = '' or room.room_code = safe_room_code)
  order by participant.last_seen_at desc, participant.joined_at desc
  limit 1;

  if target_participant.id is null then
    raise exception 'resumable room not found' using errcode = 'P0002';
  end if;

  select *
  into target_room
  from public.arena_rooms room
  where room.id = target_participant.room_id
    and room.status in ('draft', 'lobby_open', 'staging', 'countdown_ready', 'active', 'cooldown')
  limit 1;

  if target_room.id is null then
    raise exception 'room not found' using errcode = 'P0002';
  end if;

  target_access := case
    when target_room.visibility = 'public' and target_room.room_mode = 'public_room' then 'public'
    when target_room.visibility = 'private' and target_room.room_mode = 'private_room' then 'friends'
    else 'code'
  end;

  perform public.abandon_current_arena_participants(target_participant.id);

  update public.arena_room_participants participant
  set
    display_name = safe_display_name,
    device_role = safe_device_role,
    role = case
      when target_room.host_participant_id = participant.id then 'host'
      when safe_device_role = 'none' then 'spectator'
      else 'participant'
    end,
    local_guest_id = coalesce(safe_local_guest_id, participant.local_guest_id),
    connection_status = 'active',
    left_at = null,
    last_seen_at = now(),
    resume_expires_at = null,
    metadata = participant.metadata
      || safe_metadata
      || jsonb_build_object(
        'phase', 'arena-w2',
        'source', 'browser',
        'worldId', target_room.world_id,
        'roomAccess', target_access
      )
  where participant.id = target_participant.id;

  perform public.reconcile_arena_room(target_room.id);

  return query
    select target_room.id, target_room.room_code, target_room.name, target_participant.id;
end;
$$;


ALTER FUNCTION "public"."resume_arena_room"("p_room_id" "uuid", "p_room_code" "text", "p_participant_id" "uuid", "p_display_name" "text", "p_device_role" "text", "p_local_guest_id" "text", "p_metadata" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."saker_are_friends"("user_a" "uuid", "user_b" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select coalesce(user_a <> user_b, false)
    and exists (
      select 1
      from public.user_follows follows
      where follows.status = 'accepted'
        and (
          (follows.follower_id = user_a and follows.following_id = user_b)
          or (follows.follower_id = user_b and follows.following_id = user_a)
        )
    )
    and not exists (
      select 1
      from public.user_blocks blocks
      where (blocks.blocker_id = user_a and blocks.blocked_id = user_b)
         or (blocks.blocker_id = user_b and blocks.blocked_id = user_a)
    );
$$;


ALTER FUNCTION "public"."saker_are_friends"("user_a" "uuid", "user_b" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."saker_sanitize_arena_metadata"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  new.metadata := coalesce(
    public.saker_strip_private_activity_json(coalesce(new.metadata, '{}'::jsonb)),
    '{}'::jsonb
  );

  if pg_column_size(new.metadata) > 65536 then
    raise exception 'arena metadata too large' using errcode = '22023';
  end if;

  return new;
end;
$$;


ALTER FUNCTION "public"."saker_sanitize_arena_metadata"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."saker_strip_private_activity_json"("p_value" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" IMMUTABLE STRICT
    SET "search_path" TO ''
    AS $$
declare
  result jsonb;
  item jsonb;
  item_key text;
  item_value jsonb;
  blocked_keys constant text[] := array[
    'rawBlePackets',
    'rawHardwareDiagnostics',
    'rawPacket',
    'rawPackets',
    'packet',
    'packets',
    'packetLog',
    'privateDeviceName',
    'deviceName',
    'deviceNames',
    'bluetoothId',
    'bluetoothIds',
    'bluetoothDeviceId',
    'bluetoothDeviceIds',
    'bluetoothDeviceName',
    'bluetoothDeviceNames',
    'routeHistory',
    'telemetry',
    'samples'
  ];
begin
  if jsonb_typeof(p_value) = 'object' then
    result := '{}'::jsonb;

    for item_key, item_value in
      select key, value from jsonb_each(p_value)
    loop
      if item_key = any(blocked_keys) then
        continue;
      end if;

      result := result || jsonb_build_object(
        item_key,
        public.saker_strip_private_activity_json(item_value)
      );
    end loop;

    return result;
  end if;

  if jsonb_typeof(p_value) = 'array' then
    result := '[]'::jsonb;

    for item in
      select value from jsonb_array_elements(p_value)
    loop
      result := result || jsonb_build_array(public.saker_strip_private_activity_json(item));
    end loop;

    return result;
  end if;

  return p_value;
end;
$$;


ALTER FUNCTION "public"."saker_strip_private_activity_json"("p_value" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."save_passport_entry"("p_entry" "jsonb") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _event_instance_id UUID;
  _target_id UUID;
  _live_id UUID;
  _deleted_id UUID;
  _linked_workout_id INT;
  _linked_activity_id BIGINT;
  _tagged_workout_ids INT[];
  _tagged_activity_ids BIGINT[];
  _tagged_workout_id INT;
  _tagged_activity_id BIGINT;
  _metrics_payload JSONB := COALESCE(p_entry -> 'metrics_payload', '{}'::JSONB);
  _metadata_payload JSONB := COALESCE(
    p_entry -> 'metadata_payload',
    '{}'::JSONB
  );
  _official_time_seconds INT;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF p_entry IS NULL OR jsonb_typeof(p_entry) <> 'object' THEN
    RAISE EXCEPTION 'p_entry must be a JSON object';
  END IF;

  _event_instance_id := NULLIF(p_entry ->> 'event_instance_id', '')::UUID;
  IF _event_instance_id IS NULL THEN
    RAISE EXCEPTION 'event_instance_id is required';
  END IF;

  IF NOT public._can_use_event_instance(_caller, _event_instance_id) THEN
    RAISE EXCEPTION 'Event instance not found or not accessible';
  END IF;

  _linked_workout_id := NULLIF(p_entry ->> 'linked_workout_id', '')::INT;
  _linked_activity_id := NULLIF(p_entry ->> 'linked_activity_id', '')::BIGINT;
  _official_time_seconds := NULLIF(
    p_entry ->> 'official_time_seconds',
    ''
  )::INT;

  SELECT COALESCE(
    array_agg(value::INT),
    '{}'::INT[]
  )
    INTO _tagged_workout_ids
    FROM jsonb_array_elements_text(
      COALESCE(p_entry -> 'tagged_workout_ids', '[]'::JSONB)
    );

  SELECT COALESCE(
    array_agg(value::BIGINT),
    '{}'::BIGINT[]
  )
    INTO _tagged_activity_ids
    FROM jsonb_array_elements_text(
      COALESCE(p_entry -> 'tagged_activity_ids', '[]'::JSONB)
    );

  PERFORM public._assert_owned_workout(_linked_workout_id, _caller);
  PERFORM public._assert_owned_activity(_linked_activity_id, _caller);

  FOREACH _tagged_workout_id IN ARRAY COALESCE(_tagged_workout_ids, '{}'::INT[])
  LOOP
    PERFORM public._assert_owned_workout(_tagged_workout_id, _caller);
  END LOOP;

  FOREACH _tagged_activity_id IN ARRAY COALESCE(
    _tagged_activity_ids,
    '{}'::BIGINT[]
  ) LOOP
    PERFORM public._assert_owned_activity(_tagged_activity_id, _caller);
  END LOOP;

  SELECT uep.id
    INTO _live_id
    FROM public.user_event_participations uep
   WHERE uep.user_id = _caller
     AND uep.event_instance_id = _event_instance_id
     AND uep.deleted_at IS NULL
   LIMIT 1;

  IF _live_id IS NOT NULL THEN
    _target_id := _live_id;

    UPDATE public.user_event_participations
       SET event_instance_id = _event_instance_id,
           metrics_payload = _metrics_payload,
           linked_workout_id = _linked_workout_id,
           linked_activity_id = _linked_activity_id,
           tagged_workout_ids = _tagged_workout_ids,
           tagged_activity_ids = _tagged_activity_ids,
           metadata_payload = _metadata_payload,
           official_time_seconds = _official_time_seconds
     WHERE id = _target_id;

    RETURN _target_id;
  END IF;

  SELECT uep.id
    INTO _deleted_id
    FROM public.user_event_participations uep
   WHERE uep.user_id = _caller
     AND uep.event_instance_id = _event_instance_id
     AND uep.deleted_at IS NOT NULL
   ORDER BY COALESCE(uep.deleted_at, uep.updated_at, uep.created_at) DESC,
            uep.updated_at DESC,
            uep.created_at DESC
   LIMIT 1;

  IF _deleted_id IS NOT NULL THEN
    _target_id := _deleted_id;

    UPDATE public.user_event_participations
       SET event_instance_id = _event_instance_id,
           metrics_payload = _metrics_payload,
           linked_workout_id = _linked_workout_id,
           linked_activity_id = _linked_activity_id,
           tagged_workout_ids = _tagged_workout_ids,
           tagged_activity_ids = _tagged_activity_ids,
           metadata_payload = _metadata_payload,
           official_time_seconds = _official_time_seconds,
           deleted_at = NULL
     WHERE id = _target_id;

    RETURN _target_id;
  END IF;

  INSERT INTO public.user_event_participations (
    user_id,
    event_instance_id,
    metrics_payload,
    linked_workout_id,
    linked_activity_id,
    tagged_workout_ids,
    tagged_activity_ids,
    metadata_payload,
    official_time_seconds
  ) VALUES (
    _caller,
    _event_instance_id,
    _metrics_payload,
    _linked_workout_id,
    _linked_activity_id,
    _tagged_workout_ids,
    _tagged_activity_ids,
    _metadata_payload,
    _official_time_seconds
  )
  RETURNING id INTO _target_id;

  RETURN _target_id;
END;
$$;


ALTER FUNCTION "public"."save_passport_entry"("p_entry" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."save_saker_connect_activity"("p_summary" "jsonb", "p_planned_workout_id" bigint DEFAULT NULL::bigint, "p_mark_complete" boolean DEFAULT false) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_summary jsonb := case
    when jsonb_typeof(coalesce(p_summary, '{}'::jsonb)) = 'object' then coalesce(p_summary, '{}'::jsonb)
    else '{}'::jsonb
  end;
  planned public.planned_workouts%rowtype;
  planned_kind text;
  summary_role text := coalesce(nullif(safe_summary->>'deviceRole', ''), 'none');
  activity_type text;
  activity_name text;
  summary_room_id uuid;
  duration_seconds integer := greatest(0, coalesce((safe_summary->>'durationSeconds')::integer, round(coalesce((safe_summary->>'durationMs')::numeric, 0) / 1000)::integer, 0));
  distance_meters double precision := greatest(0, coalesce((safe_summary->>'distanceMeters')::double precision, 0));
  avg_hr integer := nullif(round(coalesce((safe_summary->>'avgHeartRateBpm')::numeric, 0)), 0)::integer;
  max_hr integer := nullif(round(coalesce((safe_summary->>'maxHeartRateBpm')::numeric, 0)), 0)::integer;
  started_at timestamptz := to_timestamp(coalesce((safe_summary->>'startedAtMs')::double precision, extract(epoch from now()) * 1000) / 1000.0);
  ended_at timestamptz := to_timestamp(coalesce((safe_summary->>'endedAtMs')::double precision, extract(epoch from now()) * 1000) / 1000.0);
  next_summary_id uuid;
  next_health_activity_id bigint;
  planned_completed boolean := false;
begin
  if current_user_id is null or is_anonymous then
    raise exception 'Saker account required' using errcode = '42501';
  end if;

  if safe_summary ? 'roomId' and nullif(safe_summary->>'roomId', '') is not null then
    summary_room_id := (safe_summary->>'roomId')::uuid;
  end if;

  if p_planned_workout_id is not null then
    select *
    into planned
    from public.planned_workouts workout
    where workout.id = p_planned_workout_id
      and workout.user_id = current_user_id
    for update;

    if planned.id is null then
      raise exception 'Planned workout not found' using errcode = 'P0002';
    end if;

    planned_kind := lower(planned.workout_type);

    if planned_kind not in ('run', 'bike') then
      raise exception 'Only run and bike planner activities can be started in Saker Connect' using errcode = '22023';
    end if;

    if (planned_kind = 'run' and summary_role <> 'treadmill')
      or (planned_kind = 'bike' and summary_role <> 'bike') then
      raise exception 'Activity role does not match planned workout type' using errcode = '22023';
    end if;
  end if;

  insert into public.arena_session_summaries (
    room_id,
    user_id,
    local_guest_id,
    started_at,
    ended_at,
    duration_seconds,
    distance_meters,
    avg_power_watts,
    avg_hr_bpm,
    avg_speed_mps,
    metadata
  )
  values (
    summary_room_id,
    current_user_id,
    nullif(safe_summary->>'localGuestId', ''),
    started_at,
    ended_at,
    duration_seconds,
    distance_meters,
    nullif(safe_summary->>'avgPowerWatts', '')::double precision,
    nullif(safe_summary->>'avgHeartRateBpm', '')::double precision,
    nullif(safe_summary->>'avgSpeedMps', '')::double precision,
    safe_summary
      || jsonb_build_object(
        'phase', 'saker-connect-activity-sync-v1',
        'source', 'saker-connect',
        'plannedWorkoutId', p_planned_workout_id
      )
  )
  returning id into next_summary_id;

  if summary_role in ('bike', 'treadmill') then
    activity_type := case summary_role
      when 'bike' then 'cycling'
      else 'running'
    end;
    activity_name := left(
      coalesce(
        nullif(planned.name, ''),
        nullif(safe_summary->>'worldName', ''),
        case summary_role when 'bike' then 'Saker Ride' else 'Saker Run' end
      ),
      160
    );

    insert into public.health_activities (
      user_id,
      external_id,
      activity_type,
      name,
      start_time,
      duration_seconds,
      distance_m,
      calories,
      avg_hr,
      max_hr,
      source,
      logged_at
    )
    values (
      current_user_id,
      'saker-connect:' || next_summary_id::text,
      activity_type,
      activity_name,
      started_at,
      duration_seconds,
      distance_meters,
      0,
      avg_hr,
      max_hr,
      'saker_connect',
      ended_at
    )
    returning id into next_health_activity_id;
  end if;

  if p_planned_workout_id is not null
    and next_health_activity_id is not null
    and (
      p_mark_complete
      or coalesce((safe_summary->>'completed')::boolean, false)
    ) then
    perform public.complete_planned_workout(
      p_planned_workout_id,
      null,
      next_health_activity_id
    );
    planned_completed := true;
  end if;

  return jsonb_build_object(
    'arena_summary_id', next_summary_id,
    'health_activity_id', next_health_activity_id,
    'planned_workout_id', p_planned_workout_id,
    'planned_completed', planned_completed
  );
end;
$$;


ALTER FUNCTION "public"."save_saker_connect_activity"("p_summary" "jsonb", "p_planned_workout_id" bigint, "p_mark_complete" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."search_exercises_catalog"("p_query" "text" DEFAULT ''::"text", "p_primary_muscles" "text"[] DEFAULT '{}'::"text"[], "p_equipment" "text"[] DEFAULT '{}'::"text"[], "p_limit" integer DEFAULT 100) RETURNS TABLE("id" "uuid", "slug" "text", "canonical_name" "text", "variation" "text", "position" "text", "grip" "text", "equipment" "text", "logged_metrics" "text"[], "primary_muscle" "text", "secondary_muscles" "text"[], "movement_pattern" "text", "plane_of_motion" "text", "laterality" "text", "search_text" "text", "is_custom" boolean)
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'public'
    AS $$
  WITH params AS (
    SELECT
      COALESCE(p_query, '') AS raw_query,
      public.normalize_exercise_search_text(COALESCE(p_query, '')) AS query_norm,
      public.compact_exercise_search_text(COALESCE(p_query, '')) AS query_compact,
      CASE
        WHEN public.normalize_exercise_search_text(COALESCE(p_query, '')) = '' THEN ARRAY[]::text[]
        ELSE regexp_split_to_array(public.normalize_exercise_search_text(COALESCE(p_query, '')), '\s+')
      END AS query_tokens,
      GREATEST(1, LEAST(COALESCE(p_limit, 100), 200)) AS limit_count,
      COALESCE(p_primary_muscles, ARRAY[]::text[]) AS primary_filters,
      COALESCE(p_equipment, ARRAY[]::text[]) AS equipment_filters
  ),
  catalog AS (
    SELECT
      e.id,
      e.slug,
      e.canonical_name,
      e.variation,
      e.position,
      e.grip,
      e.equipment,
      e.logged_metrics,
      e.primary_muscle,
      e.secondary_muscles,
      e.movement_pattern,
      e.plane_of_motion,
      e.laterality,
      COALESCE(
        e.search_text,
        lower(trim(concat_ws(
          ' ',
          e.canonical_name,
          e.variation,
          e.equipment,
          e.primary_muscle,
          replace(e.slug, '-', ' '),
          array_to_string(e.search_aliases, ' ')
        )))
      ) AS search_text,
      false AS is_custom,
      CASE
        WHEN e.variation IS NOT NULL AND e.variation NOT IN ('', 'Base')
          THEN CASE
            WHEN public.normalize_exercise_search_text(e.canonical_name)
              LIKE public.normalize_exercise_search_text(e.variation) || ' %'
              THEN e.canonical_name
            ELSE e.variation || ' ' || e.canonical_name
          END
        ELSE e.canonical_name
      END AS display_name,
      COALESCE(e.search_aliases, ARRAY[]::text[]) AS aliases
    FROM public.exercises e

    UNION ALL

    SELECT
      ue.id,
      ue.slug,
      ue.canonical_name,
      ue.variation,
      ue.position,
      ue.grip,
      ue.equipment,
      ue.logged_metrics,
      ue.primary_muscle,
      ue.secondary_muscles,
      ue.movement_pattern,
      ue.plane_of_motion,
      ue.laterality,
      lower(trim(concat_ws(
        ' ',
        ue.canonical_name,
        ue.variation,
        ue.equipment,
        ue.primary_muscle,
        replace(ue.slug, '-', ' ')
      ))) AS search_text,
      true AS is_custom,
      CASE
        WHEN ue.variation IS NOT NULL AND ue.variation NOT IN ('', 'Base')
          THEN CASE
            WHEN public.normalize_exercise_search_text(ue.canonical_name)
              LIKE public.normalize_exercise_search_text(ue.variation) || ' %'
              THEN ue.canonical_name
            ELSE ue.variation || ' ' || ue.canonical_name
          END
        ELSE ue.canonical_name
      END AS display_name,
      ARRAY[]::text[] AS aliases
    FROM public.user_exercises ue
  ),
  filtered AS (
    SELECT
      c.*,
      p.raw_query,
      p.query_norm,
      p.query_compact,
      p.query_tokens,
      public.normalize_exercise_search_text(c.display_name) AS display_norm,
      public.compact_exercise_search_text(c.display_name) AS display_compact,
      public.normalize_exercise_search_text(c.canonical_name) AS canonical_norm,
      public.compact_exercise_search_text(c.canonical_name) AS canonical_compact,
      public.normalize_exercise_search_text(c.search_text) AS searchable_norm,
      COALESCE((
        SELECT array_agg(public.normalize_exercise_search_text(alias))
        FROM unnest(c.aliases) AS alias
      ), ARRAY[]::text[]) AS alias_norms,
      COALESCE((
        SELECT array_agg(public.compact_exercise_search_text(alias))
        FROM unnest(c.aliases) AS alias
      ), ARRAY[]::text[]) AS alias_compacts,
      p.limit_count
    FROM catalog c
    CROSS JOIN params p
    WHERE (
      COALESCE(array_length(p.primary_filters, 1), 0) = 0
      OR c.primary_muscle = ANY(p.primary_filters)
    )
      AND (
        COALESCE(array_length(p.equipment_filters, 1), 0) = 0
        OR c.equipment = ANY(p.equipment_filters)
      )
  ),
  scored AS (
    SELECT
      f.*,
      COALESCE(array_length(f.query_tokens, 1), 0) = 0 AS query_empty,
      EXISTS (
        SELECT 1
        FROM unnest(f.alias_norms) AS alias
        WHERE alias IS NOT NULL
          AND alias <> ''
          AND f.query_norm <> ''
          AND alias LIKE f.query_norm || '%'
      ) AS alias_prefix_match,
      NOT EXISTS (
        SELECT 1
        FROM unnest(f.query_tokens) AS token
        WHERE token <> ''
          AND f.searchable_norm NOT LIKE '%' || token || '%'
      ) AS all_tokens_present,
      GREATEST(
        similarity(f.display_norm, f.query_norm),
        similarity(f.canonical_norm, f.query_norm),
        CASE
          WHEN COALESCE(array_to_string(f.alias_norms, ' '), '') = '' THEN 0
          ELSE similarity(array_to_string(f.alias_norms, ' '), f.query_norm)
        END
      ) AS best_similarity
    FROM filtered f
  ),
  ranked AS (
    SELECT
      s.*,
      CASE
        WHEN s.query_empty THEN 99
        WHEN s.query_compact <> '' AND s.display_compact = s.query_compact THEN 0
        WHEN s.query_compact <> '' AND s.canonical_compact = s.query_compact THEN 1
        WHEN s.query_compact <> '' AND s.query_compact = ANY(s.alias_compacts) THEN 2
        WHEN s.query_norm <> '' AND s.display_norm = s.query_norm THEN 3
        WHEN s.query_norm <> '' AND s.canonical_norm = s.query_norm THEN 4
        WHEN s.query_norm <> '' AND s.query_norm = ANY(s.alias_norms) THEN 5
        WHEN s.query_norm <> '' AND s.display_norm LIKE s.query_norm || '%' THEN 6
        WHEN s.query_norm <> '' AND s.canonical_norm LIKE s.query_norm || '%' THEN 7
        WHEN s.query_norm <> '' AND s.alias_prefix_match THEN 8
        WHEN s.query_norm <> '' AND s.all_tokens_present THEN 9
        WHEN char_length(s.query_norm) >= 3 AND s.best_similarity >= 0.35 THEN 10
        ELSE 11
      END AS match_rank,
      CASE
        WHEN COALESCE(s.variation, 'Base') = 'Base' THEN 0
        ELSE 1
      END AS variation_rank,
      char_length(s.display_name) AS name_length,
      lower(s.display_name) AS display_sort
    FROM scored s
  )
  SELECT
    r.id,
    r.slug,
    r.canonical_name,
    r.variation,
    r.position AS "position",
    r.grip,
    r.equipment,
    r.logged_metrics,
    r.primary_muscle,
    r.secondary_muscles,
    r.movement_pattern,
    r.plane_of_motion,
    r.laterality,
    r.search_text,
    r.is_custom
  FROM ranked r
  WHERE r.query_empty OR r.match_rank < 11
  ORDER BY
    CASE WHEN r.query_empty THEN 0 ELSE 1 END,
    CASE WHEN r.query_empty THEN r.variation_rank ELSE r.match_rank END,
    CASE
      WHEN NOT r.query_empty AND r.match_rank = 10 THEN r.best_similarity
      ELSE 0
    END DESC,
    CASE WHEN r.query_empty THEN 0 ELSE r.variation_rank END,
    CASE WHEN r.query_empty THEN 0 ELSE r.name_length END,
    r.display_sort,
    lower(r.canonical_name)
  LIMIT (SELECT limit_count FROM params);
$$;


ALTER FUNCTION "public"."search_exercises_catalog"("p_query" "text", "p_primary_muscles" "text"[], "p_equipment" "text"[], "p_limit" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."search_food_logs_history"("p_query" "text" DEFAULT ''::"text", "p_limit" integer DEFAULT 50) RETURNS TABLE("food_name" "text", "calories" double precision, "protein_g" double precision, "carbs_g" double precision, "fat_g" double precision, "brand" "text", "barcode" "text", "serving_size_g" double precision, "log_source" "text", "logged_at" timestamp with time zone, "is_verified" boolean)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  RETURN QUERY
  SELECT DISTINCT ON (lower(fl.food_name))
    fl.food_name,
    fl.calories,
    fl.protein_g,
    fl.carbs_g,
    fl.fat_g,
    fl.brand,
    fl.barcode,
    fl.serving_size_g,
    fl.log_source,
    fl.logged_at,
    COALESCE(fc.is_verified, false) AS is_verified
  FROM public.food_logs fl
  LEFT JOIN public.food_cache fc
    ON fc.barcode = fl.barcode
   AND fc.is_quarantined = false
  WHERE fl.user_id = _caller
    AND (
      p_query = ''
      OR fl.food_name ILIKE '%' || p_query || '%'
    )
  ORDER BY lower(fl.food_name), fl.logged_at DESC
  LIMIT LEAST(GREATEST(p_limit, 1), 100);
END;
$$;


ALTER FUNCTION "public"."search_food_logs_history"("p_query" "text", "p_limit" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."search_friend_candidates"("query" "text") RETURNS TABLE("user_id" "uuid", "display_name" "text", "handle" "text", "avatar_url" "text", "relationship_state" "text", "request_id" "uuid")
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  raw_query text := btrim(coalesce(query, ''));
  normalized_query text := lower(regexp_replace(btrim(coalesce(query, '')), '^@', ''));
begin
  if current_user_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  if is_anonymous then
    raise exception 'saker account required' using errcode = '28000';
  end if;

  if raw_query = '' then
    return;
  end if;

  if normalized_query !~ '^[a-z0-9_]{3,24}$' then
    return;
  end if;

  return query
    with candidate as (
      select
        profile.id,
        profile.display_name,
        profile.username,
        profile.avatar_url
      from public.user_profiles profile
      join public.user_privacy_settings privacy
        on privacy.user_id = profile.id
        and privacy.allow_friend_search_by_handle is true
      where profile.id <> current_user_id
        and lower(profile.username) = normalized_query
      limit 1
    )
    select
      candidate.id as user_id,
      coalesce(nullif(candidate.display_name, ''), candidate.username, 'Saker athlete') as display_name,
      candidate.username as handle,
      candidate.avatar_url,
      case
        when relation.status = 'accepted' then 'friend'
        when relation.status = 'pending' and relation.follower_id = current_user_id then 'outgoing_request'
        when relation.status = 'pending' and relation.following_id = current_user_id then 'incoming_request'
        else 'none'
      end as relationship_state,
      case
        when relation.status = 'pending' then relation.id
        else null
      end as request_id
    from candidate
    left join lateral (
      select
        follows.id,
        follows.status,
        follows.follower_id,
        follows.following_id,
        follows.created_at
      from public.user_follows follows
      where (
          follows.follower_id = current_user_id
          and follows.following_id = candidate.id
        )
        or (
          follows.follower_id = candidate.id
          and follows.following_id = current_user_id
        )
      order by
        case when follows.status = 'accepted' then 0 else 1 end,
        follows.created_at desc
      limit 1
    ) relation on true
    where not exists (
        select 1
        from public.user_blocks blocks
        where (blocks.blocker_id = current_user_id and blocks.blocked_id = candidate.id)
           or (blocks.blocker_id = candidate.id and blocks.blocked_id = current_user_id)
      )
      and not exists (
        select 1
        from public.social_account_moderation moderation
        where moderation.user_id = candidate.id
          and moderation.is_suspended is true
          and moderation.lifted_at is null
      );
end;
$_$;


ALTER FUNCTION "public"."search_friend_candidates"("query" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."search_saker_players"("p_query" "text", "p_limit" integer DEFAULT 20) RETURNS TABLE("user_id" "uuid", "username" "text", "display_name" "text", "avatar_url" "text", "is_public" boolean, "follow_status" "text", "can_view_profile" boolean)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  with current_account as (
    select
      (select auth.uid()) as user_id,
      coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false) as is_anonymous,
      left(btrim(coalesce(p_query, '')), 80) as query_text,
      least(greatest(coalesce(p_limit, 20), 1), 50) as safe_limit
  )
  select
    profile.id as user_id,
    profile.username,
    profile.display_name,
    profile.avatar_url,
    profile.is_public,
    case
      when following.status = 'accepted' and follower.status = 'accepted' then 'mutual'
      when following.status = 'accepted' then 'following'
      when following.status = 'pending' then 'pending'
      when follower.status = 'accepted' then 'follower'
      else 'none'
    end as follow_status,
    public._can_see_user(current_account.user_id, profile.id) as can_view_profile
  from current_account
  join public.user_profiles profile on true
  left join public.user_follows following
    on following.follower_id = current_account.user_id
   and following.following_id = profile.id
  left join public.user_follows follower
    on follower.follower_id = profile.id
   and follower.following_id = current_account.user_id
  where current_account.user_id is not null
    and current_account.is_anonymous is false
    and length(current_account.query_text) >= 2
    and profile.id <> current_account.user_id
    and (
      profile.username ilike '%' || current_account.query_text || '%'
      or profile.display_name ilike '%' || current_account.query_text || '%'
    )
    and not public._is_user_socially_suspended(profile.id)
    and not exists (
      select 1
      from public.user_blocks blocks
      where (blocks.blocker_id = current_account.user_id and blocks.blocked_id = profile.id)
         or (blocks.blocker_id = profile.id and blocks.blocked_id = current_account.user_id)
    )
  order by
    case
      when lower(profile.username) = lower(current_account.query_text) then 0
      when lower(profile.username) like lower(current_account.query_text) || '%' then 1
      when lower(profile.display_name) = lower(current_account.query_text) then 2
      else 3
    end,
    coalesce(nullif(profile.username, ''), profile.display_name, profile.id::text)
  limit (select safe_limit from current_account);
$$;


ALTER FUNCTION "public"."search_saker_players"("p_query" "text", "p_limit" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."search_users"("query" "text", "lim" integer DEFAULT 20) RETURNS TABLE("id" "uuid", "username" "text", "display_name" "text", "avatar_url" "text", "bio" "text", "is_public" boolean)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _safe_lim INT := LEAST(GREATEST(lim, 1), 50);
  _q TEXT := trim(query);
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF length(_q) < 1 THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    p.username,
    p.display_name,
    p.avatar_url,
    CASE
      WHEN public._can_see_user(_caller, p.id) THEN p.bio
      ELSE NULL
    END AS bio,
    p.is_public
  FROM public.user_profiles p
  WHERE p.id != _caller
    AND p.username IS NOT NULL
    AND NOT public._is_user_socially_suspended(p.id)
    AND (
      p.username ILIKE '%' || _q || '%'
      OR p.display_name ILIKE '%' || _q || '%'
    )
    AND NOT EXISTS (
      SELECT 1
        FROM public.user_blocks b
       WHERE (b.blocker_id = _caller AND b.blocked_id = p.id)
          OR (b.blocker_id = p.id AND b.blocked_id = _caller)
    )
  ORDER BY
    CASE
      WHEN lower(p.username) = lower(_q) THEN 0
      WHEN lower(p.username) LIKE lower(_q) || '%' THEN 1
      ELSE 2
    END,
    p.username
  LIMIT _safe_lim;
END;
$$;


ALTER FUNCTION "public"."search_users"("query" "text", "lim" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."send_friend_request"("target_user_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  relationship public.user_follows%rowtype;
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  if target_user_id is null or current_user_id = target_user_id then
    raise exception 'action not allowed' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(
    hashtext('saker_friend:' || least(current_user_id::text, target_user_id::text) || ':' || greatest(current_user_id::text, target_user_id::text))
  );

  if not exists (select 1 from public.user_profiles profile where profile.id = target_user_id) then
    raise exception 'action not allowed' using errcode = '42501';
  end if;

  if exists (
    select 1
    from public.user_blocks blocks
    where (blocks.blocker_id = current_user_id and blocks.blocked_id = target_user_id)
       or (blocks.blocker_id = target_user_id and blocks.blocked_id = current_user_id)
  ) then
    raise exception 'action not allowed' using errcode = '42501';
  end if;

  if exists (
    select 1
    from public.social_account_moderation moderation
    where moderation.user_id = target_user_id
      and moderation.is_suspended is true
      and moderation.lifted_at is null
  ) then
    raise exception 'action not allowed' using errcode = '42501';
  end if;

  select *
  into relationship
  from public.user_follows follows
  where (
      follows.follower_id = current_user_id
      and follows.following_id = target_user_id
    )
    or (
      follows.follower_id = target_user_id
      and follows.following_id = current_user_id
    )
  order by
    case when follows.status = 'accepted' then 0 else 1 end,
    follows.created_at desc
  limit 1;

  if relationship.id is null then
    insert into public.user_follows (follower_id, following_id, status)
    values (current_user_id, target_user_id, 'pending')
    on conflict on constraint uf_unique do nothing
    returning *
    into relationship;
  end if;

  if relationship.id is null then
    select *
    into relationship
    from public.user_follows follows
    where follows.follower_id = current_user_id
      and follows.following_id = target_user_id
    limit 1;
  end if;

  return jsonb_build_object(
    'request_id', relationship.id,
    'relationship_state',
      case
        when relationship.status = 'accepted' then 'friend'
        when relationship.follower_id = current_user_id then 'outgoing_request'
        else 'incoming_request'
      end
  );
end;
$$;


ALTER FUNCTION "public"."send_friend_request"("target_user_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."session_snapshot_is_valid"("snapshot" "jsonb") RETURNS boolean
    LANGUAGE "plpgsql" IMMUTABLE
    AS $$
begin
  if snapshot is null or jsonb_typeof(snapshot) <> 'object' then
    return false;
  end if;

  if coalesce(snapshot->>'snapshotVersion', '') <> '1' then
    return false;
  end if;

  if coalesce(snapshot->>'sessionTypeKey', '') = '' then
    return false;
  end if;

  if coalesce(snapshot->>'sessionTypeLabel', '') = '' then
    return false;
  end if;

  if coalesce(snapshot->>'contentType', '') not in ('strength_v1', 'protocol_v1') then
    return false;
  end if;

  if coalesce(snapshot->>'contentSubtype', '') = '' then
    return false;
  end if;

  if coalesce(jsonb_typeof(snapshot->'provenance') = 'object', false) is false then
    return false;
  end if;

  if coalesce(jsonb_typeof(snapshot->'display') = 'object', false) is false then
    return false;
  end if;

  if coalesce(snapshot->'display'->>'name', '') = '' then
    return false;
  end if;

  return public.template_content_is_valid(snapshot->>'contentType', snapshot->'content');
end;
$$;


ALTER FUNCTION "public"."session_snapshot_is_valid"("snapshot" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_arena_room_lifecycle_status"("p_room_id" "uuid", "p_status" "text", "p_metadata_patch" "jsonb" DEFAULT '{}'::"jsonb") RETURNS TABLE("id" "uuid", "owner_user_id" "uuid", "room_code" "text", "name" "text", "visibility" "text", "status" "text", "world_id" "text", "room_mode" "text", "host_participant_id" "uuid", "created_at" timestamp with time zone, "ended_at" timestamp with time zone, "metadata" "jsonb")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  safe_status text := lower(coalesce(nullif(btrim(p_status), ''), ''));
  safe_metadata_patch jsonb := case
    when jsonb_typeof(coalesce(p_metadata_patch, '{}'::jsonb)) = 'object' then coalesce(p_metadata_patch, '{}'::jsonb)
    else '{}'::jsonb
  end;
  target_room public.arena_rooms%rowtype;
begin
  if current_user_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  if safe_status not in ('draft', 'lobby_open', 'staging', 'countdown_ready', 'active', 'cooldown', 'ended', 'cancelled') then
    raise exception 'invalid room status' using errcode = '22023';
  end if;

  select *
  into target_room
  from public.arena_rooms room
  where room.id = p_room_id
  for update;

  if target_room.id is null then
    raise exception 'room not found' using errcode = 'P0002';
  end if;

  if not public.arena_is_room_host(p_room_id) then
    raise exception 'room host required' using errcode = '42501';
  end if;

  update public.arena_rooms room
  set
    status = safe_status,
    ended_at = case
      when safe_status in ('ended', 'cancelled') then coalesce(room.ended_at, now())
      else null
    end,
    metadata = room.metadata
      || safe_metadata_patch
      || jsonb_build_object(
        'phase', 'arena-w2',
        'lifecycleStatus', safe_status,
        'lifecycleUpdatedAt', now()
      )
  where room.id = p_room_id
  returning * into target_room;

  if safe_status in ('ended', 'cancelled') then
    update public.arena_room_participants participant
    set
      connection_status = 'left',
      left_at = coalesce(participant.left_at, now()),
      last_seen_at = now(),
      resume_expires_at = null
    where participant.room_id = p_room_id
      and participant.connection_status in ('active', 'resumable');
  end if;

  return query
    select
      target_room.id,
      target_room.owner_user_id,
      target_room.room_code,
      target_room.name,
      target_room.visibility,
      target_room.status,
      target_room.world_id,
      target_room.room_mode,
      target_room.host_participant_id,
      target_room.created_at,
      target_room.ended_at,
      target_room.metadata;
end;
$$;


ALTER FUNCTION "public"."set_arena_room_lifecycle_status"("p_room_id" "uuid", "p_status" "text", "p_metadata_patch" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_arena_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
begin
  new.updated_at = now();
  return new;
end;
$$;


ALTER FUNCTION "public"."set_arena_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
begin
  new.updated_at = now();
  return new;
end;
$$;


ALTER FUNCTION "public"."set_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."social_account_moderation_set_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."social_account_moderation_set_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."soft_delete_passport_entry"("p_participation_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _entry RECORD;
  _passport_image_url TEXT;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT
    uep.id,
    uep.user_id,
    NULLIF(uep.metadata_payload ->> 'passport_image_url', '') AS passport_image_url
    INTO _entry
    FROM public.user_event_participations uep
   WHERE uep.id = p_participation_id
     AND uep.user_id = _caller;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Participation not found';
  END IF;

  _passport_image_url := _entry.passport_image_url;

  UPDATE public.user_posts
     SET passport_entry_id = NULL,
         passport_payload = '{}'::JSONB,
         image_urls = public.passport_remove_image(image_urls, _passport_image_url),
         image_url = CASE
           WHEN array_length(
             public.passport_remove_image(image_urls, _passport_image_url),
             1
           ) > 0
           THEN (
             public.passport_remove_image(image_urls, _passport_image_url)
           )[1]
           ELSE NULL
         END,
         updated_at = now()
   WHERE user_id = _caller
     AND deleted = false
     AND post_type <> 'passport'
     AND (
       passport_entry_id = p_participation_id
       OR COALESCE(passport_payload ->> 'participation_id', '') =
          p_participation_id::TEXT
     );

  UPDATE public.user_posts
     SET passport_entry_id = NULL,
         passport_payload = '{}'::JSONB,
         image_urls = public.passport_remove_image(image_urls, _passport_image_url),
         image_url = CASE
           WHEN array_length(
             public.passport_remove_image(image_urls, _passport_image_url),
             1
           ) > 0
           THEN (
             public.passport_remove_image(image_urls, _passport_image_url)
           )[1]
           ELSE NULL
         END,
         deleted = true,
         updated_at = now()
   WHERE user_id = _caller
     AND post_type = 'passport'
     AND deleted = false
     AND (
       passport_entry_id = p_participation_id
       OR COALESCE(passport_payload ->> 'participation_id', '') =
          p_participation_id::TEXT
     );

  UPDATE public.user_event_participations
     SET deleted_at = COALESCE(deleted_at, now()),
         is_pinned_highlight = false,
         pin_order = NULL
   WHERE id = p_participation_id
     AND user_id = _caller;
END;
$$;


ALTER FUNCTION "public"."soft_delete_passport_entry"("p_participation_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."start_fast"("p_goal_hours" double precision DEFAULT 16.0, "p_start_time" timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _existing JSONB;
  _row public.fasting_sessions%ROWTYPE;
  _target_start TIMESTAMPTZ := COALESCE(p_start_time, now());
  _blocker TIMESTAMPTZ;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF p_goal_hours IS NULL OR p_goal_hours <= 0 OR p_goal_hours > 168 THEN
    RAISE EXCEPTION 'Goal must be between 1 minute and 168 hours.';
  END IF;

  SELECT public.get_active_fast() INTO _existing;
  IF _existing IS NOT NULL THEN
    RETURN _existing;
  END IF;

  IF _target_start < now() THEN
    IF EXISTS (
      SELECT 1
        FROM public.fasting_sessions fs
       WHERE fs.user_id = _caller
         AND fs.start_time < now()
         AND COALESCE(fs.end_time, now()) > _target_start
    ) THEN
      RAISE EXCEPTION 'Fast window cannot overlap another fasting session.';
    END IF;

    SELECT MAX(fl.logged_at)
      INTO _blocker
      FROM public.food_logs fl
     WHERE fl.user_id = _caller
       AND fl.logged_at > _target_start
       AND fl.logged_at < now()
       AND COALESCE(fl.calories, 0) * COALESCE(fl.quantity, 1) > 0;

    IF _blocker IS NOT NULL THEN
      RAISE EXCEPTION
        'Fast start cannot be earlier than the last fast-breaking intake in Saker.';
    END IF;
  END IF;

  BEGIN
    INSERT INTO public.fasting_sessions (
      user_id,
      start_time,
      goal_hours
    )
    VALUES (
      _caller,
      _target_start,
      p_goal_hours
    )
    RETURNING * INTO _row;
  EXCEPTION
    WHEN unique_violation THEN
      SELECT public.get_active_fast() INTO _existing;
      RETURN _existing;
  END;

  RETURN to_jsonb(_row);
END;
$$;


ALTER FUNCTION "public"."start_fast"("p_goal_hours" double precision, "p_start_time" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."submit_content_report"("p_target_type" "text", "p_target_id" "uuid", "p_reason" "text", "p_note" "text" DEFAULT NULL::"text") RETURNS TABLE("report_id" "uuid", "status" "text", "created" boolean, "already_reported" boolean)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _target_type TEXT := public._normalize_content_report_target_type(p_target_type);
  _reason TEXT := public._normalize_content_report_reason(p_reason);
  _note TEXT := public._normalize_content_report_note(p_note);
  _target_owner_user_id UUID;
  _target_preview_snapshot JSONB := '{}'::jsonb;
  _existing_report_id UUID;
  _existing_status TEXT;
  _daily_limit CONSTANT INT := 20;
  _burst_limit CONSTANT INT := 5;
  _burst_window INTERVAL := interval '10 minutes';
  _daily_count INT := 0;
  _burst_count INT := 0;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF p_target_id IS NULL THEN
    RAISE EXCEPTION 'Report target is required';
  END IF;

  SELECT cr.id, cr.status, cr.target_owner_user_id
    INTO _existing_report_id, _existing_status, _target_owner_user_id
    FROM public.content_reports cr
   WHERE cr.reporter_user_id = _caller
     AND cr.target_type = _target_type
     AND cr.target_id = p_target_id
     AND cr.status IN ('open', 'under_review')
   ORDER BY cr.created_at DESC, cr.id DESC
   LIMIT 1;

  IF _existing_report_id IS NOT NULL THEN
    PERFORM public._insert_moderation_action_log(
      _existing_report_id,
      _caller,
      'reporter',
      'duplicate_report_returned',
      _target_type,
      p_target_id,
      _target_owner_user_id,
      jsonb_build_object(
        'reason', _reason,
        'note_present', _note IS NOT NULL
      )
    );

    RETURN QUERY
    SELECT _existing_report_id, _existing_status, false, true;
    RETURN;
  END IF;

  SELECT count(*)::INT
    INTO _daily_count
    FROM public.content_reports cr
   WHERE cr.reporter_user_id = _caller
     AND cr.created_at >= now() - interval '1 day';

  IF _daily_count >= _daily_limit THEN
    RAISE EXCEPTION 'Daily report limit reached';
  END IF;

  SELECT count(*)::INT
    INTO _burst_count
    FROM public.content_reports cr
   WHERE cr.reporter_user_id = _caller
     AND cr.created_at >= now() - _burst_window;

  IF _burst_count >= _burst_limit THEN
    RAISE EXCEPTION 'Too many reports submitted in a short period';
  END IF;

  IF _target_type = 'post' THEN
    SELECT
      up.user_id,
      jsonb_build_object(
        'post_id', up.id,
        'author_id', up.user_id,
        'author_username', prof.username,
        'author_display_name', prof.display_name,
        'post_type', up.post_type,
        'post_date', up.post_date,
        'caption', left(COALESCE(up.caption, ''), 280),
        'image_url', up.image_url
      )
      INTO _target_owner_user_id, _target_preview_snapshot
      FROM public.user_posts up
      JOIN public.user_profiles prof ON prof.id = up.user_id
     WHERE up.id = p_target_id
       AND COALESCE(up.deleted, false) = false
       AND public._can_view_post(_caller, up.id);

    IF _target_owner_user_id IS NULL THEN
      RAISE EXCEPTION 'Post not found or not visible';
    END IF;
  ELSIF _target_type = 'comment' THEN
    SELECT
      pc.user_id,
      jsonb_build_object(
        'comment_id', pc.id,
        'post_id', pc.post_id,
        'author_id', pc.user_id,
        'author_username', prof.username,
        'author_display_name', prof.display_name,
        'parent_comment_id', pc.parent_comment_id,
        'body_excerpt', left(pc.body, 280),
        'created_at', pc.created_at
      )
      INTO _target_owner_user_id, _target_preview_snapshot
      FROM public.post_comments pc
      JOIN public.user_profiles prof ON prof.id = pc.user_id
     WHERE pc.id = p_target_id
       AND public._can_view_reportable_comment(_caller, pc.id);

    IF _target_owner_user_id IS NULL THEN
      RAISE EXCEPTION 'Comment not found or not visible';
    END IF;
  ELSE
    SELECT
      prof.id,
      jsonb_build_object(
        'user_id', prof.id,
        'username', prof.username,
        'display_name', prof.display_name,
        'avatar_url', prof.avatar_url,
        'bio_excerpt', left(COALESCE(prof.bio, ''), 280),
        'is_public', prof.is_public
      )
      INTO _target_owner_user_id, _target_preview_snapshot
      FROM public.user_profiles prof
     WHERE prof.id = p_target_id
       AND public._can_see_user(_caller, prof.id);

    IF _target_owner_user_id IS NULL THEN
      RAISE EXCEPTION 'Profile not found or not visible';
    END IF;
  END IF;

  IF _caller = _target_owner_user_id THEN
    RAISE EXCEPTION 'Cannot report your own content';
  END IF;

  BEGIN
    INSERT INTO public.content_reports (
      reporter_user_id,
      target_type,
      target_id,
      target_owner_user_id,
      reason,
      reporter_note,
      target_preview_snapshot
    )
    VALUES (
      _caller,
      _target_type,
      p_target_id,
      _target_owner_user_id,
      _reason,
      _note,
      _target_preview_snapshot
    )
    RETURNING content_reports.id, content_reports.status
      INTO report_id, status;
  EXCEPTION
    WHEN unique_violation THEN
      SELECT cr.id, cr.status
        INTO report_id, status
        FROM public.content_reports cr
       WHERE cr.reporter_user_id = _caller
         AND cr.target_type = _target_type
         AND cr.target_id = p_target_id
         AND cr.status IN ('open', 'under_review')
       ORDER BY cr.created_at DESC, cr.id DESC
       LIMIT 1;

      IF report_id IS NULL THEN
        RAISE;
      END IF;

      PERFORM public._insert_moderation_action_log(
        report_id,
        _caller,
        'reporter',
        'duplicate_report_returned',
        _target_type,
        p_target_id,
        _target_owner_user_id,
        jsonb_build_object(
          'reason', _reason,
          'note_present', _note IS NOT NULL,
          'race_recovered', true
        )
      );

      RETURN QUERY
      SELECT report_id, status, false, true;
      RETURN;
  END;

  PERFORM public._insert_moderation_action_log(
    report_id,
    _caller,
    'reporter',
    'report_submitted',
    _target_type,
    p_target_id,
    _target_owner_user_id,
    jsonb_build_object(
      'reason', _reason,
      'note_present', _note IS NOT NULL,
      'snapshot_keys', (
        SELECT COALESCE(jsonb_agg(snapshot_key.key ORDER BY snapshot_key.key), '[]'::jsonb)
          FROM jsonb_object_keys(_target_preview_snapshot) AS snapshot_key(key)
      )
    )
  );

  RETURN QUERY
  SELECT report_id, status, true, false;
END;
$$;


ALTER FUNCTION "public"."submit_content_report"("p_target_type" "text", "p_target_id" "uuid", "p_reason" "text", "p_note" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."suspend_social_account"("p_target_user_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text", "p_suspension_reason" "text", "p_action_source" "text" DEFAULT 'admin'::"text", "p_report_id" "uuid" DEFAULT NULL::"uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _actor UUID := public._assert_moderation_actor_user_id(p_actor_user_id);
  _note TEXT := public._normalize_moderation_note(p_reviewer_note, true);
  _reason TEXT := public._normalize_moderation_reason(p_suspension_reason);
  _source TEXT := public._normalize_moderation_action_source(p_action_source);
  _report public.content_reports%ROWTYPE;
BEGIN
  IF p_target_user_id IS NULL THEN
    RAISE EXCEPTION 'Target user is required';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM auth.users au
     WHERE au.id = p_target_user_id
  ) THEN
    RAISE EXCEPTION 'User not found';
  END IF;

  IF p_report_id IS NOT NULL THEN
    SELECT *
      INTO _report
      FROM public.content_reports cr
     WHERE cr.id = p_report_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Report not found';
    END IF;

    IF _report.target_type <> 'user_profile'
       OR _report.target_id <> p_target_user_id THEN
      RAISE EXCEPTION 'Report target does not match user profile';
    END IF;
  END IF;

  INSERT INTO public.social_account_moderation (
    user_id,
    is_suspended,
    suspension_reason,
    suspension_source,
    suspended_at,
    suspended_by_user_id,
    lifted_at,
    lifted_by_user_id
  )
  VALUES (
    p_target_user_id,
    true,
    _reason,
    _source,
    now(),
    _actor,
    NULL,
    NULL
  )
  ON CONFLICT (user_id) DO UPDATE
    SET is_suspended = true,
        suspension_reason = EXCLUDED.suspension_reason,
        suspension_source = EXCLUDED.suspension_source,
        suspended_at = EXCLUDED.suspended_at,
        suspended_by_user_id = EXCLUDED.suspended_by_user_id,
        lifted_at = NULL,
        lifted_by_user_id = NULL,
        updated_at = now();

  IF p_report_id IS NOT NULL THEN
    UPDATE public.content_reports
       SET status = 'resolved',
           reviewer_user_id = _actor,
           reviewer_note = _note,
           resolution_code = 'action_suspend_social_account',
           resolved_at = now()
     WHERE id = p_report_id;
  END IF;

  PERFORM public._insert_moderation_action_log(
    p_report_id,
    _actor,
    'moderator',
    'social_account_suspended',
    'user_profile',
    p_target_user_id,
    p_target_user_id,
    jsonb_build_object(
      'reviewer_note', _note,
      'suspension_reason', _reason,
      'action_source', _source
    )
  );

  RETURN jsonb_build_object(
    'user_id', p_target_user_id,
    'is_suspended', true,
    'report_id', p_report_id
  );
END;
$$;


ALTER FUNCTION "public"."suspend_social_account"("p_target_user_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text", "p_suspension_reason" "text", "p_action_source" "text", "p_report_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."swap_planned_workouts"("a_id" bigint, "b_id" bigint, "permanent" boolean DEFAULT false, "a_date" "date" DEFAULT NULL::"date", "b_date" "date" DEFAULT NULL::"date") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  a_row planned_workouts%ROWTYPE;
  b_row planned_workouts%ROWTYPE;
  calling_uid uuid := auth.uid();
BEGIN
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
$$;


ALTER FUNCTION "public"."swap_planned_workouts"("a_id" bigint, "b_id" bigint, "permanent" boolean, "a_date" "date", "b_date" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."sync_passport_claim_post"("p_participation_id" "uuid") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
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
       AND post_type = 'passport'
       AND (
         passport_entry_id = p_participation_id
         OR COALESCE(passport_payload ->> 'participation_id', '') =
            p_participation_id::TEXT
       )
     ORDER BY updated_at DESC, created_at DESC
     LIMIT 1;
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
$$;


ALTER FUNCTION "public"."sync_passport_claim_post"("p_participation_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."template_content_is_valid"("content_type" "text", "content" "jsonb") RETURNS boolean
    LANGUAGE "plpgsql" IMMUTABLE
    AS $$
declare
  block_row jsonb;
  exercise_row jsonb;
  step_row jsonb;
begin
  if content is null or jsonb_typeof(content) <> 'object' then
    return false;
  end if;

  if content_type = 'strength_v1' then
    if coalesce(jsonb_typeof(content->'blocks') = 'array', false) is false then
      return false;
    end if;

    if jsonb_array_length(coalesce(content->'blocks', '[]'::jsonb)) < 1 then
      return false;
    end if;

    for block_row in
      select value
      from jsonb_array_elements(content->'blocks')
    loop
      if coalesce(jsonb_typeof(block_row) = 'object', false) is false then
        return false;
      end if;

      if coalesce(jsonb_typeof(block_row->'exercises') = 'array', false) is false then
        return false;
      end if;

      for exercise_row in
        select value
        from jsonb_array_elements(block_row->'exercises')
      loop
        if coalesce(jsonb_typeof(exercise_row) = 'object', false) is false then
          return false;
        end if;

        if coalesce(jsonb_typeof(exercise_row->'exerciseRef') = 'object', false) is false then
          return false;
        end if;

        if coalesce(exercise_row->'exerciseRef'->>'sourceType', '') not in ('official', 'user') then
          return false;
        end if;

        if coalesce(exercise_row->'exerciseRef'->>'sourceId', '') = '' then
          return false;
        end if;

        if coalesce(jsonb_typeof(exercise_row->'exerciseSnapshot') = 'object', false) is false then
          return false;
        end if;

        if coalesce(exercise_row->'exerciseSnapshot'->>'displayLabel', '') = '' then
          return false;
        end if;

        if coalesce(exercise_row->'exerciseSnapshot'->>'deterministicLabel', '') = '' then
          return false;
        end if;

        if coalesce(exercise_row->'exerciseSnapshot'->>'canonical_name', '') = '' then
          return false;
        end if;
      end loop;
    end loop;

    return true;
  end if;

  if content_type = 'protocol_v1' then
    if coalesce(jsonb_typeof(content->'steps') = 'array', false) is false then
      return false;
    end if;

    for step_row in
      select value
      from jsonb_array_elements(content->'steps')
    loop
      if coalesce(jsonb_typeof(step_row) = 'object', false) is false then
        return false;
      end if;

      if coalesce(step_row->>'description', '') = '' then
        return false;
      end if;
    end loop;

    return true;
  end if;

  return false;
end;
$$;


ALTER FUNCTION "public"."template_content_is_valid"("content_type" "text", "content" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."toggle_routine_shared"("routine_id" bigint, "shared" boolean) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  UPDATE routines
  SET is_shared = shared,
      updated_at = now()
  WHERE id = routine_id
    AND user_id = _caller;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Routine not found or not yours';
  END IF;
END;
$$;


ALTER FUNCTION "public"."toggle_routine_shared"("routine_id" bigint, "shared" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."touch_equipment_resistance_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."touch_equipment_resistance_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."touch_exercise_equipment_defaults_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."touch_exercise_equipment_defaults_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."trg_auto_complete_cardio"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog', 'public'
    AS $$
declare
  _activity_date date;
  _timezone_name text := 'UTC';
begin
  if not (
    public._cardio_type_matches('run', new.activity_type)
    or public._cardio_type_matches('bike', new.activity_type)
    or public._cardio_type_matches('swim', new.activity_type)
  ) then
    return new;
  end if;

  select btrim(up.timezone)
    into _timezone_name
    from public.user_profiles up
   where up.id = new.user_id
     and nullif(btrim(up.timezone), '') is not null
     and exists (
       select 1
         from pg_catalog.pg_timezone_names tz
        where tz.name = btrim(up.timezone)
     );

  _timezone_name := coalesce(_timezone_name, 'UTC');
  _activity_date := (new.start_time at time zone _timezone_name)::date;

  perform public.auto_complete_cardio_from_activity(
    new.id,
    new.user_id,
    new.activity_type,
    _activity_date,
    coalesce(new.distance_m, 0)
  );

  return new;
end;
$$;


ALTER FUNCTION "public"."trg_auto_complete_cardio"() OWNER TO "postgres";


COMMENT ON FUNCTION "public"."trg_auto_complete_cardio"() IS 'Derives the owner profile local day before attempting a current-plan cardio match.';



CREATE OR REPLACE FUNCTION "public"."trg_comment_notify"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _post_owner UUID;
  _actor_name TEXT;
BEGIN
  -- Get the post owner
  SELECT user_id INTO _post_owner
    FROM user_posts WHERE id = NEW.post_id;

  -- Don't notify yourself
  IF _post_owner IS NULL OR _post_owner = NEW.user_id THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(display_name, username, 'Someone')
    INTO _actor_name
    FROM user_profiles WHERE id = NEW.user_id;

  INSERT INTO notifications (user_id, type, actor_id, reference_id, message)
  VALUES (
    _post_owner,
    'comment',
    NEW.user_id,
    NEW.post_id::text,
    _actor_name || ' commented on your post'
  );

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."trg_comment_notify"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."trg_follow_accepted_notify"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _target_name TEXT;
BEGIN
  IF OLD.status = 'pending' AND NEW.status = 'accepted' THEN
    SELECT COALESCE(display_name, username, 'Someone')
      INTO _target_name
      FROM user_profiles WHERE id = NEW.following_id;

    INSERT INTO notifications (user_id, type, actor_id, reference_id, message)
    VALUES (
      NEW.follower_id,
      'follow_accepted',
      NEW.following_id,
      NEW.id::text,
      _target_name || ' accepted your follow request'
    );
  END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."trg_follow_accepted_notify"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."trg_follow_notify"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _actor_name TEXT;
BEGIN
  SELECT COALESCE(display_name, username, 'Someone')
    INTO _actor_name
    FROM user_profiles WHERE id = NEW.follower_id;

  IF NEW.status = 'pending' THEN
    -- follow_request notification to the target user
    INSERT INTO notifications (user_id, type, actor_id, reference_id, message)
    VALUES (
      NEW.following_id,
      'follow_request',
      NEW.follower_id,
      NEW.id::text,
      _actor_name || ' wants to follow you'
    );
  ELSIF NEW.status = 'accepted' THEN
    -- new_follower notification to the target user (public profile auto-accept)
    INSERT INTO notifications (user_id, type, actor_id, reference_id, message)
    VALUES (
      NEW.following_id,
      'new_follower',
      NEW.follower_id,
      NEW.id::text,
      _actor_name || ' started following you'
    );
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."trg_follow_notify"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."unblock_user"("target_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  delete from public.user_blocks blocks
  where blocks.blocker_id = current_user_id
    and blocks.blocked_id = target_id;
end;
$$;


ALTER FUNCTION "public"."unblock_user"("target_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."unfollow_user"("target_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  DELETE FROM user_follows
  WHERE follower_id = auth.uid() AND following_id = target_id;
END;
$$;


ALTER FUNCTION "public"."unfollow_user"("target_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."unlike_comment"("p_comment_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  DELETE FROM comment_likes
   WHERE comment_id = p_comment_id
     AND user_id = _caller;
END;
$$;


ALTER FUNCTION "public"."unlike_comment"("p_comment_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."unlike_post"("target_post_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller     UUID := auth.uid();
  _post_owner UUID;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  SELECT user_id INTO _post_owner
    FROM user_posts
   WHERE id = target_post_id
     AND deleted = false;

  IF _post_owner IS NOT NULL THEN
    DELETE FROM post_likes
     WHERE post_id = target_post_id
       AND user_id = _caller;

    -- Clean up like notifications
    DELETE FROM notifications
     WHERE user_id = _post_owner
       AND actor_id = _caller
       AND type = 'like'
       AND reference_id = target_post_id::text;
  END IF;
END;
$$;


ALTER FUNCTION "public"."unlike_post"("target_post_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_completed_fast"("p_session_id" "uuid", "p_start_time" timestamp with time zone, "p_end_time" timestamp with time zone, "p_goal_hours" double precision) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _row public.fasting_sessions%ROWTYPE;
  _blocker TIMESTAMPTZ;
  _linked_meal_at TIMESTAMPTZ;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT *
    INTO _row
    FROM public.fasting_sessions fs
   WHERE fs.id = p_session_id
     AND fs.user_id = _caller
   LIMIT 1;

  IF _row.id IS NULL THEN
    RAISE EXCEPTION 'Fasting session not found.';
  END IF;

  IF _row.end_time IS NULL THEN
    RAISE EXCEPTION 'Only completed fasts can be edited.';
  END IF;

  IF p_start_time IS NULL THEN
    RAISE EXCEPTION 'A fast start time is required.';
  END IF;

  IF p_end_time IS NULL THEN
    RAISE EXCEPTION 'A fast end time is required.';
  END IF;

  IF p_start_time > now() THEN
    RAISE EXCEPTION 'Fast start time cannot be in the future.';
  END IF;

  IF p_end_time > now() THEN
    RAISE EXCEPTION 'Fast end time cannot be in the future.';
  END IF;

  IF p_end_time <= p_start_time THEN
    RAISE EXCEPTION 'Fast end time must be after the start time.';
  END IF;

  IF p_goal_hours IS NULL OR p_goal_hours <= 0 OR p_goal_hours > 168 THEN
    RAISE EXCEPTION 'Goal must be between 1 minute and 168 hours.';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.fasting_sessions fs
     WHERE fs.user_id = _caller
       AND fs.id <> _row.id
       AND fs.start_time < p_end_time
       AND COALESCE(fs.end_time, now()) > p_start_time
  ) THEN
    RAISE EXCEPTION 'Fast window cannot overlap another fasting session.';
  END IF;

  IF _row.ended_by_food_log_id IS NOT NULL THEN
    SELECT fl.logged_at
      INTO _linked_meal_at
      FROM public.food_logs fl
     WHERE fl.id = _row.ended_by_food_log_id
       AND fl.user_id = _caller
     LIMIT 1;

    IF _linked_meal_at IS NULL OR p_end_time IS DISTINCT FROM _linked_meal_at THEN
      RAISE EXCEPTION
        'This fast was ended by a meal log. Adjust the linked meal or delete the fast to avoid inconsistent history.';
    END IF;
  ELSIF _row.ended_reason IN ('food_log', 'health_sync')
    AND p_end_time IS DISTINCT FROM _row.end_time THEN
    RAISE EXCEPTION
      'This fast was ended by a meal log. Adjust the linked meal or delete the fast to avoid inconsistent history.';
  END IF;

  SELECT MAX(fl.logged_at)
    INTO _blocker
    FROM public.food_logs fl
   WHERE fl.user_id = _caller
     AND fl.logged_at > p_start_time
     AND fl.logged_at < p_end_time
     AND COALESCE(fl.calories, 0) * COALESCE(fl.quantity, 1) > 0;

  IF _blocker IS NOT NULL THEN
    RAISE EXCEPTION
      'Fast cannot include a fast-breaking intake in Saker.';
  END IF;

  UPDATE public.fasting_sessions
     SET start_time = p_start_time,
         end_time = p_end_time,
         goal_hours = p_goal_hours,
         updated_at = now()
   WHERE id = _row.id
   RETURNING * INTO _row;

  RETURN to_jsonb(_row);
END;
$$;


ALTER FUNCTION "public"."update_completed_fast"("p_session_id" "uuid", "p_start_time" timestamp with time zone, "p_end_time" timestamp with time zone, "p_goal_hours" double precision) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_fast_start_and_goal"("p_session_id" "uuid", "p_start_time" timestamp with time zone, "p_goal_hours" double precision DEFAULT NULL::double precision) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _row public.fasting_sessions%ROWTYPE;
  _blocker TIMESTAMPTZ;
  _effective_goal double precision;
  _window_end TIMESTAMPTZ;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT *
    INTO _row
    FROM public.fasting_sessions fs
   WHERE fs.id = p_session_id
     AND fs.user_id = _caller
   LIMIT 1;

  IF _row.id IS NULL THEN
    RAISE EXCEPTION 'Fasting session not found.';
  END IF;

  IF p_start_time IS NULL THEN
    RAISE EXCEPTION 'A fast start time is required.';
  END IF;

  IF _row.end_time IS NOT NULL AND p_start_time > now() THEN
    RAISE EXCEPTION 'Fast start time cannot be in the future.';
  END IF;

  _effective_goal := COALESCE(p_goal_hours, _row.goal_hours);
  IF _effective_goal <= 0 OR _effective_goal > 168 THEN
    RAISE EXCEPTION 'Goal must be between 1 minute and 168 hours.';
  END IF;

  IF _row.end_time IS NOT NULL AND p_start_time >= _row.end_time THEN
    RAISE EXCEPTION 'Fast start time must be before the fast end time.';
  END IF;

  _window_end := COALESCE(_row.end_time, now());

  IF p_start_time < _window_end THEN
    IF EXISTS (
      SELECT 1
        FROM public.fasting_sessions fs
       WHERE fs.user_id = _caller
         AND fs.id <> _row.id
         AND fs.start_time < _window_end
         AND COALESCE(fs.end_time, now()) > p_start_time
    ) THEN
      RAISE EXCEPTION 'Fast window cannot overlap another fasting session.';
    END IF;

    SELECT MAX(fl.logged_at)
      INTO _blocker
      FROM public.food_logs fl
     WHERE fl.user_id = _caller
       AND fl.logged_at > p_start_time
       AND fl.logged_at < _window_end
       AND COALESCE(fl.calories, 0) * COALESCE(fl.quantity, 1) > 0;

    IF _blocker IS NOT NULL THEN
      RAISE EXCEPTION
        'Fast start cannot be earlier than the last fast-breaking intake in Saker.';
    END IF;
  END IF;

  UPDATE public.fasting_sessions
     SET start_time = p_start_time,
         goal_hours = _effective_goal,
         updated_at = now()
   WHERE id = _row.id
   RETURNING * INTO _row;

  RETURN to_jsonb(_row);
END;
$$;


ALTER FUNCTION "public"."update_fast_start_and_goal"("p_session_id" "uuid", "p_start_time" timestamp with time zone, "p_goal_hours" double precision) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_fasting_sessions_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."update_fasting_sessions_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_nutrition_goal_pref_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."update_nutrition_goal_pref_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_nutrition_goal_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."update_nutrition_goal_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_post_caption"("target_post_id" "uuid", "new_caption" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  UPDATE user_posts
     SET caption = new_caption,
         updated_at = now()
   WHERE id = target_post_id
     AND user_id = auth.uid();
END;
$$;


ALTER FUNCTION "public"."update_post_caption"("target_post_id" "uuid", "new_caption" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_post_image"("target_post_id" "uuid", "new_image_url" "text") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _result UUID;
  _new_image_urls TEXT[];
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  UPDATE public.user_posts
     SET image_url = new_image_url,
         image_urls = CASE
           WHEN NULLIF(btrim(new_image_url), '') IS NOT NULL THEN
             CASE
               WHEN array_length(image_urls, 1) > 0 THEN image_urls || ARRAY[new_image_url]
               ELSE ARRAY[new_image_url]
             END
           ELSE image_urls
         END,
         updated_at = now()
   WHERE id = target_post_id
     AND user_id = _caller
     AND deleted = false
  RETURNING id, image_urls INTO _result, _new_image_urls;

  IF _result IS NULL THEN
    RAISE EXCEPTION 'Post not found or not owned by caller';
  END IF;

  UPDATE public.user_posts
     SET media_storage_paths = public.post_media_storage_paths(image_urls)
   WHERE id = _result;

  RETURN _result;
END;
$$;


ALTER FUNCTION "public"."update_post_image"("target_post_id" "uuid", "new_image_url" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_post_visibility"("target_post_id" "uuid", "new_visibility" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF new_visibility IS NOT NULL
     AND new_visibility NOT IN ('public', 'followers', 'nobody') THEN
    RAISE EXCEPTION 'Invalid visibility value: %', new_visibility;
  END IF;

  UPDATE user_posts
     SET visibility = new_visibility,
         updated_at = now()
   WHERE id = target_post_id
     AND user_id = auth.uid();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Post not found or not owned by caller';
  END IF;
END;
$$;


ALTER FUNCTION "public"."update_post_visibility"("target_post_id" "uuid", "new_visibility" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_privacy_settings"("new_settings" "jsonb") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _key   TEXT;
  _val   TEXT;
  _allowed_keys TEXT[] := ARRAY['show_workouts','show_routines','show_nutrition','show_sleep','allow_compare'];
  _allowed_vals TEXT[] := ARRAY['public','followers','nobody'];
  _merged JSONB;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  -- Validate all keys and values
  FOR _key, _val IN SELECT * FROM jsonb_each_text(new_settings) LOOP
    IF NOT (_key = ANY(_allowed_keys)) THEN
      RAISE EXCEPTION 'Invalid privacy key: %', _key;
    END IF;
    IF NOT (_val = ANY(_allowed_vals)) THEN
      RAISE EXCEPTION 'Invalid privacy value: % (allowed: public, followers, nobody)', _val;
    END IF;
  END LOOP;

  -- Merge with existing settings
  SELECT privacy_settings || new_settings INTO _merged
  FROM user_profiles
  WHERE id = _caller;

  UPDATE user_profiles
  SET privacy_settings = _merged,
      updated_at = now()
  WHERE id = _caller;
END;
$$;


ALTER FUNCTION "public"."update_privacy_settings"("new_settings" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_race_passport_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."update_race_passport_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_recovery_session"("p_recovery_session_id" "uuid", "p_started_at" timestamp with time zone, "p_ended_at" timestamp with time zone, "p_notes" "text" DEFAULT NULL::"text", "p_temperature_celsius" double precision DEFAULT NULL::double precision) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _session public.recovery_sessions%ROWTYPE;
  _updated public.recovery_sessions%ROWTYPE;
  _duration_seconds INT;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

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
$$;


ALTER FUNCTION "public"."update_recovery_session"("p_recovery_session_id" "uuid", "p_started_at" timestamp with time zone, "p_ended_at" timestamp with time zone, "p_notes" "text", "p_temperature_celsius" double precision) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_recovery_sessions_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."update_recovery_sessions_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_updated_at_column"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."update_updated_at_column"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_user_profiles_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."update_user_profiles_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_user_settings_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."update_user_settings_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_weight_goals_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."update_weight_goals_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."upsert_food_cache"("items" "jsonb") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  item jsonb;
  cats text[];
  v_barcode text;
  v_name text;
  v_brand text;
  v_image_url text;
  v_nova_group integer;
  v_nutriscore_grade text;
  v_calories_100g double precision;
  v_protein_100g double precision;
  v_carbs_100g double precision;
  v_fat_100g double precision;
  v_fiber_100g double precision;
  v_sodium_100g double precision;
  v_potassium_100g double precision;
  v_iron_100g double precision;
  v_calcium_100g double precision;
  v_sugar_100g double precision;
  v_added_sugar_100g double precision;
  v_magnesium_100g double precision;
  v_vitamin_d_100g double precision;
  v_vitamin_b12_100g double precision;
  v_serving_size_g double precision;
  v_serving_description text;
  v_serving_basis text;
  v_serving_nutrition jsonb;
  computed_calories double precision;
BEGIN
  FOR item IN SELECT * FROM jsonb_array_elements(items)
  LOOP
    BEGIN
      cats := null;
      v_barcode := nullif(trim(item->>'barcode'), '');
      v_name := nullif(trim(item->>'name'), '');
      v_brand := nullif(trim(item->>'brand'), '');
      v_image_url := nullif(trim(item->>'image_url'), '');
      v_nova_group := nullif(item->>'nova_group', '')::integer;
      v_nutriscore_grade := lower(nullif(trim(item->>'nutriscore_grade'), ''));
      v_calories_100g := nullif(item->>'calories_100g', '')::double precision;
      v_protein_100g := nullif(item->>'protein_100g', '')::double precision;
      v_carbs_100g := nullif(item->>'carbs_100g', '')::double precision;
      v_fat_100g := nullif(item->>'fat_100g', '')::double precision;
      v_fiber_100g := nullif(item->>'fiber_100g', '')::double precision;
      v_sodium_100g := nullif(item->>'sodium_100g', '')::double precision;
      v_potassium_100g := nullif(item->>'potassium_100g', '')::double precision;
      v_iron_100g := nullif(item->>'iron_100g', '')::double precision;
      v_calcium_100g := nullif(item->>'calcium_100g', '')::double precision;
      v_sugar_100g := nullif(item->>'sugar_100g', '')::double precision;
      v_added_sugar_100g := nullif(item->>'added_sugar_100g', '')::double precision;
      v_magnesium_100g := nullif(item->>'magnesium_100g', '')::double precision;
      v_vitamin_d_100g := nullif(item->>'vitamin_d_100g', '')::double precision;
      v_vitamin_b12_100g := nullif(item->>'vitamin_b12_100g', '')::double precision;
      v_serving_size_g := nullif(item->>'serving_size_g', '')::double precision;
      v_serving_description := nullif(item->>'serving_description', '');
      v_serving_basis := CASE lower(nullif(trim(item->>'serving_basis'), ''))
        WHEN 'serving' THEN 'serving'
        ELSE 'per_100g'
      END;
      v_serving_nutrition := CASE
        WHEN item ? 'serving_nutrition'
         AND jsonb_typeof(item->'serving_nutrition') = 'object'
         AND item->'serving_nutrition' <> '{}'::jsonb
        THEN item->'serving_nutrition'
        ELSE NULL
      END;

      IF item->'off_categories' IS NOT NULL
         AND jsonb_typeof(item->'off_categories') = 'array' THEN
        SELECT array_agg(elem)
          INTO cats
          FROM jsonb_array_elements_text(item->'off_categories') AS elem;
      END IF;

      IF v_barcode IS NULL OR v_name IS NULL THEN
        CONTINUE;
      END IF;
      IF char_length(v_name) > 100 THEN
        CONTINUE;
      END IF;
      IF v_brand IS NOT NULL AND char_length(v_brand) > 50 THEN
        CONTINUE;
      END IF;
      IF v_nova_group IS NOT NULL AND (v_nova_group < 1 OR v_nova_group > 4) THEN
        CONTINUE;
      END IF;
      IF v_nutriscore_grade IS NOT NULL
         AND v_nutriscore_grade NOT IN ('a', 'b', 'c', 'd', 'e') THEN
        CONTINUE;
      END IF;
      IF v_calories_100g IS NOT NULL
         AND (v_calories_100g < 0 OR v_calories_100g > 902) THEN
        CONTINUE;
      END IF;
      IF v_protein_100g IS NOT NULL
         AND (v_protein_100g < 0 OR v_protein_100g > 100) THEN
        CONTINUE;
      END IF;
      IF v_carbs_100g IS NOT NULL
         AND (v_carbs_100g < 0 OR v_carbs_100g > 100) THEN
        CONTINUE;
      END IF;
      IF v_fat_100g IS NOT NULL
         AND (v_fat_100g < 0 OR v_fat_100g > 100) THEN
        CONTINUE;
      END IF;
      IF v_fiber_100g IS NOT NULL
         AND (v_fiber_100g < 0 OR v_fiber_100g > 100) THEN
        CONTINUE;
      END IF;

      IF v_calories_100g IS NOT NULL
         AND v_protein_100g IS NOT NULL
         AND v_carbs_100g IS NOT NULL
         AND v_fat_100g IS NOT NULL THEN
        computed_calories :=
          v_protein_100g * 4 + v_carbs_100g * 4 + v_fat_100g * 9;
        IF v_calories_100g < computed_calories * 0.8 - 5
           OR v_calories_100g > computed_calories * 1.2 + 5 THEN
          CONTINUE;
        END IF;
      END IF;

      IF EXISTS (
        SELECT 1
        FROM public.food_cache
        WHERE barcode = v_barcode
          AND is_quarantined = true
      ) THEN
        CONTINUE;
      END IF;

      INSERT INTO public.food_cache (
        barcode, name, brand, image_url,
        nova_group, nutriscore_grade,
        calories_100g, protein_100g, carbs_100g, fat_100g, fiber_100g,
        sodium_100g, potassium_100g, iron_100g, calcium_100g,
        sugar_100g, added_sugar_100g, magnesium_100g, vitamin_d_100g,
        vitamin_b12_100g, serving_size_g, serving_description,
        serving_basis, serving_nutrition, off_categories, last_synced
      ) VALUES (
        v_barcode, v_name, v_brand, v_image_url,
        v_nova_group, v_nutriscore_grade,
        v_calories_100g, v_protein_100g, v_carbs_100g, v_fat_100g,
        v_fiber_100g, v_sodium_100g, v_potassium_100g, v_iron_100g,
        v_calcium_100g, v_sugar_100g, v_added_sugar_100g, v_magnesium_100g,
        v_vitamin_d_100g, v_vitamin_b12_100g, v_serving_size_g,
        v_serving_description, v_serving_basis, v_serving_nutrition, cats, now()
      )
      ON CONFLICT (barcode) DO UPDATE SET
        name = EXCLUDED.name,
        brand = EXCLUDED.brand,
        image_url = EXCLUDED.image_url,
        nova_group = EXCLUDED.nova_group,
        nutriscore_grade = EXCLUDED.nutriscore_grade,
        calories_100g = EXCLUDED.calories_100g,
        protein_100g = EXCLUDED.protein_100g,
        carbs_100g = EXCLUDED.carbs_100g,
        fat_100g = EXCLUDED.fat_100g,
        fiber_100g = EXCLUDED.fiber_100g,
        sodium_100g = EXCLUDED.sodium_100g,
        potassium_100g = EXCLUDED.potassium_100g,
        iron_100g = EXCLUDED.iron_100g,
        calcium_100g = EXCLUDED.calcium_100g,
        sugar_100g = EXCLUDED.sugar_100g,
        added_sugar_100g = EXCLUDED.added_sugar_100g,
        magnesium_100g = EXCLUDED.magnesium_100g,
        vitamin_d_100g = EXCLUDED.vitamin_d_100g,
        vitamin_b12_100g = EXCLUDED.vitamin_b12_100g,
        serving_size_g = EXCLUDED.serving_size_g,
        serving_description = EXCLUDED.serving_description,
        serving_basis = EXCLUDED.serving_basis,
        serving_nutrition = EXCLUDED.serving_nutrition,
        off_categories = EXCLUDED.off_categories,
        last_synced = now()
      WHERE food_cache.last_synced < now() - interval '1 day'
        AND food_cache.is_quarantined = false;
    EXCEPTION
      WHEN check_violation OR invalid_text_representation
        OR numeric_value_out_of_range THEN
        CONTINUE;
    END;
  END LOOP;
END;
$$;


ALTER FUNCTION "public"."upsert_food_cache"("items" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."user_event_participation_prepare"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _resolved_metrics_type TEXT;
  _instance_sport_key TEXT;
  _pin_count INT;
  _linked_activity_source TEXT;
  _tagged_workout_id INT;
  _tagged_activity_id BIGINT;
BEGIN
  NEW.metrics_payload := COALESCE(NEW.metrics_payload, '{}'::JSONB);
  NEW.metadata_payload := COALESCE(NEW.metadata_payload, '{}'::JSONB);
  NEW.tagged_workout_ids := COALESCE(NEW.tagged_workout_ids, '{}'::INT[]);
  NEW.tagged_activity_ids := COALESCE(NEW.tagged_activity_ids, '{}'::BIGINT[]);

  IF TG_OP = 'UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'user_id cannot be changed';
  END IF;

  IF auth.role() = 'authenticated' THEN
    NEW.user_id := auth.uid();
  END IF;

  IF NEW.user_id IS NULL THEN
    RAISE EXCEPTION 'user_id is required';
  END IF;

  IF NOT public._can_use_event_instance(NEW.user_id, NEW.event_instance_id) THEN
    RAISE EXCEPTION 'Event instance not found or not accessible';
  END IF;

  SELECT sport_key
    INTO _instance_sport_key
    FROM public.event_instances
   WHERE id = NEW.event_instance_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event instance not found';
  END IF;

  NEW.sport_key := _instance_sport_key;

  SELECT metrics_type
    INTO _resolved_metrics_type
    FROM public.sport_types
   WHERE key = NEW.sport_key;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown sport_key: %', NEW.sport_key;
  END IF;

  NEW.metrics_type := _resolved_metrics_type;

  IF jsonb_typeof(NEW.metrics_payload) <> 'object' THEN
    RAISE EXCEPTION 'metrics_payload must be a JSON object';
  END IF;

  IF jsonb_typeof(NEW.metadata_payload) <> 'object' THEN
    RAISE EXCEPTION 'metadata_payload must be a JSON object';
  END IF;

  PERFORM public._assert_owned_workout(NEW.linked_workout_id, NEW.user_id);
  PERFORM public._assert_owned_activity(NEW.linked_activity_id, NEW.user_id);

  FOREACH _tagged_workout_id IN ARRAY NEW.tagged_workout_ids LOOP
    PERFORM public._assert_owned_workout(_tagged_workout_id, NEW.user_id);
  END LOOP;

  FOREACH _tagged_activity_id IN ARRAY NEW.tagged_activity_ids LOOP
    PERFORM public._assert_owned_activity(_tagged_activity_id, NEW.user_id);
  END LOOP;

  CASE NEW.metrics_type
    WHEN 'endurance' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'timeSeconds') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'distanceMeters') <> 'number' THEN
        RAISE EXCEPTION
          'endurance metrics require numeric timeSeconds and distanceMeters';
      END IF;

    WHEN 'multisport' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'totalTimeSeconds') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'segments') <> 'array' THEN
        RAISE EXCEPTION
          'multisport metrics require numeric totalTimeSeconds and array segments';
      END IF;

    WHEN 'obstacle_race' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'timeSeconds') <> 'number' THEN
        RAISE EXCEPTION 'obstacle_race metrics require numeric timeSeconds';
      END IF;
      IF NEW.metrics_payload ? 'distanceMeters'
         AND jsonb_typeof(NEW.metrics_payload -> 'distanceMeters') <> 'number' THEN
        RAISE EXCEPTION
          'obstacle_race distanceMeters must be numeric when provided';
      END IF;

    WHEN 'hyrox' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'totalTimeSeconds') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'roxzoneTimeSeconds') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'division') <> 'string' THEN
        RAISE EXCEPTION
          'hyrox metrics require totalTimeSeconds, roxzoneTimeSeconds, and division';
      END IF;

    WHEN 'powerlifting' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'squatKg') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'benchKg') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'deadliftKg') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'totalKg') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'federation') <> 'string' THEN
        RAISE EXCEPTION
          'powerlifting metrics require squatKg, benchKg, deadliftKg, totalKg, and federation';
      END IF;

    WHEN 'generic' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'primaryLabel') <> 'string'
         OR jsonb_typeof(NEW.metrics_payload -> 'primaryUnit') <> 'string'
         OR NOT (NEW.metrics_payload ? 'primaryValue')
         OR jsonb_typeof(NEW.metrics_payload -> 'primaryValue') = 'null' THEN
        RAISE EXCEPTION
          'generic metrics require primaryLabel, primaryUnit, and primaryValue';
      END IF;
  END CASE;

  IF NEW.linked_activity_id IS NOT NULL THEN
    SELECT ha.source
      INTO _linked_activity_source
      FROM public.health_activities ha
     WHERE ha.id = NEW.linked_activity_id
       AND ha.user_id = NEW.user_id;
  END IF;

  IF NEW.verification_status = 'rejected' THEN
    NULL;
  ELSIF NEW.linked_activity_id IS NOT NULL
     AND NEW.metadata_payload ->> 'distance_source' = 'health_activity_auto'
     AND COALESCE(_linked_activity_source, '') = 'health_connect' THEN
    NEW.verification_status := 'verified';
  ELSE
    NEW.verification_status := 'claimed';
  END IF;

  IF NEW.is_pinned_highlight THEN
    SELECT count(*)
      INTO _pin_count
      FROM public.user_event_participations
     WHERE user_id = NEW.user_id
       AND is_pinned_highlight = true
       AND id IS DISTINCT FROM NEW.id;

    IF _pin_count >= 3 THEN
      RAISE EXCEPTION 'Cannot pin more than 3 highlights';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."user_event_participation_prepare"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."user_posts_integrity_guard"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _linked_post_date DATE;
BEGIN
  IF NEW.user_id IS NULL THEN
    RAISE EXCEPTION 'user_id is required';
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'user_id cannot be changed';
  END IF;

  IF TG_OP = 'INSERT'
     OR (
       TG_OP = 'UPDATE'
       AND COALESCE(OLD.deleted, false) = true
       AND COALESCE(NEW.deleted, false) = false
     ) THEN
    PERFORM public._assert_social_account_not_suspended(NEW.user_id);
  END IF;

  IF COALESCE(NEW.moderation_hidden, false) THEN
    IF NEW.moderation_hidden_reason IS NULL
       OR NEW.moderation_hidden_source IS NULL
       OR NEW.moderation_hidden_at IS NULL THEN
      RAISE EXCEPTION 'Moderation-hidden posts require reason, source, and timestamp';
    END IF;
  END IF;

  CASE COALESCE(NEW.post_type, 'daily')
    WHEN 'daily' THEN
      IF NEW.workout_id IS NOT NULL
         OR NEW.activity_id IS NOT NULL
         OR NEW.passport_entry_id IS NOT NULL THEN
        RAISE EXCEPTION 'Daily posts cannot link workouts, activities, or passport entries';
      END IF;

    WHEN 'workout' THEN
      IF NEW.workout_id IS NULL THEN
        RAISE EXCEPTION 'Workout posts require workout_id';
      END IF;
      IF NEW.activity_id IS NOT NULL OR NEW.passport_entry_id IS NOT NULL THEN
        RAISE EXCEPTION 'Workout posts may not link activities or passport entries';
      END IF;

      PERFORM public._assert_owned_workout(NEW.workout_id, NEW.user_id);

      SELECT (w.logged_at AT TIME ZONE 'UTC')::date
        INTO _linked_post_date
        FROM public.workouts w
       WHERE w.id = NEW.workout_id;

      IF NEW.post_date IS DISTINCT FROM _linked_post_date THEN
        RAISE EXCEPTION 'Workout post_date must match the linked workout date';
      END IF;

    WHEN 'activity' THEN
      IF NEW.activity_id IS NULL THEN
        RAISE EXCEPTION 'Activity posts require activity_id';
      END IF;
      IF NEW.workout_id IS NOT NULL OR NEW.passport_entry_id IS NOT NULL THEN
        RAISE EXCEPTION 'Activity posts may not link workouts or passport entries';
      END IF;

      PERFORM public._assert_owned_activity(NEW.activity_id, NEW.user_id);

      SELECT public.health_activity_local_date(ha.user_id, ha.start_time)
        INTO _linked_post_date
        FROM public.health_activities ha
       WHERE ha.id = NEW.activity_id;

      IF NEW.post_date IS DISTINCT FROM _linked_post_date THEN
        RAISE EXCEPTION 'Activity post_date must match the linked activity date';
      END IF;

    WHEN 'passport' THEN
      IF NEW.passport_entry_id IS NULL THEN
        RAISE EXCEPTION 'Passport posts require passport_entry_id';
      END IF;
      IF NEW.workout_id IS NOT NULL OR NEW.activity_id IS NOT NULL THEN
        RAISE EXCEPTION 'Passport posts may not link workouts or activities';
      END IF;

      PERFORM public._assert_owned_passport_entry(NEW.passport_entry_id, NEW.user_id);

      SELECT ei.date
        INTO _linked_post_date
        FROM public.user_event_participations uep
        JOIN public.event_instances ei ON ei.id = uep.event_instance_id
       WHERE uep.id = NEW.passport_entry_id;

      IF NEW.post_date IS DISTINCT FROM _linked_post_date THEN
        RAISE EXCEPTION 'Passport post_date must match the linked event date';
      END IF;

    ELSE
      RAISE EXCEPTION 'Unsupported post_type: %', NEW.post_type;
  END CASE;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."user_posts_integrity_guard"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."validate_dynamic_builder_target_fields"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  v_mode text;
BEGIN
  SELECT mode INTO v_mode
  FROM public.nutrition_goal_plans
  WHERE id = NEW.plan_id;

  IF v_mode IS NULL THEN
    RAISE EXCEPTION 'nutrition_goal_plan not found for plan_id=%', NEW.plan_id;
  END IF;

  IF v_mode = 'builder_dynamic' THEN
    IF NEW.tdee_offset_kcal IS NULL
       OR NEW.protein_multiplier_bw IS NULL
       OR NEW.carb_percentage IS NULL THEN
      RAISE EXCEPTION
        'builder_dynamic targets require tdee_offset_kcal, protein_multiplier_bw, and carb_percentage';
    END IF;
  ELSE
    IF NEW.calorie_target IS NULL
       OR NEW.protein_g IS NULL
       OR NEW.carbs_g IS NULL
       OR NEW.fat_g IS NULL THEN
      RAISE EXCEPTION
        'non-dynamic targets require calorie_target, protein_g, carbs_g, and fat_g';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."validate_dynamic_builder_target_fields"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."validate_exercise_equipment_default_model"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF NEW.default_equipment_model_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
       FROM public.equipment_models em
       WHERE em.id = NEW.default_equipment_model_id
         AND em.is_active = true
     ) THEN
    RAISE EXCEPTION 'Exercise equipment defaults must reference an active equipment model.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."validate_exercise_equipment_default_model"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."validate_template_latest_version"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
declare
  matched_template_id uuid;
begin
  if new.latest_version_id is null then
    return new;
  end if;

  select tv.template_id
  into matched_template_id
  from public.template_versions tv
  where tv.id = new.latest_version_id;

  if matched_template_id is null then
    raise exception 'latest_version_id must reference an existing template version';
  end if;

  if matched_template_id <> new.id then
    raise exception 'latest_version_id must belong to the same template';
  end if;

  return new;
end;
$$;


ALTER FUNCTION "public"."validate_template_latest_version"() OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."arena_session_summaries" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "room_id" "uuid",
    "user_id" "uuid",
    "local_guest_id" "text",
    "started_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "ended_at" timestamp with time zone,
    "duration_seconds" integer DEFAULT 0 NOT NULL,
    "distance_meters" double precision DEFAULT 0 NOT NULL,
    "avg_power_watts" double precision,
    "avg_hr_bpm" double precision,
    "avg_speed_mps" double precision,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "title" "text",
    "activity_type" "text",
    "notes" "text",
    "visibility" "text" DEFAULT 'private'::"text" NOT NULL,
    "deleted_at" timestamp with time zone,
    "hidden_at" timestamp with time zone,
    "is_test_activity" boolean DEFAULT false NOT NULL,
    "edited_at" timestamp with time zone,
    "edit_reason" "text",
    "manual_overrides" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    CONSTRAINT "arena_session_summaries_avg_hr_bpm_check" CHECK ((("avg_hr_bpm" IS NULL) OR ("avg_hr_bpm" >= (0)::double precision))),
    CONSTRAINT "arena_session_summaries_avg_power_watts_check" CHECK ((("avg_power_watts" IS NULL) OR ("avg_power_watts" >= (0)::double precision))),
    CONSTRAINT "arena_session_summaries_avg_speed_mps_check" CHECK ((("avg_speed_mps" IS NULL) OR ("avg_speed_mps" >= (0)::double precision))),
    CONSTRAINT "arena_session_summaries_distance_meters_check" CHECK (("distance_meters" >= (0)::double precision)),
    CONSTRAINT "arena_session_summaries_duration_seconds_check" CHECK (("duration_seconds" >= 0)),
    CONSTRAINT "arena_session_summaries_manual_overrides_object_chk" CHECK (("jsonb_typeof"("manual_overrides") = 'object'::"text")),
    CONSTRAINT "arena_session_summaries_visibility_chk" CHECK (("visibility" = ANY (ARRAY['private'::"text", 'unlisted'::"text", 'public'::"text"])))
);


ALTER TABLE "public"."arena_session_summaries" OWNER TO "postgres";


CREATE OR REPLACE VIEW "private"."performance_arena_results_source" WITH ("security_invoker"='false') AS
 SELECT "r"."user_id",
    ("r"."id")::"text" AS "source_id",
    "r"."recorded_at" AS "occurred_at",
        CASE
            WHEN ("lower"(COALESCE("s"."activity_type", ''::"text")) ~~ '%run%'::"text") THEN 'run'::"text"
            WHEN ("lower"(COALESCE("s"."activity_type", ''::"text")) ~~ '%walk%'::"text") THEN 'walk'::"text"
            WHEN ("lower"(COALESCE("s"."activity_type", ''::"text")) ~~ '%bike%'::"text") THEN 'bike'::"text"
            ELSE 'hybrid'::"text"
        END AS "modality",
    GREATEST(COALESCE(("r"."finish_time_ms" / 1000), "s"."duration_seconds", 0), 0) AS "duration_seconds",
    (GREATEST(COALESCE("r"."distance_meters", "s"."distance_meters", (0)::double precision), (0)::double precision))::numeric AS "distance_meters",
    ("s"."avg_hr_bpm")::numeric AS "avg_hr",
    NULL::numeric AS "max_hr",
    (0)::numeric AS "strength_volume_kg",
    0 AS "completed_sets",
    'verified'::"text" AS "evidence_class",
    5 AS "source_rank",
    "concat_ws"(':'::"text", ("r"."user_id")::"text", ("date_trunc"('minute'::"text", "r"."recorded_at"))::"text", ("round"(COALESCE("r"."distance_meters", (0)::double precision)))::"text", (COALESCE(("r"."finish_time_ms" / 1000), 0))::"text") AS "duplicate_key"
   FROM ("public"."arena_event_results" "r"
     LEFT JOIN "public"."arena_session_summaries" "s" ON (("s"."id" = "r"."session_summary_id")))
  WHERE ("r"."status" = 'finished'::"text");


ALTER VIEW "private"."performance_arena_results_source" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."workout_sessions" (
    "id" bigint NOT NULL,
    "planned_workout_id" bigint,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "started_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "completed_at" timestamp with time zone,
    "status" "text" DEFAULT 'in_progress'::"text" NOT NULL,
    "source_template_id" "uuid",
    "source_template_version_id" "uuid",
    "started_from_plan_session_id" bigint,
    "session_type_key" "text" NOT NULL,
    "session_type_label" "text" NOT NULL,
    "start_snapshot" "jsonb" NOT NULL,
    "execution_data" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "summary" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "workout_sessions_completed_at_check" CHECK (((("status" = 'completed'::"text") AND ("completed_at" IS NOT NULL)) OR (("status" = ANY (ARRAY['in_progress'::"text", 'abandoned'::"text"])) AND ("completed_at" IS NULL)))),
    CONSTRAINT "workout_sessions_execution_data_check" CHECK (("jsonb_typeof"("execution_data") = 'object'::"text")),
    CONSTRAINT "workout_sessions_session_type_key_check" CHECK (("char_length"(TRIM(BOTH FROM "session_type_key")) > 0)),
    CONSTRAINT "workout_sessions_session_type_key_matches_snapshot_check" CHECK (("session_type_key" = ("start_snapshot" ->> 'sessionTypeKey'::"text"))),
    CONSTRAINT "workout_sessions_session_type_label_check" CHECK (("char_length"(TRIM(BOTH FROM "session_type_label")) > 0)),
    CONSTRAINT "workout_sessions_session_type_label_matches_snapshot_check" CHECK (("session_type_label" = ("start_snapshot" ->> 'sessionTypeLabel'::"text"))),
    CONSTRAINT "workout_sessions_snapshot_valid_check" CHECK ("public"."session_snapshot_is_valid"("start_snapshot")),
    CONSTRAINT "workout_sessions_source_pair_check" CHECK (((("source_template_id" IS NULL) AND ("source_template_version_id" IS NULL)) OR (("source_template_id" IS NOT NULL) AND ("source_template_version_id" IS NOT NULL)))),
    CONSTRAINT "workout_sessions_source_template_matches_snapshot_check" CHECK ((COALESCE(("source_template_id")::"text", ''::"text") = COALESCE((("start_snapshot" -> 'provenance'::"text") ->> 'sourceTemplateId'::"text"), ''::"text"))),
    CONSTRAINT "workout_sessions_source_template_version_matches_snapshot_check" CHECK ((COALESCE(("source_template_version_id")::"text", ''::"text") = COALESCE((("start_snapshot" -> 'provenance'::"text") ->> 'sourceTemplateVersionId'::"text"), ''::"text"))),
    CONSTRAINT "workout_sessions_status_check" CHECK (("status" = ANY (ARRAY['in_progress'::"text", 'completed'::"text", 'abandoned'::"text"]))),
    CONSTRAINT "workout_sessions_summary_check" CHECK (("jsonb_typeof"("summary") = 'object'::"text"))
);


ALTER TABLE "public"."workout_sessions" OWNER TO "postgres";


CREATE OR REPLACE VIEW "private"."performance_saker_sessions_source" WITH ("security_invoker"='false') AS
 SELECT "user_id",
    ("id")::"text" AS "source_id",
    COALESCE("completed_at", "started_at") AS "occurred_at",
        CASE
            WHEN ("lower"(COALESCE("session_type_key", "session_type_label", ''::"text")) ~~ '%run%'::"text") THEN 'run'::"text"
            WHEN ("lower"(COALESCE("session_type_key", "session_type_label", ''::"text")) ~~ '%strength%'::"text") THEN 'strength'::"text"
            ELSE 'hybrid'::"text"
        END AS "modality",
    GREATEST(COALESCE(("private"."performance_json_numeric"("summary", 'duration_seconds'::"text"))::integer, (EXTRACT(epoch FROM ("completed_at" - "started_at")))::integer, 0), 0) AS "duration_seconds",
    GREATEST(COALESCE("private"."performance_json_numeric"("summary", 'distance_meters'::"text"), (0)::numeric), (0)::numeric) AS "distance_meters",
    "private"."performance_json_numeric"("summary", 'avg_hr_bpm'::"text") AS "avg_hr",
    "private"."performance_json_numeric"("summary", 'max_hr_bpm'::"text") AS "max_hr",
    GREATEST(COALESCE("private"."performance_json_numeric"("summary", 'strength_volume_kg'::"text"), (0)::numeric), (0)::numeric) AS "strength_volume_kg",
    GREATEST(COALESCE(("private"."performance_json_numeric"("summary", 'completed_sets'::"text"))::integer, 0), 0) AS "completed_sets",
    'saker_recorded'::"text" AS "evidence_class",
    3 AS "source_rank",
    "concat_ws"(':'::"text", ("user_id")::"text", ("date_trunc"('minute'::"text", COALESCE("completed_at", "started_at")))::"text", (COALESCE("private"."performance_json_numeric"("summary", 'duration_seconds'::"text"), (0)::numeric))::"text", (COALESCE("private"."performance_json_numeric"("summary", 'distance_meters'::"text"), (0)::numeric))::"text") AS "duplicate_key"
   FROM "public"."workout_sessions" "ws"
  WHERE ("status" = 'completed'::"text");


ALTER VIEW "private"."performance_saker_sessions_source" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."activity_performance_exclusions" (
    "id" bigint NOT NULL,
    "user_id" "uuid" NOT NULL,
    "source_type" "text" NOT NULL,
    "source_id" "text" NOT NULL,
    "reason" "text" DEFAULT 'user'::"text" NOT NULL,
    "excluded_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "restored_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "activity_performance_exclusions_check" CHECK ((("restored_at" IS NULL) OR ("restored_at" >= "excluded_at"))),
    CONSTRAINT "activity_performance_exclusions_reason_check" CHECK (("reason" = ANY (ARRAY['user'::"text", 'duplicate'::"text", 'invalid'::"text", 'test'::"text"]))),
    CONSTRAINT "activity_performance_exclusions_source_id_check" CHECK ((("char_length"("source_id") >= 1) AND ("char_length"("source_id") <= 128))),
    CONSTRAINT "activity_performance_exclusions_source_type_check" CHECK (("source_type" = ANY (ARRAY['health_activity'::"text", 'logged_workout'::"text", 'saker_workout'::"text", 'arena_summary'::"text", 'official_arena'::"text"])))
);


ALTER TABLE "public"."activity_performance_exclusions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."exercise_sets" (
    "id" bigint NOT NULL,
    "workout_exercise_id" bigint NOT NULL,
    "set_number" integer DEFAULT 1 NOT NULL,
    "reps" integer DEFAULT 0 NOT NULL,
    "weight_kg" double precision DEFAULT 0 NOT NULL,
    "entered_weight" double precision DEFAULT 0 NOT NULL,
    "entered_unit" "text" DEFAULT 'lb'::"text" NOT NULL,
    "rpe" double precision,
    "is_completed" boolean DEFAULT false NOT NULL,
    "notes" "text" DEFAULT ''::"text" NOT NULL,
    "set_type" "text",
    "logged_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "time_seconds" integer,
    "distance_meters" double precision,
    "calories" double precision,
    "equipment_instance_id" "uuid",
    "equipment_model_id" "uuid",
    "entry_mode" "text",
    "entered_value_kg" numeric,
    "added_total_resistance_kg" numeric,
    "effective_total_resistance_kg" numeric,
    "base_resistance_snapshot_kg" numeric,
    "calculator_version" integer DEFAULT 1 NOT NULL,
    "equipment_snapshot" "jsonb",
    "calculation_snapshot" "jsonb",
    CONSTRAINT "exercise_sets_entered_unit_check" CHECK (("entered_unit" = ANY (ARRAY['lb'::"text", 'kg'::"text"]))),
    CONSTRAINT "exercise_sets_entry_mode_chk" CHECK ((("entry_mode" IS NULL) OR ("entry_mode" = ANY (ARRAY['total_effective'::"text", 'added_total'::"text", 'added_per_side'::"text", 'stack_value'::"text"])))),
    CONSTRAINT "exercise_sets_resistance_nonnegative_chk" CHECK (((("entered_value_kg" IS NULL) OR ("entered_value_kg" >= (0)::numeric)) AND (("added_total_resistance_kg" IS NULL) OR ("added_total_resistance_kg" >= (0)::numeric)) AND (("effective_total_resistance_kg" IS NULL) OR ("effective_total_resistance_kg" >= (0)::numeric)) AND (("base_resistance_snapshot_kg" IS NULL) OR ("base_resistance_snapshot_kg" >= (0)::numeric))))
);


ALTER TABLE "public"."exercise_sets" OWNER TO "postgres";


COMMENT ON COLUMN "public"."exercise_sets"."weight_kg" IS 'Normalized kg for analytics.';



COMMENT ON COLUMN "public"."exercise_sets"."entered_weight" IS 'Exact user input for UI (e.g., 225).';



COMMENT ON COLUMN "public"."exercise_sets"."entered_unit" IS 'Unit the user typed (lb/kg).';



COMMENT ON COLUMN "public"."exercise_sets"."logged_at" IS 'Set to parent workout logged_at when saving for per-set timeline queries.';



COMMENT ON COLUMN "public"."exercise_sets"."time_seconds" IS 'Duration in seconds for timed exercises (planks, cardio).';



COMMENT ON COLUMN "public"."exercise_sets"."distance_meters" IS 'Distance in meters for cardio exercises.';



COMMENT ON COLUMN "public"."exercise_sets"."calories" IS 'Calories burned for cardio exercises.';



COMMENT ON COLUMN "public"."exercise_sets"."effective_total_resistance_kg" IS 'Canonical normalized resistance for resistance-aware analytics. weight_kg remains a compatibility mirror for new resistance-aware saves.';



COMMENT ON COLUMN "public"."exercise_sets"."equipment_snapshot" IS 'Immutable label/family/model/loading context used when the set was saved.';



COMMENT ON COLUMN "public"."exercise_sets"."calculation_snapshot" IS 'Immutable calculator input/output metadata used when the set was saved.';



CREATE TABLE IF NOT EXISTS "public"."health_activities" (
    "id" bigint NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "external_id" "text",
    "activity_type" "text" DEFAULT 'other'::"text" NOT NULL,
    "name" "text" DEFAULT 'Activity'::"text" NOT NULL,
    "start_time" timestamp with time zone NOT NULL,
    "duration_seconds" integer DEFAULT 0,
    "distance_m" double precision DEFAULT 0,
    "calories" integer DEFAULT 0,
    "avg_hr" integer,
    "max_hr" integer,
    "source" "text" DEFAULT 'health_connect'::"text",
    "logged_at" timestamp with time zone DEFAULT "now"(),
    "fit_file_hash" "text",
    "hr_zone_data" "jsonb",
    "summary" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "manual_overrides" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "health_activities_summary_object_check" CHECK ((("jsonb_typeof"("summary") = 'object'::"text") AND ("jsonb_typeof"("manual_overrides") = 'object'::"text")))
);


ALTER TABLE "public"."health_activities" OWNER TO "postgres";


COMMENT ON COLUMN "public"."health_activities"."fit_file_hash" IS 'SHA-256 hex digest of the raw .FIT file bytes. Used by the desktop app to prevent duplicate uploads.';



COMMENT ON COLUMN "public"."health_activities"."hr_zone_data" IS 'Stored heart-rate zone snapshot for this activity. Not recomputed when profile max heart rate changes.';



COMMENT ON COLUMN "public"."health_activities"."summary" IS 'Stable JSON backup for synced activity metrics, including avg_hr_bpm and max_hr_bpm heart-rate fallbacks.';



COMMENT ON COLUMN "public"."health_activities"."manual_overrides" IS 'Website-managed JSON overrides for user-edited health activity fields.';



CREATE TABLE IF NOT EXISTS "public"."workout_exercises" (
    "id" bigint NOT NULL,
    "workout_id" bigint NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "exercise_id" "uuid",
    "user_exercise_id" "uuid",
    "order_index" integer DEFAULT 0 NOT NULL,
    "notes" "text" DEFAULT ''::"text" NOT NULL,
    "equipment_brand_id" smallint,
    CONSTRAINT "exactly_one_exercise" CHECK ((("exercise_id" IS NOT NULL) <> ("user_exercise_id" IS NOT NULL)))
);


ALTER TABLE "public"."workout_exercises" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."workouts" (
    "id" bigint NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "name" "text" NOT NULL,
    "workout_date" "date",
    "duration_seconds" integer DEFAULT 0 NOT NULL,
    "notes" "text" DEFAULT ''::"text" NOT NULL,
    "logged_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "average_hr" integer,
    "max_hr" integer,
    "external_source" "text" DEFAULT 'manual'::"text" NOT NULL,
    "external_id" "text",
    "external_fingerprint" "text",
    "planned_workout_id" bigint,
    "completion_status" "text" DEFAULT 'active'::"text" NOT NULL,
    "metrics_sync_state" "text" DEFAULT 'pending'::"text" NOT NULL,
    "hr_sample_count" integer DEFAULT 0 NOT NULL,
    "hr_source" "text",
    "hr_source_id" "text",
    "hr_source_name" "text",
    "hr_source_metadata" "jsonb",
    "hr_last_reconcile_at" timestamp with time zone,
    CONSTRAINT "workouts_completion_status_chk" CHECK (("completion_status" = ANY (ARRAY['active'::"text", 'completed_pending_metrics'::"text", 'finalized'::"text"]))),
    CONSTRAINT "workouts_metrics_sync_state_chk" CHECK (("metrics_sync_state" = ANY (ARRAY['pending'::"text", 'partial'::"text", 'complete'::"text", 'unavailable'::"text", 'disabled'::"text"])))
);


ALTER TABLE "public"."workouts" OWNER TO "postgres";


COMMENT ON COLUMN "public"."workouts"."workout_date" IS 'Optional label only. Do not use as timeline key.';



COMMENT ON COLUMN "public"."workouts"."logged_at" IS 'Primary timeline key for workouts.';



COMMENT ON COLUMN "public"."workouts"."average_hr" IS 'Average heart rate for the workout session (bpm).';



COMMENT ON COLUMN "public"."workouts"."max_hr" IS 'Maximum heart rate for the workout session (bpm).';



COMMENT ON COLUMN "public"."workouts"."planned_workout_id" IS 'Authoritative link back to the planned_workouts row this saved workout came from.';



CREATE OR REPLACE VIEW "private"."performance_activity_canonical" WITH ("security_invoker"='false') AS
 WITH "strength_sets" AS (
         SELECT "we"."workout_id",
            "count"(*) FILTER (WHERE "es"."is_completed") AS "completed_sets",
            COALESCE("sum"((GREATEST(COALESCE(("private"."performance_json_numeric"("to_jsonb"("es".*), 'effective_total_resistance_kg'::"text"))::double precision, "es"."weight_kg", (0)::double precision), (0)::double precision) * (GREATEST(COALESCE("es"."reps", 0), 0))::double precision)) FILTER (WHERE "es"."is_completed"), (0)::double precision) AS "strength_volume_kg"
           FROM ("public"."workout_exercises" "we"
             JOIN "public"."exercise_sets" "es" ON (("es"."workout_exercise_id" = "we"."id")))
          GROUP BY "we"."workout_id"
        ), "candidates" AS (
         SELECT "a"."user_id",
            'official_arena'::"text" AS "source_type",
            "a"."source_id",
            "a"."occurred_at",
            "a"."modality",
            "a"."duration_seconds",
            "a"."distance_meters",
            "a"."avg_hr",
            "a"."max_hr",
            "a"."strength_volume_kg",
            "a"."completed_sets",
            "a"."evidence_class",
            "a"."source_rank",
            "a"."duplicate_key"
           FROM "private"."performance_arena_results_source" "a"
        UNION ALL
         SELECT "h"."user_id",
            'health_activity'::"text",
            ("h"."id")::"text" AS "id",
            "h"."start_time",
                CASE
                    WHEN ("lower"(COALESCE("h"."activity_type", "h"."name", ''::"text")) ~~ '%run%'::"text") THEN 'run'::"text"
                    WHEN ("lower"(COALESCE("h"."activity_type", "h"."name", ''::"text")) ~~ '%walk%'::"text") THEN 'walk'::"text"
                    WHEN ("lower"(COALESCE("h"."activity_type", "h"."name", ''::"text")) ~~ '%bike%'::"text") THEN 'bike'::"text"
                    WHEN ("lower"(COALESCE("h"."activity_type", "h"."name", ''::"text")) ~~ '%strength%'::"text") THEN 'strength'::"text"
                    ELSE 'other'::"text"
                END AS "case",
            GREATEST(COALESCE("h"."duration_seconds", 0), 0) AS "greatest",
            (GREATEST(COALESCE("h"."distance_m", (0)::double precision), (0)::double precision))::numeric AS "greatest",
            ("h"."avg_hr")::numeric AS "avg_hr",
            ("h"."max_hr")::numeric AS "max_hr",
            (0)::numeric AS "numeric",
            0,
                CASE
                    WHEN (COALESCE("h"."manual_overrides", '{}'::"jsonb") <> '{}'::"jsonb") THEN 'edited'::"text"
                    WHEN ("lower"(COALESCE("h"."source", 'manual'::"text")) = ANY (ARRAY['manual'::"text", 'user'::"text"])) THEN 'manual'::"text"
                    ELSE 'device'::"text"
                END AS "case",
                CASE
                    WHEN ("lower"(COALESCE("h"."source", 'manual'::"text")) = ANY (ARRAY['manual'::"text", 'user'::"text"])) THEN 1
                    WHEN (COALESCE("h"."manual_overrides", '{}'::"jsonb") <> '{}'::"jsonb") THEN 2
                    ELSE 4
                END AS "case",
            COALESCE(NULLIF("h"."fit_file_hash", ''::"text"), "concat_ws"(':'::"text", ("h"."user_id")::"text", ("date_trunc"('minute'::"text", "h"."start_time"))::"text", ("round"(COALESCE("h"."distance_m", (0)::double precision)))::"text", (COALESCE("h"."duration_seconds", 0))::"text")) AS "coalesce"
           FROM "public"."health_activities" "h"
        UNION ALL
         SELECT "w"."user_id",
            'logged_workout'::"text",
            ("w"."id")::"text" AS "id",
            "w"."logged_at",
            'strength'::"text",
            GREATEST(COALESCE("w"."duration_seconds", 0), 0) AS "greatest",
            (0)::numeric AS "numeric",
            ("w"."average_hr")::numeric AS "average_hr",
            ("w"."max_hr")::numeric AS "max_hr",
            COALESCE("ss"."strength_volume_kg", (0)::double precision) AS "coalesce",
            (COALESCE("ss"."completed_sets", (0)::bigint))::integer AS "coalesce",
                CASE
                    WHEN ("lower"(COALESCE("w"."external_source", 'manual'::"text")) = ANY (ARRAY['manual'::"text", 'user'::"text"])) THEN 'manual'::"text"
                    WHEN ("lower"(COALESCE("w"."external_source", ''::"text")) = ANY (ARRAY['saker'::"text", 'saker_recorded'::"text"])) THEN 'saker_recorded'::"text"
                    ELSE 'device'::"text"
                END AS "case",
                CASE
                    WHEN ("lower"(COALESCE("w"."external_source", 'manual'::"text")) = ANY (ARRAY['manual'::"text", 'user'::"text"])) THEN 1
                    WHEN ("lower"(COALESCE("w"."external_source", ''::"text")) = ANY (ARRAY['saker'::"text", 'saker_recorded'::"text"])) THEN 3
                    ELSE 4
                END AS "case",
            COALESCE(NULLIF("w"."external_fingerprint", ''::"text"), "concat_ws"(':'::"text", ("w"."user_id")::"text", ("date_trunc"('minute'::"text", "w"."logged_at"))::"text", (COALESCE("w"."duration_seconds", 0))::"text", ("round"(COALESCE("ss"."strength_volume_kg", (0)::double precision)))::"text")) AS "coalesce"
           FROM ("public"."workouts" "w"
             LEFT JOIN "strength_sets" "ss" ON (("ss"."workout_id" = "w"."id")))
          WHERE ("w"."completion_status" = ANY (ARRAY['completed_pending_metrics'::"text", 'finalized'::"text"]))
        UNION ALL
         SELECT "ws"."user_id",
            'saker_workout'::"text",
            "ws"."source_id",
            "ws"."occurred_at",
            "ws"."modality",
            "ws"."duration_seconds",
            "ws"."distance_meters",
            "ws"."avg_hr",
            "ws"."max_hr",
            "ws"."strength_volume_kg",
            "ws"."completed_sets",
            "ws"."evidence_class",
            "ws"."source_rank",
            "ws"."duplicate_key"
           FROM "private"."performance_saker_sessions_source" "ws"
        UNION ALL
         SELECT "s"."user_id",
            'arena_summary'::"text",
            ("s"."id")::"text" AS "id",
            COALESCE("s"."ended_at", "s"."started_at") AS "coalesce",
                CASE
                    WHEN ("lower"(COALESCE("s"."activity_type", ''::"text")) ~~ '%run%'::"text") THEN 'run'::"text"
                    WHEN ("lower"(COALESCE("s"."activity_type", ''::"text")) ~~ '%walk%'::"text") THEN 'walk'::"text"
                    WHEN ("lower"(COALESCE("s"."activity_type", ''::"text")) ~~ '%bike%'::"text") THEN 'bike'::"text"
                    ELSE 'hybrid'::"text"
                END AS "case",
            GREATEST(COALESCE("s"."duration_seconds", 0), 0) AS "greatest",
            (GREATEST(COALESCE("s"."distance_meters", (0)::double precision), (0)::double precision))::numeric AS "greatest",
            ("s"."avg_hr_bpm")::numeric AS "avg_hr_bpm",
            NULL::numeric AS "numeric",
            (0)::numeric AS "numeric",
            0,
                CASE
                    WHEN ("s"."edited_at" IS NULL) THEN 'saker_recorded'::"text"
                    ELSE 'edited'::"text"
                END AS "case",
                CASE
                    WHEN ("s"."edited_at" IS NULL) THEN 3
                    ELSE 2
                END AS "case",
            "concat_ws"(':'::"text", ("s"."user_id")::"text", ("date_trunc"('minute'::"text", COALESCE("s"."ended_at", "s"."started_at")))::"text", ("round"(COALESCE("s"."distance_meters", (0)::double precision)))::"text", (COALESCE("s"."duration_seconds", 0))::"text") AS "concat_ws"
           FROM "public"."arena_session_summaries" "s"
          WHERE (("s"."user_id" IS NOT NULL) AND ("s"."deleted_at" IS NULL) AND ("s"."hidden_at" IS NULL) AND (NOT "s"."is_test_activity"))
        ), "eligible" AS (
         SELECT "c"."user_id",
            "c"."source_type",
            "c"."source_id",
            "c"."occurred_at",
            "c"."modality",
            "c"."duration_seconds",
            "c"."distance_meters",
            "c"."avg_hr",
            "c"."max_hr",
            "c"."strength_volume_kg",
            "c"."completed_sets",
            "c"."evidence_class",
            "c"."source_rank",
            "c"."duplicate_key"
           FROM "candidates" "c"
          WHERE (("c"."user_id" IS NOT NULL) AND ("c"."occurred_at" IS NOT NULL) AND (NOT (EXISTS ( SELECT 1
                   FROM "public"."activity_performance_exclusions" "x"
                  WHERE (("x"."user_id" = "c"."user_id") AND ("x"."source_type" = "c"."source_type") AND ("x"."source_id" = "c"."source_id") AND ("x"."restored_at" IS NULL))))))
        ), "ranked" AS (
         SELECT "e"."user_id",
            "e"."source_type",
            "e"."source_id",
            "e"."occurred_at",
            "e"."modality",
            "e"."duration_seconds",
            "e"."distance_meters",
            "e"."avg_hr",
            "e"."max_hr",
            "e"."strength_volume_kg",
            "e"."completed_sets",
            "e"."evidence_class",
            "e"."source_rank",
            "e"."duplicate_key",
            "row_number"() OVER (PARTITION BY "e"."user_id", "e"."duplicate_key" ORDER BY "e"."source_rank" DESC, "e"."occurred_at" DESC, "e"."source_id") AS "duplicate_rank"
           FROM "eligible" "e"
        )
 SELECT "user_id",
    "source_type",
    "source_id",
    "occurred_at",
    ("occurred_at")::"date" AS "activity_date",
    "modality",
    "duration_seconds",
    "distance_meters",
    "avg_hr",
    "max_hr",
    "strength_volume_kg",
    "completed_sets",
    "evidence_class",
    "source_rank"
   FROM "ranked"
  WHERE ("duplicate_rank" = 1);


ALTER VIEW "private"."performance_activity_canonical" OWNER TO "postgres";


COMMENT ON VIEW "private"."performance_activity_canonical" IS 'Private precedence-resolved analytics stream. Official > device > Saker-recorded > edited > manual.';



CREATE TABLE IF NOT EXISTS "private"."performance_recompute_queue" (
    "user_id" "uuid" NOT NULL,
    "requested_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "reasons" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "attempts" integer DEFAULT 0 NOT NULL,
    "last_attempt_at" timestamp with time zone,
    "last_error" "text"
);


ALTER TABLE "private"."performance_recompute_queue" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "private"."performance_scoring_versions" (
    "version_key" "text" NOT NULL,
    "algorithm_version" integer NOT NULL,
    "benchmark_config" "jsonb" NOT NULL,
    "config_hash" "text" NOT NULL,
    "approved_at" timestamp with time zone,
    "approved_by" "uuid",
    "is_active" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "performance_scoring_versions_algorithm_version_check" CHECK (("algorithm_version" > 0)),
    CONSTRAINT "performance_scoring_versions_benchmark_config_check" CHECK (("jsonb_typeof"("benchmark_config") = 'object'::"text")),
    CONSTRAINT "performance_scoring_versions_check" CHECK (((NOT "is_active") OR ("approved_at" IS NOT NULL))),
    CONSTRAINT "performance_scoring_versions_config_hash_check" CHECK (("config_hash" ~ '^[0-9a-f]{64}$'::"text"))
);


ALTER TABLE "private"."performance_scoring_versions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."account_deletion_requests" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "requested_via" "text" NOT NULL,
    "status" "text" NOT NULL,
    "failure_reason" "text",
    "idempotency_key" "text",
    "attempt_count" integer DEFAULT 1 NOT NULL,
    "request_metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "result_summary" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "completed_at" timestamp with time zone,
    CONSTRAINT "account_deletion_requests_attempt_count_check" CHECK (("attempt_count" >= 1)),
    CONSTRAINT "account_deletion_requests_status_check" CHECK (("status" = ANY (ARRAY['in_progress'::"text", 'failed'::"text", 'completed'::"text"]))),
    CONSTRAINT "chk_account_deletion_requests_request_metadata_object" CHECK (("jsonb_typeof"("request_metadata") = 'object'::"text")),
    CONSTRAINT "chk_account_deletion_requests_requested_via_len" CHECK ((("char_length"("btrim"("requested_via")) >= 1) AND ("char_length"("btrim"("requested_via")) <= 64))),
    CONSTRAINT "chk_account_deletion_requests_result_summary_object" CHECK (("jsonb_typeof"("result_summary") = 'object'::"text"))
);


ALTER TABLE "public"."account_deletion_requests" OWNER TO "postgres";


COMMENT ON TABLE "public"."account_deletion_requests" IS 'Batch 2 deletion control-plane. One durable row per user tracks in-progress, failed, and completed account deletion attempts for idempotency and audit.';



CREATE TABLE IF NOT EXISTS "public"."activity_performance_efforts" (
    "id" bigint NOT NULL,
    "user_id" "uuid" NOT NULL,
    "source_type" "text" NOT NULL,
    "source_id" "text" NOT NULL,
    "effort_key" "text" NOT NULL,
    "discipline" "text" NOT NULL,
    "distance_meters" numeric,
    "duration_seconds" integer,
    "raw_value" numeric NOT NULL,
    "unit" "text" NOT NULL,
    "evidence_class" "text" NOT NULL,
    "achieved_at" timestamp with time zone NOT NULL,
    "scoring_version" "text" NOT NULL,
    "calculated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "activity_performance_efforts_discipline_check" CHECK (("discipline" = ANY (ARRAY['run'::"text", 'strength'::"text", 'hybrid'::"text"]))),
    CONSTRAINT "activity_performance_efforts_distance_meters_check" CHECK ((("distance_meters" IS NULL) OR ("distance_meters" > (0)::numeric))),
    CONSTRAINT "activity_performance_efforts_duration_seconds_check" CHECK ((("duration_seconds" IS NULL) OR ("duration_seconds" > 0))),
    CONSTRAINT "activity_performance_efforts_evidence_class_check" CHECK (("evidence_class" = ANY (ARRAY['verified'::"text", 'device'::"text", 'saker_recorded'::"text", 'manual'::"text", 'edited'::"text"])))
);


ALTER TABLE "public"."activity_performance_efforts" OWNER TO "postgres";


ALTER TABLE "public"."activity_performance_efforts" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."activity_performance_efforts_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



ALTER TABLE "public"."activity_performance_exclusions" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."activity_performance_exclusions_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."admin_audit_logs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "admin_user_id" "uuid" NOT NULL,
    "action" "text" NOT NULL,
    "target_table" "text" NOT NULL,
    "target_id" "text" NOT NULL,
    "payload" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."admin_audit_logs" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."arena_event_entries" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "event_id" "uuid" NOT NULL,
    "wave_id" "uuid",
    "room_id" "uuid",
    "participant_id" "uuid",
    "user_id" "uuid" NOT NULL,
    "local_guest_id" "text",
    "display_name" "text" NOT NULL,
    "entry_role" "text" DEFAULT 'participant'::"text" NOT NULL,
    "device_role" "text" DEFAULT 'bike'::"text" NOT NULL,
    "status" "text" DEFAULT 'registered'::"text" NOT NULL,
    "is_unranked" boolean DEFAULT false NOT NULL,
    "joined_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "left_at" timestamp with time zone,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "participant_role" "text" DEFAULT 'participant'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "arena_event_entries_device_role_check" CHECK (("device_role" = ANY (ARRAY['bike'::"text", 'treadmill'::"text", 'spectator'::"text"]))),
    CONSTRAINT "arena_event_entries_device_role_chk" CHECK (("device_role" = ANY (ARRAY['bike'::"text", 'treadmill'::"text", 'spectator'::"text"]))),
    CONSTRAINT "arena_event_entries_display_name_chk" CHECK ((("char_length"("btrim"("display_name")) >= 1) AND ("char_length"("btrim"("display_name")) <= 80))),
    CONSTRAINT "arena_event_entries_metadata_object_chk" CHECK (("jsonb_typeof"("metadata") = 'object'::"text")),
    CONSTRAINT "arena_event_entries_participant_role_check" CHECK (("participant_role" = ANY (ARRAY['participant'::"text", 'spectator'::"text"]))),
    CONSTRAINT "arena_event_entries_role_chk" CHECK (("entry_role" = ANY (ARRAY['participant'::"text", 'spectator'::"text"]))),
    CONSTRAINT "arena_event_entries_spectator_role_chk" CHECK (((("entry_role" = 'spectator'::"text") AND ("device_role" = 'spectator'::"text")) OR ("entry_role" = 'participant'::"text"))),
    CONSTRAINT "arena_event_entries_status_check" CHECK (("status" = ANY (ARRAY['registered'::"text", 'staging'::"text", 'active'::"text", 'finished'::"text", 'dnf'::"text", 'disconnected'::"text", 'left'::"text", 'cancelled'::"text"]))),
    CONSTRAINT "arena_event_entries_status_chk" CHECK (("status" = ANY (ARRAY['registered'::"text", 'staging'::"text", 'active'::"text", 'finished'::"text", 'dnf'::"text", 'disconnected'::"text", 'left'::"text", 'cancelled'::"text"])))
);


ALTER TABLE "public"."arena_event_entries" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."arena_event_host_grants" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "granted_by_user_id" "uuid",
    "can_create_events" boolean DEFAULT true NOT NULL,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "arena_event_host_grants_metadata_object_chk" CHECK (("jsonb_typeof"("metadata") = 'object'::"text"))
);


ALTER TABLE "public"."arena_event_host_grants" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."arena_events" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "owner_user_id" "uuid" NOT NULL,
    "title" "text" NOT NULL,
    "description" "text",
    "world_id" "text" NOT NULL,
    "route_projection" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "scheduled_start_at" timestamp with time zone NOT NULL,
    "registration_open_at" timestamp with time zone,
    "lobby_open_at" timestamp with time zone,
    "visibility" "text" DEFAULT 'private'::"text" NOT NULL,
    "supported_device_roles" "text"[] DEFAULT ARRAY['bike'::"text", 'treadmill'::"text", 'spectator'::"text"] NOT NULL,
    "max_participants" integer,
    "max_spectators" integer DEFAULT 25 NOT NULL,
    "status" "text" DEFAULT 'draft'::"text" NOT NULL,
    "invite_code" "text",
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_by_user_id" "uuid",
    "is_official" boolean DEFAULT true NOT NULL,
    "distance_meters" integer,
    "target_duration_seconds" integer,
    "max_active_participants" integer DEFAULT 50 NOT NULL,
    CONSTRAINT "arena_events_capacity_check" CHECK (((("max_active_participants" >= 1) AND ("max_active_participants" <= 10000)) AND (("max_spectators" >= 0) AND ("max_spectators" <= 100000)))),
    CONSTRAINT "arena_events_capacity_chk" CHECK (((("max_participants" IS NULL) OR ("max_participants" > 0)) AND (("max_spectators" IS NULL) OR ("max_spectators" >= 0)))),
    CONSTRAINT "arena_events_description_chk" CHECK ((("description" IS NULL) OR ("char_length"("description") <= 2000))),
    CONSTRAINT "arena_events_distance_check" CHECK ((("distance_meters" IS NULL) OR (("distance_meters" >= 1) AND ("distance_meters" <= 1000000)))),
    CONSTRAINT "arena_events_duration_check" CHECK ((("target_duration_seconds" IS NULL) OR (("target_duration_seconds" >= 1) AND ("target_duration_seconds" <= 604800)))),
    CONSTRAINT "arena_events_invite_code_chk" CHECK ((("invite_code" IS NULL) OR (("invite_code" = "upper"("invite_code")) AND ("invite_code" ~ '^[A-Z0-9]{6,16}$'::"text")))),
    CONSTRAINT "arena_events_lobby_before_start_check" CHECK ((("lobby_open_at" IS NULL) OR ("lobby_open_at" <= "scheduled_start_at"))),
    CONSTRAINT "arena_events_metadata_object_chk" CHECK (("jsonb_typeof"("metadata") = 'object'::"text")),
    CONSTRAINT "arena_events_official_check" CHECK (("is_official" IS TRUE)),
    CONSTRAINT "arena_events_registration_before_start_check" CHECK ((("registration_open_at" IS NULL) OR ("registration_open_at" <= "scheduled_start_at"))),
    CONSTRAINT "arena_events_route_projection_object_check" CHECK (("jsonb_typeof"("route_projection") = 'object'::"text")),
    CONSTRAINT "arena_events_route_projection_object_chk" CHECK (("jsonb_typeof"("route_projection") = 'object'::"text")),
    CONSTRAINT "arena_events_status_check" CHECK (("status" = ANY (ARRAY['draft'::"text", 'scheduled'::"text", 'registration_open'::"text", 'lobby_open'::"text", 'staging'::"text", 'active'::"text", 'finishing'::"text", 'results'::"text", 'closed'::"text", 'cancelled'::"text"]))),
    CONSTRAINT "arena_events_status_chk" CHECK (("status" = ANY (ARRAY['scheduled'::"text", 'registration_open'::"text", 'lobby_open'::"text", 'staging'::"text", 'countdown'::"text", 'active'::"text", 'finishing'::"text", 'results'::"text", 'closed'::"text", 'cancelled'::"text"]))),
    CONSTRAINT "arena_events_supported_device_roles_check" CHECK ((("array_length"("supported_device_roles", 1) >= 1) AND ("supported_device_roles" <@ ARRAY['bike'::"text", 'treadmill'::"text", 'spectator'::"text"]))),
    CONSTRAINT "arena_events_supported_roles_chk" CHECK ((("array_length"("supported_device_roles", 1) > 0) AND ("supported_device_roles" <@ ARRAY['bike'::"text", 'treadmill'::"text", 'spectator'::"text"]))),
    CONSTRAINT "arena_events_title_chk" CHECK ((("char_length"("btrim"("title")) >= 1) AND ("char_length"("btrim"("title")) <= 120))),
    CONSTRAINT "arena_events_visibility_check" CHECK (("visibility" = ANY (ARRAY['private'::"text", 'invite_code'::"text", 'friends'::"text", 'public_listed'::"text"]))),
    CONSTRAINT "arena_events_visibility_chk" CHECK (("visibility" = ANY (ARRAY['private'::"text", 'invite_code'::"text", 'friends'::"text", 'public_listed'::"text"]))),
    CONSTRAINT "arena_events_world_id_check" CHECK (("world_id" = ANY (ARRAY['saker_city_loop'::"text", 'saker_coastal_circuit'::"text"]))),
    CONSTRAINT "arena_events_world_id_chk" CHECK (("world_id" ~ '^[a-z0-9_]{3,80}$'::"text"))
);


ALTER TABLE "public"."arena_events" OWNER TO "postgres";


COMMENT ON TABLE "public"."arena_events" IS 'Canonical v1 official Arena event metadata managed by Saker Website ops. route_projection is the source of truth for official distance, duration, and finish behavior.';



CREATE TABLE IF NOT EXISTS "public"."arena_room_participants" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "room_id" "uuid" NOT NULL,
    "user_id" "uuid",
    "local_guest_id" "text",
    "display_name" "text" NOT NULL,
    "role" "text" DEFAULT 'participant'::"text" NOT NULL,
    "device_role" "text" DEFAULT 'spectator'::"text" NOT NULL,
    "joined_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "left_at" timestamp with time zone,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "connection_status" "text" DEFAULT 'active'::"text" NOT NULL,
    "last_seen_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "resume_expires_at" timestamp with time zone,
    CONSTRAINT "arena_room_participants_connected_identity_check" CHECK ((("connection_status" = 'left'::"text") OR ("user_id" IS NOT NULL) OR ("local_guest_id" IS NOT NULL))),
    CONSTRAINT "arena_room_participants_connection_status_check" CHECK (("connection_status" = ANY (ARRAY['active'::"text", 'resumable'::"text", 'left'::"text"]))),
    CONSTRAINT "arena_room_participants_device_role_check" CHECK (("device_role" = ANY (ARRAY['bike'::"text", 'treadmill'::"text", 'none'::"text"]))),
    CONSTRAINT "arena_room_participants_role_check" CHECK (("role" = ANY (ARRAY['host'::"text", 'participant'::"text", 'spectator'::"text"])))
);


ALTER TABLE "public"."arena_room_participants" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."arena_rooms" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "owner_user_id" "uuid",
    "room_code" "text" NOT NULL,
    "name" "text" NOT NULL,
    "visibility" "text" DEFAULT 'unlisted'::"text" NOT NULL,
    "status" "text" DEFAULT 'active'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "ended_at" timestamp with time zone,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "world_id" "text" DEFAULT 'saker_city_loop'::"text" NOT NULL,
    "room_mode" "text" DEFAULT 'private_room'::"text" NOT NULL,
    "host_participant_id" "uuid",
    CONSTRAINT "arena_rooms_room_code_check" CHECK (("room_code" = "upper"("room_code"))),
    CONSTRAINT "arena_rooms_room_code_check1" CHECK (("room_code" ~ '^[A-Z0-9]{4,12}$'::"text")),
    CONSTRAINT "arena_rooms_room_mode_check" CHECK (("room_mode" = ANY (ARRAY['solo'::"text", 'private_room'::"text", 'public_room'::"text", 'event_preview'::"text"]))),
    CONSTRAINT "arena_rooms_status_check" CHECK (("status" = ANY (ARRAY['draft'::"text", 'lobby_open'::"text", 'staging'::"text", 'countdown_ready'::"text", 'active'::"text", 'cooldown'::"text", 'ended'::"text", 'cancelled'::"text"]))),
    CONSTRAINT "arena_rooms_visibility_check" CHECK (("visibility" = ANY (ARRAY['private'::"text", 'unlisted'::"text", 'public'::"text"]))),
    CONSTRAINT "arena_rooms_world_id_check" CHECK (("world_id" ~ '^[a-z0-9_]{3,80}$'::"text"))
);


ALTER TABLE "public"."arena_rooms" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."arena_worlds" (
    "key" "text" NOT NULL,
    "display_name" "text" NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."arena_worlds" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."athlete_attribute_snapshots" (
    "id" bigint NOT NULL,
    "user_id" "uuid" NOT NULL,
    "as_of_date" "date" NOT NULL,
    "scoring_version" "text" NOT NULL,
    "attribute_key" "text" NOT NULL,
    "score" smallint,
    "delta_90d" smallint,
    "confidence" "text" NOT NULL,
    "strongest_area" "text",
    "limiter" "text",
    "evidence_count" integer DEFAULT 0 NOT NULL,
    "component_scores" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "calculated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "athlete_attribute_snapshots_attribute_key_check" CHECK (("attribute_key" = ANY (ARRAY['speed'::"text", 'stamina'::"text", 'strength'::"text", 'power'::"text", 'work_capacity'::"text", 'discipline'::"text"]))),
    CONSTRAINT "athlete_attribute_snapshots_check" CHECK (((("confidence" = 'insufficient'::"text") AND ("score" IS NULL)) OR ("confidence" <> 'insufficient'::"text"))),
    CONSTRAINT "athlete_attribute_snapshots_component_scores_check" CHECK (("jsonb_typeof"("component_scores") = 'object'::"text")),
    CONSTRAINT "athlete_attribute_snapshots_confidence_check" CHECK (("confidence" = ANY (ARRAY['insufficient'::"text", 'low'::"text", 'medium'::"text", 'high'::"text"]))),
    CONSTRAINT "athlete_attribute_snapshots_delta_90d_check" CHECK ((("delta_90d" >= '-100'::integer) AND ("delta_90d" <= 100))),
    CONSTRAINT "athlete_attribute_snapshots_score_check" CHECK ((("score" >= 0) AND ("score" <= 100)))
);


ALTER TABLE "public"."athlete_attribute_snapshots" OWNER TO "postgres";


ALTER TABLE "public"."athlete_attribute_snapshots" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."athlete_attribute_snapshots_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."athlete_daily_metrics" (
    "id" bigint NOT NULL,
    "user_id" "uuid" NOT NULL,
    "metric_date" "date" NOT NULL,
    "scoring_version" "text" NOT NULL,
    "run_distance_meters" numeric DEFAULT 0 NOT NULL,
    "run_duration_seconds" integer DEFAULT 0 NOT NULL,
    "zone_two_seconds" integer DEFAULT 0 NOT NULL,
    "strength_volume_kg" numeric DEFAULT 0 NOT NULL,
    "completed_sets" integer DEFAULT 0 NOT NULL,
    "training_duration_seconds" integer DEFAULT 0 NOT NULL,
    "planned_sessions" integer DEFAULT 0 NOT NULL,
    "completed_planned_sessions" integer DEFAULT 0 NOT NULL,
    "planned_recovery_sessions" integer DEFAULT 0 NOT NULL,
    "completed_recovery_sessions" integer DEFAULT 0 NOT NULL,
    "source_count" integer DEFAULT 0 NOT NULL,
    "metric_payload" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "calculated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "athlete_daily_metrics_metric_payload_check" CHECK (("jsonb_typeof"("metric_payload") = 'object'::"text"))
);


ALTER TABLE "public"."athlete_daily_metrics" OWNER TO "postgres";


ALTER TABLE "public"."athlete_daily_metrics" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."athlete_daily_metrics_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."athlete_records" (
    "id" bigint NOT NULL,
    "user_id" "uuid" NOT NULL,
    "scoring_version" "text" NOT NULL,
    "scope" "text" NOT NULL,
    "discipline" "text" NOT NULL,
    "record_key" "text" NOT NULL,
    "label" "text" NOT NULL,
    "raw_value" numeric NOT NULL,
    "display_value" "text" NOT NULL,
    "unit" "text" NOT NULL,
    "achieved_at" timestamp with time zone NOT NULL,
    "evidence_class" "text" NOT NULL,
    "source_type" "text" NOT NULL,
    "source_id" "text" NOT NULL,
    "near_record" boolean DEFAULT false NOT NULL,
    "calculated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "athlete_records_discipline_check" CHECK (("discipline" = ANY (ARRAY['running'::"text", 'strength'::"text", 'hybrid'::"text"]))),
    CONSTRAINT "athlete_records_evidence_class_check" CHECK (("evidence_class" = ANY (ARRAY['verified'::"text", 'device'::"text", 'saker_recorded'::"text", 'manual'::"text", 'edited'::"text"]))),
    CONSTRAINT "athlete_records_scope_check" CHECK (("scope" = ANY (ARRAY['all_time'::"text", 'current_block'::"text", 'recent'::"text"])))
);


ALTER TABLE "public"."athlete_records" OWNER TO "postgres";


ALTER TABLE "public"."athlete_records" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."athlete_records_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."athlete_trial_previews" (
    "id" bigint NOT NULL,
    "user_id" "uuid" NOT NULL,
    "week_start" "date" NOT NULL,
    "template_key" "text" NOT NULL,
    "title" "text" NOT NULL,
    "description" "text" NOT NULL,
    "metric_label" "text" NOT NULL,
    "unit" "text" NOT NULL,
    "baseline_value" numeric,
    "target_value" numeric,
    "current_value" numeric DEFAULT 0 NOT NULL,
    "progress" numeric DEFAULT 0 NOT NULL,
    "status" "text" NOT NULL,
    "contribution_capped" boolean DEFAULT true NOT NULL,
    "scoring_version" "text" NOT NULL,
    "calculated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "athlete_trial_previews_progress_check" CHECK ((("progress" >= (0)::numeric) AND ("progress" <= (1)::numeric))),
    CONSTRAINT "athlete_trial_previews_status_check" CHECK (("status" = ANY (ARRAY['baseline'::"text", 'active'::"text", 'complete'::"text"]))),
    CONSTRAINT "athlete_trial_previews_template_key_check" CHECK (("template_key" = ANY (ARRAY['plan_adherence'::"text", 'aerobic_consistency'::"text", 'weak_pattern_exposure'::"text"])))
);


ALTER TABLE "public"."athlete_trial_previews" OWNER TO "postgres";


ALTER TABLE "public"."athlete_trial_previews" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."athlete_trial_previews_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."banned_words" (
    "id" integer NOT NULL,
    "word" "text" NOT NULL
);


ALTER TABLE "public"."banned_words" OWNER TO "postgres";


ALTER TABLE "public"."banned_words" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."banned_words_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."comment_likes" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "comment_id" "uuid" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."comment_likes" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."content_reports" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "reporter_user_id" "uuid" NOT NULL,
    "target_type" "text" NOT NULL,
    "target_id" "uuid" NOT NULL,
    "target_owner_user_id" "uuid" NOT NULL,
    "reason" "text" NOT NULL,
    "reporter_note" "text",
    "target_preview_snapshot" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "status" "text" DEFAULT 'open'::"text" NOT NULL,
    "reviewer_user_id" "uuid",
    "reviewer_note" "text",
    "resolution_code" "text",
    "resolved_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "chk_content_reports_reporter_note_len" CHECK ((("reporter_note" IS NULL) OR ("char_length"("reporter_note") <= 1000))),
    CONSTRAINT "chk_content_reports_reviewer_note_len" CHECK ((("reviewer_note" IS NULL) OR ("char_length"("reviewer_note") <= 2000))),
    CONSTRAINT "chk_content_reports_snapshot_object" CHECK (("jsonb_typeof"("target_preview_snapshot") = 'object'::"text")),
    CONSTRAINT "content_reports_reason_check" CHECK (("reason" = ANY (ARRAY['spam'::"text", 'harassment'::"text", 'hate'::"text", 'nudity'::"text", 'violence'::"text", 'self_harm'::"text", 'misinformation'::"text", 'impersonation'::"text", 'other'::"text"]))),
    CONSTRAINT "content_reports_status_check" CHECK (("status" = ANY (ARRAY['open'::"text", 'under_review'::"text", 'resolved'::"text"]))),
    CONSTRAINT "content_reports_target_type_check" CHECK (("target_type" = ANY (ARRAY['post'::"text", 'comment'::"text", 'user_profile'::"text"])))
);


ALTER TABLE "public"."content_reports" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."custom_foods" (
    "id" bigint NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "food_name" "text" NOT NULL,
    "calories" double precision DEFAULT 0 NOT NULL,
    "protein_g" double precision DEFAULT 0 NOT NULL,
    "carbs_g" double precision DEFAULT 0 NOT NULL,
    "fat_g" double precision DEFAULT 0 NOT NULL,
    "barcode" "text",
    "brand" "text",
    "serving_size_g" double precision,
    "nutriscore_grade" "text",
    "nova_group" integer,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "serving_description" "text",
    "fiber_g" double precision,
    "sugar_g" double precision,
    "added_sugar_g" double precision,
    "iron_g" double precision,
    "vitamin_d_g" double precision,
    "calcium_g" double precision,
    "magnesium_g" double precision,
    "potassium_g" double precision,
    "vitamin_b12_g" double precision,
    "fat_saturated_g" double precision,
    "fat_trans_monoenoic_g" double precision,
    "cholesterol_g" double precision,
    "sodium_g" double precision,
    CONSTRAINT "chk_cf_brand_len" CHECK ((("brand" IS NULL) OR ("char_length"("brand") <= 50))),
    CONSTRAINT "chk_cf_calories" CHECK ((("calories" >= (0)::double precision) AND ("calories" <= (10000)::double precision))),
    CONSTRAINT "chk_cf_carbs" CHECK ((("carbs_g" >= (0)::double precision) AND ("carbs_g" <= (1000)::double precision))),
    CONSTRAINT "chk_cf_fat" CHECK ((("fat_g" >= (0)::double precision) AND ("fat_g" <= (1000)::double precision))),
    CONSTRAINT "chk_cf_name_len" CHECK ((("char_length"("food_name") > 0) AND ("char_length"("food_name") <= 200))),
    CONSTRAINT "chk_cf_protein" CHECK ((("protein_g" >= (0)::double precision) AND ("protein_g" <= (1000)::double precision)))
);


ALTER TABLE "public"."custom_foods" OWNER TO "postgres";


COMMENT ON TABLE "public"."custom_foods" IS 'User-saved foods (barcode scans, manual entries).';



ALTER TABLE "public"."custom_foods" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."custom_foods_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."equipment_brands" (
    "id" smallint NOT NULL,
    "name" "text" NOT NULL,
    "is_system" boolean DEFAULT false NOT NULL,
    "user_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "equipment_brands_system_check" CHECK (((("is_system" = true) AND ("user_id" IS NULL)) OR (("is_system" = false) AND ("user_id" IS NOT NULL))))
);


ALTER TABLE "public"."equipment_brands" OWNER TO "postgres";


ALTER TABLE "public"."equipment_brands" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."equipment_brands_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."equipment_exercise_links" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "exercise_id" "uuid",
    "user_exercise_id" "uuid",
    "equipment_instance_id" "uuid",
    "equipment_model_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "equipment_exercise_links_equipment_xor_chk" CHECK ((("equipment_instance_id" IS NOT NULL) <> ("equipment_model_id" IS NOT NULL))),
    CONSTRAINT "equipment_exercise_links_exercise_xor_chk" CHECK ((("exercise_id" IS NOT NULL) <> ("user_exercise_id" IS NOT NULL)))
);


ALTER TABLE "public"."equipment_exercise_links" OWNER TO "postgres";


COMMENT ON TABLE "public"."equipment_exercise_links" IS 'Per-user equipment-to-exercise associations used to scope dedicated selectorized and plate-loaded machine pickers. Defaults remain in exercise_equipment_defaults.';



CREATE TABLE IF NOT EXISTS "public"."equipment_instances" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "scope" "text" NOT NULL,
    "gym_id" "uuid",
    "location_id" "uuid",
    "owner_user_id" "uuid",
    "equipment_model_id" "uuid",
    "custom_display_name" "text" NOT NULL,
    "equipment_family" "text" NOT NULL,
    "machine_type" "text",
    "brand_override" "text",
    "model_override" "text",
    "default_entry_mode" "text",
    "loading_style" "text" NOT NULL,
    "sides_count" smallint DEFAULT 0 NOT NULL,
    "base_resistance_kg" numeric,
    "base_resistance_status" "text" DEFAULT 'unknown'::"text" NOT NULL,
    "base_resistance_source" "text",
    "plate_schema" "jsonb",
    "stack_schema" "jsonb",
    "notes" "text",
    "is_active" boolean DEFAULT true NOT NULL,
    "created_by_user_id" "uuid" DEFAULT "auth"."uid"(),
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "equipment_instances_base_status_chk" CHECK (("base_resistance_status" = ANY (ARRAY['unknown'::"text", 'set'::"text", 'confirmed_zero'::"text"]))),
    CONSTRAINT "equipment_instances_base_status_value_chk" CHECK (((("base_resistance_status" = 'set'::"text") AND ("base_resistance_kg" IS NOT NULL)) OR (("base_resistance_status" = 'confirmed_zero'::"text") AND ("base_resistance_kg" = (0)::numeric)) OR (("base_resistance_status" = 'unknown'::"text") AND ("base_resistance_kg" IS NULL)))),
    CONSTRAINT "equipment_instances_entry_mode_chk" CHECK ((("default_entry_mode" IS NULL) OR ("default_entry_mode" = ANY (ARRAY['total_effective'::"text", 'added_total'::"text", 'added_per_side'::"text", 'stack_value'::"text"])))),
    CONSTRAINT "equipment_instances_family_chk" CHECK (("equipment_family" = ANY (ARRAY['barbell'::"text", 'womens_barbell'::"text", 'trap_bar'::"text", 'ez_bar'::"text", 'smith_machine'::"text", 'plate_loaded_machine'::"text", 'selectorized_machine'::"text"]))),
    CONSTRAINT "equipment_instances_loading_style_chk" CHECK (("loading_style" = ANY (ARRAY['total_only'::"text", 'added_total'::"text", 'added_per_side'::"text", 'stack_value'::"text"]))),
    CONSTRAINT "equipment_instances_nonnegative_base_chk" CHECK ((("base_resistance_kg" IS NULL) OR ("base_resistance_kg" >= (0)::numeric))),
    CONSTRAINT "equipment_instances_nonnegative_sides_chk" CHECK (("sides_count" >= 0)),
    CONSTRAINT "equipment_instances_scope_chk" CHECK (("scope" = ANY (ARRAY['user'::"text", 'gym'::"text"]))),
    CONSTRAINT "equipment_instances_scope_owner_chk" CHECK (((("scope" = 'user'::"text") AND ("owner_user_id" IS NOT NULL) AND ("gym_id" IS NULL)) OR (("scope" = 'gym'::"text") AND ("gym_id" IS NOT NULL) AND ("owner_user_id" IS NULL))))
);


ALTER TABLE "public"."equipment_instances" OWNER TO "postgres";


COMMENT ON TABLE "public"."equipment_instances" IS 'Actual equipment records. Phase 1 UI creates/edits only user-scoped instances.';



COMMENT ON COLUMN "public"."equipment_instances"."scope" IS 'Phase 1 supports user and gym in schema. Gym administration is deferred.';



COMMENT ON COLUMN "public"."equipment_instances"."base_resistance_status" IS 'unknown, set, or confirmed_zero. Unknown never blocks total-entry logging.';



CREATE TABLE IF NOT EXISTS "public"."equipment_models" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "equipment_family" "text" NOT NULL,
    "machine_type" "text",
    "brand" "text",
    "model_name" "text",
    "display_name" "text" NOT NULL,
    "default_entry_mode" "text" NOT NULL,
    "loading_style" "text" NOT NULL,
    "sides_count" smallint DEFAULT 0 NOT NULL,
    "default_base_resistance_kg" numeric,
    "base_resistance_status" "text" DEFAULT 'unknown'::"text" NOT NULL,
    "base_resistance_source" "text",
    "default_plate_schema" "jsonb",
    "default_stack_schema" "jsonb",
    "metadata" "jsonb",
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "equipment_models_base_status_chk" CHECK (("base_resistance_status" = ANY (ARRAY['unknown'::"text", 'trusted_default'::"text", 'confirmed_zero'::"text"]))),
    CONSTRAINT "equipment_models_base_status_value_chk" CHECK (((("base_resistance_status" = 'trusted_default'::"text") AND ("default_base_resistance_kg" IS NOT NULL)) OR (("base_resistance_status" = 'confirmed_zero'::"text") AND ("default_base_resistance_kg" = (0)::numeric)) OR (("base_resistance_status" = 'unknown'::"text") AND ("default_base_resistance_kg" IS NULL)))),
    CONSTRAINT "equipment_models_entry_mode_chk" CHECK (("default_entry_mode" = ANY (ARRAY['total_effective'::"text", 'added_total'::"text", 'added_per_side'::"text", 'stack_value'::"text"]))),
    CONSTRAINT "equipment_models_family_chk" CHECK (("equipment_family" = ANY (ARRAY['barbell'::"text", 'womens_barbell'::"text", 'trap_bar'::"text", 'ez_bar'::"text", 'smith_machine'::"text", 'plate_loaded_machine'::"text", 'selectorized_machine'::"text"]))),
    CONSTRAINT "equipment_models_loading_style_chk" CHECK (("loading_style" = ANY (ARRAY['total_only'::"text", 'added_total'::"text", 'added_per_side'::"text", 'stack_value'::"text"]))),
    CONSTRAINT "equipment_models_nonnegative_base_chk" CHECK ((("default_base_resistance_kg" IS NULL) OR ("default_base_resistance_kg" >= (0)::numeric))),
    CONSTRAINT "equipment_models_nonnegative_sides_chk" CHECK (("sides_count" >= 0))
);


ALTER TABLE "public"."equipment_models" OWNER TO "postgres";


COMMENT ON TABLE "public"."equipment_models" IS 'App-owned global equipment catalog templates. Normal users can read but not mutate.';



COMMENT ON COLUMN "public"."equipment_models"."default_base_resistance_kg" IS 'Nullable. Unknown variable equipment intentionally remains null.';



COMMENT ON COLUMN "public"."equipment_models"."default_plate_schema" IS 'JSON shape: unit_system, sidedness, supports_micro_loading, denominations[{label,value,unit,canonical_kg}]. canonical_kg is required for calculations.';



CREATE TABLE IF NOT EXISTS "public"."event_instances" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "official_event_id" "uuid",
    "name" "text" NOT NULL,
    "date" "date" NOT NULL,
    "sport_key" "text" NOT NULL,
    "location_string" "text",
    "created_by_user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "is_unlisted" boolean DEFAULT true NOT NULL,
    "canonical_distance_meters" numeric,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "visibility" "text" DEFAULT 'unlisted'::"text",
    "status" "text" DEFAULT 'draft'::"text",
    "duplicate_of_event_instance_id" "uuid",
    "start_at_utc" timestamp with time zone,
    "timezone_name" "text",
    "latitude" double precision,
    "longitude" double precision,
    CONSTRAINT "chk_event_instances_date_range" CHECK ((("date" >= '1970-01-01'::"date") AND ("date" <= '2100-12-31'::"date"))),
    CONSTRAINT "chk_event_instances_location_length" CHECK ((("location_string" IS NULL) OR ("char_length"("btrim"("location_string")) <= 500))),
    CONSTRAINT "chk_event_instances_name_length" CHECK ((("char_length"("btrim"("name")) >= 1) AND ("char_length"("btrim"("name")) <= 200))),
    CONSTRAINT "event_instances_status_check" CHECK (("status" = ANY (ARRAY['draft'::"text", 'published'::"text", 'archived'::"text"]))),
    CONSTRAINT "event_instances_visibility_check" CHECK (("visibility" = ANY (ARRAY['unlisted'::"text", 'public'::"text"])))
);

ALTER TABLE ONLY "public"."event_instances" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."event_instances" OWNER TO "postgres";


COMMENT ON TABLE "public"."event_instances" IS 'A specific occurrence of an event: either linked to an official_events catalog entry or a user-created custom event. Custom instances are unlisted by default.';



CREATE TABLE IF NOT EXISTS "public"."event_share_tokens" (
    "token" "text" NOT NULL,
    "event_instance_id" "uuid" NOT NULL,
    "created_by_user_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "expires_at" timestamp with time zone,
    "revoked_at" timestamp with time zone,
    CONSTRAINT "event_share_tokens_token_length_check" CHECK (("char_length"("token") >= 32))
);


ALTER TABLE "public"."event_share_tokens" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."exercise_equipment_defaults" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "exercise_id" "uuid",
    "user_exercise_id" "uuid",
    "gym_id" "uuid",
    "location_id" "uuid",
    "default_equipment_instance_id" "uuid",
    "default_equipment_model_id" "uuid",
    "preferred_entry_mode" "text",
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "exercise_equipment_defaults_entry_mode_chk" CHECK ((("preferred_entry_mode" IS NULL) OR ("preferred_entry_mode" = ANY (ARRAY['total_effective'::"text", 'added_total'::"text", 'added_per_side'::"text", 'stack_value'::"text"])))),
    CONSTRAINT "exercise_equipment_defaults_identity_xor_chk" CHECK ((("exercise_id" IS NOT NULL) <> ("user_exercise_id" IS NOT NULL))),
    CONSTRAINT "exercise_equipment_defaults_selection_chk" CHECK ((("default_equipment_instance_id" IS NOT NULL) OR ("default_equipment_model_id" IS NOT NULL) OR ("preferred_entry_mode" IS NOT NULL)))
);


ALTER TABLE "public"."exercise_equipment_defaults" OWNER TO "postgres";


COMMENT ON TABLE "public"."exercise_equipment_defaults" IS 'Per-user exercise equipment preference. Phase 1 context is user + exercise identity; gym/location remain nullable for future use.';



ALTER TABLE "public"."exercise_sets" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."exercise_sets_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."exercises" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "slug" "text" NOT NULL,
    "canonical_name" "text" NOT NULL,
    "variation" "text",
    "position" "text",
    "grip" "text",
    "equipment" "text" NOT NULL,
    "logged_metrics" "text"[] NOT NULL,
    "primary_muscle" "text" NOT NULL,
    "secondary_muscles" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "movement_pattern" "text" NOT NULL,
    "plane_of_motion" "text" NOT NULL,
    "laterality" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "search_aliases" "text"[] DEFAULT ARRAY[]::"text"[] NOT NULL,
    "load_factor" smallint DEFAULT 1 NOT NULL,
    "search_text" "text",
    "search_tsv" "tsvector",
    "archived_at" timestamp with time zone,
    "performance_tags" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    CONSTRAINT "chk_exercises_equipment" CHECK (("equipment" = ANY (ARRAY['Barbell'::"text", 'Dumbbell'::"text", 'Cable'::"text", 'Selectorized Machine'::"text", 'Plate-Loaded Machine'::"text", 'Bodyweight'::"text", 'Kettlebell'::"text", 'Smith Machine'::"text", 'Sandbag'::"text", 'Medicine Ball'::"text", 'Trap Bar'::"text", 'EZ Bar'::"text", 'Bands'::"text", 'Cardio Machine'::"text", 'Other'::"text", 'Plate'::"text", 'Suspension'::"text"]))),
    CONSTRAINT "chk_exercises_grip" CHECK ((("grip" IS NULL) OR ("grip" = ANY (ARRAY['Neutral'::"text", 'Overhand'::"text", 'Underhand'::"text", 'Mixed'::"text"])))),
    CONSTRAINT "chk_exercises_laterality" CHECK (("laterality" = ANY (ARRAY['Bilateral'::"text", 'Unilateral'::"text"]))),
    CONSTRAINT "chk_exercises_load_factor" CHECK (("load_factor" = ANY (ARRAY[1, '-1'::integer]))),
    CONSTRAINT "chk_exercises_logged_metrics_len" CHECK (("array_length"("logged_metrics", 1) >= 1)),
    CONSTRAINT "chk_exercises_logged_metrics_vals" CHECK (("logged_metrics" <@ ARRAY['weight'::"text", 'reps'::"text", 'time'::"text", 'distance'::"text", 'calories'::"text"])),
    CONSTRAINT "chk_exercises_movement_pattern" CHECK (("movement_pattern" = ANY (ARRAY['Horizontal Push'::"text", 'Vertical Push'::"text", 'Horizontal Pull'::"text", 'Vertical Pull'::"text", 'Squat'::"text", 'Hinge'::"text", 'Lunge'::"text", 'Carry'::"text", 'Isolation'::"text", 'Core'::"text", 'Locomotion'::"text"]))),
    CONSTRAINT "chk_exercises_no_self_ref" CHECK ((NOT ("primary_muscle" = ANY ("secondary_muscles")))),
    CONSTRAINT "chk_exercises_plane" CHECK (("plane_of_motion" = ANY (ARRAY['Sagittal'::"text", 'Frontal'::"text", 'Transverse'::"text", 'Multi-Planar'::"text"]))),
    CONSTRAINT "chk_exercises_position" CHECK ((("position" IS NULL) OR ("position" = ANY (ARRAY['Seated'::"text", 'Standing'::"text", 'Lying'::"text", 'Kneeling'::"text", 'Half-Kneeling'::"text", 'Chest-Supported'::"text", 'Prone'::"text", 'Supine'::"text"])))),
    CONSTRAINT "chk_exercises_primary_muscle" CHECK (("primary_muscle" = ANY (ARRAY['Chest'::"text", 'Lats'::"text", 'Upper Back'::"text", 'Lower Back'::"text", 'Front Delts'::"text", 'Side Delts'::"text", 'Rear Delts'::"text", 'Biceps'::"text", 'Triceps'::"text", 'Forearms'::"text", 'Abs'::"text", 'Obliques'::"text", 'Quads'::"text", 'Hamstrings'::"text", 'Glutes'::"text", 'Calves'::"text", 'Shins'::"text", 'Neck'::"text", 'Traps'::"text", 'Abductors'::"text", 'Adductors'::"text", 'Full Body'::"text", 'Cardio'::"text"]))),
    CONSTRAINT "chk_exercises_secondary_muscles" CHECK (("secondary_muscles" <@ ARRAY['Chest'::"text", 'Lats'::"text", 'Upper Back'::"text", 'Lower Back'::"text", 'Front Delts'::"text", 'Side Delts'::"text", 'Rear Delts'::"text", 'Biceps'::"text", 'Triceps'::"text", 'Forearms'::"text", 'Abs'::"text", 'Obliques'::"text", 'Quads'::"text", 'Hamstrings'::"text", 'Glutes'::"text", 'Calves'::"text", 'Shins'::"text", 'Neck'::"text", 'Traps'::"text", 'Abductors'::"text", 'Adductors'::"text", 'Full Body'::"text", 'Cardio'::"text"])),
    CONSTRAINT "chk_exercises_slug" CHECK (("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::"text")),
    CONSTRAINT "chk_exercises_variation" CHECK ((("variation" IS NULL) OR ("variation" = ANY (ARRAY['Base'::"text", 'Incline'::"text", 'Decline'::"text", 'Romanian'::"text", 'Bulgarian Split'::"text", 'Deficit'::"text", 'Pause'::"text", 'Tempo'::"text", 'Sumo'::"text", 'Conventional'::"text", 'Front'::"text", 'Goblet'::"text", 'Zercher'::"text", 'Close Grip'::"text", 'Wide Grip'::"text", 'Neutral Grip'::"text", 'Reverse Grip'::"text", 'Box'::"text", 'Pin'::"text", 'Spoto'::"text", 'Snatch Grip'::"text", 'Clean Grip'::"text", 'Assisted'::"text", 'Weighted'::"text", 'Single Arm'::"text", 'Single Leg'::"text"])))),
    CONSTRAINT "exercises_performance_tags_check" CHECK (("performance_tags" <@ ARRAY['explosive'::"text"]))
);


ALTER TABLE "public"."exercises" OWNER TO "postgres";


COMMENT ON TABLE "public"."exercises" IS 'Global exercise catalogue V2. Seeded by admin/service role. Read-only for authenticated users.';



COMMENT ON COLUMN "public"."exercises"."performance_tags" IS 'Explicit analytics tags. Power scoring never infers explosiveness from arbitrary client text.';



CREATE TABLE IF NOT EXISTS "public"."fasting_sessions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "start_time" timestamp with time zone NOT NULL,
    "end_time" timestamp with time zone,
    "goal_hours" double precision DEFAULT 16.0 NOT NULL,
    "ended_reason" "text",
    "ended_by_food_log_id" bigint,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "fasting_sessions_end_after_start_check" CHECK ((("end_time" IS NULL) OR ("end_time" > "start_time"))),
    CONSTRAINT "fasting_sessions_ended_reason_check" CHECK ((("ended_reason" IS NULL) OR ("ended_reason" = ANY (ARRAY['manual'::"text", 'food_log'::"text", 'health_sync'::"text"])))),
    CONSTRAINT "fasting_sessions_goal_hours_check" CHECK ((("goal_hours" > (0)::double precision) AND ("goal_hours" <= (168)::double precision)))
);


ALTER TABLE "public"."fasting_sessions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."food_cache" (
    "barcode" "text" NOT NULL,
    "name" "text" NOT NULL,
    "brand" "text",
    "image_url" "text",
    "nova_group" integer,
    "nutriscore_grade" "text",
    "calories_100g" double precision,
    "protein_100g" double precision,
    "carbs_100g" double precision,
    "fat_100g" double precision,
    "fiber_100g" double precision,
    "sodium_100g" double precision,
    "potassium_100g" double precision,
    "iron_100g" double precision,
    "calcium_100g" double precision,
    "serving_size_g" double precision,
    "serving_description" "text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "last_synced" timestamp with time zone DEFAULT "now"(),
    "sugar_100g" double precision,
    "added_sugar_100g" double precision,
    "magnesium_100g" double precision,
    "vitamin_d_100g" double precision,
    "vitamin_b12_100g" double precision,
    "created_by" "uuid",
    "is_quarantined" boolean DEFAULT false NOT NULL,
    "is_verified" boolean DEFAULT false NOT NULL,
    "off_categories" "text"[],
    "is_manual_contribution" boolean DEFAULT false NOT NULL,
    "serving_basis" "text" DEFAULT 'per_100g'::"text" NOT NULL,
    "serving_nutrition" "jsonb",
    CONSTRAINT "chk_calories" CHECK ((("calories_100g" IS NULL) OR (("calories_100g" >= (0)::double precision) AND ("calories_100g" <= (902)::double precision)))),
    CONSTRAINT "chk_carbs" CHECK ((("carbs_100g" IS NULL) OR (("carbs_100g" >= (0)::double precision) AND ("carbs_100g" <= (100)::double precision)))),
    CONSTRAINT "chk_fat" CHECK ((("fat_100g" IS NULL) OR (("fat_100g" >= (0)::double precision) AND ("fat_100g" <= (100)::double precision)))),
    CONSTRAINT "chk_fc_brand_len" CHECK ((("brand" IS NULL) OR ("char_length"("brand") <= 50))),
    CONSTRAINT "chk_fc_name_len" CHECK ((("char_length"("name") > 0) AND ("char_length"("name") <= 100))),
    CONSTRAINT "chk_fc_thermodynamic" CHECK ((("calories_100g" IS NULL) OR ("protein_100g" IS NULL) OR ("carbs_100g" IS NULL) OR ("fat_100g" IS NULL) OR (("calories_100g" >= ((((("protein_100g" * (4)::double precision) + ("carbs_100g" * (4)::double precision)) + ("fat_100g" * (9)::double precision)) * (0.8)::double precision) - (5)::double precision)) AND ("calories_100g" <= ((((("protein_100g" * (4)::double precision) + ("carbs_100g" * (4)::double precision)) + ("fat_100g" * (9)::double precision)) * (1.2)::double precision) + (5)::double precision))))),
    CONSTRAINT "chk_fiber" CHECK ((("fiber_100g" IS NULL) OR (("fiber_100g" >= (0)::double precision) AND ("fiber_100g" <= (100)::double precision)))),
    CONSTRAINT "chk_nova" CHECK ((("nova_group" IS NULL) OR (("nova_group" >= 1) AND ("nova_group" <= 4)))),
    CONSTRAINT "chk_nutri" CHECK ((("nutriscore_grade" IS NULL) OR ("nutriscore_grade" = ANY (ARRAY['a'::"text", 'b'::"text", 'c'::"text", 'd'::"text", 'e'::"text"])))),
    CONSTRAINT "chk_protein" CHECK ((("protein_100g" IS NULL) OR (("protein_100g" >= (0)::double precision) AND ("protein_100g" <= (100)::double precision))))
);


ALTER TABLE "public"."food_cache" OWNER TO "postgres";


COMMENT ON TABLE "public"."food_cache" IS 'Global food cache. Authenticated clients may read directly, but writes must go through vetted server-owned RPCs so validation, quarantine, and moderation controls cannot be bypassed with direct table mutations.';



CREATE TABLE IF NOT EXISTS "public"."food_cache_flags" (
    "id" bigint NOT NULL,
    "barcode" "text" NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "reason" "text" NOT NULL,
    "flag_weight" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "chk_flag_reason" CHECK (("reason" = ANY (ARRAY['inaccurate'::"text", 'vulgar'::"text", 'spam'::"text"])))
);


ALTER TABLE "public"."food_cache_flags" OWNER TO "postgres";


ALTER TABLE "public"."food_cache_flags" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."food_cache_flags_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."food_flag_reviews" (
    "barcode" "text" NOT NULL,
    "status" "text" DEFAULT 'open'::"text" NOT NULL,
    "reviewed_by" "uuid",
    "reviewed_at" timestamp with time zone,
    "notes" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "food_flag_reviews_notes_check" CHECK ((("notes" IS NULL) OR ("char_length"("notes") <= 5000))),
    CONSTRAINT "food_flag_reviews_status_check" CHECK (("status" = ANY (ARRAY['open'::"text", 'resolved'::"text", 'ignored'::"text"])))
);


ALTER TABLE "public"."food_flag_reviews" OWNER TO "postgres";


COMMENT ON TABLE "public"."food_flag_reviews" IS 'Admin moderator state for flagged food barcodes. One row per barcode.';



CREATE TABLE IF NOT EXISTS "public"."food_flags" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "barcode" "text" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "reason" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."food_flags" OWNER TO "postgres";


COMMENT ON TABLE "public"."food_flags" IS 'Immutable user-submitted flag reports on food barcode data. Never deleted — kept as evidence.';



CREATE TABLE IF NOT EXISTS "public"."food_log_client_requests" (
    "request_id" "text" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "response" "jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."food_log_client_requests" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."food_log_rate_limit_events" (
    "id" bigint NOT NULL,
    "food_log_id" bigint,
    "user_id" "uuid" NOT NULL,
    "log_source" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."food_log_rate_limit_events" OWNER TO "postgres";


COMMENT ON TABLE "public"."food_log_rate_limit_events" IS 'Append-only record of food_log inserts that count toward the authenticated user daily logging limit. Used for a rolling 24-hour quota and to exclude passive sync/import sources.';



ALTER TABLE "public"."food_log_rate_limit_events" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."food_log_rate_limit_events_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



ALTER TABLE "public"."food_logs" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."food_logs_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



ALTER TABLE "public"."health_activities" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."health_activities_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."health_daily_summaries" (
    "id" bigint NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "summary_date" "date" NOT NULL,
    "steps" integer DEFAULT 0,
    "resting_hr" integer DEFAULT 0,
    "sleep_seconds" integer DEFAULT 0,
    "hrv_rmssd" double precision DEFAULT 0,
    "active_calories" integer DEFAULT 0,
    "total_calories" integer DEFAULT 0,
    "source" "text" DEFAULT 'health_connect'::"text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);


ALTER TABLE "public"."health_daily_summaries" OWNER TO "postgres";


ALTER TABLE "public"."health_daily_summaries" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."health_daily_summaries_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."library_favorites" (
    "id" bigint NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "item_type" "text" NOT NULL,
    "recipe_id" bigint,
    "custom_food_id" bigint,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "library_favorites_exactly_one_target_chk" CHECK (("num_nonnulls"("recipe_id", "custom_food_id") = 1)),
    CONSTRAINT "library_favorites_item_type_match_chk" CHECK (((("item_type" = 'recipe'::"text") AND ("recipe_id" IS NOT NULL) AND ("custom_food_id" IS NULL)) OR (("item_type" = 'custom_food'::"text") AND ("custom_food_id" IS NOT NULL) AND ("recipe_id" IS NULL))))
);


ALTER TABLE "public"."library_favorites" OWNER TO "postgres";


COMMENT ON TABLE "public"."library_favorites" IS 'Launch favorites for Library. Fallback scope includes only recipe and custom_food targets until deployed food_cache barcode durability is verified.';



CREATE SEQUENCE IF NOT EXISTS "public"."library_favorites_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."library_favorites_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."library_favorites_id_seq" OWNED BY "public"."library_favorites"."id";



CREATE TABLE IF NOT EXISTS "public"."moderation_action_log" (
    "id" bigint NOT NULL,
    "report_id" "uuid",
    "actor_user_id" "uuid",
    "actor_kind" "text" NOT NULL,
    "event_type" "text" NOT NULL,
    "target_type" "text" NOT NULL,
    "target_id" "uuid" NOT NULL,
    "target_owner_user_id" "uuid",
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "chk_moderation_action_log_metadata_object" CHECK (("jsonb_typeof"("metadata") = 'object'::"text")),
    CONSTRAINT "moderation_action_log_actor_kind_check" CHECK (("actor_kind" = ANY (ARRAY['reporter'::"text", 'moderator'::"text", 'system'::"text"]))),
    CONSTRAINT "moderation_action_log_event_type_check" CHECK (("char_length"("btrim"("event_type")) > 0)),
    CONSTRAINT "moderation_action_log_target_type_check" CHECK (("target_type" = ANY (ARRAY['post'::"text", 'comment'::"text", 'user_profile'::"text"])))
);


ALTER TABLE "public"."moderation_action_log" OWNER TO "postgres";


ALTER TABLE "public"."moderation_action_log" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."moderation_action_log_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."notifications" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "type" "text" NOT NULL,
    "actor_id" "uuid" NOT NULL,
    "reference_id" "text",
    "message" "text" DEFAULT ''::"text" NOT NULL,
    "read" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "notifications_type_check" CHECK (("type" = ANY (ARRAY['follow_request'::"text", 'follow_accepted'::"text", 'new_follower'::"text", 'comment'::"text", 'like'::"text", 'comment_like'::"text"])))
);


ALTER TABLE "public"."notifications" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."nutrition_checkins" (
    "id" bigint NOT NULL,
    "plan_id" bigint NOT NULL,
    "week_start" "date" NOT NULL,
    "week_end" "date" NOT NULL,
    "adherence_pct" double precision NOT NULL,
    "avg_intake_kcal" double precision,
    "prev_tdee_kcal" double precision,
    "new_tdee_kcal" double precision,
    "calorie_adjustment_kcal" integer DEFAULT 0 NOT NULL,
    "applied" boolean DEFAULT false NOT NULL,
    "summary" "text" DEFAULT ''::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    CONSTRAINT "nutrition_checkins_adherence_pct_check" CHECK ((("adherence_pct" >= (0)::double precision) AND ("adherence_pct" <= (100)::double precision)))
);


ALTER TABLE "public"."nutrition_checkins" OWNER TO "postgres";


ALTER TABLE "public"."nutrition_checkins" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."nutrition_checkins_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."nutrition_goal_plans" (
    "id" bigint NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "mode" "text" NOT NULL,
    "goal_direction" "text" NOT NULL,
    "goal_pace" "text" NOT NULL,
    "checkin_time_local" time without time zone DEFAULT '09:00:00'::time without time zone NOT NULL,
    "timezone" "text" DEFAULT 'America/New_York'::"text" NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "last_applied_tdee_kcal" integer,
    "last_tdee_applied_at" timestamp with time zone,
    "last_checkin_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "start_date" "date" DEFAULT CURRENT_DATE,
    "checkin_interval_days" integer DEFAULT 7,
    "same_every_day" boolean DEFAULT true,
    "title" "text",
    "end_date" "date",
    CONSTRAINT "nutrition_goal_plans_goal_direction_check" CHECK (("goal_direction" = ANY (ARRAY['cut'::"text", 'maintain'::"text", 'gain'::"text"]))),
    CONSTRAINT "nutrition_goal_plans_goal_pace_check" CHECK (("goal_pace" = ANY (ARRAY['conservative'::"text", 'moderate'::"text", 'aggressive'::"text"]))),
    CONSTRAINT "nutrition_goal_plans_mode_check" CHECK (("mode" = ANY (ARRAY['manual'::"text", 'coached'::"text", 'collaborative'::"text", 'builder_static'::"text", 'builder_dynamic'::"text"])))
);


ALTER TABLE "public"."nutrition_goal_plans" OWNER TO "postgres";


ALTER TABLE "public"."nutrition_goal_plans" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."nutrition_goal_plans_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."nutrition_goal_preferences" (
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "follow_builder_plan" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "latest_tdee_kcal" double precision,
    "latest_tdee_updated_at" timestamp with time zone,
    "latest_tdee_window_days" integer,
    "latest_tdee_included_days" integer,
    "latest_tdee_excluded_days" integer,
    "effective_tdee_kcal" double precision,
    "effective_tdee_week_start" "date",
    "effective_tdee_decision" "text",
    "latest_tdee_confidence" double precision,
    "latest_tdee_label" "text",
    CONSTRAINT "nutrition_goal_preferences_effective_tdee_decision_check" CHECK ((("effective_tdee_decision" IS NULL) OR ("effective_tdee_decision" = ANY (ARRAY['accept'::"text", 'deny'::"text"])))),
    CONSTRAINT "nutrition_goal_preferences_latest_tdee_label_check" CHECK ((("latest_tdee_label" IS NULL) OR ("latest_tdee_label" = ANY (ARRAY['very_low'::"text", 'low'::"text", 'medium'::"text", 'high'::"text"]))))
);


ALTER TABLE "public"."nutrition_goal_preferences" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."nutrition_goal_targets" (
    "id" bigint NOT NULL,
    "plan_id" bigint NOT NULL,
    "day_index" integer NOT NULL,
    "calorie_target" integer,
    "protein_g" double precision,
    "carbs_g" double precision,
    "fat_g" double precision,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "tdee_offset_kcal" integer,
    "protein_multiplier_bw" double precision,
    "carb_percentage" double precision,
    CONSTRAINT "nutrition_goal_targets_calorie_target_check" CHECK ((("calorie_target" IS NULL) OR ("calorie_target" > 0))),
    CONSTRAINT "nutrition_goal_targets_carb_percentage_check" CHECK ((("carb_percentage" IS NULL) OR (("carb_percentage" >= (0)::double precision) AND ("carb_percentage" <= (1)::double precision)))),
    CONSTRAINT "nutrition_goal_targets_carbs_g_check" CHECK ((("carbs_g" IS NULL) OR ("carbs_g" >= (0)::double precision))),
    CONSTRAINT "nutrition_goal_targets_fat_g_check" CHECK ((("fat_g" IS NULL) OR ("fat_g" >= (0)::double precision))),
    CONSTRAINT "nutrition_goal_targets_protein_g_check" CHECK ((("protein_g" IS NULL) OR ("protein_g" >= (0)::double precision))),
    CONSTRAINT "nutrition_goal_targets_protein_multiplier_bw_check" CHECK ((("protein_multiplier_bw" IS NULL) OR (("protein_multiplier_bw" > (0)::double precision) AND ("protein_multiplier_bw" <= (3)::double precision)))),
    CONSTRAINT "nutrition_goal_targets_tdee_offset_kcal_check" CHECK ((("tdee_offset_kcal" IS NULL) OR (("tdee_offset_kcal" >= '-2000'::integer) AND ("tdee_offset_kcal" <= 2000))))
);


ALTER TABLE "public"."nutrition_goal_targets" OWNER TO "postgres";


ALTER TABLE "public"."nutrition_goal_targets" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."nutrition_goal_targets_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."official_events" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "date" "date" NOT NULL,
    "sport_key" "text" NOT NULL,
    "location" "text",
    "distance_category" "text",
    "official_svg_url" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "canonical_distance_meters" numeric,
    "website_url" "text",
    "status" "text" DEFAULT 'active'::"text",
    "parent_event_id" "uuid",
    "metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "badge_hash" "text",
    "badge_style_version" integer DEFAULT 1 NOT NULL,
    "badge_config" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "start_at_utc" timestamp with time zone,
    "timezone_name" "text",
    "latitude" double precision,
    "longitude" double precision,
    "is_published" boolean DEFAULT true NOT NULL,
    CONSTRAINT "official_events_badge_hash_length_check" CHECK ((("badge_hash" IS NULL) OR (("char_length"("badge_hash") >= 32) AND ("char_length"("badge_hash") <= 128)))),
    CONSTRAINT "official_events_badge_style_version_check" CHECK ((("badge_style_version" >= 1) AND ("badge_style_version" <= 99))),
    CONSTRAINT "official_events_distance_check" CHECK ((("canonical_distance_meters" IS NULL) OR (("canonical_distance_meters" > (0)::numeric) AND ("canonical_distance_meters" <= (1000000)::numeric)))),
    CONSTRAINT "official_events_no_self_parent" CHECK (("parent_event_id" IS DISTINCT FROM "id")),
    CONSTRAINT "official_events_status_check" CHECK (("status" = ANY (ARRAY['active'::"text", 'archived'::"text"])))
);


ALTER TABLE "public"."official_events" OWNER TO "postgres";


COMMENT ON TABLE "public"."official_events" IS 'Official race and event catalogue for Passport logging.';



COMMENT ON COLUMN "public"."official_events"."canonical_distance_meters" IS 'Official race distance in meters (e.g. 42195 for a marathon). NULL for non-distance events.';



COMMENT ON COLUMN "public"."official_events"."is_published" IS 'Publication gate for public/mobile event discovery. Batch 2 adds the column and defaults it to true for every existing row; public/mobile read-path enforcement lands in a later cutover batch.';



CREATE TABLE IF NOT EXISTS "public"."plan_sessions" (
    "id" bigint NOT NULL,
    "plan_id" bigint NOT NULL,
    "relative_day" integer NOT NULL,
    "week_index" integer NOT NULL,
    "phase" "text" DEFAULT ''::"text" NOT NULL,
    "scheduled_label" "text" DEFAULT ''::"text" NOT NULL,
    "source_template_id" "uuid",
    "source_template_version_id" "uuid",
    "session_type_key" "text" NOT NULL,
    "session_type_label" "text" NOT NULL,
    "session_snapshot" "jsonb" NOT NULL,
    "is_detached" boolean DEFAULT false NOT NULL,
    "detached_from_template_at" timestamp with time zone,
    "detached_from_template_version_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "plan_sessions_detach_lifecycle_check" CHECK (((("is_detached" = false) AND ("detached_from_template_at" IS NULL) AND ("detached_from_template_version_id" IS NULL)) OR (("is_detached" = true) AND ("detached_from_template_at" IS NOT NULL) AND (("source_template_id" IS NULL) OR ("detached_from_template_version_id" IS NOT NULL))))),
    CONSTRAINT "plan_sessions_detached_version_matches_snapshot_check" CHECK ((COALESCE(("detached_from_template_version_id")::"text", ''::"text") = COALESCE((("session_snapshot" -> 'provenance'::"text") ->> 'detachedFromTemplateVersionId'::"text"), ''::"text"))),
    CONSTRAINT "plan_sessions_is_detached_matches_snapshot_check" CHECK (("is_detached" = COALESCE(((("session_snapshot" -> 'provenance'::"text") ->> 'isDetached'::"text"))::boolean, false))),
    CONSTRAINT "plan_sessions_relative_day_check" CHECK (("relative_day" >= 1)),
    CONSTRAINT "plan_sessions_session_type_key_check" CHECK (("char_length"(TRIM(BOTH FROM "session_type_key")) > 0)),
    CONSTRAINT "plan_sessions_session_type_key_matches_snapshot_check" CHECK (("session_type_key" = ("session_snapshot" ->> 'sessionTypeKey'::"text"))),
    CONSTRAINT "plan_sessions_session_type_label_check" CHECK (("char_length"(TRIM(BOTH FROM "session_type_label")) > 0)),
    CONSTRAINT "plan_sessions_session_type_label_matches_snapshot_check" CHECK (("session_type_label" = ("session_snapshot" ->> 'sessionTypeLabel'::"text"))),
    CONSTRAINT "plan_sessions_snapshot_valid_check" CHECK ("public"."session_snapshot_is_valid"("session_snapshot")),
    CONSTRAINT "plan_sessions_source_pair_check" CHECK (((("source_template_id" IS NULL) AND ("source_template_version_id" IS NULL)) OR (("source_template_id" IS NOT NULL) AND ("source_template_version_id" IS NOT NULL)))),
    CONSTRAINT "plan_sessions_source_template_matches_snapshot_check" CHECK ((COALESCE(("source_template_id")::"text", ''::"text") = COALESCE((("session_snapshot" -> 'provenance'::"text") ->> 'sourceTemplateId'::"text"), ''::"text"))),
    CONSTRAINT "plan_sessions_source_template_version_matches_snapshot_check" CHECK ((COALESCE(("source_template_version_id")::"text", ''::"text") = COALESCE((("session_snapshot" -> 'provenance'::"text") ->> 'sourceTemplateVersionId'::"text"), ''::"text"))),
    CONSTRAINT "plan_sessions_week_index_check" CHECK (("week_index" >= 1))
);


ALTER TABLE "public"."plan_sessions" OWNER TO "postgres";


ALTER TABLE "public"."plan_sessions" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."plan_sessions_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."planned_recovery_sessions" (
    "id" bigint NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "program_id" bigint,
    "scheduled_date" "date",
    "day_of_week" smallint,
    "sort_order" integer DEFAULT 0 NOT NULL,
    "recovery_type" "text" NOT NULL,
    "duration_minutes" integer DEFAULT 15 NOT NULL,
    "notes" "text" DEFAULT ''::"text",
    "is_completed" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "planned_recovery_sessions_day_of_week_check" CHECK ((("day_of_week" >= 0) AND ("day_of_week" <= 6)))
);


ALTER TABLE "public"."planned_recovery_sessions" OWNER TO "postgres";


ALTER TABLE "public"."planned_recovery_sessions" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."planned_recovery_sessions_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."planned_workout_exercises" (
    "id" bigint NOT NULL,
    "planned_workout_id" bigint NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "exercise_id" "uuid",
    "user_exercise_id" "uuid",
    "exercise_name" "text" NOT NULL,
    "order_index" integer DEFAULT 0 NOT NULL,
    "rest_timer_seconds" integer DEFAULT 90,
    "warmup_rest_timer_seconds" integer DEFAULT 60,
    "target_sets" integer DEFAULT 3,
    "target_reps" integer DEFAULT 10,
    "notes" "text" DEFAULT ''::"text",
    CONSTRAINT "chk_planned_workout_exercise_source_xor" CHECK (("num_nonnulls"("exercise_id", "user_exercise_id") = 1))
);


ALTER TABLE "public"."planned_workout_exercises" OWNER TO "postgres";


ALTER TABLE "public"."planned_workout_exercises" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."planned_workout_exercises_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."planned_workout_sets" (
    "id" bigint NOT NULL,
    "planned_workout_exercise_id" bigint NOT NULL,
    "set_number" integer DEFAULT 1 NOT NULL,
    "target_reps" integer DEFAULT 10 NOT NULL,
    "target_weight_kg" double precision DEFAULT 0,
    "target_rpe" double precision,
    "set_type" "text",
    "target_duration_seconds" integer,
    CONSTRAINT "planned_workout_sets_target_duration_seconds_check" CHECK ((("target_duration_seconds" IS NULL) OR ("target_duration_seconds" >= 0)))
);


ALTER TABLE "public"."planned_workout_sets" OWNER TO "postgres";


ALTER TABLE "public"."planned_workout_sets" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."planned_workout_sets_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."planned_workout_steps" (
    "id" bigint NOT NULL,
    "planned_workout_id" bigint NOT NULL,
    "step_order" integer DEFAULT 0 NOT NULL,
    "step_type" "public"."step_type_enum" DEFAULT 'active'::"public"."step_type_enum" NOT NULL,
    "duration_type" "public"."duration_type_enum" DEFAULT 'time'::"public"."duration_type_enum" NOT NULL,
    "duration_value" numeric,
    "target_type" "public"."target_type_enum" DEFAULT 'open'::"public"."target_type_enum" NOT NULL,
    "target_value" numeric,
    "target_low" numeric,
    "target_high" numeric,
    "repeat_count" integer,
    "repeat_group" integer,
    "description" "text",
    "notes" "text",
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "distance_unit" "text",
    CONSTRAINT "planned_workout_steps_distance_unit_check" CHECK ((("distance_unit" IS NULL) OR ("distance_unit" = ANY (ARRAY['mi'::"text", 'km'::"text", 'm'::"text", 'yd'::"text"]))))
);


ALTER TABLE "public"."planned_workout_steps" OWNER TO "postgres";


ALTER TABLE "public"."planned_workout_steps" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."planned_workout_steps_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."planned_workouts" (
    "id" bigint NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "program_id" bigint,
    "name" "text" NOT NULL,
    "workout_type" "text" DEFAULT 'lifting'::"text" NOT NULL,
    "scheduled_date" "date",
    "day_of_week" smallint,
    "sort_order" integer DEFAULT 0 NOT NULL,
    "duration_minutes" integer,
    "notes" "text" DEFAULT ''::"text",
    "target_distance_m" double precision,
    "target_pace_sec_per_km" double precision,
    "target_hr_zone" smallint,
    "is_completed" boolean DEFAULT false NOT NULL,
    "completed_workout_id" bigint,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "is_skipped" boolean DEFAULT false NOT NULL,
    "completed_health_activity_id" bigint,
    "plan_session_id" bigint,
    "builder_session_type_key" "text",
    "builder_session_type_label" "text",
    "source_template_id" "uuid",
    "source_template_version_id" "uuid",
    "session_snapshot" "jsonb",
    "materialization_hash" "text",
    "is_current" boolean DEFAULT true NOT NULL,
    "superseded_at" timestamp with time zone,
    "superseded_by_planned_workout_id" bigint,
    CONSTRAINT "planned_workouts_canonical_snapshot_check" CHECK ((("plan_session_id" IS NULL) OR (("session_snapshot" IS NOT NULL) AND ("builder_session_type_key" IS NOT NULL) AND ("builder_session_type_label" IS NOT NULL) AND "public"."session_snapshot_is_valid"("session_snapshot")))),
    CONSTRAINT "planned_workouts_day_of_week_check" CHECK ((("day_of_week" >= 0) AND ("day_of_week" <= 6))),
    CONSTRAINT "planned_workouts_linked_completion_requires_completed_chk" CHECK (((("completed_workout_id" IS NULL) AND ("completed_health_activity_id" IS NULL)) OR ("is_completed" = true))),
    CONSTRAINT "planned_workouts_session_type_key_matches_snapshot_check" CHECK ((("plan_session_id" IS NULL) OR ("builder_session_type_key" = ("session_snapshot" ->> 'sessionTypeKey'::"text")))),
    CONSTRAINT "planned_workouts_session_type_label_matches_snapshot_check" CHECK ((("plan_session_id" IS NULL) OR ("builder_session_type_label" = ("session_snapshot" ->> 'sessionTypeLabel'::"text")))),
    CONSTRAINT "planned_workouts_single_direct_activity_check" CHECK (("num_nonnulls"("completed_workout_id", "completed_health_activity_id") <= 1)),
    CONSTRAINT "planned_workouts_skipped_rows_clear_completion_links_chk" CHECK ((NOT (("is_skipped" = true) AND (("completed_workout_id" IS NOT NULL) OR ("completed_health_activity_id" IS NOT NULL))))),
    CONSTRAINT "planned_workouts_source_pair_check" CHECK (((("source_template_id" IS NULL) AND ("source_template_version_id" IS NULL)) OR (("source_template_id" IS NOT NULL) AND ("source_template_version_id" IS NOT NULL)))),
    CONSTRAINT "planned_workouts_source_template_matches_snapshot_check" CHECK ((("plan_session_id" IS NULL) OR (COALESCE(("source_template_id")::"text", ''::"text") = COALESCE((("session_snapshot" -> 'provenance'::"text") ->> 'sourceTemplateId'::"text"), ''::"text")))),
    CONSTRAINT "planned_workouts_source_template_version_matches_snapshot_check" CHECK ((("plan_session_id" IS NULL) OR (COALESCE(("source_template_version_id")::"text", ''::"text") = COALESCE((("session_snapshot" -> 'provenance'::"text") ->> 'sourceTemplateVersionId'::"text"), ''::"text")))),
    CONSTRAINT "planned_workouts_superseded_state_check" CHECK ((("superseded_at" IS NULL) OR ("is_current" = false)))
);


ALTER TABLE "public"."planned_workouts" OWNER TO "postgres";


COMMENT ON COLUMN "public"."planned_workouts"."completed_health_activity_id" IS 'Links a completed cardio planned workout to the health_activities row that fulfilled it.';



ALTER TABLE "public"."planned_workouts" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."planned_workouts_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."post_comments" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "post_id" "uuid" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "parent_comment_id" "uuid",
    "body" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "moderation_hidden" boolean DEFAULT false NOT NULL,
    "moderation_hidden_reason" "text",
    "moderation_hidden_source" "text",
    "moderation_hidden_at" timestamp with time zone,
    "moderation_hidden_by_user_id" "uuid",
    "moderation_restored_at" timestamp with time zone,
    "moderation_restored_by_user_id" "uuid",
    CONSTRAINT "chk_post_comments_moderation_hidden_reason_len" CHECK ((("moderation_hidden_reason" IS NULL) OR ("char_length"("moderation_hidden_reason") <= 120))),
    CONSTRAINT "chk_post_comments_moderation_hidden_source" CHECK ((("moderation_hidden_source" IS NULL) OR ("moderation_hidden_source" = ANY (ARRAY['admin'::"text", 'moderator'::"text"])))),
    CONSTRAINT "post_comments_body_check" CHECK (("char_length"("body") <= 500))
);

ALTER TABLE ONLY "public"."post_comments" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."post_comments" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."post_likes" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "post_id" "uuid" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."post_likes" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."profiles" (
    "id" "uuid" NOT NULL,
    "display_name" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."profiles" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."recipe_ingredients" (
    "id" bigint NOT NULL,
    "recipe_id" bigint NOT NULL,
    "food_name" "text" NOT NULL,
    "calories" double precision DEFAULT 0 NOT NULL,
    "protein_g" double precision DEFAULT 0 NOT NULL,
    "carbs_g" double precision DEFAULT 0 NOT NULL,
    "fat_g" double precision DEFAULT 0 NOT NULL,
    "barcode" "text",
    "brand" "text",
    "serving_size_g" double precision,
    "quantity" double precision DEFAULT 1.0 NOT NULL,
    "quantity_unit" "text" DEFAULT 'serving'::"text" NOT NULL,
    "nutriscore_grade" "text",
    "nova_group" integer,
    "sort_order" integer DEFAULT 0 NOT NULL
);


ALTER TABLE "public"."recipe_ingredients" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."recipe_ingredients_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."recipe_ingredients_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."recipe_ingredients_id_seq" OWNED BY "public"."recipe_ingredients"."id";



CREATE TABLE IF NOT EXISTS "public"."recipes" (
    "id" bigint NOT NULL,
    "user_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "description" "text",
    "instructions" "text",
    "prep_time_minutes" integer,
    "cook_time_minutes" integer,
    "servings" double precision DEFAULT 1.0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."recipes" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."recipes_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."recipes_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."recipes_id_seq" OWNED BY "public"."recipes"."id";



CREATE TABLE IF NOT EXISTS "public"."recovery_sessions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "recovery_type" "text" NOT NULL,
    "started_at" timestamp with time zone NOT NULL,
    "ended_at" timestamp with time zone NOT NULL,
    "duration_seconds" integer NOT NULL,
    "source" "text" NOT NULL,
    "planned_recovery_session_id" bigint,
    "notes" "text",
    "temperature_celsius" double precision,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "recovery_sessions_duration_positive_check" CHECK (("duration_seconds" > 0)),
    CONSTRAINT "recovery_sessions_end_after_start_check" CHECK (("ended_at" > "started_at")),
    CONSTRAINT "recovery_sessions_recovery_type_check" CHECK (("recovery_type" = ANY (ARRAY['stretch'::"text", 'foam_roll'::"text", 'sauna'::"text", 'cold_plunge'::"text", 'massage'::"text", 'yoga'::"text"]))),
    CONSTRAINT "recovery_sessions_source_check" CHECK (("source" = ANY (ARRAY['timer_planned'::"text", 'timer_manual'::"text", 'manual_planned'::"text", 'manual_unscheduled'::"text"])))
);


ALTER TABLE "public"."recovery_sessions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."routine_exercises" (
    "id" bigint NOT NULL,
    "routine_id" bigint NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "exercise_name" "text" DEFAULT ''::"text" NOT NULL,
    "exercise_id" "uuid",
    "user_exercise_id" "uuid",
    "order_index" integer DEFAULT 0 NOT NULL,
    "rest_timer_seconds" integer DEFAULT 90 NOT NULL,
    "warmup_rest_timer_seconds" integer DEFAULT 60 NOT NULL,
    "target_sets" integer DEFAULT 3 NOT NULL,
    "target_reps" integer DEFAULT 10 NOT NULL,
    "notes" "text" DEFAULT ''::"text" NOT NULL
);


ALTER TABLE "public"."routine_exercises" OWNER TO "postgres";


ALTER TABLE "public"."routine_exercises" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."routine_exercises_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."routine_sets" (
    "id" bigint NOT NULL,
    "routine_exercise_id" bigint NOT NULL,
    "set_number" integer DEFAULT 1 NOT NULL,
    "target_reps" integer DEFAULT 10 NOT NULL,
    "target_weight_kg" double precision DEFAULT 0 NOT NULL,
    "target_rpe" double precision,
    "set_type" "text"
);


ALTER TABLE "public"."routine_sets" OWNER TO "postgres";


ALTER TABLE "public"."routine_sets" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."routine_sets_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."routines" (
    "id" bigint NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "name" "text" NOT NULL,
    "folder" "text",
    "sort_order" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "is_shared" boolean DEFAULT false NOT NULL
);


ALTER TABLE "public"."routines" OWNER TO "postgres";


ALTER TABLE "public"."routines" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."routines_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."social_account_moderation" (
    "user_id" "uuid" NOT NULL,
    "is_suspended" boolean DEFAULT false NOT NULL,
    "suspension_reason" "text",
    "suspension_source" "text",
    "suspended_at" timestamp with time zone,
    "suspended_by_user_id" "uuid",
    "lifted_at" timestamp with time zone,
    "lifted_by_user_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "chk_social_account_moderation_reason_len" CHECK ((("suspension_reason" IS NULL) OR ("char_length"("suspension_reason") <= 120))),
    CONSTRAINT "chk_social_account_moderation_source" CHECK ((("suspension_source" IS NULL) OR ("suspension_source" = ANY (ARRAY['admin'::"text", 'moderator'::"text"]))))
);


ALTER TABLE "public"."social_account_moderation" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."sport_types" (
    "key" "text" NOT NULL,
    "display_name" "text" NOT NULL,
    "category" "text" NOT NULL,
    "metrics_type" "text" NOT NULL,
    "default_svg_asset" "text",
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "chk_sport_types_metrics_type" CHECK (("metrics_type" = ANY (ARRAY['endurance'::"text", 'multisport'::"text", 'obstacle_race'::"text", 'hyrox'::"text", 'powerlifting'::"text", 'generic'::"text"])))
);


ALTER TABLE "public"."sport_types" OWNER TO "postgres";


COMMENT ON TABLE "public"."sport_types" IS 'Passport sport catalogue. metrics_type controls payload validation and form rendering.';



CREATE TABLE IF NOT EXISTS "public"."tdee_excluded_days" (
    "id" bigint NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "excluded_date" "date" NOT NULL,
    "reason" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "decision" "text" DEFAULT 'exclude'::"text" NOT NULL,
    CONSTRAINT "tdee_excluded_days_decision_check" CHECK (("decision" = ANY (ARRAY['include'::"text", 'exclude'::"text"])))
);


ALTER TABLE "public"."tdee_excluded_days" OWNER TO "postgres";


ALTER TABLE "public"."tdee_excluded_days" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."tdee_excluded_days_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."tdee_history" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "measured_date" "date" DEFAULT CURRENT_DATE NOT NULL,
    "measured_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "tdee_kcal" double precision NOT NULL,
    "avg_daily_intake" double precision,
    "weight_delta_kg" double precision,
    "window_days" integer DEFAULT 14 NOT NULL,
    "included_days" integer DEFAULT 0 NOT NULL,
    "excluded_days" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "engine_version" "text",
    "baseline_tdee_kcal" double precision,
    "personalized_tdee_kcal" double precision,
    "confidence_score" double precision,
    "confidence_label" "text",
    "trend_weight_kg" double precision,
    "slope_kg_per_day" double precision,
    "imputation_ratio" double precision,
    "flags" "jsonb",
    "explanation_reasons" "jsonb",
    CONSTRAINT "tdee_history_confidence_label_check" CHECK ((("confidence_label" IS NULL) OR ("confidence_label" = ANY (ARRAY['very_low'::"text", 'low'::"text", 'medium'::"text", 'high'::"text"]))))
);


ALTER TABLE "public"."tdee_history" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."template_versions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "template_id" "uuid" NOT NULL,
    "version_number" integer NOT NULL,
    "template_kind" "text" NOT NULL,
    "template_type" "text" NOT NULL,
    "content_type" "text" NOT NULL,
    "content_subtype" "text" NOT NULL,
    "session_type_key" "text" NOT NULL,
    "session_type_label" "text" NOT NULL,
    "name" "text" NOT NULL,
    "description" "text" DEFAULT ''::"text" NOT NULL,
    "default_phase" "text" DEFAULT 'Base'::"text" NOT NULL,
    "default_duration_minutes" integer DEFAULT 0 NOT NULL,
    "tags" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "icon_key" "text",
    "accent_color" "text",
    "content" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_by_user_id" "uuid" DEFAULT "auth"."uid"(),
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "duplicated_from_template_id" "uuid",
    "duplicated_from_version_id" "uuid",
    "generic_workout_type" "text" NOT NULL,
    CONSTRAINT "template_versions_content_subtype_check" CHECK (("char_length"(TRIM(BOTH FROM "content_subtype")) > 0)),
    CONSTRAINT "template_versions_content_type_check" CHECK (("content_type" = ANY (ARRAY['strength_v1'::"text", 'protocol_v1'::"text"]))),
    CONSTRAINT "template_versions_content_valid_check" CHECK ("public"."template_content_is_valid"("content_type", "content")),
    CONSTRAINT "template_versions_default_duration_minutes_check" CHECK (("default_duration_minutes" >= 0)),
    CONSTRAINT "template_versions_duplicated_from_pair_check" CHECK (((("duplicated_from_template_id" IS NULL) AND ("duplicated_from_version_id" IS NULL)) OR (("duplicated_from_template_id" IS NOT NULL) AND ("duplicated_from_version_id" IS NOT NULL)))),
    CONSTRAINT "template_versions_generic_workout_type_check" CHECK ((("generic_workout_type" IS NOT NULL) AND ("generic_workout_type" = ANY (ARRAY['strength'::"text", 'run'::"text", 'bike'::"text", 'swim'::"text", 'ruck'::"text", 'walk'::"text", 'mobility'::"text", 'rest'::"text", 'functional'::"text"])))),
    CONSTRAINT "template_versions_name_check" CHECK (("char_length"(TRIM(BOTH FROM "name")) > 0)),
    CONSTRAINT "template_versions_session_type_key_check" CHECK (("char_length"(TRIM(BOTH FROM "session_type_key")) > 0)),
    CONSTRAINT "template_versions_session_type_label_check" CHECK (("char_length"(TRIM(BOTH FROM "session_type_label")) > 0)),
    CONSTRAINT "template_versions_tags_array_check" CHECK (("jsonb_typeof"("tags") = 'array'::"text")),
    CONSTRAINT "template_versions_template_kind_check" CHECK (("template_kind" = ANY (ARRAY['workout'::"text", 'recovery'::"text"]))),
    CONSTRAINT "template_versions_template_type_check" CHECK (("char_length"(TRIM(BOTH FROM "template_type")) > 0)),
    CONSTRAINT "template_versions_version_number_check" CHECK (("version_number" >= 1))
);


ALTER TABLE "public"."template_versions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."templates" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "owner_user_id" "uuid",
    "origin" "text" NOT NULL,
    "lifecycle_state" "text" DEFAULT 'active'::"text" NOT NULL,
    "latest_version_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "archived_at" timestamp with time zone,
    CONSTRAINT "templates_archived_state_check" CHECK (((("lifecycle_state" = 'active'::"text") AND ("archived_at" IS NULL)) OR (("lifecycle_state" = 'archived'::"text") AND ("archived_at" IS NOT NULL)))),
    CONSTRAINT "templates_lifecycle_state_check" CHECK (("lifecycle_state" = ANY (ARRAY['active'::"text", 'archived'::"text"]))),
    CONSTRAINT "templates_origin_check" CHECK (("origin" = ANY (ARRAY['system'::"text", 'user'::"text"]))),
    CONSTRAINT "templates_origin_owner_check" CHECK (((("origin" = 'system'::"text") AND ("owner_user_id" IS NULL)) OR (("origin" = 'user'::"text") AND ("owner_user_id" IS NOT NULL))))
);


ALTER TABLE "public"."templates" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."training_programs" (
    "id" bigint NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "name" "text" NOT NULL,
    "description" "text" DEFAULT ''::"text",
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "start_date" "date",
    "current_phase" "text",
    "phase_schedule" "jsonb" DEFAULT '[]'::"jsonb"
);


ALTER TABLE "public"."training_programs" OWNER TO "postgres";


COMMENT ON COLUMN "public"."training_programs"."start_date" IS 'Day 1 of the plan. Week N = floor((today - start_date) / 7) + 1.';



COMMENT ON COLUMN "public"."training_programs"."current_phase" IS 'Convenience cache of the current phase name (e.g. BUILD). Can be derived from phase_schedule + start_date.';



COMMENT ON COLUMN "public"."training_programs"."phase_schedule" IS 'Ordered JSON array: [{"phase":"BASE","weeks":4},{"phase":"BUILD","weeks":6}, ...]. Client computes current phase from start_date + this schedule.';



ALTER TABLE "public"."training_programs" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."training_programs_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."user_blocks" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "blocker_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "blocked_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "ub_no_self" CHECK (("blocker_id" <> "blocked_id"))
);


ALTER TABLE "public"."user_blocks" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."user_event_participations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "event_instance_id" "uuid" NOT NULL,
    "sport_key" "text" NOT NULL,
    "metrics_type" "text" NOT NULL,
    "metrics_payload" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "official_time_seconds" integer,
    "linked_workout_id" integer,
    "tagged_workout_ids" integer[] DEFAULT '{}'::integer[] NOT NULL,
    "tagged_activity_ids" integer[] DEFAULT '{}'::integer[] NOT NULL,
    "is_pinned_highlight" boolean DEFAULT false NOT NULL,
    "pin_order" smallint,
    "verification_status" "text" DEFAULT 'claimed'::"text" NOT NULL,
    "proof_source" "text",
    "proof_ref" "text",
    "verified_at" timestamp with time zone,
    "verification_score" numeric,
    "verification_notes" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "linked_activity_id" bigint,
    "metadata_payload" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "deleted_at" timestamp with time zone,
    "passport_image_storage_path" "text",
    CONSTRAINT "chk_uep_metadata_payload" CHECK (("jsonb_typeof"("metadata_payload") = 'object'::"text")),
    CONSTRAINT "chk_uep_metrics_payload" CHECK (("jsonb_typeof"("metrics_payload") = 'object'::"text")),
    CONSTRAINT "chk_uep_metrics_type" CHECK (("metrics_type" = ANY (ARRAY['endurance'::"text", 'multisport'::"text", 'obstacle_race'::"text", 'hyrox'::"text", 'powerlifting'::"text", 'generic'::"text"]))),
    CONSTRAINT "chk_uep_pin_consistency" CHECK (((("is_pinned_highlight" = true) AND ("pin_order" IS NOT NULL)) OR (("is_pinned_highlight" = false) AND ("pin_order" IS NULL)))),
    CONSTRAINT "chk_uep_pin_order" CHECK ((("pin_order" IS NULL) OR (("pin_order" >= 0) AND ("pin_order" <= 2)))),
    CONSTRAINT "chk_uep_verification_status" CHECK (("verification_status" = ANY (ARRAY['claimed'::"text", 'verified'::"text", 'rejected'::"text"])))
);


ALTER TABLE "public"."user_event_participations" OWNER TO "postgres";


COMMENT ON TABLE "public"."user_event_participations" IS 'A user''s participation in a specific event instance, with metrics, tags, and optional pin state for the Passport Highlights row.';



COMMENT ON COLUMN "public"."user_event_participations"."deleted_at" IS 'Soft-delete timestamp. NULL means the participation is live.';



COMMENT ON COLUMN "public"."user_event_participations"."passport_image_storage_path" IS 'Future private-media object path for a passport image. Batch 2 does not change metadata_payload.passport_image_url behavior; this column is additive groundwork for the later signed-URL cutover.';



CREATE TABLE IF NOT EXISTS "public"."user_exercises" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "slug" "text" NOT NULL,
    "canonical_name" "text" NOT NULL,
    "variation" "text",
    "position" "text",
    "grip" "text",
    "equipment" "text" NOT NULL,
    "logged_metrics" "text"[] NOT NULL,
    "primary_muscle" "text" NOT NULL,
    "secondary_muscles" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "movement_pattern" "text" NOT NULL,
    "plane_of_motion" "text" NOT NULL,
    "laterality" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "source" "text",
    "normalized_title" "text",
    "archived_at" timestamp with time zone,
    "performance_tags" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    CONSTRAINT "chk_ue_equipment" CHECK (("equipment" = ANY (ARRAY['Barbell'::"text", 'Dumbbell'::"text", 'Cable'::"text", 'Selectorized Machine'::"text", 'Plate-Loaded Machine'::"text", 'Bodyweight'::"text", 'Kettlebell'::"text", 'Smith Machine'::"text", 'Sandbag'::"text", 'Medicine Ball'::"text", 'Trap Bar'::"text", 'EZ Bar'::"text", 'Bands'::"text", 'Cardio Machine'::"text", 'Plate'::"text", 'Suspension'::"text", 'Other'::"text"]))),
    CONSTRAINT "chk_ue_grip" CHECK ((("grip" IS NULL) OR ("grip" = ANY (ARRAY['Neutral'::"text", 'Overhand'::"text", 'Underhand'::"text", 'Mixed'::"text"])))),
    CONSTRAINT "chk_ue_laterality" CHECK (("laterality" = ANY (ARRAY['Bilateral'::"text", 'Unilateral'::"text"]))),
    CONSTRAINT "chk_ue_logged_metrics_len" CHECK (("array_length"("logged_metrics", 1) >= 1)),
    CONSTRAINT "chk_ue_logged_metrics_vals" CHECK (("logged_metrics" <@ ARRAY['weight'::"text", 'reps'::"text", 'time'::"text", 'distance'::"text", 'calories'::"text"])),
    CONSTRAINT "chk_ue_movement_pattern" CHECK (("movement_pattern" = ANY (ARRAY['Horizontal Push'::"text", 'Vertical Push'::"text", 'Horizontal Pull'::"text", 'Vertical Pull'::"text", 'Squat'::"text", 'Hinge'::"text", 'Lunge'::"text", 'Carry'::"text", 'Isolation'::"text", 'Core'::"text", 'Locomotion'::"text"]))),
    CONSTRAINT "chk_ue_no_self_ref" CHECK ((NOT ("primary_muscle" = ANY ("secondary_muscles")))),
    CONSTRAINT "chk_ue_plane" CHECK (("plane_of_motion" = ANY (ARRAY['Sagittal'::"text", 'Frontal'::"text", 'Transverse'::"text", 'Multi-Planar'::"text"]))),
    CONSTRAINT "chk_ue_position" CHECK ((("position" IS NULL) OR ("position" = ANY (ARRAY['Seated'::"text", 'Standing'::"text", 'Lying'::"text", 'Kneeling'::"text", 'Half-Kneeling'::"text", 'Chest-Supported'::"text", 'Prone'::"text", 'Supine'::"text"])))),
    CONSTRAINT "chk_ue_primary_muscle" CHECK (("primary_muscle" = ANY (ARRAY['Chest'::"text", 'Lats'::"text", 'Upper Back'::"text", 'Lower Back'::"text", 'Front Delts'::"text", 'Side Delts'::"text", 'Rear Delts'::"text", 'Biceps'::"text", 'Triceps'::"text", 'Forearms'::"text", 'Abs'::"text", 'Obliques'::"text", 'Quads'::"text", 'Hamstrings'::"text", 'Glutes'::"text", 'Calves'::"text", 'Shins'::"text", 'Neck'::"text", 'Traps'::"text", 'Abductors'::"text", 'Adductors'::"text", 'Full Body'::"text", 'Cardio'::"text"]))),
    CONSTRAINT "chk_ue_secondary_muscles" CHECK (("secondary_muscles" <@ ARRAY['Chest'::"text", 'Lats'::"text", 'Upper Back'::"text", 'Lower Back'::"text", 'Front Delts'::"text", 'Side Delts'::"text", 'Rear Delts'::"text", 'Biceps'::"text", 'Triceps'::"text", 'Forearms'::"text", 'Abs'::"text", 'Obliques'::"text", 'Quads'::"text", 'Hamstrings'::"text", 'Glutes'::"text", 'Calves'::"text", 'Shins'::"text", 'Neck'::"text", 'Traps'::"text", 'Abductors'::"text", 'Adductors'::"text", 'Full Body'::"text", 'Cardio'::"text"])),
    CONSTRAINT "chk_ue_slug" CHECK (("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::"text")),
    CONSTRAINT "chk_ue_variation" CHECK ((("variation" IS NULL) OR ("variation" = ANY (ARRAY['Base'::"text", 'Incline'::"text", 'Decline'::"text", 'Romanian'::"text", 'Bulgarian Split'::"text", 'Deficit'::"text", 'Pause'::"text", 'Tempo'::"text", 'Sumo'::"text", 'Conventional'::"text", 'Front'::"text", 'Goblet'::"text", 'Zercher'::"text", 'Close-Grip'::"text", 'Wide-Grip'::"text", 'Neutral-Grip'::"text", 'Reverse-Grip'::"text", 'Box'::"text", 'Pin'::"text", 'Spoto'::"text", 'Snatch-Grip'::"text", 'Clean-Grip'::"text", 'Assisted'::"text", 'Weighted'::"text", 'Single-Arm'::"text", 'Single-Leg'::"text"])))),
    CONSTRAINT "user_exercises_performance_tags_check" CHECK (("performance_tags" <@ ARRAY['explosive'::"text"]))
);


ALTER TABLE "public"."user_exercises" OWNER TO "postgres";


COMMENT ON TABLE "public"."user_exercises" IS 'User-created custom exercises V2. RLS: user can only CRUD their own.';



CREATE TABLE IF NOT EXISTS "public"."user_follows" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "follower_id" "uuid" NOT NULL,
    "following_id" "uuid" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "uf_no_self" CHECK (("follower_id" <> "following_id")),
    CONSTRAINT "user_follows_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'accepted'::"text"])))
);


ALTER TABLE "public"."user_follows" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."user_posts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "post_date" "date" NOT NULL,
    "caption" "text",
    "deleted" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "image_url" "text",
    "visibility" "text",
    "post_type" "text" DEFAULT 'daily'::"text" NOT NULL,
    "workout_id" integer,
    "activity_id" bigint,
    "muscle_volumes" "jsonb",
    "hr_zone_data" "jsonb",
    "image_urls" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "passport_entry_id" "uuid",
    "passport_payload" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "media_storage_paths" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "moderation_hidden" boolean DEFAULT false NOT NULL,
    "moderation_hidden_reason" "text",
    "moderation_hidden_source" "text",
    "moderation_hidden_at" timestamp with time zone,
    "moderation_hidden_by_user_id" "uuid",
    "moderation_restored_at" timestamp with time zone,
    "moderation_restored_by_user_id" "uuid",
    CONSTRAINT "chk_user_posts_moderation_hidden_reason_len" CHECK ((("moderation_hidden_reason" IS NULL) OR ("char_length"("moderation_hidden_reason") <= 120))),
    CONSTRAINT "chk_user_posts_moderation_hidden_source" CHECK ((("moderation_hidden_source" IS NULL) OR ("moderation_hidden_source" = ANY (ARRAY['admin'::"text", 'moderator'::"text"])))),
    CONSTRAINT "user_posts_post_type_check" CHECK (("post_type" = ANY (ARRAY['daily'::"text", 'workout'::"text", 'activity'::"text", 'passport'::"text"]))),
    CONSTRAINT "user_posts_visibility_check" CHECK ((("visibility" IS NULL) OR ("visibility" = ANY (ARRAY['public'::"text", 'followers'::"text", 'nobody'::"text"]))))
);

ALTER TABLE ONLY "public"."user_posts" FORCE ROW LEVEL SECURITY;


ALTER TABLE "public"."user_posts" OWNER TO "postgres";


COMMENT ON COLUMN "public"."user_posts"."hr_zone_data" IS 'Stored heart-rate zone payload for activity posts. Defaults from the linked activity snapshot when available.';



COMMENT ON COLUMN "public"."user_posts"."media_storage_paths" IS 'Future private-media object paths for post images. Batch 2 adds the storage-path lane only; legacy image_url/image_urls remain the active read/write contract until the later media cutover.';



CREATE TABLE IF NOT EXISTS "public"."user_privacy_settings" (
    "user_id" "uuid" NOT NULL,
    "activity_visibility" "text" DEFAULT 'private'::"text" NOT NULL,
    "arena_presence_visible" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "allow_friends_arena_invites" boolean DEFAULT false NOT NULL,
    "allow_friend_search_by_handle" boolean DEFAULT false NOT NULL,
    "athlete_stats_visibility" "text" DEFAULT 'private'::"text" NOT NULL,
    "share_attribute_ratings" boolean DEFAULT false NOT NULL,
    "share_run_performances" boolean DEFAULT false NOT NULL,
    "share_lift_numbers" boolean DEFAULT false NOT NULL,
    "share_bodyweight" boolean DEFAULT false NOT NULL,
    "share_heart_rate" boolean DEFAULT false NOT NULL,
    "share_training_history" boolean DEFAULT false NOT NULL,
    CONSTRAINT "user_privacy_settings_activity_visibility_check" CHECK (("activity_visibility" = ANY (ARRAY['private'::"text", 'friends'::"text", 'public'::"text"]))),
    CONSTRAINT "user_privacy_settings_athlete_stats_visibility_check" CHECK (("athlete_stats_visibility" = ANY (ARRAY['private'::"text", 'friends'::"text", 'public'::"text"])))
);


ALTER TABLE "public"."user_privacy_settings" OWNER TO "postgres";


COMMENT ON COLUMN "public"."user_privacy_settings"."arena_presence_visible" IS 'Opt-in: show Arena active status to accepted friends. Defaults false.';



COMMENT ON COLUMN "public"."user_privacy_settings"."allow_friends_arena_invites" IS 'Opt-in: allow accepted friends to invite this user to Arena rooms. Defaults false.';



COMMENT ON COLUMN "public"."user_privacy_settings"."allow_friend_search_by_handle" IS 'Opt-in: allow exact @handle friend search. Defaults false; no wildcard, UUID, or email search.';



COMMENT ON COLUMN "public"."user_privacy_settings"."athlete_stats_visibility" IS 'Audience gate for future athlete-stat views. Category opt-ins are enforced separately.';



COMMENT ON COLUMN "public"."user_privacy_settings"."share_bodyweight" IS 'Sensitive field opt-in. False by default and never implied by athlete_stats_visibility.';



COMMENT ON COLUMN "public"."user_privacy_settings"."share_heart_rate" IS 'Sensitive field opt-in. False by default and never implied by athlete_stats_visibility.';



CREATE TABLE IF NOT EXISTS "public"."user_profiles" (
    "id" "uuid" NOT NULL,
    "display_name" "text",
    "date_of_birth" "date",
    "sex" "text",
    "timezone" "text" DEFAULT 'America/New_York'::"text",
    "location" "text",
    "language" "text" DEFAULT 'en'::"text",
    "unit_system" "text" DEFAULT 'imperial'::"text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "username" "text",
    "avatar_url" "text",
    "bio" "text",
    "is_public" boolean DEFAULT false NOT NULL,
    "last_username_change" timestamp with time zone,
    "privacy_settings" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "training_window_start" time without time zone DEFAULT '06:00:00'::time without time zone,
    "training_window_end" time without time zone,
    "show_hardware" "text" DEFAULT 'followers'::"text" NOT NULL,
    "height_cm" double precision,
    "baseline_activity_tier" "text",
    "onboarding_completed_at" timestamp with time zone,
    "max_heart_rate_bpm" integer,
    "arena_visual_loadout" "jsonb" DEFAULT '{"bike": {"frame": "#3aa7ff", "accent": "#54d68a", "bottle": "#dceef0", "finish": "gloss", "preset": "saker-road", "barTape": "#10191d", "wheelStyle": "classic"}, "version": 2, "character": {"hair": "#2b1a12", "shoes": "#fff1c6", "accent": "#54d68a", "helmet": "#fff1c6", "preset": "saker-blue", "skinTone": "#f2d5b3", "kitPrimary": "#3aa7ff", "modularMen": {"body": "casual-hoodie", "feet": "casual-hoodie", "head": "casual-hoodie", "legs": "casual-hoodie"}, "kitSecondary": "#fff1c6"}, "companion": {"side": "right", "type": "none", "variant": "none"}, "updatedAt": null, "rigProfile": "quaternius-mannequin-bike-single-mesh-v1", "schemaVersion": 1, "preferredAvatarType": "bike"}'::"jsonb" NOT NULL,
    "arena_rider_settings" "jsonb",
    "manual_goals" "text",
    "manual_injuries_limitations" "text",
    "manual_training_schedule_constraints" "text",
    "manual_equipment_constraints" "text",
    "manual_coach_notes" "text",
    "manual_experience_level" "text",
    CONSTRAINT "chk_user_profiles_show_hardware" CHECK (("show_hardware" = ANY (ARRAY['public'::"text", 'followers'::"text", 'private'::"text"]))),
    CONSTRAINT "user_profiles_arena_rider_settings_shape_chk" CHECK ((("arena_rider_settings" IS NULL) OR (("jsonb_typeof"("arena_rider_settings") = 'object'::"text") AND ("char_length"(("arena_rider_settings")::"text") <= 4096) AND COALESCE(("jsonb_typeof"(("arena_rider_settings" -> 'schemaVersion'::"text")) = 'number'::"text"), false) AND COALESCE(((("arena_rider_settings" ->> 'schemaVersion'::"text"))::numeric = (1)::numeric), false) AND COALESCE(("jsonb_typeof"(("arena_rider_settings" -> 'riderWeightKg'::"text")) = 'number'::"text"), false) AND COALESCE((((("arena_rider_settings" ->> 'riderWeightKg'::"text"))::numeric >= (35)::numeric) AND ((("arena_rider_settings" ->> 'riderWeightKg'::"text"))::numeric <= (220)::numeric)), false) AND COALESCE((("arena_rider_settings" ->> 'preferredUnits'::"text") = ANY (ARRAY['metric'::"text", 'imperial'::"text"])), false) AND COALESCE(("jsonb_typeof"(("arena_rider_settings" -> 'bikeWeightKg'::"text")) = 'number'::"text"), false) AND COALESCE((((("arena_rider_settings" ->> 'bikeWeightKg'::"text"))::numeric >= (4)::numeric) AND ((("arena_rider_settings" ->> 'bikeWeightKg'::"text"))::numeric <= (40)::numeric)), false) AND COALESCE((("arena_rider_settings" ->> 'bikeSetupPreset'::"text") = ANY (ARRAY['road_fitness'::"text", 'upright_comfort'::"text", 'aero_fast'::"text", 'gravel_heavy'::"text"])), false) AND COALESCE(("jsonb_typeof"(("arena_rider_settings" -> 'advanced'::"text")) = 'object'::"text"), false) AND ((NOT (("arena_rider_settings" -> 'advanced'::"text") ? 'cda'::"text")) OR ("jsonb_typeof"(("arena_rider_settings" #> '{advanced,cda}'::"text"[])) = 'null'::"text") OR (("jsonb_typeof"(("arena_rider_settings" #> '{advanced,cda}'::"text"[])) = 'number'::"text") AND (((("arena_rider_settings" #>> '{advanced,cda}'::"text"[]))::numeric >= 0.15) AND ((("arena_rider_settings" #>> '{advanced,cda}'::"text"[]))::numeric <= 0.8)))) AND ((NOT (("arena_rider_settings" -> 'advanced'::"text") ? 'rollingResistanceCoefficient'::"text")) OR ("jsonb_typeof"(("arena_rider_settings" #> '{advanced,rollingResistanceCoefficient}'::"text"[])) = 'null'::"text") OR (("jsonb_typeof"(("arena_rider_settings" #> '{advanced,rollingResistanceCoefficient}'::"text"[])) = 'number'::"text") AND (((("arena_rider_settings" #>> '{advanced,rollingResistanceCoefficient}'::"text"[]))::numeric >= 0.001) AND ((("arena_rider_settings" #>> '{advanced,rollingResistanceCoefficient}'::"text"[]))::numeric <= 0.025)))) AND ((NOT ("arena_rider_settings" ? 'updatedAt'::"text")) OR ("jsonb_typeof"(("arena_rider_settings" -> 'updatedAt'::"text")) = ANY (ARRAY['string'::"text", 'null'::"text"])))))),
    CONSTRAINT "user_profiles_arena_visual_loadout_object_chk" CHECK (("jsonb_typeof"("arena_visual_loadout") = 'object'::"text")),
    CONSTRAINT "user_profiles_arena_visual_loadout_shape_chk" CHECK ((("arena_visual_loadout" @> '{"version": 2, "schemaVersion": 1}'::"jsonb") AND ((NOT ("arena_visual_loadout" ? 'updatedAt'::"text")) OR ("jsonb_typeof"(("arena_visual_loadout" -> 'updatedAt'::"text")) = ANY (ARRAY['string'::"text", 'null'::"text"]))) AND COALESCE((("arena_visual_loadout" ->> 'rigProfile'::"text") = ANY (ARRAY['quaternius-mannequin-bike-single-mesh-v1'::"text", 'quaternius-ultimate-modular-men-v1'::"text", 'spectator-marker-v1'::"text"])), false) AND COALESCE((("arena_visual_loadout" ->> 'preferredAvatarType'::"text") = ANY (ARRAY['bike'::"text", 'runner'::"text", 'spectator'::"text"])), false) AND ((("arena_visual_loadout" ->> 'rigProfile'::"text") <> 'quaternius-ultimate-modular-men-v1'::"text") OR (("arena_visual_loadout" ->> 'preferredAvatarType'::"text") = 'runner'::"text")) AND COALESCE(("jsonb_typeof"(("arena_visual_loadout" -> 'character'::"text")) = 'object'::"text"), false) AND COALESCE(("jsonb_typeof"(("arena_visual_loadout" -> 'bike'::"text")) = 'object'::"text"), false) AND COALESCE(("jsonb_typeof"(("arena_visual_loadout" -> 'companion'::"text")) = 'object'::"text"), false) AND COALESCE((("arena_visual_loadout" #>> '{character,modularMen,head}'::"text"[]) = ANY (ARRAY['adventurer'::"text", 'beach'::"text", 'casual-hoodie'::"text", 'casual-2'::"text", 'farmer'::"text", 'king'::"text", 'punk'::"text", 'spacesuit'::"text", 'suit'::"text", 'swat'::"text", 'worker'::"text"])), false) AND COALESCE((("arena_visual_loadout" #>> '{character,modularMen,body}'::"text"[]) = ANY (ARRAY['adventurer'::"text", 'beach'::"text", 'casual-hoodie'::"text", 'casual-2'::"text", 'farmer'::"text", 'king'::"text", 'punk'::"text", 'spacesuit'::"text", 'suit'::"text", 'swat'::"text", 'worker'::"text"])), false) AND COALESCE((("arena_visual_loadout" #>> '{character,modularMen,legs}'::"text"[]) = ANY (ARRAY['adventurer'::"text", 'beach'::"text", 'casual-hoodie'::"text", 'casual-2'::"text", 'farmer'::"text", 'king'::"text", 'punk'::"text", 'spacesuit'::"text", 'suit'::"text", 'swat'::"text", 'worker'::"text"])), false) AND COALESCE((("arena_visual_loadout" #>> '{character,modularMen,feet}'::"text"[]) = ANY (ARRAY['adventurer'::"text", 'beach'::"text", 'casual-hoodie'::"text", 'casual-2'::"text", 'farmer'::"text", 'king'::"text", 'punk'::"text", 'spacesuit'::"text", 'suit'::"text", 'swat'::"text", 'worker'::"text"])), false) AND COALESCE((("arena_visual_loadout" #>> '{bike,finish}'::"text"[]) = ANY (ARRAY['matte'::"text", 'gloss'::"text", 'metallic'::"text"])), false) AND COALESCE((("arena_visual_loadout" #>> '{bike,wheelStyle}'::"text"[]) = ANY (ARRAY['classic'::"text", 'deep'::"text", 'aero'::"text"])), false) AND COALESCE((("arena_visual_loadout" #>> '{companion,type}'::"text"[]) = ANY (ARRAY['none'::"text", 'dog'::"text", 'cat'::"text", 'drone'::"text"])), false) AND COALESCE((("arena_visual_loadout" #>> '{companion,side}'::"text"[]) = ANY (ARRAY['left'::"text", 'right'::"text"])), false))),
    CONSTRAINT "user_profiles_arena_visual_loadout_size_chk" CHECK (("octet_length"(("arena_visual_loadout")::"text") <= 8192)),
    CONSTRAINT "user_profiles_baseline_activity_tier_check" CHECK ((("baseline_activity_tier" IS NULL) OR ("baseline_activity_tier" = ANY (ARRAY['sedentary'::"text", 'light'::"text", 'moderate'::"text", 'high'::"text"])))),
    CONSTRAINT "user_profiles_bio_check" CHECK (("char_length"("bio") <= 300)),
    CONSTRAINT "user_profiles_height_cm_check" CHECK ((("height_cm" IS NULL) OR (("height_cm" >= (50)::double precision) AND ("height_cm" <= (260)::double precision)))),
    CONSTRAINT "user_profiles_manual_context_length_check" CHECK (((("manual_goals" IS NULL) OR ("char_length"("manual_goals") <= 2000)) AND (("manual_injuries_limitations" IS NULL) OR ("char_length"("manual_injuries_limitations") <= 2000)) AND (("manual_training_schedule_constraints" IS NULL) OR ("char_length"("manual_training_schedule_constraints") <= 2000)) AND (("manual_equipment_constraints" IS NULL) OR ("char_length"("manual_equipment_constraints") <= 2000)) AND (("manual_coach_notes" IS NULL) OR ("char_length"("manual_coach_notes") <= 2000)) AND (("manual_experience_level" IS NULL) OR ("char_length"("manual_experience_level") <= 80)))),
    CONSTRAINT "user_profiles_max_heart_rate_bpm_check" CHECK ((("max_heart_rate_bpm" IS NULL) OR (("max_heart_rate_bpm" >= 80) AND ("max_heart_rate_bpm" <= 240)))),
    CONSTRAINT "user_profiles_max_heart_rate_bpm_range" CHECK ((("max_heart_rate_bpm" IS NULL) OR (("max_heart_rate_bpm" >= 80) AND ("max_heart_rate_bpm" <= 240)))),
    CONSTRAINT "user_profiles_sex_check" CHECK (("sex" = ANY (ARRAY['male'::"text", 'female'::"text", 'other'::"text", 'prefer_not_to_say'::"text"]))),
    CONSTRAINT "user_profiles_unit_system_check" CHECK (("unit_system" = ANY (ARRAY['metric'::"text", 'imperial'::"text"]))),
    CONSTRAINT "user_profiles_username_check" CHECK (("username" ~ '^[a-z0-9_]{3,24}$'::"text"))
);


ALTER TABLE "public"."user_profiles" OWNER TO "postgres";


COMMENT ON COLUMN "public"."user_profiles"."privacy_settings" IS 'Per-section visibility: show_workouts, show_routines, show_nutrition, show_sleep, allow_compare. Values: public, followers, nobody. Missing keys default to followers.';



COMMENT ON COLUMN "public"."user_profiles"."show_hardware" IS 'Passport visibility setting: public, followers, private.';



COMMENT ON COLUMN "public"."user_profiles"."onboarding_completed_at" IS 'Set when the user finishes the v1 first-run onboarding flow.';



COMMENT ON COLUMN "public"."user_profiles"."max_heart_rate_bpm" IS 'User-configured max heart rate used to snapshot cardio heart-rate zones for newly logged activities.';



CREATE TABLE IF NOT EXISTS "public"."user_progression_states" (
    "user_id" "uuid" NOT NULL,
    "schema_version" integer DEFAULT 1 NOT NULL,
    "state" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "user_progression_states_schema_version_check" CHECK (("schema_version" = 1)),
    CONSTRAINT "user_progression_states_state_is_object" CHECK (("jsonb_typeof"("state") = 'object'::"text"))
);


ALTER TABLE "public"."user_progression_states" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."user_roles" (
    "user_id" "uuid" NOT NULL,
    "role" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "user_roles_role_check" CHECK (("role" = ANY (ARRAY['admin'::"text", 'moderator'::"text"])))
);


ALTER TABLE "public"."user_roles" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."user_settings" (
    "id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "nutrition_module_enabled" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "daily_recap_post_enabled" boolean DEFAULT false NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "unit_system" "text" DEFAULT 'imperial'::"text" NOT NULL,
    "weight_unit" "text" DEFAULT 'lbs'::"text" NOT NULL,
    "distance_unit" "text" DEFAULT 'mi'::"text" NOT NULL,
    "height_unit" "text" DEFAULT 'ft_in'::"text" NOT NULL,
    "temperature_unit" "text" DEFAULT 'F'::"text" NOT NULL,
    "date_format" "text" DEFAULT 'YYYY-MM-DD'::"text" NOT NULL,
    "theme" "text" DEFAULT 'system'::"text" NOT NULL,
    "notifications_enabled" boolean DEFAULT true NOT NULL,
    "preferred_effort_mode" "text" DEFAULT 'none'::"text" NOT NULL,
    CONSTRAINT "user_settings_date_format_check" CHECK (("date_format" = ANY (ARRAY['YYYY-MM-DD'::"text", 'MM/DD/YYYY'::"text", 'DD/MM/YYYY'::"text"]))),
    CONSTRAINT "user_settings_distance_unit_check" CHECK (("distance_unit" = ANY (ARRAY['km'::"text", 'mi'::"text"]))),
    CONSTRAINT "user_settings_height_unit_check" CHECK (("height_unit" = ANY (ARRAY['cm'::"text", 'ft_in'::"text"]))),
    CONSTRAINT "user_settings_id_user_id_match" CHECK (("id" = "user_id")),
    CONSTRAINT "user_settings_preferred_effort_mode_check" CHECK (("preferred_effort_mode" = ANY (ARRAY['none'::"text", 'rpe'::"text", 'rir'::"text"]))),
    CONSTRAINT "user_settings_temperature_unit_check" CHECK (("temperature_unit" = ANY (ARRAY['C'::"text", 'F'::"text"]))),
    CONSTRAINT "user_settings_theme_check" CHECK (("theme" = ANY (ARRAY['light'::"text", 'dark'::"text", 'system'::"text"]))),
    CONSTRAINT "user_settings_unit_system_check" CHECK (("unit_system" = ANY (ARRAY['metric'::"text", 'imperial'::"text"]))),
    CONSTRAINT "user_settings_weight_unit_check" CHECK (("weight_unit" = ANY (ARRAY['kg'::"text", 'lbs'::"text"])))
);


ALTER TABLE "public"."user_settings" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."user_template_preferences" (
    "user_id" "uuid" NOT NULL,
    "template_id" "uuid" NOT NULL,
    "is_pinned" boolean DEFAULT false NOT NULL,
    "visibility_state" "text" DEFAULT 'visible'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "user_template_preferences_visibility_check" CHECK (("visibility_state" = ANY (ARRAY['visible'::"text", 'hidden'::"text"])))
);


ALTER TABLE "public"."user_template_preferences" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."water_logs" (
    "id" integer NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "amount_ml" integer NOT NULL,
    "logged_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    CONSTRAINT "water_logs_amount_ml_check" CHECK (("amount_ml" > 0))
);


ALTER TABLE "public"."water_logs" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."water_logs_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."water_logs_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."water_logs_id_seq" OWNED BY "public"."water_logs"."id";



CREATE TABLE IF NOT EXISTS "public"."weight_goals" (
    "id" bigint NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "starting_weight_kg" double precision NOT NULL,
    "target_weight_kg" double precision NOT NULL,
    "start_date" "date" DEFAULT CURRENT_DATE NOT NULL,
    "target_date" "date" NOT NULL,
    "weigh_in_weekday" integer DEFAULT 1 NOT NULL,
    "mode" "text" DEFAULT 'static'::"text" NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "weight_goals_check" CHECK (("target_date" >= "start_date")),
    CONSTRAINT "weight_goals_mode_check" CHECK (("mode" = ANY (ARRAY['static'::"text", 'adaptive'::"text"]))),
    CONSTRAINT "weight_goals_starting_weight_kg_check" CHECK (("starting_weight_kg" > (0)::double precision)),
    CONSTRAINT "weight_goals_target_weight_kg_check" CHECK (("target_weight_kg" > (0)::double precision)),
    CONSTRAINT "weight_goals_weigh_in_weekday_check" CHECK ((("weigh_in_weekday" >= 1) AND ("weigh_in_weekday" <= 7)))
);


ALTER TABLE "public"."weight_goals" OWNER TO "postgres";


ALTER TABLE "public"."weight_goals" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."weight_goals_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."weight_logs" (
    "id" bigint NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "weight_kg" double precision NOT NULL,
    "logged_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "log_source" "text" DEFAULT 'manual'::"text" NOT NULL
);


ALTER TABLE "public"."weight_logs" OWNER TO "postgres";


COMMENT ON COLUMN "public"."weight_logs"."log_source" IS 'Source tag: manual | macrofactor_import | health_connect';



ALTER TABLE "public"."weight_logs" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."weight_logs_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



ALTER TABLE "public"."workout_exercises" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."workout_exercises_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



ALTER TABLE "public"."workout_sessions" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."workout_sessions_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



ALTER TABLE "public"."workouts" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."workouts_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



ALTER TABLE ONLY "public"."library_favorites" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."library_favorites_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."recipe_ingredients" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."recipe_ingredients_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."recipes" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."recipes_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."water_logs" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."water_logs_id_seq"'::"regclass");



ALTER TABLE ONLY "private"."performance_recompute_queue"
    ADD CONSTRAINT "performance_recompute_queue_pkey" PRIMARY KEY ("user_id");



ALTER TABLE ONLY "private"."performance_scoring_versions"
    ADD CONSTRAINT "performance_scoring_versions_config_hash_key" UNIQUE ("config_hash");



ALTER TABLE ONLY "private"."performance_scoring_versions"
    ADD CONSTRAINT "performance_scoring_versions_pkey" PRIMARY KEY ("version_key");



ALTER TABLE ONLY "public"."account_deletion_requests"
    ADD CONSTRAINT "account_deletion_requests_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."account_deletion_requests"
    ADD CONSTRAINT "account_deletion_requests_user_id_key" UNIQUE ("user_id");



ALTER TABLE ONLY "public"."activity_performance_efforts"
    ADD CONSTRAINT "activity_performance_efforts_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."activity_performance_efforts"
    ADD CONSTRAINT "activity_performance_efforts_user_id_source_type_source_id__key" UNIQUE ("user_id", "source_type", "source_id", "effort_key", "scoring_version");



ALTER TABLE ONLY "public"."activity_performance_exclusions"
    ADD CONSTRAINT "activity_performance_exclusio_user_id_source_type_source_id_key" UNIQUE ("user_id", "source_type", "source_id");



ALTER TABLE ONLY "public"."activity_performance_exclusions"
    ADD CONSTRAINT "activity_performance_exclusions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."admin_audit_logs"
    ADD CONSTRAINT "admin_audit_logs_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."arena_event_entries"
    ADD CONSTRAINT "arena_event_entries_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."arena_event_host_grants"
    ADD CONSTRAINT "arena_event_host_grants_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."arena_event_host_grants"
    ADD CONSTRAINT "arena_event_host_grants_user_id_key" UNIQUE ("user_id");



ALTER TABLE ONLY "public"."arena_event_results"
    ADD CONSTRAINT "arena_event_results_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."arena_event_waves"
    ADD CONSTRAINT "arena_event_waves_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."arena_events"
    ADD CONSTRAINT "arena_events_invite_code_key" UNIQUE ("invite_code");



ALTER TABLE ONLY "public"."arena_events"
    ADD CONSTRAINT "arena_events_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."arena_room_participants"
    ADD CONSTRAINT "arena_room_participants_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."arena_rooms"
    ADD CONSTRAINT "arena_rooms_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."arena_rooms"
    ADD CONSTRAINT "arena_rooms_room_code_key" UNIQUE ("room_code");



ALTER TABLE ONLY "public"."arena_session_summaries"
    ADD CONSTRAINT "arena_session_summaries_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."arena_worlds"
    ADD CONSTRAINT "arena_worlds_pkey" PRIMARY KEY ("key");



ALTER TABLE ONLY "public"."athlete_attribute_snapshots"
    ADD CONSTRAINT "athlete_attribute_snapshots_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."athlete_attribute_snapshots"
    ADD CONSTRAINT "athlete_attribute_snapshots_user_id_as_of_date_scoring_vers_key" UNIQUE ("user_id", "as_of_date", "scoring_version", "attribute_key");



ALTER TABLE ONLY "public"."athlete_daily_metrics"
    ADD CONSTRAINT "athlete_daily_metrics_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."athlete_daily_metrics"
    ADD CONSTRAINT "athlete_daily_metrics_user_id_metric_date_scoring_version_key" UNIQUE ("user_id", "metric_date", "scoring_version");



ALTER TABLE ONLY "public"."athlete_records"
    ADD CONSTRAINT "athlete_records_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."athlete_records"
    ADD CONSTRAINT "athlete_records_user_id_scoring_version_scope_record_key_key" UNIQUE ("user_id", "scoring_version", "scope", "record_key");



ALTER TABLE ONLY "public"."athlete_trial_previews"
    ADD CONSTRAINT "athlete_trial_previews_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."athlete_trial_previews"
    ADD CONSTRAINT "athlete_trial_previews_user_id_week_start_scoring_version_key" UNIQUE ("user_id", "week_start", "scoring_version");



ALTER TABLE ONLY "public"."banned_words"
    ADD CONSTRAINT "banned_words_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."banned_words"
    ADD CONSTRAINT "banned_words_word_key" UNIQUE ("word");



ALTER TABLE ONLY "public"."comment_likes"
    ADD CONSTRAINT "cl_unique" UNIQUE ("comment_id", "user_id");



ALTER TABLE ONLY "public"."comment_likes"
    ADD CONSTRAINT "comment_likes_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."content_reports"
    ADD CONSTRAINT "content_reports_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."custom_foods"
    ADD CONSTRAINT "custom_foods_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."equipment_brands"
    ADD CONSTRAINT "equipment_brands_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."equipment_exercise_links"
    ADD CONSTRAINT "equipment_exercise_links_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."equipment_instances"
    ADD CONSTRAINT "equipment_instances_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."equipment_models"
    ADD CONSTRAINT "equipment_models_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."event_instances"
    ADD CONSTRAINT "event_instances_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."event_share_tokens"
    ADD CONSTRAINT "event_share_tokens_pkey" PRIMARY KEY ("token");



ALTER TABLE ONLY "public"."exercise_equipment_defaults"
    ADD CONSTRAINT "exercise_equipment_defaults_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."exercise_sets"
    ADD CONSTRAINT "exercise_sets_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."exercises"
    ADD CONSTRAINT "exercises_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."exercises"
    ADD CONSTRAINT "exercises_slug_key" UNIQUE ("slug");



ALTER TABLE ONLY "public"."fasting_sessions"
    ADD CONSTRAINT "fasting_sessions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."food_cache_flags"
    ADD CONSTRAINT "food_cache_flags_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."food_cache"
    ADD CONSTRAINT "food_cache_pkey" PRIMARY KEY ("barcode");



ALTER TABLE ONLY "public"."food_flag_reviews"
    ADD CONSTRAINT "food_flag_reviews_pkey" PRIMARY KEY ("barcode");



ALTER TABLE ONLY "public"."food_flags"
    ADD CONSTRAINT "food_flags_barcode_user_id_key" UNIQUE ("barcode", "user_id");



ALTER TABLE ONLY "public"."food_flags"
    ADD CONSTRAINT "food_flags_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."food_log_client_requests"
    ADD CONSTRAINT "food_log_client_requests_pkey" PRIMARY KEY ("request_id", "user_id");



ALTER TABLE ONLY "public"."food_log_rate_limit_events"
    ADD CONSTRAINT "food_log_rate_limit_events_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."food_logs"
    ADD CONSTRAINT "food_logs_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."health_activities"
    ADD CONSTRAINT "health_activities_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."health_activities"
    ADD CONSTRAINT "health_activities_user_id_external_id_key" UNIQUE ("user_id", "external_id");



ALTER TABLE ONLY "public"."health_daily_summaries"
    ADD CONSTRAINT "health_daily_summaries_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."health_daily_summaries"
    ADD CONSTRAINT "health_daily_summaries_user_id_summary_date_key" UNIQUE ("user_id", "summary_date");



ALTER TABLE ONLY "public"."library_favorites"
    ADD CONSTRAINT "library_favorites_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."moderation_action_log"
    ADD CONSTRAINT "moderation_action_log_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."notifications"
    ADD CONSTRAINT "notifications_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."nutrition_checkins"
    ADD CONSTRAINT "nutrition_checkins_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."nutrition_checkins"
    ADD CONSTRAINT "nutrition_checkins_plan_id_week_start_week_end_key" UNIQUE ("plan_id", "week_start", "week_end");



ALTER TABLE ONLY "public"."nutrition_goal_plans"
    ADD CONSTRAINT "nutrition_goal_plans_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."nutrition_goal_preferences"
    ADD CONSTRAINT "nutrition_goal_preferences_pkey" PRIMARY KEY ("user_id");



ALTER TABLE ONLY "public"."nutrition_goal_targets"
    ADD CONSTRAINT "nutrition_goal_targets_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."nutrition_goal_targets"
    ADD CONSTRAINT "nutrition_goal_targets_plan_id_day_of_week_key" UNIQUE ("plan_id", "day_index");



ALTER TABLE ONLY "public"."official_events"
    ADD CONSTRAINT "official_events_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."post_likes"
    ADD CONSTRAINT "pl_unique" UNIQUE ("post_id", "user_id");



ALTER TABLE ONLY "public"."plan_sessions"
    ADD CONSTRAINT "plan_sessions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."planned_recovery_sessions"
    ADD CONSTRAINT "planned_recovery_sessions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."planned_workout_exercises"
    ADD CONSTRAINT "planned_workout_exercises_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."planned_workout_sets"
    ADD CONSTRAINT "planned_workout_sets_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."planned_workout_steps"
    ADD CONSTRAINT "planned_workout_steps_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."planned_workouts"
    ADD CONSTRAINT "planned_workouts_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."post_comments"
    ADD CONSTRAINT "post_comments_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."post_likes"
    ADD CONSTRAINT "post_likes_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."recipe_ingredients"
    ADD CONSTRAINT "recipe_ingredients_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."recipes"
    ADD CONSTRAINT "recipes_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."recovery_sessions"
    ADD CONSTRAINT "recovery_sessions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."routine_exercises"
    ADD CONSTRAINT "routine_exercises_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."routine_sets"
    ADD CONSTRAINT "routine_sets_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."routines"
    ADD CONSTRAINT "routines_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."social_account_moderation"
    ADD CONSTRAINT "social_account_moderation_pkey" PRIMARY KEY ("user_id");



ALTER TABLE ONLY "public"."sport_types"
    ADD CONSTRAINT "sport_types_pkey" PRIMARY KEY ("key");



ALTER TABLE ONLY "public"."tdee_excluded_days"
    ADD CONSTRAINT "tdee_excluded_days_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."tdee_excluded_days"
    ADD CONSTRAINT "tdee_excluded_days_user_id_excluded_date_key" UNIQUE ("user_id", "excluded_date");



ALTER TABLE ONLY "public"."tdee_history"
    ADD CONSTRAINT "tdee_history_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."tdee_history"
    ADD CONSTRAINT "tdee_history_user_id_measured_date_key" UNIQUE ("user_id", "measured_date");



ALTER TABLE ONLY "public"."template_versions"
    ADD CONSTRAINT "template_versions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."template_versions"
    ADD CONSTRAINT "template_versions_template_version_unique" UNIQUE ("template_id", "version_number");



ALTER TABLE ONLY "public"."templates"
    ADD CONSTRAINT "templates_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."training_programs"
    ADD CONSTRAINT "training_programs_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."user_blocks"
    ADD CONSTRAINT "ub_unique" UNIQUE ("blocker_id", "blocked_id");



ALTER TABLE ONLY "public"."user_follows"
    ADD CONSTRAINT "uf_unique" UNIQUE ("follower_id", "following_id");



ALTER TABLE ONLY "public"."food_cache_flags"
    ADD CONSTRAINT "uq_flag_per_user" UNIQUE ("barcode", "user_id");



ALTER TABLE ONLY "public"."user_blocks"
    ADD CONSTRAINT "user_blocks_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."user_event_participations"
    ADD CONSTRAINT "user_event_participations_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."user_exercises"
    ADD CONSTRAINT "user_exercises_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."user_exercises"
    ADD CONSTRAINT "user_exercises_user_id_slug_key" UNIQUE ("user_id", "slug");



ALTER TABLE ONLY "public"."user_follows"
    ADD CONSTRAINT "user_follows_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."user_posts"
    ADD CONSTRAINT "user_posts_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."user_privacy_settings"
    ADD CONSTRAINT "user_privacy_settings_pkey" PRIMARY KEY ("user_id");



ALTER TABLE ONLY "public"."user_profiles"
    ADD CONSTRAINT "user_profiles_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."user_profiles"
    ADD CONSTRAINT "user_profiles_username_key" UNIQUE ("username");



ALTER TABLE ONLY "public"."user_progression_states"
    ADD CONSTRAINT "user_progression_states_pkey" PRIMARY KEY ("user_id");



ALTER TABLE ONLY "public"."user_roles"
    ADD CONSTRAINT "user_roles_pkey" PRIMARY KEY ("user_id");



ALTER TABLE ONLY "public"."user_settings"
    ADD CONSTRAINT "user_settings_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."user_settings"
    ADD CONSTRAINT "user_settings_user_id_key" UNIQUE ("user_id");



ALTER TABLE ONLY "public"."user_template_preferences"
    ADD CONSTRAINT "user_template_preferences_pkey" PRIMARY KEY ("user_id", "template_id");



ALTER TABLE ONLY "public"."water_logs"
    ADD CONSTRAINT "water_logs_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."weight_goals"
    ADD CONSTRAINT "weight_goals_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."weight_logs"
    ADD CONSTRAINT "weight_logs_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."workout_exercises"
    ADD CONSTRAINT "workout_exercises_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."workout_sessions"
    ADD CONSTRAINT "workout_sessions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."workouts"
    ADD CONSTRAINT "workouts_pkey" PRIMARY KEY ("id");



CREATE INDEX "performance_recompute_queue_requested_idx" ON "private"."performance_recompute_queue" USING "btree" ("requested_at");



CREATE INDEX "performance_scoring_versions_approved_by_idx" ON "private"."performance_scoring_versions" USING "btree" ("approved_by") WHERE ("approved_by" IS NOT NULL);



CREATE UNIQUE INDEX "performance_scoring_versions_one_active_idx" ON "private"."performance_scoring_versions" USING "btree" ("is_active") WHERE "is_active";



CREATE INDEX "activity_performance_efforts_user_date_idx" ON "public"."activity_performance_efforts" USING "btree" ("user_id", "achieved_at" DESC);



CREATE INDEX "activity_performance_exclusions_user_active_idx" ON "public"."activity_performance_exclusions" USING "btree" ("user_id", "source_type", "source_id") WHERE ("restored_at" IS NULL);



CREATE INDEX "admin_audit_logs_action_idx" ON "public"."admin_audit_logs" USING "btree" ("action", "created_at" DESC);



CREATE INDEX "admin_audit_logs_admin_user_idx" ON "public"."admin_audit_logs" USING "btree" ("admin_user_id", "created_at" DESC);



CREATE INDEX "admin_audit_logs_created_at_idx" ON "public"."admin_audit_logs" USING "btree" ("created_at" DESC);



CREATE INDEX "admin_audit_logs_target_table_idx" ON "public"."admin_audit_logs" USING "btree" ("target_table", "created_at" DESC);



CREATE UNIQUE INDEX "arena_event_entries_event_user_uidx" ON "public"."arena_event_entries" USING "btree" ("event_id", "user_id");



CREATE INDEX "arena_event_entries_event_wave_idx" ON "public"."arena_event_entries" USING "btree" ("event_id", "wave_id", "status");



CREATE UNIQUE INDEX "arena_event_entries_participant_unique_idx" ON "public"."arena_event_entries" USING "btree" ("participant_id") WHERE ("participant_id" IS NOT NULL);



CREATE INDEX "arena_event_entries_room_id_idx" ON "public"."arena_event_entries" USING "btree" ("room_id") WHERE ("room_id" IS NOT NULL);



CREATE INDEX "arena_event_entries_user_id_idx" ON "public"."arena_event_entries" USING "btree" ("user_id") WHERE ("user_id" IS NOT NULL);



CREATE INDEX "arena_event_entries_user_idx" ON "public"."arena_event_entries" USING "btree" ("user_id", "created_at" DESC);



CREATE UNIQUE INDEX "arena_event_entries_wave_user_active_idx" ON "public"."arena_event_entries" USING "btree" ("wave_id", "user_id") WHERE (("user_id" IS NOT NULL) AND ("status" <> ALL (ARRAY['left'::"text", 'cancelled'::"text"])));



CREATE INDEX "arena_event_host_grants_granted_by_user_id_idx" ON "public"."arena_event_host_grants" USING "btree" ("granted_by_user_id") WHERE ("granted_by_user_id" IS NOT NULL);



CREATE INDEX "arena_event_results_activity_summary_id_idx" ON "public"."arena_event_results" USING "btree" ("activity_summary_id") WHERE ("activity_summary_id" IS NOT NULL);



CREATE INDEX "arena_event_results_entry_id_idx" ON "public"."arena_event_results" USING "btree" ("entry_id") WHERE ("entry_id" IS NOT NULL);



CREATE INDEX "arena_event_results_event_rank_idx" ON "public"."arena_event_results" USING "btree" ("event_id", "rank");



CREATE UNIQUE INDEX "arena_event_results_event_user_uidx" ON "public"."arena_event_results" USING "btree" ("event_id", "user_id");



CREATE INDEX "arena_event_results_event_wave_rank_idx" ON "public"."arena_event_results" USING "btree" ("event_id", "wave_id", "rank") WHERE ("rank" IS NOT NULL);



CREATE INDEX "arena_event_results_participant_id_idx" ON "public"."arena_event_results" USING "btree" ("participant_id") WHERE ("participant_id" IS NOT NULL);



CREATE INDEX "arena_event_results_session_summary_id_idx" ON "public"."arena_event_results" USING "btree" ("session_summary_id") WHERE ("session_summary_id" IS NOT NULL);



CREATE INDEX "arena_event_results_user_id_idx" ON "public"."arena_event_results" USING "btree" ("user_id") WHERE ("user_id" IS NOT NULL);



CREATE UNIQUE INDEX "arena_event_results_wave_entry_unique_idx" ON "public"."arena_event_results" USING "btree" ("wave_id", "entry_id") WHERE ("entry_id" IS NOT NULL);



CREATE UNIQUE INDEX "arena_event_results_wave_participant_unique_idx" ON "public"."arena_event_results" USING "btree" ("wave_id", "participant_id") WHERE ("participant_id" IS NOT NULL);



CREATE INDEX "arena_event_waves_event_sort_idx" ON "public"."arena_event_waves" USING "btree" ("event_id", "sort_order", "scheduled_start_at");



CREATE UNIQUE INDEX "arena_event_waves_event_sort_unique_idx" ON "public"."arena_event_waves" USING "btree" ("event_id", "sort_order");



CREATE INDEX "arena_event_waves_room_id_idx" ON "public"."arena_event_waves" USING "btree" ("room_id") WHERE ("room_id" IS NOT NULL);



CREATE INDEX "arena_events_owner_status_idx" ON "public"."arena_events" USING "btree" ("owner_user_id", "status", "scheduled_start_at" DESC);



CREATE INDEX "arena_events_public_listed_idx" ON "public"."arena_events" USING "btree" ("scheduled_start_at", "status") WHERE ("visibility" = 'public_listed'::"text");



CREATE INDEX "arena_events_public_listed_start_idx" ON "public"."arena_events" USING "btree" ("scheduled_start_at") WHERE (("visibility" = 'public_listed'::"text") AND ("status" <> 'draft'::"text") AND ("status" <> 'cancelled'::"text"));



CREATE INDEX "arena_events_scheduled_start_at_idx" ON "public"."arena_events" USING "btree" ("scheduled_start_at");



CREATE INDEX "arena_events_status_idx" ON "public"."arena_events" USING "btree" ("status");



CREATE INDEX "arena_events_visibility_idx" ON "public"."arena_events" USING "btree" ("visibility");



CREATE INDEX "arena_events_world_id_idx" ON "public"."arena_events" USING "btree" ("world_id");



CREATE INDEX "arena_room_participants_active_room_user_idx" ON "public"."arena_room_participants" USING "btree" ("room_id", "user_id") WHERE (("left_at" IS NULL) AND ("user_id" IS NOT NULL));



CREATE INDEX "arena_room_participants_last_seen_idx" ON "public"."arena_room_participants" USING "btree" ("last_seen_at") WHERE ("connection_status" = 'active'::"text");



CREATE INDEX "arena_room_participants_local_guest_id_idx" ON "public"."arena_room_participants" USING "btree" ("local_guest_id") WHERE ("local_guest_id" IS NOT NULL);



CREATE UNIQUE INDEX "arena_room_participants_one_live_identity_idx" ON "public"."arena_room_participants" USING "btree" (COALESCE(("user_id")::"text", ('guest:'::"text" || "local_guest_id"))) WHERE ("connection_status" = ANY (ARRAY['active'::"text", 'resumable'::"text"]));



CREATE INDEX "arena_room_participants_resume_expiry_idx" ON "public"."arena_room_participants" USING "btree" ("resume_expires_at") WHERE ("connection_status" = 'resumable'::"text");



CREATE INDEX "arena_room_participants_room_connection_idx" ON "public"."arena_room_participants" USING "btree" ("room_id", "connection_status", "joined_at");



CREATE INDEX "arena_room_participants_room_id_idx" ON "public"."arena_room_participants" USING "btree" ("room_id");



CREATE INDEX "arena_room_participants_user_id_idx" ON "public"."arena_room_participants" USING "btree" ("user_id") WHERE ("user_id" IS NOT NULL);



CREATE INDEX "arena_rooms_host_participant_id_idx" ON "public"."arena_rooms" USING "btree" ("host_participant_id") WHERE ("host_participant_id" IS NOT NULL);



CREATE INDEX "arena_rooms_joinable_code_idx" ON "public"."arena_rooms" USING "btree" ("room_code") WHERE ("status" = ANY (ARRAY['lobby_open'::"text", 'staging'::"text", 'countdown_ready'::"text", 'active'::"text"]));



CREATE INDEX "arena_rooms_owner_status_idx" ON "public"."arena_rooms" USING "btree" ("owner_user_id", "status", "created_at" DESC) WHERE ("owner_user_id" IS NOT NULL);



CREATE INDEX "arena_rooms_owner_user_id_idx" ON "public"."arena_rooms" USING "btree" ("owner_user_id");



CREATE INDEX "arena_rooms_world_status_idx" ON "public"."arena_rooms" USING "btree" ("world_id", "status", "created_at" DESC);



CREATE INDEX "arena_session_summaries_room_id_idx" ON "public"."arena_session_summaries" USING "btree" ("room_id");



CREATE INDEX "arena_session_summaries_user_id_idx" ON "public"."arena_session_summaries" USING "btree" ("user_id") WHERE ("user_id" IS NOT NULL);



CREATE INDEX "arena_session_summaries_user_started_idx" ON "public"."arena_session_summaries" USING "btree" ("user_id", "started_at" DESC) WHERE ("user_id" IS NOT NULL);



CREATE INDEX "athlete_attribute_snapshots_user_date_idx" ON "public"."athlete_attribute_snapshots" USING "btree" ("user_id", "as_of_date" DESC);



CREATE INDEX "athlete_daily_metrics_user_date_idx" ON "public"."athlete_daily_metrics" USING "btree" ("user_id", "metric_date" DESC);



CREATE INDEX "athlete_records_user_scope_idx" ON "public"."athlete_records" USING "btree" ("user_id", "scope", "achieved_at" DESC);



CREATE INDEX "athlete_trial_previews_user_week_idx" ON "public"."athlete_trial_previews" USING "btree" ("user_id", "week_start" DESC);



CREATE UNIQUE INDEX "equipment_brands_system_name_unique" ON "public"."equipment_brands" USING "btree" ("name") WHERE ("is_system" = true);



CREATE UNIQUE INDEX "equipment_brands_user_name_unique" ON "public"."equipment_brands" USING "btree" ("name", "user_id") WHERE ("is_system" = false);



CREATE INDEX "event_instances_date_idx" ON "public"."event_instances" USING "btree" ("date" DESC);



CREATE INDEX "event_instances_official_event_idx" ON "public"."event_instances" USING "btree" ("official_event_id");



CREATE INDEX "event_instances_status_visibility_idx" ON "public"."event_instances" USING "btree" ("status", "visibility");



CREATE INDEX "event_share_tokens_active_idx" ON "public"."event_share_tokens" USING "btree" ("created_at" DESC) WHERE ("revoked_at" IS NULL);



CREATE INDEX "event_share_tokens_event_instance_idx" ON "public"."event_share_tokens" USING "btree" ("event_instance_id");



CREATE INDEX "idx_account_deletion_requests_status_updated_at" ON "public"."account_deletion_requests" USING "btree" ("status", "updated_at" DESC, "id" DESC);



CREATE INDEX "idx_blocks_blocked" ON "public"."user_blocks" USING "btree" ("blocked_id");



CREATE INDEX "idx_blocks_blocker" ON "public"."user_blocks" USING "btree" ("blocker_id");



CREATE INDEX "idx_comment_likes_comment" ON "public"."comment_likes" USING "btree" ("comment_id");



CREATE INDEX "idx_comment_likes_user" ON "public"."comment_likes" USING "btree" ("user_id");



CREATE INDEX "idx_comments_parent" ON "public"."post_comments" USING "btree" ("parent_comment_id");



CREATE INDEX "idx_comments_post" ON "public"."post_comments" USING "btree" ("post_id", "created_at");



CREATE INDEX "idx_content_reports_reporter_created_at" ON "public"."content_reports" USING "btree" ("reporter_user_id", "created_at" DESC);



CREATE INDEX "idx_content_reports_status_created_at" ON "public"."content_reports" USING "btree" ("status", "created_at" DESC, "id" DESC);



CREATE INDEX "idx_content_reports_target_lookup" ON "public"."content_reports" USING "btree" ("target_type", "target_id", "created_at" DESC);



CREATE INDEX "idx_custom_foods_brand_trgm" ON "public"."custom_foods" USING "gin" ("lower"("brand") "public"."gin_trgm_ops") WHERE ("brand" IS NOT NULL);



CREATE INDEX "idx_custom_foods_name_trgm" ON "public"."custom_foods" USING "gin" ("lower"("food_name") "public"."gin_trgm_ops");



CREATE UNIQUE INDEX "idx_custom_foods_user_barcode" ON "public"."custom_foods" USING "btree" ("user_id", "barcode") WHERE ("barcode" IS NOT NULL);



CREATE INDEX "idx_custom_foods_user_created" ON "public"."custom_foods" USING "btree" ("user_id", "created_at" DESC);



CREATE UNIQUE INDEX "idx_equipment_exercise_links_exercise_instance" ON "public"."equipment_exercise_links" USING "btree" ("user_id", "exercise_id", "equipment_instance_id") WHERE (("exercise_id" IS NOT NULL) AND ("equipment_instance_id" IS NOT NULL));



CREATE UNIQUE INDEX "idx_equipment_exercise_links_exercise_model" ON "public"."equipment_exercise_links" USING "btree" ("user_id", "exercise_id", "equipment_model_id") WHERE (("exercise_id" IS NOT NULL) AND ("equipment_model_id" IS NOT NULL));



CREATE INDEX "idx_equipment_exercise_links_instance" ON "public"."equipment_exercise_links" USING "btree" ("equipment_instance_id") WHERE ("equipment_instance_id" IS NOT NULL);



CREATE INDEX "idx_equipment_exercise_links_model" ON "public"."equipment_exercise_links" USING "btree" ("equipment_model_id") WHERE ("equipment_model_id" IS NOT NULL);



CREATE UNIQUE INDEX "idx_equipment_exercise_links_user_exercise_instance" ON "public"."equipment_exercise_links" USING "btree" ("user_id", "user_exercise_id", "equipment_instance_id") WHERE (("user_exercise_id" IS NOT NULL) AND ("equipment_instance_id" IS NOT NULL));



CREATE UNIQUE INDEX "idx_equipment_exercise_links_user_exercise_model" ON "public"."equipment_exercise_links" USING "btree" ("user_id", "user_exercise_id", "equipment_model_id") WHERE (("user_exercise_id" IS NOT NULL) AND ("equipment_model_id" IS NOT NULL));



CREATE INDEX "idx_equipment_instances_model" ON "public"."equipment_instances" USING "btree" ("equipment_model_id") WHERE ("equipment_model_id" IS NOT NULL);



CREATE INDEX "idx_equipment_instances_user_active" ON "public"."equipment_instances" USING "btree" ("owner_user_id", "equipment_family", "machine_type") WHERE (("scope" = 'user'::"text") AND ("is_active" = true));



CREATE UNIQUE INDEX "idx_equipment_models_catalog_identity" ON "public"."equipment_models" USING "btree" ("equipment_family", COALESCE("machine_type", ''::"text"), COALESCE("brand", ''::"text"), COALESCE("model_name", ''::"text"), "display_name");



CREATE INDEX "idx_equipment_models_family_active" ON "public"."equipment_models" USING "btree" ("equipment_family", "machine_type") WHERE ("is_active" = true);



CREATE INDEX "idx_event_instances_created_by" ON "public"."event_instances" USING "btree" ("created_by_user_id", "created_at" DESC);



CREATE INDEX "idx_event_instances_name_trgm" ON "public"."event_instances" USING "gin" ("name" "public"."gin_trgm_ops");



CREATE INDEX "idx_event_instances_official_event" ON "public"."event_instances" USING "btree" ("official_event_id");



CREATE INDEX "idx_event_instances_sport_date" ON "public"."event_instances" USING "btree" ("sport_key", "date" DESC);



CREATE UNIQUE INDEX "idx_exercise_equipment_defaults_catalog_key" ON "public"."exercise_equipment_defaults" USING "btree" ("user_id", "exercise_id", COALESCE("gym_id", '00000000-0000-0000-0000-000000000000'::"uuid"), COALESCE("location_id", '00000000-0000-0000-0000-000000000000'::"uuid")) WHERE ("exercise_id" IS NOT NULL);



CREATE INDEX "idx_exercise_equipment_defaults_instance" ON "public"."exercise_equipment_defaults" USING "btree" ("default_equipment_instance_id") WHERE ("default_equipment_instance_id" IS NOT NULL);



CREATE UNIQUE INDEX "idx_exercise_equipment_defaults_user_key" ON "public"."exercise_equipment_defaults" USING "btree" ("user_id", "user_exercise_id", COALESCE("gym_id", '00000000-0000-0000-0000-000000000000'::"uuid"), COALESCE("location_id", '00000000-0000-0000-0000-000000000000'::"uuid")) WHERE ("user_exercise_id" IS NOT NULL);



CREATE INDEX "idx_exercise_sets_effective_resistance" ON "public"."exercise_sets" USING "btree" ("effective_total_resistance_kg") WHERE ("effective_total_resistance_kg" IS NOT NULL);



CREATE INDEX "idx_exercise_sets_equipment_instance" ON "public"."exercise_sets" USING "btree" ("equipment_instance_id") WHERE ("equipment_instance_id" IS NOT NULL);



CREATE INDEX "idx_exercise_sets_logged" ON "public"."exercise_sets" USING "btree" ("logged_at" DESC);



CREATE INDEX "idx_exercise_sets_we" ON "public"."exercise_sets" USING "btree" ("workout_exercise_id");



CREATE INDEX "idx_exercises_canonical_name_trgm" ON "public"."exercises" USING "gin" ("canonical_name" "public"."gin_trgm_ops");



CREATE INDEX "idx_exercises_equipment" ON "public"."exercises" USING "btree" ("equipment");



CREATE INDEX "idx_exercises_logged_metrics" ON "public"."exercises" USING "gin" ("logged_metrics");



CREATE INDEX "idx_exercises_movement_pattern" ON "public"."exercises" USING "btree" ("movement_pattern");



CREATE INDEX "idx_exercises_primary_muscle" ON "public"."exercises" USING "btree" ("primary_muscle");



CREATE INDEX "idx_exercises_search_text_trgm" ON "public"."exercises" USING "gin" ("search_text" "public"."gin_trgm_ops");



CREATE INDEX "idx_exercises_search_tsv" ON "public"."exercises" USING "gin" ("search_tsv");



CREATE UNIQUE INDEX "idx_fasting_sessions_one_active" ON "public"."fasting_sessions" USING "btree" ("user_id") WHERE ("end_time" IS NULL);



CREATE INDEX "idx_fasting_sessions_user_end" ON "public"."fasting_sessions" USING "btree" ("user_id", "end_time" DESC, "start_time" DESC);



CREATE INDEX "idx_fasting_sessions_user_start" ON "public"."fasting_sessions" USING "btree" ("user_id", "start_time" DESC);



CREATE INDEX "idx_follows_follower" ON "public"."user_follows" USING "btree" ("follower_id", "status");



CREATE INDEX "idx_follows_following" ON "public"."user_follows" USING "btree" ("following_id", "status");



CREATE INDEX "idx_follows_pair_status" ON "public"."user_follows" USING "btree" (LEAST("follower_id", "following_id"), GREATEST("follower_id", "following_id"), "status");



CREATE INDEX "idx_food_cache_last_synced" ON "public"."food_cache" USING "btree" ("last_synced");



CREATE INDEX "idx_food_cache_name_trgm" ON "public"."food_cache" USING "gin" ("lower"("name") "public"."gin_trgm_ops");



CREATE INDEX "idx_food_cache_quarantined" ON "public"."food_cache" USING "btree" ("is_quarantined") WHERE ("is_quarantined" = true);



CREATE INDEX "idx_food_flags_barcode" ON "public"."food_flags" USING "btree" ("barcode");



CREATE INDEX "idx_food_flags_created_at" ON "public"."food_flags" USING "btree" ("created_at" DESC);



CREATE INDEX "idx_food_log_client_requests_user_created_at" ON "public"."food_log_client_requests" USING "btree" ("user_id", "created_at" DESC);



CREATE INDEX "idx_food_log_rate_limit_events_food_log_id" ON "public"."food_log_rate_limit_events" USING "btree" ("food_log_id") WHERE ("food_log_id" IS NOT NULL);



CREATE INDEX "idx_food_log_rate_limit_events_user_created_at" ON "public"."food_log_rate_limit_events" USING "btree" ("user_id", "created_at" DESC);



CREATE UNIQUE INDEX "idx_food_logs_hc_dedup" ON "public"."food_logs" USING "btree" ("user_id", "food_name", "logged_at") WHERE ("log_source" = 'health_connect'::"text");



CREATE INDEX "idx_food_logs_source_date" ON "public"."food_logs" USING "btree" ("user_id", "log_source", "logged_at");



CREATE INDEX "idx_food_logs_user_logged" ON "public"."food_logs" USING "btree" ("user_id", "logged_at" DESC);



CREATE UNIQUE INDEX "idx_health_activities_fit_hash" ON "public"."health_activities" USING "btree" ("user_id", "fit_file_hash") WHERE ("fit_file_hash" IS NOT NULL);



CREATE INDEX "idx_health_activities_user_external_id" ON "public"."health_activities" USING "btree" ("user_id", "external_id");



CREATE INDEX "idx_health_activities_user_source_type_start" ON "public"."health_activities" USING "btree" ("user_id", "source", "activity_type", "start_time" DESC);



CREATE INDEX "idx_health_activities_user_start" ON "public"."health_activities" USING "btree" ("user_id", "start_time" DESC);



CREATE INDEX "idx_health_activities_user_start_time" ON "public"."health_activities" USING "btree" ("user_id", "start_time" DESC);



CREATE INDEX "idx_library_favorites_user_created_at" ON "public"."library_favorites" USING "btree" ("user_id", "created_at" DESC);



CREATE UNIQUE INDEX "idx_library_favorites_user_custom_food" ON "public"."library_favorites" USING "btree" ("user_id", "custom_food_id") WHERE ("custom_food_id" IS NOT NULL);



CREATE UNIQUE INDEX "idx_library_favorites_user_recipe" ON "public"."library_favorites" USING "btree" ("user_id", "recipe_id") WHERE ("recipe_id" IS NOT NULL);



CREATE INDEX "idx_moderation_action_log_report_created_at" ON "public"."moderation_action_log" USING "btree" ("report_id", "created_at" DESC, "id" DESC);



CREATE INDEX "idx_moderation_action_log_target_created_at" ON "public"."moderation_action_log" USING "btree" ("target_type", "target_id", "created_at" DESC, "id" DESC);



CREATE INDEX "idx_notifications_unread" ON "public"."notifications" USING "btree" ("user_id") WHERE ("read" = false);



CREATE INDEX "idx_notifications_user" ON "public"."notifications" USING "btree" ("user_id", "created_at" DESC);



CREATE INDEX "idx_nutrition_checkins_plan_created" ON "public"."nutrition_checkins" USING "btree" ("plan_id", "created_at" DESC);



CREATE UNIQUE INDEX "idx_nutrition_goal_plans_single_active_app" ON "public"."nutrition_goal_plans" USING "btree" ("user_id") WHERE (("is_active" = true) AND ("mode" = ANY (ARRAY['manual'::"text", 'coached'::"text", 'collaborative'::"text"])));



CREATE UNIQUE INDEX "idx_nutrition_goal_plans_single_active_builder" ON "public"."nutrition_goal_plans" USING "btree" ("user_id") WHERE (("is_active" = true) AND ("mode" = ANY (ARRAY['builder_static'::"text", 'builder_dynamic'::"text"])));



CREATE INDEX "idx_nutrition_goal_plans_user_created" ON "public"."nutrition_goal_plans" USING "btree" ("user_id", "created_at" DESC);



CREATE INDEX "idx_nutrition_goal_targets_plan_day" ON "public"."nutrition_goal_targets" USING "btree" ("plan_id", "day_index");



CREATE INDEX "idx_official_events_location_trgm" ON "public"."official_events" USING "gin" ("location" "public"."gin_trgm_ops");



CREATE INDEX "idx_official_events_name_trgm" ON "public"."official_events" USING "gin" ("name" "public"."gin_trgm_ops");



CREATE INDEX "idx_official_events_sport_date" ON "public"."official_events" USING "btree" ("sport_key", "date" DESC);



CREATE INDEX "idx_planned_recovery_date" ON "public"."planned_recovery_sessions" USING "btree" ("user_id", "scheduled_date");



CREATE INDEX "idx_planned_recovery_dow" ON "public"."planned_recovery_sessions" USING "btree" ("user_id", "program_id", "day_of_week");



CREATE INDEX "idx_planned_workouts_date" ON "public"."planned_workouts" USING "btree" ("user_id", "scheduled_date");



CREATE INDEX "idx_planned_workouts_dow" ON "public"."planned_workouts" USING "btree" ("user_id", "program_id", "day_of_week");



CREATE INDEX "idx_post_comments_moderation_hidden" ON "public"."post_comments" USING "btree" ("post_id", "created_at") WHERE ("moderation_hidden" = true);



CREATE INDEX "idx_post_likes_post" ON "public"."post_likes" USING "btree" ("post_id");



CREATE INDEX "idx_post_likes_user" ON "public"."post_likes" USING "btree" ("user_id");



CREATE INDEX "idx_posts_type" ON "public"."user_posts" USING "btree" ("user_id", "post_type", "post_date" DESC);



CREATE INDEX "idx_posts_user_date" ON "public"."user_posts" USING "btree" ("user_id", "post_date" DESC);



CREATE INDEX "idx_pws_order" ON "public"."planned_workout_steps" USING "btree" ("planned_workout_id", "step_order");



CREATE INDEX "idx_pws_workout" ON "public"."planned_workout_steps" USING "btree" ("planned_workout_id");



CREATE INDEX "idx_recipe_ingredients_recipe" ON "public"."recipe_ingredients" USING "btree" ("recipe_id");



CREATE INDEX "idx_recipes_user" ON "public"."recipes" USING "btree" ("user_id");



CREATE INDEX "idx_recovery_sessions_planned" ON "public"."recovery_sessions" USING "btree" ("planned_recovery_session_id");



CREATE INDEX "idx_recovery_sessions_user_ended" ON "public"."recovery_sessions" USING "btree" ("user_id", "ended_at" DESC);



CREATE INDEX "idx_recovery_sessions_user_type_ended" ON "public"."recovery_sessions" USING "btree" ("user_id", "recovery_type", "ended_at" DESC);



CREATE INDEX "idx_routine_exercises_routine" ON "public"."routine_exercises" USING "btree" ("routine_id");



CREATE INDEX "idx_routine_sets_exercise" ON "public"."routine_sets" USING "btree" ("routine_exercise_id");



CREATE INDEX "idx_routines_user" ON "public"."routines" USING "btree" ("user_id");



CREATE INDEX "idx_routines_user_folder" ON "public"."routines" USING "btree" ("user_id", "folder");



CREATE INDEX "idx_social_account_moderation_suspended" ON "public"."social_account_moderation" USING "btree" ("user_id") WHERE ("is_suspended" = true);



CREATE INDEX "idx_tdee_excluded_days_user_date" ON "public"."tdee_excluded_days" USING "btree" ("user_id", "excluded_date" DESC);



CREATE INDEX "idx_tdee_history_user_measured" ON "public"."tdee_history" USING "btree" ("user_id", "measured_at");



CREATE INDEX "idx_ue_equipment" ON "public"."user_exercises" USING "btree" ("equipment");



CREATE INDEX "idx_ue_logged_metrics" ON "public"."user_exercises" USING "gin" ("logged_metrics");



CREATE INDEX "idx_ue_movement_pattern" ON "public"."user_exercises" USING "btree" ("movement_pattern");



CREATE INDEX "idx_ue_primary_muscle" ON "public"."user_exercises" USING "btree" ("primary_muscle");



CREATE INDEX "idx_ue_user_id" ON "public"."user_exercises" USING "btree" ("user_id");



CREATE INDEX "idx_uep_event_instance" ON "public"."user_event_participations" USING "btree" ("event_instance_id");



CREATE INDEX "idx_uep_tagged_activities" ON "public"."user_event_participations" USING "gin" ("tagged_activity_ids");



CREATE INDEX "idx_uep_tagged_workouts" ON "public"."user_event_participations" USING "gin" ("tagged_workout_ids");



CREATE INDEX "idx_uep_user_created" ON "public"."user_event_participations" USING "btree" ("user_id", "created_at" DESC);



CREATE INDEX "idx_uep_user_instance_deleted_lookup" ON "public"."user_event_participations" USING "btree" ("user_id", "event_instance_id", "deleted_at" DESC, "updated_at" DESC, "created_at" DESC);



CREATE INDEX "idx_uep_user_pinned" ON "public"."user_event_participations" USING "btree" ("user_id", "pin_order") WHERE ("is_pinned_highlight" = true);



CREATE INDEX "idx_user_posts_moderation_hidden" ON "public"."user_posts" USING "btree" ("id") WHERE ("moderation_hidden" = true);



CREATE INDEX "idx_user_privacy_friend_search_handle" ON "public"."user_privacy_settings" USING "btree" ("user_id") WHERE ("allow_friend_search_by_handle" IS TRUE);



CREATE INDEX "idx_user_profiles_display_name_trgm" ON "public"."user_profiles" USING "gin" ("display_name" "public"."gin_trgm_ops");



CREATE UNIQUE INDEX "idx_user_profiles_username_lower" ON "public"."user_profiles" USING "btree" ("lower"("username"));



CREATE INDEX "idx_user_profiles_username_trgm" ON "public"."user_profiles" USING "gin" ("username" "public"."gin_trgm_ops");



CREATE INDEX "idx_water_logs_user_date" ON "public"."water_logs" USING "btree" ("user_id", "logged_at" DESC);



CREATE UNIQUE INDEX "idx_weight_goals_single_active" ON "public"."weight_goals" USING "btree" ("user_id") WHERE ("is_active" = true);



CREATE INDEX "idx_weight_goals_user_created" ON "public"."weight_goals" USING "btree" ("user_id", "created_at" DESC);



CREATE UNIQUE INDEX "idx_weight_logs_hc_dedup" ON "public"."weight_logs" USING "btree" ("user_id", "logged_at") WHERE ("log_source" = 'health_connect'::"text");



CREATE INDEX "idx_weight_logs_source_date" ON "public"."weight_logs" USING "btree" ("user_id", "log_source", "logged_at");



CREATE INDEX "idx_weight_logs_user_logged" ON "public"."weight_logs" USING "btree" ("user_id", "logged_at" DESC);



CREATE INDEX "idx_workout_exercises_workout" ON "public"."workout_exercises" USING "btree" ("workout_id");



CREATE INDEX "idx_workouts_pending_metrics" ON "public"."workouts" USING "btree" ("user_id", "logged_at" DESC) WHERE ("completion_status" = 'completed_pending_metrics'::"text");



CREATE INDEX "idx_workouts_planned_workout_id" ON "public"."workouts" USING "btree" ("user_id", "planned_workout_id") WHERE ("planned_workout_id" IS NOT NULL);



CREATE INDEX "idx_workouts_user_created" ON "public"."workouts" USING "btree" ("user_id", "created_at" DESC);



CREATE INDEX "idx_workouts_user_logged" ON "public"."workouts" USING "btree" ("user_id", "logged_at" DESC);



CREATE INDEX "official_events_badge_hash_idx" ON "public"."official_events" USING "btree" ("badge_hash");



CREATE INDEX "official_events_badge_style_version_idx" ON "public"."official_events" USING "btree" ("badge_style_version");



CREATE INDEX "official_events_date_idx" ON "public"."official_events" USING "btree" ("date");



CREATE INDEX "official_events_name_idx" ON "public"."official_events" USING "btree" ("lower"("name"));



CREATE INDEX "official_events_parent_event_id_idx" ON "public"."official_events" USING "btree" ("parent_event_id");



CREATE INDEX "official_events_parent_idx" ON "public"."official_events" USING "btree" ("parent_event_id");



CREATE INDEX "official_events_sport_key_idx" ON "public"."official_events" USING "btree" ("sport_key");



CREATE INDEX "official_events_status_idx" ON "public"."official_events" USING "btree" ("status");



CREATE INDEX "plan_sessions_plan_relative_day_idx" ON "public"."plan_sessions" USING "btree" ("plan_id", "relative_day");



CREATE INDEX "plan_sessions_source_template_idx" ON "public"."plan_sessions" USING "btree" ("source_template_id");



CREATE UNIQUE INDEX "planned_workouts_current_plan_session_uniq" ON "public"."planned_workouts" USING "btree" ("plan_session_id") WHERE (("plan_session_id" IS NOT NULL) AND ("is_current" = true));



CREATE INDEX "planned_workouts_program_scheduled_date_idx" ON "public"."planned_workouts" USING "btree" ("program_id", "scheduled_date");



CREATE INDEX "planned_workouts_user_current_date_idx" ON "public"."planned_workouts" USING "btree" ("user_id", "scheduled_date", "sort_order") WHERE ("is_current" = true);



CREATE UNIQUE INDEX "template_versions_template_id_id_uniq" ON "public"."template_versions" USING "btree" ("template_id", "id");



CREATE INDEX "template_versions_template_id_version_number_idx" ON "public"."template_versions" USING "btree" ("template_id", "version_number" DESC);



CREATE INDEX "templates_origin_lifecycle_idx" ON "public"."templates" USING "btree" ("origin", "lifecycle_state");



CREATE INDEX "templates_owner_lifecycle_idx" ON "public"."templates" USING "btree" ("owner_user_id", "lifecycle_state");



CREATE UNIQUE INDEX "up_unique_activity" ON "public"."user_posts" USING "btree" ("user_id", "activity_id") WHERE (("activity_id" IS NOT NULL) AND ("deleted" = false));



CREATE UNIQUE INDEX "up_unique_daily" ON "public"."user_posts" USING "btree" ("user_id", "post_date") WHERE (("post_type" = 'daily'::"text") AND ("deleted" = false));



CREATE UNIQUE INDEX "up_unique_workout" ON "public"."user_posts" USING "btree" ("user_id", "workout_id") WHERE (("workout_id" IS NOT NULL) AND ("deleted" = false));



CREATE UNIQUE INDEX "uq_content_reports_open_target_per_reporter" ON "public"."content_reports" USING "btree" ("reporter_user_id", "target_type", "target_id") WHERE ("status" = ANY (ARRAY['open'::"text", 'under_review'::"text"]));



CREATE UNIQUE INDEX "uq_event_instances_official_date" ON "public"."event_instances" USING "btree" ("official_event_id", "date") WHERE ("official_event_id" IS NOT NULL);



CREATE UNIQUE INDEX "uq_planned_workouts_completed_health_activity_id" ON "public"."planned_workouts" USING "btree" ("completed_health_activity_id") WHERE ("completed_health_activity_id" IS NOT NULL);



CREATE UNIQUE INDEX "uq_planned_workouts_completed_workout_id" ON "public"."planned_workouts" USING "btree" ("completed_workout_id") WHERE ("completed_workout_id" IS NOT NULL);



CREATE UNIQUE INDEX "uq_recovery_sessions_planned_link" ON "public"."recovery_sessions" USING "btree" ("planned_recovery_session_id") WHERE ("planned_recovery_session_id" IS NOT NULL);



CREATE UNIQUE INDEX "uq_user_event_participation_live" ON "public"."user_event_participations" USING "btree" ("user_id", "event_instance_id") WHERE ("deleted_at" IS NULL);



CREATE UNIQUE INDEX "uq_user_posts_passport_entry_live" ON "public"."user_posts" USING "btree" ("passport_entry_id") WHERE (("passport_entry_id" IS NOT NULL) AND ("deleted" = false));



CREATE UNIQUE INDEX "user_exercises_hevy_unresolved_uniq" ON "public"."user_exercises" USING "btree" ("user_id", "source", "normalized_title", "equipment") WHERE ("source" = 'hevy_unresolved'::"text");



CREATE UNIQUE INDEX "user_roles_user_role_uidx" ON "public"."user_roles" USING "btree" ("user_id", "role");



CREATE INDEX "workout_sessions_planned_workout_idx" ON "public"."workout_sessions" USING "btree" ("planned_workout_id");



CREATE UNIQUE INDEX "workout_sessions_planned_workout_uniq" ON "public"."workout_sessions" USING "btree" ("planned_workout_id") WHERE ("planned_workout_id" IS NOT NULL);



CREATE INDEX "workout_sessions_started_from_plan_session_idx" ON "public"."workout_sessions" USING "btree" ("started_from_plan_session_id");



CREATE INDEX "workout_sessions_user_status_started_idx" ON "public"."workout_sessions" USING "btree" ("user_id", "status", "started_at" DESC);



CREATE UNIQUE INDEX "workouts_planned_workout_uniq" ON "public"."workouts" USING "btree" ("planned_workout_id") WHERE ("planned_workout_id" IS NOT NULL);



CREATE UNIQUE INDEX "workouts_user_external_fingerprint_uniq" ON "public"."workouts" USING "btree" ("user_id", "external_source", "external_fingerprint") WHERE (("external_id" IS NULL) AND ("external_fingerprint" IS NOT NULL));



CREATE UNIQUE INDEX "workouts_user_external_id_uniq" ON "public"."workouts" USING "btree" ("user_id", "external_source", "external_id") WHERE ("external_id" IS NOT NULL);



CREATE OR REPLACE TRIGGER "performance_scoring_versions_immutable" BEFORE DELETE OR UPDATE ON "private"."performance_scoring_versions" FOR EACH ROW EXECUTE FUNCTION "private"."prevent_performance_version_mutation"();



CREATE OR REPLACE TRIGGER "after_health_activity_insert" AFTER INSERT ON "public"."health_activities" FOR EACH ROW EXECUTE FUNCTION "public"."trg_auto_complete_cardio"();



CREATE OR REPLACE TRIGGER "arena_event_results_sanitize_metadata" BEFORE INSERT OR UPDATE OF "metadata" ON "public"."arena_event_results" FOR EACH ROW EXECUTE FUNCTION "public"."saker_sanitize_arena_metadata"();



CREATE OR REPLACE TRIGGER "arena_event_waves_set_updated_at" BEFORE UPDATE ON "public"."arena_event_waves" FOR EACH ROW EXECUTE FUNCTION "public"."set_arena_updated_at"();



CREATE OR REPLACE TRIGGER "arena_events_set_updated_at" BEFORE UPDATE ON "public"."arena_events" FOR EACH ROW EXECUTE FUNCTION "public"."set_arena_updated_at"();



CREATE OR REPLACE TRIGGER "arena_session_summaries_sanitize_metadata" BEFORE INSERT OR UPDATE OF "metadata" ON "public"."arena_session_summaries" FOR EACH ROW EXECUTE FUNCTION "public"."saker_sanitize_arena_metadata"();



CREATE OR REPLACE TRIGGER "copy_activity_hr_zone_data_to_post" BEFORE INSERT OR UPDATE OF "post_type", "activity_id", "hr_zone_data" ON "public"."user_posts" FOR EACH ROW EXECUTE FUNCTION "public"."_copy_activity_hr_zone_data_to_post"();



CREATE OR REPLACE TRIGGER "health_activities_set_updated_at" BEFORE UPDATE ON "public"."health_activities" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "performance_enqueue_activity_performance_exclusions" AFTER INSERT OR DELETE OR UPDATE ON "public"."activity_performance_exclusions" FOR EACH ROW EXECUTE FUNCTION "private"."performance_source_change_trigger"();



CREATE OR REPLACE TRIGGER "performance_enqueue_arena_event_results" AFTER INSERT OR DELETE OR UPDATE ON "public"."arena_event_results" FOR EACH ROW EXECUTE FUNCTION "private"."performance_source_change_trigger"();



CREATE OR REPLACE TRIGGER "performance_enqueue_arena_session_summaries" AFTER INSERT OR DELETE OR UPDATE ON "public"."arena_session_summaries" FOR EACH ROW EXECUTE FUNCTION "private"."performance_source_change_trigger"();



CREATE OR REPLACE TRIGGER "performance_enqueue_exercise_metadata" AFTER UPDATE OF "performance_tags" ON "public"."exercises" FOR EACH ROW EXECUTE FUNCTION "private"."performance_exercise_metadata_trigger"();



CREATE OR REPLACE TRIGGER "performance_enqueue_exercise_sets" AFTER INSERT OR DELETE OR UPDATE ON "public"."exercise_sets" FOR EACH ROW EXECUTE FUNCTION "private"."performance_source_change_trigger"();



CREATE OR REPLACE TRIGGER "performance_enqueue_health_activities" AFTER INSERT OR DELETE OR UPDATE ON "public"."health_activities" FOR EACH ROW EXECUTE FUNCTION "private"."performance_source_change_trigger"();



CREATE OR REPLACE TRIGGER "performance_enqueue_planned_recovery_sessions" AFTER INSERT OR DELETE OR UPDATE ON "public"."planned_recovery_sessions" FOR EACH ROW EXECUTE FUNCTION "private"."performance_source_change_trigger"();



CREATE OR REPLACE TRIGGER "performance_enqueue_planned_workouts" AFTER INSERT OR DELETE OR UPDATE ON "public"."planned_workouts" FOR EACH ROW EXECUTE FUNCTION "private"."performance_source_change_trigger"();



CREATE OR REPLACE TRIGGER "performance_enqueue_user_exercise_metadata" AFTER UPDATE OF "performance_tags" ON "public"."user_exercises" FOR EACH ROW EXECUTE FUNCTION "private"."performance_exercise_metadata_trigger"();



CREATE OR REPLACE TRIGGER "performance_enqueue_weight_logs" AFTER INSERT OR DELETE OR UPDATE ON "public"."weight_logs" FOR EACH ROW EXECUTE FUNCTION "private"."performance_source_change_trigger"();



CREATE OR REPLACE TRIGGER "performance_enqueue_workout_exercises" AFTER INSERT OR DELETE OR UPDATE ON "public"."workout_exercises" FOR EACH ROW EXECUTE FUNCTION "private"."performance_source_change_trigger"();



CREATE OR REPLACE TRIGGER "performance_enqueue_workout_sessions" AFTER INSERT OR DELETE OR UPDATE ON "public"."workout_sessions" FOR EACH ROW EXECUTE FUNCTION "private"."performance_source_change_trigger"();



CREATE OR REPLACE TRIGGER "performance_enqueue_workouts" AFTER INSERT OR DELETE OR UPDATE ON "public"."workouts" FOR EACH ROW EXECUTE FUNCTION "private"."performance_source_change_trigger"();



CREATE OR REPLACE TRIGGER "plan_sessions_set_updated_at" BEFORE UPDATE ON "public"."plan_sessions" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();



CREATE OR REPLACE TRIGGER "prepare_user_event_participation" BEFORE INSERT OR UPDATE ON "public"."user_event_participations" FOR EACH ROW EXECUTE FUNCTION "public"."user_event_participation_prepare"();



CREATE OR REPLACE TRIGGER "rate_limit_event_instances" BEFORE INSERT ON "public"."event_instances" FOR EACH ROW EXECUTE FUNCTION "public"."event_instance_rate_limit"();



CREATE OR REPLACE TRIGGER "set_event_instances_updated_at" BEFORE UPDATE ON "public"."event_instances" FOR EACH ROW EXECUTE FUNCTION "public"."update_race_passport_updated_at"();



CREATE OR REPLACE TRIGGER "set_fasting_sessions_updated_at" BEFORE UPDATE ON "public"."fasting_sessions" FOR EACH ROW EXECUTE FUNCTION "public"."update_fasting_sessions_updated_at"();



CREATE OR REPLACE TRIGGER "set_nutrition_goal_plans_updated_at" BEFORE UPDATE ON "public"."nutrition_goal_plans" FOR EACH ROW EXECUTE FUNCTION "public"."update_nutrition_goal_updated_at"();



CREATE OR REPLACE TRIGGER "set_nutrition_goal_preferences_updated_at" BEFORE UPDATE ON "public"."nutrition_goal_preferences" FOR EACH ROW EXECUTE FUNCTION "public"."update_nutrition_goal_pref_updated_at"();



CREATE OR REPLACE TRIGGER "set_nutrition_goal_targets_updated_at" BEFORE UPDATE ON "public"."nutrition_goal_targets" FOR EACH ROW EXECUTE FUNCTION "public"."update_nutrition_goal_updated_at"();



CREATE OR REPLACE TRIGGER "set_official_events_updated_at" BEFORE UPDATE ON "public"."official_events" FOR EACH ROW EXECUTE FUNCTION "public"."update_race_passport_updated_at"();



CREATE OR REPLACE TRIGGER "set_recovery_sessions_updated_at" BEFORE UPDATE ON "public"."recovery_sessions" FOR EACH ROW EXECUTE FUNCTION "public"."update_recovery_sessions_updated_at"();



CREATE OR REPLACE TRIGGER "set_sport_types_updated_at" BEFORE UPDATE ON "public"."sport_types" FOR EACH ROW EXECUTE FUNCTION "public"."update_race_passport_updated_at"();



CREATE OR REPLACE TRIGGER "set_tdee_excluded_days_updated_at" BEFORE UPDATE ON "public"."tdee_excluded_days" FOR EACH ROW EXECUTE FUNCTION "public"."update_nutrition_goal_pref_updated_at"();



CREATE OR REPLACE TRIGGER "set_uep_updated_at" BEFORE UPDATE ON "public"."user_event_participations" FOR EACH ROW EXECUTE FUNCTION "public"."update_race_passport_updated_at"();



CREATE OR REPLACE TRIGGER "set_updated_at" BEFORE UPDATE ON "public"."planned_recovery_sessions" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();



CREATE OR REPLACE TRIGGER "set_updated_at" BEFORE UPDATE ON "public"."planned_workouts" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();



CREATE OR REPLACE TRIGGER "set_updated_at" BEFORE UPDATE ON "public"."training_programs" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();



CREATE OR REPLACE TRIGGER "set_user_profiles_updated_at" BEFORE UPDATE ON "public"."user_profiles" FOR EACH ROW EXECUTE FUNCTION "public"."update_user_profiles_updated_at"();



CREATE OR REPLACE TRIGGER "set_user_settings_updated_at" BEFORE UPDATE ON "public"."user_settings" FOR EACH ROW EXECUTE FUNCTION "public"."update_user_settings_updated_at"();



CREATE OR REPLACE TRIGGER "set_weight_goals_updated_at" BEFORE UPDATE ON "public"."weight_goals" FOR EACH ROW EXECUTE FUNCTION "public"."update_weight_goals_updated_at"();



CREATE OR REPLACE TRIGGER "sync_activity_hr_zone_data_to_posts" AFTER UPDATE OF "hr_zone_data" ON "public"."health_activities" FOR EACH ROW EXECUTE FUNCTION "public"."_sync_activity_hr_zone_data_to_posts"();



CREATE OR REPLACE TRIGGER "sync_post_hr_zone_data_to_activity" AFTER INSERT OR UPDATE OF "post_type", "activity_id", "hr_zone_data" ON "public"."user_posts" FOR EACH ROW EXECUTE FUNCTION "public"."_sync_post_hr_zone_data_to_activity"();



CREATE OR REPLACE TRIGGER "template_versions_no_mutation" BEFORE DELETE OR UPDATE ON "public"."template_versions" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_template_version_mutation"();



CREATE OR REPLACE TRIGGER "templates_latest_version_matches_template" BEFORE INSERT OR UPDATE ON "public"."templates" FOR EACH ROW EXECUTE FUNCTION "public"."validate_template_latest_version"();



CREATE OR REPLACE TRIGGER "templates_set_updated_at" BEFORE UPDATE ON "public"."templates" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();



CREATE OR REPLACE TRIGGER "trg_account_deletion_requests_set_updated_at" BEFORE UPDATE ON "public"."account_deletion_requests" FOR EACH ROW EXECUTE FUNCTION "public"."account_deletion_requests_set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_auto_quarantine" AFTER INSERT ON "public"."food_cache_flags" FOR EACH ROW EXECUTE FUNCTION "public"."_auto_quarantine_food"();



CREATE OR REPLACE TRIGGER "trg_comment_insert_notify" AFTER INSERT ON "public"."post_comments" FOR EACH ROW EXECUTE FUNCTION "public"."trg_comment_notify"();



CREATE OR REPLACE TRIGGER "trg_content_reports_set_updated_at" BEFORE UPDATE ON "public"."content_reports" FOR EACH ROW EXECUTE FUNCTION "public"."content_reports_set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_enforce_checkin_ownership" BEFORE INSERT OR UPDATE ON "public"."nutrition_checkins" FOR EACH ROW EXECUTE FUNCTION "public"."enforce_checkin_ownership"();



CREATE OR REPLACE TRIGGER "trg_enforce_nutrition_target_ownership" BEFORE INSERT OR UPDATE ON "public"."nutrition_goal_targets" FOR EACH ROW EXECUTE FUNCTION "public"."enforce_nutrition_target_ownership"();



CREATE OR REPLACE TRIGGER "trg_equipment_instances_normalize_scope" BEFORE INSERT OR UPDATE OF "scope", "owner_user_id" ON "public"."equipment_instances" FOR EACH ROW EXECUTE FUNCTION "public"."normalize_equipment_instance_scope_values"();



CREATE OR REPLACE TRIGGER "trg_equipment_instances_touch_updated_at" BEFORE UPDATE ON "public"."equipment_instances" FOR EACH ROW EXECUTE FUNCTION "public"."touch_equipment_resistance_updated_at"();



CREATE OR REPLACE TRIGGER "trg_equipment_models_prevent_referenced_deactivation" BEFORE UPDATE OF "is_active" ON "public"."equipment_models" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_referenced_equipment_model_deactivation"();



CREATE OR REPLACE TRIGGER "trg_equipment_models_touch_updated_at" BEFORE UPDATE ON "public"."equipment_models" FOR EACH ROW EXECUTE FUNCTION "public"."touch_equipment_resistance_updated_at"();



CREATE OR REPLACE TRIGGER "trg_exercise_equipment_defaults_touch_updated_at" BEFORE UPDATE ON "public"."exercise_equipment_defaults" FOR EACH ROW EXECUTE FUNCTION "public"."touch_exercise_equipment_defaults_updated_at"();



CREATE OR REPLACE TRIGGER "trg_exercise_equipment_defaults_validate_model" BEFORE INSERT OR UPDATE OF "default_equipment_model_id" ON "public"."exercise_equipment_defaults" FOR EACH ROW EXECUTE FUNCTION "public"."validate_exercise_equipment_default_model"();



CREATE OR REPLACE TRIGGER "trg_exercises_search_refresh" BEFORE INSERT OR UPDATE ON "public"."exercises" FOR EACH ROW EXECUTE FUNCTION "public"."exercises_search_refresh"();



CREATE OR REPLACE TRIGGER "trg_follow_accepted_notify" AFTER UPDATE ON "public"."user_follows" FOR EACH ROW EXECUTE FUNCTION "public"."trg_follow_accepted_notify"();



CREATE OR REPLACE TRIGGER "trg_follow_insert_notify" AFTER INSERT ON "public"."user_follows" FOR EACH ROW EXECUTE FUNCTION "public"."trg_follow_notify"();



CREATE OR REPLACE TRIGGER "trg_food_cache_rate_limit" BEFORE INSERT ON "public"."food_cache" FOR EACH ROW EXECUTE FUNCTION "public"."_enforce_food_cache_daily_limit"();



CREATE OR REPLACE TRIGGER "trg_food_log_rate_limit" BEFORE INSERT ON "public"."food_logs" FOR EACH ROW EXECUTE FUNCTION "public"."_enforce_food_log_daily_limit"();



CREATE OR REPLACE TRIGGER "trg_food_log_rate_limit_event" AFTER INSERT ON "public"."food_logs" FOR EACH ROW EXECUTE FUNCTION "public"."_record_food_log_rate_limit_event"();



CREATE OR REPLACE TRIGGER "trg_moderation_action_log_no_delete" BEFORE DELETE ON "public"."moderation_action_log" FOR EACH ROW EXECUTE FUNCTION "public"."moderation_action_log_append_only_guard"();



CREATE OR REPLACE TRIGGER "trg_moderation_action_log_no_update" BEFORE UPDATE ON "public"."moderation_action_log" FOR EACH ROW EXECUTE FUNCTION "public"."moderation_action_log_append_only_guard"();



CREATE OR REPLACE TRIGGER "trg_post_comments_integrity_guard" BEFORE INSERT OR UPDATE ON "public"."post_comments" FOR EACH ROW EXECUTE FUNCTION "public"."post_comments_integrity_guard"();



CREATE OR REPLACE TRIGGER "trg_prevent_fast_linked_food_log_delete" BEFORE DELETE ON "public"."food_logs" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_fast_linked_food_log_mutation"();



CREATE OR REPLACE TRIGGER "trg_prevent_fast_linked_food_log_update" BEFORE UPDATE ON "public"."food_logs" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_fast_linked_food_log_mutation"();



CREATE OR REPLACE TRIGGER "trg_set_uid_custom_foods" BEFORE INSERT ON "public"."custom_foods" FOR EACH ROW EXECUTE FUNCTION "public"."_set_auth_uid"();



CREATE OR REPLACE TRIGGER "trg_set_uid_food_logs" BEFORE INSERT ON "public"."food_logs" FOR EACH ROW EXECUTE FUNCTION "public"."_set_auth_uid"();



CREATE OR REPLACE TRIGGER "trg_set_uid_weight_logs" BEFORE INSERT ON "public"."weight_logs" FOR EACH ROW EXECUTE FUNCTION "public"."_set_auth_uid"();



CREATE OR REPLACE TRIGGER "trg_set_uid_workouts" BEFORE INSERT ON "public"."workouts" FOR EACH ROW EXECUTE FUNCTION "public"."_set_auth_uid"();



CREATE OR REPLACE TRIGGER "trg_social_account_moderation_set_updated_at" BEFORE UPDATE ON "public"."social_account_moderation" FOR EACH ROW EXECUTE FUNCTION "public"."social_account_moderation_set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_user_posts_integrity_guard" BEFORE INSERT OR UPDATE ON "public"."user_posts" FOR EACH ROW EXECUTE FUNCTION "public"."user_posts_integrity_guard"();



CREATE OR REPLACE TRIGGER "trg_username_cooldown" BEFORE UPDATE ON "public"."user_profiles" FOR EACH ROW EXECUTE FUNCTION "public"."enforce_username_cooldown"();



CREATE OR REPLACE TRIGGER "trg_vulgarity_custom_foods" BEFORE INSERT OR UPDATE ON "public"."custom_foods" FOR EACH ROW EXECUTE FUNCTION "public"."_check_vulgarity"();



CREATE OR REPLACE TRIGGER "trg_vulgarity_food_cache" BEFORE INSERT OR UPDATE ON "public"."food_cache" FOR EACH ROW EXECUTE FUNCTION "public"."_check_vulgarity"();



CREATE OR REPLACE TRIGGER "trg_vulgarity_user_posts" BEFORE INSERT OR UPDATE ON "public"."user_posts" FOR EACH ROW EXECUTE FUNCTION "public"."_check_vulgarity"();



CREATE OR REPLACE TRIGGER "user_privacy_settings_set_updated_at" BEFORE UPDATE ON "public"."user_privacy_settings" FOR EACH ROW EXECUTE FUNCTION "private"."set_user_privacy_settings_updated_at"();



CREATE OR REPLACE TRIGGER "user_progression_states_set_updated_at" BEFORE UPDATE ON "public"."user_progression_states" FOR EACH ROW EXECUTE FUNCTION "private"."set_user_progression_states_updated_at"();



CREATE OR REPLACE TRIGGER "user_template_preferences_set_updated_at" BEFORE UPDATE ON "public"."user_template_preferences" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();



CREATE OR REPLACE TRIGGER "validate_dynamic_builder_target_fields" BEFORE INSERT OR UPDATE ON "public"."nutrition_goal_targets" FOR EACH ROW EXECUTE FUNCTION "public"."validate_dynamic_builder_target_fields"();



CREATE OR REPLACE TRIGGER "workout_sessions_set_updated_at" BEFORE UPDATE ON "public"."workout_sessions" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();



ALTER TABLE ONLY "private"."performance_recompute_queue"
    ADD CONSTRAINT "performance_recompute_queue_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "private"."performance_scoring_versions"
    ADD CONSTRAINT "performance_scoring_versions_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."activity_performance_efforts"
    ADD CONSTRAINT "activity_performance_efforts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."activity_performance_exclusions"
    ADD CONSTRAINT "activity_performance_exclusions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."admin_audit_logs"
    ADD CONSTRAINT "admin_audit_logs_admin_user_id_fkey" FOREIGN KEY ("admin_user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."arena_event_entries"
    ADD CONSTRAINT "arena_event_entries_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "public"."arena_events"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."arena_event_entries"
    ADD CONSTRAINT "arena_event_entries_participant_id_fkey" FOREIGN KEY ("participant_id") REFERENCES "public"."arena_room_participants"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."arena_event_entries"
    ADD CONSTRAINT "arena_event_entries_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "public"."arena_rooms"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."arena_event_entries"
    ADD CONSTRAINT "arena_event_entries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."arena_event_entries"
    ADD CONSTRAINT "arena_event_entries_wave_id_fkey" FOREIGN KEY ("wave_id") REFERENCES "public"."arena_event_waves"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."arena_event_host_grants"
    ADD CONSTRAINT "arena_event_host_grants_granted_by_user_id_fkey" FOREIGN KEY ("granted_by_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."arena_event_host_grants"
    ADD CONSTRAINT "arena_event_host_grants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."arena_event_results"
    ADD CONSTRAINT "arena_event_results_activity_summary_id_fkey" FOREIGN KEY ("activity_summary_id") REFERENCES "public"."arena_session_summaries"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."arena_event_results"
    ADD CONSTRAINT "arena_event_results_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "public"."arena_event_entries"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."arena_event_results"
    ADD CONSTRAINT "arena_event_results_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "public"."arena_events"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."arena_event_results"
    ADD CONSTRAINT "arena_event_results_participant_id_fkey" FOREIGN KEY ("participant_id") REFERENCES "public"."arena_room_participants"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."arena_event_results"
    ADD CONSTRAINT "arena_event_results_session_summary_id_fkey" FOREIGN KEY ("session_summary_id") REFERENCES "public"."arena_session_summaries"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."arena_event_results"
    ADD CONSTRAINT "arena_event_results_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."arena_event_results"
    ADD CONSTRAINT "arena_event_results_wave_id_fkey" FOREIGN KEY ("wave_id") REFERENCES "public"."arena_event_waves"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."arena_event_waves"
    ADD CONSTRAINT "arena_event_waves_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "public"."arena_events"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."arena_event_waves"
    ADD CONSTRAINT "arena_event_waves_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "public"."arena_rooms"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."arena_events"
    ADD CONSTRAINT "arena_events_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."arena_events"
    ADD CONSTRAINT "arena_events_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."arena_room_participants"
    ADD CONSTRAINT "arena_room_participants_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "public"."arena_rooms"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."arena_room_participants"
    ADD CONSTRAINT "arena_room_participants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."arena_rooms"
    ADD CONSTRAINT "arena_rooms_host_participant_id_fkey" FOREIGN KEY ("host_participant_id") REFERENCES "public"."arena_room_participants"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."arena_rooms"
    ADD CONSTRAINT "arena_rooms_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."arena_session_summaries"
    ADD CONSTRAINT "arena_session_summaries_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "public"."arena_rooms"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."arena_session_summaries"
    ADD CONSTRAINT "arena_session_summaries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."athlete_attribute_snapshots"
    ADD CONSTRAINT "athlete_attribute_snapshots_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."athlete_daily_metrics"
    ADD CONSTRAINT "athlete_daily_metrics_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."athlete_records"
    ADD CONSTRAINT "athlete_records_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."athlete_trial_previews"
    ADD CONSTRAINT "athlete_trial_previews_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."comment_likes"
    ADD CONSTRAINT "comment_likes_comment_id_fkey" FOREIGN KEY ("comment_id") REFERENCES "public"."post_comments"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."comment_likes"
    ADD CONSTRAINT "comment_likes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."equipment_brands"
    ADD CONSTRAINT "equipment_brands_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."equipment_exercise_links"
    ADD CONSTRAINT "equipment_exercise_links_equipment_instance_id_fkey" FOREIGN KEY ("equipment_instance_id") REFERENCES "public"."equipment_instances"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."equipment_exercise_links"
    ADD CONSTRAINT "equipment_exercise_links_equipment_model_id_fkey" FOREIGN KEY ("equipment_model_id") REFERENCES "public"."equipment_models"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."equipment_exercise_links"
    ADD CONSTRAINT "equipment_exercise_links_exercise_id_fkey" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."equipment_exercise_links"
    ADD CONSTRAINT "equipment_exercise_links_user_exercise_id_fkey" FOREIGN KEY ("user_exercise_id") REFERENCES "public"."user_exercises"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."equipment_exercise_links"
    ADD CONSTRAINT "equipment_exercise_links_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."equipment_instances"
    ADD CONSTRAINT "equipment_instances_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."equipment_instances"
    ADD CONSTRAINT "equipment_instances_equipment_model_id_fkey" FOREIGN KEY ("equipment_model_id") REFERENCES "public"."equipment_models"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."equipment_instances"
    ADD CONSTRAINT "equipment_instances_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."event_instances"
    ADD CONSTRAINT "event_instances_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."event_instances"
    ADD CONSTRAINT "event_instances_duplicate_of_event_instance_id_fkey" FOREIGN KEY ("duplicate_of_event_instance_id") REFERENCES "public"."event_instances"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."event_instances"
    ADD CONSTRAINT "event_instances_official_event_id_fkey" FOREIGN KEY ("official_event_id") REFERENCES "public"."official_events"("id");



ALTER TABLE ONLY "public"."event_instances"
    ADD CONSTRAINT "event_instances_sport_key_fkey" FOREIGN KEY ("sport_key") REFERENCES "public"."sport_types"("key");



ALTER TABLE ONLY "public"."event_share_tokens"
    ADD CONSTRAINT "event_share_tokens_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."event_share_tokens"
    ADD CONSTRAINT "event_share_tokens_event_instance_id_fkey" FOREIGN KEY ("event_instance_id") REFERENCES "public"."event_instances"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."exercise_equipment_defaults"
    ADD CONSTRAINT "exercise_equipment_defaults_default_equipment_instance_id_fkey" FOREIGN KEY ("default_equipment_instance_id") REFERENCES "public"."equipment_instances"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."exercise_equipment_defaults"
    ADD CONSTRAINT "exercise_equipment_defaults_default_equipment_model_id_fkey" FOREIGN KEY ("default_equipment_model_id") REFERENCES "public"."equipment_models"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."exercise_equipment_defaults"
    ADD CONSTRAINT "exercise_equipment_defaults_exercise_id_fkey" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."exercise_equipment_defaults"
    ADD CONSTRAINT "exercise_equipment_defaults_user_exercise_id_fkey" FOREIGN KEY ("user_exercise_id") REFERENCES "public"."user_exercises"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."exercise_equipment_defaults"
    ADD CONSTRAINT "exercise_equipment_defaults_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."exercise_sets"
    ADD CONSTRAINT "exercise_sets_equipment_instance_id_fkey" FOREIGN KEY ("equipment_instance_id") REFERENCES "public"."equipment_instances"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."exercise_sets"
    ADD CONSTRAINT "exercise_sets_equipment_model_id_fkey" FOREIGN KEY ("equipment_model_id") REFERENCES "public"."equipment_models"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."exercise_sets"
    ADD CONSTRAINT "exercise_sets_workout_exercise_id_fkey" FOREIGN KEY ("workout_exercise_id") REFERENCES "public"."workout_exercises"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."fasting_sessions"
    ADD CONSTRAINT "fasting_sessions_ended_by_food_log_id_fkey" FOREIGN KEY ("ended_by_food_log_id") REFERENCES "public"."food_logs"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."planned_workout_exercises"
    ADD CONSTRAINT "fk_pwe_exercise" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."planned_workout_exercises"
    ADD CONSTRAINT "fk_pwe_user_exercise" FOREIGN KEY ("user_exercise_id") REFERENCES "public"."user_exercises"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."routine_exercises"
    ADD CONSTRAINT "fk_re_exercise" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id");



ALTER TABLE ONLY "public"."routine_exercises"
    ADD CONSTRAINT "fk_re_user_exercise" FOREIGN KEY ("user_exercise_id") REFERENCES "public"."user_exercises"("id");



ALTER TABLE ONLY "public"."workout_exercises"
    ADD CONSTRAINT "fk_we_exercise" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id");



ALTER TABLE ONLY "public"."workout_exercises"
    ADD CONSTRAINT "fk_we_user_exercise" FOREIGN KEY ("user_exercise_id") REFERENCES "public"."user_exercises"("id");



ALTER TABLE ONLY "public"."food_cache_flags"
    ADD CONSTRAINT "food_cache_flags_barcode_fkey" FOREIGN KEY ("barcode") REFERENCES "public"."food_cache"("barcode") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."food_flag_reviews"
    ADD CONSTRAINT "food_flag_reviews_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."food_log_rate_limit_events"
    ADD CONSTRAINT "food_log_rate_limit_events_food_log_id_fkey" FOREIGN KEY ("food_log_id") REFERENCES "public"."food_logs"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."food_logs"
    ADD CONSTRAINT "food_logs_custom_food_id_fkey" FOREIGN KEY ("custom_food_id") REFERENCES "public"."custom_foods"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."health_activities"
    ADD CONSTRAINT "health_activities_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."health_daily_summaries"
    ADD CONSTRAINT "health_daily_summaries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."library_favorites"
    ADD CONSTRAINT "library_favorites_custom_food_id_fkey" FOREIGN KEY ("custom_food_id") REFERENCES "public"."custom_foods"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."library_favorites"
    ADD CONSTRAINT "library_favorites_recipe_id_fkey" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."library_favorites"
    ADD CONSTRAINT "library_favorites_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."notifications"
    ADD CONSTRAINT "notifications_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."notifications"
    ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."nutrition_checkins"
    ADD CONSTRAINT "nutrition_checkins_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "public"."nutrition_goal_plans"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."nutrition_checkins"
    ADD CONSTRAINT "nutrition_checkins_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."nutrition_goal_plans"
    ADD CONSTRAINT "nutrition_goal_plans_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."nutrition_goal_preferences"
    ADD CONSTRAINT "nutrition_goal_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."nutrition_goal_targets"
    ADD CONSTRAINT "nutrition_goal_targets_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "public"."nutrition_goal_plans"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."nutrition_goal_targets"
    ADD CONSTRAINT "nutrition_goal_targets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."official_events"
    ADD CONSTRAINT "official_events_parent_event_fk" FOREIGN KEY ("parent_event_id") REFERENCES "public"."official_events"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."official_events"
    ADD CONSTRAINT "official_events_sport_key_fk" FOREIGN KEY ("sport_key") REFERENCES "public"."sport_types"("key");



ALTER TABLE ONLY "public"."official_events"
    ADD CONSTRAINT "official_events_sport_key_fkey" FOREIGN KEY ("sport_key") REFERENCES "public"."sport_types"("key");



ALTER TABLE ONLY "public"."plan_sessions"
    ADD CONSTRAINT "plan_sessions_detached_from_template_version_id_fkey" FOREIGN KEY ("detached_from_template_version_id") REFERENCES "public"."template_versions"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."plan_sessions"
    ADD CONSTRAINT "plan_sessions_detached_template_pair_fk" FOREIGN KEY ("source_template_id", "detached_from_template_version_id") REFERENCES "public"."template_versions"("template_id", "id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."plan_sessions"
    ADD CONSTRAINT "plan_sessions_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "public"."training_programs"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."plan_sessions"
    ADD CONSTRAINT "plan_sessions_source_template_id_fkey" FOREIGN KEY ("source_template_id") REFERENCES "public"."templates"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."plan_sessions"
    ADD CONSTRAINT "plan_sessions_source_template_pair_fk" FOREIGN KEY ("source_template_id", "source_template_version_id") REFERENCES "public"."template_versions"("template_id", "id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."plan_sessions"
    ADD CONSTRAINT "plan_sessions_source_template_version_id_fkey" FOREIGN KEY ("source_template_version_id") REFERENCES "public"."template_versions"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."planned_recovery_sessions"
    ADD CONSTRAINT "planned_recovery_sessions_program_id_fkey" FOREIGN KEY ("program_id") REFERENCES "public"."training_programs"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."planned_workout_exercises"
    ADD CONSTRAINT "planned_workout_exercises_planned_workout_id_fkey" FOREIGN KEY ("planned_workout_id") REFERENCES "public"."planned_workouts"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."planned_workout_sets"
    ADD CONSTRAINT "planned_workout_sets_planned_workout_exercise_id_fkey" FOREIGN KEY ("planned_workout_exercise_id") REFERENCES "public"."planned_workout_exercises"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."planned_workout_steps"
    ADD CONSTRAINT "planned_workout_steps_planned_workout_id_fkey" FOREIGN KEY ("planned_workout_id") REFERENCES "public"."planned_workouts"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."planned_workout_steps"
    ADD CONSTRAINT "planned_workout_steps_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "public"."planned_workouts"
    ADD CONSTRAINT "planned_workouts_completed_health_activity_id_fkey" FOREIGN KEY ("completed_health_activity_id") REFERENCES "public"."health_activities"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."planned_workouts"
    ADD CONSTRAINT "planned_workouts_completed_workout_id_fkey" FOREIGN KEY ("completed_workout_id") REFERENCES "public"."workouts"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."planned_workouts"
    ADD CONSTRAINT "planned_workouts_plan_session_id_fkey" FOREIGN KEY ("plan_session_id") REFERENCES "public"."plan_sessions"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."planned_workouts"
    ADD CONSTRAINT "planned_workouts_program_id_fkey" FOREIGN KEY ("program_id") REFERENCES "public"."training_programs"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."planned_workouts"
    ADD CONSTRAINT "planned_workouts_source_template_id_fkey" FOREIGN KEY ("source_template_id") REFERENCES "public"."templates"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."planned_workouts"
    ADD CONSTRAINT "planned_workouts_source_template_pair_fk" FOREIGN KEY ("source_template_id", "source_template_version_id") REFERENCES "public"."template_versions"("template_id", "id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."planned_workouts"
    ADD CONSTRAINT "planned_workouts_source_template_version_id_fkey" FOREIGN KEY ("source_template_version_id") REFERENCES "public"."template_versions"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."planned_workouts"
    ADD CONSTRAINT "planned_workouts_superseded_by_planned_workout_id_fkey" FOREIGN KEY ("superseded_by_planned_workout_id") REFERENCES "public"."planned_workouts"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."post_comments"
    ADD CONSTRAINT "post_comments_moderation_hidden_by_user_id_fkey" FOREIGN KEY ("moderation_hidden_by_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."post_comments"
    ADD CONSTRAINT "post_comments_moderation_restored_by_user_id_fkey" FOREIGN KEY ("moderation_restored_by_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."post_comments"
    ADD CONSTRAINT "post_comments_parent_comment_id_fkey" FOREIGN KEY ("parent_comment_id") REFERENCES "public"."post_comments"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."post_comments"
    ADD CONSTRAINT "post_comments_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "public"."user_posts"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."post_comments"
    ADD CONSTRAINT "post_comments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."post_likes"
    ADD CONSTRAINT "post_likes_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "public"."user_posts"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."post_likes"
    ADD CONSTRAINT "post_likes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_id_fkey" FOREIGN KEY ("id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."recipe_ingredients"
    ADD CONSTRAINT "recipe_ingredients_recipe_id_fkey" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."recipes"
    ADD CONSTRAINT "recipes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."recovery_sessions"
    ADD CONSTRAINT "recovery_sessions_planned_recovery_session_id_fkey" FOREIGN KEY ("planned_recovery_session_id") REFERENCES "public"."planned_recovery_sessions"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."routine_exercises"
    ADD CONSTRAINT "routine_exercises_routine_id_fkey" FOREIGN KEY ("routine_id") REFERENCES "public"."routines"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."routine_sets"
    ADD CONSTRAINT "routine_sets_routine_exercise_id_fkey" FOREIGN KEY ("routine_exercise_id") REFERENCES "public"."routine_exercises"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."social_account_moderation"
    ADD CONSTRAINT "social_account_moderation_lifted_by_user_id_fkey" FOREIGN KEY ("lifted_by_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."social_account_moderation"
    ADD CONSTRAINT "social_account_moderation_suspended_by_user_id_fkey" FOREIGN KEY ("suspended_by_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."social_account_moderation"
    ADD CONSTRAINT "social_account_moderation_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."tdee_excluded_days"
    ADD CONSTRAINT "tdee_excluded_days_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."tdee_history"
    ADD CONSTRAINT "tdee_history_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."template_versions"
    ADD CONSTRAINT "template_versions_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."template_versions"
    ADD CONSTRAINT "template_versions_duplicated_from_pair_fk" FOREIGN KEY ("duplicated_from_template_id", "duplicated_from_version_id") REFERENCES "public"."template_versions"("template_id", "id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."template_versions"
    ADD CONSTRAINT "template_versions_duplicated_from_template_id_fkey" FOREIGN KEY ("duplicated_from_template_id") REFERENCES "public"."templates"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."template_versions"
    ADD CONSTRAINT "template_versions_duplicated_from_version_id_fkey" FOREIGN KEY ("duplicated_from_version_id") REFERENCES "public"."template_versions"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."template_versions"
    ADD CONSTRAINT "template_versions_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "public"."templates"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."templates"
    ADD CONSTRAINT "templates_latest_version_fk" FOREIGN KEY ("latest_version_id") REFERENCES "public"."template_versions"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."templates"
    ADD CONSTRAINT "templates_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_blocks"
    ADD CONSTRAINT "user_blocks_blocked_id_fkey" FOREIGN KEY ("blocked_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_blocks"
    ADD CONSTRAINT "user_blocks_blocker_id_fkey" FOREIGN KEY ("blocker_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_event_participations"
    ADD CONSTRAINT "user_event_participations_event_instance_id_fkey" FOREIGN KEY ("event_instance_id") REFERENCES "public"."event_instances"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_event_participations"
    ADD CONSTRAINT "user_event_participations_linked_activity_id_fkey" FOREIGN KEY ("linked_activity_id") REFERENCES "public"."health_activities"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."user_event_participations"
    ADD CONSTRAINT "user_event_participations_sport_key_fkey" FOREIGN KEY ("sport_key") REFERENCES "public"."sport_types"("key");



ALTER TABLE ONLY "public"."user_event_participations"
    ADD CONSTRAINT "user_event_participations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_follows"
    ADD CONSTRAINT "user_follows_follower_id_fkey" FOREIGN KEY ("follower_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_follows"
    ADD CONSTRAINT "user_follows_following_id_fkey" FOREIGN KEY ("following_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_posts"
    ADD CONSTRAINT "user_posts_activity_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "public"."health_activities"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_posts"
    ADD CONSTRAINT "user_posts_moderation_hidden_by_user_id_fkey" FOREIGN KEY ("moderation_hidden_by_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."user_posts"
    ADD CONSTRAINT "user_posts_moderation_restored_by_user_id_fkey" FOREIGN KEY ("moderation_restored_by_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."user_posts"
    ADD CONSTRAINT "user_posts_passport_entry_id_fkey" FOREIGN KEY ("passport_entry_id") REFERENCES "public"."user_event_participations"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."user_posts"
    ADD CONSTRAINT "user_posts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_posts"
    ADD CONSTRAINT "user_posts_workout_id_fkey" FOREIGN KEY ("workout_id") REFERENCES "public"."workouts"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_privacy_settings"
    ADD CONSTRAINT "user_privacy_settings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_profiles"
    ADD CONSTRAINT "user_profiles_id_fkey" FOREIGN KEY ("id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_progression_states"
    ADD CONSTRAINT "user_progression_states_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_roles"
    ADD CONSTRAINT "user_roles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_roles"
    ADD CONSTRAINT "user_roles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_settings"
    ADD CONSTRAINT "user_settings_user_id_auth_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE NOT VALID;



ALTER TABLE ONLY "public"."user_template_preferences"
    ADD CONSTRAINT "user_template_preferences_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "public"."templates"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."user_template_preferences"
    ADD CONSTRAINT "user_template_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."water_logs"
    ADD CONSTRAINT "water_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."weight_goals"
    ADD CONSTRAINT "weight_goals_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."workout_exercises"
    ADD CONSTRAINT "workout_exercises_equipment_brand_id_fkey" FOREIGN KEY ("equipment_brand_id") REFERENCES "public"."equipment_brands"("id");



ALTER TABLE ONLY "public"."workout_exercises"
    ADD CONSTRAINT "workout_exercises_workout_id_fkey" FOREIGN KEY ("workout_id") REFERENCES "public"."workouts"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."workout_sessions"
    ADD CONSTRAINT "workout_sessions_planned_workout_id_fkey" FOREIGN KEY ("planned_workout_id") REFERENCES "public"."planned_workouts"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."workout_sessions"
    ADD CONSTRAINT "workout_sessions_source_template_id_fkey" FOREIGN KEY ("source_template_id") REFERENCES "public"."templates"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."workout_sessions"
    ADD CONSTRAINT "workout_sessions_source_template_pair_fk" FOREIGN KEY ("source_template_id", "source_template_version_id") REFERENCES "public"."template_versions"("template_id", "id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."workout_sessions"
    ADD CONSTRAINT "workout_sessions_source_template_version_id_fkey" FOREIGN KEY ("source_template_version_id") REFERENCES "public"."template_versions"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."workout_sessions"
    ADD CONSTRAINT "workout_sessions_started_from_plan_session_id_fkey" FOREIGN KEY ("started_from_plan_session_id") REFERENCES "public"."plan_sessions"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."workout_sessions"
    ADD CONSTRAINT "workout_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."workouts"
    ADD CONSTRAINT "workouts_planned_workout_id_fkey" FOREIGN KEY ("planned_workout_id") REFERENCES "public"."planned_workouts"("id") ON DELETE SET NULL;



CREATE POLICY "No direct access to comment_likes" ON "public"."comment_likes" USING (false);



CREATE POLICY "No direct access to post_likes" ON "public"."post_likes" USING (false);



CREATE POLICY "Users access own planned_workout_sets" ON "public"."planned_workout_sets" USING ((EXISTS ( SELECT 1
   FROM "public"."planned_workout_exercises" "pwe"
  WHERE (("pwe"."id" = "planned_workout_sets"."planned_workout_exercise_id") AND ("pwe"."user_id" = "auth"."uid"()))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."planned_workout_exercises" "pwe"
  WHERE (("pwe"."id" = "planned_workout_sets"."planned_workout_exercise_id") AND ("pwe"."user_id" = "auth"."uid"())))));



CREATE POLICY "Users can delete own water logs" ON "public"."water_logs" FOR DELETE USING (("auth"."uid"() = "user_id"));



CREATE POLICY "Users can insert own profile" ON "public"."user_profiles" FOR INSERT WITH CHECK (("auth"."uid"() = "id"));



CREATE POLICY "Users can insert own water logs" ON "public"."water_logs" FOR INSERT WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "Users can update own profile" ON "public"."user_profiles" FOR UPDATE USING (("auth"."uid"() = "id")) WITH CHECK (("auth"."uid"() = "id"));



CREATE POLICY "Users can update own water logs" ON "public"."water_logs" FOR UPDATE USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "Users can view own profile" ON "public"."user_profiles" FOR SELECT USING (("auth"."uid"() = "id"));



CREATE POLICY "Users can view own water logs" ON "public"."water_logs" FOR SELECT USING (("auth"."uid"() = "user_id"));



CREATE POLICY "Users manage own planned_recovery_sessions" ON "public"."planned_recovery_sessions" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "Users manage own planned_workout_exercises" ON "public"."planned_workout_exercises" TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "Users manage own training_programs" ON "public"."training_programs" TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "Users manage own workout steps" ON "public"."planned_workout_steps" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."account_deletion_requests" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."activity_performance_efforts" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "activity_performance_efforts_owner_select" ON "public"."activity_performance_efforts" FOR SELECT TO "authenticated" USING ((( SELECT "auth"."uid"() AS "uid") = "user_id"));



ALTER TABLE "public"."activity_performance_exclusions" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "activity_performance_exclusions_owner_insert" ON "public"."activity_performance_exclusions" FOR INSERT TO "authenticated" WITH CHECK (((( SELECT "auth"."uid"() AS "uid") = "user_id") AND ("reason" = 'user'::"text")));



CREATE POLICY "activity_performance_exclusions_owner_select" ON "public"."activity_performance_exclusions" FOR SELECT TO "authenticated" USING ((( SELECT "auth"."uid"() AS "uid") = "user_id"));



CREATE POLICY "activity_performance_exclusions_owner_update" ON "public"."activity_performance_exclusions" FOR UPDATE TO "authenticated" USING ((( SELECT "auth"."uid"() AS "uid") = "user_id")) WITH CHECK (((( SELECT "auth"."uid"() AS "uid") = "user_id") AND ("reason" = 'user'::"text")));



ALTER TABLE "public"."admin_audit_logs" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "arena event entries readable by owner or self" ON "public"."arena_event_entries" FOR SELECT TO "authenticated" USING ((("user_id" = ( SELECT "auth"."uid"() AS "uid")) OR "public"."arena_is_event_owner"("event_id")));



CREATE POLICY "arena event host grants read own" ON "public"."arena_event_host_grants" FOR SELECT TO "authenticated" USING (("user_id" = ( SELECT "auth"."uid"() AS "uid")));



CREATE POLICY "arena event results readable by event access" ON "public"."arena_event_results" FOR SELECT TO "authenticated" USING ("public"."arena_can_read_event"("event_id", NULL::"text"));



CREATE POLICY "arena event waves readable by event access" ON "public"."arena_event_waves" FOR SELECT TO "authenticated" USING ("public"."arena_can_read_event"("event_id", NULL::"text"));



CREATE POLICY "arena events readable by visibility or access" ON "public"."arena_events" FOR SELECT TO "authenticated" USING ("public"."arena_can_read_event"("id", NULL::"text"));



CREATE POLICY "arena participants insert own" ON "public"."arena_room_participants" FOR INSERT TO "authenticated" WITH CHECK ((("user_id" = ( SELECT "auth"."uid"() AS "uid")) AND ((("role" = 'host'::"text") AND (EXISTS ( SELECT 1
   FROM "public"."arena_rooms" "room"
  WHERE (("room"."id" = "arena_room_participants"."room_id") AND ("room"."owner_user_id" = ( SELECT "auth"."uid"() AS "uid")) AND ("room"."status" = ANY (ARRAY['staging'::"text", 'active'::"text"])))))) OR (("role" <> 'host'::"text") AND ( SELECT "public"."arena_is_room_participant"("arena_room_participants"."room_id") AS "arena_is_room_participant")))));



CREATE POLICY "arena participants read room participants" ON "public"."arena_room_participants" FOR SELECT TO "authenticated" USING ((("user_id" = ( SELECT "auth"."uid"() AS "uid")) OR ( SELECT "public"."arena_is_room_participant"("arena_room_participants"."room_id") AS "arena_is_room_participant")));



CREATE POLICY "arena participants update own" ON "public"."arena_room_participants" FOR UPDATE TO "authenticated" USING (("user_id" = ( SELECT "auth"."uid"() AS "uid"))) WITH CHECK (("user_id" = ( SELECT "auth"."uid"() AS "uid")));



CREATE POLICY "arena rooms create own" ON "public"."arena_rooms" FOR INSERT TO "authenticated" WITH CHECK ((("owner_user_id" = ( SELECT "auth"."uid"() AS "uid")) AND ("status" = ANY (ARRAY['staging'::"text", 'active'::"text"])) AND ((("visibility" = 'unlisted'::"text") AND ("room_mode" = 'private_room'::"text")) OR (COALESCE((NULLIF(("auth"."jwt"() ->> 'is_anonymous'::"text"), ''::"text"))::boolean, false) IS FALSE))));



CREATE POLICY "arena rooms read owned or participated" ON "public"."arena_rooms" FOR SELECT TO "authenticated" USING ((("owner_user_id" = ( SELECT "auth"."uid"() AS "uid")) OR ( SELECT "public"."arena_is_room_participant"("arena_rooms"."id") AS "arena_is_room_participant")));



CREATE POLICY "arena rooms update own or hosted" ON "public"."arena_rooms" FOR UPDATE TO "authenticated" USING ((("owner_user_id" = ( SELECT "auth"."uid"() AS "uid")) OR ( SELECT "public"."arena_is_room_host"("arena_rooms"."id") AS "arena_is_room_host"))) WITH CHECK (((("owner_user_id" = ( SELECT "auth"."uid"() AS "uid")) OR ( SELECT "public"."arena_is_room_host"("arena_rooms"."id") AS "arena_is_room_host")) AND ((("visibility" = 'unlisted'::"text") AND ("room_mode" = 'private_room'::"text")) OR (COALESCE((NULLIF(("auth"."jwt"() ->> 'is_anonymous'::"text"), ''::"text"))::boolean, false) IS FALSE))));



CREATE POLICY "arena summaries insert own" ON "public"."arena_session_summaries" FOR INSERT TO "authenticated" WITH CHECK ((("user_id" = ( SELECT "auth"."uid"() AS "uid")) AND (COALESCE((NULLIF(("auth"."jwt"() ->> 'is_anonymous'::"text"), ''::"text"))::boolean, false) IS FALSE)));



CREATE POLICY "arena summaries read own or hosted" ON "public"."arena_session_summaries" FOR SELECT TO "authenticated" USING ((("user_id" = ( SELECT "auth"."uid"() AS "uid")) OR (("room_id" IS NOT NULL) AND ( SELECT "public"."arena_is_room_host"("arena_session_summaries"."room_id") AS "arena_is_room_host"))));



CREATE POLICY "arena summaries update own" ON "public"."arena_session_summaries" FOR UPDATE TO "authenticated" USING ((("user_id" = ( SELECT "auth"."uid"() AS "uid")) AND (COALESCE((NULLIF(("auth"."jwt"() ->> 'is_anonymous'::"text"), ''::"text"))::boolean, false) IS FALSE))) WITH CHECK ((("user_id" = ( SELECT "auth"."uid"() AS "uid")) AND (COALESCE((NULLIF(("auth"."jwt"() ->> 'is_anonymous'::"text"), ''::"text"))::boolean, false) IS FALSE)));



ALTER TABLE "public"."arena_event_entries" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "arena_event_entries_insert_registration" ON "public"."arena_event_entries" FOR INSERT TO "authenticated" WITH CHECK ((("user_id" = "auth"."uid"()) AND (COALESCE((("auth"."jwt"() ->> 'is_anonymous'::"text"))::boolean, false) IS FALSE) AND ("status" = 'registered'::"text") AND ("participant_role" = ANY (ARRAY['participant'::"text", 'spectator'::"text"])) AND (EXISTS ( SELECT 1
   FROM "public"."arena_events" "event"
  WHERE (("event"."id" = "arena_event_entries"."event_id") AND ("event"."is_official" IS TRUE) AND ("event"."status" = ANY (ARRAY['registration_open'::"text", 'lobby_open'::"text"])) AND ("event"."visibility" = 'public_listed'::"text") AND ("arena_event_entries"."device_role" = ANY ("event"."supported_device_roles"))))) AND (("wave_id" IS NULL) OR (EXISTS ( SELECT 1
   FROM "public"."arena_event_waves" "wave"
  WHERE (("wave"."id" = "arena_event_entries"."wave_id") AND ("wave"."event_id" = "arena_event_entries"."event_id")))))));



CREATE POLICY "arena_event_entries_select_own_or_admin" ON "public"."arena_event_entries" FOR SELECT TO "authenticated" USING ((("user_id" = "auth"."uid"()) OR "public"."is_admin"("auth"."uid"())));



ALTER TABLE "public"."arena_event_host_grants" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."arena_event_results" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "arena_event_results_select_own" ON "public"."arena_event_results" FOR SELECT TO "authenticated" USING ((("user_id" = "auth"."uid"()) OR "public"."is_admin"("auth"."uid"())));



CREATE POLICY "arena_event_results_select_visible_event" ON "public"."arena_event_results" FOR SELECT TO "authenticated", "anon" USING ((EXISTS ( SELECT 1
   FROM "public"."arena_events" "event"
  WHERE (("event"."id" = "arena_event_results"."event_id") AND ("event"."is_official" IS TRUE) AND ("event"."visibility" = 'public_listed'::"text") AND ("event"."status" = ANY (ARRAY['results'::"text", 'closed'::"text"]))))));



ALTER TABLE "public"."arena_event_waves" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "arena_event_waves_select_visible_event" ON "public"."arena_event_waves" FOR SELECT TO "authenticated", "anon" USING (((EXISTS ( SELECT 1
   FROM "public"."arena_events" "event"
  WHERE (("event"."id" = "arena_event_waves"."event_id") AND ("event"."is_official" IS TRUE) AND ("event"."visibility" = 'public_listed'::"text") AND ("event"."status" = ANY (ARRAY['scheduled'::"text", 'registration_open'::"text", 'lobby_open'::"text", 'staging'::"text", 'active'::"text", 'finishing'::"text", 'results'::"text", 'closed'::"text"]))))) OR (EXISTS ( SELECT 1
   FROM "public"."arena_event_entries" "entry"
  WHERE (("entry"."event_id" = "arena_event_waves"."event_id") AND ("entry"."user_id" = "auth"."uid"())))) OR "public"."is_admin"("auth"."uid"())));



ALTER TABLE "public"."arena_events" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "arena_events_select_admin" ON "public"."arena_events" FOR SELECT TO "authenticated" USING ("public"."is_admin"("auth"."uid"()));



CREATE POLICY "arena_events_select_participant" ON "public"."arena_events" FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."arena_event_entries" "entry"
  WHERE (("entry"."event_id" = "arena_events"."id") AND ("entry"."user_id" = "auth"."uid"())))));



CREATE POLICY "arena_events_select_public" ON "public"."arena_events" FOR SELECT TO "authenticated", "anon" USING ((("is_official" IS TRUE) AND ("visibility" = 'public_listed'::"text") AND ("status" = ANY (ARRAY['scheduled'::"text", 'registration_open'::"text", 'lobby_open'::"text", 'staging'::"text", 'active'::"text", 'finishing'::"text", 'results'::"text", 'closed'::"text"]))));



ALTER TABLE "public"."arena_room_participants" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."arena_rooms" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."arena_session_summaries" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."arena_worlds" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "arena_worlds_select_active" ON "public"."arena_worlds" FOR SELECT TO "authenticated", "anon" USING (("is_active" IS TRUE));



ALTER TABLE "public"."athlete_attribute_snapshots" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "athlete_attribute_snapshots_owner_select" ON "public"."athlete_attribute_snapshots" FOR SELECT TO "authenticated" USING ((( SELECT "auth"."uid"() AS "uid") = "user_id"));



ALTER TABLE "public"."athlete_daily_metrics" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "athlete_daily_metrics_owner_select" ON "public"."athlete_daily_metrics" FOR SELECT TO "authenticated" USING ((( SELECT "auth"."uid"() AS "uid") = "user_id"));



ALTER TABLE "public"."athlete_records" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "athlete_records_owner_select" ON "public"."athlete_records" FOR SELECT TO "authenticated" USING ((( SELECT "auth"."uid"() AS "uid") = "user_id"));



ALTER TABLE "public"."athlete_trial_previews" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "athlete_trial_previews_owner_select" ON "public"."athlete_trial_previews" FOR SELECT TO "authenticated" USING ((( SELECT "auth"."uid"() AS "uid") = "user_id"));



ALTER TABLE "public"."banned_words" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "bw_select" ON "public"."banned_words" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "cf_delete" ON "public"."custom_foods" FOR DELETE TO "authenticated" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "cf_insert" ON "public"."custom_foods" FOR INSERT TO "authenticated" WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "cf_select" ON "public"."custom_foods" FOR SELECT TO "authenticated" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "cf_update" ON "public"."custom_foods" FOR UPDATE TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."comment_likes" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."content_reports" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."custom_foods" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "eb_delete" ON "public"."equipment_brands" FOR DELETE USING ((("user_id" = "auth"."uid"()) AND ("is_system" = false)));



CREATE POLICY "eb_insert" ON "public"."equipment_brands" FOR INSERT WITH CHECK ((("user_id" = "auth"."uid"()) AND ("is_system" = false)));



CREATE POLICY "eb_select" ON "public"."equipment_brands" FOR SELECT USING ((("is_system" = true) OR ("user_id" = "auth"."uid"())));



CREATE POLICY "eb_update" ON "public"."equipment_brands" FOR UPDATE USING ((("user_id" = "auth"."uid"()) AND ("is_system" = false)));



ALTER TABLE "public"."equipment_brands" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."equipment_exercise_links" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "equipment_exercise_links_user_delete" ON "public"."equipment_exercise_links" FOR DELETE TO "authenticated" USING (("user_id" = "auth"."uid"()));



CREATE POLICY "equipment_exercise_links_user_insert" ON "public"."equipment_exercise_links" FOR INSERT TO "authenticated" WITH CHECK ((("user_id" = "auth"."uid"()) AND (("equipment_instance_id" IS NULL) OR (EXISTS ( SELECT 1
   FROM "public"."equipment_instances" "ei"
  WHERE (("ei"."id" = "equipment_exercise_links"."equipment_instance_id") AND ("ei"."scope" = 'user'::"text") AND ("ei"."owner_user_id" = "auth"."uid"()))))) AND (("equipment_model_id" IS NULL) OR (EXISTS ( SELECT 1
   FROM "public"."equipment_models" "em"
  WHERE (("em"."id" = "equipment_exercise_links"."equipment_model_id") AND ("em"."is_active" = true)))))));



CREATE POLICY "equipment_exercise_links_user_select" ON "public"."equipment_exercise_links" FOR SELECT TO "authenticated" USING (("user_id" = "auth"."uid"()));



CREATE POLICY "equipment_exercise_links_user_update" ON "public"."equipment_exercise_links" FOR UPDATE TO "authenticated" USING (("user_id" = "auth"."uid"())) WITH CHECK ((("user_id" = "auth"."uid"()) AND (("equipment_instance_id" IS NULL) OR (EXISTS ( SELECT 1
   FROM "public"."equipment_instances" "ei"
  WHERE (("ei"."id" = "equipment_exercise_links"."equipment_instance_id") AND ("ei"."scope" = 'user'::"text") AND ("ei"."owner_user_id" = "auth"."uid"()))))) AND (("equipment_model_id" IS NULL) OR (EXISTS ( SELECT 1
   FROM "public"."equipment_models" "em"
  WHERE (("em"."id" = "equipment_exercise_links"."equipment_model_id") AND ("em"."is_active" = true)))))));



ALTER TABLE "public"."equipment_instances" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "equipment_instances_user_delete" ON "public"."equipment_instances" FOR DELETE TO "authenticated" USING ((("scope" = 'user'::"text") AND ("owner_user_id" = "auth"."uid"())));



CREATE POLICY "equipment_instances_user_insert" ON "public"."equipment_instances" FOR INSERT TO "authenticated" WITH CHECK ((("scope" = 'user'::"text") AND ("owner_user_id" = "auth"."uid"()) AND (("created_by_user_id" IS NULL) OR ("created_by_user_id" = "auth"."uid"())) AND ("gym_id" IS NULL)));



CREATE POLICY "equipment_instances_user_select" ON "public"."equipment_instances" FOR SELECT TO "authenticated" USING ((("scope" = 'user'::"text") AND ("owner_user_id" = "auth"."uid"())));



CREATE POLICY "equipment_instances_user_update" ON "public"."equipment_instances" FOR UPDATE TO "authenticated" USING ((("scope" = 'user'::"text") AND ("owner_user_id" = "auth"."uid"()))) WITH CHECK ((("scope" = 'user'::"text") AND ("owner_user_id" = "auth"."uid"()) AND ("gym_id" IS NULL)));



ALTER TABLE "public"."equipment_models" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "equipment_models_select" ON "public"."equipment_models" FOR SELECT TO "authenticated" USING (("is_active" = true));



CREATE POLICY "es_delete" ON "public"."exercise_sets" FOR DELETE TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM ("public"."workout_exercises" "we"
     JOIN "public"."workouts" "w" ON (("w"."id" = "we"."workout_id")))
  WHERE (("we"."id" = "exercise_sets"."workout_exercise_id") AND ("w"."user_id" = "auth"."uid"()) AND ("we"."user_id" = "auth"."uid"())))));



CREATE POLICY "es_insert" ON "public"."exercise_sets" FOR INSERT TO "authenticated" WITH CHECK ((EXISTS ( SELECT 1
   FROM ("public"."workout_exercises" "we"
     JOIN "public"."workouts" "w" ON (("w"."id" = "we"."workout_id")))
  WHERE (("we"."id" = "exercise_sets"."workout_exercise_id") AND ("w"."user_id" = "auth"."uid"()) AND ("we"."user_id" = "auth"."uid"())))));



CREATE POLICY "es_select" ON "public"."exercise_sets" FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM ("public"."workout_exercises" "we"
     JOIN "public"."workouts" "w" ON (("w"."id" = "we"."workout_id")))
  WHERE (("we"."id" = "exercise_sets"."workout_exercise_id") AND ("w"."user_id" = "auth"."uid"()) AND ("we"."user_id" = "auth"."uid"())))));



CREATE POLICY "es_update" ON "public"."exercise_sets" FOR UPDATE TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM ("public"."workout_exercises" "we"
     JOIN "public"."workouts" "w" ON (("w"."id" = "we"."workout_id")))
  WHERE (("we"."id" = "exercise_sets"."workout_exercise_id") AND ("w"."user_id" = "auth"."uid"()) AND ("we"."user_id" = "auth"."uid"()))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM ("public"."workout_exercises" "we"
     JOIN "public"."workouts" "w" ON (("w"."id" = "we"."workout_id")))
  WHERE (("we"."id" = "exercise_sets"."workout_exercise_id") AND ("w"."user_id" = "auth"."uid"()) AND ("we"."user_id" = "auth"."uid"())))));



ALTER TABLE "public"."event_instances" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "event_instances_delete" ON "public"."event_instances" FOR DELETE TO "authenticated" USING ((("auth"."uid"() = "created_by_user_id") AND (NOT (EXISTS ( SELECT 1
   FROM "public"."user_event_participations" "uep"
  WHERE (("uep"."event_instance_id" = "uep"."id") AND ("uep"."user_id" <> "auth"."uid"())))))));



CREATE POLICY "event_instances_insert" ON "public"."event_instances" FOR INSERT TO "authenticated" WITH CHECK (("auth"."uid"() = "created_by_user_id"));



CREATE POLICY "event_instances_select" ON "public"."event_instances" FOR SELECT TO "authenticated" USING (((("official_event_id" IS NULL) AND ("created_by_user_id" = "auth"."uid"())) OR (("official_event_id" IS NOT NULL) AND (EXISTS ( SELECT 1
   FROM "public"."official_events" "oe"
  WHERE (("oe"."id" = "event_instances"."official_event_id") AND COALESCE("oe"."is_published", false)))))));



CREATE POLICY "event_instances_update" ON "public"."event_instances" FOR UPDATE TO "authenticated" USING (("auth"."uid"() = "created_by_user_id")) WITH CHECK (("auth"."uid"() = "created_by_user_id"));



ALTER TABLE "public"."event_share_tokens" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."exercise_equipment_defaults" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "exercise_equipment_defaults_user_delete" ON "public"."exercise_equipment_defaults" FOR DELETE TO "authenticated" USING (("user_id" = "auth"."uid"()));



CREATE POLICY "exercise_equipment_defaults_user_insert" ON "public"."exercise_equipment_defaults" FOR INSERT TO "authenticated" WITH CHECK ((("user_id" = "auth"."uid"()) AND (("default_equipment_instance_id" IS NULL) OR (EXISTS ( SELECT 1
   FROM "public"."equipment_instances" "ei"
  WHERE (("ei"."id" = "exercise_equipment_defaults"."default_equipment_instance_id") AND ("ei"."scope" = 'user'::"text") AND ("ei"."owner_user_id" = "auth"."uid"()))))) AND (("default_equipment_model_id" IS NULL) OR (EXISTS ( SELECT 1
   FROM "public"."equipment_models" "em"
  WHERE (("em"."id" = "exercise_equipment_defaults"."default_equipment_model_id") AND ("em"."is_active" = true)))))));



CREATE POLICY "exercise_equipment_defaults_user_select" ON "public"."exercise_equipment_defaults" FOR SELECT TO "authenticated" USING (("user_id" = "auth"."uid"()));



CREATE POLICY "exercise_equipment_defaults_user_update" ON "public"."exercise_equipment_defaults" FOR UPDATE TO "authenticated" USING (("user_id" = "auth"."uid"())) WITH CHECK ((("user_id" = "auth"."uid"()) AND (("default_equipment_instance_id" IS NULL) OR (EXISTS ( SELECT 1
   FROM "public"."equipment_instances" "ei"
  WHERE (("ei"."id" = "exercise_equipment_defaults"."default_equipment_instance_id") AND ("ei"."scope" = 'user'::"text") AND ("ei"."owner_user_id" = "auth"."uid"()))))) AND (("default_equipment_model_id" IS NULL) OR (EXISTS ( SELECT 1
   FROM "public"."equipment_models" "em"
  WHERE (("em"."id" = "exercise_equipment_defaults"."default_equipment_model_id") AND ("em"."is_active" = true)))))));



ALTER TABLE "public"."exercise_sets" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."exercises" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "exercises_select" ON "public"."exercises" FOR SELECT TO "authenticated" USING (true);



ALTER TABLE "public"."fasting_sessions" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "fasting_sessions_delete_own" ON "public"."fasting_sessions" FOR DELETE TO "authenticated" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "fasting_sessions_insert_own" ON "public"."fasting_sessions" FOR INSERT TO "authenticated" WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "fasting_sessions_select_own" ON "public"."fasting_sessions" FOR SELECT TO "authenticated" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "fasting_sessions_update_own" ON "public"."fasting_sessions" FOR UPDATE TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "fc_select" ON "public"."food_cache" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "fcf_insert" ON "public"."food_cache_flags" FOR INSERT TO "authenticated" WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "fcf_select" ON "public"."food_cache_flags" FOR SELECT TO "authenticated" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "ff_insert_own" ON "public"."food_flags" FOR INSERT TO "authenticated" WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "ff_select_own" ON "public"."food_flags" FOR SELECT TO "authenticated" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "fl_delete" ON "public"."food_logs" FOR DELETE TO "authenticated" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "fl_insert" ON "public"."food_logs" FOR INSERT TO "authenticated" WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "fl_select" ON "public"."food_logs" FOR SELECT TO "authenticated" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "fl_update" ON "public"."food_logs" FOR UPDATE TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."food_cache" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."food_cache_flags" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."food_flag_reviews" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."food_flags" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "food_flags_insert_own" ON "public"."food_flags" FOR INSERT TO "authenticated" WITH CHECK (("user_id" = "auth"."uid"()));



ALTER TABLE "public"."food_log_client_requests" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."food_log_rate_limit_events" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."food_logs" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."health_activities" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "health_activities_delete" ON "public"."health_activities" FOR DELETE USING (("auth"."uid"() = "user_id"));



CREATE POLICY "health_activities_insert" ON "public"."health_activities" FOR INSERT WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "health_activities_select" ON "public"."health_activities" FOR SELECT USING (("auth"."uid"() = "user_id"));



CREATE POLICY "health_activities_update" ON "public"."health_activities" FOR UPDATE USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."health_daily_summaries" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "health_daily_summaries_delete" ON "public"."health_daily_summaries" FOR DELETE USING (("auth"."uid"() = "user_id"));



CREATE POLICY "health_daily_summaries_insert" ON "public"."health_daily_summaries" FOR INSERT WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "health_daily_summaries_select" ON "public"."health_daily_summaries" FOR SELECT USING (("auth"."uid"() = "user_id"));



CREATE POLICY "health_daily_summaries_update" ON "public"."health_daily_summaries" FOR UPDATE USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."library_favorites" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "library_favorites_delete" ON "public"."library_favorites" FOR DELETE TO "authenticated" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "library_favorites_insert" ON "public"."library_favorites" FOR INSERT TO "authenticated" WITH CHECK ((("auth"."uid"() = "user_id") AND ((("item_type" = 'recipe'::"text") AND ("recipe_id" IS NOT NULL) AND ("custom_food_id" IS NULL) AND (EXISTS ( SELECT 1
   FROM "public"."recipes" "r"
  WHERE (("r"."id" = "library_favorites"."recipe_id") AND ("r"."user_id" = "auth"."uid"()))))) OR (("item_type" = 'custom_food'::"text") AND ("custom_food_id" IS NOT NULL) AND ("recipe_id" IS NULL) AND (EXISTS ( SELECT 1
   FROM "public"."custom_foods" "cf"
  WHERE (("cf"."id" = "library_favorites"."custom_food_id") AND ("cf"."user_id" = "auth"."uid"()))))))));



CREATE POLICY "library_favorites_select" ON "public"."library_favorites" FOR SELECT TO "authenticated" USING (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."moderation_action_log" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."notifications" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "notifications_select" ON "public"."notifications" FOR SELECT USING (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."nutrition_checkins" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "nutrition_checkins_delete" ON "public"."nutrition_checkins" FOR DELETE USING (("auth"."uid"() = "user_id"));



CREATE POLICY "nutrition_checkins_insert" ON "public"."nutrition_checkins" FOR INSERT WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "nutrition_checkins_select" ON "public"."nutrition_checkins" FOR SELECT USING (("auth"."uid"() = "user_id"));



CREATE POLICY "nutrition_checkins_update" ON "public"."nutrition_checkins" FOR UPDATE USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."nutrition_goal_plans" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "nutrition_goal_plans_delete" ON "public"."nutrition_goal_plans" FOR DELETE USING (("auth"."uid"() = "user_id"));



CREATE POLICY "nutrition_goal_plans_insert" ON "public"."nutrition_goal_plans" FOR INSERT WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "nutrition_goal_plans_select" ON "public"."nutrition_goal_plans" FOR SELECT USING (("auth"."uid"() = "user_id"));



CREATE POLICY "nutrition_goal_plans_update" ON "public"."nutrition_goal_plans" FOR UPDATE USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."nutrition_goal_preferences" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "nutrition_goal_preferences_delete" ON "public"."nutrition_goal_preferences" FOR DELETE USING (("auth"."uid"() = "user_id"));



CREATE POLICY "nutrition_goal_preferences_insert" ON "public"."nutrition_goal_preferences" FOR INSERT WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "nutrition_goal_preferences_select" ON "public"."nutrition_goal_preferences" FOR SELECT USING (("auth"."uid"() = "user_id"));



CREATE POLICY "nutrition_goal_preferences_update" ON "public"."nutrition_goal_preferences" FOR UPDATE USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."nutrition_goal_targets" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "nutrition_goal_targets_delete" ON "public"."nutrition_goal_targets" FOR DELETE USING (("auth"."uid"() = "user_id"));



CREATE POLICY "nutrition_goal_targets_insert" ON "public"."nutrition_goal_targets" FOR INSERT WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "nutrition_goal_targets_select" ON "public"."nutrition_goal_targets" FOR SELECT USING (("auth"."uid"() = "user_id"));



CREATE POLICY "nutrition_goal_targets_update" ON "public"."nutrition_goal_targets" FOR UPDATE USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."official_events" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "official_events_delete_admin" ON "public"."official_events" FOR DELETE TO "authenticated" USING ("public"."is_admin"("auth"."uid"()));



CREATE POLICY "official_events_insert_admin" ON "public"."official_events" FOR INSERT TO "authenticated" WITH CHECK ("public"."is_admin"("auth"."uid"()));



CREATE POLICY "official_events_select" ON "public"."official_events" FOR SELECT TO "authenticated" USING (COALESCE("is_published", false));



CREATE POLICY "official_events_update_admin" ON "public"."official_events" FOR UPDATE TO "authenticated" USING ("public"."is_admin"("auth"."uid"())) WITH CHECK ("public"."is_admin"("auth"."uid"()));



ALTER TABLE "public"."plan_sessions" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "plan_sessions_manage_own" ON "public"."plan_sessions" TO "authenticated" USING (((EXISTS ( SELECT 1
   FROM "public"."training_programs" "tp"
  WHERE (("tp"."id" = "plan_sessions"."plan_id") AND ("tp"."user_id" = "auth"."uid"())))) AND (("source_template_id" IS NULL) OR (EXISTS ( SELECT 1
   FROM ("public"."templates" "t"
     JOIN "public"."template_versions" "tv" ON ((("tv"."template_id" = "t"."id") AND ("tv"."id" = "plan_sessions"."source_template_version_id"))))
  WHERE (("t"."id" = "plan_sessions"."source_template_id") AND (("t"."origin" = 'system'::"text") OR ("t"."owner_user_id" = "auth"."uid"()) OR "public"."is_admin"("auth"."uid"())))))))) WITH CHECK (((EXISTS ( SELECT 1
   FROM "public"."training_programs" "tp"
  WHERE (("tp"."id" = "plan_sessions"."plan_id") AND ("tp"."user_id" = "auth"."uid"())))) AND (("source_template_id" IS NULL) OR (EXISTS ( SELECT 1
   FROM ("public"."templates" "t"
     JOIN "public"."template_versions" "tv" ON ((("tv"."template_id" = "t"."id") AND ("tv"."id" = "plan_sessions"."source_template_version_id"))))
  WHERE (("t"."id" = "plan_sessions"."source_template_id") AND (("t"."origin" = 'system'::"text") OR ("t"."owner_user_id" = "auth"."uid"()) OR "public"."is_admin"("auth"."uid"()))))))));



ALTER TABLE "public"."planned_recovery_sessions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."planned_workout_exercises" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."planned_workout_sets" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."planned_workout_steps" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."planned_workouts" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "planned_workouts_select_own" ON "public"."planned_workouts" FOR SELECT TO "authenticated" USING (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."post_comments" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "post_comments_delete" ON "public"."post_comments" FOR DELETE USING ((("auth"."uid"() IS NOT NULL) AND ("auth"."uid"() = "user_id")));



CREATE POLICY "post_comments_insert" ON "public"."post_comments" FOR INSERT WITH CHECK ((("auth"."uid"() IS NOT NULL) AND ("auth"."uid"() = "user_id") AND (NOT "public"."_is_user_socially_suspended"("user_id")) AND (EXISTS ( SELECT 1
   FROM "public"."user_posts" "up"
  WHERE (("up"."id" = "post_comments"."post_id") AND (COALESCE("up"."deleted", false) = false) AND (COALESCE("up"."moderation_hidden", false) = false))))));



CREATE POLICY "post_comments_select" ON "public"."post_comments" FOR SELECT USING ((("auth"."uid"() IS NOT NULL) AND (COALESCE("moderation_hidden", false) = false) AND (("auth"."uid"() = "user_id") OR (NOT "public"."_is_user_socially_suspended"("user_id"))) AND (NOT (EXISTS ( SELECT 1
   FROM "public"."user_blocks" "b"
  WHERE ((("b"."blocker_id" = "auth"."uid"()) AND ("b"."blocked_id" = "post_comments"."user_id")) OR (("b"."blocker_id" = "post_comments"."user_id") AND ("b"."blocked_id" = "auth"."uid"())))))) AND (EXISTS ( SELECT 1
   FROM "public"."user_posts" "up"
  WHERE (("up"."id" = "post_comments"."post_id") AND (COALESCE("up"."deleted", false) = false) AND (COALESCE("up"."moderation_hidden", false) = false))))));



ALTER TABLE "public"."post_likes" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."profiles" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "profiles_delete_own" ON "public"."profiles" FOR DELETE USING (("auth"."uid"() = "id"));



CREATE POLICY "profiles_insert_own" ON "public"."profiles" FOR INSERT WITH CHECK (("auth"."uid"() = "id"));



CREATE POLICY "profiles_select_own" ON "public"."profiles" FOR SELECT USING (("auth"."uid"() = "id"));



CREATE POLICY "profiles_update_own" ON "public"."profiles" FOR UPDATE USING (("auth"."uid"() = "id")) WITH CHECK (("auth"."uid"() = "id"));



CREATE POLICY "r_delete" ON "public"."routines" FOR DELETE TO "authenticated" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "r_insert" ON "public"."routines" FOR INSERT TO "authenticated" WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "r_select" ON "public"."routines" FOR SELECT TO "authenticated" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "r_update" ON "public"."routines" FOR UPDATE TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "re_delete" ON "public"."routine_exercises" FOR DELETE TO "authenticated" USING ((("user_id" = "auth"."uid"()) AND (EXISTS ( SELECT 1
   FROM "public"."routines" "r"
  WHERE (("r"."id" = "routine_exercises"."routine_id") AND ("r"."user_id" = "auth"."uid"()))))));



CREATE POLICY "re_insert" ON "public"."routine_exercises" FOR INSERT TO "authenticated" WITH CHECK ((("user_id" = "auth"."uid"()) AND (EXISTS ( SELECT 1
   FROM "public"."routines" "r"
  WHERE (("r"."id" = "routine_exercises"."routine_id") AND ("r"."user_id" = "auth"."uid"()))))));



CREATE POLICY "re_select" ON "public"."routine_exercises" FOR SELECT TO "authenticated" USING ((("user_id" = "auth"."uid"()) AND (EXISTS ( SELECT 1
   FROM "public"."routines" "r"
  WHERE (("r"."id" = "routine_exercises"."routine_id") AND ("r"."user_id" = "auth"."uid"()))))));



CREATE POLICY "re_update" ON "public"."routine_exercises" FOR UPDATE TO "authenticated" USING ((("user_id" = "auth"."uid"()) AND (EXISTS ( SELECT 1
   FROM "public"."routines" "r"
  WHERE (("r"."id" = "routine_exercises"."routine_id") AND ("r"."user_id" = "auth"."uid"())))))) WITH CHECK ((("user_id" = "auth"."uid"()) AND (EXISTS ( SELECT 1
   FROM "public"."routines" "r"
  WHERE (("r"."id" = "routine_exercises"."routine_id") AND ("r"."user_id" = "auth"."uid"()))))));



ALTER TABLE "public"."recipe_ingredients" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "recipe_ingredients_owner" ON "public"."recipe_ingredients" USING (("recipe_id" IN ( SELECT "recipes"."id"
   FROM "public"."recipes"
  WHERE ("recipes"."user_id" = "auth"."uid"()))));



ALTER TABLE "public"."recipes" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "recipes_owner" ON "public"."recipes" USING (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."recovery_sessions" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "recovery_sessions_delete_own" ON "public"."recovery_sessions" FOR DELETE TO "authenticated" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "recovery_sessions_insert_own" ON "public"."recovery_sessions" FOR INSERT TO "authenticated" WITH CHECK ((("auth"."uid"() = "user_id") AND (("planned_recovery_session_id" IS NULL) OR (EXISTS ( SELECT 1
   FROM "public"."planned_recovery_sessions" "prs"
  WHERE (("prs"."id" = "recovery_sessions"."planned_recovery_session_id") AND ("prs"."user_id" = "auth"."uid"())))))));



CREATE POLICY "recovery_sessions_select_own" ON "public"."recovery_sessions" FOR SELECT TO "authenticated" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "recovery_sessions_update_own" ON "public"."recovery_sessions" FOR UPDATE TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK ((("auth"."uid"() = "user_id") AND (("planned_recovery_session_id" IS NULL) OR (EXISTS ( SELECT 1
   FROM "public"."planned_recovery_sessions" "prs"
  WHERE (("prs"."id" = "recovery_sessions"."planned_recovery_session_id") AND ("prs"."user_id" = "auth"."uid"())))))));



ALTER TABLE "public"."routine_exercises" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."routine_sets" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."routines" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "routines_shared_select" ON "public"."routines" FOR SELECT USING ((("is_shared" = true) AND "public"."_can_see_section"("auth"."uid"(), "user_id", 'show_routines'::"text")));



CREATE POLICY "rs_delete" ON "public"."routine_sets" FOR DELETE TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM ("public"."routine_exercises" "re"
     JOIN "public"."routines" "r" ON (("r"."id" = "re"."routine_id")))
  WHERE (("re"."id" = "routine_sets"."routine_exercise_id") AND ("r"."user_id" = "auth"."uid"()) AND ("re"."user_id" = "auth"."uid"())))));



CREATE POLICY "rs_insert" ON "public"."routine_sets" FOR INSERT TO "authenticated" WITH CHECK ((EXISTS ( SELECT 1
   FROM ("public"."routine_exercises" "re"
     JOIN "public"."routines" "r" ON (("r"."id" = "re"."routine_id")))
  WHERE (("re"."id" = "routine_sets"."routine_exercise_id") AND ("r"."user_id" = "auth"."uid"()) AND ("re"."user_id" = "auth"."uid"())))));



CREATE POLICY "rs_select" ON "public"."routine_sets" FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM ("public"."routine_exercises" "re"
     JOIN "public"."routines" "r" ON (("r"."id" = "re"."routine_id")))
  WHERE (("re"."id" = "routine_sets"."routine_exercise_id") AND ("r"."user_id" = "auth"."uid"()) AND ("re"."user_id" = "auth"."uid"())))));



CREATE POLICY "rs_update" ON "public"."routine_sets" FOR UPDATE TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM ("public"."routine_exercises" "re"
     JOIN "public"."routines" "r" ON (("r"."id" = "re"."routine_id")))
  WHERE (("re"."id" = "routine_sets"."routine_exercise_id") AND ("r"."user_id" = "auth"."uid"()) AND ("re"."user_id" = "auth"."uid"()))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM ("public"."routine_exercises" "re"
     JOIN "public"."routines" "r" ON (("r"."id" = "re"."routine_id")))
  WHERE (("re"."id" = "routine_sets"."routine_exercise_id") AND ("r"."user_id" = "auth"."uid"()) AND ("re"."user_id" = "auth"."uid"())))));



ALTER TABLE "public"."social_account_moderation" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."sport_types" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "sport_types_select" ON "public"."sport_types" FOR SELECT TO "authenticated" USING (true);



ALTER TABLE "public"."tdee_excluded_days" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "tdee_excluded_days_delete" ON "public"."tdee_excluded_days" FOR DELETE USING (("auth"."uid"() = "user_id"));



CREATE POLICY "tdee_excluded_days_insert" ON "public"."tdee_excluded_days" FOR INSERT WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "tdee_excluded_days_select" ON "public"."tdee_excluded_days" FOR SELECT USING (("auth"."uid"() = "user_id"));



CREATE POLICY "tdee_excluded_days_update" ON "public"."tdee_excluded_days" FOR UPDATE USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."tdee_history" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "tdee_history_delete" ON "public"."tdee_history" FOR DELETE USING (("auth"."uid"() = "user_id"));



CREATE POLICY "tdee_history_insert" ON "public"."tdee_history" FOR INSERT WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "tdee_history_select" ON "public"."tdee_history" FOR SELECT USING (("auth"."uid"() = "user_id"));



CREATE POLICY "tdee_history_update" ON "public"."tdee_history" FOR UPDATE USING (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."template_versions" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "template_versions_insert_owned_or_admin" ON "public"."template_versions" FOR INSERT TO "authenticated" WITH CHECK (((("created_by_user_id" IS NULL) OR ("created_by_user_id" = "auth"."uid"()) OR "public"."is_admin"("auth"."uid"())) AND (EXISTS ( SELECT 1
   FROM "public"."templates" "t"
  WHERE (("t"."id" = "template_versions"."template_id") AND ((("t"."origin" = 'user'::"text") AND ("t"."owner_user_id" = "auth"."uid"())) OR "public"."is_admin"("auth"."uid"())))))));



CREATE POLICY "template_versions_select_readable" ON "public"."template_versions" FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."templates" "t"
  WHERE (("t"."id" = "template_versions"."template_id") AND (("t"."origin" = 'system'::"text") OR ("t"."owner_user_id" = "auth"."uid"()) OR "public"."is_admin"("auth"."uid"()))))));



ALTER TABLE "public"."templates" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "templates_insert_owned_or_admin" ON "public"."templates" FOR INSERT TO "authenticated" WITH CHECK (((("origin" = 'user'::"text") AND ("owner_user_id" = "auth"."uid"())) OR (("origin" = 'system'::"text") AND ("owner_user_id" IS NULL) AND "public"."is_admin"("auth"."uid"()))));



CREATE POLICY "templates_select_visible" ON "public"."templates" FOR SELECT TO "authenticated" USING ((("origin" = 'system'::"text") OR ("owner_user_id" = "auth"."uid"()) OR "public"."is_admin"("auth"."uid"())));



CREATE POLICY "templates_update_owned_or_admin" ON "public"."templates" FOR UPDATE TO "authenticated" USING (((("origin" = 'user'::"text") AND ("owner_user_id" = "auth"."uid"())) OR "public"."is_admin"("auth"."uid"()))) WITH CHECK (((("origin" = 'user'::"text") AND ("owner_user_id" = "auth"."uid"())) OR (("origin" = 'system'::"text") AND ("owner_user_id" IS NULL) AND "public"."is_admin"("auth"."uid"()))));



ALTER TABLE "public"."training_programs" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "ue_delete" ON "public"."user_exercises" FOR DELETE TO "authenticated" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "ue_insert" ON "public"."user_exercises" FOR INSERT TO "authenticated" WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "ue_select" ON "public"."user_exercises" FOR SELECT TO "authenticated" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "ue_update" ON "public"."user_exercises" FOR UPDATE TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "uep_delete" ON "public"."user_event_participations" FOR DELETE TO "authenticated" USING ((("auth"."uid"() = "user_id") AND ("deleted_at" IS NULL)));



CREATE POLICY "uep_insert" ON "public"."user_event_participations" FOR INSERT TO "authenticated" WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "uep_select" ON "public"."user_event_participations" FOR SELECT TO "authenticated" USING ((("deleted_at" IS NULL) AND "public"."_can_see_section"("auth"."uid"(), "user_id", 'show_hardware'::"text")));



CREATE POLICY "uep_update" ON "public"."user_event_participations" FOR UPDATE TO "authenticated" USING ((("auth"."uid"() = "user_id") AND ("deleted_at" IS NULL))) WITH CHECK (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."user_blocks" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "user_blocks_delete" ON "public"."user_blocks" FOR DELETE TO "authenticated" USING ((( SELECT "auth"."uid"() AS "uid") = "blocker_id"));



CREATE POLICY "user_blocks_insert" ON "public"."user_blocks" FOR INSERT TO "authenticated" WITH CHECK ((( SELECT "auth"."uid"() AS "uid") = "blocker_id"));



CREATE POLICY "user_blocks_select" ON "public"."user_blocks" FOR SELECT TO "authenticated" USING ((( SELECT "auth"."uid"() AS "uid") = "blocker_id"));



ALTER TABLE "public"."user_event_participations" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."user_exercises" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."user_follows" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "user_follows_select" ON "public"."user_follows" FOR SELECT TO "authenticated" USING (((( SELECT "auth"."uid"() AS "uid") = "follower_id") OR (( SELECT "auth"."uid"() AS "uid") = "following_id")));



ALTER TABLE "public"."user_posts" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "user_posts_insert" ON "public"."user_posts" FOR INSERT WITH CHECK ((("auth"."uid"() IS NOT NULL) AND ("auth"."uid"() = "user_id") AND (NOT "public"."_is_user_socially_suspended"("user_id"))));



CREATE POLICY "user_posts_select" ON "public"."user_posts" FOR SELECT USING ((("auth"."uid"() IS NOT NULL) AND ("deleted" = false) AND (COALESCE("moderation_hidden", false) = false) AND (("auth"."uid"() = "user_id") OR ((NOT "public"."_is_user_socially_suspended"("user_id")) AND "public"."_can_see_user"("auth"."uid"(), "user_id") AND
CASE
    WHEN ("visibility" = 'public'::"text") THEN true
    WHEN ("visibility" = 'followers'::"text") THEN (EXISTS ( SELECT 1
       FROM "public"."user_follows" "uf"
      WHERE (("uf"."follower_id" = "auth"."uid"()) AND ("uf"."following_id" = "user_posts"."user_id") AND ("uf"."status" = 'accepted'::"text"))))
    WHEN ("visibility" = 'nobody'::"text") THEN false
    WHEN (COALESCE("post_type", 'daily'::"text") = 'daily'::"text") THEN true
    ELSE (EXISTS ( SELECT 1
       FROM "public"."user_profiles" "profile"
      WHERE (("profile"."id" = "user_posts"."user_id") AND
            CASE COALESCE(("profile"."privacy_settings" ->> 'show_workouts'::"text"), 'followers'::"text")
                WHEN 'public'::"text" THEN true
                WHEN 'nobody'::"text" THEN false
                WHEN 'private'::"text" THEN false
                ELSE (EXISTS ( SELECT 1
                   FROM "public"."user_follows" "uf"
                  WHERE (("uf"."follower_id" = "auth"."uid"()) AND ("uf"."following_id" = "user_posts"."user_id") AND ("uf"."status" = 'accepted'::"text"))))
            END)))
END))));



CREATE POLICY "user_posts_update" ON "public"."user_posts" FOR UPDATE USING ((("auth"."uid"() IS NOT NULL) AND ("auth"."uid"() = "user_id"))) WITH CHECK ((("auth"."uid"() IS NOT NULL) AND ("auth"."uid"() = "user_id")));



ALTER TABLE "public"."user_privacy_settings" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "user_privacy_settings_insert_own" ON "public"."user_privacy_settings" FOR INSERT TO "authenticated" WITH CHECK ((( SELECT "auth"."uid"() AS "uid") = "user_id"));



CREATE POLICY "user_privacy_settings_select_own" ON "public"."user_privacy_settings" FOR SELECT TO "authenticated" USING ((( SELECT "auth"."uid"() AS "uid") = "user_id"));



CREATE POLICY "user_privacy_settings_update_own" ON "public"."user_privacy_settings" FOR UPDATE TO "authenticated" USING ((( SELECT "auth"."uid"() AS "uid") = "user_id")) WITH CHECK ((( SELECT "auth"."uid"() AS "uid") = "user_id"));



ALTER TABLE "public"."user_profiles" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "user_profiles_delete_own" ON "public"."user_profiles" FOR DELETE USING (("auth"."uid"() = "id"));



ALTER TABLE "public"."user_progression_states" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "user_progression_states_insert_own" ON "public"."user_progression_states" FOR INSERT TO "authenticated" WITH CHECK ((( SELECT "auth"."uid"() AS "uid") = "user_id"));



CREATE POLICY "user_progression_states_select_own" ON "public"."user_progression_states" FOR SELECT TO "authenticated" USING ((( SELECT "auth"."uid"() AS "uid") = "user_id"));



CREATE POLICY "user_progression_states_update_own" ON "public"."user_progression_states" FOR UPDATE TO "authenticated" USING ((( SELECT "auth"."uid"() AS "uid") = "user_id")) WITH CHECK ((( SELECT "auth"."uid"() AS "uid") = "user_id"));



ALTER TABLE "public"."user_roles" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "user_roles_select_self" ON "public"."user_roles" FOR SELECT TO "authenticated" USING (("user_id" = "auth"."uid"()));



ALTER TABLE "public"."user_settings" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "user_settings_insert_own" ON "public"."user_settings" FOR INSERT TO "authenticated" WITH CHECK (((( SELECT "auth"."uid"() AS "uid") = "user_id") AND ("id" = "user_id")));



CREATE POLICY "user_settings_select_own" ON "public"."user_settings" FOR SELECT TO "authenticated" USING ((( SELECT "auth"."uid"() AS "uid") = "user_id"));



CREATE POLICY "user_settings_update_own" ON "public"."user_settings" FOR UPDATE TO "authenticated" USING ((( SELECT "auth"."uid"() AS "uid") = "user_id")) WITH CHECK (((( SELECT "auth"."uid"() AS "uid") = "user_id") AND ("id" = "user_id")));



ALTER TABLE "public"."user_template_preferences" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "user_template_preferences_own" ON "public"."user_template_preferences" TO "authenticated" USING ((("user_id" = "auth"."uid"()) AND (EXISTS ( SELECT 1
   FROM "public"."templates" "t"
  WHERE (("t"."id" = "user_template_preferences"."template_id") AND (("t"."origin" = 'system'::"text") OR ("t"."owner_user_id" = "auth"."uid"()) OR "public"."is_admin"("auth"."uid"()))))))) WITH CHECK ((("user_id" = "auth"."uid"()) AND (EXISTS ( SELECT 1
   FROM "public"."templates" "t"
  WHERE (("t"."id" = "user_template_preferences"."template_id") AND (("t"."origin" = 'system'::"text") OR ("t"."owner_user_id" = "auth"."uid"()) OR "public"."is_admin"("auth"."uid"())))))));



CREATE POLICY "w_delete" ON "public"."workouts" FOR DELETE TO "authenticated" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "w_insert" ON "public"."workouts" FOR INSERT TO "authenticated" WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "w_select" ON "public"."workouts" FOR SELECT TO "authenticated" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "w_update" ON "public"."workouts" FOR UPDATE TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."water_logs" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "we_delete" ON "public"."workout_exercises" FOR DELETE TO "authenticated" USING ((("user_id" = "auth"."uid"()) AND (EXISTS ( SELECT 1
   FROM "public"."workouts" "w"
  WHERE (("w"."id" = "workout_exercises"."workout_id") AND ("w"."user_id" = "auth"."uid"()))))));



CREATE POLICY "we_insert" ON "public"."workout_exercises" FOR INSERT TO "authenticated" WITH CHECK ((("user_id" = "auth"."uid"()) AND (EXISTS ( SELECT 1
   FROM "public"."workouts" "w"
  WHERE (("w"."id" = "workout_exercises"."workout_id") AND ("w"."user_id" = "auth"."uid"()))))));



CREATE POLICY "we_select" ON "public"."workout_exercises" FOR SELECT TO "authenticated" USING ((("user_id" = "auth"."uid"()) AND (EXISTS ( SELECT 1
   FROM "public"."workouts" "w"
  WHERE (("w"."id" = "workout_exercises"."workout_id") AND ("w"."user_id" = "auth"."uid"()))))));



CREATE POLICY "we_update" ON "public"."workout_exercises" FOR UPDATE TO "authenticated" USING ((("user_id" = "auth"."uid"()) AND (EXISTS ( SELECT 1
   FROM "public"."workouts" "w"
  WHERE (("w"."id" = "workout_exercises"."workout_id") AND ("w"."user_id" = "auth"."uid"())))))) WITH CHECK ((("user_id" = "auth"."uid"()) AND (EXISTS ( SELECT 1
   FROM "public"."workouts" "w"
  WHERE (("w"."id" = "workout_exercises"."workout_id") AND ("w"."user_id" = "auth"."uid"()))))));



ALTER TABLE "public"."weight_goals" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "weight_goals_delete" ON "public"."weight_goals" FOR DELETE USING (("auth"."uid"() = "user_id"));



CREATE POLICY "weight_goals_insert" ON "public"."weight_goals" FOR INSERT WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "weight_goals_select" ON "public"."weight_goals" FOR SELECT USING (("auth"."uid"() = "user_id"));



CREATE POLICY "weight_goals_update" ON "public"."weight_goals" FOR UPDATE USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."weight_logs" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "wl_delete" ON "public"."weight_logs" FOR DELETE TO "authenticated" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "wl_insert" ON "public"."weight_logs" FOR INSERT TO "authenticated" WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "wl_select" ON "public"."weight_logs" FOR SELECT TO "authenticated" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "wl_update" ON "public"."weight_logs" FOR UPDATE TO "authenticated" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."workout_exercises" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."workout_sessions" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "workout_sessions_manage_own" ON "public"."workout_sessions" TO "authenticated" USING ((("user_id" = "auth"."uid"()) AND (("planned_workout_id" IS NULL) OR (EXISTS ( SELECT 1
   FROM "public"."planned_workouts" "pw"
  WHERE (("pw"."id" = "workout_sessions"."planned_workout_id") AND ("pw"."user_id" = "auth"."uid"()))))) AND (("started_from_plan_session_id" IS NULL) OR (EXISTS ( SELECT 1
   FROM ("public"."plan_sessions" "ps"
     JOIN "public"."training_programs" "tp" ON (("tp"."id" = "ps"."plan_id")))
  WHERE (("ps"."id" = "workout_sessions"."started_from_plan_session_id") AND ("tp"."user_id" = "auth"."uid"()))))) AND (("source_template_id" IS NULL) OR (EXISTS ( SELECT 1
   FROM ("public"."templates" "t"
     JOIN "public"."template_versions" "tv" ON ((("tv"."template_id" = "t"."id") AND ("tv"."id" = "workout_sessions"."source_template_version_id"))))
  WHERE (("t"."id" = "workout_sessions"."source_template_id") AND (("t"."origin" = 'system'::"text") OR ("t"."owner_user_id" = "auth"."uid"()) OR "public"."is_admin"("auth"."uid"())))))))) WITH CHECK ((("user_id" = "auth"."uid"()) AND (("planned_workout_id" IS NULL) OR (EXISTS ( SELECT 1
   FROM "public"."planned_workouts" "pw"
  WHERE (("pw"."id" = "workout_sessions"."planned_workout_id") AND ("pw"."user_id" = "auth"."uid"()))))) AND (("started_from_plan_session_id" IS NULL) OR (EXISTS ( SELECT 1
   FROM ("public"."plan_sessions" "ps"
     JOIN "public"."training_programs" "tp" ON (("tp"."id" = "ps"."plan_id")))
  WHERE (("ps"."id" = "workout_sessions"."started_from_plan_session_id") AND ("tp"."user_id" = "auth"."uid"()))))) AND (("source_template_id" IS NULL) OR (EXISTS ( SELECT 1
   FROM ("public"."templates" "t"
     JOIN "public"."template_versions" "tv" ON ((("tv"."template_id" = "t"."id") AND ("tv"."id" = "workout_sessions"."source_template_version_id"))))
  WHERE (("t"."id" = "workout_sessions"."source_template_id") AND (("t"."origin" = 'system'::"text") OR ("t"."owner_user_id" = "auth"."uid"()) OR "public"."is_admin"("auth"."uid"()))))))));



ALTER TABLE "public"."workouts" ENABLE ROW LEVEL SECURITY;


GRANT USAGE ON SCHEMA "private" TO "service_role";



GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";



REVOKE ALL ON FUNCTION "private"."enqueue_all_performance_users"() FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."enqueue_all_performance_users"() TO "service_role";



REVOKE ALL ON FUNCTION "private"."enqueue_performance_recompute"("p_user_id" "uuid", "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."enqueue_performance_recompute"("p_user_id" "uuid", "p_reason" "text") TO "service_role";



REVOKE ALL ON FUNCTION "private"."performance_attribute_score"("p_user_id" "uuid", "p_attribute" "text", "p_start" "date", "p_end" "date", "p_scoring_version" "text", "p_timezone" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."performance_attribute_score"("p_user_id" "uuid", "p_attribute" "text", "p_start" "date", "p_end" "date", "p_scoring_version" "text", "p_timezone" "text") TO "service_role";



REVOKE ALL ON FUNCTION "private"."performance_confidence"("p_evidence_count" integer, "p_last_evidence_at" timestamp with time zone, "p_component_coverage" integer, "p_source_quality" numeric) FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."performance_confidence"("p_evidence_count" integer, "p_last_evidence_at" timestamp with time zone, "p_component_coverage" integer, "p_source_quality" numeric) TO "service_role";



REVOKE ALL ON FUNCTION "private"."performance_exercise_metadata_trigger"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."performance_json_numeric"("p_payload" "jsonb", "p_key" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."performance_source_change_trigger"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."prevent_performance_version_mutation"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "private"."process_performance_recompute_queue"("p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."process_performance_recompute_queue"("p_limit" integer) TO "service_role";



REVOKE ALL ON FUNCTION "private"."refresh_performance_user"("p_user_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."refresh_performance_user"("p_user_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_assert_content_report_admin_reader"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_assert_content_report_admin_reader"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."_assert_moderation_actor_user_id"("p_actor_user_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_assert_moderation_actor_user_id"("p_actor_user_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_assert_owned_activity"("p_activity_id" bigint, "p_owner_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_assert_owned_activity"("p_activity_id" bigint, "p_owner_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_assert_owned_passport_entry"("p_participation_id" "uuid", "p_owner_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_assert_owned_passport_entry"("p_participation_id" "uuid", "p_owner_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_assert_owned_workout"("p_workout_id" bigint, "p_owner_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_assert_owned_workout"("p_workout_id" bigint, "p_owner_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_assert_social_account_not_suspended"("p_user_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_assert_social_account_not_suspended"("p_user_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_auto_quarantine_food"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_auto_quarantine_food"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."_build_compare_health"("p_user_id" "uuid", "p_timezone" "text", "p_include_nutrition" boolean, "p_include_sleep" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_build_compare_health"("p_user_id" "uuid", "p_timezone" "text", "p_include_nutrition" boolean, "p_include_sleep" boolean) TO "service_role";



REVOKE ALL ON FUNCTION "public"."_can_interact_with_post"("p_caller_id" "uuid", "p_post_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_can_interact_with_post"("p_caller_id" "uuid", "p_post_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_can_read_private_post_passport_media_path"("p_caller_id" "uuid", "p_storage_path" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_can_read_private_post_passport_media_path"("p_caller_id" "uuid", "p_storage_path" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."_can_read_private_post_passport_media_path"("p_caller_id" "uuid", "p_storage_path" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_can_see_section"("_caller" "uuid", "_target" "uuid", "_section" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_can_see_section"("_caller" "uuid", "_target" "uuid", "_section" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."_can_see_section"("_caller" "uuid", "_target" "uuid", "_section" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_can_see_user"("_caller" "uuid", "_target" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_can_see_user"("_caller" "uuid", "_target" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."_can_see_user"("_caller" "uuid", "_target" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_can_use_event_instance"("p_caller_id" "uuid", "p_event_instance_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_can_use_event_instance"("p_caller_id" "uuid", "p_event_instance_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_can_view_comment"("p_caller_id" "uuid", "p_comment_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_can_view_comment"("p_caller_id" "uuid", "p_comment_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_can_view_post"("p_caller_id" "uuid", "p_post_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_can_view_post"("p_caller_id" "uuid", "p_post_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_can_view_reportable_comment"("p_caller_id" "uuid", "p_comment_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_can_view_reportable_comment"("p_caller_id" "uuid", "p_comment_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_cardio_type_matches"("p_planned_type" "text", "p_activity_type" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_cardio_type_matches"("p_planned_type" "text", "p_activity_type" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_check_vulgarity"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_check_vulgarity"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."_compute_flag_weight"("p_user_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_compute_flag_weight"("p_user_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_copy_activity_hr_zone_data_to_post"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_copy_activity_hr_zone_data_to_post"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."_empty_post_health"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_empty_post_health"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."_empty_post_nutrition"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_empty_post_nutrition"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."_enforce_food_cache_daily_limit"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_enforce_food_cache_daily_limit"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."_enforce_food_log_daily_limit"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_enforce_food_log_daily_limit"() TO "service_role";



GRANT ALL ON FUNCTION "public"."_food_log_counts_toward_daily_limit"("p_log_source" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."_food_log_counts_toward_daily_limit"("p_log_source" "text") TO "service_role";



GRANT ALL ON TABLE "public"."food_logs" TO "authenticated";
GRANT ALL ON TABLE "public"."food_logs" TO "service_role";



REVOKE ALL ON FUNCTION "public"."_insert_food_log_from_json"("p_user_id" "uuid", "p_entry" "jsonb", "p_logged_at" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_insert_food_log_from_json"("p_user_id" "uuid", "p_entry" "jsonb", "p_logged_at" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."_insert_moderation_action_log"("p_report_id" "uuid", "p_actor_user_id" "uuid", "p_actor_kind" "text", "p_event_type" "text", "p_target_type" "text", "p_target_id" "uuid", "p_target_owner_user_id" "uuid", "p_metadata" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_insert_moderation_action_log"("p_report_id" "uuid", "p_actor_user_id" "uuid", "p_actor_kind" "text", "p_event_type" "text", "p_target_type" "text", "p_target_id" "uuid", "p_target_owner_user_id" "uuid", "p_metadata" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_is_http_media_ref"("p_value" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_is_http_media_ref"("p_value" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_is_user_socially_suspended"("p_user_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_is_user_socially_suspended"("p_user_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_normalize_content_report_note"("p_note" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_normalize_content_report_note"("p_note" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_normalize_content_report_reason"("p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_normalize_content_report_reason"("p_reason" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_normalize_content_report_status"("p_status" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_normalize_content_report_status"("p_status" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_normalize_content_report_target_type"("p_target_type" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_normalize_content_report_target_type"("p_target_type" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_normalize_moderation_action_source"("p_source" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_normalize_moderation_action_source"("p_source" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."_normalize_moderation_note"("p_note" "text", "p_required" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_normalize_moderation_note"("p_note" "text", "p_required" boolean) TO "service_role";



REVOKE ALL ON FUNCTION "public"."_normalize_moderation_reason"("p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_normalize_moderation_reason"("p_reason" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."_record_food_log_rate_limit_event"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."_record_food_log_rate_limit_event"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."_set_auth_uid"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_set_auth_uid"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."_sync_activity_hr_zone_data_to_posts"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_sync_activity_hr_zone_data_to_posts"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."_sync_post_hr_zone_data_to_activity"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_sync_post_hr_zone_data_to_activity"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."abandon_current_arena_participants"("p_keep_participant_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."abandon_current_arena_participants"("p_keep_participant_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."accept_friend_request"("request_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."accept_friend_request"("request_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."accept_friend_request"("request_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."account_deletion_requests_set_updated_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."account_deletion_requests_set_updated_at"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."add_comment"("target_post_id" "uuid", "comment_body" "text", "parent_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."add_comment"("target_post_id" "uuid", "comment_body" "text", "parent_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."add_comment"("target_post_id" "uuid", "comment_body" "text", "parent_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."append_post_image"("target_post_id" "uuid", "new_url" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."append_post_image"("target_post_id" "uuid", "new_url" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."append_post_image"("target_post_id" "uuid", "new_url" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."arena_can_create_event"("p_user_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."arena_can_create_event"("p_user_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."arena_can_create_event"("p_user_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."arena_can_read_event"("p_event_id" "uuid", "p_invite_code" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."arena_can_read_event"("p_event_id" "uuid", "p_invite_code" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."arena_can_read_event"("p_event_id" "uuid", "p_invite_code" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."arena_is_event_owner"("p_event_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."arena_is_event_owner"("p_event_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."arena_is_event_owner"("p_event_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."arena_is_room_host"("check_room_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."arena_is_room_host"("check_room_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."arena_is_room_host"("check_room_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."arena_is_room_participant"("check_room_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."arena_is_room_participant"("check_room_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."arena_is_room_participant"("check_room_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."auto_complete_cardio_from_activity"("p_activity_id" bigint, "p_user_id" "uuid", "p_activity_type" "text", "p_activity_date" "date", "p_distance_m" double precision) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."auto_complete_cardio_from_activity"("p_activity_id" bigint, "p_user_id" "uuid", "p_activity_type" "text", "p_activity_date" "date", "p_distance_m" double precision) TO "service_role";



REVOKE ALL ON FUNCTION "public"."begin_account_deletion_request"("p_user_id" "uuid", "p_requested_via" "text", "p_idempotency_key" "text", "p_request_metadata" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."begin_account_deletion_request"("p_user_id" "uuid", "p_requested_via" "text", "p_idempotency_key" "text", "p_request_metadata" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."block_user"("target_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."block_user"("target_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."block_user"("target_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."build_exercise_display_name"("p_canonical_name" "text", "p_variation" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."build_exercise_display_name"("p_canonical_name" "text", "p_variation" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."build_passport_post_payload"("p_participation_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."build_passport_post_payload"("p_participation_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."build_private_media_reference"("p_storage_path" "text", "p_legacy_public_url" "text", "p_bucket_id" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."build_private_media_reference"("p_storage_path" "text", "p_legacy_public_url" "text", "p_bucket_id" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."cancel_active_fast"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."cancel_active_fast"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."cancel_active_fast"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."cancel_arena_event"("p_event_id" "uuid", "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."cancel_arena_event"("p_event_id" "uuid", "p_reason" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."cancel_arena_event"("p_event_id" "uuid", "p_reason" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."cancel_friend_request"("request_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."cancel_friend_request"("request_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."cancel_friend_request"("request_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."cleanup_expired_arena_resumes"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."cleanup_expired_arena_resumes"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."clear_all_my_posts"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."clear_all_my_posts"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."clear_planned_workout_completion"("p_planned_workout_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."clear_planned_workout_completion"("p_planned_workout_id" bigint) TO "authenticated";
GRANT ALL ON FUNCTION "public"."clear_planned_workout_completion"("p_planned_workout_id" bigint) TO "service_role";



GRANT ALL ON FUNCTION "public"."compact_exercise_search_text"("p_text" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."compact_exercise_search_text"("p_text" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."compare_users"("p_target_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."compare_users"("p_target_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."compare_users"("p_target_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."complete_account_deletion_request"("p_user_id" "uuid", "p_result_summary" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."complete_account_deletion_request"("p_user_id" "uuid", "p_result_summary" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."complete_planned_workout"("p_planned_workout_id" bigint, "p_completed_workout_id" bigint, "p_completed_health_activity_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."complete_planned_workout"("p_planned_workout_id" bigint, "p_completed_workout_id" bigint, "p_completed_health_activity_id" bigint) TO "authenticated";
GRANT ALL ON FUNCTION "public"."complete_planned_workout"("p_planned_workout_id" bigint, "p_completed_workout_id" bigint, "p_completed_health_activity_id" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."content_reports_set_updated_at"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."content_reports_set_updated_at"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."contribute_food_to_cache"("p_barcode" "text", "p_name" "text", "p_brand" "text", "p_calories" double precision, "p_protein_g" double precision, "p_carbs_g" double precision, "p_fat_g" double precision, "p_serving_size_g" double precision, "p_serving_description" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."contribute_food_to_cache"("p_barcode" "text", "p_name" "text", "p_brand" "text", "p_calories" double precision, "p_protein_g" double precision, "p_carbs_g" double precision, "p_fat_g" double precision, "p_serving_size_g" double precision, "p_serving_description" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."contribute_food_to_cache"("p_barcode" "text", "p_name" "text", "p_brand" "text", "p_calories" double precision, "p_protein_g" double precision, "p_carbs_g" double precision, "p_fat_g" double precision, "p_serving_size_g" double precision, "p_serving_description" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."create_activity_post"("p_activity_id" bigint, "p_caption" "text", "p_visibility" "text", "p_hr_zone_data" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."create_activity_post"("p_activity_id" bigint, "p_caption" "text", "p_visibility" "text", "p_hr_zone_data" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."create_activity_post"("p_activity_id" bigint, "p_caption" "text", "p_visibility" "text", "p_hr_zone_data" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."create_arena_event"("p_title" "text", "p_description" "text", "p_world_id" "text", "p_route_projection" "jsonb", "p_scheduled_start_at" timestamp with time zone, "p_registration_open_at" timestamp with time zone, "p_lobby_open_at" timestamp with time zone, "p_visibility" "text", "p_supported_device_roles" "text"[], "p_max_participants" integer, "p_max_spectators" integer, "p_waves" "jsonb", "p_metadata" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."create_arena_event"("p_title" "text", "p_description" "text", "p_world_id" "text", "p_route_projection" "jsonb", "p_scheduled_start_at" timestamp with time zone, "p_registration_open_at" timestamp with time zone, "p_lobby_open_at" timestamp with time zone, "p_visibility" "text", "p_supported_device_roles" "text"[], "p_max_participants" integer, "p_max_spectators" integer, "p_waves" "jsonb", "p_metadata" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."create_arena_event"("p_title" "text", "p_description" "text", "p_world_id" "text", "p_route_projection" "jsonb", "p_scheduled_start_at" timestamp with time zone, "p_registration_open_at" timestamp with time zone, "p_lobby_open_at" timestamp with time zone, "p_visibility" "text", "p_supported_device_roles" "text"[], "p_max_participants" integer, "p_max_spectators" integer, "p_waves" "jsonb", "p_metadata" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."create_arena_room"("p_name" "text", "p_world_id" "text", "p_access" "text", "p_display_name" "text", "p_device_role" "text", "p_local_guest_id" "text", "p_metadata" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."create_arena_room"("p_name" "text", "p_world_id" "text", "p_access" "text", "p_display_name" "text", "p_device_role" "text", "p_local_guest_id" "text", "p_metadata" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."create_arena_room"("p_name" "text", "p_world_id" "text", "p_access" "text", "p_display_name" "text", "p_device_role" "text", "p_local_guest_id" "text", "p_metadata" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."create_user_profile_on_signup"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."create_user_profile_on_signup"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."create_workout_post"("p_workout_id" integer, "p_caption" "text", "p_visibility" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."create_workout_post"("p_workout_id" integer, "p_caption" "text", "p_visibility" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."create_workout_post"("p_workout_id" integer, "p_caption" "text", "p_visibility" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."decline_friend_request"("request_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."decline_friend_request"("request_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."decline_friend_request"("request_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."delete_account_owned_data"("p_user_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."delete_account_owned_data"("p_user_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."delete_comment"("target_comment_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."delete_comment"("target_comment_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."delete_comment"("target_comment_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."delete_completed_fast"("p_session_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."delete_completed_fast"("p_session_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."delete_completed_fast"("p_session_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."delete_post"("target_post_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."delete_post"("target_post_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."delete_post"("target_post_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."delete_recovery_session"("p_recovery_session_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."delete_recovery_session"("p_recovery_session_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."delete_recovery_session"("p_recovery_session_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."demo_activity"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."demo_activity"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."dismiss_report"("p_report_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."dismiss_report"("p_report_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."end_fast"("p_end_time" timestamp with time zone, "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."end_fast"("p_end_time" timestamp with time zone, "p_reason" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."end_fast"("p_end_time" timestamp with time zone, "p_reason" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."enforce_checkin_ownership"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."enforce_checkin_ownership"() TO "service_role";



GRANT ALL ON FUNCTION "public"."enforce_nutrition_target_ownership"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."enforce_nutrition_target_ownership"() TO "service_role";



GRANT ALL ON FUNCTION "public"."enforce_username_cooldown"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."enforce_username_cooldown"() TO "service_role";



GRANT ALL ON TABLE "public"."arena_event_waves" TO "service_role";
GRANT SELECT ON TABLE "public"."arena_event_waves" TO "anon";
GRANT SELECT ON TABLE "public"."arena_event_waves" TO "authenticated";



REVOKE ALL ON FUNCTION "public"."ensure_arena_event_wave_room"("p_event_id" "uuid", "p_wave_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."ensure_arena_event_wave_room"("p_event_id" "uuid", "p_wave_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."ensure_post"("target_date" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."ensure_post"("target_date" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."ensure_post"("target_date" "date") TO "service_role";



REVOKE ALL ON FUNCTION "public"."ensure_recap_post_if_enabled"("target_date" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."ensure_recap_post_if_enabled"("target_date" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."ensure_recap_post_if_enabled"("target_date" "date") TO "service_role";



REVOKE ALL ON FUNCTION "public"."ensure_yesterday_post_if_enabled"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."ensure_yesterday_post_if_enabled"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."ensure_yesterday_post_if_enabled"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."event_instance_rate_limit"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."event_instance_rate_limit"() TO "service_role";



GRANT ALL ON FUNCTION "public"."exercises_search_refresh"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."exercises_search_refresh"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."fail_account_deletion_request"("p_user_id" "uuid", "p_failure_reason" "text", "p_result_summary" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."fail_account_deletion_request"("p_user_id" "uuid", "p_failure_reason" "text", "p_result_summary" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."find_or_create_event_instance"("p_official_event_id" "uuid", "p_name" "text", "p_date" "date", "p_sport_key" "text", "p_location" "text", "p_canonical_distance" numeric, "p_start_at_utc" timestamp with time zone, "p_timezone_name" "text", "p_latitude" double precision, "p_longitude" double precision) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."find_or_create_event_instance"("p_official_event_id" "uuid", "p_name" "text", "p_date" "date", "p_sport_key" "text", "p_location" "text", "p_canonical_distance" numeric, "p_start_at_utc" timestamp with time zone, "p_timezone_name" "text", "p_latitude" double precision, "p_longitude" double precision) TO "authenticated";
GRANT ALL ON FUNCTION "public"."find_or_create_event_instance"("p_official_event_id" "uuid", "p_name" "text", "p_date" "date", "p_sport_key" "text", "p_location" "text", "p_canonical_distance" numeric, "p_start_at_utc" timestamp with time zone, "p_timezone_name" "text", "p_latitude" double precision, "p_longitude" double precision) TO "service_role";



REVOKE ALL ON FUNCTION "public"."flag_food_item"("p_barcode" "text", "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."flag_food_item"("p_barcode" "text", "p_reason" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."flag_food_item"("p_barcode" "text", "p_reason" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."flag_incorrect_macros"("p_barcode" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."flag_incorrect_macros"("p_barcode" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."flag_incorrect_macros"("p_barcode" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."follow_user"("target_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."follow_user"("target_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."follow_user"("target_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."generate_arena_invite_code"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."generate_arena_invite_code"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_active_fast"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_active_fast"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_active_fast"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_arena_event"("p_event_id" "uuid", "p_invite_code" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_arena_event"("p_event_id" "uuid", "p_invite_code" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_arena_event"("p_event_id" "uuid", "p_invite_code" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_content_report_detail"("p_report_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_content_report_detail"("p_report_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_event_friends_count"("p_instance_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_event_friends_count"("p_instance_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_event_friends_count"("p_instance_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_exercise_detail"("p_exercise_id" "uuid", "p_user_exercise_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_exercise_detail"("p_exercise_id" "uuid", "p_user_exercise_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_exercise_detail"("p_exercise_id" "uuid", "p_user_exercise_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_exercise_history_for_session"("p_exercise_ids" "uuid"[], "p_user_exercise_ids" "uuid"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_exercise_history_for_session"("p_exercise_ids" "uuid"[], "p_user_exercise_ids" "uuid"[]) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_exercise_history_for_session"("p_exercise_ids" "uuid"[], "p_user_exercise_ids" "uuid"[]) TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_exercise_leaderboard"("p_exercise_id" "uuid", "p_user_exercise_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_exercise_leaderboard"("p_exercise_id" "uuid", "p_user_exercise_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_exercise_leaderboard"("p_exercise_id" "uuid", "p_user_exercise_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_follow_counts"("target_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_follow_counts"("target_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_follow_counts"("target_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_followers"("target_id" "uuid", "lim" integer, "cursor_ts" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_followers"("target_id" "uuid", "lim" integer, "cursor_ts" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_followers"("target_id" "uuid", "lim" integer, "cursor_ts" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_following"("target_id" "uuid", "lim" integer, "cursor_ts" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_following"("target_id" "uuid", "lim" integer, "cursor_ts" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_following"("target_id" "uuid", "lim" integer, "cursor_ts" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_my_performance_snapshot"("p_range" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_my_performance_snapshot"("p_range" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_my_performance_snapshot"("p_range" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_notifications"("lim" integer, "before_ts" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_notifications"("lim" integer, "before_ts" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_notifications"("lim" integer, "before_ts" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_pending_request_count"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_pending_request_count"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_pending_request_count"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_pending_requests"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_pending_requests"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_pending_requests"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_personal_records"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_personal_records"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_personal_records"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_planner_progress"("p_days_short" integer, "p_days_long" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_planner_progress"("p_days_short" integer, "p_days_long" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_planner_progress"("p_days_short" integer, "p_days_long" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_post_comments"("target_post_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_post_comments"("target_post_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_post_comments"("target_post_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_post_detail"("target_post_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_post_detail"("target_post_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_post_detail"("target_post_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_safe_passport_entries"("p_target_user_id" "uuid", "p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_safe_passport_entries"("p_target_user_id" "uuid", "p_limit" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_safe_passport_entries"("p_target_user_id" "uuid", "p_limit" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_saker_planned_workout"("p_planned_workout_id" bigint, "p_effective_date" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_saker_planned_workout"("p_planned_workout_id" bigint, "p_effective_date" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_saker_planned_workout"("p_planned_workout_id" bigint, "p_effective_date" "date") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_social_feed"("lim" integer, "cursor_post_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_social_feed"("lim" integer, "cursor_post_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_social_feed"("lim" integer, "cursor_post_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_unread_notification_count"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_unread_notification_count"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_unread_notification_count"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_user_feed"("target_user_id" "uuid", "lim" integer, "cursor_post_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_user_feed"("target_user_id" "uuid", "lim" integer, "cursor_post_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_user_feed"("target_user_id" "uuid", "lim" integer, "cursor_post_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_user_personal_records"("target_user_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_user_personal_records"("target_user_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_user_personal_records"("target_user_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_user_profile"("target_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_user_profile"("target_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_user_profile"("target_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_user_profile_stats"("target_user_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_user_profile_stats"("target_user_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_user_profile_stats"("target_user_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_user_shared_routines"("target_user_id" "uuid", "lim" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_user_shared_routines"("target_user_id" "uuid", "lim" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_user_shared_routines"("target_user_id" "uuid", "lim" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_workouts_with_details"("p_limit" integer, "p_workout_id" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_workouts_with_details"("p_limit" integer, "p_workout_id" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_workouts_with_details"("p_limit" integer, "p_workout_id" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."handle_new_auth_user"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."handle_new_auth_user"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."has_unread_activity"("p_last_seen_at" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."has_unread_activity"("p_last_seen_at" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."has_unread_activity"("p_last_seen_at" timestamp with time zone) TO "service_role";



GRANT ALL ON FUNCTION "public"."health_activity_local_date"("p_user_id" "uuid", "p_start_time" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."health_activity_local_date"("p_user_id" "uuid", "p_start_time" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."heartbeat_arena_room_participant"("p_participant_id" "uuid", "p_room_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."heartbeat_arena_room_participant"("p_participant_id" "uuid", "p_room_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."heartbeat_arena_room_participant"("p_participant_id" "uuid", "p_room_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."hevy_normalize_title"("input" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."hevy_normalize_title"("input" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."hide_comment"("p_comment_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text", "p_hidden_reason" "text", "p_action_source" "text", "p_report_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."hide_comment"("p_comment_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text", "p_hidden_reason" "text", "p_action_source" "text", "p_report_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."hide_post"("p_post_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text", "p_hidden_reason" "text", "p_action_source" "text", "p_report_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."hide_post"("p_post_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text", "p_hidden_reason" "text", "p_action_source" "text", "p_report_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."import_hevy_workout"("payload" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."import_hevy_workout"("payload" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."insert_food_log_entry"("p_entry" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."insert_food_log_entry"("p_entry" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."insert_food_log_entry"("p_entry" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."is_admin"("uid" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."is_admin"("uid" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_admin"("uid" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."join_arena_event_wave"("p_event_id" "uuid", "p_wave_id" "uuid", "p_display_name" "text", "p_device_role" "text", "p_local_guest_id" "text", "p_entry_role" "text", "p_invite_code" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."join_arena_event_wave"("p_event_id" "uuid", "p_wave_id" "uuid", "p_display_name" "text", "p_device_role" "text", "p_local_guest_id" "text", "p_entry_role" "text", "p_invite_code" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."join_arena_event_wave"("p_event_id" "uuid", "p_wave_id" "uuid", "p_display_name" "text", "p_device_role" "text", "p_local_guest_id" "text", "p_entry_role" "text", "p_invite_code" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."join_arena_room"("p_room_id" "uuid", "p_room_code" "text", "p_display_name" "text", "p_device_role" "text", "p_local_guest_id" "text", "p_metadata" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."join_arena_room"("p_room_id" "uuid", "p_room_code" "text", "p_display_name" "text", "p_device_role" "text", "p_local_guest_id" "text", "p_metadata" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."join_arena_room"("p_room_id" "uuid", "p_room_code" "text", "p_display_name" "text", "p_device_role" "text", "p_local_guest_id" "text", "p_metadata" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."join_arena_room_by_code"("p_room_code" "text", "p_display_name" "text", "p_device_role" "text", "p_local_guest_id" "text", "p_metadata" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."join_arena_room_by_code"("p_room_code" "text", "p_display_name" "text", "p_device_role" "text", "p_local_guest_id" "text", "p_metadata" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."join_arena_room_by_code"("p_room_code" "text", "p_display_name" "text", "p_device_role" "text", "p_local_guest_id" "text", "p_metadata" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."leave_arena_room"("p_participant_id" "uuid", "p_room_id" "uuid", "p_mode" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."leave_arena_room"("p_participant_id" "uuid", "p_room_id" "uuid", "p_mode" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."leave_arena_room"("p_participant_id" "uuid", "p_room_id" "uuid", "p_mode" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."lift_social_suspension"("p_target_user_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text", "p_report_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."lift_social_suspension"("p_target_user_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text", "p_report_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."like_comment"("p_comment_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."like_comment"("p_comment_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."like_comment"("p_comment_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."like_post"("target_post_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."like_post"("target_post_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."like_post"("target_post_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."link_completed_activity_to_plan"("p_activity_source" "text", "p_activity_id" bigint, "p_planned_workout_id" bigint, "p_allow_reassign" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."link_completed_activity_to_plan"("p_activity_source" "text", "p_activity_id" bigint, "p_planned_workout_id" bigint, "p_allow_reassign" boolean) TO "authenticated";
GRANT ALL ON FUNCTION "public"."link_completed_activity_to_plan"("p_activity_source" "text", "p_activity_id" bigint, "p_planned_workout_id" bigint, "p_allow_reassign" boolean) TO "service_role";



REVOKE ALL ON FUNCTION "public"."list_blocked_users"("lim" integer, "cursor_ts" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."list_blocked_users"("lim" integer, "cursor_ts" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."list_blocked_users"("lim" integer, "cursor_ts" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."list_content_reports"("p_status" "text", "p_target_type" "text", "p_reason" "text", "p_limit" integer, "p_offset" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."list_content_reports"("p_status" "text", "p_target_type" "text", "p_reason" "text", "p_limit" integer, "p_offset" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."list_friends"("lim" integer, "cursor_ts" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."list_friends"("lim" integer, "cursor_ts" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."list_friends"("lim" integer, "cursor_ts" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."list_incoming_friend_requests"("lim" integer, "cursor_ts" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."list_incoming_friend_requests"("lim" integer, "cursor_ts" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."list_incoming_friend_requests"("lim" integer, "cursor_ts" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."list_joinable_arena_events"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."list_joinable_arena_events"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."list_joinable_arena_events"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."list_joinable_arena_rooms"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."list_joinable_arena_rooms"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."list_joinable_arena_rooms"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."list_my_resumable_arena_rooms"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."list_my_resumable_arena_rooms"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."list_my_resumable_arena_rooms"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."list_outgoing_friend_requests"("lim" integer, "cursor_ts" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."list_outgoing_friend_requests"("lim" integer, "cursor_ts" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."list_outgoing_friend_requests"("lim" integer, "cursor_ts" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."list_saker_arena_friends"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."list_saker_arena_friends"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."list_saker_arena_friends"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."list_saker_connections"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."list_saker_connections"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."list_saker_connections"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."list_saker_planner_window"("p_start_date" "date", "p_days" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."list_saker_planner_window"("p_start_date" "date", "p_days" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."list_saker_planner_window"("p_start_date" "date", "p_days" integer) TO "service_role";



GRANT ALL ON FUNCTION "public"."log_food_with_fast_handling"("p_entry" "jsonb", "p_confirm_end_fast" boolean, "p_client_request_id" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."log_food_with_fast_handling"("p_entry" "jsonb", "p_confirm_end_fast" boolean, "p_client_request_id" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."log_recovery_session"("p_recovery_type" "text", "p_started_at" timestamp with time zone, "p_ended_at" timestamp with time zone, "p_source" "text", "p_planned_recovery_session_id" bigint, "p_notes" "text", "p_temperature_celsius" double precision) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."log_recovery_session"("p_recovery_type" "text", "p_started_at" timestamp with time zone, "p_ended_at" timestamp with time zone, "p_source" "text", "p_planned_recovery_session_id" bigint, "p_notes" "text", "p_temperature_celsius" double precision) TO "authenticated";
GRANT ALL ON FUNCTION "public"."log_recovery_session"("p_recovery_type" "text", "p_started_at" timestamp with time zone, "p_ended_at" timestamp with time zone, "p_source" "text", "p_planned_recovery_session_id" bigint, "p_notes" "text", "p_temperature_celsius" double precision) TO "service_role";



REVOKE ALL ON FUNCTION "public"."mark_notifications_read"("notification_ids" "uuid"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."mark_notifications_read"("notification_ids" "uuid"[]) TO "authenticated";
GRANT ALL ON FUNCTION "public"."mark_notifications_read"("notification_ids" "uuid"[]) TO "service_role";



REVOKE ALL ON FUNCTION "public"."mark_report_under_review"("p_report_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."mark_report_under_review"("p_report_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."match_or_insert_fit_activity"("p_fit_file_hash" "text", "p_activity_type" "text", "p_name" "text", "p_start_time" timestamp with time zone, "p_duration_seconds" integer, "p_distance_m" double precision, "p_calories" integer, "p_avg_hr" integer, "p_max_hr" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."match_or_insert_fit_activity"("p_fit_file_hash" "text", "p_activity_type" "text", "p_name" "text", "p_start_time" timestamp with time zone, "p_duration_seconds" integer, "p_distance_m" double precision, "p_calories" integer, "p_avg_hr" integer, "p_max_hr" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."match_or_insert_fit_activity"("p_fit_file_hash" "text", "p_activity_type" "text", "p_name" "text", "p_start_time" timestamp with time zone, "p_duration_seconds" integer, "p_distance_m" double precision, "p_calories" integer, "p_avg_hr" integer, "p_max_hr" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."moderation_action_log_append_only_guard"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."moderation_action_log_append_only_guard"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."move_planned_workouts_to_date"("p_workout_ids" bigint[], "p_target_date" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."move_planned_workouts_to_date"("p_workout_ids" bigint[], "p_target_date" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."move_planned_workouts_to_date"("p_workout_ids" bigint[], "p_target_date" "date") TO "service_role";



GRANT ALL ON FUNCTION "public"."normalize_equipment_instance_scope_values"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."normalize_equipment_instance_scope_values"() TO "service_role";



GRANT ALL ON FUNCTION "public"."normalize_exercise_search_text"("p_text" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."normalize_exercise_search_text"("p_text" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."passport_badge_result_label"("p_metrics_type" "text", "p_metrics_payload" "jsonb", "p_official_time_seconds" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."passport_badge_result_label"("p_metrics_type" "text", "p_metrics_payload" "jsonb", "p_official_time_seconds" integer) TO "service_role";



GRANT ALL ON FUNCTION "public"."passport_badge_result_time"("p_metrics_type" "text", "p_metrics_payload" "jsonb", "p_official_time_seconds" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."passport_badge_result_time"("p_metrics_type" "text", "p_metrics_payload" "jsonb", "p_official_time_seconds" integer) TO "service_role";



GRANT ALL ON FUNCTION "public"."passport_badge_result_type_label"("p_sport_key" "text", "p_distance_category" "text", "p_display_name" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."passport_badge_result_type_label"("p_sport_key" "text", "p_distance_category" "text", "p_display_name" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."passport_distance_label"("p_meters" numeric) TO "authenticated";
GRANT ALL ON FUNCTION "public"."passport_distance_label"("p_meters" numeric) TO "service_role";



GRANT ALL ON FUNCTION "public"."passport_duration_label"("p_seconds" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."passport_duration_label"("p_seconds" integer) TO "service_role";



GRANT ALL ON FUNCTION "public"."passport_metric_summary"("p_metrics_type" "text", "p_metrics_payload" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."passport_metric_summary"("p_metrics_type" "text", "p_metrics_payload" "jsonb") TO "service_role";



GRANT ALL ON FUNCTION "public"."passport_normalize_badge_result_type_label"("p_raw" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."passport_normalize_badge_result_type_label"("p_raw" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."passport_prepend_image"("p_images" "text"[], "p_passport_url" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."passport_prepend_image"("p_images" "text"[], "p_passport_url" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."passport_reconcile_post_images"("p_images" "text"[], "p_previous_passport_url" "text", "p_current_passport_url" "text", "p_keep_current" boolean) TO "authenticated";
GRANT ALL ON FUNCTION "public"."passport_reconcile_post_images"("p_images" "text"[], "p_previous_passport_url" "text", "p_current_passport_url" "text", "p_keep_current" boolean) TO "service_role";



GRANT ALL ON FUNCTION "public"."passport_remove_image"("p_images" "text"[], "p_remove_url" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."passport_remove_image"("p_images" "text"[], "p_remove_url" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."post_comments_integrity_guard"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."post_comments_integrity_guard"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."post_media_storage_paths"("p_media_refs" "text"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."post_media_storage_paths"("p_media_refs" "text"[]) TO "service_role";



REVOKE ALL ON FUNCTION "public"."prevent_fast_linked_food_log_mutation"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."prevent_fast_linked_food_log_mutation"() TO "service_role";



GRANT ALL ON FUNCTION "public"."prevent_referenced_equipment_model_deactivation"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."prevent_referenced_equipment_model_deactivation"() TO "service_role";



GRANT ALL ON FUNCTION "public"."prevent_template_version_mutation"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."prevent_template_version_mutation"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."preview_arena_room_by_code"("p_room_code" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."preview_arena_room_by_code"("p_room_code" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."preview_arena_room_by_code"("p_room_code" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."reconcile_active_fast_after_health_sync"("p_window_start" timestamp with time zone, "p_window_end" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."reconcile_active_fast_after_health_sync"("p_window_start" timestamp with time zone, "p_window_end" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."reconcile_active_fast_after_health_sync"("p_window_start" timestamp with time zone, "p_window_end" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."reconcile_arena_room"("p_room_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."reconcile_arena_room"("p_room_id" "uuid") TO "service_role";



GRANT ALL ON TABLE "public"."arena_event_results" TO "service_role";
GRANT SELECT ON TABLE "public"."arena_event_results" TO "anon";
GRANT SELECT ON TABLE "public"."arena_event_results" TO "authenticated";



REVOKE ALL ON FUNCTION "public"."record_arena_event_result"("p_event_id" "uuid", "p_wave_id" "uuid", "p_participant_id" "uuid", "p_entry_id" "uuid", "p_user_id" "uuid", "p_world_id" "text", "p_finish_time_ms" integer, "p_rank" integer, "p_distance_meters" double precision, "p_status" "text", "p_activity_summary_id" "uuid", "p_session_summary_id" "uuid", "p_metadata" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."record_arena_event_result"("p_event_id" "uuid", "p_wave_id" "uuid", "p_participant_id" "uuid", "p_entry_id" "uuid", "p_user_id" "uuid", "p_world_id" "text", "p_finish_time_ms" integer, "p_rank" integer, "p_distance_meters" double precision, "p_status" "text", "p_activity_summary_id" "uuid", "p_session_summary_id" "uuid", "p_metadata" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."remove_follower"("target_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."remove_follower"("target_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."remove_follower"("target_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."remove_friend"("target_user_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."remove_friend"("target_user_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."remove_friend"("target_user_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."remove_post_image"("target_post_id" "uuid", "url_to_remove" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."remove_post_image"("target_post_id" "uuid", "url_to_remove" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."remove_post_image"("target_post_id" "uuid", "url_to_remove" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."reorder_post_images"("target_post_id" "uuid", "new_order" "text"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."reorder_post_images"("target_post_id" "uuid", "new_order" "text"[]) TO "authenticated";
GRANT ALL ON FUNCTION "public"."reorder_post_images"("target_post_id" "uuid", "new_order" "text"[]) TO "service_role";



REVOKE ALL ON FUNCTION "public"."resolve_event_share_token"("p_token" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."resolve_event_share_token"("p_token" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."resolve_event_share_token"("p_token" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."resolve_exercise_display_name"("p_canonical_name" "text", "p_variation" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."resolve_exercise_display_name"("p_canonical_name" "text", "p_variation" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."resolve_report_no_action"("p_report_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."resolve_report_no_action"("p_report_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."respond_follow_request"("request_id" "uuid", "accept" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."respond_follow_request"("request_id" "uuid", "accept" boolean) TO "authenticated";
GRANT ALL ON FUNCTION "public"."respond_follow_request"("request_id" "uuid", "accept" boolean) TO "service_role";



REVOKE ALL ON FUNCTION "public"."restore_comment"("p_comment_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text", "p_report_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."restore_comment"("p_comment_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text", "p_report_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."restore_post"("p_post_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text", "p_report_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."restore_post"("p_post_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text", "p_report_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."resume_arena_room"("p_room_id" "uuid", "p_room_code" "text", "p_participant_id" "uuid", "p_display_name" "text", "p_device_role" "text", "p_local_guest_id" "text", "p_metadata" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."resume_arena_room"("p_room_id" "uuid", "p_room_code" "text", "p_participant_id" "uuid", "p_display_name" "text", "p_device_role" "text", "p_local_guest_id" "text", "p_metadata" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."resume_arena_room"("p_room_id" "uuid", "p_room_code" "text", "p_participant_id" "uuid", "p_display_name" "text", "p_device_role" "text", "p_local_guest_id" "text", "p_metadata" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."saker_are_friends"("user_a" "uuid", "user_b" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."saker_are_friends"("user_a" "uuid", "user_b" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."saker_are_friends"("user_a" "uuid", "user_b" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."saker_sanitize_arena_metadata"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."saker_sanitize_arena_metadata"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."saker_strip_private_activity_json"("p_value" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."saker_strip_private_activity_json"("p_value" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."save_passport_entry"("p_entry" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."save_passport_entry"("p_entry" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."save_passport_entry"("p_entry" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."save_saker_connect_activity"("p_summary" "jsonb", "p_planned_workout_id" bigint, "p_mark_complete" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."save_saker_connect_activity"("p_summary" "jsonb", "p_planned_workout_id" bigint, "p_mark_complete" boolean) TO "authenticated";
GRANT ALL ON FUNCTION "public"."save_saker_connect_activity"("p_summary" "jsonb", "p_planned_workout_id" bigint, "p_mark_complete" boolean) TO "service_role";



REVOKE ALL ON FUNCTION "public"."search_exercises_catalog"("p_query" "text", "p_primary_muscles" "text"[], "p_equipment" "text"[], "p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."search_exercises_catalog"("p_query" "text", "p_primary_muscles" "text"[], "p_equipment" "text"[], "p_limit" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."search_exercises_catalog"("p_query" "text", "p_primary_muscles" "text"[], "p_equipment" "text"[], "p_limit" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."search_food_logs_history"("p_query" "text", "p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."search_food_logs_history"("p_query" "text", "p_limit" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."search_food_logs_history"("p_query" "text", "p_limit" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."search_friend_candidates"("query" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."search_friend_candidates"("query" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."search_friend_candidates"("query" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."search_saker_players"("p_query" "text", "p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."search_saker_players"("p_query" "text", "p_limit" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."search_saker_players"("p_query" "text", "p_limit" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."search_users"("query" "text", "lim" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."search_users"("query" "text", "lim" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."search_users"("query" "text", "lim" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."send_friend_request"("target_user_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."send_friend_request"("target_user_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."send_friend_request"("target_user_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."session_snapshot_is_valid"("snapshot" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."session_snapshot_is_valid"("snapshot" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."set_arena_room_lifecycle_status"("p_room_id" "uuid", "p_status" "text", "p_metadata_patch" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."set_arena_room_lifecycle_status"("p_room_id" "uuid", "p_status" "text", "p_metadata_patch" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."set_arena_room_lifecycle_status"("p_room_id" "uuid", "p_status" "text", "p_metadata_patch" "jsonb") TO "service_role";



GRANT ALL ON FUNCTION "public"."set_arena_updated_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."set_arena_updated_at"() TO "service_role";



GRANT ALL ON FUNCTION "public"."set_updated_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."set_updated_at"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."social_account_moderation_set_updated_at"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."social_account_moderation_set_updated_at"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."soft_delete_passport_entry"("p_participation_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."soft_delete_passport_entry"("p_participation_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."soft_delete_passport_entry"("p_participation_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."start_fast"("p_goal_hours" double precision, "p_start_time" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."start_fast"("p_goal_hours" double precision, "p_start_time" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."start_fast"("p_goal_hours" double precision, "p_start_time" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."submit_content_report"("p_target_type" "text", "p_target_id" "uuid", "p_reason" "text", "p_note" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."submit_content_report"("p_target_type" "text", "p_target_id" "uuid", "p_reason" "text", "p_note" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."submit_content_report"("p_target_type" "text", "p_target_id" "uuid", "p_reason" "text", "p_note" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."suspend_social_account"("p_target_user_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text", "p_suspension_reason" "text", "p_action_source" "text", "p_report_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."suspend_social_account"("p_target_user_id" "uuid", "p_actor_user_id" "uuid", "p_reviewer_note" "text", "p_suspension_reason" "text", "p_action_source" "text", "p_report_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."swap_planned_workouts"("a_id" bigint, "b_id" bigint, "permanent" boolean, "a_date" "date", "b_date" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."swap_planned_workouts"("a_id" bigint, "b_id" bigint, "permanent" boolean, "a_date" "date", "b_date" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."swap_planned_workouts"("a_id" bigint, "b_id" bigint, "permanent" boolean, "a_date" "date", "b_date" "date") TO "service_role";



REVOKE ALL ON FUNCTION "public"."sync_passport_claim_post"("p_participation_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."sync_passport_claim_post"("p_participation_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."sync_passport_claim_post"("p_participation_id" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."template_content_is_valid"("content_type" "text", "content" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."template_content_is_valid"("content_type" "text", "content" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."toggle_routine_shared"("routine_id" bigint, "shared" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."toggle_routine_shared"("routine_id" bigint, "shared" boolean) TO "authenticated";
GRANT ALL ON FUNCTION "public"."toggle_routine_shared"("routine_id" bigint, "shared" boolean) TO "service_role";



GRANT ALL ON FUNCTION "public"."touch_equipment_resistance_updated_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."touch_equipment_resistance_updated_at"() TO "service_role";



GRANT ALL ON FUNCTION "public"."touch_exercise_equipment_defaults_updated_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."touch_exercise_equipment_defaults_updated_at"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."trg_auto_complete_cardio"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."trg_auto_complete_cardio"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."trg_comment_notify"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."trg_comment_notify"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."trg_follow_accepted_notify"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."trg_follow_accepted_notify"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."trg_follow_notify"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."trg_follow_notify"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."unblock_user"("target_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."unblock_user"("target_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."unblock_user"("target_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."unfollow_user"("target_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."unfollow_user"("target_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."unfollow_user"("target_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."unlike_comment"("p_comment_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."unlike_comment"("p_comment_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."unlike_comment"("p_comment_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."unlike_post"("target_post_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."unlike_post"("target_post_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."unlike_post"("target_post_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."update_completed_fast"("p_session_id" "uuid", "p_start_time" timestamp with time zone, "p_end_time" timestamp with time zone, "p_goal_hours" double precision) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."update_completed_fast"("p_session_id" "uuid", "p_start_time" timestamp with time zone, "p_end_time" timestamp with time zone, "p_goal_hours" double precision) TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_completed_fast"("p_session_id" "uuid", "p_start_time" timestamp with time zone, "p_end_time" timestamp with time zone, "p_goal_hours" double precision) TO "service_role";



REVOKE ALL ON FUNCTION "public"."update_fast_start_and_goal"("p_session_id" "uuid", "p_start_time" timestamp with time zone, "p_goal_hours" double precision) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."update_fast_start_and_goal"("p_session_id" "uuid", "p_start_time" timestamp with time zone, "p_goal_hours" double precision) TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_fast_start_and_goal"("p_session_id" "uuid", "p_start_time" timestamp with time zone, "p_goal_hours" double precision) TO "service_role";



REVOKE ALL ON FUNCTION "public"."update_fasting_sessions_updated_at"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."update_fasting_sessions_updated_at"() TO "service_role";



GRANT ALL ON FUNCTION "public"."update_nutrition_goal_pref_updated_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_nutrition_goal_pref_updated_at"() TO "service_role";



GRANT ALL ON FUNCTION "public"."update_nutrition_goal_updated_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_nutrition_goal_updated_at"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."update_post_caption"("target_post_id" "uuid", "new_caption" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."update_post_caption"("target_post_id" "uuid", "new_caption" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_post_caption"("target_post_id" "uuid", "new_caption" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."update_post_image"("target_post_id" "uuid", "new_image_url" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."update_post_image"("target_post_id" "uuid", "new_image_url" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."update_post_visibility"("target_post_id" "uuid", "new_visibility" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."update_post_visibility"("target_post_id" "uuid", "new_visibility" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_post_visibility"("target_post_id" "uuid", "new_visibility" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."update_privacy_settings"("new_settings" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."update_privacy_settings"("new_settings" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_privacy_settings"("new_settings" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."update_race_passport_updated_at"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."update_race_passport_updated_at"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."update_recovery_session"("p_recovery_session_id" "uuid", "p_started_at" timestamp with time zone, "p_ended_at" timestamp with time zone, "p_notes" "text", "p_temperature_celsius" double precision) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."update_recovery_session"("p_recovery_session_id" "uuid", "p_started_at" timestamp with time zone, "p_ended_at" timestamp with time zone, "p_notes" "text", "p_temperature_celsius" double precision) TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_recovery_session"("p_recovery_session_id" "uuid", "p_started_at" timestamp with time zone, "p_ended_at" timestamp with time zone, "p_notes" "text", "p_temperature_celsius" double precision) TO "service_role";



REVOKE ALL ON FUNCTION "public"."update_recovery_sessions_updated_at"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."update_recovery_sessions_updated_at"() TO "service_role";



GRANT ALL ON FUNCTION "public"."update_updated_at_column"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_updated_at_column"() TO "service_role";



GRANT ALL ON FUNCTION "public"."update_user_profiles_updated_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_user_profiles_updated_at"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."update_user_settings_updated_at"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."update_user_settings_updated_at"() TO "service_role";



GRANT ALL ON FUNCTION "public"."update_weight_goals_updated_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_weight_goals_updated_at"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."upsert_food_cache"("items" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."upsert_food_cache"("items" "jsonb") TO "service_role";
GRANT ALL ON FUNCTION "public"."upsert_food_cache"("items" "jsonb") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."user_event_participation_prepare"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."user_event_participation_prepare"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."user_posts_integrity_guard"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."user_posts_integrity_guard"() TO "service_role";



GRANT ALL ON FUNCTION "public"."validate_dynamic_builder_target_fields"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."validate_dynamic_builder_target_fields"() TO "service_role";



GRANT ALL ON FUNCTION "public"."validate_exercise_equipment_default_model"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."validate_exercise_equipment_default_model"() TO "service_role";



GRANT ALL ON FUNCTION "public"."validate_template_latest_version"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."validate_template_latest_version"() TO "service_role";



GRANT ALL ON TABLE "public"."arena_session_summaries" TO "service_role";
GRANT SELECT,INSERT ON TABLE "public"."arena_session_summaries" TO "authenticated";



GRANT UPDATE("ended_at") ON TABLE "public"."arena_session_summaries" TO "authenticated";



GRANT UPDATE("duration_seconds") ON TABLE "public"."arena_session_summaries" TO "authenticated";



GRANT UPDATE("distance_meters") ON TABLE "public"."arena_session_summaries" TO "authenticated";



GRANT UPDATE("avg_power_watts") ON TABLE "public"."arena_session_summaries" TO "authenticated";



GRANT UPDATE("avg_hr_bpm") ON TABLE "public"."arena_session_summaries" TO "authenticated";



GRANT UPDATE("avg_speed_mps") ON TABLE "public"."arena_session_summaries" TO "authenticated";



GRANT UPDATE("metadata") ON TABLE "public"."arena_session_summaries" TO "authenticated";



GRANT UPDATE("title") ON TABLE "public"."arena_session_summaries" TO "authenticated";



GRANT UPDATE("activity_type") ON TABLE "public"."arena_session_summaries" TO "authenticated";



GRANT UPDATE("notes") ON TABLE "public"."arena_session_summaries" TO "authenticated";



GRANT UPDATE("visibility") ON TABLE "public"."arena_session_summaries" TO "authenticated";



GRANT UPDATE("deleted_at") ON TABLE "public"."arena_session_summaries" TO "authenticated";



GRANT UPDATE("hidden_at") ON TABLE "public"."arena_session_summaries" TO "authenticated";



GRANT UPDATE("is_test_activity") ON TABLE "public"."arena_session_summaries" TO "authenticated";



GRANT UPDATE("edited_at") ON TABLE "public"."arena_session_summaries" TO "authenticated";



GRANT UPDATE("edit_reason") ON TABLE "public"."arena_session_summaries" TO "authenticated";



GRANT UPDATE("manual_overrides") ON TABLE "public"."arena_session_summaries" TO "authenticated";



GRANT ALL ON TABLE "public"."workout_sessions" TO "authenticated";
GRANT ALL ON TABLE "public"."workout_sessions" TO "service_role";



GRANT ALL ON TABLE "public"."activity_performance_exclusions" TO "service_role";
GRANT SELECT,INSERT,UPDATE ON TABLE "public"."activity_performance_exclusions" TO "authenticated";



GRANT ALL ON TABLE "public"."exercise_sets" TO "authenticated";
GRANT ALL ON TABLE "public"."exercise_sets" TO "service_role";



GRANT ALL ON TABLE "public"."health_activities" TO "authenticated";
GRANT ALL ON TABLE "public"."health_activities" TO "service_role";



GRANT ALL ON TABLE "public"."workout_exercises" TO "authenticated";
GRANT ALL ON TABLE "public"."workout_exercises" TO "service_role";



GRANT ALL ON TABLE "public"."workouts" TO "authenticated";
GRANT ALL ON TABLE "public"."workouts" TO "service_role";



GRANT SELECT ON TABLE "private"."performance_activity_canonical" TO "service_role";



GRANT ALL ON TABLE "private"."performance_recompute_queue" TO "service_role";



GRANT ALL ON TABLE "private"."performance_scoring_versions" TO "service_role";



GRANT ALL ON TABLE "public"."account_deletion_requests" TO "service_role";



GRANT ALL ON TABLE "public"."activity_performance_efforts" TO "service_role";
GRANT SELECT ON TABLE "public"."activity_performance_efforts" TO "authenticated";



GRANT ALL ON SEQUENCE "public"."activity_performance_efforts_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."activity_performance_efforts_id_seq" TO "service_role";



GRANT ALL ON SEQUENCE "public"."activity_performance_exclusions_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."activity_performance_exclusions_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."admin_audit_logs" TO "service_role";



GRANT ALL ON TABLE "public"."arena_event_entries" TO "service_role";
GRANT SELECT,INSERT ON TABLE "public"."arena_event_entries" TO "authenticated";



GRANT ALL ON TABLE "public"."arena_event_host_grants" TO "service_role";
GRANT SELECT ON TABLE "public"."arena_event_host_grants" TO "authenticated";



GRANT ALL ON TABLE "public"."arena_events" TO "service_role";
GRANT SELECT ON TABLE "public"."arena_events" TO "anon";
GRANT SELECT ON TABLE "public"."arena_events" TO "authenticated";



GRANT ALL ON TABLE "public"."arena_room_participants" TO "service_role";
GRANT SELECT,INSERT ON TABLE "public"."arena_room_participants" TO "authenticated";



GRANT UPDATE("display_name") ON TABLE "public"."arena_room_participants" TO "authenticated";



GRANT UPDATE("device_role") ON TABLE "public"."arena_room_participants" TO "authenticated";



GRANT UPDATE("left_at") ON TABLE "public"."arena_room_participants" TO "authenticated";



GRANT UPDATE("metadata") ON TABLE "public"."arena_room_participants" TO "authenticated";



GRANT ALL ON TABLE "public"."arena_rooms" TO "service_role";
GRANT SELECT,INSERT ON TABLE "public"."arena_rooms" TO "authenticated";



GRANT UPDATE("name") ON TABLE "public"."arena_rooms" TO "authenticated";



GRANT UPDATE("visibility") ON TABLE "public"."arena_rooms" TO "authenticated";



GRANT UPDATE("status") ON TABLE "public"."arena_rooms" TO "authenticated";



GRANT UPDATE("ended_at") ON TABLE "public"."arena_rooms" TO "authenticated";



GRANT UPDATE("metadata") ON TABLE "public"."arena_rooms" TO "authenticated";



GRANT UPDATE("host_participant_id") ON TABLE "public"."arena_rooms" TO "authenticated";



GRANT ALL ON TABLE "public"."arena_worlds" TO "service_role";
GRANT SELECT ON TABLE "public"."arena_worlds" TO "anon";
GRANT SELECT ON TABLE "public"."arena_worlds" TO "authenticated";



GRANT ALL ON TABLE "public"."athlete_attribute_snapshots" TO "service_role";
GRANT SELECT ON TABLE "public"."athlete_attribute_snapshots" TO "authenticated";



GRANT ALL ON SEQUENCE "public"."athlete_attribute_snapshots_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."athlete_attribute_snapshots_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."athlete_daily_metrics" TO "service_role";
GRANT SELECT ON TABLE "public"."athlete_daily_metrics" TO "authenticated";



GRANT ALL ON SEQUENCE "public"."athlete_daily_metrics_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."athlete_daily_metrics_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."athlete_records" TO "service_role";
GRANT SELECT ON TABLE "public"."athlete_records" TO "authenticated";



GRANT ALL ON SEQUENCE "public"."athlete_records_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."athlete_records_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."athlete_trial_previews" TO "service_role";
GRANT SELECT ON TABLE "public"."athlete_trial_previews" TO "authenticated";



GRANT ALL ON SEQUENCE "public"."athlete_trial_previews_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."athlete_trial_previews_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."banned_words" TO "authenticated";
GRANT ALL ON TABLE "public"."banned_words" TO "service_role";



GRANT ALL ON SEQUENCE "public"."banned_words_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."banned_words_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."comment_likes" TO "authenticated";
GRANT ALL ON TABLE "public"."comment_likes" TO "service_role";



GRANT ALL ON TABLE "public"."content_reports" TO "service_role";



GRANT ALL ON TABLE "public"."custom_foods" TO "authenticated";
GRANT ALL ON TABLE "public"."custom_foods" TO "service_role";



GRANT ALL ON SEQUENCE "public"."custom_foods_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."custom_foods_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."equipment_brands" TO "authenticated";
GRANT ALL ON TABLE "public"."equipment_brands" TO "service_role";



GRANT ALL ON SEQUENCE "public"."equipment_brands_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."equipment_brands_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."equipment_exercise_links" TO "authenticated";
GRANT ALL ON TABLE "public"."equipment_exercise_links" TO "service_role";



GRANT ALL ON TABLE "public"."equipment_instances" TO "authenticated";
GRANT ALL ON TABLE "public"."equipment_instances" TO "service_role";



GRANT ALL ON TABLE "public"."equipment_models" TO "authenticated";
GRANT ALL ON TABLE "public"."equipment_models" TO "service_role";



GRANT ALL ON TABLE "public"."event_instances" TO "service_role";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."event_instances" TO "authenticated";



GRANT ALL ON TABLE "public"."event_share_tokens" TO "service_role";



GRANT ALL ON TABLE "public"."exercise_equipment_defaults" TO "authenticated";
GRANT ALL ON TABLE "public"."exercise_equipment_defaults" TO "service_role";



GRANT ALL ON SEQUENCE "public"."exercise_sets_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."exercise_sets_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."exercises" TO "authenticated";
GRANT ALL ON TABLE "public"."exercises" TO "service_role";



GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."fasting_sessions" TO "authenticated";
GRANT ALL ON TABLE "public"."fasting_sessions" TO "service_role";



GRANT SELECT,REFERENCES,DELETE,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."food_cache" TO "authenticated";
GRANT ALL ON TABLE "public"."food_cache" TO "service_role";



GRANT ALL ON TABLE "public"."food_cache_flags" TO "authenticated";
GRANT ALL ON TABLE "public"."food_cache_flags" TO "service_role";



GRANT ALL ON SEQUENCE "public"."food_cache_flags_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."food_cache_flags_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."food_flag_reviews" TO "authenticated";
GRANT ALL ON TABLE "public"."food_flag_reviews" TO "service_role";



GRANT ALL ON TABLE "public"."food_flags" TO "authenticated";
GRANT ALL ON TABLE "public"."food_flags" TO "service_role";



GRANT ALL ON TABLE "public"."food_log_client_requests" TO "service_role";



GRANT ALL ON TABLE "public"."food_log_rate_limit_events" TO "service_role";



GRANT ALL ON SEQUENCE "public"."food_log_rate_limit_events_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."food_log_rate_limit_events_id_seq" TO "service_role";



GRANT ALL ON SEQUENCE "public"."food_logs_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."food_logs_id_seq" TO "service_role";



GRANT ALL ON SEQUENCE "public"."health_activities_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."health_activities_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."health_daily_summaries" TO "authenticated";
GRANT ALL ON TABLE "public"."health_daily_summaries" TO "service_role";



GRANT ALL ON SEQUENCE "public"."health_daily_summaries_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."health_daily_summaries_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."library_favorites" TO "service_role";
GRANT SELECT,INSERT,DELETE ON TABLE "public"."library_favorites" TO "authenticated";



GRANT ALL ON SEQUENCE "public"."library_favorites_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."library_favorites_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."moderation_action_log" TO "service_role";



GRANT ALL ON SEQUENCE "public"."moderation_action_log_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."moderation_action_log_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."notifications" TO "authenticated";
GRANT ALL ON TABLE "public"."notifications" TO "service_role";



GRANT ALL ON TABLE "public"."nutrition_checkins" TO "authenticated";
GRANT ALL ON TABLE "public"."nutrition_checkins" TO "service_role";



GRANT ALL ON SEQUENCE "public"."nutrition_checkins_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."nutrition_checkins_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."nutrition_goal_plans" TO "authenticated";
GRANT ALL ON TABLE "public"."nutrition_goal_plans" TO "service_role";



GRANT ALL ON SEQUENCE "public"."nutrition_goal_plans_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."nutrition_goal_plans_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."nutrition_goal_preferences" TO "authenticated";
GRANT ALL ON TABLE "public"."nutrition_goal_preferences" TO "service_role";



GRANT ALL ON TABLE "public"."nutrition_goal_targets" TO "authenticated";
GRANT ALL ON TABLE "public"."nutrition_goal_targets" TO "service_role";



GRANT ALL ON SEQUENCE "public"."nutrition_goal_targets_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."nutrition_goal_targets_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."official_events" TO "service_role";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."official_events" TO "authenticated";



GRANT ALL ON TABLE "public"."plan_sessions" TO "authenticated";
GRANT ALL ON TABLE "public"."plan_sessions" TO "service_role";



GRANT ALL ON SEQUENCE "public"."plan_sessions_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."plan_sessions_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."planned_recovery_sessions" TO "authenticated";
GRANT ALL ON TABLE "public"."planned_recovery_sessions" TO "service_role";



GRANT ALL ON SEQUENCE "public"."planned_recovery_sessions_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."planned_recovery_sessions_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."planned_workout_exercises" TO "authenticated";
GRANT ALL ON TABLE "public"."planned_workout_exercises" TO "service_role";



GRANT ALL ON SEQUENCE "public"."planned_workout_exercises_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."planned_workout_exercises_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."planned_workout_sets" TO "authenticated";
GRANT ALL ON TABLE "public"."planned_workout_sets" TO "service_role";



GRANT ALL ON SEQUENCE "public"."planned_workout_sets_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."planned_workout_sets_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."planned_workout_steps" TO "authenticated";
GRANT ALL ON TABLE "public"."planned_workout_steps" TO "service_role";



GRANT ALL ON SEQUENCE "public"."planned_workout_steps_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."planned_workout_steps_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."planned_workouts" TO "service_role";
GRANT ALL ON TABLE "public"."planned_workouts" TO "authenticated";



GRANT ALL ON SEQUENCE "public"."planned_workouts_id_seq" TO "service_role";
GRANT SELECT,USAGE ON SEQUENCE "public"."planned_workouts_id_seq" TO "authenticated";



GRANT ALL ON TABLE "public"."post_comments" TO "service_role";



GRANT ALL ON TABLE "public"."post_likes" TO "authenticated";
GRANT ALL ON TABLE "public"."post_likes" TO "service_role";



GRANT ALL ON TABLE "public"."profiles" TO "authenticated";
GRANT ALL ON TABLE "public"."profiles" TO "service_role";



GRANT ALL ON TABLE "public"."recipe_ingredients" TO "authenticated";
GRANT ALL ON TABLE "public"."recipe_ingredients" TO "service_role";



GRANT ALL ON SEQUENCE "public"."recipe_ingredients_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."recipe_ingredients_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."recipes" TO "authenticated";
GRANT ALL ON TABLE "public"."recipes" TO "service_role";



GRANT ALL ON SEQUENCE "public"."recipes_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."recipes_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."recovery_sessions" TO "authenticated";
GRANT ALL ON TABLE "public"."recovery_sessions" TO "service_role";



GRANT ALL ON TABLE "public"."routine_exercises" TO "authenticated";
GRANT ALL ON TABLE "public"."routine_exercises" TO "service_role";



GRANT ALL ON SEQUENCE "public"."routine_exercises_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."routine_exercises_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."routine_sets" TO "authenticated";
GRANT ALL ON TABLE "public"."routine_sets" TO "service_role";



GRANT ALL ON SEQUENCE "public"."routine_sets_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."routine_sets_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."routines" TO "authenticated";
GRANT ALL ON TABLE "public"."routines" TO "service_role";



GRANT ALL ON SEQUENCE "public"."routines_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."routines_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."social_account_moderation" TO "service_role";



GRANT ALL ON TABLE "public"."sport_types" TO "service_role";
GRANT SELECT ON TABLE "public"."sport_types" TO "authenticated";



GRANT ALL ON TABLE "public"."tdee_excluded_days" TO "authenticated";
GRANT ALL ON TABLE "public"."tdee_excluded_days" TO "service_role";



GRANT ALL ON SEQUENCE "public"."tdee_excluded_days_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."tdee_excluded_days_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."tdee_history" TO "authenticated";
GRANT ALL ON TABLE "public"."tdee_history" TO "service_role";



GRANT ALL ON TABLE "public"."template_versions" TO "authenticated";
GRANT ALL ON TABLE "public"."template_versions" TO "service_role";



GRANT ALL ON TABLE "public"."templates" TO "authenticated";
GRANT ALL ON TABLE "public"."templates" TO "service_role";



GRANT ALL ON TABLE "public"."training_programs" TO "authenticated";
GRANT ALL ON TABLE "public"."training_programs" TO "service_role";



GRANT ALL ON SEQUENCE "public"."training_programs_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."training_programs_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."user_blocks" TO "authenticated";
GRANT ALL ON TABLE "public"."user_blocks" TO "service_role";



GRANT ALL ON TABLE "public"."user_event_participations" TO "authenticated";
GRANT ALL ON TABLE "public"."user_event_participations" TO "service_role";



GRANT ALL ON TABLE "public"."user_exercises" TO "authenticated";
GRANT ALL ON TABLE "public"."user_exercises" TO "service_role";



GRANT ALL ON TABLE "public"."user_follows" TO "authenticated";
GRANT ALL ON TABLE "public"."user_follows" TO "service_role";



GRANT ALL ON TABLE "public"."user_posts" TO "service_role";



GRANT ALL ON TABLE "public"."user_privacy_settings" TO "authenticated";
GRANT ALL ON TABLE "public"."user_privacy_settings" TO "service_role";



GRANT ALL ON TABLE "public"."user_profiles" TO "authenticated";
GRANT ALL ON TABLE "public"."user_profiles" TO "service_role";



GRANT ALL ON TABLE "public"."user_progression_states" TO "authenticated";
GRANT ALL ON TABLE "public"."user_progression_states" TO "service_role";



GRANT ALL ON TABLE "public"."user_roles" TO "service_role";
GRANT SELECT ON TABLE "public"."user_roles" TO "authenticated";



GRANT ALL ON TABLE "public"."user_settings" TO "service_role";
GRANT SELECT,INSERT,UPDATE ON TABLE "public"."user_settings" TO "authenticated";



GRANT ALL ON TABLE "public"."user_template_preferences" TO "authenticated";
GRANT ALL ON TABLE "public"."user_template_preferences" TO "service_role";



GRANT ALL ON TABLE "public"."water_logs" TO "authenticated";
GRANT ALL ON TABLE "public"."water_logs" TO "service_role";



GRANT ALL ON SEQUENCE "public"."water_logs_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."water_logs_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."weight_goals" TO "authenticated";
GRANT ALL ON TABLE "public"."weight_goals" TO "service_role";



GRANT ALL ON SEQUENCE "public"."weight_goals_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."weight_goals_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."weight_logs" TO "authenticated";
GRANT ALL ON TABLE "public"."weight_logs" TO "service_role";



GRANT ALL ON SEQUENCE "public"."weight_logs_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."weight_logs_id_seq" TO "service_role";



GRANT ALL ON SEQUENCE "public"."workout_exercises_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."workout_exercises_id_seq" TO "service_role";



GRANT ALL ON SEQUENCE "public"."workout_sessions_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."workout_sessions_id_seq" TO "service_role";



GRANT ALL ON SEQUENCE "public"."workouts_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."workouts_id_seq" TO "service_role";



ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "service_role";
