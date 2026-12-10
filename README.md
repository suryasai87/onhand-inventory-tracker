# On-hand Inventory Tracker

A Databricks App on Lakebase. It assesses on-hand inventory at manufacturing sites against thresholds and **emails the
responsible person** when stock falls below them. The email goes out for real, through a Databricks SQL alert. The app
also drafts, submits, approves and receives **replenishment requests**. All data is synthetic.

**Docs:** [docs/PROJECT_DOCUMENTATION.md](docs/PROJECT_DOCUMENTATION.md) · **API:** [docs/API_CONTRACT.md](docs/API_CONTRACT.md)

![Control Tower](docs/screenshots/02-control-tower.png)

## What it does

| Need | How |
|---|---|
| Assess on-hand levels per site | Every movement re-assesses its position. The levels are safety stock (CRITICAL), reorder point (LOW) and max (OVERSTOCK); days of cover come from 28-day usage. A sweep re-checks every position every 2 minutes. |
| Email the respective person below threshold | Routing is by site × material category (owner / approver / escalation). One email per recipient carries every new breach. A Databricks SQL alert reads the Lakebase outbox through Unity Catalog, and a one-time job run sends it. |
| Trigger the replenishment request | Each threshold sets a policy: auto-submit, draft for the owner, or notify only. The email links straight to the request. The flow is approve → PO → goods receipt, and the alert resolves. |
| Govern it | Thresholds, routing, contacts and delivery settings are admin- or owner-edited with a required reason and an audit trail. Admins are delegated in the app (the deployer is the first). |

**Pages:** How It Works · Control Tower · On-hand Inventory · Alerts · Replenishment · Email Outbox · Plant-floor
Simulator · Routing & Settings · Data Model (ER explorer).

## Quick start

```bash
BUNDLE_VAR_warehouse_id=<id> scripts/deploy.sh -t new_workspace -p <oauth-profile>   # Lakebase + UC catalog → UI → bundle → app → grants → verify
scripts/deploy.sh --code-only         # redeploy code only
OIT_WAREHOUSE_ID=<id> scripts/run_local.sh   # backend on :8060 (dev schema oit_dev, email off)
cd frontend && npm run dev            # UI on :5190
scripts/test.sh                       # 77 offline tests;  scripts/test.sh -m live → 10 live tests
cd frontend && npx vitest run         # 114 UI tests
```

Demo in two minutes:

1. **Plant-floor Simulator** › run *Indianapolis · QC rejects a stopper lot*. Two positions go CRITICAL.
2. **Email Outbox**: the email flips to SENT and links to the job run. Check your inbox; in redirect mode, real emails
   go to the deployer.

Prerequisites: a Databricks workspace with Databricks Apps, Lakebase (autoscaling) and a SQL warehouse; the Databricks CLI ≥ 1.20 with an OAuth profile; Node 22 and uv.
3. **Replenishment**: submit the draft, approve it (a PO is issued), then post the goods receipt. The alert resolves.

## Stack

FastAPI + psycopg pool on Lakebase, with an OAuth token per connection. React 19 + Vite + Tailwind v4 (HSL tokens) +
framer-motion + recharts + @xyflow/react. The whole app is one Databricks App deployed by bundle. Layout and design
decisions are in [docs/PROJECT_DOCUMENTATION.md](docs/PROJECT_DOCUMENTATION.md).
