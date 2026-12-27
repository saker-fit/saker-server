#!/usr/bin/env bash
# Starts (or updates) the Saker Community Server and waits until it answers.
set -euo pipefail
cd "$(dirname "$0")"
[[ -e .env ]] || { echo "Run ./setup.sh first." >&2; exit 1; }
command -v sha256sum >/dev/null || sha256sum() { shasum -a 256 "$@"; }
env_value() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- | tr -d '"\r' || true; }
set_env_value() { # set_env_value NAME VALUE: replaces the line NAME="..." in .env
  local tmp=".env.tmp.$$"
  ( umask 077
    awk -v name="$1" -v value="$2" 'BEGIN { done = 0 }
      index($0, name "=") == 1 { print name "=\"" value "\""; done = 1; next }
      { print }
      END { if (!done) print name "=\"" value "\"" }' .env > "$tmp" )
  mv "$tmp" .env
}

# Version 0.10.x's update.sh answers a failed update with commands that run its
# own restore.sh, which leaves the database more open than it should be. This
# is printed just before that.
after_failure() {
  local status=$? previous version backup
  (( status == 0 )) && return
  previous="$(git rev-parse -q --verify '@{-1}^{commit}' 2>/dev/null || true)"
  version="$(git show "$previous:server/community/VERSION" 2>/dev/null || true)"
  [[ -n "$previous" && "$version" =~ ^0\.([0-9]|10)\. ]] || return
  backup="$(find backups -maxdepth 1 -type d -name 'saker-*' 2>/dev/null | sort | tail -1)"
  {
    echo
    echo "Your data is kept. Fix what is shown above, then run ./start.sh again."
    echo "Do NOT run the restore.sh of version $version, even if a message below says so: it leaves"
    echo "the database more open than it should be. To go back to $version, run instead:"
    echo "  cp restore.sh restore-latest.sh && git checkout $previous && bash restore-latest.sh ${backup:-backups/saker-<time>}"
  } >&2
}
trap after_failure EXIT

# A server set up before the Saker API had its own database sign-in gets the
# password for it here, so an update needs no new setup.
if ! grep -q '^SAKER_API_DB_PASSWORD=' .env; then
  printf 'SAKER_API_DB_PASSWORD="%s"\n' "$(openssl rand -hex 32)" >> .env
fi

profiles=()
# The website runs when SAKER_WEBSITE_DIR names a copy of the website repository.
website_dir="$(env_value SAKER_WEBSITE_DIR)"
if [[ -n "$website_dir" ]]; then
  if [[ ! -f "$website_dir/deploy/self-hosted/Dockerfile" ]]; then
    echo "SAKER_WEBSITE_DIR is \"$website_dir\", which is not a copy of the Saker website repository." >&2
    exit 1
  fi
  profiles+=(web)
  export SAKER_WEBSITE_ENABLED=true
else
  export SAKER_WEBSITE_ENABLED=false
fi

# With sign-ups closed the app must not ask for an invite code that cannot help.
if [[ "$(env_value SAKER_DISABLE_SIGNUP)" == "true" ]]; then
  export SAKER_SIGNUP_INVITE_ONLY=false
fi

# With a Cloudflare quick tunnel the address is only known once the tunnel is
# up, and it changes whenever the tunnel restarts. Start the tunnel first,
# read its address, and write it into .env before the rest starts.
if [[ "$(env_value SAKER_QUICK_TUNNEL)" == "true" ]]; then
  profiles+=(quick-tunnel)
  echo "Starting the quick tunnel..."
  COMPOSE_PROFILES=quick-tunnel docker compose up -d tunnel
  tunnel_host=""
  for _ in $(seq 1 45); do
    tunnel_host="$(docker compose exec -T caddy wget -q -O - http://tunnel:20241/quicktunnel 2>/dev/null \
      | sed -n 's/.*"hostname":"\([a-z0-9.-]*\.trycloudflare\.com\)".*/\1/p' || true)"
    [[ -n "$tunnel_host" ]] && break
    sleep 2
  done
  if [[ -z "$tunnel_host" ]]; then
    echo "The quick tunnel did not get an address. Check that this computer can reach the internet," >&2
    echo "then run ./start.sh again. Details: docker compose logs tunnel" >&2
    exit 1
  fi
  old_host="$(env_value SAKER_DOMAIN)"
  if [[ "$old_host" != "$tunnel_host" ]]; then
    set_env_value SAKER_DOMAIN "$tunnel_host"
    set_env_value SAKER_ORIGIN "https://$tunnel_host"
    if [[ "$old_host" != "quick-tunnel.invalid" ]]; then
      address_changed="$old_host"
    fi
  fi
fi
if [[ -n "$(env_value SAKER_CLOUDFLARE_TUNNEL_TOKEN)" ]]; then
  profiles+=(cloudflare-tunnel)
fi
export COMPOSE_PROFILES="$(IFS=,; echo "${profiles[*]:-}")"

# Each release has ready-made images of the two parts that are otherwise built
# here (the Saker API and the file storage), for PCs (amd64) and Raspberry Pi
# and other ARM computers (arm64). They save the 10 to 20 minute first build.
# SAKER_IMAGES in .env: "auto" (the default) uses them when they can be
# downloaded and builds otherwise, "build" always builds here (use it when you
# change the code), "prebuilt" stops if they cannot be downloaded.
images_mode="$(env_value SAKER_IMAGES)"
images_mode="${images_mode:-auto}"
registry="$(env_value SAKER_IMAGE_REGISTRY)"
registry="${registry:-ghcr.io/saker-fit}"
kit_version="$(tr -d '[:space:]' < VERSION)"
build_flag=--build
case "$images_mode" in
  auto|prebuilt)
    echo "Looking for the ready-made images of version $kit_version..."
    if docker pull -q "$registry/saker-community-api:$kit_version" >/dev/null 2>&1 &&
       docker pull -q "$registry/saker-community-storage:$kit_version" >/dev/null 2>&1; then
      export SAKER_API_IMAGE="$registry/saker-community-api:$kit_version"
      export SAKER_STORAGE_IMAGE="$registry/saker-community-storage:$kit_version"
      build_flag=--no-build
      # The website is built for this server's own address, so it is always built here.
      if [[ -n "$website_dir" ]]; then docker compose build web; fi
    elif [[ "$images_mode" == prebuilt ]]; then
      echo "The ready-made images of version $kit_version could not be downloaded from $registry." >&2
      echo "Check the internet connection, or set SAKER_IMAGES=\"auto\" in .env to build them here." >&2
      exit 1
    else
      echo "None found; building them on this computer (the first time takes 10 to 20 minutes)."
    fi ;;
  build) ;;
  *) echo "SAKER_IMAGES in .env must be auto, build or prebuilt." >&2; exit 1 ;;
esac

started="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
docker compose up -d "$build_flag" --remove-orphans --quiet-pull

# Caddy reads its Caddyfile only when it starts. When the file changed since
# the last start, restart Caddy, then the containers that share its network
# (they lose it when Caddy restarts).
caddy_hash="$(sha256sum Caddyfile | cut -d' ' -f1)"
if [[ "$(cat .caddyfile.sha256 2>/dev/null || true)" != "$caddy_hash" ]]; then
  docker compose restart caddy
  docker compose restart api
  if [[ -n "$website_dir" ]]; then docker compose restart web; fi
  printf '%s\n' "$caddy_hash" > .caddyfile.sha256
fi

origin="$(env_value SAKER_ORIGIN)"
# Asks for this server at its public address, as a phone does. A new
# certificate or tunnel can need a moment, so it tries for about a minute.
public_address_answers() {
  local instance
  instance="$(env_value SAKER_INSTANCE_ID)"
  for _ in $(seq 1 12); do
    if curl -fsS -m 5 "$origin/.well-known/saker" 2>/dev/null | grep -qF "$instance"; then return 0; fi
    sleep 3
  done
  return 1
}
echo "Waiting for the server to answer..."
for _ in $(seq 1 90); do
  if docker compose exec -T caddy wget -q -O /dev/null http://127.0.0.1:8000/.well-known/saker 2>/dev/null; then
    echo
    echo "Saker Community Server $(cat VERSION) is running."
    # The server itself is fine here. Whether phones reach it is a separate
    # question: some home routers do not let a computer open its own public
    # address, so a missing answer is a warning and not a failure.
    if [[ "$origin" == https://* ]] && command -v curl >/dev/null; then
      echo "Checking its public address..."
      if ! public_address_answers; then
        echo
        echo "WARNING: $origin did not answer from this computer, so phones may not be able to connect."
        echo "Open $origin/.well-known/saker on a phone with Wi-Fi off (for private"
        echo "Tailscale: with Tailscale on). If text with this server's name shows, all is well: some"
        echo "home routers do not let a computer open its own public address. If it does not, check:"
        if [[ -n "$(env_value SAKER_CLOUDFLARE_TUNNEL_TOKEN)" ]]; then
          echo "  - the tunnel's public hostname is ${origin#https://} -> http://caddy:8000"
          echo "  - docker compose logs --tail 30 cloudflare-tunnel"
        elif [[ "$(env_value SAKER_QUICK_TUNNEL)" == "true" ]]; then
          echo "  - docker compose logs --tail 30 tunnel, then run ./start.sh again"
        elif [[ "$(env_value SAKER_SITE_ADDRESS)" == http://* ]]; then
          echo "  - your proxy, tunnel or Tailscale is running and sends ${origin#https://} to http://$(env_value SAKER_LOCAL_BIND)"
        else
          echo "  - ${origin#https://} points at this computer's public IP address"
          echo "  - ports 80 and 443 are open and forwarded to this computer"
          echo "  - docker compose logs --tail 30 caddy (it says why there is no certificate)"
        fi
        echo
      fi
    fi
    echo "In the Saker app choose \"Use my own server\" and enter: ${origin#https://}"
    if [[ "$(env_value SAKER_DISABLE_SIGNUP)" == "true" ]]; then
      echo "Sign-ups are closed: add each account with ./users.sh add EMAIL"
    elif [[ "$(env_value SAKER_INVITE_ONLY)" == "true" ]]; then
      echo "Signing up needs an invite code: make one with ./users.sh invite"
    fi
    if [[ -n "${address_changed:-}" ]]; then
      echo
      echo "The quick tunnel's address changed (it was $address_changed)."
      echo "On each phone: on the sign-in screen tap Server: ... Change, enter the new address,"
      echo "and sign in again. Accounts and data on this server are kept."
    fi
    if [[ "$(env_value SAKER_QUICK_TUNNEL)" == "true" ]]; then
      echo "This address lasts until the tunnel or this computer restarts. Then run ./start.sh"
      echo "again for the new one. For an address that never changes, see the README (Tailscale Funnel)."
    fi
    if [[ -n "$website_dir" ]]; then
      echo "The website is at ${origin} (it can take a minute longer the first time)."
    fi
    # From migrate.sh, in this start only. Not grep -q: it stops reading early, and
    # with pipefail that would look like no match.
    if docker compose logs --since "$started" --no-log-prefix migrate 2>/dev/null | grep '^Closed database access that was too wide' >/dev/null; then
      echo
      echo "This server's database was more open than it should be: a backup had been restored on it"
      echo "with version 0.10.x of this kit. That is fixed now. See \"If you ever restored a backup\""
      echo "in the README."
    fi
    # Content reports reach nobody but the operator: say when some are waiting.
    open_reports="$(docker compose exec -T db psql -U supabase_admin -d postgres -X -Atq -c \
      "SELECT (SELECT count(*) FROM public.content_reports WHERE status = 'open')
            + (SELECT count(*) FROM saker_fed.reports WHERE status = 'open')" 2>/dev/null || true)"
    if [[ "$open_reports" =~ ^[1-9][0-9]*$ ]]; then
      echo
      if [[ -n "$website_dir" ]]; then
        echo "$open_reports content report(s) are waiting: ${origin}/ops/reports (an admin account; ./users.sh admin EMAIL)."
      else
        echo "$open_reports content report(s) are waiting. Review them on this server's website at /ops/reports"
        echo "(turn the website on with SAKER_WEBSITE_DIR, see the README, and ./users.sh admin EMAIL)."
      fi
    fi
    exit 0
  fi
  if [[ "$(docker compose ps -a --format '{{.Service}} {{.State}} {{.ExitCode}}' migrate 2>/dev/null)" =~ ^migrate\ exited\ [1-9] ]]; then
    echo "The database setup failed. Details:" >&2
    docker compose logs --tail 30 migrate >&2
    exit 1
  fi
  sleep 2
done
echo "The server did not answer in time. Check: docker compose ps, docker compose logs" >&2
exit 1
