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

SSH_CTL_DIR="/tmp/zh-bot-ship-mux.$$"
mkdir -p "$SSH_CTL_DIR"
chmod 700 "$SSH_CTL_DIR"
SSH_CTL_PATH="${SSH_CTL_DIR}/s"
cleanup_ship_mux() {
  command ssh -o ControlPath="$SSH_CTL_PATH" -O exit "$DEPLOY_SSH_HOST" >/dev/null 2>&1 || true
  rm -rf "$SSH_CTL_DIR"
}
trap cleanup_ship_mux EXIT

ssh() {
  command ssh -o ControlMaster=auto -o ControlPath="$SSH_CTL_PATH" -o ControlPersist=120 "$@"
}

scp() {
  command scp -o ControlMaster=auto -o ControlPath="$SSH_CTL_PATH" -o ControlPersist=120 "$@"
}

REMOTE_ROLE_HELPERS="$(cat <<'EOF'
run_priv() {
  if [[ "$(id -u)" -eq 0 ]]; then
    "$@"
  else
    sudo "$@"
  fi
}
ensure_owner() {
  local target_user="$1"
  shift
  if [[ "$(id -u)" -eq 0 ]]; then
    chown "${target_user}:${target_user}" "$@"
  elif [[ "$(id -un)" != "$target_user" ]]; then
    sudo chown "${target_user}:${target_user}" "$@"
  fi
}
run_as_app() {
  local target_user="$1"
  local cmd="$2"
  if [[ "$(id -un)" == "$target_user" ]]; then
    bash -lc "$cmd"
  elif [[ "$(id -u)" -eq 0 ]]; then
    su - "$target_user" -c "$cmd"
  else
    sudo -u "$target_user" -H bash -lc "$cmd"
  fi
}
EOF
)"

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

echo "📦 [ship] Syncing gitignored private AI packs (preserving remote custom cards, .history & DB)..."
for pack_file in oc-presets.json oc-poses.json input-sanitizer.json cards/baimaoji-sister.json; do
  local_pack="data/ai-packs/${pack_file}"
  if [[ -f "$local_pack" ]]; then
    remote_pack_dir="$(dirname "${DEPLOY_REMOTE_DIR}/data/ai-packs/${pack_file}")"
    ssh "$DEPLOY_SSH_HOST" "${REMOTE_ROLE_HELPERS}
mkdir -p '${remote_pack_dir}' && ensure_owner '${DEPLOY_REMOTE_USER}' '${remote_pack_dir}'"
    scp -q "$local_pack" "${DEPLOY_SSH_HOST}:${DEPLOY_REMOTE_DIR}/data/ai-packs/${pack_file}.tmp"
    ssh "$DEPLOY_SSH_HOST" "${REMOTE_ROLE_HELPERS}
ensure_owner '${DEPLOY_REMOTE_USER}' '${DEPLOY_REMOTE_DIR}/data/ai-packs/${pack_file}.tmp' && chmod 644 '${DEPLOY_REMOTE_DIR}/data/ai-packs/${pack_file}.tmp' && mv '${DEPLOY_REMOTE_DIR}/data/ai-packs/${pack_file}.tmp' '${DEPLOY_REMOTE_DIR}/data/ai-packs/${pack_file}'"
    echo "   ✓ synced ${pack_file}"
  fi
done

# Dynamically sync all local presets/*.json and archive changed remote versions into remote .history/presets/
SYNCED_PRESET_NAMES=()
LOCAL_PRESETS_MANIFEST=""
if [[ -d "data/ai-packs/presets" ]]; then
  LOCAL_PRESET_FILES=()
  while IFS= read -r preset_base; do
    [[ -n "$preset_base" ]] && LOCAL_PRESET_FILES+=("$preset_base")
  done < <(LC_ALL=C find data/ai-packs/presets -maxdepth 1 -type f -name '*.json' -exec basename {} \; | LC_ALL=C sort)

  if [[ ${#LOCAL_PRESET_FILES[@]} -gt 0 ]]; then
    ssh -n "$DEPLOY_SSH_HOST" "${REMOTE_ROLE_HELPERS}
mkdir -p '${DEPLOY_REMOTE_DIR}/data/ai-packs/presets' '${DEPLOY_REMOTE_DIR}/data/ai-packs/.history/presets' && ensure_owner '${DEPLOY_REMOTE_USER}' '${DEPLOY_REMOTE_DIR}/data/ai-packs/presets' '${DEPLOY_REMOTE_DIR}/data/ai-packs/.history/presets'"
    for preset_base in "${LOCAL_PRESET_FILES[@]}"; do
      if [[ ! "$preset_base" =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]*\.json$ ]]; then
        echo "   ⚠️ skipped preset with unsafe filename: ${preset_base}"
        continue
      fi
      local_preset="data/ai-packs/presets/${preset_base}"
      preset_id="${preset_base%.json}"
      local_preset_sha="$(shasum -a 256 "$local_preset" | awk '{print $1}')"
      scp -q "$local_preset" "${DEPLOY_SSH_HOST}:${DEPLOY_REMOTE_DIR}/data/ai-packs/presets/${preset_base}.tmp"
      ssh -n "$DEPLOY_SSH_HOST" "
        set -euo pipefail
        ${REMOTE_ROLE_HELPERS}
        DEST='${DEPLOY_REMOTE_DIR}/data/ai-packs/presets/${preset_base}'
        TMP='${DEPLOY_REMOTE_DIR}/data/ai-packs/presets/${preset_base}.tmp'
        HIST_DIR='${DEPLOY_REMOTE_DIR}/data/ai-packs/.history/presets'
        if [[ -f \"\$DEST\" ]]; then
          OLD_SHA=\$(sha256sum \"\$DEST\" | awk '{print \$1}')
          NEW_SHA=\$(sha256sum \"\$TMP\" | awk '{print \$1}')
          if [[ \"\$OLD_SHA\" != \"\$NEW_SHA\" ]]; then
            OLD_VER=\$(grep -m1 -oE '\"version\"[[:space:]]*:[[:space:]]*\"[^\"]+\"' \"\$DEST\" | sed -E 's/.*\"([^\"]+)\"\$/\\1/' | tr -cd 'a-zA-Z0-9._-' | cut -c1-32 || true)
            OLD_VER=\"\${OLD_VER:-1.0.0}\"
            TS_MS=\$(date +%s%3N 2>/dev/null || true)
            [[ \"\$TS_MS\" =~ ^[0-9]+$ ]] || TS_MS=\"\$(date +%s)000\"
            SNAP=\"\${HIST_DIR}/${preset_id}@\${OLD_VER}-\${TS_MS}-\${OLD_SHA:0:8}.json\"
            cp \"\$DEST\" \"\${SNAP}.tmp\"
            ensure_owner '${DEPLOY_REMOTE_USER}' \"\${SNAP}.tmp\"
            chmod 644 \"\${SNAP}.tmp\"
            mv \"\${SNAP}.tmp\" \"\$SNAP\"
          fi
        fi
        ensure_owner '${DEPLOY_REMOTE_USER}' \"\$TMP\"
        chmod 644 \"\$TMP\"
        mv \"\$TMP\" \"\$DEST\"
      "
      SYNCED_PRESET_NAMES+=("$preset_base")
      LOCAL_PRESETS_MANIFEST+="${preset_base}:${local_preset_sha}"$'\n'
      echo "   ✓ synced presets/${preset_base} (#${local_preset_sha:0:8})"
    done
  fi
fi

if [[ -f "data/voice-chat.json" ]]; then
  ssh "$DEPLOY_SSH_HOST" "${REMOTE_ROLE_HELPERS}
mkdir -p '${DEPLOY_REMOTE_DIR}/data' && ensure_owner '${DEPLOY_REMOTE_USER}' '${DEPLOY_REMOTE_DIR}/data'"
  scp -q "data/voice-chat.json" "${DEPLOY_SSH_HOST}:${DEPLOY_REMOTE_DIR}/data/voice-chat.json.tmp"
  ssh "$DEPLOY_SSH_HOST" "${REMOTE_ROLE_HELPERS}
ensure_owner '${DEPLOY_REMOTE_USER}' '${DEPLOY_REMOTE_DIR}/data/voice-chat.json.tmp' && chmod 600 '${DEPLOY_REMOTE_DIR}/data/voice-chat.json.tmp' && mv '${DEPLOY_REMOTE_DIR}/data/voice-chat.json.tmp' '${DEPLOY_REMOTE_DIR}/data/voice-chat.json'"
  echo "   ✓ synced data/voice-chat.json"
fi

echo "🔧 [ship] Pulling ${LOCAL_SHORT}, building dist + build-info.json, and restarting ${DEPLOY_SERVICE} (plus any enabled companion services)..."
ssh "$DEPLOY_SSH_HOST" "
  set -euo pipefail
  ${REMOTE_ROLE_HELPERS}
  run_as_app '${DEPLOY_REMOTE_USER}' 'cd ${DEPLOY_REMOTE_DIR} && git fetch origin main && git checkout main && git reset --hard ${LOCAL_SHA} && pnpm install --frozen-lockfile && pnpm run build'
  run_priv systemctl restart ${DEPLOY_SERVICE}
  for extra_svc in \$(systemctl list-unit-files 'zh-discord-bot-*.service' --state=enabled --no-legend --no-pager | awk '{print \$1}'); do
    echo \"   ↻ restarting companion service: \${extra_svc}\"
    run_priv systemctl restart \"\${extra_svc}\"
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
LOCAL_SANITIZER_HASH=""
if [[ -f "data/ai-packs/input-sanitizer.json" ]]; then
  LOCAL_SANITIZER_HASH="$(shasum -a 256 data/ai-packs/input-sanitizer.json | cut -c1-8)"
fi
LOCAL_PRESETS_HASH=""
if [[ -n "$LOCAL_PRESETS_MANIFEST" ]]; then
  LOCAL_PRESETS_HASH="$(printf '%s' "$LOCAL_PRESETS_MANIFEST" | shasum -a 256 | cut -c1-8)"
fi
LOCAL_VOICE_HASH=""
if [[ -f "data/voice-chat.json" ]]; then
  LOCAL_VOICE_HASH="$(shasum -a 256 data/voice-chat.json | cut -c1-8)"
fi

SYNCED_PRESETS_CSV=""
if [[ ${#SYNCED_PRESET_NAMES[@]} -gt 0 ]]; then
  SYNCED_PRESETS_CSV="$(IFS=,; echo "${SYNCED_PRESET_NAMES[*]}")"
fi

sleep 2
VERIFY_OUT="$(ssh "$DEPLOY_SSH_HOST" "
  set -euo pipefail
  ${REMOTE_ROLE_HELPERS}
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
      SEARCH_PROBE_BASE=\"\${SEARCH_BASE_URL_RAW:-http://localhost:18766}\"
      if curl -4 -fsS --noproxy '*' --max-time 4 \"\${SEARCH_PROBE_BASE}/healthz\" >/dev/null 2>&1; then
        SEARXNG_STATUS='healthy'
      elif curl -4 -fsS --noproxy '*' --max-time 4 \"\${SEARCH_PROBE_BASE}/search?q=ping&format=json\" 2>/dev/null | grep -q '\"results\"'; then
        SEARXNG_STATUS='healthy'
      else
        SEARXNG_STATUS='degraded'
      fi
    fi
  fi
  REMOTE_SHA=\$(run_as_app '${DEPLOY_REMOTE_USER}' 'git -C ${DEPLOY_REMOTE_DIR} rev-parse HEAD')
  BUILD_JSON=\$(cat ${DEPLOY_REMOTE_DIR}/dist/build-info.json)
  REMOTE_OC_HASH=''
  if [[ -f '${DEPLOY_REMOTE_DIR}/data/ai-packs/oc-presets.json' ]]; then
    REMOTE_OC_HASH=\$(sha256sum '${DEPLOY_REMOTE_DIR}/data/ai-packs/oc-presets.json' | cut -c1-8)
  fi
  REMOTE_POSES_HASH=''
  if [[ -f '${DEPLOY_REMOTE_DIR}/data/ai-packs/oc-poses.json' ]]; then
    REMOTE_POSES_HASH=\$(sha256sum '${DEPLOY_REMOTE_DIR}/data/ai-packs/oc-poses.json' | cut -c1-8)
  fi
  REMOTE_SANITIZER_HASH=''
  if [[ -f '${DEPLOY_REMOTE_DIR}/data/ai-packs/input-sanitizer.json' ]]; then
    REMOTE_SANITIZER_HASH=\$(sha256sum '${DEPLOY_REMOTE_DIR}/data/ai-packs/input-sanitizer.json' | cut -c1-8)
  fi
  REMOTE_PRESETS_HASH=''
  if [[ -n '${SYNCED_PRESETS_CSV}' ]]; then
    REMOTE_MANIFEST=''
    IFS=',' read -r -a PRESET_LIST <<< '${SYNCED_PRESETS_CSV}'
    for pf in \"\${PRESET_LIST[@]}\"; do
      if [[ -f \"${DEPLOY_REMOTE_DIR}/data/ai-packs/presets/\${pf}\" ]]; then
        ph=\$(sha256sum \"${DEPLOY_REMOTE_DIR}/data/ai-packs/presets/\${pf}\" | awk '{print \$1}')
        REMOTE_MANIFEST=\"\${REMOTE_MANIFEST}\${pf}:\${ph}\"\$'\n'
      fi
    done
    if [[ -n \"\$REMOTE_MANIFEST\" ]]; then
      REMOTE_PRESETS_HASH=\$(printf '%s' \"\$REMOTE_MANIFEST\" | sha256sum | cut -c1-8)
    fi
  fi
  REMOTE_VOICE_HASH=''
  if [[ -f '${DEPLOY_REMOTE_DIR}/data/voice-chat.json' ]]; then
    REMOTE_VOICE_HASH=\$(sha256sum '${DEPLOY_REMOTE_DIR}/data/voice-chat.json' | cut -c1-8)
  fi
  BOOT_LOG=\$(run_priv journalctl -u ${DEPLOY_SERVICE} -n 25 --no-pager | grep -E '\\[boot\\]|\\[bot\\]' | tail -n 2 || true)
  printf 'STATUS=%s\nEXTRA_STATUSES=%s\nSTT_STATUS=%s\nSEARXNG_STATUS=%s\nREMOTE_SHA=%s\nREMOTE_OC_HASH=%s\nREMOTE_POSES_HASH=%s\nREMOTE_SANITIZER_HASH=%s\nREMOTE_PRESETS_HASH=%s\nREMOTE_VOICE_HASH=%s\nBUILD_JSON=%s\nBOOT_LOG=%s\n' \"\$STATUS\" \"\${EXTRA_STATUSES:-none}\" \"\$STT_STATUS\" \"\$SEARXNG_STATUS\" \"\$REMOTE_SHA\" \"\$REMOTE_OC_HASH\" \"\$REMOTE_POSES_HASH\" \"\$REMOTE_SANITIZER_HASH\" \"\$REMOTE_PRESETS_HASH\" \"\$REMOTE_VOICE_HASH\" \"\$(echo \"\$BUILD_JSON\" | tr -d '\n')\" \"\$BOOT_LOG\"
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
if [[ -n "$LOCAL_SANITIZER_HASH" ]] && ! grep -q "^REMOTE_SANITIZER_HASH=${LOCAL_SANITIZER_HASH}$" <<<"$VERIFY_OUT"; then
  echo "❌ [ship] Remote input-sanitizer.json hash mismatch (expected ${LOCAL_SANITIZER_HASH})!" >&2
  exit 1
fi
if [[ -n "$LOCAL_PRESETS_HASH" ]] && ! grep -q "^REMOTE_PRESETS_HASH=${LOCAL_PRESETS_HASH}$" <<<"$VERIFY_OUT"; then
  echo "❌ [ship] Remote presets hash mismatch (expected ${LOCAL_PRESETS_HASH})!" >&2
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

echo "✅ [ship] Live in production: commit ${LOCAL_SHORT} (OC: ${LOCAL_OC_HASH:-none}, poses: ${LOCAL_POSES_HASH:-none}, sanitizer: ${LOCAL_SANITIZER_HASH:-none}, presets: ${LOCAL_PRESETS_HASH:-none}, voice: ${LOCAL_VOICE_HASH:-none}, searxng: ${SEARXNG_STATUS:-unknown})"
