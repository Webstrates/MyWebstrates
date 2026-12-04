#!/bin/sh
# Builds an automerge-repo 2 version of the app (default: main, i.e. what users run today) into
# .cache/v2-dist, for test/functional/storageMigration.test.js.
# Usage: scripts/buildV2Dist.sh [commit]
set -e
COMMIT=${1:-main}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT="$ROOT/.cache/v2-dist"
TREE="$(mktemp -d)/v2"
git -C "$ROOT" worktree add -q --detach "$TREE" "$COMMIT"
trap 'git -C "$ROOT" worktree remove --force "$TREE"' EXIT
cd "$TREE"
npm install --silent --no-audit --no-fund
npm run build
rm -rf "$OUT"
mkdir -p "$(dirname "$OUT")"
cp -R dist "$OUT"
echo "Built $COMMIT ($(git rev-parse --short HEAD)) into $OUT"
