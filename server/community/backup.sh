#!/usr/bin/env bash
# Saves this server's data to ./backups/saker-<time>/: the database, the
# database's own roles, every uploaded file, this server's .env and the kit
# version. Restore one with ./restore.sh.
#
#   ./backup.sh                one backup now
#   ./backup.sh --schedule     back up every night at 03:15 from now on
#   ./backup.sh --unschedule   stop the nightly backup
#   ./backup.sh --offsite-setup     connect a cloud storage account for off-site copies
#   ./backup.sh --test-alert   send a test "backup failed" alert
#   ./backup.sh --decrypt FILE.tar.enc   unpack an off-site copy into backups/
#
# Only the newest SAKER_BACKUP_KEEP backups are kept (14 unless .env says
# otherwise). A backup holds this server's secrets (.env) and everyone's
# data: copy it somewhere off this machine that only you can read.
#
# Off-site copies (optional, settings in .env):
#   SAKER_BACKUP_OFFSITE      where each backup is also copied, encrypted: a folder
#                             (for example a NAS or USB disk, /mnt/nas/saker) or a
#                             cloud storage place set up with --offsite-setup, written
#                             as name:folder (for example b2:my-bucket/saker)
#   SAKER_BACKUP_PASSPHRASE   the passphrase that encrypts the copies. Keep it in your
#                             password manager too: without it a copy cannot be opened
#   SAKER_BACKUP_OFFSITE_KEEP how many copies to keep there (30 unless set)
#   SAKER_BACKUP_ALERT_URL    a web address that gets a message when a backup fails,
#                             for example an ntfy.sh topic (https://ntfy.sh/<topic>)
#   SAKER_BACKUP_PING_URL     a healthchecks.io-style address: pinged after each good
#                             backup and at <address>/fail after a failed one, so you
#                             also hear when backups stop running at all
set -euo pipefail
cd "$(dirname "$0")"
# Git Bash on Windows would rewrite container paths such as /var/lib/storage.
export MSYS_NO_PATHCONV=1
# macOS has shasum instead of sha256sum.
command -v sha256sum >/dev/null || sha256sum() { shasum -a 256 "$@"; }
[[ -e .env ]] || { echo "Run ./setup.sh first." >&2; exit 1; }
here="$(pwd)"

# cron looks for programs in very few places; on macOS docker is in none of them.
schedule_line="15 3 * * * export PATH=\"\$PATH:/usr/local/bin:/opt/homebrew/bin:\$HOME/.docker/bin\"; cd \"$here\" && mkdir -p backups && ./backup.sh >> backups/backup.log 2>&1 # saker-community-backup"
env_value() { # env_value NAME: the value of NAME in .env, without sourcing it
  sed -n "s/^$1=\"\{0,1\}\([^\"]*\)\"\{0,1\}\$/\1/p" .env | tail -1
}
offsite="$(env_value SAKER_BACKUP_OFFSITE)"
alert_url="$(env_value SAKER_BACKUP_ALERT_URL)"
ping_url="$(env_value SAKER_BACKUP_PING_URL)"
rclone_image="rclone/rclone:1.71@sha256:3103526c506266a9ecdf064efe99bf3677d92ef6407af124d8c56b4f49cbaa51"
rclone() { # rclone ARGS...: run rclone with this server's cloud storage settings (./rclone)
  mkdir -p rclone
  docker run --rm ${RCLONE_TTY:-} --user "$(id -u):$(id -g)" \
    -v "$here/rclone:/config/rclone" -v "$here/backups:/data" "$rclone_image" "$@"
}
alert() { # alert MESSAGE: tell the operator a backup failed
  if [[ -n "$alert_url" ]] && command -v curl >/dev/null; then
    curl -fsS -m 20 -H "Title: Saker backup failed" -d "$1" "$alert_url" >/dev/null 2>&1 ||
      echo "Could not send the alert to SAKER_BACKUP_ALERT_URL." >&2
  fi
  if [[ -n "$ping_url" ]] && command -v curl >/dev/null; then
    curl -fsS -m 20 -d "$1" "${ping_url%/}/fail" >/dev/null 2>&1 || true
  fi
}

case "${1:-}" in
  --offsite-setup)
    echo "This opens rclone's setup. Make a new remote for your cloud storage (Backblaze B2,"
    echo "Amazon S3, Google Drive, Dropbox, OneDrive, an SFTP server and many more), then set"
    echo "SAKER_BACKUP_OFFSITE=\"<remote name>:<folder>\" and SAKER_BACKUP_PASSPHRASE in .env."
    RCLONE_TTY=-it rclone config
    exit 0 ;;
  --test-alert)
    [[ -n "$alert_url$ping_url" ]] || { echo "Set SAKER_BACKUP_ALERT_URL or SAKER_BACKUP_PING_URL in .env first." >&2; exit 1; }
    alert "Test from $(hostname): this is how a failed Saker backup is reported."
    echo "Sent a test alert."
    exit 0 ;;
  --decrypt)
    file="${2:-}"
    [[ -f "$file" && "$file" == *.tar.enc ]] || { echo "Usage: ./backup.sh --decrypt saker-<time>.tar.enc" >&2; exit 2; }
    passphrase="${SAKER_BACKUP_PASSPHRASE:-$(env_value SAKER_BACKUP_PASSPHRASE)}"
    if [[ -z "$passphrase" && -t 0 ]]; then read -r -s -p "Backup passphrase: " passphrase; echo; fi
    [[ -n "$passphrase" ]] || { echo "Set SAKER_BACKUP_PASSPHRASE (in .env or the environment) first." >&2; exit 1; }
    umask 077
    mkdir -p backups
    SAKER_BACKUP_PASSPHRASE="$passphrase" openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 \
      -pass env:SAKER_BACKUP_PASSPHRASE -in "$file" | tar -C backups -xf - || {
      echo "Could not open $file: wrong passphrase, or the file is damaged." >&2
      exit 1
    }
    name="$(basename "$file" .tar.enc)"
    echo "Unpacked backups/$name. Put it back with: ./restore.sh backups/$name"
    echo "(on a new machine: ./restore.sh --use-backup-env backups/$name)"
    exit 0 ;;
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
  *) echo "Usage: ./backup.sh [--schedule | --unschedule | --offsite-setup | --test-alert | --decrypt FILE]" >&2; exit 2 ;;
esac

# From here on, any failure is reported to the operator.
set -E
trap 'alert "The backup on $(hostname) failed at line $LINENO of backup.sh. See backups/backup.log."' ERR
passphrase="$(env_value SAKER_BACKUP_PASSPHRASE)"
if [[ -n "$offsite" && ${#passphrase} -lt 12 ]]; then
  echo "SAKER_BACKUP_OFFSITE is set, so SAKER_BACKUP_PASSPHRASE needs at least 12 characters." >&2
  false
fi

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

if [[ -z "$offsite" ]]; then
  echo "Copy backups/saker-$stamp somewhere off this machine that only you can read,"
  echo "or set SAKER_BACKUP_OFFSITE in .env to have it copied, encrypted, every time."
else
  echo "$(date -u +%FT%TZ) Encrypting the off-site copy..."
  enc="saker-$stamp.tar.enc"
  tar -C backups -cf - "saker-$stamp" |
    SAKER_BACKUP_PASSPHRASE="$passphrase" openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt \
      -pass env:SAKER_BACKUP_PASSPHRASE -out "backups/.$enc.partial"
  mv "backups/.$enc.partial" "backups/$enc"
  trap 'rm -f "backups/$enc"; alert "The backup on $(hostname) failed at line $LINENO of backup.sh. See backups/backup.log."' ERR
  offsite_keep="$(env_value SAKER_BACKUP_OFFSITE_KEEP)"
  [[ "$offsite_keep" =~ ^[1-9][0-9]*$ ]] || offsite_keep=30
  echo "$(date -u +%FT%TZ) Copying $enc to $offsite..."
  if [[ "$offsite" == /* ]]; then
    # A folder on this machine, such as a mounted NAS share or USB disk.
    [[ -d "$offsite" ]] || { echo "SAKER_BACKUP_OFFSITE folder $offsite does not exist (is the disk mounted?)." >&2; false; }
    cp "backups/$enc" "$offsite/.$enc.partial"
    mv "$offsite/.$enc.partial" "$offsite/$enc"
    cmp -s "backups/$enc" "$offsite/$enc" || { echo "The copy in $offsite does not match." >&2; false; }
    find "$offsite" -maxdepth 1 -type f -name 'saker-*.tar.enc' | sed 's|.*/||' | sort -r |
      tail -n +"$((offsite_keep + 1))" | while IFS= read -r old; do rm -f "$offsite/$old"; done
  else
    [[ "$offsite" == *:* ]] || { echo "SAKER_BACKUP_OFFSITE must be a folder starting with / or remote:folder." >&2; false; }
    rclone copyto "/data/$enc" "${offsite%/}/$enc"
    rclone check --one-way --include "$enc" /data "${offsite%/}" >/dev/null 2>&1 ||
      { echo "The copy in $offsite does not match." >&2; false; }
    rclone lsf --include 'saker-*.tar.enc' "${offsite%/}" | sort -r | tail -n +"$((offsite_keep + 1))" |
      while IFS= read -r old; do rclone deletefile "${offsite%/}/$old"; done
  fi
  rm -f "backups/$enc"
  echo "$(date -u +%FT%TZ) Copied $enc to $offsite (encrypted)."
fi
if [[ -n "$ping_url" ]] && command -v curl >/dev/null; then
  curl -fsS -m 20 "$ping_url" >/dev/null 2>&1 || echo "Could not reach SAKER_BACKUP_PING_URL." >&2
fi
