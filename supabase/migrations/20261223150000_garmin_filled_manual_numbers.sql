-- Forward only: remember which numbers Garmin filled into an activity typed by hand.
--
-- Garmin fills only the blanks of a manual entry (distance, calories, average and highest heart
-- rate), and the row stays 'manual'. The Saker API leaves Garmin data out for every AI but Saker's
-- own (owner decision, December 20, 2026; Garmin developer agreement 15.11), and needs to know
-- which numbers of such a row to leave out.
--
-- What this adds
--   private.garmin_filled_numbers      one row per manual activity Garmin filled something into.
--   saker_semantic.garmin_filled_numbers(uuid, uuid[])
--                                      the API reads it, by the activity ids it returns.
--
-- A trigger records it, not the Garmin push function, so a later save that drops the Garmin id
-- from `summary` does not lose it. A number the person types into a blank after Garmin matched the
-- entry is counted as Garmin's: too little is shared, never too much.
--
-- Additive: no existing row or function changes. Until this is applied, a new Saker API leaves all
-- four numbers out of every manual activity it gives to another AI.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE private.garmin_filled_numbers (
  activity_id bigint PRIMARY KEY REFERENCES public.health_activities(id) ON DELETE CASCADE,
  fields text[] NOT NULL CHECK (fields <@ ARRAY['distance_m', 'calories', 'avg_hr', 'max_hr'])
);
ALTER TABLE private.garmin_filled_numbers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.garmin_filled_numbers FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.garmin_note_filled_numbers()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_fields text[] := pg_catalog.array_remove(ARRAY[
    CASE WHEN COALESCE(OLD.avg_hr, 0) <= 0 AND NEW.avg_hr > 0 THEN 'avg_hr' END,
    CASE WHEN COALESCE(OLD.calories, 0) <= 0 AND NEW.calories > 0 THEN 'calories' END,
    CASE WHEN COALESCE(OLD.distance_m, 0) <= 0 AND NEW.distance_m > 0 THEN 'distance_m' END,
    CASE WHEN COALESCE(OLD.max_hr, 0) <= 0 AND NEW.max_hr > 0 THEN 'max_hr' END], NULL);
BEGIN
  IF pg_catalog.cardinality(v_fields) > 0 THEN
    INSERT INTO private.garmin_filled_numbers AS g (activity_id, fields)
    VALUES (NEW.id, v_fields)
    ON CONFLICT (activity_id) DO UPDATE
       SET fields = ARRAY(SELECT DISTINCT pg_catalog.unnest(g.fields || EXCLUDED.fields) ORDER BY 1);
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION private.garmin_note_filled_numbers() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER garmin_note_filled_numbers
  AFTER UPDATE ON public.health_activities
  FOR EACH ROW WHEN (NEW.source = 'manual' AND NEW.summary ? 'garmin_activity_id')
  EXECUTE FUNCTION private.garmin_note_filled_numbers();

-- Entries Garmin matched before today: nobody recorded what was typed, so every number counts.
INSERT INTO private.garmin_filled_numbers (activity_id, fields)
SELECT a.id, f.fields
  FROM public.health_activities AS a
 CROSS JOIN LATERAL (SELECT pg_catalog.array_remove(ARRAY[
    CASE WHEN a.avg_hr > 0 THEN 'avg_hr' END,
    CASE WHEN a.calories > 0 THEN 'calories' END,
    CASE WHEN a.distance_m > 0 THEN 'distance_m' END,
    CASE WHEN a.max_hr > 0 THEN 'max_hr' END], NULL) AS fields) AS f
 WHERE a.source = 'manual' AND pg_catalog.cardinality(f.fields) > 0
   AND (a.summary ? 'garmin_activity_id'
     OR EXISTS (SELECT 1 FROM public.health_activity_streams AS s
                 WHERE s.activity_id = a.id AND s.source = 'garmin'));

CREATE FUNCTION saker_semantic.garmin_filled_numbers(p_user_id uuid, p_activity_ids uuid[])
RETURNS TABLE (id uuid, fields text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  PERFORM private.saker_garmin_require_api_role();
  IF p_activity_ids IS NULL OR pg_catalog.cardinality(p_activity_ids) > 100 THEN
    RAISE EXCEPTION 'Invalid activity list.' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT a.sync_id, g.fields
      FROM public.health_activities AS a
      JOIN private.garmin_filled_numbers AS g ON g.activity_id = a.id
     WHERE a.user_id = p_user_id AND a.sync_id = ANY (p_activity_ids);
END;
$function$;
REVOKE ALL ON FUNCTION saker_semantic.garmin_filled_numbers(uuid, uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION saker_semantic.garmin_filled_numbers(uuid, uuid[]) TO saker_semantic;

COMMIT;
