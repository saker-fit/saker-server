-- Private normalized health delivery. Forward from immutable migration 40.
-- Existing RLS, caller validation and legacy IDs remain authoritative.
BEGIN;
-- The domain and entity allowlists below are the union of the self-host lineage and the
-- released line's names, so a database that already holds rows written by the released
-- capture layer still accepts this migration; the self-host implementation only writes
-- the self-host names.
ALTER TABLE private.sync_streams DROP CONSTRAINT sync_streams_domain_check;
ALTER TABLE private.sync_streams ADD CONSTRAINT sync_streams_domain_check CHECK (domain IN ('weight','water','workouts','custom_exercises','routines','planner','nutrition','health','workout'));

ALTER TABLE private.sync_checkpoints DROP CONSTRAINT sync_checkpoints_domain_check;
ALTER TABLE private.sync_checkpoints ADD CONSTRAINT sync_checkpoints_domain_check CHECK (domain IN ('weight','water','workouts','custom_exercises','routines','planner','nutrition','health','workout'));

ALTER TABLE private.sync_snapshot_sessions DROP CONSTRAINT sync_snapshot_sessions_domain_check;
ALTER TABLE private.sync_snapshot_sessions ADD CONSTRAINT sync_snapshot_sessions_domain_check CHECK (domain IN ('weight','water','workouts','custom_exercises','routines','planner','nutrition','health','workout'));

ALTER TABLE private.sync_entities DROP CONSTRAINT sync_entities_domain_type_check;
ALTER TABLE private.sync_entities ADD CONSTRAINT sync_entities_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout') OR (domain='custom_exercises' AND entity_type='custom_exercise') OR (domain='routines' AND entity_type='routine') OR (domain='health' AND entity_type IN ('health_activity','health_summary')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session') OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));

ALTER TABLE private.sync_changes DROP CONSTRAINT sync_changes_domain_type_check;
ALTER TABLE private.sync_changes ADD CONSTRAINT sync_changes_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout') OR (domain='custom_exercises' AND entity_type='custom_exercise') OR (domain='routines' AND entity_type='routine') OR (domain='health' AND entity_type IN ('health_activity','health_summary')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session') OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));

ALTER TABLE private.sync_receipts DROP CONSTRAINT sync_receipts_domain_type_check;
ALTER TABLE private.sync_receipts ADD CONSTRAINT sync_receipts_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout') OR (domain='custom_exercises' AND entity_type='custom_exercise') OR (domain='routines' AND entity_type='routine') OR (domain='health' AND entity_type IN ('health_activity','health_summary')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session') OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));

ALTER TABLE private.sync_snapshot_records DROP CONSTRAINT sync_snapshot_records_domain_type_check;
ALTER TABLE private.sync_snapshot_records ADD CONSTRAINT sync_snapshot_records_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout') OR (domain='custom_exercises' AND entity_type='custom_exercise') OR (domain='routines' AND entity_type='routine') OR (domain='health' AND entity_type IN ('health_activity','health_summary')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session','workout') OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));
CREATE OR REPLACE FUNCTION private.saker_sync_allocate_cursor(
  p_user_id uuid,
  p_domain text
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  allocated_cursor bigint;
BEGIN
  IF p_domain NOT IN ('weight', 'water', 'workouts', 'custom_exercises', 'routines', 'planner', 'nutrition', 'health', 'workout') THEN
    RAISE EXCEPTION 'Unknown sync domain.'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO private.sync_streams (user_id, domain)
  VALUES (p_user_id, p_domain)
  ON CONFLICT (user_id, domain) DO NOTHING;

  -- The row update is deliberately held until transaction end. A competing
  -- writer for the same account/domain cannot allocate its cursor until this
  -- transaction commits (or rolls back), so cursor order is commit order and
  -- rolled-back writes leave no gap.
  UPDATE private.sync_streams AS stream
  SET
    current_cursor = stream.current_cursor + 1,
    updated_at = pg_catalog.clock_timestamp()
  WHERE stream.user_id = p_user_id
    AND stream.domain = p_domain
    AND stream.current_cursor < 9007199254740991
  RETURNING stream.current_cursor INTO allocated_cursor;

  IF allocated_cursor IS NULL THEN
    RAISE EXCEPTION 'The sync cursor is exhausted.'
      USING ERRCODE = '22003';
  END IF;

  RETURN allocated_cursor;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_record_change(
  p_user_id uuid,
  p_domain text,
  p_entity_type text,
  p_entity_id uuid,
  p_server_version bigint,
  p_change_type text,
  p_record jsonb,
  p_changed_at timestamp with time zone,
  p_require_absent boolean
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  allocated_cursor bigint;
  affected_rows bigint;
BEGIN
  IF NOT (
    (p_domain = 'weight' AND p_entity_type = 'weight_entry')
    OR (p_domain = 'water' AND p_entity_type = 'water_entry')
    OR (p_domain = 'workouts' AND p_entity_type = 'workout')
    OR (p_domain = 'workout' AND p_entity_type IN ('workout','routine','custom_exercise'))
    OR (p_domain = 'nutrition' AND p_entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision'))
    OR (p_domain = 'planner' AND p_entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))
    OR (p_domain = 'custom_exercises' AND p_entity_type = 'custom_exercise')
    OR (p_domain = 'routines' AND p_entity_type = 'routine')
    OR (p_domain = 'health' AND p_entity_type IN ('health_activity','health_summary'))
    OR (p_domain = 'nutrition' AND p_entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision'))
    OR (p_domain = 'planner' AND p_entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))
  ) THEN
    RAISE EXCEPTION 'Entity type does not match sync domain.'
      USING ERRCODE = '22023';
  END IF;

  IF p_server_version NOT BETWEEN 1 AND 9007199254740991 THEN
    RAISE EXCEPTION 'Invalid server revision.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT (
    (
      p_change_type = 'upsert'
      AND p_record IS NOT NULL
      AND pg_catalog.jsonb_typeof(p_record) = 'object'
    )
    OR (p_change_type = 'delete' AND p_record IS NULL)
  ) THEN
    RAISE EXCEPTION 'Invalid canonical change.'
      USING ERRCODE = '22023';
  END IF;

  allocated_cursor := private.saker_sync_allocate_cursor(
    p_user_id,
    p_domain
  );

  IF p_require_absent THEN
    INSERT INTO private.sync_entities (
      user_id,
      domain,
      entity_type,
      entity_id,
      server_version,
      change_type,
      record,
      changed_at,
      deleted_at
    )
    VALUES (
      p_user_id,
      p_domain,
      p_entity_type,
      p_entity_id,
      p_server_version,
      p_change_type,
      p_record,
      p_changed_at,
      CASE WHEN p_change_type = 'delete' THEN p_changed_at END
    )
    ON CONFLICT (user_id, domain, entity_id) DO NOTHING;

    GET DIAGNOSTICS affected_rows = ROW_COUNT;
    IF affected_rows <> 1 THEN
      RAISE EXCEPTION 'A sync entity cannot be recreated with the same UUID.'
        USING ERRCODE = '23505';
    END IF;
  ELSE
    UPDATE private.sync_entities AS entity
    SET
      entity_type = p_entity_type,
      server_version = p_server_version,
      change_type = p_change_type,
      record = p_record,
      changed_at = p_changed_at,
      deleted_at = CASE
        WHEN p_change_type = 'delete' THEN p_changed_at
      END
    WHERE entity.user_id = p_user_id
      AND entity.domain = p_domain
      AND entity.entity_id = p_entity_id
      AND entity.entity_type = p_entity_type
      AND entity.server_version < p_server_version;

    GET DIAGNOSTICS affected_rows = ROW_COUNT;
    IF affected_rows <> 1 THEN
      RAISE EXCEPTION
        'A captured sync revision is missing or non-monotonic.'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  INSERT INTO private.sync_changes (
    user_id,
    domain,
    cursor,
    entity_type,
    entity_id,
    change_type,
    server_version,
    record,
    changed_at
  )
  VALUES (
    p_user_id,
    p_domain,
    allocated_cursor,
    p_entity_type,
    p_entity_id,
    p_change_type,
    p_server_version,
    p_record,
    p_changed_at
  );

  RETURN allocated_cursor;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_push_impl(p_request jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  caller_id uuid := private.saker_sync_require_caller();
  request_id uuid;
  protocol_version integer;
  client_version bigint;
  sent_time timestamp with time zone;
  server_time timestamp with time zone := pg_catalog.clock_timestamp();
  commands jsonb;
  operation jsonb;
  operation_results jsonb := '[]'::jsonb;
  operation_count integer;
  first_device uuid;
  lock_domain text;
BEGIN
  IF NOT coalesce(private.saker_sync_has_exact_keys(
    p_request,
    ARRAY[
      'request_id',
      'protocol_version',
      'client_version',
      'sent_at',
      'commands'
    ]::text[]
  ), false) THEN
    RAISE EXCEPTION 'Push request has an invalid shape.'
      USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_typeof(p_request -> 'request_id') <> 'string'
    OR pg_catalog.jsonb_typeof(p_request -> 'protocol_version') <> 'number'
    OR pg_catalog.jsonb_typeof(p_request -> 'client_version') <> 'number'
    OR pg_catalog.jsonb_typeof(p_request -> 'sent_at') <> 'string'
    OR pg_catalog.jsonb_typeof(p_request -> 'commands') <> 'array' THEN
    RAISE EXCEPTION 'Push request fields have invalid JSON types.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT coalesce(
    private.saker_sync_is_uuid_v7_text(p_request ->> 'request_id'),
    false
  )
    OR NOT coalesce(
      private.saker_sync_is_offset_timestamp(p_request ->> 'sent_at'),
      false
    )
    OR (p_request ->> 'protocol_version')::numeric <> 1
    OR (p_request ->> 'client_version')::numeric < 1
    OR (p_request ->> 'client_version')::numeric > 9007199254740991
    OR (p_request ->> 'client_version')::numeric <>
      pg_catalog.trunc((p_request ->> 'client_version')::numeric) THEN
    RAISE EXCEPTION 'Push request scalar values are invalid.'
      USING ERRCODE = '22023';
  END IF;

  request_id := (p_request ->> 'request_id')::uuid;
  protocol_version := (p_request ->> 'protocol_version')::integer;
  client_version := (p_request ->> 'client_version')::bigint;
  sent_time := (p_request ->> 'sent_at')::timestamptz;
  commands := p_request -> 'commands';

  operation_count := pg_catalog.jsonb_array_length(commands);
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(commands) c WHERE c->>'entity_type' IN ('health_activity','health_summary'))
    AND (operation_count<>1 OR octet_length(p_request::text)>8454144) THEN
    RAISE EXCEPTION 'Health push requires one bounded observation.' USING ERRCODE='22023';
  END IF;
  IF operation_count NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'A push must contain 1 through 100 operations.'
      USING ERRCODE = '22023';
  END IF;

  FOR operation IN
    SELECT item
    FROM pg_catalog.jsonb_array_elements(commands) AS item
  LOOP
    IF NOT coalesce(private.saker_sync_has_exact_keys(
      operation,
      ARRAY[
        'operation_id',
        'device_id',
        'entity_type',
        'entity_id',
        'command',
        'base_version',
        'payload_version',
        'created_at',
        'payload'
      ]::text[]
    ), false)
      OR pg_catalog.jsonb_typeof(operation -> 'operation_id') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'device_id') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'entity_type') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'entity_id') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'command') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'base_version') <> 'number'
      OR pg_catalog.jsonb_typeof(operation -> 'payload_version') <> 'number'
      OR pg_catalog.jsonb_typeof(operation -> 'created_at') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'payload') <> 'object' THEN
      RAISE EXCEPTION 'A sync operation has invalid JSON field types.'
        USING ERRCODE = '22023';
    END IF;

    IF NOT coalesce(
      private.saker_sync_is_uuid_v7_text(operation ->> 'operation_id'),
      false
    )
      OR NOT coalesce(
        private.saker_sync_is_uuid_v7_text(operation ->> 'device_id'),
        false
      )
      OR NOT coalesce(
        private.saker_sync_is_uuid_text(operation ->> 'entity_id'),
        false
      )
      OR NOT coalesce(
        private.saker_sync_is_offset_timestamp(operation ->> 'created_at'),
        false
      )
      OR (operation ->> 'base_version')::numeric < 0
      OR (operation ->> 'base_version')::numeric > 9007199254740991
      OR (operation ->> 'base_version')::numeric <>
        pg_catalog.trunc((operation ->> 'base_version')::numeric)
      OR (operation ->> 'payload_version')::numeric <> 1 THEN
      RAISE EXCEPTION 'A sync operation has invalid scalar values.'
        USING ERRCODE = '22023';
    END IF;
  END LOOP;

  IF (
    SELECT pg_catalog.count(*) <> pg_catalog.count(
      DISTINCT item ->> 'operation_id'
    )
    FROM pg_catalog.jsonb_array_elements(commands) AS item
  ) THEN
    RAISE EXCEPTION 'A push contains duplicate operation IDs.'
      USING ERRCODE = '22023';
  END IF;

  IF (
    SELECT pg_catalog.count(*) <> pg_catalog.count(
      DISTINCT (item ->> 'entity_type') || ':' || (item ->> 'entity_id')
    )
    FROM pg_catalog.jsonb_array_elements(commands) AS item
  ) THEN
    RAISE EXCEPTION 'A push contains duplicate entity aggregates.'
      USING ERRCODE = '22023';
  END IF;

  SELECT (item ->> 'device_id')::uuid
  INTO first_device
  FROM pg_catalog.jsonb_array_elements(commands) AS item
  LIMIT 1;

  IF EXISTS (SELECT 1 FROM jsonb_array_elements(commands) c WHERE c->>'entity_type' IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) THEN
    LOCK TABLE public.food_logs, public.fasting_sessions, public.recipes, public.custom_foods, public.library_favorites, public.nutrition_goal_plans, public.nutrition_checkins, public.nutrition_goal_preferences, public.tdee_excluded_days, public.recipe_ingredients, public.nutrition_goal_targets IN SHARE ROW EXCLUSIVE MODE;
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE (item ->> 'device_id')::uuid <> first_device
  ) THEN
    RAISE EXCEPTION 'Every operation must use the same device.'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' NOT IN ('health_activity','health_summary','weight_entry', 'water_entry', 'workout', 'custom_exercise', 'routine', 'training_program', 'planned_workout', 'planned_recovery', 'recovery_session', 'food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')
  ) THEN
    RAISE EXCEPTION 'A push contains an unsupported entity type.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM private.saker_sync_lock_account(caller_id);

  -- P5 must coexist with legacy clients that write these public tables
  -- directly and acquire a stream lock only from their row trigger. Acquire
  -- the per-domain table barriers before any stream lock or domain mutation,
  -- always Weight then Water. This lets in-flight legacy writes finish and
  -- prevents new legacy writes from producing the inverse domain->stream
  -- lock order while this push owns stream rows. SHARE ROW EXCLUSIVE leaves
  -- reads available but intentionally serializes all writers per requested
  -- pilot domain; a later minimum-client cutover can replace this temporary
  -- compatibility cost with a narrower protocol-owned write path.
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' = 'weight_entry'
  ) THEN
    LOCK TABLE public.weight_logs IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' = 'water_entry'
  ) THEN
    LOCK TABLE public.water_logs IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  -- Custom definitions precede dependent workout tables in every push. Existing
  -- legacy reference constraints remain authoritative, including in-use deletes.
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' IN ('health_activity','health_summary','custom_exercise','routine','workout','training_program','planned_workout','planned_recovery','recovery_session')) THEN
    LOCK TABLE public.user_exercises IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' = 'routine') THEN
    LOCK TABLE public.routines, public.routine_exercises, public.routine_sets IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' IN ('health_activity','health_summary','workout','training_program','planned_workout','planned_recovery','recovery_session')) THEN
    LOCK TABLE public.training_programs, public.planned_workouts,
      public.planned_workout_exercises, public.planned_workout_sets,
      public.planned_workout_steps, public.planned_recovery_sessions,
      public.recovery_sessions, public.health_activities IN SHARE ROW EXCLUSIVE MODE;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' IN ('health_activity','health_summary','workout','training_program','planned_workout','planned_recovery','recovery_session')) THEN
    LOCK TABLE public.workouts, public.workout_exercises, public.exercise_sets
      IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  -- Device validation follows the domain barriers. Supported account deletion
  -- mutates Weight/Water before deleting auth.users (which cascades devices),
  -- so taking the device row first would recreate a table->device / device->
  -- table cycle. Pull and snapshot do not acquire public-domain table locks;
  -- their device->stream order therefore remains independent of this barrier.
  PERFORM private.saker_sync_require_device(
    caller_id,
    first_device,
    client_version
  );

  -- Acquire idempotency locks in stable order before domain work so concurrent
  -- overlapping batches cannot deadlock by presenting operation IDs in a
  -- different order.
  FOR operation IN
    SELECT item
    FROM pg_catalog.jsonb_array_elements(commands) AS item
    ORDER BY item ->> 'operation_id'
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        caller_id::text || ':' || (operation ->> 'operation_id'),
        53414
      )
    );
  END LOOP;

  -- A mixed-domain batch still returns operation results in caller order, but
  -- it acquires every needed stream row in one global order first. Reversed
  -- Weight/Water batches therefore cannot deadlock on the per-domain cursor
  -- allocator.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(commands) c WHERE c->>'entity_type' IN ('health_activity','health_summary')) THEN
    LOCK TABLE public.health_daily_summaries IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  FOR lock_domain IN
    SELECT requested.domain
    FROM (
      SELECT DISTINCT CASE item ->> 'entity_type'
        WHEN 'health_activity' THEN 'health'
        WHEN 'health_summary' THEN 'health'
        WHEN 'weight_entry' THEN 'weight'
        WHEN 'water_entry' THEN 'water'
        WHEN 'workout' THEN 'workouts'
        WHEN 'custom_exercise' THEN 'custom_exercises'
        WHEN 'routine' THEN 'routines'
        WHEN 'food_log' THEN 'nutrition'
        WHEN 'fasting_session' THEN 'nutrition'
        WHEN 'recipe' THEN 'nutrition'
        WHEN 'custom_food' THEN 'nutrition'
        WHEN 'library_favorite' THEN 'nutrition'
        WHEN 'nutrition_goal' THEN 'nutrition'
        WHEN 'nutrition_checkin' THEN 'nutrition'
        WHEN 'nutrition_preferences' THEN 'nutrition'
        WHEN 'tdee_day_decision' THEN 'nutrition'
        ELSE 'planner'
      END AS domain
      FROM pg_catalog.jsonb_array_elements(commands) AS item
      UNION
      SELECT 'planner' WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(commands) c WHERE c->>'entity_type' IN ('health_activity','health_summary'))
      UNION
      SELECT 'workouts' WHERE EXISTS (
        SELECT 1 FROM pg_catalog.jsonb_array_elements(commands) AS item
        WHERE item->>'entity_type' IN ('training_program','planned_workout','planned_recovery','recovery_session'))
    ) AS requested
    ORDER BY requested.domain
  LOOP
    INSERT INTO private.sync_streams (user_id, domain)
    VALUES (caller_id, lock_domain)
    ON CONFLICT (user_id, domain) DO NOTHING;

    PERFORM 1
    FROM private.sync_streams AS stream
    WHERE stream.user_id = caller_id
      AND stream.domain = lock_domain
    FOR UPDATE;
  END LOOP;

  FOR operation IN
    SELECT item
    FROM pg_catalog.jsonb_array_elements(commands) WITH ORDINALITY
      AS ordered_item(item, ordinal)
    ORDER BY ordinal
  LOOP
    operation_results := operation_results || pg_catalog.jsonb_build_array(
      private.saker_sync_apply_operation(
        caller_id,
        request_id,
        client_version,
        operation,
        server_time
      )
    );
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'request_id', request_id,
    'request_status', 'accepted',
    'server_time', server_time,
    'operation_results', operation_results
  );
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_pull_impl(
  p_device_id uuid,
  p_domain text,
  p_protocol_version integer,
  p_client_version bigint,
  p_after_cursor bigint,
  p_limit integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  caller_id uuid := private.saker_sync_require_caller();
  server_time timestamp with time zone := pg_catalog.clock_timestamp();
  high_water_cursor bigint;
  retention_floor bigint;
  next_cursor bigint;
  has_more boolean;
  page_records jsonb;
BEGIN
  IF NOT coalesce(
    private.saker_sync_is_uuid_v7(p_device_id),
    false
  ) THEN
    RAISE EXCEPTION 'device_id must be UUIDv7.'
      USING ERRCODE = '22023';
  END IF;
  IF p_domain IS NULL OR p_domain NOT IN ('weight', 'water', 'workouts', 'custom_exercises', 'routines', 'planner', 'nutrition', 'health') THEN
    RAISE EXCEPTION 'domain is unsupported.'
      USING ERRCODE = '22023';
  END IF;
  IF p_protocol_version IS NULL OR p_protocol_version <> 1 THEN
    RAISE EXCEPTION 'protocol_version is unsupported.'
      USING ERRCODE = '22023';
  END IF;
  IF p_client_version IS NULL
    OR p_client_version NOT BETWEEN 1 AND 9007199254740991 THEN
    RAISE EXCEPTION 'client_version is unsupported.'
      USING ERRCODE = '22023';
  END IF;
  IF p_after_cursor IS NULL
    OR p_after_cursor NOT BETWEEN 0 AND 9007199254740991 THEN
    RAISE EXCEPTION 'after_cursor is invalid.'
      USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 OR (p_domain='health' AND p_limit<>1) THEN
    RAISE EXCEPTION 'limit is invalid.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM private.saker_sync_lock_account(caller_id);

  PERFORM private.saker_sync_require_device(
    caller_id,
    p_device_id,
    p_client_version
  );

  IF p_domain='nutrition' THEN
    LOCK TABLE public.food_logs, public.fasting_sessions, public.recipes, public.custom_foods, public.library_favorites, public.nutrition_goal_plans, public.nutrition_checkins, public.nutrition_goal_preferences, public.tdee_excluded_days, public.recipe_ingredients, public.nutrition_goal_targets IN SHARE ROW EXCLUSIVE MODE;
    INSERT INTO public.nutrition_goal_preferences(user_id) VALUES(caller_id) ON CONFLICT(user_id) DO NOTHING;
    SET CONSTRAINTS public.saker_nutrition_capture IMMEDIATE;
    SET CONSTRAINTS public.saker_nutrition_capture DEFERRED;
  END IF;

  INSERT INTO private.sync_streams (user_id, domain)
  VALUES (caller_id, p_domain)
  ON CONFLICT (user_id, domain) DO NOTHING;

  SELECT stream.current_cursor, stream.retention_floor_cursor
  INTO high_water_cursor, retention_floor
  FROM private.sync_streams AS stream
  WHERE stream.user_id = caller_id
    AND stream.domain = p_domain
  FOR UPDATE;

  IF p_after_cursor > high_water_cursor THEN
    RAISE EXCEPTION 'after_cursor is ahead of the server stream.'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO private.sync_checkpoints (
    user_id,
    device_id,
    domain,
    acknowledged_cursor,
    created_at,
    updated_at
  )
  VALUES (
    caller_id,
    p_device_id,
    p_domain,
    p_after_cursor,
    server_time,
    server_time
  )
  ON CONFLICT (user_id, device_id, domain) DO UPDATE
  SET
    acknowledged_cursor = greatest(
      private.sync_checkpoints.acknowledged_cursor,
      EXCLUDED.acknowledged_cursor
    ),
    updated_at = EXCLUDED.updated_at;

  IF p_domain IN ('planner','nutrition','health') OR p_after_cursor < retention_floor THEN
    RETURN private.saker_sync_create_snapshot(
      caller_id,
      p_device_id,
      p_domain,
      server_time
    );
  END IF;

  WITH bounded_changes AS (
    SELECT
      change.cursor,
      change.entity_type,
      change.entity_id,
      change.change_type,
      change.server_version,
      change.record,
      change.changed_at,
      pg_catalog.row_number() OVER (ORDER BY change.cursor) AS page_ordinal
    FROM private.sync_changes AS change
    WHERE change.user_id = caller_id
      AND change.domain = p_domain
      AND change.cursor > p_after_cursor
      AND change.cursor <= high_water_cursor
    ORDER BY change.cursor
    LIMIT p_limit + 1
  )
  SELECT
    coalesce(
      pg_catalog.jsonb_agg(
        (pg_catalog.jsonb_build_object(
          'cursor', page.cursor,
          'entity_type', page.entity_type,
          'entity_id', page.entity_id,
          'change_type', page.change_type,
          'version', page.server_version,
          'changed_at', page.changed_at
        ) || CASE WHEN page.record IS NULL THEN '{}'::jsonb
          ELSE pg_catalog.jsonb_build_object('record', page.record) END)
        ORDER BY page.cursor
      ) FILTER (WHERE page.page_ordinal <= p_limit),
      '[]'::jsonb
    ),
    coalesce(
      pg_catalog.max(page.cursor) FILTER (
        WHERE page.page_ordinal <= p_limit
      ),
      p_after_cursor
    ),
    pg_catalog.count(*) > p_limit
  INTO page_records, next_cursor, has_more
  FROM bounded_changes AS page;

  RETURN pg_catalog.jsonb_build_object(
    'pull_status', 'changes',
    'domain', p_domain,
    'from_cursor', p_after_cursor,
    'next_cursor', next_cursor,
    'has_more', has_more,
    'server_time', server_time,
    'changes', page_records
  );
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_snapshot_impl(p_request jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller_id uuid := private.saker_sync_require_caller();
  v_server_time timestamp with time zone := pg_catalog.clock_timestamp();
  v_device_id uuid;
  v_domain_name text;
  v_protocol_version integer;
  v_client_version bigint;
  v_snapshot_cursor bigint;
  v_plaintext_token text;
  v_requested_limit integer;
  v_supplied_page_token text;
  v_session_row private.sync_snapshot_sessions%ROWTYPE;
  v_start_ordinal bigint := 0;
  v_has_more boolean;
  v_page_records jsonb;
  v_next_token text;
BEGIN
  IF NOT (
    coalesce(private.saker_sync_has_exact_keys(
      p_request,
      ARRAY[
        'device_id',
        'domain',
        'protocol_version',
        'client_version',
        'snapshot_cursor',
        'resync_token',
        'limit'
      ]::text[]
    ), false)
    OR coalesce(private.saker_sync_has_exact_keys(
      p_request,
      ARRAY[
        'device_id',
        'domain',
        'protocol_version',
        'client_version',
        'snapshot_cursor',
        'resync_token',
        'page_token',
        'limit'
      ]::text[]
    ), false)
  ) THEN
    RAISE EXCEPTION 'Snapshot request has an invalid shape.'
      USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_typeof(p_request -> 'device_id') <> 'string'
    OR pg_catalog.jsonb_typeof(p_request -> 'domain') <> 'string'
    OR pg_catalog.jsonb_typeof(p_request -> 'protocol_version') <> 'number'
    OR pg_catalog.jsonb_typeof(p_request -> 'client_version') <> 'number'
    OR pg_catalog.jsonb_typeof(p_request -> 'snapshot_cursor') <> 'number'
    OR pg_catalog.jsonb_typeof(p_request -> 'resync_token') <> 'string'
    OR pg_catalog.jsonb_typeof(p_request -> 'limit') <> 'number'
    OR (
      p_request ? 'page_token'
      AND pg_catalog.jsonb_typeof(p_request -> 'page_token') <> 'string'
    ) THEN
    RAISE EXCEPTION 'Snapshot request fields have invalid JSON types.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT coalesce(
    private.saker_sync_is_uuid_v7_text(p_request ->> 'device_id'),
    false
  )
    OR (p_request ->> 'protocol_version')::numeric <> 1
    OR (p_request ->> 'client_version')::numeric < 1
    OR (p_request ->> 'client_version')::numeric > 9007199254740991
    OR (p_request ->> 'client_version')::numeric <>
      pg_catalog.trunc((p_request ->> 'client_version')::numeric)
    OR (p_request ->> 'snapshot_cursor')::numeric < 0
    OR (p_request ->> 'snapshot_cursor')::numeric > 9007199254740991
    OR (p_request ->> 'snapshot_cursor')::numeric <>
      pg_catalog.trunc((p_request ->> 'snapshot_cursor')::numeric)
    OR (p_request ->> 'limit')::numeric < 1
    OR (p_request ->> 'limit')::numeric > 1000
    OR (p_request ->> 'limit')::numeric <>
      pg_catalog.trunc((p_request ->> 'limit')::numeric) THEN
    RAISE EXCEPTION 'Snapshot request scalar values are invalid.'
      USING ERRCODE = '22023';
  END IF;

  v_device_id := (p_request ->> 'device_id')::uuid;
  v_domain_name := p_request ->> 'domain';
  v_protocol_version := (p_request ->> 'protocol_version')::integer;
  v_client_version := (p_request ->> 'client_version')::bigint;
  v_snapshot_cursor := (p_request ->> 'snapshot_cursor')::bigint;
  v_plaintext_token := p_request ->> 'resync_token';
  v_requested_limit := (p_request ->> 'limit')::integer;
  IF v_domain_name='health' AND v_requested_limit<>1 THEN
    RAISE EXCEPTION 'Health snapshot requires one observation per page.' USING ERRCODE='22023';
  END IF;

  IF v_domain_name NOT IN ('weight', 'water', 'workouts', 'custom_exercises', 'routines', 'planner', 'nutrition', 'health') THEN
    RAISE EXCEPTION 'domain is unsupported.'
      USING ERRCODE = '22023';
  END IF;
  IF v_plaintext_token IS NULL
    OR pg_catalog.char_length(v_plaintext_token) NOT BETWEEN 1 AND 4096
    OR v_plaintext_token ~ '[[:space:][:cntrl:]]' THEN
    RAISE EXCEPTION 'resync_token is invalid.'
      USING ERRCODE = '22023';
  END IF;

  IF p_request ? 'page_token' THEN
    v_supplied_page_token := p_request ->> 'page_token';
    IF pg_catalog.char_length(v_supplied_page_token) NOT BETWEEN 1 AND 4096
      OR v_supplied_page_token ~ '[[:space:][:cntrl:]]' THEN
      RAISE EXCEPTION 'page_token is invalid.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  PERFORM private.saker_sync_lock_account(v_caller_id);

  PERFORM private.saker_sync_require_device(
    v_caller_id,
    v_device_id,
    v_client_version
  );

  SELECT session.*
  INTO v_session_row
  FROM private.sync_snapshot_sessions AS session
  WHERE session.user_id = v_caller_id
    AND session.device_id = v_device_id
    AND session.domain = v_domain_name
    AND session.snapshot_cursor = v_snapshot_cursor
    AND session.token_digest = private.saker_sync_token_digest(
      v_plaintext_token
    )
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The resync token is invalid for this replica.'
      USING ERRCODE = '22023';
  END IF;
  IF v_session_row.expires_at <= v_server_time THEN
    RAISE EXCEPTION 'The resync token has expired.'
      USING ERRCODE = '22023';
  END IF;

  IF v_supplied_page_token IS NOT NULL THEN
    SELECT snapshot_record.ordinal
    INTO v_start_ordinal
    FROM private.sync_snapshot_records AS snapshot_record
    WHERE snapshot_record.session_id = v_session_row.session_id
      AND snapshot_record.page_token = v_supplied_page_token;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'page_token is invalid for this snapshot.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  WITH bounded_records AS (
    SELECT
      snapshot_record.ordinal,
      snapshot_record.page_token,
      snapshot_record.entity_type,
      snapshot_record.entity_id,
      snapshot_record.server_version,
      snapshot_record.changed_at,
      snapshot_record.record,
      pg_catalog.row_number() OVER (
        ORDER BY snapshot_record.ordinal
      ) AS page_ordinal
    FROM private.sync_snapshot_records AS snapshot_record
    WHERE snapshot_record.session_id = v_session_row.session_id
      AND snapshot_record.ordinal > v_start_ordinal
    ORDER BY snapshot_record.ordinal
    LIMIT v_requested_limit + 1
  )
  SELECT
    coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'entity_type', page.entity_type,
          'entity_id', page.entity_id,
          'change_type', 'upsert',
          'version', page.server_version,
          'changed_at', page.changed_at,
          'record', page.record
        ) ORDER BY page.ordinal
      ) FILTER (WHERE page.page_ordinal <= v_requested_limit),
      '[]'::jsonb
    ),
    pg_catalog.count(*) > v_requested_limit,
    (
      pg_catalog.array_agg(
        page.page_token ORDER BY page.ordinal DESC
      ) FILTER (WHERE page.page_ordinal <= v_requested_limit)
    )[1]::text
  INTO v_page_records, v_has_more, v_next_token
  FROM bounded_records AS page;

  IF NOT v_has_more THEN
    UPDATE private.sync_snapshot_sessions AS session
    SET completed_at = coalesce(
      session.completed_at,
      v_server_time
    )
    WHERE session.session_id = v_session_row.session_id;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'domain', v_domain_name,
    'snapshot_cursor', v_snapshot_cursor,
    'has_more', v_has_more,
    'server_time', v_server_time,
    'records', v_page_records
  ) || CASE WHEN v_has_more THEN
    pg_catalog.jsonb_build_object('next_page_token', v_next_token)
    ELSE '{}'::jsonb END;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_create_snapshot(
  p_user_id uuid,
  p_device_id uuid,
  p_domain text,
  p_server_time timestamp with time zone
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  high_water_cursor bigint;
  snapshot_id uuid := pg_catalog.gen_random_uuid();
  plaintext_token text := 'rs1_' || pg_catalog.replace(
    pg_catalog.gen_random_uuid()::text,
    '-',
    ''
  );
  expiry_time timestamp with time zone := p_server_time + interval '15 minutes';
BEGIN
  -- The stream lock prevents a same-account/domain writer from advancing the
  -- cursor while its current live entity projection is materialized.
  SELECT stream.current_cursor
  INTO high_water_cursor
  FROM private.sync_streams AS stream
  WHERE stream.user_id = p_user_id
    AND stream.domain = p_domain
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The sync stream is unavailable.'
      USING ERRCODE = '55000';
  END IF;

  INSERT INTO private.sync_snapshot_sessions (
    session_id,
    user_id,
    device_id,
    domain,
    snapshot_cursor,
    token_digest,
    created_at,
    expires_at
  )
  VALUES (
    snapshot_id,
    p_user_id,
    p_device_id,
    p_domain,
    high_water_cursor,
    private.saker_sync_token_digest(plaintext_token),
    p_server_time,
    expiry_time
  );

  INSERT INTO private.sync_snapshot_records (
    session_id,
    user_id,
    device_id,
    domain,
    ordinal,
    entity_type,
    entity_id,
    server_version,
    changed_at,
    record
  )
  SELECT
    snapshot_id,
    p_user_id,
    p_device_id,
    p_domain,
    pg_catalog.row_number() OVER (ORDER BY entity.entity_type, entity.entity_id),
    entity.entity_type,
    entity.entity_id,
    entity.server_version,
    entity.changed_at,
    entity.record
  FROM private.sync_entities AS entity
  WHERE entity.user_id = p_user_id
    AND (entity.domain = p_domain OR (p_domain = 'planner' AND entity.domain = 'workouts'))
    AND entity.change_type = 'upsert'
  ORDER BY entity.entity_type, entity.entity_id;

  RETURN pg_catalog.jsonb_build_object(
    'pull_status', 'full_resync_required',
    'domain', p_domain,
    'reason_code', CASE WHEN p_domain='planner' THEN 'atomic_planner_snapshot' WHEN p_domain='nutrition' THEN 'atomic_nutrition_snapshot' ELSE 'cursor_expired' END,
    'snapshot_cursor', high_water_cursor,
    'resync_token', plaintext_token,
    'expires_at', expiry_time,
    'server_time', p_server_time
  );
END;
$function$;


-- Canonical health identity survives deletion and owner-qualified alias replay.
ALTER TABLE public.health_activities ADD COLUMN IF NOT EXISTS sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.health_daily_summaries ADD COLUMN IF NOT EXISTS sync_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX health_activity_sync_identity ON public.health_activities(user_id,sync_id);
CREATE UNIQUE INDEX health_summary_sync_identity ON public.health_daily_summaries(user_id,sync_id);
CREATE TABLE private.health_sync_identities (
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 entity_type text NOT NULL CHECK(entity_type IN ('health_activity','health_summary')),
 entity_id uuid NOT NULL,
 legacy_id bigint,
 lookup_key text NOT NULL,
 metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(metadata)='object'),
 PRIMARY KEY(user_id,entity_type,entity_id), UNIQUE(user_id,entity_id),
 UNIQUE(user_id,entity_type,legacy_id), UNIQUE(user_id,entity_type,lookup_key)
);
ALTER TABLE private.health_sync_identities ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.health_sync_identities FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE private.health_sync_aliases (
 user_id uuid NOT NULL,
 entity_id uuid NOT NULL,
 source text NOT NULL,
 alias text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('external','legacy','fit')),
 PRIMARY KEY(user_id,source,kind,alias),
 FOREIGN KEY(user_id,entity_id) REFERENCES private.health_sync_identities(user_id,entity_id) ON DELETE CASCADE
);
CREATE INDEX health_sync_aliases_entity ON private.health_sync_aliases(user_id,entity_id);
CREATE UNIQUE INDEX health_sync_native_alias ON private.health_sync_aliases(user_id,source,alias) WHERE kind<>'fit';
ALTER TABLE private.health_sync_aliases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.health_sync_aliases FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.saker_sync_health_snapshot(p_owner uuid,p_type text,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE data jsonb; meta jsonb; aliases jsonb; legacy bigint;
BEGIN
 SELECT metadata,legacy_id INTO meta,legacy FROM private.health_sync_identities
  WHERE user_id=p_owner AND entity_type=p_type AND entity_id=p_id;
 IF p_type='health_activity' THEN
  SELECT to_jsonb(a)-'summary'-'hr_zone_data'-'manual_overrides'
   ||jsonb_build_object('summary_json',a.summary::text,'hr_zone_data_json',a.hr_zone_data::text,
     'manual_overrides_json',a.manual_overrides::text,
     'stored_external_id',a.external_id,
     'external_id',coalesce(a.external_id,'legacy-health:'||a.id),
     'legacy_external_id',coalesce(meta->>'legacy_external_id','legacy-health:'||a.id))
   INTO data FROM public.health_activities a WHERE user_id=p_owner AND sync_id=p_id;
  IF data IS NOT NULL THEN
   SELECT coalesce(jsonb_agg(jsonb_build_object('alias',alias,'kind',kind) ORDER BY alias,kind),'[]'::jsonb)
     INTO aliases FROM private.health_sync_aliases
     WHERE user_id=p_owner AND entity_id=p_id AND kind<>'fit';
   data:=data||jsonb_build_object('aliases',aliases);
  END IF;
 ELSIF p_type='health_summary' THEN
  SELECT to_jsonb(s) INTO data FROM public.health_daily_summaries s WHERE user_id=p_owner AND sync_id=p_id;
 ELSE RAISE EXCEPTION 'Unknown health entity' USING ERRCODE='22023'; END IF;
 IF data IS NULL THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('sync_id',p_id,'legacy_id',(data->>'id')::bigint,'snapshot',data);
END;
$function$;

CREATE FUNCTION private.saker_sync_capture_health(p_owner uuid,p_type text,p_id uuid,p_force boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE canonical jsonb; prior private.sync_entities%ROWTYPE; version bigint;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_owner) THEN RETURN; END IF;
 INSERT INTO private.sync_streams(user_id,domain) VALUES(p_owner,'health') ON CONFLICT DO NOTHING;
 PERFORM 1 FROM private.sync_streams WHERE user_id=p_owner AND domain='health' FOR UPDATE;
 canonical:=private.saker_sync_health_snapshot(p_owner,p_type,p_id);
 SELECT * INTO prior FROM private.sync_entities WHERE user_id=p_owner AND domain='health' AND entity_id=p_id;
 IF FOUND AND prior.entity_type<>p_type THEN RAISE EXCEPTION 'Health identity collision' USING ERRCODE='23505'; END IF;
 IF NOT p_force AND FOUND AND ((canonical IS NULL AND prior.change_type='delete') OR
    (canonical IS NOT NULL AND prior.change_type='upsert' AND prior.record-'server_version'=canonical)) THEN RETURN; END IF;
 version:=coalesce(prior.server_version,0)+1;
 IF canonical IS NOT NULL THEN canonical:=canonical||jsonb_build_object('server_version',version); END IF;
 PERFORM private.saker_sync_record_change(p_owner,'health',p_type,p_id,version,
   CASE WHEN canonical IS NULL THEN 'delete' ELSE 'upsert' END,canonical,clock_timestamp(),prior.server_version IS NULL);
END;
$function$;

CREATE FUNCTION private.saker_sync_health_identity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN
 IF (NEW.id,NEW.user_id,NEW.sync_id) IS DISTINCT FROM (OLD.id,OLD.user_id,OLD.sync_id) THEN
  RAISE EXCEPTION 'Health ownership and identity are immutable' USING ERRCODE='42501'; END IF;
 IF TG_TABLE_NAME='health_daily_summaries' AND to_jsonb(NEW)->'summary_date' IS DISTINCT FROM to_jsonb(OLD)->'summary_date' THEN
  RAISE EXCEPTION 'Health day identity is immutable' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END;
$function$;

CREATE FUNCTION private.saker_sync_health_register(p_owner uuid,p_type text,p_id uuid,p_legacy bigint,p_snapshot jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE key text; item jsonb; original uuid; v_source text:=coalesce(p_snapshot->>'source','health_connect');
BEGIN
 key:=CASE WHEN p_type='health_summary' THEN p_snapshot->>'summary_date' ELSE p_id::text END;
 INSERT INTO private.health_sync_identities(user_id,entity_type,entity_id,legacy_id,lookup_key,metadata)
 VALUES(p_owner,p_type,p_id,p_legacy,key,jsonb_strip_nulls(jsonb_build_object('legacy_external_id',p_snapshot->>'legacy_external_id')))
 ON CONFLICT(user_id,entity_type,entity_id) DO UPDATE SET
 legacy_id=coalesce(private.health_sync_identities.legacy_id,excluded.legacy_id),
 metadata=private.health_sync_identities.metadata||excluded.metadata;
 IF p_type='health_activity' THEN
  FOR item IN SELECT value FROM jsonb_array_elements(coalesce(p_snapshot->'aliases','[]'::jsonb))
   UNION ALL SELECT jsonb_build_object('alias',coalesce(p_snapshot->>'external_id','legacy-health:'||p_legacy),'kind','external')
    WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(p_snapshot->'aliases','[]'::jsonb)) a
      WHERE a->>'alias'=coalesce(p_snapshot->>'external_id','legacy-health:'||p_legacy))
   UNION ALL SELECT jsonb_build_object('alias',p_snapshot->>'fit_file_hash','kind','fit') WHERE p_snapshot->>'fit_file_hash' IS NOT NULL
  LOOP
   IF item->>'alias' IS NULL THEN CONTINUE; END IF;
   INSERT INTO private.health_sync_aliases(user_id,entity_id,source,alias,kind)
    VALUES(p_owner,p_id,v_source,item->>'alias',item->>'kind') ON CONFLICT DO NOTHING;
   SELECT a.entity_id INTO original FROM private.health_sync_aliases a WHERE a.user_id=p_owner
    AND a.source=v_source AND a.alias=item->>'alias'
    AND ((item->>'kind'='fit' AND a.kind='fit') OR (item->>'kind'<>'fit' AND a.kind<>'fit'));
   IF original IS DISTINCT FROM p_id THEN RAISE EXCEPTION 'Health alias already belongs to another observation' USING ERRCODE='23505'; END IF;
  END LOOP;
 END IF;
END;
$function$;

CREATE FUNCTION private.saker_sync_health_changed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE data jsonb:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
 kind text:=CASE TG_TABLE_NAME WHEN 'health_activities' THEN 'health_activity' ELSE 'health_summary' END;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=(data->>'user_id')::uuid) THEN RETURN NULL; END IF;
 PERFORM private.saker_sync_health_register((data->>'user_id')::uuid,kind,(data->>'sync_id')::uuid,(data->>'id')::bigint,data);
 PERFORM private.saker_sync_capture_health((data->>'user_id')::uuid,kind,(data->>'sync_id')::uuid);
 RETURN NULL;
END;
$function$;
CREATE TRIGGER saker_health_identity BEFORE UPDATE ON public.health_activities FOR EACH ROW EXECUTE FUNCTION private.saker_sync_health_identity();
CREATE TRIGGER saker_health_identity BEFORE UPDATE ON public.health_daily_summaries FOR EACH ROW EXECUTE FUNCTION private.saker_sync_health_identity();
CREATE CONSTRAINT TRIGGER saker_health_capture AFTER INSERT OR UPDATE OR DELETE ON public.health_activities DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_sync_health_changed();
CREATE CONSTRAINT TRIGGER saker_health_capture AFTER INSERT OR UPDATE OR DELETE ON public.health_daily_summaries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_sync_health_changed();

CREATE FUNCTION private.saker_sync_validate_health(p_operation jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE kind text:=p_operation->>'entity_type'; payload jsonb:=p_operation->'payload'; row_data jsonb:=payload->'snapshot';
 fields text[]; field text; value jsonb; item jsonb;
BEGIN
 IF kind NOT IN ('health_activity','health_summary') OR p_operation->>'command' NOT IN ('save_'||kind,'delete_'||kind)
  OR octet_length(payload::text)>8388608 OR p_operation->>'payload_version'<>'1' THEN RAISE EXCEPTION 'Invalid health command' USING ERRCODE='22023'; END IF;
 IF NOT coalesce(private.saker_sync_has_exact_keys(payload,CASE WHEN kind='health_summary' THEN ARRAY['snapshot','observed_fields'] ELSE ARRAY['snapshot'] END),false) THEN
  RAISE EXCEPTION 'Invalid health payload' USING ERRCODE='22023'; END IF;
 fields:=CASE WHEN kind='health_summary' THEN ARRAY['summary_date','steps','resting_hr','sleep_seconds','hrv_rmssd','active_calories','total_calories','source']
  ELSE ARRAY['external_id','stored_external_id','legacy_external_id','activity_type','name','start_time','duration_seconds','distance_m','calories','avg_hr','max_hr','source','fit_file_hash','summary_json','hr_zone_data_json','logged_at','aliases'] END;
 IF NOT coalesce(private.saker_sync_has_exact_keys(row_data,fields),false) THEN RAISE EXCEPTION 'Invalid normalized health fields' USING ERRCODE='22023'; END IF;
 FOR field,value IN SELECT * FROM jsonb_each(row_data) LOOP
  IF field IN ('steps','resting_hr','sleep_seconds','hrv_rmssd','active_calories','total_calories','duration_seconds','distance_m','calories','avg_hr','max_hr') THEN
   IF value='null'::jsonb AND field IN ('avg_hr','max_hr') THEN CONTINUE; END IF;
   IF jsonb_typeof(value)<>'number' OR (value#>>'{}')::numeric<0 OR (value#>>'{}')::numeric>9007199254740991
    OR (field NOT IN ('hrv_rmssd','distance_m') AND ((value#>>'{}')::numeric<>trunc((value#>>'{}')::numeric) OR (value#>>'{}')::numeric>2147483647))
    OR (field IN ('avg_hr','max_hr') AND (value#>>'{}')::numeric<=0) THEN RAISE EXCEPTION 'Invalid health metric' USING ERRCODE='22023'; END IF;
  ELSIF field IN ('summary_json','hr_zone_data_json') THEN
   IF value='null'::jsonb THEN CONTINUE; END IF;
   IF jsonb_typeof(value)<>'string' OR length(value#>>'{}')>1048576 OR jsonb_typeof((value#>>'{}')::jsonb)<>'object' THEN RAISE EXCEPTION 'Invalid health adjunct' USING ERRCODE='22023'; END IF;
  ELSIF field IN ('start_time','logged_at') THEN
   IF field='logged_at' AND value='null'::jsonb THEN CONTINUE; END IF;
   IF jsonb_typeof(value)<>'string' OR NOT coalesce(private.saker_sync_is_offset_timestamp(value#>>'{}'),false) THEN RAISE EXCEPTION 'Invalid health timestamp' USING ERRCODE='22023'; END IF;
  ELSIF field='aliases' THEN
   IF jsonb_typeof(value)<>'array' OR jsonb_array_length(value) NOT BETWEEN 1 AND 4096 THEN RAISE EXCEPTION 'Invalid health aliases' USING ERRCODE='22023'; END IF;
   FOR item IN SELECT v FROM jsonb_array_elements(value) v LOOP
    IF NOT coalesce(private.saker_sync_has_exact_keys(item,ARRAY['alias','kind']),false) OR jsonb_typeof(item->'alias')<>'string'
     OR length(trim(item->>'alias')) NOT BETWEEN 1 AND 512 OR NOT coalesce(item->>'kind' IN ('external','legacy'),false) THEN RAISE EXCEPTION 'Invalid health alias' USING ERRCODE='22023'; END IF;
   END LOOP;
   IF (SELECT count(*)<>count(DISTINCT v->>'alias') FROM jsonb_array_elements(value) v) OR
      NOT EXISTS(SELECT 1 FROM jsonb_array_elements(value) v WHERE v->>'alias'=row_data->>'external_id') THEN RAISE EXCEPTION 'Missing or repeated health identity' USING ERRCODE='22023'; END IF;
  ELSIF field='summary_date' THEN
   IF jsonb_typeof(value)<>'string' OR value#>>'{}' !~ '^\d{4}-\d{2}-\d{2}$' OR to_char((value#>>'{}')::date,'YYYY-MM-DD')<>value#>>'{}' THEN RAISE EXCEPTION 'Invalid health civil day' USING ERRCODE='22023'; END IF;
  ELSE
   IF value='null'::jsonb AND field IN ('stored_external_id','fit_file_hash') THEN CONTINUE; END IF;
   IF jsonb_typeof(value)<>'string' OR length(value#>>'{}')>(CASE WHEN field='name' THEN 16384 ELSE 512 END)
    OR (field<>'name' AND length(trim(value#>>'{}'))=0) THEN RAISE EXCEPTION 'Invalid health text' USING ERRCODE='22023'; END IF;
  END IF;
 END LOOP;
 IF kind='health_summary' THEN
  value:=payload->'observed_fields';
  IF jsonb_typeof(value)<>'array' OR jsonb_array_length(value) NOT BETWEEN 1 AND 6 OR
    EXISTS(SELECT 1 FROM jsonb_array_elements(value) v WHERE jsonb_typeof(v)<>'string' OR NOT coalesce(v#>>'{}' IN ('steps','resting_hr','sleep_seconds','hrv_rmssd','active_calories','total_calories'),false)) OR
    (SELECT count(*)<>count(DISTINCT v) FROM jsonb_array_elements_text(value) v) THEN RAISE EXCEPTION 'Invalid observed health fields' USING ERRCODE='22023'; END IF;
 END IF;
END;
$function$;
-- Resolve native observations within the authenticated owner only. Alias rows
-- survive public deletion, so replay cannot resurrect a deleted observation.
CREATE FUNCTION private.saker_sync_resolve_health(p_owner uuid,p_type text,p_requested uuid,p_snapshot jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE candidates uuid[]; result uuid;
BEGIN
 IF p_type='health_summary' THEN
  SELECT array_agg(DISTINCT entity_id) INTO candidates FROM private.health_sync_identities
   WHERE user_id=p_owner AND entity_type=p_type AND (entity_id=p_requested OR lookup_key=p_snapshot->>'summary_date');
 ELSE
  SELECT array_agg(DISTINCT candidate) INTO candidates FROM (
   SELECT entity_id AS candidate FROM private.health_sync_identities WHERE user_id=p_owner AND entity_type=p_type AND entity_id=p_requested
   UNION SELECT a.entity_id FROM private.health_sync_aliases a WHERE a.user_id=p_owner AND a.source=p_snapshot->>'source'
    AND ((a.kind='fit' AND a.alias=p_snapshot->>'fit_file_hash') OR (a.kind<>'fit' AND EXISTS(
     SELECT 1 FROM jsonb_array_elements(p_snapshot->'aliases') x WHERE x->>'alias'=a.alias)))
  ) matched;
 END IF;
 IF cardinality(candidates)>1 THEN RAISE EXCEPTION 'Health aliases identify competing observations' USING ERRCODE='P5501'; END IF;
 result:=coalesce(candidates[1],p_requested);
 IF EXISTS(SELECT 1 FROM private.health_sync_identities WHERE user_id=p_owner AND entity_id=result AND entity_type<>p_type) THEN
  RAISE EXCEPTION 'Health entity identity collision' USING ERRCODE='P5501'; END IF;
 RETURN result;
END;
$function$;

CREATE FUNCTION private.saker_sync_health_observation_matches(p_type text,p_payload jsonb,p_current jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $function$
DECLARE field text; desired jsonb:=p_payload->'snapshot'; actual jsonb:=p_current->'snapshot';
BEGIN
 IF actual IS NULL THEN RETURN false; END IF;
 IF p_type='health_summary' THEN
  IF desired->'summary_date' IS DISTINCT FROM actual->'summary_date' THEN RETURN false; END IF;
  FOR field IN SELECT jsonb_array_elements_text(p_payload->'observed_fields') LOOP
   IF desired->field IS DISTINCT FROM actual->field THEN RETURN false; END IF;
  END LOOP;
 ELSE
  FOREACH field IN ARRAY ARRAY['activity_type','name','duration_seconds','distance_m','calories','source'] LOOP
   IF desired->field IS DISTINCT FROM actual->field THEN RETURN false; END IF;
  END LOOP;
  IF (desired->>'start_time')::timestamptz IS DISTINCT FROM (actual->>'start_time')::timestamptz THEN RETURN false; END IF;
  FOREACH field IN ARRAY ARRAY['avg_hr','max_hr','fit_file_hash'] LOOP
   IF desired->field<>'null'::jsonb AND desired->field IS DISTINCT FROM actual->field THEN RETURN false; END IF;
  END LOOP;
  FOREACH field IN ARRAY ARRAY['summary_json','hr_zone_data_json'] LOOP
   IF desired->field<>'null'::jsonb AND (desired->>field)::jsonb IS DISTINCT FROM (actual->>field)::jsonb THEN RETURN false; END IF;
  END LOOP;
 END IF;
 RETURN true;
END;
$function$;

CREATE FUNCTION private.saker_sync_write_health(p_owner uuid,p_type text,p_id uuid,p_command text,p_payload jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE s jsonb:=p_payload->'snapshot'; legacy bigint; fields jsonb:=p_payload->'observed_fields';
BEGIN
 IF p_command='delete_health_activity' THEN
  DELETE FROM public.health_activities WHERE user_id=p_owner AND sync_id=p_id;
  RETURN;
 ELSIF p_command='delete_health_summary' THEN
  DELETE FROM public.health_daily_summaries WHERE user_id=p_owner AND sync_id=p_id;
  RETURN;
 ELSIF p_type='health_activity' THEN
  INSERT INTO public.health_activities(user_id,sync_id,external_id,activity_type,name,start_time,duration_seconds,distance_m,calories,avg_hr,max_hr,source,fit_file_hash,summary,hr_zone_data,logged_at)
  VALUES(p_owner,p_id,s->>'stored_external_id',s->>'activity_type',s->>'name',(s->>'start_time')::timestamptz,
   (s->>'duration_seconds')::integer,(s->>'distance_m')::double precision,(s->>'calories')::integer,
   (s->>'avg_hr')::integer,(s->>'max_hr')::integer,s->>'source',s->>'fit_file_hash',
   coalesce((s->>'summary_json')::jsonb,'{}'::jsonb),(s->>'hr_zone_data_json')::jsonb,(s->>'logged_at')::timestamptz)
  ON CONFLICT(user_id,sync_id) DO UPDATE SET
   activity_type=excluded.activity_type,name=excluded.name,start_time=excluded.start_time,
   duration_seconds=excluded.duration_seconds,distance_m=excluded.distance_m,calories=excluded.calories,
   avg_hr=coalesce(excluded.avg_hr,public.health_activities.avg_hr),max_hr=coalesce(excluded.max_hr,public.health_activities.max_hr),
   source=excluded.source,fit_file_hash=coalesce(excluded.fit_file_hash,public.health_activities.fit_file_hash),
   summary=coalesce((s->>'summary_json')::jsonb,public.health_activities.summary),
   hr_zone_data=coalesce(excluded.hr_zone_data,public.health_activities.hr_zone_data),
   logged_at=coalesce(excluded.logged_at,public.health_activities.logged_at)
  RETURNING id INTO legacy;
 ELSE
  INSERT INTO public.health_daily_summaries(user_id,sync_id,summary_date,steps,resting_hr,sleep_seconds,hrv_rmssd,active_calories,total_calories,source)
  VALUES(p_owner,p_id,(s->>'summary_date')::date,
   CASE WHEN fields ? 'steps' THEN (s->>'steps')::integer ELSE 0 END,
   CASE WHEN fields ? 'resting_hr' THEN (s->>'resting_hr')::integer ELSE 0 END,
   CASE WHEN fields ? 'sleep_seconds' THEN (s->>'sleep_seconds')::integer ELSE 0 END,
   CASE WHEN fields ? 'hrv_rmssd' THEN (s->>'hrv_rmssd')::double precision ELSE 0 END,
   CASE WHEN fields ? 'active_calories' THEN (s->>'active_calories')::integer ELSE 0 END,
   CASE WHEN fields ? 'total_calories' THEN (s->>'total_calories')::integer ELSE 0 END,s->>'source')
  ON CONFLICT(user_id,sync_id) DO UPDATE SET
   steps=CASE WHEN fields ? 'steps' THEN excluded.steps ELSE public.health_daily_summaries.steps END,
   resting_hr=CASE WHEN fields ? 'resting_hr' THEN excluded.resting_hr ELSE public.health_daily_summaries.resting_hr END,
   sleep_seconds=CASE WHEN fields ? 'sleep_seconds' THEN excluded.sleep_seconds ELSE public.health_daily_summaries.sleep_seconds END,
   hrv_rmssd=CASE WHEN fields ? 'hrv_rmssd' THEN excluded.hrv_rmssd ELSE public.health_daily_summaries.hrv_rmssd END,
   active_calories=CASE WHEN fields ? 'active_calories' THEN excluded.active_calories ELSE public.health_daily_summaries.active_calories END,
   total_calories=CASE WHEN fields ? 'total_calories' THEN excluded.total_calories ELSE public.health_daily_summaries.total_calories END,
   source=excluded.source
  RETURNING id INTO legacy;
 END IF;
 PERFORM private.saker_sync_health_register(p_owner,p_type,p_id,legacy,s);
END;
$function$;

-- Legacy deletion and sync deletion both reopen the linked plan atomically.
CREATE FUNCTION private.saker_sync_health_unlink_plan()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN
 UPDATE public.planned_workouts SET completed_health_activity_id=NULL,is_completed=false
  WHERE user_id=OLD.user_id AND completed_health_activity_id=OLD.id;
 RETURN OLD;
END;
$function$;
CREATE TRIGGER saker_health_unlink_plan BEFORE DELETE ON public.health_activities
 FOR EACH ROW EXECUTE FUNCTION private.saker_sync_health_unlink_plan();

ALTER FUNCTION private.saker_sync_apply_operation(uuid,uuid,bigint,jsonb,timestamptz) RENAME TO saker_sync_apply_nutrition_and_previous_operation;
CREATE FUNCTION private.saker_sync_apply_operation(p_user_id uuid,p_request_id uuid,p_client_version bigint,p_operation jsonb,p_server_time timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE op uuid:=(p_operation->>'operation_id')::uuid; device uuid:=(p_operation->>'device_id')::uuid;
 entity uuid:=(p_operation->>'entity_id')::uuid; canonical uuid; kind text:=p_operation->>'entity_type'; command text:=p_operation->>'command';
 base bigint:=(p_operation->>'base_version')::bigint; digest bytea:=private.saker_sync_token_digest(p_operation::text);
 prior private.sync_receipts%ROWTYPE; current_entity private.sync_entities%ROWTYPE; effect jsonb; result jsonb;
 created timestamptz:=(p_operation->>'created_at')::timestamptz; conflict boolean:=false; observation boolean:=false;
BEGIN
 IF kind NOT IN ('health_activity','health_summary') THEN
  RETURN private.saker_sync_apply_nutrition_and_previous_operation(p_user_id,p_request_id,p_client_version,p_operation,p_server_time);
 END IF;
 IF p_user_id IS DISTINCT FROM private.saker_sync_require_caller() THEN RAISE EXCEPTION 'Health caller mismatch' USING ERRCODE='42501'; END IF;
 PERFORM private.saker_sync_require_device(p_user_id,device,p_client_version);
 PERFORM private.saker_sync_validate_health(p_operation);
 SELECT * INTO prior FROM private.sync_receipts WHERE user_id=p_user_id AND operation_id=op FOR UPDATE;
 IF FOUND THEN
  IF prior.request_digest<>digest THEN RETURN private.saker_sync_rejected_result(op,'operation_id_reused','The operation ID was already used for different input.'); END IF;
  IF prior.operation_result->>'operation_status'='applied' THEN RETURN prior.operation_result||jsonb_build_object('operation_status','duplicate'); END IF;
  RETURN prior.operation_result;
 END IF;
 IF created>p_server_time+interval '5 minutes' THEN result:=private.saker_sync_rejected_result(op,'operation_created_in_future','The operation timestamp is too far in the future.');
 ELSIF created<p_server_time-interval '365 days' THEN result:=private.saker_sync_rejected_result(op,'operation_receipt_expired','The operation is outside the idempotency-retention window.'); END IF;
 IF result IS NULL THEN
  BEGIN canonical:=private.saker_sync_resolve_health(p_user_id,kind,entity,p_operation->'payload'->'snapshot');
  EXCEPTION WHEN SQLSTATE 'P5501' THEN result:=private.saker_sync_rejected_result(op,'health_identity_conflict','Native aliases identify competing observations; review the health history.'); END;
 END IF;
 IF result IS NULL THEN
  SELECT * INTO current_entity FROM private.sync_entities WHERE user_id=p_user_id AND domain='health' AND entity_type=kind AND entity_id=canonical;
  observation:=base=0 AND command='save_'||kind AND current_entity.change_type='upsert'
   AND private.saker_sync_health_observation_matches(kind,p_operation->'payload',current_entity.record);
  conflict:=CASE WHEN current_entity.server_version IS NULL THEN base<>0 OR command<>'save_'||kind OR NOT private.saker_sync_is_uuid_v7(canonical)
   ELSE NOT coalesce(observation,false) AND (current_entity.server_version<>base OR current_entity.change_type='delete' OR canonical<>entity) END;
  IF NOT conflict THEN
   BEGIN
    PERFORM private.saker_sync_write_health(p_user_id,kind,canonical,command,p_operation->'payload');
    SET CONSTRAINTS public.saker_health_capture IMMEDIATE;
    SET CONSTRAINTS public.saker_health_capture DEFERRED;
    PERFORM private.saker_sync_capture_health(p_user_id,kind,canonical,
     NOT coalesce(observation,false) AND (SELECT server_version=base FROM private.sync_entities
      WHERE user_id=p_user_id AND domain='health' AND entity_type=kind AND entity_id=canonical));
   EXCEPTION WHEN unique_violation OR SQLSTATE 'P5501' THEN
    result:=private.saker_sync_rejected_result(op,'health_identity_conflict','Native identity changed; review the health history.');
   END;
  END IF;
  IF result IS NULL THEN
   SELECT * INTO current_entity FROM private.sync_entities WHERE user_id=p_user_id AND domain='health' AND entity_type=kind AND entity_id=canonical;
   IF current_entity.server_version IS NULL THEN
    result:=private.saker_sync_rejected_result(op,'health_identity_missing','The original health record is unavailable; review the retained local history.');
   ELSE
    effect:=jsonb_build_object('entity_type',kind,'entity_id',canonical,'version',current_entity.server_version,
     'changed_at',current_entity.changed_at,'change_type',current_entity.change_type)
     ||CASE WHEN current_entity.record IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('record',current_entity.record) END;
    IF conflict THEN
     result:=private.saker_sync_conflict_result(p_user_id,op,'health',kind,canonical,base);
     result:=jsonb_set(result,'{conflict,entity_id}',to_jsonb(entity));
    ELSE result:=jsonb_build_object('operation_id',op,'operation_status','applied','server_version',current_entity.server_version,
     'server_record',coalesce(current_entity.record,'{}'::jsonb)); END IF;
    result:=result||jsonb_build_object('operation_effects',jsonb_build_array(effect));
   END IF;
  END IF;
 END IF;
 PERFORM private.saker_sync_store_receipt(p_user_id,op,device,p_request_id,digest,'health',kind,entity,command,result,p_server_time);
 RETURN result;
END;
$function$;

DO $seed$
DECLARE item record;
BEGIN
 FOR item IN
  SELECT user_id,'health_activity'::text AS kind,sync_id,id AS legacy,to_jsonb(a) AS snapshot FROM public.health_activities a
  UNION ALL SELECT user_id,'health_summary',sync_id,id,to_jsonb(s) FROM public.health_daily_summaries s
  ORDER BY user_id,kind,legacy
 LOOP
  PERFORM private.saker_sync_health_register(item.user_id,item.kind,item.sync_id,item.legacy,item.snapshot);
  PERFORM private.saker_sync_capture_health(item.user_id,item.kind,item.sync_id);
 END LOOP;
END;
$seed$;
REVOKE ALL ON FUNCTION private.saker_sync_health_snapshot(uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_capture_health(uuid,text,uuid,boolean) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_health_identity() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_health_register(uuid,text,uuid,bigint,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_health_changed() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_validate_health(jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_resolve_health(uuid,text,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_health_observation_matches(text,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_write_health(uuid,text,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_health_unlink_plan() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_apply_operation(uuid,uuid,bigint,jsonb,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
