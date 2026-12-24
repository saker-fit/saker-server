-- Forward only: fixes public.admin_federation_servers() from
-- 20261221110000_admin_console.sql. Its "servers" list counted only
-- saker_fed.remote_people (stand-ins for people on other servers who follow
-- someone here or joined a club here), so a server that people here follow,
-- with nobody following back, was missing. Each row now gives both
-- directions:
--   {"origin": text,
--    "following": int,   -- people here who follow someone on that server
--                        -- (saker_fed.following joined to saker_fed.accounts)
--    "people": int}      -- people from that server known here (remote_people)
-- Top 50 by following + people. Same signature, so the service_role-only
-- grants from 20261221110000 stay as they are.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.admin_federation_servers()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF private.saker_caller_is_end_user() THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE = '42501';
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'enabled', coalesce((SELECT s.value FROM saker_fed.settings AS s WHERE s.key = 'enabled'), 'false') = 'true',
    'clubs_enabled', coalesce((SELECT s.value FROM saker_fed.settings AS s WHERE s.key = 'clubs_enabled'), 'false') = 'true',
    'blocked', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'origin', b.origin, 'created_at', b.created_at) ORDER BY b.created_at DESC)
        FROM saker_fed.blocked_origins AS b), '[]'::jsonb),
    'servers', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'origin', r.origin, 'following', r.following, 'people', r.people)
        ORDER BY r.following + r.people DESC, r.origin)
        FROM (SELECT o.origin,
                     coalesce(max(o.following), 0)::integer AS following,
                     coalesce(max(o.people), 0)::integer AS people
                FROM (SELECT a.origin, count(DISTINCT f.user_id) AS following, NULL::bigint AS people
                        FROM saker_fed.following AS f
                        JOIN saker_fed.accounts AS a ON a.id = f.account_id
                       GROUP BY a.origin
                      UNION ALL
                      SELECT p.origin, NULL::bigint, count(*)
                        FROM saker_fed.remote_people AS p
                       GROUP BY p.origin) AS o
               GROUP BY o.origin
               ORDER BY coalesce(max(o.following), 0) + coalesce(max(o.people), 0) DESC, o.origin
               LIMIT 50) AS r), '[]'::jsonb));
END;
$function$;

COMMENT ON FUNCTION public.admin_federation_servers() IS
  'saker.fit /ops: federation switches, blocked servers, and per server how many people here follow someone there and how many people from there are known here. service_role only.';

COMMIT;
