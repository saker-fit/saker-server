-- Forward only: a large club's page always opens.
--
-- Load test of December 22, 2026 (docs/release/LOAD_TEST_2026-12-22.md): the
-- club page works out each sharing member's total for each challenge. A full
-- club (500 members) with a few challenges can pass the 8 second limit on its
-- first opening. The page then failed, the totals it had saved were lost with
-- it, and the next opening started over.
--
-- Now the page stops working out new totals before the limit, keeps what it
-- saved, and the next opening does the rest. Smaller clubs are unchanged, and
-- the person looking always gets their own total fresh.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION private.club_member_progress(p_user_id uuid, p_metric text, p_sport text, p_day_starts timestamp with time zone[], p_fresh boolean)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_from timestamptz := p_day_starts[1];
  v_to timestamptz := p_day_starts[pg_catalog.array_length(p_day_starts, 1)];
  v_value numeric;
  v_saved_at timestamptz;
  v_spent interval := pg_catalog.clock_timestamp() - pg_catalog.statement_timestamp();
BEGIN
  IF private.club_user_is_remote(p_user_id) THEN
    -- The middle of the month names it in every time zone.
    SELECT p.progress INTO v_value
      FROM saker_fed.remote_progress AS p
     WHERE p.shadow_user_id = p_user_id
       AND p.period_start = pg_catalog.date_trunc('month', p_day_starts[15] AT TIME ZONE 'UTC')::date
       AND p.metric = p_metric AND p.sport = coalesce(p_sport, '');
    RETURN coalesce(v_value, 0);
  END IF;
  IF NOT p_fresh THEN
    SELECT c.progress, c.computed_at INTO v_value, v_saved_at
      FROM private.club_progress_cache AS c
     WHERE c.user_id = p_user_id AND c.metric = p_metric AND c.sport = coalesce(p_sport, '')
       AND c.window_from = v_from AND c.window_to = v_to;
    -- A saved total is good for 10 minutes, and longer once this page has
    -- already spent 2 seconds. The next opening refreshes the rest.
    IF FOUND AND (v_saved_at > pg_catalog.now() - interval '10 minutes'
                  OR v_spent > interval '2 seconds') THEN
      RETURN v_value;
    END IF;
    -- Never worked out this month, and the page is close to its 8 second
    -- limit. Failing would throw away every total saved so far, so leave this
    -- one at 0, unsaved, for the next opening.
    IF NOT FOUND AND v_spent > interval '5 seconds' THEN
      RETURN 0;
    END IF;
  END IF;
  v_value := private.challenge_progress(p_user_id, p_metric, p_sport, p_day_starts);
  INSERT INTO private.club_progress_cache AS c (user_id, metric, sport, window_from, window_to, progress, computed_at)
  VALUES (p_user_id, p_metric, coalesce(p_sport, ''), v_from, v_to, v_value, pg_catalog.now())
  ON CONFLICT (user_id, metric, sport, window_from, window_to)
  DO UPDATE SET progress = excluded.progress, computed_at = excluded.computed_at;
  DELETE FROM private.club_progress_cache AS c
   WHERE c.user_id = p_user_id AND c.computed_at < pg_catalog.now() - interval '40 days';
  RETURN v_value;
END;
$function$;

COMMIT;
