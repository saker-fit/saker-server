#!/usr/bin/env bash
# Saves this server's data to ./backups/saker-<time>/: the database, the
# database's own roles, every uploaded file, this server's .env and the kit
# version. Restore one with ./restore.sh.
#
#   ./backup.sh                one backup now
#   ./backup.sh --schedule     back up every night at 03:15 from now on
#   ./backup.sh --unschedule   stop the nightly backup
#
# Only the newest SAKER_BACKUP_KEEP backups are kept (14 unless .env says
# otherwise). A backup holds this server's secrets (.env) and everyone's
# data: copy it somewhere off this machine that only you can read.
set -euo pipefail
cd "$(dirname "$0")"
# Git Bash on Windows would rewrite container paths such as /var/lib/storage.
export MSYS_NO_PATHCONV=1
# macOS has shasum instead of sha256sum.
command -v sha256sum >/dev/null || sha256sum() { shasum -a 256 "$@"; }
[[ -e .env ]] || { echo "Run ./setup.sh first." >&2; exit 1; }
here="$(pwd)"

schedule_line="15 3 * * * cd \"$here\" && mkdir -p backups && ./backup.sh >> backups/backup.log 2>&1 # saker-community-backup"
case "${1:-}" in
  --schedule)
    command -v crontab >/dev/null || {
      echo "This machine has no cron. Run $here/backup.sh once a day another way (for example a systemd timer)." >&2
      exit 1
    }
    { crontab -l 2>/dev/null | grep -v '# saker-community-backup$' || true; echo "$schedule_line"; } | crontab -
    echo "Nightly backup at 03:15 is on. The log is backups/backup.log."
    exit 0 ;;
  --unschedule)
    { crontab -l 2>/dev/null | grep -v '# saker-community-backup$' || true; } | crontab -
    echo "Nightly backup is off."
    exit 0 ;;
  "") ;;
  *) echo "Usage: ./backup.sh [--schedule | --unschedule]" >&2; exit 2 ;;
esac

umask 077
mkdir -p backups
stamp="$(date -u +%Y%m%d-%H%M%S)"
work="backups/.saker-$stamp.partial"
rm -rf "$work"
mkdir -p "$work"
trap 'rm -rf "$work"' EXIT

echo "$(date -u +%FT%TZ) Saving the database..."
# supabase_admin is the database's owner account; the database container
# lets it in over its local socket only.
docker compose exec -T db pg_dump -U supabase_admin -Fc postgres > "$work/database.dump"
# Roles live outside the database. Passwords are left out: the database's own
# roles get theirs from .env when the server starts.
docker compose exec -T db pg_dumpall -U supabase_admin --roles-only --no-role-passwords > "$work/roles.sql"

echo "$(date -u +%FT%TZ) Saving uploaded files..."
docker compose exec -T storage tar -C /var/lib/storage -czf - . > "$work/files.tgz"

cp .env "$work/env"
cp VERSION "$work/VERSION"
( cd "$work" && sha256sum database.dump roles.sql files.tgz env VERSION > SHA256SUMS )

mv "$work" "backups/saker-$stamp"
trap - EXIT
echo "$(date -u +%FT%TZ) Saved backups/saker-$stamp"

keep="$(grep -E '^SAKER_BACKUP_KEEP=' .env | cut -d= -f2- | tr -d '"' || true)"
[[ "$keep" =~ ^[1-9][0-9]*$ ]] || keep=14
find backups -maxdepth 1 -type d -name 'saker-*' | sed 's|.*/||' | sort -r | tail -n +"$((keep + 1))" |
while IFS= read -r name; do
  # restore.sh names the backup it is about to read; never prune that one.
  [[ -n "${SAKER_BACKUP_PROTECT:-}" && "$name" == "$(basename "$SAKER_BACKUP_PROTECT")" ]] && continue
  rm -rf "backups/$name"
  echo "Removed the older backup backups/$name"
done
echo "Copy backups/saker-$stamp somewhere off this machine that only you can read."
