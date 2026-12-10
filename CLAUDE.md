# onhand-inventory-tracker — notes for Claude

## State
Deploy with `BUNDLE_VAR_warehouse_id=<id> scripts/deploy.sh -t new_workspace -p <oauth-profile>` (app URLs reject PATs).
The app SP creates and owns Postgres schema `oit` in Lakebase project `onhand-inventory-tracker`; the database is
registered in UC as `${var.uc_catalog}` (catalog names are metastore-wide — pick a new one if workspaces share a
metastore). Evidence on the reference deployments: pytest 77 offline + 10 live, vitest 114, deployed e2e 18/18, real
emails received.

## Rules
- `frontend/src/lib/types.ts` + `docs/API_CONTRACT.md` are the API contract; keep backend payloads in step.
- `app/backend/inventory/schema.py` is the single source of the data model (DDL, ER payload, tests). Migrations are
  additive: add `migrations.register("oit_0002_…", …)`, never edit `oit_0001_schema` (its checksum is recorded).
- Views are pure functions over a snapshot; every tier must go through them.
- Writes: validation (400) → `write_tx` (503) → role (403) → 404 → 409. Never swallow a write error.
- Email = SQL alert (`/api/2.0/sql/alerts`, NOT alerts v2) + `jobs/runs/submit` sql_task.alert subscriptions. Local
  runs keep `OIT_DISPATCH_ENABLED=false`; use a `-dev` app name if you must test real dispatch locally.
- No personal emails in code or seeds (a test greps for them); seeded contacts use example.com.
- Run test suites to a log file and check the exit code before committing (no `| tail &&`).

## Runbook
`scripts/deploy.sh -t new_workspace -p <oauth-profile>` (full) · `--code-only` · `--skip-ui` · `scripts/run_local.sh [--synthetic]` · `scripts/test.sh [-m live]` ·
`tests/e2e/deployed_e2e.py` (resets demo data, then drives the full loop) · reset demo: `POST /api/demo/reset {reason}`.
