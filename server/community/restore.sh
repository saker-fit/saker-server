#!/usr/bin/env bash
# Puts a backup made by ./backup.sh back on this server. Everything stored on
# the server now (accounts, data, uploaded files) is replaced by the backup.
#
#   ./restore.sh backups/saker-20261209-031500
#   ./restore.sh --use-backup-env backups/saker-...   on a new machine: also
#                                  take the server's keys (.env) from the backup
#
# Before it replaces anything it makes one more backup of the server as it is
# now (it starts the database for that if needed). Without a keyboard it needs
# SAKER_RESTORE_CONFIRM=yes.
set -euo pipefail
cd "$(dirname "$0")"
# Git Bash on Windows would rewrite container paths such as /var/lib/storage.
export MSYS_NO_PATHCONV=1
# macOS has shasum instead of sha256sum.
command -v sha256sum >/dev/null || sha256sum() { shasum -a 256 "$@"; }

use_backup_env=false
if [[ "${1:-}" == "--use-backup-env" ]]; then use_backup_env=true; shift; fi
backup="${1:-}"
backup="${backup%/}"
if [[ -z "$backup" || ! -d "$backup" ]]; then
  echo "Usage: ./restore.sh [--use-backup-env] backups/saker-<time>" >&2
  exit 2
fi
for part in database.dump roles.sql files.tgz env VERSION SHA256SUMS; do
  [[ -f "$backup/$part" ]] || { echo "$backup is not a complete backup: $part is missing." >&2; exit 1; }
done
( cd "$backup" && sha256sum --quiet -c SHA256SUMS ) || {
  echo "$backup is damaged: its files do not match SHA256SUMS." >&2
  exit 1
}

newer() { # newer A B: true when version A is newer than version B
  [[ "$1" != "$2" && "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -1)" == "$1" ]]
}
backup_version="$(cat "$backup/VERSION")"
kit_version="$(cat VERSION)"
if newer "$backup_version" "$kit_version"; then
  echo "The backup was made by version $backup_version of this kit, which is newer than this copy ($kit_version)." >&2
  echo "Update this copy first (./update.sh), then restore." >&2
  exit 1
fi

if $use_backup_env; then
  if [[ -e .env ]] && ! cmp -s .env "$backup/env"; then
    cp .env ".env.before-restore-$(date -u +%Y%m%d-%H%M%S)"
  fi
  umask 077
  cp "$backup/env" .env
elif [[ ! -e .env ]]; then
  echo "This copy has no .env. On a new machine use: ./restore.sh --use-backup-env $backup" >&2
  exit 1
else
  for key in JWT_SECRET ANON_KEY SERVICE_ROLE_KEY POSTGRES_PASSWORD SAKER_ORIGIN; do
    if [[ "$(grep -E "^$key=" .env || true)" != "$(grep -E "^$key=" "$backup/env" || true)" ]]; then
      echo "This server's $key differs from the backup's, so restored accounts could not sign in." >&2
      echo "To restore with the backup's keys: ./restore.sh --use-backup-env $backup" >&2
      exit 1
    fi
  done
fi

if [[ "${SAKER_RESTORE_CONFIRM:-}" != "yes" ]]; then
  if [[ ! -t 0 ]]; then
    echo "restore.sh replaces everything on this server. To run it without a keyboard, set SAKER_RESTORE_CONFIRM=yes." >&2
    exit 1
  fi
  read -r -p "Replace everything on this server with $backup? Type yes: " answer
  [[ "$answer" == "yes" ]] || { echo "Nothing changed."; exit 1; }
fi

# One more backup of the server as it is now, so a wrong restore can be undone.
# A stopped database is started for it. Only an empty or broken server may skip
# it, and only when asked to.
db_ready() { docker compose exec -T db pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1; }
if [[ "${SAKER_RESTORE_SKIP_SAFETY_BACKUP:-}" == "yes" ]]; then
  echo "Skipping the backup of the server as it is now (SAKER_RESTORE_SKIP_SAFETY_BACKUP=yes)."
else
  if ! db_ready; then
    echo "Starting the database to save the server as it is now..."
    docker compose up -d db >/dev/null 2>&1 || true
    for _ in $(seq 1 60); do db_ready && break; sleep 2; done
  fi
  if db_ready && docker compose exec -T db psql -h 127.0.0.1 -U postgres -d postgres -Atc \
    "select 1 from pg_namespace where nspname = 'saker_community'" 2>/dev/null | grep -q 1; then
    echo "Saving the server as it is now first..."
    SAKER_BACKUP_PROTECT="$backup" ./backup.sh
  elif db_ready; then
    echo "This server has no Saker data yet, so there is nothing to save first."
  else
    echo "The database does not start, so the server as it is now cannot be saved first." >&2
    echo "Nothing changed. If you are sure, run again with SAKER_RESTORE_SKIP_SAFETY_BACKUP=yes" >&2
    exit 1
  fi
fi
[[ -f "$backup/database.dump" ]] || { echo "$backup is gone; nothing changed." >&2; exit 1; }

echo "Stopping the server..."
docker compose stop
project="$(docker compose config | sed -n 's/^name: //p' | head -1)"
docker compose rm -f >/dev/null
for volume in pgdata objects; do
  docker volume rm "${project}_${volume}" >/dev/null 2>&1 || true
done

echo "Starting an empty database..."
docker compose up -d db
# A new database first runs its setup on a temporary server that listens only
# on its socket, then restarts. Wait for TCP, which only the real server opens.
ready() { docker compose exec -T db psql -h 127.0.0.1 -U supabase_admin -d postgres -Atc 'select 1' >/dev/null 2>&1; }
for _ in $(seq 1 90); do
  if ready; then break; fi
  sleep 2
done
ready || { echo "The empty database did not start. See: docker compose logs --tail 50 db" >&2; exit 1; }

echo "Restoring the database..."
# Roles first: the database's grants name them. Roles the empty database
# already has are reported as existing and left as they are.
docker compose exec -T db psql -U supabase_admin -d postgres -q < "$backup/roles.sql" > /dev/null 2> roles-restore.log || true
# The empty database grants new functions and tables to the app's roles by
# default (ALTER DEFAULT PRIVILEGES). The backup lists each object's own grants
# but cannot take back ones it never had, so restoring into those defaults would
# let anyone signed out run functions that were closed to them. Clear the
# defaults first; the backup puts its own defaults back at the end.
docker compose exec -T db psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q > /dev/null <<'SQL'
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT d.defaclrole::regrole::text AS owner, n.nspname, d.defaclobjtype AS kind, a.grantee
      FROM pg_default_acl d
      LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
     CROSS JOIN LATERAL aclexplode(d.defaclacl) a
     WHERE a.grantee <> 0 AND a.grantee <> d.defaclrole
  LOOP
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %s %s REVOKE ALL ON %s FROM %s',
      r.owner,
      CASE WHEN r.nspname IS NULL THEN '' ELSE format('IN SCHEMA %I', r.nspname) END,
      CASE r.kind WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES' WHEN 'f' THEN 'FUNCTIONS'
                  WHEN 'T' THEN 'TYPES' WHEN 'n' THEN 'SCHEMAS' END,
      r.grantee::regrole::text);
  END LOOP;
END
$$;
SQL
docker compose exec -T db pg_restore -U supabase_admin -d postgres --clean --if-exists \
  < "$backup/database.dump" 2> database-restore.log || true
errors="$(grep -c 'error:' database-restore.log || true)"
if [[ "$errors" != "0" ]]; then
  # Stop the half-restored database too, so running this again does not
  # first try to back it up.
  docker compose stop >/dev/null 2>&1 || true
  echo "The database restore reported $errors error(s). Details: database-restore.log" >&2
  echo "The server is stopped. Fix the cause and run this again, or restore another backup." >&2
  exit 1
fi
rm -f roles-restore.log database-restore.log

echo "Restoring uploaded files..."
docker compose run --rm --no-deps -T --entrypoint sh storage \
  -c 'find /var/lib/storage -mindepth 1 -delete && tar -C /var/lib/storage -xzf -' < "$backup/files.tgz"

echo "Starting the server..."
./start.sh
echo "Restored $backup."
