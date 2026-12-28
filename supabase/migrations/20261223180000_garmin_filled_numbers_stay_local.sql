-- Forward only: a typed activity that Garmin filled in stays Garmin data after it is edited.
--
-- 20261222150000 keeps such an activity off other servers by looking at summary.garmin_activity_id
-- and at attached Garmin samples. The app can save the activity again without that id, and an
-- activity with no samples then looked like an ordinary typed one, with Garmin's heart rate,
-- distance or calories still in it. 20261223150000 already remembers the filled numbers in
-- private.garmin_filled_numbers, which an edit does not clear, so this check now reads it too.
--
-- Needs 20261222150000 and 20261223150000. Replaces one private function, with the same arguments
-- and grants. Fewer things are shared with other servers, never more.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION private.saker_activity_has_garmin_data(
  p_source text, p_summary jsonb, p_activity_id bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  SELECT p_source IS NOT DISTINCT FROM 'garmin'
      OR coalesce(p_summary ? 'garmin_activity_id', false)
      OR EXISTS (SELECT 1 FROM public.health_activity_streams AS s
                  WHERE s.activity_id = p_activity_id AND s.source = 'garmin')
      OR EXISTS (SELECT 1 FROM private.garmin_filled_numbers AS g
                  WHERE g.activity_id = p_activity_id);
$function$;
REVOKE ALL ON FUNCTION private.saker_activity_has_garmin_data(text, jsonb, bigint)
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
