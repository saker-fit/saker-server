#!/usr/bin/env bash
# Puts a backup made by ./backup.sh back on this server. Everything stored on
# the server now (accounts, data, uploaded files) is replaced by the backup.
#
#   ./restore.sh backups/saker-20261209-031500
#   ./restore.sh --use-backup-env backups/saker-...   on a new machine: also
#                                  take the server's keys (.env) from the backup
#
# Before it replaces anything it makes one more backup of the server as it is
# now, unless the database is not running.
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

if [[ -t 0 && "${SAKER_RESTORE_CONFIRM:-}" != "yes" ]]; then
  read -r -p "Replace everything on this server with $backup? Type yes: " answer
  [[ "$answer" == "yes" ]] || { echo "Nothing changed."; exit 1; }
fi

if docker compose exec -T db pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1; then
  echo "Saving the server as it is now first..."
  SAKER_BACKUP_PROTECT="$backup" ./backup.sh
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
