#!/usr/bin/env bash

set -euo pipefail
IFS=$'\n\t'

service_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
cd "$service_dir"

python_command="${PYTHON_COMMAND:-python3}"
if ! command -v "$python_command" >/dev/null 2>&1; then
  echo "Python 3 was not found. On macOS, install it with: brew install python@3.12" >&2
  exit 1
fi

if ! "$python_command" - <<'PY'
import sys

if sys.version_info < (3, 9):
    raise SystemExit(1)
PY
then
  echo "Python 3.9 or newer is required." >&2
  exit 1
fi

export WHISPER_DEVICE="${WHISPER_DEVICE:-cpu}"
export WHISPER_COMPUTE_TYPE="${WHISPER_COMPUTE_TYPE:-int8}"
export WHISPER_MODEL="${WHISPER_MODEL:-small}"
WHISPER_HOST="${WHISPER_HOST:-127.0.0.1}"
WHISPER_PORT="${WHISPER_PORT:-8000}"
export PYTHONUNBUFFERED="${PYTHONUNBUFFERED:-1}"

cpu_env_file="$service_dir/.env.cpu"
if [[ -z "${MAX_UPLOAD_MB+x}" ]]; then
  if [[ ! -f "$cpu_env_file" ]] ||
    ! grep -Eq '^[[:space:]]*(export[[:space:]]+)?MAX_UPLOAD_MB[[:space:]]*=' "$cpu_env_file"; then
    export MAX_UPLOAD_MB=512
  fi
fi

case "$WHISPER_HOST" in
  127.0.0.1 | localhost | ::1) ;;
  *)
    echo "WHISPER_HOST must be a loopback address: 127.0.0.1, localhost, or ::1." >&2
    exit 1
    ;;
esac

if [[ ! "$WHISPER_PORT" =~ ^[0-9]+$ ]] || ((10#$WHISPER_PORT < 1 || 10#$WHISPER_PORT > 65535)); then
  echo "WHISPER_PORT must be an integer between 1 and 65535." >&2
  exit 1
fi

user_home="${HOME:-}"
if [[ -z "${WHISPER_DOWNLOAD_ROOT:-}" ]]; then
  if [[ -z "$user_home" ]]; then
    echo "HOME or WHISPER_DOWNLOAD_ROOT must be set for the model cache." >&2
    exit 1
  fi
  if [[ "$(uname -s)" == "Darwin" ]]; then
    WHISPER_DOWNLOAD_ROOT="$user_home/Library/Caches/LivingTranscript/faster-whisper"
  else
    WHISPER_DOWNLOAD_ROOT="${XDG_CACHE_HOME:-$user_home/.cache}/LivingTranscript/faster-whisper"
  fi
fi
export WHISPER_DOWNLOAD_ROOT
export WHISPER_TEMP_DIR="${WHISPER_TEMP_DIR:-$service_dir/.tmp}"

venv_dir="$service_dir/.venv"
venv_python="$venv_dir/bin/python"
requirements_file="$service_dir/requirements.txt"
requirements_marker="$venv_dir/.requirements.sha256"

if [[ ! -x "$venv_python" ]]; then
  if [[ -e "$venv_dir" ]]; then
    echo "$venv_dir exists but is not a usable Python virtual environment." >&2
    echo "Move it aside and run this script again." >&2
    exit 1
  fi

  echo "Creating an isolated Python environment…"
  "$python_command" -m venv "$venv_dir"
fi

requirements_hash="$("$venv_python" - "$requirements_file" <<'PY'
import hashlib
import pathlib
import sys

print(hashlib.sha256(pathlib.Path(sys.argv[1]).read_bytes()).hexdigest())
PY
)"
installed_hash=""
if [[ -f "$requirements_marker" ]]; then
  installed_hash="$(<"$requirements_marker")"
fi

if [[ "$requirements_hash" != "$installed_hash" ]]; then
  echo "Installing the local CPU service dependencies…"
  "$venv_python" -m pip install \
    --disable-pip-version-check \
    --requirement "$requirements_file"
  printf '%s\n' "$requirements_hash" >"$requirements_marker"
fi

mkdir -p "$WHISPER_DOWNLOAD_ROOT" "$WHISPER_TEMP_DIR"

set --
if [[ -f "$cpu_env_file" ]]; then
  set -- --env-file "$cpu_env_file"
fi

echo "Starting the CPU transcription service at http://$WHISPER_HOST:$WHISPER_PORT"
echo "The model remains unloaded until the first transcription request."

exec "$venv_python" -m uvicorn app.main:app \
  --host "$WHISPER_HOST" \
  --port "$WHISPER_PORT" \
  --workers 1 \
  --timeout-keep-alive 10 \
  "$@"
