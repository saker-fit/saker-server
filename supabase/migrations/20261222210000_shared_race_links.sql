-- What a shared race link may show (https://saker.fit/event/<event instance id>).
--
-- The link names the sharer's own event_instances row, which only its owner can read, so the web
-- page could show nothing and a friend who opened the link in the app got "Event not found".
-- shared_event(id) answers with the public race that row stands for:
--   1. an instance linked to a published official event, or
--   2. an instance whose owner logged it from the race catalogue (the live participation carries
--      metadata_payload.collectible.catalog_race_id) and that race is still published.
--
-- Everything returned comes from official_events or race_catalog, the listings Saker publishes.
-- It never returns the owner, their result, notes, photo or any text they typed. A race someone
-- added by hand, a deleted entry, an unpublished race and an unknown id all give NULL, so a caller
-- cannot tell them apart. Lookup is by the random id alone: nothing lists or searches.
--
-- anon may call it because a link is opened by people without an account. Undo: drop the function.
BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.shared_event(p_event_id uuid)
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
      WHERE i.id = p_event_id
      ORDER BY p.created_at DESC, p.id
      LIMIT 1)
  );
$function$;

COMMENT ON FUNCTION public.shared_event(uuid) IS
  'The published race behind a shared event link: name, date, place, listing source and link, plus '
  'the catalogue race for the app. Never the owner, a result or typed text; NULL when there is no '
  'published race. Callable without an account.';

REVOKE ALL ON FUNCTION public.shared_event(uuid) FROM PUBLIC, service_role;
GRANT EXECUTE ON FUNCTION public.shared_event(uuid) TO anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
