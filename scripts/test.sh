#!/usr/bin/env bash
# Offline backend tests (no network) on Python 3.11 — the Databricks Apps runtime.
#   scripts/test.sh            offline suite
#   scripts/test.sh -m live    live suite against Lakebase (scratch schema oit_test; needs a CLI login)
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
ARGS=("$@")
if [[ ${#ARGS[@]} -eq 0 ]]; then ARGS=(-m "not live"); fi
uv run -q --no-project --python 3.11 \
  --with-requirements app/requirements.txt --with pytest --with httpx python -m pytest tests -q "${ARGS[@]}"
