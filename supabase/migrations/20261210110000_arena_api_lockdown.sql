-- Arena is not part of the launch: keep it out of ordinary users' reach through the API too.
--
-- The website hides /arena unless NEXT_PUBLIC_SAKER_ARENA_ENABLED=true and the app has no Arena
-- screens, but until now any signed-in account could still call the Arena RPCs over PostgREST
-- (create_arena_room, create_arena_event, join_arena_room_by_code, list_joinable_arena_rooms,
-- list_saker_arena_friends, ...) and insert or update rows in arena_rooms,
-- arena_room_participants, arena_session_summaries and arena_event_entries. That is an
-- unmoderated, unreviewed surface (room names and display names other users could see).
--
-- This migration takes the write and action surface away from anon and authenticated:
--   1. EXECUTE on every public.*arena* function is revoked from PUBLIC, anon and authenticated,
--      except the read-only row predicates that the SELECT policies call (arena_can_* and
--      arena_is_*). Those answer only for the caller and must stay executable, or the SELECT
--      policies would fail with "permission denied for function".
--   2. INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES and TRIGGER on every public.arena_* table are
--      revoked from PUBLIC, anon and authenticated. SELECT stays, still filtered by the
--      existing owner/participant policies, so a user can keep reading their own historic rows
--      (the website performance page reads arena_session_summaries and arena_event_results).
--   3. arena_rooms and arena_room_participants leave the supabase_realtime publication.
--
-- Nothing is deleted. service_role, postgres and SECURITY DEFINER functions (account deletion,
-- data export, the /ops Arena admin page) are unaffected. To bring Arena back later, a new
-- migration grants the functions and table writes again after Arena has its own security review.

BEGIN;

DO $lockdown$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
      FROM pg_catalog.pg_proc AS p
      JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname LIKE '%arena%'
       AND p.prokind = 'f'
       AND p.proname NOT LIKE 'arena\_can\_%'
       AND p.proname NOT LIKE 'arena\_is\_%'
  LOOP
    EXECUTE pg_catalog.format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
  END LOOP;

  FOR r IN
    SELECT c.oid::regclass AS rel
      FROM pg_catalog.pg_class AS c
      JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind IN ('r', 'p')
       AND c.relname LIKE 'arena\_%'
  LOOP
    EXECUTE pg_catalog.format(
      'REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE %s FROM PUBLIC, anon, authenticated',
      r.rel);
  END LOOP;

  FOR r IN
    SELECT pt.schemaname, pt.tablename
      FROM pg_catalog.pg_publication_tables AS pt
     WHERE pt.pubname = 'supabase_realtime'
       AND pt.schemaname = 'public'
       AND pt.tablename IN ('arena_rooms', 'arena_room_participants')
  LOOP
    EXECUTE pg_catalog.format('ALTER PUBLICATION supabase_realtime DROP TABLE %I.%I',
                              r.schemaname, r.tablename);
  END LOOP;
END
$lockdown$;

COMMIT;
