-- Forward only: two fixes from the Codex review of pull request 184.
--
-- 1. public.create_user_race: the "duplicate of an existing user race" answer now carries the
--    matched race's sport_key, distance_m and medal_key. The app used to build the medal key from
--    the distance the user typed; when it differed from the matched race (a 10K typed against an
--    existing 5K) the key named a distance the race does not have, and request_medal refused it
--    as unknown forever. Older apps ignore the extra keys.
-- 2. public.search_race_catalog: equal-ranked matches are ordered newest first before the
--    50-row limit. Its only app caller is "Search past races", which showed the oldest 50 races
--    of a window with more than 50 (the default last-year view with no query).
--
-- Both bodies are the applied 20261123100000 bodies (production prosrc md5 verified equal on
-- 2026-12-03) with only the edits marked in comments. CREATE OR REPLACE keeps the signatures,
-- grants (authenticated only) and SECURITY DEFINER with an empty search_path.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.create_user_race(
  p_name text,
  p_date date,
  p_place_id text,
  p_distance_m numeric,
  p_sport_key text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_name text;
  v_norm text;
  v_place public.race_places%ROWTYPE;
  v_distance integer;
  v_match public.event_instances%ROWTYPE;
  v_race_id text;
  v_other uuid;
  v_id uuid;
BEGIN
  IF v_uid IS NULL OR COALESCE(current_setting('role', true), '') <> 'authenticated' THEN
    RAISE EXCEPTION 'Sign in to add a race.' USING ERRCODE = '42501';
  END IF;

  v_name := regexp_replace(btrim(COALESCE(p_name, '')), '\s+', ' ', 'g');
  IF char_length(v_name) NOT BETWEEN 3 AND 120 THEN
    RAISE EXCEPTION 'Race name must be 3 to 120 characters.' USING ERRCODE = '22023';
  END IF;
  v_norm := private.saker_race_name_normalize(v_name);
  IF char_length(v_norm) < 3 THEN
    RAISE EXCEPTION 'Race name must contain letters or numbers.' USING ERRCODE = '22023';
  END IF;
  IF p_date IS NULL OR p_date < DATE '2000-01-01' OR p_date > CURRENT_DATE + 730 THEN
    RAISE EXCEPTION 'Race date must be between 2000 and two years from today.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_place FROM public.race_places pl WHERE pl.id = p_place_id AND pl.is_active;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pick the town from the list.' USING ERRCODE = '22023';
  END IF;
  IF p_distance_m IS NULL OR p_distance_m < 100 OR p_distance_m > 999999 THEN
    RAISE EXCEPTION 'Distance must be 100 m to 999 km.' USING ERRCODE = '22023';
  END IF;
  v_distance := round(p_distance_m)::integer;
  IF p_sport_key IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.sport_types st WHERE st.key = p_sport_key AND st.is_active) THEN
    RAISE EXCEPTION 'Unknown sport.' USING ERRCODE = '22023';
  END IF;

  -- 10 per day, duplicate probes included (PT429, rolls back with the call).
  PERFORM private.saker_take_social_rate_token(v_uid, 'race_add');

  -- An approved user race, or the caller's own pending one, at this place and date.
  SELECT ei.* INTO v_match
    FROM public.event_instances ei
   WHERE ei.place_id = v_place.id
     AND ei.date = p_date
     AND ei.duplicate_of_event_instance_id IS NULL
     AND (ei.approval_status = 'approved'
          OR (ei.approval_status = 'pending' AND ei.created_by_user_id = v_uid))
     AND public.similarity(private.saker_race_name_normalize(ei.name), v_norm) > 0.5
   ORDER BY public.similarity(private.saker_race_name_normalize(ei.name), v_norm) DESC,
            (ei.approval_status = 'approved') DESC, ei.created_at, ei.id
   LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'result', 'duplicate',
      'match', 'event_instance',
      'event_instance_id', v_match.id,
      'approval_status', v_match.approval_status,
      'name', v_match.name,
      'date', to_char(v_match.date, 'YYYY-MM-DD'),
      -- The matched race's own distance and sport: its medal key is uei-<id>-<its metres>,
      -- whatever distance the caller typed (saker_medal_source checks the metres).
      'sport_key', v_match.sport_key,
      'distance_m', round(v_match.canonical_distance_meters)::integer,
      'medal_key', CASE WHEN v_match.canonical_distance_meters IS NOT NULL
                        THEN 'uei-' || v_match.id::text || '-'
                             || round(v_match.canonical_distance_meters)::integer::text END);
  END IF;

  -- A published catalog race in the same town on that day.
  SELECT r.id INTO v_race_id
    FROM public.race_catalog r
   WHERE r.is_published
     AND r.state = v_place.state
     AND lower(r.city) = lower(v_place.city)
     AND (r.date = p_date OR EXISTS (
           SELECT 1 FROM public.race_catalog_distances d WHERE d.race_id = r.id AND d.date = p_date))
     AND public.similarity(r.name_search, v_norm) > 0.5
   ORDER BY public.similarity(r.name_search, v_norm) DESC, r.id
   LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'result', 'duplicate',
      'match', 'race_catalog',
      'race_id', v_race_id,
      'race', private.saker_race_catalog_json(v_race_id));
  END IF;

  -- Surface the existing 3-per-hour event_instances limit as PT429 instead of a plain error.
  IF (SELECT count(*) FROM public.event_instances ei
       WHERE ei.created_by_user_id = v_uid AND ei.created_at > now() - interval '1 hour') >= 3 THEN
    RAISE EXCEPTION USING
      ERRCODE = 'PT429',
      MESSAGE = 'Too many requests. Try again shortly.',
      DETAIL = 'saker_social_rate_limit:race_add';
  END IF;

  -- Another user's pending entry for the same race: link it for the owner's review. Nothing
  -- about it is returned.
  SELECT ei.id INTO v_other
    FROM public.event_instances ei
   WHERE ei.place_id = v_place.id
     AND ei.date = p_date
     AND ei.approval_status = 'pending'
     AND ei.duplicate_of_event_instance_id IS NULL
     AND ei.created_by_user_id <> v_uid
     AND public.similarity(private.saker_race_name_normalize(ei.name), v_norm) > 0.5
   ORDER BY ei.created_at, ei.id
   LIMIT 1;

  -- created_by_user_id comes from its auth.uid() default (and event_instance_rate_limit);
  -- approval_status is forced to 'pending' by the guard trigger.
  INSERT INTO public.event_instances (
    name, date, sport_key, location_string, canonical_distance_meters, place_id,
    timezone_name, duplicate_of_event_instance_id)
  VALUES (
    v_name, p_date, p_sport_key, v_place.city || ', ' || v_place.state, v_distance, v_place.id,
    v_place.timezone, v_other)
  RETURNING id INTO v_id;

  RETURN jsonb_build_object(
    'result', 'created',
    'event_instance_id', v_id,
    'approval_status', 'pending',
    'medal_key', 'uei-' || v_id::text || '-' || v_distance::text);
END;
$function$;

CREATE OR REPLACE FUNCTION public.search_race_catalog(
  p_q text,
  p_state text DEFAULT NULL,
  p_from date DEFAULT NULL,
  p_to date DEFAULT NULL,
  p_limit integer DEFAULT 25
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_query text;
  v_state text;
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 25), 1), 50);
  v_patterns text[];
  v_result jsonb;
BEGIN
  -- Explicit caller validation (AGENTS.md): only a signed-in app user, never anon.
  IF auth.uid() IS NULL OR COALESCE(current_setting('role', true), '') <> 'authenticated' THEN
    RAISE EXCEPTION 'Sign in to search races.' USING ERRCODE = '42501';
  END IF;
  IF p_q IS NOT NULL AND char_length(p_q) > 200 THEN
    RAISE EXCEPTION 'Race search must be at most 200 characters.' USING ERRCODE = '22023';
  END IF;
  v_query := NULLIF(private.saker_race_name_normalize(COALESCE(p_q, '')), '');
  IF v_query IS NOT NULL AND char_length(v_query) < 2 THEN
    RAISE EXCEPTION 'Race search must be at least 2 characters.' USING ERRCODE = '22023';
  END IF;
  IF p_state IS NOT NULL AND p_state !~ '^[A-Za-z]{2}$' THEN
    RAISE EXCEPTION 'State must be a two-letter code.' USING ERRCODE = '22023';
  END IF;
  v_state := upper(p_state);
  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_from > p_to THEN
    RAISE EXCEPTION 'The start date must not be after the end date.' USING ERRCODE = '22023';
  END IF;
  IF v_query IS NULL AND v_state IS NULL AND p_from IS NULL AND p_to IS NULL THEN
    RAISE EXCEPTION 'Enter a race name, or pick a state or dates.' USING ERRCODE = '22023';
  END IF;

  IF v_query IS NOT NULL THEN
    SELECT array_agg(DISTINCT '%' || CASE WHEN char_length(word) >= 4 AND word LIKE '%s'
                                          THEN left(word, -1) ELSE word END || '%')
      INTO v_patterns
      FROM (SELECT word FROM unnest(string_to_array(v_query, ' ')) AS word LIMIT 8) words;
  END IF;

  SELECT COALESCE(jsonb_agg(private.saker_race_catalog_json(m.id) ORDER BY m.ord), '[]'::jsonb)
    INTO v_result
    FROM (
      SELECT r.id,
             row_number() OVER (ORDER BY
               (SELECT count(*) FROM unnest(v_patterns) AS pattern
                 WHERE (r.name_search || ' ' || COALESCE(private.saker_race_name_normalize(r.city), ''))
                       LIKE pattern) DESC,
               (v_query IS NOT NULL AND r.name_search LIKE v_query || '%') DESC,
               CASE WHEN v_query IS NULL THEN 0
                    ELSE public.word_similarity(v_query, r.name_search) END DESC,
               -- Newest first among equal matches, before the limit: past-race browsing
               -- (the app's only caller) shows the latest races, not the oldest 50.
               r.date DESC,
               r.name,
               r.id) AS ord
        FROM public.race_catalog r
       WHERE r.is_published
         AND (v_state IS NULL OR r.state = v_state)
         AND (p_from IS NULL OR r.date >= p_from)
         AND (p_to IS NULL OR r.date <= p_to)
         AND (v_query IS NULL
              OR r.name_search LIKE ANY (v_patterns)
              OR v_query OPERATOR(public.<%) r.name_search)
       ORDER BY ord
       LIMIT v_limit
    ) m;
  RETURN v_result;
END;
$function$;

COMMENT ON FUNCTION public.search_race_catalog(text, text, date, date, integer) IS
  'Event Passport: search published race_catalog rows (query <= 200 chars, limit clamped 1..50, optional state and date range), equal matches newest first. Returns a JSON array of races in the bundled catalog race shape. authenticated only.';
COMMENT ON FUNCTION public.create_user_race(text, date, text, numeric, text) IS
  'Event Passport "Can''t find it?": validates, detects duplicates (same date and place, similarity > 0.5 against approved user races, the caller''s pending races and race_catalog), else inserts a pending event_instances row. Returns {result: created|duplicate, ...}; a user-race duplicate carries its own sport_key, distance_m and medal_key. 10 calls/day (PT429).';

NOTIFY pgrst, 'reload schema';
COMMIT;
