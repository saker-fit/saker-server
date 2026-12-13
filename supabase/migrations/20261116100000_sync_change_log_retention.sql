-- Forward only (cost plan, phase 0, item 1): bounded sync change history while
-- sync is off, nightly sync retention, no-op capture skips, and two days of
-- pg_cron run history.
--
-- Production on 2026-11-15: private.sync_changes 63 MB / 24,792 rows (oldest
-- 2026-10-04), private.sync_entities 35 MB, cron.job_run_details 17 MB. Nothing
-- pruned sync history: private.saker_sync_prune(timestamptz) existed (with 365
-- days hard-coded) but no job called it.
--
-- Owner decision: prune only the change history (private.sync_changes) after
-- 45 days while every SAKER_*_SYNC_ROLLOUT is off. Tombstones, receipts and
-- checkpoints keep the published 365-day contract (ADR-0004). Before any sync
-- rollout the change window goes back to 365 days; see the "Readiness and
-- controlled pilot" section of docs/release/SAKER_API_DEPLOYMENT_RUNBOOK.md.
--
-- What this file does:
--
--   1. private.sync_retention_settings: one server-only row holding the change
--      window (default 45 days, at most 365) and the nightly batch bounds.
--   2. private.saker_sync_prune_batch(now, change_retention, max_changes): the
--      retention sweep with the change window taken from the settings row (or
--      the argument) and an optional bound on how many change rows one call
--      may remove. private.saker_sync_prune(timestamptz) keeps its signature,
--      grants and return keys and becomes one unbounded batch.
--   3. private.run_sync_retention(): the nightly entry point. It runs
--      bounded batches and commits after each one, so the stream locks are
--      held only for one batch at a time. A batch that waits more than 5 s for
--      a stream lock stops the run cleanly; committed batches stay and the
--      next night retries.
--   4. pg_cron job saker-sync-retention at 04:07 UTC (clear of 03:17, 03:37,
--      Sunday 04:23, 04:41 and 04:53).
--   5. No-op skips: an update that leaves a Weight/Water entry identical to
--      its current sync entity, or a workout/routine/custom-exercise write
--      whose canonical aggregate is identical to the current entity, writes
--      no change row and keeps the server version. The deferred self-host
--      captures are not touched.
--   5b. private.saker_change_run (Connect AI) accepts an unchanged,
--      already-published head whose change row aged out, so an AI change
--      with identical values keeps working after retention.
--   6. saker-cron-history-retention keeps 2 days of run history instead of 7.
--
-- Floor and contiguity semantics are unchanged: the floor advances only
-- through one old, gap-free cursor prefix, the floor update and the deletion
-- of the rows under it happen in the same transaction, and a pull with an
-- older cursor still gets full_resync_required with a snapshot.
--
-- Tombstones without their change row: pull reads only changes above the
-- floor, and snapshots read only live (upsert) entities, so neither needs a
-- tombstone's delete change. Tombstones are read by push (entity_deleted
-- conflicts, refusing to recreate a deleted UUID). The 365-day tombstone sweep
-- proves a tombstone is safe to drop by finding its exact delete change under
-- the floor. To keep that proof, the change sweep keeps the one delete change
-- row (record NULL, about 150 bytes) of every surviving tombstone, even below
-- the floor; it is removed together with its tombstone at 365 days. Pull never
-- reads below the floor, so retaining these rows is invisible to clients.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;

-- -------------------------------------------------------------------------
-- 1. Server-only retention settings
-- -------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS private.sync_retention_settings (
  singleton boolean PRIMARY KEY DEFAULT true,
  change_retention interval NOT NULL DEFAULT interval '45 days',
  batch_size integer NOT NULL DEFAULT 2000,
  max_batches integer NOT NULL DEFAULT 100,
  updated_at timestamp with time zone NOT NULL
    DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT sync_retention_settings_singleton_check CHECK (singleton),
  CONSTRAINT sync_retention_settings_change_retention_check
    CHECK (
      change_retention >= interval '1 day'
      AND change_retention <= interval '365 days'
    ),
  CONSTRAINT sync_retention_settings_batch_size_check
    CHECK (batch_size BETWEEN 100 AND 100000),
  CONSTRAINT sync_retention_settings_max_batches_check
    CHECK (max_batches BETWEEN 1 AND 10000)
);

INSERT INTO private.sync_retention_settings (singleton)
VALUES (true)
ON CONFLICT (singleton) DO NOTHING;

ALTER TABLE private.sync_retention_settings OWNER TO postgres;
ALTER TABLE private.sync_retention_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.sync_retention_settings
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE private.sync_retention_settings TO service_role;

COMMENT ON TABLE private.sync_retention_settings IS
  'Server-only sync retention: change-history window (45 days while sync is off; '
  'set back to 365 days before any sync rollout) and nightly batch bounds. '
  'Tombstones, receipts and checkpoints always keep 365 days.';

-- -------------------------------------------------------------------------
-- 2. Bounded retention sweep
-- -------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.saker_sync_prune_batch(
  p_now timestamp with time zone,
  p_change_retention interval,
  p_max_changes integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_change_retention interval := p_change_retention;
  v_retention_cutoff timestamp with time zone;
  v_change_cutoff timestamp with time zone;
  v_deleted_receipts bigint := 0;
  v_deleted_changes bigint := 0;
  v_deleted_tombstones bigint := 0;
  v_deleted_checkpoints bigint := 0;
  v_deleted_snapshots bigint := 0;
  v_streams_advanced bigint := 0;
  v_has_more boolean;
BEGIN
  IF p_now IS NULL THEN
    RAISE EXCEPTION 'Retention time is required.'
      USING ERRCODE = '22023';
  END IF;
  IF p_max_changes IS NOT NULL AND p_max_changes < 1 THEN
    RAISE EXCEPTION 'The change batch bound must be positive.'
      USING ERRCODE = '22023';
  END IF;
  IF v_change_retention IS NULL THEN
    SELECT settings.change_retention
    INTO v_change_retention
    FROM private.sync_retention_settings AS settings
    WHERE settings.singleton;
    -- A missing settings row keeps the published contract.
    v_change_retention := coalesce(v_change_retention, interval '365 days');
  END IF;
  IF v_change_retention < interval '1 day'
    OR v_change_retention > interval '365 days' THEN
    RAISE EXCEPTION 'Change retention must be between 1 and 365 days.'
      USING ERRCODE = '22023';
  END IF;

  v_retention_cutoff := p_now - interval '365 days';
  v_change_cutoff := p_now - v_change_retention;

  -- Retention is a global maintenance sweep. Lock every existing stream in
  -- the same deterministic order used by normal domain work before touching
  -- receipts, checkpoints, sessions, entities, or changes. New streams created
  -- after this barrier cannot yet contain expired child state.
  PERFORM stream.user_id
  FROM private.sync_streams AS stream
  ORDER BY stream.user_id, stream.domain
  FOR UPDATE;

  DELETE FROM private.sync_snapshot_sessions AS session
  WHERE session.expires_at <= p_now;
  GET DIAGNOSTICS v_deleted_snapshots = ROW_COUNT;

  DELETE FROM private.sync_receipts AS receipt
  WHERE receipt.expires_at <= p_now;
  GET DIAGNOSTICS v_deleted_receipts = ROW_COUNT;

  DELETE FROM private.sync_checkpoints AS checkpoint
  WHERE checkpoint.updated_at < v_retention_cutoff;
  GET DIAGNOSTICS v_deleted_checkpoints = ROW_COUNT;

  -- Advance only through one old, gap-free cursor prefix per stream. A newer
  -- change, or a cursor gap, is a barrier even if later rows are old; keeping
  -- that suffix is necessary so the published floor always describes exactly
  -- what was removed. With a bound, the prefix rows are taken round-robin
  -- across streams (first row of every stream, then the second, ...), so each
  -- stream still advances through a prefix of its own eligible rows.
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
  ), prefix_flags AS (
    SELECT
      ordered.user_id,
      ordered.domain,
      ordered.cursor,
      ordered.cursor_ordinal,
      pg_catalog.bool_and(
        ordered.changed_at < v_change_cutoff
        AND ordered.cursor =
          ordered.retention_floor_cursor + ordered.cursor_ordinal
      ) OVER (
        PARTITION BY ordered.user_id, ordered.domain
        ORDER BY ordered.cursor
        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
      ) AS in_prefix
    FROM ordered_changes AS ordered
  ), bounded_prefix AS (
    SELECT
      flagged.user_id,
      flagged.domain,
      flagged.cursor,
      pg_catalog.row_number() OVER (
        ORDER BY flagged.cursor_ordinal, flagged.user_id, flagged.domain
      ) AS batch_ordinal
    FROM prefix_flags AS flagged
    WHERE flagged.in_prefix
  ), contiguous_bounds AS (
    SELECT
      bounded.user_id,
      bounded.domain,
      pg_catalog.max(bounded.cursor) AS floor_cursor
    FROM bounded_prefix AS bounded
    WHERE p_max_changes IS NULL OR bounded.batch_ordinal <= p_max_changes
    GROUP BY bounded.user_id, bounded.domain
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
  GET DIAGNOSTICS v_streams_advanced = ROW_COUNT;

  -- A tombstone remains authoritative for 365 days, and until its exact
  -- delete change is inside the retained floor. Delete it before deleting
  -- change history so the proof is available in the same transaction.
  DELETE FROM private.sync_entities AS entity
  USING private.sync_streams AS stream, private.sync_changes AS change
  WHERE entity.change_type = 'delete'
    AND entity.deleted_at < v_retention_cutoff
    AND stream.user_id = entity.user_id
    AND stream.domain = entity.domain
    AND change.user_id = entity.user_id
    AND change.domain = entity.domain
    AND change.entity_id = entity.entity_id
    AND change.change_type = 'delete'
    AND change.server_version = entity.server_version
    AND change.cursor <= stream.retention_floor_cursor;
  GET DIAGNOSTICS v_deleted_tombstones = ROW_COUNT;

  -- Remove history under the floor, except the delete change of a tombstone
  -- that is still retained: it is that tombstone's deletion proof above.
  DELETE FROM private.sync_changes AS change
  USING private.sync_streams AS stream
  WHERE change.user_id = stream.user_id
    AND change.domain = stream.domain
    AND change.cursor <= stream.retention_floor_cursor
    AND NOT (
      change.change_type = 'delete'
      AND EXISTS (
        SELECT 1
        FROM private.sync_entities AS tombstone
        WHERE tombstone.user_id = change.user_id
          AND tombstone.domain = change.domain
          AND tombstone.entity_id = change.entity_id
          AND tombstone.change_type = 'delete'
          AND tombstone.server_version = change.server_version
      )
    );
  GET DIAGNOSTICS v_deleted_changes = ROW_COUNT;

  -- Does any stream still have an eligible change right above its floor?
  SELECT EXISTS (
    SELECT 1
    FROM private.sync_streams AS stream
    JOIN private.sync_changes AS change
      ON change.user_id = stream.user_id
      AND change.domain = stream.domain
      AND change.cursor = stream.retention_floor_cursor + 1
    WHERE change.changed_at < v_change_cutoff
  )
  INTO v_has_more;

  /*
   * The floor update, tombstone proof, and history deletion above are one
   * transaction. A crash cannot publish a floor without pruning or prune
   * without publishing the full-resync floor.
   */

  RETURN pg_catalog.jsonb_build_object(
    'receipts_deleted', v_deleted_receipts,
    'changes_deleted', v_deleted_changes,
    'tombstones_deleted', v_deleted_tombstones,
    'checkpoints_deleted', v_deleted_checkpoints,
    'snapshot_sessions_deleted', v_deleted_snapshots,
    'retention_cutoff', v_retention_cutoff,
    'change_retention', v_change_retention::text,
    'change_retention_cutoff', v_change_cutoff,
    'streams_advanced', v_streams_advanced,
    'has_more', v_has_more
  );
END;
$function$;

-- The original entry point keeps its signature, owner, grants and return keys
-- and runs one unbounded batch with the configured change window.
CREATE OR REPLACE FUNCTION private.saker_sync_prune(
  p_now timestamp with time zone DEFAULT pg_catalog.clock_timestamp()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RETURN private.saker_sync_prune_batch(p_now, NULL, NULL);
END;
$function$;

-- -------------------------------------------------------------------------
-- 3. Nightly entry point with a commit after every batch
-- -------------------------------------------------------------------------

-- PostgreSQL refuses COMMIT inside a procedure that is SECURITY DEFINER or has
-- a SET clause, so this procedure is SECURITY INVOKER without SET. It pins an
-- empty search_path and a lock timeout for each batch with set_config(...,
-- true), qualifies every name, and is executable only by its owner (postgres,
-- the pg_cron job owner). The privileged work is the SECURITY DEFINER batch.
-- It is deliberately not named saker_sync_*: that prefix is reserved for
-- routines with a SET search_path clause (supabase_p5_sync_catalog_probe.sql).
CREATE OR REPLACE PROCEDURE private.run_sync_retention()
LANGUAGE plpgsql
AS $procedure$
DECLARE
  v_batch_size integer;
  v_max_batches integer;
  v_result jsonb;
  v_batches integer := 0;
  v_changes bigint := 0;
  v_lock_busy boolean := false;
BEGIN
  LOOP
    PERFORM pg_catalog.set_config('search_path', '', true);
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);

    SELECT settings.batch_size, settings.max_batches
    INTO v_batch_size, v_max_batches
    FROM private.sync_retention_settings AS settings
    WHERE settings.singleton;
    v_batch_size := coalesce(v_batch_size, 2000);
    v_max_batches := coalesce(v_max_batches, 100);

    -- A long write (a 150-set workout save holds its stream for about 6 s)
    -- can outlast the lock timeout. That batch rolls back on its own; the
    -- batches already committed stay, and the next night retries. The
    -- exception block ends before COMMIT, which may not run inside it.
    BEGIN
      v_result := private.saker_sync_prune_batch(
        pg_catalog.clock_timestamp(),
        NULL,
        v_batch_size
      );
    EXCEPTION WHEN lock_not_available THEN
      v_lock_busy := true;
    END;
    EXIT WHEN v_lock_busy;

    v_batches := v_batches + 1;
    v_changes := v_changes + (v_result ->> 'changes_deleted')::bigint;
    COMMIT;

    EXIT WHEN NOT (v_result ->> 'has_more')::boolean
      OR v_batches >= v_max_batches;
  END LOOP;

  IF v_lock_busy THEN
    RAISE NOTICE 'saker-sync-retention: % batches, % change rows deleted, stopped: stream lock busy',
      v_batches, v_changes;
  ELSE
    RAISE NOTICE 'saker-sync-retention: % batches, % change rows deleted, more pending: %',
      v_batches, v_changes, v_result ->> 'has_more';
  END IF;
END;
$procedure$;

ALTER FUNCTION private.saker_sync_prune_batch(
  timestamp with time zone, interval, integer
) OWNER TO postgres;
ALTER FUNCTION private.saker_sync_prune(timestamp with time zone)
  OWNER TO postgres;
ALTER PROCEDURE private.run_sync_retention() OWNER TO postgres;

REVOKE ALL ON FUNCTION private.saker_sync_prune_batch(
  timestamp with time zone, interval, integer
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.saker_sync_prune_batch(
  timestamp with time zone, interval, integer
) TO service_role;

REVOKE ALL ON FUNCTION private.saker_sync_prune(timestamp with time zone)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.saker_sync_prune(timestamp with time zone)
  TO service_role;

REVOKE ALL ON PROCEDURE private.run_sync_retention()
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION private.saker_sync_prune_batch(
  timestamp with time zone, interval, integer
) IS
  'Service-only sync retention batch. Change history older than the window '
  '(argument, else private.sync_retention_settings) is removed through a '
  'contiguous prefix, optionally bounded to p_max_changes rows; tombstones, '
  'receipts and checkpoints keep 365 days.';
COMMENT ON FUNCTION private.saker_sync_prune(timestamp with time zone) IS
  'Service-only sync retention: one unbounded saker_sync_prune_batch with the '
  'configured change window.';
COMMENT ON PROCEDURE private.run_sync_retention() IS
  'pg_cron entry point (saker-sync-retention): bounded retention batches, '
  'committed one at a time. Owner-only.';

-- -------------------------------------------------------------------------
-- 4. Nightly job (re-created if it already exists)
-- -------------------------------------------------------------------------

DO $schedule$
DECLARE
  v_job_id bigint;
BEGIN
  FOR v_job_id IN
    SELECT jobid FROM cron.job WHERE jobname = 'saker-sync-retention'
  LOOP
    PERFORM cron.unschedule(v_job_id);
  END LOOP;
END
$schedule$;

SELECT cron.schedule('saker-sync-retention', '7 4 * * *',
  $job$CALL private.run_sync_retention()$job$);

-- -------------------------------------------------------------------------
-- 5. No-op capture skips
-- -------------------------------------------------------------------------

-- Weight and Water: push compares a client's base version with the row's
-- server_version and answers with the entity's version, so the two must stay
-- equal. The skip is therefore decided in the BEFORE trigger: when the update
-- leaves the canonical record identical to the current sync entity, the row
-- keeps its server_version and sync_updated_at, and the capture trigger sees
-- an unchanged version and writes nothing.

CREATE OR REPLACE FUNCTION private.saker_sync_prepare_weight_log()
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

  IF TG_OP = 'UPDATE' AND EXISTS (
    SELECT 1
    FROM private.sync_entities AS entity
    WHERE entity.user_id = OLD.user_id
      AND entity.domain = 'weight'
      AND entity.entity_id = OLD.sync_id
      AND entity.entity_type = 'weight_entry'
      AND entity.change_type = 'upsert'
      AND entity.server_version = OLD.server_version
      AND entity.record = pg_catalog.jsonb_build_object(
        'sync_id', NEW.sync_id,
        'weight_kg', NEW.weight_kg,
        'logged_at', NEW.logged_at,
        'log_source', NEW.log_source,
        'server_version', OLD.server_version
      )
  ) THEN
    NEW.server_version := OLD.server_version;
    NEW.sync_updated_at := OLD.sync_updated_at;
    RETURN NEW;
  END IF;

  NEW.sync_updated_at := pg_catalog.statement_timestamp();
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_prepare_water_log()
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

  IF TG_OP = 'UPDATE' AND EXISTS (
    SELECT 1
    FROM private.sync_entities AS entity
    WHERE entity.user_id = OLD.user_id
      AND entity.domain = 'water'
      AND entity.entity_id = OLD.sync_id
      AND entity.entity_type = 'water_entry'
      AND entity.change_type = 'upsert'
      AND entity.server_version = OLD.server_version
      AND entity.record = pg_catalog.jsonb_build_object(
        'sync_id', NEW.sync_id,
        'amount_ml', NEW.amount_ml,
        'logged_at', NEW.logged_at,
        'server_version', OLD.server_version
      )
  ) THEN
    NEW.server_version := OLD.server_version;
    NEW.sync_updated_at := OLD.sync_updated_at;
    RETURN NEW;
  END IF;

  NEW.sync_updated_at := pg_catalog.statement_timestamp();
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_capture_weight_log()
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

  -- The prepare trigger kept the version: the entity already holds exactly
  -- this record, so there is no change to publish.
  IF TG_OP = 'UPDATE' AND NEW.server_version = OLD.server_version THEN
    RETURN NEW;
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

CREATE OR REPLACE FUNCTION private.saker_sync_capture_water_log()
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

  IF TG_OP = 'UPDATE' AND NEW.server_version = OLD.server_version THEN
    RETURN NEW;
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

-- Immediate workout/routine/custom-exercise capture (zz_saker_workout_capture,
-- `workout` stream). Body as in 20260921023100, plus the equality skip the
-- nutrition and planner captures already have: the aggregate version lives
-- only in the entity, so skipping keeps every reader consistent.
CREATE OR REPLACE FUNCTION private.saker_workout_capture(p_user uuid, p_type text, p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE current_entity private.sync_entities%ROWTYPE; data jsonb; canonical jsonb; next_version bigint;
BEGIN
  -- Account erasure removes the whole stream. FK cascades must not recreate it.
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_user) THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM private.workout_sync_write_context c
    WHERE c.transaction_id = pg_current_xact_id() AND c.user_id = p_user
      AND c.entity_type = p_type AND c.entity_id = p_id) THEN RETURN; END IF;

  UPDATE private.planner_sync_write_context SET touched=touched||jsonb_build_array(
    jsonb_build_object('entity_type',p_type,'entity_id',p_id))
    WHERE transaction_id=pg_current_xact_id() AND user_id=p_user;
  IF FOUND THEN RETURN; END IF;

  INSERT INTO private.sync_streams(user_id, domain) VALUES (p_user, 'workout')
  ON CONFLICT (user_id, domain) DO NOTHING;
  PERFORM 1 FROM private.sync_streams WHERE user_id = p_user AND domain = 'workout' FOR UPDATE;
  SELECT * INTO current_entity FROM private.sync_entities
  WHERE user_id = p_user AND domain = 'workout' AND entity_id = p_id;
  IF FOUND AND current_entity.entity_type <> p_type THEN
    RAISE EXCEPTION 'Workout entity UUID is already assigned.' USING ERRCODE = '23505';
  END IF;
  data := private.saker_workout_canonical(p_user, p_type, p_id);
  -- A cascading child delete can run after the parent is invisible. Only the
  -- first such observation emits the aggregate tombstone.
  IF data IS NULL AND (current_entity.entity_id IS NULL OR current_entity.change_type = 'delete') THEN RETURN; END IF;
  IF data IS NOT NULL AND current_entity.change_type = 'delete' THEN
    RAISE EXCEPTION 'A deleted sync UUID cannot be recreated.' USING ERRCODE = '23505';
  END IF;
  -- Identical aggregate: nothing to publish.
  IF data IS NOT NULL AND current_entity.change_type = 'upsert' AND current_entity.record->'data' = data THEN RETURN; END IF;
  next_version := coalesce(current_entity.server_version, 0) + 1;
  IF data IS NOT NULL THEN
    canonical := jsonb_build_object('sync_id', p_id, 'server_version', next_version,
      'payload_version', 1, 'entity_type', p_type, 'data', data);
    IF octet_length(canonical::text)+512 > 786432 THEN
      RAISE EXCEPTION 'Workout data exceeds the supported sync representation; no data was changed.' USING ERRCODE='55000';
    END IF;
    PERFORM private.saker_workout_validate_canonical(p_type,p_id,data);
  END IF;
  PERFORM private.saker_sync_record_change(p_user, 'workout', p_type, p_id, next_version,
    CASE WHEN data IS NULL THEN 'delete' ELSE 'upsert' END,
    canonical,
    clock_timestamp(), current_entity.entity_id IS NULL);
END;
$function$;

-- CREATE OR REPLACE keeps owners and ACLs; restate them for reproducibility.
ALTER FUNCTION private.saker_sync_prepare_weight_log() OWNER TO postgres;
ALTER FUNCTION private.saker_sync_prepare_water_log() OWNER TO postgres;
ALTER FUNCTION private.saker_sync_capture_weight_log() OWNER TO postgres;
ALTER FUNCTION private.saker_sync_capture_water_log() OWNER TO postgres;
ALTER FUNCTION private.saker_workout_capture(uuid, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION
  private.saker_sync_prepare_weight_log(),
  private.saker_sync_prepare_water_log(),
  private.saker_sync_capture_weight_log(),
  private.saker_sync_capture_water_log()
FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.saker_workout_capture(uuid, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- -------------------------------------------------------------------------
-- 5b. Connect AI: an unchanged head whose change row aged out still counts
-- -------------------------------------------------------------------------

-- private.saker_change_run requires a sync_changes row at every declared
-- effect's head version. An AI change whose values equal the current record
-- leaves the head unchanged (Weight/Water and workouts since section 5,
-- nutrition and planner already before), so the run depended on the old
-- change row for that version still existing. Once retention removes it,
-- preview and apply raised 55000. Body as in 20261107120010 except the effect
-- check, which now also accepts a head that
--   * this transaction did not write: every capture stamps changed_at at or
--     after the transaction start (statement, clock or request time), and
--   * whose stream has pruned history (retention_floor_cursor > 0).
-- Such a head is already published: a device either pulled its change before
-- it aged out or is below the floor and receives the head in its snapshot.
-- The result keeps the 'applied' contract, with the unchanged version, so the
-- Saker API and the website need no change. A head written by this run must
-- still have its change row.
CREATE OR REPLACE FUNCTION private.saker_change_run(p_user uuid,p_connection uuid,p_changes jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $function$
DECLARE change jsonb; r jsonb; items jsonb:='[]'; published jsonb:='[]'; e jsonb; effects jsonb; head private.sync_entities%ROWTYPE;
BEGIN
  -- Legacy row triggers re-own writes to auth.uid(); another signed-in
  -- identity must never carry this owner's changeset.
  IF auth.uid() IS DISTINCT FROM p_user AND (auth.uid() IS NOT NULL OR p_connection IS NULL) THEN
    RAISE EXCEPTION 'Changeset caller mismatch.' USING ERRCODE='42501'; END IF;
  INSERT INTO private.ai_change_context(transaction_id,user_id,connection_id) VALUES(pg_current_xact_id(),p_user,p_connection);
  FOR change IN SELECT value FROM jsonb_array_elements(p_changes) ORDER BY (value->>'index')::integer LOOP
    r:=private.saker_change_dispatch(p_user,change);
    IF r->>'status'<>'applied' THEN
      DELETE FROM private.ai_change_context WHERE transaction_id=pg_current_xact_id();
      RETURN r||jsonb_build_object('index',(change->>'index')::integer);
    END IF;
    items:=items||jsonb_build_array(r||jsonb_build_object('index',(change->>'index')::integer));
  END LOOP;
  DELETE FROM private.ai_change_context WHERE transaction_id=pg_current_xact_id();
  -- Deferred captures and closure checks fire here, inside the caller's block,
  -- not at a commit a preview never reaches. Every deferrable constraint in
  -- this schema is INITIALLY DEFERRED, so ALL DEFERRED restores the default.
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  -- Every declared effect must now be a device-visible head with its change,
  -- or an unchanged, already-published head whose change aged out.
  FOR r IN SELECT value FROM jsonb_array_elements(items) LOOP
    effects:='[]';
    FOR e IN SELECT value FROM jsonb_array_elements(r->'effects') LOOP
      SELECT s.* INTO head FROM private.sync_entities s WHERE s.user_id=p_user AND s.domain=e->>'stream'
        AND s.entity_type=e->>'entity_type' AND s.entity_id=(e->>'id')::uuid;
      IF NOT FOUND OR NOT (
          EXISTS(SELECT 1 FROM private.sync_changes c WHERE c.user_id=p_user AND c.domain=head.domain
            AND c.entity_type=head.entity_type AND c.entity_id=head.entity_id AND c.server_version=head.server_version)
          OR (head.changed_at < pg_catalog.now()
            AND EXISTS(SELECT 1 FROM private.sync_streams st WHERE st.user_id=p_user AND st.domain=head.domain
              AND st.retention_floor_cursor > 0))) THEN
        RAISE EXCEPTION 'Change did not publish its declared effects.' USING ERRCODE='55000'; END IF;
      effects:=effects||jsonb_build_array(jsonb_build_object('stream',head.domain,'entity_type',head.entity_type,'id',head.entity_id,
        'version',head.server_version,'deleted',head.change_type='delete','record',head.record));
    END LOOP;
    IF NOT r ? 'after' THEN r:=r||jsonb_build_object('after',effects#>'{0,record}'); END IF;
    published:=published||jsonb_build_array(r||jsonb_build_object('effects',
      (SELECT jsonb_agg(x-'record' ORDER BY o) FROM jsonb_array_elements(effects) WITH ORDINALITY t(x,o))));
  END LOOP;
  RETURN jsonb_build_object('status','applied','items',published);
END; $function$;

ALTER FUNCTION private.saker_change_run(uuid,uuid,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.saker_change_run(uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,saker_semantic;

-- -------------------------------------------------------------------------
-- 6. Two days of pg_cron run history (was 7)
-- -------------------------------------------------------------------------

DO $cron_history$
DECLARE
  v_job_id bigint;
BEGIN
  FOR v_job_id IN
    SELECT jobid FROM cron.job WHERE jobname = 'saker-cron-history-retention'
  LOOP
    PERFORM cron.unschedule(v_job_id);
  END LOOP;
END
$cron_history$;

SELECT cron.schedule('saker-cron-history-retention', '41 4 * * *',
  $job$DELETE FROM cron.job_run_details WHERE coalesce(end_time, start_time) < now() - interval '2 days'$job$);

-- -------------------------------------------------------------------------
-- Postchecks
-- -------------------------------------------------------------------------

DO $postcheck$
BEGIN
  IF (SELECT count(*) FROM cron.job WHERE jobname = 'saker-sync-retention'
        AND schedule = '7 4 * * *' AND active
        AND command = 'CALL private.run_sync_retention()') <> 1 THEN
    RAISE EXCEPTION 'saker-sync-retention job is missing or wrong';
  END IF;
  IF (SELECT count(*) FROM cron.job WHERE jobname = 'saker-cron-history-retention'
        AND schedule = '41 4 * * *' AND active
        AND command LIKE 'DELETE FROM cron.job_run_details%2 days%') <> 1 THEN
    RAISE EXCEPTION 'cron history retention job is missing or wrong';
  END IF;
  IF (SELECT change_retention FROM private.sync_retention_settings WHERE singleton)
       IS NULL THEN
    RAISE EXCEPTION 'sync retention settings row is missing';
  END IF;
  IF has_function_privilege('authenticated',
       'private.saker_sync_prune_batch(timestamp with time zone, interval, integer)', 'EXECUTE')
     OR has_function_privilege('anon',
       'private.saker_sync_prune_batch(timestamp with time zone, interval, integer)', 'EXECUTE')
     OR has_function_privilege('authenticated',
       'private.saker_sync_prune(timestamp with time zone)', 'EXECUTE')
     OR has_function_privilege('anon',
       'private.saker_sync_prune(timestamp with time zone)', 'EXECUTE')
     OR has_function_privilege('authenticated',
       'private.run_sync_retention()', 'EXECUTE')
     OR has_function_privilege('service_role',
       'private.run_sync_retention()', 'EXECUTE')
     OR has_table_privilege('authenticated', 'private.sync_retention_settings', 'SELECT')
     OR has_table_privilege('anon', 'private.sync_retention_settings', 'SELECT')
     OR has_table_privilege('service_role', 'private.sync_retention_settings', 'UPDATE') THEN
    RAISE EXCEPTION 'sync retention privileges are wrong';
  END IF;
END
$postcheck$;

COMMIT;
