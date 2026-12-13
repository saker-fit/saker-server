-- Private custom exercise delivery. Forward-only; local acceptance does not activate production.
BEGIN;
-- The domain and entity allowlists below are the union of the self-host lineage and the
-- released line's names, so a database that already holds rows written by the released
-- capture layer still accepts this migration; the self-host implementation only writes
-- the self-host names.
ALTER TABLE private.sync_streams DROP CONSTRAINT sync_streams_domain_check;
ALTER TABLE private.sync_streams ADD CONSTRAINT sync_streams_domain_check CHECK (domain IN ('weight','water','workouts','custom_exercises','workout','nutrition','planner'));

ALTER TABLE private.sync_checkpoints DROP CONSTRAINT sync_checkpoints_domain_check;
ALTER TABLE private.sync_checkpoints ADD CONSTRAINT sync_checkpoints_domain_check CHECK (domain IN ('weight','water','workouts','custom_exercises','workout','nutrition','planner'));

ALTER TABLE private.sync_snapshot_sessions DROP CONSTRAINT sync_snapshot_sessions_domain_check;
ALTER TABLE private.sync_snapshot_sessions ADD CONSTRAINT sync_snapshot_sessions_domain_check CHECK (domain IN ('weight','water','workouts','custom_exercises','workout','nutrition','planner'));

ALTER TABLE private.sync_entities DROP CONSTRAINT sync_entities_domain_type_check;
ALTER TABLE private.sync_entities ADD CONSTRAINT sync_entities_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout') OR (domain='custom_exercises' AND entity_type='custom_exercise' OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));

ALTER TABLE private.sync_changes DROP CONSTRAINT sync_changes_domain_type_check;
ALTER TABLE private.sync_changes ADD CONSTRAINT sync_changes_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout') OR (domain='custom_exercises' AND entity_type='custom_exercise' OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));

ALTER TABLE private.sync_receipts DROP CONSTRAINT sync_receipts_domain_type_check;
ALTER TABLE private.sync_receipts ADD CONSTRAINT sync_receipts_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout') OR (domain='custom_exercises' AND entity_type='custom_exercise' OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));

ALTER TABLE private.sync_snapshot_records DROP CONSTRAINT sync_snapshot_records_domain_type_check;
ALTER TABLE private.sync_snapshot_records ADD CONSTRAINT sync_snapshot_records_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout') OR (domain='custom_exercises' AND entity_type='custom_exercise' OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));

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
  IF p_domain NOT IN ('weight', 'water', 'workouts', 'custom_exercises', 'workout', 'nutrition', 'planner') THEN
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
    WHERE item ->> 'entity_type' NOT IN ('weight_entry', 'water_entry', 'workout', 'custom_exercise')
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
    WHERE item ->> 'entity_type' IN ('custom_exercise','workout')) THEN
    LOCK TABLE public.user_exercises IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' = 'workout') THEN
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
      END AS domain
      FROM pg_catalog.jsonb_array_elements(commands) AS item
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
  IF p_domain IS NULL OR p_domain NOT IN ('weight', 'water', 'workouts', 'custom_exercises') THEN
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

  IF p_after_cursor < retention_floor THEN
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
        pg_catalog.jsonb_strip_nulls(
          pg_catalog.jsonb_build_object(
            'cursor', page.cursor,
            'entity_type', page.entity_type,
            'entity_id', page.entity_id,
            'change_type', page.change_type,
            'version', page.server_version,
            'changed_at', page.changed_at,
            'record', page.record
          )
        ) ORDER BY page.cursor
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

  IF v_domain_name NOT IN ('weight', 'water', 'workouts', 'custom_exercises') THEN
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

  RETURN pg_catalog.jsonb_strip_nulls(
    pg_catalog.jsonb_build_object(
      'domain', v_domain_name,
      'snapshot_cursor', v_snapshot_cursor,
      'has_more', v_has_more,
      'server_time', v_server_time,
      'records', v_page_records,
      'next_page_token', CASE WHEN v_has_more THEN v_next_token END
    )
  );
END;
$function$;



CREATE FUNCTION private.saker_sync_validate_custom_exercise(p_payload jsonb,p_entity uuid,p_delete boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE field text; item jsonb;
BEGIN
 IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR p_payload->>'id' IS DISTINCT FROM p_entity::text THEN
  RAISE EXCEPTION 'Custom exercise identity mismatch' USING ERRCODE='22023'; END IF;
 IF p_delete THEN
  IF NOT private.saker_sync_has_exact_keys(p_payload,ARRAY['id']::text[]) THEN RAISE EXCEPTION 'Invalid custom exercise delete' USING ERRCODE='22023'; END IF;
  RETURN;
 END IF;
 IF NOT p_payload ?& ARRAY['id','slug','canonical_name','equipment','primary_muscle','secondary_muscles','movement_pattern','plane_of_motion','laterality','logged_metrics']::text[] OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_payload) k WHERE NOT k=ANY(ARRAY['id','slug','canonical_name','equipment','variation','position','grip','primary_muscle','secondary_muscles','movement_pattern','plane_of_motion','laterality','logged_metrics']::text[])) THEN
  RAISE EXCEPTION 'Invalid custom exercise fields' USING ERRCODE='22023'; END IF;
 FOREACH field IN ARRAY ARRAY['slug','canonical_name','equipment','variation','position','grip','primary_muscle','movement_pattern','plane_of_motion','laterality']::text[] LOOP
  IF (p_payload->field IS NULL OR p_payload->field='null'::jsonb) AND field=ANY(ARRAY['variation','position','grip']) THEN CONTINUE; END IF;
  IF jsonb_typeof(p_payload->field) IS DISTINCT FROM 'string' OR length(p_payload->>field)>4096 THEN RAISE EXCEPTION 'Invalid custom exercise text' USING ERRCODE='22023'; END IF;
 END LOOP;
 IF btrim(p_payload->>'canonical_name')='' OR p_payload->>'slug' !~ '^[a-z0-9]+(-[a-z0-9]+)*$' THEN RAISE EXCEPTION 'Invalid custom exercise name' USING ERRCODE='22023'; END IF;
 IF p_payload->>'equipment' IS NOT NULL AND NOT (p_payload->>'equipment')=ANY(ARRAY['Barbell','Dumbbell','Cable','Selectorized Machine','Plate-Loaded Machine','Bodyweight','Kettlebell','Smith Machine','Sandbag','Medicine Ball','Trap Bar','EZ Bar','Bands','Cardio Machine','Plate','Suspension','Other']::text[]) THEN RAISE EXCEPTION 'Invalid custom exercise choice' USING ERRCODE='22023'; END IF;
 IF p_payload->>'primary_muscle' IS NOT NULL AND NOT (p_payload->>'primary_muscle')=ANY(ARRAY['Chest','Lats','Upper Back','Lower Back','Front Delts','Side Delts','Rear Delts','Biceps','Triceps','Forearms','Abs','Obliques','Quads','Hamstrings','Glutes','Calves','Shins','Neck','Traps','Abductors','Adductors','Full Body','Cardio']::text[]) THEN RAISE EXCEPTION 'Invalid custom exercise choice' USING ERRCODE='22023'; END IF;
 IF p_payload->>'variation' IS NOT NULL AND NOT (p_payload->>'variation')=ANY(ARRAY['Base','Incline','Decline','Romanian','Bulgarian Split','Deficit','Pause','Tempo','Sumo','Conventional','Front','Goblet','Zercher','Close-Grip','Wide-Grip','Neutral-Grip','Reverse-Grip','Box','Pin','Spoto','Snatch-Grip','Clean-Grip','Assisted','Weighted','Single-Arm','Single-Leg']::text[]) THEN RAISE EXCEPTION 'Invalid custom exercise choice' USING ERRCODE='22023'; END IF;
 IF p_payload->>'position' IS NOT NULL AND NOT (p_payload->>'position')=ANY(ARRAY['Seated','Standing','Lying','Kneeling','Half-Kneeling','Chest-Supported','Prone','Supine']::text[]) THEN RAISE EXCEPTION 'Invalid custom exercise choice' USING ERRCODE='22023'; END IF;
 IF p_payload->>'movement_pattern' IS NOT NULL AND NOT (p_payload->>'movement_pattern')=ANY(ARRAY['Horizontal Push','Vertical Push','Horizontal Pull','Vertical Pull','Squat','Hinge','Lunge','Carry','Isolation','Core','Locomotion']::text[]) THEN RAISE EXCEPTION 'Invalid custom exercise choice' USING ERRCODE='22023'; END IF;
 IF p_payload->>'plane_of_motion' IS NOT NULL AND NOT (p_payload->>'plane_of_motion')=ANY(ARRAY['Sagittal','Frontal','Transverse','Multi-Planar']::text[]) THEN RAISE EXCEPTION 'Invalid custom exercise choice' USING ERRCODE='22023'; END IF;

 IF NOT (p_payload->>'laterality')=ANY(ARRAY['Bilateral','Unilateral']) OR (p_payload->>'grip' IS NOT NULL AND NOT (p_payload->>'grip')=ANY(ARRAY['Neutral','Overhand','Underhand','Mixed'])) THEN RAISE EXCEPTION 'Invalid custom exercise choice' USING ERRCODE='22023'; END IF;
 FOREACH field IN ARRAY ARRAY['secondary_muscles','logged_metrics'] LOOP
  IF jsonb_typeof(p_payload->field) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid custom exercise list' USING ERRCODE='22023'; END IF;
  IF jsonb_array_length(p_payload->field)>64 OR (field='logged_metrics' AND jsonb_array_length(p_payload->field)=0) THEN RAISE EXCEPTION 'Invalid custom exercise list size' USING ERRCODE='22023'; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_payload->field) LOOP
   IF jsonb_typeof(item)<>'string' OR (field='logged_metrics' AND NOT (item#>>'{}')=ANY(ARRAY['weight','reps','time','distance','calories']::text[])) OR (field='secondary_muscles' AND (NOT (item#>>'{}')=ANY(ARRAY['Chest','Lats','Upper Back','Lower Back','Front Delts','Side Delts','Rear Delts','Biceps','Triceps','Forearms','Abs','Obliques','Quads','Hamstrings','Glutes','Calves','Shins','Neck','Traps','Abductors','Adductors','Full Body','Cardio']::text[]) OR item#>>'{}'=p_payload->>'primary_muscle')) THEN RAISE EXCEPTION 'Invalid custom exercise list member' USING ERRCODE='22023'; END IF;
  END LOOP;
 END LOOP;
END;
$function$;

CREATE FUNCTION private.saker_sync_capture_custom_exercise(p_owner uuid,p_entity uuid,p_force boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE snapshot jsonb; prior private.sync_entities%ROWTYPE; version bigint; record jsonb; kind text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_owner) THEN RETURN; END IF;
 INSERT INTO private.sync_streams(user_id,domain) VALUES(p_owner,'custom_exercises') ON CONFLICT DO NOTHING;
 PERFORM 1 FROM private.sync_streams WHERE user_id=p_owner AND domain='custom_exercises' FOR UPDATE;
 SELECT to_jsonb(e)-'user_id' INTO snapshot FROM public.user_exercises e WHERE e.id=p_entity AND e.user_id=p_owner;
 SELECT * INTO prior FROM private.sync_entities WHERE user_id=p_owner AND domain='custom_exercises' AND entity_id=p_entity;
 IF NOT p_force AND FOUND AND ((snapshot IS NULL AND prior.change_type='delete') OR (snapshot IS NOT NULL AND prior.change_type='upsert' AND prior.record->'snapshot'=snapshot)) THEN RETURN; END IF;
 version:=coalesce(prior.server_version,0)+1;
 kind:=CASE WHEN snapshot IS NULL THEN 'delete' ELSE 'upsert' END;
 IF snapshot IS NOT NULL THEN record:=jsonb_build_object('sync_id',p_entity,'server_version',version,'legacy_id',p_entity,'snapshot',snapshot); END IF;
 PERFORM private.saker_sync_record_change(p_owner,'custom_exercises','custom_exercise',p_entity,version,kind,record,clock_timestamp(),prior.server_version IS NULL);
END;
$function$;
CREATE FUNCTION private.saker_sync_custom_exercise_identity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
 IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN RAISE EXCEPTION 'Custom exercise identity and owner are immutable' USING ERRCODE='22023'; END IF;
 RETURN NEW;
END;
$function$;
CREATE FUNCTION private.saker_sync_custom_exercise_changed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
 IF TG_OP='DELETE' THEN PERFORM private.saker_sync_capture_custom_exercise(OLD.user_id,OLD.id,false);
 ELSE PERFORM private.saker_sync_capture_custom_exercise(NEW.user_id,NEW.id,false); END IF;
 RETURN NULL;
END;
$function$;
CREATE TRIGGER saker_sync_custom_exercise_identity BEFORE UPDATE ON public.user_exercises FOR EACH ROW EXECUTE FUNCTION private.saker_sync_custom_exercise_identity();
CREATE CONSTRAINT TRIGGER saker_sync_custom_exercise_changed AFTER INSERT OR UPDATE OR DELETE ON public.user_exercises DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_sync_custom_exercise_changed();

CREATE FUNCTION private.saker_sync_write_custom_exercise(p_owner uuid,p_entity uuid,p_payload jsonb,p_create boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE definition public.user_exercises%ROWTYPE;
BEGIN
 definition:=jsonb_populate_record(NULL::public.user_exercises,p_payload);
 IF p_create THEN
  INSERT INTO public.user_exercises(id,user_id,slug,canonical_name,equipment,variation,position,grip,primary_muscle,secondary_muscles,movement_pattern,plane_of_motion,laterality,logged_metrics) VALUES(p_entity,p_owner,definition.slug,definition.canonical_name,definition.equipment,definition.variation,definition.position,definition.grip,definition.primary_muscle,definition.secondary_muscles,definition.movement_pattern,definition.plane_of_motion,definition.laterality,definition.logged_metrics);
 ELSE
  UPDATE public.user_exercises SET slug=definition.slug,canonical_name=definition.canonical_name,equipment=definition.equipment,variation=definition.variation,position=definition.position,grip=definition.grip,primary_muscle=definition.primary_muscle,secondary_muscles=definition.secondary_muscles,movement_pattern=definition.movement_pattern,plane_of_motion=definition.plane_of_motion,laterality=definition.laterality,logged_metrics=definition.logged_metrics WHERE id=p_entity AND user_id=p_owner;
 END IF;
END;
$function$;
ALTER FUNCTION private.saker_sync_apply_operation(uuid,uuid,bigint,jsonb,timestamptz) RENAME TO saker_sync_apply_workout_weight_water_operation;
CREATE FUNCTION private.saker_sync_apply_operation(p_user_id uuid,p_request_id uuid,p_client_version bigint,p_operation jsonb,p_server_time timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE op uuid:=(p_operation->>'operation_id')::uuid; device uuid:=(p_operation->>'device_id')::uuid;
 entity uuid:=(p_operation->>'entity_id')::uuid; command text:=p_operation->>'command';
 base bigint:=(p_operation->>'base_version')::bigint; digest bytea:=private.saker_sync_token_digest(p_operation::text);
 prior private.sync_receipts%ROWTYPE; current_entity private.sync_entities%ROWTYPE;
 result jsonb; created timestamptz:=(p_operation->>'created_at')::timestamptz;
BEGIN
 IF p_operation->>'entity_type'<>'custom_exercise' THEN RETURN private.saker_sync_apply_workout_weight_water_operation(p_user_id,p_request_id,p_client_version,p_operation,p_server_time); END IF;
 IF p_user_id IS DISTINCT FROM private.saker_sync_require_caller() OR command NOT IN ('create_custom_exercise','update_custom_exercise','delete_custom_exercise') THEN
  RAISE EXCEPTION 'Unsupported custom exercise command' USING ERRCODE='22023'; END IF;
 PERFORM private.saker_sync_require_device(p_user_id,device,p_client_version);
 PERFORM private.saker_sync_validate_custom_exercise(p_operation->'payload',entity,command='delete_custom_exercise');
 SELECT * INTO prior FROM private.sync_receipts WHERE user_id=p_user_id AND operation_id=op FOR UPDATE;
 IF FOUND THEN
  IF prior.request_digest<>digest THEN RETURN private.saker_sync_rejected_result(op,'operation_id_reused','The operation ID was already used for different input.'); END IF;
  IF prior.operation_result->>'operation_status'='applied' THEN RETURN prior.operation_result||jsonb_build_object('operation_status','duplicate'); END IF;
  RETURN prior.operation_result;
 END IF;
 IF created>p_server_time+interval '5 minutes' THEN result:=private.saker_sync_rejected_result(op,'operation_created_in_future','The operation timestamp is too far in the future.');
 ELSIF created<p_server_time-interval '365 days' THEN result:=private.saker_sync_rejected_result(op,'operation_receipt_expired','The operation is outside the idempotency-retention window.');
 ELSIF command='create_custom_exercise' AND (base<>0 OR NOT private.saker_sync_is_uuid_v7(entity)) THEN result:=private.saker_sync_rejected_result(op,'invalid_entity_id','A new custom exercise requires a UUIDv7 and base zero.');
 END IF;
 SELECT * INTO current_entity FROM private.sync_entities WHERE user_id=p_user_id AND domain='custom_exercises' AND entity_id=entity;
 IF result IS NULL AND ((command='create_custom_exercise' AND FOUND) OR (command<>'create_custom_exercise' AND (NOT FOUND OR current_entity.change_type='delete' OR current_entity.server_version<>base))) THEN
  result:=private.saker_sync_conflict_result(p_user_id,op,'custom_exercises','custom_exercise',entity,base);
 END IF;
 IF result IS NULL THEN
  BEGIN
   IF command='delete_custom_exercise' THEN
    DELETE FROM public.user_exercises WHERE user_id=p_user_id AND id=entity;
   ELSE
    PERFORM private.saker_sync_write_custom_exercise(p_user_id,entity,p_operation->'payload',command='create_custom_exercise');
   END IF;
   PERFORM private.saker_sync_capture_custom_exercise(p_user_id,entity,true);
  EXCEPTION WHEN foreign_key_violation THEN
   result:=private.saker_sync_rejected_result(op,'exercise_in_use','This exercise is still referenced by private training history.');
  WHEN unique_violation THEN
   result:=private.saker_sync_rejected_result(op,'custom_exercise_identity_or_name_taken','The exercise identity or name is unavailable.');
  END;
 END IF;
 IF result IS NULL THEN
  SELECT * INTO current_entity FROM private.sync_entities WHERE user_id=p_user_id AND domain='custom_exercises' AND entity_id=entity;
  IF NOT FOUND THEN RAISE EXCEPTION 'Custom exercise canonical capture missing' USING ERRCODE='55000'; END IF;
  result:=jsonb_build_object('operation_id',op,'operation_status','applied','server_version',current_entity.server_version,'server_record',coalesce(current_entity.record,'{}'::jsonb));
 END IF;
 PERFORM private.saker_sync_store_receipt(p_user_id,op,device,p_request_id,digest,'custom_exercises','custom_exercise',entity,command,result,p_server_time);
 RETURN result;
END;
$function$;

DO $seed$
DECLARE e record;
BEGIN
 FOR e IN SELECT id,user_id FROM public.user_exercises ORDER BY user_id,id LOOP
  PERFORM private.saker_sync_capture_custom_exercise(e.user_id,e.id,false);
 END LOOP;
END;
$seed$;
REVOKE ALL ON FUNCTION private.saker_sync_validate_custom_exercise(jsonb,uuid,boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.saker_sync_capture_custom_exercise(uuid,uuid,boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.saker_sync_custom_exercise_identity() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.saker_sync_custom_exercise_changed() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.saker_sync_write_custom_exercise(uuid,uuid,jsonb,boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.saker_sync_apply_operation(uuid,uuid,bigint,jsonb,timestamptz) FROM PUBLIC, anon, authenticated, service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
