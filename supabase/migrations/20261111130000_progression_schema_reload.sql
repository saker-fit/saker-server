-- Progression: ask PostgREST to reload its schema cache.
--
-- The four progression migrations (20261111120000 .. 20261111120300) create
-- the contract RPCs but, unlike the repository convention, do not end with
-- this notify. They are applied, so they are not edited; this forward
-- migration carries the notify instead. It changes no schema, data or
-- privileges and is safe to run any number of times.
--
-- Production evidence (2026-11-11): the pgrst_ddl_watch event trigger was
-- enabled, and every progression RPC already answered an anonymous call with
-- 401 / 42501 (permission denied), not 404 / PGRST202, before this ran.

NOTIFY pgrst, 'reload schema';
