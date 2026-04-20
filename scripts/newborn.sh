#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

ROOT="${MNEUMA_ROOT:-$PWD/.mneuma}"
CLI="${MNEUMA_CLI:-mneuma}"

if ! command -v "$CLI" >/dev/null 2>&1; then
  echo "[newborn] error: could not find mneuma CLI ('$CLI'). Set MNEUMA_CLI or install mneuma first." >&2
  exit 1
fi

echo "[newborn] wiping: $ROOT"
rm -rf "$ROOT"
mkdir -p "$ROOT"

echo "[newborn] init: $ROOT"
"$CLI" --root "$ROOT" init >/dev/null

echo "[newborn] starting dev server"
# Make UI storage fresh too (localStorage key is salted by this run id)
export NEXT_PUBLIC_RUN_ID="$(date +%s)"
exec npm run dev
