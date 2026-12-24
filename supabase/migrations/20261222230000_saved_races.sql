-- Forward only: back up a person's saved races to their account.
--
-- Until now the races someone saved in Event Passport lived only on the
-- phone, so a new phone, a reinstall or signing out lost them.
--
--   public.saved_races                 one row per saved race, readable by its owner
--   public.sync_saved_races(jsonb)     applies the caller's changes and returns their list
--
-- The app writes only through the function, which checks sizes and caps the
-- list. `race` is the app's own copy of the race for showing it offline; no
-- server code trusts it. Rows go with the account (ON DELETE CASCADE).
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE public.saved_races (
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  race_id text NOT NULL,
  distance_ids text[] NOT NULL DEFAULT '{}',
  race jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT saved_races_pkey PRIMARY KEY (user_id, race_id),
  CONSTRAINT saved_races_race_id_check CHECK (char_length(race_id) BETWEEN 1 AND 200),
  CONSTRAINT saved_races_distances_check CHECK (cardinality(distance_ids) <= 3),
  CONSTRAINT saved_races_race_check CHECK (
    race IS NULL OR (jsonb_typeof(race) = 'object' AND pg_column_size(race) <= 32768))
);

COMMENT ON TABLE public.saved_races IS
  'Races a person saved in Event Passport, with the distances they picked. Private to the owner; written only by sync_saved_races.';

ALTER TABLE public.saved_races ENABLE ROW LEVEL SECURITY;
CREATE POLICY saved_races_select_own ON public.saved_races
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
REVOKE ALL ON TABLE public.saved_races FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.saved_races TO authenticated;
GRANT ALL ON TABLE public.saved_races TO service_role;

-- p_changes: [{"race_id", "distance_ids", "race"?} | {"race_id", "removed": true}],
-- at most 200. Returns every saved race of the caller after the changes.
CREATE FUNCTION public.sync_saved_races(p_changes jsonb DEFAULT '[]'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _caller constant uuid := auth.uid();
  _change jsonb;
  _id text;
  _picks text[];
  _race jsonb;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  IF p_changes IS NULL OR jsonb_typeof(p_changes) <> 'array'
     OR jsonb_array_length(p_changes) > 200 THEN
    RAISE EXCEPTION 'Invalid changes' USING ERRCODE = '22023';
  END IF;

  -- Two phones of one account take turns, so the cap below holds.
  IF jsonb_array_length(p_changes) > 0 THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('saved_races:' || _caller::text, 0));
  END IF;

  FOR _change IN SELECT value FROM jsonb_array_elements(p_changes) LOOP
    _id := _change ->> 'race_id';
    IF _id IS NULL OR char_length(_id) NOT BETWEEN 1 AND 200 THEN
      RAISE EXCEPTION 'Invalid race id' USING ERRCODE = '22023';
    END IF;

    IF _change -> 'removed' = 'true'::jsonb THEN
      DELETE FROM public.saved_races AS s
       WHERE s.user_id = _caller AND s.race_id = _id;
      CONTINUE;
    END IF;

    SELECT COALESCE(array_agg(d.value #>> '{}' ORDER BY d.n), '{}')
      INTO _picks
      FROM jsonb_array_elements(
             CASE WHEN jsonb_typeof(_change -> 'distance_ids') = 'array'
                  THEN _change -> 'distance_ids' ELSE '[]'::jsonb END
           ) WITH ORDINALITY AS d(value, n)
     WHERE jsonb_typeof(d.value) = 'string';
    IF cardinality(_picks) > 3
       OR EXISTS (SELECT 1 FROM unnest(_picks) AS p
                   WHERE char_length(p) NOT BETWEEN 1 AND 200) THEN
      RAISE EXCEPTION 'Invalid distances' USING ERRCODE = '22023';
    END IF;
    -- A copy that is too big is left out rather than refusing the race.
    _race := CASE WHEN jsonb_typeof(_change -> 'race') = 'object'
                   AND octet_length((_change -> 'race')::text) <= 16384
                  THEN _change -> 'race' END;

    INSERT INTO public.saved_races AS s (user_id, race_id, distance_ids, race)
    VALUES (_caller, _id, _picks, _race)
    ON CONFLICT (user_id, race_id) DO UPDATE
       SET distance_ids = EXCLUDED.distance_ids,
           race = COALESCE(EXCLUDED.race, s.race),
           updated_at = now();
  END LOOP;

  IF jsonb_array_length(p_changes) > 0
     AND (SELECT count(*) FROM public.saved_races AS s WHERE s.user_id = _caller) > 1000 THEN
    RAISE EXCEPTION 'Too many saved races' USING ERRCODE = '54000';
  END IF;

  RETURN (
    SELECT COALESCE(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
             'race_id', s.race_id,
             'distance_ids', to_jsonb(s.distance_ids),
             'race', s.race)) ORDER BY s.race_id), '[]'::jsonb)
      FROM public.saved_races AS s
     WHERE s.user_id = _caller);
END;
$function$;

REVOKE ALL ON FUNCTION public.sync_saved_races(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_saved_races(jsonb) TO authenticated, service_role;
COMMENT ON FUNCTION public.sync_saved_races(jsonb) IS
  'Applies the caller''s saved-race changes (at most 200) and returns all of their saved races.';

COMMIT;

NOTIFY pgrst, 'reload schema';
