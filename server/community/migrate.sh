#!/usr/bin/env bash
# Applies Saker's database migrations in order. Each file runs once and is
# recorded in saker_community.migrations. A failed file stops the start-up.
set -euo pipefail

psql -v ON_ERROR_STOP=1 -q <<'SQL'
create schema if not exists saker_community;
revoke all on schema saker_community from public;
create table if not exists saker_community.migrations (
  name text primary key,
  applied_at timestamptz not null default now()
);
SQL

# Takes back access that a restore by version 0.10.x left too wide (grants.sql).
repaired=0
repair_grants() {
  local count
  count="$(psql -v ON_ERROR_STOP=1 -Atq -f /saker/grants.sql)"
  repaired=$((repaired + count))
}
# Such a server also hands the same access to everything new. Repair it before the
# new migrations too: some of them check who may use what and would stop.
if [[ "$(psql -Atc "select exists (
    select 1 from saker_community.migrations)
  and exists (
    select 1 from pg_default_acl d, aclexplode(d.defaclacl) a
     where pg_get_userbyid(d.defaclrole) = 'postgres' and d.defaclnamespace = 'public'::regnamespace
       and a.grantee in (select oid from pg_roles where rolname in ('anon', 'authenticated')))")" == t ]]; then
  repair_grants
fi

applied=0
for file in /saker/migrations/*.sql; do
  name="$(basename "$file")"
  if [[ ! "$name" =~ ^[0-9]{14}_[a-z0-9_]+\.sql$ ]]; then continue; fi
  done_already="$(psql -At -v name="$name" <<<"select 1 from saker_community.migrations where name = :'name'")"
  if [[ "$done_already" == "1" ]]; then continue; fi
  echo "Applying $name"
  # Saker's migration files open and close their own transactions.
  psql -v ON_ERROR_STOP=1 -q -f "$file" >/dev/null
  psql -v ON_ERROR_STOP=1 -q -v name="$name" >/dev/null \
    <<<"insert into saker_community.migrations (name) values (:'name')"
  applied=$((applied + 1))
done

psql -v ON_ERROR_STOP=1 -q -f /saker/seed/seed.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -v origin="$SAKER_ORIGIN" -f /saker/community.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -f /saker/invites.sql >/dev/null
psql -v ON_ERROR_STOP=1 -q -v origin="$SAKER_ORIGIN" -v api_db_password="$SAKER_API_DB_PASSWORD" -v jwt_secret="$JWT_SECRET" -v enabled="${SAKER_FOLLOW_FEDERATION_ENABLED:-true}" -v clubs_enabled="${SAKER_CLUB_FEDERATION_ENABLED:-true}" -f /saker/federation.sql >/dev/null
repair_grants
# PostgREST re-reads the schema when the database tells it to.
psql -q -c "notify pgrst, 'reload schema'" >/dev/null
echo "Database ready. ${applied} new migration(s) applied."
if (( repaired > 0 )); then
  # start.sh looks for this line.
  echo "Closed database access that was too wide (${repaired} place(s))."
fi
