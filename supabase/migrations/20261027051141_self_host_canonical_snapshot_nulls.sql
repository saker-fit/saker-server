-- Preserve nullable canonical content in scoped resync pages.
BEGIN;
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
NOTIFY pgrst, 'reload schema';
COMMIT;
