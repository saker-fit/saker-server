-- Keep RunSignup listings off the public web page of a shared race link.
--
-- RunSignup lets Saker use its listings inside the app, not republish them. shared_event(id)
-- (20261222210000_shared_race_links.sql) also answers people without an account, for the page
-- https://saker.fit/event/<id>. For them a RunSignup race now gives NULL, like a race typed by
-- hand, and the page stays general. Signed-in people opening the link in the app still get the
-- race, so they can add it. Other sources and official events are unchanged.
--
-- Undo: re-create the function from 20261222210000 (CREATE OR REPLACE keeps the grants).
BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.shared_event(p_event_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT coalesce(
    (SELECT pg_catalog.jsonb_build_object(
              'schema_version', 1,
              'name', pg_catalog.btrim(o.name),
              'date', pg_catalog.to_char(o.date, 'YYYY-MM-DD'),
              'place', nullif(pg_catalog.btrim(o.location), ''),
              'url', CASE WHEN o.website_url ~ '^https?://' THEN o.website_url END,
              'source', 'official',
              'catalog_race', NULL)
       FROM public.event_instances AS i
       JOIN public.official_events AS o ON o.id = i.official_event_id
      WHERE i.id = p_event_id
        AND o.is_published
        AND o.status = 'active'),
    (SELECT pg_catalog.jsonb_build_object(
              'schema_version', 1,
              'name', pg_catalog.btrim(r.name),
              'date', pg_catalog.to_char(r.date, 'YYYY-MM-DD'),
              'place', pg_catalog.concat_ws(', ', nullif(pg_catalog.btrim(r.city), ''), r.state),
              'url', r.url,
              'source', r.source,
              'catalog_race', private.saker_race_catalog_json(r.id))
       FROM public.event_instances AS i
       JOIN public.user_event_participations AS p
         ON p.event_instance_id = i.id
        AND p.user_id = i.created_by_user_id
        AND p.deleted_at IS NULL
       JOIN public.race_catalog AS r
         ON r.id = p.metadata_payload -> 'collectible' ->> 'catalog_race_id'
        AND r.is_published
        AND (r.source <> 'runsignup' OR auth.uid() IS NOT NULL)
      WHERE i.id = p_event_id
      ORDER BY p.created_at DESC, p.id
      LIMIT 1)
  );
$function$;

COMMENT ON FUNCTION public.shared_event(uuid) IS
  'The published race behind a shared event link: name, date, place, listing source and link, plus '
  'the catalogue race for the app. Never the owner, a result or typed text; NULL when there is no '
  'published race, and for a RunSignup race when the caller has no account.';

COMMIT;

NOTIFY pgrst, 'reload schema';
