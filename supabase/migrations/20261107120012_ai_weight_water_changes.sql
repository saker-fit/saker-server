-- Forward only: Weight and Water changesets. The device-free executors are
-- extracted unchanged from the shared P5 branch (20260914000641, now
-- private.saker_sync_apply_measurement_workout_operation) and the weight-goal
-- branch of the chain head (20261031210000). Devices keep the same results;
-- AI changes publish through the same sync_entities/sync_changes path.
BEGIN;

-- Weight/Water command execution without device, receipt or caller concerns.
-- The caller already holds the account, table and stream locks.
CREATE FUNCTION private.saker_weight_water_execute(p_user_id uuid,p_operation jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE
  v_operation_id uuid;
  v_entity_id uuid;
  v_entity_type text;
  v_command_name text;
  v_domain_name text;
  v_base_version bigint;
  v_payload jsonb;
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
  v_operation_id := (p_operation ->> 'operation_id')::uuid;
  v_entity_id := (p_operation ->> 'entity_id')::uuid;
  v_entity_type := p_operation ->> 'entity_type';
  v_command_name := p_operation ->> 'command';
  v_base_version := (p_operation ->> 'base_version')::bigint;
  v_payload := p_operation -> 'payload';
  v_domain_name := CASE v_entity_type WHEN 'weight_entry' THEN 'weight' WHEN 'water_entry' THEN 'water' END;
  IF v_domain_name IS NULL OR v_operation_id IS NULL OR v_entity_id IS NULL
    OR v_base_version IS NULL OR v_base_version NOT BETWEEN 0 AND 9007199254740991
    OR pg_catalog.jsonb_typeof(v_payload) IS DISTINCT FROM 'object'
    OR v_command_name IS NULL OR v_command_name NOT IN (
      'create_' || v_entity_type, 'update_' || v_entity_type, 'delete_' || v_entity_type) THEN
    RAISE EXCEPTION 'command is not valid for entity_type.'
      USING ERRCODE = '22023';
  END IF;

  IF v_command_name LIKE 'create\_%' ESCAPE '\'
    AND NOT private.saker_sync_is_uuid_v7(v_entity_id) THEN
    RETURN private.saker_sync_rejected_result(
      v_operation_id,
      'invalid_entity_id',
      'New synchronized entities require a UUIDv7 identity.'
    );
  END IF;

  -- Structural payload mistakes are request-level errors. Semantic domain
  -- values are per-operation rejections.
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
  RETURN v_operation_result;
END;
$function$;

-- The device wrapper is caller check, device check, receipt, then execute.
-- Workout grammar on this released branch is unchanged.
CREATE OR REPLACE FUNCTION private.saker_sync_apply_measurement_workout_operation(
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
    WHEN 'workout' THEN 'workout'
    WHEN 'routine' THEN 'workout'
    WHEN 'custom_exercise' THEN 'workout'
  END;
  IF v_domain_name IS NULL THEN
    RAISE EXCEPTION 'entity_type is unsupported.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT (
    (v_domain_name = 'workout' AND v_command_name IN (
      'create_' || v_entity_type, 'update_' || v_entity_type, 'delete_' || v_entity_type))
    OR (v_entity_type = 'weight_entry' AND v_command_name IN (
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

  IF p_user_id IS DISTINCT FROM private.saker_sync_require_caller() THEN
    RAISE EXCEPTION 'Sync caller mismatch.' USING ERRCODE = '42501';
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
  ELSIF v_domain_name = 'workout'
    AND v_command_name LIKE 'create\_%' ESCAPE '\'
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

  IF v_domain_name <> 'workout' THEN
    v_operation_result := private.saker_weight_water_execute(p_user_id, p_operation);
  ELSE
    PERFORM private.saker_workout_validate(v_entity_type, v_command_name, v_entity_id, v_payload);

  IF v_command_name LIKE 'create\_%' ESCAPE '\' AND v_base_version <> 0 THEN
    v_operation_result := private.saker_sync_rejected_result(
      v_operation_id,
      'invalid_base_version',
      'Create operations require base_version 0.'
    );
  END IF;

  IF v_operation_result IS NULL AND v_domain_name = 'workout' THEN
    SELECT server_version INTO v_current_version FROM private.sync_entities
    WHERE user_id=p_user_id AND domain='workout' AND entity_id=v_entity_id AND entity_type=v_entity_type;
    v_row_exists := FOUND;
    IF (v_command_name = 'create_' || v_entity_type AND v_row_exists)
      OR (v_command_name <> 'create_' || v_entity_type AND
        (NOT v_row_exists OR v_current_version <> v_base_version OR EXISTS(
          SELECT 1 FROM private.sync_entities WHERE user_id=p_user_id AND domain='workout'
            AND entity_id=v_entity_id AND change_type='delete'))) THEN
      v_operation_result := private.saker_sync_conflict_result(p_user_id,v_operation_id,
        v_domain_name,v_entity_type,v_entity_id,v_base_version);
    ELSE
      BEGIN
        PERFORM private.saker_workout_write(p_user_id,v_entity_type,v_command_name,v_entity_id,v_payload);
      EXCEPTION
        WHEN insufficient_privilege THEN
          v_operation_result := private.saker_sync_rejected_result(v_operation_id,'invalid_reference','A referenced record is unavailable.');
        WHEN foreign_key_violation THEN
          v_operation_result := private.saker_sync_rejected_result(v_operation_id,
            CASE WHEN v_command_name='delete_custom_exercise' THEN 'exercise_in_use' ELSE 'invalid_reference' END,
            CASE WHEN v_command_name='delete_custom_exercise' THEN 'Remove this exercise from saved workouts and routines before deleting it.' ELSE 'A referenced record is unavailable.' END);
        WHEN unique_violation THEN
          v_operation_result := private.saker_sync_rejected_result(v_operation_id,'duplicate_workout_identity','An identity or unique value is already in use.');
        WHEN check_violation OR not_null_violation OR numeric_value_out_of_range OR invalid_text_representation THEN
          v_operation_result := private.saker_sync_rejected_result(v_operation_id,'invalid_workout_value','The workout command contains an unsupported value.');
      END;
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

-- Weight-goal command execution, extracted from the chain head without its
-- device, receipt or caller checks. The caller holds the weight_goals stream.
CREATE FUNCTION private.saker_weight_goal_execute(p_user_id uuid,p_operation jsonb,p_server_time timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE
  v_kind text := p_operation ->> 'entity_type';
  v_op uuid := (p_operation ->> 'operation_id')::uuid;
  v_entity uuid := (p_operation ->> 'entity_id')::uuid;
  v_command text := p_operation ->> 'command';
  v_base bigint := (p_operation ->> 'base_version')::bigint;
  v_payload jsonb := p_operation -> 'payload';
  v_domain text := 'weight_goals';
  v_current private.sync_entities%ROWTYPE; v_exists boolean; v_result jsonb; v_record jsonb; v_version bigint;
BEGIN
  IF v_kind IS DISTINCT FROM 'weight_goal' OR v_op IS NULL OR v_entity IS NULL
    OR v_command IS NULL OR v_command NOT IN ('upsert_weight_goal', 'delete_weight_goal')
    OR v_base IS NULL OR v_base NOT BETWEEN 0 AND 9007199254740991 THEN
    RAISE EXCEPTION 'command is not valid for entity_type.' USING ERRCODE = '22023';
  END IF;
  -- Structural payload mistakes are request-level errors (same as Weight).
  IF v_command = 'delete_weight_goal' THEN
    IF v_payload IS DISTINCT FROM '{}'::jsonb THEN RAISE EXCEPTION 'Weight goal delete payload must be empty.' USING ERRCODE = '22023'; END IF;
  ELSIF NOT coalesce(private.saker_sync_has_exact_keys(v_payload, ARRAY['target_weight_kg','start_weight_kg','start_date','target_date','weekly_rate_kg','active','weigh_in_weekday','mode']::text[]), false)
    OR pg_catalog.jsonb_typeof(v_payload -> 'target_weight_kg') <> 'number'
    OR pg_catalog.jsonb_typeof(v_payload -> 'start_weight_kg') NOT IN ('number', 'null')
    OR pg_catalog.jsonb_typeof(v_payload -> 'start_date') <> 'string'
    OR pg_catalog.jsonb_typeof(v_payload -> 'target_date') NOT IN ('string', 'null')
    OR pg_catalog.jsonb_typeof(v_payload -> 'weekly_rate_kg') NOT IN ('number', 'null')
    OR pg_catalog.jsonb_typeof(v_payload -> 'active') <> 'boolean'
    OR pg_catalog.jsonb_typeof(v_payload -> 'weigh_in_weekday') NOT IN ('number', 'null')
    OR pg_catalog.jsonb_typeof(v_payload -> 'mode') <> 'string' THEN
    RAISE EXCEPTION 'Weight goal payload has an invalid shape.' USING ERRCODE = '22023';
  END IF;
  IF v_command = 'upsert_weight_goal' AND NOT private.saker_sync_weight_goal_valid(v_payload) THEN
    RETURN private.saker_sync_rejected_result(v_op, 'invalid_weight_goal', 'The weight goal values are out of range.');
  END IF;
  SELECT entity.* INTO v_current FROM private.sync_entities AS entity
  WHERE entity.user_id = p_user_id AND entity.domain = v_domain AND entity.entity_id = v_entity FOR UPDATE;
  v_exists := FOUND;
  IF v_exists AND v_current.entity_type IS DISTINCT FROM v_kind THEN
    v_result := private.saker_sync_rejected_result(v_op, 'invalid_entity_id', 'The entity ID belongs to another entity type.');
  ELSIF v_command = 'delete_weight_goal' THEN
    IF NOT v_exists OR v_current.change_type = 'delete' OR v_current.server_version <> v_base THEN
      v_result := private.saker_sync_conflict_result(p_user_id, v_op, v_domain, v_kind, v_entity, v_base);
    ELSE
      PERFORM private.saker_sync_record_change(p_user_id, v_domain, v_kind, v_entity, v_current.server_version + 1, 'delete', NULL, p_server_time, false);
    END IF;
  ELSIF NOT v_exists THEN
    IF v_base <> 0 THEN
      v_result := private.saker_sync_conflict_result(p_user_id, v_op, v_domain, v_kind, v_entity, v_base);
    -- Clients derive UUIDv5 identities for a goal adopted from the legacy
    -- table, so independent devices converge on one entity.
    ELSIF NOT (private.saker_sync_is_uuid_v7(v_entity) OR pg_catalog.substr(v_entity::text, 15, 1) = '5') THEN
      v_result := private.saker_sync_rejected_result(v_op, 'invalid_entity_id', 'New synchronized entities require a UUIDv7 or derived UUIDv5 identity.');
    ELSE
      v_record := v_payload || pg_catalog.jsonb_build_object('id', v_entity, 'entity_id', v_entity, 'sync_id', v_entity, 'server_version', 1, 'created_at', p_server_time, 'updated_at', p_server_time);
      PERFORM private.saker_sync_record_change(p_user_id, v_domain, v_kind, v_entity, 1, 'upsert', v_record, p_server_time, true);
    END IF;
  ELSIF v_current.change_type = 'delete' OR v_current.server_version <> v_base THEN
    v_result := private.saker_sync_conflict_result(p_user_id, v_op, v_domain, v_kind, v_entity, v_base);
  ELSE
    v_version := v_current.server_version + 1;
    v_record := v_payload || pg_catalog.jsonb_build_object('id', v_entity, 'entity_id', v_entity, 'sync_id', v_entity, 'server_version', v_version, 'created_at', v_current.record -> 'created_at', 'updated_at', p_server_time);
    PERFORM private.saker_sync_record_change(p_user_id, v_domain, v_kind, v_entity, v_version, 'upsert', v_record, p_server_time, false);
  END IF;
  IF v_result IS NULL THEN
    SELECT entity.* INTO v_current FROM private.sync_entities AS entity
    WHERE entity.user_id = p_user_id AND entity.domain = v_domain AND entity.entity_id = v_entity;
    v_result := pg_catalog.jsonb_build_object('operation_id', v_op, 'operation_status', 'applied',
      'server_version', v_current.server_version, 'server_record', coalesce(v_current.record, '{}'::jsonb));
  END IF;
  RETURN v_result;
END;
$function$;

-- Chain head: weight goals now run the extracted executor; preferences and
-- every older lineage are unchanged.
CREATE OR REPLACE FUNCTION private.saker_sync_apply_operation(p_user_id uuid,p_request_id uuid,p_client_version bigint,p_operation jsonb,p_server_time timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE
  v_kind text := p_operation ->> 'entity_type';
  v_op uuid; v_device uuid; v_entity uuid; v_command text; v_base bigint; v_payload jsonb; v_created timestamptz;
  v_domain text; v_digest bytea; v_prior private.sync_receipts%ROWTYPE; v_current private.sync_entities%ROWTYPE;
  v_exists boolean; v_result jsonb; v_record jsonb; v_version bigint; v_newer boolean := false;
BEGIN
  -- Released-line compound operations (the planner/nutrition `expected_effects`
  -- grammar) belong to the released implementation at the bottom of the chain,
  -- which migration 20261027005530 renamed to saker_sync_apply_weight_water_operation
  -- on this graph; both lineages capture into the shared streams.
  IF v_kind IN ('training_program','planned_workout','planned_recovery','recovery_session',
      'food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')
    AND pg_catalog.jsonb_typeof(p_operation -> 'payload') = 'object' AND (p_operation -> 'payload') ? 'expected_effects' THEN
    RETURN private.saker_sync_apply_weight_water_operation(p_user_id, p_request_id, p_client_version, p_operation, p_server_time);
  END IF;
  IF v_kind IS NULL OR v_kind NOT IN ('weight_goal', 'private_preference') THEN
    RETURN private.saker_sync_apply_health_and_previous_operation(p_user_id, p_request_id, p_client_version, p_operation, p_server_time);
  END IF;
  IF NOT coalesce(private.saker_sync_has_exact_keys(p_operation, ARRAY['operation_id','device_id','entity_type','entity_id','command','base_version','payload_version','created_at','payload']::text[]), false)
    OR pg_catalog.jsonb_typeof(p_operation -> 'payload') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'A sync operation has an invalid shape.' USING ERRCODE = '22023';
  END IF;
  v_op := (p_operation ->> 'operation_id')::uuid;
  v_device := (p_operation ->> 'device_id')::uuid;
  v_entity := (p_operation ->> 'entity_id')::uuid;
  v_command := p_operation ->> 'command';
  v_base := (p_operation ->> 'base_version')::bigint;
  v_payload := p_operation -> 'payload';
  v_created := (p_operation ->> 'created_at')::timestamptz;
  v_domain := CASE v_kind WHEN 'weight_goal' THEN 'weight_goals' ELSE 'private_preferences' END;
  IF NOT coalesce(private.saker_sync_is_uuid_v7(v_op), false) OR NOT coalesce(private.saker_sync_is_uuid_v7(v_device), false)
    OR v_base NOT BETWEEN 0 AND 9007199254740991 OR (p_operation ->> 'payload_version')::numeric <> 1 THEN
    RAISE EXCEPTION 'A sync operation has invalid scalar values.' USING ERRCODE = '22023';
  END IF;
  IF NOT ((v_kind = 'weight_goal' AND v_command IN ('upsert_weight_goal', 'delete_weight_goal'))
    OR (v_kind = 'private_preference' AND v_command = 'upsert_private_preference')) THEN
    RAISE EXCEPTION 'command is not valid for entity_type.' USING ERRCODE = '22023';
  END IF;
  -- Structural payload mistakes are request-level errors (same as Weight).
  IF v_command = 'delete_weight_goal' THEN
    IF v_payload <> '{}'::jsonb THEN RAISE EXCEPTION 'Weight goal delete payload must be empty.' USING ERRCODE = '22023'; END IF;
  ELSIF v_command = 'upsert_weight_goal' THEN
    IF NOT coalesce(private.saker_sync_has_exact_keys(v_payload, ARRAY['target_weight_kg','start_weight_kg','start_date','target_date','weekly_rate_kg','active','weigh_in_weekday','mode']::text[]), false)
      OR pg_catalog.jsonb_typeof(v_payload -> 'target_weight_kg') <> 'number'
      OR pg_catalog.jsonb_typeof(v_payload -> 'start_weight_kg') NOT IN ('number', 'null')
      OR pg_catalog.jsonb_typeof(v_payload -> 'start_date') <> 'string'
      OR pg_catalog.jsonb_typeof(v_payload -> 'target_date') NOT IN ('string', 'null')
      OR pg_catalog.jsonb_typeof(v_payload -> 'weekly_rate_kg') NOT IN ('number', 'null')
      OR pg_catalog.jsonb_typeof(v_payload -> 'active') <> 'boolean'
      OR pg_catalog.jsonb_typeof(v_payload -> 'weigh_in_weekday') NOT IN ('number', 'null')
      OR pg_catalog.jsonb_typeof(v_payload -> 'mode') <> 'string' THEN
      RAISE EXCEPTION 'Weight goal payload has an invalid shape.' USING ERRCODE = '22023';
    END IF;
  ELSE
    IF NOT coalesce(private.saker_sync_has_exact_keys(v_payload, ARRAY['key','value','updated_at']::text[]), false)
      OR pg_catalog.jsonb_typeof(v_payload -> 'key') <> 'string'
      OR pg_catalog.jsonb_typeof(v_payload -> 'updated_at') <> 'string'
      OR NOT coalesce(private.saker_sync_is_offset_timestamp(v_payload ->> 'updated_at'), false) THEN
      RAISE EXCEPTION 'Private preference payload has an invalid shape.' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF p_user_id IS DISTINCT FROM private.saker_sync_require_caller() THEN
    RAISE EXCEPTION 'Sync caller mismatch.' USING ERRCODE = '42501';
  END IF;
  PERFORM private.saker_sync_require_device(p_user_id, v_device, p_client_version);
  v_digest := private.saker_sync_token_digest(p_operation::text);
  SELECT receipt.* INTO v_prior FROM private.sync_receipts AS receipt
  WHERE receipt.user_id = p_user_id AND receipt.operation_id = v_op FOR UPDATE;
  IF FOUND THEN
    IF v_prior.request_digest <> v_digest THEN
      RETURN private.saker_sync_rejected_result(v_op, 'operation_id_reused', 'The operation ID was already used for different input.');
    END IF;
    IF v_prior.operation_result ->> 'operation_status' = 'applied' THEN
      RETURN v_prior.operation_result || pg_catalog.jsonb_build_object('operation_status', 'duplicate');
    END IF;
    RETURN v_prior.operation_result;
  END IF;
  IF v_created > p_server_time + interval '5 minutes' THEN
    v_result := private.saker_sync_rejected_result(v_op, 'operation_created_in_future', 'The operation timestamp is too far in the future.');
  ELSIF v_created < p_server_time - interval '365 days' THEN
    v_result := private.saker_sync_rejected_result(v_op, 'operation_receipt_expired', 'The operation is outside the idempotency-retention window.');
  ELSIF v_kind = 'weight_goal' THEN
    v_result := private.saker_weight_goal_execute(p_user_id, p_operation, p_server_time);
  ELSIF v_command = 'upsert_private_preference' AND v_payload ->> 'key' !~ '^[a-z0-9_.-]{1,64}$' THEN
    v_result := private.saker_sync_rejected_result(v_op, 'invalid_preference_key', 'Preference keys use 1 through 64 of a-z, 0-9, _ . -.');
  END IF;
  IF v_result IS NULL THEN
    SELECT entity.* INTO v_current FROM private.sync_entities AS entity
    WHERE entity.user_id = p_user_id AND entity.domain = v_domain AND entity.entity_id = v_entity FOR UPDATE;
    v_exists := FOUND;
    IF v_exists AND v_current.entity_type IS DISTINCT FROM v_kind THEN
      v_result := private.saker_sync_rejected_result(v_op, 'invalid_entity_id', 'The entity ID belongs to another entity type.');
    ELSIF NOT v_exists THEN
      IF v_base <> 0 THEN
        v_result := private.saker_sync_conflict_result(p_user_id, v_op, v_domain, v_kind, v_entity, v_base);
      -- Clients derive UUIDv5 identities for a preference key, so independent
      -- devices converge on one entity. Duplicate keys stay refused below.
      ELSIF NOT (private.saker_sync_is_uuid_v7(v_entity) OR pg_catalog.substr(v_entity::text, 15, 1) = '5') THEN
        v_result := private.saker_sync_rejected_result(v_op, 'invalid_entity_id', 'New synchronized entities require a UUIDv7 or derived UUIDv5 identity.');
      ELSIF EXISTS (
        SELECT 1 FROM private.sync_entities AS other
        WHERE other.user_id = p_user_id AND other.domain = v_domain AND other.change_type = 'upsert' AND other.record ->> 'key' = v_payload ->> 'key') THEN
        v_result := private.saker_sync_rejected_result(v_op, 'duplicate_preference_key', 'Another preference entity already owns this key.');
      ELSE
        v_record := v_payload || pg_catalog.jsonb_build_object('id', v_entity, 'entity_id', v_entity, 'server_version', 1, 'created_at', p_server_time);
        PERFORM private.saker_sync_record_change(p_user_id, v_domain, v_kind, v_entity, 1, 'upsert', v_record, p_server_time, true);
      END IF;
    ELSIF v_current.change_type = 'delete' THEN
      v_result := private.saker_sync_conflict_result(p_user_id, v_op, v_domain, v_kind, v_entity, v_base);
    ELSE
      IF v_current.record ->> 'key' IS DISTINCT FROM v_payload ->> 'key' THEN
        v_result := private.saker_sync_rejected_result(v_op, 'preference_key_immutable', 'A preference entity cannot change its key.');
      END IF;
      -- Last writer wins by client updated_at; equal or older stays a review conflict.
      v_newer := (v_payload ->> 'updated_at')::timestamptz > (v_current.record ->> 'updated_at')::timestamptz;
      IF v_result IS NULL AND v_current.server_version <> v_base AND NOT v_newer THEN
        v_result := private.saker_sync_conflict_result(p_user_id, v_op, v_domain, v_kind, v_entity, v_base);
      ELSIF v_result IS NULL THEN
        v_version := v_current.server_version + 1;
        v_record := v_payload || pg_catalog.jsonb_build_object('id', v_entity, 'entity_id', v_entity, 'server_version', v_version, 'created_at', v_current.record -> 'created_at');
        PERFORM private.saker_sync_record_change(p_user_id, v_domain, v_kind, v_entity, v_version, 'upsert', v_record, p_server_time, false);
      END IF;
    END IF;
  END IF;
  IF v_result IS NULL THEN
    SELECT entity.* INTO v_current FROM private.sync_entities AS entity
    WHERE entity.user_id = p_user_id AND entity.domain = v_domain AND entity.entity_id = v_entity;
    v_result := pg_catalog.jsonb_build_object('operation_id', v_op, 'operation_status', 'applied',
      'server_version', v_current.server_version, 'server_record', coalesce(v_current.record, '{}'::jsonb));
  END IF;
  PERFORM private.saker_sync_store_receipt(p_user_id, v_op, v_device, p_request_id, v_digest, v_domain, v_kind, v_entity, v_command, v_result, p_server_time);
  RETURN v_result;
END;
$function$;

-- UUID identity mode is still server-derived: the reviewed postgres-owned
-- writers carry either the authenticated owner or the owner's changeset.
CREATE OR REPLACE FUNCTION private.saker_weight_uuid_write_mode()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $function$
DECLARE
  -- A direct legacy REST write runs as authenticated; client JSON,
  -- user_metadata and custom GUCs cannot set this.
  declared_uuid boolean := false;
BEGIN
  IF current_user = 'postgres' AND NEW.sync_id IS NOT NULL THEN
    declared_uuid := private.saker_write_authorized(NEW.user_id);
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.sync_uuid_identity AND NOT declared_uuid THEN
      RAISE EXCEPTION 'Weight UUID identity mode is server-derived.' USING ERRCODE = '42501';
    END IF;
    NEW.sync_uuid_identity := declared_uuid;
  ELSE
    IF NEW.sync_uuid_identity IS DISTINCT FROM OLD.sync_uuid_identity AND NOT declared_uuid THEN
      RAISE EXCEPTION 'Weight UUID identity mode is read-only.' USING ERRCODE = '42501';
    END IF;
    NEW.sync_uuid_identity := OLD.sync_uuid_identity OR declared_uuid;
  END IF;
  RETURN NEW;
END;
$function$;

-- Maps a device executor result onto the changeset adapter contract and reads
-- the published head as the reviewed after state.
CREATE FUNCTION private.saker_change_result(p_user uuid,p_stream text,p_kind text,p_operation jsonb,p_before jsonb,p_result jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE head private.sync_entities%ROWTYPE; entity uuid:=(p_operation->>'entity_id')::uuid;
BEGIN
  IF p_result->>'operation_status'='conflict' THEN RETURN '{"status":"conflict","code":"change_conflict"}'::jsonb; END IF;
  IF p_result->>'operation_status' IS DISTINCT FROM 'applied' THEN
    RETURN jsonb_build_object('status','rejected','code',coalesce(p_result->>'error_code','change_rejected')); END IF;
  SELECT * INTO head FROM private.sync_entities WHERE user_id=p_user AND domain=p_stream AND entity_id=entity AND entity_type=p_kind;
  IF NOT FOUND THEN RAISE EXCEPTION 'Applied change did not produce a canonical entity.' USING ERRCODE='55000'; END IF;
  RETURN jsonb_build_object('status','applied','entity_type',p_kind,'entity_id',entity,'operation',p_operation,'before',p_before,
    'after',CASE WHEN head.change_type='delete' THEN NULL ELSE head.record END,
    'effects',jsonb_build_array(jsonb_build_object('stream',p_stream,'entity_type',p_kind,'id',entity,
      'version',head.server_version,'deleted',head.change_type='delete')));
END; $function$;

-- Weight entries and goals. Partial edits keep the existing values of omitted
-- fields; new entries are attributed to the assistant.
CREATE FUNCTION private.saker_change_weight(p_user uuid,p_change jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $function$
DECLARE command text:=p_change->>'command'; entity uuid:=(p_change->>'entity_id')::uuid;
  base bigint:=(p_change->>'expected_version')::bigint; payload jsonb:=p_change->'payload';
  kind text:=CASE WHEN command IN ('create_weight_entry','update_weight_entry','delete_weight_entry') THEN 'weight_entry'
    WHEN command IN ('upsert_weight_goal','delete_weight_goal') THEN 'weight_goal' END;
  stream text:=CASE kind WHEN 'weight_entry' THEN 'weight' ELSE 'weight_goals' END;
  head private.sync_entities%ROWTYPE; existing jsonb; device jsonb; op jsonb;
BEGIN
  IF kind IS NULL THEN RAISE EXCEPTION 'Unsupported weight change.' USING ERRCODE='22023'; END IF;
  IF NOT private.saker_write_authorized(p_user) THEN RAISE EXCEPTION 'Weight change caller mismatch.' USING ERRCODE='42501'; END IF;
  SELECT * INTO head FROM private.sync_entities WHERE user_id=p_user AND domain=stream AND entity_id=entity;
  IF head.entity_type=kind AND head.change_type='upsert' THEN existing:=head.record; END IF;
  CASE command
  WHEN 'create_weight_entry' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"weight_kg":"number","logged_at":"timestamp"}',ARRAY['weight_kg','logged_at']);
    device:=payload||'{"log_source":"saker_ai"}'::jsonb;
  WHEN 'update_weight_entry' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"weight_kg":"number","logged_at":"timestamp"}','{}');
    IF payload='{}'::jsonb THEN RAISE EXCEPTION 'Nothing to change.' USING ERRCODE='22023'; END IF;
    IF existing IS NULL THEN RETURN '{"status":"conflict","code":"change_conflict"}'::jsonb; END IF;
    device:=jsonb_build_object('weight_kg',existing->'weight_kg','logged_at',existing->'logged_at','log_source',existing->'log_source')||payload;
  WHEN 'upsert_weight_goal' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"target_weight_kg":"number","start_weight_kg":"number?","start_date":"date","target_date":"date?",
      "weekly_rate_kg":"number?","active":"boolean","weigh_in_weekday":"integer?","mode":"string"}','{}');
    IF payload='{}'::jsonb THEN RAISE EXCEPTION 'Nothing to change.' USING ERRCODE='22023'; END IF;
    IF base=0 THEN
      IF NOT payload ?& ARRAY['target_weight_kg','start_date'] THEN RAISE EXCEPTION 'A new goal needs a target and start date.' USING ERRCODE='22023'; END IF;
      device:='{"start_weight_kg":null,"target_date":null,"weekly_rate_kg":null,"active":true,"weigh_in_weekday":null,"mode":"static"}'::jsonb||payload;
    ELSIF existing IS NULL THEN RETURN '{"status":"conflict","code":"change_conflict"}'::jsonb;
    ELSE
      SELECT jsonb_object_agg(key,value) INTO device FROM jsonb_each(existing)
        WHERE key IN ('target_weight_kg','start_weight_kg','start_date','target_date','weekly_rate_kg','active','weigh_in_weekday','mode');
      device:=device||payload;
    END IF;
  WHEN 'delete_weight_entry','delete_weight_goal' THEN
    IF payload<>'{}'::jsonb THEN RAISE EXCEPTION 'A delete takes no payload.' USING ERRCODE='22023'; END IF;
    device:=CASE kind WHEN 'weight_entry' THEN jsonb_build_object('deleted_at',p_change->'requested_at') ELSE '{}'::jsonb END;
  END CASE;
  op:=jsonb_build_object('operation_id',p_change->'operation_id','entity_type',kind,'entity_id',entity,'command',command,
    'base_version',base,'payload_version',1,'payload',device);
  RETURN private.saker_change_result(p_user,stream,kind,op,existing,
    CASE kind WHEN 'weight_goal' THEN private.saker_weight_goal_execute(p_user,op,clock_timestamp())
      ELSE private.saker_weight_water_execute(p_user,op) END);
END; $function$;

-- Water entries. The device grammar edits only the amount.
CREATE FUNCTION private.saker_change_water(p_user uuid,p_change jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $function$
DECLARE command text:=p_change->>'command'; entity uuid:=(p_change->>'entity_id')::uuid; payload jsonb:=p_change->'payload';
  existing jsonb; device jsonb; op jsonb;
BEGIN
  IF NOT private.saker_write_authorized(p_user) THEN RAISE EXCEPTION 'Water change caller mismatch.' USING ERRCODE='42501'; END IF;
  SELECT record INTO existing FROM private.sync_entities WHERE user_id=p_user AND domain='water' AND entity_id=entity
    AND entity_type='water_entry' AND change_type='upsert';
  CASE command
  WHEN 'create_water_entry' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"amount_ml":"number","logged_at":"timestamp"}',ARRAY['amount_ml','logged_at']);
    device:=payload;
  WHEN 'update_water_entry' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"amount_ml":"number"}',ARRAY['amount_ml']);
    device:=payload;
  WHEN 'delete_water_entry' THEN
    IF payload<>'{}'::jsonb THEN RAISE EXCEPTION 'A delete takes no payload.' USING ERRCODE='22023'; END IF;
    device:=jsonb_build_object('deleted_at',p_change->'requested_at');
  ELSE RAISE EXCEPTION 'Unsupported water change.' USING ERRCODE='22023';
  END CASE;
  op:=jsonb_build_object('operation_id',p_change->'operation_id','entity_type','water_entry','entity_id',entity,'command',command,
    'base_version',(p_change->>'expected_version')::bigint,'payload_version',1,'payload',device);
  RETURN private.saker_change_result(p_user,'water','water_entry',op,existing,private.saker_weight_water_execute(p_user,op));
END; $function$;

REVOKE ALL ON FUNCTION private.saker_weight_water_execute(uuid,jsonb),private.saker_weight_goal_execute(uuid,jsonb,timestamptz),
  private.saker_sync_apply_measurement_workout_operation(uuid,uuid,bigint,jsonb,timestamptz),
  private.saker_sync_apply_operation(uuid,uuid,bigint,jsonb,timestamptz),private.saker_weight_uuid_write_mode(),
  private.saker_change_result(uuid,text,text,jsonb,jsonb,jsonb),private.saker_change_weight(uuid,jsonb),private.saker_change_water(uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
NOTIFY pgrst,'reload schema';
COMMIT;
