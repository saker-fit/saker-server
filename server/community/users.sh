#!/usr/bin/env bash
# Manage the accounts on this server, for example when sign-ups are closed or
# someone forgot their password and the server sends no email.
#
#   ./users.sh list                 every account, with its status
#   ./users.sh add EMAIL            a new account, with a temporary password
#   ./users.sh reset EMAIL          a new temporary password for an account
#   ./users.sh suspend EMAIL        stop an account signing in, and sign it out
#   ./users.sh unsuspend EMAIL      let a suspended account sign in again
#
# A temporary password is shown once. Give it to the person privately; they
# can change it in the app under Settings > Account. People from other servers who
# follow or join clubs here are not accounts and are not listed.
set -euo pipefail
cd "$(dirname "$0")"
# Git Bash on Windows would rewrite paths inside the commands below.
export MSYS_NO_PATHCONV=1
[[ -e .env ]] || { echo "Run ./setup.sh first." >&2; exit 1; }
command -v curl >/dev/null || { echo "Please install curl first." >&2; exit 1; }

usage() {
  echo "Usage: ./users.sh list | add EMAIL | reset EMAIL | suspend EMAIL | unsuspend EMAIL" >&2
  exit 2
}

env_value() { # env_value NAME: the value of NAME in .env, without sourcing it
  sed -n "s/^$1=\"\{0,1\}\([^\"]*\)\"\{0,1\}\$/\1/p" .env | tail -1
}

sql() { # sql EMAIL: run the SQL on stdin with :'email' set
  docker compose exec -T db psql -U supabase_admin -d postgres -X -q -v ON_ERROR_STOP=1 -v "email=$1" "${@:2}"
}

# Accounts only: stand-ins for people on other servers are left out.
people_only="coalesce(u.raw_app_meta_data->>'provider', '') <> 'saker_federation'
  AND coalesce(u.email, '') NOT LIKE '%@federated.invalid'"

account_id() { # account_id EMAIL: the id of that account, or nothing
  sql "$1" -At <<SQL
SELECT u.id FROM auth.users AS u
 WHERE lower(u.email) = lower(:'email') AND $people_only;
SQL
}

check_email() {
  [[ "$1" =~ ^[^@[:space:]\"\\\'\`\$]+@[^@[:space:]\"\\\'\`\$]+\.[^@[:space:]\"\\\'\`\$]+$ ]] || {
    echo "\"$1\" is not an email address." >&2
    exit 1
  }
}

temporary_password() { # 20 letters and digits
  local pw=""
  while ((${#pw} < 20)); do
    pw+="$(openssl rand -base64 30 | tr -dc 'A-Za-z0-9')"
  done
  printf '%s' "${pw:0:20}"
}

admin() { # admin METHOD PATH JSON: call the sign-in service's admin API
  local bind key status
  bind="$(env_value SAKER_LOCAL_BIND)"
  key="$(env_value SERVICE_ROLE_KEY)"
  [[ -n "$bind" && -n "$key" ]] || { echo ".env has no SAKER_LOCAL_BIND or SERVICE_ROLE_KEY." >&2; exit 1; }
  # The key goes to curl on stdin, so it never shows in the process list.
  status="$(printf 'header = "apikey: %s"\nheader = "Authorization: Bearer %s"\n' "$key" "$key" |
    curl -sS -K - -o /tmp/saker-users.$$ -w '%{http_code}' -X "$1" \
      -H 'Content-Type: application/json' --data "$3" "http://$bind/auth/v1$2")" || {
    rm -f /tmp/saker-users.$$
    echo "Could not reach the server at http://$bind. Is it running? Try ./start.sh" >&2
    exit 1
  }
  if [[ "$status" != 2* ]]; then
    echo "The sign-in service refused ($status): $(head -c 300 /tmp/saker-users.$$)" >&2
    rm -f /tmp/saker-users.$$
    exit 1
  fi
  rm -f /tmp/saker-users.$$
}

command="${1:-}"
case "$command" in
  list)
    (($# == 1)) || usage
    sql "" <<SQL
SELECT u.email AS "Account",
       to_char(u.created_at, 'YYYY-MM-DD') AS "Created",
       coalesce(to_char(u.last_sign_in_at, 'YYYY-MM-DD'), 'never') AS "Last sign-in",
       CASE WHEN u.banned_until > now() THEN 'suspended'
            WHEN u.email_confirmed_at IS NULL THEN 'email not confirmed'
            ELSE 'active' END AS "Status"
  FROM auth.users AS u
 WHERE $people_only
 ORDER BY u.created_at;
SQL
    ;;
  add)
    (($# == 2)) || usage
    check_email "$2"
    [[ -z "$(account_id "$2")" ]] || { echo "$2 already has an account. To give it a new password: ./users.sh reset $2" >&2; exit 1; }
    password="$(temporary_password)"
    admin POST /admin/users "{\"email\":\"$2\",\"password\":\"$password\",\"email_confirm\":true}"
    echo "Added $2. Temporary password (shown once): $password"
    echo "They sign in with it in the Saker app, then change it under Settings > Account."
    ;;
  reset)
    (($# == 2)) || usage
    check_email "$2"
    id="$(account_id "$2")"
    [[ -n "$id" ]] || { echo "No account $2. See ./users.sh list" >&2; exit 1; }
    password="$(temporary_password)"
    admin PUT "/admin/users/$id" "{\"password\":\"$password\"}"
    echo "New temporary password for $2 (shown once): $password"
    ;;
  suspend)
    (($# == 2)) || usage
    check_email "$2"
    id="$(account_id "$2")"
    [[ -n "$id" ]] || { echo "No account $2. See ./users.sh list" >&2; exit 1; }
    # About 100 years. Their data stays; ./users.sh unsuspend undoes it.
    admin PUT "/admin/users/$id" '{"ban_duration":"876000h"}'
    sql "$2" <<SQL
DELETE FROM auth.sessions AS s USING auth.users AS u
 WHERE s.user_id = u.id AND lower(u.email) = lower(:'email') AND $people_only;
SQL
    echo "Suspended $2: they can no longer sign in and their devices are signed out within the hour. Their data is kept."
    ;;
  unsuspend)
    (($# == 2)) || usage
    check_email "$2"
    id="$(account_id "$2")"
    [[ -n "$id" ]] || { echo "No account $2. See ./users.sh list" >&2; exit 1; }
    admin PUT "/admin/users/$id" '{"ban_duration":"none"}'
    echo "$2 can sign in again."
    ;;
  *) usage ;;
esac
