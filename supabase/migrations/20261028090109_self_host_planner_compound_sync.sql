-- Private planner/recovery compound delivery. Local admission only.
-- Existing RLS, caller validation and legacy IDs remain authoritative.
BEGIN;
-- The domain and entity allowlists below are the union of the self-host lineage and the
-- released line's names, so a database that already holds rows written by the released
-- capture layer still accepts this migration; the self-host implementation only writes
-- the self-host names.
ALTER TABLE private.sync_streams DROP CONSTRAINT sync_streams_domain_check;
ALTER TABLE private.sync_streams ADD CONSTRAINT sync_streams_domain_check CHECK (domain IN ('weight','water','workouts','custom_exercises','routines','planner','workout','nutrition'));

ALTER TABLE private.sync_checkpoints DROP CONSTRAINT sync_checkpoints_domain_check;
ALTER TABLE private.sync_checkpoints ADD CONSTRAINT sync_checkpoints_domain_check CHECK (domain IN ('weight','water','workouts','custom_exercises','routines','planner','workout','nutrition'));

ALTER TABLE private.sync_snapshot_sessions DROP CONSTRAINT sync_snapshot_sessions_domain_check;
ALTER TABLE private.sync_snapshot_sessions ADD CONSTRAINT sync_snapshot_sessions_domain_check CHECK (domain IN ('weight','water','workouts','custom_exercises','routines','planner','workout','nutrition'));

ALTER TABLE private.sync_entities DROP CONSTRAINT sync_entities_domain_type_check;
ALTER TABLE private.sync_entities ADD CONSTRAINT sync_entities_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout') OR (domain='custom_exercises' AND entity_type='custom_exercise') OR (domain='routines' AND entity_type='routine') OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session') OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));

ALTER TABLE private.sync_changes DROP CONSTRAINT sync_changes_domain_type_check;
ALTER TABLE private.sync_changes ADD CONSTRAINT sync_changes_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout') OR (domain='custom_exercises' AND entity_type='custom_exercise') OR (domain='routines' AND entity_type='routine') OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session') OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));

ALTER TABLE private.sync_receipts DROP CONSTRAINT sync_receipts_domain_type_check;
ALTER TABLE private.sync_receipts ADD CONSTRAINT sync_receipts_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout') OR (domain='custom_exercises' AND entity_type='custom_exercise') OR (domain='routines' AND entity_type='routine') OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session') OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));

ALTER TABLE private.sync_snapshot_records DROP CONSTRAINT sync_snapshot_records_domain_type_check;
ALTER TABLE private.sync_snapshot_records ADD CONSTRAINT sync_snapshot_records_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout') OR (domain='custom_exercises' AND entity_type='custom_exercise') OR (domain='routines' AND entity_type='routine') OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session','workout') OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));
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
  IF p_domain NOT IN ('weight', 'water', 'workouts', 'custom_exercises', 'routines', 'planner', 'workout', 'nutrition') THEN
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
    WHERE item ->> 'entity_type' NOT IN ('weight_entry', 'water_entry', 'workout', 'custom_exercise', 'routine', 'training_program', 'planned_workout', 'planned_recovery', 'recovery_session')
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
  IF p_domain IS NULL OR p_domain NOT IN ('weight', 'water', 'workouts', 'custom_exercises', 'routines', 'planner') THEN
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

  IF p_domain = 'planner' OR p_after_cursor < retention_floor THEN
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

  IF v_domain_name NOT IN ('weight', 'water', 'workouts', 'custom_exercises', 'routines', 'planner') THEN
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
    'reason_code', CASE WHEN p_domain='planner' THEN 'atomic_planner_snapshot' ELSE 'cursor_expired' END,
    'snapshot_cursor', high_water_cursor,
    'resync_token', plaintext_token,
    'expires_at', expiry_time,
    'server_time', p_server_time
  );
END;
$function$;

ALTER TABLE public.training_programs ADD COLUMN IF NOT EXISTS sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.planned_workouts ADD COLUMN IF NOT EXISTS sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.planned_recovery_sessions ADD COLUMN IF NOT EXISTS sync_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX training_programs_owner_sync_id ON public.training_programs(user_id,sync_id);
CREATE UNIQUE INDEX planned_workouts_owner_sync_id ON public.planned_workouts(user_id,sync_id);
CREATE UNIQUE INDEX planned_recovery_owner_sync_id ON public.planned_recovery_sessions(user_id,sync_id);

CREATE FUNCTION private.saker_sync_planner_snapshot(p_owner uuid,p_type text,p_legacy text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE snapshot jsonb;
BEGIN
 CASE p_type
 WHEN 'training_program' THEN
  SELECT to_jsonb(p) INTO snapshot FROM public.training_programs p WHERE p.user_id=p_owner AND p.id=p_legacy::bigint;
 WHEN 'planned_workout' THEN
  SELECT to_jsonb(p) || jsonb_build_object(
   'program_sync_id',(SELECT sync_id FROM public.training_programs WHERE id=p.program_id AND user_id=p_owner),
   'superseded_by_sync_id',(SELECT sync_id FROM public.planned_workouts WHERE id=p.superseded_by_planned_workout_id AND user_id=p_owner),
   'completed_workout_sync_id',(SELECT sync_id FROM public.workouts WHERE id=p.completed_workout_id AND user_id=p_owner),
   'planned_workout_steps',coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.step_order,s.id) FROM public.planned_workout_steps s WHERE s.planned_workout_id=p.id AND s.user_id=p_owner),'[]'::jsonb),
   'planned_workout_exercises',coalesce((SELECT jsonb_agg(to_jsonb(e)||jsonb_build_object('planned_workout_sets',coalesce((SELECT jsonb_agg(to_jsonb(st) ORDER BY st.set_number,st.id) FROM public.planned_workout_sets st WHERE st.planned_workout_exercise_id=e.id),'[]'::jsonb)) ORDER BY e.order_index,e.id) FROM public.planned_workout_exercises e WHERE e.planned_workout_id=p.id AND e.user_id=p_owner),'[]'::jsonb))
  INTO snapshot FROM public.planned_workouts p WHERE p.user_id=p_owner AND p.id=p_legacy::bigint;
 WHEN 'planned_recovery' THEN
  SELECT to_jsonb(p)||jsonb_build_object('program_sync_id',(SELECT sync_id FROM public.training_programs WHERE id=p.program_id AND user_id=p_owner))
  INTO snapshot FROM public.planned_recovery_sessions p WHERE p.user_id=p_owner AND p.id=p_legacy::bigint;
 WHEN 'recovery_session' THEN
  SELECT to_jsonb(p)||jsonb_build_object('planned_recovery_sync_id',(SELECT sync_id FROM public.planned_recovery_sessions WHERE id=p.planned_recovery_session_id AND user_id=p_owner))
  INTO snapshot FROM public.recovery_sessions p WHERE p.user_id=p_owner AND p.id=p_legacy::uuid;
 ELSE RAISE EXCEPTION 'Unsupported planner entity' USING ERRCODE='22023';
 END CASE;
 RETURN snapshot;
END;
$function$;

CREATE FUNCTION private.saker_sync_capture_planner(p_owner uuid,p_type text,p_sync uuid,p_legacy text,p_force boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE snapshot jsonb; prior private.sync_entities%ROWTYPE; version bigint; canonical jsonb; kind text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_owner) THEN RETURN; END IF;
 INSERT INTO private.sync_streams(user_id,domain) VALUES(p_owner,'planner') ON CONFLICT DO NOTHING;
 PERFORM 1 FROM private.sync_streams WHERE user_id=p_owner AND domain='planner' FOR UPDATE;
 snapshot:=private.saker_sync_planner_snapshot(p_owner,p_type,p_legacy);
 SELECT * INTO prior FROM private.sync_entities WHERE user_id=p_owner AND domain='planner' AND entity_id=p_sync;
 IF FOUND AND prior.entity_type<>p_type THEN RAISE EXCEPTION 'Planner identity collision' USING ERRCODE='23505'; END IF;
 IF NOT p_force AND FOUND AND ((snapshot IS NULL AND prior.change_type='delete') OR (snapshot IS NOT NULL AND prior.change_type='upsert' AND prior.record->'snapshot'=snapshot)) THEN RETURN; END IF;
 version:=coalesce(prior.server_version,0)+1;
 kind:=CASE WHEN snapshot IS NULL THEN 'delete' ELSE 'upsert' END;
 IF snapshot IS NOT NULL THEN canonical:=jsonb_build_object('sync_id',p_sync,'server_version',version,
  'legacy_id',CASE WHEN p_type='recovery_session' THEN to_jsonb(p_legacy) ELSE to_jsonb(p_legacy::bigint) END,'snapshot',snapshot); END IF;
 PERFORM private.saker_sync_record_change(p_owner,'planner',p_type,p_sync,version,kind,canonical,clock_timestamp(),prior.server_version IS NULL);
END;
$function$;

CREATE FUNCTION private.saker_sync_planner_identity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN
 IF to_jsonb(NEW)->'id' IS DISTINCT FROM to_jsonb(OLD)->'id' OR
  NEW.user_id IS DISTINCT FROM OLD.user_id OR
  (TG_TABLE_NAME<>'recovery_sessions' AND to_jsonb(NEW)->'sync_id' IS DISTINCT FROM to_jsonb(OLD)->'sync_id') THEN
  RAISE EXCEPTION 'Planner ownership and sync identity are immutable' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END;
$function$;
CREATE FUNCTION private.saker_sync_planner_changed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE data jsonb; states jsonb; item jsonb; owner uuid; identity uuid; legacy text; kind text; parent bigint;
BEGIN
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
DO $triggers$
DECLARE name text;
BEGIN
 FOREACH name IN ARRAY ARRAY['training_programs','planned_workouts','planned_recovery_sessions','recovery_sessions'] LOOP
  EXECUTE format('CREATE TRIGGER saker_planner_identity BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION private.saker_sync_planner_identity()',name);
 END LOOP;
 FOREACH name IN ARRAY ARRAY['training_programs','planned_workouts','planned_recovery_sessions','recovery_sessions','planned_workout_exercises','planned_workout_sets','planned_workout_steps'] LOOP
  EXECUTE format('CREATE CONSTRAINT TRIGGER saker_planner_capture AFTER INSERT OR UPDATE OR DELETE ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_sync_planner_changed()',name);
 END LOOP;
END;
$triggers$;
REVOKE ALL ON FUNCTION private.saker_sync_planner_snapshot(uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_capture_planner(uuid,text,uuid,text,boolean) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_planner_identity() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_planner_changed() FROM PUBLIC,anon,authenticated,service_role;


-- Closed client intent: no caller-provided ownership, replacement records, or
-- child IDs can modify desktop-authored prescription/provenance fields.
CREATE FUNCTION private.saker_sync_validate_planner(p_operation jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE payload jsonb:=p_operation->'payload'; intent jsonb:=payload->'intent';
 effects jsonb:=payload->'effects'; effect jsonb; field text; val jsonb;
 command text:=p_operation->>'command'; keys text[]; allowed text[];
 reference text; typ text; seen text[]:=ARRAY[]::text[];
BEGIN
 IF NOT coalesce(private.saker_sync_has_exact_keys(payload,ARRAY['intent','effects']),false)
 OR jsonb_typeof(intent) IS DISTINCT FROM 'object' OR jsonb_typeof(effects) IS DISTINCT FROM 'array' THEN
  RAISE EXCEPTION 'Invalid planner payload' USING ERRCODE='22023'; END IF;
 IF jsonb_array_length(effects) NOT BETWEEN 1 AND 200 THEN
  RAISE EXCEPTION 'Invalid planner effect count' USING ERRCODE='22023'; END IF;
 FOR effect IN SELECT value FROM jsonb_array_elements(effects) LOOP
  IF NOT coalesce(private.saker_sync_has_exact_keys(effect,ARRAY['entity_type','entity_id','base_version']),false)
   OR jsonb_typeof(effect->'entity_type') IS DISTINCT FROM 'string'
   OR effect->>'entity_type' NOT IN ('training_program','planned_workout','planned_recovery','recovery_session','workout')
   OR jsonb_typeof(effect->'entity_id') IS DISTINCT FROM 'string'
   OR NOT coalesce(private.saker_sync_is_uuid_text(effect->>'entity_id'),false)
   OR jsonb_typeof(effect->'base_version') IS DISTINCT FROM 'number' THEN
   RAISE EXCEPTION 'Invalid planner effect' USING ERRCODE='22023'; END IF;
  IF (effect->>'base_version')::numeric NOT BETWEEN 0 AND 9007199254740991
   OR trunc((effect->>'base_version')::numeric)<>(effect->>'base_version')::numeric
   OR (effect->>'entity_type')||':'||(effect->>'entity_id')=ANY(seen) THEN
   RAISE EXCEPTION 'Invalid planner revision or duplicate effect' USING ERRCODE='22023'; END IF;
  seen:=array_append(seen,(effect->>'entity_type')||':'||(effect->>'entity_id'));
 END LOOP;
 IF effects->0->>'entity_type' IS DISTINCT FROM p_operation->>'entity_type'
 OR effects->0->>'entity_id' IS DISTINCT FROM p_operation->>'entity_id'
 OR effects->0->'base_version' IS DISTINCT FROM p_operation->'base_version' THEN
  RAISE EXCEPTION 'Planner primary does not match effect closure' USING ERRCODE='22023'; END IF;
 CASE command
 WHEN 'move_planned_workouts' THEN keys:=ARRAY['ids','target_date']; allowed:=ARRAY['planned_workout'];
 WHEN 'swap_planned_workouts' THEN keys:=ARRAY['a_id','b_id','permanent','a_date','b_date']; allowed:=ARRAY['planned_workout'];
 WHEN 'set_planned_workout_skipped' THEN keys:=ARRAY['plan_id','skipped']; allowed:=ARRAY['planned_workout','workout'];
 WHEN 'complete_planned_workout' THEN keys:=ARRAY['plan_id','requested_id','workout_id','health_activity_id']; allowed:=ARRAY['planned_workout','workout'];
 WHEN 'clear_planned_workout_completion' THEN keys:=ARRAY['plan_id']; allowed:=ARRAY['planned_workout','workout'];
 WHEN 'delete_planned_workouts' THEN keys:=ARRAY['ids']; allowed:=ARRAY['planned_workout','workout'];
 WHEN 'set_planned_recovery_completed' THEN keys:=ARRAY['plan_id','completed']; allowed:=ARRAY['planned_recovery'];
 WHEN 'log_recovery_session' THEN keys:=ARRAY['session_id','request_id','recovery_type','started_at','ended_at','source','plan_id','notes','temperature_celsius']; allowed:=ARRAY['recovery_session','planned_recovery'];
 WHEN 'update_recovery_session' THEN keys:=ARRAY['session_id','started_at','ended_at','notes','temperature_celsius']; allowed:=ARRAY['recovery_session','planned_recovery'];
 WHEN 'delete_recovery_session' THEN keys:=ARRAY['session_id']; allowed:=ARRAY['recovery_session','planned_recovery'];
 ELSE RAISE EXCEPTION 'Unsupported planner command' USING ERRCODE='22023';
 END CASE;
 IF NOT coalesce(private.saker_sync_has_exact_keys(intent,keys),false)
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(effects) e WHERE NOT (e->>'entity_type'=ANY(allowed))) THEN
  RAISE EXCEPTION 'Unexpected planner fields or effects' USING ERRCODE='22023'; END IF;
 FOR field,val IN SELECT * FROM jsonb_each(intent) LOOP
  IF val='null'::jsonb THEN
   IF field IN ('notes','temperature_celsius','workout_id','health_activity_id')
    OR (field='plan_id' AND command='log_recovery_session')
    OR (field IN ('a_date','b_date') AND intent->'permanent'='true'::jsonb) THEN CONTINUE; END IF;
   RAISE EXCEPTION 'Required planner intent is null' USING ERRCODE='22023';
  END IF;
  IF field IN ('plan_id','a_id','b_id','requested_id','session_id','request_id','workout_id') THEN
   IF jsonb_typeof(val)<>'string' OR NOT coalesce(private.saker_sync_is_uuid_text(val#>>'{}'),false) THEN
    RAISE EXCEPTION 'Invalid planner identity' USING ERRCODE='22023'; END IF;
  ELSIF field IN ('skipped','completed','permanent') THEN
   IF jsonb_typeof(val)<>'boolean' THEN RAISE EXCEPTION 'Invalid planner flag' USING ERRCODE='22023'; END IF;
  ELSIF field IN ('a_date','b_date','target_date') THEN
   IF jsonb_typeof(val)<>'string' OR val#>>'{}' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    OR (val#>>'{}')::date::text<>val#>>'{}' THEN RAISE EXCEPTION 'Invalid planner date' USING ERRCODE='22023'; END IF;
  ELSIF field IN ('started_at','ended_at') THEN
   IF jsonb_typeof(val)<>'string' OR NOT coalesce(private.saker_sync_is_offset_timestamp(val#>>'{}'),false)
    OR val#>>'{}' ~ '\.[0-9]{7}' THEN RAISE EXCEPTION 'Invalid recovery instant' USING ERRCODE='22023'; END IF;
  ELSIF field='health_activity_id' THEN
   IF jsonb_typeof(val)<>'number' OR (val#>>'{}')::numeric NOT BETWEEN 1 AND 9007199254740991
    OR trunc((val#>>'{}')::numeric)<>(val#>>'{}')::numeric THEN RAISE EXCEPTION 'Invalid health reference' USING ERRCODE='22023'; END IF;
  ELSIF field='temperature_celsius' THEN
   IF jsonb_typeof(val)<>'number' THEN RAISE EXCEPTION 'Invalid temperature' USING ERRCODE='22023'; END IF;
  ELSIF field='ids' THEN
   IF jsonb_typeof(val)<>'array' THEN RAISE EXCEPTION 'Invalid planner IDs' USING ERRCODE='22023'; END IF;
   IF jsonb_array_length(val) NOT BETWEEN 1 AND 200 OR
    (SELECT count(*)<>count(DISTINCT value) FROM jsonb_array_elements(val)) THEN
    RAISE EXCEPTION 'Invalid planner ID count' USING ERRCODE='22023'; END IF;
   FOR reference IN SELECT value FROM jsonb_array_elements_text(val) LOOP
    IF NOT coalesce(private.saker_sync_is_uuid_text(reference),false) OR NOT ('planned_workout:'||reference=ANY(seen)) THEN
     RAISE EXCEPTION 'Missing planner conditional identity' USING ERRCODE='22023'; END IF;
   END LOOP;
  ELSE
   IF jsonb_typeof(val)<>'string' OR length(val#>>'{}')>16384 THEN
    RAISE EXCEPTION 'Invalid recovery text' USING ERRCODE='22023'; END IF;
  END IF;
  typ:=CASE field WHEN 'a_id' THEN 'planned_workout' WHEN 'b_id' THEN 'planned_workout'
   WHEN 'workout_id' THEN 'workout' WHEN 'plan_id' THEN CASE WHEN allowed[1]='planned_workout' THEN 'planned_workout' ELSE 'planned_recovery' END
   WHEN 'session_id' THEN 'recovery_session' ELSE NULL END;
  IF typ IS NOT NULL AND NOT (typ||':'||(val#>>'{}')=ANY(seen))
   AND NOT (field='session_id' AND command='log_recovery_session' AND intent->>'plan_id' IS NOT NULL
     AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(effects) e WHERE e->>'entity_type'='recovery_session')) THEN
   RAISE EXCEPTION 'Intent reference omitted from conditional effects' USING ERRCODE='22023'; END IF;
 END LOOP;
 IF command='move_planned_workouts' AND jsonb_array_length(intent->'ids')<>jsonb_array_length(effects)
 OR command='swap_planned_workouts' AND (jsonb_array_length(effects)<>2 OR intent->>'a_id'=intent->>'b_id'
   OR (intent->'permanent'='true'::jsonb AND (intent->>'a_date' IS NOT NULL OR intent->>'b_date' IS NOT NULL)))
 OR command='set_planned_recovery_completed' AND jsonb_array_length(effects)<>1
 OR command='complete_planned_workout' AND intent->>'workout_id' IS NOT NULL AND intent->>'health_activity_id' IS NOT NULL THEN
  RAISE EXCEPTION 'Invalid compound intent' USING ERRCODE='22023'; END IF;
 IF command IN ('log_recovery_session','update_recovery_session') AND
  ((intent->>'ended_at')::timestamptz<=(intent->>'started_at')::timestamptz
   OR extract(epoch FROM ((intent->>'ended_at')::timestamptz-(intent->>'started_at')::timestamptz))>2147483647) THEN
  RAISE EXCEPTION 'Invalid recovery interval' USING ERRCODE='22023'; END IF;
 IF command='log_recovery_session' AND (intent->>'recovery_type' NOT IN ('stretch','foam_roll','sauna','cold_plunge','massage','yoga')
  OR intent->>'source' NOT IN ('timer_planned','timer_manual','manual_planned','manual_unscheduled')) THEN
  RAISE EXCEPTION 'Invalid recovery type or source' USING ERRCODE='22023'; END IF;
END;
$function$;

-- Resolve references only under the authenticated owner. Missing or foreign
-- aliases never become an authority to mutate a row with the same numeric ID.
CREATE FUNCTION private.saker_sync_planner_legacy(p_owner uuid,p_type text,p_sync uuid)
RETURNS bigint LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE target bigint;
BEGIN
 CASE p_type
 WHEN 'planned_workout' THEN SELECT id INTO target FROM public.planned_workouts WHERE user_id=p_owner AND sync_id=p_sync;
 WHEN 'planned_recovery' THEN SELECT id INTO target FROM public.planned_recovery_sessions WHERE user_id=p_owner AND sync_id=p_sync;
 WHEN 'workout' THEN SELECT id INTO target FROM public.workouts WHERE user_id=p_owner AND sync_id=p_sync;
 ELSE RAISE EXCEPTION 'Unsupported planner reference' USING ERRCODE='22023';
 END CASE;
 IF target IS NULL THEN RAISE EXCEPTION 'Planner reference unavailable' USING ERRCODE='23503'; END IF;
 RETURN target;
END;
$function$;
CREATE FUNCTION private.saker_sync_planner_effects(p_owner uuid,p_effects jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $function$
 SELECT coalesce(jsonb_agg(jsonb_build_object('entity_type',e.entity_type,'entity_id',e.entity_id,
  'version',e.server_version,'changed_at',e.changed_at,'change_type',e.change_type)
  || CASE WHEN e.record IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('record',e.record) END ORDER BY requested.ordinal),'[]'::jsonb)
 FROM jsonb_array_elements(p_effects) WITH ORDINALITY requested(effect,ordinal)
 JOIN private.sync_entities e ON e.user_id=p_owner AND e.domain=CASE WHEN requested.effect->>'entity_type'='workout' THEN 'workouts' ELSE 'planner' END
  AND e.entity_type=requested.effect->>'entity_type' AND e.entity_id=(requested.effect->>'entity_id')::uuid;
$function$;

CREATE FUNCTION private.saker_sync_write_planner(p_owner uuid,p_command text,p_intent jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE target bigint; requested bigint; other bigint; workout bigint; ids bigint[]; item text;
 session uuid; existing public.recovery_sessions%ROWTYPE; planned public.planned_recovery_sessions%ROWTYPE;
 response jsonb;
BEGIN
 IF p_owner IS DISTINCT FROM private.saker_sync_require_caller() THEN
  RAISE EXCEPTION 'Planner caller mismatch' USING ERRCODE='42501'; END IF;
 IF p_command IN ('move_planned_workouts','delete_planned_workouts') THEN
  ids:=ARRAY[]::bigint[];
  FOR item IN SELECT value FROM jsonb_array_elements_text(p_intent->'ids') LOOP
   ids:=array_append(ids,private.saker_sync_planner_legacy(p_owner,'planned_workout',item::uuid));
  END LOOP;
 ELSIF p_command='swap_planned_workouts' THEN
  target:=private.saker_sync_planner_legacy(p_owner,'planned_workout',(p_intent->>'a_id')::uuid);
  other:=private.saker_sync_planner_legacy(p_owner,'planned_workout',(p_intent->>'b_id')::uuid);
 ELSIF p_intent->>'plan_id' IS NOT NULL THEN
  target:=private.saker_sync_planner_legacy(p_owner,
   CASE WHEN p_command IN ('log_recovery_session','set_planned_recovery_completed') THEN 'planned_recovery' ELSE 'planned_workout' END,
   (p_intent->>'plan_id')::uuid);
 END IF;
 CASE p_command
 WHEN 'move_planned_workouts' THEN PERFORM public.move_planned_workouts_to_date(ids,(p_intent->>'target_date')::date);
 WHEN 'swap_planned_workouts' THEN PERFORM public.swap_planned_workouts(target,other,(p_intent->>'permanent')::boolean,(p_intent->>'a_date')::date,(p_intent->>'b_date')::date);
 WHEN 'complete_planned_workout' THEN
  requested:=private.saker_sync_planner_legacy(p_owner,'planned_workout',(p_intent->>'requested_id')::uuid);
  IF p_intent->>'workout_id' IS NOT NULL THEN
   workout:=private.saker_sync_planner_legacy(p_owner,'workout',(p_intent->>'workout_id')::uuid);
  END IF;
  response:=public.complete_planned_workout(requested,workout,(p_intent->>'health_activity_id')::bigint);
  IF (response->>'planned_workout_id')::bigint IS DISTINCT FROM target THEN
   RAISE EXCEPTION 'Planner lineage changed' USING ERRCODE='P5401'; END IF;
 WHEN 'clear_planned_workout_completion' THEN
  UPDATE public.workouts SET planned_workout_id=NULL WHERE user_id=p_owner AND planned_workout_id=target;
  PERFORM public.clear_planned_workout_completion(target);
 WHEN 'set_planned_workout_skipped' THEN
  IF (p_intent->>'skipped')::boolean THEN
   UPDATE public.workouts SET planned_workout_id=NULL WHERE user_id=p_owner AND planned_workout_id=target;
   PERFORM public.clear_planned_workout_completion(target);
  END IF;
  UPDATE public.planned_workouts SET is_skipped=(p_intent->>'skipped')::boolean,updated_at=clock_timestamp() WHERE user_id=p_owner AND id=target;
 WHEN 'delete_planned_workouts' THEN
  UPDATE public.workouts SET planned_workout_id=NULL WHERE user_id=p_owner AND planned_workout_id=ANY(ids);
  UPDATE public.planned_workouts SET superseded_by_planned_workout_id=NULL,updated_at=clock_timestamp()
   WHERE user_id=p_owner AND superseded_by_planned_workout_id=ANY(ids) AND NOT(id=ANY(ids));
  DELETE FROM public.planned_workouts WHERE user_id=p_owner AND id=ANY(ids);
 WHEN 'set_planned_recovery_completed' THEN
  UPDATE public.planned_recovery_sessions SET is_completed=(p_intent->>'completed')::boolean,updated_at=clock_timestamp() WHERE user_id=p_owner AND id=target;
 WHEN 'log_recovery_session' THEN
  session:=(p_intent->>'session_id')::uuid;
  IF target IS NOT NULL THEN
   SELECT * INTO planned FROM public.planned_recovery_sessions WHERE user_id=p_owner AND id=target;
   IF planned.recovery_type IS DISTINCT FROM p_intent->>'recovery_type' THEN
    RAISE EXCEPTION 'Recovery type changed' USING ERRCODE='P5401'; END IF;
   SELECT * INTO existing FROM public.recovery_sessions WHERE user_id=p_owner AND planned_recovery_session_id=target;
   IF FOUND AND existing.id<>session THEN RAISE EXCEPTION 'Planned recovery already logged' USING ERRCODE='P5401'; END IF;
  END IF;
  IF existing.id IS NULL THEN
   IF NOT private.saker_sync_is_uuid_v7(session) THEN RAISE EXCEPTION 'New recovery identity requires UUIDv7' USING ERRCODE='22023'; END IF;
   INSERT INTO public.recovery_sessions(id,user_id,recovery_type,started_at,ended_at,duration_seconds,source,planned_recovery_session_id,notes,temperature_celsius)
   VALUES(session,p_owner,p_intent->>'recovery_type',(p_intent->>'started_at')::timestamptz,(p_intent->>'ended_at')::timestamptz,
    greatest(round(extract(epoch FROM ((p_intent->>'ended_at')::timestamptz-(p_intent->>'started_at')::timestamptz)))::integer,1),
    p_intent->>'source',target,nullif(btrim(coalesce(p_intent->>'notes','')),''),(p_intent->>'temperature_celsius')::double precision);
  END IF;
  IF target IS NOT NULL THEN
   UPDATE public.planned_recovery_sessions SET is_completed=true,updated_at=clock_timestamp() WHERE user_id=p_owner AND id=target;
  END IF;
 WHEN 'update_recovery_session' THEN
  PERFORM public.update_recovery_session((p_intent->>'session_id')::uuid,(p_intent->>'started_at')::timestamptz,
   (p_intent->>'ended_at')::timestamptz,p_intent->>'notes',(p_intent->>'temperature_celsius')::double precision);
 WHEN 'delete_recovery_session' THEN PERFORM public.delete_recovery_session((p_intent->>'session_id')::uuid);
 ELSE RAISE EXCEPTION 'Unsupported planner command' USING ERRCODE='22023';
 END CASE;
END;
$function$;
ALTER FUNCTION private.saker_sync_apply_operation(uuid,uuid,bigint,jsonb,timestamptz) RENAME TO saker_sync_apply_routine_custom_workout_weight_water_operation;
CREATE FUNCTION private.saker_sync_apply_operation(p_user_id uuid,p_request_id uuid,p_client_version bigint,p_operation jsonb,p_server_time timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE op uuid:=(p_operation->>'operation_id')::uuid; device uuid:=(p_operation->>'device_id')::uuid;
 entity uuid:=(p_operation->>'entity_id')::uuid; kind text:=p_operation->>'entity_type'; command text:=p_operation->>'command';
 base bigint:=(p_operation->>'base_version')::bigint; digest bytea:=private.saker_sync_token_digest(p_operation::text);
 prior private.sync_receipts%ROWTYPE; current_entity private.sync_entities%ROWTYPE; effect jsonb;
 effects jsonb:=p_operation->'payload'->'effects'; result jsonb; evidence jsonb; previous jsonb;
 created timestamptz:=(p_operation->>'created_at')::timestamptz; conflict boolean:=false; legacy text; expected bigint;
BEGIN
 IF kind NOT IN ('training_program','planned_workout','planned_recovery','recovery_session') THEN
  RETURN private.saker_sync_apply_routine_custom_workout_weight_water_operation(p_user_id,p_request_id,p_client_version,p_operation,p_server_time);
 END IF;
 IF p_user_id IS DISTINCT FROM private.saker_sync_require_caller() THEN
  RAISE EXCEPTION 'Planner caller mismatch' USING ERRCODE='42501'; END IF;
 PERFORM private.saker_sync_require_device(p_user_id,device,p_client_version);
 PERFORM private.saker_sync_validate_planner(p_operation);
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
    AND domain=CASE WHEN effect->>'entity_type'='workout' THEN 'workouts' ELSE 'planner' END
    AND entity_type=effect->>'entity_type' AND entity_id=(effect->>'entity_id')::uuid;
   expected:=(effect->>'base_version')::bigint;
   IF NOT FOUND THEN
    IF NOT (command='log_recovery_session' AND effect->>'entity_type'='recovery_session' AND expected=0
      AND effect->>'entity_id'=p_operation->'payload'->'intent'->>'session_id'
      AND private.saker_sync_is_uuid_v7((effect->>'entity_id')::uuid)) THEN conflict:=true; END IF;
   ELSIF current_entity.change_type='delete' OR current_entity.server_version<>expected THEN conflict:=true;
   END IF;
  END LOOP;
  IF NOT conflict THEN
   SELECT coalesce(jsonb_object_agg(entity_type||':'||entity_id,server_version),'{}'::jsonb) INTO previous
    FROM private.sync_entities WHERE user_id=p_user_id AND domain IN ('planner','workouts');
   BEGIN
    PERFORM private.saker_sync_write_planner(p_user_id,command,p_operation->'payload'->'intent');
    -- Flush captures only after the complete relationship mutation. Repeated
    -- deferred root/child events capture the same final record once.
    SET CONSTRAINTS public.saker_planner_capture,public.saker_sync_workout_changed IMMEDIATE;
    SET CONSTRAINTS public.saker_planner_capture,public.saker_sync_workout_changed DEFERRED;
    IF EXISTS(SELECT 1 FROM private.sync_entities e WHERE e.user_id=p_user_id AND e.domain IN ('planner','workouts')
      AND (previous->>(e.entity_type||':'||e.entity_id))::bigint IS DISTINCT FROM e.server_version
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(effects) wanted
        WHERE wanted->>'entity_type'=e.entity_type AND wanted->>'entity_id'=e.entity_id::text)) THEN
     RAISE EXCEPTION 'Planner effect closure changed' USING ERRCODE='P5401'; END IF;
    -- Even a semantically unchanged declared effect consumes exactly one
    -- conditional revision. Never increment one already captured by triggers.
    FOR effect IN SELECT value FROM jsonb_array_elements(effects) LOOP
     SELECT * INTO current_entity FROM private.sync_entities WHERE user_id=p_user_id
      AND domain=CASE WHEN effect->>'entity_type'='workout' THEN 'workouts' ELSE 'planner' END
      AND entity_type=effect->>'entity_type' AND entity_id=(effect->>'entity_id')::uuid;
     expected:=(effect->>'base_version')::bigint;
     IF NOT FOUND THEN RAISE EXCEPTION 'Planner effect missing after mutation' USING ERRCODE='P5401'; END IF;
     IF current_entity.server_version=expected THEN
      legacy:=current_entity.record->>'legacy_id';
      IF current_entity.entity_type='workout' THEN
       PERFORM private.saker_sync_capture_workout(p_user_id,current_entity.entity_id,legacy::bigint,true);
      ELSE PERFORM private.saker_sync_capture_planner(p_user_id,current_entity.entity_type,current_entity.entity_id,legacy,true);
      END IF;
     ELSIF current_entity.server_version<>expected+1 THEN
      RAISE EXCEPTION 'Planner revision advanced unexpectedly' USING ERRCODE='P5401';
     END IF;
    END LOOP;
   EXCEPTION WHEN SQLSTATE 'P5401' OR unique_violation THEN conflict:=true;
    WHEN foreign_key_violation THEN result:=private.saker_sync_rejected_result(op,'planner_dependency_required','A referenced private dependency must be synchronized first.');
   END;
  END IF;
  IF conflict THEN
   -- A new recovery session may have no server revision. Preserve the ordinary
   -- positive-version conflict contract and return explicit compound review.
   result:=private.saker_sync_conflict_result(p_user_id,op,'planner',kind,entity,base);
   IF result->>'operation_status'='rejected' THEN
    result:=private.saker_sync_rejected_result(op,'planner_compound_conflict','The planner relationships changed; review the whole operation.');
   END IF;
  END IF;
 END IF;
 evidence:=private.saker_sync_planner_effects(p_user_id,effects);
 IF result IS NULL THEN
  SELECT * INTO current_entity FROM private.sync_entities WHERE user_id=p_user_id AND domain='planner' AND entity_id=entity AND entity_type=kind;
  IF NOT FOUND THEN RAISE EXCEPTION 'Planner canonical capture missing' USING ERRCODE='55000'; END IF;
  result:=jsonb_build_object('operation_id',op,'operation_status','applied','server_version',current_entity.server_version,'server_record',coalesce(current_entity.record,'{}'::jsonb));
 END IF;
 result:=result||jsonb_build_object('operation_effects',evidence);
 PERFORM private.saker_sync_store_receipt(p_user_id,op,device,p_request_id,digest,'planner',kind,entity,command,result,p_server_time);
 RETURN result;
END;
$function$;
-- Seed existing private roots without changing legacy IDs or publishing data.
DO $seed$
DECLARE item record;
BEGIN
 FOR item IN
  SELECT user_id,'training_program'::text AS kind,sync_id,id::text AS legacy FROM public.training_programs
  UNION ALL SELECT user_id,'planned_workout',sync_id,id::text FROM public.planned_workouts
  UNION ALL SELECT user_id,'planned_recovery',sync_id,id::text FROM public.planned_recovery_sessions
  UNION ALL SELECT user_id,'recovery_session',id,id::text FROM public.recovery_sessions
  ORDER BY user_id,kind,legacy
 LOOP PERFORM private.saker_sync_capture_planner(item.user_id,item.kind,item.sync_id,item.legacy); END LOOP;
END;
$seed$;
REVOKE ALL ON FUNCTION private.saker_sync_validate_planner(jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_planner_legacy(uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_planner_effects(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_write_planner(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_apply_operation(uuid,uuid,bigint,jsonb,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
