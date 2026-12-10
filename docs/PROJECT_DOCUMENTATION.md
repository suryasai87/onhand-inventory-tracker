# On-hand Inventory Tracker — project documentation

**The ask:** "On-hand inventory tracking: (1) assess the on-hand inventory level at manufacturing sites and trigger an
email to the respective person whenever the inventory level goes below threshold; (2) also be able to trigger the
request for replenishment."

**What was built:** a Databricks App (FastAPI + React) on **Lakebase**. Every stock movement is re-assessed against
governed per-position thresholds. A breach opens an alert and emails the person responsible for that site and
material category, and a replenishment request is drafted or submitted. Emails are delivered for real by
**Databricks SQL alerts**. The request then moves through approval → purchase order → goods receipt, which brings the
stock back above the reorder point and resolves the alert.

All data is synthetic: the "Northbridge Life Sciences" network, its sites, materials, suppliers and people are invented.

| | |
|---|---|
| App | your workspace's app URL (`databricks apps get onhand-inventory-tracker`) |
| Lakebase | project `onhand-inventory-tracker`, branch `production`, database `databricks_postgres`, schema `oit` |
| Unity Catalog | catalog `${var.uc_catalog}` (default `onhand_inventory_lb`: the Lakebase database registered in UC) |
| SQL warehouse | `${var.warehouse_id}` (email alerts + warehouse read tier) |
| Bundle target | `new_workspace` (pass `warehouse_id`) |

## 1. How it works

```
MES goods issue / ERP goods receipt / WMS cycle count
        │
        ▼
Lakebase inventory_position ──► assess (rules.py) ──► inventory_alert (one open per position)
                                    │                     │
                                    │                     ├─► notification (email outbox, PENDING)
                                    │                     │       │  dispatcher: one batch per recipient
                                    │                     │       ▼
                                    │                     │   UC catalog over Lakebase → SQL alert → one-time job run
                                    │                     │       │  sql_task.alert.subscriptions = [recipient]
                                    │                     │       ▼
                                    │                     │   the responsible person's inbox (rows + deep links)
                                    ▼                     │
                       replenishment_request: DRAFT → SUBMITTED → ORDERED (PO) → RECEIVED ─► alert RESOLVED
```

### Assessment rules (`app/backend/inventory/rules.py`)

Usable stock = on hand − allocated (quarantined stock is not in on hand).

| Status | Rule | What the tracker does |
|---|---|---|
| STOCKOUT | usable ≤ 0 | opens / escalates the alert; emails the owner **and** the site's escalation contact |
| CRITICAL | usable ≤ safety stock | same as STOCKOUT |
| LOW | usable ≤ reorder point | opens the alert; emails the owner |
| OK | reorder point < usable ≤ max | resolves an open alert |
| OVERSTOCK | usable > max | resolves an open alert |

- **Recommended order quantity:** when usable + on order ≤ reorder point, order up to the max level. It is at least
  the MOQ and rounded up to the order multiple.
- **Days of cover** = usable ÷ the average daily usage over the last 28 days.
- **"Stockout before receipt"** is flagged when cover is shorter than the lead time, or shorter than the ETA of an
  ordered PO. The email says so ("inside the 35-day lead time").

### Replenishment policy, per threshold (`replenishment_mode`)

| Mode | On a breach | Default for |
|---|---|---|
| `SUGGEST` | drafts a request (trigger SUGGESTED) for the owner to review and submit; the draft follows the recommendation while stock keeps falling | A / B materials |
| `AUTO_SUBMIT` | submits a request (trigger AUTO_THRESHOLD) and emails the approver at once | C materials (gloves, wipes, cartons, leaflets) |
| `NOTIFY_ONLY` | email only; the owner raises the request from the email link (`/replenishment/new?alert_id=…`) or the app | MRO spares |

Request lifecycle:

- **DRAFT → SUBMITTED** emails the site APPROVER.
- **→ ORDERED** happens on approval: a simulated ERP PO number is issued, ETA = today + lead time, and the alert owner
  is emailed.
- **→ RECEIVED** posts a goods receipt movement, re-assesses the position (the alert resolves) and emails the owner.
- **REJECTED** needs a reason and emails the owner. **CANCELLED** is allowed only before a PO is issued.
- Every action carries the row `version`, so a stale screen gets a 409.

### Who "the respective person" is (`site_responsibility`)

- Each site has three responsibilities: **ALERT_OWNER** (inventory planner), **APPROVER** (supply chain manager) and
  **ESCALATION** (site director).
- Any responsibility can be overridden per material category. For example, API materials at Raleigh go to the API
  materials planner, and primary packaging at Indianapolis goes to the packaging components planner.
- Admins edit the matrix and the contacts in Settings. Every change needs a reason and is audited.

## 2. Email delivery — the mechanism (proven live 2026-12-09, re-verified 2026-12-10 on a second workspace)

Databricks has no "send an email" API, and the app has no SMTP credentials. What Databricks *does* deliver is SQL
alert notifications, so the app uses those:

1. **Lakebase in UC.** The Lakebase database is registered in Unity Catalog as `${var.uc_catalog}`
   (`databricks postgres create-catalog`), so the SQL warehouse can read the app's tables live, without a copy.
2. **App-owned alerts.** At startup the app's service principal creates and owns one saved query and one **SQL alert**
   per email type: `low-stock emails` and `replenishment emails`.
   - The query reads `v_email_dispatch`: only the rows of the batch currently being dispatched.
   - Condition `items > 0`.
   - Custom subject `[On-hand inventory] {{QUERY_RESULT_VALUE}} item(s) below threshold - action needed`.
   - Custom HTML body with `{{QUERY_RESULT_TABLE}}`.
   - `seconds_to_retrigger = 1`, so a still-triggered alert sends again on the next batch.
3. **Dispatch.** For each batch (one recipient; rows queued within the 5 s coalescing window) the dispatcher:
   - marks the rows `DISPATCHING`;
   - submits a **one-time job run** (`POST /api/2.2/jobs/runs/submit`) whose `sql_task.alert` has
     `subscriptions: [{user_name: <recipient>}]`;
   - waits for it. Databricks evaluates the alert, which triggers, and emails the rendered table (about 15–20 s end
     to end).
   - It then records the result: SENT plus the job run link, or a retry, then FAILED with the error.
   - One worker thread per email type holds a Postgres advisory lock, so only one batch per alert is visible at a time.
4. **Who receives it** (`notify/delivery.py`). SQL alerts email **workspace users**, so the app has a delivery mode
   (Settings › Email delivery):
   - `redirect` (default): every real email goes to one address, by default the deployer (the presenter). The table
     inside still names the person it was meant for.
   - `direct`: to the responsible person if they are a workspace user. Example-domain contacts are recorded as
     SIMULATED, with the reason.
   - `off`: outbox only.
   - A rate limit (30 emails/hour) applies to all modes.
   - The seeded contacts use the reserved `example.com` domain, so nothing is ever sent to an invented person.

What was tested before building on it:

- A job's `sql_task.alert` cannot evaluate an **Alerts v2** alert ("The SQL entity could not be found"); it needs the
  `/api/2.0/sql/alerts` kind.
- `{{QUERY_RESULT_VALUE}}` works in the subject.
- A still-TRIGGERED alert re-sends with `seconds_to_retrigger: 1`.
- The warehouse reads a row in Lakebase immediately through the UC catalog, with no cache lag.

Limitations to know:

- The Databricks email footer says the alert was "defined by" the app service principal's id.
- Real delivery is to workspace users only. Reaching external mailboxes needs a workspace-admin **notification
  destination** of type EMAIL, which the job task's subscriptions also accept as `destination_id`.

## 3. Read tiers, writes, never-crash

- **Reads.** A snapshot comes from the first tier that answers, and the Python views compute everything, so the
  tiers cannot disagree:
  1. Lakebase, over the app's pool;
  2. the SQL warehouse over the UC catalog — independent of the app's Postgres pool and OAuth role;
  3. a labelled synthetic dataset — the generator, in memory.

  Every page shows a source pill.
- **Errors.** Reads never 5xx; an unexpected error answers a labelled empty payload. Writes fail loudly in the order
  400 → 503 → 403 → 404 → 409.
- **Writes.** Writes go only to Lakebase: one transaction each, with the position row-locked. Uniqueness is enforced
  by partial UNIQUE indexes: one open alert and one open request per position.
- **Background.** These daemon threads never block startup:
  - migrations, then seed if empty, then the SQL alert objects;
  - dispatcher ×2;
  - a sweep every 120 s that re-assesses every position;
  - an optional plant-floor simulator (off by default) that consumes stock and receives due POs, for kiosk demos.

## 4. Data model (Lakebase schema `oit`, 15 tables)

Declared once in `app/backend/inventory/schema.py`. The DDL (with `COMMENT ON` for every column), the ER explorer
payload and the relationship tests are all generated from it.

| Domain | Tables |
|---|---|
| Network & materials | `site`, `material`, `supplier` |
| On-hand inventory | `inventory_position`, `inventory_threshold`, `inventory_movement` (ledger) |
| Alerts & email | `inventory_alert`, `notification` (+ view `v_email_dispatch`) |
| Replenishment | `replenishment_request` |
| Responsibility routing | `contact`, `site_responsibility` |
| Governance | `audit_event`, `activity_event`, `app_setting`, `app_admin` |

The Data Model page has the ER explorer: Architecture → Domains → Entities → Columns, with Export SVG / PNG.

**Synthetic data** (`inventory/generator.py`, deterministic, relative to the seed time):

- **Network:** 6 sites, 33 materials, 10 suppliers, 21 contacts and 48 positions.
- **History:** 60 days of ledger (about 2,700 movements), generated *backwards* from a chosen end state, so the history
  is consistent and the planted states are exact.
- **Planted states:**
  - 1 STOCKOUT: gloves at Pune, with an auto-submitted request awaiting approval;
  - 2 CRITICAL: 2R vials at Indianapolis with a PO in transit, and the Pd/C catalyst at Cork with notify-only and a
    stockout inside its lead time;
  - 3 LOW: one of each policy;
  - 13 positions just above their reorder point, for the plant-floor scenarios.

## 5. Tests and evidence (2026-12-09, re-run 2026-12-10)

| Suite | Command | Result |
|---|---|---|
| Backend offline (rules, generator, schema, views, delivery, templates, API contract, no hard-coded emails) | `scripts/test.sh` | **77 passed** |
| Backend live (Lakebase scratch schema `oit_test` + warehouse over UC) | `scripts/test.sh -m live` | **10 passed** |
| UI unit (vitest + RTL, every page + ER module) | `cd frontend && npx vitest run` | **114 passed** (18 files) |
| Browser e2e on the deployed app (all pages, the full loop through the UI, real email) | `uv run --with playwright … python tests/e2e/deployed_e2e.py --profile <oauth profile>` | **18/18 checks** on both workspaces |
| Real inbox | the deployer's mailbox | low-stock email (4 rows, absolute deep links), approval email, PO-issued + received email |

The live suite covers:

- **Alerts and routing:** breach → alert + draft + routed email (the category override wins); escalation emails the
  site director.
- **Requests:** over-issue → 400; a stale version → 409; a non-approver → 403; approve → PO; cancel after PO → 409;
  receipt → RECEIVED and the alert resolves; a duplicate open request → 409.
- **Policies:** AUTO_SUBMIT submits and emails the approver; NOTIFY_ONLY links "raise request".
- **Governance:** threshold change → 403 for a non-owner and audited for an admin; a routing change re-routes the next
  email; the deployer can't be revoked; admin grant / revoke.
- **Tiers:** the warehouse tier returns exactly the same statuses as Lakebase.

### Found and fixed

| Found | Fix |
|---|---|
| The tracker's draft kept the quantity from when the stock went LOW; after the stock fell below safety stock, receiving it did not lift the position above the reorder point, so the alert stayed open | An auto-suggested DRAFT is re-sized whenever the recommendation grows (`request.resized` event), until someone submits it |
| Alerts v2 cannot be evaluated by a job's SQL alert task | Use the `/api/2.0/sql/alerts` alert + saved query |
| A fresh seed's DRAFT request was sized at the crossing time, so the first sweep re-sized it at once | The generator seeds the draft at the end-state recommendation (regression test added) |
| Raise replenishment: the effect that seeds the form from the server's suggestion also ran after mount and on every changed refetch, so it could overwrite a quantity the user had just typed (seen as a flaky test under load) | The form follows a new suggestion only for fields the user has not edited, and skips the mount run |
| The ER explorer test clicked a table as soon as the canvas reported the new level, before React Flow had rendered the node (flaky under load) | The test waits for the node itself |
| Catalog names are metastore-wide: the second workspace shares the first one's metastore, so `onhand_inventory_lb` was taken | `uc_catalog` is a per-target bundle variable  |

## 6. Runbook

- **Deploy everything:** `BUNDLE_VAR_warehouse_id=<id> scripts/deploy.sh -t new_workspace -p <oauth-profile>` (use an
  OAuth profile: the verify step calls the app URL, and app proxies reject PATs). The steps run in this order:
  1. ensure the Lakebase project and the UC catalog;
  2. build the UI into `app/static`;
  3. `bundle deploy`;
  4. `bundle run oit_app`;
  5. UC grant (USE CATALOG / USE SCHEMA / SELECT) and Lakebase role check for the app service principal;
  6. verify RUNNING, `/` 200, and `/api/health` seeded + dispatcher ready.
- **Code-only redeploy:** `scripts/deploy.sh --code-only`.
- **Local:** `scripts/run_local.sh` (port 8060, dev schema `oit_dev`, email off) plus `cd frontend && npm run dev`
  (port 5190).
- **Reset the demo:** Settings › Reset demo data (admin), or `POST /api/demo/reset {reason}`. The audit trail, admins
  and settings survive.
- **Send yourself a test email:** Email Outbox › Send test email to me.
- **Hands-free kiosk:** Settings › Email delivery › Simulator on.

## 7. Layout

```
app/                 deployed source (flat: app.py + requirements.txt + backend/ + static/)
  backend/core/      config, Lakebase pool, warehouse client, errors, breakers, identity, migrations, roles
  backend/inventory/ schema (DDL), rules, generator, seed, snapshot (tiers), views, service (writes), admin ops, background
  backend/notify/    templates, delivery decisions, dispatcher (SQL alerts + job runs)
  backend/platform/  data-model payload, Where-it-runs links, admins + directory
  backend/routers/   the API
frontend/            React 19 + Vite + Tailwind v4 tokens + framer-motion + recharts + @xyflow/react
databricks.yml, resources/app.yml   the bundle
scripts/             deploy.sh, run_local.sh, test.sh
tests/               pytest (offline + live) and e2e/deployed_e2e.py
docs/                this file, API_CONTRACT.md, screenshots/
```
