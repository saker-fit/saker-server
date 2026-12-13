-- Forward-only cascade-safety fix for the private Performance recompute queue.
--
-- Auth-user deletion cascades into Performance source tables. Their AFTER
-- DELETE triggers call enqueue_performance_recompute while the parent Auth row
-- is already invisible to the deleting transaction. The legacy unconditional
-- queue upsert then violates the queue's auth.users foreign key and aborts the
-- deletion. Locking and selecting the existing Auth parent before the upsert
-- preserves normal enqueue behavior, makes missing/deleting owners a no-op,
-- and establishes the account-first lifetime barrier for direct callers.

BEGIN;

DO $preflight$
BEGIN
  IF to_regprocedure(
    'private.enqueue_performance_recompute(uuid,text)'
  ) IS NULL THEN
    RAISE EXCEPTION
      'cascade-safe Performance enqueue requires the existing function';
  END IF;

  IF to_regprocedure(
    'private.performance_source_change_trigger()'
  ) IS NULL OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger AS trigger_row
    WHERE trigger_row.tgrelid = 'public.weight_logs'::regclass
      AND trigger_row.tgname = 'performance_enqueue_weight_logs'
      AND NOT trigger_row.tgisinternal
      AND trigger_row.tgenabled = 'O'
      AND trigger_row.tgfoid =
        'private.performance_source_change_trigger()'::regprocedure
  ) THEN
    RAISE EXCEPTION
      'cascade-safe Performance enqueue requires the enabled Weight source trigger';
  END IF;

  IF to_regclass('auth.users') IS NULL
     OR to_regclass('private.performance_recompute_queue') IS NULL THEN
    RAISE EXCEPTION
      'cascade-safe Performance enqueue requires Auth users and the queue';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint AS constraint_row
    WHERE constraint_row.conrelid =
      'private.performance_recompute_queue'::regclass
      AND constraint_row.confrelid = 'auth.users'::regclass
      AND constraint_row.contype = 'f'
      AND constraint_row.confdeltype = 'c'
      AND constraint_row.convalidated
      AND pg_catalog.pg_get_constraintdef(
        constraint_row.oid,
        true
      ) = 'FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE'
  ) THEN
    RAISE EXCEPTION
      'cascade-safe Performance enqueue requires the validated queue Auth cascade';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS index_row
    WHERE index_row.indrelid =
      'private.performance_recompute_queue'::regclass
      AND index_row.indisprimary
      AND index_row.indisvalid
      AND index_row.indisready
      AND index_row.indnkeyatts = 1
      AND index_row.indkey[0] = (
        SELECT attribute.attnum
        FROM pg_catalog.pg_attribute AS attribute
        WHERE attribute.attrelid =
          'private.performance_recompute_queue'::regclass
          AND attribute.attname = 'user_id'
          AND NOT attribute.attisdropped
      )
  ) THEN
    RAISE EXCEPTION
      'cascade-safe Performance enqueue requires the queue user_id primary key';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION private.enqueue_performance_recompute(
  p_user_id uuid,
  p_reason text DEFAULT 'source_changed'::text
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $function$
  WITH eligible_user AS MATERIALIZED (
    SELECT auth_user.id AS user_id
    FROM auth.users AS auth_user
    WHERE auth_user.id = p_user_id
    FOR KEY SHARE OF auth_user
  )
  INSERT INTO private.performance_recompute_queue (
    user_id,
    requested_at,
    reasons,
    attempts,
    last_attempt_at,
    last_error
  )
  SELECT
    eligible_user.user_id,
    pg_catalog.now(),
    ARRAY[
      pg_catalog.left(
        coalesce(
          nullif(p_reason, ''),
          'source_changed'
        ),
        80
      )
    ],
    0,
    NULL,
    NULL
  FROM eligible_user
  ON CONFLICT (user_id) DO UPDATE
  SET
    requested_at = least(
      private.performance_recompute_queue.requested_at,
      excluded.requested_at
    ),
    reasons = (
      SELECT pg_catalog.array_agg(DISTINCT reason)
      FROM pg_catalog.unnest(
        private.performance_recompute_queue.reasons || excluded.reasons
      ) AS reason
    ),
    last_error = NULL;
$function$;

ALTER FUNCTION private.enqueue_performance_recompute(uuid, text)
  OWNER TO postgres;

REVOKE ALL ON FUNCTION private.enqueue_performance_recompute(uuid, text)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION private.enqueue_performance_recompute(uuid, text)
  FROM anon;
REVOKE ALL ON FUNCTION private.enqueue_performance_recompute(uuid, text)
  FROM authenticated;
REVOKE ALL ON FUNCTION private.enqueue_performance_recompute(uuid, text)
  FROM service_role;
GRANT EXECUTE ON FUNCTION private.enqueue_performance_recompute(uuid, text)
  TO service_role;

COMMENT ON FUNCTION private.enqueue_performance_recompute(uuid, text) IS
  'Service-only Performance recompute enqueue. Locks an existing Auth parent '
  'before upsert and no-ops for missing or deleting accounts.';

COMMIT;
