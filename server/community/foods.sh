#!/usr/bin/env bash
# Loads the verified food list (USDA FoodData Central: Foundation, SR Legacy and
# Survey foods, about 14,000 foods, public domain) into this server and turns
# it on, so food search shows "verified" USDA foods as on Saker Cloud.
#
#   ./foods.sh          download (about 22 MB), check, build and load; then restart the server
#   ./foods.sh --off    hide the list again (the data stays; run ./foods.sh to show it)
#
# Run it again to reload. Readers keep the old list until the new one is
# complete. Barcodes of packaged foods also use USDA when FDC_API_KEY (a free key
# from https://fdc.nal.usda.gov/api-key-signup) is set in .env.
set -euo pipefail
cd "$(dirname "$0")"
# Git Bash on Windows would rewrite container paths such as /work.
export MSYS_NO_PATHCONV=1
command -v sha256sum >/dev/null || sha256sum() { shasum -a 256 "$@"; }
[[ -e .env ]] || { echo "Run ./setup.sh first." >&2; exit 1; }

set_env_value() { # set_env_value NAME VALUE: replaces the line NAME="..." in .env
  local tmp=".env.tmp.$$"
  ( umask 077
    awk -v name="$1" -v value="$2" 'BEGIN { done = 0 }
      index($0, name "=") == 1 { print name "=\"" value "\""; done = 1; next }
      { print }
      END { if (!done) print name "=\"" value "\"" }' .env > "$tmp" )
  mv "$tmp" .env
}

# start.sh knows this server's settings (ready-made images, the website, a
# tunnel); starting the API alone would drop them.
restart_server() {
  echo "Restarting the server with the new setting..."
  ./start.sh >/dev/null || { echo "The server did not start again. Run ./start.sh to see why." >&2; exit 1; }
}

if [[ "${1:-}" == "--off" ]]; then
  set_env_value SAKER_FOOD_CATALOG_ENABLED false
  restart_server
  echo "The verified food list is hidden. Run ./foods.sh to show it again."
  exit 0
fi
[[ $# -eq 0 ]] || { echo "Usage: ./foods.sh [--off]" >&2; exit 2; }

docker compose exec -T db pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 ||
  { echo "The server is not running. Start it with ./start.sh first." >&2; exit 1; }

# The USDA files this kit was checked with. FDC publishes no checksums and
# rebuilds its zip files now and then, so the files inside them are checked: a
# file that differs (a new release, or a damaged download) is refused rather
# than loaded.
base="https://fdc.nal.usda.gov/fdc-datasets"
zips=(
  FoodData_Central_foundation_food_json_2026-10-29.zip
  FoodData_Central_sr_legacy_food_json_2018-04.zip
  FoodData_Central_survey_food_json_2024-10-31.zip
  FoodData_Central_foundation_food_csv_2026-10-29.zip
)
checked=(
  "FoodData_Central_foundation_food_json_2026-10-29.json 990e7731dcec30cecbbb212896a0fe4333f38c65ce7f525e2b679f0dc27658a1"
  "FoodData_Central_sr_legacy_food_json_2018-04.json 70d4235ae3a2bdf48a7b9eaa1286a83fa67b6f3270436c9ce8b008213f500129"
  "surveyDownload.json 2e7eb9fda92adf1d4d784dba5eaa3a7fd4418cd86ccff383c7c9294d79e9b808"
  "nutrient.csv 226ba937d1a73e8c87bd7fdcdd577524699bef4025c9232ee474b7d3083498ff"
)
# The same images the kit already uses: Caddy's (for unzip) and the Saker API's Node.
caddy_image="$(sed -n 's/^ *image: \(caddy:.*\)$/\1/p' docker-compose.yml | head -1)"
node_image="$(sed -n 's/^FROM \(node:[^ ]*\) AS builder$/\1/p' ../saker-api/Dockerfile | head -1)"
[[ -n "$caddy_image" && -n "$node_image" ]] || { echo "Could not find the kit's images." >&2; exit 1; }

work="$PWD/foods-data"
rm -rf "$work"
mkdir -p "$work/download" "$work/files" "$work/out"
trap 'rm -rf "$work"' EXIT

echo "Downloading the USDA food lists..."
for name in "${zips[@]}"; do
  curl -fsSL --retry 3 --max-filesize 100000000 -o "$work/download/$name" "$base/$name" ||
    { echo "Could not download $base/$name" >&2; exit 1; }
done

echo "Unpacking..."
docker run --rm -v "$work:/work" --user "$(id -u):$(id -g)" --entrypoint sh "$caddy_image" -c \
  'cd /work/files && for f in /work/download/*.zip; do unzip -oq "$f"; done'
for entry in "${checked[@]}"; do
  name="${entry%% *}" sum="${entry##* }"
  found="$(cd "$work/files" && find . -type f -name "$name" | head -1)"
  if [[ -z "$found" || "$(sha256sum "$work/files/$found" | cut -d' ' -f1)" != "$sum" ]]; then
    echo "USDA's $name is not the file this kit was checked with (USDA may have published a new release)." >&2
    echo "Nothing changed. Update the kit (./update.sh) and try again." >&2
    exit 1
  fi
  path="/work/files/${found#./}"
  case "$name" in
    *foundation_food_json*) foundation="$path" ;;
    *sr_legacy*) sr_legacy="$path" ;;
    surveyDownload.json) survey="$path" ;;
    nutrient.csv) nutrients="$path" ;;
  esac
done
echo "Building the food list (a minute or two)..."
docker run --rm -v "$work:/work" -v "$PWD/../../scripts/catalog:/catalog:ro" --user "$(id -u):$(id -g)" \
  "$node_image" node --max-old-space-size=3072 /catalog/import_fdc.mjs \
  --foundation "$foundation" --foundation-version 2026-10-29 \
  --sr-legacy "$sr_legacy" --sr-legacy-version 2018-04 \
  --fndds "$survey" --fndds-version 2024-10-31 \
  --nutrient-csv "$nutrients" --pack-date 2026-11-08 --out /work/out >/dev/null

echo "Loading it into the database..."
db="$(docker compose ps -q db)"
docker exec "$db" rm -rf /tmp/saker-foods
docker exec "$db" mkdir -p /tmp/saker-foods
for f in food_catalog.csv food_catalog_portions.csv nutrient_codes.csv; do
  docker cp "$work/out/$f" "$db:/tmp/saker-foods/$f" >/dev/null
done
docker cp ../../scripts/catalog/load_catalog.sql "$db:/tmp/saker-foods/load_catalog.sql" >/dev/null
docker exec -w /tmp/saker-foods "$db" psql -U supabase_admin -d postgres -X -q -v ON_ERROR_STOP=1 \
  -f load_catalog.sql >/dev/null
docker exec "$db" rm -rf /tmp/saker-foods
count="$(docker compose exec -T db psql -U postgres -d postgres -Atc 'select count(*) from public.food_catalog')"

set_env_value SAKER_FOOD_CATALOG_ENABLED true
restart_server
echo "Loaded $count verified foods (USDA FoodData Central, public domain). Food search shows them now."
