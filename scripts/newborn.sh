#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

ROOT="${MNEUMA_ROOT:-$PWD/.mneuma}"
PYTHON_BIN="${MNEUMA_PYTHON:-python3}"

resolve_repo_root() {
  if [[ -n "${MNEUMA_REPO_ROOT:-}" && -f "${MNEUMA_REPO_ROOT}/pyproject.toml" && -d "${MNEUMA_REPO_ROOT}/src" ]]; then
    printf '%s\n' "$MNEUMA_REPO_ROOT"
    return 0
  fi

  for candidate in "$PWD/../mneuma-oss" "$PWD/../mneuma"; do
    if [[ -f "$candidate/pyproject.toml" && -d "$candidate/src" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done

  return 1
}

CLI_LABEL=""
CLI_CMD=()
if [[ -n "${MNEUMA_CLI:-}" ]]; then
  CLI_CMD=("$MNEUMA_CLI")
  CLI_LABEL="$MNEUMA_CLI"
elif command -v mneuma >/dev/null 2>&1; then
  CLI_CMD=("mneuma")
  CLI_LABEL="mneuma"
else
  REPO_ROOT="$(resolve_repo_root || true)"
  if [[ -z "$REPO_ROOT" ]]; then
    echo "[newborn] error: could not find an installed mneuma CLI and no repo-local fallback was available." >&2
    echo "[newborn] set MNEUMA_CLI to a binary or MNEUMA_REPO_ROOT to a local mneuma checkout." >&2
    exit 1
  fi
  export PYTHONPATH="$REPO_ROOT/src${PYTHONPATH:+:$PYTHONPATH}"
  CLI_CMD=("$PYTHON_BIN" -m mneuma)
  CLI_LABEL="$PYTHON_BIN -m mneuma (repo-local fallback: $REPO_ROOT)"
fi

echo "[newborn] wiping: $ROOT"
rm -rf "$ROOT"
mkdir -p "$ROOT"

echo "[newborn] init via: $CLI_LABEL"
"${CLI_CMD[@]}" --root "$ROOT" init >/dev/null

echo "[newborn] starting dev server"
# Make UI storage fresh too (localStorage key is salted by this run id)
export NEXT_PUBLIC_RUN_ID="$(date +%s)"
exec npm run dev
