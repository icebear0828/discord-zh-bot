#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

DEPLOY_SSH_HOST="${DEPLOY_SSH_HOST:-$(git config --get deploy.sshHost || true)}"
DEPLOY_REMOTE_USER="${DEPLOY_REMOTE_USER:-$(git config --get deploy.remoteUser || echo c)}"
DEPLOY_REMOTE_DIR="${DEPLOY_REMOTE_DIR:-/opt/zh-discord-bot}"
DEPLOY_SERVICE="${DEPLOY_SERVICE:-zh-discord-bot.service}"

if [[ -z "$DEPLOY_SSH_HOST" ]]; then
  echo "❌ [ship] DEPLOY_SSH_HOST is not configured. Run once locally: git config deploy.sshHost <your-ssh-alias>" >&2
  exit 1
fi

BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [[ "$BRANCH" != "main" ]]; then
  echo "❌ [ship] Current branch is '$BRANCH' (expected 'main'). Aborting." >&2
  exit 1
fi

if [[ "${DEPLOY_ALLOW_DIRTY:-0}" != "1" ]] && [[ -n "$(git status --porcelain)" ]]; then
  echo "❌ [ship] Working tree has uncommitted changes. Commit your changes before shipping:" >&2
  git status -sb >&2
  exit 1
fi

# Security redline: ensure private files are never tracked in the public repository
TRACKED_FORBIDDEN="$(git ls-files 'data/voice-chat.json' 'data/ai-packs/oc-presets.json' 'data/ai-packs/oc-poses.json' 'data/ai-packs/input-sanitizer.json' 'data/ai-packs/scripts/*' 'data/ai-chat-archive/*' '.env' '.env.*' | grep -v '^\.env\.example$' || true)"
if [[ -n "$TRACKED_FORBIDDEN" ]]; then
  echo "❌ [ship] Forbidden private file tracked by git:" >&2
  echo "$TRACKED_FORBIDDEN" >&2
  exit 1
fi

LOCAL_SHA="$(git rev-parse HEAD)"
LOCAL_SHORT="$(git rev-parse --short HEAD)"
echo "🚀 [ship] Deploying commit ${LOCAL_SHORT} (${LOCAL_SHA}) -> ${DEPLOY_REMOTE_DIR}"

if [[ "${DEPLOY_SKIP_TESTS:-0}" != "1" ]]; then
  echo "🔍 [ship] Running typecheck, lint, unit tests, and local build..."
  pnpm run typecheck
  pnpm run lint
  pnpm test
  pnpm run build
fi

if [[ "${DEPLOY_SKIP_PUSH:-0}" != "1" ]]; then
  echo "📤 [ship] Pushing main (${LOCAL_SHORT}) to GitHub..."
  if ! SKIP_POST_PUSH_HOOK=1 git push origin main; then
    echo "⚠️ [ship] HTTPS push failed; retrying over GitHub SSH..."
    SKIP_POST_PUSH_HOOK=1 git push git@github.com:icebear0828/discord-zh-bot.git main
    git update-ref refs/remotes/origin/main "$LOCAL_SHA"
  fi
fi

echo "📦 [ship] Syncing gitignored private AI packs (preserving remote custom cards & DB)..."
for pack_file in oc-presets.json oc-poses.json input-sanitizer.json presets/qwen-rp-chat.json presets/starlight-v1.json cards/baimaoji-sister.json; do
  local_pack="data/ai-packs/${pack_file}"
  if [[ -f "$local_pack" ]]; then
    remote_pack_dir="$(dirname "${DEPLOY_REMOTE_DIR}/data/ai-packs/${pack_file}")"
    ssh "$DEPLOY_SSH_HOST" "mkdir -p '${remote_pack_dir}' && chown ${DEPLOY_REMOTE_USER}:${DEPLOY_REMOTE_USER} '${remote_pack_dir}'"
    scp -q "$local_pack" "${DEPLOY_SSH_HOST}:${DEPLOY_REMOTE_DIR}/data/ai-packs/${pack_file}.tmp"
    ssh "$DEPLOY_SSH_HOST" "chown ${DEPLOY_REMOTE_USER}:${DEPLOY_REMOTE_USER} '${DEPLOY_REMOTE_DIR}/data/ai-packs/${pack_file}.tmp' && chmod 644 '${DEPLOY_REMOTE_DIR}/data/ai-packs/${pack_file}.tmp' && mv '${DEPLOY_REMOTE_DIR}/data/ai-packs/${pack_file}.tmp' '${DEPLOY_REMOTE_DIR}/data/ai-packs/${pack_file}'"
    echo "   ✓ synced ${pack_file}"
  fi
done

if [[ -f "data/voice-chat.json" ]]; then
  ssh "$DEPLOY_SSH_HOST" "mkdir -p '${DEPLOY_REMOTE_DIR}/data' && chown ${DEPLOY_REMOTE_USER}:${DEPLOY_REMOTE_USER} '${DEPLOY_REMOTE_DIR}/data'"
  scp -q "data/voice-chat.json" "${DEPLOY_SSH_HOST}:${DEPLOY_REMOTE_DIR}/data/voice-chat.json.tmp"
  ssh "$DEPLOY_SSH_HOST" "chown ${DEPLOY_REMOTE_USER}:${DEPLOY_REMOTE_USER} '${DEPLOY_REMOTE_DIR}/data/voice-chat.json.tmp' && chmod 600 '${DEPLOY_REMOTE_DIR}/data/voice-chat.json.tmp' && mv '${DEPLOY_REMOTE_DIR}/data/voice-chat.json.tmp' '${DEPLOY_REMOTE_DIR}/data/voice-chat.json'"
  echo "   ✓ synced data/voice-chat.json"
fi

echo "🔧 [ship] Pulling ${LOCAL_SHORT}, building dist + build-info.json, and restarting ${DEPLOY_SERVICE} (plus any enabled companion services)..."
ssh "$DEPLOY_SSH_HOST" "
  set -euo pipefail
  su - ${DEPLOY_REMOTE_USER} -c 'cd ${DEPLOY_REMOTE_DIR} && git fetch origin main && git checkout main && git reset --hard ${LOCAL_SHA} && pnpm install --frozen-lockfile && pnpm run build'
  systemctl restart ${DEPLOY_SERVICE}
  for extra_svc in \$(systemctl list-unit-files 'zh-discord-bot-*.service' --state=enabled --no-legend --no-pager | awk '{print \$1}'); do
    echo \"   ↻ restarting companion service: \${extra_svc}\"
    systemctl restart \"\${extra_svc}\"
  done
"

echo "🩺 [ship] Verifying remote service health, commit SHA, and private AI pack hashes..."
LOCAL_OC_HASH=""
if [[ -f "data/ai-packs/oc-presets.json" ]]; then
  LOCAL_OC_HASH="$(shasum -a 256 data/ai-packs/oc-presets.json | cut -c1-8)"
fi
LOCAL_POSES_HASH=""
if [[ -f "data/ai-packs/oc-poses.json" ]]; then
  LOCAL_POSES_HASH="$(shasum -a 256 data/ai-packs/oc-poses.json | cut -c1-8)"
fi
LOCAL_VOICE_HASH=""
if [[ -f "data/voice-chat.json" ]]; then
  LOCAL_VOICE_HASH="$(shasum -a 256 data/voice-chat.json | cut -c1-8)"
fi

sleep 2
VERIFY_OUT="$(ssh "$DEPLOY_SSH_HOST" "
  set -euo pipefail
  STATUS=\$(systemctl is-active ${DEPLOY_SERVICE})
  EXTRA_STATUSES=''
  for extra_svc in \$(systemctl list-unit-files 'zh-discord-bot-*.service' --state=enabled --no-legend --no-pager | awk '{print \$1}'); do
    es=\$(systemctl is-active \"\${extra_svc}\" || true)
    EXTRA_STATUSES=\"\${EXTRA_STATUSES}\${extra_svc}=\${es} \"
  done
  STT_STATUS='not-installed'
  if systemctl list-unit-files 'zh-stt.service' --no-legend --no-pager | grep -q '^zh-stt\.service'; then
    STT_STATUS=\$(systemctl is-active zh-stt.service || true)
  fi
  SEARXNG_STATUS='disabled'
  if [[ -f '${DEPLOY_REMOTE_DIR}/.env' ]]; then
    SEARCH_ENABLED_RAW=\$(awk '/^[[:space:]]*SEARCH_ENABLED[[:space:]]*=/ { sub(/^[^=]*=/, \"\"); sub(/[[:space:]]*#.*\$/, \"\"); gsub(/[\r\042\047]/, \"\"); gsub(/^[[:space:]]+|[[:space:]]+\$/, \"\"); val=tolower(\$0) } END { print val }' '${DEPLOY_REMOTE_DIR}/.env')
    SEARCH_BASE_URL_RAW=\$(awk '/^[[:space:]]*SEARCH_BASE_URL[[:space:]]*=/ { sub(/^[^=]*=/, \"\"); sub(/[[:space:]]+#.*\$/, \"\"); gsub(/[\r\042\047]/, \"\"); gsub(/^[[:space:]]+|[[:space:]]+\$/, \"\"); sub(/\/+\$/, \"\"); val=\$0 } END { print val }' '${DEPLOY_REMOTE_DIR}/.env')
    SEARCH_ACTIVE='false'
    if [[ \"\$SEARCH_ENABLED_RAW\" == 'false' || \"\$SEARCH_ENABLED_RAW\" == '0' || \"\$SEARCH_ENABLED_RAW\" == 'no' || \"\$SEARCH_ENABLED_RAW\" == 'off' ]]; then
      SEARCH_ACTIVE='false'
    elif [[ \"\$SEARCH_ENABLED_RAW\" == 'true' || \"\$SEARCH_ENABLED_RAW\" == '1' || \"\$SEARCH_ENABLED_RAW\" == 'yes' || \"\$SEARCH_ENABLED_RAW\" == 'on' || -n \"\$SEARCH_BASE_URL_RAW\" ]]; then
      SEARCH_ACTIVE='true'
    fi
    if [[ \"\$SEARCH_ACTIVE\" == 'true' ]]; then
      SEARCH_PROBE_BASE=\"\${SEARCH_BASE_URL_RAW:-http://127.0.0.1:18766}\"
      if curl -fsS --noproxy '127.0.0.1,localhost' --max-time 4 \"\${SEARCH_PROBE_BASE}/healthz\" >/dev/null 2>&1; then
        SEARXNG_STATUS='healthy'
      elif curl -fsS --noproxy '127.0.0.1,localhost' --max-time 4 \"\${SEARCH_PROBE_BASE}/search?q=ping&format=json\" 2>/dev/null | grep -q '\"results\"'; then
        SEARXNG_STATUS='healthy'
      else
        SEARXNG_STATUS='degraded'
      fi
    fi
  fi
  REMOTE_SHA=\$(su - ${DEPLOY_REMOTE_USER} -c 'git -C ${DEPLOY_REMOTE_DIR} rev-parse HEAD')
  BUILD_JSON=\$(cat ${DEPLOY_REMOTE_DIR}/dist/build-info.json)
  REMOTE_OC_HASH=''
  if [[ -f '${DEPLOY_REMOTE_DIR}/data/ai-packs/oc-presets.json' ]]; then
    REMOTE_OC_HASH=\$(sha256sum '${DEPLOY_REMOTE_DIR}/data/ai-packs/oc-presets.json' | cut -c1-8)
  fi
  REMOTE_POSES_HASH=''
  if [[ -f '${DEPLOY_REMOTE_DIR}/data/ai-packs/oc-poses.json' ]]; then
    REMOTE_POSES_HASH=\$(sha256sum '${DEPLOY_REMOTE_DIR}/data/ai-packs/oc-poses.json' | cut -c1-8)
  fi
  REMOTE_VOICE_HASH=''
  if [[ -f '${DEPLOY_REMOTE_DIR}/data/voice-chat.json' ]]; then
    REMOTE_VOICE_HASH=\$(sha256sum '${DEPLOY_REMOTE_DIR}/data/voice-chat.json' | cut -c1-8)
  fi
  BOOT_LOG=\$(journalctl -u ${DEPLOY_SERVICE} -n 25 --no-pager | grep -E '\\[boot\\]|\\[bot\\]' | tail -n 2 || true)
  printf 'STATUS=%s\nEXTRA_STATUSES=%s\nSTT_STATUS=%s\nSEARXNG_STATUS=%s\nREMOTE_SHA=%s\nREMOTE_OC_HASH=%s\nREMOTE_POSES_HASH=%s\nREMOTE_VOICE_HASH=%s\nBUILD_JSON=%s\nBOOT_LOG=%s\n' \"\$STATUS\" \"\${EXTRA_STATUSES:-none}\" \"\$STT_STATUS\" \"\$SEARXNG_STATUS\" \"\$REMOTE_SHA\" \"\$REMOTE_OC_HASH\" \"\$REMOTE_POSES_HASH\" \"\$REMOTE_VOICE_HASH\" \"\$(echo \"\$BUILD_JSON\" | tr -d '\n')\" \"\$BOOT_LOG\"
")"

echo "$VERIFY_OUT"

if ! grep -q "^STATUS=active$" <<<"$VERIFY_OUT"; then
  echo "❌ [ship] Service ${DEPLOY_SERVICE} is NOT active!" >&2
  exit 1
fi
if grep -q "^EXTRA_STATUSES=.*=inactive\|^EXTRA_STATUSES=.*=failed\|^EXTRA_STATUSES=.*=activating" <<<"$VERIFY_OUT"; then
  echo "❌ [ship] A companion service is NOT active!" >&2
  exit 1
fi
if ! grep -q "^REMOTE_SHA=${LOCAL_SHA}$" <<<"$VERIFY_OUT"; then
  echo "❌ [ship] Remote git SHA mismatch (expected ${LOCAL_SHA})!" >&2
  exit 1
fi
if [[ -n "$LOCAL_OC_HASH" ]] && ! grep -q "^REMOTE_OC_HASH=${LOCAL_OC_HASH}$" <<<"$VERIFY_OUT"; then
  echo "❌ [ship] Remote oc-presets.json hash mismatch (expected ${LOCAL_OC_HASH})!" >&2
  exit 1
fi
if [[ -n "$LOCAL_POSES_HASH" ]] && ! grep -q "^REMOTE_POSES_HASH=${LOCAL_POSES_HASH}$" <<<"$VERIFY_OUT"; then
  echo "❌ [ship] Remote oc-poses.json hash mismatch (expected ${LOCAL_POSES_HASH})!" >&2
  exit 1
fi
if [[ -n "$LOCAL_VOICE_HASH" ]] && ! grep -q "^REMOTE_VOICE_HASH=${LOCAL_VOICE_HASH}$" <<<"$VERIFY_OUT"; then
  echo "❌ [ship] Remote voice-chat.json hash mismatch (expected ${LOCAL_VOICE_HASH})!" >&2
  exit 1
fi

SEARXNG_STATUS="$(grep '^SEARXNG_STATUS=' <<<"$VERIFY_OUT" | head -n 1 | cut -d= -f2- || true)"
if [[ "$SEARXNG_STATUS" == "degraded" ]]; then
  echo "⚠️ [ship] SearXNG sidecar is degraded (bot stays active with graceful fallback; check 'docker logs zh-searxng')" >&2
elif [[ "$SEARXNG_STATUS" == "disabled" ]]; then
  echo "ℹ️ [ship] SearXNG sidecar is disabled in remote .env (skipping health check)"
fi

echo "✅ [ship] Live in production: commit ${LOCAL_SHORT} (OC hash: ${LOCAL_OC_HASH:-none}, poses hash: ${LOCAL_POSES_HASH:-none}, voice hash: ${LOCAL_VOICE_HASH:-none}, searxng: ${SEARXNG_STATUS:-unknown})"
