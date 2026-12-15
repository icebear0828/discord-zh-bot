#!/usr/bin/env bash
set -euo pipefail

# Idempotent setup script for local SearXNG Docker sidecar (zh-searxng).
# Usage:
#   bash scripts/setup-searxng-service.sh
#
# Optional environment overrides:
#   SEARXNG_CONFIG_DIR   Config directory (default: /opt/zh-searxng on Linux, ~/.cache/zh-searxng on macOS)
#   SEARXNG_PORT         Localhost port to bind on 127.0.0.1 (default: 18766)
#   SEARXNG_UID          Container UID inside searxng/searxng image (default: 977)
#   SEARXNG_GID          Container GID inside searxng/searxng image (default: 977)
#   TIMEZONE             Container timezone (default: Asia/Shanghai)

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
SEARXNG_DEPLOY_DIR="${REPO_ROOT}/deploy/searxng"
TEMPLATE_FILE="${SEARXNG_DEPLOY_DIR}/settings.yml"
COMPOSE_FILE="${SEARXNG_DEPLOY_DIR}/docker-compose.yml"

for arg in "$@"; do
  case "$arg" in
    -h|--help)
      cat <<'EOF'
Usage: bash scripts/setup-searxng-service.sh

Idempotently renders SearXNG runtime settings, starts the localhost-only
zh-searxng Docker sidecar, and verifies JSON search readiness.

Environment variables:
  SEARXNG_CONFIG_DIR   Runtime config directory (default: /opt/zh-searxng on Linux, ~/.cache/zh-searxng on macOS)
  SEARXNG_PORT         Localhost port on 127.0.0.1 (default: 18766)
  TIMEZONE             Container timezone (default: Asia/Shanghai)
EOF
      exit 0
      ;;
    *)
      echo "[setup-searxng] Unknown argument: ${arg}" >&2
      exit 1
      ;;
  esac
done

SEARXNG_PORT="${SEARXNG_PORT:-18766}"
SEARXNG_UID="${SEARXNG_UID:-977}"
SEARXNG_GID="${SEARXNG_GID:-977}"
TIMEZONE="${TIMEZONE:-Asia/Shanghai}"

if ! [[ "${SEARXNG_PORT}" =~ ^[0-9]+$ ]] || (( SEARXNG_PORT < 1 || SEARXNG_PORT > 65535 )); then
  echo "[setup-searxng] ERROR: Invalid SEARXNG_PORT='${SEARXNG_PORT}' (expected 1..65535)" >&2
  exit 1
fi

if [[ ! -f "${TEMPLATE_FILE}" || ! -f "${COMPOSE_FILE}" ]]; then
  echo "[setup-searxng] ERROR: Missing deploy files under ${SEARXNG_DEPLOY_DIR}" >&2
  exit 1
fi

OS_NAME="$(uname -s)"
if [[ -n "${SEARXNG_CONFIG_DIR:-}" ]]; then
  CONFIG_DIR="${SEARXNG_CONFIG_DIR}"
elif [[ "${OS_NAME}" == "Darwin" ]]; then
  CONFIG_DIR="${HOME}/.cache/zh-searxng"
else
  CONFIG_DIR="/opt/zh-searxng"
fi
SETTINGS_FILE="${CONFIG_DIR}/settings.yml"

# 1. Verify Docker and Docker Compose v2
if ! command -v docker >/dev/null 2>&1; then
  echo "[setup-searxng] ERROR: docker is not installed." >&2
  if [[ "${OS_NAME}" == "Darwin" ]]; then
    echo "  Install Docker Desktop, OrbStack, or Colima (e.g. 'brew install --cask orbstack' or 'brew install colima docker docker-compose')." >&2
  else
    echo "  Install Docker Engine + Compose plugin on Linux:" >&2
    echo "    curl -fsSL https://get.docker.com | sudo sh" >&2
    echo "    sudo systemctl enable --now docker" >&2
    echo "    sudo usermod -aG docker \"$(id -un)\"" >&2
  fi
  exit 1
fi

USE_SUDO_DOCKER=false
if docker info >/dev/null 2>&1; then
  :
elif [[ "${OS_NAME}" != "Darwin" ]] && command -v sudo >/dev/null 2>&1 && sudo -n docker info >/dev/null 2>&1; then
  USE_SUDO_DOCKER=true
  echo "[setup-searxng] Using sudo for docker commands (current user cannot access Docker socket directly)"
elif [[ "${OS_NAME}" != "Darwin" ]] && [[ -t 0 ]] && command -v sudo >/dev/null 2>&1 && sudo docker info >/dev/null 2>&1; then
  USE_SUDO_DOCKER=true
  echo "[setup-searxng] Using sudo for docker commands (current user cannot access Docker socket directly)"
else
  echo "[setup-searxng] ERROR: Docker daemon is not reachable." >&2
  if [[ "${OS_NAME}" == "Darwin" ]]; then
    echo "  Start Docker Desktop / OrbStack / Colima and retry." >&2
  else
    echo "  Ensure Docker is running ('sudo systemctl enable --now docker') and your user has permission." >&2
  fi
  exit 1
fi

run_docker() {
  if [[ "${USE_SUDO_DOCKER}" == "true" ]]; then
    sudo docker "$@"
  else
    docker "$@"
  fi
}

run_docker_compose() {
  if [[ "${USE_SUDO_DOCKER}" == "true" ]]; then
    sudo env \
      "SEARXNG_CONFIG_DIR=${CONFIG_DIR}" \
      "SEARXNG_PORT=${SEARXNG_PORT}" \
      "TIMEZONE=${TIMEZONE}" \
      docker compose -f "${COMPOSE_FILE}" "$@"
  else
    env \
      "SEARXNG_CONFIG_DIR=${CONFIG_DIR}" \
      "SEARXNG_PORT=${SEARXNG_PORT}" \
      "TIMEZONE=${TIMEZONE}" \
      docker compose -f "${COMPOSE_FILE}" "$@"
  fi
}

if ! run_docker compose version >/dev/null 2>&1; then
  echo "[setup-searxng] ERROR: 'docker compose' (v2 plugin) is not available." >&2
  if [[ "${OS_NAME}" == "Darwin" ]]; then
    echo "  Install via Docker Desktop / OrbStack or 'brew install docker-compose'." >&2
  else
    echo "  Install docker-compose-plugin (e.g. 'sudo apt-get update && sudo apt-get install -y docker-compose-plugin')." >&2
  fi
  exit 1
fi
echo "[setup-searxng] Using $(run_docker compose version)"

# 2. Ensure runtime config directory exists
if [[ ! -d "${CONFIG_DIR}" ]]; then
  if mkdir -p "${CONFIG_DIR}" 2>/dev/null; then
    :
  elif [[ "${OS_NAME}" != "Darwin" ]] && command -v sudo >/dev/null 2>&1; then
    sudo mkdir -p "${CONFIG_DIR}"
    sudo chown "$(id -un):$(id -gn)" "${CONFIG_DIR}"
  else
    echo "[setup-searxng] ERROR: Failed to create ${CONFIG_DIR}" >&2
    exit 1
  fi
fi

if [[ "${OS_NAME}" == "Darwin" ]]; then
  chmod 700 "${CONFIG_DIR}"
fi

# 3. Preserve existing secret_key if present, otherwise generate a fresh 32-byte hex secret
can_use_sudo() {
  [[ "${OS_NAME}" != "Darwin" ]] && command -v sudo >/dev/null 2>&1 && (sudo -n true 2>/dev/null || [[ -t 0 ]])
}

existing_settings_exists() {
  if [[ -f "${SETTINGS_FILE}" ]]; then
    return 0
  fi
  if can_use_sudo && sudo test -f "${SETTINGS_FILE}" 2>/dev/null; then
    return 0
  fi
  return 1
}

read_existing_settings() {
  if [[ -r "${SETTINGS_FILE}" ]]; then
    cat "${SETTINGS_FILE}"
  elif can_use_sudo; then
    sudo cat "${SETTINGS_FILE}"
  else
    echo "[setup-searxng] ERROR: Cannot read existing ${SETTINGS_FILE}" >&2
    return 1
  fi
}

extract_secret_key() {
  awk '
    /^[[:space:]]*secret_key:[[:space:]]*/ {
      line = $0
      sub(/^[[:space:]]*secret_key:[[:space:]]*/, "", line)
      sub(/[[:space:]]*#.*$/, "", line)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", line)
      gsub(/^["'\'']|["'\'']$/, "", line)
      print line
      exit
    }
  '
}

generate_secret_key() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  elif [[ -r /dev/urandom ]]; then
    od -An -tx1 -N32 /dev/urandom | tr -d ' \n'
    printf '\n'
  else
    echo "[setup-searxng] ERROR: Neither openssl nor /dev/urandom is available to generate secret_key" >&2
    return 1
  fi
}

SECRET_KEY=""
HAS_EXISTING_SETTINGS=false
if existing_settings_exists; then
  HAS_EXISTING_SETTINGS=true
  EXISTING_CONTENT="$(read_existing_settings)"
  CANDIDATE_SECRET="$(printf '%s\n' "${EXISTING_CONTENT}" | extract_secret_key)"
  if [[ -n "${CANDIDATE_SECRET}" && "${CANDIDATE_SECRET}" != "__SEARXNG_SECRET_KEY__" && "${CANDIDATE_SECRET}" != "ultrasecretkey" ]]; then
    SECRET_KEY="${CANDIDATE_SECRET}"
    echo "[setup-searxng] Preserving existing secret_key from ${SETTINGS_FILE}"
  fi
fi

if [[ -z "${SECRET_KEY}" ]]; then
  SECRET_KEY="$(generate_secret_key)"
  echo "[setup-searxng] Generated fresh 32-byte secret_key"
fi

# 4. Render settings.yml safely (passing secret via env so it never appears in argv)
TMP_SETTINGS="$(mktemp)"
chmod 600 "${TMP_SETTINGS}"
trap 'rm -f "${TMP_SETTINGS}"' EXIT

RENDER_SECRET_KEY="${SECRET_KEY}" awk -v placeholder="__SEARXNG_SECRET_KEY__" '
  BEGIN { secret = ENVIRON["RENDER_SECRET_KEY"] }
  {
    while ((pos = index($0, placeholder)) > 0) {
      $0 = substr($0, 1, pos - 1) secret substr($0, pos + length(placeholder))
    }
    print
  }
' "${TEMPLATE_FILE}" > "${TMP_SETTINGS}"

if grep -q '__SEARXNG_SECRET_KEY__' "${TMP_SETTINGS}"; then
  echo "[setup-searxng] ERROR: Failed to substitute __SEARXNG_SECRET_KEY__ in rendered settings" >&2
  exit 1
fi

SETTINGS_CHANGED=true
if [[ "${HAS_EXISTING_SETTINGS}" == "true" ]]; then
  if printf '%s\n' "${EXISTING_CONTENT}" | cmp -s - "${TMP_SETTINGS}"; then
    SETTINGS_CHANGED=false
    echo "[setup-searxng] ${SETTINGS_FILE} is already up to date"
  fi
fi

install_settings_file() {
  local staging_target="${SETTINGS_FILE}.tmp.$$"
  if [[ "${OS_NAME}" == "Darwin" ]]; then
    # Keep CONFIG_DIR 0700 for local privacy; file 0644 ensures container UID 977
    # can read the bind mount inside Docker Desktop / OrbStack / Colima VM.
    cp "${TMP_SETTINGS}" "${staging_target}"
    chmod 644 "${staging_target}"
    mv -f "${staging_target}" "${SETTINGS_FILE}"
    echo "[setup-searxng] Installed ${SETTINGS_FILE} (mode 644 inside mode 700 ${CONFIG_DIR})"
    return 0
  fi

  if [[ "$(id -u)" -eq 0 ]]; then
    install -m 0600 -o "${SEARXNG_UID}" -g "${SEARXNG_GID}" "${TMP_SETTINGS}" "${staging_target}"
    mv -f "${staging_target}" "${SETTINGS_FILE}"
    echo "[setup-searxng] Installed ${SETTINGS_FILE} (owner ${SEARXNG_UID}:${SEARXNG_GID}, mode 600)"
    return 0
  fi

  if can_use_sudo && sudo install -m 0600 -o "${SEARXNG_UID}" -g "${SEARXNG_GID}" "${TMP_SETTINGS}" "${staging_target}" 2>/dev/null; then
    sudo mv -f "${staging_target}" "${SETTINGS_FILE}"
    echo "[setup-searxng] Installed ${SETTINGS_FILE} (owner ${SEARXNG_UID}:${SEARXNG_GID}, mode 600)"
    return 0
  fi

  # Unprivileged Linux fallback without sudo: make readable by container UID 977.
  cp "${TMP_SETTINGS}" "${staging_target}"
  chmod 644 "${staging_target}"
  mv -f "${staging_target}" "${SETTINGS_FILE}"
  echo "[setup-searxng] Installed ${SETTINGS_FILE} (mode 644 fallback so container UID ${SEARXNG_UID} can read it without sudo)"
}

ensure_existing_settings_readable() {
  if [[ "${OS_NAME}" == "Darwin" ]]; then
    chmod 644 "${SETTINGS_FILE}" 2>/dev/null || true
    return 0
  fi

  if [[ "$(id -u)" -eq 0 ]]; then
    chown "${SEARXNG_UID}:${SEARXNG_GID}" "${SETTINGS_FILE}"
    chmod 600 "${SETTINGS_FILE}"
  elif can_use_sudo && sudo chown "${SEARXNG_UID}:${SEARXNG_GID}" "${SETTINGS_FILE}" 2>/dev/null; then
    sudo chmod 600 "${SETTINGS_FILE}"
  else
    chmod 644 "${SETTINGS_FILE}" 2>/dev/null || true
  fi
}

if [[ "${SETTINGS_CHANGED}" == "true" ]]; then
  install_settings_file
else
  ensure_existing_settings_readable
fi

rm -f "${TMP_SETTINGS}"
trap - EXIT

# 5. Start or recreate the SearXNG container via Docker Compose
echo "[setup-searxng] Starting zh-searxng on 127.0.0.1:${SEARXNG_PORT}..."
if [[ "${SETTINGS_CHANGED}" == "true" ]]; then
  # Single-file bind mounts track inode; force-recreate so the container picks up the new file.
  run_docker_compose up -d --force-recreate
else
  run_docker_compose up -d
fi

# 6. Wait up to 30s for JSON search endpoint readiness
PROBE_URL="http://127.0.0.1:${SEARXNG_PORT}/search?q=openai&format=json"
echo "[setup-searxng] Waiting up to 30s for ${PROBE_URL}..."

validate_search_json() {
  local payload="$1"
  if command -v node >/dev/null 2>&1; then
    printf '%s' "${payload}" | node -e '
      const fs = require("node:fs");
      try {
        const data = JSON.parse(fs.readFileSync(0, "utf8"));
        if (!data || !Array.isArray(data.results)) process.exit(1);
        process.stdout.write(String(data.results.length));
      } catch {
        process.exit(1);
      }
    '
    return $?
  fi

  if command -v jq >/dev/null 2>&1; then
    printf '%s' "${payload}" | jq -er 'if (.results | type) == "array" then (.results | length) else error("missing results") end' 2>/dev/null
    return $?
  fi

  if printf '%s' "${payload}" | grep -q '"results"[[:space:]]*:[[:space:]]*\['; then
    printf 'unknown'
    return 0
  fi
  return 1
}

DEADLINE=$((SECONDS + 30))
READY=false
RESULT_COUNT=""

while (( SECONDS < DEADLINE )); do
  RAW_RESPONSE="$(curl -sS --noproxy '127.0.0.1,localhost' --max-time 6 -w $'\n%{http_code}' "${PROBE_URL}" 2>/dev/null || true)"
  HTTP_CODE="${RAW_RESPONSE##*$'\n'}"
  BODY="${RAW_RESPONSE%$'\n'*}"

  if [[ "${HTTP_CODE}" == "200" ]]; then
    if RESULT_COUNT="$(validate_search_json "${BODY}")"; then
      READY=true
      break
    fi
  fi
  sleep 1
done

if [[ "${READY}" != "true" ]]; then
  echo "[setup-searxng] ERROR: SearXNG did not return HTTP 200 valid JSON with \"results\" within 30s." >&2
  echo "[setup-searxng] Recent container logs:" >&2
  run_docker logs --tail 30 zh-searxng >&2 || true
  exit 1
fi

echo "[setup-searxng] zh-searxng is healthy (HTTP 200 JSON, results=${RESULT_COUNT})"
echo "[setup-searxng] Done! Configure in .env to enable bot web search:"
echo "  SEARCH_ENABLED=true"
echo "  SEARCH_BASE_URL=http://127.0.0.1:${SEARXNG_PORT}"
