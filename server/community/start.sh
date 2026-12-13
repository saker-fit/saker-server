#!/usr/bin/env bash
# Starts (or updates) the Saker Community Server and waits until it answers.
set -euo pipefail
cd "$(dirname "$0")"
[[ -e .env ]] || { echo "Run ./setup.sh first." >&2; exit 1; }

# A server set up before the Saker API had its own database sign-in gets the
# password for it here, so an update needs no new setup.
if ! grep -q '^SAKER_API_DB_PASSWORD=' .env; then
  printf 'SAKER_API_DB_PASSWORD="%s"\n' "$(openssl rand -hex 32)" >> .env
fi

# The website runs when SAKER_WEBSITE_DIR names a copy of the website repository.
website_dir="$(grep -E '^SAKER_WEBSITE_DIR=' .env | cut -d= -f2- | tr -d '"' || true)"
if [[ -n "$website_dir" ]]; then
  if [[ ! -f "$website_dir/deploy/self-hosted/Dockerfile" ]]; then
    echo "SAKER_WEBSITE_DIR is \"$website_dir\", which is not a copy of the Saker website repository." >&2
    exit 1
  fi
  export COMPOSE_PROFILES=web
  export SAKER_WEBSITE_ENABLED=true
else
  export SAKER_WEBSITE_ENABLED=false
fi

docker compose up -d --build --remove-orphans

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

origin="$(grep -E '^SAKER_ORIGIN=' .env | cut -d= -f2- | tr -d '"')"
echo "Waiting for the server to answer..."
for _ in $(seq 1 90); do
  if docker compose exec -T caddy wget -q -O /dev/null http://127.0.0.1:8000/.well-known/saker 2>/dev/null; then
    echo
    echo "Saker Community Server $(cat VERSION) is running."
    echo "In the Saker app choose \"Use my own server\" and enter: ${origin#https://}"
    if [[ -n "$website_dir" ]]; then
      echo "The website is at ${origin} (it can take a minute longer the first time)."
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
