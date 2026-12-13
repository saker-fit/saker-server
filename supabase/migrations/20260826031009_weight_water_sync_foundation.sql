-- LF-P5b: caller-scoped Weight/Water synchronization foundation.
--
-- This is a forward-only migration over the normalized v125 baseline. It
-- deliberately does not activate a Flutter coordinator or deploy the Saker
-- API. Existing direct Supabase Weight/Water clients remain supported; their
-- writes are captured into the same canonical revision/cursor stream.

BEGIN;

-- Snapshot bearer tokens are stored only as SHA-256 digests. Supabase local
-- and hosted projects install pgcrypto in the extensions schema.
DO $migration$
BEGIN
  IF to_regprocedure('extensions.digest(bytea,text)') IS NULL THEN
    RAISE EXCEPTION
      'LF-P5b requires extensions.digest(bytea,text) from pgcrypto';
  END IF;
END
$migration$;

-- -------------------------------------------------------------------------
-- Public domain compatibility columns
-- -------------------------------------------------------------------------

ALTER TABLE public.weight_logs
  ADD COLUMN sync_id uuid,
  ADD COLUMN server_version bigint,
  ADD COLUMN sync_updated_at timestamp with time zone;

ALTER TABLE public.water_logs
  ADD COLUMN sync_id uuid,
  ADD COLUMN server_version bigint,
  ADD COLUMN sync_updated_at timestamp with time zone;

-- The legacy Weight table did not have an auth.users foreign key, so a
-- drifted deployment can retain rows after an out-of-band Auth deletion. Add
-- the NOT VALID FK before cleanup: new writes are checked immediately and a
-- concurrent Auth deletion now cascades. The legacy performance trigger cannot
-- enqueue work for an owner that no longer exists, so disable only that known
-- trigger for the orphan deletion and restore it in the same transaction.
DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgrelid = 'public.weight_logs'::regclass
      AND tgname = 'performance_enqueue_weight_logs'
      AND NOT tgisinternal
      AND tgenabled = 'O'
  ) THEN
    RAISE EXCEPTION
      'LF-P5b requires the enabled Weight performance enqueue trigger';
  END IF;
END
$migration$;

ALTER TABLE public.weight_logs
  ADD CONSTRAINT weight_logs_user_id_fkey
    FOREIGN KEY (user_id)
    REFERENCES auth.users(id)
    ON DELETE CASCADE
    NOT VALID;

ALTER TABLE public.weight_logs
  DISABLE TRIGGER performance_enqueue_weight_logs;

DELETE FROM public.weight_logs AS weight_log
WHERE NOT EXISTS (
  SELECT 1
  FROM auth.users AS auth_user
  WHERE auth_user.id = weight_log.user_id
);

ALTER TABLE public.weight_logs
  ENABLE TRIGGER performance_enqueue_weight_logs;

-- Existing supported sources are already canonical. Abort instead of
-- rewriting user data if production drift would make the seeded canonical
-- record differ from the legacy row.
DO $migration$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.weight_logs AS weight
    WHERE weight.log_source IS NULL
      OR pg_catalog.char_length(pg_catalog.btrim(weight.log_source))
        NOT BETWEEN 1 AND 64
      OR weight.log_source IS DISTINCT FROM pg_catalog.lower(
        pg_catalog.btrim(weight.log_source)
      )
  ) THEN
    RAISE EXCEPTION
      'LF-P5b found a noncanonical existing weight_logs.log_source';
  END IF;
END
$migration$;

-- transaction_timestamp() is intentionally stable for the migration. The
-- deterministic seed order below breaks ties by the immutable sync UUID.
UPDATE public.weight_logs
SET
  sync_id = pg_catalog.gen_random_uuid(),
  server_version = 1,
  sync_updated_at = pg_catalog.transaction_timestamp()
WHERE sync_id IS NULL;

UPDATE public.water_logs
SET
  sync_id = pg_catalog.gen_random_uuid(),
  server_version = 1,
  sync_updated_at = pg_catalog.transaction_timestamp()
WHERE sync_id IS NULL;

ALTER TABLE public.weight_logs
  ALTER COLUMN sync_id SET DEFAULT pg_catalog.gen_random_uuid(),
  ALTER COLUMN sync_id SET NOT NULL,
  ALTER COLUMN server_version SET DEFAULT 1,
  ALTER COLUMN server_version SET NOT NULL,
  ALTER COLUMN sync_updated_at SET DEFAULT pg_catalog.statement_timestamp(),
  ALTER COLUMN sync_updated_at SET NOT NULL;

ALTER TABLE public.water_logs
  ALTER COLUMN sync_id SET DEFAULT pg_catalog.gen_random_uuid(),
  ALTER COLUMN sync_id SET NOT NULL,
  ALTER COLUMN server_version SET DEFAULT 1,
  ALTER COLUMN server_version SET NOT NULL,
  ALTER COLUMN sync_updated_at SET DEFAULT pg_catalog.statement_timestamp(),
  ALTER COLUMN sync_updated_at SET NOT NULL;

ALTER TABLE public.weight_logs
  ADD CONSTRAINT weight_logs_weight_kg_sync_check
    CHECK (
      weight_kg > 0::double precision
      AND weight_kg < 'Infinity'::double precision
    ) NOT VALID,
  ADD CONSTRAINT weight_logs_log_source_sync_check
    CHECK (
      pg_catalog.char_length(pg_catalog.btrim(log_source)) BETWEEN 1 AND 64
      AND log_source = pg_catalog.lower(pg_catalog.btrim(log_source))
    ) NOT VALID,
  ADD CONSTRAINT weight_logs_server_version_sync_check
    CHECK (server_version BETWEEN 1 AND 9007199254740991) NOT VALID;

ALTER TABLE public.water_logs
  ADD CONSTRAINT water_logs_server_version_sync_check
    CHECK (server_version BETWEEN 1 AND 9007199254740991) NOT VALID;

ALTER TABLE public.weight_logs
  VALIDATE CONSTRAINT weight_logs_user_id_fkey;
ALTER TABLE public.weight_logs
  VALIDATE CONSTRAINT weight_logs_weight_kg_sync_check;
ALTER TABLE public.weight_logs
  VALIDATE CONSTRAINT weight_logs_log_source_sync_check;
ALTER TABLE public.weight_logs
  VALIDATE CONSTRAINT weight_logs_server_version_sync_check;
ALTER TABLE public.water_logs
  VALIDATE CONSTRAINT water_logs_server_version_sync_check;

CREATE UNIQUE INDEX weight_logs_user_sync_id_key
  ON public.weight_logs (user_id, sync_id);
CREATE UNIQUE INDEX water_logs_user_sync_id_key
  ON public.water_logs (user_id, sync_id);
CREATE INDEX weight_logs_user_sync_updated_idx
  ON public.weight_logs (user_id, sync_updated_at DESC, sync_id);
CREATE INDEX water_logs_user_sync_updated_idx
  ON public.water_logs (user_id, sync_updated_at DESC, sync_id);

COMMENT ON COLUMN public.weight_logs.sync_id IS
  'Stable server synchronization identity; legacy bigint id remains compatible.';
COMMENT ON COLUMN public.water_logs.sync_id IS
  'Stable server synchronization identity; legacy integer id remains compatible.';
COMMENT ON COLUMN public.weight_logs.server_version IS
  'Monotonic owner/entity revision allocated by database triggers.';
COMMENT ON COLUMN public.water_logs.server_version IS
  'Monotonic owner/entity revision allocated by database triggers.';
COMMENT ON COLUMN public.weight_logs.sync_updated_at IS
  'Authoritative server change time; client timestamps never order sync.';
COMMENT ON COLUMN public.water_logs.sync_updated_at IS
  'Authoritative server change time; client timestamps never order sync.';

-- -------------------------------------------------------------------------
-- Account-lifetime serialization
-- -------------------------------------------------------------------------

-- Preserve the established cleanup implementation as an inaccessible core.
-- The public signature is recreated below as the only service-role entrypoint
-- and takes the auth.users row lock before the legacy cleanup body runs.
ALTER FUNCTION public.delete_account_owned_data(uuid)
  SET SCHEMA private;
ALTER FUNCTION private.delete_account_owned_data(uuid)
  RENAME TO saker_sync_delete_account_owned_data_core;
ALTER FUNCTION private.saker_sync_delete_account_owned_data_core(uuid)
  SET search_path TO '';

CREATE FUNCTION public.delete_account_owned_data(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  -- A missing account preserves the former idempotent cleanup behavior: there
  -- is no row to lock, but the private core still removes any residual data.
  PERFORM 1
  FROM auth.users AS account
  WHERE account.id = p_user_id
  FOR UPDATE;

  RETURN private.saker_sync_delete_account_owned_data_core(p_user_id);
END;
$function$;

-- -------------------------------------------------------------------------
-- Private synchronization metadata
-- -------------------------------------------------------------------------

CREATE TABLE private.sync_devices (
  user_id uuid NOT NULL
    REFERENCES auth.users(id) ON DELETE CASCADE,
  device_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'active',
  protocol_version integer NOT NULL,
  client_version bigint NOT NULL,
  platform text NOT NULL,
  app_version text NOT NULL,
  app_build bigint NOT NULL,
  registered_at timestamp with time zone NOT NULL
    DEFAULT pg_catalog.clock_timestamp(),
  last_seen_at timestamp with time zone NOT NULL
    DEFAULT pg_catalog.clock_timestamp(),
  revoked_at timestamp with time zone,
  PRIMARY KEY (user_id, device_id),
  CONSTRAINT sync_devices_status_check
    CHECK (status IN ('active', 'revoked')),
  CONSTRAINT sync_devices_protocol_check
    CHECK (protocol_version = 1),
  CONSTRAINT sync_devices_client_version_check
    CHECK (client_version BETWEEN 1 AND 9007199254740991),
  CONSTRAINT sync_devices_platform_check
    CHECK (platform IN ('android', 'ios')),
  CONSTRAINT sync_devices_app_version_check
    CHECK (pg_catalog.char_length(pg_catalog.btrim(app_version)) BETWEEN 1 AND 64),
  CONSTRAINT sync_devices_app_build_check
    CHECK (app_build BETWEEN 1 AND 9007199254740991),
  CONSTRAINT sync_devices_revocation_check
    CHECK (
      (status = 'active' AND revoked_at IS NULL)
      OR (status = 'revoked' AND revoked_at IS NOT NULL)
    ),
  CONSTRAINT sync_devices_timestamp_order_check
    CHECK (last_seen_at >= registered_at)
);

CREATE TABLE private.sync_streams (
  user_id uuid NOT NULL
    REFERENCES auth.users(id) ON DELETE CASCADE,
  domain text NOT NULL,
  current_cursor bigint NOT NULL DEFAULT 0,
  retention_floor_cursor bigint NOT NULL DEFAULT 0,
  created_at timestamp with time zone NOT NULL
    DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamp with time zone NOT NULL
    DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (user_id, domain),
  CONSTRAINT sync_streams_domain_check
    CHECK (domain IN ('weight', 'water')),
  CONSTRAINT sync_streams_cursor_check
    CHECK (
      current_cursor BETWEEN 0 AND 9007199254740991
      AND retention_floor_cursor BETWEEN 0 AND current_cursor
    )
);

CREATE TABLE private.sync_entities (
  user_id uuid NOT NULL,
  domain text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  server_version bigint NOT NULL,
  change_type text NOT NULL,
  record jsonb,
  changed_at timestamp with time zone NOT NULL,
  deleted_at timestamp with time zone,
  PRIMARY KEY (user_id, domain, entity_id),
  CONSTRAINT sync_entities_stream_fkey
    FOREIGN KEY (user_id, domain)
    REFERENCES private.sync_streams(user_id, domain)
    ON DELETE CASCADE,
  CONSTRAINT sync_entities_domain_type_check
    CHECK (
      (domain = 'weight' AND entity_type = 'weight_entry')
      OR (domain = 'water' AND entity_type = 'water_entry')
    ),
  CONSTRAINT sync_entities_version_check
    CHECK (server_version BETWEEN 1 AND 9007199254740991),
  CONSTRAINT sync_entities_change_check
    CHECK (
      (
        change_type = 'upsert'
        AND record IS NOT NULL
        AND pg_catalog.jsonb_typeof(record) = 'object'
        AND deleted_at IS NULL
      )
      OR (
        change_type = 'delete'
        AND record IS NULL
        AND deleted_at IS NOT NULL
      )
    )
);

CREATE TABLE private.sync_changes (
  user_id uuid NOT NULL,
  domain text NOT NULL,
  cursor bigint NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  change_type text NOT NULL,
  server_version bigint NOT NULL,
  record jsonb,
  changed_at timestamp with time zone NOT NULL,
  PRIMARY KEY (user_id, domain, cursor),
  CONSTRAINT sync_changes_stream_fkey
    FOREIGN KEY (user_id, domain)
    REFERENCES private.sync_streams(user_id, domain)
    ON DELETE CASCADE,
  CONSTRAINT sync_changes_domain_type_check
    CHECK (
      (domain = 'weight' AND entity_type = 'weight_entry')
      OR (domain = 'water' AND entity_type = 'water_entry')
    ),
  CONSTRAINT sync_changes_cursor_check
    CHECK (cursor BETWEEN 1 AND 9007199254740991),
  CONSTRAINT sync_changes_version_check
    CHECK (server_version BETWEEN 1 AND 9007199254740991),
  CONSTRAINT sync_changes_record_check
    CHECK (
      (
        change_type = 'upsert'
        AND record IS NOT NULL
        AND pg_catalog.jsonb_typeof(record) = 'object'
      )
      OR (change_type = 'delete' AND record IS NULL)
    )
);

CREATE TABLE private.sync_receipts (
  user_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  device_id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_digest bytea NOT NULL,
  domain text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  command text NOT NULL,
  operation_result jsonb NOT NULL,
  created_at timestamp with time zone NOT NULL
    DEFAULT pg_catalog.clock_timestamp(),
  expires_at timestamp with time zone NOT NULL,
  PRIMARY KEY (user_id, operation_id),
  CONSTRAINT sync_receipts_user_fkey
    FOREIGN KEY (user_id)
    REFERENCES auth.users(id)
    ON DELETE CASCADE,
  CONSTRAINT sync_receipts_device_fkey
    FOREIGN KEY (user_id, device_id)
    REFERENCES private.sync_devices(user_id, device_id)
    ON DELETE CASCADE,
  CONSTRAINT sync_receipts_domain_type_check
    CHECK (
      (domain = 'weight' AND entity_type = 'weight_entry')
      OR (domain = 'water' AND entity_type = 'water_entry')
    ),
  CONSTRAINT sync_receipts_digest_check
    CHECK (pg_catalog.octet_length(request_digest) = 32),
  CONSTRAINT sync_receipts_result_check
    CHECK (pg_catalog.jsonb_typeof(operation_result) = 'object'),
  CONSTRAINT sync_receipts_expiry_check
    CHECK (expires_at = created_at + interval '365 days')
);

CREATE TABLE private.sync_checkpoints (
  user_id uuid NOT NULL,
  device_id uuid NOT NULL,
  domain text NOT NULL,
  acknowledged_cursor bigint NOT NULL DEFAULT 0,
  created_at timestamp with time zone NOT NULL
    DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamp with time zone NOT NULL
    DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (user_id, device_id, domain),
  CONSTRAINT sync_checkpoints_device_fkey
    FOREIGN KEY (user_id, device_id)
    REFERENCES private.sync_devices(user_id, device_id)
    ON DELETE CASCADE,
  CONSTRAINT sync_checkpoints_stream_fkey
    FOREIGN KEY (user_id, domain)
    REFERENCES private.sync_streams(user_id, domain)
    ON DELETE CASCADE,
  CONSTRAINT sync_checkpoints_domain_check
    CHECK (domain IN ('weight', 'water')),
  CONSTRAINT sync_checkpoints_cursor_check
    CHECK (acknowledged_cursor BETWEEN 0 AND 9007199254740991)
);

CREATE TABLE private.sync_snapshot_sessions (
  session_id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  user_id uuid NOT NULL,
  device_id uuid NOT NULL,
  domain text NOT NULL,
  snapshot_cursor bigint NOT NULL,
  token_digest bytea NOT NULL UNIQUE,
  created_at timestamp with time zone NOT NULL
    DEFAULT pg_catalog.clock_timestamp(),
  expires_at timestamp with time zone NOT NULL,
  completed_at timestamp with time zone,
  CONSTRAINT sync_snapshot_sessions_user_fkey
    FOREIGN KEY (user_id)
    REFERENCES auth.users(id)
    ON DELETE CASCADE,
  CONSTRAINT sync_snapshot_sessions_device_fkey
    FOREIGN KEY (user_id, device_id)
    REFERENCES private.sync_devices(user_id, device_id)
    ON DELETE CASCADE,
  CONSTRAINT sync_snapshot_sessions_stream_fkey
    FOREIGN KEY (user_id, domain)
    REFERENCES private.sync_streams(user_id, domain)
    ON DELETE CASCADE,
  CONSTRAINT sync_snapshot_sessions_scope_key
    UNIQUE (session_id, user_id, device_id, domain),
  CONSTRAINT sync_snapshot_sessions_domain_check
    CHECK (domain IN ('weight', 'water')),
  CONSTRAINT sync_snapshot_sessions_cursor_check
    CHECK (snapshot_cursor BETWEEN 0 AND 9007199254740991),
  CONSTRAINT sync_snapshot_sessions_digest_check
    CHECK (pg_catalog.octet_length(token_digest) = 32),
  CONSTRAINT sync_snapshot_sessions_expiry_check
    CHECK (
      expires_at > created_at
      AND expires_at <= created_at + interval '15 minutes'
    ),
  CONSTRAINT sync_snapshot_sessions_completion_check
    CHECK (completed_at IS NULL OR completed_at >= created_at)
);

CREATE TABLE private.sync_snapshot_records (
  session_id uuid NOT NULL,
  user_id uuid NOT NULL,
  device_id uuid NOT NULL,
  domain text NOT NULL,
  ordinal bigint NOT NULL,
  page_token text NOT NULL DEFAULT (
    'sp1_' || pg_catalog.replace(
      pg_catalog.gen_random_uuid()::text,
      '-',
      ''
    )
  ),
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  server_version bigint NOT NULL,
  changed_at timestamp with time zone NOT NULL,
  record jsonb NOT NULL,
  PRIMARY KEY (session_id, ordinal),
  CONSTRAINT sync_snapshot_records_session_fkey
    FOREIGN KEY (session_id, user_id, device_id, domain)
    REFERENCES private.sync_snapshot_sessions(
      session_id,
      user_id,
      device_id,
      domain
    )
    ON DELETE CASCADE,
  CONSTRAINT sync_snapshot_records_page_token_key
    UNIQUE (session_id, page_token),
  CONSTRAINT sync_snapshot_records_entity_key
    UNIQUE (session_id, entity_id),
  CONSTRAINT sync_snapshot_records_domain_type_check
    CHECK (
      (domain = 'weight' AND entity_type = 'weight_entry')
      OR (domain = 'water' AND entity_type = 'water_entry')
    ),
  CONSTRAINT sync_snapshot_records_ordinal_check
    CHECK (ordinal BETWEEN 1 AND 9007199254740991),
  CONSTRAINT sync_snapshot_records_page_token_check
    CHECK (
      pg_catalog.char_length(page_token) BETWEEN 1 AND 4096
      AND page_token !~ '[[:space:][:cntrl:]]'
    ),
  CONSTRAINT sync_snapshot_records_version_check
    CHECK (server_version BETWEEN 1 AND 9007199254740991),
  CONSTRAINT sync_snapshot_records_record_check
    CHECK (pg_catalog.jsonb_typeof(record) = 'object')
);

CREATE INDEX sync_devices_status_seen_idx
  ON private.sync_devices (status, last_seen_at);
CREATE INDEX sync_entities_retention_idx
  ON private.sync_entities (change_type, changed_at);
CREATE INDEX sync_changes_retention_idx
  ON private.sync_changes (changed_at, user_id, domain, cursor);
CREATE INDEX sync_receipts_expiry_idx
  ON private.sync_receipts (expires_at);
CREATE INDEX sync_receipts_device_created_idx
  ON private.sync_receipts (user_id, device_id, created_at DESC);
CREATE INDEX sync_checkpoints_updated_idx
  ON private.sync_checkpoints (updated_at);
CREATE INDEX sync_checkpoints_stream_fkey_idx
  ON private.sync_checkpoints (user_id, domain, device_id);
CREATE INDEX sync_snapshot_sessions_expiry_idx
  ON private.sync_snapshot_sessions (expires_at);
CREATE INDEX sync_snapshot_sessions_device_fkey_idx
  ON private.sync_snapshot_sessions (user_id, device_id, domain, session_id);
CREATE INDEX sync_snapshot_sessions_stream_fkey_idx
  ON private.sync_snapshot_sessions (user_id, domain, device_id, session_id);
CREATE INDEX sync_snapshot_records_session_fkey_idx
  ON private.sync_snapshot_records (
    session_id,
    user_id,
    device_id,
    domain,
    ordinal
  );

-- -------------------------------------------------------------------------
-- Internal validation, ordering, and trigger helpers
-- -------------------------------------------------------------------------

CREATE FUNCTION private.saker_sync_is_uuid_text(p_value text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
STRICT
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT p_value ~
    '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$';
$function$;

CREATE FUNCTION private.saker_sync_is_uuid_v7_text(p_value text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
STRICT
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT p_value ~
    '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-7[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$';
$function$;

CREATE FUNCTION private.saker_sync_is_uuid_v7(p_value uuid)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
STRICT
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT private.saker_sync_is_uuid_v7_text(p_value::text);
$function$;

CREATE FUNCTION private.saker_sync_is_offset_timestamp(p_value text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
STRICT
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  IF p_value !~
    '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$' THEN
    RETURN false;
  END IF;

  PERFORM p_value::timestamp with time zone;
  RETURN true;
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$function$;

CREATE FUNCTION private.saker_sync_has_exact_keys(
  p_value jsonb,
  p_keys text[]
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
STRICT
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT CASE
    WHEN pg_catalog.jsonb_typeof(p_value) <> 'object' THEN false
    ELSE
      (
        SELECT pg_catalog.count(*) = pg_catalog.cardinality(p_keys)
        FROM pg_catalog.jsonb_object_keys(p_value) AS key_name
      )
      AND NOT EXISTS (
        SELECT 1
        FROM pg_catalog.jsonb_object_keys(p_value) AS key_name
        WHERE NOT (key_name = ANY (p_keys))
      )
      AND NOT EXISTS (
        SELECT 1
        FROM pg_catalog.unnest(p_keys) AS required_key
        WHERE NOT (p_value ? required_key)
      )
  END;
$function$;

CREATE FUNCTION private.saker_sync_token_digest(p_token text)
RETURNS bytea
LANGUAGE sql
IMMUTABLE
STRICT
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT extensions.digest(
    pg_catalog.convert_to(p_token, 'UTF8'),
    'sha256'
  );
$function$;

CREATE FUNCTION private.saker_sync_require_caller()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  caller_id uuid := auth.uid();
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.'
      USING ERRCODE = '42501';
  END IF;

  -- Supabase anonymous users carry the authenticated database role. Saker
  -- sync requires a durable server account and rejects that JWT state.
  IF coalesce(auth.jwt() ->> 'is_anonymous', 'false') = 'true' THEN
    RAISE EXCEPTION 'Anonymous accounts cannot bind a sync replica.'
      USING ERRCODE = '42501';
  END IF;

  RETURN caller_id;
END;
$function$;

CREATE FUNCTION private.saker_sync_require_device(
  p_user_id uuid,
  p_device_id uuid,
  p_client_version bigint
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  device_status text;
BEGIN
  IF p_client_version IS NULL
    OR p_client_version NOT BETWEEN 1 AND 9007199254740991 THEN
    RAISE EXCEPTION 'client_version is unsupported.'
      USING ERRCODE = '22023';
  END IF;

  SELECT device.status
  INTO device_status
  FROM private.sync_devices AS device
  WHERE device.user_id = p_user_id
    AND device.device_id = p_device_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The device is not registered.'
      USING ERRCODE = '42501';
  END IF;

  IF device_status <> 'active' THEN
    RAISE EXCEPTION 'The device is revoked.'
      USING ERRCODE = '42501';
  END IF;

  UPDATE private.sync_devices AS device
  SET
    client_version = p_client_version,
    last_seen_at = pg_catalog.clock_timestamp()
  WHERE device.user_id = p_user_id
    AND device.device_id = p_device_id;
END;
$function$;

CREATE FUNCTION private.saker_sync_lock_account(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  -- Every sync request holds the immutable account row through transaction
  -- end. Direct auth.users DELETE and the supported cleanup wrapper acquire a
  -- conflicting row lock before cascades, so no request can straddle account
  -- deletion and recreate device/stream lock inversions.
  PERFORM 1
  FROM auth.users AS account
  WHERE account.id = p_user_id
  FOR KEY SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The account is unavailable.'
      USING ERRCODE = '42501';
  END IF;
END;
$function$;

CREATE FUNCTION private.saker_sync_allocate_cursor(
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
  IF p_domain NOT IN ('weight', 'water') THEN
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

CREATE FUNCTION private.saker_sync_record_change(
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

CREATE FUNCTION private.saker_sync_prepare_weight_log()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.sync_id := coalesce(
      NEW.sync_id,
      pg_catalog.gen_random_uuid()
    );
    NEW.server_version := 1;
  ELSE
    IF NEW.user_id IS DISTINCT FROM OLD.user_id
      OR NEW.sync_id IS DISTINCT FROM OLD.sync_id THEN
      RAISE EXCEPTION 'Weight sync ownership and identity are immutable.'
        USING ERRCODE = '42501';
    END IF;
    IF OLD.server_version >= 9007199254740991 THEN
      RAISE EXCEPTION 'The Weight server revision is exhausted.'
        USING ERRCODE = '22003';
    END IF;
    NEW.server_version := OLD.server_version + 1;
  END IF;

  NEW.log_source := pg_catalog.lower(pg_catalog.btrim(NEW.log_source));
  NEW.sync_updated_at := pg_catalog.statement_timestamp();
  RETURN NEW;
END;
$function$;

CREATE FUNCTION private.saker_sync_prepare_water_log()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.sync_id := coalesce(
      NEW.sync_id,
      pg_catalog.gen_random_uuid()
    );
    NEW.server_version := 1;
  ELSE
    IF NEW.user_id IS DISTINCT FROM OLD.user_id
      OR NEW.sync_id IS DISTINCT FROM OLD.sync_id THEN
      RAISE EXCEPTION 'Water sync ownership and identity are immutable.'
        USING ERRCODE = '42501';
    END IF;
    IF OLD.server_version >= 9007199254740991 THEN
      RAISE EXCEPTION 'The Water server revision is exhausted.'
        USING ERRCODE = '22003';
    END IF;
    NEW.server_version := OLD.server_version + 1;
  END IF;

  NEW.sync_updated_at := pg_catalog.statement_timestamp();
  RETURN NEW;
END;
$function$;

CREATE FUNCTION private.saker_sync_capture_weight_log()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  canonical_record jsonb;
  changed_time timestamp with time zone;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- During an auth.users ON DELETE CASCADE the parent is already invisible
    -- to this statement. All owner sync metadata is cascading away, so do not
    -- resurrect a stream solely to record an account-erasure tombstone.
    IF NOT EXISTS (
      SELECT 1
      FROM auth.users AS account
      WHERE account.id = OLD.user_id
    ) THEN
      RETURN OLD;
    END IF;
    changed_time := pg_catalog.statement_timestamp();
    PERFORM private.saker_sync_record_change(
      OLD.user_id,
      'weight',
      'weight_entry',
      OLD.sync_id,
      OLD.server_version + 1,
      'delete',
      NULL,
      changed_time,
      false
    );
    RETURN OLD;
  END IF;

  canonical_record := pg_catalog.jsonb_build_object(
    'sync_id', NEW.sync_id,
    'weight_kg', NEW.weight_kg,
    'logged_at', NEW.logged_at,
    'log_source', NEW.log_source,
    'server_version', NEW.server_version
  );

  PERFORM private.saker_sync_record_change(
    NEW.user_id,
    'weight',
    'weight_entry',
    NEW.sync_id,
    NEW.server_version,
    'upsert',
    canonical_record,
    NEW.sync_updated_at,
    TG_OP = 'INSERT'
  );
  RETURN NEW;
END;
$function$;

CREATE FUNCTION private.saker_sync_capture_water_log()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  canonical_record jsonb;
  changed_time timestamp with time zone;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM auth.users AS account
      WHERE account.id = OLD.user_id
    ) THEN
      RETURN OLD;
    END IF;
    changed_time := pg_catalog.statement_timestamp();
    PERFORM private.saker_sync_record_change(
      OLD.user_id,
      'water',
      'water_entry',
      OLD.sync_id,
      OLD.server_version + 1,
      'delete',
      NULL,
      changed_time,
      false
    );
    RETURN OLD;
  END IF;

  canonical_record := pg_catalog.jsonb_build_object(
    'sync_id', NEW.sync_id,
    'amount_ml', NEW.amount_ml,
    'logged_at', NEW.logged_at,
    'server_version', NEW.server_version
  );

  PERFORM private.saker_sync_record_change(
    NEW.user_id,
    'water',
    'water_entry',
    NEW.sync_id,
    NEW.server_version,
    'upsert',
    canonical_record,
    NEW.sync_updated_at,
    TG_OP = 'INSERT'
  );
  RETURN NEW;
END;
$function$;

-- -------------------------------------------------------------------------
-- Deterministic initial canonical stream
-- -------------------------------------------------------------------------

WITH seed_rows AS (
  SELECT weight.user_id, 'weight'::text AS domain
  FROM public.weight_logs AS weight
  UNION ALL
  SELECT water.user_id, 'water'::text AS domain
  FROM public.water_logs AS water
), stream_counts AS (
  SELECT user_id, domain, pg_catalog.count(*)::bigint AS current_cursor
  FROM seed_rows
  GROUP BY user_id, domain
)
INSERT INTO private.sync_streams (
  user_id,
  domain,
  current_cursor,
  retention_floor_cursor
)
SELECT user_id, domain, current_cursor, 0
FROM stream_counts
ORDER BY user_id, domain;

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
SELECT
  weight.user_id,
  'weight',
  'weight_entry',
  weight.sync_id,
  weight.server_version,
  'upsert',
  pg_catalog.jsonb_build_object(
    'sync_id', weight.sync_id,
    'weight_kg', weight.weight_kg,
    'logged_at', weight.logged_at,
    'log_source', pg_catalog.lower(pg_catalog.btrim(weight.log_source)),
    'server_version', weight.server_version
  ),
  weight.sync_updated_at,
  NULL::timestamp with time zone
FROM public.weight_logs AS weight
UNION ALL
SELECT
  water.user_id,
  'water',
  'water_entry',
  water.sync_id,
  water.server_version,
  'upsert',
  pg_catalog.jsonb_build_object(
    'sync_id', water.sync_id,
    'amount_ml', water.amount_ml,
    'logged_at', water.logged_at,
    'server_version', water.server_version
  ),
  water.sync_updated_at,
  NULL::timestamp with time zone
FROM public.water_logs AS water;

WITH seed_source AS (
  SELECT
    weight.user_id,
    'weight'::text AS domain,
    'weight_entry'::text AS entity_type,
    weight.sync_id AS entity_id,
    weight.server_version,
    pg_catalog.jsonb_build_object(
      'sync_id', weight.sync_id,
      'weight_kg', weight.weight_kg,
      'logged_at', weight.logged_at,
      'log_source', weight.log_source,
      'server_version', weight.server_version
    ) AS record,
    weight.sync_updated_at AS changed_at,
    weight.logged_at AS legacy_logged_at,
    weight.id::bigint AS legacy_id
  FROM public.weight_logs AS weight
  UNION ALL
  SELECT
    water.user_id,
    'water'::text AS domain,
    'water_entry'::text AS entity_type,
    water.sync_id AS entity_id,
    water.server_version,
    pg_catalog.jsonb_build_object(
      'sync_id', water.sync_id,
      'amount_ml', water.amount_ml,
      'logged_at', water.logged_at,
      'server_version', water.server_version
    ) AS record,
    water.sync_updated_at AS changed_at,
    water.logged_at AS legacy_logged_at,
    water.id::bigint AS legacy_id
  FROM public.water_logs AS water
), ordered_seed AS (
  SELECT
    seed.user_id,
    seed.domain,
    pg_catalog.row_number() OVER (
      PARTITION BY seed.user_id, seed.domain
      ORDER BY seed.legacy_logged_at, seed.legacy_id
    ) AS cursor,
    seed.entity_type,
    seed.entity_id,
    'upsert'::text AS change_type,
    seed.server_version,
    seed.record,
    seed.changed_at
  FROM seed_source AS seed
)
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
SELECT
  user_id,
  domain,
  cursor,
  entity_type,
  entity_id,
  change_type,
  server_version,
  record,
  changed_at
FROM ordered_seed
ORDER BY user_id, domain, cursor;

-- Trigger names sort after the existing legacy user-id trigger. Seed/backfill
-- is complete before capture begins, so each pre-P5 row appears exactly once.
CREATE TRIGGER zz_saker_sync_prepare_weight_logs
BEFORE INSERT OR UPDATE ON public.weight_logs
FOR EACH ROW EXECUTE FUNCTION private.saker_sync_prepare_weight_log();

CREATE TRIGGER zz_saker_sync_capture_weight_logs
AFTER INSERT OR UPDATE OR DELETE ON public.weight_logs
FOR EACH ROW EXECUTE FUNCTION private.saker_sync_capture_weight_log();

CREATE TRIGGER zz_saker_sync_prepare_water_logs
BEFORE INSERT OR UPDATE ON public.water_logs
FOR EACH ROW EXECUTE FUNCTION private.saker_sync_prepare_water_log();

CREATE TRIGGER zz_saker_sync_capture_water_logs
AFTER INSERT OR UPDATE OR DELETE ON public.water_logs
FOR EACH ROW EXECUTE FUNCTION private.saker_sync_capture_water_log();

-- -------------------------------------------------------------------------
-- Caller-scoped device and push primitives
-- -------------------------------------------------------------------------

CREATE FUNCTION private.saker_sync_register_device_impl(
  p_device_id uuid,
  p_protocol_version integer,
  p_client_version bigint,
  p_platform text,
  p_app_version text,
  p_app_build bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  caller_id uuid := private.saker_sync_require_caller();
  server_time timestamp with time zone := pg_catalog.clock_timestamp();
  persisted_status text;
  registration_time timestamp with time zone;
  persisted_last_seen_at timestamp with time zone;
BEGIN
  IF NOT coalesce(
    private.saker_sync_is_uuid_v7(p_device_id),
    false
  ) THEN
    RAISE EXCEPTION 'device_id must be UUIDv7.'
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
  IF p_platform IS NULL OR p_platform NOT IN ('android', 'ios') THEN
    RAISE EXCEPTION 'platform is unsupported.'
      USING ERRCODE = '22023';
  END IF;
  IF p_app_version IS NULL
    OR pg_catalog.char_length(pg_catalog.btrim(p_app_version))
      NOT BETWEEN 1 AND 64 THEN
    RAISE EXCEPTION 'app_version is invalid.'
      USING ERRCODE = '22023';
  END IF;
  IF p_app_build IS NULL
    OR p_app_build NOT BETWEEN 1 AND 9007199254740991 THEN
    RAISE EXCEPTION 'app_build is invalid.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM private.saker_sync_lock_account(caller_id);

  -- One upsert is the registration serialization point. Concurrent first
  -- registration attempts cannot both observe absence, and a registration
  -- that began earlier cannot move last_seen_at backwards after waiting for
  -- a later request. Revoked rows are deliberately not resurrected.
  INSERT INTO private.sync_devices AS device (
    user_id,
    device_id,
    status,
    protocol_version,
    client_version,
    platform,
    app_version,
    app_build,
    registered_at,
    last_seen_at
  )
  VALUES (
    caller_id,
    p_device_id,
    'active',
    p_protocol_version,
    p_client_version,
    p_platform,
    pg_catalog.btrim(p_app_version),
    p_app_build,
    server_time,
    server_time
  )
  ON CONFLICT (user_id, device_id) DO UPDATE
  SET
    protocol_version = EXCLUDED.protocol_version,
    client_version = EXCLUDED.client_version,
    platform = EXCLUDED.platform,
    app_version = EXCLUDED.app_version,
    app_build = EXCLUDED.app_build,
    last_seen_at = greatest(
      device.last_seen_at,
      EXCLUDED.last_seen_at
    )
  WHERE device.status = 'active'
  RETURNING
    device.status,
    device.registered_at,
    device.last_seen_at
  INTO persisted_status, registration_time, persisted_last_seen_at;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The device is revoked.'
      USING ERRCODE = '42501';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'device_id', p_device_id,
    'device_status', persisted_status,
    'protocol_version', 1,
    'minimum_client_version', 1,
    'registered_at', registration_time,
    'last_seen_at', persisted_last_seen_at,
    'server_time', server_time
  );
END;
$function$;

CREATE FUNCTION private.saker_sync_rejected_result(
  p_operation_id uuid,
  p_code text,
  p_message text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT pg_catalog.jsonb_strip_nulls(
    pg_catalog.jsonb_build_object(
      'operation_id', p_operation_id,
      'operation_status', 'rejected',
      'error_code', p_code,
      'error_message', p_message
    )
  );
$function$;

CREATE FUNCTION private.saker_sync_conflict_result(
  p_user_id uuid,
  p_operation_id uuid,
  p_domain text,
  p_entity_type text,
  p_entity_id uuid,
  p_base_version bigint
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  entity_row private.sync_entities%ROWTYPE;
BEGIN
  SELECT entity.*
  INTO entity_row
  FROM private.sync_entities AS entity
  WHERE entity.user_id = p_user_id
    AND entity.domain = p_domain
    AND entity.entity_type = p_entity_type
    AND entity.entity_id = p_entity_id;

  IF NOT FOUND THEN
    RETURN private.saker_sync_rejected_result(
      p_operation_id,
      'entity_not_found',
      'The entry does not exist.'
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'operation_id', p_operation_id,
    'operation_status', 'conflict',
    'conflict', pg_catalog.jsonb_build_object(
      'code', CASE
        WHEN entity_row.change_type = 'delete' THEN 'entity_deleted'
        ELSE 'stale_base_version'
      END,
      'entity_type', p_entity_type,
      'entity_id', p_entity_id,
      'base_version', p_base_version,
      'server_version', entity_row.server_version,
      'server_change_type', entity_row.change_type,
      'server_changed_at', entity_row.changed_at,
      'message', CASE
        WHEN entity_row.change_type = 'delete'
          THEN 'The entry was deleted on another device.'
        ELSE 'The entry changed on another device.'
      END,
      'server_record', coalesce(
        entity_row.record,
        '{}'::jsonb
      )
    )
  );
END;
$function$;

CREATE FUNCTION private.saker_sync_store_receipt(
  p_user_id uuid,
  p_operation_id uuid,
  p_device_id uuid,
  p_request_id uuid,
  p_request_digest bytea,
  p_domain text,
  p_entity_type text,
  p_entity_id uuid,
  p_command text,
  p_result jsonb,
  p_created_at timestamp with time zone
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $function$
  INSERT INTO private.sync_receipts (
    user_id,
    operation_id,
    device_id,
    request_id,
    request_digest,
    domain,
    entity_type,
    entity_id,
    command,
    operation_result,
    created_at,
    expires_at
  )
  VALUES (
    p_user_id,
    p_operation_id,
    p_device_id,
    p_request_id,
    p_request_digest,
    p_domain,
    p_entity_type,
    p_entity_id,
    p_command,
    p_result,
    p_created_at,
    p_created_at + interval '365 days'
  );
$function$;

CREATE FUNCTION private.saker_sync_apply_operation(
  p_user_id uuid,
  p_request_id uuid,
  p_client_version bigint,
  p_operation jsonb,
  p_server_time timestamp with time zone
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_operation_id uuid;
  v_device_id uuid;
  v_entity_id uuid;
  v_entity_type text;
  v_command_name text;
  v_domain_name text;
  v_base_version bigint;
  v_payload_version integer;
  v_operation_created_at timestamp with time zone;
  v_payload jsonb;
  v_request_digest bytea;
  v_prior_receipt private.sync_receipts%ROWTYPE;
  v_operation_result jsonb;
  v_current_version bigint;
  v_row_exists boolean;
  v_canonical_record jsonb;
  v_weight_value double precision;
  v_water_numeric numeric;
  v_water_value bigint;
  v_logged_time timestamp with time zone;
  v_deleted_time timestamp with time zone;
  v_source_value text;
BEGIN
  IF NOT coalesce(private.saker_sync_has_exact_keys(
    p_operation,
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
  ), false) THEN
    RAISE EXCEPTION 'A sync operation has an invalid shape.'
      USING ERRCODE = '22023';
  END IF;

  v_operation_id := (p_operation ->> 'operation_id')::uuid;
  v_device_id := (p_operation ->> 'device_id')::uuid;
  v_entity_id := (p_operation ->> 'entity_id')::uuid;
  v_entity_type := p_operation ->> 'entity_type';
  v_command_name := p_operation ->> 'command';
  v_base_version := (p_operation ->> 'base_version')::bigint;
  v_payload_version := (p_operation ->> 'payload_version')::integer;
  v_operation_created_at := (p_operation ->> 'created_at')::timestamptz;
  v_payload := p_operation -> 'payload';

  IF NOT coalesce(
    private.saker_sync_is_uuid_v7(v_operation_id),
    false
  )
    OR NOT coalesce(
      private.saker_sync_is_uuid_v7(v_device_id),
      false
    ) THEN
    RAISE EXCEPTION 'Operation and device IDs must be UUIDv7.'
      USING ERRCODE = '22023';
  END IF;
  IF v_base_version NOT BETWEEN 0 AND 9007199254740991 THEN
    RAISE EXCEPTION 'base_version is invalid.'
      USING ERRCODE = '22023';
  END IF;
  IF v_payload_version <> 1 THEN
    RAISE EXCEPTION 'payload_version is unsupported.'
      USING ERRCODE = '22023';
  END IF;

  v_domain_name := CASE v_entity_type
    WHEN 'weight_entry' THEN 'weight'
    WHEN 'water_entry' THEN 'water'
  END;
  IF v_domain_name IS NULL THEN
    RAISE EXCEPTION 'entity_type is unsupported.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT (
    (v_entity_type = 'weight_entry' AND v_command_name IN (
      'create_weight_entry',
      'update_weight_entry',
      'delete_weight_entry'
    ))
    OR (v_entity_type = 'water_entry' AND v_command_name IN (
      'create_water_entry',
      'update_water_entry',
      'delete_water_entry'
    ))
  ) THEN
    RAISE EXCEPTION 'command is not valid for entity_type.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM private.saker_sync_require_device(
    p_user_id,
    v_device_id,
    p_client_version
  );

  v_request_digest := private.saker_sync_token_digest(p_operation::text);

  SELECT receipt.*
  INTO v_prior_receipt
  FROM private.sync_receipts AS receipt
  WHERE receipt.user_id = p_user_id
    AND receipt.operation_id = v_operation_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_prior_receipt.request_digest <> v_request_digest THEN
      RETURN private.saker_sync_rejected_result(
        v_operation_id,
        'operation_id_reused',
        'The operation ID was already used for different input.'
      );
    END IF;

    IF v_prior_receipt.operation_result ->> 'operation_status' = 'applied' THEN
      RETURN v_prior_receipt.operation_result
        || pg_catalog.jsonb_build_object('operation_status', 'duplicate');
    END IF;
    RETURN v_prior_receipt.operation_result;
  END IF;

  IF v_operation_created_at > p_server_time + interval '5 minutes' THEN
    v_operation_result := private.saker_sync_rejected_result(
      v_operation_id,
      'operation_created_in_future',
      'The operation timestamp is too far in the future.'
    );
  ELSIF v_operation_created_at < p_server_time - interval '365 days' THEN
    v_operation_result := private.saker_sync_rejected_result(
      v_operation_id,
      'operation_receipt_expired',
      'The operation is outside the idempotency-retention window.'
    );
  ELSIF v_command_name LIKE 'create\_%' ESCAPE '\'
    AND NOT private.saker_sync_is_uuid_v7(v_entity_id) THEN
    v_operation_result := private.saker_sync_rejected_result(
      v_operation_id,
      'invalid_entity_id',
      'New synchronized entities require a UUIDv7 identity.'
    );
  END IF;

  IF v_operation_result IS NOT NULL THEN
    PERFORM private.saker_sync_store_receipt(
      p_user_id,
      v_operation_id,
      v_device_id,
      p_request_id,
      v_request_digest,
      v_domain_name,
      v_entity_type,
      v_entity_id,
      v_command_name,
      v_operation_result,
      p_server_time
    );
    RETURN v_operation_result;
  END IF;

  -- Structural payload mistakes are request-level errors. Semantic domain
  -- values are per-operation rejections and receive durable receipts.
  IF v_command_name IN ('create_weight_entry', 'update_weight_entry') THEN
    IF NOT coalesce(private.saker_sync_has_exact_keys(
      v_payload,
      ARRAY['weight_kg', 'logged_at', 'log_source']::text[]
    ), false)
      OR pg_catalog.jsonb_typeof(v_payload -> 'weight_kg') <> 'number'
      OR pg_catalog.jsonb_typeof(v_payload -> 'logged_at') <> 'string'
      OR pg_catalog.jsonb_typeof(v_payload -> 'log_source') <> 'string' THEN
      RAISE EXCEPTION 'Weight payload has an invalid shape.'
        USING ERRCODE = '22023';
    END IF;
    IF NOT coalesce(
      private.saker_sync_is_offset_timestamp(v_payload ->> 'logged_at'),
      false
    ) THEN
      RAISE EXCEPTION 'Weight logged_at must be an offset timestamp.'
        USING ERRCODE = '22023';
    END IF;
    -- JSON numeric accepts a wider exponent range than float8. Convert inside
    -- a guarded block so non-representable values follow the stable semantic
    -- rejection path instead of escaping as numeric_value_out_of_range.
    BEGIN
      v_weight_value := (v_payload ->> 'weight_kg')::double precision;
    EXCEPTION WHEN numeric_value_out_of_range THEN
      v_weight_value := NULL;
    END;
    v_logged_time := (v_payload ->> 'logged_at')::timestamptz;
    v_source_value := pg_catalog.lower(
      pg_catalog.btrim(v_payload ->> 'log_source')
    );
    IF v_weight_value IS NULL OR NOT (
      v_weight_value > 0::double precision
      AND v_weight_value < 'Infinity'::double precision
    ) THEN
      v_operation_result := private.saker_sync_rejected_result(
        v_operation_id,
        'invalid_weight_kg',
        'weight_kg must be finite and positive.'
      );
    ELSIF pg_catalog.char_length(v_source_value) NOT BETWEEN 1 AND 64 THEN
      v_operation_result := private.saker_sync_rejected_result(
        v_operation_id,
        'invalid_log_source',
        'log_source must contain 1 through 64 characters.'
      );
    END IF;
  ELSIF v_command_name = 'create_water_entry' THEN
    IF NOT coalesce(private.saker_sync_has_exact_keys(
      v_payload,
      ARRAY['amount_ml', 'logged_at']::text[]
    ), false)
      OR pg_catalog.jsonb_typeof(v_payload -> 'amount_ml') <> 'number'
      OR pg_catalog.jsonb_typeof(v_payload -> 'logged_at') <> 'string' THEN
      RAISE EXCEPTION 'Water create payload has an invalid shape.'
        USING ERRCODE = '22023';
    END IF;
    IF NOT coalesce(
      private.saker_sync_is_offset_timestamp(v_payload ->> 'logged_at'),
      false
    ) THEN
      RAISE EXCEPTION 'Water logged_at must be an offset timestamp.'
        USING ERRCODE = '22023';
    END IF;
    v_water_numeric := (v_payload ->> 'amount_ml')::numeric;
    v_logged_time := (v_payload ->> 'logged_at')::timestamptz;
    IF v_water_numeric NOT BETWEEN 1 AND 2147483647
      OR v_water_numeric <> pg_catalog.trunc(v_water_numeric) THEN
      v_operation_result := private.saker_sync_rejected_result(
        v_operation_id,
        'invalid_amount_ml',
        'amount_ml must be a positive signed 32-bit integer.'
      );
    ELSE
      v_water_value := v_water_numeric::bigint;
    END IF;
  ELSIF v_command_name = 'update_water_entry' THEN
    IF NOT coalesce(private.saker_sync_has_exact_keys(
      v_payload,
      ARRAY['amount_ml']::text[]
    ), false)
      OR pg_catalog.jsonb_typeof(v_payload -> 'amount_ml') <> 'number' THEN
      RAISE EXCEPTION 'Water update payload has an invalid shape.'
        USING ERRCODE = '22023';
    END IF;
    v_water_numeric := (v_payload ->> 'amount_ml')::numeric;
    IF v_water_numeric NOT BETWEEN 1 AND 2147483647
      OR v_water_numeric <> pg_catalog.trunc(v_water_numeric) THEN
      v_operation_result := private.saker_sync_rejected_result(
        v_operation_id,
        'invalid_amount_ml',
        'amount_ml must be a positive signed 32-bit integer.'
      );
    ELSE
      v_water_value := v_water_numeric::bigint;
    END IF;
  ELSE
    IF NOT coalesce(private.saker_sync_has_exact_keys(
      v_payload,
      ARRAY['deleted_at']::text[]
    ), false)
      OR pg_catalog.jsonb_typeof(v_payload -> 'deleted_at') <> 'string' THEN
      RAISE EXCEPTION 'Delete payload has an invalid shape.'
        USING ERRCODE = '22023';
    END IF;
    IF NOT coalesce(
      private.saker_sync_is_offset_timestamp(v_payload ->> 'deleted_at'),
      false
    ) THEN
      RAISE EXCEPTION 'deleted_at must be an offset timestamp.'
        USING ERRCODE = '22023';
    END IF;
    v_deleted_time := (v_payload ->> 'deleted_at')::timestamptz;
  END IF;

  IF v_operation_result IS NOT NULL THEN
    PERFORM private.saker_sync_store_receipt(
      p_user_id,
      v_operation_id,
      v_device_id,
      p_request_id,
      v_request_digest,
      v_domain_name,
      v_entity_type,
      v_entity_id,
      v_command_name,
      v_operation_result,
      p_server_time
    );
    RETURN v_operation_result;
  END IF;

  IF v_command_name LIKE 'create\_%' ESCAPE '\' AND v_base_version <> 0 THEN
    v_operation_result := private.saker_sync_rejected_result(
      v_operation_id,
      'invalid_base_version',
      'Create operations require base_version 0.'
    );
  END IF;

  IF v_operation_result IS NULL
    AND v_command_name = 'create_weight_entry' THEN
    BEGIN
      INSERT INTO public.weight_logs (
        user_id,
        sync_id,
        weight_kg,
        logged_at,
        log_source
      )
      VALUES (
        p_user_id,
        v_entity_id,
        v_weight_value,
        v_logged_time,
        v_source_value
      );
    EXCEPTION WHEN unique_violation THEN
      IF EXISTS (
        SELECT 1
        FROM private.sync_entities AS entity
        WHERE entity.user_id = p_user_id
          AND entity.domain = v_domain_name
          AND entity.entity_id = v_entity_id
      ) THEN
        v_operation_result := private.saker_sync_conflict_result(
          p_user_id,
          v_operation_id,
          v_domain_name,
          v_entity_type,
          v_entity_id,
          v_base_version
        );
      ELSE
        v_operation_result := private.saker_sync_rejected_result(
          v_operation_id,
          'duplicate_weight_entry',
          'The Weight entry conflicts with an existing unique record.'
        );
      END IF;
    END;
  ELSIF v_operation_result IS NULL
    AND v_command_name = 'create_water_entry' THEN
    BEGIN
      INSERT INTO public.water_logs (
        user_id,
        sync_id,
        amount_ml,
        logged_at
      )
      VALUES (
        p_user_id,
        v_entity_id,
        v_water_value::integer,
        v_logged_time
      );
    EXCEPTION WHEN unique_violation THEN
      v_operation_result := private.saker_sync_conflict_result(
        p_user_id,
        v_operation_id,
        v_domain_name,
        v_entity_type,
        v_entity_id,
        v_base_version
      );
    END;
  ELSIF v_operation_result IS NULL
    AND v_command_name = 'update_weight_entry' THEN
    SELECT weight.server_version
    INTO v_current_version
    FROM public.weight_logs AS weight
    WHERE weight.user_id = p_user_id
      AND weight.sync_id = v_entity_id
    FOR UPDATE;
    v_row_exists := FOUND;

    IF NOT v_row_exists OR v_current_version <> v_base_version THEN
      v_operation_result := private.saker_sync_conflict_result(
        p_user_id,
        v_operation_id,
        v_domain_name,
        v_entity_type,
        v_entity_id,
        v_base_version
      );
    ELSE
      BEGIN
        UPDATE public.weight_logs AS weight
        SET
          weight_kg = v_weight_value,
          logged_at = v_logged_time,
          log_source = v_source_value
        WHERE weight.user_id = p_user_id
          AND weight.sync_id = v_entity_id;
      EXCEPTION WHEN unique_violation THEN
        v_operation_result := private.saker_sync_rejected_result(
          v_operation_id,
          'duplicate_weight_entry',
          'The Weight entry conflicts with an existing unique record.'
        );
      END;
    END IF;
  ELSIF v_operation_result IS NULL
    AND v_command_name = 'update_water_entry' THEN
    SELECT water.server_version
    INTO v_current_version
    FROM public.water_logs AS water
    WHERE water.user_id = p_user_id
      AND water.sync_id = v_entity_id
    FOR UPDATE;
    v_row_exists := FOUND;

    IF NOT v_row_exists OR v_current_version <> v_base_version THEN
      v_operation_result := private.saker_sync_conflict_result(
        p_user_id,
        v_operation_id,
        v_domain_name,
        v_entity_type,
        v_entity_id,
        v_base_version
      );
    ELSE
      UPDATE public.water_logs AS water
      SET amount_ml = v_water_value::integer
      WHERE water.user_id = p_user_id
        AND water.sync_id = v_entity_id;
    END IF;
  ELSIF v_operation_result IS NULL
    AND v_command_name = 'delete_weight_entry' THEN
    SELECT weight.server_version
    INTO v_current_version
    FROM public.weight_logs AS weight
    WHERE weight.user_id = p_user_id
      AND weight.sync_id = v_entity_id
    FOR UPDATE;
    v_row_exists := FOUND;

    IF NOT v_row_exists OR v_current_version <> v_base_version THEN
      v_operation_result := private.saker_sync_conflict_result(
        p_user_id,
        v_operation_id,
        v_domain_name,
        v_entity_type,
        v_entity_id,
        v_base_version
      );
    ELSE
      DELETE FROM public.weight_logs AS weight
      WHERE weight.user_id = p_user_id
        AND weight.sync_id = v_entity_id;
    END IF;
  ELSIF v_operation_result IS NULL
    AND v_command_name = 'delete_water_entry' THEN
    SELECT water.server_version
    INTO v_current_version
    FROM public.water_logs AS water
    WHERE water.user_id = p_user_id
      AND water.sync_id = v_entity_id
    FOR UPDATE;
    v_row_exists := FOUND;

    IF NOT v_row_exists OR v_current_version <> v_base_version THEN
      v_operation_result := private.saker_sync_conflict_result(
        p_user_id,
        v_operation_id,
        v_domain_name,
        v_entity_type,
        v_entity_id,
        v_base_version
      );
    ELSE
      DELETE FROM public.water_logs AS water
      WHERE water.user_id = p_user_id
        AND water.sync_id = v_entity_id;
    END IF;
  END IF;

  IF v_operation_result IS NULL THEN
    SELECT entity.record, entity.server_version
    INTO v_canonical_record, v_current_version
    FROM private.sync_entities AS entity
    WHERE entity.user_id = p_user_id
      AND entity.domain = v_domain_name
      AND entity.entity_id = v_entity_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Applied operation did not produce a canonical entity.'
        USING ERRCODE = '55000';
    END IF;

    v_operation_result := pg_catalog.jsonb_build_object(
      'operation_id', v_operation_id,
      'operation_status', 'applied',
      'server_version', v_current_version,
      'server_record', coalesce(v_canonical_record, '{}'::jsonb)
    );
  END IF;

  PERFORM private.saker_sync_store_receipt(
    p_user_id,
    v_operation_id,
    v_device_id,
    p_request_id,
    v_request_digest,
    v_domain_name,
    v_entity_type,
    v_entity_id,
    v_command_name,
    v_operation_result,
    p_server_time
  );
  RETURN v_operation_result;
END;
$function$;

CREATE FUNCTION private.saker_sync_push_impl(p_request jsonb)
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
    WHERE item ->> 'entity_type' NOT IN ('weight_entry', 'water_entry')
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

-- -------------------------------------------------------------------------
-- Incremental pull and materialized full-resync snapshots
-- -------------------------------------------------------------------------

CREATE FUNCTION private.saker_sync_create_snapshot(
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
    pg_catalog.row_number() OVER (ORDER BY entity.entity_id),
    entity.entity_type,
    entity.entity_id,
    entity.server_version,
    entity.changed_at,
    entity.record
  FROM private.sync_entities AS entity
  WHERE entity.user_id = p_user_id
    AND entity.domain = p_domain
    AND entity.change_type = 'upsert'
  ORDER BY entity.entity_id;

  RETURN pg_catalog.jsonb_build_object(
    'pull_status', 'full_resync_required',
    'domain', p_domain,
    'reason_code', 'cursor_expired',
    'snapshot_cursor', high_water_cursor,
    'resync_token', plaintext_token,
    'expires_at', expiry_time,
    'server_time', p_server_time
  );
END;
$function$;

CREATE FUNCTION private.saker_sync_pull_impl(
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
  IF p_domain IS NULL OR p_domain NOT IN ('weight', 'water') THEN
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

CREATE FUNCTION private.saker_sync_snapshot_impl(p_request jsonb)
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

  IF v_domain_name NOT IN ('weight', 'water') THEN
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

-- -------------------------------------------------------------------------
-- Service-only 365-day retention maintenance
-- -------------------------------------------------------------------------

CREATE FUNCTION private.saker_sync_prune(
  p_now timestamp with time zone DEFAULT pg_catalog.clock_timestamp()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  retention_cutoff timestamp with time zone;
  deleted_receipts bigint := 0;
  deleted_changes bigint := 0;
  deleted_tombstones bigint := 0;
  deleted_checkpoints bigint := 0;
  deleted_snapshots bigint := 0;
BEGIN
  IF p_now IS NULL THEN
    RAISE EXCEPTION 'Retention time is required.'
      USING ERRCODE = '22023';
  END IF;
  retention_cutoff := p_now - interval '365 days';

  -- Retention is a global maintenance sweep. Lock every existing stream in
  -- the same deterministic order used by normal domain work before touching
  -- receipts, checkpoints, sessions, entities, or changes. New streams created
  -- after this barrier cannot yet contain 365-day-expired child state.
  PERFORM stream.user_id
  FROM private.sync_streams AS stream
  ORDER BY stream.user_id, stream.domain
  FOR UPDATE;

  DELETE FROM private.sync_snapshot_sessions AS session
  WHERE session.expires_at <= p_now;
  GET DIAGNOSTICS deleted_snapshots = ROW_COUNT;

  DELETE FROM private.sync_receipts AS receipt
  WHERE receipt.expires_at <= p_now;
  GET DIAGNOSTICS deleted_receipts = ROW_COUNT;

  DELETE FROM private.sync_checkpoints AS checkpoint
  WHERE checkpoint.updated_at < retention_cutoff;
  GET DIAGNOSTICS deleted_checkpoints = ROW_COUNT;

  -- Advance only through one old, gap-free cursor prefix. A newer change is a
  -- barrier even if later rows are old; retaining that suffix is necessary so
  -- the published floor always describes exactly what was removed.
  WITH ordered_changes AS (
    SELECT
      stream.user_id,
      stream.domain,
      stream.retention_floor_cursor,
      change.cursor,
      change.changed_at,
      pg_catalog.row_number() OVER (
        PARTITION BY stream.user_id, stream.domain
        ORDER BY change.cursor
      ) AS cursor_ordinal
    FROM private.sync_streams AS stream
    JOIN private.sync_changes AS change
      ON change.user_id = stream.user_id
      AND change.domain = stream.domain
      AND change.cursor > stream.retention_floor_cursor
  ), contiguous_bounds AS (
    SELECT
      ordered.user_id,
      ordered.domain,
      coalesce(
        pg_catalog.min(
          ordered.retention_floor_cursor + ordered.cursor_ordinal
        ) FILTER (
          WHERE ordered.changed_at >= retention_cutoff
            OR ordered.cursor <>
              ordered.retention_floor_cursor + ordered.cursor_ordinal
        ) - 1,
        pg_catalog.max(ordered.cursor),
        ordered.retention_floor_cursor
      ) AS floor_cursor
    FROM ordered_changes AS ordered
    GROUP BY
      ordered.user_id,
      ordered.domain,
      ordered.retention_floor_cursor
  )
  UPDATE private.sync_streams AS stream
  SET
    retention_floor_cursor = greatest(
      stream.retention_floor_cursor,
      contiguous.floor_cursor
    ),
    updated_at = p_now
  FROM contiguous_bounds AS contiguous
  WHERE stream.user_id = contiguous.user_id
    AND stream.domain = contiguous.domain
    AND contiguous.floor_cursor > stream.retention_floor_cursor;

  -- A tombstone remains authoritative until its exact delete change is inside
  -- the newly retained floor. Delete it before deleting change history so the
  -- proof is available in the same transaction.
  DELETE FROM private.sync_entities AS entity
  USING private.sync_streams AS stream, private.sync_changes AS change
  WHERE entity.change_type = 'delete'
    AND entity.deleted_at < retention_cutoff
    AND stream.user_id = entity.user_id
    AND stream.domain = entity.domain
    AND change.user_id = entity.user_id
    AND change.domain = entity.domain
    AND change.entity_id = entity.entity_id
    AND change.change_type = 'delete'
    AND change.server_version = entity.server_version
    AND change.cursor <= stream.retention_floor_cursor;
  GET DIAGNOSTICS deleted_tombstones = ROW_COUNT;

  DELETE FROM private.sync_changes AS change
  USING private.sync_streams AS stream
  WHERE change.user_id = stream.user_id
    AND change.domain = stream.domain
    AND change.cursor <= stream.retention_floor_cursor;
  GET DIAGNOSTICS deleted_changes = ROW_COUNT;

  /*
   * The floor update, tombstone proof, and history deletion above are one
   * transaction. A crash cannot publish a floor without pruning or prune
   * without publishing the full-resync floor.
   */

  RETURN pg_catalog.jsonb_build_object(
    'receipts_deleted', deleted_receipts,
    'changes_deleted', deleted_changes,
    'tombstones_deleted', deleted_tombstones,
    'checkpoints_deleted', deleted_checkpoints,
    'snapshot_sessions_deleted', deleted_snapshots,
    'retention_cutoff', retention_cutoff
  );
END;
$function$;

-- -------------------------------------------------------------------------
-- Sole public PostgREST RPC surface
-- -------------------------------------------------------------------------

CREATE FUNCTION public.saker_sync_register_device(
  p_device_id uuid,
  p_protocol_version integer,
  p_client_version bigint,
  p_platform text,
  p_app_version text,
  p_app_build bigint
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT private.saker_sync_register_device_impl(
    p_device_id,
    p_protocol_version,
    p_client_version,
    p_platform,
    p_app_version,
    p_app_build
  );
$function$;

CREATE FUNCTION public.saker_sync_push(p_request jsonb)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT private.saker_sync_push_impl(p_request);
$function$;

CREATE FUNCTION public.saker_sync_pull(
  p_device_id uuid,
  p_domain text,
  p_protocol_version integer,
  p_client_version bigint,
  p_after_cursor bigint,
  p_limit integer
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT private.saker_sync_pull_impl(
    p_device_id,
    p_domain,
    p_protocol_version,
    p_client_version,
    p_after_cursor,
    p_limit
  );
$function$;

CREATE FUNCTION public.saker_sync_snapshot(p_request jsonb)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT private.saker_sync_snapshot_impl(p_request);
$function$;

-- -------------------------------------------------------------------------
-- RLS, grants, ownership, and function ACLs
-- -------------------------------------------------------------------------

ALTER TABLE public.weight_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.weight_logs FORCE ROW LEVEL SECURITY;
ALTER TABLE public.water_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.water_logs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS wl_select ON public.weight_logs;
DROP POLICY IF EXISTS wl_insert ON public.weight_logs;
DROP POLICY IF EXISTS wl_update ON public.weight_logs;
DROP POLICY IF EXISTS wl_delete ON public.weight_logs;

CREATE POLICY wl_select
ON public.weight_logs
FOR SELECT
TO authenticated
USING ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id);

CREATE POLICY wl_insert
ON public.weight_logs
FOR INSERT
TO authenticated
WITH CHECK ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id);

CREATE POLICY wl_update
ON public.weight_logs
FOR UPDATE
TO authenticated
USING ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id)
WITH CHECK ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id);

CREATE POLICY wl_delete
ON public.weight_logs
FOR DELETE
TO authenticated
USING ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can view own water logs" ON public.water_logs;
DROP POLICY IF EXISTS "Users can insert own water logs" ON public.water_logs;
DROP POLICY IF EXISTS "Users can update own water logs" ON public.water_logs;
DROP POLICY IF EXISTS "Users can delete own water logs" ON public.water_logs;

CREATE POLICY "Users can view own water logs"
ON public.water_logs
FOR SELECT
TO authenticated
USING ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id);

CREATE POLICY "Users can insert own water logs"
ON public.water_logs
FOR INSERT
TO authenticated
WITH CHECK ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id);

CREATE POLICY "Users can update own water logs"
ON public.water_logs
FOR UPDATE
TO authenticated
USING ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id)
WITH CHECK ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id);

CREATE POLICY "Users can delete own water logs"
ON public.water_logs
FOR DELETE
TO authenticated
USING ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id);

ALTER TABLE private.sync_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.sync_devices FORCE ROW LEVEL SECURITY;
ALTER TABLE private.sync_streams ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.sync_streams FORCE ROW LEVEL SECURITY;
ALTER TABLE private.sync_entities ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.sync_entities FORCE ROW LEVEL SECURITY;
ALTER TABLE private.sync_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.sync_changes FORCE ROW LEVEL SECURITY;
ALTER TABLE private.sync_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.sync_receipts FORCE ROW LEVEL SECURITY;
ALTER TABLE private.sync_checkpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.sync_checkpoints FORCE ROW LEVEL SECURITY;
ALTER TABLE private.sync_snapshot_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.sync_snapshot_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE private.sync_snapshot_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.sync_snapshot_records FORCE ROW LEVEL SECURITY;

CREATE POLICY sync_devices_owner
ON private.sync_devices
FOR ALL
TO authenticated
USING ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id)
WITH CHECK ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id);

CREATE POLICY sync_streams_owner
ON private.sync_streams
FOR ALL
TO authenticated
USING ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id)
WITH CHECK ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id);

CREATE POLICY sync_entities_owner
ON private.sync_entities
FOR ALL
TO authenticated
USING ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id)
WITH CHECK ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id);

CREATE POLICY sync_changes_owner
ON private.sync_changes
FOR ALL
TO authenticated
USING ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id)
WITH CHECK ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id);

CREATE POLICY sync_receipts_owner
ON private.sync_receipts
FOR ALL
TO authenticated
USING ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id)
WITH CHECK ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id);

CREATE POLICY sync_checkpoints_owner
ON private.sync_checkpoints
FOR ALL
TO authenticated
USING ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id)
WITH CHECK ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id);

CREATE POLICY sync_snapshot_sessions_owner
ON private.sync_snapshot_sessions
FOR ALL
TO authenticated
USING ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id)
WITH CHECK ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id);

CREATE POLICY sync_snapshot_records_owner
ON private.sync_snapshot_records
FOR ALL
TO authenticated
USING ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id)
WITH CHECK ((SELECT auth.uid()) IS NOT NULL AND (SELECT auth.uid()) = user_id);

-- Public domain tables remain the legacy mobile surface. Trigger-enforced
-- sync identity/revisions cannot be reassigned by a client update.
REVOKE ALL ON TABLE public.weight_logs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.water_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.weight_logs, public.water_logs
  TO authenticated;
GRANT ALL ON TABLE public.weight_logs, public.water_logs TO service_role;

REVOKE ALL ON SEQUENCE public.weight_logs_id_seq
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.water_logs_id_seq
  FROM PUBLIC, anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.weight_logs_id_seq
  TO authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.water_logs_id_seq
  TO authenticated;
GRANT ALL ON SEQUENCE public.weight_logs_id_seq, public.water_logs_id_seq
  TO service_role;

-- Private metadata has defense-in-depth owner RLS but no raw client grant.
-- The four reviewed RPCs are the only authenticated entry points.
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA private TO service_role;

REVOKE ALL ON TABLE
  private.sync_devices,
  private.sync_streams,
  private.sync_entities,
  private.sync_changes,
  private.sync_receipts,
  private.sync_checkpoints,
  private.sync_snapshot_sessions,
  private.sync_snapshot_records
FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE
  private.sync_devices,
  private.sync_streams,
  private.sync_entities,
  private.sync_changes,
  private.sync_receipts,
  private.sync_checkpoints,
  private.sync_snapshot_sessions,
  private.sync_snapshot_records
TO service_role;

-- Explicit owner assignment makes SECURITY DEFINER behavior reproducible
-- across hosted and disposable migration runners.
ALTER TABLE private.sync_devices OWNER TO postgres;
ALTER TABLE private.sync_streams OWNER TO postgres;
ALTER TABLE private.sync_entities OWNER TO postgres;
ALTER TABLE private.sync_changes OWNER TO postgres;
ALTER TABLE private.sync_receipts OWNER TO postgres;
ALTER TABLE private.sync_checkpoints OWNER TO postgres;
ALTER TABLE private.sync_snapshot_sessions OWNER TO postgres;
ALTER TABLE private.sync_snapshot_records OWNER TO postgres;

DO $migration$
DECLARE
  target_function regprocedure;
BEGIN
  FOR target_function IN
    SELECT function_row.oid::regprocedure
    FROM pg_catalog.pg_proc AS function_row
    JOIN pg_catalog.pg_namespace AS function_schema
      ON function_schema.oid = function_row.pronamespace
    WHERE function_schema.nspname = 'private'
      AND function_row.proname LIKE 'saker\_sync\_%' ESCAPE '\'
    ORDER BY function_row.oid::regprocedure::text
  LOOP
    EXECUTE pg_catalog.format(
      'ALTER FUNCTION %s OWNER TO postgres',
      target_function
    );
    EXECUTE pg_catalog.format(
      'REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated',
      target_function
    );
    EXECUTE pg_catalog.format(
      'GRANT EXECUTE ON FUNCTION %s TO service_role',
      target_function
    );
  END LOOP;
END
$migration$;

ALTER FUNCTION public.delete_account_owned_data(uuid) OWNER TO postgres;
ALTER FUNCTION public.saker_sync_register_device(
  uuid,
  integer,
  bigint,
  text,
  text,
  bigint
) OWNER TO postgres;
ALTER FUNCTION public.saker_sync_push(jsonb) OWNER TO postgres;
ALTER FUNCTION public.saker_sync_pull(
  uuid,
  text,
  integer,
  bigint,
  bigint,
  integer
) OWNER TO postgres;
ALTER FUNCTION public.saker_sync_snapshot(jsonb) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.delete_account_owned_data(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_account_owned_data(uuid)
  TO service_role;

-- The service-role wrapper invokes this as postgres. The moved implementation
-- is never an independently executable API, including to service_role.
REVOKE ALL ON FUNCTION
  private.saker_sync_delete_account_owned_data_core(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.saker_sync_register_device(
  uuid,
  integer,
  bigint,
  text,
  text,
  bigint
) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.saker_sync_push(jsonb)
  FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.saker_sync_pull(
  uuid,
  text,
  integer,
  bigint,
  bigint,
  integer
) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.saker_sync_snapshot(jsonb)
  FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.saker_sync_register_device(
  uuid,
  integer,
  bigint,
  text,
  text,
  bigint
) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.saker_sync_push(jsonb)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.saker_sync_pull(
  uuid,
  text,
  integer,
  bigint,
  bigint,
  integer
) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.saker_sync_snapshot(jsonb)
  TO authenticated, service_role;

COMMENT ON TABLE private.sync_devices IS
  'Owner-scoped registered replicas; tokens and credentials are never stored.';
COMMENT ON TABLE private.sync_streams IS
  'Per-owner/domain commit-order cursor allocator and retention floor.';
COMMENT ON TABLE private.sync_entities IS
  'Current canonical live record or retained tombstone per sync entity.';
COMMENT ON TABLE private.sync_changes IS
  'Retained immutable commit-order changes for incremental pull.';
COMMENT ON TABLE private.sync_receipts IS
  '365-day operation idempotency receipts keyed by authenticated owner.';
COMMENT ON TABLE private.sync_checkpoints IS
  'Durable acknowledged cursor per owner, device, and domain.';
COMMENT ON TABLE private.sync_snapshot_sessions IS
  'Fifteen-minute owner/device/domain-bound full-resync sessions; token digests only.';
COMMENT ON TABLE private.sync_snapshot_records IS
  'Materialized live projection at one snapshot high-water cursor.';

COMMENT ON FUNCTION public.saker_sync_register_device(
  uuid,
  integer,
  bigint,
  text,
  text,
  bigint
) IS
  'Authenticated Saker API v1 device registration. Ownership is auth.uid-derived.';
COMMENT ON FUNCTION public.saker_sync_push(jsonb) IS
  'Authenticated Saker API v1 Weight/Water command push and idempotency boundary.';
COMMENT ON FUNCTION public.saker_sync_pull(
  uuid,
  text,
  integer,
  bigint,
  bigint,
  integer
) IS
  'Authenticated Saker API v1 incremental pull/full-resync decision boundary.';
COMMENT ON FUNCTION public.saker_sync_snapshot(jsonb) IS
  'Authenticated Saker API v1 materialized snapshot pagination boundary.';
COMMENT ON FUNCTION public.delete_account_owned_data(uuid) IS
  'Service-role account cleanup serialized against all Saker sync requests.';
COMMENT ON FUNCTION private.saker_sync_lock_account(uuid) IS
  'Transaction-scoped auth.users FOR KEY SHARE barrier for caller sync work.';
COMMENT ON FUNCTION
  private.saker_sync_delete_account_owned_data_core(uuid) IS
  'Inaccessible legacy cleanup core; invoke only through the locked public wrapper.';

NOTIFY pgrst, 'reload schema';

COMMIT;
