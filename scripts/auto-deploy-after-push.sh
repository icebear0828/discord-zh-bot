#!/usr/bin/env bash
set -euo pipefail

TARGET_SHA="${1:-}"
REMOTE_NAME="${2:-origin}"

if [[ -z "$TARGET_SHA" ]]; then
  exit 0
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

LOCK_DIR=".git/auto-deploy.lock"
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  echo "[auto-deploy] Another auto-deploy is already running; skipping duplicate trigger."
  exit 0
fi
trap 'rmdir "$LOCK_DIR" 2>/dev/null || true' EXIT

echo "[auto-deploy] Waiting for ${REMOTE_NAME}/main to reach ${TARGET_SHA:0:7}..."
REACHED=0
for _ in {1..45}; do
  sleep 1
  REMOTE_HEAD="$(git ls-remote "$REMOTE_NAME" refs/heads/main 2>/dev/null | awk '{print $1}' || true)"
  if [[ "$REMOTE_HEAD" == "$TARGET_SHA" ]]; then
    REACHED=1
    break
  fi
done

if [[ "$REACHED" != "1" ]]; then
  echo "[auto-deploy] ${REMOTE_NAME}/main did not reach ${TARGET_SHA:0:7} within 45s (push may have failed); aborting deploy."
  exit 1
fi

echo "[auto-deploy] Push confirmed on ${REMOTE_NAME}/main (${TARGET_SHA:0:7}). Deploying to server..."
DEPLOY_SKIP_TESTS=1 DEPLOY_SKIP_PUSH=1 DEPLOY_ALLOW_DIRTY=1 bash "$ROOT_DIR/scripts/ship.sh"
