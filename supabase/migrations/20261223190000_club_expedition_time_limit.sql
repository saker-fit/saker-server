-- Forward only: a large club's expedition always opens.
--
-- 20261223070000 worked out every sharing member's distance in one statement. The first opening of
-- a club with a few hundred sharing members could pass the 8 second limit; everything it had worked
-- out was then lost with it, so the expedition never opened. 20261223120200 fixed the same problem
-- on the club page.
--
-- Now the figures are worked out one member at a time, the person looking first, then members
-- without any figure, then the oldest. After 4 seconds the rest waits for the next opening, and what
-- was worked out is kept. An expedition is not declared finished while a member has no figure yet:
-- the medal goes to everyone who added distance. Smaller clubs see no change.
--
-- Needs 20261223070000.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION private.club_expedition_refresh(public.club_expeditions, uuid);

-- Answers whether every member's months have been worked out at least once.
CREATE FUNCTION private.club_expedition_refresh(
  p_expedition public.club_expeditions, p_caller uuid, p_budget interval DEFAULT interval '4 seconds')
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_due record;
BEGIN
  FOR v_due IN
    SELECT w.user_id, w.period_start, w.from_at, w.to_at, c.user_id IS NULL AS missing
      FROM (
        SELECT m.user_id, g.month::date AS period_start,
               greatest(g.month AT TIME ZONE 'UTC', p_expedition.started_at, m.joined_at) AS from_at,
               (g.month + interval '1 month') AT TIME ZONE 'UTC' AS to_at
          FROM public.club_members AS m
         CROSS JOIN LATERAL pg_catalog.generate_series(
                 pg_catalog.date_trunc('month', greatest(p_expedition.started_at, m.joined_at) AT TIME ZONE 'UTC'),
                 pg_catalog.date_trunc('month', pg_catalog.now() AT TIME ZONE 'UTC'),
                 interval '1 month') AS g(month)
         WHERE m.club_id = p_expedition.club_id
           AND m.share_activity
           AND NOT private.club_user_is_remote(m.user_id)
      ) AS w
      LEFT JOIN private.club_expedition_months AS c
        ON c.expedition_id = p_expedition.id AND c.user_id = w.user_id
       AND c.period_start = w.period_start AND c.sport = ''
     WHERE c.user_id IS NULL
        OR (c.computed_at < w.to_at + interval '7 days'
            AND (c.computed_at < pg_catalog.now() - interval '10 minutes' OR w.user_id = p_caller))
     ORDER BY (w.user_id = p_caller) DESC, c.computed_at NULLS FIRST, w.user_id, w.period_start
  LOOP
    IF pg_catalog.clock_timestamp() - pg_catalog.statement_timestamp() > p_budget
       AND v_due.user_id <> p_caller THEN
      -- Members without a figure come before the older figures.
      RETURN NOT v_due.missing;
    END IF;
    INSERT INTO private.club_expedition_months AS x
      (expedition_id, user_id, period_start, sport, distance_m, distance_without_garmin_m, computed_at)
    VALUES (p_expedition.id, v_due.user_id, v_due.period_start, '',
            (SELECT coalesce(sum(r.distance_m), 0)
               FROM private.challenge_activity_rows(v_due.user_id, v_due.from_at, v_due.to_at) AS r
              WHERE r.plausible AND r.sport = ANY (p_expedition.sports)),
            (SELECT coalesce(sum(r.distance_m), 0)
               FROM private.challenge_activity_rows_without_garmin(v_due.user_id, v_due.from_at, v_due.to_at) AS r
              WHERE r.plausible AND r.sport = ANY (p_expedition.sports)),
            pg_catalog.now())
    ON CONFLICT (expedition_id, user_id, period_start, sport)
    DO UPDATE SET distance_m = excluded.distance_m,
                  distance_without_garmin_m = excluded.distance_without_garmin_m,
                  computed_at = excluded.computed_at;
  END LOOP;
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION private.club_expedition_refresh(public.club_expeditions, uuid, interval)
  FROM PUBLIC, anon, authenticated, service_role;

DO $patch$
DECLARE
  _fn CONSTANT regprocedure := 'public.get_club_expedition(uuid)'::regprocedure;
  -- A body pasted on Windows has CRLF line ends.
  _def text := pg_catalog.replace(pg_catalog.pg_get_functiondef(_fn), pg_catalog.chr(13), '');
  _old CONSTANT text := 'PERFORM private.club_expedition_refresh(v_expedition, v_caller);
    IF (SELECT';
  -- Two steps: one expression would add up the figures as they were before the refresh.
  _new CONSTANT text := 'v_complete := private.club_expedition_refresh(v_expedition, v_caller);
    IF v_complete AND (SELECT';
  _declared CONSTANT text := 'v_answer jsonb := NULL;';
BEGIN
  IF (length(_def) - length(replace(_def, _old, ''))) / length(_old) <> 1
     OR (length(_def) - length(replace(_def, _declared, ''))) / length(_declared) <> 1 THEN
    RAISE EXCEPTION 'club expedition time limit: get_club_expedition is not the expected version';
  END IF;
  EXECUTE replace(replace(_def, _old, _new), _declared, _declared || E'\n  v_complete boolean;');
END
$patch$;

COMMIT;
