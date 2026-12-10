#!/usr/bin/env bash
# Run the backend locally (Python 3.11 via uv, FE PyPI proxy) on :8060.
#
#   scripts/run_local.sh                 Lakebase project onhand-inventory-tracker, DEV schema oit_dev (own data)
#   scripts/run_local.sh --synthetic     no store at all: the labelled synthetic tier (writes answer 503)
#   scripts/run_local.sh -p PROFILE      CLI profile (default DEFAULT; an OAuth profile)
#   OIT_WAREHOUSE_ID=<id>                required: a SQL warehouse (warehouse tier)
#
# Local runs never send real email (OIT_DISPATCH_ENABLED=false): every email lands in the outbox as SIMULATED.
# The UI dev server (cd frontend && npm run dev) proxies /api to :8060.
set -euo pipefail
PROFILE=DEFAULT
MODE=lakebase
while [[ $# -gt 0 ]]; do
  case "$1" in
    -p|--profile) PROFILE="$2"; shift 2 ;;
    --synthetic) MODE=synthetic; shift ;;
    *) echo "unknown arg $1" >&2; exit 2 ;;
  esac
done
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ME="$(databricks current-user me -p "$PROFILE" -o json | python3 -c 'import json,sys; print(json.load(sys.stdin)["userName"])')"
export OIT_PROFILE="$PROFILE" OIT_LOCAL_USER="$ME" OIT_PLATFORM_ADMINS="$ME" OIT_PORT="${OIT_PORT:-8060}"
export OIT_APP_SCHEMA="${OIT_APP_SCHEMA:-oit_dev}" OIT_DISPATCH_ENABLED=false OIT_LAKEBASE_USER="$ME"
export OIT_WAREHOUSE_ID="${OIT_WAREHOUSE_ID:?set OIT_WAREHOUSE_ID to a SQL warehouse id}" OIT_UC_CATALOG="${OIT_UC_CATALOG:-onhand_inventory_lb}"
if [[ "$MODE" == synthetic ]]; then export OIT_FORCE_TIER=synthetic; fi
cd "$ROOT/app"
exec uv run -q --no-project --python 3.11 \
  --with-requirements requirements.txt python app.py
