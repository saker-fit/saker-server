-- Forward only (wave 2 package B, item 7, partial; audit P2-B7): the deferred
-- workout and routine captures run once per aggregate per drain instead of
-- once per changed row. Captured output is unchanged.
--
-- The released `workouts` / `routines` sync streams are captured by the
-- deferred constraint triggers saker_sync_workout_changed (workouts,
-- workout_exercises, exercise_sets) and saker_sync_routine_changed (routines,
-- routine_exercises, routine_sets), FOR EACH ROW, INITIALLY DEFERRED. At
-- commit (or at SET CONSTRAINTS ... IMMEDIATE) every queued row event fires
-- private.saker_sync_capture_workout / _routine, which rebuilds the whole
-- aggregate snapshot and writes only when it differs from the stored one. A
-- 150-set save queues 161 events: the first writes, the other 160 rebuild the
-- same snapshot and write nothing. That is the commit-time cost (0.45 s
-- locally for 150 sets, 3.2 s measured on production).
--
-- Change: an ordinary AFTER ROW trigger (*_capture_mark, named to fire before
-- the deferred trigger when constraints are IMMEDIATE) records the aggregate
-- in private.sync_capture_pending (one row per transaction and aggregate). The
-- deferred function is unchanged except that, just before the capture call,
-- it consumes that row and skips the capture when the row is already gone,
-- that is when nothing touched the aggregate since its last capture in this
-- transaction. Such a skipped call would have rebuilt an identical snapshot
-- and returned without writing: the snapshot reads the aggregate's own rows
-- (any change to them re-marks it), workout/routine_sync_payloads, exercises
-- and user_exercises, and no deferred trigger writes those during a drain.
-- Savepoint rollbacks discard the mark together with the queued event.
--
-- Not changed here (stopped, see docs/release/WAVE2_PACKAGE_B_REVIEW.md): the
-- immediate self-host capture zz_saker_workout_capture, which records one
-- `workout` stream change per inserted row by contract; making it linear
-- changes that captured output.
--
-- The two function bodies are checked against their reviewed text (MD5 of
-- prosrc, original or this file's own on a re-run) before they are replaced;
-- a difference aborts the migration. Re-running changes nothing. The
-- table locks are taken first so no writer is mid-transaction with events
-- queued under the old functions.
BEGIN;
SET LOCAL lock_timeout = '10s';

LOCK TABLE public.workouts, public.workout_exercises, public.exercise_sets,
  public.routines, public.routine_exercises, public.routine_sets
  IN SHARE ROW EXCLUSIVE MODE;

DO $preflight$
BEGIN
  -- Original bodies (20261027005530 / 20261027054823), or this file's own
  -- bodies when it is run a second time.
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc
       WHERE oid = 'private.saker_sync_workout_changed()'::regprocedure)
       NOT IN ('71eb1818a3ce2c313103afceb107ca5c', 'f68967b32e83c1faa19daa8b4aa527d2')
     OR (SELECT md5(prosrc) FROM pg_catalog.pg_proc
       WHERE oid = 'private.saker_sync_routine_changed()'::regprocedure)
       NOT IN ('4c30d9d0fcf98af6cb421973435ee9a7', '56fce6ad48a9fe3bf29309fcc8353462') THEN
    RAISE EXCEPTION 'workout capture dedupe: deferred capture functions differ from the reviewed definitions';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_trigger
       WHERE tgname IN ('saker_sync_workout_changed', 'saker_sync_routine_changed')
         AND tgdeferrable AND tginitdeferred AND NOT tgisinternal) <> 6 THEN
    RAISE EXCEPTION 'workout capture dedupe: expected six deferred capture triggers';
  END IF;
END
$preflight$;

CREATE TABLE IF NOT EXISTS private.sync_capture_pending (
  transaction_id xid8 NOT NULL,
  aggregate text NOT NULL CHECK (aggregate IN ('workout', 'routine')),
  parent_id bigint NOT NULL,
  PRIMARY KEY (transaction_id, aggregate, parent_id)
);
ALTER TABLE private.sync_capture_pending ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.sync_capture_pending FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.sync_capture_pending IS
  'Workouts and routines changed since their last deferred sync capture in the '
  'current transaction. Written by *_capture_mark row triggers, consumed by '
  'private.saker_sync_workout_changed / _routine_changed. Rows live only '
  'inside their transaction. No client access.';

CREATE OR REPLACE FUNCTION private.saker_sync_capture_mark()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE data jsonb; parent bigint; kind text;
BEGIN
  data := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  CASE TG_TABLE_NAME
    WHEN 'workouts' THEN
      kind := 'workout'; parent := (data->>'id')::bigint;
    WHEN 'workout_exercises' THEN
      kind := 'workout'; parent := (data->>'workout_id')::bigint;
    WHEN 'exercise_sets' THEN
      kind := 'workout';
      parent := (SELECT workout_id FROM public.workout_exercises WHERE id = (data->>'workout_exercise_id')::bigint);
    WHEN 'routines' THEN
      kind := 'routine'; parent := (data->>'id')::bigint;
    WHEN 'routine_exercises' THEN
      kind := 'routine'; parent := (data->>'routine_id')::bigint;
    WHEN 'routine_sets' THEN
      kind := 'routine';
      parent := (SELECT routine_id FROM public.routine_exercises WHERE id = (data->>'routine_exercise_id')::bigint);
  END CASE;
  IF parent IS NOT NULL THEN
    INSERT INTO private.sync_capture_pending(transaction_id, aggregate, parent_id)
    VALUES (pg_catalog.pg_current_xact_id(), kind, parent)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_sync_capture_mark() FROM PUBLIC, anon, authenticated, service_role;

-- `capture_mark` sorts before `changed`, so with constraints IMMEDIATE the mark
-- for a row is written before that row's deferred capture fires.
DROP TRIGGER IF EXISTS saker_sync_workout_capture_mark ON public.workouts;
CREATE TRIGGER saker_sync_workout_capture_mark AFTER INSERT OR UPDATE OR DELETE ON public.workouts
  FOR EACH ROW EXECUTE FUNCTION private.saker_sync_capture_mark();
DROP TRIGGER IF EXISTS saker_sync_workout_capture_mark ON public.workout_exercises;
CREATE TRIGGER saker_sync_workout_capture_mark AFTER INSERT OR UPDATE OR DELETE ON public.workout_exercises
  FOR EACH ROW EXECUTE FUNCTION private.saker_sync_capture_mark();
DROP TRIGGER IF EXISTS saker_sync_workout_capture_mark ON public.exercise_sets;
CREATE TRIGGER saker_sync_workout_capture_mark AFTER INSERT OR UPDATE OR DELETE ON public.exercise_sets
  FOR EACH ROW EXECUTE FUNCTION private.saker_sync_capture_mark();
DROP TRIGGER IF EXISTS saker_sync_routine_capture_mark ON public.routines;
CREATE TRIGGER saker_sync_routine_capture_mark AFTER INSERT OR UPDATE OR DELETE ON public.routines
  FOR EACH ROW EXECUTE FUNCTION private.saker_sync_capture_mark();
DROP TRIGGER IF EXISTS saker_sync_routine_capture_mark ON public.routine_exercises;
CREATE TRIGGER saker_sync_routine_capture_mark AFTER INSERT OR UPDATE OR DELETE ON public.routine_exercises
  FOR EACH ROW EXECUTE FUNCTION private.saker_sync_capture_mark();
DROP TRIGGER IF EXISTS saker_sync_routine_capture_mark ON public.routine_sets;
CREATE TRIGGER saker_sync_routine_capture_mark AFTER INSERT OR UPDATE OR DELETE ON public.routine_sets
  FOR EACH ROW EXECUTE FUNCTION private.saker_sync_capture_mark();

-- Bodies as in 20261027005530 / 20261027054823, plus the consume-and-skip
-- immediately before the capture call.
CREATE OR REPLACE FUNCTION private.saker_sync_workout_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
 -- Unchanged since its last capture in this transaction: the capture would
 -- rebuild an identical snapshot and write nothing.
 DELETE FROM private.sync_capture_pending
  WHERE transaction_id=pg_catalog.pg_current_xact_id() AND aggregate='workout' AND parent_id=parent;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM private.saker_sync_capture_workout(owner,identity,parent);
 RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_routine_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE data jsonb; parent bigint; owner uuid; identity uuid;
BEGIN
 data:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
 IF TG_TABLE_NAME='routines' THEN
  parent:=(data->>'id')::bigint;owner:=(data->>'user_id')::uuid;identity:=(data->>'sync_id')::uuid;
 ELSE
  parent:=CASE WHEN TG_TABLE_NAME='routine_exercises' THEN (data->>'routine_id')::bigint ELSE
   (SELECT routine_id FROM public.routine_exercises WHERE id=(data->>'routine_exercise_id')::bigint) END;
  SELECT user_id,sync_id INTO owner,identity FROM public.routines WHERE id=parent;
  IF NOT FOUND THEN RETURN NULL; END IF;
 END IF;
 -- Unchanged since its last capture in this transaction: the capture would
 -- rebuild an identical snapshot and write nothing.
 DELETE FROM private.sync_capture_pending
  WHERE transaction_id=pg_catalog.pg_current_xact_id() AND aggregate='routine' AND parent_id=parent;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM private.saker_sync_capture_routine(owner,identity,parent);
 RETURN NULL;
END;
$function$;

DO $postcheck$
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_trigger
       WHERE tgname IN ('saker_sync_workout_capture_mark', 'saker_sync_routine_capture_mark')
         AND NOT tgisinternal AND tgenabled = 'O' AND NOT tgdeferrable) <> 6 THEN
    RAISE EXCEPTION 'workout capture dedupe: mark triggers missing';
  END IF;
  IF has_function_privilege('authenticated', 'private.saker_sync_capture_mark()', 'EXECUTE')
     OR has_table_privilege('authenticated', 'private.sync_capture_pending', 'SELECT')
     OR has_table_privilege('service_role', 'private.sync_capture_pending', 'INSERT') THEN
    RAISE EXCEPTION 'workout capture dedupe: client access to internals';
  END IF;
END
$postcheck$;

COMMIT;
