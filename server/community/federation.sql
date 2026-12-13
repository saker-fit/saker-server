-- Following people on other Saker servers ("federation"): this server's own
-- settings. The tables and rules themselves are in
-- supabase/migrations/20261208100000_follow_federation.sql and are applied
-- with the other migrations. Safe to run on every start.
--
-- Run with: psql -v origin=https://your.domain -v api_db_password=<secret>
--           -v jwt_secret=<the server's JWT secret> -v enabled=true|false
--           -v clubs_enabled=true|false
insert into saker_fed.settings (key, value)
values ('origin', :'origin'),
       -- Used only to sign short-lived picture links for accepted followers
       -- on other servers. This table has no policies and no grants.
       ('storage_jwt_secret', :'jwt_secret'),
       -- On only for exactly true.
       ('enabled', case when :'enabled' = 'true' then 'true' else 'false' end),
       -- Clubs across servers (people here joining clubs elsewhere, and
       -- people elsewhere joining clubs here). Needs 'enabled' too. Each
       -- club's owner can still keep their club to this server.
       ('clubs_enabled', case when :'clubs_enabled' = 'true' then 'true' else 'false' end)
on conflict (key) do update set value = excluded.value;

-- The Saker API signs in to the database as this role. It can run the
-- federation functions and read no table.
alter role saker_semantic with login password :'api_db_password';
