-- Private nutrition compound delivery. Local admission only.
-- Existing RLS, caller validation and legacy IDs remain authoritative.
BEGIN;
-- The domain and entity allowlists below are the union of the self-host lineage and the
-- released line's names, so a database that already holds rows written by the released
-- capture layer still accepts this migration; the self-host implementation only writes
-- the self-host names.
ALTER TABLE private.sync_streams DROP CONSTRAINT sync_streams_domain_check;
ALTER TABLE private.sync_streams ADD CONSTRAINT sync_streams_domain_check CHECK (domain IN ('weight','water','workouts','custom_exercises','routines','planner','nutrition','workout'));

ALTER TABLE private.sync_checkpoints DROP CONSTRAINT sync_checkpoints_domain_check;
ALTER TABLE private.sync_checkpoints ADD CONSTRAINT sync_checkpoints_domain_check CHECK (domain IN ('weight','water','workouts','custom_exercises','routines','planner','nutrition','workout'));

ALTER TABLE private.sync_snapshot_sessions DROP CONSTRAINT sync_snapshot_sessions_domain_check;
ALTER TABLE private.sync_snapshot_sessions ADD CONSTRAINT sync_snapshot_sessions_domain_check CHECK (domain IN ('weight','water','workouts','custom_exercises','routines','planner','nutrition','workout'));

ALTER TABLE private.sync_entities DROP CONSTRAINT sync_entities_domain_type_check;
ALTER TABLE private.sync_entities ADD CONSTRAINT sync_entities_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout') OR (domain='custom_exercises' AND entity_type='custom_exercise') OR (domain='routines' AND entity_type='routine') OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session') OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));

ALTER TABLE private.sync_changes DROP CONSTRAINT sync_changes_domain_type_check;
ALTER TABLE private.sync_changes ADD CONSTRAINT sync_changes_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout') OR (domain='custom_exercises' AND entity_type='custom_exercise') OR (domain='routines' AND entity_type='routine') OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session') OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));

ALTER TABLE private.sync_receipts DROP CONSTRAINT sync_receipts_domain_type_check;
ALTER TABLE private.sync_receipts ADD CONSTRAINT sync_receipts_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout') OR (domain='custom_exercises' AND entity_type='custom_exercise') OR (domain='routines' AND entity_type='routine') OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session') OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));

ALTER TABLE private.sync_snapshot_records DROP CONSTRAINT sync_snapshot_records_domain_type_check;
ALTER TABLE private.sync_snapshot_records ADD CONSTRAINT sync_snapshot_records_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout') OR (domain='custom_exercises' AND entity_type='custom_exercise') OR (domain='routines' AND entity_type='routine') OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session','workout') OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));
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
  IF p_domain NOT IN ('weight', 'water', 'workouts', 'custom_exercises', 'routines', 'planner', 'nutrition', 'workout') THEN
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
    WHERE item ->> 'entity_type' NOT IN ('weight_entry', 'water_entry', 'workout', 'custom_exercise', 'routine', 'training_program', 'planned_workout', 'planned_recovery', 'recovery_session', 'food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')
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
    WHERE item ->> 'entity_type' IN ('custom_exercise','routine','workout','training_program','planned_workout','planned_recovery','recovery_session')) THEN
    LOCK TABLE public.user_exercises IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' = 'routine') THEN
    LOCK TABLE public.routines, public.routine_exercises, public.routine_sets IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' IN ('workout','training_program','planned_workout','planned_recovery','recovery_session')) THEN
    LOCK TABLE public.training_programs, public.planned_workouts,
      public.planned_workout_exercises, public.planned_workout_sets,
      public.planned_workout_steps, public.planned_recovery_sessions,
      public.recovery_sessions, public.health_activities IN SHARE ROW EXCLUSIVE MODE;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' IN ('workout','training_program','planned_workout','planned_recovery','recovery_session')) THEN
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
  FOR lock_domain IN
    SELECT requested.domain
    FROM (
      SELECT DISTINCT CASE item ->> 'entity_type'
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
  IF p_domain IS NULL OR p_domain NOT IN ('weight', 'water', 'workouts', 'custom_exercises', 'routines', 'planner', 'nutrition') THEN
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
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 THEN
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

  IF p_domain IN ('planner','nutrition') OR p_after_cursor < retention_floor THEN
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

  IF v_domain_name NOT IN ('weight', 'water', 'workouts', 'custom_exercises', 'routines', 'planner', 'nutrition') THEN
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


-- Private payloads retain fields absent from legacy tables and deleted identities.
-- They are never exposed through Data API or federation.
CREATE TABLE private.nutrition_sync_payloads (
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 entity_type text NOT NULL,
 entity_id uuid NOT NULL,
 legacy_id text NOT NULL,
 payload jsonb NOT NULL DEFAULT '{}'::jsonb,
 PRIMARY KEY(user_id,entity_type,entity_id),
 UNIQUE(user_id,entity_type,legacy_id)
);
ALTER TABLE private.nutrition_sync_payloads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.nutrition_sync_payloads FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE private.nutrition_device_identities (
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 provider text NOT NULL CHECK(provider IN ('health_connect','apple_health')),
 origin text NOT NULL CHECK(length(origin) BETWEEN 1 AND 512),
 record_id text NOT NULL CHECK(length(record_id) BETWEEN 1 AND 512),
 food_id uuid NOT NULL,
 provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
 PRIMARY KEY(user_id,provider,origin,record_id),
 UNIQUE(user_id,food_id)
);
ALTER TABLE private.nutrition_device_identities ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.nutrition_device_identities FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE public.food_logs ADD COLUMN IF NOT EXISTS sync_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX food_logs_owner_sync_id ON public.food_logs(user_id,sync_id);
ALTER TABLE public.recipes ADD COLUMN IF NOT EXISTS sync_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX recipes_owner_sync_id ON public.recipes(user_id,sync_id);
ALTER TABLE public.custom_foods ADD COLUMN IF NOT EXISTS sync_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX custom_foods_owner_sync_id ON public.custom_foods(user_id,sync_id);
ALTER TABLE public.library_favorites ADD COLUMN IF NOT EXISTS sync_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX library_favorites_owner_sync_id ON public.library_favorites(user_id,sync_id);
ALTER TABLE public.nutrition_goal_plans ADD COLUMN IF NOT EXISTS sync_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX nutrition_goal_plans_owner_sync_id ON public.nutrition_goal_plans(user_id,sync_id);
ALTER TABLE public.nutrition_checkins ADD COLUMN IF NOT EXISTS sync_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX nutrition_checkins_owner_sync_id ON public.nutrition_checkins(user_id,sync_id);
ALTER TABLE public.nutrition_goal_preferences ADD COLUMN IF NOT EXISTS sync_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX nutrition_goal_preferences_owner_sync_id ON public.nutrition_goal_preferences(user_id,sync_id);
ALTER TABLE public.tdee_excluded_days ADD COLUMN IF NOT EXISTS sync_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX tdee_excluded_days_owner_sync_id ON public.tdee_excluded_days(user_id,sync_id);
ALTER TABLE public.recipe_ingredients ADD COLUMN IF NOT EXISTS sync_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX recipe_ingredients_parent_sync_id ON public.recipe_ingredients(recipe_id,sync_id);
ALTER TABLE public.nutrition_goal_targets ADD COLUMN IF NOT EXISTS sync_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX nutrition_goal_targets_parent_sync_id ON public.nutrition_goal_targets(plan_id,sync_id);

CREATE FUNCTION private.saker_sync_nutrition_table(p_type text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $function$
BEGIN
 CASE p_type
 WHEN 'food_log' THEN RETURN 'food_logs';
 WHEN 'fasting_session' THEN RETURN 'fasting_sessions';
 WHEN 'recipe' THEN RETURN 'recipes';
 WHEN 'custom_food' THEN RETURN 'custom_foods';
 WHEN 'library_favorite' THEN RETURN 'library_favorites';
 WHEN 'nutrition_goal' THEN RETURN 'nutrition_goal_plans';
 WHEN 'nutrition_checkin' THEN RETURN 'nutrition_checkins';
 WHEN 'nutrition_preferences' THEN RETURN 'nutrition_goal_preferences';
 WHEN 'tdee_day_decision' THEN RETURN 'tdee_excluded_days';
 ELSE RAISE EXCEPTION 'Unsupported nutrition entity' USING ERRCODE='22023';
 END CASE;
END;
$function$;

CREATE FUNCTION private.saker_sync_nutrition_snapshot(p_owner uuid,p_type text,p_legacy text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE row_data jsonb; extra jsonb; refs jsonb:='{}'::jsonb; children jsonb;
 table_name text:=private.saker_sync_nutrition_table(p_type); identity uuid; native jsonb;
BEGIN
 EXECUTE format('SELECT to_jsonb(r) FROM public.%I r WHERE r.user_id=$1 AND %s',table_name,
  CASE WHEN p_type='nutrition_preferences' THEN 'r.user_id=$2::uuid'
       WHEN p_type='fasting_session' THEN 'r.id=$2::uuid' ELSE 'r.id=$2::bigint' END)
 INTO row_data USING p_owner,p_legacy;
 IF row_data IS NULL THEN RETURN NULL; END IF;
 identity:=CASE WHEN p_type='fasting_session' THEN (row_data->>'id')::uuid ELSE (row_data->>'sync_id')::uuid END;
 SELECT payload INTO extra FROM private.nutrition_sync_payloads WHERE user_id=p_owner AND entity_type=p_type AND entity_id=identity;
 IF p_type='food_log' THEN
  refs:=jsonb_build_object('custom_food_id',(SELECT sync_id FROM public.custom_foods WHERE user_id=p_owner AND id=(row_data->>'custom_food_id')::bigint));
  SELECT jsonb_build_object('provider',provider,'origin',origin,'record_id',record_id,'provenance',provenance)
   INTO native FROM private.nutrition_device_identities WHERE user_id=p_owner AND food_id=identity;
 ELSIF p_type='fasting_session' THEN
  refs:=jsonb_build_object('ended_by_food_log_id',(SELECT sync_id FROM public.food_logs WHERE user_id=p_owner AND id=(row_data->>'ended_by_food_log_id')::bigint));
 ELSIF p_type='library_favorite' THEN
  refs:=jsonb_build_object('recipe_id',(SELECT sync_id FROM public.recipes WHERE user_id=p_owner AND id=(row_data->>'recipe_id')::bigint),
   'custom_food_id',(SELECT sync_id FROM public.custom_foods WHERE user_id=p_owner AND id=(row_data->>'custom_food_id')::bigint));
 ELSIF p_type='nutrition_checkin' THEN
  refs:=jsonb_build_object('plan_id',(SELECT sync_id FROM public.nutrition_goal_plans WHERE user_id=p_owner AND id=(row_data->>'plan_id')::bigint));
 ELSIF p_type='recipe' THEN
  SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.sort_order,c.id),'[]'::jsonb) INTO children FROM public.recipe_ingredients c WHERE c.recipe_id=p_legacy::bigint;
  row_data:=row_data||jsonb_build_object('ingredients',children);
 ELSIF p_type='nutrition_goal' THEN
  SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.day_index,c.id),'[]'::jsonb) INTO children FROM public.nutrition_goal_targets c WHERE c.plan_id=p_legacy::bigint AND c.user_id=p_owner;
  row_data:=row_data||jsonb_build_object('targets',children);
 ELSIF p_type='nutrition_preferences' THEN
  SELECT coalesce(jsonb_object_agg(key,value),'{}'::jsonb) INTO row_data FROM jsonb_each(row_data) WHERE key NOT LIKE 'latest_tdee_%';
 END IF;
 RETURN jsonb_build_object('sync_id',identity,'legacy_id',CASE WHEN p_type IN ('nutrition_preferences','fasting_session') THEN to_jsonb(p_legacy) ELSE to_jsonb(p_legacy::bigint) END,
  'snapshot',coalesce(extra,'{}'::jsonb)||row_data,'references',refs)
  ||CASE WHEN native IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('device_identity',native) END;
END;
$function$;
CREATE FUNCTION private.saker_sync_capture_nutrition(p_owner uuid,p_type text,p_sync uuid,p_legacy text,p_force boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE canonical jsonb; prior private.sync_entities%ROWTYPE; version bigint; kind text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_owner) THEN RETURN; END IF;
 INSERT INTO private.sync_streams(user_id,domain) VALUES(p_owner,'nutrition') ON CONFLICT DO NOTHING;
 PERFORM 1 FROM private.sync_streams WHERE user_id=p_owner AND domain='nutrition' FOR UPDATE;
 canonical:=private.saker_sync_nutrition_snapshot(p_owner,p_type,p_legacy);
 SELECT * INTO prior FROM private.sync_entities WHERE user_id=p_owner AND domain='nutrition' AND entity_id=p_sync;
 IF FOUND AND prior.entity_type<>p_type THEN RAISE EXCEPTION 'Nutrition identity collision' USING ERRCODE='23505'; END IF;
 IF NOT p_force AND FOUND AND ((canonical IS NULL AND prior.change_type='delete') OR (canonical IS NOT NULL AND prior.change_type='upsert' AND prior.record-'server_version'=canonical)) THEN RETURN; END IF;
 INSERT INTO private.nutrition_sync_payloads(user_id,entity_type,entity_id,legacy_id) VALUES(p_owner,p_type,p_sync,p_legacy) ON CONFLICT(user_id,entity_type,entity_id) DO NOTHING;
 version:=coalesce(prior.server_version,0)+1;
 kind:=CASE WHEN canonical IS NULL THEN 'delete' ELSE 'upsert' END;
 IF canonical IS NOT NULL THEN canonical:=canonical||jsonb_build_object('server_version',version); END IF;
 PERFORM private.saker_sync_record_change(p_owner,'nutrition',p_type,p_sync,version,kind,canonical,clock_timestamp(),prior.server_version IS NULL);
END;
$function$;
CREATE FUNCTION private.saker_sync_nutrition_identity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN
 IF to_jsonb(NEW)->'id' IS DISTINCT FROM to_jsonb(OLD)->'id'
 OR to_jsonb(NEW)->'user_id' IS DISTINCT FROM to_jsonb(OLD)->'user_id'
 OR to_jsonb(NEW)->'sync_id' IS DISTINCT FROM to_jsonb(OLD)->'sync_id'
 OR to_jsonb(NEW)->'recipe_id' IS DISTINCT FROM to_jsonb(OLD)->'recipe_id' AND TG_TABLE_NAME='recipe_ingredients'
 OR to_jsonb(NEW)->'plan_id' IS DISTINCT FROM to_jsonb(OLD)->'plan_id' AND TG_TABLE_NAME='nutrition_goal_targets' THEN
  RAISE EXCEPTION 'Nutrition ownership and sync identity are immutable' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END;
$function$;
CREATE FUNCTION private.saker_sync_nutrition_changed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE data jsonb; states jsonb; owner uuid; identity uuid; legacy text; kind text;
BEGIN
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
CREATE TRIGGER saker_nutrition_identity BEFORE UPDATE ON public.food_logs FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_identity();
CREATE CONSTRAINT TRIGGER saker_nutrition_capture AFTER INSERT OR UPDATE OR DELETE ON public.food_logs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_changed();
CREATE TRIGGER saker_nutrition_identity BEFORE UPDATE ON public.fasting_sessions FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_identity();
CREATE CONSTRAINT TRIGGER saker_nutrition_capture AFTER INSERT OR UPDATE OR DELETE ON public.fasting_sessions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_changed();
CREATE TRIGGER saker_nutrition_identity BEFORE UPDATE ON public.recipes FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_identity();
CREATE CONSTRAINT TRIGGER saker_nutrition_capture AFTER INSERT OR UPDATE OR DELETE ON public.recipes DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_changed();
CREATE TRIGGER saker_nutrition_identity BEFORE UPDATE ON public.custom_foods FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_identity();
CREATE CONSTRAINT TRIGGER saker_nutrition_capture AFTER INSERT OR UPDATE OR DELETE ON public.custom_foods DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_changed();
CREATE TRIGGER saker_nutrition_identity BEFORE UPDATE ON public.library_favorites FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_identity();
CREATE CONSTRAINT TRIGGER saker_nutrition_capture AFTER INSERT OR UPDATE OR DELETE ON public.library_favorites DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_changed();
CREATE TRIGGER saker_nutrition_identity BEFORE UPDATE ON public.nutrition_goal_plans FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_identity();
CREATE CONSTRAINT TRIGGER saker_nutrition_capture AFTER INSERT OR UPDATE OR DELETE ON public.nutrition_goal_plans DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_changed();
CREATE TRIGGER saker_nutrition_identity BEFORE UPDATE ON public.nutrition_checkins FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_identity();
CREATE CONSTRAINT TRIGGER saker_nutrition_capture AFTER INSERT OR UPDATE OR DELETE ON public.nutrition_checkins DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_changed();
CREATE TRIGGER saker_nutrition_identity BEFORE UPDATE ON public.nutrition_goal_preferences FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_identity();
CREATE CONSTRAINT TRIGGER saker_nutrition_capture AFTER INSERT OR UPDATE OR DELETE ON public.nutrition_goal_preferences DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_changed();
CREATE TRIGGER saker_nutrition_identity BEFORE UPDATE ON public.tdee_excluded_days FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_identity();
CREATE CONSTRAINT TRIGGER saker_nutrition_capture AFTER INSERT OR UPDATE OR DELETE ON public.tdee_excluded_days DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_changed();
CREATE TRIGGER saker_nutrition_identity BEFORE UPDATE ON public.recipe_ingredients FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_identity();
CREATE CONSTRAINT TRIGGER saker_nutrition_capture AFTER INSERT OR UPDATE OR DELETE ON public.recipe_ingredients DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_changed();
CREATE TRIGGER saker_nutrition_identity BEFORE UPDATE ON public.nutrition_goal_targets FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_identity();
CREATE CONSTRAINT TRIGGER saker_nutrition_capture AFTER INSERT OR UPDATE OR DELETE ON public.nutrition_goal_targets DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_sync_nutrition_changed();


CREATE FUNCTION private.saker_sync_nutrition_row(p_type text,p_value jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE specs jsonb:='{"food_log":{"id":"uuid","custom_food_id":"uuid","food_name":"string","calories":"number","protein_g":"number","carbs_g":"number","fat_g":"number","barcode":"string","brand":"string","serving_size_g":"number","quantity":"number","quantity_unit":"string","nutriscore_grade":"string","nova_group":"number","log_source":"string","logged_at":"timestamp","fiber_g":"number","sugar_g":"number","added_sugar_g":"number","iron_g":"number","vitamin_d_g":"number","calcium_g":"number","magnesium_g":"number","potassium_g":"number","vitamin_b12_g":"number","created_at":"timestamp","caffeine_g":"number","vitamin_a_g":"number","b1_thiamine_g":"number","b2_riboflavin_g":"number","b3_niacin_g":"number","b5_pantothenic_acid_g":"number","b6_pyridoxine_g":"number","b7_biotin_g":"number","b9_folate_g":"number","vitamin_c_g":"number","vitamin_e_g":"number","vitamin_k_g":"number","chloride_g":"number","cholesterol_g":"number","choline_g":"number","chromium_g":"number","copper_g":"number","fat_unsaturated_g":"number","fat_monounsaturated_g":"number","fat_polyunsaturated_g":"number","fat_saturated_g":"number","fat_trans_monoenoic_g":"number","iodine_g":"number","manganese_g":"number","molybdenum_g":"number","phosphorus_g":"number","selenium_g":"number","sodium_g":"number","water_g":"number","zinc_g":"number","icon_category":"number","serving_description":"string","serving_basis":"string","nutrition_per_100g":"nutrients","serving_nutrition":"nutrients","image_front_small_url":"string","is_verified":"boolean"},"fasting_session":{"id":"uuid","start_time":"timestamp","end_time":"timestamp","goal_hours":"number","ended_reason":"string","ended_by_food_log_id":"uuid","created_at":"timestamp","updated_at":"timestamp"},"recipe":{"id":"uuid","name":"string","description":"string","instructions":"string","prep_time_minutes":"number","cook_time_minutes":"number","servings":"number","created_at":"timestamp","updated_at":"timestamp","ingredients":"ingredients"},"recipe_ingredient":{"id":"uuid","recipe_id":"uuid","food_name":"string","calories":"number","protein_g":"number","carbs_g":"number","fat_g":"number","barcode":"string","brand":"string","serving_size_g":"number","quantity":"number","quantity_unit":"string","nutriscore_grade":"string","nova_group":"number","sort_order":"number"},"custom_food":{"id":"uuid","food_name":"string","calories":"number","protein_g":"number","carbs_g":"number","fat_g":"number","barcode":"string","brand":"string","serving_size_g":"number","nutriscore_grade":"string","nova_group":"number","created_at":"timestamp","serving_description":"string","fiber_g":"number","sugar_g":"number","added_sugar_g":"number","iron_g":"number","vitamin_d_g":"number","calcium_g":"number","magnesium_g":"number","potassium_g":"number","vitamin_b12_g":"number","fat_saturated_g":"number","fat_trans_monoenoic_g":"number","cholesterol_g":"number","sodium_g":"number"},"library_favorite":{"id":"uuid","item_type":"string","recipe_id":"uuid","custom_food_id":"uuid","created_at":"timestamp","barcode":"string"},"nutrition_goal":{"id":"uuid","mode":"string","goal_direction":"string","goal_pace":"string","checkin_time_local":"string","timezone":"string","is_active":"boolean","last_applied_tdee_kcal":"number","last_tdee_applied_at":"timestamp","last_checkin_at":"timestamp","created_at":"timestamp","updated_at":"timestamp","start_date":"date","checkin_interval_days":"number","same_every_day":"boolean","title":"string","end_date":"date","targets":"targets"},"nutrition_goal_target":{"id":"uuid","plan_id":"uuid","day_index":"number","calorie_target":"number","protein_g":"number","carbs_g":"number","fat_g":"number","created_at":"timestamp","updated_at":"timestamp","tdee_offset_kcal":"number","protein_multiplier_bw":"number","carb_percentage":"number"},"nutrition_checkin":{"id":"uuid","plan_id":"uuid","week_start":"date","week_end":"date","adherence_pct":"number","avg_intake_kcal":"number","prev_tdee_kcal":"number","new_tdee_kcal":"number","calorie_adjustment_kcal":"number","applied":"boolean","summary":"string","created_at":"timestamp"},"nutrition_preferences":{"follow_builder_plan":"boolean","created_at":"timestamp","updated_at":"timestamp","effective_tdee_kcal":"number","effective_tdee_week_start":"date","effective_tdee_decision":"string","id":"uuid"},"tdee_day_decision":{"id":"uuid","excluded_date":"date","reason":"string","created_at":"timestamp","updated_at":"timestamp","decision":"string"}}'::jsonb;
 field text; val jsonb; kind text; child jsonb;
BEGIN
 IF jsonb_typeof(p_value) IS DISTINCT FROM 'object' OR NOT specs ? p_type THEN
  RAISE EXCEPTION 'Invalid nutrition record' USING ERRCODE='22023'; END IF;
 IF NOT coalesce(private.saker_sync_is_uuid_text(p_value->>'id'),false) THEN
  RAISE EXCEPTION 'Nutrition identity required' USING ERRCODE='22023'; END IF;
 FOR field,val IN SELECT * FROM jsonb_each(p_value) LOOP
  kind:=specs->p_type->>field;
  IF kind IS NULL THEN RAISE EXCEPTION 'Unknown nutrition field' USING ERRCODE='22023'; END IF;
  IF val='null'::jsonb THEN CONTINUE; END IF;
  IF kind='uuid' THEN
   IF jsonb_typeof(val)<>'string' OR NOT coalesce(private.saker_sync_is_uuid_text(val#>>'{}'),false) THEN RAISE EXCEPTION 'Invalid nutrition UUID' USING ERRCODE='22023'; END IF;
  ELSIF kind='number' THEN
   IF jsonb_typeof(val)<>'number' OR abs((val#>>'{}')::numeric)>9007199254740991 THEN RAISE EXCEPTION 'Invalid nutrition number' USING ERRCODE='22023'; END IF;
  ELSIF kind='boolean' THEN
   IF jsonb_typeof(val)<>'boolean' THEN RAISE EXCEPTION 'Invalid nutrition flag' USING ERRCODE='22023'; END IF;
  ELSIF kind='timestamp' THEN
   IF jsonb_typeof(val)<>'string' OR NOT coalesce(private.saker_sync_is_offset_timestamp(val#>>'{}'),false) OR val#>>'{}' ~ '\.[0-9]{7}' THEN RAISE EXCEPTION 'Invalid nutrition timestamp' USING ERRCODE='22023'; END IF;
  ELSIF kind='date' THEN
   IF jsonb_typeof(val)<>'string' OR val#>>'{}' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR (val#>>'{}')::date::text<>val#>>'{}' THEN RAISE EXCEPTION 'Invalid nutrition civil date' USING ERRCODE='22023'; END IF;
  ELSIF kind='string' THEN
   IF jsonb_typeof(val)<>'string' OR length(val#>>'{}')>16384 THEN RAISE EXCEPTION 'Invalid nutrition text' USING ERRCODE='22023'; END IF;
  ELSIF kind='nutrients' THEN
   IF jsonb_typeof(val)<>'object' OR EXISTS(SELECT 1 FROM jsonb_each(val) n WHERE specs->'food_log'->>n.key IS DISTINCT FROM 'number' OR jsonb_typeof(n.value)<>'number' OR (n.value#>>'{}')::numeric<0) THEN RAISE EXCEPTION 'Invalid serving nutrients' USING ERRCODE='22023'; END IF;
  ELSIF kind IN ('ingredients','targets') THEN
   IF jsonb_typeof(val)<>'array' OR jsonb_array_length(val)>200 THEN RAISE EXCEPTION 'Invalid nutrition children' USING ERRCODE='22023'; END IF;
   FOR child IN SELECT value FROM jsonb_array_elements(val) LOOP
    PERFORM private.saker_sync_nutrition_row(CASE kind WHEN 'ingredients' THEN 'recipe_ingredient' ELSE 'nutrition_goal_target' END,child);
    IF child->>(CASE kind WHEN 'ingredients' THEN 'recipe_id' ELSE 'plan_id' END) IS DISTINCT FROM p_value->>'id' THEN RAISE EXCEPTION 'Nutrition child parent mismatch' USING ERRCODE='22023'; END IF;
   END LOOP;
   IF (SELECT count(*)<>count(DISTINCT value->>'id') FROM jsonb_array_elements(val)) THEN RAISE EXCEPTION 'Repeated nutrition child' USING ERRCODE='22023'; END IF;
  END IF;
 END LOOP;
END;
$function$;
CREATE FUNCTION private.saker_sync_nutrition_legacy(p_owner uuid,p_type text,p_sync uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE result text;
BEGIN
 EXECUTE format('SELECT %I::text FROM public.%I WHERE user_id=$1 AND %I=$2',
  CASE WHEN p_type='nutrition_preferences' THEN 'user_id' ELSE 'id' END,
  private.saker_sync_nutrition_table(p_type),CASE WHEN p_type='fasting_session' THEN 'id' ELSE 'sync_id' END)
 INTO result USING p_owner,p_sync;
 IF result IS NULL THEN RAISE EXCEPTION 'Owned nutrition dependency is unavailable' USING ERRCODE='23503'; END IF;
 RETURN result;
END;
$function$;
CREATE FUNCTION private.saker_sync_nutrition_put(p_owner uuid,p_type text,p_value jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE table_name text:=private.saker_sync_nutrition_table(p_type); identity uuid:=(p_value->>'id')::uuid;
 legacy text; current_row jsonb; values_json jsonb; columns_sql text; select_sql text; update_sql text; key text; ref_type text;
BEGIN
 IF p_owner IS DISTINCT FROM private.saker_sync_require_caller() THEN RAISE EXCEPTION 'Nutrition caller mismatch' USING ERRCODE='42501'; END IF;
 PERFORM private.saker_sync_nutrition_row(p_type,p_value);
 SELECT legacy_id INTO legacy FROM private.nutrition_sync_payloads WHERE user_id=p_owner AND entity_type=p_type AND entity_id=identity;
 values_json:=p_value-'id'-'ingredients'-'targets';
 -- References are resolved through the current owner and current live canonical root.
 FOREACH key IN ARRAY ARRAY['custom_food_id','recipe_id','ended_by_food_log_id','plan_id'] LOOP
  IF values_json->>key IS NOT NULL THEN
   ref_type:=CASE key WHEN 'custom_food_id' THEN 'custom_food' WHEN 'recipe_id' THEN 'recipe' WHEN 'ended_by_food_log_id' THEN 'food_log' ELSE 'nutrition_goal' END;
   values_json:=jsonb_set(values_json,ARRAY[key],to_jsonb(private.saker_sync_nutrition_legacy(p_owner,ref_type,(values_json->>key)::uuid)::bigint));
  END IF;
 END LOOP;
 IF p_type='fasting_session' THEN
  legacy:=identity::text; values_json:=values_json||jsonb_build_object('id',identity);
 ELSIF p_type='nutrition_preferences' THEN
  legacy:=p_owner::text;
 ELSE
  IF legacy IS NOT NULL THEN values_json:=values_json||jsonb_build_object('id',legacy::bigint); END IF;
 END IF;
 values_json:=values_json||jsonb_build_object('user_id',p_owner);
 IF p_type<>'fasting_session' THEN values_json:=values_json||jsonb_build_object('sync_id',identity); END IF;
 EXECUTE format('SELECT to_jsonb(r) FROM public.%I r WHERE user_id=$1 AND %I=$2',table_name,CASE WHEN p_type='fasting_session' THEN 'id' ELSE 'sync_id' END)
 INTO current_row USING p_owner,identity;
 -- Only actual, closed-table columns are assigned. Private extras stay private.
 SELECT string_agg(format('%I',a.attname),',' ORDER BY a.attnum),
        string_agg(format('v.%I',a.attname),',' ORDER BY a.attnum),
        string_agg(format('%I=v.%I',a.attname,a.attname),',' ORDER BY a.attnum)
 INTO columns_sql,select_sql,update_sql
 FROM pg_attribute a WHERE a.attrelid=format('public.%I',table_name)::regclass
  AND a.attnum>0 AND NOT a.attisdropped AND values_json ? a.attname;
 IF current_row IS NOT NULL THEN
  EXECUTE format('SELECT to_jsonb(v) FROM jsonb_populate_record(NULL::public.%I,$1) v',table_name) INTO values_json USING values_json;
  SELECT jsonb_object_agg(j.key,j.value) INTO values_json FROM jsonb_each(values_json) j WHERE j.key=ANY(string_to_array(replace(columns_sql,'"',''),','));
 END IF;
 IF current_row IS NULL THEN
  EXECUTE format('INSERT INTO public.%I(%s) SELECT %s FROM jsonb_populate_record(NULL::public.%I,$1) v RETURNING %I::text',table_name,columns_sql,select_sql,table_name,CASE WHEN p_type='nutrition_preferences' THEN 'user_id' ELSE 'id' END)
   INTO legacy USING values_json;
 ELSE
  -- In particular, provider metadata alone must not rewrite a fast-linked meal.
  IF EXISTS(SELECT 1 FROM jsonb_each(values_json) j WHERE current_row ? j.key AND current_row->j.key IS DISTINCT FROM j.value) THEN
   EXECUTE format('UPDATE public.%I r SET %s FROM jsonb_populate_record(NULL::public.%I,$1) v WHERE r.user_id=$2 AND r.%I=$3',table_name,update_sql,table_name,CASE WHEN p_type='fasting_session' THEN 'id' ELSE 'sync_id' END)
    USING values_json,p_owner,identity;
  END IF;
  legacy:=CASE WHEN p_type='nutrition_preferences' THEN current_row->>'user_id' ELSE current_row->>'id' END;
 END IF;
 INSERT INTO private.nutrition_sync_payloads(user_id,entity_type,entity_id,legacy_id,payload)
 VALUES(p_owner,p_type,identity,legacy,p_value-'id')
 ON CONFLICT(user_id,entity_type,entity_id) DO UPDATE SET payload=private.nutrition_sync_payloads.payload||EXCLUDED.payload;
 RETURN legacy;
END;
$function$;
CREATE FUNCTION private.saker_sync_nutrition_delete(p_owner uuid,p_type text,p_sync uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE table_name text:=private.saker_sync_nutrition_table(p_type);
BEGIN
 IF p_owner IS DISTINCT FROM private.saker_sync_require_caller() THEN RAISE EXCEPTION 'Nutrition caller mismatch' USING ERRCODE='42501'; END IF;
 IF p_type='nutrition_preferences' THEN RAISE EXCEPTION 'Nutrition preferences cannot be deleted by sync' USING ERRCODE='22023'; END IF;
 PERFORM private.saker_sync_nutrition_legacy(p_owner,p_type,p_sync);
 EXECUTE format('DELETE FROM public.%I WHERE user_id=$1 AND %I=$2',table_name,CASE WHEN p_type='fasting_session' THEN 'id' ELSE 'sync_id' END) USING p_owner,p_sync;
END;
$function$;

CREATE FUNCTION private.saker_sync_validate_nutrition(p_operation jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE intent jsonb:=p_operation->'payload'->'intent'; effects jsonb:=p_operation->'payload'->'effects';
 command text:=p_operation->>'command'; keys text[]; fields jsonb; field text; spec jsonb;
 value jsonb; row_data jsonb; items jsonb; typ text; declared text[]:=ARRAY[]::text[]; actual text[]:=ARRAY[]::text[];
 effect jsonb; native jsonb; food jsonb; native_ids text[]:=ARRAY[]::text[]; native_keys text[]:=ARRAY[]::text[]; native_key text;
BEGIN
 IF NOT coalesce(private.saker_sync_has_exact_keys(p_operation->'payload',ARRAY['intent','effects']),false)
  OR jsonb_typeof(intent) IS DISTINCT FROM 'object' OR jsonb_typeof(effects) IS DISTINCT FROM 'array'
  OR (p_operation->>'payload_version')::int<>1 THEN RAISE EXCEPTION 'Invalid nutrition payload' USING ERRCODE='22023'; END IF;
 IF jsonb_array_length(effects) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'Invalid nutrition effects' USING ERRCODE='22023'; END IF;
 FOR effect IN SELECT v FROM jsonb_array_elements(effects) v LOOP
  IF NOT coalesce(private.saker_sync_has_exact_keys(effect,ARRAY['entity_type','entity_id','base_version']),false)
   OR NOT coalesce(private.saker_sync_is_uuid_text(effect->>'entity_id'),false)
   OR jsonb_typeof(effect->'base_version') IS DISTINCT FROM 'number'
   OR (effect->>'base_version')::numeric NOT BETWEEN 0 AND 9007199254740991
   OR trunc((effect->>'base_version')::numeric)<>(effect->>'base_version')::numeric THEN
    RAISE EXCEPTION 'Invalid nutrition conditional effect' USING ERRCODE='22023'; END IF;
  PERFORM private.saker_sync_nutrition_table(effect->>'entity_type');
  actual:=array_append(actual,(effect->>'entity_type')||':'||(effect->>'entity_id'));
 END LOOP;
 IF cardinality(actual)<>(SELECT count(DISTINCT v) FROM unnest(actual) v)
 OR effects->0->>'entity_type' IS DISTINCT FROM p_operation->>'entity_type'
 OR effects->0->>'entity_id' IS DISTINCT FROM p_operation->>'entity_id'
 OR effects->0->'base_version' IS DISTINCT FROM p_operation->'base_version' THEN
  RAISE EXCEPTION 'Nutrition primary or duplicate effect mismatch' USING ERRCODE='22023'; END IF;
 CASE command
 WHEN 'log_food' THEN keys:=ARRAY['food','apply_fasting','end_fast']; fields:='{"food":["food_log","row"],"end_fast":["fasting_session","optional"]}';
 WHEN 'update_food_log' THEN keys:=ARRAY['food','apply_fasting']; fields:='{"food":["food_log","row"]}';
 WHEN 'delete_food_log' THEN keys:=ARRAY['id']; fields:='{"id":["food_log","id"]}';
 WHEN 'start_fast' THEN keys:=ARRAY['id','start_time','goal_hours']; fields:='{"id":["fasting_session","id"]}';
 WHEN 'end_fast','update_fasting_session' THEN keys:=ARRAY['id','start_time','end_time','goal_hours']; fields:='{"id":["fasting_session","id"]}';
 WHEN 'delete_fasting_session' THEN keys:=ARRAY['id']; fields:='{"id":["fasting_session","id"]}';
 WHEN 'replace_health_food_logs' THEN keys:=ARRAY['foods','deleted','end_fast']; fields:='{"foods":["food_log","rows"],"deleted":["food_log","ids"],"end_fast":["fasting_session","optional"]}';
 WHEN 'ingest_device_foods' THEN keys:=ARRAY['foods','end_fast','apply_fasting','device_identities']; fields:='{"foods":["food_log","rows"],"end_fast":["fasting_session","optional"]}';
 WHEN 'create_recipe','update_recipe' THEN keys:=ARRAY['recipe']; fields:='{"recipe":["recipe","row"]}';
 WHEN 'delete_recipe' THEN keys:=ARRAY['id','favorites']; fields:='{"id":["recipe","id"],"favorites":["library_favorite","ids"]}';
 WHEN 'create_custom_food','update_custom_food' THEN keys:=ARRAY['custom_food']; fields:='{"custom_food":["custom_food","row"]}';
 WHEN 'delete_custom_food' THEN keys:=ARRAY['id','clear_food_references','favorites']; fields:='{"id":["custom_food","id"],"clear_food_references":["food_log","ids"],"favorites":["library_favorite","ids"]}';
 WHEN 'set_library_favorite' THEN keys:=ARRAY['favorite','is_favorite']; fields:='{"favorite":["library_favorite","row"]}';
 WHEN 'save_nutrition_goal' THEN keys:=ARRAY['plan','targets','deactivated','preferences']; fields:='{"plan":["nutrition_goal","row"],"deactivated":["nutrition_goal","ids"],"preferences":["nutrition_preferences","optional"]}';
 WHEN 'delete_nutrition_goal' THEN keys:=ARRAY['id','checkins']; fields:='{"id":["nutrition_goal","id"],"checkins":["nutrition_checkin","ids"]}';
 WHEN 'set_nutrition_preferences' THEN keys:=ARRAY['preferences']; fields:='{"preferences":["nutrition_preferences","row"]}';
 WHEN 'decide_effective_tdee' THEN keys:=ARRAY['preferences','plan']; fields:='{"preferences":["nutrition_preferences","row"],"plan":["nutrition_goal","optional"]}';
 WHEN 'record_nutrition_checkin' THEN keys:=ARRAY['plan','targets','checkin']; fields:='{"plan":["nutrition_goal","row"],"checkin":["nutrition_checkin","row"]}';
 WHEN 'set_tdee_day_decision' THEN keys:=ARRAY['decision']; fields:='{"decision":["tdee_day_decision","row"]}';
 WHEN 'clear_tdee_day_decision' THEN keys:=ARRAY['id','excluded_date']; fields:='{"id":["tdee_day_decision","id"]}';
 ELSE RAISE EXCEPTION 'Unknown nutrition command' USING ERRCODE='22023'; END CASE;
 IF NOT coalesce(private.saker_sync_has_exact_keys(intent,keys),false) THEN RAISE EXCEPTION 'Unexpected nutrition intent fields' USING ERRCODE='22023'; END IF;
 FOR field,spec IN SELECT * FROM jsonb_each(fields) LOOP
  typ:=spec->>0; value:=intent->field;
  IF spec->>1='optional' AND value='null'::jsonb THEN CONTINUE; END IF;
  IF spec->>1 IN ('rows','ids') THEN
   IF jsonb_typeof(value)<>'array' OR jsonb_array_length(value)>200 THEN RAISE EXCEPTION 'Invalid nutrition list' USING ERRCODE='22023'; END IF;
   items:=value;
  ELSE items:=jsonb_build_array(value); END IF;
  FOR row_data IN SELECT v FROM jsonb_array_elements(items) v LOOP
   IF spec->>1 IN ('ids','id') THEN
    IF jsonb_typeof(row_data)<>'string' OR NOT coalesce(private.saker_sync_is_uuid_text(row_data#>>'{}'),false) THEN RAISE EXCEPTION 'Invalid nutrition reference' USING ERRCODE='22023'; END IF;
    declared:=array_append(declared,typ||':'||(row_data#>>'{}'));
   ELSE
    PERFORM private.saker_sync_nutrition_row(typ,row_data);
    declared:=array_append(declared,typ||':'||(row_data->>'id'));
   END IF;
  END LOOP;
 END LOOP;
 IF (SELECT array_agg(v ORDER BY v) FROM unnest(declared) v) IS DISTINCT FROM (SELECT array_agg(v ORDER BY v) FROM unnest(actual) v) THEN RAISE EXCEPTION 'Nutrition conditional closure mismatch' USING ERRCODE='22023'; END IF;
 FOREACH field IN ARRAY ARRAY['apply_fasting','is_favorite'] LOOP
  IF intent ? field AND jsonb_typeof(intent->field) IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'Invalid nutrition boolean' USING ERRCODE='22023'; END IF;
 END LOOP;
 IF command IN ('start_fast','end_fast','update_fasting_session') THEN PERFORM private.saker_sync_nutrition_row('fasting_session',intent); END IF;
 IF intent ? 'targets' THEN
  PERFORM private.saker_sync_nutrition_row('nutrition_goal',jsonb_build_object('id',intent->'plan'->'id','targets',intent->'targets'));
 END IF;
 IF command='record_nutrition_checkin' AND intent->'checkin'->>'plan_id' IS DISTINCT FROM intent->'plan'->>'id' THEN RAISE EXCEPTION 'Check-in parent mismatch' USING ERRCODE='22023'; END IF;
 IF command='clear_tdee_day_decision' THEN PERFORM private.saker_sync_nutrition_row('tdee_day_decision',intent); END IF;
 IF command='ingest_device_foods' THEN
  IF jsonb_typeof(intent->'device_identities') IS DISTINCT FROM 'array' OR jsonb_array_length(intent->'device_identities')<>jsonb_array_length(intent->'foods') THEN RAISE EXCEPTION 'Native identity closure mismatch' USING ERRCODE='22023'; END IF;
  FOR native IN SELECT v FROM jsonb_array_elements(intent->'device_identities') v LOOP
   IF NOT coalesce(private.saker_sync_has_exact_keys(native,ARRAY['food_id','provider','origin','record_id','provenance']),false)
    OR native->>'provider' NOT IN ('health_connect','apple_health')
    OR jsonb_typeof(native->'provenance') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid native identity' USING ERRCODE='22023'; END IF;
   FOREACH field IN ARRAY ARRAY['origin','record_id'] LOOP
    IF jsonb_typeof(native->field) IS DISTINCT FROM 'string' OR length(native->>field) NOT BETWEEN 1 AND 512 OR trim(native->>field)<>native->>field THEN RAISE EXCEPTION 'Invalid provider key' USING ERRCODE='22023'; END IF;
   END LOOP;
   FOR field,value IN SELECT * FROM jsonb_each(native->'provenance') LOOP
    IF field NOT IN ('source_name','recording_method','meal_type') OR jsonb_typeof(value)<>'string' OR length(value#>>'{}')>512 THEN RAISE EXCEPTION 'Invalid native provenance' USING ERRCODE='22023'; END IF;
   END LOOP;
   IF native->'provenance'->>'recording_method' IS NOT NULL AND native->'provenance'->>'recording_method' NOT IN ('unknown','active','automatic','manual') THEN RAISE EXCEPTION 'Invalid native recording method' USING ERRCODE='22023'; END IF;
   SELECT v INTO food FROM jsonb_array_elements(intent->'foods') v WHERE v->>'id'=native->>'food_id';
   IF food IS NULL OR food->>'log_source' IS DISTINCT FROM native->>'provider' THEN RAISE EXCEPTION 'Native meal source mismatch' USING ERRCODE='22023'; END IF;
   native_key:=jsonb_build_array(native->'provider',native->'origin',native->'record_id')::text;
   IF native_key=ANY(native_keys) OR native->>'food_id'=ANY(native_ids) THEN RAISE EXCEPTION 'Repeated native identity' USING ERRCODE='22023'; END IF;
   native_keys:=array_append(native_keys,native_key); native_ids:=array_append(native_ids,native->>'food_id');
  END LOOP;
 END IF;
END;
$function$;
CREATE FUNCTION private.saker_sync_nutrition_children(p_owner uuid,p_type text,p_parent uuid,p_values jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE table_name text; parent_column text; parent_legacy bigint; row_data jsonb; values_json jsonb;
 old_ids jsonb; collision boolean; columns_sql text; select_sql text; identity uuid;
BEGIN
 IF p_owner IS DISTINCT FROM private.saker_sync_require_caller() THEN RAISE EXCEPTION 'Nutrition caller mismatch' USING ERRCODE='42501'; END IF;
 IF p_type='recipe' THEN table_name:='recipe_ingredients'; parent_column:='recipe_id';
 ELSIF p_type='nutrition_goal' THEN table_name:='nutrition_goal_targets'; parent_column:='plan_id';
 ELSE RAISE EXCEPTION 'Unsupported nutrition children' USING ERRCODE='22023'; END IF;
 parent_legacy:=private.saker_sync_nutrition_legacy(p_owner,p_type,p_parent)::bigint;
 PERFORM private.saker_sync_nutrition_row(p_type,jsonb_build_object('id',p_parent,CASE p_type WHEN 'recipe' THEN 'ingredients' ELSE 'targets' END,p_values));
 EXECUTE format('SELECT coalesce(jsonb_object_agg(sync_id::text,id),''{}''::jsonb) FROM public.%I WHERE %I=$1',table_name,parent_column) INTO old_ids USING parent_legacy;
 -- Save existing child IDs, then replace together so reordered unique day keys do not collide.
 EXECUTE format('DELETE FROM public.%I WHERE %I=$1',table_name,parent_column) USING parent_legacy;
 FOR row_data IN SELECT value FROM jsonb_array_elements(p_values) LOOP
  identity:=(row_data->>'id')::uuid;
  EXECUTE format('SELECT EXISTS(SELECT 1 FROM public.%I c JOIN public.%I p ON p.id=c.%I WHERE p.user_id=$1 AND c.sync_id=$2)',table_name,private.saker_sync_nutrition_table(p_type),parent_column) INTO collision USING p_owner,identity;
  IF collision THEN RAISE EXCEPTION 'Child identity belongs to another nutrition aggregate' USING ERRCODE='23505'; END IF;
  values_json:=row_data-'id';
  values_json:=values_json||jsonb_build_object(parent_column,parent_legacy,'sync_id',identity,'user_id',p_owner);
  IF old_ids ? identity::text THEN values_json:=values_json||jsonb_build_object('id',old_ids->identity::text); END IF;
  SELECT string_agg(format('%I',a.attname),',' ORDER BY a.attnum),string_agg(format('v.%I',a.attname),',' ORDER BY a.attnum)
   INTO columns_sql,select_sql FROM pg_attribute a WHERE a.attrelid=format('public.%I',table_name)::regclass AND a.attnum>0 AND NOT a.attisdropped AND values_json ? a.attname;
  EXECUTE format('INSERT INTO public.%I(%s) SELECT %s FROM jsonb_populate_record(NULL::public.%I,$1) v',table_name,columns_sql,select_sql,table_name) USING values_json;
 END LOOP;
END;
$function$;

CREATE FUNCTION private.saker_sync_nutrition_fast_window(p_owner uuid,p_id uuid,p_start timestamptz,p_end timestamptz,p_decision timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN
 IF p_start IS NULL OR p_start>p_decision OR p_end IS NULL OR p_end<p_start THEN RAISE EXCEPTION 'Invalid fast window' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM public.fasting_sessions WHERE user_id=p_owner AND id<>p_id AND start_time<p_end AND coalesce(end_time,p_decision)>p_start)
 OR EXISTS(SELECT 1 FROM public.food_logs WHERE user_id=p_owner AND logged_at>p_start AND logged_at<p_end AND calories*quantity>0) THEN
  RAISE EXCEPTION 'Fast window changed' USING ERRCODE='P5401'; END IF;
END;
$function$;
CREATE FUNCTION private.saker_sync_nutrition_food_fast(p_owner uuid,p_foods jsonb,p_end jsonb,p_apply boolean,p_manual boolean,p_decision timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE active public.fasting_sessions%ROWTYPE; stop_time timestamptz; food_sync uuid; food_legacy bigint;
BEGIN
 SELECT * INTO active FROM public.fasting_sessions WHERE user_id=p_owner AND end_time IS NULL;
 IF p_end IS NULL OR p_end='null'::jsonb THEN
  IF p_apply AND active.id IS NOT NULL AND EXISTS(SELECT 1 FROM jsonb_array_elements(p_foods) f WHERE (f->>'logged_at')::timestamptz BETWEEN active.start_time AND p_decision AND (f->>'calories')::numeric*(f->>'quantity')::numeric>0) THEN
   RAISE EXCEPTION 'A new active fast requires explicit review' USING ERRCODE='P5401'; END IF;
  RETURN;
 END IF;
 stop_time:=(p_end->>'end_time')::timestamptz;
 IF NOT p_apply OR active.id IS NULL OR active.id::text<>p_end->>'id' OR stop_time IS NULL OR stop_time<=active.start_time OR stop_time>p_decision THEN
  RAISE EXCEPTION 'Confirmed fast changed' USING ERRCODE='P5401'; END IF;
 IF p_manual THEN
  food_sync:=(p_foods->0->>'id')::uuid;
  food_legacy:=private.saker_sync_nutrition_legacy(p_owner,'food_log',food_sync)::bigint;
  IF NOT EXISTS(SELECT 1 FROM public.food_logs WHERE user_id=p_owner AND id=food_legacy AND logged_at=stop_time AND calories*quantity>0) THEN RAISE EXCEPTION 'Confirmed fast meal changed' USING ERRCODE='P5401'; END IF;
 ELSE
  IF NOT EXISTS(SELECT 1 FROM public.food_logs WHERE user_id=p_owner AND log_source IN ('health_connect','apple_health') AND logged_at=stop_time AND calories*quantity>0) THEN RAISE EXCEPTION 'Confirmed health intake changed' USING ERRCODE='P5401'; END IF;
 END IF;
 PERFORM private.saker_sync_nutrition_put(p_owner,'fasting_session',jsonb_build_object('id',active.id,'end_time',stop_time,
  'ended_reason',CASE WHEN p_manual THEN 'food_log' ELSE 'health_sync' END,'ended_by_food_log_id',food_sync));
END;
$function$;
CREATE FUNCTION private.saker_sync_write_nutrition(p_owner uuid,p_command text,p_intent jsonb,p_decision timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE row_data jsonb; prior jsonb; native jsonb; item jsonb; active public.fasting_sessions%ROWTYPE;
 identity uuid; parent_id uuid; legacy text; original_food uuid; field text; stop_time timestamptz; values_json jsonb;
BEGIN
 IF p_owner IS DISTINCT FROM private.saker_sync_require_caller() THEN RAISE EXCEPTION 'Nutrition caller mismatch' USING ERRCODE='42501'; END IF;
 CASE p_command
 WHEN 'log_food','update_food_log' THEN
  row_data:=p_intent->'food'; identity:=(row_data->>'id')::uuid;
  IF row_data->>'log_source' IN ('health_connect','apple_health') THEN RAISE EXCEPTION 'Health food requires native ingestion' USING ERRCODE='22023'; END IF;
  IF p_command='update_food_log' THEN
   legacy:=private.saker_sync_nutrition_legacy(p_owner,'food_log',identity);
   IF EXISTS(SELECT 1 FROM public.food_logs WHERE user_id=p_owner AND id=legacy::bigint AND log_source IN ('health_connect','apple_health')) THEN RAISE EXCEPTION 'Health food is read-only' USING ERRCODE='22023'; END IF;
   IF (p_intent->>'apply_fasting')::boolean AND EXISTS(SELECT 1 FROM public.fasting_sessions WHERE user_id=p_owner AND end_time IS NULL AND (row_data->>'logged_at')::timestamptz>start_time AND (row_data->>'logged_at')::timestamptz<p_decision AND (row_data->>'calories')::numeric*(row_data->>'quantity')::numeric>0) THEN RAISE EXCEPTION 'Active fast must be ended first' USING ERRCODE='P5401'; END IF;
  END IF;
  PERFORM private.saker_sync_nutrition_put(p_owner,'food_log',row_data);
  IF p_command='log_food' THEN PERFORM private.saker_sync_nutrition_food_fast(p_owner,jsonb_build_array(row_data),p_intent->'end_fast',(p_intent->>'apply_fasting')::boolean,true,p_decision); END IF;
 WHEN 'delete_food_log' THEN
  identity:=(p_intent->>'id')::uuid; legacy:=private.saker_sync_nutrition_legacy(p_owner,'food_log',identity);
  IF EXISTS(SELECT 1 FROM public.food_logs WHERE user_id=p_owner AND id=legacy::bigint AND log_source IN ('health_connect','apple_health')) THEN RAISE EXCEPTION 'Health food is read-only' USING ERRCODE='22023'; END IF;
  PERFORM private.saker_sync_nutrition_delete(p_owner,'food_log',identity);
 WHEN 'start_fast' THEN
  identity:=(p_intent->>'id')::uuid;
  IF EXISTS(SELECT 1 FROM public.fasting_sessions WHERE user_id=p_owner AND end_time IS NULL) THEN RAISE EXCEPTION 'Active fast changed' USING ERRCODE='P5401'; END IF;
  PERFORM private.saker_sync_nutrition_fast_window(p_owner,identity,(p_intent->>'start_time')::timestamptz,p_decision,p_decision);
  PERFORM private.saker_sync_nutrition_put(p_owner,'fasting_session',p_intent);
 WHEN 'end_fast','update_fasting_session' THEN
  identity:=(p_intent->>'id')::uuid;
  SELECT * INTO active FROM public.fasting_sessions WHERE user_id=p_owner AND id=identity;
  IF NOT FOUND THEN RAISE EXCEPTION 'Fast is unavailable' USING ERRCODE='23503'; END IF;
  stop_time:=(p_intent->>'end_time')::timestamptz;
  IF p_command='end_fast' THEN
   IF active.end_time IS NOT NULL OR stop_time IS NULL OR stop_time<=active.start_time OR (p_intent->>'start_time')::timestamptz<>active.start_time OR (p_intent->>'goal_hours')::numeric<>active.goal_hours THEN RAISE EXCEPTION 'Manual fast end changed' USING ERRCODE='P5401'; END IF;
   values_json:=p_intent||jsonb_build_object('ended_reason','manual','ended_by_food_log_id',NULL);
  ELSE
   IF (active.end_time IS NULL) IS DISTINCT FROM (stop_time IS NULL) OR active.ended_reason='food_log' AND stop_time IS DISTINCT FROM active.end_time OR stop_time>p_decision THEN RAISE EXCEPTION 'Fast history cannot change its meal or completion state' USING ERRCODE='P5401'; END IF;
   PERFORM private.saker_sync_nutrition_fast_window(p_owner,identity,(p_intent->>'start_time')::timestamptz,coalesce(stop_time,p_decision),p_decision);
   values_json:=p_intent;
  END IF;
  PERFORM private.saker_sync_nutrition_put(p_owner,'fasting_session',values_json);
 WHEN 'delete_fasting_session' THEN PERFORM private.saker_sync_nutrition_delete(p_owner,'fasting_session',(p_intent->>'id')::uuid);
 WHEN 'replace_health_food_logs','ingest_device_foods' THEN
  IF p_command='replace_health_food_logs' THEN
   FOR item IN SELECT value FROM jsonb_array_elements(p_intent->'deleted') LOOP
    identity:=(item#>>'{}')::uuid; legacy:=private.saker_sync_nutrition_legacy(p_owner,'food_log',identity);
    IF NOT EXISTS(SELECT 1 FROM public.food_logs WHERE user_id=p_owner AND id=legacy::bigint AND log_source='health_connect') THEN RAISE EXCEPTION 'Health replacement is not a device food' USING ERRCODE='22023'; END IF;
    PERFORM private.saker_sync_nutrition_delete(p_owner,'food_log',identity);
   END LOOP;
  END IF;
  FOR row_data IN SELECT value FROM jsonb_array_elements(p_intent->'foods') LOOP
   identity:=(row_data->>'id')::uuid;
   IF p_command='replace_health_food_logs' AND row_data->>'log_source' IS DISTINCT FROM 'health_connect' THEN RAISE EXCEPTION 'Health replacement source mismatch' USING ERRCODE='22023'; END IF;
   IF p_command='ingest_device_foods' THEN
    SELECT value INTO native FROM jsonb_array_elements(p_intent->'device_identities') WHERE value->>'food_id'=identity::text;
    SELECT food_id INTO original_food FROM private.nutrition_device_identities WHERE user_id=p_owner AND provider=native->>'provider' AND origin=native->>'origin' AND record_id=native->>'record_id';
    IF original_food IS NOT NULL AND original_food<>identity THEN RAISE EXCEPTION 'Native food already has a canonical identity' USING ERRCODE='P5401'; END IF;
    IF EXISTS(SELECT 1 FROM private.nutrition_device_identities WHERE user_id=p_owner AND food_id=identity AND (provider,origin,record_id) IS DISTINCT FROM (native->>'provider',native->>'origin',native->>'record_id')) THEN RAISE EXCEPTION 'Native provider identity changed' USING ERRCODE='P5401'; END IF;
    INSERT INTO private.nutrition_device_identities(user_id,provider,origin,record_id,food_id,provenance)
     VALUES(p_owner,native->>'provider',native->>'origin',native->>'record_id',identity,native->'provenance')
     ON CONFLICT(user_id,provider,origin,record_id) DO UPDATE SET provenance=EXCLUDED.provenance;
   END IF;
   PERFORM private.saker_sync_nutrition_put(p_owner,'food_log',row_data);
  END LOOP;
  PERFORM private.saker_sync_nutrition_food_fast(p_owner,p_intent->'foods',p_intent->'end_fast',coalesce((p_intent->>'apply_fasting')::boolean,true),false,p_decision);
 WHEN 'create_custom_food','update_custom_food' THEN PERFORM private.saker_sync_nutrition_put(p_owner,'custom_food',p_intent->'custom_food');
 WHEN 'create_recipe','update_recipe' THEN
  row_data:=p_intent->'recipe'; identity:=(row_data->>'id')::uuid;
  PERFORM private.saker_sync_nutrition_put(p_owner,'recipe',row_data);
  PERFORM private.saker_sync_nutrition_children(p_owner,'recipe',identity,row_data->'ingredients');
 WHEN 'delete_recipe' THEN PERFORM private.saker_sync_nutrition_delete(p_owner,'recipe',(p_intent->>'id')::uuid);
 WHEN 'delete_custom_food' THEN
  identity:=(p_intent->>'id')::uuid; legacy:=private.saker_sync_nutrition_legacy(p_owner,'custom_food',identity);
  -- The existing fast-linked food trigger remains authoritative for this cleanup.
  UPDATE public.food_logs SET custom_food_id=NULL WHERE user_id=p_owner AND custom_food_id=legacy::bigint;
  PERFORM private.saker_sync_nutrition_delete(p_owner,'custom_food',identity);
 WHEN 'set_library_favorite' THEN
  IF (p_intent->>'is_favorite')::boolean THEN PERFORM private.saker_sync_nutrition_put(p_owner,'library_favorite',p_intent->'favorite');
  ELSE PERFORM private.saker_sync_nutrition_delete(p_owner,'library_favorite',(p_intent->'favorite'->>'id')::uuid); END IF;
 WHEN 'save_nutrition_goal' THEN
  row_data:=p_intent->'plan'; identity:=(row_data->>'id')::uuid;
  IF jsonb_array_length(p_intent->'deactivated')>0 AND row_data->'is_active'<>'true'::jsonb THEN RAISE EXCEPTION 'Inactive goal cannot deactivate peers' USING ERRCODE='22023'; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_intent->'deactivated') LOOP
   parent_id:=(item#>>'{}')::uuid; legacy:=private.saker_sync_nutrition_legacy(p_owner,'nutrition_goal',parent_id);
   IF NOT EXISTS(SELECT 1 FROM public.nutrition_goal_plans WHERE user_id=p_owner AND id=legacy::bigint AND is_active AND mode=row_data->>'mode') THEN RAISE EXCEPTION 'Active goal set changed' USING ERRCODE='P5401'; END IF;
   PERFORM private.saker_sync_nutrition_put(p_owner,'nutrition_goal',jsonb_build_object('id',parent_id,'is_active',false));
  END LOOP;
  IF row_data->'is_active'='true'::jsonb AND EXISTS(SELECT 1 FROM public.nutrition_goal_plans WHERE user_id=p_owner AND sync_id<>identity AND is_active AND mode=row_data->>'mode') THEN RAISE EXCEPTION 'Another goal became active' USING ERRCODE='P5401'; END IF;
  PERFORM private.saker_sync_nutrition_put(p_owner,'nutrition_goal',row_data);
  PERFORM private.saker_sync_nutrition_children(p_owner,'nutrition_goal',identity,p_intent->'targets');
  IF p_intent->'preferences'<>'null'::jsonb THEN PERFORM private.saker_sync_nutrition_put(p_owner,'nutrition_preferences',p_intent->'preferences'); END IF;
 WHEN 'delete_nutrition_goal' THEN PERFORM private.saker_sync_nutrition_delete(p_owner,'nutrition_goal',(p_intent->>'id')::uuid);
 WHEN 'set_nutrition_preferences' THEN PERFORM private.saker_sync_nutrition_put(p_owner,'nutrition_preferences',p_intent->'preferences');
 WHEN 'decide_effective_tdee','record_nutrition_checkin' THEN
  row_data:=p_intent->'plan';
  IF row_data<>'null'::jsonb THEN
   identity:=(row_data->>'id')::uuid; legacy:=private.saker_sync_nutrition_legacy(p_owner,'nutrition_goal',identity);
   SELECT to_jsonb(p) INTO prior FROM public.nutrition_goal_plans p WHERE user_id=p_owner AND id=legacy::bigint;
   IF prior->'is_active'<>'true'::jsonb THEN RAISE EXCEPTION 'Check-in goal is no longer active' USING ERRCODE='P5401'; END IF;
   FOR field IN SELECT key FROM jsonb_each(row_data) LOOP
    IF field NOT IN ('id','targets','created_at','updated_at','last_checkin_at','last_applied_tdee_kcal','last_tdee_applied_at') AND prior->field IS DISTINCT FROM row_data->field THEN RAISE EXCEPTION 'Check-in cannot change goal settings' USING ERRCODE='22023'; END IF;
   END LOOP;
   PERFORM private.saker_sync_nutrition_put(p_owner,'nutrition_goal',row_data);
   IF p_command='record_nutrition_checkin' THEN
    PERFORM private.saker_sync_nutrition_children(p_owner,'nutrition_goal',identity,p_intent->'targets');
    PERFORM private.saker_sync_nutrition_put(p_owner,'nutrition_checkin',p_intent->'checkin');
   END IF;
  END IF;
  IF p_command='decide_effective_tdee' THEN PERFORM private.saker_sync_nutrition_put(p_owner,'nutrition_preferences',p_intent->'preferences'); END IF;
 WHEN 'set_tdee_day_decision' THEN PERFORM private.saker_sync_nutrition_put(p_owner,'tdee_day_decision',p_intent->'decision');
 WHEN 'clear_tdee_day_decision' THEN
  identity:=(p_intent->>'id')::uuid; legacy:=private.saker_sync_nutrition_legacy(p_owner,'tdee_day_decision',identity);
  IF NOT EXISTS(SELECT 1 FROM public.tdee_excluded_days WHERE user_id=p_owner AND id=legacy::bigint AND excluded_date=(p_intent->>'excluded_date')::date) THEN RAISE EXCEPTION 'TDEE day changed' USING ERRCODE='P5401'; END IF;
  PERFORM private.saker_sync_nutrition_delete(p_owner,'tdee_day_decision',identity);
 ELSE RAISE EXCEPTION 'Unknown nutrition mutation' USING ERRCODE='22023'; END CASE;
END;
$function$;
CREATE FUNCTION private.saker_sync_nutrition_effects(p_owner uuid,p_effects jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $function$
 SELECT coalesce(jsonb_agg(jsonb_build_object('entity_type',e.entity_type,'entity_id',e.entity_id,
  'version',e.server_version,'changed_at',e.changed_at,'change_type',e.change_type)
  || CASE WHEN e.record IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('record',e.record) END ORDER BY requested.ordinal),'[]'::jsonb)
 FROM jsonb_array_elements(p_effects) WITH ORDINALITY requested(effect,ordinal)
 JOIN private.sync_entities e ON e.user_id=p_owner AND e.domain='nutrition'
  AND e.entity_type=requested.effect->>'entity_type' AND e.entity_id=(requested.effect->>'entity_id')::uuid;
$function$;

ALTER FUNCTION private.saker_sync_apply_operation(uuid,uuid,bigint,jsonb,timestamptz) RENAME TO saker_sync_apply_planner_and_previous_operation;
CREATE FUNCTION private.saker_sync_apply_operation(p_user_id uuid,p_request_id uuid,p_client_version bigint,p_operation jsonb,p_server_time timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE op uuid:=(p_operation->>'operation_id')::uuid; device uuid:=(p_operation->>'device_id')::uuid;
 entity uuid:=(p_operation->>'entity_id')::uuid; kind text:=p_operation->>'entity_type'; command text:=p_operation->>'command';
 base bigint:=(p_operation->>'base_version')::bigint; digest bytea:=private.saker_sync_token_digest(p_operation::text);
 prior private.sync_receipts%ROWTYPE; current_entity private.sync_entities%ROWTYPE; effect jsonb;
 effects jsonb:=p_operation->'payload'->'effects'; result jsonb; evidence jsonb; previous jsonb;
 created timestamptz:=(p_operation->>'created_at')::timestamptz; conflict boolean:=false; legacy text; expected bigint; allow_create boolean;
BEGIN
 IF kind NOT IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision') THEN
  RETURN private.saker_sync_apply_planner_and_previous_operation(p_user_id,p_request_id,p_client_version,p_operation,p_server_time);
 END IF;
 IF p_user_id IS DISTINCT FROM private.saker_sync_require_caller() THEN
  RAISE EXCEPTION 'Nutrition caller mismatch' USING ERRCODE='42501'; END IF;
 PERFORM private.saker_sync_require_device(p_user_id,device,p_client_version);
 PERFORM private.saker_sync_validate_nutrition(p_operation);
 SELECT * INTO prior FROM private.sync_receipts WHERE user_id=p_user_id AND operation_id=op FOR UPDATE;
 IF FOUND THEN
  IF prior.request_digest<>digest THEN RETURN private.saker_sync_rejected_result(op,'operation_id_reused','The operation ID was already used for different input.'); END IF;
  IF prior.operation_result->>'operation_status'='applied' THEN RETURN prior.operation_result||jsonb_build_object('operation_status','duplicate'); END IF;
  RETURN prior.operation_result;
 END IF;
 IF created>p_server_time+interval '5 minutes' THEN result:=private.saker_sync_rejected_result(op,'operation_created_in_future','The operation timestamp is too far in the future.');
 ELSIF created<p_server_time-interval '365 days' THEN result:=private.saker_sync_rejected_result(op,'operation_receipt_expired','The operation is outside the idempotency-retention window.'); END IF;
 IF result IS NULL THEN
  -- All preconditions are checked before the first public-domain write.
  FOR effect IN SELECT value FROM jsonb_array_elements(effects) LOOP
   SELECT * INTO current_entity FROM private.sync_entities WHERE user_id=p_user_id
    AND domain='nutrition'
    AND entity_type=effect->>'entity_type' AND entity_id=(effect->>'entity_id')::uuid;
   expected:=(effect->>'base_version')::bigint;
   allow_create:=CASE effect->>'entity_type'
    WHEN 'food_log' THEN command IN ('log_food','replace_health_food_logs','ingest_device_foods')
    WHEN 'fasting_session' THEN command='start_fast'
    WHEN 'recipe' THEN command='create_recipe'
    WHEN 'custom_food' THEN command='create_custom_food'
    WHEN 'library_favorite' THEN command='set_library_favorite' AND p_operation->'payload'->'intent'->'is_favorite'='true'::jsonb
    WHEN 'nutrition_goal' THEN command='save_nutrition_goal' AND effect->>'entity_id'=p_operation->'payload'->'intent'->'plan'->>'id'
    WHEN 'nutrition_checkin' THEN command='record_nutrition_checkin'
    WHEN 'nutrition_preferences' THEN command IN ('set_nutrition_preferences','save_nutrition_goal','decide_effective_tdee')
    WHEN 'tdee_day_decision' THEN command='set_tdee_day_decision' ELSE false END;
   IF current_entity.server_version IS NULL THEN
    IF NOT (coalesce(allow_create,false) AND expected=0 AND private.saker_sync_is_uuid_v7((effect->>'entity_id')::uuid)) THEN conflict:=true; END IF;
   ELSIF current_entity.server_version<>expected THEN conflict:=true;
   ELSIF current_entity.change_type='delete' AND NOT (coalesce(allow_create,false) AND effect->>'entity_type' IN ('library_favorite','tdee_day_decision')) THEN conflict:=true;
   END IF;
  END LOOP;
  IF NOT conflict THEN
   SELECT coalesce(jsonb_object_agg(entity_type||':'||entity_id,server_version),'{}'::jsonb) INTO previous
    FROM private.sync_entities WHERE user_id=p_user_id AND domain='nutrition';
   BEGIN
    PERFORM private.saker_sync_write_nutrition(p_user_id,command,p_operation->'payload'->'intent',created);
    -- Flush captures only after the complete relationship mutation. Repeated
    -- deferred root/child events capture the same final record once.
    SET CONSTRAINTS public.saker_nutrition_capture IMMEDIATE;
    SET CONSTRAINTS public.saker_nutrition_capture DEFERRED;
    IF EXISTS(SELECT 1 FROM private.sync_entities e WHERE e.user_id=p_user_id AND e.domain='nutrition'
      AND (previous->>(e.entity_type||':'||e.entity_id))::bigint IS DISTINCT FROM e.server_version
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(effects) wanted
        WHERE wanted->>'entity_type'=e.entity_type AND wanted->>'entity_id'=e.entity_id::text)) THEN
     RAISE EXCEPTION 'Nutrition effect closure changed' USING ERRCODE='P5401'; END IF;
    -- Even a semantically unchanged declared effect consumes exactly one
    -- conditional revision. Never increment one already captured by triggers.
    FOR effect IN SELECT value FROM jsonb_array_elements(effects) LOOP
     SELECT * INTO current_entity FROM private.sync_entities WHERE user_id=p_user_id
      AND domain='nutrition'
      AND entity_type=effect->>'entity_type' AND entity_id=(effect->>'entity_id')::uuid;
     expected:=(effect->>'base_version')::bigint;
     IF current_entity.server_version IS NULL OR current_entity.server_version=expected THEN
      SELECT legacy_id INTO legacy FROM private.nutrition_sync_payloads WHERE user_id=p_user_id AND entity_type=effect->>'entity_type' AND entity_id=(effect->>'entity_id')::uuid;
      IF legacy IS NULL THEN RAISE EXCEPTION 'Nutrition effect missing after mutation' USING ERRCODE='P5401'; END IF;
      PERFORM private.saker_sync_capture_nutrition(p_user_id,effect->>'entity_type',(effect->>'entity_id')::uuid,legacy,true);
     ELSIF current_entity.server_version<>expected+1 THEN
      RAISE EXCEPTION 'Nutrition revision advanced unexpectedly' USING ERRCODE='P5401';
     END IF;
    END LOOP;
   EXCEPTION WHEN SQLSTATE 'P5401' OR unique_violation THEN conflict:=true;
    WHEN foreign_key_violation THEN result:=private.saker_sync_rejected_result(op,'nutrition_dependency_required','A referenced private dependency must be synchronized first.');
   END;
  END IF;
  IF conflict THEN
   -- A new nutrition root may have no server revision. Preserve the ordinary
   -- positive-version conflict contract and return explicit compound review.
   result:=private.saker_sync_conflict_result(p_user_id,op,'nutrition',kind,entity,base);
   IF result->>'operation_status'='rejected' THEN
    result:=private.saker_sync_rejected_result(op,'nutrition_compound_conflict','Nutrition relationships changed; review the pending nutrition edits.');
   END IF;
  END IF;
 END IF;
 evidence:=private.saker_sync_nutrition_effects(p_user_id,effects);
 IF result IS NULL THEN
  SELECT * INTO current_entity FROM private.sync_entities WHERE user_id=p_user_id AND domain='nutrition' AND entity_id=entity AND entity_type=kind;
  IF NOT FOUND THEN RAISE EXCEPTION 'Nutrition canonical capture missing' USING ERRCODE='55000'; END IF;
  result:=jsonb_build_object('operation_id',op,'operation_status','applied','server_version',current_entity.server_version,'server_record',coalesce(current_entity.record,'{}'::jsonb));
 END IF;
 result:=result||jsonb_build_object('operation_effects',evidence);
 PERFORM private.saker_sync_store_receipt(p_user_id,op,device,p_request_id,digest,'nutrition',kind,entity,command,result,p_server_time);
 RETURN result;
END;
$function$;
DO $seed$
DECLARE item record;
BEGIN
 FOR item IN
 SELECT user_id,'food_log'::text AS kind,sync_id AS sync_id,id::text AS legacy FROM public.food_logs
 UNION ALL  SELECT user_id,'fasting_session'::text AS kind,id AS sync_id,id::text AS legacy FROM public.fasting_sessions
 UNION ALL  SELECT user_id,'recipe'::text AS kind,sync_id AS sync_id,id::text AS legacy FROM public.recipes
 UNION ALL  SELECT user_id,'custom_food'::text AS kind,sync_id AS sync_id,id::text AS legacy FROM public.custom_foods
 UNION ALL  SELECT user_id,'library_favorite'::text AS kind,sync_id AS sync_id,id::text AS legacy FROM public.library_favorites
 UNION ALL  SELECT user_id,'nutrition_goal'::text AS kind,sync_id AS sync_id,id::text AS legacy FROM public.nutrition_goal_plans
 UNION ALL  SELECT user_id,'nutrition_checkin'::text AS kind,sync_id AS sync_id,id::text AS legacy FROM public.nutrition_checkins
 UNION ALL  SELECT user_id,'nutrition_preferences'::text AS kind,sync_id AS sync_id,user_id::text AS legacy FROM public.nutrition_goal_preferences
 UNION ALL  SELECT user_id,'tdee_day_decision'::text AS kind,sync_id AS sync_id,id::text AS legacy FROM public.tdee_excluded_days
 ORDER BY user_id,kind,legacy
 LOOP PERFORM private.saker_sync_capture_nutrition(item.user_id,item.kind,item.sync_id,item.legacy); END LOOP;
END;
$seed$;
REVOKE ALL ON FUNCTION private.saker_sync_nutrition_table(text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_nutrition_snapshot(uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_capture_nutrition(uuid,text,uuid,text,boolean) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_nutrition_identity() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_nutrition_changed() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_nutrition_row(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_nutrition_legacy(uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_nutrition_put(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_nutrition_delete(uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_validate_nutrition(jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_nutrition_children(uuid,text,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_nutrition_fast_window(uuid,uuid,timestamptz,timestamptz,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_nutrition_food_fast(uuid,jsonb,jsonb,boolean,boolean,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_write_nutrition(uuid,text,jsonb,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_nutrition_effects(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_apply_operation(uuid,uuid,bigint,jsonb,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
