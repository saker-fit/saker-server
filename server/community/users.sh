#!/usr/bin/env bash
# Manage the accounts on this server, for example when sign-ups are closed or
# someone forgot their password and the server sends no email.
#
#   ./users.sh list                 every account, with its status
#   ./users.sh add EMAIL            a new account, with a temporary password
#   ./users.sh reset EMAIL          a new temporary password for an account
#   ./users.sh suspend EMAIL        stop an account signing in, and sign it out
#   ./users.sh unsuspend EMAIL      let a suspended account sign in again
#   ./users.sh admin EMAIL          give an account the admin pages on this
#                                   server's website (content reports, word
#                                   filter, accounts, other servers)
#   ./users.sh unadmin EMAIL        take the admin role away again
#   ./users.sh invite [--uses N] [--days N] [NOTE]
#                                   an invite code and link (and a QR code when
#                                   qrencode is installed) for invite-only
#                                   sign-ups: 1 use and 7 days unless given
#   ./users.sh invites              the invites that can still be used
#   ./users.sh uninvite CODE        cancel an invite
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
  echo "Usage: ./users.sh list | add EMAIL | reset EMAIL | suspend EMAIL | unsuspend EMAIL | admin EMAIL | unadmin EMAIL | invite [--uses N] [--days N] [NOTE] | invites | uninvite CODE" >&2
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

temporary_password() { # 20 letters and digits, with upper and lower case and a digit
  local pw=""
  until [[ ${#pw} -eq 20 && "$pw" =~ [a-z] && "$pw" =~ [A-Z] && "$pw" =~ [0-9] ]]; do
    pw=""
    while ((${#pw} < 20)); do
      pw+="$(openssl rand -base64 30 | tr -dc 'A-Za-z0-9')"
    done
    pw="${pw:0:20}"
  done
  printf '%s' "$pw"
}

admin() { # admin METHOD PATH JSON: call the sign-in service's admin API
  local bind key status out
  bind="$(env_value SAKER_LOCAL_BIND)"
  key="$(env_value SERVICE_ROLE_KEY)"
  [[ -n "$bind" && -n "$key" ]] || { echo ".env has no SAKER_LOCAL_BIND or SERVICE_ROLE_KEY." >&2; exit 1; }
  out="$(mktemp)"
  # The key goes to curl on stdin, so it never shows in the process list.
  status="$(printf 'header = "apikey: %s"\nheader = "Authorization: Bearer %s"\n' "$key" "$key" |
    curl -sS -K - -o "$out" -w '%{http_code}' -X "$1" \
      -H 'Content-Type: application/json' --data "$3" "http://$bind/auth/v1$2")" || {
    rm -f "$out"
    echo "Could not reach the server at http://$bind. Is it running? Try ./start.sh" >&2
    exit 1
  }
  if [[ "$status" != 2* ]]; then
    echo "The sign-in service refused ($status): $(head -c 300 "$out")" >&2
    rm -f "$out"
    exit 1
  fi
  rm -f "$out"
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
            ELSE 'active' END
         || CASE WHEN r.role = 'admin' THEN ', admin' ELSE '' END AS "Status"
  FROM auth.users AS u
  LEFT JOIN public.user_roles AS r ON r.user_id = u.id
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
  admin)
    (($# == 2)) || usage
    check_email "$2"
    id="$(account_id "$2")"
    [[ -n "$id" ]] || { echo "No account $2. See ./users.sh list" >&2; exit 1; }
    sql "$2" <<SQL
INSERT INTO public.user_roles (user_id, role)
SELECT u.id, 'admin' FROM auth.users AS u
 WHERE lower(u.email) = lower(:'email') AND $people_only
ON CONFLICT (user_id) DO UPDATE SET role = 'admin';
SQL
    echo "$2 is an admin. On this server's website, /ops opens the admin pages after"
    echo "two-step verification (the first visit sets up an authenticator app)."
    ;;
  unadmin)
    (($# == 2)) || usage
    check_email "$2"
    id="$(account_id "$2")"
    [[ -n "$id" ]] || { echo "No account $2. See ./users.sh list" >&2; exit 1; }
    sql "$2" <<SQL
DELETE FROM public.user_roles AS r USING auth.users AS u
 WHERE r.user_id = u.id AND lower(u.email) = lower(:'email') AND $people_only;
SQL
    echo "$2 is no longer an admin."
    ;;
  invite)
    shift
    uses=1 days=7 note=""
    while (($#)); do
      case "$1" in
        --uses) uses="${2:-}"; shift 2 || usage ;;
        --days) days="${2:-}"; shift 2 || usage ;;
        *) note="${note:+$note }$1"; shift ;;
      esac
    done
    [[ "$uses" =~ ^[1-9][0-9]{0,2}$ ]] || { echo "--uses must be a number from 1 to 999." >&2; exit 1; }
    [[ "$days" =~ ^[1-9][0-9]{0,2}$ ]] || { echo "--days must be a number from 1 to 999." >&2; exit 1; }
    ((${#note} <= 80)) || { echo "The note can be at most 80 characters." >&2; exit 1; }
    [[ "$(env_value SAKER_INVITE_ONLY)" == true ]] ||
      echo "Note: sign-ups are not invite-only now (SAKER_INVITE_ONLY in .env). The code works once they are."
    code=""
    while ((${#code} < 8)); do code+="$(openssl rand -base64 48 | tr -dc 'A-HJ-NP-Z2-9')"; done
    code="${code:0:8}"
    docker compose exec -T db psql -U supabase_admin -d postgres -X -q -v ON_ERROR_STOP=1 \
      -v code="$code" -v uses="$uses" -v days="$days" -v note="$note" <<'SQL'
INSERT INTO saker_community.invites (code, expires_at, max_uses, note)
VALUES (:'code', now() + make_interval(days => :'days'::int), :'uses'::int, nullif(:'note', ''));
SQL
    host="$(env_value SAKER_DOMAIN)"
    link="https://saker.fit/join/$host/$code"
    echo "Invite code: $code ($uses use(s), for $days day(s))"
    echo "Link: $link"
    echo "Send the link. Opened on a phone with Saker, it connects to this server and"
    echo "fills in the code; without Saker it shows how to get it. Or, in the app: Use my own"
    echo "server, enter $host, and type the code when signing up."
    if command -v qrencode >/dev/null; then
      qrencode -t ANSIUTF8 "$link"
      echo "Or scan this in Saker: Use my own server > Scan QR code."
    else
      echo "(Install qrencode to also show a QR code here.)"
    fi
    if [[ "$host" == localhost || "$host" == *.invalid ]]; then
      echo "This server has no public address yet, so phones cannot use the link." >&2
    fi
    ;;
  invites)
    (($# == 1)) || usage
    sql "" <<SQL
SELECT code AS "Code", uses || ' of ' || max_uses AS "Used",
       to_char(expires_at, 'YYYY-MM-DD') AS "Until", coalesce(note, '') AS "Note"
  FROM saker_community.invites
 WHERE uses < max_uses AND expires_at > now()
 ORDER BY created_at;
SQL
    ;;
  uninvite)
    (($# == 2)) || usage
    code="$(printf '%s' "$2" | tr 'a-z' 'A-Z')"
    [[ "$code" =~ ^[A-HJ-NP-Z2-9]{8}$ ]] || { echo "\"$2\" is not an invite code." >&2; exit 1; }
    gone="$(docker compose exec -T db psql -U supabase_admin -d postgres -X -Atq -v ON_ERROR_STOP=1 -v code="$code" <<'SQL'
WITH gone AS (DELETE FROM saker_community.invites WHERE code = :'code' RETURNING 1) SELECT count(*) FROM gone;
SQL
)"
    [[ "$gone" == 1 ]] || { echo "No invite $code. See ./users.sh invites" >&2; exit 1; }
    echo "Cancelled invite $code."
    ;;
  *) usage ;;
esac
