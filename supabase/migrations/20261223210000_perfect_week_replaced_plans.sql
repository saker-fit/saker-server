-- Forward only: sessions left over from a replaced plan no longer block the Perfect Plan Week badge.
--
-- Publishing a new plan switches the old one off but keeps its dated sessions, and nobody can tick
-- those off any more. They still counted as planned, so no week after a change of plan could be
-- perfect. An open session is now left out when its plan is switched off and another plan (the
-- active one, or one made later) had already started by that day. A session missed before the new
-- plan started still counts as missed.
--
-- This only leaves out open sessions and never a completed one, so a week that was perfect stays
-- perfect and the count can only go up. Earned badges are never removed.
--
-- One function, patched in place; the patch refuses to run unless it matches exactly. No table,
-- policy, grant or stored row changes. New values appear at each person's next progress update.
-- Needs 20261223130000.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $patch$
DECLARE
  -- A body pasted on Windows has CRLF line ends.
  _def CONSTANT text := replace(pg_get_functiondef('private.badge_v3_values(uuid,text)'::regprocedure), chr(13), '');
  _old CONSTANT text := E'             AND p.scheduled_date < date_trunc(''week'', v_today)::date\n           GROUP BY 1\n';
  _new CONSTANT text := E'             AND p.scheduled_date < date_trunc(''week'', v_today)::date\n'
    || E'             AND (coalesce(p.is_completed, false) OR NOT EXISTS (\n'
    || E'               SELECT 1 FROM public.training_programs AS old\n'
    || E'                 JOIN public.training_programs AS g ON g.user_id = old.user_id AND g.id <> old.id\n'
    || E'                WHERE old.id = p.program_id AND NOT old.is_active\n'
    || E'                  AND (g.is_active OR g.id > old.id)\n'
    || E'                  AND g.start_date <= p.scheduled_date))\n'
    || E'           GROUP BY 1\n';
BEGIN
  IF (length(_def) - length(replace(_def, _old, ''))) / length(_old) <> 1 THEN
    RAISE EXCEPTION 'perfect week: badge_v3_values is not the expected version';
  END IF;
  EXECUTE replace(_def, _old, _new);
END
$patch$;

COMMIT;
