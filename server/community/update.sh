#!/usr/bin/env bash
# Updates this server to a released version of the kit.
#
#   ./update.sh          the newest release
#   ./update.sh 0.9.1    a given release
#
# Releases are the git tags community-server-v<version>. The update makes a
# backup first, switches this copy of the repository to the release, and runs
# ./start.sh, which applies new database changes once each. Going back to an
# older release is refused: its code would not know the newer database.
set -euo pipefail
cd "$(dirname "$0")"
[[ -e .env ]] || { echo "Run ./setup.sh first." >&2; exit 1; }
command -v git >/dev/null || { echo "Please install git first." >&2; exit 1; }

if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
  echo "This copy of the repository has local changes:" >&2
  git status --short --untracked-files=no >&2
  echo "Undo or commit them, then run ./update.sh again." >&2
  exit 1
fi

echo "Looking for releases..."
git fetch --tags --quiet origin
if [[ -n "${1:-}" ]]; then
  tag="community-server-v${1#v}"
  git rev-parse -q --verify "refs/tags/$tag" >/dev/null || { echo "There is no release $1." >&2; exit 1; }
else
  tag="$(git tag -l 'community-server-v*' --sort=-v:refname | head -1)"
  [[ -n "$tag" ]] || { echo "No releases found." >&2; exit 1; }
fi
target="${tag#community-server-v}"
current="$(cat VERSION)"
target_version="$(git show "$tag:server/community/VERSION" 2>/dev/null || echo "$target")"

if [[ "$target_version" == "$current" && "$(git rev-parse HEAD)" == "$(git rev-parse "$tag^{commit}")" ]]; then
  echo "Already on version $current."
  exit 0
fi
if [[ "$(printf '%s\n%s\n' "$current" "$target_version" | sort -V | tail -1)" != "$target_version" ]]; then
  echo "Version $target_version is older than this server ($current). Going back is not supported." >&2
  exit 1
fi

previous="$(git rev-parse HEAD)"
echo "Backing up before the update..."
./backup.sh
backup="$(find backups -maxdepth 1 -type d -name 'saker-*' | sed 's|.*/||' | sort | tail -1)"

echo "Updating from $current to $target_version (commit $(git rev-parse --short=12 "$tag^{commit}"))..."
git -c advice.detachedHead=false checkout --quiet "$tag"
if ! ./start.sh; then
  echo >&2
  echo "The update did not start cleanly. Your data is kept: fix what is shown above and run ./start.sh again." >&2
  # With this version's restore.sh, not the older one the checkout brings back:
  # an older one can leave the database more open than it should be.
  echo "Or go back to $current:" >&2
  echo "  cp restore.sh restore-latest.sh && git checkout $previous && bash restore-latest.sh backups/$backup" >&2
  exit 1
fi
echo "Updated to version $target_version. The backup from before the update is backups/$backup."
