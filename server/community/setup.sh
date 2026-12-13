#!/usr/bin/env bash
# Saker Community Server setup. Run once. It asks a few questions and writes
# .env, which holds this server's settings and secrets.
#
#   ./setup.sh            asks for your domain and other settings
#   ./setup.sh --local    a trial on this machine only (http://127.0.0.1:8000)
#   ./setup.sh --tailscale      private: only your own devices reach it, through
#                               Tailscale, with HTTPS from Tailscale. No domain to
#                               buy and nothing open to the internet.
#   ./setup.sh --behind-proxy   a tunnel or reverse proxy already serves HTTPS
#                               for the domain and forwards to 127.0.0.1:8000
#
# Every question can also be answered ahead of time with an environment
# variable of the same name, for example SAKER_DOMAIN=fit.example.com ./setup.sh
set -euo pipefail
cd "$(dirname "$0")"
umask 077

local_trial=false
[[ "${1:-}" == "--local" ]] && local_trial=true
behind_proxy=false
[[ "${1:-}" == "--behind-proxy" ]] && behind_proxy=true
tailscale_mode=false
[[ "${1:-}" == "--tailscale" ]] && tailscale_mode=true && behind_proxy=true

if [[ -e .env ]]; then
  echo "This server is already set up (.env exists)." >&2
  echo "Edit .env to change a setting, then run ./start.sh. Deleting .env would" >&2
  echo "create new secrets and lock every existing account out." >&2
  exit 1
fi
for tool in docker openssl; do
  command -v "$tool" >/dev/null || { echo "Please install $tool first." >&2; exit 1; }
done
docker compose version >/dev/null 2>&1 || { echo "Please install the Docker Compose plugin first." >&2; exit 1; }

ask() { # ask NAME "question" "default"
  local name="$1" question="$2" default="${3:-}" answer="${!1:-}"
  if [[ -z "$answer" ]]; then
    if [[ -t 0 ]]; then
      read -r -p "$question${default:+ [$default]}: " answer || true
    fi
    answer="${answer:-$default}"
  fi
  printf -v "$name" '%s' "$answer"
}
ask_secret() {
  local name="$1" question="$2" answer="${!1:-}"
  if [[ -z "$answer" && -t 0 ]]; then
    read -r -s -p "$question: " answer || true
    echo
  fi
  printf -v "$name" '%s' "$answer"
}
one_line() { # refuse values that would break the .env file
  case "$2" in
    *$'\n'*|*'"'*|*'\'*|*'$'*|*'`'*) echo "$1 must not contain quotes, backslashes, dollar signs or line breaks." >&2; exit 1 ;;
  esac
}

if $local_trial; then
  SAKER_DOMAIN=localhost
  SAKER_ORIGIN=http://127.0.0.1:8000
  SAKER_SITE_ADDRESS=http://localhost:80
  SAKER_HTTP_BIND=127.0.0.1:8080
  SAKER_HTTPS_BIND=127.0.0.1:8443
  # Other servers are only reached over HTTPS, so a local trial stands alone.
  SAKER_FOLLOW_FEDERATION_ENABLED=false
else
  if $tailscale_mode; then
    command -v tailscale >/dev/null || {
      echo "Install Tailscale on this machine and sign in first: https://tailscale.com/download" >&2
      exit 1
    }
    # This machine's name on your tailnet, for example saker.tail1234.ts.net.
    SAKER_DOMAIN="$(tailscale status --self --json 2>/dev/null | sed -n 's/^ *"DNSName": *"\([^"]*\)\.",*$/\1/p' | head -1)"
    if [[ -z "$SAKER_DOMAIN" ]]; then
      echo "Tailscale is not signed in on this machine. Run: sudo tailscale up" >&2
      exit 1
    fi
    echo "This server's private address will be https://$SAKER_DOMAIN"
    # Other servers cannot reach a private one, so it cannot take part in
    # following across servers.
    SAKER_FOLLOW_FEDERATION_ENABLED=false
  else
    echo "Saker needs a domain name that already points at this server, with ports 80 and 443 open."
    echo "The HTTPS certificate is then obtained and renewed automatically."
  fi
  ask SAKER_DOMAIN "Domain name (for example fit.example.com)"
  SAKER_DOMAIN="${SAKER_DOMAIN,,}"
  if [[ ! "$SAKER_DOMAIN" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]]; then
    echo "\"$SAKER_DOMAIN\" is not a domain name. An IP address will not work: phones need HTTPS, and HTTPS needs a name." >&2
    exit 1
  fi
  SAKER_ORIGIN="https://$SAKER_DOMAIN"
  SAKER_SITE_ADDRESS="$SAKER_DOMAIN"
  SAKER_HTTP_BIND=80
  SAKER_HTTPS_BIND=443
  if $behind_proxy; then
    # Something else (a tunnel or a reverse proxy) already serves HTTPS for the
    # domain and forwards to http://127.0.0.1:8000. Saker then asks for no
    # certificate and opens no public ports.
    SAKER_SITE_ADDRESS=http://localhost:80
    SAKER_HTTP_BIND=127.0.0.1:8080
    SAKER_HTTPS_BIND=127.0.0.1:8443
    SAKER_LOOPBACK_HOST=saker-loopback.invalid
  fi
fi

ask SAKER_OPERATOR_NAME "Name shown to people who connect (you or your group)" "Saker Community Server"
ask SAKER_SUPPORT_CONTACT "How people on this server can reach you (email or link)" "Ask the person who runs this server"
ask SAKER_PRIVACY_NOTICE "One line on who can see data on this server" "This server is run privately. Its operator can access the data stored on it."

echo
echo "Email is optional. Without it, new accounts work at once, but password reset by email is unavailable."
ask SMTP_HOST "SMTP server (leave empty to skip email)"
SMTP_PORT="${SMTP_PORT:-}"; SMTP_USER="${SMTP_USER:-}"; SMTP_PASS="${SMTP_PASS:-}"; SMTP_SENDER="${SMTP_SENDER:-}"
SAKER_EMAIL_AUTOCONFIRM=true
if [[ -n "$SMTP_HOST" ]]; then
  ask SMTP_PORT "SMTP port" "587"
  ask SMTP_USER "SMTP user name"
  ask_secret SMTP_PASS "SMTP password"
  ask SMTP_SENDER "Address the emails come from"
  SAKER_EMAIL_AUTOCONFIRM=false
fi

echo
echo "AI is optional. With your own Anthropic API key, everyone on this server gets Saker's built-in AI."
echo "The key stays on this server and is never sent to the app. You pay Anthropic for the usage."
ask_secret ANTHROPIC_API_KEY "Anthropic API key (leave empty for no AI)"
SAKER_OPERATOR_AI_ENABLED=false
SAKER_AI_DAILY_BUDGET_USD="${SAKER_AI_DAILY_BUDGET_USD:-}"
if [[ -n "$ANTHROPIC_API_KEY" ]]; then
  if [[ ! "$ANTHROPIC_API_KEY" =~ ^sk-ant-[A-Za-z0-9_-]{16,256}$ ]]; then
    echo "That does not look like an Anthropic API key (it should start with sk-ant-)." >&2
    exit 1
  fi
  ask SAKER_AI_DAILY_BUDGET_USD "Most this server may spend on AI per day, in US dollars" "5"
  if [[ ! "$SAKER_AI_DAILY_BUDGET_USD" =~ ^[0-9]{1,4}(\.[0-9]{1,2})?$ ]]; then
    echo "The daily amount must be a number such as 5 or 2.50." >&2
    exit 1
  fi
  SAKER_OPERATOR_AI_ENABLED=true
fi
SAKER_AI_DAILY_BUDGET_USD="${SAKER_AI_DAILY_BUDGET_USD:-5}"

echo
echo "Weather in the app (optional). It uses an OpenWeatherMap key that you own."
ask_secret OWM_API_KEY "OpenWeatherMap API key (leave empty for no weather)"
SAKER_WEATHER_PROXY_ENABLED=false
if [[ -n "$OWM_API_KEY" ]]; then
  if [[ ! "$OWM_API_KEY" =~ ^[A-Za-z0-9]{16,64}$ ]]; then
    echo "That does not look like an OpenWeatherMap key." >&2
    exit 1
  fi
  SAKER_WEATHER_PROXY_ENABLED=true
fi

echo
echo "The website is optional: the saker.fit website for this server, at its own address."
echo "It needs a copy of the Saker website repository on this machine."
ask SAKER_WEBSITE_DIR "Folder with the Saker website repository (leave empty to skip)"
if [[ -n "$SAKER_WEBSITE_DIR" && ! -f "$SAKER_WEBSITE_DIR/deploy/self-hosted/Dockerfile" ]]; then
  echo "\"$SAKER_WEBSITE_DIR\" is not a copy of the Saker website repository." >&2
  exit 1
fi

for name in SAKER_WEBSITE_DIR SAKER_OPERATOR_NAME SAKER_SUPPORT_CONTACT SAKER_PRIVACY_NOTICE SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASS SMTP_SENDER; do
  one_line "$name" "${!name}"
done

b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }
random() { openssl rand -hex "$1"; }
make_key() { # make_key ROLE  -> a ten-year signed key for that database role
  local now head body
  now="$(date +%s)"
  head="$(printf '{"alg":"HS256","typ":"JWT"}' | b64url)"
  body="$(printf '{"iss":"supabase","role":"%s","iat":%s,"exp":%s}' "$1" "$now" "$((now + 315360000))" | b64url)"
  printf '%s.%s.%s' "$head" "$body" "$(printf '%s.%s' "$head" "$body" | openssl dgst -sha256 -hmac "$JWT_SECRET" -binary | b64url)"
}

JWT_SECRET="$(random 32)"
POSTGRES_PASSWORD="$(random 24)"
# A random version 4 UUID. openssl is the fallback where neither the kernel
# file nor uuidgen exists (Git Bash on Windows).
SAKER_INSTANCE_ID="$(cat /proc/sys/kernel/random/uuid 2>/dev/null || uuidgen 2>/dev/null | tr 'A-Z' 'a-z' || true)"
if [[ ! "$SAKER_INSTANCE_ID" =~ ^[0-9a-f-]{36}$ ]]; then
  hex="$(openssl rand -hex 16)"
  SAKER_INSTANCE_ID="${hex:0:8}-${hex:8:4}-4${hex:13:3}-a${hex:17:3}-${hex:20:12}"
fi
ANON_KEY="$(make_key anon)"
SERVICE_ROLE_KEY="$(make_key service_role)"

cat > .env <<ENV
# Saker Community Server settings, written by setup.sh on $(date -u +%Y-%m-%d).
# Keep this file private and back it up with your data: it holds this server's
# secrets and its permanent identity. Run ./start.sh after any change.

# --- Address ---
SAKER_DOMAIN="$SAKER_DOMAIN"
SAKER_ORIGIN="$SAKER_ORIGIN"
SAKER_SITE_ADDRESS="$SAKER_SITE_ADDRESS"
SAKER_LOOPBACK_HOST="${SAKER_LOOPBACK_HOST:-$SAKER_DOMAIN}"
SAKER_API_DB_PASSWORD="$(random 32)"
SAKER_FOLLOW_FEDERATION_ENABLED="${SAKER_FOLLOW_FEDERATION_ENABLED:-true}"
SAKER_CLUB_FEDERATION_ENABLED="${SAKER_CLUB_FEDERATION_ENABLED:-$SAKER_FOLLOW_FEDERATION_ENABLED}"
SAKER_HTTP_BIND="$SAKER_HTTP_BIND"
SAKER_HTTPS_BIND="$SAKER_HTTPS_BIND"

# --- Shown in the app before someone signs in ---
SAKER_OPERATOR_NAME="$SAKER_OPERATOR_NAME"
SAKER_SUPPORT_CONTACT="$SAKER_SUPPORT_CONTACT"
SAKER_PRIVACY_NOTICE="$SAKER_PRIVACY_NOTICE"

# --- Accounts ---
# Set to true once your own accounts exist to stop anyone else signing up.
SAKER_DISABLE_SIGNUP="false"
SAKER_EMAIL_AUTOCONFIRM="$SAKER_EMAIL_AUTOCONFIRM"
SMTP_HOST="$SMTP_HOST"
SMTP_PORT="${SMTP_PORT:-587}"
SMTP_USER="$SMTP_USER"
SMTP_PASS="$SMTP_PASS"
SMTP_SENDER="${SMTP_SENDER:-noreply@example.invalid}"

# --- AI with your own Anthropic key (stays on this server) ---
SAKER_OPERATOR_AI_ENABLED="$SAKER_OPERATOR_AI_ENABLED"
ANTHROPIC_API_KEY="$ANTHROPIC_API_KEY"
SAKER_AI_DAILY_BUDGET_USD="$SAKER_AI_DAILY_BUDGET_USD"
SAKER_WEATHER_PROXY_ENABLED="$SAKER_WEATHER_PROXY_ENABLED"
OWM_API_KEY="$OWM_API_KEY"

# --- Website (optional): a folder with the Saker website repository ---
SAKER_WEBSITE_DIR="$SAKER_WEBSITE_DIR"

# --- Food search (optional): a contact string Open Food Facts asks for ---
OFF_USER_AGENT=""

# --- Secrets and identity. Never change these after the first start. ---
SAKER_INSTANCE_ID="$SAKER_INSTANCE_ID"
JWT_SECRET="$JWT_SECRET"
POSTGRES_PASSWORD="$POSTGRES_PASSWORD"
ANON_KEY="$ANON_KEY"
SERVICE_ROLE_KEY="$SERVICE_ROLE_KEY"
S3_PROTOCOL_ACCESS_KEY_ID="$(random 16)"
S3_PROTOCOL_ACCESS_KEY_SECRET="$(random 32)"
ENV
chmod 600 .env

echo
if $tailscale_mode; then
  echo "Saved .env. Next:"
  echo "  1. In the Tailscale admin console, under DNS, turn on MagicDNS and HTTPS certificates."
  echo "  2. sudo tailscale serve --bg 8000"
  echo "  3. ./start.sh"
  echo "Phones need the Tailscale app, signed in to the same tailnet, to reach this server."
else
  echo "Saved .env. Next: ./start.sh"
fi
