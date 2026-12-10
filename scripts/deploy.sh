#!/usr/bin/env bash
# Deploy the On-hand Inventory Tracker to a workspace.
#
#   scripts/deploy.sh                    full: Lakebase + UC catalog → UI build → bundle → app → grants → verify
#   scripts/deploy.sh --code-only        UI + app code only (skips the Lakebase / catalog / grant steps)
#   scripts/deploy.sh --skip-ui          ship the UI already built in app/static (no npm build)
#   scripts/deploy.sh -t hosted -p DEFAULT
#
# Order matters: the Lakebase project must exist before the bundle (the app's postgres resource references its
# branch), and the app service principal must exist before its UC grant on the Lakebase catalog.
set -euo pipefail

TARGET=hosted
PROFILE=DEFAULT
CODE_ONLY=false
SKIP_UI=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    -t|--target) TARGET="$2"; shift 2 ;;
    -p|--profile) PROFILE="$2"; shift 2 ;;
    --code-only) CODE_ONLY=true; shift ;;
    --skip-ui) SKIP_UI=true; shift ;;
    *) echo "unknown arg $1" >&2; exit 2 ;;
  esac
done

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
DB="databricks -p $PROFILE"
log() { printf '\n\033[1;36m▶ %s\033[0m\n' "$*"; }
json() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }
var_of() { $DB bundle summary -t "$TARGET" -o json | json "d['variables']['$1']['value']"; }

APP_NAME="$(var_of app_name)"
PROJECT="$(var_of lakebase_project)"
CATALOG="$(var_of uc_catalog)"
WAREHOUSE="$(var_of warehouse_id)"
BRANCH="projects/$PROJECT/branches/production"

if [[ "$CODE_ONLY" == false ]]; then
  log "1/6 Lakebase project $PROJECT + UC catalog $CATALOG (idempotent)"
  if ! $DB postgres get-project "projects/$PROJECT" -o json >/dev/null 2>&1; then
    $DB postgres create-project "$PROJECT" --json '{"spec":{"display_name":"On-hand Inventory Tracker"}}' -o json >/dev/null
    echo "created project $PROJECT"
  else
    echo "project $PROJECT exists"
  fi
  if ! $DB postgres get-catalog "catalogs/$CATALOG" -o json >/dev/null 2>&1; then
    $DB postgres create-catalog "$CATALOG" \
      --json "{\"spec\":{\"postgres_database\":\"databricks_postgres\",\"branch\":\"$BRANCH\"}}" -o json >/dev/null
    echo "registered catalog $CATALOG"
  else
    echo "catalog $CATALOG exists"
  fi
else
  log "1/6 Lakebase / catalog step skipped (--code-only)"
fi

if [[ "$SKIP_UI" == false ]]; then
  log "2/6 frontend build → app/static"
  ( cd frontend && { [[ -d node_modules ]] || npm ci --no-audit --no-fund; } && npm run build )
else
  log "2/6 frontend build skipped (--skip-ui)"
fi
test -f app/static/index.html || { echo "UI build did not produce app/static/index.html" >&2; exit 1; }

log "3/6 bundle validate + deploy (-t $TARGET)"
$DB bundle validate -t "$TARGET" >/dev/null
$DB bundle deploy -t "$TARGET" || $DB bundle deploy -t "$TARGET" --force-lock

log "4/6 app deploy + start"
$DB bundle run oit_app -t "$TARGET" || echo "(bundle run returned non-zero — polling the app state instead)"

SP="$($DB apps get "$APP_NAME" -o json | json "d.get('service_principal_client_id','')")"
echo "app service principal: $SP"

if [[ "$CODE_ONLY" == false ]]; then
  log "5/6 grants for the app service principal (idempotent)"
  STMT="GRANT USE CATALOG, USE SCHEMA, SELECT ON CATALOG \`$CATALOG\` TO \`$SP\`"
  $DB api post /api/2.0/sql/statements --json "{\"warehouse_id\":\"$WAREHOUSE\",\"statement\":\"$STMT\",\"wait_timeout\":\"50s\"}" \
    | json "d['status']['state'] + ' ' + str((d['status'].get('error') or {}).get('message',''))"
  ROLES="$($DB postgres list-roles "$BRANCH" -o json)"
  if echo "$ROLES" | python3 -c "import json,sys; sys.exit(0 if any((r.get('status') or {}).get('postgres_role')=='$SP' or (r.get('spec') or {}).get('postgres_role')=='$SP' for r in json.load(sys.stdin)) else 1)"; then
    echo "Lakebase role for $SP exists"
  else
    $DB postgres create-role "$BRANCH" --role-id "sp-${APP_NAME:0:40}" \
      --json "{\"spec\":{\"identity_type\":\"SERVICE_PRINCIPAL\",\"postgres_role\":\"$SP\",\"auth_method\":\"LAKEBASE_OAUTH_V1\"}}" -o json >/dev/null
    echo "created Lakebase OAuth role for $SP"
  fi
else
  log "5/6 grants skipped (--code-only)"
fi

log "6/6 verify RUNNING + 200"
URL="$($DB apps get "$APP_NAME" -o json | json "d['url']")"
TOKEN="$($DB auth token -o json | json "d['access_token']")"
for i in $(seq 1 40); do
  STATUS="$($DB apps get "$APP_NAME" -o json | json "(d.get('app_status') or {}).get('state','?') + ' ' + (d.get('compute_status') or {}).get('state','?')")"
  CODE_ROOT="$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$URL/")"
  CODE_HEALTH="$(curl -s -o /tmp/oit_health.json -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$URL/api/health")"
  SEEDED="$(python3 -c "import json; d=json.load(open('/tmp/oit_health.json')); print(d.get('seeded'), d.get('tier'), d['dispatcher']['ready'])" 2>/dev/null || echo '-')"
  echo "app: $STATUS  /: $CODE_ROOT  /api/health: $CODE_HEALTH  seeded/tier/dispatcher: $SEEDED"
  if [[ "$STATUS" == "RUNNING ACTIVE" && "$CODE_ROOT" == 200 && "$CODE_HEALTH" == 200 && "$SEEDED" == "True lakebase True" ]]; then
    python3 -m json.tool /tmp/oit_health.json
    echo "✅ $URL"
    exit 0
  fi
  sleep 15
done
echo "app did not become healthy (last health: $(cat /tmp/oit_health.json 2>/dev/null | head -c 600))" >&2
exit 1
