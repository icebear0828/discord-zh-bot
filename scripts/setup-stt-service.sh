#!/usr/bin/env bash
set -euo pipefail

# Idempotent setup script for local sherpa-onnx SenseVoiceSmall int8 STT sidecar.
# Usage:
#   bash scripts/setup-stt-service.sh [--install-systemd]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
STT_DIR="${REPO_ROOT}/stt-service"

MODEL_NAME="sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17"
MODEL_URL="https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${MODEL_NAME}.tar.bz2"
INSTALL_SYSTEMD=false

for arg in "$@"; do
  case "$arg" in
    --install-systemd)
      INSTALL_SYSTEMD=true
      ;;
    *)
      echo "[setup-stt] Unknown argument: ${arg}" >&2
      exit 1
      ;;
  esac
done

OS_NAME="$(uname -s)"
if [[ -n "${STT_MODEL_ROOT:-}" ]]; then
  MODEL_ROOT="${STT_MODEL_ROOT}"
elif [[ "${OS_NAME}" == "Darwin" ]]; then
  MODEL_ROOT="${HOME}/.cache/zh-stt/models"
else
  MODEL_ROOT="/opt/zh-stt/models"
fi
MODEL_DIR="${MODEL_ROOT}/${MODEL_NAME}"

# 1. Ensure uv is installed
UV_BIN=""
if command -v uv >/dev/null 2>&1; then
  UV_BIN="$(command -v uv)"
elif [[ -x "${HOME}/.local/bin/uv" ]]; then
  UV_BIN="${HOME}/.local/bin/uv"
else
  echo "[setup-stt] Installing uv to ${HOME}/.local/bin..."
  curl -LsSf https://astral.sh/uv/install.sh | sh
  export PATH="${HOME}/.local/bin:${PATH}"
  UV_BIN="${HOME}/.local/bin/uv"
fi
echo "[setup-stt] Using uv: ${UV_BIN} ($("${UV_BIN}" --version))"

# 2. Ensure SenseVoiceSmall int8 model is downloaded and pruned
if [[ -f "${MODEL_DIR}/model.int8.onnx" && -f "${MODEL_DIR}/tokens.txt" ]]; then
  echo "[setup-stt] Model already present at ${MODEL_DIR}"
else
  echo "[setup-stt] Downloading ${MODEL_NAME} into ${MODEL_ROOT}..."
  if [[ ! -d "${MODEL_ROOT}" ]]; then
    if mkdir -p "${MODEL_ROOT}" 2>/dev/null; then
      :
    else
      sudo mkdir -p "${MODEL_ROOT}"
      sudo chown "$(id -un):$(id -gn)" "${MODEL_ROOT}"
    fi
  fi

  STAGING_DIR="${MODEL_ROOT}/.staging-$$"
  rm -rf "${STAGING_DIR}"
  mkdir -p "${STAGING_DIR}"
  trap 'rm -rf "${STAGING_DIR}"' EXIT

  # Stream directly through tar while excluding the ~895 MB fp32 model.onnx (~228 MB peak disk)
  curl -fL --retry 3 --retry-delay 2 "${MODEL_URL}" \
    | tar --exclude='*/model.onnx' -xjf - -C "${STAGING_DIR}"

  STAGED_MODEL_DIR="${STAGING_DIR}/${MODEL_NAME}"
  # Belt-and-suspenders guard in case archive layout ever changes
  if [[ -f "${STAGED_MODEL_DIR}/model.onnx" ]]; then
    rm -f "${STAGED_MODEL_DIR}/model.onnx"
    echo "[setup-stt] Removed unquantized model.onnx (keeping model.int8.onnx)"
  fi

  if [[ ! -f "${STAGED_MODEL_DIR}/model.int8.onnx" || ! -f "${STAGED_MODEL_DIR}/tokens.txt" ]]; then
    echo "[setup-stt] ERROR: model.int8.onnx or tokens.txt missing in ${STAGED_MODEL_DIR}" >&2
    exit 1
  fi

  rm -rf "${MODEL_DIR}"
  mv "${STAGED_MODEL_DIR}" "${MODEL_DIR}"
  rm -rf "${STAGING_DIR}"
  trap - EXIT
  echo "[setup-stt] Model ready: ${MODEL_DIR}"
fi

# 3. Sync Python dependencies via uv
echo "[setup-stt] Syncing stt-service environment via uv..."
(
  cd "${STT_DIR}"
  if [[ -f "uv.lock" ]]; then
    "${UV_BIN}" sync --frozen
  else
    "${UV_BIN}" sync
  fi
)

# 4. Optional systemd installation on Linux VPS
if [[ "${INSTALL_SYSTEMD}" == "true" ]]; then
  if [[ "${OS_NAME}" != "Linux" ]]; then
    echo "[setup-stt] --install-systemd is only supported on Linux" >&2
    exit 1
  fi
  echo "[setup-stt] Installing /etc/systemd/system/zh-stt.service..."
  sudo cp "${REPO_ROOT}/deploy/zh-stt.service" /etc/systemd/system/zh-stt.service
  sudo systemctl daemon-reload
  sudo systemctl enable --now zh-stt.service
  for _ in $(seq 1 20); do
    if curl -fsS http://127.0.0.1:18765/health >/dev/null 2>&1; then
      echo "[setup-stt] zh-stt.service healthy: $(curl -fsS http://127.0.0.1:18765/health)"
      exit 0
    fi
    sleep 0.5
  done
  echo "[setup-stt] ERROR: zh-stt.service did not pass /health check in time" >&2
  sudo systemctl status zh-stt.service --no-pager || true
  exit 1
fi

echo "[setup-stt] Done! Run manually with:"
echo "  STT_MODEL_DIR=\"${MODEL_DIR}\" ${UV_BIN} run --directory \"${STT_DIR}\" python server.py"
