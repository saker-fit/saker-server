-- Forward only: Event Passport "Find races" reads the server catalog.
--
-- Until now the upcoming-race list came only from the catalog bundled in the app
-- (assets/passport/events/events_<st>.json), so a race loaded into public.race_catalog
-- (scripts/collectibles/upsert_catalog.mjs) reached "Find races" only with a new app build.
-- public.search_race_catalog clamps to 50 results, and a busy California month has ~110
-- races, so browsing needs a paged read:
--
--   public.list_race_catalog(p_state, p_from, p_after_date, p_after_id, p_limit)
--     Published races of one state that still have a distance on or after p_from, ordered by
--     (date, id), keyset-paged after (p_after_date, p_after_id), limit clamped 1..500.
--     Same JSON race shape as search_race_catalog (private.saker_race_catalog_json).
--   public.race_catalog_state_counts(p_from)
--     {state: number of published races with a distance on or after p_from}, for the state
--     picker, so a newly imported state appears without an app build.
--
-- Both are read-only, SECURITY DEFINER with an empty search_path, and callable only by a
-- signed-in app user (authenticated), like search_race_catalog: anon gets nothing, so the
-- catalog cannot be scraped with the public key. No table, policy or data changes.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.list_race_catalog(
  p_state text,
  p_from date,
  p_after_date date DEFAULT NULL,
  p_after_id text DEFAULT NULL,
  p_limit integer DEFAULT 200
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_state text;
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 200), 1), 500);
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL OR COALESCE(current_setting('role', true), '') <> 'authenticated' THEN
    RAISE EXCEPTION 'Sign in to browse races.' USING ERRCODE = '42501';
  END IF;
  IF p_state IS NULL OR p_state !~ '^[A-Za-z]{2}$' THEN
    RAISE EXCEPTION 'State must be a two-letter code.' USING ERRCODE = '22023';
  END IF;
  IF p_from IS NULL THEN
    RAISE EXCEPTION 'A start date is required.' USING ERRCODE = '22023';
  END IF;
  IF (p_after_date IS NULL) <> (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'Page after both a date and an id, or neither.' USING ERRCODE = '22023';
  END IF;
  v_state := upper(p_state);

  SELECT COALESCE(jsonb_agg(private.saker_race_catalog_json(page.id) ORDER BY page.date, page.id),
                  '[]'::jsonb)
    INTO v_result
    FROM (
      SELECT r.id, r.date
        FROM public.race_catalog r
       WHERE r.is_published
         AND r.state = v_state
         -- r.date is the earliest distance; a multi-day race that started before p_from
         -- stays listed while a later distance is still ahead.
         AND r.date >= p_from - 14
         AND EXISTS (SELECT 1 FROM public.race_catalog_distances d
                      WHERE d.race_id = r.id AND d.date >= p_from)
         AND (p_after_date IS NULL OR (r.date, r.id) > (p_after_date, p_after_id))
       ORDER BY r.date, r.id
       LIMIT v_limit
    ) page;
  RETURN v_result;
END;
$function$;

CREATE FUNCTION public.race_catalog_state_counts(p_from date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL OR COALESCE(current_setting('role', true), '') <> 'authenticated' THEN
    RAISE EXCEPTION 'Sign in to browse races.' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL THEN
    RAISE EXCEPTION 'A start date is required.' USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(jsonb_object_agg(c.state, c.n), '{}'::jsonb)
    INTO v_result
    FROM (
      SELECT r.state, count(*) AS n
        FROM public.race_catalog r
       WHERE r.is_published
         AND r.date >= p_from - 14
         AND EXISTS (SELECT 1 FROM public.race_catalog_distances d
                      WHERE d.race_id = r.id AND d.date >= p_from)
       GROUP BY r.state
    ) c;
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.list_race_catalog(text, date, date, text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.race_catalog_state_counts(date)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_race_catalog(text, date, date, text, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.race_catalog_state_counts(date) TO authenticated;

COMMENT ON FUNCTION public.list_race_catalog(text, date, date, text, integer) IS
  'Event Passport "Find races": published race_catalog races of one state with a distance on or after p_from, ordered by (date, id), keyset-paged after (p_after_date, p_after_id), limit clamped 1..500. JSON array in the bundled catalog race shape. authenticated only.';
COMMENT ON FUNCTION public.race_catalog_state_counts(date) IS
  'Event Passport "Find races" state picker: {state: published races with a distance on or after p_from}. authenticated only.';

NOTIFY pgrst, 'reload schema';
COMMIT;
