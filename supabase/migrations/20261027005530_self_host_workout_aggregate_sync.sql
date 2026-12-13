-- Local self-host workout aggregate sync. Forward-only; no production activation.
BEGIN;
-- Stable identities coexist with the legacy numeric keys. Private presentation
-- snapshots stay outside public tables and outside social projections.
ALTER TABLE public.workouts ADD COLUMN IF NOT EXISTS sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.workout_exercises ADD COLUMN IF NOT EXISTS sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.exercise_sets ADD COLUMN IF NOT EXISTS sync_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX workouts_owner_sync_id ON public.workouts(user_id, sync_id);
CREATE UNIQUE INDEX workout_exercises_sync_id ON public.workout_exercises(sync_id);
CREATE UNIQUE INDEX exercise_sets_sync_id ON public.exercise_sets(sync_id);
CREATE TABLE private.workout_sync_payloads (
 workout_id bigint PRIMARY KEY REFERENCES public.workouts(id) ON DELETE CASCADE,
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object')
);
ALTER TABLE private.workout_sync_payloads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.workout_sync_payloads FROM PUBLIC, anon, authenticated;
CREATE INDEX workout_sync_payloads_owner ON private.workout_sync_payloads(user_id);
COMMENT ON TABLE private.workout_sync_payloads IS 'Owner-only domain presentation snapshot; no public or federation projection.';

-- The domain and entity allowlists below are the union of the self-host lineage and the
-- released line's names, so a database that already holds rows written by the released
-- capture layer still accepts this migration; the self-host implementation only writes
-- the self-host names.
ALTER TABLE private.sync_streams DROP CONSTRAINT sync_streams_domain_check;
ALTER TABLE private.sync_streams ADD CONSTRAINT sync_streams_domain_check CHECK (domain IN ('weight','water','workouts','workout','nutrition','planner'));

ALTER TABLE private.sync_checkpoints DROP CONSTRAINT sync_checkpoints_domain_check;
ALTER TABLE private.sync_checkpoints ADD CONSTRAINT sync_checkpoints_domain_check CHECK (domain IN ('weight','water','workouts','workout','nutrition','planner'));

ALTER TABLE private.sync_snapshot_sessions DROP CONSTRAINT sync_snapshot_sessions_domain_check;
ALTER TABLE private.sync_snapshot_sessions ADD CONSTRAINT sync_snapshot_sessions_domain_check CHECK (domain IN ('weight','water','workouts','workout','nutrition','planner'));

ALTER TABLE private.sync_entities DROP CONSTRAINT sync_entities_domain_type_check;
ALTER TABLE private.sync_entities ADD CONSTRAINT sync_entities_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout' OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));

ALTER TABLE private.sync_changes DROP CONSTRAINT sync_changes_domain_type_check;
ALTER TABLE private.sync_changes ADD CONSTRAINT sync_changes_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout' OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));

ALTER TABLE private.sync_receipts DROP CONSTRAINT sync_receipts_domain_type_check;
ALTER TABLE private.sync_receipts ADD CONSTRAINT sync_receipts_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout' OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));

ALTER TABLE private.sync_snapshot_records DROP CONSTRAINT sync_snapshot_records_domain_type_check;
ALTER TABLE private.sync_snapshot_records ADD CONSTRAINT sync_snapshot_records_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout' OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));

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
  IF p_domain NOT IN ('weight', 'water', 'workouts', 'workout', 'nutrition', 'planner') THEN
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
    WHERE item ->> 'entity_type' NOT IN ('weight_entry', 'water_entry', 'workout')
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
  IF p_domain IS NULL OR p_domain NOT IN ('weight', 'water', 'workouts') THEN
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

  IF v_domain_name NOT IN ('weight', 'water', 'workouts') THEN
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


CREATE FUNCTION private.saker_sync_workout_node(p_node jsonb, p_required text[], p_spec jsonb, p_children text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE k text; v jsonb; kind text; raw text;
BEGIN
 IF jsonb_typeof(p_node) IS DISTINCT FROM 'object' OR NOT p_node ?& p_required THEN
  RAISE EXCEPTION 'Invalid workout node' USING ERRCODE='22023';
 END IF;
 FOR k,v IN SELECT * FROM jsonb_each(p_node) LOOP
  IF k=p_children THEN CONTINUE; END IF;
  kind := p_spec->>k; raw := v#>>'{}';
  IF kind IS NULL OR (v='null'::jsonb AND k=ANY(p_required)) THEN
   RAISE EXCEPTION 'Invalid workout field' USING ERRCODE='22023';
  END IF;
  IF v='null'::jsonb THEN CONTINUE; END IF;
  IF (kind='text' AND (jsonb_typeof(v)<>'string' OR length(raw)>16384))
   OR (kind='uuid' AND (jsonb_typeof(v)<>'string' OR NOT coalesce(private.saker_sync_is_uuid_text(raw),false)))
   OR (kind='time' AND (jsonb_typeof(v)<>'string' OR NOT coalesce(private.saker_sync_is_offset_timestamp(raw),false)))
   OR (kind='boolean' AND jsonb_typeof(v)<>'boolean')
   OR (kind='object' AND jsonb_typeof(v)<>'object')
   OR (kind IN ('integer','number') AND jsonb_typeof(v)<>'number') THEN
   RAISE EXCEPTION 'Invalid workout field type' USING ERRCODE='22023';
  END IF;
  IF kind IN ('integer','number') AND ((raw::numeric)<0 OR (kind='integer' AND (raw::numeric>2147483647 OR trunc(raw::numeric)<>raw::numeric))) THEN
   RAISE EXCEPTION 'Invalid workout number' USING ERRCODE='22023';
  END IF;
 END LOOP;
END;
$function$;

CREATE FUNCTION private.saker_sync_validate_workout(p_payload jsonb, p_entity uuid, p_delete boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE ex jsonb; st jsonb; ids uuid[] := ARRAY[p_entity]; id uuid; total_sets integer:=0;
BEGIN
 IF p_payload->>'id' IS DISTINCT FROM p_entity::text OR octet_length(p_payload::text)>65536 THEN
  RAISE EXCEPTION 'Workout payload identity or size' USING ERRCODE='22023';
 END IF;
 IF p_delete THEN
  IF NOT coalesce(private.saker_sync_has_exact_keys(p_payload,ARRAY['id']),false) THEN
   RAISE EXCEPTION 'Invalid workout delete' USING ERRCODE='22023';
  END IF;
  RETURN;
 END IF;
 PERFORM private.saker_sync_workout_node(p_payload, ARRAY['id','name','workout_date','duration_seconds','notes','logged_at','completion_status','metrics_sync_state','hr_sample_count'], '{"id": "uuid", "name": "text", "workout_date": "text", "duration_seconds": "integer", "notes": "text", "logged_at": "time", "average_hr": "integer", "max_hr": "integer", "completion_status": "text", "metrics_sync_state": "text", "hr_sample_count": "integer", "hr_source": "text", "hr_source_id": "text", "hr_source_name": "text", "hr_source_metadata": "object", "hr_last_reconcile_at": "time", "planned_workout_id": "integer", "local_planned_workout_id": "uuid"}'::jsonb, 'exercises');
 IF p_payload->>'workout_date' !~ '^\d{4}-\d{2}-\d{2}$' OR (p_payload->>'workout_date')::date::text <> p_payload->>'workout_date'
 OR p_payload->>'completion_status' NOT IN ('active','completed_pending_metrics','finalized')
 OR p_payload->>'metrics_sync_state' NOT IN ('pending','partial','complete','unavailable','disabled')
 OR jsonb_typeof(p_payload->'exercises') IS DISTINCT FROM 'array' THEN
  RAISE EXCEPTION 'Invalid workout aggregate' USING ERRCODE='22023';
 END IF;
 IF jsonb_array_length(p_payload->'exercises')>200 THEN RAISE EXCEPTION 'Too many exercises' USING ERRCODE='22023'; END IF;
 FOR ex IN SELECT value FROM jsonb_array_elements(p_payload->'exercises') LOOP
 PERFORM private.saker_sync_workout_node(ex, ARRAY['id','exercise_name','equipment','variation','position','grip','notes'], '{"id": "uuid", "exercise_name": "text", "exercise_id": "uuid", "user_exercise_id": "uuid", "local_custom_exercise_id": "uuid", "exercise_key": "text", "equipment": "text", "variation": "text", "position": "text", "grip": "text", "notes": "text", "equipment_brand_id": "integer"}'::jsonb, 'sets');
  id:=(ex->>'id')::uuid;
  IF id=ANY(ids) OR (ex->>'exercise_id' IS NOT NULL AND coalesce(ex->>'user_exercise_id',ex->>'local_custom_exercise_id') IS NOT NULL)
    OR jsonb_typeof(ex->'sets') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid exercise identity' USING ERRCODE='22023'; END IF;
  ids:=array_append(ids,id); total_sets:=total_sets+jsonb_array_length(ex->'sets');
  IF jsonb_array_length(ex->'sets')>1000 OR total_sets>2000 THEN RAISE EXCEPTION 'Too many sets' USING ERRCODE='22023'; END IF;
  FOR st IN SELECT value FROM jsonb_array_elements(ex->'sets') LOOP
 PERFORM private.saker_sync_workout_node(st, ARRAY['id','set_number','reps','weight_kg','entered_weight','entered_unit','is_completed','notes','calculator_version'], '{"id": "uuid", "set_number": "integer", "reps": "integer", "weight_kg": "number", "entered_weight": "number", "entered_unit": "text", "rpe": "number", "is_completed": "boolean", "notes": "text", "set_type": "text", "logged_at": "time", "time_seconds": "integer", "distance_meters": "number", "calories": "number", "equipment_instance_id": "uuid", "equipment_model_id": "uuid", "entry_mode": "text", "entered_value_kg": "number", "added_total_resistance_kg": "number", "effective_total_resistance_kg": "number", "base_resistance_snapshot_kg": "number", "calculator_version": "integer", "equipment_snapshot": "object", "calculation_snapshot": "object"}'::jsonb);
   id:=(st->>'id')::uuid;
   IF id=ANY(ids) OR (st->>'set_number')::integer<1 OR (st->>'calculator_version')::integer<1
    OR st->>'entered_unit' NOT IN ('kg','lb') OR (st->>'entry_mode' IS NOT NULL AND st->>'entry_mode' NOT IN ('total_effective','added_total','added_per_side','stack_value')) THEN
    RAISE EXCEPTION 'Invalid set' USING ERRCODE='22023'; END IF;
   ids:=array_append(ids,id);
  END LOOP;
 END LOOP;
END;
$function$;


CREATE FUNCTION private.saker_sync_workout_snapshot(p_workout bigint, p_owner uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
 SELECT jsonb_strip_nulls(
   (coalesce(meta.payload,'{}'::jsonb) - 'exercises') ||
   (to_jsonb(w)-ARRAY['id','user_id','sync_id']) || jsonb_build_object(
    'id', w.sync_id, 'workout_date', coalesce(w.workout_date,(w.logged_at AT TIME ZONE 'UTC')::date),
    'exercises', coalesce((SELECT jsonb_agg(
      coalesce((SELECT item FROM jsonb_array_elements(coalesce(meta.payload->'exercises','[]')) item WHERE item->>'id'=ex.sync_id::text),'{}') ||
      jsonb_strip_nulls(jsonb_build_object('id',ex.sync_id,'legacy_id',ex.id,
       'exercise_id',ex.exercise_id,'user_exercise_id',ex.user_exercise_id,
       'exercise_name',coalesce(cat.canonical_name,custom.canonical_name,''),
       'equipment',coalesce(cat.equipment,custom.equipment,''),
       'variation',coalesce(cat.variation,custom.variation,''),
       'position',coalesce(cat.position,custom.position,''),
       'grip',coalesce(cat.grip,custom.grip,''),'notes',ex.notes,'equipment_brand_id',ex.equipment_brand_id,
       'sets',coalesce((SELECT jsonb_agg((to_jsonb(st)-ARRAY['id','workout_exercise_id','sync_id']) ||
           jsonb_build_object('id',st.sync_id,'legacy_id',st.id) ORDER BY st.set_number,st.id)
        FROM public.exercise_sets st WHERE st.workout_exercise_id=ex.id),'[]'::jsonb))) ORDER BY ex.order_index,ex.id)
     FROM public.workout_exercises ex LEFT JOIN public.exercises cat ON cat.id=ex.exercise_id
     LEFT JOIN public.user_exercises custom ON custom.id=ex.user_exercise_id AND custom.user_id=p_owner
     WHERE ex.workout_id=w.id AND ex.user_id=p_owner),'[]'::jsonb)))
 FROM public.workouts w LEFT JOIN private.workout_sync_payloads meta ON meta.workout_id=w.id AND meta.user_id=p_owner
 WHERE w.id=p_workout AND w.user_id=p_owner;
$function$;

CREATE FUNCTION private.saker_sync_capture_workout(p_owner uuid,p_sync_id uuid,p_legacy_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE snapshot jsonb; prior private.sync_entities%ROWTYPE; version bigint; record jsonb; kind text;
BEGIN
 -- Account erasure must not resurrect metadata while FK cascades remove it.
 IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_owner) THEN RETURN; END IF;
 INSERT INTO private.sync_streams(user_id,domain) VALUES(p_owner,'workouts') ON CONFLICT DO NOTHING;
 PERFORM 1 FROM private.sync_streams WHERE user_id=p_owner AND domain='workouts' FOR UPDATE;
 snapshot:=private.saker_sync_workout_snapshot(p_legacy_id,p_owner);
 SELECT * INTO prior FROM private.sync_entities WHERE user_id=p_owner AND domain='workouts' AND entity_id=p_sync_id;
 IF FOUND AND ((snapshot IS NULL AND prior.change_type='delete') OR (snapshot IS NOT NULL AND prior.change_type='upsert' AND prior.record->'snapshot'=snapshot)) THEN RETURN; END IF;
 version:=coalesce(prior.server_version,0)+1;
 kind:=CASE WHEN snapshot IS NULL THEN 'delete' ELSE 'upsert' END;
 IF snapshot IS NOT NULL THEN record:=jsonb_build_object('sync_id',p_sync_id,'server_version',version,'legacy_id',p_legacy_id,'snapshot',snapshot); END IF;
 PERFORM private.saker_sync_record_change(p_owner,'workouts','workout',p_sync_id,version,kind,record,clock_timestamp(),prior.server_version IS NULL);
END;
$function$;

CREATE FUNCTION private.saker_sync_workout_identity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
 IF NEW.sync_id IS DISTINCT FROM OLD.sync_id OR
  (TG_TABLE_NAME='workouts' AND to_jsonb(NEW)->'user_id' IS DISTINCT FROM to_jsonb(OLD)->'user_id') OR
  (TG_TABLE_NAME='workout_exercises' AND ((to_jsonb(NEW)->'workout_id') IS DISTINCT FROM (to_jsonb(OLD)->'workout_id') OR (to_jsonb(NEW)->'user_id') IS DISTINCT FROM (to_jsonb(OLD)->'user_id'))) OR
  (TG_TABLE_NAME='exercise_sets' AND (to_jsonb(NEW)->'workout_exercise_id') IS DISTINCT FROM (to_jsonb(OLD)->'workout_exercise_id')) THEN
  RAISE EXCEPTION 'Workout ownership and sync identity are immutable' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END;
$function$;

CREATE FUNCTION private.saker_sync_workout_changed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE data jsonb; parent bigint; owner uuid; identity uuid;
BEGIN
 data:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
 IF TG_TABLE_NAME='workouts' THEN
  parent:=(data->>'id')::bigint;owner:=(data->>'user_id')::uuid;identity:=(data->>'sync_id')::uuid;
 ELSE
  parent:=CASE WHEN TG_TABLE_NAME='workout_exercises' THEN (data->>'workout_id')::bigint ELSE
   (SELECT workout_id FROM public.workout_exercises WHERE id=(data->>'workout_exercise_id')::bigint) END;
  SELECT user_id,sync_id INTO owner,identity FROM public.workouts WHERE id=parent;
  IF NOT FOUND THEN RETURN NULL; END IF;
 END IF;
 PERFORM private.saker_sync_capture_workout(owner,identity,parent);
 RETURN NULL;
END;
$function$;

-- Deferred capture sees the final header/children for a legacy transaction.
-- The API also captures explicitly before returning its canonical receipt;
-- deferred callbacks compare the final snapshot and emit no duplicate revision.

CREATE TRIGGER saker_sync_workout_identity BEFORE UPDATE ON public.workouts
 FOR EACH ROW EXECUTE FUNCTION private.saker_sync_workout_identity();
CREATE CONSTRAINT TRIGGER saker_sync_workout_changed AFTER INSERT OR UPDATE OR DELETE ON public.workouts
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_sync_workout_changed();

CREATE TRIGGER saker_sync_workout_identity BEFORE UPDATE ON public.workout_exercises
 FOR EACH ROW EXECUTE FUNCTION private.saker_sync_workout_identity();
CREATE CONSTRAINT TRIGGER saker_sync_workout_changed AFTER INSERT OR UPDATE OR DELETE ON public.workout_exercises
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_sync_workout_changed();

CREATE TRIGGER saker_sync_workout_identity BEFORE UPDATE ON public.exercise_sets
 FOR EACH ROW EXECUTE FUNCTION private.saker_sync_workout_identity();
CREATE CONSTRAINT TRIGGER saker_sync_workout_changed AFTER INSERT OR UPDATE OR DELETE ON public.exercise_sets
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_sync_workout_changed();

CREATE FUNCTION private.saker_sync_write_workout(p_owner uuid,p_sync uuid,p_payload jsonb,p_existing bigint)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE target bigint:=p_existing; ex jsonb; st jsonb; ex_id bigint; set_id bigint; custom_id uuid; n integer:=0;
 header public.workouts%ROWTYPE; set_row public.exercise_sets%ROWTYPE;
BEGIN
 header:=jsonb_populate_record(NULL::public.workouts,p_payload-'id');
 -- Completion links with a local plan are delivered by the compound planner
 -- command, never silently converted to a foreign numeric alias.
 IF p_payload->>'local_planned_workout_id' IS NOT NULL THEN
  RAISE EXCEPTION 'Planner dependency is not delivered' USING ERRCODE='23503';
 END IF;
 IF header.planned_workout_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.planned_workouts WHERE id=header.planned_workout_id AND user_id=p_owner) THEN
  RAISE EXCEPTION 'Unavailable workout dependency' USING ERRCODE='23503';
 END IF;
 -- Preflight every child reference and existing stable identity before changing
 -- any header. These checks are owner-qualified even inside this private definer.
 FOR ex IN SELECT value FROM jsonb_array_elements(p_payload->'exercises') LOOP
  IF EXISTS(SELECT 1 FROM public.workout_exercises WHERE sync_id=(ex->>'id')::uuid AND (workout_id IS DISTINCT FROM target OR user_id<>p_owner)) THEN
   RAISE EXCEPTION 'Unavailable child identity' USING ERRCODE='23503'; END IF;
  custom_id:=coalesce(ex->>'local_custom_exercise_id',ex->>'user_exercise_id')::uuid;
  IF ex->>'local_custom_exercise_id' IS NOT NULL AND ex->>'user_exercise_id' IS NOT NULL AND ex->>'local_custom_exercise_id'<>ex->>'user_exercise_id' THEN
   RAISE EXCEPTION 'Unresolved custom exercise alias' USING ERRCODE='23503'; END IF;
  IF ex->>'exercise_id' IS NOT NULL THEN
   IF NOT EXISTS(SELECT 1 FROM public.exercises WHERE id=(ex->>'exercise_id')::uuid) THEN RAISE EXCEPTION 'Unavailable exercise' USING ERRCODE='23503'; END IF;
  ELSIF custom_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.user_exercises WHERE id=custom_id AND user_id=p_owner) THEN
   RAISE EXCEPTION 'Custom exercise dependency is not delivered' USING ERRCODE='23503';
  END IF;
  FOR st IN SELECT value FROM jsonb_array_elements(ex->'sets') LOOP
   IF EXISTS(SELECT 1 FROM public.exercise_sets a JOIN public.workout_exercises b ON b.id=a.workout_exercise_id
     WHERE a.sync_id=(st->>'id')::uuid AND (b.workout_id IS DISTINCT FROM target OR b.sync_id<>(ex->>'id')::uuid OR b.user_id<>p_owner)) THEN
    RAISE EXCEPTION 'Unavailable set identity' USING ERRCODE='23503'; END IF;
   IF st->>'equipment_instance_id' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.equipment_instances WHERE id=(st->>'equipment_instance_id')::uuid AND scope='user' AND owner_user_id=p_owner) THEN
    RAISE EXCEPTION 'Unavailable equipment dependency' USING ERRCODE='23503'; END IF;
   IF st->>'equipment_model_id' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.equipment_models WHERE id=(st->>'equipment_model_id')::uuid) THEN
    RAISE EXCEPTION 'Unavailable equipment model' USING ERRCODE='23503'; END IF;
  END LOOP;
 END LOOP;
 IF target IS NULL THEN
  INSERT INTO public.workouts(user_id,sync_id,name,workout_date,duration_seconds,notes,logged_at,average_hr,max_hr,planned_workout_id,completion_status,metrics_sync_state,hr_sample_count,hr_source,hr_source_id,hr_source_name,hr_source_metadata,hr_last_reconcile_at)
  VALUES(p_owner,p_sync,header.name,header.workout_date,header.duration_seconds,header.notes,header.logged_at,header.average_hr,header.max_hr,header.planned_workout_id,header.completion_status,header.metrics_sync_state,header.hr_sample_count,header.hr_source,header.hr_source_id,header.hr_source_name,header.hr_source_metadata,header.hr_last_reconcile_at)
  RETURNING id INTO target;
 ELSE
  UPDATE public.workouts SET name=header.name,workout_date=header.workout_date,duration_seconds=header.duration_seconds,notes=header.notes,logged_at=header.logged_at,
   average_hr=header.average_hr,max_hr=header.max_hr,planned_workout_id=header.planned_workout_id,completion_status=header.completion_status,metrics_sync_state=header.metrics_sync_state,
   hr_sample_count=header.hr_sample_count,hr_source=header.hr_source,hr_source_id=header.hr_source_id,hr_source_name=header.hr_source_name,hr_source_metadata=header.hr_source_metadata,hr_last_reconcile_at=header.hr_last_reconcile_at
  WHERE id=target AND user_id=p_owner AND sync_id=p_sync;
  IF NOT FOUND THEN RAISE EXCEPTION 'Workout ownership changed' USING ERRCODE='42501'; END IF;
 END IF;
 INSERT INTO private.workout_sync_payloads(workout_id,user_id,payload) VALUES(target,p_owner,p_payload)
 ON CONFLICT(workout_id) DO UPDATE SET payload=EXCLUDED.payload WHERE workout_sync_payloads.user_id=p_owner;
 DELETE FROM public.workout_exercises WHERE workout_id=target AND user_id=p_owner AND sync_id NOT IN (SELECT (value->>'id')::uuid FROM jsonb_array_elements(p_payload->'exercises'));
 FOR ex IN SELECT value FROM jsonb_array_elements(p_payload->'exercises') LOOP
  custom_id:=coalesce(ex->>'local_custom_exercise_id',ex->>'user_exercise_id')::uuid;
  SELECT id INTO ex_id FROM public.workout_exercises WHERE workout_id=target AND user_id=p_owner AND sync_id=(ex->>'id')::uuid;
  IF NOT FOUND THEN
   INSERT INTO public.workout_exercises(workout_id,user_id,sync_id,exercise_id,user_exercise_id,order_index,notes,equipment_brand_id)
   VALUES(target,p_owner,(ex->>'id')::uuid,(ex->>'exercise_id')::uuid,custom_id,n,ex->>'notes',(ex->>'equipment_brand_id')::smallint) RETURNING id INTO ex_id;
  ELSE
   UPDATE public.workout_exercises SET exercise_id=(ex->>'exercise_id')::uuid,user_exercise_id=custom_id,order_index=n,notes=ex->>'notes',equipment_brand_id=(ex->>'equipment_brand_id')::smallint WHERE id=ex_id AND workout_id=target AND user_id=p_owner;
  END IF;
  n:=n+1;
  DELETE FROM public.exercise_sets WHERE workout_exercise_id=ex_id AND sync_id NOT IN(SELECT (value->>'id')::uuid FROM jsonb_array_elements(ex->'sets'));
  FOR st IN SELECT value FROM jsonb_array_elements(ex->'sets') LOOP
   set_row:=jsonb_populate_record(NULL::public.exercise_sets,st-'id');
   SELECT id INTO set_id FROM public.exercise_sets WHERE workout_exercise_id=ex_id AND sync_id=(st->>'id')::uuid;
   IF NOT FOUND THEN
    INSERT INTO public.exercise_sets(workout_exercise_id,sync_id,set_number,reps,weight_kg,entered_weight,entered_unit,rpe,is_completed,notes,set_type,logged_at,time_seconds,distance_meters,calories,equipment_instance_id,equipment_model_id,entry_mode,entered_value_kg,added_total_resistance_kg,effective_total_resistance_kg,base_resistance_snapshot_kg,calculator_version,equipment_snapshot,calculation_snapshot)
    VALUES(ex_id,(st->>'id')::uuid,set_row.set_number,set_row.reps,set_row.weight_kg,set_row.entered_weight,set_row.entered_unit,set_row.rpe,set_row.is_completed,set_row.notes,set_row.set_type,coalesce(set_row.logged_at,header.logged_at),set_row.time_seconds,set_row.distance_meters,set_row.calories,set_row.equipment_instance_id,set_row.equipment_model_id,set_row.entry_mode,set_row.entered_value_kg,set_row.added_total_resistance_kg,set_row.effective_total_resistance_kg,set_row.base_resistance_snapshot_kg,set_row.calculator_version,set_row.equipment_snapshot,set_row.calculation_snapshot);
   ELSE
    UPDATE public.exercise_sets SET set_number=set_row.set_number,reps=set_row.reps,weight_kg=set_row.weight_kg,entered_weight=set_row.entered_weight,entered_unit=set_row.entered_unit,rpe=set_row.rpe,is_completed=set_row.is_completed,notes=set_row.notes,set_type=set_row.set_type,logged_at=coalesce(set_row.logged_at,header.logged_at),time_seconds=set_row.time_seconds,distance_meters=set_row.distance_meters,calories=set_row.calories,equipment_instance_id=set_row.equipment_instance_id,equipment_model_id=set_row.equipment_model_id,entry_mode=set_row.entry_mode,entered_value_kg=set_row.entered_value_kg,added_total_resistance_kg=set_row.added_total_resistance_kg,effective_total_resistance_kg=set_row.effective_total_resistance_kg,base_resistance_snapshot_kg=set_row.base_resistance_snapshot_kg,calculator_version=set_row.calculator_version,equipment_snapshot=set_row.equipment_snapshot,calculation_snapshot=set_row.calculation_snapshot
    WHERE id=set_id AND workout_exercise_id=ex_id;
   END IF;
  END LOOP;
 END LOOP;
 RETURN target;
END;
$function$;

ALTER FUNCTION private.saker_sync_apply_operation(uuid,uuid,bigint,jsonb,timestamptz) RENAME TO saker_sync_apply_weight_water_operation;
CREATE FUNCTION private.saker_sync_apply_operation(p_user_id uuid,p_request_id uuid,p_client_version bigint,p_operation jsonb,p_server_time timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE op uuid:=(p_operation->>'operation_id')::uuid; device uuid:=(p_operation->>'device_id')::uuid;
 entity uuid:=(p_operation->>'entity_id')::uuid; command text:=p_operation->>'command';
 base bigint:=(p_operation->>'base_version')::bigint; digest bytea:=private.saker_sync_token_digest(p_operation::text);
 prior private.sync_receipts%ROWTYPE; current_entity private.sync_entities%ROWTYPE;
 result jsonb; target bigint; created timestamptz:=(p_operation->>'created_at')::timestamptz;
BEGIN
 IF p_operation->>'entity_type'<>'workout' THEN RETURN private.saker_sync_apply_weight_water_operation(p_user_id,p_request_id,p_client_version,p_operation,p_server_time); END IF;
 IF p_user_id IS DISTINCT FROM private.saker_sync_require_caller() OR command NOT IN ('create_workout','update_workout','delete_workout') THEN
  RAISE EXCEPTION 'Unsupported workout command' USING ERRCODE='22023'; END IF;
 PERFORM private.saker_sync_require_device(p_user_id,device,p_client_version);
 PERFORM private.saker_sync_validate_workout(p_operation->'payload',entity,command='delete_workout');
 SELECT * INTO prior FROM private.sync_receipts WHERE user_id=p_user_id AND operation_id=op FOR UPDATE;
 IF FOUND THEN
  IF prior.request_digest<>digest THEN RETURN private.saker_sync_rejected_result(op,'operation_id_reused','The operation ID was already used for different input.'); END IF;
  IF prior.operation_result->>'operation_status'='applied' THEN RETURN prior.operation_result||jsonb_build_object('operation_status','duplicate'); END IF;
  RETURN prior.operation_result;
 END IF;
 IF created>p_server_time+interval '5 minutes' THEN result:=private.saker_sync_rejected_result(op,'operation_created_in_future','The operation timestamp is too far in the future.');
 ELSIF created<p_server_time-interval '365 days' THEN result:=private.saker_sync_rejected_result(op,'operation_receipt_expired','The operation is outside the idempotency-retention window.');
 ELSIF command='create_workout' AND (base<>0 OR NOT private.saker_sync_is_uuid_v7(entity)) THEN result:=private.saker_sync_rejected_result(op,'invalid_entity_id','A new workout requires a UUIDv7 and base zero.');
 END IF;
 SELECT * INTO current_entity FROM private.sync_entities WHERE user_id=p_user_id AND domain='workouts' AND entity_id=entity;
 IF result IS NULL AND ((command='create_workout' AND FOUND) OR (command<>'create_workout' AND (NOT FOUND OR current_entity.change_type='delete' OR current_entity.server_version<>base))) THEN
  result:=private.saker_sync_conflict_result(p_user_id,op,'workouts','workout',entity,base);
 END IF;
 IF result IS NULL THEN
  SELECT id INTO target FROM public.workouts WHERE user_id=p_user_id AND sync_id=entity;
  BEGIN
   IF command='delete_workout' THEN
    DELETE FROM public.workouts WHERE user_id=p_user_id AND sync_id=entity;
   ELSE
    target:=private.saker_sync_write_workout(p_user_id,entity,p_operation->'payload',target);
   END IF;
   PERFORM private.saker_sync_capture_workout(p_user_id,entity,target);
  EXCEPTION WHEN foreign_key_violation THEN
   result:=private.saker_sync_rejected_result(op,'workout_dependency_required','A referenced private workout dependency must be synchronized first.');
  END;
 END IF;
 IF result IS NULL THEN
  SELECT * INTO current_entity FROM private.sync_entities WHERE user_id=p_user_id AND domain='workouts' AND entity_id=entity;
  IF NOT FOUND THEN RAISE EXCEPTION 'Workout canonical capture missing' USING ERRCODE='55000'; END IF;
  result:=jsonb_build_object('operation_id',op,'operation_status','applied','server_version',current_entity.server_version,'server_record',coalesce(current_entity.record,'{}'::jsonb));
 END IF;
 PERFORM private.saker_sync_store_receipt(p_user_id,op,device,p_request_id,digest,'workouts','workout',entity,command,result,p_server_time);
 RETURN result;
END;
$function$;

-- Deterministic existing-owner backfill. All historical numeric identities and
-- rows remain; no private payload is copied into an ActivityPub projection.
DO $seed$
DECLARE w record;
BEGIN
 FOR w IN SELECT id,user_id,sync_id FROM public.workouts ORDER BY user_id,id LOOP
  PERFORM private.saker_sync_capture_workout(w.user_id,w.sync_id,w.id);
 END LOOP;
END;
$seed$;
REVOKE ALL ON FUNCTION private.saker_sync_workout_node(jsonb,text[],jsonb,text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.saker_sync_validate_workout(jsonb,uuid,boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.saker_sync_workout_snapshot(bigint,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.saker_sync_capture_workout(uuid,uuid,bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.saker_sync_workout_identity() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.saker_sync_workout_changed() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.saker_sync_write_workout(uuid,uuid,jsonb,bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.saker_sync_apply_operation(uuid,uuid,bigint,jsonb,timestamptz) FROM PUBLIC, anon, authenticated, service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
