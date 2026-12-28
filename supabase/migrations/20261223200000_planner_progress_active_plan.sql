-- Forward only: a plan that was switched off no longer counts as missed sessions.
--
-- Publishing a new plan switches the old one off but keeps its dated sessions. The app's calendar
-- shows only the active plan and one-off sessions; these two functions still read every plan:
--
-- 1. get_planner_progress counted the open sessions of every older plan, so Home said
--    "26 sessions behind" in the first week of a new plan. Its 7 and 28 day counts now cover the
--    active plan and one-off sessions. The streak still keeps days completed on an older plan, and
--    a day missed on an older plan breaks it only from before the active plan began.
-- 2. personal_summary (personal access keys, Home Assistant) could name a session of an older plan
--    as the next one.
--
-- Functions only, patched in place; the patch refuses to run unless it matches exactly. No table,
-- policy, grant or stored row changes. Needs 20261223110000 and 20261223130000.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $patch$
DECLARE
  _p record;
  _def text;
  _found integer;
BEGIN
  FOR _p IN
    SELECT * FROM (VALUES
      (1, 'public.get_planner_progress(integer,integer)', 2,
       E'AND COALESCE(is_current, true)\n      AND (\n',
       E'AND COALESCE(is_current, true)\n'
       || E'      AND (program_id IS NULL OR program_id IN (\n'
       || E'        SELECT id FROM training_programs WHERE user_id = v_uid AND is_active = true\n'
       || E'      ))\n      AND (\n'),
      (2, 'public.get_planner_progress(integer,integer)', 1,
       E'AND COALESCE(is_current, true)\n                  AND scheduled_date',
       E'AND COALESCE(is_current, true)\n'
       || E'                  AND (program_id IS NULL OR EXISTS (\n'
       || E'                    SELECT 1 FROM training_programs AS active\n'
       || E'                    WHERE active.user_id = v_uid AND active.is_active = true\n'
       || E'                      AND (active.id = planned_workouts.program_id\n'
       || E'                           OR planned_workouts.scheduled_date < active.start_date)\n'
       || E'                  ))\n'
       || E'                  AND scheduled_date'),
      (3, 'private.personal_summary(uuid)', 1,
       E'AND pw.is_current\n     AND NOT pw.is_completed',
       E'AND pw.is_current\n'
       || E'     AND (pw.program_id IS NULL OR EXISTS (\n'
       || E'       SELECT 1 FROM public.training_programs AS g\n'
       || E'        WHERE g.id = pw.program_id AND g.user_id = p_user AND g.is_active))\n'
       || E'     AND NOT pw.is_completed')
    ) AS v(n, fn, times, old_text, new_text)
    ORDER BY n
  LOOP
    -- A body pasted on Windows has CRLF line ends.
    _def := replace(pg_get_functiondef(_p.fn::regprocedure), chr(13), '');
    _found := (length(_def) - length(replace(_def, _p.old_text, ''))) / length(_p.old_text);
    IF _found <> _p.times THEN
      RAISE EXCEPTION 'active plan progress: change % expected % matches in %, found %',
        _p.n, _p.times, _p.fn, _found;
    END IF;
    EXECUTE replace(_def, _p.old_text, _p.new_text);
  END LOOP;
END
$patch$;

COMMIT;
