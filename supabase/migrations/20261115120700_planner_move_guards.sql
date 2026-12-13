-- Forward only (small database window, item 8): the shared planner move
-- checks who is writing and what is being moved.
--
-- private.saker_builder_move(p_user, p_ids, p_date) (20260928003345) is the
-- one move implementation behind:
--   * public.move_planned_workouts_to_date(bigint[], date), the app's legacy
--     RPC (SupabaseDataService._legacyMovePlannedWorkoutsToDate), which
--     passes auth.uid();
--   * the planner sync grammar's move_planned_workouts command
--     (private.saker_planner_write_commands, 20261107120050), reached by a
--     device push and by Connect AI / Assistant change sets;
--   * the Builder 'move' action (private.saker_builder_write, 20261107120001),
--     reached by private.saker_builder_plan.
-- Until now it checked only that every id belongs to p_user.
--
-- Changes (body only; owner, ACL, SECURITY DEFINER and search_path '' are
-- unchanged, and nothing else about the move changes):
--   1. private.saker_write_authorized(p_user), the check that
--      private.swap_planned_workouts_for_user and
--      private.complete_planned_workout_for_user already make: the caller is
--      p_user (auth.uid()) or runs inside p_user's reviewed change context
--      (private.ai_change_context; every change-set and Builder-review path
--      opens one before it writes or probes). Otherwise 42501
--      'Not authorized.'.
--   2. The rows are locked (FOR UPDATE, id order), then any row that is
--      completed (is_completed), skipped (is_skipped) or not current
--      (is_current = false) refuses the whole move with SQLSTATE 55000 and
--      exactly 'Only a current planned workout that is not completed or
--      skipped can be moved.' (the website matches this text).
--
-- Recurring rows (scheduled_date IS NULL, day_of_week set) stay movable: the
-- app relies on it. Both move sheets on the dashboard
-- (_MoveToRestDaySheetState and the day-options sheet in
-- lib/screens/dashboard_screen.dart) offer recurring workouts and tell the
-- user "Recurring workouts will only be moved for this week. They'll return
-- to their normal day next week.", and the local planner repository moves
-- them by setting scheduled_date. So 'Recurring planned workouts cannot be
-- moved to a date.' is NOT raised here.
--
-- The a_saker_account_write_barrier trigger on public.planned_workouts
-- (20261107120001) already refuses role authenticated when the account is
-- gone, its deletion is in progress, failed or completed, the JWT is a
-- delegated one, or (gateway requests) the Auth session no longer exists. It
-- does not look at social suspension (social_account_moderation) or an Auth
-- ban, and it does not apply to the definer change-set path (that path's
-- private.saker_change_lock calls private.saker_sync_lock_account, which
-- refuses deleted and deleting accounts).
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION private.saker_builder_move(p_user uuid, p_ids bigint[], p_date date)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF p_user IS NULL OR p_date IS NULL OR coalesce(cardinality(p_ids), 0) = 0 THEN
    RAISE EXCEPTION 'Invalid planner move.' USING ERRCODE = '42501';
  END IF;
  IF NOT private.saker_write_authorized(p_user) THEN
    RAISE EXCEPTION 'Not authorized.' USING ERRCODE = '42501';
  END IF;

  PERFORM 1
     FROM public.planned_workouts AS w
    WHERE w.user_id = p_user AND w.id = ANY(p_ids)
    ORDER BY w.id
      FOR UPDATE;

  IF (SELECT count(*) FROM public.planned_workouts AS w
       WHERE w.user_id = p_user AND w.id = ANY(p_ids)) <> cardinality(p_ids) THEN
    RAISE EXCEPTION 'Invalid planner move.' USING ERRCODE = '42501';
  END IF;

  IF EXISTS (SELECT 1 FROM public.planned_workouts AS w
              WHERE w.user_id = p_user AND w.id = ANY(p_ids)
                AND (w.is_completed OR w.is_skipped OR NOT w.is_current)) THEN
    RAISE EXCEPTION 'Only a current planned workout that is not completed or skipped can be moved.'
      USING ERRCODE = '55000';
  END IF;

  UPDATE public.planned_workouts
     SET scheduled_date = p_date, updated_at = now()
   WHERE user_id = p_user AND id = ANY(p_ids);
END;
$function$;

DO $postcheck$
BEGIN
  IF has_function_privilege('authenticated', 'private.saker_builder_move(uuid,bigint[],date)', 'EXECUTE')
     OR has_function_privilege('service_role', 'private.saker_builder_move(uuid,bigint[],date)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.move_planned_workouts_to_date(bigint[],date)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.move_planned_workouts_to_date(bigint[],date)', 'EXECUTE')
     OR NOT (SELECT prosecdef FROM pg_catalog.pg_proc
              WHERE oid = 'private.saker_builder_move(uuid,bigint[],date)'::regprocedure) THEN
    RAISE EXCEPTION 'planner move ACL or security mode changed';
  END IF;
END
$postcheck$;

COMMIT;
